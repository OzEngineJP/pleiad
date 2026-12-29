// ホストに任せたタスクの写し（agent-tasks の host の行。docs/specs/host.md）の台帳の規則。
//   - adopt: ホストの便りの taskId は形を確かめ、手元のタスクと同じ ID・__proto__ は受けない。最初から終わっている行は完了通知を送らない（戻りで知らせ済み）
//   - mirror: ホストの状態をそのまま写し、終わったら完了通知の対象にする。止める予定（cancelPending）の間は、ホストの running で止めた状態を戻さない
//   - 止める: 応答しないホストは短い待ちで切り上げて「止める予定」に残し、会話の中断は並列に止める（ホストごとに直列で待たない）
//   - 追えなくなった（hostLost）行にホストの便りが戻れば、ホストの状態に戻して完了通知もやり直す
//   - descendants: 任された子の子孫（孫・ひ孫）の行を辿れる
//   - 端末側の取り込み（remote-delegation。橋は身代わり）: オフライン中の止めるを、つながり直して送る・ホストが許可を切れば理由付きで終え、戻れば sync で復帰・
//     ホストが知らない ID は sync の答えで終える・任せる設定を切る／ホストを消すと写しを理由付きで終える・質問と「ホストの画面で答える」承認の中継
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registry } from '../../core/ops/index.mjs';
import { createSecretMasker } from '../../core/secret-mask.mjs';
import { setBeforeCut } from '../../web/before-cut.mjs';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { createRemoteDelegation } from '../../core/remote-delegation.mjs';
import { normalizeRequester } from '../../core/remote/agent-protocol.mjs';
import { parseBeat } from '../../core/brain/answer.mjs';
import { hookedTaskStorage } from '../lib/task-storage.mjs';

export const name = 'agent-tasks-remote';
export const title = 'ホストに任せたタスクの写し: adopt の検査・mirror の規則・止める予定・並列の中断・追えなくなった行の復帰・子孫';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ID = n => `ply-task-${String(n).padStart(8, '0')}-0000-0000-0000-000000000000`;

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-task-remote-'));
  const hooked = hookedTaskStorage(dir, {});
  const cancelCalls = [], delivered = [], deliveryIds = new Map();
  let cancelBehavior = () => Promise.resolve(true);
  let seq = 0;
  const manager = await createAgentTasks({
    taskStorage: hooked.taskStorage, dataDir: dir, log: () => {}, silenceMinutes: 0, commandMinutes: 0,
    prepare: async (_owner, a) => ({ sessionId: `child-${++seq}`, backend: a.backend }),
    execute: async () => ({ outcome: 'ok', text: 'x' }),
    ready: async () => true,
    deliver: async tasks => {
      for (const { taskId, noticeId } of tasks) {
        delivered.push(taskId);
        deliveryIds.set(taskId, noticeId);
      }
      return 'ok';
    },
    cancelHost: async row => { cancelCalls.push(row.taskId); return cancelBehavior(row); },
  });
  const adopt = (n, extra = {}) => manager.adopt({ taskId: ID(n), parentSessionId: 'parent', host: { hostId: 'h1', name: 'desk' }, title: `t${n}`, task: 'do', status: 'running', ...extra }, 'ja');
  try {
    // ---- adopt の検査
    const rejects = async p => p.then(() => null, e => e);
    t.ok('adopt: 委譲番号の形でない taskId（__proto__・短い・手元の形でない）は受けない',
      (await Promise.all(['__proto__', 'constructor', 'x', 'ply-task-zzz', 'pleiad-task-zzz', ID(1) + 'x'].map(id => rejects(manager.adopt({ taskId: id, parentSessionId: 'p', host: { hostId: 'h1', name: 'd' }, status: 'running' }, 'ja'))))).every(Boolean));
    await adopt(1);
    const newId = ID(1).replace('ply-task-', 'pleiad-task-');
    await adopt(1, { taskId: newId, status: 'completed' });
    t.ok('adopt: 末尾が同じ新旧の番号は別の委譲として扱う',
      manager.get(ID(1)).status === 'running' && manager.get(newId).status === 'completed');
    t.ok('adopt: 同じ taskId は 2 度入れない（既にある行を返さず断る）', Boolean(await rejects(adopt(1))));
    const local = await manager.call('parent', 'pleiad_delegate', { backend: 'fake', task: 'local', title: 'local' });
    t.ok('ローカルの委譲には新番号を発行する', local.taskId.startsWith('pleiad-task-'));
    t.ok('adopt: 手元のタスクと同じ ID は受けない', Boolean(await rejects(manager.adopt({ taskId: local.taskId, parentSessionId: 'parent', host: { hostId: 'h1', name: 'd' }, status: 'running' }, 'ja'))));
    await adopt(2, { status: 'completed', result: 'done' });
    t.ok('adopt: 最初から終わっている行は完了通知を送らない（read）', manager.get(ID(2)).notification === 'read');
    const worktreeUser = n => manager.worktreeUsers().some(row => row.taskId === ID(n));
    t.ok('worktree の使用中判定には、実行中のタスクだけが載る', worktreeUser(1) && !worktreeUser(2));
    await manager.mirror(ID(2), { hostPendingMessages: 1 });
    t.ok('終了したタスクも、未送信のメッセージがあれば worktree を使っている', worktreeUser(2));
    await manager.mirror(ID(2), { hostPendingMessages: 0 });
    t.ok('未送信のメッセージがなくなれば使用中の一覧から外れる', !worktreeUser(2));

    // ---- mirror: 終わったら完了通知の対象に
    await adopt(3);
    await manager.mirror(ID(3), { status: 'completed', result: 'R' });
    await sleep(700);
    t.ok('mirror: 終わった状態を写し、完了通知を届ける（sent）', manager.get(ID(3)).status === 'completed' && manager.get(ID(3)).notification === 'sent' && delivered.includes(ID(3)));
    t.ok('mirror: ホストの行は動いている数に入らない（busy は通知が済めば false）', manager.busy === false);

    const firstNotice = deliveryIds.get(ID(3));
    await manager.mirror(ID(3), { status: 'running' });
    await manager.mirror(ID(3), { status: 'stopUnconfirmed', error: 'unconfirmed' });
    t.ok('mirror: ホストで停止未確認の間は完了通知を出さない', manager.get(ID(3)).notification === 'none');
    await manager.mirror(ID(3), { status: 'completed', result: '次の結果', error: null });
    await sleep(700);
    const nextNotice = deliveryIds.get(ID(3));
    t.ok('mirror: 同じタスクの次の結果は別の配送 ID で届ける',
      manager.get(ID(3)).notification === 'sent' && firstNotice && nextNotice && nextNotice !== firstNotice
      && delivered.filter(id => id === ID(3)).length === 2);

    // ---- 止める予定
    await adopt(4);
    cancelBehavior = () => Promise.resolve(false);
    await manager.cancel(ID(4));
    t.ok('cancel: ホストへ届かなければ cancelled にして、止める予定（cancelPending）を残す', manager.get(ID(4)).status === 'cancelled' && manager.get(ID(4)).cancelPending === true);
    await manager.mirror(ID(4), { status: 'running', hostWaiting: true });
    t.ok('mirror: 止める予定の間は、ホストの running の便りで止めた状態を戻さない', manager.get(ID(4)).status === 'cancelled' && manager.get(ID(4)).notification === 'suppressed' && manager.get(ID(4)).cancelPending === true);
    await manager.mirror(ID(4), { cancelPending: null });
    t.ok('mirror: 予定を外すと（ホストへ届いた）外れる', manager.get(ID(4)).cancelPending === undefined);
    await adopt(5);
    cancelBehavior = () => Promise.resolve(false);
    await manager.cancel(ID(5));
    await manager.mirror(ID(5), { status: 'cancelled' });
    t.ok('mirror: ホストが cancelled を返せば、止める予定は外れる', manager.get(ID(5)).cancelPending === undefined && manager.get(ID(5)).status === 'cancelled');

    // ---- 応答しないホスト: 短い待ちで切り上げ、会話の中断は並列
    for (const n of [10, 11, 12, 13]) await adopt(n, { parentSessionId: 'parent2' });
    cancelBehavior = () => new Promise(() => {});   // 返事が来ない
    const t0 = Date.now();
    const stopped = await manager.cancelOwner('parent2');
    const took = Date.now() - t0;
    t.ok('cancelOwner: 応答しないホスト 4 件でも、待ちは直列の 4 倍にならず、短い上限（約 3 秒）で終わる', took < 6000 && stopped.length === 4, `${took}ms`);
    t.ok('cancelOwner: 届かなかった分は止める予定として残る', [10, 11, 12, 13].every(n => manager.get(ID(n)).cancelPending === true && manager.get(ID(n)).status === 'cancelled'));

    // ---- 追えなくなった行の復帰
    await adopt(20);
    await manager.mirror(ID(20), { status: 'failed', hostLost: true, error: 'lost' });
    await sleep(700);
    t.ok('追えなくなった行は失敗として終わる（通知は 1 回）', manager.get(ID(20)).status === 'failed' && manager.get(ID(20)).hostLost === true);
    await manager.mirror(ID(20), { status: 'completed', result: 'REAL' });
    await sleep(700);
    const back = manager.get(ID(20));
    t.ok('ホストの便りが戻れば、ホストの状態に戻り、完了通知もやり直す', back.status === 'completed' && back.result === 'REAL' && back.hostLost === undefined && back.notification === 'sent');

    // ---- 子孫
    cancelBehavior = () => Promise.resolve(true);
    const child = await manager.call('root', 'pleiad_delegate', { backend: 'fake', task: 'child', title: 'c' });
    const grand = await manager.call(child.sessionId, 'pleiad_delegate', { backend: 'fake', task: 'grand', title: 'g' });
    const great = await manager.call(grand.sessionId, 'pleiad_delegate', { backend: 'fake', task: 'great', title: 'gg' });
    const ids = manager.descendants([child.sessionId]).map(r => r.taskId).sort();
    t.ok('descendants: 会話が作った行の子孫（孫・ひ孫）まで辿れる。自分の行は含めない', ids.join() === [grand.taskId, great.taskId].sort().join());
    t.ok('descendants: 会話が無ければ空', manager.descendants([]).length === 0 && manager.descendants(['nope']).length === 0);

    // ---- 端末側の取り込み（橋は身代わり）
    {
      const handlers = { event: [], state: [], ready: [], hosts: [] };
      const requests = [], answers = [], syncs = [], opened = [], closed = [], updated = [];
      let online = true, nowHosts, respond = null, viewReply = () => ({ messages: [] });
      const bridge = {
        get hosts() { return nowHosts; },
        onEvent: f => { handlers.event.push(f); return () => {}; },
        onState: f => { handlers.state.push(f); return () => {}; },
        onReady: f => { handlers.ready.push(f); return () => {}; },
        onHosts: f => { handlers.hosts.push(f); return () => {}; },
        refresh: async () => {},
        request: async (hostId, op, args, requester) => { requests.push([op, args.taskId]); if (respond) return respond(op, args, requester); if (!online) throw Object.assign(new Error('offline'), { code: 'OFFLINE' }); return { ok: true }; },
        answer: async (hostId, msg) => { answers.push(msg); return { ok: true }; },
        sync: async (hostId, ids) => { syncs.push(ids); },
        view: async (hostId, taskId) => viewReply({ hostId, taskId }),
      };
      const host = (over = {}) => ({ hostId: 'h2', name: 'desk2', allowed: true, state: 'ready', ...over });
      nowHosts = [host()];
      let cardSeq = 0;
      const cards = { open: c => { const id = `card-${++cardSeq}`; opened.push({ id, ...c }); return id; }, close: (id, res) => closed.push([id, res]), update: (id, patch) => updated.push([id, patch]), online: () => {} };
      let rd;
      const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-task-remote2-'));
      const hooked2 = hookedTaskStorage(dir2, {});
      const mask = createSecretMasker();
      const m2 = await createAgentTasks({
        resultMasker: mask,
        taskStorage: hooked2.taskStorage, dataDir: dir2, log: () => {}, silenceMinutes: 0, commandMinutes: 0,
        prepare: async () => ({ sessionId: 'x', backend: 'fake' }), execute: async (_row, text) => ({ outcome: 'ok', text }), ready: async () => true, deliver: async () => 'ok',
        cancelHost: row => rd.cancelHost(row),
      });
      rd = createRemoteDelegation({ bridge, tasks: () => m2, agentT: (_l, key) => key, cards, locale: () => 'ja' });
      rd.start();
      const emit = (ev) => handlers.event.forEach(f => f('h2', ev));
      const setState = status => { nowHosts = [host({ state: status.state, allowed: status.allowed })]; handlers.state.forEach(f => f('h2', status)); };
      const ready = status => { nowHosts = [host({ state: 'ready', allowed: status.allowed })]; handlers.ready.forEach(f => f('h2', status)); };
      const add2 = (n, extra = {}) => m2.adopt({ taskId: ID(n), parentSessionId: 'conv', host: { hostId: 'h2', name: 'desk2' }, title: `r${n}`, task: 'do', status: 'running', ...extra }, 'ja');
      try {
        // オフライン中の止める → つながり直したら送って、予定を外す
        await add2(1);
        online = false; nowHosts = [host({ state: 'offline' })];
        await m2.cancel(ID(1));
        t.ok('取り込み: オフライン中の止めるは「止める予定」として残る（cancelled・cancelPending）', m2.get(ID(1)).status === 'cancelled' && m2.get(ID(1)).cancelPending === true);
        emit({ t: 'task', task: { taskId: ID(1), status: 'running', updatedAt: 1 } });
        await sleep(50);
        t.ok('取り込み: オフラインの間の running の便りで、止めた状態を戻さない', m2.get(ID(1)).status === 'cancelled');
        online = true; requests.length = 0;
        ready({ state: 'ready', allowed: true });
        await sleep(100);
        t.ok('取り込み: つながり直したら止める依頼を送り、成功したら止める予定を外す', requests.some(r => r[0] === 'cancel' && r[1] === ID(1)) && m2.get(ID(1)).cancelPending === undefined);
        // ホストが許可を切る → 理由付きで終え、戻れば sync で復帰
        await add2(2);
        setState({ state: 'ready', allowed: false });
        await sleep(100);
        t.ok('取り込み: ホストが許可を切ると、動いていた写しは失敗（追えなくなった印 hostLost）として終わる', m2.get(ID(2)).status === 'failed' && m2.get(ID(2)).hostLost === true);
        syncs.length = 0;
        ready({ state: 'ready', allowed: true });
        await sleep(100);
        t.ok('取り込み: つながり直すと、失敗にした行も sync に含める', syncs.flat().includes(ID(2)));
        emit({ t: 'task', task: { taskId: ID(2), status: 'completed', result: 'BACK', resultLength: 4, updatedAt: 2 } });
        await sleep(100);
        t.ok('取り込み: ホストの便りで、失敗にした行がホストの状態（completed）に戻る', m2.get(ID(2)).status === 'completed' && m2.get(ID(2)).result === 'BACK' && m2.get(ID(2)).hostLost === undefined);
        await add2(27);
        emit({ t: 'task', task: { taskId: ID(27), rawStatus: 'running', status: 'running', telemetry: { version: 1,
          lastActivityAt: 123, lastOutputAt: null, lockWaiting: true, background: null,
          activeCommands: [{ noticeId: 'command-7', command: 'build', state: 'running', observedAt: 123, pausedMs: 0, notified: true }] } } });
        await sleep(50);
        t.ok('取り込み: 新しいホストの活動と実行中コマンドの写しを受ける',
          m2.get(ID(27)).hostTelemetry === true && m2.get(ID(27)).lastActivityAt >= 123 && m2.get(ID(27)).hostLockWaiting === true
          && m2.get(ID(27)).activeCommands[0].command === 'build');
        setState({ state: 'offline', allowed: true });
        await sleep(50);
        t.ok('取り込み: オフラインでは古い活動の写しによる通知を止める', m2.get(ID(27)).hostTelemetry === undefined);
        ready({ state: 'ready', allowed: true });
        emit({ t: 'task', task: { taskId: ID(27), rawStatus: 'running', status: 'running', telemetry: {
          version: 1, lastActivityAt: 124, activeCommands: [], lockWaiting: false, background: null } } });
        await sleep(50);
        emit({ t: 'task', task: { taskId: ID(27), rawStatus: 'running', status: 'running' } });
        await sleep(50);
        t.ok('取り込み: 古いホストの便りへ戻ったら活動の写しを使わない', m2.get(ID(27)).hostTelemetry === undefined && m2.get(ID(27)).activeCommands.length === 0);
        // 写し項目の契約: 便りが運ぶ項目は写しの行へ全部届く（対応の正本は core/remote/agent-protocol.mjs の REMOTE_TASK_FIELDS）。
        // 指示の記録の変化番号（instructionRevision）と待機中の指示の件数（pendingMessages → 写しの hostPendingMessages）も通る
        await add2(28);
        emit({ t: 'task', task: { taskId: ID(28), status: 'running', rawStatus: 'running', instructionRevision: 7, pendingMessages: 3, updatedAt: 3 } });
        await sleep(50);
        const mir28 = m2.get(ID(28));
        t.ok('取り込み: 指示の変化番号と待機件数が写しに届く（詳細の強制再読み・一覧の待機件数に効く）', mir28.instructionRevision === 7 && mir28.pendingMessages === 3, JSON.stringify({ r: mir28.instructionRevision, p: mir28.pendingMessages }));
        emit({ t: 'task', task: { taskId: ID(28), status: 'running', rawStatus: 'running', updatedAt: 4 } });
        await sleep(50);
        t.ok('取り込み: 便りから消えた項目は写しからも消える（古いホストに戻ると 0 扱い）', m2.get(ID(28)).instructionRevision === undefined && m2.get(ID(28)).pendingMessages === 0);
        // ホストが知らない
        await add2(3);
        emit({ t: 'synced', unknown: [ID(3), 'nope', ID(2)] });
        await sleep(100);
        t.ok('取り込み: sync の答えで「ホストが知らない」行は、記録が無いものとして失敗で終わる（終わった行・知らない ID は触らない）', m2.get(ID(3)).status === 'failed' && /hostNoRecord/.test(m2.get(ID(3)).error) && m2.get(ID(2)).status === 'completed');
        // 質問と hostOnly の中継
        await add2(4); await add2(5);
        emit({ t: 'relay', relay: { id: 'rq', taskId: ID(4), requesterSessionId: 'conv', receipt: 'rc', kind: 'question', questions: [{ question: 'Q?', options: [] }], toolName: 'AskUserQuestion', input: {} } });
        emit({ t: 'relay', relay: { id: 'rh', taskId: ID(5), requesterSessionId: 'conv', receipt: 'rc2', kind: 'hostOnly', toolName: 'set_setting', input: {} } });
        const cq = opened.find(c => c.relayId === 'rq'), ch = opened.find(c => c.relayId === 'rh');
        t.ok('取り込み: 質問（kind: question）は質問の中身つきのカードになり、hostOnly は答えられない知らせのカードになる', cq?.kind === 'question' && cq.questions?.[0]?.question === 'Q?' && ch?.kind === 'hostOnly' && ch.hostOnly === true);
        const aq = await rd.answerCard(cq.id, { allow: true, answers: { 'Q?': 'A' } });
        t.ok('取り込み: 質問への答え（選んだ項目）は受領証つきでホストへ送る', aq.ok === true && answers.at(-1)?.id === 'rq' && answers.at(-1).receipt === 'rc' && answers.at(-1).answers?.['Q?'] === 'A');
        const ah = await rd.answerCard(ch.id, { allow: true });
        t.ok('取り込み: 「ホストの画面で答える」知らせへは答えを送らない（HOST_ONLY）', ah.ok === false && ah.code === 'HOST_ONLY' && !answers.some(a => a.id === 'rh'));
        emit({ t: 'relay', relay: { id: 'rcw', taskId: ID(4), requesterSessionId: 'conv', receipt: 'rc3', kind: 'tool', toolName: 'pleiad_browser', input: {}, chromeWait: { reason: 'connect' } } });
        emit({ t: 'relay', relay: { id: 'rtool', taskId: ID(4), requesterSessionId: 'conv', receipt: 'rc4', kind: 'tool', toolName: 'Bash', input: {} } });
        const ccw = opened.find(c => c.relayId === 'rcw'), ctool = opened.find(c => c.relayId === 'rtool');
        t.ok('取り込み: Chrome の操作待ちの印（chromeWait）はカードへ引き継ぎ、ふつうの承認には付かない', ccw?.chromeWait?.reason === 'connect' && ctool && ctool.chromeWait === undefined, JSON.stringify([ccw?.chromeWait, ctool?.chromeWait]));
        // 長い依頼の文（400 字超・改行つき）は、端末のカードまで欠けずに届く（上限を置かない）
        const longAsk = `${'あ'.repeat(700)}\n\n1. 開く\n2. 押す`;
        emit({ t: 'relay', relay: { id: 'rlong', taskId: ID(4), requesterSessionId: 'conv', receipt: 'rc9', kind: 'tool', toolName: 'pleiad_browser', input: {}, chromeWait: { reason: 'login', state: 'asked', message: longAsk } } });
        t.ok('取り込み: 400 字を超える依頼の文も、改行ごと欠けずにカードへ載る', opened.find(c => c.relayId === 'rlong')?.chromeWait?.message === longAsk);
        // Chrome の操作待ちの更新（relayUpdate）と、つなぎ直しの送り直し
        emit({ t: 'relayUpdate', id: 'rcw', chromeWait: { reason: 'connect', state: 'permission', dialog: true, message: null, extra: 'x' } });
        emit({ t: 'relayUpdate', id: 'rtool', chromeWait: { reason: 'connect', state: 'permission' } });
        emit({ t: 'relayUpdate', id: 'nope', chromeWait: { reason: 'connect', state: 'permission' } });
        t.ok('取り込み: relayUpdate は開いている Chrome の操作待ちのカードの中身だけを替える（知らない項目は落とす・ふつうの承認と知らない中継は無視）',
          updated.length === 1 && updated[0][0] === ccw.id && updated[0][1].chromeWait.state === 'permission' && updated[0][1].chromeWait.dialog === true && updated[0][1].chromeWait.extra === undefined, JSON.stringify(updated));
        const openedBefore = opened.length;
        const live = [{ id: 'rq', taskId: ID(4), requesterSessionId: 'conv', receipt: 'rc', kind: 'question', questions: [{ question: 'Q?', options: [] }], toolName: 'AskUserQuestion', input: {} },
          { id: 'rh', taskId: ID(5), requesterSessionId: 'conv', receipt: 'rc2', kind: 'hostOnly', toolName: 'set_setting', input: {} },
          { id: 'rtool', taskId: ID(4), requesterSessionId: 'conv', receipt: 'rc4', kind: 'tool', toolName: 'Bash', input: {} }];
        emit({ t: 'relays', relays: [...live, { id: 'rcw', taskId: ID(4), requesterSessionId: 'conv', receipt: 'rc3', kind: 'tool', toolName: 'pleiad_browser', input: {}, chromeWait: { reason: 'connect', state: 'denied' } }] });
        t.ok('取り込み: つなぎ直しで送り直された Chrome の操作待ちは、カードを増やさず中身を替える', opened.slice(openedBefore).every(c => c.relayId !== 'rcw' && c.relayId !== 'rtool') && updated.at(-1)?.[0] === ccw.id && updated.at(-1)[1].chromeWait.state === 'denied', JSON.stringify([opened.slice(openedBefore).map(c => c.relayId), updated.at(-1)]));
        t.ok('取り込み: Chrome の操作待ちのカードは、依頼の題を持たない（最初の 1 行が言う）', ccw.title === null);
        emit({ t: 'relayEnd', id: 'rcw', by: 'abort', allow: false });
        emit({ t: 'relayEnd', id: 'rtool', by: 'abort', allow: false });
        const endCw = closed.find(([id]) => id === ccw.id), endTool = closed.find(([id]) => id === ctool.id);
        t.ok('取り込み: 子が待つのをやめた（abort）は、Chrome の操作待ちだけ残し、ふつうの承認は誰が答えたか分からない決着にする', endCw?.[1].by === 'abort' && endTool?.[1].by === null, JSON.stringify([endCw, endTool]));
        t.ok('取り込み: 承認待ちの行を AI に見せるとき、ホストの画面で答える旨（hostOnlyApproval）が付く', Boolean(rd.presentList({ tasks: [m2.get(ID(5))] }).tasks[0].hostOnlyApproval));
        // ホストを消す（任せられるかはホストの許可だけが決める）
        await add2(6);
        nowHosts = [host({ allowed: true, state: 'offline' })];
        handlers.hosts.forEach(f => f([{ hostId: 'h2', allowed: true, state: 'offline' }]));
        await sleep(100);
        t.ok('取り込み: 一覧に残っているホストがオフラインになっただけでは、動いていた写しは終わらない', m2.get(ID(6)).status !== 'failed');
        await add2(7);
        nowHosts = [];
        handlers.hosts.forEach(f => f([]));
        await sleep(100);
        t.ok('取り込み: ホストを消すと、動いていた写しは理由付きで終わる（hostUnlinked）', [6, 7].every(n => m2.get(ID(n)).status === 'failed' && /hostUnlinked/.test(m2.get(ID(n)).error) && m2.get(ID(n)).hostLost === true));

        // 端末でだけ伏せる値がある場合も、委譲の結果は読み手によらず同じ位置で読む。
        nowHosts = [host({ view: true })];
        const token = 'fixture-' + 'Q'.repeat(31);
        mask.set([token]);
        setBeforeCut(text => mask.json(text));
        try {
          for (const long of [false, true]) {
            const raw = '前' + token + '中'.repeat(long ? 15950 : 3) + token + '後'.repeat(long ? 80 : 1);
            const expected = mask.json(raw);
            const localJob = await m2.call('conv', 'pleiad_delegate', { backend: 'fake', task: raw });
            await m2.call('conv', 'pleiad_task_wait', { taskId: localJob.taskId });
            const n = long ? 41 : 40;
            await add2(n);
            const task = { taskId: ID(n), status: 'completed', result: raw.slice(0, 16000), resultLength: raw.length, updatedAt: 10 };
            respond = (_op, { offset = 0 }) => ({ task, taskId: task.taskId, status: task.status,
              result: raw.slice(offset, offset + 16000), resultOffset: offset, resultLength: raw.length,
              nextOffset: offset + 16000 < raw.length ? offset + 16000 : null });
            if (long) {
              await m2.mirror(task.taskId, { result: task.result, resultLength: task.resultLength });
              const partial = m2.get(task.taskId);
              t.ok('受信途中の写しは確定した本文までを数える', partial.result === expected.slice(0, expected.lastIndexOf('***'))
                && partial.resultLength === partial.result.length);
            }
            for (const remote of [false, true]) {
              const taskId = remote ? ID(n) : localJob.taskId;
              const delegation = { get: (id, offset) => m2.get(id, offset), call: (owner, name, args) => remote
                ? rd.taskCall({ owner, name, args, lng: 'ja' }) : m2.call(owner, name, args) };
              for (const reader of [mask, createSecretMasker()]) {
                const read = async (op, offset) => {
                  const reply = await registry.invoke({ by: 'agent', via: 'mcp', sessionId: 'conv' },
                    'delegation.' + op, offset == null ? { taskId } : { taskId, offset },
                    { delegation, secretMaskForActor: async () => reader, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }) });
                  if (!reply.ok) throw new Error(op + ' ' + reply.code);
                  return reply.result;
                };
                const matches = (page, offset) => page?.result === expected.slice(offset, offset + 16000)
                  && page.resultOffset === offset && page.resultLength === expected.length
                  && page.nextOffset === (offset + 16000 < expected.length ? offset + 16000 : null);
                const first = await read('taskWait');
                const label = [remote ? 'ホスト' : '手元', long ? '長文' : '短文', reader.size ? '全件' : '渡した値あり'].join('・');
                t.ok('委譲の完了を待った結果の先頭と字数 ' + label, matches(first, 0));
                for (const op of ['status', 'taskStatus']) {
                  const middle = await read(op, 2);
                  const rest = await read(op, first.nextOffset ?? 4);
                  t.ok('委譲の結果の読み始めと続き ' + op + ' ' + label, matches(middle, 2) && matches(rest, first.nextOffset ?? 4));
                }
              }
            }
            nowHosts = [host({ state: 'offline' })];
            const offline = await rd.taskCall({ owner: 'conv', name: 'pleiad_task_status', args: { taskId: ID(n), offset: 2 }, lng: 'ja' });
            t.ok('オフラインでも写しの指定位置から読む', offline.hostOffline && offline.result === expected.slice(2, 16002));
            nowHosts = [host({ view: true })];
          }
        } finally { setBeforeCut(null); respond = null; }
        // ---- 早期記録（send の答えで先に知った指示）: 表示契約の形で持ち、読み出しへ足す。溜まり続けない
        const CONTRACT = ['id', 'at', 'state', 'text', 'deliveryId', 'nativeId', 'anchor', 'nextTurn'];
        const viewOf = id => rd.view({ taskId: id });
        await add2(30);
        respond = () => ({ ok: true, instruction: { id: 'ins-1', at: 10, state: 'sending', text: 'もう少し', extra: 'x', anchor: { kind: 'uuid', v: 'u9', bad: 1 } } });
        await rd.taskCall({ owner: 'conv', turn: null, name: 'pleiad_task_send', args: { taskId: ID(30), message: 'もう少し' }, lng: 'ja' });
        const m1 = (await viewOf(ID(30))).instructions.find(i => i.id === 'ins-1');
        t.ok('早期記録: send の答えの指示を表示契約の形に射影して持ち、読み出しへ足す（余分な項目は載せない）',
          Boolean(m1) && Object.keys(m1).every(k => CONTRACT.includes(k)) && m1.anchor?.v === 'u9' && m1.text === 'もう少し', JSON.stringify(m1));
        viewReply = () => ({ task: { taskId: ID(30) }, messages: [], instructions: [{ id: 'ins-1', at: 10, state: 'delivered', text: 'もう少し' }] });
        const seen1 = (await viewOf(ID(30))).instructions.filter(i => i.id === 'ins-1');
        viewReply = () => ({ task: { taskId: ID(30) }, messages: [], instructions: [] });
        t.ok('早期記録: ホストの一覧に同じ id が来たら消える（ホストの分を残し、以後は足さない）',
          seen1.length === 1 && seen1[0].state === 'delivered' && !(await viewOf(ID(30))).instructions.some(i => i.id === 'ins-1'));
        respond = () => ({ ok: true, instruction: { id: 'ins-2', at: 11, state: 'sending', text: 'x' } });
        await rd.taskCall({ owner: 'conv', turn: null, name: 'pleiad_task_send', args: { taskId: ID(30), message: 'x' }, lng: 'ja' });
        viewReply = () => ({ task: { taskId: ID(30) }, messages: [], instructions: Array.from({ length: 20 }, (_, i) => ({ id: `h${i}`, at: i, state: 'delivered', text: 't' })) });
        await viewOf(ID(30));
        viewReply = () => ({ task: { taskId: ID(30) }, messages: [], instructions: [] });
        t.ok('早期記録: ホストの一覧がいっぱいで載らない分は、押し出されたとみなして捨てる（古い状態のまま残さない）',
          !(await viewOf(ID(30))).instructions.some(i => i.id === 'ins-2'));
        respond = () => ({ ok: true, instruction: { id: 'ins-3', at: 12, state: 'sending', text: 'y' } });
        await rd.taskCall({ owner: 'conv', turn: null, name: 'pleiad_task_send', args: { taskId: ID(30), message: 'y' }, lng: 'ja' });
        await m2.mirror(ID(30), { status: 'completed', result: 'DONE' });
        respond = () => ({ ok: true, task: { taskId: ID(30), status: 'completed', rawStatus: 'completed', result: 'DONE', resultLength: 4 } });
        await rd.taskCall({ owner: 'conv', turn: null, name: 'pleiad_task_status', args: { taskId: ID(30) }, lng: 'ja' });
        t.ok('早期記録: 終わって既読になったら捨てる', !(await viewOf(ID(30))).instructions.some(i => i.id === 'ins-3'));
        await add2(33);
        respond = () => ({ ok: true, instruction: { id: 'ins-6', at: 13, state: 'sending', text: 'w' } });
        await rd.taskCall({ owner: 'conv', turn: null, name: 'pleiad_task_send', args: { taskId: ID(33), message: 'w' }, lng: 'ja' });
        emit({ t: 'task', task: { taskId: ID(33), status: 'completed', rawStatus: 'completed', result: 'D', resultLength: 1, updatedAt: 7 } });
        await sleep(50);
        t.ok('早期記録: 便りで終わった分はその時点で捨てる（詳細を開かなくても残らない）', !(await viewOf(ID(33))).instructions.some(i => i.id === 'ins-6'));
        await add2(31); await add2(32);
        respond = () => ({ ok: true, instruction: { id: 'ins-4', at: 14, state: 'sending', text: 'z' } });
        await rd.taskCall({ owner: 'conv', turn: null, name: 'pleiad_task_send', args: { taskId: ID(31), message: 'z' }, lng: 'ja' });
        respond = () => ({ ok: true, instruction: { id: 'ins-5', at: 15, state: 'sending', text: 'z2' } });
        await rd.taskCall({ owner: 'conv', turn: null, name: 'pleiad_task_send', args: { taskId: ID(32), message: 'z2' }, lng: 'ja' });
        emit({ t: 'synced', unknown: [ID(31)] });
        await sleep(100);
        t.ok('早期記録: ホストが知らない ID になったら捨てる', !(await viewOf(ID(31))).instructions.some(i => i.id === 'ins-4'));
        handlers.hosts.forEach(f => f([{ hostId: 'h9', name: 'other', allowed: true, state: 'ready', view: true }]));
        await sleep(100);
        nowHosts = [host({ view: true })];
        t.ok('早期記録: ホストが一覧から外れたら捨てる', !(await viewOf(ID(32))).instructions.some(i => i.id === 'ins-5'));
        // send の答えの指示は、その呼び出しが受け付けたもの（近接する別の send の記録を指さない）
        const sendSrc = await m2.call('conv', 'pleiad_delegate', { backend: 'fake', task: 'do2', title: 'send-src' });
        const [sA, sB] = await Promise.all([
          m2.call('conv', 'pleiad_task_send', { taskId: sendSrc.taskId, message: 'first' }),
          m2.call('conv', 'pleiad_task_send', { taskId: sendSrc.taskId, message: 'second' }),
        ]);
        const insIds = m2.instructions(sendSrc.taskId).instructions.map(i => i.id);
        t.ok('send の答えの指示: その呼び出しが受け付けたものを載せる（並行する send で別の指示を指さない）',
          sA.instruction?.text === 'first' && sB.instruction?.text === 'second' && sA.instruction.id !== sB.instruction.id
          && insIds.includes(sA.instruction.id) && insIds.includes(sB.instruction.id), JSON.stringify([sA.instruction, sB.instruction]));
        // manager がホスト、m2 が依頼元。送受信の境目だけ旧版の振る舞いに差し替える。
        for (const side of ['両方新', '旧端末', '誤った型', '旧ホスト']) {
          let issued;
          respond = async (op, args, requester) => {
            const wire = { ...requester };
            if (side === '旧端末') delete wire.supportsPleiadTaskIds;
            if (side === '誤った型') wire.supportsPleiadTaskIds = 'true';
            const remote = normalizeRequester(wire);
            if (side === '旧ホスト') return { task: { taskId: ID(50), status: 'running' } };
            issued = await manager.call('remote:d:conv', 'pleiad_delegate', { ...args, remote });
            const stored = JSON.parse(new Map(hooked.taskStorage.loadRows()).get(issued.taskId));
            t.ok(side + ' の依頼でも委譲元と子会話を新しい管理元名で保存する',
              stored.manager === 'pleiad' && stored.parentSessionId === 'remote:d:conv' && stored.sessionId === manager.get(issued.taskId).sessionId);
            return { task: issued };
          };
          const result = await rd.delegate({ owner: 'conv', args: { host: 'desk2', backend: 'fake', kind: 'mechanical', task: 'hello' }, lng: 'ja' });
          const taskId = result.taskId;
          const beat = parseBeat(JSON.stringify({ loops: [{ op: 'add', text: '進捗', taskId }, { op: 'update', id: 'progress', taskId }] }));
          t.ok(side + ' で発行した番号を依頼元の台帳と気がかりがそのまま使う',
            taskId.startsWith(side === '両方新' ? 'pleiad-task-' : 'ply-task-')
            && (side === '旧ホスト' ? taskId === ID(50) : manager.get(taskId)?.taskId === issued.taskId)
            && m2.get(taskId)?.host?.hostId === 'h2' && beat.loops.length === 2 && beat.loops.every(l => l.taskId === taskId));
        }
      } finally {
        await m2.close();
        await fs.rm(dir2, { recursive: true, force: true }).catch(() => {});
      }
    }
  } finally {
    await manager.close();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
