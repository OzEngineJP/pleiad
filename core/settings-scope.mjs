// 設定の範囲（docs/specs/host.md「設定の範囲」）。保存の形と、どの範囲の値が効くかの解決を 1 か所に持つ。
//
// prefs.json の scopes に、範囲ごとの層を持つ（層の形は prefs と同じ。backends[id] も同じ形）:
//   scopes.account … A: アカウント。どの PC でも同じにしたいもの
//   scopes.host    … H: この PC
//   scopes.folders … F: フォルダーごと。キーはサーバーが本体のリポジトリへまとめたパス（core/server.mjs の repoDefaultKey）。
//                    最後に書いた順に並べ、FOLDER_LIMIT 件まで（上限なら新しい行は断る。古い行は押し出さない）
// 頂（prefs の直下）は「この PC で効いている値」の写し。キーごとに、H・A のうち狭い方で自分のキーを持つ層が勝つ。
// 前の版と、範囲を知らない読み手（新しい会話の既定を決める処理など）は頂だけを読む。
// 狭い層の null は墓標（「ここでは既定。広い層を継がない」）で、頂からはキーが消える。いちばん広い層には null を置かない。
// 頂の null は無いのと同じ。backends の行の中も null と無いのは同じで、空の行は無いのと同じ。ただし頂に backends の
// オブジェクトがあるかどうかは意味を持つ（読み手は backends があれば backends[id]、無ければ頂の mode・model を読む）。
// 表（SCOPE_TABLE）に無いキー（migrations・repoDefaults・内部の記録）は頂にだけあり、ここは触らない。
// 解決は 会話 → F → H → A → 既定。
// オブジェクトの設定（FIELD_KEYS。今は delegationRouting・autoCompaction）は、層ごとに「その層で変えた項目だけ」を持ち、読むときに表の範囲の
// 広い方から（autoCompaction は A → H、delegationRouting は H → F）項目ごとに重ねる（層のキーが空になれば、墓標を置かず層のキー自体を外して広い層を継ぐ）。
// 前の版の、層にオブジェクト丸ごとを持つ形も同じに読める。delegationRouting は A の層を持たない（アカウントにあった値は core/prefs-migrations.mjs が H へ移す）。
//
// このファイルは書かない: 設定を受け取って、層を書き換えた設定を返すだけ（書くのは core/store.mjs の決まった口）。
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_COMPACTION_SETTINGS } from './compaction-settings.mjs';

export const ACCOUNT = 'account';
export const HOST = 'host';
export const FOLDER = 'folder';
export const SCOPES = [ACCOUNT, HOST, FOLDER];
/** 値の出どころ。SCOPES に加えて、会話ごとの上書きと既定 */
export const CONVERSATION = 'conversation';
export const DEFAULT = 'default';
/** フォルダーの設定の行の上限。移行は最後に使った順にこの件数だけ写し、書く口は上限なら新しい行を断る（古い行を押し出さない） */
export const FOLDER_LIMIT = 50;
/** 上限に達したフォルダーの層へ新しい行を足そうとしたときの誤りの code */
export const FOLDER_LIMIT_REACHED = 'FOLDER_LIMIT_REACHED';
/** 済んだ移行の印（prefs.json の migrations。core/prefs-migrations.mjs） */
export const SETTING_SCOPES = 'settings-scopes';
/** エージェントごとにも覚えるキー（backends[id] に写す。core/store.mjs の setPref と同じ） */
export const PER_BACKEND_KEYS = ['mode', 'model', 'effort', 'account'];

const A = [ACCOUNT];
const AH = [ACCOUNT, HOST];
const AHF = [ACCOUNT, HOST, FOLDER];
const HF = [HOST, FOLDER];
const H = [HOST];
const F = [FOLDER];

/** prefs のキーごとに置ける範囲（docs/specs/host.md「設定の範囲」）。ここに無いキーは頂にだけ置く */
export const SCOPE_TABLE = Object.freeze({
  locale: A, composerHistoryRecall: A, composerSuggestions: A, notifyEvents: A,
  autoCompaction: AH, primaryHost: AH, delegationRouting: HF, claudeAccount: AH,
  backend: AHF, model: AHF, effort: AHF, mode: AHF, account: AHF, backends: AHF,
  worktree: F,
  shellTool: H, contextRebuild: H, chromeIdleCloseMinutes: H, chromeWindowReuse: H, chromeWindowBackground: H, confirmAgentSites: H, confirmExternalLoads: H,
  agentSitePermissions: H, externalSitePermissions: H, chromeProfileNotes: H, chromeNewProfile: H,
  browserAccess: H, chromeProfiles: H,
  computerUse: H, voice: H, botEnablement: H, plus: H,
  memoryLearnBackend: H, memoryLearnAt: H, memoryLearnPaused: H, memoryAutoLearn: H, memoryLearnFrom: H,
  plyInstructions: H, addedContext: H,
});

/** 項目ごとに層を重ねるキー（オブジェクトの設定）。層には自分で変えた項目だけを置く */
export const FIELD_KEYS = Object.freeze(['delegationRouting', 'autoCompaction']);
const isFieldKey = (key) => FIELD_KEYS.includes(key);
// 項目ごとに重ねるキーのうち、入切（enabled・エージェントごとの enabled）だけを層に持つもの。数（閾値・待ち分・委譲の空き）は前の版だけが読む
// 古い値で、層には置かず頂にだけ残す（前の版は頂だけを読むので、そのまま効く。新しい版は数を読まない）
const NUMBERS_AT_TOP = new Set(['autoCompaction']);

/** 頂に写るキー（A か H に置けるもの） */
export const TOP_KEYS = Object.keys(SCOPE_TABLE).filter((key) => SCOPE_TABLE[key].includes(ACCOUNT) || SCOPE_TABLE[key].includes(HOST));

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => isObject(object) && Object.hasOwn(object, key);
const copy = (value) => (value === undefined ? undefined : structuredClone(value));
const present = (value) => value !== null && value !== undefined;
const norm = (value) => (present(value) ? value : undefined);

/** 入切だけを残した形（入切の無い項目・数は落とし、null の項目は墓標として残す）。無ければ undefined */
function enabledOnly(value) {
  if (!isObject(value)) return undefined;
  const out = {};
  for (const [field, v] of Object.entries(value)) {
    if (v === null) out[field] = null;   // 項目の墓標（この PC の層で、アカウントの項目を外す印）
    else if (field === 'enabled') { if (typeof v === 'boolean') out.enabled = v; }
    else if (isObject(v) && typeof v.enabled === 'boolean') out[field] = { enabled: v.enabled };
  }
  return Object.keys(out).length ? out : undefined;
}

/** 層に置く形のオブジェクト（数を頂にだけ置くキーは入切だけ） */
const layerObject = (key, value) => (NUMBERS_AT_TOP.has(key) ? enabledOnly(value) : value);

/** 項目ごとに重ねるキーの、層 1 枚が持つ項目（null の項目は無いのと同じ。オブジェクトでなければ空） */
function fieldsOf(layer, key) {
  const value = layerObject(key, isObject(layer) ? layer[key] : undefined);
  return isObject(value) ? Object.fromEntries(Object.entries(value).filter(([, v]) => present(v)).map(([k, v]) => [k, copy(v)])) : {};
}

/** 狭い層ほど後ろに渡して、項目ごとに重ねる。項目が 1 つも無ければ undefined */
function stackFields(...layers) {
  const out = {};
  for (const layer of layers) for (const [field, value] of Object.entries(isObject(layer) ? layer : {})) if (present(value)) out[field] = copy(value);
  return Object.keys(out).length ? out : undefined;
}

/** 項目ごとに重ねるキーの、どの層にも無いときの項目の既定（出どころを項目ごとに出すとき・取り込みで「既定と同じ」を層に置かないときに使う） */
const FIELD_DEFAULTS = Object.freeze({ autoCompaction: Object.freeze(fieldsOf({ autoCompaction: DEFAULT_COMPACTION_SETTINGS }, 'autoCompaction')) });

/** 前の版の墓標（この PC の層の null）。キー全体の墓標は、頂が空のまま消えたときの前の版の形で、新しくは置かない */
const tombstone = (layer, key) => own(layer, key) && layer[key] === null;

/**
 * 項目の墓標（この PC の層のオブジェクトの中で、項目の値が null）: アカウントにあって頂に無い項目を、この PC では外す印。
 * 頂には書かない（前の版は頂だけを読む）。置くのは、頂のオブジェクトにその項目が無く、広い層（アカウント）にあるときだけで、
 * その項目を持ち直す・項目を ↺ する・キーごと ↺ すると消える。広い層（アカウント）には置かない
 */
export const itemMarks = (layer, key) => (isObject(layer?.[key]) ? Object.entries(layer[key]).filter(([, v]) => v === null).map(([field]) => field) : []);

/** 重ねた項目から、この PC の層の墓標の項目を外す */
function withoutMarked(fields, layer, key) {
  if (!fields) return fields;
  for (const field of itemMarks(layer, key)) delete fields[field];
  return Object.keys(fields).length ? fields : undefined;
}

/** 移行が済んで層があるか（無ければ頂だけの前の形として読む） */
export const scoped = (prefs) => isObject(prefs) && Array.isArray(prefs.migrations) && prefs.migrations.includes(SETTING_SCOPES);

/** 層（無ければ空）。返すのは prefs の中のオブジェクトそのもの（書き換えるときは写す） */
export function layersOf(prefs) {
  const scopes = isObject(prefs?.scopes) ? prefs.scopes : {};
  return {
    account: isObject(scopes.account) ? scopes.account : {},
    host: isObject(scopes.host) ? scopes.host : {},
    folders: isObject(scopes.folders) ? scopes.folders : {},
  };
}

/** backends を比べられる形に: null の項目と空の行を落とす。オブジェクトでなければ無い（undefined） */
export function normalizeBackends(value) {
  if (!isObject(value)) return undefined;
  const out = {};
  for (const [id, row] of Object.entries(value)) {
    if (!isObject(row)) continue;
    const fields = Object.fromEntries(Object.entries(row).filter(([, v]) => present(v)));
    if (Object.keys(fields).length) out[id] = fields;
  }
  return out;
}

const normalizeValue = (key, value) => (key === 'backends' ? normalizeBackends(value) : layerObject(key, norm(value)));

/** 頂の入切だけを層から組んだ値（enabled 側。無ければ undefined）に置き換える。入切以外（前の版の数・知らない欄）は頂のまま残す */
function overlayEnabled(top, enabled) {
  const base = isObject(top) ? structuredClone(top) : {};
  delete base.enabled;
  for (const [field, v] of Object.entries(base)) {
    if (isObject(v) && Object.hasOwn(v, 'enabled')) { delete v.enabled; if (!Object.keys(v).length) delete base[field]; }
  }
  if (enabled?.enabled !== undefined) base.enabled = enabled.enabled;
  for (const [field, v] of Object.entries(enabled ?? {})) {
    if (field !== 'enabled') base[field] = { ...(isObject(base[field]) ? base[field] : {}), enabled: v.enabled };
  }
  return Object.keys(base).length ? base : undefined;
}

/** 設定（prefKeys の組）を置ける範囲: 各キーの範囲の共通部分。表に無いキーを含む・キーの無い設定はこの PC だけ */
export function allowedScopes(prefKeys) {
  if (!Array.isArray(prefKeys) || !prefKeys.length) return [HOST];
  let out = SCOPES;
  for (const key of prefKeys) {
    const scopes = SCOPE_TABLE[key];
    if (!scopes) return [HOST];
    out = out.filter((scope) => scopes.includes(scope));
  }
  return out;
}

/** 範囲を書かなかったときの範囲: この PC → アカウント → フォルダー */
export const defaultScope = (allowed) => (allowed.includes(HOST) ? HOST : allowed.includes(ACCOUNT) ? ACCOUNT : FOLDER);

// ---- 組み立て（層 → 頂）

function composeBackends(account, host) {
  if (own(host, 'backends') && host.backends === null) return undefined;   // この PC では backends を継がない
  const wide = normalizeBackends(account.backends);
  const narrow = isObject(host.backends) ? host.backends : undefined;
  if (!wide && !narrow) return undefined;
  const out = copy(wide ?? {});
  for (const [id, row] of Object.entries(narrow ?? {})) {
    if (!isObject(row)) continue;
    const merged = { ...out[id] };
    for (const [field, value] of Object.entries(row)) {
      if (present(value)) merged[field] = copy(value);
      else delete merged[field];   // 狭い層の null は墓標
    }
    if (Object.keys(merged).length) out[id] = merged;
    else delete out[id];
  }
  return out;
}

/** 層から組んだ、頂のキー 1 つの値（無ければ undefined） */
function composeKey({ account, host }, key) {
  if (key === 'backends') return composeBackends(account, host);
  const scopes = SCOPE_TABLE[key];
  if (isFieldKey(key)) {
    const narrow = scopes.includes(HOST) && own(host, key) ? host[key] : undefined;
    const wide = scopes.includes(ACCOUNT) ? norm(account[key]) : undefined;
    if (narrow === null) return undefined;   // 前の版の墓標
    // 入切だけを層に持つキーは、層の入切だけを重ねる（入切の無い値・壊れた値は無いのと同じ。頂の側は recompose が残す）
    if (NUMBERS_AT_TOP.has(key)) {
      const only = stackFields(layerObject(key, wide), layerObject(key, narrow));
      const kept = scopes.includes(HOST) ? withoutMarked(only, host, key) : only;
      // 項目が全部この PC で外されているときは、空のオブジェクト（頂が空のオブジェクトに書き換えられた形）
      return kept ?? (scopes.includes(HOST) && itemMarks(host, key).length ? {} : undefined);
    }
    // オブジェクトでない値（壊れた設定）は前と同じに、狭い層のものを丸ごと使う
    if (present(narrow) && !isObject(narrow)) return copy(narrow);
    if (present(wide) && !isObject(wide)) return narrow === undefined ? copy(wide) : (stackFields(layerObject(key, narrow)) ?? {});
    const stackedFields = stackFields(layerObject(key, wide), layerObject(key, narrow));
    const stacked = scopes.includes(HOST) ? withoutMarked(stackedFields, host, key) : stackedFields;
    return stacked ?? (isObject(wide) || isObject(narrow) ? {} : undefined);
  }
  if (scopes.includes(HOST) && own(host, key)) return copy(normalizeValue(key, host[key]));
  if (scopes.includes(ACCOUNT)) return copy(normalizeValue(key, account[key]));
  return undefined;
}

/** keys（頂のキー）を層から組み直した prefs の写し。表に無いキーには触れない */
function recompose(prefs, layers, keys = TOP_KEYS) {
  const next = { ...prefs, scopes: { ...(isObject(prefs.scopes) ? prefs.scopes : {}), account: layers.account, host: layers.host, folders: layers.folders } };
  for (const key of keys) {
    if (!TOP_KEYS.includes(key)) continue;
    const value = composeKey(layers, key);
    // 入切だけを層に持つキーは、頂の数を残して入切だけを組み直す（戻す操作でも前の版の数が消えない）
    const top = NUMBERS_AT_TOP.has(key) ? overlayEnabled(prefs[key], value) : value;
    if (top === undefined) delete next[key];
    else next[key] = top;
  }
  return next;
}

/** 層から組んだ頂の値（TOP_KEYS だけ。試験と、移行の確かめに使う） */
export function composeTop(prefs) {
  const layers = layersOf(prefs);
  const out = {};
  for (const key of TOP_KEYS) {
    const value = composeKey(layers, key);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** 頂の値を比べられる形で（TOP_KEYS だけ） */
export function effectiveTop(prefs) {
  const out = {};
  for (const key of TOP_KEYS) {
    const value = normalizeValue(key, prefs?.[key]);
    if (value !== undefined) out[key] = copy(value);
  }
  return out;
}

// ---- 取り込み（頂 → 層）

function importBackends(prefs, account, host, pin) {
  const desired = normalizeBackends(prefs.backends);
  if (desired === undefined) {
    if (composeBackends(account, host) === undefined) return;
    // 頂に backends が無い: 広い層にあれば墓標、この PC の層だけが持っていたなら消す
    if (normalizeBackends(account.backends) !== undefined) host.backends = null;
    else delete host.backends;
    return;
  }
  // 頂に backends がある: 層のどこかにオブジェクトが要る
  if (host.backends === null || (!isObject(host.backends) && !isObject(account.backends))) host.backends = {};
  const wide = normalizeBackends(account.backends) ?? {};
  const ids = new Set([...Object.keys(desired), ...Object.keys(wide), ...Object.keys(isObject(host.backends) ? host.backends : {})]);
  for (const id of ids) {
    const row = isObject(host.backends) && isObject(host.backends[id]) ? host.backends[id] : null;
    const fields = new Set([...Object.keys(desired[id] ?? {}), ...Object.keys(wide[id] ?? {}), ...Object.keys(row ?? {})]);
    for (const field of fields) {
      const want = norm(desired[id]?.[field]);
      const inherited = norm(wide[id]?.[field]);
      const pinned = pin?.backendId === id && pin?.key === field;
      if (row && Object.hasOwn(row, field)) {
        if (isDeepStrictEqual(norm(row[field]), want)) continue;
        if (want !== undefined) row[field] = copy(want);
        else if (inherited !== undefined) row[field] = null;
        else delete row[field];
      } else if (!isDeepStrictEqual(inherited, want) || (pinned && want !== undefined)) {
        if (!isObject(host.backends)) host.backends = {};
        if (!isObject(host.backends[id])) host.backends[id] = {};
        host.backends[id][field] = want === undefined ? null : copy(want);
      }
    }
  }
}

/**
 * 項目ごとに重ねるキーの取り込み（頂がオブジェクトのとき）: この PC の層には、頂の項目のうちアカウントの値と違うものだけを置く
 * （この PC が持っていて同じなら動かさない）。頂に無い項目は、この PC の層から外し、アカウントにあれば墓標（null）を置く
 * （アカウントの項目が層から組み直した値に残らないように）。すでにある墓標は、頂に項目が出るまで残す（アカウントが後で値を変えても外れたまま）。
 * 空になれば層のキーごと外す。前のキー全体の墓標は、頂がオブジェクトになったら項目ごとの形に置き換える。
 */
function importFields(prefs, key, account, host) {
  const desired = fieldsOf(prefs, key);
  if (tombstone(host, key)) delete host[key];
  const wide = fieldsOf(account, key);
  const compare = stackFields(FIELD_DEFAULTS[key], wide) ?? {};
  const narrow = fieldsOf(host, key);
  const next = {};
  for (const [field, value] of Object.entries(desired)) {
    if (own(narrow, field) && isDeepStrictEqual(narrow[field], value)) next[field] = copy(value);
    else if (!isDeepStrictEqual(compare[field], value)) next[field] = copy(value);
  }
  // 墓標: 頂に項目が無く、アカウントにあるものだけ（アカウントから項目が消えた墓標は要らない）
  for (const field of Object.keys(wide)) if (!Object.hasOwn(desired, field)) next[field] = null;
  // 頂が空のオブジェクトで、アカウントの値がオブジェクトでないときは、空のオブジェクトを置く（組み直しが頂と同じになる）
  if (!Object.keys(next).length && !Object.keys(desired).length && !isObject(account[key])) host[key] = {};
  else if (!Object.keys(next).length) delete host[key];
  else if (!isDeepStrictEqual(host[key], next)) host[key] = next;
}

/**
 * 頂の値を層へ取り込む（同期・純粋）。頂を書いた口（core/store.mjs の setPref など）が書く前に通し、起動でも 1 回通す
 * （前の版が頂だけを書いた差分を、この PC の層へ移す）。キーごとに、層から組んだ値が頂と違うところだけを書き換える:
 *   A だけのキー → A へ。H だけのキー → H へ。A と H のキー → H へ（頂と A が同じで H に自分の値が無ければ触らない。
 *   頂から消えていて A に値があれば H に墓標）。pin（{ key, backendId? }）のキーは、A と同じ値でも H に置く（人がこの PC で選んだ印）。
 * 移行が済んでいなければ（層が無い前の形）何もしない。変わらなければ null（書かない）、変われば { prefs }。
 */
export function importTop(prefs, { pin = null } = {}) {
  if (!scoped(prefs)) return null;
  const before = layersOf(prefs);
  const account = structuredClone(before.account);
  const host = structuredClone(before.host);
  for (const key of TOP_KEYS) {
    if (key === 'backends') { importBackends(prefs, account, host, pin); continue; }
    const scopes = SCOPE_TABLE[key];
    if (isFieldKey(key) && scopes.includes(HOST) && scopes.includes(ACCOUNT) && isObject(prefs[key])) { importFields(prefs, key, account, host); continue; }
    const want = normalizeValue(key, prefs[key]);
    if (!scopes.includes(HOST)) {
      if (!isDeepStrictEqual(normalizeValue(key, account[key]), want)) { if (want === undefined) delete account[key]; else account[key] = copy(want); }
      continue;
    }
    if (!scopes.includes(ACCOUNT)) {
      if (!isDeepStrictEqual(normalizeValue(key, host[key]), want)) { if (want === undefined) delete host[key]; else host[key] = copy(want); }
      continue;
    }
    const inherited = normalizeValue(key, account[key]);
    if (own(host, key)) {
      if (isDeepStrictEqual(normalizeValue(key, host[key]), want)) continue;
      if (want !== undefined) host[key] = copy(want);
      else if (inherited !== undefined) host[key] = null;
      else delete host[key];
    } else if (!isDeepStrictEqual(inherited, want) || (pin?.key === key && want !== undefined)) {
      host[key] = want === undefined ? null : copy(want);
    }
  }
  if (isDeepStrictEqual(account, before.account) && isDeepStrictEqual(host, before.host)) return null;
  return { prefs: { ...prefs, scopes: { ...(isObject(prefs.scopes) ? prefs.scopes : {}), account, host, folders: before.folders } } };
}

// ---- 層を書く（アカウント・フォルダーの範囲。この PC の範囲は頂へ書いて importTop で取り込む）

function setField(layer, key, value) {
  if (present(value)) layer[key] = copy(value);
  else delete layer[key];
}

/**
 * 項目ごとに重ねるキーの層への書き込み: その層で持つ項目（null の項目は外す）。項目が無ければ層のキーごと外す。
 * marks（この PC の層だけ）を付けると、null の項目を墓標として残す（広い層の項目をこの PC では外す印。置く・外すのは呼ぶ側が決める）
 */
function setFields(layer, key, value, { marks = false } = {}) {
  const fields = fieldsOf({ [key]: value }, key);
  if (marks && isObject(value)) for (const [field, v] of Object.entries(value)) if (v === null) fields[field] = null;
  if (Object.keys(fields).length) layer[key] = fields;
  else delete layer[key];
}

/** この PC の層の墓標のうち、アカウントに項目があるものだけを残す（アカウントから消えた項目の墓標は要らない） */
function pruneMarks(host, account, key) {
  if (!isObject(host[key])) return;
  const wide = fieldsOf(account, key);
  for (const field of itemMarks(host, key)) if (!Object.hasOwn(wide, field)) delete host[key][field];
  if (!Object.keys(host[key]).length) delete host[key];
}

/** setPref と同じ形で、層の key と backends[backendId][key] を書く。null は消す（広い層を継ぐ） */
function writeLayer(layer, key, value, backendId, { marks = false } = {}) {
  if (isFieldKey(key)) { setFields(layer, key, value, { marks }); return; }
  setField(layer, key, value);
  if (backendId && PER_BACKEND_KEYS.includes(key)) {
    const previous = isObject(layer.backends) ? layer.backends[backendId] : Object.fromEntries(['mode', 'model'].filter((k) => present(layer[k])).map((k) => [k, layer[k]]));
    const row = { ...(isObject(previous) ? previous : {}) };
    setField(row, key, value);
    layer.backends = { ...(isObject(layer.backends) ? layer.backends : {}), [backendId]: row };
  }
}

function clearLayer(layer, keys, backendId) {
  for (const key of keys) {
    delete layer[key];
    if (backendId && PER_BACKEND_KEYS.includes(key) && isObject(layer.backends) && isObject(layer.backends[backendId])) {
      layer.backends = { ...layer.backends, [backendId]: { ...layer.backends[backendId] } };
      delete layer.backends[backendId][key];
    }
  }
}

const emptyFolder = (row) => Object.entries(row).every(([key, value]) => !present(value) || (key === 'backends' && !Object.keys(normalizeBackends(value) ?? {}).length));

/**
 * フォルダーの行を書き換えて、最後に書いた順の末尾へ置き直す。空になった行は消す。行が FOLDER_LIMIT 件あるときに新しい行を
 * 足そうとしたら、古い行を押し出さずに投げる（code: FOLDER_LIMIT_REACHED。移行で写した行・人が選んだ行を黙って消さない。人が消してから足す）
 */
function touchFolder(folders, folder, change) {
  const existed = Object.hasOwn(folders, folder);
  const row = structuredClone(isObject(folders[folder]) ? folders[folder] : {});
  delete folders[folder];
  change(row);
  if (emptyFolder(row)) return;
  if (!existed && Object.keys(folders).length >= FOLDER_LIMIT) {
    throw Object.assign(new Error(`folder settings are full (${FOLDER_LIMIT}); remove a folder before adding ${folder}`), { code: FOLDER_LIMIT_REACHED });
  }
  folders[folder] = row;
}

function assertScope(scope, folder) {
  if (scope !== ACCOUNT && scope !== HOST && scope !== FOLDER) throw new Error(`unknown settings scope: ${scope}`);
  if (scope === FOLDER && (typeof folder !== 'string' || !folder)) throw new Error('folder scope needs a folder');
}

/**
 * 範囲を決めて 1 つのキーを書いた prefs を返す（同期・純粋。core/store.mjs の setScopedPref が書く）。
 * account・folder の範囲で使う（host は頂へ書いて importTop で取り込む。前の口と同じ）。null は層から消す（広い層を継ぐ）。
 * 項目ごとに重ねるキー（FIELD_KEYS）は host の層にも直接書く。value はその層で持つ項目だけのオブジェクトで、層の値を置き換える。
 * backendId を付けると、mode・model・effort・account はその層の backends[backendId] にも書く。頂は書いたキーだけ組み直す。
 */
export function withScopedValue(prefs, key, value, backendId, { scope, folder } = {}) {
  assertScope(scope, folder);
  if (scope === HOST && !isFieldKey(key)) throw new Error('host scope writes go through the top (setPref)');
  if (!SCOPE_TABLE[key]?.includes(scope)) throw new Error(`${key} cannot be set at the ${scope} scope`);
  const layers = layersOf(prefs);
  const next = { account: structuredClone(layers.account), host: structuredClone(layers.host), folders: structuredClone(layers.folders) };
  if (scope === FOLDER) touchFolder(next.folders, folder, (row) => writeLayer(row, key, value, backendId));
  else writeLayer(scope === HOST ? next.host : next.account, key, value, backendId, { marks: scope === HOST });
  if (isFieldKey(key) && scope !== FOLDER) pruneMarks(next.host, next.account, key);
  return recompose(prefs, next, scope === ACCOUNT ? [key, 'backends'] : scope === HOST ? [key] : []);
}

/** 項目ごとに重ねるキーについて、その範囲の層が持つ項目（無ければ空。この PC で層が無い前の形は頂）。書く前に、その層へ重ねる元に使う */
export function ownFields(prefs, key, { scope = HOST, folder } = {}) {
  assertScope(scope, folder);
  if (!scoped(prefs)) return scope === HOST ? fieldsOf(prefs, key) : {};
  const layers = layersOf(prefs);
  return fieldsOf(scope === FOLDER ? layers.folders[folder] : scope === HOST ? layers.host : layers.account, key);
}

/** 項目ごとに重ねるキーについて、その範囲より広い層（と既定）から継ぐ項目 */
function inheritedFields(prefs, key, { scope = HOST } = {}) {
  const layers = layersOf(prefs);
  const wide = scope !== ACCOUNT && SCOPE_TABLE[key].includes(ACCOUNT) ? fieldsOf(layers.account, key) : undefined;   // 表に A が無いキーは、A の層に値が残っていても継がない
  return stackFields(FIELD_DEFAULTS[key], wide, scope === FOLDER ? fieldsOf(layers.host, key) : undefined) ?? {};
}

/**
 * 項目ごとに重ねるキーを書くとき、その範囲の層に置く項目。patch（今回の書き込みで変えた項目）があれば、層が今持つ項目に patch だけを重ねる。
 * 無ければ（同期など全体を受けたとき）all のうち、層がすでに持つ項目と、広い層・既定と違う項目だけを置く
 */
export function layerFields(prefs, key, { scope = HOST, folder, patch, all } = {}) {
  const mine = ownFields(prefs, key, { scope, folder });
  const marks = ownMarks(prefs, key, { scope });
  const withMarks = (fields) => { for (const field of marks) if (!Object.hasOwn(fields, field)) fields[field] = null; return fields; };
  if (patch !== undefined) {
    // 項目を変えるとその項目の墓標は外れ、null の項目（その項目の ↺）は項目も墓標も外す
    if (isObject(patch)) for (const field of Object.keys(patch)) { const at = marks.indexOf(field); if (at >= 0) marks.splice(at, 1); }
    return withMarks({ ...mine, ...fieldsOf({ [key]: patch }, key) });
  }
  const inherited = inheritedFields(prefs, key, { scope });
  const out = { ...mine };
  for (const [field, value] of Object.entries(fieldsOf({ [key]: all }, key))) if (own(mine, field) || !isDeepStrictEqual(inherited[field], value)) { out[field] = value; const at = marks.indexOf(field); if (at >= 0) marks.splice(at, 1); }
  return withMarks(out);
}

/** 項目ごとに重ねるキーの、項目ごとの出どころ（範囲から広い方へ、その項目を持つ最初の層。無ければ既定）。項目は、層が持つ項目と既定の項目 */
export function fieldSources(prefs, key, { scope = HOST, folder } = {}) {
  const layers = layersOf(prefs);
  const order = (scope === FOLDER ? [FOLDER, HOST, ACCOUNT] : scope === HOST ? [HOST, ACCOUNT] : [ACCOUNT]).filter((level) => SCOPE_TABLE[key].includes(level));
  const layerOf = (level) => (level === FOLDER ? layers.folders[folder] : level === HOST ? layers.host : layers.account);
  const names = new Set(Object.keys(FIELD_DEFAULTS[key] ?? {}));
  const marked = scope === ACCOUNT ? [] : itemMarks(layers.host, key);   // この PC で外した項目は、アカウントの値が効かない
  for (const level of order) for (const field of Object.keys(fieldsOf(layerOf(level), key))) names.add(field);
  return Object.fromEntries([...names].map((field) => [field,
    order.find((level) => (Object.hasOwn(fieldsOf(layerOf(level), key), field) && !(level === ACCOUNT && marked.includes(field))) || (level === HOST && tombstone(layers.host, key))) ?? DEFAULT]));
}

/** 項目ごとに重ねるキーについて、この PC の層の墓標の項目（この PC の範囲だけ。ほかの範囲・層が無い前の形は空）。書く前に、墓標を残すために使う */
export function ownMarks(prefs, key, { scope = HOST } = {}) {
  return scope === HOST && scoped(prefs) ? itemMarks(layersOf(prefs).host, key) : [];
}

/**
 * 範囲の層から keys を外した prefs を返す（同期・純粋）。その範囲は自分の値を持たなくなり、広い範囲の値（無ければ既定）が効く。
 * host の範囲も層から直接外す（頂へ null を書くと、広い層に値があるとき墓標になって「既定」に固まるため）。
 * item を渡すと、項目ごとに重ねるキー（FIELD_KEYS）はその層のその項目だけを外す（項目の値も墓標も。ほかの項目は残す。項目が無くなれば層のキーごと外す）。
 * キーごと外すと、この PC の層の墓標もすべて消える
 */
export function withoutScopedValue(prefs, keys, backendId, { scope, folder, item } = {}) {
  assertScope(scope, folder);
  const layers = layersOf(prefs);
  const next = { account: structuredClone(layers.account), host: structuredClone(layers.host), folders: structuredClone(layers.folders) };
  const clear = (layer) => {
    const whole = item === undefined ? keys : keys.filter((key) => !isFieldKey(key));
    for (const key of keys) {
      if (whole.includes(key)) continue;
      if (isObject(layer[key])) delete layer[key][item];
      if (!isObject(layer[key]) || !Object.keys(layer[key]).length) delete layer[key];   // キー全体の墓標・壊れた値は項目を外すとなくなる
    }
    clearLayer(layer, whole, backendId);
  };
  if (scope === FOLDER) {
    if (isObject(next.folders[folder])) {
      const row = next.folders[folder];
      clear(row);
      if (emptyFolder(row)) delete next.folders[folder];
    }
    return recompose(prefs, next, []);
  }
  clear(scope === ACCOUNT ? next.account : next.host);
  return recompose(prefs, next, [...keys, ...(backendId ? ['backends'] : [])]);
}

// ---- 読む（範囲ごとの見え方と、値の出どころ）

/** フォルダーの行の、エージェント 1 つ分の値（mode・model・effort・account・endpoint）。無ければ null */
export function folderRowFor(row, backendId) {
  if (!isObject(row)) return null;
  if (isObject(row.backends)) return isObject(row.backends[backendId]) ? row.backends[backendId] : null;
  if (row.backend !== backendId) return null;
  return Object.fromEntries([...PER_BACKEND_KEYS, 'endpoint'].filter((key) => own(row, key) && row[key] !== undefined).map((key) => [key, row[key]]));
}

/**
 * フォルダー（repoDefaultKey でまとめたパス）の設定。新しい会話の既定・送る前の予約に使う。無ければ null。
 * { backend, worktree, rowFor(backendId) }。rowFor はそのエージェントの値（無ければ null）
 */
export function folderChoice(prefs, folder) {
  const row = layersOf(prefs).folders[folder];
  if (!isObject(row)) return null;
  return { backend: row.backend, worktree: row.worktree, rowFor: (backendId) => folderRowFor(row, backendId) };
}

/** 前の版の送ったリポジトリの記憶（repoDefaults の 1 行）を、フォルダーの層の行へ。値はそのエージェントの行に入れる */
export function folderFromRepoDefault(row) {
  if (!isObject(row)) return null;
  const { backend, worktree, at, ...rest } = row;
  const fields = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
  const out = {};
  if (present(backend)) {
    out.backend = backend;
    out.backends = { [backend]: fields };
  } else Object.assign(out, fields);
  if (worktree !== undefined) out.worktree = worktree;
  return out;
}

/** フォルダーの層を、前の版の repoDefaults の形（{ [folder]: { backend, mode, model, effort, account, endpoint, worktree } }）で */
export function foldersAsRepoDefaults(prefs) {
  const out = {};
  for (const [folder, row] of Object.entries(layersOf(prefs).folders)) {
    if (!isObject(row)) continue;
    // 委譲の設定（delegationRouting）は 1 件として数える（画面の「変更 n 件」。中身は層を読む）
    out[folder] = { ...(present(row.backend) ? { backend: row.backend, ...(folderRowFor(row, row.backend) ?? {}) } : {}), ...(row.worktree !== undefined ? { worktree: row.worktree } : {}),
      ...(Object.keys(fieldsOf(row, 'delegationRouting')).length ? { delegationRouting: fieldsOf(row, 'delegationRouting') } : {}) };
  }
  return out;
}

/**
 * 範囲ごとの見え方（設定の読みに渡す prefs）。host は頂そのもの。account は A の値か既定。
 * folder は頂にフォルダーの値を重ねたもの（エージェントごとの値は、そのフォルダーで選ぶエージェントの行から）
 */
export function viewAt(prefs, scope = HOST, folder) {
  if (scope === HOST || !scope || !scoped(prefs)) return prefs ?? {};
  const layers = layersOf(prefs);
  const view = { ...prefs };
  if (scope === ACCOUNT) {
    for (const key of Object.keys(SCOPE_TABLE)) {
      if (!SCOPE_TABLE[key].includes(ACCOUNT)) continue;
      const value = normalizeValue(key, layers.account[key]);
      if (value === undefined) delete view[key];
      else view[key] = copy(value);
    }
    return view;
  }
  const row = layers.folders[folder];
  if (!isObject(row)) return view;
  for (const [key, value] of Object.entries(row)) {
    if (!SCOPE_TABLE[key]?.includes(FOLDER) || !present(value) || key === 'backends' || PER_BACKEND_KEYS.includes(key)) continue;
    if (isFieldKey(key)) {
      const merged = stackFields(view[key], value);
      if (merged !== undefined) view[key] = merged;
      continue;
    }
    view[key] = copy(value);
  }
  const backendId = view.backend;
  const picked = folderRowFor(row, backendId);
  if (picked) {
    for (const key of PER_BACKEND_KEYS) if (present(picked[key])) view[key] = copy(picked[key]);
  }
  const rows = normalizeBackends(row.backends);
  if (rows && Object.keys(rows).length) {
    const merged = copy(isObject(view.backends) ? view.backends : {});
    for (const [id, fields] of Object.entries(rows)) merged[id] = { ...merged[id], ...copy(fields) };
    view.backends = merged;
  }
  return view;
}

function layerHas(layer, key, backendId, { tombstone }) {
  if (!isObject(layer)) return false;
  if (Object.hasOwn(layer, key) && (tombstone || present(layer[key]))) return true;
  if (!backendId || !PER_BACKEND_KEYS.includes(key)) return false;
  const row = isObject(layer.backends) ? layer.backends[backendId] : null;
  return isObject(row) && Object.hasOwn(row, key) && (tombstone || present(row[key]));
}

/**
 * 値の出どころ: scope から広い方へ、自分の値を持つ最初の層（この PC の墓標も「この PC」）。どこにも無ければ既定。
 * keys は設定の prefKeys（どれか 1 つでも持てばその層）。backendId を渡すと、エージェントごとの値（backends[id]）も見る。
 * 表に無いキーは、頂にあれば host。
 */
export function sourceOf(prefs, keys, { scope = HOST, folder, backendId } = {}) {
  const list = Array.isArray(keys) ? keys : [keys];
  if (!list.length || !scoped(prefs) || list.some((key) => !SCOPE_TABLE[key])) {
    return list.some((key) => present(prefs?.[key])) ? HOST : DEFAULT;
  }
  const layers = layersOf(prefs);
  const order = scope === FOLDER ? [FOLDER, HOST, ACCOUNT] : scope === HOST ? [HOST, ACCOUNT] : [ACCOUNT];
  for (const level of order) {
    const layer = level === FOLDER ? layers.folders[folder] : level === HOST ? layers.host : layers.account;
    if (list.some((key) => SCOPE_TABLE[key].includes(level) && layerHas(layer, key, backendId, { tombstone: level === HOST }))) return level;
  }
  return DEFAULT;
}

/**
 * 1 つのキーの効いている値と出どころ（会話 → F → H → A → 既定）。
 * conversation は会話ごとの上書き（{ [key]: value }）、folder はフォルダーのキー、backendId はエージェントごとのキーで見るエージェント、
 * fallback は既定の値。{ value, source }。source は conversation / folder / host / account / default
 */
export function resolve(prefs, key, { conversation, folder, backendId, fallback } = {}) {
  if (own(conversation, key) && present(conversation[key])) return { value: conversation[key], source: CONVERSATION };
  const scopes = SCOPE_TABLE[key];
  if (folder && scopes?.includes(FOLDER) && scoped(prefs)) {
    const row = layersOf(prefs).folders[folder];
    const value = PER_BACKEND_KEYS.includes(key) && backendId ? norm(folderRowFor(row, backendId)?.[key]) : own(row, key) ? norm(row[key]) : undefined;
    if (value !== undefined) return { value: isFieldKey(key) ? stackFields(prefs?.[key], value) : value, source: FOLDER };
  }
  const top = prefs ?? {};
  const rows = top.backends;
  const value = PER_BACKEND_KEYS.includes(key) && backendId && isObject(rows) ? norm(rows[backendId]?.[key]) : normalizeValue(key, top[key]);
  const source = sourceOf(prefs, [key], { scope: HOST, backendId });
  return value === undefined ? { value: fallback, source: source === HOST ? HOST : DEFAULT } : { value, source };
}
