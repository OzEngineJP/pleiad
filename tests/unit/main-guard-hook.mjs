// 手元の main を動かさせない Git フック（.githooks/reference-transaction）: 一時の git リポジトリ（origin は bare）で、
//   - 断る: origin に無いコミットへ main を動かす commit・merge（--no-ff と早送り）・reset
//   - 通す: origin/main への pull --ff-only・reset、PLEIAD_MAIN_UPDATE=1、ほかのブランチ・worktree・タグ・push、origin の無いリポジトリ、main の削除
//   - 断るときの文は、何が起きたかと代わりの手順（worktree から push → main で pull --ff-only）を出す
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../lib/server.mjs';

export const name = 'main-guard-hook';
export const title = 'main を動かさせないフック: origin に無いコミットへの commit・merge・reset は断り、追いつき・環境変数・ほかのブランチは通す';

export default async function (t) {
  const hookSrc = path.join(ROOT, '.githooks', 'reference-transaction');
  const prePushSrc = path.join(ROOT, '.githooks', 'pre-push');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-main-guard-'));
  try {
    const globalConfig = path.join(tmp, 'global-config');
    fs.writeFileSync(globalConfig, '');
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig };
    for (const k of Object.keys(env)) if (/^(GIT_(DIR|WORK_TREE|INDEX_FILE)|PLEIAD_MAIN_UPDATE)$/.test(k)) delete env[k];
    const sh = (args, cwd, extra = {}) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...env, ...extra }, windowsHide: true }); return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, stdout: String(r.stdout ?? '').trim() }; };
    const git = (cwd, ...args) => { const r = sh(args, cwd); if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.out}`); return r.stdout; };
    const setup = (dir) => {
      for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) git(dir, 'config', k, v);
    };
    const installHook = (dir) => {
      const hooks = path.join(dir, '.githooks');
      fs.mkdirSync(hooks, { recursive: true });
      // 本物と同じ LF のまま写す（CRLF だと sh が読めない）
      fs.writeFileSync(path.join(hooks, 'reference-transaction'), fs.readFileSync(hookSrc, 'utf8').replace(/\r\n/g, '\n'), { mode: 0o755 });
      fs.writeFileSync(path.join(hooks, 'pre-push'), fs.readFileSync(prePushSrc, 'utf8').replace(/\r\n/g, '\n'), { mode: 0o755 });
      git(dir, 'config', 'core.hooksPath', '.githooks');
    };
    const commit = (dir, file, text, extra = {}) => {
      fs.writeFileSync(path.join(dir, file), text);
      git(dir, 'add', '--', file);
      return sh(['commit', '-q', '-m', `${file}: ${text.trim()}`], dir, extra);
    };
    const head = (dir, ref = 'HEAD') => git(dir, 'rev-parse', ref);

    t.ok('フックは LF の POSIX sh で、実行できる印が付いている', (() => {
      const checks = [['reference-transaction', hookSrc], ['pre-push', prePushSrc]];
      return checks.every(([name, file]) => {
        const text = fs.readFileSync(file, 'utf8');
        const mode = git(ROOT, 'ls-files', '-s', `.githooks/${name}`).split(/\s+/)[0];
        return text.startsWith('#!/bin/sh\n') && !text.includes('\r') && mode === '100755';
      });
    })());

    // ---- origin のあるリポジトリ ----
    const origin = path.join(tmp, 'origin.git');
    const work = path.join(tmp, 'work');
    const other = path.join(tmp, 'other');
    fs.mkdirSync(origin);
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    fs.mkdirSync(work);
    git(work, 'init', '-q', '-b', 'main');
    setup(work);
    commit(work, 'a.txt', 'a\n');          // フックを入れる前の最初のコミット
    git(work, 'remote', 'add', 'origin', origin);
    git(work, 'push', '-q', '-u', 'origin', 'main');
    installHook(work);
    const base = head(work);

    // 断る
    {
      const r = commit(work, 'b.txt', 'b\n');
      t.ok('main への commit は断る（終了コード ≠ 0・main は動かない）', r.code !== 0 && head(work) === base, r.out);
      t.ok('断る文は、何が起きたかと代わりの手順（worktree のブランチを push して PR → main で pull --ff-only・release-bump・PLEIAD_MAIN_UPDATE）を出す', r.out.includes('main の更新を断りました') && r.out.includes('git push origin <branch>') && r.out.includes('PR') && r.out.includes('git pull --ff-only') && r.out.includes('release-bump.mjs') && r.out.includes('PLEIAD_MAIN_UPDATE=1'), r.out);
      git(work, 'reset', '-q', '--hard', 'HEAD');   // 断られた commit の index を戻す
    }
    git(work, 'checkout', '-q', '-b', 'topic');
    const topic1 = (commit(work, 'c.txt', 'c\n'), head(work));
    const topic2 = (commit(work, 'd.txt', 'd\n'), head(work));
    t.ok('ほかのブランチへの commit は通る', topic1 !== base && topic2 !== topic1 && git(work, 'rev-parse', 'refs/heads/topic') === topic2);
    git(work, 'checkout', '-q', 'main');
    {
      const ff = sh(['merge', '--ff-only', 'topic'], work);
      t.ok('origin に無いコミットへの早送り merge は断る', ff.code !== 0 && head(work) === base && ff.out.includes('main の更新を断りました'), ff.out);
      const noff = sh(['merge', '--no-ff', '-m', 'merge topic', 'topic'], work);
      t.ok('--no-ff の merge は断る', noff.code !== 0 && head(work) === base, noff.out);
      sh(['merge', '--abort'], work);   // 断られても MERGE_HEAD が残ることがある。無ければ失敗してよい
    }
    sh(['reset', '-q', '--hard', 'HEAD'], work);   // これも main の更新ではない（HEAD への reset は new = 今の main）
    {
      const rs = sh(['reset', '--hard', 'topic'], work);
      t.ok('origin に無いコミットへの reset --hard は断る', rs.code !== 0 && head(work) === base, rs.out);
      const ur = sh(['update-ref', 'refs/heads/main', topic2], work);
      t.ok('update-ref で main を未 push のコミットへ動かすのも断る', ur.code !== 0 && git(work, 'rev-parse', 'refs/heads/main') === base, ur.out);
      git(work, 'checkout', '-q', 'topic');   // main の外から（別の worktree でも同じ）
      const rb = sh(['branch', '-f', 'main', 'topic'], work);
      t.ok('main の外から branch -f main <未 push のコミット> を打っても断る', rb.code !== 0 && git(work, 'rev-parse', 'refs/heads/main') === base, rb.out);
      git(work, 'checkout', '-q', 'main');
    }
    sh(['reset', '-q', '--hard', 'HEAD'], work);

    // 通す: 環境変数
    {
      const r = commit(work, 'e.txt', 'e\n', { PLEIAD_MAIN_UPDATE: '1' });
      t.ok('PLEIAD_MAIN_UPDATE=1 を付ければ main への commit は通る', r.code === 0 && head(work) !== base, r.out);
      const ff = sh(['merge', '--no-ff', '-m', 'merge topic', 'topic'], work, { PLEIAD_MAIN_UPDATE: '1' });
      t.ok('PLEIAD_MAIN_UPDATE=1 を付ければ merge も通る', ff.code === 0, ff.out);
    }
    // 通す: origin/main への reset（未 push の main を捨てて GitHub に合わせる）
    {
      const rs = sh(['reset', '--hard', 'origin/main'], work);
      t.ok('origin/main への reset --hard は通る', rs.code === 0 && head(work) === base, rs.out);
    }

    // 通す: worktree のブランチ・タグ・push・pull --ff-only
    {
      const wt = path.join(tmp, 'wt');
      git(work, 'worktree', 'add', '-q', '-b', 'feature', wt, 'main');
      installHook(wt);
      const r = commit(wt, 'f.txt', 'f\n');
      const featureTip = head(wt);
      t.ok('worktree のブランチへの commit は通る（フックは worktree でも効く）', r.code === 0 && featureTip !== base, r.out);
      const wtMain = commit(wt, 'g.txt', 'g\n');   // wt は feature ブランチ。main ではないので通る
      t.ok('worktree でさらに commit しても通る', wtMain.code === 0);
      const tag = sh(['tag', 'v0.0.1', 'feature'], work);
      t.ok('タグを作るのは通る', tag.code === 0, tag.out);
      const blockedPush = sh(['push', 'origin', 'HEAD:main'], wt, { PLEIAD_MAIN_UPDATE: '0' });
      t.ok('worktree のブランチから origin の main への直接 push は断る（origin/main は動かない）', blockedPush.code !== 0 && git(work, 'rev-parse', 'refs/remotes/origin/main') === base, blockedPush.out);
      t.ok('pre-push の断る文は、PR を出して merge queue に入れる手順と、版上げだけの例外を説明する', blockedPush.out.includes('main への直接の push を断りました') && blockedPush.out.includes('PR') && blockedPush.out.includes('merge queue') && blockedPush.out.includes('git push origin <branch>') && blockedPush.out.includes('release-bump.mjs') && blockedPush.out.includes('PLEIAD_MAIN_UPDATE=1'), blockedPush.out);
      const push = sh(['push', 'origin', 'HEAD:main'], wt, { PLEIAD_MAIN_UPDATE: '1' });
      t.ok('PLEIAD_MAIN_UPDATE=1 を付けた release-bump 相当の push は通る（origin/main の追跡が進む）', push.code === 0 && git(work, 'rev-parse', 'refs/remotes/origin/main') === head(wt), push.out);
      const pull = sh(['pull', '--ff-only', '-q'], work);
      t.ok('そのあとの main の pull --ff-only は通り、main が origin/main に追いつく', pull.code === 0 && head(work) === head(wt), pull.out);
      const topicPush = sh(['push', 'origin', 'feature'], wt);
      t.ok('main 以外のブランチの push は pre-push が止めない', topicPush.code === 0, topicPush.out);
      sh(['worktree', 'remove', '--force', wt], work);
      git(work, 'branch', '-D', 'feature');
    }
    // 通す: 別の clone が origin を進める → pull --ff-only
    {
      git(tmp, 'clone', '-q', origin, other);
      setup(other);
      commit(other, 'h.txt', 'h\n');
      git(other, 'push', '-q', 'origin', 'main');
      const pull = sh(['pull', '--ff-only', '-q'], work);
      t.ok('origin が進んでいれば pull --ff-only は通る', pull.code === 0 && head(work) === head(other), pull.out);
    }
    // 通す: main の削除（new が全部 0）
    {
      git(work, 'checkout', '-q', 'topic');
      const del = sh(['branch', '-D', 'main'], work);
      t.ok('main の削除は見ない', del.code === 0, del.out);
    }

    // ---- origin の無いリポジトリ ----
    {
      const solo = path.join(tmp, 'solo');
      fs.mkdirSync(solo);
      git(solo, 'init', '-q', '-b', 'main');
      setup(solo);
      installHook(solo);
      const first = commit(solo, 'a.txt', 'a\n');
      const second = commit(solo, 'b.txt', 'b\n');
      t.ok('origin/main が無いリポジトリでは main への commit を断らない', first.code === 0 && second.code === 0, first.out + second.out);
    }
    // ---- origin は在るが origin/main が無い（clone の直後の空の origin など）----
    {
      const bare2 = path.join(tmp, 'origin2.git');
      fs.mkdirSync(bare2);
      git(bare2, 'init', '-q', '--bare', '-b', 'main');
      const fresh = path.join(tmp, 'fresh');
      git(tmp, 'clone', '-q', bare2, fresh);
      setup(fresh);
      installHook(fresh);
      const r = commit(fresh, 'a.txt', 'a\n');
      t.ok('origin に main がまだ無い（空の origin）なら、最初の commit を断らない', r.code === 0, r.out);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
