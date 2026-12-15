// 委譲 worktree が取り込み後も残っていた原因の手当て（Issue #728。core/worktrees.mjs・core/worktree-host.mjs）:
// origin/<base>・upstream・取り込み先のリモートのブランチでの取り込みの判定・squash の PR（gh の代わり）・広げた生成物の一覧・作業のメモの置き場・
// 台帳の外の拾い直しと人が押したときだけの片付け・終わった委譲の子の会話を全部戻す・作った場所が無いときは本体から・1 つの失敗で突き合わせを止めない・残した理由の記録。
// どの規則でも、未コミットの変更・どこにも無いコミット・使っている作業場所は残ることを確かめる（一時リポジトリと、手元の bare をリモートに見立てる）
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorktrees, disposableIgnoredFile } from '../../core/worktrees.mjs';
import { createWorktreeHost } from '../../core/worktree-host.mjs';
import { branchTip } from '../../core/git-worktree.mjs';
import * as git from '../../core/git-info.mjs';

export const name = 'worktrees-leftovers';
export const title = 'worktree の残り（#728）: リモートでの取り込み・squash の PR・生成物・作業のメモ・台帳の外・会話を戻す・本体から・残した理由（一時リポジトリ）';

const sh = (cwd, ...args) => {
  try { return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) { throw new Error(`git ${args.join(' ')}: ${e.stderr || e.message}`); }
};
const exists = (p) => fs.stat(p).then(() => true, () => false);
const slash = (p) => p.replaceAll('\\', '/');
const readLog = async (dataDir) => (await fs.readFile(`${dataDir}/worktrees.log`, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l));

export default async function (t) {
  const scratch = slash(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-wtl-'))));
  git.setReadTimeout(30_000);
  try {
    const origin = `${scratch}/origin.git`;
    const repo = `${scratch}/repo`;
    sh(scratch, 'init', '-q', '--bare', '-b', 'main', origin);
    await fs.mkdir(repo, { recursive: true });
    sh(repo, 'init', '-q', '-b', 'main');
    await fs.writeFile(`${repo}/.gitignore`, 'node_modules\ntemporary/\n__pycache__/\n.cache/\n*.log\n');
    await fs.writeFile(`${repo}/a.txt`, 'a\n');
    sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'init');
    sh(repo, 'remote', 'add', 'origin', origin);
    sh(repo, 'push', '-q', '-u', 'origin', 'main');

    const dataDir = `${scratch}/data`;
    let prAnswer = () => ({ merged: false });
    const prCalls = [];
    const wts = createWorktrees({ dataDir, graceMs: 0, retryMs: [1], backoffMs: [1, 1], sleep: async () => {}, prLookupsPerSweep: 1,
      prLookup: async (q) => { prCalls.push(q.tip); return prAnswer(q); } });
    const made = async (id) => (await wts.create({ cwd: repo, sessionId: id })).entry;
    const commitIn = async (entry, file, text = `${file}\n`) => {
      await fs.writeFile(`${entry.path}/${file}`, text);
      sh(entry.path, 'add', '-A'); sh(entry.path, 'commit', '-q', '-m', file);
      return sh(entry.path, 'rev-parse', 'HEAD');
    };
    const mainBefore = sh(repo, 'rev-parse', 'main');

    // ---- ① origin/<base>（upstream）に入っていれば、手元の main が古くても消える。どこにも無いコミットは残す
    const pushed = await made('pushed');
    const tmp = `${pushed.path}.tmp`;
    t.ok('作業のメモの置き場（<id>.tmp）を worktree の隣に作る', await exists(tmp));
    await fs.writeFile(`${tmp}/probe.py`, 'print(1)\n');
    const pushedTip = await commitIn(pushed, 'pushed.txt');
    const local = await wts.settle(pushed.id);
    const localEntry = await wts.get(pushed.id);
    t.ok('どこにも無いコミット（手元だけ）は残す。作業のメモの置き場も残る', local.action === 'kept' && local.kind === 'unmerged'
      && await exists(pushed.path) && await exists(`${tmp}/probe.py`) && (await branchTip(repo, pushed.branch)) === pushedTip, JSON.stringify(local));
    t.ok('残した理由（keptWhy）を台帳と記録に残す', localEntry.keptWhy === 'unmerged'
      && (await readLog(dataDir)).some((e) => e.ev === 'kept' && e.id === pushed.id && e.why === 'unmerged'), JSON.stringify(localEntry.keptWhy));
    sh(pushed.path, 'push', '-q', 'origin', 'HEAD:main');
    const viaOrigin = await wts.settle(pushed.id);
    t.ok('origin/main に入った（手元の main は古いまま）: 取り込み済みとして消え、ブランチも外れる',
      viaOrigin.action === 'removed' && !(await exists(pushed.path)) && !(await branchTip(repo, pushed.branch)) && sh(repo, 'rev-parse', 'main') === mainBefore, JSON.stringify(viaOrigin));
    t.ok('作業のメモの置き場は worktree と一緒に消える', !(await exists(tmp)));
    t.ok('記録に、どの判定で取り込み済みと分かったか（via）が残る', (await readLog(dataDir)).some((e) => e.ev === 'merged' && e.id === pushed.id && e.via));

    // ---- ① 取り込み先のリモートのブランチ: 先頭が同じ（開いている PR のブランチ）・pleiad/ の下は残し、先頭を含んで先へ進んだものだけ数える
    const integ = await made('integ');
    const integTip = await commitIn(integ, 'integ.txt');
    sh(integ.path, 'push', '-q', 'origin', 'HEAD:refs/heads/feature-a');
    const sameTip = await wts.settle(integ.id);
    t.ok('リモートのブランチの先頭が同じ（PR を出しただけ）: 残す', sameTip.action === 'kept' && await exists(integ.path), JSON.stringify(sameTip));
    const ahead = sh(repo, 'commit-tree', `${integTip}^{tree}`, '-p', integTip, '-m', 'on top');
    sh(repo, 'push', '-q', 'origin', `${ahead}:refs/heads/pleiad/ply-ffff`);
    sh(repo, 'fetch', '-q', 'origin');
    const underPleiad = await wts.settle(integ.id);
    t.ok('先へ進んだのが別の子のブランチ（refs/remotes/*/pleiad/*）だけなら残す', underPleiad.action === 'kept' && await exists(integ.path), JSON.stringify(underPleiad));
    sh(repo, 'push', '-q', 'origin', `${ahead}:refs/heads/integration`);
    sh(repo, 'fetch', '-q', 'origin');
    const viaIntegration = await wts.settle(integ.id);
    t.ok('取り込み先のブランチ（integration）が先頭を含んで先へ進んだ: 消え、ブランチも外れる',
      viaIntegration.action === 'removed' && !(await exists(integ.path)) && !(await branchTip(repo, integ.branch)), JSON.stringify(viaIntegration));

    // ---- 先頭が origin に入っていても、未コミットの変更（追跡中・未追跡のどちらも）は残す
    const dirty = await made('dirty');
    await commitIn(dirty, 'dirty.txt');
    sh(dirty.path, 'push', '-q', '-f', 'origin', 'HEAD:main');
    await fs.writeFile(`${dirty.path}/a.txt`, 'edited\n');
    const tracked = await wts.settle(dirty.id);
    t.ok('先頭は origin にある・追跡中のファイルを書き換えたまま: 残し、中身はそのまま', tracked.action === 'kept' && await fs.readFile(`${dirty.path}/a.txt`, 'utf8') === 'edited\n', JSON.stringify(tracked));
    t.ok('残した理由は dirty', (await wts.get(dirty.id))?.keptWhy === 'dirty', (await wts.get(dirty.id))?.keptWhy);
    sh(dirty.path, 'checkout', '--', 'a.txt');
    await fs.writeFile(`${dirty.path}/notes.md`, 'mine\n');
    const untracked = await wts.settle(dirty.id);
    t.ok('未追跡のファイルだけでも残す（利用者の作業かもしれない）', untracked.action === 'kept' && await exists(`${dirty.path}/notes.md`), JSON.stringify(untracked));
    await fs.rm(`${dirty.path}/notes.md`);
    t.ok('片付ければ消える', (await wts.settle(dirty.id)).action === 'removed' && !(await exists(dirty.path)));

    // ---- squash の PR（gh の代わり）: 先頭が同じで取り込み済みの PR があれば消す。分からない（gh の失敗）は残す・未コミットは残す
    const squashed = await made('squashed');
    const squashedTip = await commitIn(squashed, 'squashed.txt');
    prAnswer = () => null;
    const unknown = await wts.settle(squashed.id);
    t.ok('gh が答えない（null）: 残す', unknown.action === 'kept' && await exists(squashed.path) && (await readLog(dataDir)).some((e) => e.ev === 'pr-unknown' && e.id === squashed.id), JSON.stringify(unknown));
    prAnswer = ({ tip }) => (tip === squashedTip ? { merged: true, number: 7 } : { merged: false });
    await fs.writeFile(`${squashed.path}/a.txt`, 'not yet committed\n');
    const squashedDirty = await wts.settle(squashed.id);
    t.ok('PR は取り込み済みでも、未コミットの変更があれば残す', squashedDirty.action === 'kept' && await fs.readFile(`${squashed.path}/a.txt`, 'utf8') === 'not yet committed\n', JSON.stringify(squashedDirty));
    sh(squashed.path, 'checkout', '--', 'a.txt');
    const viaPr = await wts.settle(squashed.id);
    t.ok('先頭が同じで取り込み済みの PR: 消え、ブランチも外れる', viaPr.action === 'removed' && !(await exists(squashed.path)) && !(await branchTip(repo, squashed.branch)), JSON.stringify(viaPr));
    prAnswer = () => ({ merged: true, number: 8 });
    const later = await made('later');
    const laterTip = await commitIn(later, 'later.txt');
    prAnswer = ({ tip }) => (tip === laterTip ? { merged: true, number: 8 } : { merged: false });
    await commitIn(later, 'after-pr.txt');
    const afterPr = await wts.settle(later.id);
    t.ok('PR の後に足したコミット（先頭が PR と違う）は残す', afterPr.action === 'kept' && await exists(later.path), JSON.stringify(afterPr));

    // ---- 自動の片付けで gh を起こすのは 1 回あたり上限まで
    prAnswer = () => ({ merged: false });
    const b1 = await made('budget1'); await commitIn(b1, 'b1.txt');
    const b2 = await made('budget2'); await commitIn(b2, 'b2.txt');
    prCalls.length = 0;
    await wts.sweep();
    t.ok('自動の片付け 1 回で gh を起こすのは上限（ここでは 1 本）まで', prCalls.length === 1, String(prCalls.length));
    t.ok('自動の片付けでも、手元だけのコミットは残る', await exists(b1.path) && await exists(b2.path));

    // ---- 広げた生成物の一覧: 消してよいのは広く使われる再生成できるものだけ
    const yes = ['__pycache__/x.pyc', 'pkg/__pycache__/m.pyc', '.pytest_cache/v/x', '.venv/bin/python', '.next/cache/a', '.next-dev/x', '.turbo/x', 'test-results/x.json', 'tsconfig.tsbuildinfo', 'npm-debug.log', 'yarn-error.log', 'dist/a.js', 'web/dist/a.js', 'site/docs/.astro/x', 'mobile/android/.gradle/x', 'temporary/p/.task-npm-cache/_cacache/content-v2/x'];
    const no = ['temporary/note.txt', '.cache/x', 'coverage/lcov.info', 'build/out', 'run.log', 'playwright-report/index.html', '.env', 'notes.md'];
    const wrongYes = yes.filter((f) => !disposableIgnoredFile(f));
    const wrongNo = no.filter((f) => disposableIgnoredFile(f));
    t.ok('生成物の一覧: キャッシュ・ビルドの出力は消してよい', wrongYes.length === 0, wrongYes.join(', '));
    t.ok('生成物の一覧: temporary/・.cache・coverage・build・*.log・.env は残す', wrongNo.length === 0, wrongNo.join(', '));
    const pyc = await made('pyc');
    await fs.mkdir(`${pyc.path}/__pycache__`, { recursive: true });
    await fs.writeFile(`${pyc.path}/__pycache__/m.pyc`, 'x');
    t.ok('無視された __pycache__ だけなら消える', (await wts.settle(pyc.id)).action === 'removed' && !(await exists(pyc.path)));
    const tmpKept = await made('tmpkept');
    await fs.mkdir(`${tmpKept.path}/temporary`, { recursive: true });
    await fs.writeFile(`${tmpKept.path}/temporary/keep.txt`, 'keep\n');
    const rk = await wts.settle(tmpKept.id);
    t.ok('temporary/ の下は、止める理由にせず退避の隠し ref に撮ってから消える（作業のメモの置き場も一緒に消える）',
      rk.action === 'removed' && rk.kind === 'archived' && sh(repo, 'show', `${rk.ref}:temporary/keep.txt`) === 'keep' && !(await exists(tmpKept.path)) && !(await exists(`${tmpKept.path}.tmp`)), JSON.stringify(rk));

    // ---- 台帳の外: 拾い直すが自動では消さない。人が押したときだけ、消してよいものを消す
    const place = `${scratch}/repo.pleiad`;
    await fs.mkdir(`${place}/ply-abc1/sub`, { recursive: true });
    await fs.writeFile(`${place}/ply-abc1/sub/left.txt`, 'half removed\n');
    await fs.mkdir(`${place}/ply-abc2`, { recursive: true });
    await fs.writeFile(`${place}/ply-abc2/.git`, 'gitdir: elsewhere\n');
    await fs.writeFile(`${place}/ply-abc2/work.txt`, 'mine\n');
    sh(repo, 'worktree', 'add', '-q', '-b', 'pleiad/ply-abc3', `${place}/ply-abc3`);
    sh(repo, 'worktree', 'add', '-q', '-b', 'pleiad/ply-abc4', `${place}/ply-abc4`);
    await fs.writeFile(`${place}/ply-abc4/a.txt`, 'uncommitted\n');
    sh(repo, 'worktree', 'add', '-q', '-b', 'pleiad/ply-abc5', `${place}/ply-abc5`);
    await fs.writeFile(`${place}/ply-abc5/c.txt`, 'c\n');
    sh(`${place}/ply-abc5`, 'add', '-A'); sh(`${place}/ply-abc5`, 'commit', '-q', '-m', 'local only');
    await fs.writeFile(`${place}/loose-note.txt`, 'written next to the worktrees\n');
    const found = await wts.discover({ repoDirs: [repo] });
    const ids = found.map((s) => s.id).sort();
    t.ok('台帳の外の ply-xxxx を拾い直す（登録の有無も）', ['ply-abc1', 'ply-abc2', 'ply-abc3', 'ply-abc4', 'ply-abc5'].every((id) => ids.includes(id))
      && found.find((s) => s.id === 'ply-abc3')?.registered === true && found.find((s) => s.id === 'ply-abc1')?.registered === false, JSON.stringify(found));
    t.ok('作業のメモの置き場（<id>.tmp）は台帳の外に数えない', !ids.some((id) => id.endsWith('.tmp')));
    const report = await wts.reconcile();
    await wts.sweep();
    t.ok('突き合わせ・自動の片付けでは台帳の外を消さない（作ったばかりのものは、取り込み済み・変更なしでも 3 日は残る。消す条件は worktrees-strays）', report.strays.includes('ply-abc1')
      && await exists(`${place}/ply-abc1/sub/left.txt`) && await exists(`${place}/ply-abc3`) && await exists(`${place}/loose-note.txt`), JSON.stringify(report.strays));
    t.ok('置き場の直下のファイルは数だけ記録に残し、消さない', (await readLog(dataDir)).some((e) => e.ev === 'stray-files' && e.count >= 1) && await exists(`${place}/loose-note.txt`));
    const r1 = await wts.cleanupStray('ply-abc1');
    t.ok('登録も .git も無い残り（消しかけて落ちた形）: 押せば消える', r1.action === 'removed' && !(await exists(`${place}/ply-abc1`)), JSON.stringify(r1));
    const r2 = await wts.cleanupStray('ply-abc2');
    t.ok('登録は無いが .git がある: 消さない', r2.action === 'kept' && r2.why === 'unregistered-git' && await exists(`${place}/ply-abc2/work.txt`), JSON.stringify(r2));
    const r3 = await wts.cleanupStray('ply-abc3');
    t.ok('登録があって変更も無い: 台帳に戻してふつうに片付ける（消える）', r3.action === 'removed' && !(await exists(`${place}/ply-abc3`)) && !(await branchTip(repo, 'pleiad/ply-abc3')), JSON.stringify(r3));
    const r4 = await wts.cleanupStray('ply-abc4');
    t.ok('登録があって未コミットの変更: 残し、台帳に戻す（adopted）', r4.action === 'kept' && await fs.readFile(`${place}/ply-abc4/a.txt`, 'utf8') === 'uncommitted\n' && (await wts.get('ply-abc4'))?.adopted === true, JSON.stringify(r4));
    const r5 = await wts.cleanupStray('ply-abc5');
    t.ok('登録があって手元だけのコミット: 残し、ブランチも残る', r5.action === 'kept' && await exists(`${place}/ply-abc5/c.txt`) && (await branchTip(repo, 'pleiad/ply-abc5')) != null, JSON.stringify(r5));

    // ---- 作った場所（root）が無い: 本体（repoDir）から git を呼ぶ。本体も無ければ触らない
    const rootless = await made('rootless');
    const ledgerFile = `${dataDir}/worktrees.json`;
    const ledger = JSON.parse(await fs.readFile(ledgerFile, 'utf8'));
    ledger.entries[rootless.id].root = `${scratch}/gone-root`;
    const ghostPath = `${scratch}/gone-repo.pleiad/ply-0bad`;
    ledger.entries['ply-0bad'] = { ...ledger.entries[rootless.id], id: 'ply-0bad', branch: 'pleiad/ply-0bad', repoDir: `${scratch}/gone-repo`, origin: `${scratch}/gone-repo`, root: `${scratch}/gone-root`, path: ghostPath, keptWhy: undefined };
    await fs.writeFile(ledgerFile, JSON.stringify(ledger, null, 2));
    const fresh = createWorktrees({ dataDir, graceMs: 0, retryMs: [1], backoffMs: [1, 1], sleep: async () => {}, prLookup: async () => ({ merged: false }) });
    const rr = await fresh.settle(rootless.id);
    t.ok('作った場所が無い: 本体から git を呼んで片付ける', rr.action === 'removed' && !(await exists(rootless.path)), JSON.stringify(rr));
    t.ok('本体から呼んだことを記録に残す', (await readLog(dataDir)).some((e) => e.ev === 'root-fallback' && e.id === rootless.id));
    const ghost = await fresh.settle('ply-0bad');
    t.ok('本体も無い（ドライブが外れている）: 触らず残す', ghost.action === 'kept' && ghost.why === 'root-missing' && (await fresh.get('ply-0bad')) != null, JSON.stringify(ghost));

    // ---- 突き合わせ: 1 つの項目が投げても、ほかの項目は進む
    // 台帳を書き換えた後なので、読み直した側（fresh）で作る（前の側は古い台帳を覚えている）
    const gone = (await fresh.create({ cwd: repo, sessionId: 'gone' })).entry;
    sh(repo, 'worktree', 'remove', '--force', gone.path);
    const ledger2 = JSON.parse(await fs.readFile(ledgerFile, 'utf8'));
    ledger2.entries = { 'ply-dead': { ...ledger2.entries[gone.id], id: 'ply-dead', branch: 'pleiad/ply-dead', path: `${place}/ply-dead`, root: `${scratch}/boom-root` }, ...ledger2.entries };
    await fs.writeFile(ledgerFile, JSON.stringify(ledger2, null, 2));
    const throwing = { ...fs, stat: (p, ...a) => { if (String(p).includes('boom-root')) throw new Error('injected'); return fs.stat(p, ...a); } };
    const fragile = createWorktrees({ dataDir, graceMs: 0, retryMs: [1], backoffMs: [1, 1], sleep: async () => {}, io: throwing, prLookup: async () => ({ merged: false }) });
    const rep = await fragile.reconcile();
    t.ok('1 つの項目の失敗（reconcile-failed）で、ほかの突き合わせを止めない', rep.failed.includes('ply-dead') && rep.dropped.includes(gone.id)
      && (await readLog(dataDir)).some((e) => e.ev === 'reconcile-failed' && e.id === 'ply-dead'), JSON.stringify(rep));
    t.ok('突き合わせは、残している作業場所（未コミット・手元だけのコミット）を外さない', (await fragile.get('ply-abc4')) != null && (await fragile.get('ply-abc5')) != null
      && await exists(`${place}/ply-abc4/a.txt`) && await exists(b1.path));

    // ---- 終わった委譲の子の会話を全部戻す（今の子だけでなく、任せ直す前の子も）。人の会話・走っている子は戻さない
    const sessions = new Map([['child-old', { delegation: { taskId: 't-old' } }], ['child-now', { delegation: { taskId: 't-now' } }], ['human', { title: '人' }]]);
    const tasks = [{ taskId: 't-old', status: 'running' }, { taskId: 't-now', status: 'done', sessionId: 'child-now' }];
    const store = {
      getAll: async () => Object.fromEntries([...sessions].map(([k, v]) => [k, { ...v }])),
      get: async (id) => sessions.get(id) ?? {},
      recordChange: async (id, change) => { sessions.set(id, { ...(sessions.get(id) ?? {}), cwd: change.to }); },
      setSessionData: async (id, key, value) => { sessions.set(id, { ...(sessions.get(id) ?? {}), [key]: value }); },
    };
    const host = createWorktreeHost({ dataDir: `${scratch}/host-data`, store, turns: () => new Map(), getTask: (id) => tasks.find((x) => x.taskId === id),
      worktreeOptions: { graceMs: 0, retryMs: [1], prLookup: async () => ({ merged: false }) } });
    const child = await host.createForTask({ cwd: repo, owner: 'parent', taskId: 't-now', sessionId: 'child-now' });
    for (const id of ['child-old', 'child-now', 'human']) sessions.set(id, { ...sessions.get(id), cwd: child.entry.path });
    await host.sweep();
    t.ok('人の会話の cwd が中にある: 消さない（人の会話は戻さない）', await exists(child.entry.path) && sessions.get('human').cwd === child.entry.path);
    sessions.set('human', { title: '人', cwd: repo });
    await host.sweep();
    t.ok('任せ直す前の子がまだ走っている: 消さない（その会話は戻さない）', await exists(child.entry.path) && sessions.get('child-old').cwd === child.entry.path);
    tasks[0].status = 'done';
    await host.sweep();
    t.ok('終わった子の会話はすべて元の場所へ戻して消す', !(await exists(child.entry.path)) && sessions.get('child-old').cwd !== child.entry.path && sessions.get('child-now').cwd !== child.entry.path,
      JSON.stringify(Object.fromEntries(sessions)));
  } finally {
    git.setReadTimeout(null);
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}
