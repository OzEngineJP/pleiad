#!/usr/bin/env node
/* ==================== fs.watch の error の lint ====================
   fs.watch の watcher は 'error' を投げることがある。受け手が無いと uncaughtException でサーバーが落ちる。
   core/・desktop/ で直接 fs.watch を呼ぶファイルには、返った watcher の 'error' を受ける登録が要る。

     node tests/lint-fs-watch.mjs [--json]

   コメントは数えない。import / require / 動的 import で読んだ node:fs の watch 呼び出しを見る。
   watcher ごとの対応までは静的に追わず、watch を呼ぶファイルに error を受ける登録（.on('error', ...)・.on?.('error', ...) など）が無ければ失敗にする。
   npm test からは tests/unit/fs-watch-lint.mjs が lintRepo() と selftest() を直接呼ぶ。 */
import './lib/source-read-guard.cjs';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './lint-child-process.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['core', 'desktop'];
const JS_EXT = new Set(['.mjs', '.js', '.cjs']);
const ERROR_LISTENER = /\.\s*(?:on|addListener|once)\s*(?:\?\.)?\s*\(\s*['"]error['"]/g;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (JS_EXT.has(path.extname(name))) out.push(full);
  }
  return out;
}

export function listFiles(root = ROOT) {
  return SCAN_DIRS.filter((dir) => existsSync(path.join(root, dir))).flatMap((dir) => walk(path.join(root, dir)))
    .map((file) => path.relative(root, file).replace(/\\/g, '/')).sort();
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** node:fs の名前空間と named import の watch に付いた局所名 */
export function fsWatchBindings(code) {
  const namespaces = new Set();
  const named = new Set();
  const readNames = (names) => {
    for (const part of names.split(',')) {
      const match = part.trim().match(/^watch(?:\s+as\s+([\w$]+))?$/);
      if (match) named.add(match[1] ?? 'watch');
    }
  };
  for (const match of code.matchAll(/\bimport\s+([^;]+?)\s+from\s*['"](?:node:)?fs['"]/g)) {
    const clause = match[1].trim();
    const brace = clause.match(/\{([^}]+)\}/);
    if (brace) readNames(brace[1]);
    const head = clause.replace(/\{[^}]+\}/, '').replace(/,$/, '').trim();
    const namespace = head.match(/^\*\s+as\s+([\w$]+)$/)?.[1];
    if (namespace) namespaces.add(namespace);
    else if (/^[\w$]+$/.test(head)) namespaces.add(head);
  }
  const requireSource = /\(\s*['"](?:node:)?fs['"]\s*\)/.source;
  for (const match of code.matchAll(new RegExp(`\\b(?:const|let|var)\\s+([\\w$]+)\\s*=\\s*(?:await\\s*)?(?:require\\s*${requireSource}|import\\s*${requireSource})`, 'g'))) {
    namespaces.add(match[1]);
  }
  for (const match of code.matchAll(new RegExp(`\\b(?:const|let|var)\\s*\\{([^}]+)\\}\\s*=\\s*(?:await\\s*)?(?:require\\s*${requireSource}|import\\s*${requireSource})`, 'g'))) {
    readNames(match[1]);
  }
  return { namespaces, named };
}

function lineNumbers(code, indexes) {
  const starts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') starts.push(i + 1);
  return indexes.map((index) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= index) lo = mid; else hi = mid - 1; }
    return lo + 1;
  });
}

/** 1 つのファイル。watch の呼び出し行と error の受け手の行を返す */
export function scanText(_file, source) {
  const code = stripComments(String(source));
  const { namespaces, named } = fsWatchBindings(code);
  const watchIndexes = [];
  for (const name of namespaces) {
    const pattern = new RegExp(`\\b${escapeRegExp(name)}\\s*\\.\\s*watch\\s*\\(`, 'g');
    for (const match of code.matchAll(pattern)) watchIndexes.push(match.index);
  }
  for (const name of named) {
    const pattern = new RegExp(`(?<![\\w$.])${escapeRegExp(name)}\\s*\\(`, 'g');
    for (const match of code.matchAll(pattern)) watchIndexes.push(match.index);
  }
  const errorIndexes = [...code.matchAll(ERROR_LISTENER)].map((match) => match.index);
  return { watches: lineNumbers(code, watchIndexes.sort((a, b) => a - b)), errorListeners: lineNumbers(code, errorIndexes) };
}

/** core/・desktop/ の走査。problems が空なら合格 */
export function lintRepo(root = ROOT) {
  const files = listFiles(root);
  const problems = [];
  const watchedFiles = [];
  for (const file of files) {
    const result = scanText(file, readFileSync(path.join(root, file), 'utf8'));
    if (!result.watches.length) continue;
    watchedFiles.push(file);
    if (!result.errorListeners.length) problems.push({
      file,
      message: `${file}: fs.watch の watcher に 'error' の受け手が無い。watcher.on?.('error', ...) で受けて閉じ、サーバーを落とさない`,
      lines: result.watches,
    });
  }
  return { files: files.length, watchedFiles, problems };
}

/** 走査の自己診断。失敗の理由の配列（空なら合格） */
export function selftest() {
  const fails = [];
  const check = (label, actual, want) => { if (JSON.stringify(actual) !== JSON.stringify(want)) fails.push(`${label}: ${JSON.stringify(actual)} / ${JSON.stringify(want)}`); };
  check('namespace import', scanText('x.mjs', "import fs from 'node:fs';\nfs.watch(dir, listener);").watches, [2]);
  check('error あり', scanText('x.mjs', "import fs from 'node:fs';\nfs.watch(dir, listener).on('error', close);").errorListeners, [2]);
  check('optional chaining', scanText('x.mjs', "import fs from 'node:fs';\nconst w = fs.watch(dir, listener);\nw.on?.('error', close);").errorListeners, [3]);
  check('named import', scanText('x.mjs', "import { watch as fsWatch } from 'node:fs';\nfsWatch(dir, listener);").watches, [2]);
  check('require', scanText('x.cjs', "const fs = require('node:fs');\nfs.watch(dir, listener);").watches, [2]);
  check('動的 import', scanText('x.mjs', "const fs = await import('node:fs');\nfs.watch(dir, listener);").watches, [2]);
  check('動的 import の named', scanText('x.mjs', "const { watch } = await import('node:fs');\nwatch(dir, listener);").watches, [2]);
  check('コメントは数えない', scanText('x.mjs', "import fs from 'node:fs';\n// fs.watch(dir, listener);\n/* fs.watch(dir, listener); */").watches, []);
  check('関係ない watch は数えない', scanText('x.mjs', "function watch() {}\nwatch(dir, listener);\nobject.watch(dir, listener);").watches, []);
  check('addListener も受け手', scanText('x.mjs', "import fs from 'node:fs';\nconst w = fs.watch(dir, listener);\nw.addListener('error', close);").errorListeners, [3]);
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const json = process.argv.includes('--json');
  const result = lintRepo();
  if (json) console.log(JSON.stringify({ ...result, selftest: selftest() }, null, 2));
  else {
    for (const problem of result.problems) console.log(problem.message);
    const fails = selftest();
    if (fails.length) console.log(`自己診断: ${fails.join(' / ')}`);
    console.log(`fs.watch のあるファイル ${result.watchedFiles.length} 件${result.problems.length || fails.length ? ' — 不合格' : ''}`);
  }
  process.exitCode = result.problems.length || selftest().length ? 1 : 0;
}
