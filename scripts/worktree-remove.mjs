// 手動で作った worktree 専用。Pleiad が作ったものは「台帳の外」も含め、元の作業場所の Git パネルで「片付ける」（worktrees.discard）を使う。未取り込みのコミットがある作業場所とブランチは残す。
//
//   node scripts/worktree-remove.mjs <worktree のパス> [--force]
//
// 素の `git worktree remove` は、中にジャンクション（Windows）・シンボリックリンクが残っていると、Windows の Git ではリンク先の中身まで消す
// （本体の node_modules が空になった事故）。そこで、中のリンクを全部外し（core/worktrees.mjs の unlinkAll）、
// 外した後にもう一度探して 1 本でも残っていれば、消さずにエラーで終える。残っていなければ git worktree remove を呼ぶ（--force はそのまま渡す）。
// 消すのは、リンクされた worktree（.git がファイル）だけ。本体のリポジトリやただのフォルダーには何もしない。
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findLinks, unlinkAll } from '../core/worktrees.mjs';

const GIT_TIMEOUT_MS = 120_000;

const git = (cwd, args) => new Promise((resolve) => {
  execFile('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS }, (error, stdout, stderr) => {
    resolve({ ok: !error, stdout: String(stdout ?? ''), error: error ? (String(stderr ?? '').trim() || error.message) : null });
  });
});

/** 本体のリポジトリの作業ディレクトリ（git worktree remove を打つ場所）。worktree の .git ファイルの gitdir から辿る */
async function mainRepoOf(dir) {
  const common = await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common.ok) return null;
  const gitDir = common.stdout.trim();
  return path.basename(gitDir) === '.git' ? path.dirname(gitDir) : gitDir;
}

/**
 * @returns {Promise<{ ok: boolean, error?: string, unlinked: string[] }>}
 * 差し込み（試験用）: find・unlink・remove
 */
export async function removeWorktreeSafely(dir, { force = false, find = findLinks, unlink = unlinkAll, remove } = {}) {
  const target = path.resolve(dir);
  const unlinked = [];
  const fail = (error) => ({ ok: false, error, unlinked });
  const dotGit = await fs.lstat(path.join(target, '.git')).catch(() => null);
  if (!dotGit?.isFile()) return fail(`not a linked worktree (.git is not a file): ${target}`);
  const root = await mainRepoOf(target);
  if (!root) return fail(`cannot find the main repository of: ${target}`);

  const freed = await unlink(target);
  if (!freed.ok) return fail(`cannot remove links, not removing the worktree: ${freed.error}`);
  unlinked.push(...freed.removed);
  const again = await find(target);
  if (!again.ok) return fail(`cannot verify that no links remain, not removing the worktree: ${again.error}`);
  if (again.links.length) return fail(`links remain, not removing the worktree: ${again.links.join(', ')}`);

  const run = remove ?? ((r, d, f) => git(r, ['worktree', 'remove', ...(f ? ['--force'] : []), d]));
  const removed = await run(root, target, force);
  if (!removed.ok) return fail(`git worktree remove failed: ${removed.error}`);
  return { ok: true, unlinked };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const dirs = args.filter((a) => !a.startsWith('--'));
  if (dirs.length !== 1) { console.error('usage: node scripts/worktree-remove.mjs <worktree> [--force]'); process.exit(2); }
  const r = await removeWorktreeSafely(dirs[0], { force });
  if (!r.ok) { console.error(`worktree-remove: ${r.error}`); process.exit(1); }
  for (const link of r.unlinked) console.log(`unlinked: ${link}`);
  console.log(`removed: ${path.resolve(dirs[0])}`);
}
