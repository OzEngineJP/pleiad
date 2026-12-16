// 画面の委譲の行: 会話が多いスレッドを開いたとき、会話の数だけ agentTasks を出さない（Issue #466）。
// まだ読んでいない会話の木は 1 回にまとめ、running の放送で読み直す行も会話をまたいで 1 回にまとめる。
// 行の中身・会話ごとの持ち方・読み直しの規則は今までどおり。
import { createHostTaskIndexes, createTaskIndex } from '../../web/task-cards.mjs';

export const name = 'task-tree-batch';
export const title = '委譲の行の読み方: スレッドの会話の木を 1 回の要求にまとめる（会話の数だけ出さない）・分けた行の順は今までどおり';

const flush = () => new Promise((resolve) => setImmediate(resolve));

const treeOf = (id) => [
  { taskId: `${id}-1`, parentSessionId: id, sessionId: `${id}-c1`, status: 'completed', notification: 'sent', updatedAt: 1, result: '' },
  { taskId: `${id}-2`, parentSessionId: `${id}-c1`, sessionId: `${id}-c2`, status: 'completed', notification: 'sent', updatedAt: 2, result: '' },
];

export default async function (t) {
  // ── 木をまとめて読む ──
  const counts = { single: 0, batch: 0 };
  const treeRequests = [];
  const taskRequests = [];
  const index = createTaskIndex({
    taskTree: async (id) => { counts.single++; return treeOf(id); },
    taskTrees: async (ids) => { counts.batch++; treeRequests.push([...ids]); return new Map(ids.map((id) => [id, treeOf(id)])); },
    tasks: async (ids) => {
      taskRequests.push([...ids]);
      return ids.map((id) => ({ taskId: id, parentSessionId: `owner-${id}`, status: 'completed', notification: 'sent', updatedAt: 9, result: '' }));
    },
    invalidateTaskTrees() {},
  });

  const ids = Array.from({ length: 40 }, (_, i) => `s${i}`);
  index.watch(ids, () => {}, { load: true });
  await flush();
  t.ok(`会話 40 件の木を 1 回の要求で読む（会話ごとに 40 回出さない。まとめ ${counts.batch}・単独 ${counts.single}）`, counts.batch === 1 && counts.single === 0, JSON.stringify(counts));
  t.ok('まとめた要求には開いた会話が全部入る', treeRequests[0]?.length === 40);
  t.ok('各会話の行（孫の下まで）は今までどおり持ち、別の会話の行は混ざらない',
    index.all().length === 80 && index.get('s0-2')?.taskId === 's0-2' && ![...index.all()].some((r) => r.taskId === 'nope'));

  // 読んだ会話は読み直さない（見るだけ・同じ会話を足すだけの操作で要求しない）
  counts.batch = 0;
  index.watch([...ids, 's0'], () => {}, { load: true });
  await flush();
  t.ok('すでに読んだ会話は、もう一度監視しても読み直さない', counts.batch === 0, JSON.stringify(counts));

  // ── 指定した行の読み直しも、会話をまたいで 1 回 ──
  taskRequests.length = 0;
  await index.fetch(['s0-1', 's1-1', 's2-1'], { roots: ['s0', 's1', 's2'] });
  t.ok(`会話 3 件の行の読み直しは 1 回の要求（${taskRequests.length} 回）`, taskRequests.length === 1 && taskRequests[0].length === 3, JSON.stringify(taskRequests));

  // ── running の放送で増えた行・外れた行も、会話をまたいで 1 回 ──
  taskRequests.length = 0;
  index.update([
    { taskId: 'n0', parentSessionId: 's0', sessionId: 's0-n', status: 'running', notification: 'none', updatedAt: 5 },
    { taskId: 'n3', parentSessionId: 's3', sessionId: 's3-n', status: 'running', notification: 'none', updatedAt: 5 },
  ]);
  await flush();
  t.ok(`running の放送で増えた行は、会話ごとに分けず 1 回の要求（${taskRequests.length} 回）`, taskRequests.length === 1 && taskRequests[0].sort().join() === 'n0,n3', JSON.stringify(taskRequests));

  // ── 強制の読み直し（作業の詳細を開いたとき・つなぎ直し）も 1 回 ──
  counts.batch = 0;
  await index.refresh(['s0', 's5', 's9']);
  t.ok('会話 3 件を強制的に読み直しても、まとめて 1 回', counts.batch === 1 && counts.single === 0, JSON.stringify(counts));

  index.dispose();

  // ── まとめて返った行を会話ごとに分ける（順は記録に入った順のまま）──
  // まとめる口は新しいので、ここで読む（この試験が要る口が無ければ、ここまでの判定で落ちる）
  const { groupTaskTreeRows } = await import('../../web/session-store.mjs');
  const union = [
    { taskId: 'a', parentSessionId: 'P', sessionId: 'c1' },
    { taskId: 'c', parentSessionId: 'c1', sessionId: 'c2' },
    { taskId: 'b', parentSessionId: 'P', sessionId: 'c3' },
    { taskId: 'x', parentSessionId: 'Q', sessionId: 'c9' },
    { taskId: 'e', parentSessionId: 'c9', sessionId: null },
  ];
  const grouped = groupTaskTreeRows(['P', 'Q'], union);
  t.ok('会話ごとに、子孫の行だけを返ってきた順で分ける', grouped.get('P').map((r) => r.taskId).join() === 'a,c,b'
    && grouped.get('Q').map((r) => r.taskId).join() === 'x,e', JSON.stringify([...grouped].map(([id, list]) => [id, list.map((r) => r.taskId)])));
  t.ok('別の会話の行は混ざらず、子の無い会話は空', groupTaskTreeRows(['P', 'empty'], union).get('empty').length === 0
    && !grouped.get('P').some((r) => r.taskId === 'x'));

  // ── 会話が 100 を超えるスレッドも、1 回の要求の上限（100）に分けて読む ──
  const { createSessionStore } = await import('../../web/session-store.mjs');
  const calls = [];
  const store = createSessionStore({ cmd: async (command, args) => {
    if (command !== 'agentTasks') return null;
    calls.push([...args.sessionIds]);
    return args.sessionIds.flatMap((id) => treeOf(id));
  } });
  const many = Array.from({ length: 150 }, (_, i) => `m${i}`);
  const groups = await store.taskTrees(many);
  t.ok(`会話 150 件の木は ${calls.map((c) => c.length).join(' + ')} の 2 回に分けて読む`,
    calls.length === 2 && calls[0].length === 100 && calls[1].length === 50, JSON.stringify(calls.map((c) => c.length)));
  t.ok('分けて読んでも、会話ごとの行（孫まで）は全部そろう', many.every((id) => groups.get(id)?.length === 2) && groups.get('m149')[1].taskId === 'm149-2');
  await store.taskTrees(many);
  t.ok('一度読んだ会話は、まとめて読んでも要求しない', calls.length === 2, String(calls.length));
  await store.taskTrees(many, { refresh: true });
  t.ok('読み直しの指定は控えを使わず読み直す（開いたパネルで増えた子を拾う）', calls.length === 4, String(calls.length));

  // 同じ会話番号・委譲番号を同時に開く。取得中も取得後もホストをまたいで共有しない。
  const sent = [];
  const scoped = createSessionStore({ cmd: async (command, args) => {
    sent.push(args);
    return (args.sessionIds ?? args.taskIds.map(id => id.slice(0, -2))).map(id =>
      ({ ...treeOf(id)[0], title: args.hostId }));
  } });
  const indexes = createHostTaskIndexes(scoped);
  const routes = [];
  const liveIndexes = createHostTaskIndexes(scoped, undefined, undefined, (id, host) => routes.push([id, host]));
  liveIndexes.update([
    { taskId: 'local', sessionId: 'child', status: 'running' },
    { taskId: 'remote', sessionId: 'away', status: 'running', host: 'other' },
  ], 'left');
  t.ok('詳細の取得前に実行中の子の接続先を覚え、別ホストへの委譲は除く',
    routes.length === 1 && routes[0][0] === 'child' && routes[0][1] === 'left');
  liveIndexes.dispose();
  const hosts = ['left', 'right'];
  const roots = ['same', 'other'];
  const [left, right] = hosts.map(hostId => indexes.forHost(hostId));
  for (const index of [left, right]) index.watch(roots, undefined, { load: false, outline: true });
  await Promise.all(hosts.map(hostId => scoped.taskOutlines(roots, { hostId })));
  await flush();
  t.ok('概要はホストごとに一括取得し、処理中の要求は同じホストだけで共有する',
    sent.length === 2 && sent.every(a => a.outline && a.sessionIds.length === 2)
    && left.get('same-1', { outline: true })?.title === 'left' && right.get('same-1', { outline: true })?.title === 'right');
  await Promise.all([left.refresh(), right.refresh()]);
  await Promise.all(hosts.map(hostId => scoped.taskTrees(roots, { hostId })));
  t.ok('全件の保存先と表示を分け、ホスト内の一括取得を保つ', sent.length === 4
    && sent.slice(2).every(a => !a.outline && a.sessionIds.length === 2)
    && left.get('same-1')?.title === 'left' && right.get('same-1')?.title === 'right');
  await right.fetch(['same-1', 'other-1'], { known: true });
  t.ok('既知の行の更新は対象ホストへ一度だけ送る', sent.length === 5 && sent[4].hostId === 'right' && sent[4].taskIds.length === 2);
  indexes.update([{ ...treeOf('same')[0], title: 'live', status: 'running' }], 'right');
  await Promise.all(hosts.map(hostId => scoped.taskTrees(roots, { hostId })));
  t.ok('実行中の配信と保存結果の無効化はそのホストだけ', left.get('same-1').title === 'left'
    && right.get('same-1').title === 'live' && sent.length === 6 && sent[5].hostId === 'right' && sent[5].sessionIds.join() === 'same');
  const release = left.watch(['reopen'], undefined, { load: false });
  await left.refreshOutline(['reopen'], { force: false });
  release();
  left.watch(['reopen'], undefined, { load: false });
  await left.refreshOutline(['reopen'], { force: false });
  const reads = () => sent.filter(a => a.outline && a.sessionIds.includes('reopen'));
  t.ok('同じホストで会話に戻ると保存済みの概要を使う', reads().length === 1
    && left.get('reopen-1', { outline: true })?.title === 'left');
  await left.refreshOutline(['reopen']);
  t.ok('明示的な更新は対象ホストの概要だけをもう一度読む',
    reads().length === 2 && reads().every(a => a.hostId === 'left'));
  indexes.dispose();

  let running = true;
  const counted = createSessionStore({ cmd: async () => ({
    groups: [{ id: 'root', live: Number(running), ended: running ? 1 : 2, rows: [] }],
  }) });
  const summaries = createHostTaskIndexes(counted);
  const summaryIndex = summaries.forHost('here');
  summaryIndex.watch(['root'], undefined, { load: false, outline: true });
  await flush();
  const grand = { taskId: 'grand', parentSessionId: 'child', status: 'running' };
  summaryIndex.update([grand]);
  await flush();
  t.ok('孫が実行中なら根の集計に入る', summaryIndex.counts('root')?.live === 1);
  running = false;
  summaryIndex.update([{ ...grand, status: 'cancelled', notification: 'pending' }]);
  await flush();
  t.ok('通知待ちで配信に残っている孫も、取り消した時点で動作中の数から外れる',
    summaryIndex.counts('root')?.live === 0 && summaryIndex.counts('root')?.ended === 2);
  summaryIndex.update([]);
  await flush();
  const cached = await counted.taskOutlines(['root'], { hostId: 'here' });
  t.ok('孫の終了が閉じた入口と保存済みの集計に反映される',
    summaryIndex.counts('root')?.ended === 2 && cached.get('root').live === 0);
  summaries.dispose();
}
