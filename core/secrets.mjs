// 秘密情報と変数（設定 › 秘密情報と変数、docs/specs/host.md）。
//
// 人が預けた値を、AI が人の代わりに使えるようにする。使い道は 3 つで、登録しただけではどこにも渡さない（使い道を選ぶ操作が同意）。
//   - 環境変数として渡す（名前と渡す場所。会話のシェルにだけ入る。core/server.mjs の secretsRuntimeFor）
//   - サイトで入力する（ログイン情報。Pleiad が会話の Chrome のタブの origin を確かめて入れる。core/secret-fill.mjs）
//   - Pleiad の機能（API キーの uses・接続先の keyRef。core/api-keys.mjs のまま）
//
// 保存する層は 2 つ（同じ名前なら小さい範囲が勝つ: アカウント < この PC）。渡す場所（フォルダー）は層とは別に、項目ごとに持つ。
//   この PC（host）     <data>/secrets.json          { version, items: [...], keyUses: { <API キーの id>: { env, note } } }
//   アカウント（account）<data>/secrets-account.json  { version, owner: <Plus の uid>|null, items: [...] }
//     Plus の同期（core/plus/sync/targets.mjs の secrets/<id>）で、PC の鍵で包んだ暗号文としてほかの PC へ運ぶ。
//     owner は台帳を結んだアカウント。別のアカウントで同期しているあいだは上げも受けもしない（上の accountSync）
//   値は <data>/secret-values.json（core/secret-store.mjs）。この PC の層は item:<id>（{ value } か { password }）、
//   アカウントの層は account:<id>（{ value|password, salt }。salt は同期の中身の指紋を当てられないための乱数で、同期で一緒に運ぶ）
// API キーは秘密情報の種類の 1 つ（kind: apiKey）として一覧（list の rows）に並べる。値・提供元・uses と、印は
// 台帳（api-keys.json）に置いたまま変えない（古い版の core/api-keys.mjs・core/secrets.mjs が読めないものを書かない）。
// API キーの使い道（環境変数・メモ）はこの PC の層の keyUses に id で持つ。
//
// 値は返り値・ログ・エラー文に出さない（変数の値だけは画面に出す）。値を読むのは、ターンの env を組むとき・サイトに入力するとき・
// 伏せる値の一覧を作るとき・アカウントの層を同期で上げる中身（暗号化する前の平文）を組むとき・層を移すときだけ。
// AI（by: 'ai'）はアカウントの層の項目を作れず・変えられず・消せず、ほかの層へ移せない。アカウントの層の名前を隠す使い道も作れない。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeAtomic } from './atomic-file.mjs';
import { t } from './i18n.mjs';

export const VALUE_PREFIX = 'item:';
/** アカウントの層の値のエントリ */
export const ACCOUNT_VALUE_PREFIX = 'account:';
/** 保存する層（後ろほど範囲が小さく、同じ名前なら勝つ） */
export const LAYERS = Object.freeze(['account', 'host']);
export const KINDS = Object.freeze(['login', 'secret', 'var']);
export const MAX_ITEMS = 500;
export const MAX_LABEL = 60;
export const MAX_NOTE = 300;
export const MAX_SITES = 20;
export const MAX_FOLDERS = 20;
export const MAX_VALUE = 16000;
export const MAX_USERNAME = 200;
/** 項目の id（同期の論理名 secrets/<id> にも使う） */
export const SECRET_ITEM_ID = /^sec-[a-f0-9]{12}$/;
const ID = SECRET_ITEM_ID;
const KEY_ID = /^key-[a-f0-9]{12}$/;
const SALT = /^[a-f0-9]{32}$/;
const SALT_BYTES = 16;
const RANK = { account: 1, host: 2 };
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/**
 * 使えない名前。Pleiad 自身が渡すもの（会話の CLI・ブラウザー・起動の変数）と、上書きすると CLI が動かなくなるものだけ。
 * ANTHROPIC_*・OPENAI_* などは断らない（シェルにだけ渡すので、エージェントの CLI 本体の認証は替わらない）。
 * Windows の環境変数は大文字小文字を区別しないので、比べるときは大文字にする
 */
const RESERVED_EXACT = new Set(['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'COMSPEC', 'ELECTRON_RUN_AS_NODE', 'CLAUDE_ENV_FILE']);
const RESERVED_PREFIXES = ['AGENT_HOST_', 'PLEIAD_', 'PLY_', 'AGENT_BROWSER_'];
export function reservedEnvName(name) {
  const upper = String(name ?? '').toUpperCase();
  return RESERVED_EXACT.has(upper) || RESERVED_PREFIXES.some(p => upper.startsWith(p));
}

/** 名前が秘密らしいか（.env の取り込みで、最初から秘密に付ける） */
export const looksSecret = name => /KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE/i.test(String(name ?? ''));

/**
 * code: INVALID / NOT_FOUND / RESERVED_NAME / DUPLICATE_NAME / TOO_MANY / FILE_BROKEN / ACCOUNT_FILE_BROKEN / NOT_ALLOWED / KEY_NOT_FOUND /
 * ACCOUNT_ITEM（AI がアカウントの層に触れた）/ VALUE_UNREADABLE（層を移す値を読めない）/
 * LEAVES_ACCOUNT（アカウントの層からこの PC の層へ移すのに、ほかの PC から消えることを確かめた印が無い）
 */
export class SecretsError extends Error {
  // i18n-dynamic: secrets.errors.
  constructor(code, params) { super(t(`secrets.errors.${code}`, params)); this.code = code; }
}

const iso = ms => new Date(ms).toISOString();
const emptyHost = () => ({ version: 1, items: [], keyUses: {} });
const emptyAccount = () => ({ version: 1, owner: null, items: [] });
const text = (value, max) => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max);

/** 秘密の値の形。空・長すぎる・NUL を含むものは断る（改行や空白は値の一部として残す） */
export function normalizeSecretValue(value) {
  if (typeof value !== 'string') return null;
  if (!value || value.length > MAX_VALUE || value.includes('\0')) return null;
  return value;
}

/** サイトの書き方（https://example.com/login・example.com・*.example.com）をホストにする。読めなければ null */
export function normalizeSite(value) {
  let s = String(value ?? '').trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith('*.')) s = s.slice(2);
  try { if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = new URL(s).hostname; } catch { return null; }
  s = s.replace(/\/.*$/, '').replace(/:\d+$/, '').replace(/\.$/, '');
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(s) && s.length <= 253 ? s : null;
}

/** origin（https://www.example.com）が、登録したサイト（example.com）に合うか。https で、ホストが同じかそのサブドメイン */
export function siteMatches(sites, origin) {
  let url;
  try { url = new URL(origin); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  return (sites ?? []).find(site => host === site || host.endsWith('.' + site)) ?? null;
}

/**
 * フォルダーの書き方をそろえる（区切りは /、末尾の / は外す。Windows は大文字小文字を区別しないので、比べるときは小文字）。
 * Windows のドライブの根（C:\）は C: になるので、読み直したときに C: もドライブの根として受ける
 */
export function normalizeFolder(value) {
  const s = String(value ?? '').trim();
  if (path.sep === '\\' && /^[A-Za-z]:$/.test(s)) return s;
  if (!s || s.length > 1024 || !path.isAbsolute(s)) return null;
  return path.resolve(s).replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}
/**
 * アカウントの層のフォルダー（ほかの PC・OS から届く）。この PC の OS に依らずにそろえる:
 * ドライブ（C:/…・C:）と UNC（//server/share）は Windows の形、/ で始まるものは POSIX の形。相対・そのほかは null
 */
export function normalizeAnyFolder(value) {
  const s = String(value ?? '').trim();
  if (!s || s.length > 1024) return null;
  if (/^[A-Za-z]:$/.test(s)) return s;
  let out;
  if (/^[A-Za-z]:[\\/]/.test(s) || /^[\\/]{2}[^\\/]/.test(s)) out = path.win32.resolve(s);
  else if (s.startsWith('/')) out = path.posix.resolve(s);
  else return null;
  return out.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}
const folderNorm = layer => (layer === 'account' ? normalizeAnyFolder : normalizeFolder);
const folderKey = (folder, platform) => (platform === 'win32' ? folder.toLowerCase() : folder);
/** dir が folder そのものか、その中か */
export function inFolder(dir, folder, platform = process.platform) {
  if (!dir) return false;
  const d = folderKey(dir, platform), f = folderKey(folder, platform);
  return d === f || d.startsWith(f.endsWith('/') ? f : f + '/');
}

/** 渡す場所（scope）の形: 'all' か { folders: [...] }。norm はフォルダーのそろえ方（層ごと） */
export function normalizeScope(value, norm = normalizeFolder) {
  if (value === 'all' || value == null) return 'all';
  const folders = [...new Set((Array.isArray(value?.folders) ? value.folders : []).map(f => norm(f)).filter(Boolean))].slice(0, MAX_FOLDERS);
  return folders.length ? { folders } : null;
}

/** 環境変数の使い道（{ name, scope }）を整える。null は使わない。形が違えば例外 */
export function normalizeEnv(value, norm = normalizeFolder) {
  if (value == null || value === false) return null;
  const name = String(value.name ?? '').trim();
  if (!ENV_NAME.test(name)) throw new SecretsError('INVALID_NAME', { name });
  if (reservedEnvName(name)) throw new SecretsError('RESERVED_NAME', { name });
  const scope = normalizeScope(value.scope ?? 'all', norm);
  if (!scope) throw new SecretsError('INVALID_SCOPE');
  return { name, scope };
}

function cleanItem(raw, layer = 'host') {
  if (!ID.test(raw?.id ?? '') || !KINDS.includes(raw.kind) || typeof raw.label !== 'string') return null;
  let env = null;
  try { env = raw.env ? normalizeEnv(raw.env, folderNorm(layer)) : null; } catch { env = null; }
  return {
    id: raw.id, kind: raw.kind, label: text(raw.label, MAX_LABEL), note: text(raw.note, MAX_NOTE),
    ...(raw.kind === 'login' ? { username: text(raw.username, MAX_USERNAME) } : {}),
    ...(raw.kind === 'var' ? { value: typeof raw.value === 'string' ? raw.value.slice(0, MAX_VALUE) : '' } : {}),
    sites: raw.kind === 'login' ? [...new Set((Array.isArray(raw.sites) ? raw.sites : []).map(normalizeSite).filter(Boolean))].slice(0, MAX_SITES) : [],
    env,
    lastUse: raw.lastUse && typeof raw.lastUse === 'object' && typeof raw.lastUse.at === 'string'
      ? { at: raw.lastUse.at, sessionId: typeof raw.lastUse.sessionId === 'string' ? raw.lastUse.sessionId : null, site: typeof raw.lastUse.site === 'string' ? raw.lastUse.site : null } : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    by: raw.by === 'ai' ? 'ai' : 'human',
  };
}

function clean(raw) {
  if (raw?.version !== 1 || !Array.isArray(raw.items)) throw new Error('bad');
  const items = raw.items.map(i => cleanItem(i, 'host')).filter(Boolean).slice(0, MAX_ITEMS);
  const keyUses = {};
  for (const [id, use] of Object.entries(raw.keyUses ?? {})) {
    if (!KEY_ID.test(id)) continue;
    let env = null;
    try { env = use?.env ? normalizeEnv(use.env) : null; } catch { env = null; }
    const note = text(use?.note, MAX_NOTE);
    if (env || note) keyUses[id] = { env, note };
  }
  return { version: 1, items, keyUses };
}
function cleanAccount(raw) {
  if (raw?.version !== 1 || !Array.isArray(raw.items)) throw new Error('bad');
  const seen = new Set();
  const items = raw.items.map(i => cleanItem(i, 'account')).filter(i => i && !seen.has(i.id) && seen.add(i.id)).slice(0, MAX_ITEMS);
  return { version: 1, owner: typeof raw.owner === 'string' && raw.owner ? raw.owner : null, items };
}

const sameScope = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** 同じ名前の環境変数の渡す場所が重なるか（すべて同士・同じフォルダーを含む）。同じ層の中の重なり */
function scopesOverlap(a, b, platform) {
  if (a === 'all' || b === 'all') return a === 'all' && b === 'all';
  return a.folders.some(f => b.folders.some(g => folderKey(f, platform) === folderKey(g, platform)));
}
/** 2 つの渡す場所に、両方が渡る場所があるか（すべてはどこにでも、フォルダーは中か外か）。層をまたいだ上書きを見る */
function scopesMeet(a, b, platform) {
  if (a === 'all' || b === 'all') return true;
  return a.folders.some(f => b.folders.some(g => inFolder(f, g, platform) || inFolder(g, f, platform)));
}
const itemMtime = item => Date.parse(item.updatedAt ?? item.createdAt ?? '') || 0;

/**
 * 同期で運ぶ中身（暗号化する前の平文。core/plus/sync/engine.mjs が PC の鍵で包む）。キーの順を決めて、同じ項目は同じバイト列にする。
 * 最後に使った時刻（lastUse）・更新の時刻（updatedAt。同期の mtime で運ぶ）は入れない
 */
function syncContent(item, secret) {
  const body = {
    v: 1, kind: item.kind, label: item.label, note: item.note,
    ...(item.kind === 'login' ? { username: item.username, sites: item.sites } : {}),
    ...(item.kind === 'var' ? { value: item.value } : {}),
    env: item.env, createdAt: item.createdAt, by: item.by,
    ...(item.kind !== 'var' ? { secret: secret.value, salt: secret.salt } : {}),
  };
  return Buffer.from(JSON.stringify(body), 'utf8');
}

/**
 * @param {object} o
 * @param {string} o.dataDir
 * @param {ReturnType<import('./secret-store.mjs').createSecretStore>} o.values  secret-values.json
 * @param {() => object|null} [o.apiKeys]  core/api-keys.mjs（API キーの名前・値。遅れて結ぶ）
 * @param {(cwd: string) => Promise<string|null>} [o.repoRoot]  cwd の git の本体のフォルダー（worktree なら元のリポジトリ）。無ければ null
 * @param {() => string|null} [o.accountUid]  今の Plus のアカウントの uid（アカウントの層を結ぶ。無ければ null）
 * @param {(change: object) => void} [o.onChange]  { items?, keyUses?, layers: ['host'|'account'], use?, synced? }
 */
export function createSecrets({ dataDir, values, apiKeys = () => null, repoRoot = async () => null, accountUid = () => null,
  now = Date.now, log = () => {}, onChange = () => {}, platform = process.platform, placeWaitMs = 3_000,
  readFile = file => fs.readFile(file, 'utf8') }) {
  const L = {
    host: { file: path.join(dataDir, 'secrets.json'), state: emptyHost(), broken: false, missing: true, empty: emptyHost, clean, brokenCode: 'FILE_BROKEN' },
    account: { file: path.join(dataDir, 'secrets-account.json'), state: emptyAccount(), broken: false, missing: true, empty: emptyAccount, clean: cleanAccount, brokenCode: 'ACCOUNT_FILE_BROKEN' },
  };
  let initPromise = null;
  let queue = Promise.resolve();
  let maskCache = null;   // 伏せる値の一覧（変わったら捨てる）
  const serial = fn => { const run = queue.catch(() => {}).then(fn); queue = run; return run; };
  const emit = async change => {
    maskCache = null;
    try { await onChange(change); } catch (e) { log('secrets.on_change_failed', { code: String(e?.code ?? e?.name ?? '') }); }
  };
  const keys = () => apiKeys?.() ?? null;
  const uidNow = () => { try { return accountUid?.() ?? null; } catch { return null; } };

  async function load(layer) {
    const l = L[layer];
    try { return { state: l.clean(JSON.parse(await readFile(l.file))), missing: false }; }
    catch (e) {
      if (e.code === 'ENOENT') return { state: l.empty(), missing: true };
      // 壊れた台帳を黙って空で上書きしない
      throw new SecretsError(l.brokenCode);
    }
  }
  async function save(layer, state) {
    const l = L[layer];
    await fs.mkdir(dataDir, { recursive: true });
    await writeAtomic(l.file, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
    l.missing = false;
  }
  const mutate = (layer, fn) => serial(async () => {
    const l = L[layer];
    // 保存に失敗した変更を、並行する読み取りが覚えないようにする。
    const next = structuredClone(l.state);
    const out = await fn(next);
    await save(layer, next);
    l.state = next;
    return out;
  });
  async function init() {
    for (const layer of LAYERS) {
      try { const r = await load(layer); L[layer].state = r.state; L[layer].missing = r.missing; }
      catch (e) { L[layer].state = L[layer].empty(); L[layer].broken = true; log('secrets.state_unreadable', { layer, code: String(e?.code ?? '') }); }
    }
  }
  const ensure = () => (initPromise ??= init());
  async function writable(layer) {
    await ensure();
    if (L[layer].broken) throw new SecretsError(L[layer].brokenCode);
  }
  const checkLayer = layer => { if (!LAYERS.includes(layer)) throw new SecretsError('INVALID'); };
  /** id の項目と層（無ければ null） */
  function locate(id) {
    for (const layer of ['host', 'account']) {
      const item = L[layer].state.items.find(i => i.id === id);
      if (item) return { layer, item };
    }
    return null;
  }
  const need = id => { const got = locate(String(id ?? '')); if (!got) throw new SecretsError('NOT_FOUND'); return got; };
  const freshId = () => { for (;;) { const id = 'sec-' + crypto.randomBytes(6).toString('hex'); if (!locate(id)) return id; } };
  const valueKey = (layer, id) => (layer === 'account' ? ACCOUNT_VALUE_PREFIX : VALUE_PREFIX) + id;
  const newSalt = () => crypto.randomBytes(SALT_BYTES).toString('hex');
  /** 値の置き場に入れる形。アカウントの層は salt を添える */
  const packed = (layer, kind, secret, salt) => ({ ...(kind === 'login' ? { password: secret } : { value: secret }), ...(layer === 'account' ? { salt: salt ?? newSalt() } : {}) });
  /** アカウントの層の台帳が、今とは別のアカウントに結ばれているか */
  function otherOwner(uid = uidNow()) {
    const owner = L.account.state.owner;
    return Boolean(uid && owner && owner !== uid && L.account.state.items.length);
  }

  /** API キーの一覧（id → list の 1 件）。読めなければ空 */
  async function apiKeyMap({ strict = false } = {}) {
    const list = await keys()?.list?.().catch(e => { if (strict) throw e; return null; });
    return new Map((list?.keys ?? []).map(k => [k.id, k]));
  }

  /**
   * 同じ名前で、渡す場所の重なる使い道があれば断る（self は自分自身を除く印）。
   * crossLayer（AI の操作）: ほかの層の同じ名前が渡る場所にも重ねさせない（人が置いた値を AI の値で隠さない）
   */
  function assertUniqueEnv(env, self, layer, { crossLayer = false } = {}) {
    if (!env) return;
    const upper = env.name.toUpperCase();
    const clash = (other, otherSelf, meet) => other && otherSelf !== self && other.name.toUpperCase() === upper && meet(other.scope, env.scope, platform);
    for (const item of L[layer].state.items) if (clash(item.env, item.id, scopesOverlap)) throw new SecretsError('DUPLICATE_NAME', { name: env.name });
    if (layer === 'host') for (const [id, use] of Object.entries(L.host.state.keyUses)) if (clash(use.env, id, scopesOverlap)) throw new SecretsError('DUPLICATE_NAME', { name: env.name });
    if (crossLayer) {
      for (const other of LAYERS.filter(l => l !== layer)) {
        for (const item of L[other].state.items) if (clash(item.env, item.id, scopesMeet)) throw new SecretsError('DUPLICATE_NAME', { name: env.name });
      }
    }
  }

  const publicItem = (item, layer) => ({ ...structuredClone(item), layer });

  async function secretValue(layer, item, get = key => values.get(key)) {
    if (item.kind === 'var') return item.value ?? '';
    const stored = await get(valueKey(layer, item.id));
    return item.kind === 'login' ? stored?.password ?? null : stored?.value ?? null;
  }

  /**
   * cwd の場所の候補（cwd そのものと、git の本体のフォルダー）。本体のフォルダーを調べられない（失敗・時間切れ）ときは
   * unknown を立てて cwd だけにする。渡す場所が「すべて」の項目と cwd に合う項目は、それでも渡る
   */
  async function placesOf(cwd) {
    const dir = normalizeFolder(cwd);
    if (!dir) return { places: [], unknown: false };
    let timer;
    try {
      const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'PLACE_TIMEOUT' })), placeWaitMs); });
      const root = await Promise.race([repoRoot(cwd), late]);
      const main = root ? normalizeFolder(root) : null;
      return { places: [...new Set([dir, main].filter(Boolean))], unknown: false };
    } catch (e) {
      log('secrets.place_unknown', { code: e?.code === 'PLACE_TIMEOUT' ? 'PLACE_TIMEOUT' : 'PLACE_FAILED' });
      return { places: [dir], unknown: true };
    } finally { clearTimeout(timer); }
  }
  /** 渡す場所が cwd に合うか。合えば強さ（すべて = 0、フォルダー = 合ったフォルダーの長さ）、合わなければ -1 */
  const strength = (scope, places) => {
    if (scope === 'all') return 0;
    let best = -1;
    for (const f of scope.folders) if (places.some(p => inFolder(p, f, platform))) best = Math.max(best, f.length);
    return best;
  };

  /** 層を移すときの使い道。移した先の層のそろえ方で、フォルダーが変わらないものだけ（ほかの OS のフォルダーは、この PC の層に置かない） */
  function rehomeEnv(env, target) {
    if (!env) return null;
    if (env.scope === 'all') return { name: env.name, scope: 'all' };
    const norm = target === 'host' ? normalizeFolder : normalizeAnyFolder;
    const folders = env.scope.folders.map(f => norm(f));
    if (folders.some((f, i) => f !== env.scope.folders[i])) throw new SecretsError('INVALID_SCOPE');
    return { name: env.name, scope: { folders } };
  }

  /** 一覧の行の上書きの印。同じ名前で渡る場所の重なる、ほかの層の行（小さい範囲の層が勝つ） */
  function markOverrides(rows) {
    for (const row of rows) {
      if (!row.env) continue;
      for (const other of rows) {
        if (other === row || !other.env || other.layer === row.layer) continue;
        if (other.env.name.toUpperCase() !== row.env.name.toUpperCase() || !scopesMeet(row.env.scope, other.env.scope, platform)) continue;
        if (RANK[row.layer] > RANK[other.layer]) (row.overrides ??= []).push(other.id);
        else (row.overriddenBy ??= []).push(other.id);
      }
    }
    return rows;
  }

  // ---- 同期（アカウントの層）--------------------------------------------------------------------------------

  /**
   * 同期で上げる今の中身。core/plus/sync/targets.mjs の scan が読む。
   * held: 値を読めない項目（暗号化を読めない起動・値の欠け）。上げず、消した印も上げない。
   * heldAll: 台帳が壊れている・別のアカウントに結ばれている。どの項目も上げず・受けず、消した印も上げない。
   * canApply: 受けた秘密の値を暗号化して置ける（置けない起動では、受けた秘密の値を平文で置かずに断る）。
   * missing: アカウントの層の台帳のファイルが無い（覚えがあれば、消したのではなく失った。受け直す）
   */
  async function syncScan(uid) {
    await ensure();
    const none = extra => ({ items: [], held: [], heldAll: true, canApply: false, missing: false, ...extra });
    if (!uid || L.account.broken) return none();
    const acc = L.account.state;
    if (acc.owner && acc.owner !== uid) {
      if (acc.items.length) return none({ otherOwner: true });
      // 空の台帳は今のアカウントに結び直す
      await mutate('account', s => { s.owner = uid; }).catch(e => log('secrets.bind_failed', { code: String(e?.code ?? '') }));
    } else if (!acc.owner && acc.items.length) {
      await mutate('account', s => { s.owner = uid; }).catch(e => log('secrets.bind_failed', { code: String(e?.code ?? '') }));
    }
    const st = await values.status().catch(() => null);
    const readable = Boolean(st) && !st.pending;
    const items = [], held = [];
    for (const item of L.account.state.items) {
      if (item.kind === 'var') { items.push({ id: item.id, content: syncContent(item, null), mtimeMs: itemMtime(item) }); continue; }
      const stored = readable ? await values.get(valueKey('account', item.id)).catch(() => null) : null;
      const value = normalizeSecretValue(item.kind === 'login' ? stored?.password : stored?.value);
      if (!value || !SALT.test(String(stored?.salt ?? ''))) { held.push(item.id); continue; }
      items.push({ id: item.id, content: syncContent(item, { value, salt: stored.salt }), mtimeMs: itemMtime(item) });
    }
    return { items, held, heldAll: false, canApply: st?.encrypted === true, missing: L.account.missing };
  }

  /** ほかの PC から受けた項目を置く。置けたら true。形が違う・別のアカウント・置けない起動なら false（中身はログに出さない） */
  async function syncApply(id, content, mtime, uid) {
    await ensure();
    const reject = reason => { log('secrets.sync_rejected', { reason }); return false; };
    if (!ID.test(String(id ?? '')) || L.account.broken || !uid) return false;
    if (L.account.state.owner && L.account.state.owner !== uid) return false;
    if (L.host.state.items.some(i => i.id === id)) return reject('host');
    const bytes = Buffer.from(content ?? []);
    let body;
    try { body = JSON.parse(bytes.toString('utf8')); } catch { return reject('json'); }
    if (body?.v !== 1 || !KINDS.includes(body.kind)) return reject('shape');
    const prev = L.account.state.items.find(i => i.id === id) ?? null;
    const at = Date.parse(mtime);
    const item = cleanItem({
      id, kind: body.kind, label: body.label, note: body.note, username: body.username, sites: body.sites, value: body.value, env: body.env,
      createdAt: body.createdAt, updatedAt: iso(Number.isFinite(at) ? at : now()), by: body.by, lastUse: prev?.lastUse ?? null,
    }, 'account');
    if (!item?.label) return reject('shape');
    let secret = null;
    if (item.kind !== 'var') {
      secret = { value: normalizeSecretValue(body.secret), salt: typeof body.salt === 'string' && SALT.test(body.salt) ? body.salt : null };
      if (!secret.value || !secret.salt) return reject('shape');
    }
    // 整え直して同じバイト列にならないもの（予約の名前・形の違う場所・長すぎる欄など）は受けない
    if (!syncContent(item, secret).equals(bytes)) return reject('shape');
    // 種類は変数 → 秘密の値の向きにだけ変わる（秘密の値を変数に戻さない）
    if (prev && prev.kind !== item.kind && !(prev.kind === 'var' && item.kind === 'secret')) return reject('kind');
    if (!prev && L.account.state.items.length >= MAX_ITEMS) return reject('too_many');
    // 台帳の保存に落ちたとき、台帳と値を前の版にそろえ直すため、前の値を取っておく
    let before = null;
    if (secret) {
      const st = await values.status().catch(() => null);
      if (st?.encrypted !== true) return false;   // 暗号化できない起動では、受けた秘密の値を平文で置かない
      if (prev && prev.kind !== 'var') before = await values.get(valueKey('account', id)).catch(() => null);
      await values.set(valueKey('account', id), packed('account', item.kind, secret.value, secret.salt));
    }
    try {
      await mutate('account', s => {
        if (!s.owner) s.owner = uid;
        const i = s.items.findIndex(x => x.id === id);
        if (i >= 0) s.items[i] = item; else s.items.push(item);
      });
    } catch (e) {
      if (secret && before) await values.set(valueKey('account', id), before).catch(() => {});
      else if (secret && (!prev || prev.kind === 'var')) await values.delete(valueKey('account', id)).catch(() => {});
      log('secrets.sync_apply_failed', { code: String(e?.code ?? '') });
      return false;
    }
    await emit({ items: [id], layers: ['account'], synced: true });
    return true;
  }

  /** ほかの PC で消した項目を消す。消せた・もう無いなら true */
  async function syncRemove(id, uid) {
    await ensure();
    if (!ID.test(String(id ?? '')) || L.account.broken || !uid) return false;
    if (L.account.state.owner && L.account.state.owner !== uid) return false;
    const prev = L.account.state.items.find(i => i.id === id);
    if (!prev) return true;
    try { await mutate('account', s => { s.items = s.items.filter(i => i.id !== id); }); }
    catch (e) { log('secrets.sync_apply_failed', { code: String(e?.code ?? '') }); return false; }
    if (prev.kind !== 'var') await values.delete(valueKey('account', id)).catch(() => {});
    await emit({ items: [id], layers: ['account'], synced: true });
    return true;
  }

  const api = {
    file: L.host.file,
    accountFile: L.account.file,
    init: ensure,
    async status() { await ensure(); return { broken: L.host.broken, account: { broken: L.account.broken } }; },

    /**
     * 設定のページの一覧（画面だけ）。秘密の値は持たない（変数の値だけ）。
     * items・keyUses はこの PC の層（前の形のまま）。rows は層をまとめた一覧（API キーを kind: apiKey の行として含む。
     * layer・提供元（API キーの行だけ）・上書きの印 overrides / overriddenBy）
     */
    async list() {
      await ensure();
      const storage = await values.status().catch(() => null);
      const keyMap = await apiKeyMap();
      const rows = markOverrides([
        ...L.host.state.items.map(i => publicItem(i, 'host')),
        ...L.account.state.items.map(i => publicItem(i, 'account')),
        ...[...keyMap.values()].map(k => {
          const use = L.host.state.keyUses[k.id];
          return {
            id: k.id, kind: 'apiKey', layer: 'host', label: k.label || k.provider, provider: k.provider, host: k.host ?? null,
            note: use?.note ?? '', env: use?.env ?? null, uses: Array.isArray(k.uses) ? [...k.uses] : [],
            createdAt: k.createdAt ?? null, by: 'human',
          };
        }),
      ]);
      return {
        broken: L.host.broken,
        storage: storage ? { encrypted: storage.encrypted, backend: storage.backend, ...(storage.reason ? { reason: storage.reason } : {}), ...(storage.cause ? { cause: storage.cause } : {}) } : null,
        items: L.host.state.items.map(i => publicItem(i, 'host')),
        keyUses: structuredClone(L.host.state.keyUses),
        rows,
        account: { broken: L.account.broken, otherOwner: otherOwner() },
      };
    },
    /**
     * AI に見せる一覧（値を持たない。変数の値は持つ）。両方の層と、環境変数かメモのある API キー。
     * only（id の集まり）を渡すと、その id の項目・API キーだけにする（共有ホストのワークスペースの登録。core/remote/shared-host-policy.mjs）
     */
    async agentList({ only = null, loginsOnly = false } = {}) {
      await ensure();
      const ok = id => !only || only.has(id);
      // API キーの一覧は、使い道を選んだキーがあるときだけ引く（引くと暗号化の状態を確かめ、main が居ない間は待つため。ターンを始めるたびに呼ばれる）
      const keyMap = !loginsOnly && Object.keys(L.host.state.keyUses).some(ok) ? await apiKeyMap() : new Map();
      const shown = (i, layer) => ({ id: i.id, kind: i.kind, layer, label: i.label, ...(i.note ? { note: i.note } : {}),
        ...(i.kind === 'login' ? { username: i.username, sites: i.sites } : {}), ...(i.kind === 'var' ? { value: i.value } : {}),
        env: i.env, by: i.by, ...(i.lastUse ? { lastUse: { at: i.lastUse.at, site: i.lastUse.site } } : {}) });
      const items = ['host', 'account'].flatMap(layer => L[layer].state.items.filter(i => ok(i.id) && (!loginsOnly || i.kind === 'login')).map(i => shown(i, layer)));
      if (loginsOnly) return { items };
      for (const [id, use] of Object.entries(L.host.state.keyUses)) {
        if (!ok(id)) continue;
        const k = keyMap.get(id);
        if (k) items.push({ id, kind: 'apiKey', layer: 'host', label: k.label || k.provider, ...(use.note ? { note: use.note } : {}), env: use.env, by: 'human' });
      }
      return { items };
    },

    async create({ kind, label, note, username, value, password, sites, env }, { by = 'human', layer = 'host' } = {}) {
      checkLayer(layer);
      if (by === 'ai' && layer !== 'host') throw new SecretsError('ACCOUNT_ITEM');
      await writable(layer);
      if (!KINDS.includes(kind)) throw new SecretsError('INVALID');
      if (L[layer].state.items.length >= MAX_ITEMS) throw new SecretsError('TOO_MANY', { max: MAX_ITEMS });
      const nextEnv = normalizeEnv(env, folderNorm(layer));
      const name = text(label, MAX_LABEL) || nextEnv?.name || '';
      if (!name) throw new SecretsError('INVALID_LABEL');
      const nextSites = kind === 'login' ? [...new Set((sites ?? []).map(normalizeSite).filter(Boolean))].slice(0, MAX_SITES) : [];
      if (kind === 'login' && (sites ?? []).some(s => !normalizeSite(s))) throw new SecretsError('INVALID_SITE');
      let secret = null;
      if (kind === 'secret') { secret = normalizeSecretValue(value); if (!secret) throw new SecretsError('INVALID_VALUE'); }
      if (kind === 'login') { secret = normalizeSecretValue(password); if (!secret) throw new SecretsError('INVALID_VALUE'); }
      if (kind === 'var' && (typeof value !== 'string' || value.length > MAX_VALUE || value.includes('\0'))) throw new SecretsError('INVALID_VALUE');
      assertUniqueEnv(nextEnv, null, layer, { crossLayer: by === 'ai' });
      const id = freshId();
      const at = iso(now());
      const item = cleanItem({ id, kind, label: name, note, username, value: kind === 'var' ? value : undefined, sites: nextSites, env: nextEnv, createdAt: at, updatedAt: at, by }, layer);
      if (secret !== null) await values.set(valueKey(layer, id), packed(layer, kind, secret));
      try {
        await mutate(layer, s => {
          if (layer === 'account' && !s.owner) s.owner = uidNow();
          s.items.push(item);
        });
      } catch (e) { if (secret !== null) await values.delete(valueKey(layer, id)).catch(() => {}); throw e; }
      await emit({ items: [id], layers: [layer] });
      return { id, item: publicItem(item, layer) };
    },

    /**
     * 変える。patch の欄だけ。secretValue は秘密の値・パスワードの差し替え（人の操作か、AI が作った項目だけ。呼ぶ側が確かめる）。
     * 変数を秘密の値にする（toSecret）のはよいが、秘密の値を変数に戻すことはしない。
     * patch.layer で層を移す（人の操作だけ）。移した項目は新しい id になる（同期の論理名が層をまたがないように）。
     * アカウントの層からこの PC の層へ移すと、アカウントから外れ、ほかの PC からも消える。patch.leaveAccount: true が無ければ
     * LEAVES_ACCOUNT で断る（何も書かない）。移したら leftAccount: true を返す。
     * 先に移す先へ値と台帳を書き、それから元を消す（途中で落ちても、両方に残るだけで消えない）
     */
    async update(id, patch = {}, { by = 'human' } = {}) {
      await ensure();
      const { layer, item } = need(id);
      const target = patch.layer === undefined ? layer : patch.layer;
      checkLayer(target);
      if (by === 'ai' && (layer === 'account' || target !== layer)) throw new SecretsError('ACCOUNT_ITEM');
      await writable(layer);
      if (target !== layer) await writable(target);
      const next = structuredClone(item);
      if (patch.label !== undefined) { next.label = text(patch.label, MAX_LABEL); if (!next.label) throw new SecretsError('INVALID_LABEL'); }
      if (patch.note !== undefined) next.note = text(patch.note, MAX_NOTE);
      if (patch.username !== undefined && item.kind === 'login') next.username = text(patch.username, MAX_USERNAME);
      if (patch.sites !== undefined && item.kind === 'login') {
        if ((patch.sites ?? []).some(s => !normalizeSite(s))) throw new SecretsError('INVALID_SITE');
        next.sites = [...new Set((patch.sites ?? []).map(normalizeSite).filter(Boolean))].slice(0, MAX_SITES);
      }
      if (patch.env !== undefined) next.env = normalizeEnv(patch.env, folderNorm(target));
      else if (target !== layer) next.env = rehomeEnv(next.env, target);
      let secret = null;
      if (patch.value !== undefined && item.kind === 'var') {
        if (typeof patch.value !== 'string' || patch.value.length > MAX_VALUE || patch.value.includes('\0')) throw new SecretsError('INVALID_VALUE');
        next.value = patch.value;
      }
      if (patch.toSecret === true && item.kind === 'var') {
        secret = normalizeSecretValue(next.value ?? '');
        if (!secret) throw new SecretsError('INVALID_VALUE');
        next.kind = 'secret'; delete next.value;
      }
      if (patch.secretValue !== undefined) {
        if (item.kind === 'var') throw new SecretsError('INVALID');
        secret = normalizeSecretValue(patch.secretValue);
        if (!secret) throw new SecretsError('INVALID_VALUE');
      }
      // AI の変更は、渡す名前・場所を変えたときだけ層をまたいで見る（人が置いた上書きの値を AI が直すのは、前と同じく通す）
      assertUniqueEnv(next.env, item.id, target, { crossLayer: by === 'ai' && !sameScope(item.env, next.env) });
      next.updatedAt = iso(now());

      if (target === layer) {
        if (secret !== null) await values.set(valueKey(layer, id), packed(layer, next.kind, secret));
        await mutate(layer, s => { s.items[s.items.findIndex(i => i.id === id)] = next; });
        await emit({ items: [id], layers: [layer] });
        return { id, item: publicItem(next, layer) };
      }

      // 層を移す
      if (L[target].state.items.length >= MAX_ITEMS) throw new SecretsError('TOO_MANY', { max: MAX_ITEMS });
      if (next.kind !== 'var' && secret === null) {
        const stored = await values.get(valueKey(layer, id)).catch(() => null);
        secret = normalizeSecretValue(next.kind === 'login' ? stored?.password : stored?.value);
        if (!secret) throw new SecretsError('VALUE_UNREADABLE');
      }
      const newId = freshId();
      const moved = cleanItem({ ...next, id: newId }, target);
      // 移した先の台帳で読み直すと渡す場所が変わるもの（落ちる・別の場所になる）は、移したことにせず断る
      if (!sameScope(moved.env, next.env)) throw new SecretsError('INVALID_SCOPE');
      // アカウントから外すと、同期でほかの PC からも消える。人が確かめた印（leaveAccount）があるときだけ移す。
      // ほかの確かめを全部通った後に断るので、画面はこの断りを確かめの問い合わせに使える
      const leaving = layer === 'account' && target === 'host';
      if (leaving && patch.leaveAccount !== true) throw new SecretsError('LEAVES_ACCOUNT');
      if (next.kind !== 'var') await values.set(valueKey(target, newId), packed(target, next.kind, secret));
      try {
        await mutate(target, s => {
          if (target === 'account' && !s.owner) s.owner = uidNow();
          s.items.push(moved);
        });
      } catch (e) { if (next.kind !== 'var') await values.delete(valueKey(target, newId)).catch(() => {}); throw e; }
      let removed = true;
      await mutate(layer, s => { s.items = s.items.filter(i => i.id !== id); })
        .catch(e => { removed = false; log('secrets.move_source_left', { code: String(e?.code ?? '') }); });
      if (removed && item.kind !== 'var') await values.delete(valueKey(layer, id)).catch(() => {});
      await emit({ items: [id, newId], layers: [layer, target] });
      return { id: newId, item: publicItem(moved, target), movedFrom: id, ...(leaving ? { leftAccount: true } : {}) };
    },

    /** 消す。値も消す（台帳を先に保存する。値の消し損ねは、台帳に無い項目の値として使われない） */
    async remove(id, { by = 'human' } = {}) {
      await ensure();
      const { layer, item } = need(id);
      if (by === 'ai' && layer === 'account') throw new SecretsError('ACCOUNT_ITEM');
      await writable(layer);
      await mutate(layer, s => { s.items = s.items.filter(i => i.id !== id); });
      if (item.kind !== 'var') await values.delete(valueKey(layer, id)).catch(() => {});
      await emit({ items: [id], layers: [layer] });
      return { id, item: publicItem(item, layer) };
    },

    /** API キーの使い道（環境変数・メモ。この PC の層）。env が null で、メモも空なら消す */
    async setKeyUse(keyId, { env, note } = {}, { by = 'human' } = {}) {
      await writable('host');
      const id = String(keyId ?? '');
      if (!KEY_ID.test(id) || !(await apiKeyMap()).has(id)) throw new SecretsError('KEY_NOT_FOUND');
      const before = L.host.state.keyUses[id] ?? { env: null, note: '' };
      const next = { env: env === undefined ? before.env : normalizeEnv(env), note: note === undefined ? before.note : text(note, MAX_NOTE) };
      assertUniqueEnv(next.env, id, 'host', { crossLayer: by === 'ai' && !sameScope(before.env, next.env) });
      await mutate('host', s => { if (next.env || next.note) s.keyUses[id] = next; else delete s.keyUses[id]; });
      await emit({ keyUses: [id], layers: ['host'] });
      return { id, use: next.env || next.note ? structuredClone(next) : null };
    },
    /** API キーを消したとき（core/api-keys.mjs の onChange）。台帳に無いキーの使い道を外す */
    async pruneKeyUses() {
      await ensure();
      if (L.host.broken || !Object.keys(L.host.state.keyUses).length) return;
      const keyMap = await apiKeyMap();
      if (!keyMap.size && !(await keys()?.migrated?.().catch(() => false))) return;
      const gone = Object.keys(L.host.state.keyUses).filter(id => !keyMap.has(id));
      if (!gone.length) return;
      await mutate('host', s => { for (const id of gone) delete s.keyUses[id]; }).catch(e => log('secrets.prune_failed', { code: String(e?.code ?? '') }));
      await emit({ keyUses: gone, layers: ['host'] });
    },

    /**
     * .env の取り込み。entries: [{ name, value, secret }]。scope は全部に同じ。layer は入れる層（人の操作だけ）。
     * 同じ層の同じ名前・同じ場所の項目があれば値を差し替え（overwrite のときだけ）、無ければ足す。秘密の値は変数へ戻さない。
     * この PC の層では API キーの使い道とは重ねない
     */
    async importEnv(entries, { scope = 'all', overwrite = false, layer = 'host' } = {}) {
      checkLayer(layer);
      await writable(layer);
      const target = normalizeScope(scope, folderNorm(layer));
      if (!target) throw new SecretsError('INVALID_SCOPE');
      const result = { created: [], updated: [], skipped: [] };
      for (const e of entries ?? []) {
        const name = String(e?.name ?? '').trim();
        if (!ENV_NAME.test(name)) { result.skipped.push({ name, reason: 'invalid' }); continue; }
        if (reservedEnvName(name)) { result.skipped.push({ name, reason: 'reserved' }); continue; }
        if (typeof e.value !== 'string' || e.value.length > MAX_VALUE || e.value.includes('\0') || (e.secret && !e.value)) { result.skipped.push({ name, reason: 'invalid' }); continue; }
        const same = L[layer].state.items.find(i => i.env && i.env.name.toUpperCase() === name.toUpperCase() && sameScope(i.env.scope, target));
        const keyClash = layer === 'host' && Object.values(L.host.state.keyUses).some(u => u.env && u.env.name.toUpperCase() === name.toUpperCase() && scopesOverlap(u.env.scope, target, platform));
        if (keyClash) { result.skipped.push({ name, reason: 'apiKey' }); continue; }
        try {
          if (same) {
            if (!overwrite) { result.skipped.push({ name, reason: 'exists' }); continue; }
            if (same.kind === 'login') { result.skipped.push({ name, reason: 'login' }); continue; }
            if (same.kind === 'var' && !e.secret) await api.update(same.id, { value: e.value });
            else if (same.kind === 'var') { await api.update(same.id, { value: e.value }); await api.update(same.id, { toSecret: true }); }
            else await api.update(same.id, { secretValue: e.value });
            result.updated.push(name);
          } else {
            await api.create({ kind: e.secret ? 'secret' : 'var', label: name, value: e.value, env: { name, scope: target } }, { layer });
            result.created.push(name);
          }
        } catch (err) { result.skipped.push({ name, reason: err?.code === 'DUPLICATE_NAME' ? 'exists' : 'invalid' }); }
      }
      return result;
    },

    /**
     * cwd の会話のシェルへ渡す環境変数。渡す場所が cwd に合うものだけを候補にし、同じ名前なら
     * 小さい範囲の層（この PC > アカウント）→ 深いフォルダー（フォルダー > すべて）の順で勝つ。
     * アカウントの層の同じ強さの重なり（ほかの PC と同時に足したもの）は、新しく変えた方 → id の大きい方。
     * 読めない値（暗号化を読めない起動）は渡さず、unreadable に名前を残す。entries は AI に見せる一覧（値は持たない。変数の値だけ）。
     * unreadable のうち、値の読み出しに一時的に失敗した名前は errored、git の本体のフォルダーが分からず勝ち負けを決められない名前は
     * unplaced にも入れる（どちらも読み直せば渡ることがある。core/secrets-turn.mjs）
     * only（id の集まり）を渡すと、その id の項目・API キーだけを候補にする（共有ホストのワークスペースの登録）
     */
    async envFor(cwd, { only = null } = {}) {
      await ensure();
      // 場所の判定と並べて値のファイルを 1 回だけ読む。復号は範囲・優先順位が決まった項目だけ。
      const needsValues = Object.values(L).some(l => l.state.items.some(i =>
        i.env && i.kind !== 'var' && (!only || only.has(i.id))));
      // 先読みの失敗はここで受け、実際に値を使う項目にだけ伝える。
      const snapshot = needsValues && values.snapshot
        ? values.snapshot().catch(error => () => { throw error; }) : undefined;
      const { places, unknown } = await placesOf(cwd);
      // 本体のフォルダーが分からないとき、そこに合うかもしれない使い道（cwd に合わないフォルダーを持つもの）
      const hidden = [];
      const chosen = new Map();   // 大文字の名前 -> 候補
      const better = (a, b) => (a.rank !== b.rank ? a.rank > b.rank
        : a.strength !== b.strength ? a.strength > b.strength
        : a.rank === RANK.account && (a.tie > b.tie || (a.tie === b.tie && a.id > b.id)));
      const consider = (env, source, rank, tie = 0, id = '') => {
        if (!env) return;
        if (only && !only.has(source.item?.id ?? source.keyId)) return;
        const s = strength(env.scope, places);
        const key = env.name.toUpperCase();
        if (unknown && env.scope !== 'all') {
          const reach = Math.max(-1, ...env.scope.folders.filter(f => !places.some(p => inFolder(p, f, platform))).map(f => f.length));
          if (reach >= 0) hidden.push({ key, name: env.name, rank, reach, source });
        }
        if (s < 0) return;
        const cand = { rank, strength: s, tie, id, source, name: env.name };
        const prev = chosen.get(key);
        if (!prev || better(cand, prev)) chosen.set(key, cand);
      };
      for (const item of L.host.state.items) consider(item.env, { item, layer: 'host' }, RANK.host);
      for (const [id, use] of Object.entries(L.host.state.keyUses)) consider(use.env, { keyId: id, note: use.note }, RANK.host);
      for (const item of L.account.state.items) consider(item.env, { item, layer: 'account' }, RANK.account, itemMtime(item), item.id);
      // 隠れた使い道が勝つかもしれない名前は、違う値を黙って渡さないように外す
      const idOf = source => source.item?.id ?? source.keyId;
      const unplaced = new Map();
      for (const h of hidden) {
        const cur = chosen.get(h.key);
        if (!cur || (idOf(cur.source) !== idOf(h.source) && (h.rank > cur.rank || (h.rank === cur.rank && h.reach >= cur.strength)))) unplaced.set(h.key, h.name);
      }
      for (const key of unplaced.keys()) chosen.delete(key);
      const get = snapshot && [...chosen.values()].some(({ source }) => source.item && source.item.kind !== 'var')
        ? await snapshot : undefined;
      const vars = {}, entries = [], unreadable = [...unplaced.values()], errored = [];
      // API キーの一覧そのものを読めないのは一時的（キーが無いのとは分ける）
      function readFailure(name, error) {
        const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'READ_FAILED';
        log('secrets.value_unreadable', { name, code });
        unreadable.push(name);
        if (code !== 'SECRET_UNDECRYPTABLE' && (code !== 'SECRET_LOCKED' || error?.pending === true)) errored.push(name);
      }
      let readKey, keyListError;
      if ([...chosen.values()].some(c => !c.source.item)) {
        try {
          const api = keys();
          if (api?.envSnapshot) readKey = await api.envSnapshot();
          else {
            const map = await apiKeyMap({ strict: true });
            readKey = async id => map.has(id) && { ...map.get(id), value: await api?.keyValue?.(id) };
          }
        } catch (e) { keyListError = e ?? new Error(); }
      }
      for (const { source, name } of chosen.values()) {
        try {
          if (source.item) {
            const v = await secretValue(source.layer, source.item, get);
            if (v == null || v === '' && source.item.kind !== 'var') { unreadable.push(name); continue; }
            vars[name] = v;
            entries.push({ name, kind: source.item.kind, layer: source.layer, label: source.item.label, ...(source.item.note ? { note: source.item.note } : {}), secret: source.item.kind !== 'var' });
          } else {
            if (keyListError) { readFailure(name, keyListError); continue; }
            const k = await readKey(source.keyId);
            const v = k?.value;
            if (!v) { unreadable.push(name); continue; }
            vars[name] = v;
            entries.push({ name, kind: 'apiKey', layer: 'host', label: k.label || k.provider, ...(source.note ? { note: source.note } : {}), secret: true });
          }
        } catch (e) { readFailure(name, e); }
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      return { vars, entries, unreadable, unplaced: [...unplaced.values()], errored };
    },

    /** サイトで入力するログイン情報。origin が登録したサイトに合わなければ SITE_MISMATCH（値は返さない） */
    async loginFor(id, origin) {
      await ensure();
      const { layer, item } = need(id);
      if (item.kind !== 'login') throw new SecretsError('NOT_LOGIN');
      const site = siteMatches(item.sites, origin);
      if (!site) throw new SecretsError('SITE_MISMATCH', { label: item.label });
      const stored = await values.get(valueKey(layer, item.id));
      return { item: publicItem(item, layer), site, username: item.username, password: stored?.password ?? null };
    },
    /** サイトで入力したことを残す（最後の 1 回だけ。件数では増えない。同期では運ばない） */
    async recordUse(id, { sessionId = null, site = null } = {}) {
      await ensure();
      const got = locate(id);
      if (!got || L[got.layer].broken) return;
      await mutate(got.layer, s => { const item = s.items.find(i => i.id === id); if (item) item.lastUse = { at: iso(now()), sessionId, site }; })
        .catch(e => log('secrets.record_failed', { code: String(e?.code ?? '') }));
      await emit({ items: [id], layers: [got.layer], use: true });
    },

    /**
     * 画面・リモートへ出す前に伏せる値（秘密の値・パスワード・API キー。8 文字以上。両方の層）。変数は伏せない。
     * strict は、読めない値・壊れた台帳を飛ばさずに例外にする（一覧が欠けたまま出さない所。止まっているクラウドの読み取り）。
     * 値が保存されていない項目は strict でも飛ばす（伏せる値が無い）。飛ばした件数だけを log に残す
     */
    async maskValues({ strict = false } = {}) {
      await ensure();
      if (strict) for (const layer of LAYERS) if (L[layer].broken) throw new SecretsError(L[layer].brokenCode);
      if (maskCache && !strict) return maskCache;
      const skip = error => { if (strict) throw error; return null; };
      const out = new Set();
      let missing = 0;
      const add = v => {
        // null は値が置かれていない（起きている時と同じく飛ばす）。文字列でない値は壊れているとみなす
        if (strict && v == null) missing++;
        else if (strict && typeof v !== 'string') throw new SecretsError('VALUE_UNREADABLE');
        else if (typeof v === 'string' && v.length >= 8) out.add(v);
      };
      for (const layer of LAYERS) {
        for (const item of L[layer].state.items) {
          if (item.kind === 'var') continue;
          add(await secretValue(layer, item).catch(skip));
        }
      }
      const list = await keys()?.list?.().catch(skip);
      for (const k of list?.keys ?? []) add(await keys()?.keyValue?.(k.id).catch(skip));
      if (missing) log('secrets.values_missing', { count: missing });
      maskCache = [...out].sort((a, b) => b.length - a.length);
      return maskCache;
    },
    /** API キーが変わったとき（伏せる値の一覧を作り直す） */
    invalidate() { maskCache = null; },
    /** 項目（値を持たない。layer 付き）。無ければ null */
    known: id => { const got = locate(String(id ?? '')); return got ? publicItem(got.item, got.layer) : null; },
    /**
     * AI が作る・変える使い道の渡す名前が、ほかの項目とぶつからないか（ぶつかれば DUPLICATE_NAME。承認カードを出す前に見る）。
     * id（この PC の層の項目か API キー）を渡すと、本体の update・setKeyUse と同じく、その項目自身を除き、
     * 渡す名前と場所を変えないときはほかの層を見ない
     */
    async checkAiEnv(env, { id = null } = {}) {
      await ensure();
      const next = normalizeEnv(env ?? null, folderNorm('host'));
      if (!id) { assertUniqueEnv(next, null, 'host', { crossLayer: true }); return; }
      const before = KEY_ID.test(id) ? L.host.state.keyUses[id]?.env ?? null : locate(id)?.item.env ?? null;
      assertUniqueEnv(next, id, 'host', { crossLayer: !sameScope(before, next) });
    },

    /** Plus の同期の口（core/plus/sync/targets.mjs）。アカウントの層だけを運ぶ */
    accountSync: { scan: syncScan, apply: syncApply, remove: syncRemove },
  };
  return api;
}
