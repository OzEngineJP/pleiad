#!/usr/bin/env node
/* ==================== ワークスペースの鍵の lint ====================
   「個人」の書き方と「自分の個人」の決め方は web/workspace-key.mjs だけが持つ。
   口の外で次を書くと失敗する。

     - kind === 'personal' / kind !== 'personal'（種類の比較。口の isPersonalKind・tenantKind を使う）
     - ?? 'personal' / || 'personal'（個人の既定値。口の recordWorkspace を使う）
     - workspaceId ?? null / workspaceId || null（記録の読み。口の recordWorkspace・storedWorkspace・inWorkspace を使う）

   意図して書く場所は、その行の末尾に `// workspace-key: 理由` を付ける（ワークスペースの個人ではない比較など）。

     node tests/lint-workspace-key.mjs [--json]

   core/・web/ の JS・TS を検査する。コメントは数えない。自己診断も行う。
   npm test からは tests/unit/workspace-key-lint.mjs が lintRepo() と selftest() を直接呼ぶ。 */
import './lib/source-read-guard.cjs';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCAN_DIRS = ['core', 'web'];
const CODE_EXT = new Set(['.mjs', '.js', '.cjs', '.ts', '.tsx']);
/** 鍵の口。ここだけが「個人」の文字と種類の比較を持つ */
export const MOUTH = Object.freeze(['web/workspace-key.mjs']);
const MARKER = /\/\/\s*workspace-key:/;

const RULES = Object.freeze([
  { name: 'kind の比較', pattern: /\bkind\s*[!=]==?\s*['"]personal['"]|['"]personal['"]\s*[!=]==?\s*[\w$.?]*\bkind\b|\bworkspaceKind\s*[!=]==?\s*['"]personal['"]/i, hint: 'isPersonalKind / tenantKind / isOwnPersonal を使う' },
  { name: '個人の既定値', pattern: /(?:\?\?|\|\|)\s*['"]personal['"]/, hint: 'recordWorkspace を使う' },
  { name: '記録の読み', pattern: /\bworkspaceId\s*(?:\?\?|\|\|)\s*null\b/, hint: 'recordWorkspace / storedWorkspace / inWorkspace を使う' },
]);

/** コメントを空白に置き換える（行番号は保つ）。// は行頭のものだけ。文字列の中の // は消さない */
export function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/^(\s*)\/\/.*$/gm, '$1');
}

/** 1 つのファイルの違反。[{ line, rule, hint }] */
export function violations(text) {
  const out = [];
  const lines = stripComments(String(text)).split('\n');
  lines.forEach((line, index) => {
    if (MARKER.test(line)) return;
    for (const rule of RULES) if (rule.pattern.test(line)) out.push({ line: index + 1, rule: rule.name, hint: rule.hint });
  });
  return out;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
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

/** リポジトリ全体。problems が空なら合格 */
export function lintRepo(root = ROOT) {
  const problems = [];
  for (const file of listFiles(root)) {
    if (MOUTH.includes(file)) continue;
    for (const found of violations(readFileSync(path.join(root, file), 'utf8'))) {
      problems.push({ file, line: found.line, message: `${file}:${found.line}: ${found.rule}は web/workspace-key.mjs だけが書ける（${found.hint}）` });
    }
  }
  return { problems };
}

/** 走査の自己診断。失敗の理由の配列（空なら合格） */
export function selftest() {
  const fails = [];
  const check = (label, actual, want) => { if (JSON.stringify(actual) !== JSON.stringify(want)) fails.push(`${label}: ${JSON.stringify(actual)} / ${JSON.stringify(want)}`); };
  const count = (text) => violations(text).length;
  check('kind === personal', count("if (tenant.kind === 'personal') x();"), 1);
  check('kind !== personal', count('if (kind !== "personal") x();'), 1);
  check('逆順', count("if ('personal' === tenant.kind) x();"), 1);
  check('workspaceKind', count("scope.workspaceKind === 'personal'"), 1);
  check('既定値 ??', count("const key = record.workspace ?? 'personal';"), 1);
  check('既定値 ||', count("const key = record.workspace || 'personal';"), 1);
  check('記録の読み', count('const w = record.workspaceId ?? null;'), 1);
  check('organization の比較は対象外', count("kind === 'organization'"), 0);
  check('別名の鍵は対象外', count("group === 'personal'"), 0);
  check('理由つきの印', count("entry.kind === 'personal'; // workspace-key: 記憶の持ち主の種類"), 0);
  check('コメント', count("// kind === 'personal'\n/* x ?? 'personal' */"), 0);
  check('行番号', violations("a;\nb;\nk.kind === 'personal';")[0]?.line, 3);
  check('口は検査から除く', MOUTH.includes('web/workspace-key.mjs'), true);
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const json = process.argv.includes('--json');
  const result = lintRepo();
  if (json) console.log(JSON.stringify({ ...result, selftest: selftest() }, null, 2));
  else {
    if (result.problems.length) console.log(result.problems.map((problem) => problem.message).join('\n'));
    const fails = selftest();
    if (fails.length) console.log(`自己診断: ${fails.join(' / ')}`);
    console.log(`ワークスペースの鍵: 違反 ${result.problems.length} 件${result.problems.length || fails.length ? ' — 不合格' : ''}`);
  }
  process.exitCode = result.problems.length || selftest().length ? 1 : 0;
}
