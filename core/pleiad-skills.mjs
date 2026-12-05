// Pleiad 自身の Skills（docs/specs/host.md「Pleiad の Skills」）。外部（Claude の ~/.claude/skills など）を読むのではなく、Pleiad が自分で持つ。
//
// 置き場（2 つの層。後の層が前を上書きする: アカウント → この PC）:
//   アカウント  <data>/skills/<名前>/SKILL.md         Plus の同期（skills/pleiad）でほかの PC へ運ぶ。状態は <data>/skills/.account/skills.json
//   この PC     <data>/skills-host/<名前>/SKILL.md    同期しない。状態は <data>/skills-host/.state/skills.json
// 状態 { version: 1, skills: { <名前>: { on?, places? } } }。項目ごと・欄ごとに重ねる（層は変えた欄だけを持つ）:
//   on     渡すか（どの層にも無ければ渡さない。同期で届いただけのファイルは、利用者が入れるまで渡らない）
//   places 渡す場所。'all'（全部）か { folders: [...] }（そのフォルダーの中の会話だけ。core/secrets.mjs の scope と同じ形）
// 渡し方: 入っている Skill の一覧（名前・説明・SKILL.md の場所）を、Pleiad の指示と同じ経路で全部のエージェントの会話へ渡す
// （core/pleiad-instructions.mjs の turnInstructions と並べて contextRecord.added に入れる）。本文は、エージェントが必要なときに自分で読む。
//
// SKILL.md は先頭の --- で囲んだ見出し（name・description）と本文。説明が無くても読める（名前だけ）。リンク・大きすぎるファイルは読まない。
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from './atomic-file.mjs';
import { agentT, t } from './i18n.mjs';
import { normalizeScope } from './secrets.mjs';
import { skippedName } from './plus/sync/targets.mjs';
import { createLayerFiles, placesMatch } from './pleiad-account.mjs';
import { AGENTS } from './pleiad-instructions.mjs';

export const LAYERS = ['account', 'host'];
export const NAME_RX = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MAX_SKILLS = 100;
export const MAX_DESCRIPTION = 500;
export const MAX_BODY = 64 * 1024;
/** SKILL.md 1 つの上限（これを超えるものは読まない） */
export const FILE_LIMIT_BYTES = 256 * 1024;
/** 一覧に載せる 1 件の説明の長さ（渡す文を短く保つ） */
const CATALOG_DESCRIPTION = 200;
export const SKILLS_ID = 'plySkills';

/** Windows の機器の名前（con・nul・com1 など）。フォルダーの名前にすると開けなくなるので、名前に使わない */
const DEVICE_NAME_RX = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// i18n-dynamic: plySkills.
const fail = (key, vars) => Object.assign(new Error(t(`plySkills.${key}`, vars)), { code: 'INVALID' });
/** 画面・エラーに出す層の名前（account・host を、そのまま利用者に見せない） */
const layerWord = (layer) => t(`plySkills.layerName.${layer}`);

// ---- SKILL.md

/** SKILL.md を読む。{ name?, description, body }（見出しが無ければ全部が本文） */
export function parseSkill(text) {
  const src = String(text ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const out = { description: '', body: src };
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(src);
  if (!m) return out;
  out.body = src.slice(m[0].length).replace(/^\n+/, '');
  const lines = m[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(lines[i]);
    if (!kv || (kv[1] !== 'name' && kv[1] !== 'description')) continue;
    let value = kv[2].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const parts = [];
      while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
      value = parts.join(' ');
    } else if (value.startsWith('"')) {
      try { value = String(JSON.parse(value)); } catch { value = value.replace(/^"|"$/g, ''); }
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) value = value.slice(1, -1).replace(/''/g, "'");
    out[kv[1]] = value.replace(/\s+/g, ' ').trim();
  }
  return out;
}

/** 書き出す SKILL.md（見出しの値は JSON の文字列にして、: や # を含んでも読み違えない） */
export const serializeSkill = ({ name, description, body }) =>
  `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n${String(body).replace(/\r\n?/g, '\n').trim()}\n`;

// ---- 状態

/** 状態ファイルの中身を { <名前>: { on?, places? } } にそろえる（形の違う項目・名前は落とす） */
export function normalizeState(raw) {
  const out = {};
  for (const [name, row] of Object.entries(record(raw?.skills) ? raw.skills : {})) {
    if (!NAME_RX.test(name) || !record(row)) continue;
    const v = {};
    if (typeof row.on === 'boolean') v.on = row.on;
    if (row.places !== undefined) { const places = normalizeScope(row.places); if (places) v.places = places; }
    if (Object.keys(v).length) out[name] = v;
  }
  return out;
}

export { placesMatch };

// ---- 口

/**
 * @param {string} dataDir データ置き場
 * @param {object} [o]
 * @param {import('./pleiad-account.mjs').createLayerFiles} [o.files] 状態ファイルの口（試験で差し替える）
 */
export function createPleiadSkills(dataDir, { files = createLayerFiles(dataDir) } = {}) {
  const roots = { account: path.join(dataDir, 'skills'), host: path.join(dataDir, 'skills-host') };
  let queue = Promise.resolve();
  const exclusive = (fn) => { const next = queue.catch(() => {}).then(fn); queue = next; return next; };

  async function names(root) {
    const st = await fs.lstat(root).catch(() => null);
    if (!st?.isDirectory() || st.isSymbolicLink()) return [];
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    return entries.filter((e) => e.isDirectory() && NAME_RX.test(e.name) && !skippedName(e.name)).map((e) => e.name).sort();
  }
  async function readOne(layer, name) {
    const dir = path.join(roots[layer], name), file = path.join(dir, 'SKILL.md');
    const dst = await fs.lstat(dir).catch(() => null);
    if (!dst?.isDirectory() || dst.isSymbolicLink()) return null;
    const st = await fs.lstat(file).catch(() => null);
    if (!st?.isFile() || st.size > FILE_LIMIT_BYTES) return null;
    try { return { ...parseSkill(await fs.readFile(file, 'utf8')), layer, name, file, bytes: st.size }; } catch { return null; }
  }
  async function states() {
    return { account: normalizeState(await files.account.read('skills')), host: normalizeState(await files.host.read('skills')) };
  }

  /** 見えている Skill の一覧（同じ名前はこの PC が勝つ）。状態は項目ごと・欄ごとに アカウント → この PC で重ねる */
  async function all() {
    const st = await states();
    const found = new Map();
    for (const layer of LAYERS) for (const name of await names(roots[layer])) {
      const s = await readOne(layer, name);
      if (s) found.set(name, { ...s, shadows: layer === 'host' && found.get(name)?.layer === 'account' });
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name)).map((s) => {
      const a = s.layer === 'account' ? st.account[s.name] : undefined, h = st.host[s.name];
      const pick = (field, fallback) => (h?.[field] !== undefined ? ['host', h[field]] : a?.[field] !== undefined ? ['account', a[field]] : ['default', fallback]);
      const [onFrom, on] = pick('on', false), [placesFrom, places] = pick('places', 'all');
      return { name: s.name, source: s.layer, description: s.description, body: s.body, bytes: s.bytes, file: s.file, shadows: s.shadows, on, places,
        from: { on: onFrom, places: placesFrom }, layers: { account: a ?? null, host: h ?? null } };
    });
  }

  const publicView = ({ body: _b, file: _f, ...rest }) => rest;
  const listed = async () => (await all()).map(publicView);

  async function get(name) {
    const found = (await all()).find((s) => s.name === name);
    if (!found) throw Object.assign(new Error(t('plySkills.notFound')), { code: 'NOT_FOUND' });
    return { ...publicView(found), body: found.body };
  }

  const checkName = (name) => {
    if (typeof name !== 'string' || !NAME_RX.test(name)) throw fail('name');
    if (skippedName(name) || DEVICE_NAME_RX.test(name)) throw fail('reserved');
  };
  /** 書く先（層の置き場・Skill のフォルダー・SKILL.md）が、リンク（ジャンクション・シンボリックリンク）なら断る。リンク先の別の場所へ書かないため */
  async function refuseLinks(layer, name) {
    for (const p of [roots[layer], path.join(roots[layer], name), path.join(roots[layer], name, 'SKILL.md')]) {
      const st = await fs.lstat(p).catch(() => null);
      if (st?.isSymbolicLink()) throw fail('link');
    }
  }
  const checkPlaces = (places) => {
    if (places === 'all') return 'all';
    const normalized = normalizeScope(places);
    if (!normalized) throw fail('places');
    return normalized;
  };
  const stateWrite = (layer, name, change) => files[layer].update('skills', (cur) => {
    const rows = normalizeState(cur);
    const row = { ...rows[name] };
    for (const [field, value] of Object.entries(change)) {
      if (value === undefined) continue;
      if (value === null) delete row[field]; else row[field] = value;
    }
    if (Object.keys(row).length) rows[name] = row; else delete rows[name];
    return { skills: rows };
  });

  /**
   * 作る・直す（名前が無ければ作る）。scope は置く層（作るときの既定はこの PC。直すときは今ある層のまま。別の層は断る）。
   * on・places は状態に書く（作るときの on の既定は入れる）。直すときは書いた欄だけ変える
   */
  function save({ name, description, body, scope, on, places }) {
    return exclusive(async () => {
      checkName(name);
      const desc = String(description ?? '').replace(/\s+/g, ' ').trim();
      if (!desc || desc.length > MAX_DESCRIPTION) throw fail('description', { max: MAX_DESCRIPTION });
      const text = String(body ?? '').trim();
      if (!text || text.length > MAX_BODY) throw fail('body', { max: MAX_BODY });
      if (scope !== undefined && !LAYERS.includes(scope)) throw fail('scope');
      const existing = (await all()).find((s) => s.name === name);
      const layer = existing ? (scope ?? existing.source) : (scope ?? 'host');
      if (existing && existing.source !== layer) throw fail('exists', { layer: layerWord(existing.source) });
      if (!existing) {
        if ((await names(roots[layer])).length >= MAX_SKILLS) throw fail('tooMany', { count: MAX_SKILLS });
        if ((await all()).some((s) => s.name === name)) throw fail('exists', { layer: layerWord(layer) });
      }
      const checkedPlaces = places === undefined || places === null ? places : checkPlaces(places);
      const dir = path.join(roots[layer], name);
      const content = serializeSkill({ name, description: desc, body: text });
      // 読むときの上限（バイト）を超える SKILL.md は書かない（書けたのに読めない、を作らない）
      if (Buffer.byteLength(content, 'utf8') > FILE_LIMIT_BYTES) throw fail('tooBig', { max: FILE_LIMIT_BYTES });
      await refuseLinks(layer, name);
      await files[layer].update('skills', () => undefined); // 新しい版の状態ファイルなら、ここで断る（SKILL.md だけ書いて状態を書けない、を作らない）
      await fs.mkdir(dir, { recursive: true });
      await writeAtomic(path.join(dir, 'SKILL.md'), content);
      const change = { on: on ?? (existing ? undefined : true), places: checkedPlaces };
      if (change.on !== undefined || change.places !== undefined) await stateWrite(layer, name, change);
      return name;
    }).then(get);
  }

  /** 消す（ファイルと、その名前の状態を両方の層から）。無ければ投げる */
  function remove(name) {
    return exclusive(async () => {
      checkName(name);
      const existing = (await all()).find((s) => s.name === name);
      if (!existing) throw Object.assign(new Error(t('plySkills.notFound')), { code: 'NOT_FOUND' });
      const dir = path.join(roots[existing.source], name);
      for (const l of existing.source === 'account' ? ['account', 'host'] : ['host']) await files[l].update('skills', () => undefined);
      const dst = await fs.lstat(dir).catch(() => null);
      if (dst && !dst.isSymbolicLink()) await fs.rm(dir, { recursive: true, force: true });
      await stateWrite(existing.source, name, { on: null, places: null });
      if (existing.source === 'account') await stateWrite('host', name, { on: null, places: null });
      return name;
    }).then((n) => ({ name: n, removed: true }));
  }

  /**
   * 状態を変える。scope はどの層の状態に書くか（account はアカウントの層のファイル（Skill もアカウントのものだけ）、host はこの PC。
   * 既定は Skill のある層）。null は、その層の欄を外す（上の層・既定を継ぐ）
   */
  function setState({ name, scope, on, places }) {
    return exclusive(async () => {
      checkName(name);
      const existing = (await all()).find((s) => s.name === name);
      if (!existing) throw Object.assign(new Error(t('plySkills.notFound')), { code: 'NOT_FOUND' });
      const layer = scope ?? existing.source;
      if (!LAYERS.includes(layer)) throw fail('scope');
      if (layer === 'account' && existing.source !== 'account') throw fail('scope');
      if (on !== undefined && on !== null && typeof on !== 'boolean') throw fail('invalid');
      await stateWrite(layer, name, { on, places: places === undefined || places === null ? places : checkPlaces(places) });
      return name;
    }).then(get);
  }

  /** この作業場所 cwd で渡す Skill（入っていて、場所が当たるもの） */
  async function catalog(cwd = null) {
    return (await all()).filter((s) => s.on && placesMatch(s.places, cwd));
  }

  return { roots, list: listed, get, save, remove, setState, catalog, files };
}

/**
 * このターンに渡す Skills の一覧（pleiad の指示と同じ形の項目。無ければ null）。
 * 名前・説明・SKILL.md の場所。渡す先のエージェントは能力の印 plyInstructions を持つものだけ（呼び出し側が supported で決める）
 */
export function skillsItem({ skills, locale }) {
  if (!skills?.length) return null;
  const clip = (s) => (s.length > CATALOG_DESCRIPTION ? `${s.slice(0, CATALOG_DESCRIPTION - 1)}…` : s);
  const lines = skills.map((s) => `- ${s.name}${s.description ? `: ${clip(s.description)}` : ''}\n  ${s.file}`);
  const name = agentT(locale, 'guide.names.plySkills');
  return { id: SKILLS_ID, name, target: 'all', agents: [...AGENTS], inserted: true,
    text: `${agentT(locale, 'guide.heading', { name })}\n${agentT(locale, 'guide.skills')}\n${lines.join('\n')}` };
}
