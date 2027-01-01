import { behindOfTasks, liveTasksOf, threadActivity, todoWaitShown, createClientWorkStatus,
  runningProjection, waitingProjection, taskForDisplay, threadTodoSession, threadWorkIds, workCommands } from '../../web/work-status.mjs';
import { sidebarRows, threadMarkState, channelWorkRows } from '../../web/sidebar-rows.mjs';
import { workItems, backgroundSummary } from '../../web/background-model.mjs';
import { groupMarkState, rowMarkState } from '../../web/sidebar-marks.mjs';
import { boardGroups } from '../../web/channels/board-model.mjs';
import { workSessionOf } from '../../core/bots/supersede.mjs';
export const name = 'work-status';
export const title = '端末の待ち受けをAIの結果待ちとして表示しない・ToDo の返事待ちを「回答待ち」にする';

export default function (t) {
  for (const [scene, hops] of [['通常', 0], ['交代', 1], ['再交代', 2], ['送り直し中', -1], ['DM', 1], ['ルーティン', 2], ['別ホスト', 1]]) {
    const channelId = scene === 'DM' ? 'dm' : 'room';
    const chain = Array.from({ length: Math.max(0, hops) + 1 }, (_, i) => ({ botId: 'b', channelId, threadId: 'root',
      kind: scene === 'ルーティン' ? 'routine' : 'thread', ...(i < hops ? { supersededBy: String(i + 1) } : {}) }));
    const owner = workSessionOf('0', id => chain[id]);
    const th = { channelId, threadId: 'root', sessions: hops < 0 ? {} : { b: String(hops) },
      ...(hops < 0 ? { sessionPredecessors: { b: '0' } } : {}) };
    const row = { workChannelId: channelId, workThreadId: th.threadId, workSessionId: owner };
    t.ok(`${scene}: 最後の投稿が前の会話でも ToDo は同じ bot の今の会話で受け取る`,
      threadTodoSession(th, { botId: 'b', sessionId: '0' }) === owner);
    const task = { ...row, parentSessionId: '0', taskId: 'child', status: 'running' };
    for (const [kind, work, ask] of [
      ['ターン', { turns: [{ ...row, sessionId: '0' }] }],
      ['裏のコマンド', { turns: [{ ...row, sessionId: '0', phase: 'waiting', background: [{ kind: 'shell', waitable: true }] }] }],
      ['pleiad_shell', { background: [{ ...row, sessionId: '0', tasks: [{ kind: 'shell', waitable: true }] }] }],
      ['子', { tasks: [task] }], ['ホストの子', { tasks: [{ ...task, host: { hostId: 'other' } }] }],
      ['承認', { tasks: [task] }, 'tool'], ['質問', { tasks: [task] }, 'question'],
    ]) {
      const { running, behind } = runningProjection(work);
      const { waiting, answerOnly } = waitingProjection(ask ? [{ ...row, sessionId: '0', kind: ask }] : []);
      const state = { sessions: [], threadIndex: { threads: [th] }, runningIds: running, bgWaiting: behind, waitingIds: waiting, answerWaitIds: answerOnly };
      const side = sidebarRows(state, [], () => false);
      const markOf = thread => threadMarkState(thread, state, { remote: scene === '別ホスト' });
      const group = boardGroups({ rows: [th], statuses: [], markOf })[0];
      const rows = channelWorkRows(work, scene === '別ホスト' ? 'other' : null);
      const roots = [...threadWorkIds(th)];
      const chip = backgroundSummary(workItems({ roots, scoped: true, tasks: (work.tasks ?? []).map(taskForDisplay),
        commands: workCommands(work, new Map(roots.map(id => [id, id]))), hostTree: new Map(), hostState: () => ({}),
        waiting: () => Boolean(ask) }));
      const expected = kind === 'ターン' ? 'running' : 'behind';
      const places = {
        '脇のスレッド': rowMarkState(side.threadRows[0], side),
        'チャンネル・bot・DM': groupMarkState(rows, state),
        'ボード': group.cards[0].mark, '畳んだ節': group.mark,
        '投稿・見出し': markOf(th),
      };
      const missing = Object.keys(places).filter(key => {
        const m = places[key];
        return m.activityKind !== expected || m.kind !== (ask ? 'waiting' : expected) || m.behind !== Number(expected === 'behind');
      });
      if (chip.live !== Number(expected === 'behind') || Boolean(chip.groups[0]?.waiting) !== Boolean(ask)) missing.push('入力欄');
      t.ok(scene + ' / ' + kind + ' 全箇所の印と件数・行き場が一つ', !missing.length && rows.length === 1 && rows[0].id === owner
        && markOf(th).answerWait === (ask === 'question'), missing.join(','));
    }
  }
  const mixed = { tasks: [{ parentSessionId: 'old', workSessionId: 'now', status: 'running' },
    { parentSessionId: 'now', status: 'running' }], background: ['old', 'now'].map(sessionId => ({
      sessionId, workSessionId: 'now', tasks: [{ kind: 'shell', waitable: true }],
    })) };
  const merged = runningProjection(mixed);
  t.ok('新旧の子とコマンドを漏れなく一度ずつ数える', merged.behind.size === 1 && merged.behind.get('now') === 4);
  // ---- 文字の質問（サーバーの開いた待ちの一覧 openWaits の ask 'text'）: 「回答待ち」。承認などの待ちがあればそちらが先。
  // 元は入力欄の上の「あなた待ち」と同じ 1 つの一覧。走っている会話の行はサーバーが載せない（core/notification-sources.mjs の syncTodoWaits）。
  // todoWaits は行の項目がほかに付く会話（スレッドの持ち主など）を足すのにだけ使い、todoWaits だけでは印を出さない
  const textRow = (id, sessionId, itemId) => ({ id, kind: 'wait', target: { sessionId },
    wait: { ask: 'text', place: { kind: 'session', id: `s/${sessionId}` }, source: { todo: { scope: { kind: 'session', id: sessionId }, id: itemId } } } });
  const todoState = {
    runningIds: new Set(['busy']), waitingIds: new Set(), chromeWaitIds: new Set(), answerWaitIds: new Set(),
    waitingCards: new Map([['card', { sessionId: 'approval', kind: 'tool' }]]),
    todoWaits: [{ itemId: 'a', scopeKind: 'session', scopeId: 'idle', sessionIds: ['idle', 'owner'] },
      { itemId: 'b', scopeKind: 'session', scopeId: 'busy', sessionIds: ['busy'] },
      { itemId: 'c', scopeKind: 'session', scopeId: 'approval', sessionIds: ['approval'] }],
    openWaits: [textRow('n1', 'idle', 'a'), textRow('n3', 'approval', 'c')],
    work: { turns: [] },
  };
  t.ok('todoWaitShown: 開いた待ちに文字の質問の行がある会話だけ（項目の付く会話も含む）', todoWaitShown(todoState, 'idle') && todoWaitShown(todoState, 'owner')
    && !todoWaitShown(todoState, 'busy') && !todoWaitShown(todoState, 'none') && !todoWaitShown(todoState, null));
  t.ok('todoWaits だけでは印を出さない（元は開いた待ちの一覧の 1 つ。入力欄の上の数と食い違わない）',
    !todoWaitShown({ todoWaits: todoState.todoWaits, openWaits: [] }, 'idle'));
  const status = createClientWorkStatus({ state: todoState });
  t.ok('syncWaitingStatus: 文字の質問の会話は待ち（回答待ち）になり、変わったことを返す', status.syncWaitingStatus() === true
    && todoState.waitingIds.has('idle') && todoState.answerWaitIds.has('idle'));
  t.ok('行の無い会話（走っている会話）には出さない', !todoState.waitingIds.has('busy'));
  t.ok('承認待ちのある会話は承認の字のまま（回答待ちにしない）', todoState.waitingIds.has('approval') && !todoState.answerWaitIds.has('approval'));
  t.ok('同じ状態で呼び直しても変わらない（一覧を描き直さない）', status.syncWaitingStatus() === false);
  todoState.openWaits = [textRow('n3', 'approval', 'c')];
  t.ok('待ちが閉じると印も外れる', status.syncWaitingStatus() === true && !todoState.waitingIds.has('idle') && !todoState.answerWaitIds.has('idle'));
  const painted = [];
  const status2 = createClientWorkStatus({ state: todoState, renderSessions: () => painted.push('sessions'), sessionTodo: { paintMark: () => painted.push('todo') } });
  status2.applyOpenWaits([textRow('n1', 'idle', 'a')]);
  t.ok('applyOpenWaits: 一覧が変わると脇の印と ToDo の ◆ を描き直す', todoState.answerWaitIds.has('idle') && painted.includes('sessions') && painted.includes('todo'));

  // スレッドの行: 中の会話の待ちが全部「回答待ち」ならスレッドも回答待ち。承認待ちが混ざれば承認待ち
  const threadIndex = { threads: [
    { channelId: 'c1', threadId: 't1', title: '質問だけ', sessions: { b1: 'q1' }, lastAt: 2 },
    { channelId: 'c1', threadId: 't2', title: '承認も', sessions: { b1: 'q2', b2: 'ap' }, lastAt: 1 },
  ] };
  const projection = sidebarRows({ sessions: [], threadIndex, runningIds: new Set(), waitingIds: new Set(['q1', 'q2', 'ap']), answerWaitIds: new Set(['q1', 'q2']), bgWaiting: new Map() },
    [], () => false);
  t.ok('スレッドの行: 待ちが全部回答待ちなら回答待ち、承認待ちが混ざれば承認待ち', projection.answerWaitIds.has('thread:c1:t1') && projection.waitingIds.has('thread:c1:t2')
    && !projection.answerWaitIds.has('thread:c1:t2'), JSON.stringify([...projection.answerWaitIds]));

  // チャンネルの画面（投稿の足元・ボード）の印: 脇のスレッドの行と同じ状態を threadMarkState で 1 つ作る
  const markState = { runningIds: new Set(['q1']), waitingIds: new Set(['q2', 'ap']), answerWaitIds: new Set(['q2']), bgWaiting: new Map([['q3', 2]]) };
  const runMarks = threadMarkState({ sessions: { b1: 'q1' }, unread: true }, markState);
  t.ok('印: 走っている会話があれば弧（未読より強い）', runMarks.kind === 'running' && runMarks.activityKind === 'running' && runMarks.unread);
  const sat = threadMarkState({ sessions: { b1: 'q3' } }, markState);
  t.ok('印: 応答が終わっても委譲した子が動いていれば衛星（件数つき）', sat.kind === 'behind' && sat.behind === 2);
  const both = threadMarkState({ sessions: { b1: 'q1', b2: 'ap' } }, markState);
  t.ok('印: 承認待ちと走っているのは両方持つ（◆ が弧を隠さない）', both.waiting && both.running && both.kind === 'waiting' && both.activityKind === 'running' && !both.answerWait);
  t.ok('印: 中の待ちが全部回答待ちなら回答待ち', threadMarkState({ sessions: { b1: 'q2' } }, markState).answerWait === true);
  const failedMarks = threadMarkState({ sessions: {}, state: 'failed' }, markState);
  t.ok('印: 最後のターンの失敗は注意の印（止まったと同じ）', failedMarks.kind === 'stopped' && failedMarks.stopped.failed === true);
  t.ok('印: 人が止めたものは止まった印', threadMarkState({ sessions: {}, stopped: { by: 'me', at: 1 } }, markState).kind === 'stopped');
  t.ok('印: 終われば消える（古い state:waiting は見ない）',
    threadMarkState({ sessions: { b1: 'done' }, state: 'idle' }, markState).kind === null
    && threadMarkState({ sessions: { b1: 'done' }, state: 'waiting' }, markState).kind === null);
  t.ok('印: ほかのホストの行は行の state・live から読む',
    threadMarkState({ sessions: {}, live: { b: 'waiting' } }, {}, { remote: true }).kind === 'waiting'
    && threadMarkState({ sessions: {}, state: 'working' }, {}, { remote: true }).kind === 'running');

  const thread = { sessions: { a: 'reply', b: 'child', c: 'child' } };
  const work = { runningIds: new Set(['reply']), waitingIds: new Set(['child']), bgWaiting: new Map([['child', 2]]) };
  const active = threadActivity(thread, work);
  t.ok('複数の bot の会話を照合し、同じ会話の子は一度だけ数える', active.running && active.waiting && active.behind === 2);
  work.runningIds.clear();
  work.waitingIds.clear();
  const behind = threadActivity(thread, work);
  t.ok('応答が終わっても子が動いていると件数を残す', !behind.running && !behind.waiting && behind.behind === 2);
  work.bgWaiting.clear();
  t.ok('子が終わると印の件数が消える', !threadActivity(thread, work).behind);
  t.ok('古いスレッド情報に待ちが残っていても、現在の待ち一覧が空なら承認待ちを出さない',
    !threadActivity({ ...thread, state: 'waiting', live: { b: 'waiting' } }, work).waiting);
  const terminal = { kind: 'terminal' }, agent = { kind: 'agent' };
  t.ok('端末だけなら衛星と作業時間を出さない', behindOfTasks([terminal]) === null);
  t.ok('端末とシェルだけでも完了扱い', behindOfTasks([terminal, { kind: 'shell' }]) === null);
  t.ok('サブエージェントの結果待ちは残す', behindOfTasks([agent]).n === 1);
  t.ok('混在時はサブエージェントだけを数える', behindOfTasks([terminal, agent]).n === 1);
  t.ok('実行中のターンのwaitingは引き続き表示する', behindOfTasks([], { waiting: true }).n === 1);

  // Claude の local_bash は完了通知が必ず来るので待てる（waitable）。合図の無い裏のシェルは待てない
  const command = { kind: 'shell', waitable: true };
  t.ok('待てる印の付いたシェルは数える', behindOfTasks([command]).n === 1);
  t.ok('見出しはコマンドを待っていると分かる語',
    behindOfTasks([command]).label === 'バックグラウンドのコマンドを待っている', behindOfTasks([command]).label);
  t.ok('サブエージェントと混ざれば裏の作業', behindOfTasks([agent, command]).label === '裏の作業を待っている');
  t.ok('サブエージェントだけなら今までどおり', behindOfTasks([agent]).label === 'サブエージェントを待っている');

  // Pleiad タスク（委譲した子の会話）は、依頼元の会話で衛星になる。終わったものと他の会話のものは数えない
  const tasks = [
    { taskId: 'a', parentSessionId: 'p', status: 'running' },
    { taskId: 'b', parentSessionId: 'p', status: 'queued' },
    { taskId: 'c', parentSessionId: 'p', status: 'completed' },
    { taskId: 'd', parentSessionId: 'q', status: 'running' },
  ];
  t.ok('依頼元の会話の終わっていないタスクだけを拾う', JSON.stringify(liveTasksOf(tasks, 'p').map(x => x.taskId)) === '["a","b"]');
  // 利用者から見ればタスクもサブエージェント。呼び分けない
  t.ok('タスクだけでもサブエージェントとして数えて見出しを出す', behindOfTasks(liveTasksOf(tasks, 'p')).n === 2 && behindOfTasks(liveTasksOf(tasks, 'p')).label === 'サブエージェントを待っている');
  t.ok('終わったタスクだけなら衛星を出さない', behindOfTasks(liveTasksOf([tasks[2]], 'p')) === null);
  t.ok('サブエージェントと混ざってもサブエージェント', behindOfTasks([agent, ...liveTasksOf(tasks, 'p')]).label === 'サブエージェントを待っている');
  t.ok('コマンドと混ざれば裏の作業', behindOfTasks([command, ...liveTasksOf(tasks, 'p')]).label === '裏の作業を待っている');
}
