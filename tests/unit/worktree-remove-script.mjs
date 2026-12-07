// scripts/worktree-remove.mjs: Pleiad の外で作った worktree を、中のリンク（ジャンクション・symlink）を外してから消す。
// 素の git worktree remove は、Windows の Git ではリンク先の中身まで消す（本体の node_modules が空になった事故）。一時リポジトリで確かめる。
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import { findLinks } from '../../core/worktrees.mjs';
import { removeWorktreeSafely } from '../../scripts/worktree-remove.mjs';
import { exists, sh, withWorktreesEnv } from '../lib/worktrees-env.mjs';

export const name = 'worktree-remove-script';
export const title = 'scripts/worktree-remove.mjs: リンクを外してから消す（リンク先は残る）・外せなければ消さない・本体と通常のフォルダーには触れない（一時リポジトリ）';

const run = promisify(execFile);
const SCRIPT = new URL('../../scripts/worktree-remove.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const cli = (...args) => run(process.execPath, [SCRIPT, ...args], { windowsHide: true }).then(() => ({ code: 0 }), (e) => ({ code: e.code, stderr: String(e.stderr ?? '') }));

export default async function (t) {
  await withWorktreesEnv(async ({ scratch, repo }) => {
    const shared = `${scratch}/shared-deps`;
    await fs.mkdir(`${shared}/pkg`, { recursive: true });
    await fs.writeFile(`${shared}/marker.txt`, 'keep me');
    await fs.writeFile(`${shared}/pkg/index.js`, 'module.exports = 1');
    const intact = async () => (await fs.readFile(`${shared}/marker.txt`, 'utf8').catch(() => null)) === 'keep me' && (await exists(`${shared}/pkg/index.js`));
    // 登録の有無は、最後の名前（wt-<id>）で見る。Windows の CI では一時フォルダーが短い名前（RUNNER~1）で、git は長い名前で返すため、パスの全体では当たらない
    const listed = (dir) => sh(repo, 'worktree', 'list', '--porcelain').split(/\r?\n/).some((line) => line.startsWith('worktree ') && line.replace(/[\\/]+$/, '').split(/[\\/]/).pop() === dir.split(/[\\/]/).pop());
    // リンクを置いた worktree（直下の node_modules と、入れ子の mobile/node_modules）
    const make = async (id, { dirty = false } = {}) => {
      const dir = `${scratch}/wt-${id}`;
      sh(repo, 'worktree', 'add', '-q', '-b', `side/${id}`, dir, 'main');
      await fs.symlink(shared, `${dir}/node_modules`, 'junction');                // Windows ではジャンクション、ほかでは symlink
      await fs.mkdir(`${dir}/mobile`, { recursive: true });
      await fs.symlink(`${shared}/pkg`, `${dir}/mobile/node_modules`, 'junction');
      if (dirty) await fs.writeFile(`${dir}/note.txt`, 'wip');
      return dir;
    };

    // ---- コマンドで消す: worktree は消え、リンク先は残る
    const a = await make('a');
    const ra = await cli(a);
    t.ok('コマンドで消す: 終了コード 0・worktree のフォルダーと登録が消え、リンク先（別フォルダー）のファイルは残る', ra.code === 0 && !(await exists(a)) && !listed(a) && await intact(), JSON.stringify(ra));

    // ---- git を呼ぶ時点で、リンクは 1 本も残っていない（素の git worktree remove だと、Windows ではこの時点の残りがリンク先まで消す）
    const b = await make('b');
    let linksAtRemove = null;
    const rb = await removeWorktreeSafely(b, { remove: async (root, dir) => { linksAtRemove = await findLinks(dir); return { ok: true, error: null }; } });
    t.ok('git を呼ぶ前にリンクを全部外す（直下も入れ子も）', rb.ok && rb.unlinked.length === 2 && linksAtRemove?.ok && linksAtRemove.links.length === 0 && await intact(), JSON.stringify([rb, linksAtRemove]));

    // ---- 外した後に探し直して残っていれば、消さずにエラー（外したことにして何もしない unlink を差し込む）
    await fs.symlink(shared, `${b}/node_modules`, 'junction');                      // 上の実行で外れたので張り直す
    const rc = await removeWorktreeSafely(b, { unlink: async () => ({ ok: true, removed: [] }), remove: async () => { throw new Error('must not be called'); } });
    t.ok('外した後にリンクが残っていれば、消さずにエラー（git を呼ばない・フォルダーも登録も残る）', !rc.ok && /links remain/.test(rc.error ?? '') && (await exists(b)) && listed(b) && await intact(), JSON.stringify(rc));
    const rd = await removeWorktreeSafely(b, { unlink: async () => ({ ok: false, error: 'EBUSY', removed: [] }), remove: async () => { throw new Error('must not be called'); } });
    t.ok('リンクを外せなければ、消さずにエラー', !rd.ok && /EBUSY/.test(rd.error ?? '') && (await exists(b)) && await intact(), JSON.stringify(rd));
    t.ok('探し直しが読めなくても、消さずにエラー', !(await removeWorktreeSafely(b, { find: async () => ({ ok: false, links: [], error: 'timeout' }), remove: async () => { throw new Error('must not be called'); } })).ok && (await exists(b)));
    t.ok('そのあと普通に消せる', (await removeWorktreeSafely(b)).ok && !(await exists(b)) && !listed(b) && await intact());

    // ---- --force: 未追跡のファイルがあれば git が断る。--force で消える。どちらもリンク先は残る
    const c = await make('c', { dirty: true });
    const rc1 = await cli(c);
    t.ok('未追跡のファイルがあれば --force なしでは消えない（終了コード 1・フォルダーは残る・リンク先も残る）', rc1.code === 1 && /git worktree remove failed/.test(rc1.stderr ?? '') && (await exists(`${c}/note.txt`)) && await intact(), JSON.stringify(rc1));
    const rc2 = await cli(c, '--force');
    t.ok('--force なら消える（リンク先は残る）', rc2.code === 0 && !(await exists(c)) && !listed(c) && await intact(), JSON.stringify(rc2));

    // ---- 本体・通常のフォルダー・引数なしには触れない
    await fs.symlink(shared, `${repo}/node_modules`, 'junction');
    const rm = await cli(repo);
    t.ok('本体のリポジトリは対象外（リンクも .git も触らない）', rm.code === 1 && /not a linked worktree/.test(rm.stderr ?? '') && (await exists(`${repo}/.git`)) && (await findLinks(repo)).links.length === 1 && await intact(), JSON.stringify(rm));
    await fs.rm(`${repo}/node_modules`, { recursive: true, force: true });
    const plain = `${scratch}/plain`;
    await fs.mkdir(plain);
    await fs.symlink(shared, `${plain}/lnk`, 'junction');
    const rp = await cli(plain);
    t.ok('worktree でないフォルダーは対象外（リンクも外さない）', rp.code === 1 && (await findLinks(plain)).links.length === 1 && await intact(), JSON.stringify(rp));
    t.ok('引数なしは使い方を出して終了コード 2', (await cli()).code === 2);
  });
}
