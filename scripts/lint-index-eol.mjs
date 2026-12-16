#!/usr/bin/env node
// index（コミットされる中身）の改行の lint。
//   node scripts/lint-index-eol.mjs
// git ls-files --eol -z の先頭の列（i/）が crlf か mixed のファイルを落とす。ファイル全行が CRLF でコミットされると差分が全行になり、レビューできない。
// 見るのは index だけ。作業ツリー（w/）と .gitattributes（attr/）は見ない（bin/pleiad.cmd のように、取り出すときだけ CRLF にするものは許す）。
// 常に 0 件で通す。
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BAD = new Set(['crlf', 'mixed']);

// git ls-files --eol -z の出力（"i/lf    w/crlf  attr/text\t<path>\0" の並び）から、index が crlf・mixed のものを返す。
export function badIndexEol(output) {
  const bad = [];
  for (const entry of output.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const eol = /^i\/(\S+)/.exec(entry.slice(0, tab))?.[1];
    if (BAD.has(eol)) bad.push({ path: entry.slice(tab + 1), eol });
  }
  return bad;
}

export function describe(bad) {
  return [
    ...bad.map(b => `${b.path}: i/${b.eol}`),
    `index の改行が CRLF のファイルが ${bad.length} 件。LF に直して git add し直す（エディターの改行を LF にして保存する。作業ツリーが CRLF でも、index が LF ならよい）。`,
  ].join('\n');
}

export function selftest() {
  const fails = [];
  const line = (info, p) => `${info}\t${p}\0`;
  const out = [
    line('i/lf    w/crlf  attr/text eol=crlf', 'bin/pleiad.cmd'),
    line('i/crlf  w/crlf  attr/', 'a.md'),
    line('i/mixed w/lf    attr/', 'dir with space/b c.txt'),
    line('i/-text w/-text attr/', 'bin.png'),
    line('i/none  w/none  attr/', 'empty'),
    line('i/lf    w/lf    attr/', 'ok.txt'),
    line('i/lf    w/crlf  attr/', 'w-only.txt'),
  ].join('');
  const got = badIndexEol(out).map(b => `${b.path}=${b.eol}`).join(',');
  if (got !== 'a.md=crlf,dir with space/b c.txt=mixed') fails.push(`拾う対象が違う: ${got}`);
  if (badIndexEol('').length) fails.push('空の出力を拾う');
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = execFileSync('git', ['ls-files', '--eol', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const bad = badIndexEol(out);
  if (bad.length) {
    console.error(describe(bad));
    process.exitCode = 1;
  } else console.log('Index line endings: ok.');
}
