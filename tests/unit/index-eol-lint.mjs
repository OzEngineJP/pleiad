import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { badIndexEol, selftest } from '../../scripts/lint-index-eol.mjs';

export const name = 'index-eol-lint';
export const title = 'index が CRLF・混在のファイルを、使い捨ての Git で拾う（LF・バイナリ・未ステージの CRLF・取り出し時だけの CRLF は拾わない）';

const script = fileURLToPath(new URL('../../scripts/lint-index-eol.mjs', import.meta.url));

export default async (t) => {
  const fails = selftest();
  t.ok('検査が違反の見本を拾い、正しい書き方を拾わない', fails.length === 0, fails.join(' / '));

  // 親の git の環境（hook の GIT_INDEX_FILE など）と利用者の設定を持ち込まない。
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const base = mkdtempSync(path.join(os.tmpdir(), 'index-eol-'));
  const dir = path.join(base, 'repo');
  mkdirSync(dir);
  writeFileSync(path.join(base, 'empty.gitconfig'), ''); // Windows では os.devNull（\\.\nul）を git が開けない
  env.GIT_CONFIG_GLOBAL = path.join(base, 'empty.gitconfig');
  env.GIT_CONFIG_NOSYSTEM = '1';
  try {
    const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args], { cwd: dir, env, encoding: 'utf8', stdio: 'pipe' });
    const put = (rel, data) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), data); };
    git('init', '-q');
    put('.gitattributes', '*.cmd text eol=crlf\n');
    put('lf.txt', 'a\nb\n');
    put('crlf.txt', 'a\r\nb\r\n');
    put('mixed.txt', 'a\r\nb\n');
    put('sp ace/a b.txt', 'a\r\nb\r\n');
    put('bin.dat', Buffer.from([0, 13, 10, 1, 13, 10]));
    put('empty.txt', '');
    put('tool.cmd', 'a\r\nb\r\n'); // eol=crlf の属性があるものは、index には LF で入る（取り出し時だけ CRLF）
    put('unstaged.txt', 'a\nb\n');
    git('add', '-A');
    put('unstaged.txt', 'a\r\nb\r\n'); // 作業ツリーだけ CRLF（ステージしていない）
    const eol = git('ls-files', '--eol', '-z');
    t.ok('index が crlf・mixed のファイルだけを拾う（空白入りのパスも）',
      badIndexEol(eol).map(b => `${b.path}=${b.eol}`).sort().join(',') === 'crlf.txt=crlf,mixed.txt=mixed,sp ace/a b.txt=crlf', eol.replace(/\0/g, '|'));

    const run = () => spawnSync(process.execPath, [script], { cwd: dir, env, encoding: 'utf8' });
    const bad = run();
    const listed = bad.stderr.split('\n').filter(l => /: i\//.test(l)).sort().join('|');
    t.ok('違反があれば終了コード 1 で、対象のパス（だけ）と直し方を出す',
      bad.status === 1 && listed === 'crlf.txt: i/crlf|mixed.txt: i/mixed|sp ace/a b.txt: i/crlf' && /LF に直して git add/.test(bad.stderr),
      bad.stderr);

    const fixed = ['crlf.txt', 'mixed.txt', 'sp ace/a b.txt'];
    for (const p of fixed) put(p, 'a\nb\n');
    git('add', '--', ...fixed); // 未ステージの unstaged.txt（作業ツリーだけ CRLF）は積まない
    const ok = run();
    t.ok('LF に直して ステージし直すと 0 件で通る', ok.status === 0 && /ok\./.test(ok.stdout), ok.stderr);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
};
