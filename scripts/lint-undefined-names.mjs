#!/usr/bin/env node
/* ==================== 未定義の名前の lint ====================
   web/ と core/ の .mjs は型の検査（tsc）が掛からず、別の関数の変数を読むような誤りは、その操作をするまで分からない。
   ESLint の no-undef だけを掛ける。行の中の指示（eslint-disable・global）は効かない。

     node scripts/lint-undefined-names.mjs

   使える大域の名前は場所で決まる: web/ はブラウザー、core/ は Node。
   ブラウザーの大域のうち、変数名と紛らわしいもの（name・event・status など）は、書くなら window. を付ける。
   npm test からは tests/unit/undefined-names-lint.mjs が lintRepo() と selftest() を直接呼ぶ。 */
import '../tests/lib/source-read-guard.cjs';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import globals from 'globals';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCAN_DIRS = ['web', 'core'];
const SKIP_DIRS = new Set(['node_modules', 'generated', 'vendor']);

/** 大域にもあるが、宣言し忘れた変数であることが多い名前 */
const CONFUSING = new Set(['blur', 'close', 'closed', 'confirm', 'event', 'external', 'find', 'focus', 'frames', 'length', 'menubar',
  'name', 'open', 'opener', 'origin', 'print', 'screen', 'scroll', 'status', 'stop', 'toolbar', 'top']);

const browser = {
  ...Object.fromEntries(Object.entries(globals.browser).filter(([key]) => !CONFUSING.has(key))),
  Highlight: 'readonly', // CSS Custom Highlight API（globals の一覧に無い）
};
/** ページの中で動かす関数を文字列にして送るファイル。Node と両方の名前を読む */
const PAGE_CODE = new Set(['core/chrome/input.mjs', 'core/remote/host-pages.mjs']);

const globalsFor = (file) => {
  if (PAGE_CODE.has(file)) return { ...globals.node, ...browser };
  return file.startsWith('web/') ? browser : globals.node;
};

const linter = new Linter({ cwd: ROOT });

/** 1 つのファイルの見つけたもの。[{ line, message }]（読めないファイルも見つけたものに数える） */
export function findUndefined(text, file) {
  const config = {
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globalsFor(file) },
    linterOptions: { noInlineConfig: true },
    rules: { 'no-undef': 'error' },
  };
  return linter.verify(String(text), config, { filename: file })
    .filter((m) => m.fatal || m.ruleId === 'no-undef')
    .map(({ line, message }) => ({ line, message }));
}

function walk(root, dir, out) {
  for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) walk(root, file, out);
    else if (entry.name.endsWith('.mjs')) out.push(file);
  }
  return out;
}

export function listFiles(root = ROOT) {
  return SCAN_DIRS.flatMap((dir) => walk(root, dir, [])).sort();
}

/** リポジトリ全体。problems が空なら合格 */
export function lintRepo(root = ROOT) {
  const files = listFiles(root);
  const problems = files.flatMap((file) => findUndefined(readFileSync(path.join(root, file), 'utf8'), file)
    .map(({ line, message }) => ({ file, line, message: `${file}:${line}: ${message}` })));
  return { files, problems };
}

/** 走査の自己診断。失敗の理由の配列（空なら合格） */
export function selftest() {
  const fails = [];
  const check = (label, text, file, want) => {
    const actual = findUndefined(text, file).length;
    if (actual !== want) fails.push(`${label}: ${actual} 件 / ${want} 件`);
  };
  check('別の関数の変数', 'function a() { const index = 1; return index; }\nexport function b() { return index; }', 'web/x.mjs', 1);
  check('行の指示では通らない', '// eslint-disable-next-line no-undef\nmissing();', 'web/x.mjs', 1);
  check('読めないファイル', 'const = 1;', 'web/x.mjs', 1);
  check('紛らわしい大域の名前', 'export const f = () => [name, event, status];', 'web/x.mjs', 3);
  check('window 経由は通す', 'export const f = () => [window.name, document.title, location.href];', 'web/x.mjs', 0);
  check('web では Node の名前を読まない', 'export const f = () => process.pid;', 'web/x.mjs', 1);
  check('core ではブラウザーの名前を読まない', 'export const f = () => document.title;', 'core/x.mjs', 1);
  check('core の Node の名前', 'export const f = () => [process.pid, Buffer.alloc(1)];', 'core/x.mjs', 0);
  check('ページの中で動くコードのファイル', 'export const f = () => [document.title, process.pid];', 'core/chrome/input.mjs', 0);
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const result = lintRepo();
  const fails = selftest();
  if (result.problems.length) console.log(result.problems.map((problem) => problem.message).join('\n'));
  if (fails.length) console.log(`自己診断: ${fails.join(' / ')}`);
  console.log(`未定義の名前の検査で違反 ${result.problems.length} 件（${result.files.length} ファイル）${result.problems.length || fails.length ? ' — 不合格' : ''}`);
  process.exitCode = result.problems.length || fails.length ? 1 : 0;
}
