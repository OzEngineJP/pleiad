// worktree を会話・委譲・画面につなぐ層（core/worktree-host.mjs）。
// ぶつかりの判定（書き込みの範囲だけ・別のルート・圧縮・自分）・委譲の isolate 指定の判定・
// 子の完了時の状態と片付け・準備中の子を片付けない・残っている worktree の絞り込み・会話の cwd を戻す。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as git from '../../core/git-info.mjs';
import { createWorktreeHost, writesScope } from '../../core/worktree-host.mjs';

export const name = 'worktree-host';
export const title = 'worktree の層: ぶつかりの判定・委譲で分けるか・子の完了と片付け・準備中は消さない・残りの絞り込み・cwd を戻す（一時リポジトリ）';

const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();
const exists = (p) => fs.stat(p).then(() => true, () => false);
const slash = (p) => p.replaceAll('\\', '/');

const modes = { default: { scope: 'workspace', autonomy: 'ask' }, plan: { scope: 'readonly', autonomy: 'ask' }, full: { scope: 'full', autonomy: 'never' } };
const turn = (sessionId, cwd, mode = 'default', extra = {}) => ({ info: { sessionId, cwd, mode }, key: sessionId, backend: { modes: () => modes }, ...extra });

export default async function (t) {
  const scratch = slash(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-wth-'))));
  try {
    const repo = `${scratch}/repo`, other = `${scratch}/other`, plain = `${scratch}/plain`;
    for (const dir of [repo, other]) {
      await fs.mkdir(dir, { recursive: true });
      sh(dir, 'init', '-q', '-b', 'main');
      await fs.writeFile(`${dir}/a.txt`, 'a\n');
      sh(dir, 'add', '.'); sh(dir, 'commit', '-q', '-m', 'first');
    }
    await fs.mkdir(plain);

    // ---- 台所の身代わり
    const sessions = new Map([['s-title', { title: 'リリースノートの下書き' }], ['s-child', { title: '子', delegation: { taskId: 'x' } }]]);
    const listeners = new Set();
    const save = (id, session) => {
      if (session) sessions.set(id, session);
      else sessions.delete(id);
      for (const listener of listeners) listener(id, session);
    };
    let allReads = 0;
    const store = {
      getAll: async () => { allReads++; return Object.fromEntries(sessions); },
      onSessionSaved: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      get: async (id) => sessions.get(id) ?? {},
      recordChange: async (id, change) => { const s = sessions.get(id) ?? {}; sessions.set(id, { ...s, cwd: change.to, history: [...(s.history ?? []), change] }); },
      setSessionData: async (id, key, value) => { sessions.set(id, { ...(sessions.get(id) ?? {}), [key]: value }); },
    };
    const turns = new Map();
    let taskRows = [];
    const emitted = [];
    let beforeGuard;
    const io = { ...fs, writeFile: async (file, data, options) => {
      if (beforeGuard && Object.values(JSON.parse(data).entries).some(row => row.state === 'removing')) beforeGuard();
      return fs.writeFile(file, data, options);
    } };
    const host = createWorktreeHost({ dataDir: `${scratch}/data`, store, turns: () => turns,
      activeTasks: () => taskRows.filter(r => ['queued', 'running', 'cancelling'].includes(r.status) || r.pendingMessages > 0),
      getTask: id => taskRows.find(r => r.taskId === id), emit: (e) => emitted.push(e),
      reason: (key) => ({ reasonKey: key }), worktreeOptions: { graceMs: 0, retryMs: [1], io } });

    t.ok('書き込みの範囲の判定: workspace 以上だけ（読むだけは違う）', writesScope(modes.default) && writesScope(modes.full) && !writesScope(modes.plan));

    // ---- ぶつかり
    turns.set('s-title', turn('s-title', repo));
    const c1 = await host.check({ sessionId: 'new', cwd: repo });
    t.ok('同じリポジトリで書き込みのターン: 別の会話の題が出る', c1.git && c1.canSplit && c1.conflicts.length === 1 && c1.conflicts[0].title === 'リリースノートの下書き' && c1.conflicts[0].child === false, JSON.stringify(c1));
    t.ok('自分のターンは数えない', (await host.check({ sessionId: 's-title', cwd: repo })).conflicts.length === 0);
    t.ok('読むだけの会話（writes: false）には何も出さない', (await host.check({ sessionId: 'new', cwd: repo, writes: false })).conflicts.length === 0);
    turns.set('s-title', turn('s-title', repo, 'plan'));
    t.ok('読むだけのモードのターンは書き手に数えない', (await host.check({ sessionId: 'new', cwd: repo })).conflicts.length === 0);
    turns.set('s-title', turn('s-title', repo, 'default', { compactTrigger: 'manual' }));
    t.ok('圧縮のターンは数えない', (await host.check({ sessionId: 'new', cwd: repo })).conflicts.length === 0);
    turns.set('s-title', turn('s-title', other));
    t.ok('別のリポジトリのターンは数えない', (await host.check({ sessionId: 'new', cwd: repo })).conflicts.length === 0);
    turns.set('s-child', turn('s-child', `${repo}/..`.replace(/\/[^/]+\/\.\.$/, '')));
    turns.delete('s-child');
    turns.set('s-child', turn('s-child', repo, 'full'));
    const c2 = await host.check({ sessionId: 'new', cwd: repo });
    t.ok('委譲の子のターンも書き手（child の印）', c2.conflicts.length === 1 && c2.conflicts[0].sessionId === 's-child' && c2.conflicts[0].child === true);
    t.ok('git でない場所は何も出さない', (await host.check({ sessionId: 'new', cwd: plain })).git === false);
    turns.clear();

    // ---- 明示的に作る・worktree の中では重ねて作らない
    const split = await host.split({ cwd: repo, sessionId: 's-a' });
    t.ok('分ける: 公開の形（id・ブランチ・場所・元）と cwd', split.ok && split.entry.branch === `pleiad/${split.entry.id}` && split.cwd === split.entry.path && split.entry.origin === repo && !('base' in split.entry), JSON.stringify(split));
    const inside = await host.check({ sessionId: 's-a', cwd: split.cwd });
    t.ok('分けた先では current・もう分けない・conflicts なし', inside.current?.id === split.entry.id && inside.canSplit === false && inside.conflicts.length === 0);
    t.ok('worktree の中からは分けられない（already-split）', (await host.split({ cwd: split.cwd })).reason === 'already-split');
    // ---- 会話の cwd を戻す（消すとき）・予約の外し方
    sessions.set('s-a', { cwd: split.cwd, backend: 'fake', model: 'm', effort: '', nextSettings: { backend: 'fake', model: 'm', effort: '', cwd: split.cwd } });
    await host.release(split.entry, ['s-a']);
    t.ok('消す前の戻し: cwd を元の場所へ（変更履歴に残す・イベント）', sessions.get('s-a').cwd === repo && sessions.get('s-a').history.at(-1).field === 'cwd' && sessions.get('s-a').history.at(-1).by === 'ply' && sessions.get('s-a').history.at(-1).reasonKey === 'worktreeBack'
      && emitted.some((e) => e.type === 'cwd' && e.sessionId === 's-a' && e.cwd === repo));
    t.ok('予約の cwd だけを外す（ほかに変える物が無ければ予約ごと消える）', sessions.get('s-a').nextSettings === null && emitted.some((e) => e.type === 'nextSettings' && e.sessionId === 's-a' && e.nextSettings === null));
    sessions.set('s-b', { cwd: repo, backend: 'fake', model: 'm', effort: '', nextSettings: { backend: 'fake', model: 'other-model', effort: '', cwd: split.cwd } });
    await host.release(split.entry, ['s-b']);
    t.ok('モデルを変える予約が一緒なら、cwd だけを外して残す', sessions.get('s-b').nextSettings?.model === 'other-model' && !('cwd' in sessions.get('s-b').nextSettings));
    sessions.delete('s-a'); sessions.delete('s-b');
    t.ok('使っていなければ片付く', (await host.worktrees.settle(split.entry.id)).action === 'removed');

    // ---- 委譲で分けるか
    const decide = (args = {}) => host.decideIsolation({ cwd: repo, ...args });
    t.ok('isolate 省略と false は、書き手が居ても worktree を作らない',
      (await decide()).isolate === false && (await decide({ isolate: false })).isolate === false);
    turns.set('human', turn('human', repo));
    t.ok('同じリポジトリの別の会話が書き込み中でも、省略時は作らない', (await decide()).isolate === false);
    turns.clear();
    t.ok('並列で省略しても worktree を作らない', (await Promise.all([decide(), decide(), decide()])).every((r) => r.isolate === false));
    t.ok('isolate: true は、書き手がいなくても worktree を作る', (await decide({ isolate: true })).isolate === true);
    t.ok('git でない場所では isolate: true でも作らない', (await decide({ isolate: true, cwd: plain })).why === 'not-git');

    // ---- 子の作業場所: 準備中・完了・片付け
    const prepared = await host.createForTask({ cwd: repo, owner: 'owner', taskId: 'task-1' });
    t.ok('子の作業場所: 専用ブランチ・cwd', prepared.ok && prepared.cwd === prepared.entry.path
      && /^pleiad-[0-9a-f]{4}$/.test(prepared.entry.id) && prepared.entry.branch === `pleiad/${prepared.entry.id}`
      && sh(prepared.cwd, 'branch', '--show-current') === prepared.entry.branch);
    t.ok('子を台帳に載せる前（準備中）は、片付けの掃除でも消えない（task:starting）', (await host.sweep()).every((x) => x.action !== 'removed' || x.id !== prepared.entry.id) && (await exists(prepared.entry.path)));
    taskRows = [{ taskId: 'task-1', status: 'running', cwd: prepared.cwd, sessionId: 'child-1', pendingMessages: 0 }];
    sessions.set('child-1', { cwd: prepared.cwd });
    t.ok('走っている子が居る間は消えない', (await host.worktrees.settle(prepared.entry.id)).why === 'busy');
    await fs.writeFile(`${prepared.cwd}/w.txt`, 'x\n');
    sh(prepared.cwd, 'add', '.'); sh(prepared.cwd, 'commit', '-q', '-m', 'child');
    await fs.writeFile(`${prepared.cwd}/w2.txt`, 'y\n');
    const state1 = await host.taskState({ id: prepared.entry.id });
    t.ok('子の作業場所の状態: 未取り込み・ファイル数・場所・元', state1.state === 'unmerged' && state1.files === 2 && state1.ahead === 1 && state1.dirty === 1 && state1.origin === repo && state1.path === prepared.entry.path, JSON.stringify(state1));
    const done1 = await host.taskDone({ taskId: 'task-1', sessionId: 'child-1', worktree: { id: prepared.entry.id } });
    t.ok('完了: 自分（走っている印の子）に止められず、変更があれば残す（片付けていない）', done1.state === 'unmerged' && done1.removed === false && (await exists(prepared.entry.path)));
    t.ok('完了で残したときも、子の会話の cwd は戻さない（取り込みの間に追加の指示が来ても同じ場所）', sessions.get('child-1').cwd === prepared.cwd);
    // 残りの絞り込み
    taskRows = [{ taskId: 'task-1', status: 'completed', cwd: prepared.cwd, sessionId: 'child-1', pendingMessages: 0 }];
    sessions.set('owner', { title: '依頼元' });
    const left = await host.leftovers({ cwd: repo });
    t.ok('残っている worktree: 子の分（取り込みを頼む相手は依頼元）・ファイル名・ファイル数', left.length === 1 && left[0].id === prepared.entry.id && left[0].purpose === 'task' && left[0].mergeSessionId === 'owner' && left[0].files === 2 && left[0].fileNames.sort().join() === 'w.txt,w2.txt', JSON.stringify(left));
    sessions.delete('owner');
    const orphan = await host.leftovers({ cwd: repo });
    t.ok('依頼元の会話を消したworktree も残りに出し、取り込みを頼む相手は無し（null）', orphan.length === 1 && orphan[0].id === prepared.entry.id && orphan[0].mergeSessionId === null, JSON.stringify(orphan));
    sessions.set('owner', { title: '依頼元' });
    t.ok('今いる場所は出さない', (await host.leftovers({ cwd: prepared.cwd })).length === 0);
    t.ok('別のリポジトリの分は出さない', (await host.leftovers({ cwd: other })).length === 0);
    taskRows = [{ taskId: 'task-1', status: 'running', cwd: prepared.cwd, sessionId: 'child-1', pendingMessages: 0 }];
    const busyLeft = await host.leftovers({ cwd: repo });
    t.ok('走っているものは消せない理由（使用中）と一緒に出す', busyLeft.length === 1 && busyLeft[0].id === prepared.entry.id && busyLeft[0].reason === 'busy' && busyLeft[0].canRetry === false, JSON.stringify(busyLeft));
    taskRows = [{ taskId: 'task-1', status: 'completed', cwd: prepared.cwd, sessionId: 'child-1', pendingMessages: 0 }];
    const trace = `${scratch}/sweep-git.log`;
    const prevTrace = process.env.GIT_TRACE;
    process.env.GIT_TRACE = trace;
    try {
      for (const pass of ['first', 'repeat']) {
        allReads = 0;
        await fs.writeFile(trace, '');
        const result = await host.sweep();
        const commands = (await fs.readFile(trace, 'utf8')).split('\n').filter(line => line.includes('built-in: git ') && !line.includes('for-each-ref'));
        const counts = JSON.stringify({ pass, allReads, git: commands.length });
        t.ok('片付けは会話一覧を一度読む', allReads === 1, counts);
        t.ok('片付けは項目ごとに一度だけ判定する', result.filter(row => row.id === prepared.entry.id).length === 1 && result.find(row => row.id === prepared.entry.id)?.kind === 'unmerged', JSON.stringify(result.map(({ id, kind, why }) => ({ id, kind, why }))));
        if (pass === 'repeat') {
          t.ok('変わっていない未取り込みの場所を点検し直さない', commands.length === 0, counts);
        }
      }
    } finally {
      if (prevTrace === undefined) delete process.env.GIT_TRACE;
      else process.env.GIT_TRACE = prevTrace;
    }
    // 取り込んだ（元のブランチへ）→ 掃除で消え、子の会話の cwd は元の場所に戻る
    await fs.rm(`${prepared.cwd}/w2.txt`);
    sh(repo, 'merge', '-q', '--no-ff', '-m', 'merge', prepared.entry.branch);
    beforeGuard = () => save('new-session', { nextSettings: { cwd: prepared.cwd } });
    const reserved = (await host.sweep()).find(row => row.id === prepared.entry.id);
    t.ok('点検のあとで新しい会話に予約された作業場所は消さない', reserved?.why === 'attached' && await exists(prepared.entry.path));
    beforeGuard = null;
    save('new-session');
    await host.sweep();
    t.ok('取り込み済みなら、掃除で消える（終わったタスクの子の会話の cwd を元の場所へ戻してから）', !(await exists(prepared.entry.path)) && !(await host.worktrees.get(prepared.entry.id)) && sessions.get('child-1').cwd === repo);
    // 準備に失敗した子: 片付ける
    const failed = await host.createForTask({ cwd: repo, owner: 'owner', taskId: 'task-2' });
    t.ok('準備に失敗した子の作業場所は abandon で片付く（準備中の印を外して）', (await host.abandon(failed.entry.id)).action === 'removed' && !(await exists(failed.entry.path)));
    // 完了の状態: 変更の無い子は消える
    const empty = await host.createForTask({ cwd: repo, owner: 'owner', taskId: 'task-3' });
    taskRows = [{ taskId: 'task-3', status: 'running', cwd: empty.cwd, sessionId: 'child-3', pendingMessages: 0 }];
    sessions.set('child-3', { cwd: empty.cwd });
    const done3 = await host.taskDone({ taskId: 'task-3', sessionId: 'child-3', worktree: { id: empty.entry.id } });
    t.ok('変更の無い子は完了で消え、状態は「変更なし」・子の会話の cwd は元の場所へ', done3.state === 'empty' && done3.removed === true && sessions.get('child-3').cwd === repo && !(await exists(empty.entry.path)));
    t.ok('もう無い作業場所の状態は gone', (await host.taskState({ id: empty.entry.id, branch: empty.entry.branch })).state === 'gone');

    // ---- 退避と作り直し
    const arch = await host.createForTask({ cwd: repo, owner: 'owner', taskId: 'task-4' });
    taskRows = [{ taskId: 'task-4', status: 'completed', cwd: arch.cwd, sessionId: 'child-4', pendingMessages: 0 }];
    sessions.set('child-4', { cwd: arch.cwd });
    await fs.writeFile(`${arch.cwd}/draft.txt`, 'draft\n');
    const archived = await host.archive(arch.entry.id);
    t.ok('子の分の退避: 子の会話の cwd も戻してから消える', archived.action === 'removed' && sessions.get('child-4').cwd === repo && !(await exists(arch.entry.path)), JSON.stringify(archived));
    const back = await host.restore({ cwd: repo, ref: archived.ref });
    t.ok('作り直し: 元の種類（子）・元のタスク・内容が戻る', back.ok && (await fs.readFile(`${back.cwd}/draft.txt`, 'utf8')).trim() === 'draft' && back.entry.purpose === 'task' && back.entry.taskId === 'task-4', JSON.stringify(back));
    t.ok('作り直しは退避の ref だけ（ほかの ref は断る）', (await host.restore({ cwd: repo, ref: 'refs/heads/main' })).ok === false);
    await host.archive(back.entry.id);

    // ---- ターンの終わり（touched）: 触った作業場所だけを見る。台帳に当たらなければ会話の一覧も読まず、git も起こさない
    {
      const tx = await host.split({ cwd: repo, sessionId: 's-tx' });
      const ty = await host.split({ cwd: repo, sessionId: 's-ty' });
      const tz = await host.split({ cwd: repo, sessionId: 's-tz' });
      const tracePath = `${scratch}/touched-git.log`;
      const prevTrace = process.env.GIT_TRACE;
      process.env.GIT_TRACE = tracePath;
      const gitCount = async () => (await fs.readFile(tracePath, 'utf8')).split('\n').filter(line => line.includes('built-in: git ')).length;
      try {
        await fs.writeFile(tracePath, '');
        allReads = 0;
        const none = await host.sweep({ touched: [{ sessionId: 'nobody', cwd: plain }, { sessionId: 'nobody-2' }, null] });
        t.ok('触った場所が台帳に無ければ、何も返さず・会話の一覧も読まず・git も起こさない', none.length === 0 && allReads === 0 && (await gitCount()) === 0
          && (await exists(tx.entry.path)) && (await exists(ty.entry.path)) && (await exists(tz.entry.path)), JSON.stringify({ none, allReads, git: await gitCount() }));
        const emptyList = await host.sweep({ touched: [] });
        t.ok('触った場所の配列が空なら、何も見ない（全部の片付けにはならない）', emptyList.length === 0 && allReads === 0 && (await gitCount()) === 0 && (await exists(tz.entry.path)));
        const byCwd = await host.sweep({ touched: [{ sessionId: 'someone', cwd: `${tx.entry.path}/src` }] });
        t.ok('cwd が作業場所の中なら、その作業場所だけを片付ける（ほかの変更なしの場所は触らない）', byCwd.length === 1 && byCwd[0].id === tx.entry.id && byCwd[0].action === 'removed'
          && !(await exists(tx.entry.path)) && (await exists(ty.entry.path)) && (await exists(tz.entry.path)), JSON.stringify(byCwd));
        const bySession = await host.sweep({ touched: [{ sessionId: 's-ty', cwd: plain }] });
        t.ok('その会話の作業場所（sessionId）だけを片付ける', bySession.length === 1 && bySession[0].id === ty.entry.id && bySession[0].action === 'removed' && !(await exists(ty.entry.path)) && (await exists(tz.entry.path)), JSON.stringify(bySession));
        const child = await host.createForTask({ cwd: repo, owner: 'owner-x', taskId: 'task-p' });
        taskRows = [{ taskId: 'task-p', status: 'completed', cwd: child.cwd, sessionId: 'child-p', pendingMessages: 0 }];
        sessions.set('child-p', { cwd: child.cwd });
        const byParent = await host.sweep({ touched: [{ sessionId: 'owner-x', cwd: repo }] });
        t.ok('依頼元の会話（parentSessionId）が触ったターンで、その子の作業場所を片付ける（子の cwd は元へ）', byParent.length === 1 && byParent[0].id === child.entry.id && byParent[0].action === 'removed'
          && !(await exists(child.entry.path)) && sessions.get('child-p').cwd === repo && (await exists(tz.entry.path)), JSON.stringify(byParent));
        allReads = 0;
        const plainTurn = await host.sweep({ touched: [{ sessionId: 's-tz', cwd: plain }] });
        t.ok('触った場所の片付けも、会話の一覧は 1 回だけ読む', plainTurn.length === 1 && plainTurn[0].id === tz.entry.id && allReads === 1, JSON.stringify({ plainTurn, allReads }));
      } finally {
        if (prevTrace === undefined) delete process.env.GIT_TRACE;
        else process.env.GIT_TRACE = prevTrace;
      }
      sessions.delete('child-p');
      taskRows = [];
    }

    // ---- cwd の git ルートは覚える（check・writers が同じ場所を何度も尋ねても git rev-parse は 1 本）
    {
      let clock = 5_000_000;
      const lookups = [];
      const memoTurns = new Map([['m1', turn('m1', repo)], ['m2', turn('m2', repo, 'full')]]);
      const memoHost = createWorktreeHost({ dataDir: `${scratch}/data-memo`, store, turns: () => memoTurns, now: () => clock,
        repoInfo: async (cwd) => { lookups.push(cwd); return git.repoInfo(cwd); }, worktreeOptions: { graceMs: 0, retryMs: [1] } });
      const first = await memoHost.check({ sessionId: 'new', cwd: repo });
      await memoHost.check({ sessionId: 'new', cwd: repo });
      await memoHost.check({ sessionId: 'another', cwd: repo });
      await memoHost.repoOf(repo);
      t.ok('同じ cwd を check・writers・repoOf で何度尋ねても、git のルートの問い合わせは 1 回', first.git && first.conflicts.length === 2 && lookups.length === 1, JSON.stringify({ lookups, first }));
      clock += 4 * 60_000;
      await memoHost.check({ sessionId: 'new', cwd: repo });
      t.ok('見つかった答えは数分覚える（4 分後も問い合わせない）', lookups.length === 1, JSON.stringify(lookups));
      clock += 2 * 60_000;
      await memoHost.check({ sessionId: 'new', cwd: repo });
      t.ok('覚える間（5 分）を過ぎたら、もう一度尋ねる', lookups.length === 2, JSON.stringify(lookups));
      await memoHost.check({ sessionId: 'new', cwd: plain });
      await memoHost.check({ sessionId: 'new', cwd: plain });
      t.ok('git 管理外の答えも、短い間は覚える（3 秒の中では 1 回）', lookups.filter(cwd => cwd === plain).length === 1, JSON.stringify(lookups));
      clock += 3_001;
      await memoHost.check({ sessionId: 'new', cwd: plain });
      t.ok('git 管理外の答えは 3 秒で捨てる（git init をすぐ拾う）', lookups.filter(cwd => cwd === plain).length === 2, JSON.stringify(lookups));
    }

    // ---- 消せない子の作業場所: 失敗した直後のものを試し直さない
    let removeCalls = 0;
    const heldRows = [];
    const heldHost = createWorktreeHost({ dataDir: `${scratch}/data-held`, store, turns: () => new Map(), getTask: id => heldRows.find(r => r.taskId === id),
      worktreeOptions: { graceMs: 0, retryMs: [], remove: async () => { removeCalls++; return { ok: false, busy: true, error: 'probe: EPERM' }; } } });
    const stuck = await heldHost.createForTask({ cwd: repo, owner: 'owner', taskId: 'task-held' });
    heldRows.push({ taskId: 'task-held', status: 'completed', cwd: stuck.cwd, sessionId: 'child-held', pendingMessages: 0 });
    await heldHost.sweep();
    const afterFirst = removeCalls;
    await heldHost.sweep();
    t.ok('消せなかった子の作業場所は、1 回の掃除で 1 度だけ試し、続く掃除では間を空ける', afterFirst === 1 && removeCalls === 1, JSON.stringify({ afterFirst, removeCalls }));
    await fs.rm(stuck.entry.path, { recursive: true, force: true }).catch(() => {});
    sh(repo, 'worktree', 'prune');
  } finally {
    await fs.rm(`${scratch}/repo.pleiad`, { recursive: true, force: true }).catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
