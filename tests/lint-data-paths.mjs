#!/usr/bin/env node
/* ==================== 置き場の直書きの lint ====================
   データ置き場・実行場所の既定の場所は core/paths.cjs だけが決める（#134）。置き場の名前を変える版は、そのファイル 1 つを直せば済む。
   ほかのファイルが `.pleiad`・`pleiad-runtime` を直に書いたり、AGENT_HOST_DATA・PLEIAD_DATA に ?? / || で既定を足したりすると、
   名前を変えたときに取り残される（保持役の鍵はデータ置き場の道から作るので、取り残されると古い置き場を見続ける）。

     node tests/lint-data-paths.mjs [--json]

   core/・desktop/・bin/・scripts/・web/ の JS・TS を検査する。旧名はコメントと tests/ も検査する。
   npm test からは tests/unit/data-paths-lint.mjs が lintRepo() と selftest() を直接呼ぶ。 */
import './lib/source-read-guard.cjs';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { DATA_DIR_NAME, OLD_DATA_DIR_NAME, RUNTIME_DIR_NAME, OLD_RUNTIME_DIR_NAME, OLD_USER_DATA_NAME } from '../core/paths.cjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCAN_DIRS = ['core', 'desktop', 'bin', 'scripts', 'web', 'tests'];
const SKIP_DIRS = new Set(['node_modules', 'generated', 'locales']);
const CODE_EXT = new Set(['.mjs', '.js', '.cjs', '.ts', '.tsx']);
/** 置き場の既定を決めてよい唯一のファイル */
export const OWNER = 'core/paths.cjs';
/** OWNER 以外で直書きを許すファイル。ファイルと理由をここに固定する（空が理想） */
export const EXCEPTIONS = Object.freeze({});

/** 直書きの形。name は報告に使う */
export const RULES = Object.freeze([
  { name: 'データ置き場の名前', pattern: new RegExp(String.raw`['"\x60\\/]${DATA_DIR_NAME.replace('.', '[.]')}(?:-dev)?(?=['"\x60\\/])`) },
  { name: '実行場所の名前', pattern: new RegExp(RUNTIME_DIR_NAME) },
  { name: 'データ置き場の環境変数への既定の足し込み', pattern: /\b(?:AGENT_HOST_DATA|PLEIAD_DATA)\b\s*(?:\?\?|\|\|)/ },
  { name: '旧データ置き場の名前', pattern: new RegExp(OLD_DATA_DIR_NAME.replace('.', '[.]'), 'i'), legacy: true },
  { name: '旧実行場所の名前', pattern: new RegExp(OLD_RUNTIME_DIR_NAME, 'i'), legacy: true },
  { name: '旧 userData の名前', pattern: new RegExp(String.raw`(?:appData['"]?,\s*['"]|appData%?[\\/]+)${OLD_USER_DATA_NAME}(?![\w-])`, 'i'), legacy: true },
]);

/** コメントを空白に置き換える（行番号は保つ）。行末の // は、前が空白で後ろも空白のものだけ（URL の // は消さない） */
export function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/^(\s*)\/\/.*$/gm, '$1')
    .replace(/(\s)\/\/\s.*$/gm, '$1');
}

/** 1 つのファイルの直書き。[{ rule, line }] */
export function findHardcoded(text, tests = false) {
  const original = text.split('\n');
  const code = stripComments(String(text));
  const hits = [];
  code.split('\n').forEach((lineText, index) => {
    for (const rule of RULES) if (rule.legacy ? rule.pattern.test(original[index]) : !tests && rule.pattern.test(lineText)) hits.push({ rule: rule.name, line: index + 1 });
  });
  return hits;
}

// 端末で共通の見た目・接続・移行の鍵と、人ごとの保存先を使う鍵。
// 新しい書き込みは、何が入るかを確かめてからここに足す。注入された storage 経由も数える。
const shared = {
  'browser-tree': 'key()', 'channels/channel-view-prefs': 'CHANNEL_VIEW_KEY', 'channels/deck-ratio': 'DECK_RATIO_KEY',
  'channels/sidebar': 'ROUTINES_OPEN_KEY', 'connection-status': '"pleiad-version-reload"', 'emoji-picker': 'RECENT_KEY',
  'frame-bridge': '"pleiad-theme"', 'git-panel': 'PREFS_KEY', i18n: 'STORE_KEY,STORE_SOURCE_KEY',
  interrupt: 'RESUME_STRIP_KEY,key', 'legacy-storage': 'newKey,newKey', 'pc-app-handoff': '`${DONE_KEY}:${href}`',
  'plus-entrance': 'passiveKey', 'plus-first-screen': 'KEY', 'session-todo': 'sizeKey', side: 'displayKey',
  'sidebar-drawer': 'SIDEBAR_STORE', 'sidebar-width': 'SIDEBAR_WIDTH_KEY', 'ui/data/update-settings': 'key',
  'ui/frame/settings/plugins/PinnedSources': 'SEEN_KEY', 'ui/storage/banner-model': 'KEY + tenantId',
  'ui/workspace-pages/database/Layouts': "key + ':' + id", 'ui/workspace-pages/notetaker/choice': 'KEY',
  'ui/workspace-pages/notetaker/controller': 'SPLIT_KEY', 'ui/workspace-pages/right-pane': 'storageKey(kind)', 'work-side': 'SIDE_STORE',
};
const scoped = {
  'person-storage': 'id,key,activeAccount', 'plus-host-memory': 'KEY', 'rows/other-rows': 'STORE_KEY',
  'side-status-prefs': 'SIDE_STORE_KEY', transport: 'reloginKey,PLUS_WORKSPACE_KEY',
  'ui/data-location/source': 'key', 'ui/data/conversation-drafts': 'storageKey,key,blankBookKey',
  'ui/data/conversation-writes': 'receiptStorageKey',
  'ui/data/screen-items': 'ITEMS_CACHE_KEY',
  'ui/workspace-pages/database/people': 'prefix + databaseId', 'view-address': "VIEW_KEY,'pleiad-side-tab',LEGACY_SESSION_KEY,'pleiad-side-tab'",
};

const reviewed = { ...shared, ...scoped };
function storageWrites(file, source) {
  const writes = [...source.matchAll(/\.setItem\s*\(\s*([^,]+),/g)]
    .filter(match => !/\bpersonStorage\((?:sessionStorage)?\)$/.test(source.slice(0, match.index)));
  if (!writes.length) return [];
  const keys = writes.map(match => match[1].trim()).join();
  const id = file.slice(4, file.lastIndexOf('.'));
  if (reviewed[id] === keys) return [];
  const line = source.slice(0, writes[0].index).split('\n').length;
  return [{ line, message: '保存する内容が人ごとか端末共通かを確認し、保存の鍵を登録する ' + keys }];
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (CODE_EXT.has(path.extname(name))) out.push(full);
  }
  return out;
}

export function listFiles(root = ROOT) {
  return SCAN_DIRS.filter((dir) => existsSync(path.join(root, dir))).flatMap((dir) => walk(path.join(root, dir)))
    .map((file) => path.relative(root, file).replace(/\\/g, '/')).sort();
}

/** 直書きのあるファイル（OWNER は除く）。{ file: [{ rule, line }] } */
export function scanRepo(root = ROOT) {
  const found = {};
  for (const file of listFiles(root)) {
    if (file === OWNER) continue;
    const source = readFileSync(path.join(root, file), 'utf8');
    const hits = findHardcoded(source, file.startsWith('tests/'));
    if (file.startsWith('web/')) hits.push(...storageWrites(file, source));
    if (hits.length) found[file] = hits;
  }
  return found;
}

/** リポジトリ全体。problems が空なら合格 */
export function lintRepo(root = ROOT) {
  const found = scanRepo(root);
  const problems = [];
  for (const [file, hits] of Object.entries(found)) {
    if (Object.hasOwn(EXCEPTIONS, file)) continue;
    for (const hit of hits) problems.push({ file, line: hit.line, message: hit.message ?? `${file}:${hit.line}: ${hit.rule}を直に書いている。${OWNER} から取る` });
  }
  return { found, problems };
}

/** 走査の自己診断。失敗の理由の配列（空なら合格） */
export function selftest() {
  const fails = [];
  const check = (label, actual, want) => { if (JSON.stringify(actual) !== JSON.stringify(want)) fails.push(`${label}: ${JSON.stringify(actual)} / ${JSON.stringify(want)}`); };
  check('新しい保存の鍵', storageWrites('web/new.mjs', 'localStorage.setItem(key, text)').length, 1);
  check('持ち主ごとの保存', storageWrites('web/new.mjs', 'personStorage().setItem(key, text)').length, 0);
  const names = (text) => findHardcoded(text).map((hit) => hit.rule);
  check('.pleiad の直書き', names("path.join(os.homedir(), '.pleiad')"), [RULES[0].name]);
  check('.pleiad-dev の直書き', names("const DEV = '.pleiad-dev';"), [RULES[0].name]);
  check('実行場所の名前', names("path.join(local, 'pleiad-runtime')"), [RULES[1].name]);
  check('試験の旧名', findHardcoded(`// ~/${OLD_DATA_DIR_NAME}-dev`, true).map(hit => hit.rule), [RULES[3].name]);
  check('旧実行場所', names(OLD_RUNTIME_DIR_NAME), [RULES[4].name]);
  check('旧 userData', names(`path.join(appData, '${OLD_USER_DATA_NAME}')`), [RULES[5].name]);
  check('?? の既定', names('const d = env.AGENT_HOST_DATA ?? fallback;'), [RULES[2].name]);
  check('|| の既定', names('const d = process.env.PLEIAD_DATA || fallback;'), [RULES[2].name]);
  check('読むだけは通る', names('if (!process.env.AGENT_HOST_DATA) return null;'), []);
  check('行頭のコメントは数えない', names("// 既定は ~/.pleiad\n/* .pleiad */"), []);
  check('行末のコメントは数えない', names('const x = 1; // ~/.pleiad に置く'), []);
  check('URL の // は消さない', names("const u = 'https://example.test/.pleiad';"), [RULES[0].name]);
  check('行番号', findHardcoded("a\n\nconst x = '.pleiad';").map((hit) => hit.line), [3]);
  check('唯一の口は走査しない', OWNER, 'core/paths.cjs');
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const json = process.argv.includes('--json');
  const result = lintRepo();
  const fails = selftest();
  if (json) console.log(JSON.stringify({ ...result, selftest: fails }, null, 2));
  else {
    if (result.problems.length) console.log(result.problems.map((problem) => problem.message).join('\n'));
    if (fails.length) console.log(`自己診断: ${fails.join(' / ')}`);
    console.log(`置き場の直書き ${result.problems.length} 件${result.problems.length || fails.length ? ' — 不合格' : ''}`);
  }
  process.exitCode = result.problems.length || fails.length ? 1 : 0;
}
