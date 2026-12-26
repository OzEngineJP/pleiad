// git を起こさない repoInfo（core/git-root.mjs の readRepoInfo）が、本物の git の答え（core/git-info.mjs の repoInfo）と一致すること。
// 秘密情報と変数を渡す場所の判定が使う。一時リポジトリ（普通・worktree・サブモジュール・bare・別置きの git・git 管理外）で突き合わせる。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as git from '../../core/git-info.mjs';
import { readRepoInfo } from '../../core/git-root.mjs';
import { mainFolderOf } from '../../core/repo-root-memo.mjs';

export const name = 'repo-info-files';
export const title = 'git を起こさない repoInfo: .git を読んだ答えが、本物の git の答えと一致する（worktree・サブモジュール・bare・git 管理外）';

const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args],
  { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
const norm = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
const view = (info) => (info ? { root: norm(info.root), gitDir: norm(info.gitDir), commonDir: norm(info.commonDir), linked: info.linked, main: norm(mainFolderOf(info)) } : null);

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-repo-info-')));
  const at = (...parts) => path.join(scratch, ...parts);
  const mkdir = async (...parts) => { await fs.mkdir(at(...parts), { recursive: true }); return at(...parts); };
  try {
    const repo = await mkdir('repo');
    sh(repo, 'init', '-q');
    await mkdir('repo', 'sub', 'deep');
    sh(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    sh(repo, 'worktree', 'add', '-q', '-b', 'side', at('repo.pleiad', 'side'));
    await mkdir('repo.pleiad', 'side', 'sub');

    const lib = await mkdir('lib');
    sh(lib, 'init', '-q');
    sh(lib, 'commit', '-q', '--allow-empty', '-m', 'lib');
    sh(repo, 'submodule', 'add', '-q', lib, 'vendor/lib');
    await mkdir('repo', 'vendor', 'lib', 'inner');

    sh(scratch, 'init', '-q', '--bare', 'store.git');
    sh(scratch, 'clone', '-q', '--bare', repo, at('layout', '.bare'));
    await fs.writeFile(at('layout', '.git'), 'gitdir: ./.bare\n');
    sh(at('layout', '.bare'), 'worktree', 'add', '-q', '-b', 'work', at('layout', 'work'));

    sh(scratch, 'init', '-q', `--separate-git-dir=${at('elsewhere.git')}`, at('separate'));
    await mkdir('plain', 'deep');
    await mkdir('empty-dot-git', '.git');
    await mkdir('repo', 'holder', '.git');
    await mkdir('broken');
    await fs.writeFile(at('broken', '.git'), 'gitdir: ./nowhere\n');
    await fs.symlink(at('repo', 'sub'), at('link'), process.platform === 'win32' ? 'junction' : 'dir');

    const cases = [
      ['普通のリポジトリ', repo],
      ['サブフォルダー', at('repo', 'sub', 'deep')],
      ['worktree', at('repo.pleiad', 'side')],
      ['worktree のサブフォルダー', at('repo.pleiad', 'side', 'sub')],
      ['サブモジュール', at('repo', 'vendor', 'lib')],
      ['サブモジュールのサブフォルダー', at('repo', 'vendor', 'lib', 'inner')],
      ['bare', at('store.git')],
      ['bare の中', at('store.git', 'refs')],
      ['.git フォルダーの中', at('repo', '.git', 'refs')],
      ['.bare の置き方の根', at('layout')],
      ['.bare の置き方の worktree', at('layout', 'work')],
      ['別置きの git（--separate-git-dir）', at('separate')],
      ['git 管理外', at('plain', 'deep')],
      ['中身の無い .git', at('empty-dot-git')],
      ['リポジトリの中の、中身の無い .git', at('repo', 'holder')],
      ['指し先の無い gitdir:', at('broken')],
      ['リンク（junction）から入る', at('link')],
      ['無いフォルダー', at('no-such-folder')],
    ];
    const results = [];
    for (const [label, cwd] of cases) results.push({ label, cwd, real: view(await git.repoInfo(cwd)) });
    const spawned = git.gitSpawnCount();
    for (const row of results) row.read = view(await readRepoInfo(row.cwd));
    for (const { label, real, read } of results) {
      t.ok(`本物の git と一致: ${label}`, JSON.stringify(real) === JSON.stringify(read));
    }
    t.ok('readRepoInfo は git を起こさない', git.gitSpawnCount() === spawned, `spawned=${git.gitSpawnCount() - spawned}`);
    const found = Object.fromEntries(results.map((r) => [r.label, r.read?.main ?? null]));
    const child = await mkdir('repo', 'invalid-head');
    await fs.writeFile(path.join(child, 'HEAD'), 'invalid');
    const io = { ...fs, async readFile(file, encoding) {
      if (file === path.join(child, 'commondir')) throw Object.assign(new Error(), { code: 'EIO' });
      return fs.readFile(file, encoding);
    } };
    t.ok('HEAD が不正なら commondir の読み取りに失敗しても親を探す',
      view(await readRepoInfo(child, { io }))?.main === found['普通のリポジトリ']);
    t.ok('突き合わせが空振りしていない（worktree は元のリポジトリ・git 管理外と bare は null）',
      found['worktree'] === found['普通のリポジトリ'] && Boolean(found['普通のリポジトリ']) && found['git 管理外'] === null && found['bare'] === null);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
