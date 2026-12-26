// bot の記憶（`memory`・`memory_log`・`memory_use`）を、前の形から正本へ移す元。読むだけで、元のファイルは変えない。
//
// 前の形:
//   <data>/memory/bots/<botId>.md    今の記憶。1 行 1 件で「- 本文 <!-- メタの JSON -->」。メタの無い・壊れた行は、人が書いた記憶
//   <data>/memory/log.jsonl          変更履歴 { rev, at, op, layer, id, text, by, … }。bot を 1 度でも消した人は、memory_state の memory.log にある
//   memory_state の memory.use       使った時刻（id → ms）
//   memory_state の memory.ownHost   このホストが前に印に使った hostId
// markdown と履歴が食い違う時は markdown が正しい。人が手で直した分は、最後の 1 回として人の変更の履歴に入れる。
// 何度読んでも同じ物を返す（途中で落ちた移行を、最初からやり直せるようにするため）。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { inWorkspace } from '../../../web/workspace-key.mjs';
import { BotStoreError, readOldBots } from '../../bots/store.mjs';
import { openData } from '../../data-schema.mjs';
import { memoryStateTable } from '../../db.mjs';
import { isAuthor, isId } from '../../channels/types.mjs';
import { ItemError } from '../../../relay/items/contract.mjs';
import { fingerprintOf, isHostMark, tagsOf } from '../../memory/store.mjs';

const HUMAN = Object.freeze({ kind: 'human' });
const timeOf = (value) => (Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(value))) : 0);
const missing = (error) => { if (error.code !== 'ENOENT') throw error; return null; };
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** 本文だけから決める id（メタの無い手書きの行用。同じ本文は同じ id なので、読むたびに変わらない） */
const derivedId = (layer, text) => `m_h${crypto.createHash('sha256').update(`${layer}\n${text}`).digest('hex').slice(0, 12)}`;

/** メタの JSON のうち、意味の分かっているキー。ほかは extraMeta に入れて残す */
const META_KEYS = new Set(['id', 'at', 'up', 'by', 'ob', 'why', 'src', 'k', 'w', 'st', 'tier', 'ws', 'use', 'org', 'exp', 'ref', 'scn', 'h']);

/** 1 層の markdown を読む。メタの無い・壊れた行は hadMeta: false（出どころ不明の人の記憶） */
function parseLayer(markdown, layer) {
  const entries = [];
  for (const line of markdown.split(/\r?\n/)) {
    const m = /^[-*]\s+(.*\S)\s*$/.exec(line);
    if (!m) continue;
    let body = m[1];
    let meta = null;
    const open = body.lastIndexOf('<!--');
    if (open >= 0 && /-->$/.test(body)) {
      const inner = /^<!--\s*([\s\S]*?)\s*-->$/.exec(body.slice(open))?.[1] ?? '';
      try { const parsed = JSON.parse(inner); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) meta = parsed; } catch { /* 壊れたメタは本文だけ残す */ }
      body = body.slice(0, open);
    }
    const text = body.trim();
    if (!text) continue;
    const id = isId(meta?.id, 'memory') ? meta.id : derivedId(layer, text);
    const extra = meta ? Object.fromEntries(Object.entries(meta).filter(([key]) => !META_KEYS.has(key))) : {};
    entries.push({
      id, layer, text,
      ...(typeof meta?.why === 'string' && meta.why ? { why: meta.why } : {}),
      sources: Array.isArray(meta?.src) ? meta.src.filter((s) => s && typeof s === 'object') : [],
      at: Number.isFinite(meta?.at) ? meta.at : 0,
      updatedAt: Number.isFinite(meta?.up) ? meta.up : Number.isFinite(meta?.at) ? meta.at : 0,
      by: isAuthor(meta?.by) ? meta.by : { kind: 'human' },
      ...(isAuthor(meta?.ob) ? { origBy: meta.ob } : {}),
      ...(isHostMark(meta?.h) ? { hostId: meta.h } : {}),
      ...tagsOf({ kind: meta?.k, weight: meta?.w, status: meta?.st, tier: meta?.tier, workspace: meta?.ws,
        use: meta?.use, org: meta?.org, expires: meta?.exp, ref: meta?.ref, scene: meta?.scn }),
      ...(Object.keys(extra).length ? { extraMeta: extra } : {}),
      hadMeta: Boolean(meta),
    });
  }
  return entries;
}

/** 前の形の 1 件 → 正本の中身。覚えたホストの印が無くても、AI・bot が書いた物と作業場所の付いた物は、このホストの物 */
function dataOf(layer, entry, { hostId, ownHosts, team }) {
  const { id: _id, layer: _layer, hadMeta: _hadMeta, hostId: mark, ...rest } = entry;
  const local = team || Boolean(rest.workspace) || rest.by?.kind !== 'human' || (rest.origBy && rest.origBy.kind !== 'human');
  const h = mark && !ownHosts.has(mark) ? mark : mark || local ? hostId : null;
  return { ...rest, botId: layer, at: timeOf(rest.at), updatedAt: timeOf(rest.updatedAt), ...(h ? { h } : {}) };
}

/** 履歴（古い順）・使った時刻・前の印 */
async function readState(dataDir) {
  const records = [];
  let uses = {}, ownHosts = new Set();
  if (await fs.access(path.join(dataDir, 'pleiad.db')).then(() => true, missing)) {
    const handle = openData(dataDir);
    try {
      const table = memoryStateTable(handle.db);
      if (table.get('memory.log.meta', 'migrated') === true) records.push(...Object.values(table.ofKind('memory.log')));
      uses = table.ofKind('memory.use');
      ownHosts = new Set(Object.keys(table.ofKind('memory.ownHost')));
    } finally { handle.release(); }
  }
  records.sort((a, b) => a.rev - b.rev);
  // DB へ移した後に残っていたファイルは、もう入っている行を除いて足す
  const held = new Set(records.map((record) => JSON.stringify(record)));
  for (const line of (await fs.readFile(path.join(dataDir, 'memory', 'log.jsonl'), 'utf8').catch(missing) ?? '').split('\n')) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }   // 空の行と、書きかけで落ちた最後の行
    const key = JSON.stringify(record);
    if (!Number.isInteger(record?.rev) || held.has(key)) continue;
    held.add(key);
    records.push(record);
  }
  return { records: records.filter((record) => record.op && typeof record.op === 'string' && record.id && typeof record.id === 'string'), uses, ownHosts };
}

/** 1 体の markdown。時刻の無い行は、ファイルを最後に直した時刻にする */
async function readRows(dataDir, layer) {
  const file = path.join(dataDir, 'memory', 'bots', `${layer}.md`);
  const raw = await fs.readFile(file, 'utf8').catch(missing);
  if (raw === null) return { rows: new Map(), savedAt: 0 };
  const savedAt = timeOf((await fs.stat(file)).mtimeMs);
  const rows = new Map();
  for (const row of parseLayer(raw, layer)) if (!rows.has(row.id)) rows.set(row.id, row.hadMeta ? row : { ...row, at: savedAt, updatedAt: savedAt });
  return { rows, savedAt };
}

/**
 * @param {string} dataDir
 * @param {{ hostId: string, workspaceId?: string|null }} o workspaceId … このワークスペースの bot の記憶だけを返す（null は個人）
 * @returns {Promise<import('../../../relay/items/contract.mjs').Write[]>} bot と同じ回に書く。もう無い bot の分は返さない（元のファイルに残る）
 */
export async function readOld(dataDir, { hostId, workspaceId = null }) {
  if (workspaceId !== null && !isHostMark(hostId)) throw new ItemError('OFFLINE');
  const bots = (await readOldBots(dataDir)).filter((bot) => !bot.plain);
  if (bots.some((bot) => bot.workspaceUnavailable)) throw new BotStoreError('BOTS_UNREADABLE', 'bots.workspaces.json could not be read');
  const { records, uses, ownHosts } = await readState(dataDir);
  const host = { hostId, ownHosts, team: workspaceId !== null };

  // 手でほかの bot の markdown へ写した行は、同じ id が 2 つになる。後の方に新しい id を付ける
  const layers = new Map(), owner = new Map(), renamed = new Map(), usedAt = new Map();
  for (const layer of bots.map((bot) => bot.id).sort(byName)) {
    const { rows, savedAt } = await readRows(dataDir, layer);
    const own = new Map();
    for (const [id, row] of rows) {
      const next = owner.has(id) ? derivedId(layer, id) : id;
      if (next !== id) renamed.set(`${layer}\n${id}`, next);
      owner.set(next, layer);
      own.set(next, row);
      if (Number.isFinite(uses[id])) usedAt.set(next, timeOf(uses[id]));
    }
    layers.set(layer, { rows: own, savedAt });
  }

  const history = records.map((record) => ({ record, layer: record.layer, id: renamed.get(`${record.layer}\n${record.id}`) ?? record.id }));
  const last = new Map(history.map((item) => [item.id, item]));
  // 夜の整理は、履歴を書いてから markdown を書いていた。その間に落ちた 1 件は、起きなかった事にする
  const unfinished = ({ record, layer, id }) => {
    if (!record.runId || last.get(id)?.record !== record || !layers.has(layer)) return false;
    const row = layers.get(layer).rows.get(id);
    if (record.op === 'add') return !row;
    if (record.op !== 'edit' || !row || !record.before || !record.after) return false;
    const now = dataOf(layer, row, host);
    return isDeepStrictEqual(now, dataOf(layer, record.before, host)) && !isDeepStrictEqual(now, dataOf(layer, record.after, host));
  };
  const kept = history.filter((item) => !unfinished(item));
  const known = new Map();
  const marks = new Map();
  for (const item of kept) {
    const { record, layer, id } = item;
    if (record.op === 'forget') known.delete(id); else known.set(id, item);
    // 忘れた記憶の印は履歴に残った最後の写しから取る。今もある物は下で本文の印に合わせる。
    const saved = record.entry ?? record.after;
    if (saved) marks.set(id, dataOf(layer, saved, host).h);
  }

  const out = [];
  const log = ({ record, layer, id }) => {
    const { rev, layer: _layer, ...rest } = record;
    const snapshots = Object.fromEntries(['entry', 'before', 'after'].filter((key) => rest[key]).map((key) => [key, dataOf(layer, rest[key], host)]));
    const h = marks.get(id);
    // oldRev は、前の版の会話が「どこまで渡したか」を覚えている番号
    out.push({ kind: 'memory_log', id: `l_${crypto.createHash('sha256').update(JSON.stringify([layer, record])).digest('hex').slice(0, 24)}`, base: 0,
      data: { ...rest, id, botId: layer, at: timeOf(rest.at), ...(Number.isInteger(rev) ? { oldRev: rev } : {}), ...snapshots, ...(h ? { h } : {}) } });
  };
  const wanted = new Set(bots.filter((bot) => inWorkspace(bot, workspaceId)).map((bot) => bot.id));
  for (const layer of wanted) for (const [id, row] of layers.get(layer).rows) {
    const data = dataOf(layer, row, host);
    marks.set(id, data.h);
    out.push({ kind: 'memory', id, base: 0, data });
    if (usedAt.has(id)) out.push({ kind: 'memory_use', id, base: 0, data: { botId: layer, at: usedAt.get(id), ...(data.h ? { h: data.h } : {}) } });
  }
  // 履歴は古い順。置き場の番号も、この順に付く
  for (const item of kept) if (wanted.has(item.layer)) log(item);
  let oldRev = records.reduce((max, { rev }) => Math.max(max, rev), 0);
  for (const layer of wanted) {
    const { rows, savedAt } = layers.get(layer);
    const byHand = (op, id, text, rest = {}) => log({ layer, id, record: { rev: ++oldRev, op, id, at: savedAt, text, fp: fingerprintOf(text), by: HUMAN, ...rest } });
    for (const [id, { text }] of rows) {
      const before = known.get(id);
      if (!before) byHand('add', id, text);
      else if (before.record.text !== text || before.layer !== layer) byHand('edit', id, text);
    }
    for (const [id, item] of known) {
      if (item.layer !== layer || rows.has(id)) continue;
      const { text = '', after } = item.record;
      if (text) byHand('forget', id, text, { entry: after ?? { text, sources: [], at: 0, updatedAt: savedAt, by: HUMAN } });
    }
  }
  return out;
}
