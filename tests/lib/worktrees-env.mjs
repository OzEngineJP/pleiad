// worktrees 系の suite（tests/unit/worktrees.mjs・worktrees-remove.mjs）の共通の準備:
// 一時の置き場・一時リポジトリ・ユーザーの使用状況の入れ物（state）・createWorktrees の作り方（待ちなし・リトライ 1 ms）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as git from '../../core/git-info.mjs';
import { createWorktrees } from '../../core/worktrees.mjs';

export const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });
export const exists = (p) => fs.stat(p).then(() => true, () => false);
export const slash = (p) => p.replaceAll('\\', '/');

/**
 * git の読み（status など）の上限。本体は 4 秒で、止まった status は「未追跡の数を数えずに」読み直して degraded（分からない = 残す）にする。
 * この suite は本物の時間切れを確かめない。PC が混んで 1 本の起動に数秒かかっても、確かめたい分類（取り込み済み・未取り込み）が
 * 「分からない」に変わって判定が崩れないよう、本体より十分長くする（tests/unit/worktree-sweep-lean.mjs と同じ手当て）。終わったら本体の値に戻す
 */
const LOAD_PROOF_READ_TIMEOUT_MS = 30_000;

/**
 * 一時の置き場（scratch）に、main に 1 コミットのリポジトリ（repo）と、台帳の置き場（dataDir）を作って body に渡す。終わったら置き場ごと消す。
 * make(extra) は createWorktrees を作る（users・release・unhold は state で操作する）。
 */
export async function withWorktreesEnv(body) {
  const scratch = slash(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-wt-')));
  git.setReadTimeout(LOAD_PROOF_READ_TIMEOUT_MS);
  try {
    const repo = `${scratch}/repo`;
    const makeRepo = async (dir, { ignore = true } = {}) => {
      await fs.mkdir(dir, { recursive: true });
      sh(dir, 'init', '-q', '-b', 'main');
      await fs.mkdir(`${dir}/core`);
      await fs.writeFile(`${dir}/core/a.mjs`, 'one\ntwo\n');
      if (ignore) await fs.writeFile(`${dir}/.gitignore`, 'node_modules\n');
      sh(dir, 'add', '-A');
      sh(dir, 'commit', '-q', '-m', 'init');
    };
    await makeRepo(repo);
    const realRepo = slash(await fs.realpath(repo));
    const dataDir = `${scratch}/data`;
    const ledgerPath = `${dataDir}/worktrees.json`;
    const state = { busy: [], attached: [], released: [], fail: null, unhold: [], unholdError: null };
    const make = (extra = {}) => createWorktrees({ dataDir, retryMs: [1, 1], sleep: async () => {},
      users: async () => { if (state.fail) throw new Error('boom'); return { busy: state.busy, attached: state.attached }; },
      release: async (entry, ids) => { state.released.push([entry.id, ids]); },
      unhold: async (entry) => { state.unhold.push(entry.id); if (state.unholdError) throw state.unholdError; }, ...extra });
    await body({ scratch, repo, realRepo, makeRepo, dataDir, ledgerPath, state, make });
  } finally {
    git.setReadTimeout(null);
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
