// 設定の範囲（core/settings-scope.mjs・core/prefs-migrations.mjs の migrateSettingScopesOnce・core/ops/settings.mjs）。
//   - 一度きりの移行: 乱数で作った多数の設定で、効いている値（頂）が 1 つも変わらない・層から組み直しても同じ・2 回目は何もしない・
//     渡した設定を書き換えない・印は 1 回だけ・アカウントの層に null を置かない・フォルダーは最後に使った 50 件
//   - 版を戻して上げ直す: 前の版が頂だけを書いた差分は、起動の取り込みでこの PC の層へ入り、アカウント・フォルダーは変わらない
//   - 層を書く口: フォルダーの件数の上限・優先順位（会話 → F → H → A → 既定）と出どころ・この PC の墓標
//   - 起動の書き込み（子プロセスで起動 1 回分ずつ。server.mjs と同じ呼び方）: 途中で失敗しても元のまま・やり直せる・2 回目は 1 バイトも変えない
//   - 承認モードの始まり（本物のエージェントのモードの表を、ホストの種類ごとに子プロセスで取る）: 今までの利用者は更新の前後でも、
//     古い版へ戻しても、エージェント・ホストの種類ごとに同じモードから始まる・新しく入れた人は Bypass から・2 回流しても変わらない。
//     今までの利用者は prefs.json が無くても、データ置き場の前の版の跡（会話の記録の DB・形式番号・形式 1 の JSON）で見分ける
//   - ops: settings.get・list・set・reset の scope・folder、出どころ、危険度は設定のまま（human-only は A でも agent に無い）
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  ACCOUNT, HOST, FOLDER, DEFAULT, CONVERSATION, FOLDER_LIMIT, FOLDER_LIMIT_REACHED, SETTING_SCOPES, PER_BACKEND_KEYS, SCOPE_TABLE, TOP_KEYS, FIELD_KEYS,
  composeTop, effectiveTop, importTop, withScopedValue, withoutScopedValue, sourceOf, resolve, foldersAsRepoDefaults, layersOf, viewAt,
} from '../../core/settings-scope.mjs';
import { migrateSettingScopesOnce, DEVIN_ACP_CANDIDATES, formerStartingMode, startModePins } from '../../core/prefs-migrations.mjs';
import { PRIOR_USE_FILES, priorUseOf } from '../../core/data-schema.mjs';
import { knownMode, startingMode } from '../../core/modes.mjs';
import paths from '../../core/paths.cjs';
import { normalizeSettings as normalizeRoutingSettings, layerRouting } from '../../core/delegation-routing.mjs';
import { DEFAULT_PC_SETTINGS } from '../../core/notify/policy.mjs';
import { registry } from '../../core/ops/index.mjs';
import { defineOp } from '../../core/ops/registry.mjs';
import { mcpTools } from '../../core/ops/surfaces/mcp.mjs';
import { controlTexts } from '../../core/ops/surfaces/control.mjs';
import { z } from 'zod';
import { ROOT } from '../lib/server.mjs';

export const name = 'settings-scope';
export const title = '設定の範囲: 移行で効いている値が変わらない（乱数の全数）・版を戻した差分はこの PC へ・優先順位と出どころ・起動の書き込み・ops の scope';

const canon = (value) => JSON.stringify(value, (key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
const sameJson = (a, b) => canon(a) === canon(b);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const withoutKeys = (object, keys) => Object.fromEntries(Object.entries(object).filter(([k]) => !keys.includes(k)));

// 同じ種から同じ並びを出す乱数（落ちた例を作り直せる）
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const CASES = 400;
const SEED = 20261205;
const BACKEND_IDS = ['claude', 'codex', 'fake', 'antigravity'];
const VALUES = ['x', 'ja', '', 0, 7, true, false, [1, 'a'], { a: 1, b: { c: null } }, { enabled: false }];

// 乱数の例を、表（SCOPE_TABLE）のキーの並びから切り離す: 下のキーは、この試験を書いた時点の表のキー。乱数の主な流れはこのキーだけで引き、
// 後から表に足したキーは別の流れ（副）で引く。キーを足しても、主な流れの 400 例は同じまま（足したキーの分だけ例が入れ替わって、
// 別の不具合が偶然出たり隠れたりしない）。副の流れも 400 例ごとに引く（足したキーも乱数の全数に入る）
const BASE_KEYS = Object.freeze([
  'locale', 'composerHistoryRecall', 'composerSuggestions', 'notifyEvents', 'autoCompaction', 'primaryHost', 'delegationRouting', 'claudeAccount', 'backend', 'model',
  'effort', 'mode', 'account', 'backends', 'shellTool', 'contextRebuild', 'chromeIdleCloseMinutes', 'confirmAgentSites', 'confirmExternalLoads', 'agentSitePermissions',
  'externalSitePermissions', 'chromeProfileNotes', 'chromeNewProfile', 'browserAccess', 'chromeProfiles', 'computerUse', 'voice', 'botEnablement', 'plus',
  'memoryLearnBackend', 'memoryLearnAt', 'memoryLearnPaused', 'memoryAutoLearn', 'memoryLearnFrom', 'plyInstructions', 'addedContext',
]);

/** 表からアカウントの層を外したキー（この試験を書いた時点ではアカウントにも置けた）。乱数の例を作るときだけ、前の表と同じ数の値を引く */
const RETIRED_ACCOUNT = Object.freeze(['delegationRouting']);

function stream(rand) {
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const chance = (p) => rand() < p;
  const value = () => (chance(0.12) ? null : structuredClone(pick(VALUES)));
  const row = () => {
    if (chance(0.08)) return pick([null, 'junk']);
    const out = {};
    for (const field of [...PER_BACKEND_KEYS, 'endpoint']) if (chance(0.4)) out[field] = chance(0.2) ? null : pick(['fast', 'smart', 'bypass', 'a1', '']);
    return out;
  };
  const backends = () => {
    if (chance(0.1)) return pick([null, [], {}, 'junk']);
    const out = {};
    for (const id of BACKEND_IDS) if (chance(0.5)) out[id] = row();
    return out;
  };
  return { rand, pick, chance, value, row, backends };
}

function generator(seed) {
  const main = stream(mulberry32(seed));
  const side = stream(mulberry32(seed ^ 0x9e3779b9));
  /** そのキーを引く流れ（この試験を書いた時点のキーは主、後から足したキーは副） */
  const forKey = (key) => (BASE_KEYS.includes(key) ? main : side);
  const top = () => {
    const prefs = {};
    for (const key of TOP_KEYS) {
      const h = forKey(key);
      if (!h.chance(0.45)) continue;
      prefs[key] = key === 'backends' ? h.backends() : key === 'notifyEvents' ? (h.chance(0.2) ? null : { done: h.chance(0.5), reply: true, failed: h.chance(0.5) }) : h.value();
    }
    return prefs;
  };
  return { ...main, forKey, top };
}

/** 前の版の prefs.json（頂だけ。表に無いキー・送ったリポジトリの記憶・済んだ移行の印を含む）と、移行に渡す引数 */
function legacyCase(g, i) {
  const prefs = g.top();
  if (g.chance(0.3)) prefs.someFutureKey = g.value();
  if (g.chance(0.3)) prefs.linkOpen = 'internal';
  if (g.chance(0.5)) prefs.migrations = g.chance(0.5) ? [DEVIN_ACP_CANDIDATES] : [];
  if (g.chance(0.7)) {
    const rows = {};
    const count = Math.floor(g.rand() * 61);
    for (let n = 0; n < count; n++) {
      const dir = `D:/repo-${i}-${n}`;
      if (g.chance(0.05)) { rows[dir] = g.pick([null, 'junk', 3]); continue; }
      const r = { backend: g.pick(BACKEND_IDS), at: g.chance(0.1) ? undefined : Math.floor(g.rand() * 1000) };
      for (const field of ['mode', 'model', 'effort', 'account', 'endpoint']) if (g.chance(0.5)) r[field] = g.pick(['fast', 'smart', 'bypass', 'a1', 'http://x']);
      if (g.chance(0.3)) r.worktree = g.chance(0.8) ? g.chance(0.5) : null;
      if (r.at === undefined) delete r.at;
      rows[dir] = r;
    }
    prefs.repoDefaults = rows;
  }
  // ふつうは無いが、前から層がある（壊れていない形）こともある
  let preexisting = false;
  if (g.chance(0.1)) {
    preexisting = true;
    const account = {};
    // 委譲の設定は表からアカウントの層を外した（RETIRED_ACCOUNT）。乱数の流れを変えないため（上の BASE_KEYS と同じ考え）、前と同じ数だけ引いて、層には入れない
    for (const key of TOP_KEYS) {
      if (!(SCOPE_TABLE[key].includes(ACCOUNT) || RETIRED_ACCOUNT.includes(key)) || key === 'backends' || !g.forKey(key).chance(0.2)) continue;
      const value = g.forKey(key).pick(VALUES);
      if (SCOPE_TABLE[key].includes(ACCOUNT)) account[key] = value;
    }
    if (g.chance(0.3)) account.backends = { claude: { model: 'wide' } };
    const host = {};
    for (const key of TOP_KEYS) if (SCOPE_TABLE[key].includes(HOST) && key !== 'backends' && g.forKey(key).chance(0.2)) host[key] = g.forKey(key).value();
    prefs.scopes = { account, host, folders: { 'E:/old-1': { backend: 'claude', backends: { claude: { model: 'm' } } } }, extra: 1 };
  }
  const syncedKeys = TOP_KEYS.filter((key) => g.forKey(key).chance(0.4));
  const notifyPc = g.chance(0.4) ? { done: false, reply: g.chance(0.5), failed: true } : null;
  return { prefs, syncedKeys, notifyPc, preexisting };
}

/** 失敗を性質ごとに 1 例だけ控えて、最後にまとめて t.ok する */
function collector() {
  const names = [];
  const fails = new Map();
  return {
    check(name, cond, detail) {
      if (!names.includes(name)) names.push(name);
      if (!cond && !fails.has(name)) fails.set(name, typeof detail === 'function' ? detail() : detail);
    },
    report(t) { for (const name of names) t.ok(name, !fails.has(name), fails.has(name) ? String(fails.get(name)).slice(0, 2000) : undefined); },
  };
}

// ---- 起動 1 回分（子プロセス）: server.mjs と同じく migratePrefs(migrateSettingScopesOnce) → migratePrefs(importTop)
const script = `
import fs from 'node:fs/promises';
import path from 'node:path';
let n = 0;
const place = async prefs => {
  const dir = path.join(process.env.TEST_ROOT, 'd' + n++);
  await fs.mkdir(dir, { recursive: true });
  if (prefs !== undefined) await fs.writeFile(path.join(dir, 'prefs.json'), JSON.stringify(prefs, null, 2));
  return dir;
};
const text = dir => fs.readFile(path.join(dir, 'prefs.json'), 'utf8').catch(() => null);
const parsed = async dir => JSON.parse(await text(dir));
const write = (dir, prefs) => fs.writeFile(path.join(dir, 'prefs.json'), JSON.stringify(prefs, null, 2));
const options = JSON.parse(process.env.OPTIONS);
const scope = await import(process.env.SCOPE_URL);
const mig = await import(process.env.MIG_URL);
const load = async dir => { process.env.AGENT_HOST_DATA = dir; return import(process.env.STORE_URL + '?boot=' + n++); };
const boot = async dir => {
  const store = await load(dir);
  let result = null, imported = null, error = null;
  try {
    result = await store.migratePrefs(prefs => mig.migrateSettingScopesOnce(prefs, options));
    imported = await store.migratePrefs(prefs => scope.importTop(prefs));
  } catch (e) { error = String(e && e.message || e); }
  return { store, result: result && { account: result.account, host: result.host, folders: result.folders }, imported: !!imported, error };
};
const out = {};
const original = JSON.parse(process.env.ORIGINAL);

// 1 回目: 層と印が立ち、メモリの設定はファイルと同じ
const dir = await place(original);
const first = await boot(dir);
out.first = { result: first.result, imported: first.imported, error: first.error, file: await parsed(dir), memory: await first.store.getPrefs(), files: (await fs.readdir(dir)).sort() };

// 2 回目: 何もしない（1 バイトも変えない）
const firstText = await text(dir);
const second = await boot(dir);
out.second = { result: second.result, imported: second.imported, error: second.error, same: (await text(dir)) === firstText };

// 版を戻す: 前の版は層を知らず、頂だけを書き換えて全体を書き戻す。上げ直すと、差分がこの PC の層へ入る
const old = await parsed(dir);
old.locale = 'en';
delete old.model;
old.backends = { ...old.backends, claude: { ...old.backends.claude, mode: 'plan' } };
old.shellTool = { claude: 'native' };
old.repoDefaults = { ...old.repoDefaults, 'D:/new': { backend: 'codex', model: 'smart', at: 99 } };
await write(dir, old);
const third = await boot(dir);
out.third = { result: third.result, imported: third.imported, error: third.error, old, file: await parsed(dir) };
const thirdText = await text(dir);
const fourth = await boot(dir);
out.fourth = { result: fourth.result, imported: fourth.imported, error: fourth.error, same: (await text(dir)) === thirdText };

// 上げ直した後の層の口: この PC で選んだ値はアカウントと同じでもこの PC に置く（印）。この PC の範囲を外すとアカウントの値に戻る
const pinned = await fourth.store.setPref('model', 'fast');
const pinnedHost = pinned.scopes.host.model;
const unpinned = await fourth.store.resetScopedPref(['model'], undefined, { scope: 'host' });
out.pin = { pinnedHost, pinnedTop: pinned.model, afterHost: Object.hasOwn(unpinned.scopes.host, 'model'), afterTop: unpinned.model, file: await parsed(dir) };

// 書き込みの途中（置き換え）で失敗: 投げる・ファイルもメモリも元のまま・印は立たない。原因が無くなれば同じ結果でやり直せる
const failing = await place(original);
const failingText = await text(failing);
const fsp = (await import('node:fs/promises')).default;
const realRename = fsp.rename;
fsp.rename = async () => { throw new Error('injected'); };
const failed = await boot(failing);
fsp.rename = realRename;
const failedMemory = await failed.store.getPrefs();
const failedSame = (await text(failing)) === failingText;
const retried = await boot(failing);
out.failing = { error: failed.error, same: failedSame, memory: failedMemory, retry: retried.result, retryError: retried.error, retryFile: await parsed(failing) };

// 移行の前の置き場では、範囲の層を書く口は断る（層の無い頂を空の層から組み直して消さない）
const bare = await place({ locale: 'ja', model: 'fast' });
const bareText = await text(bare);
const bareStore = await load(bare);
const refused = [];
for (const call of [
  () => bareStore.setScopedPref('model', 'x', undefined, { scope: 'account' }),
  () => bareStore.setScopedPref('model', 'x', undefined, { scope: 'host' }),
  () => bareStore.resetScopedPref(['model'], undefined, { scope: 'host' }),
]) { try { await call(); refused.push(null); } catch (e) { refused.push(String(e && e.message || e)); } }
out.bare = { refused, same: (await text(bare)) === bareText };

console.log(JSON.stringify(out));
`;

// ---- ops の身代わりのサーバー: 層つきの prefs を持ち、書き込みは store と同じ純粋な関数を通す
const human = { by: 'human', via: 'ui', local: true };
const unbound = { by: 'agent', via: 'cli' };
const bound = (sessionId) => ({ by: 'agent', via: 'mcp', sessionId });
const MODES = { ask: { scope: 'workspace', autonomy: 'ask' }, bypass: { scope: 'full', autonomy: 'never' }, plan: { scope: 'readonly', autonomy: 'ask' } };

function fakeServer(initial) {
  const state = { prefs: structuredClone(initial) };
  const log = { approvals: [], records: [], writes: [] };
  const topWrite = async (key, value, backendId) => {
    log.writes.push(['pref', key, value, backendId]);
    const all = { ...state.prefs };
    if (value === null || value === undefined) delete all[key];
    else all[key] = value;
    if (backendId && PER_BACKEND_KEYS.includes(key)) {
      const previous = all.backends ? all.backends[backendId] : { mode: all.mode, model: all.model };
      all.backends = { ...all.backends, [backendId]: { ...previous, [key]: value } };
    }
    state.prefs = importTop(all, { pin: { key, backendId } })?.prefs ?? all;
  };
  // 委譲の設定の書き込み（core/server.mjs の applyRoutingSettings と同じ: 層にはその層で変えた項目だけを置く）
  const applyRouting = async (patch, where = { scope: HOST }) => {
    log.writes.push(['routing', where.scope, patch]);
    const { own } = layerRouting(state.prefs, patch, where);
    state.prefs = withScopedValue(state.prefs, 'delegationRouting', Object.keys(own).length ? own : null, undefined, where);
  };
  const deps = {
    locale: 'ja',
    prefs: async () => ({ ...state.prefs }),
    compactionSettings: () => state.prefs.autoCompaction ?? {},
    routingSettings: () => normalizeRoutingSettings(state.prefs.delegationRouting),
    plyInstructions: () => [],
    contextDefaults: () => null,
    modeOf: async (id) => MODES[id.split(':')[0]],
    host: {
      hasBackend: (id) => ['claude', 'codex', 'fake'].includes(id),
      knows: async (key, value) => (key === 'mode' ? ['default', 'auto', 'plan', 'bypass'].includes(value) : ['fast', 'smart', ''].includes(value)),
      accountIds: async () => ['a1'],
      // サーバーは worktree・サブフォルダーを本体のリポジトリへまとめる（repoDefaultKey）。ここでは /sub を外すだけ
      folderKey: async (folder) => folder.replace(/\\/g, '/').replace(/\/sub$/, ''),
    },
    writes: {
      pref: topWrite,
      browserPref: topWrite,
      compaction: (value) => topWrite('autoCompaction', value),
      routing: (patch) => applyRouting(patch),
      scoped: {
        pref: async (where, key, value, backendId) => { log.writes.push(['scoped', where.scope, key, value, backendId]); state.prefs = withScopedValue(state.prefs, key, value, backendId, where); },
        compaction: async (where, value) => { state.prefs = withScopedValue(state.prefs, 'autoCompaction', value, undefined, where); },
        routing: (where, patch) => applyRouting(patch, where),
      },
      reset: async (where, keys, backendId, item) => { log.writes.push(['reset', where.scope, keys, backendId, item]); state.prefs = withoutScopedValue(state.prefs, keys, backendId, { ...where, item }); },
    },
    recordSetting: async (entry) => { log.records.push(entry); },
    audit: async () => {},
    approve: async (request) => { log.approvals.push(request); return { pending: true, requestId: `setting-${log.approvals.length}` }; },
  };
  return { state, log, deps };
}

// この OS での絶対パス（ops はフォルダーに絶対パスを求める。試験の身代わりの folderKey は / へそろえる）。実在しない
const abs = (name) => path.resolve(path.sep, name).replace(/\\/g, '/');

const migrated = (prefs, syncedKeys) => migrateSettingScopesOnce(prefs, { syncedKeys }).prefs;

const url = (file) => pathToFileURL(path.join(ROOT, file)).href;
/** 子プロセスで ES モジュールの文を流し、標準出力の最後の行（JSON）を読む */
const child = (code, env) => new Promise((res, rej) => execFile(process.execPath, ['--input-type=module', '-e', code], { env },
  (err, out, errOut) => (err ? rej(new Error(`${err.message}\n${errOut}`)) : res(JSON.parse(out.trim().split(/\r?\n/).pop())))));

// ---- 承認モードの始まり
// 前の版で、何も選んでいない会話が始まっていたモード（今までの利用者は更新の後もここから始まる）と、新しく入れた人の始まり（Bypass）。
// エージェントとホストの種類ごと（クラウドのホストは Pleiad Agent だけを持つ。core/backends/host-policy.mjs）
const FORMER = {
  pc: { claude: 'default', codex: 'ask', opencode: 'ask', devin: 'ask', grok: 'ask', antigravity: 'default', 'pleiad-agent': 'default', fake: 'default' },
  cloud: { 'pleiad-agent': 'bypass' },
};
const FRESH = {
  pc: { claude: 'bypass', codex: 'yolo', opencode: 'yolo', devin: 'bypass', grok: 'bypass', antigravity: 'yolo', 'pleiad-agent': 'bypass', fake: 'default' },
  cloud: { 'pleiad-agent': 'bypass' },
};
const firstMode = (modes) => ('default' in modes ? 'default' : Object.keys(modes)[0] ?? 'default');
/** 何も選んでいない会話が始まるモード（core/server.mjs の resolveMode と同じ読み方。rule は保存したモードが無いときの既定の規則） */
const startOf = (prefs, id, modes, rule) => {
  const saved = (prefs.backends ? prefs.backends[id] : prefs)?.mode;
  return saved == null ? rule(modes) : knownMode(modes, saved) ?? firstMode(modes);
};
/** 何も選んでいない会話のモデル（core/server.mjs の resolveModel と同じ読み方） */
const modelOf = (prefs, id) => (prefs.backends ? prefs.backends[id] : prefs)?.model;

// 本物のエージェントのモードの表（クラウドのホストかは読み込みの時に決まるので、ホストの種類ごとに子プロセスで取る）
const modesScript = `
const url = process.env.AGENTS_URL;
const { AGENTS } = await import(url);
const { managedBackendIds } = await import(new URL('./host-policy.mjs', url).href);
const out = {};
for (const id of managedBackendIds ?? Object.keys(AGENTS)) out[id] = (await import(new URL(AGENTS[id].module, url).href)).backend.modes();
process.stdout.write(JSON.stringify(out) + '\\n', () => process.exit(0));
`;

// 起動 1 回分（子プロセス）: server.mjs と同じ順。置き場のロックを取り、前の版の跡（今までの利用者か）を、新しい置き場にも
// 会話の記録の DB と形式番号を作る ensureDataSchema と、prefs.json を作る Devin の移行より前に見て、跡のあった人にだけモードの表を渡す。
// 場合の前の版の置き場: prefs（prefs.json だけ）・records（前の版の起動が作る会話の記録の DB に会話が 1 つ。prefs.json は無い）・
// legacy（形式番号の前の版の会話の記録 sessions.json だけ）・lock（この版の起動が先に作るロックとログだけ）・null（何も無い）・
// raw:<文字列>（その文字列の prefs.json。途中で切れた・壊れた設定）・dir（prefs.json がフォルダーで、I/O で読めない）。
// 移行の失敗は server.mjs と同じくログだけで続ける（errors に残す）。got は起動の後に設定を読む口（getPrefs。resolveMode が読む）が返す値
const modeBootScript = `
import fs from 'node:fs/promises';
import path from 'node:path';
const paths = (await import(process.env.PATHS_URL)).default;
const mig = await import(process.env.MIG_URL);
const scope = await import(process.env.SCOPE_URL);
const schema = await import(process.env.DATA_URL);
const { sessionTable } = await import(process.env.DB_URL);
const { acquireDataLock } = await import(process.env.LOCK_URL);
const agentModes = JSON.parse(process.env.AGENT_MODES);
let n = 0;
const text = dir => fs.readFile(path.join(dir, 'prefs.json'), 'utf8').catch(() => null);
const boot = async dir => {
  Object.assign(process.env, paths.withDataDir({}, dir));
  const store = await import(process.env.STORE_URL + '?boot=' + n++);
  const unlock = acquireDataLock(dir);
  const errors = [];
  const tryMigrate = async migrate => { try { return await store.migratePrefs(migrate); } catch (e) { errors.push(e?.code ?? String(e?.message ?? e)); return null; } };
  try {
    const existed = schema.priorUseOf(dir);
    await schema.ensureDataSchema(dir);
    await tryMigrate(mig.removeDevinCandidatesOnce);
    if (existed) store.holdPrefsWhileUnreadable({ backends: Object.fromEntries(Object.entries(mig.startModePins({}, agentModes)).map(([id, mode]) => [id, { mode }])) });
    const result = await tryMigrate(prefs => mig.migrateSettingScopesOnce(prefs, { agentModes: existed ? agentModes : null }));
    await tryMigrate(prefs => scope.importTop(prefs));
    return { existed, modes: result ? result.modes : null, errors, got: await store.getPrefs() };
  } finally { unlock(); }
};
const backups = async dir => {
  const out = {};
  for (const f of (await fs.readdir(dir)).filter(f => f.startsWith('prefs.broken-')).sort()) out[f] = await fs.readFile(path.join(dir, f), 'utf8');
  return out;
};
const seed = async (dir, setup) => {
  await fs.mkdir(dir, { recursive: true });
  if (typeof setup === 'string' && setup.startsWith('raw:')) {
    await fs.writeFile(path.join(dir, 'prefs.json'), setup.slice(4));
  } else if (setup === 'dir') {
    await fs.mkdir(path.join(dir, 'prefs.json'));
  } else if (setup === 'records') {
    const data = schema.openData(dir);
    try { sessionTable(data.db).writeAll('s1', { history: [], title: '前の版の会話', backend: 'claude' }); } finally { data.release(); }
  } else if (setup === 'legacy') {
    await fs.writeFile(path.join(dir, 'sessions.json'), JSON.stringify({ s1: { history: [], title: '前の版の会話', backend: 'claude' } }));
  } else if (setup === 'lock') {
    acquireDataLock(dir)();
    await fs.writeFile(path.join(dir, 'server.log'), 'boot\\n');
  } else if (setup !== null) await fs.writeFile(path.join(dir, 'prefs.json'), JSON.stringify(setup, null, 2));
  return (await fs.readdir(dir)).sort();
};
const out = {};
for (const [name, setup] of Object.entries(JSON.parse(process.env.CASES))) {
  const dir = path.join(process.env.TEST_ROOT, name);
  const seeded = await seed(dir, setup);
  const first = await boot(dir);
  const firstText = await text(dir);
  const firstBackups = await backups(dir);
  const second = await boot(dir);
  out[name] = { seeded, first, file: JSON.parse(firstText), second, same: (await text(dir)) === firstText,
    backups: firstBackups, backupsAgain: await backups(dir), isDir: (await fs.stat(path.join(dir, 'prefs.json')).catch(() => null))?.isDirectory() ?? false };
}
console.log(JSON.stringify(out));
`;

export default async function (t) {
  // ---- 一度きりの移行: 乱数の全数
  {
    const c = collector();
    const realSynced = registry.settings.filter((s) => s.sync).flatMap((s) => s.prefKeys);
    for (let i = 0; i < CASES; i++) {
      const g = generator(SEED + i);
      const { prefs: input, syncedKeys: randomSynced, notifyPc, preexisting } = legacyCase(g, i);
      const syncedKeys = i % 2 ? realSynced : randomSynced;
      const snapshot = structuredClone(input);
      const result = migrateSettingScopesOnce(input, { syncedKeys, notifyPc });
      const after = result?.prefs;
      const at = `case ${i}`;
      c.check('移行は印の無い設定で必ず結果を返す', !!after, at);
      if (!after) continue;
      const added = !(input.notifyEvents !== null && input.notifyEvents !== undefined) && isObject(notifyPc);
      const expectedTop = effectiveTop({ ...input, ...(added ? { notifyEvents: notifyPc } : {}) });
      c.check('効いている値（頂）は 1 つも変わらない（前の版の notify.json の pc は、頂に無いときだけ notifyEvents に入る）',
        sameJson(effectiveTop(after), expectedTop), () => `${at}: ${canon(effectiveTop(after))} != ${canon(expectedTop)}`);
      c.check('層から組み直した値も頂と同じ（読み手が層を見ても値が変わらない）', sameJson(composeTop(after), effectiveTop(after)),
        () => `${at}: ${canon(composeTop(after))} != ${canon(effectiveTop(after))}`);
      c.check('移行の直後は取り込みに差分が無い（起動の取り込みが何も書かない）', importTop(after) === null, at);
      c.check('2 回目は何もしない（印で null）', migrateSettingScopesOnce(after, { syncedKeys, notifyPc }) === null, at);
      c.check('渡した設定は書き換えない（store のキャッシュと共有しているため）', sameJson(input, snapshot), at);
      const skip = ['scopes', 'migrations', ...(added ? ['notifyEvents'] : [])];
      c.check('頂の生の値（null・表に無いキー・送ったリポジトリの記憶・前の版の印）はそのまま残る（前の版がそのまま読める）',
        sameJson(withoutKeys(after, skip), withoutKeys(input, skip)) && (!added || sameJson(after.notifyEvents, notifyPc)), at);
      c.check('印（settings-scopes）は後ろに 1 回だけ足す（前の印は残す）', sameJson(after.migrations, [...(input.migrations ?? []), SETTING_SCOPES]), at);
      const layers = layersOf(after);
      c.check('アカウントの層（いちばん広い層）に null を置かない', Object.values(layers.account).every((v) => v !== null), () => `${at}: ${canon(layers.account)}`);
      if (!preexisting) {
        const synced = new Set(syncedKeys);
        const wantAccount = {};
        const wantHost = {};
        for (const key of TOP_KEYS) {
          if (!Object.hasOwn(input, key) || input[key] === null) continue;
          const toAccount = key !== 'backends' && (!SCOPE_TABLE[key].includes(HOST) || (synced.has(key) && SCOPE_TABLE[key].includes(ACCOUNT)));
          (toAccount ? wantAccount : wantHost)[key] = input[key];
        }
        if (added) wantAccount.notifyEvents = notifyPc;
        // 入切だけを層に持つキー（自動圧縮）は、層には入切だけが入る（頂の生の値は上で確かめた）。入切の無いものは層に無いのと同じ
        const thin = (layer) => {
          const out = { ...layer };
          if (isObject(out.autoCompaction)) {
            const only = Object.fromEntries(Object.entries(out.autoCompaction).flatMap(([f, v]) => (f === 'enabled'
              ? (typeof v === 'boolean' ? [[f, v]] : []) : isObject(v) && typeof v.enabled === 'boolean' ? [[f, { enabled: v.enabled }]] : [])));
            if (Object.keys(only).length) out.autoCompaction = only; else delete out.autoCompaction;
          }
          return out;
        };
        c.check('置き場: アカウントにしか置けないキーと、同期する（sync）アカウントに置けるキーはアカウント、ほかと backends はこの PC',
          sameJson(thin(layers.account), thin(wantAccount)) && sameJson(thin(layers.host), thin(wantHost)), () => `${at}: ${canon(layers)} / ${canon({ wantAccount, wantHost })}`);
      }
      // フォルダー: 前からある行 + 送ったリポジトリの記憶（オブジェクトの行だけ）を古い順に、最後に使った 50 件
      const rows = isObject(input.repoDefaults) ? input.repoDefaults : {};
      const existing = Object.keys(layersOf(input).folders);
      const fresh = Object.keys(rows).filter((dir) => isObject(rows[dir]) && !existing.includes(dir)).sort((a, b) => (Number(rows[a].at) || 0) - (Number(rows[b].at) || 0));
      const wantDirs = [...existing, ...fresh].slice(-FOLDER_LIMIT);
      c.check('フォルダーの層: 送ったリポジトリの記憶を古い順に足し、最後に使った 50 件だけ残す（前からある行は上書きしない）',
        sameJson(Object.keys(layers.folders), wantDirs) && result.folders === fresh.filter((dir) => wantDirs.includes(dir)).length, () => `${at}: ${Object.keys(layers.folders).join()} / ${wantDirs.join()}`);
      const back = foldersAsRepoDefaults(after);
      c.check('フォルダーの行は前の版の記憶の形に戻せる（at のほかは同じ）',
        fresh.filter((dir) => wantDirs.includes(dir)).every((dir) => isDeepStrictEqual(back[dir], withoutKeys(rows[dir], ['at']))), at);
      c.check('フォルダーの値の解決: 移した行の値は、その行のエージェントで読むと前の版の記憶と同じ値（出どころは folder）',
        fresh.filter((dir) => wantDirs.includes(dir)).every((dir) => PER_BACKEND_KEYS.every((key) => {
          if (rows[dir][key] === undefined) return true;
          const got = resolve(after, key, { folder: dir, backendId: rows[dir].backend });
          return got.value === rows[dir][key] && got.source === FOLDER;
        })), at);

      // 版を戻して上げ直す: 前の版が頂だけを書き換えた差分を、起動の取り込みがこの PC の層へ入れる
      const edited = structuredClone(after);
      for (const key of TOP_KEYS) {
        const h = g.forKey(key);
        if (!h.chance(0.3)) continue;
        const how = h.rand();
        if (how < 0.3) delete edited[key];
        else if (how < 0.4) edited[key] = null;
        else edited[key] = key === 'backends' ? h.backends() : h.value();
      }
      if (isObject(edited.backends) && g.chance(0.5)) {
        const id = g.pick(BACKEND_IDS);
        edited.backends = { ...edited.backends, [id]: { ...(isObject(edited.backends[id]) ? edited.backends[id] : {}), [g.pick(PER_BACKEND_KEYS)]: g.chance(0.3) ? null : 'edited' } };
      }
      const imported = importTop(edited);
      const next = imported?.prefs ?? edited;
      const was = layersOf(after);
      const now = layersOf(next);
      c.check('版を戻した差分: 上げ直すと、層から組んだ値が前の版の書いた頂と同じになる', sameJson(composeTop(next), effectiveTop(edited)),
        () => `${at}: ${canon(composeTop(next))} != ${canon(effectiveTop(edited))}`);
      const hostCapable = TOP_KEYS.filter((key) => SCOPE_TABLE[key].includes(HOST));
      c.check('版を戻した差分: この PC に置けるキーはこの PC の層へ入り、アカウントの層は変わらない',
        hostCapable.every((key) => isDeepStrictEqual(now.account[key], was.account[key])), () => `${at}: ${canon(now.account)} / ${canon(was.account)}`);
      c.check('版を戻した差分: アカウントにしか置けないキーはアカウントの層へ（ほかに置き場が無い）',
        TOP_KEYS.filter((key) => !SCOPE_TABLE[key].includes(HOST)).every((key) => isDeepStrictEqual(now.account[key] ?? undefined, edited[key] ?? undefined)), at);
      c.check('版を戻した差分: フォルダーの層と頂の生の値は変わらない', sameJson(now.folders, was.folders) && sameJson(withoutKeys(next, ['scopes']), withoutKeys(edited, ['scopes'])), at);
      c.check('版を戻した差分: 取り込みは 1 回で揃い、2 回目は何もしない', importTop(next) === null, at);
      c.check('版を戻した差分: アカウントの層に null を置かない', Object.values(now.account).every((v) => v !== null), at);
    }
    c.report(t);
  }

  // ---- 版を戻した差分（手で作った例）: アカウントにある値を前の版が頂から消すと、この PC の墓標になる
  {
    const base = { backend: 'codex', model: 'fast' };
    const after = migrated(base, ['backend']);
    const old = { ...after };
    delete old.backend;
    const next = importTop(old)?.prefs;
    t.ok('前の版が頂から消したキーは、アカウントに値があればこの PC の墓標（null）になり、組んだ頂にも無い。アカウントの値は残る',
      next?.scopes.host.backend === null && next.scopes.account.backend === 'codex' && !('backend' in composeTop(next)) && sourceOf(next, ['backend']) === HOST,
      JSON.stringify(next?.scopes));
    const restored = withoutScopedValue(next, ['backend'], undefined, { scope: HOST });
    t.ok('この PC の範囲を外す（settings.reset）と墓標も消え、アカウントの値が効く', restored.backend === 'codex' && !Object.hasOwn(restored.scopes.host, 'backend')
      && sourceOf(restored, ['backend']) === ACCOUNT, JSON.stringify(restored.scopes));
  }

  // ---- 項目ごとの墓標（FIELD_KEYS の全部のキーに効く）: 前の版が頂のオブジェクトを丸ごと書き換えると、アカウントだけにある項目は
  // この PC の層で「外す」印（値が null の項目）になり、層から組み直した値が頂と同じになる。印は頂に書かない（前の版は頂だけを読む）
  {
    const POOL = ['a', 'b', 'c', 'd', 'e'];
    // アカウント → この PC に項目を継ぐのはアカウントの層を持つキーだけ（今は autoCompaction。委譲の設定は この PC → フォルダーで、アカウントの層は読まない）
    const A_KEYS = FIELD_KEYS.filter((key) => SCOPE_TABLE[key].includes(ACCOUNT));
    t.ok('項目ごとに重ねるキーのうち、アカウントの層を持つのは autoCompaction だけ（委譲の設定は持たない）', sameJson(A_KEYS, ['autoCompaction']) && FIELD_KEYS.includes('delegationRouting')
      && sameJson(SCOPE_TABLE.delegationRouting, [HOST, FOLDER]), JSON.stringify(SCOPE_TABLE.delegationRouting));
    for (const KEY of A_KEYS) {
      // 層に持つ項目の値の形: 自動圧縮は入切（{ enabled }）だけ（数は層に置かない）
      const V = (v) => (KEY === 'autoCompaction' ? { enabled: Boolean(v) } : v);
      const empty = migrated({}, []);
      const withAccount = (value) => withScopedValue(empty, KEY, value, undefined, { scope: ACCOUNT });
      const hostLayer = (p) => layersOf(p)[HOST][KEY];
      const topOf = (p) => composeTop(p)[KEY];
      const base = withAccount({ a: V(false), b: V(50) });
      const rewritten = { ...base, [KEY]: { c: V(2) } };   // 前の版が頂を丸ごと書き換えた
      const next = importTop(rewritten)?.prefs;
      t.ok(`墓標 ${KEY}: 前の版が頂を書き換えて上げ直すと、アカウントだけにある項目はこの PC の層の墓標（null）になり、組んだ値は頂と同じ（アカウントの項目が戻らない）`,
        sameJson(topOf(base), { a: V(false), b: V(50) }) && sameJson(topOf(next), { c: V(2) }) && sameJson(hostLayer(next), { c: V(2), a: null, b: null }), JSON.stringify(next?.scopes));
      t.ok(`墓標 ${KEY}: 印は頂に書かず、アカウントの層は変わらず、取り込みは 1 回で揃う`,
        sameJson(next[KEY], { c: V(2) }) && sameJson(layersOf(next).account, layersOf(base).account) && importTop(next) === null);
      t.ok(`墓標 ${KEY}: 頂が空のオブジェクトに書き換えられても、アカウントの項目は戻らない`,
        sameJson(topOf(importTop({ ...base, [KEY]: {} })?.prefs), {}));
      // 前の版が頂から丸ごと消した形（キー全体の墓標）は、頂にオブジェクトが戻ったら項目ごとの墓標に置き換わる
      const gone = importTop((() => { const p = { ...base }; delete p[KEY]; return p; })())?.prefs;
      t.ok(`墓標 ${KEY}: 頂から消すとキー全体の墓標（前の版の形）で、頂にオブジェクトが戻ると項目ごとの墓標に置き換わる`,
        hostLayer(gone) === null && topOf(gone) === undefined && sameJson(hostLayer(importTop({ ...gone, [KEY]: { c: V(1) } })?.prefs), { c: V(1), a: null, b: null }));

      // ↺: キーごと外すと墓標もすべて消えてアカウントの値が戻り、項目だけ外すとその項目だけ戻る
      const whole = withoutScopedValue(next, [KEY], undefined, { scope: HOST });
      t.ok(`墓標 ${KEY}: この PC の範囲を ↺ すると、墓標もこの PC の値も消えて、アカウントの値が効く`,
        !Object.hasOwn(layersOf(whole).host, KEY) && sameJson(whole[KEY], { a: V(false), b: V(50) }) && sameJson(topOf(whole), { a: V(false), b: V(50) }));
      const oneBack = withoutScopedValue(next, [KEY], undefined, { scope: HOST, item: 'a' });
      t.ok(`墓標 ${KEY}: 項目を ↺ すると、その項目の墓標だけが消えてアカウントの値が戻り、ほかの項目・墓標は残る`,
        sameJson(hostLayer(oneBack), { c: V(2), b: null }) && sameJson(oneBack[KEY], { a: V(false), c: V(2) }));
      const lastBack = withoutScopedValue(withoutScopedValue(next, [KEY], undefined, { scope: HOST, item: 'a' }), [KEY], undefined, { scope: HOST, item: 'b' });
      t.ok(`墓標 ${KEY}: 項目の ↺ で層に項目が無くなれば、層のキーごと消える`,
        sameJson(hostLayer(withoutScopedValue(lastBack, [KEY], undefined, { scope: HOST, item: 'c' })), undefined));

      // アカウントがあとで変わっても、墓標の項目は外れたまま。アカウントから消えた項目の墓標は消える。アカウントに足した項目は継ぐ
      const changed = withScopedValue(next, KEY, { a: V(true), b: V(60), d: V('new') }, undefined, { scope: ACCOUNT });
      t.ok(`墓標 ${KEY}: アカウントが後で値を変えても、墓標の項目は外れたまま（足した項目は継ぐ）`, sameJson(topOf(changed), { c: V(2), d: V('new') }) && sameJson(hostLayer(changed), { c: V(2), a: null, b: null }),
        JSON.stringify(layersOf(changed)));
      const shrunk = withScopedValue(next, KEY, { a: V(true) }, undefined, { scope: ACCOUNT });
      t.ok(`墓標 ${KEY}: アカウントから項目が消えたら、その項目の墓標も消える`, sameJson(hostLayer(shrunk), { c: V(2), a: null }) && sameJson(topOf(shrunk), { c: V(2) }));

      // 同期などで、層の値（null の項目を含む）が頂として届いても、null は無いのと同じで、頂のオブジェクトに入れ直さない
      const carried = importTop({ ...next, [KEY]: { c: V(2), a: null, b: null } })?.prefs ?? next;
      t.ok(`墓標 ${KEY}: null の項目を含む値が頂に届いても、無い項目として墓標に取り込み、アカウントの層に null を置かない`,
        sameJson(topOf(carried), { c: V(2) }) && sameJson(hostLayer(carried), { c: V(2), a: null, b: null }) && Object.values(layersOf(carried).account[KEY] ?? {}).every((v) => v !== null));

      // 乱数: アカウント・この PC の層・前の版が書き換えた頂を作り、組んだ値が頂と同じ・墓標はアカウントにあって頂に無い項目だけ・2 回目は何もしない
      const c = collector();
      for (let i = 0; i < CASES; i++) {
        const rand = mulberry32(SEED + 4099 + i);
        const some = (p) => Object.fromEntries(POOL.filter(() => rand() < p).map((f) => [f, V(Math.floor(rand() * 3))]));
        let p = withAccount(some(0.5));
        if (rand() < 0.5) p = importTop({ ...p, [KEY]: { ...p[KEY], ...some(0.4) } })?.prefs ?? p;   // この PC が自分の項目を持つ
        const top = some(0.5);
        const edited = { ...p, [KEY]: rand() < 0.15 ? {} : top };
        const out = importTop(edited)?.prefs ?? edited;
        const account = layersOf(out).account[KEY] ?? {};
        const marks = Object.entries(hostLayer(out) ?? {}).filter(([, v]) => v === null).map(([f]) => f).sort();
        const at = `case ${i}: ${canon(layersOf(p))} -> ${canon(edited[KEY])} => ${canon(layersOf(out))}`;
        c.check('組んだ値は頂と同じ', sameJson(topOf(out) ?? {}, edited[KEY]), at);
        c.check('墓標はアカウントにあって頂に無い項目だけ', sameJson(marks, Object.keys(account).filter((f) => !Object.hasOwn(edited[KEY], f)).sort()), at);
        c.check('2 回目は何もしない・頂は変わらない', importTop(out) === null && sameJson(out[KEY], edited[KEY]), at);
        c.check('アカウントの層は変わらず、null を置かない', sameJson(account, layersOf(p).account[KEY] ?? {}) && Object.values(account).every((v) => v !== null), at);
        c.check('キーごとの ↺ でアカウントの値に戻る', sameJson(topOf(withoutScopedValue(out, [KEY], undefined, { scope: HOST })), layersOf(p).account[KEY]), at);
      }
      c.report({ ok: (name, ok, detail) => t.ok(`墓標 ${KEY}（乱数 ${CASES} 例）: ${name}`, ok, detail) });
    }
    // 委譲の設定の書き込み口（applyRoutingSettings と同じ・この PC → フォルダー）: 層にはその層で変えた項目だけを置き、項目を null で書くとその項目だけが外れて既定が効く。
    // アカウントの層は持たない（アカウント → この PC の項目の継承と墓標は autoCompaction が持つ。上の墓標の繰り返し）
    {
      const base = withScopedValue(migrated({}, []), 'delegationRouting', { enabled: false, avoidPercent: 50, paceLimit: 2 }, undefined, { scope: HOST });
      const save = (p, patch, where = { scope: HOST }) => {
        const { own, settings } = layerRouting(p, patch, where);
        return { own, settings, prefs: withScopedValue(p, 'delegationRouting', Object.keys(own).length ? own : null, undefined, where) };
      };
      const viaOther = save(base, { paceLimit: 3 });
      t.ok('委譲の設定の書き込み: ほかの項目を書き換えても、この PC の層の項目は変わらず、頂も同じ',
        sameJson(layersOf(viaOther.prefs).host.delegationRouting, { enabled: false, avoidPercent: 50, paceLimit: 3 })
          && viaOther.settings.enabled === false && viaOther.settings.avoidPercent === 50 && viaOther.settings.paceLimit === 3
          && sameJson(viaOther.prefs.delegationRouting, { enabled: false, avoidPercent: 50, paceLimit: 3 }));
      const viaReset = save(base, { avoidPercent: null });
      t.ok('委譲の設定の書き込み: 項目に null を書く（その項目の ↺）と、その項目だけが層から外れて既定が効く（墓標は置かない）',
        sameJson(layersOf(viaReset.prefs).host.delegationRouting, { enabled: false, paceLimit: 2 }) && viaReset.settings.avoidPercent === 80 && viaReset.settings.enabled === false
          && sameJson(viaReset.prefs.delegationRouting, { enabled: false, paceLimit: 2 }));
      const inFolder = save(base, { enabled: true }, { scope: FOLDER, folder: 'D:/r' });
      t.ok('委譲の設定の書き込み: フォルダーの層には変えた項目だけが入り、効く値はこの PC の値に重なる（この PC の層・頂は変わらない）',
        sameJson(inFolder.own, { enabled: true }) && inFolder.settings.enabled === true && inFolder.settings.avoidPercent === 50 && inFolder.settings.paceLimit === 2
          && sameJson(layersOf(inFolder.prefs).host.delegationRouting, { enabled: false, avoidPercent: 50, paceLimit: 2 }) && sameJson(inFolder.prefs.delegationRouting, base.delegationRouting));
    }
  }

  // ---- 層を書く口: フォルダーの件数の上限・優先順位と出どころ
  {
    let prefs = migrated({ backend: 'claude' }, []);
    for (let i = 0; i < FOLDER_LIMIT; i++) prefs = withScopedValue(prefs, 'worktree', true, undefined, { scope: FOLDER, folder: `D:/f${i}` });
    const full = prefs;
    const codeOf = (fn) => { try { fn(); return null; } catch (e) { return e.code ?? e.message; } };
    const dirs = () => Object.keys(prefs.scopes.folders);
    t.ok(`フォルダーの行が ${FOLDER_LIMIT} 件あるときに新しい行を足すと、古い行を押し出さずに断る（FOLDER_LIMIT_REACHED）`,
      codeOf(() => withScopedValue(prefs, 'worktree', true, undefined, { scope: FOLDER, folder: 'D:/new' })) === FOLDER_LIMIT_REACHED
        && dirs().length === FOLDER_LIMIT && dirs()[0] === 'D:/f0' && !dirs().includes('D:/new') && sameJson(prefs, full), dirs().slice(0, 3).join());
    t.ok('上限でも、新しい行へ null を書く（行を作らない）のは通り、何も変わらない',
      sameJson(withScopedValue(prefs, 'worktree', null, undefined, { scope: FOLDER, folder: 'D:/new' }).scopes.folders, prefs.scopes.folders));
    prefs = withScopedValue(prefs, 'worktree', false, undefined, { scope: FOLDER, folder: 'D:/f2' });
    t.ok('上限でも、ある行は書き直せて、末尾（最後に使った）へ移る', dirs().at(-1) === 'D:/f2' && dirs().length === FOLDER_LIMIT && prefs.scopes.folders['D:/f2'].worktree === false);
    const cleared = withoutScopedValue(prefs, ['worktree'], undefined, { scope: FOLDER, folder: 'D:/f2' });
    t.ok('行の値を全部外す（人が画面から消す口）と行ごと消える', !Object.hasOwn(cleared.scopes.folders, 'D:/f2') && Object.keys(cleared.scopes.folders).length === FOLDER_LIMIT - 1);
    const refilled = withScopedValue(cleared, 'worktree', true, undefined, { scope: FOLDER, folder: 'D:/new' });
    t.ok('消して空いた分だけ新しい行を足せる', Object.keys(refilled.scopes.folders).length === FOLDER_LIMIT && Object.keys(refilled.scopes.folders).at(-1) === 'D:/new');
    // 移行で写した行（送ったリポジトリの記憶・承認モードを含む）は、上限で新しい行を足そうとしても押し出されない
    const repoDefaults = Object.fromEntries(Array.from({ length: FOLDER_LIMIT }, (_, i) => [`D:/m${i}`, { backend: 'claude', mode: 'default', model: `m${i}`, at: i + 1 }]));
    const moved = migrated({ backend: 'claude', repoDefaults }, []);
    t.ok('移行で写した行が上限まであるとき、新しい行は断り、写した行（mode を含む）はそのまま残る',
      codeOf(() => withScopedValue(moved, 'worktree', true, undefined, { scope: FOLDER, folder: 'D:/new' })) === FOLDER_LIMIT_REACHED
        && Object.keys(moved.scopes.folders).length === FOLDER_LIMIT
        && Object.keys(repoDefaults).every((dir) => resolve(moved, 'mode', { folder: dir, backendId: 'claude' }).value === 'default'),
      Object.keys(moved.scopes.folders).slice(0, 3).join());
    const thrown = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
    t.ok('層を書く口の検査: この PC は頂から（setPref）・置けない範囲・フォルダーの無い folder・知らない範囲は投げる',
      /host scope/.test(thrown(() => withScopedValue(prefs, 'model', 'x', undefined, { scope: HOST })) ?? '')
        && /cannot be set/.test(thrown(() => withScopedValue(prefs, 'worktree', true, undefined, { scope: ACCOUNT })) ?? '')
        && /cannot be set/.test(thrown(() => withScopedValue(prefs, 'delegationRouting', { enabled: false }, undefined, { scope: ACCOUNT })) ?? '')
        && /cannot be set/.test(thrown(() => withScopedValue(prefs, 'shellTool', {}, undefined, { scope: FOLDER, folder: 'D:/a' })) ?? '')
        && /needs a folder/.test(thrown(() => withScopedValue(prefs, 'model', 'x', undefined, { scope: FOLDER })) ?? '')
        && /unknown/.test(thrown(() => withScopedValue(prefs, 'model', 'x', undefined, { scope: 'galaxy' })) ?? ''));
  }
  {
    // 会話 → フォルダー → この PC → アカウント → 既定
    let prefs = migrated({ model: 'a' }, ['model']);
    prefs = importTop({ ...prefs, model: 'h' }, { pin: { key: 'model' } }).prefs;
    prefs = withScopedValue(prefs, 'model', 'f', 'claude', { scope: FOLDER, folder: 'D:/r' });
    const at = (p, extra = {}) => resolve(p, 'model', { folder: 'D:/r', backendId: 'claude', fallback: 'dflt', ...extra });
    const order = [
      ['conversation', at(prefs, { conversation: { model: 'c' } }), 'c', CONVERSATION],
      ['folder', at(prefs), 'f', FOLDER],
    ];
    prefs = withoutScopedValue(prefs, ['model'], 'claude', { scope: FOLDER, folder: 'D:/r' });
    order.push(['host', at(prefs), 'h', HOST]);
    const tomb = importTop({ ...prefs, model: undefined }).prefs;
    order.push(['host の墓標', at(tomb), 'dflt', HOST]);
    prefs = withoutScopedValue(prefs, ['model'], undefined, { scope: HOST });
    order.push(['account', at(prefs), 'a', ACCOUNT]);
    prefs = withoutScopedValue(prefs, ['model'], undefined, { scope: ACCOUNT });
    order.push(['default', at(prefs), 'dflt', DEFAULT]);
    t.ok('解決の順: 会話 → フォルダー → この PC → アカウント → 既定。この PC の墓標は「この PC の既定」として出どころは host',
      order.every(([, got, value, source]) => got.value === value && got.source === source), JSON.stringify(order.map(([n, got]) => [n, got])));
    t.ok('出どころ（sourceOf）も同じ順: 層ごとに自分の値を持つ最初の層', tomb.scopes.host.model === null && sourceOf(tomb, ['model']) === HOST
      && sourceOf(prefs, ['model']) === DEFAULT && sourceOf(prefs, ['model'], { scope: ACCOUNT }) === DEFAULT);
    t.ok('移行の前（層の無い前の形）は頂にあれば host、無ければ既定', sourceOf({ model: 'x' }, ['model']) === HOST && sourceOf({}, ['model']) === DEFAULT
      && resolve({ model: 'x' }, 'model', { folder: 'D:/r', backendId: 'claude' }).value === 'x');
  }

  // ---- 起動の書き込み（子プロセス）
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-settings-scope-'));
  try {
    const original = {
      locale: 'ja', backend: 'claude', model: 'fast', confirmExternalLoads: true, instructionBudget: null, someFutureKey: { keep: true },
      backends: { claude: { model: 'fast', mode: 'default' }, codex: { model: null } },
      repoDefaults: { 'D:/r': { backend: 'claude', model: 'smart', at: 5 }, 'D:/s': { backend: 'codex', mode: 'ask', worktree: true, at: 3 } },
      migrations: [DEVIN_ACP_CANDIDATES],
    };
    const options = { syncedKeys: ['locale', 'backend', 'model'], notifyPc: { done: false, reply: true, failed: true } };
    const r = await child(script, { ...process.env, TEST_ROOT: root, ORIGINAL: JSON.stringify(original), OPTIONS: JSON.stringify(options),
      STORE_URL: url('core/store.mjs'), MIG_URL: url('core/prefs-migrations.mjs'), SCOPE_URL: url('core/settings-scope.mjs') });

    const file = r.first.file;
    t.ok('1 回目の起動: 層と印が立ち、効いている値は変わらない（notify.json の pc はアカウントの notifyEvents へ）',
      !r.first.error && sameJson(file.migrations, [DEVIN_ACP_CANDIDATES, SETTING_SCOPES])
        && sameJson(effectiveTop(file), effectiveTop({ ...original, notifyEvents: options.notifyPc })) && sameJson(composeTop(file), effectiveTop(file))
        && sameJson(file.scopes.account, { locale: 'ja', backend: 'claude', model: 'fast', notifyEvents: options.notifyPc })
        && sameJson(file.scopes.host, { confirmExternalLoads: true, backends: original.backends })
        && sameJson(Object.keys(file.scopes.folders), ['D:/s', 'D:/r']) && sameJson(file.repoDefaults, original.repoDefaults) && sameJson(file.someFutureKey, { keep: true }),
      JSON.stringify(r.first));
    t.ok('起動の後の store の設定（getPrefs）はファイルと同じ・余分なファイルを作らない', sameJson(r.first.memory, file) && sameJson(r.first.files, ['prefs.json']), JSON.stringify(r.first.files));
    t.ok('2 回目の起動は何もしない（移行も取り込みも書かない。ファイルは 1 バイトも変わらない）',
      !r.second.error && r.second.result === null && r.second.imported === false && r.second.same === true, JSON.stringify(r.second));
    const third = r.third.file;
    t.ok('版を戻して頂だけを書いた差分は、上げ直した起動でこの PC の層へ入る（移行はしない）',
      !r.third.error && r.third.result === null && r.third.imported === true
        && third.scopes.host.model === null && third.scopes.account.model === 'fast'
        && third.scopes.host.backends.claude.mode === 'plan' && sameJson(third.scopes.host.shellTool, { claude: 'native' })
        && third.scopes.account.locale === 'en' && sameJson(composeTop(third), effectiveTop(r.third.old))
        && sameJson(withoutKeys(third, ['scopes']), withoutKeys(r.third.old, ['scopes'])) && sameJson(third.scopes.folders, file.scopes.folders),
      JSON.stringify(third.scopes));
    t.ok('前の版が足した送ったリポジトリの記憶は頂に残るだけで、フォルダーの層へは入れない（移行は一度きり）', !Object.hasOwn(third.scopes.folders, 'D:/new') && !!third.repoDefaults['D:/new']);
    t.ok('取り込んだ後の起動は何もしない', !r.fourth.error && r.fourth.result === null && r.fourth.imported === false && r.fourth.same === true, JSON.stringify(r.fourth));
    t.ok('この PC で選んだ値（setPref）は、アカウントと同じ値でもこの PC の層に置く。この PC の範囲を外すとアカウントの値に戻る',
      r.pin.pinnedHost === 'fast' && r.pin.pinnedTop === 'fast' && r.pin.afterHost === false && r.pin.afterTop === 'fast' && r.pin.file.scopes.account.model === 'fast', JSON.stringify(r.pin));
    t.ok('書き込みの途中で失敗したら投げ、prefs.json もメモリの設定も元のまま（印も層も無い）',
      r.failing.error === 'injected' && r.failing.same === true && sameJson(r.failing.memory, withoutKeys(original, ['linkOpen'])), JSON.stringify(r.failing));
    t.ok('原因が無くなれば次の起動でやり直せ、結果は 1 回目と同じ',
      !r.failing.retryError && !!r.failing.retry && sameJson(r.failing.retryFile, file), JSON.stringify(r.failing.retryFile));
    t.ok('移行の前の置き場では、範囲の層を書く口（setScopedPref・resetScopedPref）は断り、ファイルを変えない',
      r.bare.refused.every((m) => /not migrated/.test(m ?? '')) && r.bare.same === true, JSON.stringify(r.bare));
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }

  // ---- 承認モードの始まり: 今までの利用者は更新の前後でも古い版へ戻しても変わらない・新しく入れた人は Bypass から・2 回流しても変わらない
  const modesRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-settings-scope-modes-'));
  try {
    const pcEnv = { ...paths.withDataDir(process.env, path.join(modesRoot, 'data')), AGENTS_URL: url('core/backends/agents.mjs') };
    delete pcEnv.PLEIAD_KIND;
    const tables = { pc: await child(modesScript, pcEnv), cloud: await child(modesScript, { ...pcEnv, PLEIAD_KIND: 'cloud' }) };
    const c = collector();
    c.check('モードの表: PC のホストは全部のエージェント、クラウドのホストは Pleiad Agent だけ',
      sameJson(Object.keys(tables.pc).sort(), Object.keys(FORMER.pc).sort()) && sameJson(Object.keys(tables.cloud), ['pleiad-agent']), () => canon(tables));
    for (const kind of ['pc', 'cloud']) {
      for (const [id, modes] of Object.entries(tables[kind])) {
        c.check('前の版の始まり（印 → default → 先頭）: PC の Pleiad Agent は毎回確認、クラウドの Pleiad Agent は全部許可、ほかは聞く側',
          formerStartingMode(modes) === FORMER[kind][id], () => `${kind} ${id}: ${formerStartingMode(modes)}`);
        c.check('新しい既定（印 → 範囲が全部で聞かない → default → 先頭）: 試験のエージェントのほかは Bypass',
          startingMode(modes) === FRESH[kind][id], () => `${kind} ${id}: ${startingMode(modes)}`);
      }
    }
    /** 今までの利用者の移行を 1 回流し、始まりのモード・モデル・ほかの値・層・2 回目を確かめる */
    const existingUser = (kind, input, at, { syncedKeys = [], notifyPc = null } = {}) => {
      const agentModes = tables[kind];
      const snapshot = structuredClone(input);
      const result = migrateSettingScopesOnce(input, { syncedKeys, notifyPc, agentModes });
      const after = result?.prefs;
      c.check('今までの利用者: 移行は印の無い設定で必ず結果を返す', !!after, at);
      if (!after) return null;
      const want = {};
      for (const id of Object.keys(agentModes)) {
        if ((input.backends ? input.backends[id] : input)?.mode == null && FORMER[kind][id] !== FRESH[kind][id]) want[id] = FORMER[kind][id];
      }
      c.check('今までの利用者: 書き残すのは、モードを保存していないエージェントのうち、前の版と今で既定が違うものだけ',
        sameJson(result.modes, want), () => `${at}: ${canon(result.modes)} / ${canon(want)}`);
      for (const [id, modes] of Object.entries(agentModes)) {
        const before = startOf(input, id, modes, formerStartingMode);
        c.check('今までの利用者: 更新した後も、エージェント・ホストの種類ごとに前の版と同じモードから始まる',
          startOf(after, id, modes, startingMode) === before, () => `${at} ${kind} ${id}: ${startOf(after, id, modes, startingMode)} != ${before}`);
        c.check('古い版へ戻しても同じモードから始まる（前の版も backends[エージェント].mode を保存したモードとして読み、書き残した値は前の版のモード名）',
          startOf(after, id, modes, formerStartingMode) === before && Object.hasOwn(modes, result.modes[id] ?? before), () => `${at} ${kind} ${id}`);
        c.check('今までの利用者: モデルの解決は変わらない（backends を作るときは頂の model を行へ写す。null と無いのは同じ）',
          isDeepStrictEqual(modelOf(after, id) ?? null, modelOf(input, id) ?? null), () => `${at} ${kind} ${id}: ${canon(modelOf(after, id))} != ${canon(modelOf(input, id))}`);
      }
      const added = !(input.notifyEvents !== null && input.notifyEvents !== undefined) && isObject(notifyPc);
      const expectedTop = effectiveTop({ ...input, ...(added ? { notifyEvents: notifyPc } : {}) });
      c.check('今までの利用者: backends のほかの効いている値は変わらない', sameJson(withoutKeys(effectiveTop(after), ['backends']), withoutKeys(expectedTop, ['backends'])),
        () => `${at}: ${canon(effectiveTop(after))} != ${canon(expectedTop)}`);
      const rows = isObject(input.backends) ? input.backends : {};
      c.check('今までの利用者: 書き残さないエージェントの行は変わらない',
        Object.keys(result.modes).length === 0 ? sameJson(after.backends, input.backends) : Object.keys(rows).filter((id) => !Object.hasOwn(result.modes, id)).every((id) => sameJson(after.backends[id], rows[id])),
        () => `${at}: ${canon(after.backends)} / ${canon(input.backends)}`);
      const hostRows = layersOf(after).host.backends;
      c.check('今までの利用者: 書き残した値はこの PC の層にも入り、層から組み直した値は頂と同じ',
        Object.entries(result.modes).every(([id, mode]) => isObject(hostRows) && hostRows[id]?.mode === mode) && sameJson(composeTop(after), effectiveTop(after)),
        () => `${at}: ${canon(layersOf(after).host)} / ${canon(composeTop(after))} / ${canon(effectiveTop(after))}`);
      c.check('今までの利用者: 移行の直後は取り込みに差分が無い', importTop(after) === null, at);
      c.check('2 回流しても変わらない（印で null。もう一度表を当てても書き残すものは無い）',
        migrateSettingScopesOnce(after, { syncedKeys, notifyPc, agentModes }) === null && sameJson(startModePins(after, agentModes), {}), at);
      c.check('今までの利用者: 渡した設定は書き換えない', sameJson(input, snapshot), at);
      return result;
    };

    // 手で作った例
    const pcEmpty = existingUser('pc', {}, 'PC・何も保存していない');
    c.check('PC・何も保存していない: 試験のエージェントのほかを前の版の既定で書き残す（PC の Pleiad Agent は毎回確認）',
      sameJson(pcEmpty?.modes, withoutKeys(FORMER.pc, ['fake'])) && pcEmpty.prefs.backends['pleiad-agent'].mode === 'default'
        && sameJson(pcEmpty.prefs.scopes.host.backends, pcEmpty.prefs.backends) && sameJson(pcEmpty.host, ['backends']), () => canon(pcEmpty?.prefs));
    const cloudEmpty = existingUser('cloud', { migrations: [DEVIN_ACP_CANDIDATES] }, 'クラウド・Devin の印だけ');
    c.check('クラウド・何も保存していない: Pleiad Agent は前の版も全部許可なので書き残さず、backends も作らない',
      sameJson(cloudEmpty?.modes, {}) && !Object.hasOwn(cloudEmpty.prefs, 'backends'), () => canon(cloudEmpty?.prefs));
    const picked = existingUser('pc', { locale: 'ja', backends: { claude: { model: 'smart', mode: 'plan' }, codex: { model: 'fast' } } }, 'PC・一部だけ選んだ');
    c.check('PC・一部だけ選んだ: 選んだモード（claude の plan）は残し、行のほかの値も残して mode だけ足す',
      picked?.prefs.backends.claude.mode === 'plan' && !Object.hasOwn(picked.modes, 'claude') && sameJson(picked.prefs.backends.codex, { model: 'fast', mode: 'ask' }), () => canon(picked?.prefs.backends));
    const topModel = existingUser('pc', { model: 'fast', effort: 'high' }, 'PC・頂の model だけ');
    c.check('PC・頂の model だけ（backends が無い）: 作った行へ頂の model を写す（前の版の setPref と同じ）',
      Object.keys(tables.pc).every((id) => topModel?.prefs.backends[id]?.model === 'fast') && topModel.prefs.model === 'fast', () => canon(topModel?.prefs.backends));
    const topMode = existingUser('pc', { mode: 'plan', model: 'fast' }, 'PC・頂の mode（前の形）');
    c.check('PC・頂の mode（前の形）: どのエージェントにも保存したモードが効いているので書き残さない', sameJson(topMode?.modes, {}) && !Object.hasOwn(topMode.prefs, 'backends'));
    existingUser('pc', { backends: { claude: { mode: null, model: 'x' }, codex: 'junk', grok: null } }, 'PC・壊れた行');
    existingUser('pc', { backends: 'junk', model: 'fast' }, 'PC・壊れた backends');
    existingUser('pc', { backends: [], model: 'fast' }, 'PC・配列の backends');

    // 乱数の全数（前の版の設定に、PC とクラウドのモードの表を交互に当てる）
    const realSynced = registry.settings.filter((s) => s.sync).flatMap((s) => s.prefKeys);
    for (let i = 0; i < CASES; i++) {
      const g = generator(SEED + 7919 + i);
      const { prefs, syncedKeys, notifyPc } = legacyCase(g, i);
      existingUser(i % 3 === 2 ? 'cloud' : 'pc', prefs, `case ${i}`, { syncedKeys: i % 2 ? realSynced : syncedKeys, notifyPc });
    }

    // 新しく入れた人（起動の前にデータ置き場に前の版の跡が無い）: 表を渡さないので何も書き残さず、Bypass から始まる
    for (const kind of ['pc', 'cloud']) {
      const fresh = migrateSettingScopesOnce({ migrations: [DEVIN_ACP_CANDIDATES] }, { agentModes: null })?.prefs;
      c.check('新しく入れた人: backends を作らず、エージェント・ホストの種類ごとに Bypass から始まる（試験のエージェントのほか）',
        !!fresh && !Object.hasOwn(fresh, 'backends') && Object.entries(tables[kind]).every(([id, modes]) => startOf(fresh, id, modes, startingMode) === FRESH[kind][id]),
        () => canon(fresh));
    }
    c.report(t);

    // 前の版の跡（core/data-schema.mjs の priorUseOf）: 跡のどれか 1 つだけでも今までの利用者。この版の起動が先に作るロック・ログだけ・空・無い置き場は新しい人
    {
      const traceRoot = path.join(modesRoot, 'traces');
      const priorCase = async (name, files) => {
        const dir = path.join(traceRoot, name);
        for (const file of files) {
          await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
          await fs.writeFile(path.join(dir, file), '{}');
        }
        await fs.mkdir(dir, { recursive: true });
        return priorUseOf(dir);
      };
      const one = [];
      for (const [i, file] of PRIOR_USE_FILES.entries()) one.push([file, await priorCase(`one-${i}`, [file])]);
      t.ok('跡: 設定・会話の記録の DB・形式番号・形式 1 の JSON の記録のどれか 1 つだけでも今までの利用者',
        PRIOR_USE_FILES.includes('prefs.json') && PRIOR_USE_FILES.includes('pleiad.db') && PRIOR_USE_FILES.includes('data-schema.json') && PRIOR_USE_FILES.includes('sessions.json')
          && one.every(([, used]) => used === true), JSON.stringify(one));
      const notUsed = { empty: await priorCase('empty', []), lockAndLogs: await priorCase('lock', ['pleiad.lock.db', 'pleiad.lock', 'server.log', 'slow.log']),
        missing: priorUseOf(path.join(traceRoot, 'missing')), underFile: priorUseOf(path.join(traceRoot, 'lock', 'server.log')) };
      t.ok('跡: 空・無い・この版の起動が先に作るロックとログだけの置き場は新しい人', Object.values(notUsed).every((used) => used === false), JSON.stringify(notUsed));
    }

    // 起動（子プロセス。server.mjs と同じ順）: 前の版の跡があった人だけ書き残す・2 回目の起動は 1 バイトも変えない
    const brokenText = '{"backend":"claude","backends":{"claude":{"mode":"defa';
    const cases = { existing: { locale: 'ja' }, saved: { backends: { claude: { mode: 'plan' } } }, records: 'records', legacy: 'legacy', lock: 'lock', fresh: null,
      broken: `raw:${brokenText}`, emptyFile: 'raw:', notObject: 'raw:[1,2]', unreadable: 'dir' };
    const boot = await child(modeBootScript, { ...process.env, TEST_ROOT: modesRoot, CASES: JSON.stringify(cases), AGENT_MODES: JSON.stringify(tables.pc),
      PATHS_URL: url('core/paths.cjs'), STORE_URL: url('core/store.mjs'), MIG_URL: url('core/prefs-migrations.mjs'), SCOPE_URL: url('core/settings-scope.mjs'),
      DATA_URL: url('core/data-schema.mjs'), DB_URL: url('core/db.mjs'), LOCK_URL: url('core/data-lock.mjs') });
    const startsOf = (file) => Object.fromEntries(Object.entries(tables.pc).map(([id, modes]) => [id, startOf(file, id, modes, startingMode)]));
    const kept = (r) => r.first.existed === true && sameJson(startsOf(r.file), FORMER.pc) && sameJson(r.file.scopes.host.backends, r.file.backends)
      && sameJson(r.file.migrations, [DEVIN_ACP_CANDIDATES, SETTING_SCOPES]);
    t.ok('起動: 前から prefs.json がある人は、更新した後も前の版と同じモードから始まる（PC の Pleiad Agent は毎回確認）', kept(boot.existing), JSON.stringify(boot.existing));
    t.ok('起動: 選んで保存したモードはそのまま（claude の plan）、ほかは前の版の既定',
      sameJson(startsOf(boot.saved.file), { ...FORMER.pc, claude: 'plan' }) && !Object.hasOwn(boot.saved.first.modes, 'claude'), JSON.stringify(boot.saved));
    t.ok('起動: prefs.json が無く会話の記録（DB）だけがある人（設定を一度も保存していない）も、前の版と同じモードから始まる',
      !boot.records.seeded.includes('prefs.json') && boot.records.seeded.includes('pleiad.db') && kept(boot.records), JSON.stringify(boot.records));
    t.ok('起動: 形式番号の前の版の会話の記録（sessions.json）だけがある人も、前の版と同じモードから始まる',
      sameJson(boot.legacy.seeded, ['sessions.json']) && kept(boot.legacy), JSON.stringify(boot.legacy));
    const fresh = (r) => r.first.existed === false && sameJson(r.first.modes, {}) && !Object.hasOwn(r.file, 'backends') && sameJson(startsOf(r.file), FRESH.pc);
    t.ok('起動: 何も無い（新しく入れた）人は何も書き残さず、Bypass から始まる（ensureDataSchema が DB を、Devin の移行が prefs.json を作っても今までの利用者にしない）',
      sameJson(boot.fresh.seeded, []) && fresh(boot.fresh), JSON.stringify(boot.fresh));
    t.ok('起動: この版の起動が先に作るロックとログだけの置き場も新しい人（Bypass から）',
      !boot.lock.seeded.some((f) => PRIOR_USE_FILES.includes(f)) && boot.lock.seeded.includes('pleiad.lock.db') && fresh(boot.lock), JSON.stringify(boot.lock));
    // 壊れた prefs.json（途中で切れた・空・オブジェクトでない）: 今までの利用者として前の版の始まりを書き残し、壊れたファイルは控えに残す
    const backedUp = (r, original) => {
      const names = Object.keys(r.backups);
      return names.length === 1 && /^prefs\.broken-[0-9TZ-]+\.json$/.test(names[0]) && r.backups[names[0]] === original && sameJson(r.backupsAgain, r.backups);
    };
    for (const [name, original] of [['broken', brokenText], ['emptyFile', ''], ['notObject', '[1,2]']]) {
      const r = boot[name];
      t.ok(`起動: prefs.json が壊れている人（${name}）も今までの利用者として、更新した後も前の版と同じモードから始まる（設定を読む口も同じ）`,
        sameJson(r.first.errors, []) && kept(r) && sameJson(startsOf(r.first.got), FORMER.pc), JSON.stringify(r.first));
      t.ok(`起動: 壊れた prefs.json（${name}）は書き換える前に同じフォルダーの prefs.broken-<時刻>.json へ 1 バイトも変えずに残り、2 回目の起動は控えを増やさない`,
        backedUp(r, original), JSON.stringify({ backups: r.backups, again: r.backupsAgain }));
    }
    const unreadable = boot.unreadable;
    t.ok('起動: prefs.json が I/O で読めない人は上書きせず（控えも作らない）、読めない間も設定を読む口が前の版と同じモードを返す',
      unreadable.first.existed === true && unreadable.first.errors.length > 0 && unreadable.isDir === true && sameJson(unreadable.backups, {})
        && sameJson(unreadable.backupsAgain, {}) && sameJson(startsOf(unreadable.first.got), FORMER.pc) && sameJson(startsOf(unreadable.second.got), FORMER.pc),
      JSON.stringify(unreadable));
    t.ok('起動を 2 回流しても変わらない（2 回目は移行しない・prefs.json は 1 バイトも変わらない）',
      Object.values(boot).every((r) => r.second.modes === null && r.second.existed === true && r.same === true), JSON.stringify(Object.values(boot).map((r) => r.second)));
  } finally {
    await fs.rm(modesRoot, { recursive: true, force: true }).catch(() => {});
  }

  // ---- ops: scope・folder・出どころ・reset
  // agent がフォルダーの新しい行を作るには、実在するフォルダーが要る（R と R/sub は一時フォルダーに作る）
  const opsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-settings-scope-ops-'));
  const R = opsRoot.replace(/\\/g, '/');
  await fs.mkdir(path.join(opsRoot, 'sub'));
  const start = () => {
    const base = migrated({
      locale: 'ja', backend: 'claude', model: 'fast', confirmExternalLoads: true, delegationRouting: { avoidPercent: 50 },
      backends: { claude: { model: 'fast', mode: 'default' } },
    }, ['locale', 'backend']);
    return fakeServer(base);
  };
  const invoke = (f, who, op, args) => registry.invoke(who, op, args, f.deps);
  {
    const f = start();
    const locale = await invoke(f, unbound, 'settings.get', { key: 'locale' });
    t.ok('settings.get は値と出どころを返す（アカウントにしか置けない locale は account）', locale.ok && locale.result.value === 'ja' && locale.result.source === ACCOUNT
      && sameJson(locale.result.scopes, [ACCOUNT]) && locale.result.resettable === true, JSON.stringify(locale));
    const setLocale = await invoke(f, unbound, 'settings.set', { key: 'locale', value: 'en' });
    t.ok('範囲を省いた書き込みは、置ける範囲のうち この PC → アカウント（locale はアカウント）', setLocale.ok && f.state.prefs.scopes.account.locale === 'en'
      && f.state.prefs.locale === 'en' && setLocale.result.source === ACCOUNT, JSON.stringify(setLocale));
    t.ok('置けない範囲を名指しすると INVALID（locale を host で読む）', (await invoke(f, unbound, 'settings.get', { key: 'locale', scope: HOST })).code === 'INVALID');

    const model = await invoke(f, unbound, 'settings.get', { key: 'model' });
    t.ok('範囲を省いた読みはこの PC で効いている値（model はこの PC の層の値で host）', model.ok && model.result.value === 'fast' && model.result.source === HOST, JSON.stringify(model.result));
    const acct = await invoke(f, unbound, 'settings.set', { key: 'model', value: 'smart', scope: ACCOUNT });
    const atAccount = await invoke(f, unbound, 'settings.get', { key: 'model', scope: ACCOUNT });
    const atHost = await invoke(f, unbound, 'settings.get', { key: 'model' });
    t.ok('アカウントに書いても、この PC の層の値がある間はこの PC ではそちらが効く（読みは範囲ごと）',
      acct.ok && f.state.prefs.scopes.account.model === 'smart' && atAccount.result.value === 'smart' && atAccount.result.source === ACCOUNT
        && atHost.result.value === 'fast' && atHost.result.source === HOST, JSON.stringify([atAccount.result, atHost.result]));
    const reset = await invoke(f, unbound, 'settings.reset', { key: 'model', scope: HOST });
    const after = await invoke(f, unbound, 'settings.get', { key: 'model' });
    t.ok('settings.reset（この PC）で層の値を外すと、アカウントの値に戻る（変わったので記録が残る）',
      reset.ok && reset.result.changed === true && after.result.value === 'smart' && after.result.source === ACCOUNT && !Object.hasOwn(f.state.prefs.scopes.host, 'model')
        && f.log.records.at(-1).key === 'model' && f.log.records.at(-1).after === 'smart', JSON.stringify([reset, after.result]));

    const folderSet = await invoke(f, unbound, 'settings.set', { key: 'model', value: 'fast', scope: FOLDER, folder: `${R}/sub`, backend: 'claude' });
    const folderGet = await invoke(f, unbound, 'settings.get', { key: 'model', scope: FOLDER, folder: R });
    t.ok('フォルダーの範囲: パスはサーバーが本体へまとめ、エージェントごとの値はそのエージェントの行に入る。読みは folder',
      folderSet.ok && f.state.prefs.scopes.folders[R]?.backends?.claude?.model === 'fast' && folderGet.result.value === 'fast' && folderGet.result.source === FOLDER,
      JSON.stringify([folderSet, f.state.prefs.scopes.folders, folderGet.result]));
    const elsewhere = await invoke(f, unbound, 'settings.get', { key: 'model', scope: FOLDER, folder: abs('other') });
    t.ok('値の無いフォルダーは広い範囲の値と、その出どころ', elsewhere.ok && elsewhere.result.value === 'smart' && elsewhere.result.source === ACCOUNT, JSON.stringify(elsewhere.result));
    const listFolder = await invoke(f, unbound, 'settings.list', { scope: FOLDER, folder: R });
    const keys = listFolder.result?.settings.map((s) => s.key) ?? [];
    t.ok('settings.list に scope を渡すと、その範囲に置ける設定だけ（値と出どころつき。human-only は agent に出ない）',
      listFolder.ok && keys.includes('model') && keys.includes('worktree') && !keys.includes('mode') && !keys.includes('locale')
        && listFolder.result.settings.every((s) => s.scopes.includes(FOLDER) && typeof s.source === 'string'), keys.join());
    const listAll = await invoke(f, unbound, 'settings.list', {});
    t.ok('範囲を省いた一覧は全部の設定（出どころと、外せるかつき）', listAll.ok && listAll.result.settings.every((s) => [FOLDER, HOST, ACCOUNT, DEFAULT].includes(s.source) && typeof s.resettable === 'boolean')
      && listAll.result.settings.find((s) => s.key === 'model').source === ACCOUNT);
    const worktree = await invoke(f, unbound, 'settings.set', { key: 'worktree', value: true, scope: FOLDER, folder: R });
    const worktreeDefault = await invoke(f, unbound, 'settings.set', { key: 'worktree', value: true, folder: R });
    t.ok('フォルダーにしか置けない worktree は folder に書ける（scope を省くと folder）', worktree.ok && f.state.prefs.scopes.folders[R].worktree === true
      && worktreeDefault.ok && worktreeDefault.result.source === FOLDER, JSON.stringify(worktreeDefault));
    const folderReset = await invoke(f, unbound, 'settings.reset', { key: 'model', scope: FOLDER, folder: R, backend: 'claude' });
    t.ok('フォルダーの範囲の reset は、その行のエージェントの値だけを外す（worktree は残る）', folderReset.ok && !f.state.prefs.scopes.folders[R].backends?.claude?.model
      && f.state.prefs.scopes.folders[R].worktree === true && folderReset.result.source === ACCOUNT, JSON.stringify(f.state.prefs.scopes.folders));

    const codes = await Promise.all([
      invoke(f, unbound, 'settings.get', { key: 'model', folder: R }),
      invoke(f, unbound, 'settings.get', { key: 'model', scope: FOLDER }),
      invoke(f, unbound, 'settings.set', { key: 'model', value: 'fast', scope: FOLDER, folder: 'relative/dir', backend: 'claude' }),
      invoke(f, unbound, 'settings.set', { key: 'worktree', value: true, scope: HOST }),
      invoke(f, unbound, 'settings.list', { folder: R }),
    ]);
    t.ok('INVALID: scope の無い folder・folder の無い folder の範囲・相対パス・置けない範囲（worktree を host）・一覧の folder だけ',
      codes.slice(0, 5).every((r) => r.code === 'INVALID') && /absolute/.test(codes[2].error), JSON.stringify(codes.map((r) => [r.code, r.error])));
    const bot = await invoke(f, human, 'settings.reset', { key: 'botEnabled' });
    t.ok('層から外せない設定（モジュールが持つ状態: botEnabled）の reset は INVALID', bot.code === 'INVALID', JSON.stringify(bot));
    const wrongBackend = await invoke(f, unbound, 'settings.reset', { key: 'locale', backend: 'claude' });
    t.ok('エージェントごとでない設定に backend を渡した reset は INVALID', wrongBackend.code === 'INVALID');
  }
  {
    // 全体にもフォルダーにもエージェントが無いと、フォルダーのエージェントごとの値は誰にも見えないので断る
    const f = fakeServer(migrated({ model: 'fast' }, []));
    const ng = await invoke(f, unbound, 'settings.set', { key: 'model', value: 'smart', scope: FOLDER, folder: R });
    const ok = await invoke(f, unbound, 'settings.set', { key: 'model', value: 'smart', scope: FOLDER, folder: R, backend: 'claude' });
    t.ok('エージェントの決まらないフォルダーへのエージェントごとの値は INVALID（backend を渡せば書ける）', ng.code === 'INVALID' && /backend/.test(ng.error) && ok.ok
      && f.state.prefs.scopes.folders[R].backends.claude.model === 'smart', JSON.stringify([ng, ok]));
  }
  {
    // エージェントごとの値（model・effort・mode・account）の書き込みと ↺ は、その範囲の層のそのエージェントの行だけを動かす
    const f = start();
    const layerOf = (server, scope) => structuredClone(scope === FOLDER ? server.state.prefs.scopes.folders[R] : server.state.prefs.scopes[scope]);
    const rows = [['model', 'smart'], ['effort', 'high'], ['mode', 'plan'], ['account', 'a1']];
    for (const scope of [HOST, FOLDER]) {
      const where = scope === FOLDER ? { scope, folder: R } : { scope };
      const others = (scope === HOST ? [ACCOUNT] : [ACCOUNT, HOST]).map((s2) => [s2, structuredClone(f.state.prefs.scopes[s2])]);
      const codexBefore = structuredClone(layerOf(f, scope)?.backends?.codex);
      for (const [key, value] of rows) {
        const wrote = await invoke(f, human, 'settings.set', { key, value, ...where, backend: 'claude' });
        t.ok(`エージェントごとの ${key} を ${scope} の範囲へ書くと、その層の claude の行だけに入り、広い層と別のエージェントは動かない`,
          wrote.ok && layerOf(f, scope).backends?.claude?.[key] === value && others.every(([s2, before]) => sameJson(f.state.prefs.scopes[s2], before))
            && sameJson(layerOf(f, scope)?.backends?.codex, codexBefore), JSON.stringify([wrote, layerOf(f, scope), others]));
      }
      for (const [key] of rows) {
        const back = await invoke(f, human, 'settings.reset', { key, ...where, backend: 'claude' });
        t.ok(`エージェントごとの ${key} の ↺（${scope}）は、その層の claude の行のその項目だけを外し、広い層と別のエージェントは動かない`,
          back.ok && layerOf(f, scope)?.backends?.claude?.[key] === undefined && others.every(([s2, before]) => sameJson(f.state.prefs.scopes[s2], before))
            && sameJson(layerOf(f, scope)?.backends?.codex, codexBefore), JSON.stringify([back, layerOf(f, scope), others]));
      }
    }
  }
  {
    // agent がフォルダーの新しい行を作るのは、実在するフォルダーのときだけ
    const f = start();
    const missingDir = path.join(opsRoot, 'missing').replace(/\\/g, '/');
    const file = path.join(opsRoot, 'file.txt');
    await fs.writeFile(file, 'x');
    const before = structuredClone(f.state.prefs);
    const calls = await Promise.all([
      invoke(f, unbound, 'settings.set', { key: 'worktree', value: true, scope: FOLDER, folder: missingDir }),
      invoke(f, bound('bypass'), 'settings.set', { key: 'worktree', value: true, scope: FOLDER, folder: abs('nowhere-pleiad-test') }),
      invoke(f, unbound, 'settings.set', { key: 'worktree', value: true, scope: FOLDER, folder: file.replace(/\\/g, '/') }),
    ]);
    t.ok('agent が実在しないパス・ファイルのパスにフォルダーの行を作ろうとすると INVALID で、何も書かない',
      calls.every((r) => r.code === 'INVALID' && /existing folder/.test(r.error)) && sameJson(f.state.prefs, before) && f.log.writes.length === 0,
      JSON.stringify(calls.map((r) => [r.code, r.error])));
    const ok = await invoke(f, unbound, 'settings.set', { key: 'worktree', value: true, scope: FOLDER, folder: R });
    t.ok('実在するフォルダーなら agent も新しい行を作れる', ok.ok && f.state.prefs.scopes.folders[R]?.worktree === true, JSON.stringify(ok));
  }
  {
    // 委譲の設定は帯で選んだ範囲（この PC・フォルダー）へ書く。フォルダーへ書いても、この PC の層は変わらない。アカウントの範囲は無い
    const f = start();
    await invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { enabled: false }, scope: HOST });
    const beforeHost = structuredClone(f.state.prefs.scopes.host.delegationRouting);
    const beforeAll = structuredClone(f.state.prefs);
    const writesBefore = f.log.writes.length;
    const accountCalls = await Promise.all([
      invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { enabled: true }, scope: ACCOUNT }),
      invoke(f, human, 'settings.get', { key: 'delegationRouting', scope: ACCOUNT }),
      invoke(f, human, 'settings.reset', { key: 'delegationRouting', scope: ACCOUNT }),
    ]);
    const accountList = await invoke(f, human, 'settings.list', { scope: ACCOUNT });
    t.ok('委譲の設定はアカウントの範囲を持たない: set・get・reset は INVALID で何も書かず、アカウントの範囲の一覧にも出ない',
      accountCalls.every((r) => r.code === 'INVALID') && accountList.ok && !accountList.result.settings.some((s) => s.key === 'delegationRouting')
        && sameJson(f.state.prefs, beforeAll) && f.log.writes.length === writesBefore, JSON.stringify([accountCalls.map((r) => [r.code, r.error]), accountList.result?.settings?.map((s) => s.key)]));
    const folderSet = await invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { table: { trivial: ['t2', 't2', 't3'] } }, scope: FOLDER, folder: R });
    t.ok('委譲の種類 × 難しさをフォルダーの範囲へ書ける（この PC の層は変わらない）',
      folderSet.ok && f.state.prefs.scopes.folders[R]?.delegationRouting?.table?.trivial?.join() === 't2,t2,t3'
        && sameJson(f.state.prefs.scopes.host.delegationRouting, beforeHost),
      JSON.stringify([folderSet, f.state.prefs.scopes.folders[R]?.delegationRouting]));
    // フォルダーの層には変えた項目だけが入る（この PC から継いだ値は写さない。avoidPercent・paceLimit・judge・enabled が層に居ない）
    t.ok('フォルダーの層には、そこで変えた項目（table）だけが入り、この PC から継いだ値は写らない',
      sameJson(Object.keys(f.state.prefs.scopes.folders[R].delegationRouting), ['table']), JSON.stringify(f.state.prefs.scopes.folders[R].delegationRouting));
    const folderSeen = (await invoke(f, human, 'settings.get', { key: 'delegationRouting', scope: FOLDER, folder: R })).result;
    t.ok('フォルダーの値はこの PC の値に重なって読め、フォルダーに書いた項目だけが自分の層の値',
      folderSeen.value.avoidPercent === 50 && folderSeen.value.enabled === false && folderSeen.value.table.trivial.join() === 't2,t2,t3', JSON.stringify(folderSeen));
    await invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { avoidPercent: 65 }, scope: HOST });
    const folderFollow = (await invoke(f, human, 'settings.get', { key: 'delegationRouting', scope: FOLDER, folder: R })).result;
    t.ok('この PC の値を変えると、フォルダーの層に無い項目はそれに従う（上の層の値がフォルダーに固まらない）',
      folderFollow.value.avoidPercent === 65 && sameJson(Object.keys(f.state.prefs.scopes.folders[R].delegationRouting), ['table']), JSON.stringify(folderFollow));
    const folderBack = await invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { table: null }, scope: FOLDER, folder: R });
    t.ok('フォルダーの ↺ でその項目が外れ、層が空ならフォルダーの層のキーごと外れる（墓標を置かない）',
      folderBack.ok && !Object.hasOwn(f.state.prefs.scopes.folders[R] ?? {}, 'delegationRouting'), JSON.stringify(f.state.prefs.scopes.folders[R]));
    await invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { avoidPercent: 50 }, scope: HOST });
    await invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { table: { trivial: ['t2', 't2', 't3'] } }, scope: FOLDER, folder: R });
    const policySet = await invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { paceLimit: 1.4 }, scope: HOST });
    const policyReset = await invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { paceLimit: null }, scope: HOST });
    t.ok('使用量の方針の ↺（その項目を null で書く）は、この PC のその項目だけを消し、同じ範囲のほかの項目は残る',
      policySet.ok && policyReset.ok && !Object.hasOwn(f.state.prefs.scopes.host.delegationRouting ?? {}, 'paceLimit')
        && f.state.prefs.scopes.host.delegationRouting?.avoidPercent === 50,
      JSON.stringify([policySet, policyReset, f.state.prefs.scopes.host.delegationRouting]));
    const folderPolicy = await invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { paceLimit: 1.5 }, scope: FOLDER, folder: R });
    const folderJudge = await invoke(f, human, 'settings.set', { key: 'delegationRouting', value: { judge: 'none' }, scope: FOLDER, folder: R });
    t.ok('使用量の方針・判定モデルはフォルダーへ書けない（何も書かない）',
      folderPolicy.code === 'INVALID' && folderJudge.code === 'INVALID'
        && f.state.prefs.scopes.folders[R]?.delegationRouting?.paceLimit === undefined
        && f.state.prefs.scopes.folders[R]?.delegationRouting?.judge === undefined,
      JSON.stringify([folderPolicy, folderJudge]));
  }
  {
    // 行が上限まであるとき、新しいフォルダーの行は人・agent とも断り、古い行を押し出さない。ある行は書き直せる
    let base = migrated({ locale: 'ja', backend: 'claude' }, ['locale', 'backend']);
    for (let i = 0; i < FOLDER_LIMIT; i++) base = withScopedValue(base, 'worktree', true, undefined, { scope: FOLDER, folder: abs(`f${i}`) });
    const f = fakeServer(base);
    const full = structuredClone(f.state.prefs);
    const agentNew = await invoke(f, unbound, 'settings.set', { key: 'worktree', value: true, scope: FOLDER, folder: R });
    const humanNew = await invoke(f, human, 'settings.set', { key: 'worktree', value: true, scope: FOLDER, folder: abs('another') });
    t.ok(`フォルダーの行が ${FOLDER_LIMIT} 件あるとき、新しい行は agent・人とも INVALID で断り、古い行は 1 件も押し出さない（何も書かない）`,
      agentNew.code === 'INVALID' && new RegExp(`${FOLDER_LIMIT} folders`).test(agentNew.error)
        && humanNew.code === 'INVALID' && humanNew.error.includes(String(FOLDER_LIMIT)) && !/folder settings already/.test(humanNew.error)
        && sameJson(f.state.prefs, full) && f.log.writes.length === 0, JSON.stringify([agentNew, humanNew]));
    const rewrite = await invoke(f, unbound, 'settings.set', { key: 'worktree', value: false, scope: FOLDER, folder: abs('f3') });
    t.ok('上限でも、ある行の書き直しは通る（行の数は変わらない）', rewrite.ok && f.state.prefs.scopes.folders[abs('f3')].worktree === false
      && Object.keys(f.state.prefs.scopes.folders).length === FOLDER_LIMIT, JSON.stringify(rewrite));
    const removed = await invoke(f, human, 'settings.reset', { key: 'worktree', scope: FOLDER, folder: abs('f0') });
    const added = await invoke(f, unbound, 'settings.set', { key: 'worktree', value: true, scope: FOLDER, folder: R });
    t.ok('人が行を消す（settings.reset）と空いた分だけ新しい行を足せる', removed.ok && added.ok && !Object.hasOwn(f.state.prefs.scopes.folders, abs('f0'))
      && f.state.prefs.scopes.folders[R]?.worktree === true && Object.keys(f.state.prefs.scopes.folders).length === FOLDER_LIMIT, JSON.stringify([removed, added]));
  }
  {
    const f = fakeServer({ locale: 'ja', model: 'fast' });
    const before = structuredClone(f.state.prefs);
    const r = await invoke(f, unbound, 'settings.reset', { key: 'model' });
    t.ok('移行の前（層が無い）の reset は INVALID で、何も書かない', r.code === 'INVALID' && /not migrated/.test(r.error) && sameJson(f.state.prefs, before), JSON.stringify(r));
  }
  {
    // human-only はアカウントの範囲でも agent に無いのと同じ。human は書ける
    const f = start();
    const calls = await Promise.all([
      invoke(f, bound('bypass'), 'settings.set', { key: 'mode', value: 'plan', scope: ACCOUNT }),
      invoke(f, bound('bypass'), 'settings.reset', { key: 'mode', scope: ACCOUNT }),
      invoke(f, bound('bypass'), 'settings.get', { key: 'mode', scope: ACCOUNT }),
    ]);
    const list = await invoke(f, bound('bypass'), 'settings.list', { scope: ACCOUNT });
    t.ok('human-only（承認モードの既定）は、アカウントの範囲でも agent に SETTING_NOT_FOUND・一覧に出ない', calls.every((r) => r.code === 'SETTING_NOT_FOUND')
      && list.ok && !list.result.settings.some((s) => s.key === 'mode') && f.state.prefs.scopes.account.mode === undefined, JSON.stringify(calls.map((r) => r.code)));
    const mine = await invoke(f, human, 'settings.set', { key: 'mode', value: 'plan', scope: ACCOUNT });
    t.ok('human はアカウントの範囲にも書ける', mine.ok && f.state.prefs.scopes.account.mode === 'plan' && mine.result.source === ACCOUNT, JSON.stringify(mine));
  }
  {
    // reset の危険度は、外した後の値でその設定の settings.set と同じ決め方（riskOf）
    const f = start();
    const ng = await invoke(f, unbound, 'settings.reset', { key: 'confirmExternalLoads' });
    t.ok('reset で関所を緩める向き（confirmExternalLoads がオン → 既定のオフ）は guarded: 束縛なしの agent は NEEDS_UI で、書かない',
      ng.code === 'NEEDS_UI' && f.state.prefs.scopes.host.confirmExternalLoads === true && f.log.approvals.length === 0, JSON.stringify(ng));
    const ask = await invoke(f, bound('ask'), 'settings.reset', { key: 'confirmExternalLoads', reason: '既定へ' });
    const req = f.log.approvals[0];
    t.ok('ask の会話は承認カード（前後と、関所を緩める印）。まだ書かない', ask.ok && ask.pending === true && req?.op === 'settings.reset'
      && req.change.rows[0].before === 'true' && req.change.rows[0].after === 'false' && req.change.loosens === true && f.state.prefs.scopes.host.confirmExternalLoads === true,
      JSON.stringify([ask, req?.change]));
    const done = await invoke(f, human, 'settings.reset', { key: 'confirmExternalLoads' });
    const got = await invoke(f, human, 'settings.get', { key: 'confirmExternalLoads' });
    t.ok('human は外せる。外した後は既定（false）で、出どころは default', done.ok && got.result.value === false && got.result.source === DEFAULT
      && !Object.hasOwn(f.state.prefs.scopes.host, 'confirmExternalLoads'), JSON.stringify(got.result));
    const routing = await invoke(f, unbound, 'settings.reset', { key: 'delegationRouting' });
    t.ok('guarded の設定（delegationRouting）の reset は、束縛なしの agent に NEEDS_UI', routing.code === 'NEEDS_UI' && f.state.prefs.scopes.host.delegationRouting?.avoidPercent === 50, JSON.stringify(routing));
    const routingAccount = await invoke(f, bound('ask'), 'settings.reset', { key: 'delegationRouting', scope: HOST });
    t.ok('承認カードには、この PC の範囲では範囲の注記を出さない（前の版と同じカード）', routingAccount.pending === true && !('note' in f.log.approvals.at(-1).change), JSON.stringify(f.log.approvals.at(-1)?.change));
    const cardsBefore = f.log.approvals.length;
    const wide = await invoke(f, bound('ask'), 'settings.set', { key: 'delegationRouting', value: { enabled: false }, scope: ACCOUNT });
    t.ok('委譲の設定はアカウントの範囲を持たない: 承認カードを出さずに INVALID で、アカウントの層へ何も書かない',
      wide.code === 'INVALID' && f.log.approvals.length === cardsBefore && f.state.prefs.scopes.account.delegationRouting === undefined, JSON.stringify(wide));
    const same = await invoke(f, unbound, 'settings.reset', { key: 'composer.suggestions' });
    t.ok('値の変わらない reset は write（承認なし）で、changed: false', same.ok && same.result.changed === false, JSON.stringify(same));
  }
  {
    // 委譲の設定は、層ごとに「その層で変えた項目だけ」を持ち、読むときに この PC → フォルダーを項目ごとに重ねる（アカウントの層は無い）
    const blank = () => fakeServer(migrated({ locale: 'ja', backend: 'claude' }, ['locale', 'backend']));
    const setAt = (f, scope, value, extra = {}) => invoke(f, human, 'settings.set', { key: 'delegationRouting', value, scope, ...extra });
    const getAt = async (f, scope, extra = {}) => (await invoke(f, human, 'settings.get', { key: 'delegationRouting', scope, ...extra })).result;
    const hostLayer = (f) => f.state.prefs.scopes.host.delegationRouting;
    const folderLayer = (f) => f.state.prefs.scopes.folders[R]?.delegationRouting;
    const top = (f) => f.state.prefs.delegationRouting;
    {
      const f = blank();
      const own = await setAt(f, HOST, { enabled: false, avoidPercent: 60 });
      t.ok('この PC で方針を変えると、この PC の層には変えた項目だけが入り、頂（この PC で効く値）も同じ',
        own.ok && sameJson(hostLayer(f), { enabled: false, avoidPercent: 60 }) && sameJson(top(f), { enabled: false, avoidPercent: 60 }), JSON.stringify([f.state.prefs.scopes, top(f)]));
      const inFolder = await setAt(f, FOLDER, { enabled: true }, { folder: R });
      const seen = await getAt(f, FOLDER, { folder: R });
      t.ok('フォルダーの層には変えた項目だけが入り、読むとこの PC の値にフォルダーの項目を重ねたもの（この PC の層・頂は変わらない）',
        inFolder.ok && sameJson(folderLayer(f), { enabled: true }) && seen.value.enabled === true && seen.value.avoidPercent === 60
          && sameJson(hostLayer(f), { enabled: false, avoidPercent: 60 }) && sameJson(top(f), { enabled: false, avoidPercent: 60 }), JSON.stringify([seen, f.state.prefs.scopes]));
      await setAt(f, HOST, { avoidPercent: 70 });
      const follow = await getAt(f, FOLDER, { folder: R });
      t.ok('この PC の項目を変えると、フォルダーの層に無い項目はそれに従う（継承が切れない）',
        follow.value.enabled === true && follow.value.avoidPercent === 70 && sameJson(folderLayer(f), { enabled: true }) && top(f).avoidPercent === 70, JSON.stringify([follow, folderLayer(f)]));
      const back = await setAt(f, HOST, { avoidPercent: null });
      const after = await getAt(f, HOST);
      t.ok('↺（その項目だけ null）: この PC の層からその項目だけが外れ（墓標を置かない）、既定が効く',
        back.ok && sameJson(hostLayer(f), { enabled: false }) && after.value.enabled === false && after.value.avoidPercent === 80 && sameJson(top(f), { enabled: false }), JSON.stringify([f.state.prefs.scopes, after, top(f)]));
      t.ok('書いた後の頂を取り込み直しても層は変わらない（層から組んだ頂と一致する）', importTop(f.state.prefs) === null);
      const again = await setAt(f, HOST, { avoidPercent: 60, paceLimit: 2 });
      const part = await setAt(f, HOST, { avoidPercent: null });
      t.ok('項目が残っていれば、残りの項目だけがこの PC の層に残る', again.ok && part.ok && sameJson(hostLayer(f), { enabled: false, paceLimit: 2 }), JSON.stringify(hostLayer(f)));
      const whole = await invoke(f, human, 'settings.reset', { key: 'delegationRouting', scope: HOST });
      const defaults = await getAt(f, HOST);
      t.ok('settings.reset（この PC）は層のキーごと外し、既定が効く（出どころは default）',
        whole.ok && !Object.hasOwn(f.state.prefs.scopes.host, 'delegationRouting') && defaults.source === DEFAULT && defaults.value.avoidPercent === 80, JSON.stringify([whole, f.state.prefs.scopes.host, defaults]));
    }
    {
      // 項目ごとの ↺（settings.reset の item）は、その項目の値も墓標もその項目だけ外す。アカウント → この PC の項目の継承と墓標は自動圧縮の画面（compaction.auto）が持つ。
      // 委譲の設定は、この PC の層に持つ項目を外す
      const cases = [
        { key: 'compaction.auto', pref: 'autoCompaction', account: { claude: { enabled: false }, codex: { enabled: false } }, host: { enabled: false }, items: ['claude', 'codex'], back: { claude: { enabled: false } } },
      ];
      for (const c of cases) {
        const withAccount = withScopedValue(migrated({ locale: 'ja', backend: 'claude' }, ['locale', 'backend']), c.pref, c.account, undefined, { scope: ACCOUNT });
        const rewritten = { ...withAccount, [c.pref]: c.host };   // 前の版が頂を書き換えた
        const f = fakeServer(importTop(rewritten).prefs);
        const layer = () => f.state.prefs.scopes.host[c.pref];
        const [first, second] = c.items;
        t.ok(`項目の ↺ ${c.key}: 前の版が書き換えた頂を取り込むと、アカウントだけにある項目は墓標（null）になる`,
          sameJson(layer(), { ...c.host, [first]: null, [second]: null }), JSON.stringify(f.state.prefs.scopes));
        const accountBefore = JSON.stringify(f.state.prefs.scopes.account);
        const got = (await invoke(f, human, 'settings.get', { key: c.key, scope: HOST })).result;
        t.ok(`項目の ↺ ${c.key}: settings.get の items は項目ごとの出どころを返し、↺ に渡す名前になる`, got.items?.enabled === 'host' && Object.hasOwn(got.items, first) && Object.hasOwn(got.items, second), JSON.stringify(got.items));
        const one = await invoke(f, human, 'settings.reset', { key: c.key, scope: HOST, item: first });
        t.ok(`項目の ↺ ${c.key}: item を付けると、その項目の墓標だけ外れ、ほかの項目の墓標と値は残る`,
          one.ok && one.result.changed === true && sameJson(layer(), { ...c.host, [second]: null }) && JSON.stringify(f.state.prefs.scopes.account) === accountBefore
            && f.log.writes.at(-1)[4] === first, JSON.stringify([one, f.state.prefs.scopes]));
        const seen = (await invoke(f, human, 'settings.get', { key: c.key, scope: HOST })).result.value;
        t.ok(`項目の ↺ ${c.key}: 外した項目にはアカウントの値が戻り、もう片方は外れたまま`,
          sameJson(Object.fromEntries(Object.entries(c.back).map(([k]) => [k, seen[k]])), c.back) && seen[second] !== c.account[second], JSON.stringify(seen));
        const two = await invoke(f, human, 'settings.reset', { key: c.key, scope: HOST, item: second });
        t.ok(`項目の ↺ ${c.key}: 残りの墓標を外しても、この PC の値（変えた項目）は残る`,
          two.ok && sameJson(layer(), c.host), JSON.stringify(f.state.prefs.scopes.host));
        const own = await invoke(f, human, 'settings.reset', { key: c.key, scope: HOST, item: Object.keys(c.host)[0] });
        t.ok(`項目の ↺ ${c.key}: この PC の値の項目を外すと、層のキーごと無くなる`,
          own.ok && !Object.hasOwn(f.state.prefs.scopes.host, c.pref), JSON.stringify(f.state.prefs.scopes.host));
      }
      const f = blank();
      await setAt(f, HOST, { enabled: false, avoidPercent: 60, paceLimit: 2 });
      const got = (await invoke(f, human, 'settings.get', { key: 'delegationRouting', scope: HOST })).result;
      t.ok('項目の ↺ delegationRouting: settings.get の items は、この PC の層に持つ項目の出どころ（host）を返し、↺ に渡す名前になる',
        got.items?.enabled === 'host' && got.items.avoidPercent === 'host' && got.items.paceLimit === 'host', JSON.stringify(got.items));
      const one = await invoke(f, human, 'settings.reset', { key: 'delegationRouting', scope: HOST, item: 'avoidPercent' });
      t.ok('項目の ↺ delegationRouting: item を付けると、その項目だけ外れ、ほかの項目は残る（既定が効く）',
        one.ok && one.result.changed === true && sameJson(hostLayer(f), { enabled: false, paceLimit: 2 }) && f.log.writes.at(-1)[4] === 'avoidPercent'
          && (await getAt(f, HOST)).value.avoidPercent === 80, JSON.stringify([one, f.state.prefs.scopes.host]));
      await invoke(f, human, 'settings.reset', { key: 'delegationRouting', scope: HOST, item: 'enabled' });
      const last = await invoke(f, human, 'settings.reset', { key: 'delegationRouting', scope: HOST, item: 'paceLimit' });
      t.ok('項目の ↺ delegationRouting: 層の項目が無くなれば、層のキーごと無くなる', last.ok && !Object.hasOwn(f.state.prefs.scopes.host, 'delegationRouting'), JSON.stringify(f.state.prefs.scopes.host));
    }
    {
      // 前の版が書いた形（層にオブジェクト丸ごと）は、読んでも値が変わらず、取り込み直しても動かない
      const full = { enabled: false, avoidPercent: 60, paceLimit: 2 };
      const base = migrated({ locale: 'ja', backend: 'claude', delegationRouting: full }, ['locale', 'backend']);
      t.ok('前の版: この PC の層に丸ごとあれば、頂と同じに読め、取り込み直しても変わらない',
        sameJson(composeTop(base).delegationRouting, full) && sameJson(hostLayer({ state: { prefs: base } }), full) && importTop(base) === null && sameJson(viewAt(base, HOST).delegationRouting, full), JSON.stringify(base.scopes));
      // アカウントの層に値が残っていても（移行より前の版が書いたもの）、委譲の設定の読み・取り込みはその層を見ない
      const both = { ...base, scopes: { ...base.scopes, account: { ...base.scopes.account, delegationRouting: { enabled: true, avoidPercent: 70, paceLimit: 1.5 } } } };
      t.ok('アカウントの層に値が残っていても読まない: この PC の値が効いたまま（値が変わらない）',
        sameJson(composeTop(both).delegationRouting, full) && sameJson(viewAt(both, HOST).delegationRouting, full) && importTop(both) === null, JSON.stringify(composeTop(both)));
      const f = fakeServer(both);
      const edit = await setAt(f, HOST, { avoidPercent: 55 });
      t.ok('層に重ねて書いても、ほかの項目の値は変わらない', edit.ok && sameJson(top(f), { ...full, avoidPercent: 55 }) && sameJson(hostLayer(f), { ...full, avoidPercent: 55 }), JSON.stringify(top(f)));
      const noHost = { ...both, scopes: { ...both.scopes, host: withoutKeys(both.scopes.host, ['delegationRouting']) } };
      delete noHost.delegationRouting;
      t.ok('この PC の層が無いとき、アカウントの層に残った値は効かない（頂にも出ない）。取り込み直しても動かない',
        composeTop(noHost).delegationRouting === undefined && viewAt(noHost, HOST).delegationRouting === undefined && importTop(noHost) === null, JSON.stringify(composeTop(noHost)));
    }
  }
  {
    // 通知の種類（notifyEvents）はアカウントの設定。外すと既定
    const f = start();
    const set = await invoke(f, unbound, 'settings.set', { key: 'notify.events', value: { done: false } });
    const got = await invoke(f, unbound, 'settings.get', { key: 'notify.events' });
    t.ok('notify.events はアカウントの範囲に入る（省いた項目は前の値・既定）', set.ok && sameJson(f.state.prefs.scopes.account.notifyEvents, { ...DEFAULT_PC_SETTINGS, done: false })
      && got.result.source === ACCOUNT && got.result.value.done === false, JSON.stringify([set, got.result]));
    const reset = await invoke(f, unbound, 'settings.reset', { key: 'notify.events' });
    const again = await invoke(f, unbound, 'settings.get', { key: 'notify.events' });
    t.ok('notify.events を外すと既定に戻る', reset.ok && sameJson(again.result.value, DEFAULT_PC_SETTINGS) && again.result.source === DEFAULT, JSON.stringify(again.result));
  }
  {
    // 直に出す get_setting・set_setting は毎ターン載るので範囲の引数を出さない。list_ops の input（call_op）には出る
    const catalog = registry.describe({ by: 'agent', via: 'mcp' }, 'en');
    const tools = mcpTools({ catalog, texts: controlTexts('en') });
    const shown = (tool) => Object.keys(tools.find((x) => x.name === tool)?.inputSchema?.properties ?? {});
    const full = (id) => Object.keys(catalog.find((e) => e.id === id)?.input?.properties ?? {});
    t.ok('直に出すツールには scope・folder が無く、list_ops の input にはある', ['get_setting', 'set_setting'].every((tool) => shown(tool).length && !shown(tool).some((k) => k === 'scope' || k === 'folder'))
      && ['settings.get', 'settings.set'].every((id) => full(id).includes('scope') && full(id).includes('folder')), JSON.stringify({ get: shown('get_setting'), set: shown('set_setting') }));
    const define = (extra) => { try { defineOp({ id: 'x.y', summary: 'agent:ops.x.y.summary', risk: 'read', input: z.object({ a: z.string(), b: z.string().optional() }), output: z.object({}), surfaces: { ui: false, mcp: 'direct', cli: false }, handler: () => ({}), ...extra }); return 'ok'; } catch (e) { return e.message; } };
    t.ok('directOmit は直に出す操作の省ける引数だけ', define({ directOmit: ['b'] }) === 'ok' && /optional/.test(define({ directOmit: ['a'] }))
      && /direct/.test(define({ directOmit: ['b'], surfaces: { ui: false, mcp: 'catalog', cli: false } })), JSON.stringify([define({ directOmit: ['a'] })]));
  }
  await fs.rm(opsRoot, { recursive: true, force: true }).catch(() => {});
}
