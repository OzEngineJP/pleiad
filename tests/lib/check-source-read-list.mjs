// PR の分岐点から例外を減らすことと、理由の修正だけを許す。
import './source-read-guard.cjs';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { unguardedEntries } from './source-read-entries.mjs';

const missing = unguardedEntries(process.cwd());
if (missing.length) throw new Error('試験の入口に source-read-guard.cjs の読み込みがありません\n' + missing.join('\n'));

const file = 'tests/lib/source-read-allow.json';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const base = git('merge-base', process.argv[2], process.argv[3] ?? 'HEAD');
const current = JSON.parse(readFileSync(file, 'utf8'));
const key = ([caller, target]) => JSON.stringify([caller, target]);
const keys = new Set(current.map(key));
if (keys.size !== current.length || current.some(row => row.length !== 3 || row.some(s => !s.trim()))) {
  throw new Error('例外は重複なく、試験ファイル・対象・理由を指定してください');
}
// 一覧を導入する PR には比較元がない。
if (git('ls-tree', '--name-only', base, '--', file)) {
  const previous = new Set(JSON.parse(git('show', base + ':' + file)).map(key));
  for (const entry of keys) {
    if (!previous.has(entry)) throw new Error('製品コードの読み取り例外は増やせません ' + entry);
  }
}
