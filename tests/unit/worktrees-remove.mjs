// worktree の片付け（後半）。worktrees.mjs の続き: 掴まれて消せない（EBUSY・別のプロセスの cwd）・半分消えた・フォルダーだけ残った・
// 登録だけ外れた形の見分け・消す直前に cwd の持ち主を畳む・台帳が決めた形でなければ触らない・退避の隠し ref・片付けの範囲・退避の掃除の起こし方・やり直しの間隔。
// 前半と同じ準備（tests/lib/worktrees-env.mjs）で、一時リポジトリは別。git を直列に 200 本ほど起こすので、前半と別の worker で並べる。
import fs from 'node:fs/promises';
import path from 'node:path';
import * as wtgit from '../../core/git-worktree.mjs';
import { createWorktrees, sameDir } from '../../core/worktrees.mjs';
import { exists, sh, withWorktreesEnv } from '../lib/worktrees-env.mjs';

export const name = 'worktrees-remove';
export const title = 'worktree（後半）: 掴まれて消せない・半分消えた・畳む・台帳の形が違えば触らない・退避の隠し ref・片付けの範囲・やり直しの間隔（一時リポジトリ）';

export default async function (t) {
  await withWorktreesEnv(async ({ scratch, repo, makeRepo, dataDir, ledgerPath, state, make }) => {
    let wts = make();

    // ---- 掴まれている（EBUSY）: やり直し・だめなら「残っている」
    let attempts = 0;
    const flaky = make({ remove: async (root, dir) => (++attempts < 3 ? { ok: false, busy: true, error: 'Permission denied' } : wtgit.worktreeRemove(root, dir)) });
    const w4 = (await flaky.create({ cwd: repo })).entry;
    const r4 = await flaky.settle(w4.id);
    t.ok('掴まれていても数回やり直して消える', r4.action === 'removed' && attempts === 3 && !(await exists(w4.path)), JSON.stringify([r4, attempts]));
    const stubborn = make({ remove: async () => ({ ok: false, busy: true, error: 'Permission denied' }) });
    const w5 = (await stubborn.create({ cwd: repo })).entry;
    const r5 = await stubborn.settle(w5.id);
    t.ok('やり直してもだめなら「残っている」: failed・busy・台帳は ready のまま・フォルダーもブランチも残る', r5.action === 'failed' && r5.why === 'busy' && (await stubborn.get(w5.id)).state === 'ready' && (await exists(w5.path)) && (await wtgit.branchTip(repo, w5.branch)), JSON.stringify(r5));
    wts = make();
    t.ok('強制の削除は使わない: 削除に --force を渡す口は退避だけ', (await wts.settle(w5.id)).action === 'removed');

    // ---- 掴まれたまま: 別のプロセスが cwd に持つ間は消さない（git を呼ぶ前に rename で確かめる）
    if (process.platform === 'win32') {
      const { spawn } = await import('node:child_process');
      const held = (await wts.create({ cwd: repo })).entry;
      const holder = spawn('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep 30'], { cwd: held.path, windowsHide: true });
      try {
        await new Promise(r => setTimeout(r, 500));
        const rb = await wts.settle(held.id);
        t.ok('掴まれている間は git を呼ばない: failed・busy・フォルダーと登録とブランチと台帳は全部残る',
          rb.action === 'failed' && rb.why === 'busy' && (await exists(held.path)) && (await wtgit.worktreeList(repo)).some((w) => w.path === held.path)
          && (await wtgit.branchTip(repo, held.branch)) && (await wts.get(held.id)).state === 'ready'
          && ((await wts.get(held.id)).removeAttempts ?? []).length > 0, JSON.stringify(rb));
        t.ok('消せなかった記録はデータ置き場のログに残る（worktrees.log）',
          (await fs.readFile(`${dataDir}/worktrees.log`, 'utf8')).split('\n').some((line) => line.includes('"remove-failed"') && line.includes(held.id)));
      } finally { holder.kill('SIGKILL'); }
      await new Promise(r => setTimeout(r, 300));
      const freed = await wts.settle(held.id);
      t.ok('掴むものが終わったら、フォルダー・登録・ブランチ・台帳の全部が消える',
        freed.action === 'removed' && !(await exists(held.path)) && !(await wtgit.worktreeList(repo)).some((w) => w.path === held.path)
        && !(await wtgit.branchTip(repo, held.branch)) && !(await wts.get(held.id)), JSON.stringify(freed));
    }

    // ---- 半分消えた: git が中身と登録を消してから落ちた形（Windows の掴まれた remove）→ 最後まで片付く
    const halfDelete = async (root, dir) => {
      await fs.rm(`${dir}/.git`, { force: true });                                                    // git は消しにかかるとき先に .git を消す
      await fs.rm(`${root}/.git/worktrees/${path.basename(dir)}`, { recursive: true, force: true });   // 登録だけ消す
      await fs.rm(`${dir}/core`, { recursive: true, force: true });                                   // 中身の一部だけ消えた
      return { ok: false, busy: true, error: 'Permission denied' };
    };
    const halfGone = make({ remove: halfDelete });
    const wH = (await halfGone.create({ cwd: repo })).entry;
    const rH = await halfGone.settle(wH.id);
    t.ok('登録だけ外れて中身が残った状態から最後まで片付く（フォルダー・ブランチ・台帳も消える）',
      rH.action === 'removed' && !(await exists(wH.path)) && !(await wtgit.worktreeList(repo)).some((w) => w.path === wH.path)
      && !(await wtgit.branchTip(repo, wH.branch)) && !(await halfGone.get(wH.id)), JSON.stringify(rH));

    // ---- フォルダーだけ残った: 台帳に leftover の印を付け、次の settle で消し直す
    let rmFails = true;
    const stickyIo = { ...fs, rm: async (...a) => { if (rmFails) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.rm(...a); } };
    const sticky = make({ io: stickyIo, remove: halfDelete });
    const wL = (await sticky.create({ cwd: repo })).entry;
    const rL = await sticky.settle(wL.id);
    t.ok('登録が外れた後にフォルダーだけ残ったら、台帳に leftover の印（ブランチはもう消えている）',
      rL.action === 'kept' && rL.why === 'leftover' && (await exists(wL.path)) && (await sticky.get(wL.id)).leftover === 'folder'
      && !(await wtgit.branchTip(repo, wL.branch)) && !(await wtgit.worktreeList(repo)).some((w) => w.path === wL.path), JSON.stringify(rL));
    t.ok('フォルダーが残ったのも消すのに失敗した 1 回に数える（自動の片付けは間を空ける）', (await sticky.get(wL.id)).removeFailures === 1 && (await sticky.get(wL.id)).retryAt > Date.now());
    rmFails = false;
    const rL2 = await sticky.settle(wL.id);
    t.ok('次の片付けでフォルダーと台帳も消える（leftover の消し直し）',
      rL2.action === 'removed' && !(await exists(wL.path)) && !(await sticky.get(wL.id)), JSON.stringify(rL2));

    // ---- 登録だけ外れた形の見分け: 直下に .git が残るなら中身のある作業場所かもしれないので消さない
    const ghost2 = (await wts.create({ cwd: repo })).entry;
    sh(repo, 'worktree', 'remove', ghost2.path);
    await fs.mkdir(ghost2.path, { recursive: true });
    await fs.writeFile(`${ghost2.path}/.git`, 'gitdir: /nonexistent');
    await fs.writeFile(`${ghost2.path}/wip.txt`, 'user work');
    const keptG = await wts.settle(ghost2.id);
    t.ok('登録は外れたが .git が残るものは消さない（kept・中身が残る。clone し直しで登録だけ失った作業場所を守る）',
      keptG.action === 'kept' && (await exists(`${ghost2.path}/wip.txt`)) && (await exists(`${ghost2.path}/.git`)) && (await wts.get(ghost2.id))?.state === 'ready', JSON.stringify(keptG));
    await fs.rm(`${ghost2.path}/.git`, { force: true });
    const goneG = await wts.settle(ghost2.id);
    t.ok('登録も .git も無いものは半分消えた形: 最後まで片付く（フォルダー・ブランチ・台帳）',
      goneG.action === 'removed' && !(await exists(ghost2.path)) && !(await wts.get(ghost2.id)) && !(await wtgit.branchTip(repo, ghost2.branch)), JSON.stringify(goneG));

    // ---- 消す直前に cwd の持ち主（外部 MCP など）を畳む（Issue #142）
    const wU = (await wts.create({ cwd: repo })).entry;
    state.unhold = [];
    t.ok('消す直前に cwd の持ち主を畳む（unhold に入口が渡る）', (await wts.settle(wU.id)).action === 'removed' && state.unhold.join() === wU.id && !(await exists(wU.path)), JSON.stringify(state.unhold));
    const wK = (await wts.create({ cwd: repo })).entry;
    state.busy = ['turn:s1']; state.unhold = [];
    t.ok('使っているものがあれば畳まずに消さない（unhold は呼ばない）', (await wts.settle(wK.id)).why === 'busy' && state.unhold.length === 0);
    state.busy = [];
    state.unholdError = new Error('unhold boom'); state.unhold = [];
    t.ok('畳むのに失敗しても消すのは続ける（unhold の失敗は呑む）', (await wts.settle(wK.id)).action === 'removed' && state.unhold.join() === wK.id && !(await exists(wK.path)));
    state.unholdError = null; state.unhold = [];

    // ---- 台帳が Pleiad の決めた形でなければ消さない
    const w6 = (await wts.create({ cwd: repo })).entry;
    const l6 = JSON.parse(await fs.readFile(ledgerPath, 'utf8'));
    l6.entries[w6.id].path = `${scratch}/important`;
    await fs.mkdir(`${scratch}/important`, { recursive: true });
    await fs.writeFile(`${scratch}/important/data.txt`, 'x');
    await fs.writeFile(ledgerPath, JSON.stringify(l6));
    wts = make();
    t.ok('台帳のパスが決めた形でなければ触らない（unowned）', (await wts.archive(w6.id)).why === 'unowned' && (await exists(`${scratch}/important/data.txt`)));
    const missingRepoDir = `${scratch}/missing-repo-dir`;
    await fs.mkdir(missingRepoDir);
    const entryWithoutRepoDir = { ...l6.entries[w6.id], repoDir: undefined };
    await fs.writeFile(`${missingRepoDir}/worktrees.json`, JSON.stringify({ entries: { [w6.id]: entryWithoutRepoDir } }));
    const legacySweep = await make({ dataDir: missingRepoDir, graceMs: 0, pruneArchives: async () => {} }).sweep();
    t.ok('台帳にリポジトリの場所がない項目も、自動の片付けを止めずに残す',
      legacySweep.some(result => result.id === w6.id && result.action === 'kept') && await exists(`${scratch}/important/data.txt`));
    l6.entries[w6.id].path = w6.path;
    await fs.writeFile(ledgerPath, JSON.stringify(l6));
    wts = make();

    // ---- 退避して消す
    await fs.writeFile(`${w6.path}/draft.txt`, 'unsaved work\n');
    await fs.writeFile(`${w6.path}/core/a.mjs`, 'one\ntwo\nthree\n');
    sh(w6.path, 'add', 'core/a.mjs'); sh(w6.path, 'commit', '-q', '-m', 'three');
    await fs.writeFile(`${w6.path}/more.txt`, 'more\n');
    await fs.mkdir(`${w6.path}/node_modules`, { recursive: true });
    await fs.writeFile(`${w6.path}/node_modules/ignored.js`, 'ignored');
    const tipBefore = sh(w6.path, 'rev-parse', 'HEAD').trim();
    state.busy = ['shell:s9'];
    t.ok('退避: 使っているものがあれば消さない', (await wts.archive(w6.id)).why === 'busy' && (await exists(w6.path)));
    state.busy = [];
    const arch = await wts.archive(w6.id);
    const refs = await wtgit.listArchiveRefs(repo);
    t.ok('退避して消す: 隠し ref refs/pleiad/archive/<id>/<時刻> に作業ツリー全体（未追跡含む）を撮ってから、フォルダーとブランチを消す',
      arch.action === 'removed' && refs.length === 1 && refs[0].ref === arch.ref && arch.ref.startsWith(`refs/pleiad/archive/${w6.id}/`) && !(await exists(w6.path)) && !(await wtgit.branchTip(repo, w6.branch)) && arch.branchLeft === false && !(await wts.get(w6.id)), JSON.stringify([arch, refs]));
    t.ok('退避の中身: 未コミット・未追跡のファイルとコミットが復元できる（.gitignore のものは含まない）',
      sh(repo, 'show', `${arch.ref}:draft.txt`) === 'unsaved work\n' && sh(repo, 'show', `${arch.ref}:more.txt`) === 'more\n' && sh(repo, 'show', `${arch.ref}:core/a.mjs`).endsWith('three\n')
      && sh(repo, 'merge-base', '--is-ancestor', tipBefore, arch.ref) === '' && !sh(repo, 'ls-tree', '-r', '--name-only', arch.ref).includes('node_modules'));
    t.ok('退避の ref はブランチ一覧に出ず、ユーザーの main は動かない', !/pleiad\/ply/.test(sh(repo, 'branch', '--list')) && sh(repo, 'rev-parse', 'main').trim() === sh(repo, 'rev-parse', 'HEAD').trim());
    t.ok('退避は 90 日を過ぎたら掃除される', (await wtgit.pruneArchiveRefs(repo, 90 * 86400_000, Date.now() + 100 * 86400_000)) === 1 && (await wtgit.listArchiveRefs(repo)).length === 0);

    // 片付けの範囲: repoDir を渡すと、そのリポジトリから作ったものだけ（パネルを開いたとき、開いたリポジトリだけを調べる）
    const repoB = `${scratch}/repo-b`;
    await makeRepo(repoB);
    const scoped = createWorktrees({ dataDir: `${scratch}/data-scoped`, retryMs: [1, 1], sleep: async () => {}, graceMs: 0, users: async () => ({ busy: [], attached: [] }) });
    const wa = (await scoped.create({ cwd: repo })).entry;
    const wb = (await scoped.create({ cwd: repoB })).entry;
    const swB = await scoped.sweep({ repoDir: wb.repoDir });
    t.ok('片付けの範囲: repoDir を渡すと、そのリポジトリの分だけ片付ける（ほかのリポジトリのものは触らない）',
      swB.length === 1 && swB[0].id === wb.id && swB[0].action === 'removed' && !(await exists(wb.path)) && (await exists(wa.path)) && (await scoped.get(wa.id)) !== null, JSON.stringify(swB));
    const swAll = await scoped.sweep();
    t.ok('片付けの範囲: 何も渡さなければ全部（今までどおり）', swAll.some((x) => x.id === wa.id && x.action === 'removed') && !(await exists(wa.path)));

    // 退避の掃除は、同じリポジトリを重複させず、別のリポジトリも一度に起こさない。
    let archiveClock = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const pruning = [], gates = [];
    const archiveData = `${scratch}/data-archives`;
    await fs.mkdir(archiveData);
    await fs.writeFile(`${archiveData}/worktrees.json`, JSON.stringify({ entries: { [wa.id]: wa, [wb.id]: wb } }));
    const archives = make({ dataDir: archiveData, now: () => archiveClock, graceMs: 0, users: async () => ({ busy: ['turn:s1'], attached: [] }),
      pruneArchives: root => { pruning.push(root); return new Promise(resolve => gates.push(resolve)); } });
    const drain = () => new Promise(resolve => setImmediate(resolve));
    const sweepArchives = async () => { await archives.sweep(); await drain(); await drain(); };
    await sweepArchives();
    t.ok('退避の掃除を待たずに片付けから戻り、先頭のリポジトリだけ始まる', pruning.length === 1, JSON.stringify(pruning));
    await sweepArchives();
    t.ok('退避の掃除が進行中でも重複して始まらない', pruning.length === 1, JSON.stringify(pruning));
    gates.shift()?.();
    await drain(); await drain();
    t.ok('先頭の退避の掃除が終わると次のリポジトリが始まる', pruning.length === 2 && !sameDir(pruning[0], pruning[1]), JSON.stringify(pruning));
    gates.shift()?.();
    await sweepArchives();
    archiveClock += day - 1;
    await sweepArchives();
    t.ok('24 時間未満では退避の掃除を繰り返さない', pruning.length === 2, JSON.stringify(pruning));
    archiveClock++;
    await sweepArchives();
    t.ok('24 時間後は退避の掃除をもう一度行う', pruning.length === 3, JSON.stringify(pruning));
    gates.shift()?.();
    await drain(); await drain();
    gates.shift()?.();

    // 消せないものの自動のやり直し: 失敗のたびに間隔を延ばし、数回でやめる。記録は台帳にあり、再起動の後も効く。人が頼んだ settle は今までどおり試す
    let clock = Date.now(), held = true, removeCalls = 0;
    const backoffOpts = { dataDir: `${scratch}/data-backoff`, retryMs: [], sleep: async () => {}, graceMs: 0, now: () => clock, users: async () => ({ busy: [], attached: [] }),
      remove: async (root, dir) => { removeCalls++; return held ? { ok: false, busy: true, error: 'probe: EPERM' } : wtgit.worktreeRemove(root, dir); } };
    let bo = createWorktrees(backoffOpts);
    const wB = (await bo.create({ cwd: repo })).entry;
    const sweepCalls = async () => { const before = removeCalls; await bo.sweep(); return removeCalls - before; };
    t.ok('消せなかった直後の自動の片付けでは、同じものをやり直さない', (await sweepCalls()) === 1 && (await sweepCalls()) === 0, String(removeCalls));
    const gaps = [];
    for (let i = 0; i < 10; i++) {
      const cur = await bo.get(wB.id);
      if (cur.retryAt == null) break;
      gaps.push(cur.retryAt - clock);
      clock = cur.retryAt - 1;
      const early = await sweepCalls();
      clock = cur.retryAt;
      const due = await sweepCalls();
      if (early !== 0 || due !== 1) { gaps.push(`early=${early} due=${due}`); break; }
    }
    t.ok('やり直しの間隔は失敗のたびに延び、数回でやめる', gaps.length >= 2 && gaps.length <= 5 && gaps.every((g, i) => typeof g === 'number' && (i === 0 || g > gaps[i - 1])), JSON.stringify(gaps));
    clock += 365 * 86400_000;
    bo = createWorktrees(backoffOpts);   // 再起動（台帳を読み直す）
    t.ok('やめた後は、再起動しても自動の片付けでは試さない（台帳に残る）', (await sweepCalls()) === 0 && (await bo.get(wB.id)).state === 'ready');
    const asked = removeCalls;
    t.ok('人が頼んだ片付け（settle）は今までどおり試す', (await bo.settle(wB.id)).action === 'failed' && removeCalls === asked + 1);
    held = false;
    t.ok('掴むものが無くなれば、人が頼んだ片付けで消える', (await bo.settle(wB.id)).action === 'removed' && !(await exists(wB.path)) && !(await bo.get(wB.id)));

    // 台帳を全部片付けたら、置き場の <repo>.pleiad は空になって消える
    for (const x of await wts.list()) await wts.settle(x.id, { release: ['s1', 's9'] });
    t.ok('全部片付いたら置き場のフォルダーも消える', !(await exists(`${scratch}/repo.pleiad`)) || (await fs.readdir(`${scratch}/repo.pleiad`)).length === 0);
  });
}
