// 秘密情報と変数を渡す場所の判定（core/secrets.mjs の placesOf）が使う、cwd の git の本体のフォルダーの覚え（core/repo-root-memo.mjs）。
// 以前はターン・シェルのコマンドのたびに `git rev-parse`（repoInfo）を起こしていた（Windows は子プロセスの起動が主スレッドを止める）。
// 覚えた間は lookup を呼ばず、期限・リポジトリの消失・git が使えなかった null は覚えた値を捨てる。答えは覚えない場合と同じ。
// 部品は偽の lookup・時計・存在確認で、答えの同じさと回数は一時リポジトリ（本物の git・worktree）と createSecrets で確かめる。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as git from '../../core/git-info.mjs';
import { createRepoRootMemo, mainFolderOf } from '../../core/repo-root-memo.mjs';
import { createSecrets } from '../../core/secrets.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';

export const name = 'repo-root-memo';
export const title = 'git の本体のフォルダーの覚え: 覚えた間は git を起こさない・期限と消失で捨てる・答えは覚えない場合と同じ（一時リポジトリ・createSecrets）';

const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });
const same = (a, b) => (a == null ? b == null : b != null && String(a).replaceAll('\\', '/').toLowerCase() === String(b).replaceAll('\\', '/').toLowerCase());

async function partCases(t) {
  let clock = 10_000;
  let calls = 0;
  const found = (root) => ({ root, gitDir: `${root}/.git`, commonDir: `${root}/.git`, linked: false });
  let answer = found('/r/a');
  let present = true;
  const make = (extra = {}) => createRepoRootMemo({
    lookup: async () => { calls++; return answer; }, exists: async () => present, now: () => clock, foundMs: 60_000, missMs: 5_000, maxEntries: 2, ...extra });

  let memo = make();
  await memo.get('/work/a');
  await memo.get('/work/a');
  t.ok('部品: 見つかった答えは期限の間、lookup を呼ばず使い回す', calls === 1, `calls=${calls}`);
  clock += 59_000;
  await memo.get('/work/a');
  t.ok('部品: 期限の手前までは使い回す', calls === 1, `calls=${calls}`);
  clock += 2_000;
  await memo.get('/work/a');
  t.ok('部品: 期限（foundMs）が過ぎたら引き直す', calls === 2, `calls=${calls}`);

  present = false;
  await memo.get('/work/a');
  t.ok('部品: ルートか git のフォルダーが無くなったら、期限の内でも引き直す', calls === 3, `calls=${calls}`);
  present = true;

  calls = 0; memo = make(); answer = null;
  t.ok('部品: 見つからない（null）も覚える', (await memo.get('/work/none')) === null && (await memo.get('/work/none')) === null && calls === 1, `calls=${calls}`);
  answer = found('/r/b'); clock += 4_000;
  t.ok('部品: 見つからなかった答えは missMs の間は使い回す', (await memo.get('/work/none')) === null && calls === 1, `calls=${calls}`);
  clock += 2_000;
  const after = await memo.get('/work/none');
  t.ok('部品: missMs が過ぎたら引き直し、後から git init された場所を拾う', calls === 2 && after?.root === '/r/b', `calls=${calls} ${JSON.stringify(after)}`);

  calls = 0; memo = make(); answer = found('/r/a');
  let boom = true;
  const flaky = createRepoRootMemo({ lookup: async () => { calls++; if (boom) throw new Error('lookup failed'); return answer; }, exists: async () => true, now: () => clock });
  const err = await flaky.get('/work/f').then(() => null, (e) => e);
  boom = false;
  const ok = await flaky.get('/work/f');
  t.ok('部品: lookup が投げたら、そのまま投げ、覚えずに次で引き直す', err?.message === 'lookup failed' && ok?.root === '/r/a' && calls === 2, `calls=${calls}`);

  calls = 0; memo = make({ lookup: async () => { calls++; await new Promise(r => setTimeout(r, 20)); return answer; } });
  const rows = await Promise.all([1, 2, 3, 4, 5].map(() => memo.get('/work/c')));
  t.ok('部品: 同じ場所への同時の呼び出しは lookup を 1 回だけ分け合う', calls === 1 && rows.every(r => r?.root === '/r/a'), `calls=${calls}`);

  calls = 0; memo = make();
  await memo.get('C:\\work\\Proj'); await memo.get('C:/work/Proj/'); await memo.get('C:\\work\\Proj\\');
  t.ok('部品: 区切りの書き方・末尾の区切りの違いは同じ場所', calls === 1, `calls=${calls}`);

  calls = 0; memo = make();
  await memo.get('/w/1'); await memo.get('/w/2'); await memo.get('/w/3');   // maxEntries 2 → /w/1 を捨てる
  const n3 = calls;
  await memo.get('/w/3'); await memo.get('/w/2');
  const keptCalls = calls;
  await memo.get('/w/1');
  t.ok('部品: 覚える場所の数の上限（古い順に捨てる）', n3 === 3 && keptCalls === 3 && calls === 4, `n3=${n3} kept=${keptCalls} calls=${calls}`);

  memo.clear();
  const c0 = calls;
  await memo.get('/w/3');
  t.ok('部品: clear で全部捨てる', calls === c0 + 1);

  t.ok('mainFolderOf: 無ければ null・worktree は共有の本体のフォルダー・通常のリポジトリはルート',
    mainFolderOf(null) === null
    && mainFolderOf({ root: '/r/wt', gitDir: '/r/.git/worktrees/wt', commonDir: '/r/.git', linked: true }) === '/r'
    && mainFolderOf({ root: '/r', gitDir: '/r/.git', commonDir: '/r/.git', linked: false }) === '/r'
    && mainFolderOf({ root: '/r', gitDir: '/r/x.git', commonDir: '/r/x.git', linked: false }) === '/r');
}

export default async function (t) {
  await partCases(t);

  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-repo-root-memo-')));
  try {
    const repo = path.join(scratch, 'repo');
    const wt = path.join(scratch, 'repo.pleiad', 'feature');
    const plain = path.join(scratch, 'plain', 'deep');
    await fs.mkdir(path.join(repo, 'sub'), { recursive: true });
    await fs.mkdir(plain, { recursive: true });
    sh(repo, 'init', '-q');
    sh(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    await fs.mkdir(path.dirname(wt), { recursive: true });
    sh(repo, 'worktree', 'add', '-q', '-b', 'pleiad/ply-test', wt);
    await fs.mkdir(path.join(wt, 'sub'), { recursive: true });
    const repoReal = realpathSync(repo);

    // ---- 答えは覚えない場合（repoInfo をそのまま使う従来の経路）と同じ
    let lookups = 0;
    const memo = createRepoRootMemo({ lookup: (cwd) => { lookups++; return git.repoInfo(cwd); } });
    const cwds = [repo, path.join(repo, 'sub'), wt, path.join(wt, 'sub'), plain];
    const direct = await Promise.all(cwds.map(async (c) => mainFolderOf(await git.repoInfo(c))));
    const memoed = await Promise.all(cwds.map((c) => memo.root(c)));
    t.ok('本物の git: 通常のリポジトリ・サブフォルダー・worktree・git 管理外で、答えは覚えない場合と同じ',
      cwds.every((_, i) => same(direct[i], memoed[i])), JSON.stringify({ direct, memoed }));
    t.ok('本物の git: worktree（とそのサブフォルダー）は元のリポジトリのフォルダー・git 管理外は null',
      same(memoed[2], repoReal) && same(memoed[3], repoReal) && same(memoed[0], repoReal) && same(memoed[1], repoReal) && memoed[4] === null, JSON.stringify(memoed));
    const first = lookups;
    for (let i = 0; i < 5; i++) await Promise.all(cwds.map((c) => memo.root(c)));
    t.ok('本物の git: 2 回目以降は git を起こさない（場所ごとに 1 回）', first === cwds.length && lookups === cwds.length, `first=${first} lookups=${lookups}`);

    // ---- createSecrets の中で: 10 回の envFor が git を 1 回にする。渡る値は同じ
    const values = createSecretStore({ file: path.join(scratch, 'data', 'secret-values.json'), cipher: plainCipher });
    let memoLookups = 0, rawLookups = 0;
    const memo2 = createRepoRootMemo({ lookup: (cwd) => { memoLookups++; return git.repoInfo(cwd); } });
    const withMemo = createSecrets({ dataDir: path.join(scratch, 'data'), values, repoRoot: (cwd) => memo2.root(cwd) });
    await withMemo.init();
    await withMemo.create({ kind: 'var', label: 'REPO_VAR', value: 'from-repo', env: { name: 'REPO_VAR', scope: { folders: [repo] } } });
    const raw = createSecrets({ dataDir: path.join(scratch, 'data'), values, repoRoot: async (cwd) => { rawLookups++; return mainFolderOf(await git.repoInfo(cwd)); } });
    await raw.init();
    let last, lastRaw;
    for (let i = 0; i < 10; i++) { last = await withMemo.envFor(wt); lastRaw = await raw.envFor(wt); }
    t.ok('createSecrets: worktree の会話に元のリポジトリの使い道が渡る（覚えた経路でも同じ）', last.vars.REPO_VAR === 'from-repo' && lastRaw.vars.REPO_VAR === 'from-repo', JSON.stringify({ last: Object.keys(last.vars), raw: Object.keys(lastRaw.vars) }));
    t.ok('createSecrets: 10 回の envFor で git は 1 回（従来は 10 回）', memoLookups === 1 && rawLookups === 10, `memo=${memoLookups} raw=${rawLookups}`);

    // ---- リポジトリが消えたら期限の内でも引き直す（古い答えを返し続けない）
    const before = lookups;
    await fs.rename(path.join(repo, '.git'), path.join(repo, '.git-away'));
    const gone = await memo.root(repo);
    t.ok('本物の git: .git が無くなったら引き直す', lookups === before + 1 && !same(gone, repoReal), `lookups=${lookups - before} gone=${gone}`);
    await fs.rename(path.join(repo, '.git-away'), path.join(repo, '.git'));
  } finally {
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
