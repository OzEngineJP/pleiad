// Plus の同期で運ぶもの。項目の論理名と、この PC の実体の対応。
//
//   settings/<key>              defineSetting の設定のうち、アカウントの範囲に置けて sync のもの（値は JSON。既定の値のままのものは項目にしない）
//   skills/pleiad/<相対パス>      <data>/skills/ の下
//   secrets/<sec-id>            秘密情報と変数のアカウントの層の 1 項目（core/secrets.mjs の accountSync。台帳の欄と値を 1 つの JSON にしたもの）。
//                               ファイルは持たない（読み書きは accountSync を通す）。値を読めない項目（held）・別のアカウントに結ばれた台帳（heldAll）は
//                               上げず、消した印も上げない（scan の secretsHold。engine.mjs が見る）
//
// 前の版は skills/claude（~/.claude/skills）・skills/agents（~/.agents/skills）・instructions/*（全体の指示ファイル）も運んでいた。
// それらの論理名は読まない（parseLogicalPath が null）。受けず・消した印を上げず・手元から消さない（engine.mjs の冒頭）。
//
// 入れないもの: 秘密の置き場の名前（*secret*・api-keys.json など）・.env*・.git/・node_modules/・__pycache__/・ログ・バックアップ・
// 文脈のキャッシュ・1MB を超えるファイル・リンク（symlink・ReparsePoint）とその先。
// 秘密情報のファイル（secrets*.json・secret-values.json）は運ばない。アカウントの層は上の secrets/<sec-id> の口だけで運ぶ。
// 中身はバイト列のまま運ぶ（改行・文字コード・BOM を変えない）。
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from '../../atomic-file.mjs';
import { SECRET_ITEM_ID } from '../../secrets.mjs';

/** 1 項目の平文の中身の上限（これを超えるファイルは運ばない） */
export const ITEM_LIMIT_BYTES = 1024 * 1024;
/** 運ぶ skill の置き場（論理名の 2 段目） */
export const SKILL_SOURCES = ['pleiad'];

const SETTING_KEY_RX = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)*$/;
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', 'logs', 'backups', 'context-snapshots']);
const NEVER_NAMES = new Set(['api-keys.json', 'claude-accounts.json', 'compat-endpoints.json', 'context-scans.json']);
const WINDOWS_DEVICE_RX = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/** 名前（パスの 1 段）が運ばないものか。秘密・.env・ログ・バックアップ・文脈のキャッシュ・DB など */
export function skippedName(name) {
  const lower = String(name).toLowerCase();
  return SKIP_DIRS.has(lower) || NEVER_NAMES.has(lower) || lower.startsWith('.env') || lower.includes('secret')
    || lower.startsWith('handoff-') || lower.startsWith('pleiad.db') || lower.endsWith('.log') || lower.endsWith('.bak');
}

/** 1 段の名前として、どの OS でも書ける形か */
const safeSegment = s => s !== '' && s !== '.' && s !== '..' && !/[<>:"|?*\\/\u0000-\u001f]/.test(s) && !/[. ]$/.test(s) && !WINDOWS_DEVICE_RX.test(s);

/**
 * 論理名を読む。形が違う（..・絶対パス・\・表に無い頭・運ばない名前・前の版だけが運んでいた置き場）なら null。
 * @returns {{ kind: 'setting', key: string } | { kind: 'skill', source: string, rel: string[] } | { kind: 'secret', id: string } | null}
 */
export function parseLogicalPath(p) {
  if (typeof p !== 'string' || !p || p.length > 1024 || p.startsWith('/') || p.includes('\\')) return null;
  const parts = p.split('/');
  if (parts[0] === 'settings') return parts.length === 2 && SETTING_KEY_RX.test(parts[1]) ? { kind: 'setting', key: parts[1] } : null;
  if (parts[0] === 'secrets') return parts.length === 2 && SECRET_ITEM_ID.test(parts[1]) ? { kind: 'secret', id: parts[1] } : null;
  if (!parts.every(safeSegment)) return null;
  if (parts[0] === 'skills' && parts.length >= 3 && SKILL_SOURCES.includes(parts[1]) && !parts.slice(2).some(skippedName)) {
    return { kind: 'skill', source: parts[1], rel: parts.slice(2) };
  }
  return null;
}

const isLink = st => st?.isSymbolicLink() === true;
const lstat = p => fs.lstat(p).catch(() => null);

/**
 * @param {object} o
 * @param {string} o.dataDir  Pleiad の設定の置き場（<data>）
 * @param {object|null} [o.settings] 設定の口（settings.mjs の createSyncSettings）:
 *   list(): Promise<[{ key, value }]>（運ぶ設定のうちアカウントの範囲で既定でないもの）、write(key, value): Promise<boolean>、
 *   reset(key): Promise<boolean>（アカウントの範囲から外す）、has(key): boolean（運ぶ設定か）
 * @param {object|null} [o.accountSecrets] 秘密情報のアカウントの層の口（core/secrets.mjs の accountSync）:
 *   scan(uid) → { items: [{ id, content, mtimeMs }], held: [id], heldAll, canApply, missing }、
 *   apply(id, content, mtime, uid): Promise<boolean>、remove(id, uid): Promise<boolean>。無ければ secrets/ を運ばない
 * @param {() => string|null} [o.uid] 今の Plus のアカウント（アカウントの層の台帳を結ぶ）
 * @param {(line: string) => void} [o.log]
 */
export function createSyncTargets({ dataDir, settings = null, accountSecrets = null, uid = () => null, log = () => {} }) {
  const skillRoots = { pleiad: path.join(dataDir, 'skills') };

  /** 論理名 → 手元のファイル（設定・形の違うものは null） */
  function localFile(logical) {
    const p = parseLogicalPath(logical);
    if (p?.kind === 'skill') return path.join(skillRoots[p.source], ...p.rel);
    return null;
  }

  /** 運ぶ論理名か（形が合い、設定なら運ぶ設定、秘密情報なら口がある）。受ける・消した印を上げる・覚えを残すのは、これが true のものだけ */
  function carried(logical) {
    const p = parseLogicalPath(logical);
    if (!p) return false;
    if (p.kind === 'setting') return Boolean(settings?.has(p.key));
    if (p.kind === 'secret') return Boolean(accountSecrets);
    return true;
  }

  async function readFile(file) {
    const st = await lstat(file);
    if (!st?.isFile() || isLink(st) || st.size > ITEM_LIMIT_BYTES) return null;
    const content = await fs.readFile(file).catch(() => null);
    return content && content.length <= ITEM_LIMIT_BYTES ? { content, mtimeMs: st.mtimeMs } : null;
  }

  async function walk(root, prefix, out) {
    const st = await lstat(root);
    if (!st?.isDirectory() || isLink(st)) return;   // 置き場自体がリンクなら運ばない（リンクの先へ書かない）
    const stack = [[root, []]];
    while (stack.length) {
      const [dir, rel] = stack.pop();
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (skippedName(e.name) || !safeSegment(e.name)) continue;
        const full = path.join(dir, e.name);
        const est = await lstat(full);
        if (!est || isLink(est)) continue;
        if (est.isDirectory()) stack.push([full, [...rel, e.name]]);
        else if (est.isFile()) {
          const logical = `${prefix}${[...rel, e.name].join('/')}`;
          if (!parseLogicalPath(logical)) continue;
          const got = await readFile(full);
          if (got) out.set(logical, { kind: 'file', ...got });
        }
      }
    }
  }

  /**
   * 手元の今の中身を全部読む。Map<論理名, { kind: 'file'|'setting'|'secret', content: Buffer, mtimeMs: number|null }>
   * 設定を読めない（list が投げた）ときは投げる（設定が消えたと見て消した印を上げないように、回ごと止める）。
   * 秘密情報の口があれば、Map に secretsHold（{ heldAll, held: Set<論理名>, canApply, missing }）を付ける。
   * 口が投げたら、どの秘密情報も上げず・消した印も上げない（heldAll）
   */
  async function scan() {
    const out = new Map();
    if (settings) {
      for (const { key, value } of await settings.list()) {
        const logical = `settings/${key}`;
        if (!parseLogicalPath(logical) || value === undefined) continue;
        const content = Buffer.from(JSON.stringify(value), 'utf8');
        if (content.length <= ITEM_LIMIT_BYTES) out.set(logical, { kind: 'setting', content, mtimeMs: null });
      }
    }
    for (const source of SKILL_SOURCES) await walk(skillRoots[source], `skills/${source}/`, out);
    if (accountSecrets) {
      let got = null;
      try { got = await accountSecrets.scan(uid()); }
      catch { log('sync: account secrets unreadable'); }
      const held = new Set((got?.held ?? []).map(id => `secrets/${id}`));
      for (const { id, content, mtimeMs } of got?.items ?? []) {
        const logical = `secrets/${id}`;
        if (parseLogicalPath(logical) && content.length <= ITEM_LIMIT_BYTES) out.set(logical, { kind: 'secret', content, mtimeMs });
        else held.add(logical);
      }
      out.secretsHold = { heldAll: !got || got.heldAll === true, held, canApply: got?.canApply === true, missing: got?.missing === true };
    }
    return out;
  }

  /** 書く先のファイルと、その上の段（置き場の根まで）にリンクが無いか。リンクがあれば書かない */
  async function writable(logical) {
    const p = parseLogicalPath(logical);
    const file = localFile(logical);
    if (!file) return null;
    const st = await lstat(file);
    if (st && (isLink(st) || !st.isFile())) return null;
    let dir = skillRoots[p.source];
    for (const seg of ['', ...p.rel.slice(0, -1)]) {
      dir = seg ? path.join(dir, seg) : dir;
      const dst = await lstat(dir);
      if (dst && (isLink(dst) || !dst.isDirectory())) return null;
    }
    return file;
  }

  /**
   * 受けた中身を手元に書く。書けたら true。設定は normalize → write を通し、落ちたら false（呼び出し側がログに出す）
   * @param {string} logical @param {Buffer} content @param {string|number|Date} mtime
   */
  async function write(logical, content, mtime) {
    const p = parseLogicalPath(logical);
    if (!p || content.length > ITEM_LIMIT_BYTES) return false;
    if (p.kind === 'setting') {
      if (!settings?.has(p.key)) return false;
      let value;
      try { value = JSON.parse(content.toString('utf8')); } catch { return false; }
      return settings.write(p.key, value);
    }
    if (p.kind === 'secret') return accountSecrets ? accountSecrets.apply(p.id, content, mtime, uid()) : false;
    const file = await writable(logical);
    if (!file) { log(`sync: skipped a link target (${p.kind})`); return false; }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, content);
    const when = new Date(mtime);
    if (Number.isFinite(when.getTime())) await fs.utimes(file, when, when).catch(() => {});
    return true;
  }

  /** 手元から消す（設定はアカウントの範囲から外す）。消せた・もう無いなら true。運ばない論理名は消さない */
  async function remove(logical) {
    const p = parseLogicalPath(logical);
    if (!p) return false;
    if (p.kind === 'setting') return settings?.has(p.key) ? settings.reset(p.key) : false;
    if (p.kind === 'secret') return accountSecrets ? accountSecrets.remove(p.id, uid()) : false;
    const file = await writable(logical);
    if (!file) return false;
    await fs.rm(file, { force: true });
    // 空になったフォルダーを、置き場の根の手前まで畳む
    const root = skillRoots[p.source];
    for (let dir = path.dirname(file); dir.length > root.length && dir.startsWith(root); dir = path.dirname(dir)) {
      const left = await fs.readdir(dir).catch(() => null);
      if (!left || left.length) break;
      await fs.rmdir(dir).catch(() => {});
    }
    return true;
  }

  /** fs.watch を張る場所（skill の置き場を再帰で） */
  function watchPlan() {
    return SKILL_SOURCES.map(source => ({ dir: skillRoots[source], recursive: true, name: null }));
  }

  return { scan, write, remove, localFile, watchPlan, parse: parseLogicalPath, carried, skillRoots, hasSetting: key => Boolean(settings?.has(key)) };
}
