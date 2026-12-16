import { taskTitle } from '../../core/task-title.mjs';
import { setAgentBrands } from '../../web/agent-brands.mjs';
import { liveDelegatedCount, backgroundTitle, taskTree, nativeChildren, backgroundTotals, childNativeEntry, backgroundKind, backgroundSummary, groupByOwner, visibleRows, workItems, createChildSubagentIndex, CHILD_LIST_PAGE, CHILD_ROWS_PER_PARENT } from '../../web/background-model.mjs';

export const name = 'background-model';
export const title = 'バックグラウンドのタイトル・集計・子孫の順序・入口の種類のまとめ';
export default async function(t) {
  t.ok('明示タイトルの空白を詰めて 40 文字に切る', taskTitle('  alpha\n  beta   ' + 'x'.repeat(50), 'fallback') === ('alpha beta ' + 'x'.repeat(50)).slice(0, 40));
  t.ok('絵文字を途中で切らず 40 文字にする', taskTitle('🚀'.repeat(40), 'fallback') === '🚀'.repeat(40));
  t.ok('未指定・空タイトルは依頼の最初の空でない行へ戻る', taskTitle('', '\n \n  first   line  \nsecond') === 'first line'
    && backgroundTitle({ task: '\n  old   task\nmore' }) === 'old task');
  const tasks = [
    { taskId: 'root-old', parentSessionId: 'top', sessionId: 'a', createdAt: 1, status: 'completed' },
    { taskId: 'grandchild', parentSessionId: 'b', sessionId: 'c', createdAt: 3, status: 'running' },
    { taskId: 'child', parentSessionId: 'a', sessionId: 'b', createdAt: 2, status: 'completed' },
    { taskId: 'root-new', parentSessionId: 'top', sessionId: 'd', createdAt: 4, status: 'running' },
    { taskId: 'elsewhere', parentSessionId: 'other', sessionId: 'e', createdAt: 5, status: 'completed' },
  ];
  const tree = taskTree(tasks, 'top');
  t.ok('新しい根を先にし、孫を親の直後に深さ付きで並べる', tree.map(x => `${x.task.taskId}:${x.depth}`).join() === 'root-new:0,root-old:0,child:1,grandchild:2');
  t.ok('直下の委譲数と根の状態を子孫へ渡す', tree[1].childCount === 1 && tree[2].childCount === 1 && tree[3].rootLive === false);
  // ---- 委譲した子の会話のネイティブの孫（走っている分は配信・終わった分は読み出し済み）
  const subs = [{ id: 'g1', sessionId: 'kid', origin: 'tool-1', startedAt: 1000, status: 'running' }, { id: 'x', sessionId: 'someone-else', origin: 'tool-9' }];
  const past = [{ id: 'g1-old', sessionId: 'kid', origin: 'tool-1', startedAt: 1000, status: 'completed' }, { id: 'g0', sessionId: 'kid', origin: 'tool-0', startedAt: 500, status: 'completed' },
    { id: 'g2', sessionId: 'kid', origin: 'tool-2', startedAt: 2000, status: 'completed' }];
  t.ok('子の会話の孫は、配信の分と読み出し済みの分を合わせ、同じ呼び出し（origin）は配信を取り、新しい順に並べる',
    nativeChildren('kid', subs, past).map(a => a.id).join() === 'g2,g1,g0');
  t.ok('別の会話の子・会話の無いタスク・配信の無い状態は孫に入れない', nativeChildren('kid', [{ id: 'x', sessionId: 'other' }]).length === 0
    && nativeChildren(null, subs, past).length === 0 && nativeChildren('kid', undefined, undefined).length === 0);
  const partial = [{ summary: true, live: true, count: 3 }, { source: 'task', live: true },
    { summary: true, live: false, count: 7 }, { source: 'native', live: true }];
  t.ok('停止確認は未取得の委譲も数え、終了済みとネイティブの子を含めない',
    liveDelegatedCount(partial) === 4 && liveDelegatedCount(partial.slice(0, 1)) === 3);
  const totals = backgroundTotals([{ group: 'agent', live: true }, { group: 'agent', live: false }, { group: 'agent', live: false }, { group: 'command', live: true }]);
  t.ok('稼働中は全種、完了はサブエージェントと Pleiad タスクを数える', totals.live === 2 && totals.ended === 2);
  const stale = backgroundTotals([{ group: 'agent', live: true }, { group: 'agent', live: false, hostStale: true }, { group: 'agent', live: false }]);
  t.ok('しばらく読めていないホストの孫の行（hostStale）は、稼働中にも完了にも数えない', stale.live === 1 && stale.ended === 1);

  // ---- 入口のチップ
  // ロゴのあるエージェントはサーバーのエージェントの記述から（web/agent-brands.mjs）。並びは一覧の順
  setAgentBrands(['claude', 'codex', 'antigravity'].map((id) => ({ id, label: id, brand: { logo: `${id}.svg`, mark: id !== 'claude' } })));
  const agent = (backend, extra = {}) => ({ group: 'agent', backend, live: true, ...extra });
  const command = () => ({ group: 'command', live: true });
  t.ok('種類: ロゴのある接続先はそのまま、それ以外の接続先は互換、コマンドは term',
    backgroundKind(agent('claude')) === 'claude' && backgroundKind(agent('codex')) === 'codex' && backgroundKind(agent('antigravity')) === 'antigravity'
    && backgroundKind(agent('openrouter')) === 'compat' && backgroundKind({ group: 'agent', live: true }) === 'compat' && backgroundKind(command()) === 'term');
  const mixed = backgroundSummary([agent('claude'), agent('claude'), agent('codex'), command(), agent('claude', { live: false })]);
  t.ok('種類ごとにまとめ、並びは Claude・Codex・ターミナル（終わったものは数えない）',
    mixed.live === 4 && mixed.groups.map(g => `${g.kind}:${g.n}`).join() === 'claude:2,codex:1,term:1' && mixed.visible.length === 3 && mixed.hidden === 0 && mixed.ended === 1);
  const reversed = backgroundSummary([command(), agent('codex'), agent('claude')]);
  t.ok('入れた順に依らず並びは固定', reversed.groups.map(g => g.kind).join() === 'claude,codex,term');
  const many = backgroundSummary([agent('claude'), agent('codex'), agent('antigravity'), agent('openrouter'), command(), command()]);
  t.ok('4 種類以上は 3 つまで並べ、残りの種類の数を hidden に', many.groups.length === 5 && many.visible.map(g => g.kind).join() === 'claude,codex,antigravity' && many.hidden === 2);
  const waiting = backgroundSummary([agent('claude'), agent('codex'), agent('antigravity'), agent('openrouter', { waiting: true }), command()]);
  t.ok('承認待ちを含む種類は先頭へ寄せ、「+N」に隠さない', waiting.visible[0].kind === 'compat' && waiting.visible[0].waiting === 1 && waiting.visible.length === 3 && waiting.hidden === 2);
  const allWaiting = backgroundSummary([agent('claude', { waiting: true }), agent('codex', { waiting: true }), agent('antigravity', { waiting: true }), agent('openrouter', { waiting: true }), agent('x')]);
  t.ok('承認待ちの種類が 3 を超えても全部出す', allWaiting.visible.length === 4 && allWaiting.visible.every(g => g.waiting) && allWaiting.hidden === 0);
  const ended = backgroundSummary([agent('claude', { live: false }), agent('codex', { live: false }), { group: 'command', live: false }]);
  t.ok('終わったものだけなら種類は出さず、完了の数だけ（コマンドは数えない）', ended.live === 0 && ended.groups.length === 0 && ended.ended === 2);

  // ---- 終わった子（根）の孫は、行として出しても入口の数に入れない。一覧を開いたかどうかで数が変わらないように
  const grandRunning = childNativeEntry({ status: 'running' }, false);
  const grandDone = childNativeEntry({ status: 'completed' }, false);
  t.ok('根が終わった孫は、走っていても終わった行（live: false・状態は分からない）で、入口に数えない印を持つ',
    grandRunning.live === false && grandRunning.inEntry === false && grandRunning.status === null && grandDone.status === 'completed');
  t.ok('根が走っている孫は何も足さない（状態は nativeItem が決める）', Object.keys(childNativeEntry({ status: 'running' }, true)).length === 0);
  const grandRow = (entry) => ({ group: 'agent', backend: 'codex', ...entry });
  const withoutGrand = [agent('claude'), { group: 'agent', backend: 'claude', live: false }];
  const withGrand = [...withoutGrand, grandRow(grandRunning), grandRow(grandDone)];
  t.ok('終わった根の孫の行を足しても、稼働中・完了の数は変わらない（一覧を開く前と後）',
    JSON.stringify(backgroundTotals(withGrand)) === JSON.stringify(backgroundTotals(withoutGrand))
    && backgroundTotals(withGrand).live === 1 && backgroundTotals(withGrand).ended === 1);
  const summaryWith = backgroundSummary(withGrand);
  t.ok('チップも、終わった根の孫は種類にも数にも出さない', summaryWith.live === 1 && summaryWith.groups.map(g => `${g.kind}:${g.n}`).join() === 'claude:1' && summaryWith.ended === 1);
  t.ok('ホストの孫の hostStale は、稼働中にも完了にも数えない（チップの完了も合わせる）',
    backgroundSummary([{ group: 'agent', live: false, hostStale: true }]).ended === 0 && backgroundTotals([{ group: 'agent', live: false, hostStale: true }]).ended === 0);

  const provisional = workItems({ roots: [null], tasks, subagents: [{ id: 'new' }, ...subs] });
  t.ok('正式な会話 ID が付く前は、送信中のサブエージェントだけを出す', provisional.length === 1 && provisional[0].agentId === 'new');
  const scoped = workItems({ roots: ['top', 'a'], tasks, scoped: true, waiting: () => false,
    subagents: [{ id: 'direct', sessionId: 'a' }], commands: [{ task: { id: 'cmd' }, entry: { sessionId: 'a' }, kindLabel: 'シェル', owner: 'top' }] });
  t.ok('チャンネルの根の会話に直接属するサブエージェントは、別の根の孫として重複しない',
    scoped.filter(item => item.agentId === 'direct').length === 1 && scoped.find(item => item.agentId === 'direct').owner === 'a'
    && scoped.find(item => item.taskId === 'root-old').childCount === 1);
  t.ok('scope 付きでも、呼び手が渡した裏のコマンドは落とさず、渡された根（bot）の持ち物にする',
    scoped.filter(item => item.group === 'command').length === 1 && scoped.find(item => item.group === 'command').owner === 'top');
  const remote = { taskId: 'host-root', parentSessionId: 'top', status: 'running', host: { hostId: 'remote' } };
  const child = { taskId: 'host-child', status: 'waiting', rawStatus: 'running', updatedAt: 1 };
  const workHost = now => workItems({ roots: ['top'], tasks: [remote], now, waiting: () => false,
    hostState: () => ({ hostOffline: true, hostUntil: 4000 }), hostTree: { get: () => [child], seenAt: () => 1000 } });
  const recent = workHost(2000)[1], expired = workHost(25_000)[1];
  t.ok('別ホストが切れた直後は承認待ちを出し、古くなった孫は最後に読んだ時刻を残して入口の数から外す',
    recent?.waiting === true && recent.hostOffline && recent.hostUntil === 4000
    && expired?.hostStale === true && !expired.live && expired.hostUntil === 1000);

  // ---- Channels のスレッドの一覧: bot（根の会話）ごとに分け、終わった親は limit 件までなど
  const row = (key, owner, live, extra = {}) => ({ key, group: 'agent', owner, live, ...extra });
  const items = [row('a1', 'owl', true, { rootLive: true }), row('l1', 'lynx', false, { rootLive: false }), row('a1c', 'owl', true, { depth: 1, rootLive: true }),
    row('a2', 'owl', false, { rootLive: false }), { key: 'cmd', group: 'command', owner: 'owl', live: true }, row('l2', 'lynx', true, { rootLive: true })];
  const groups = groupByOwner(items);
  t.ok('bot（根の会話）ごとに分け、出てくる順・中の順は元のまま。裏のコマンドも持ち主の bot の中に入れる', [...groups.keys()].join() === 'owl,lynx'
    && groups.get('owl').map(x => x.key).join() === 'a1,a1c,a2,cmd' && groups.get('lynx').map(x => x.key).join() === 'l1,l2');
  const rows = [row('r1', 'o', true, { rootLive: true }), row('r2', 'o', false, { rootLive: false }), row('r2c', 'o', false, { depth: 1, rootLive: false }),
    row('r3', 'o', false, { rootLive: false }), row('r3c', 'o', false, { depth: 1, rootLive: false })];
  const two = visibleRows(rows, 1);
  t.ok('動いている親は全部・終わった親は limit 件まで（子孫は親に付く）・残りの数を返す', two.rows.map(x => x.key).join() === 'r1,r2,r2c' && two.remaining === 1);
  const all = visibleRows(rows, 10);
  t.ok('limit 内なら全部出し、残りは 0', all.rows.length === 5 && all.remaining === 0);
  t.ok('根が動いていれば、終わった子孫も動いている親と一緒に出す', visibleRows([row('p', 'o', false, { rootLive: true }), row('c', 'o', false, { depth: 1, rootLive: true })], 0).rows.length === 2);

  // ---- 終わった子の孫の読み出し: 返事ごとに描き直さず、1 フレームに 1 回へまとめる
  const reads = [], answers = new Map(), frames = [], seen = [];
  let archive;
  archive = createChildSubagentIndex({
    subagents: id => { reads.push(id); return new Promise(resolve => answers.set(id, resolve)); },
    changed: () => seen.push(['ca', 'cb', 'cc', 'cd'].map(id => archive.rows(id, []).length).join('/')),
    scheduleFrame: fn => frames.push(fn),
  });
  const endedChildren = ['ca', 'cb', 'cc'].map(sessionId => ({ sessionId, status: 'completed', updatedAt: 1 }));
  archive.update(endedChildren);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  t.ok('読み出しの数と順は変えない（終わった子ごとに 1 本）', reads.join() === 'ca,cb,cc');
  for (const id of ['ca', 'cb', 'cc']) answers.get(id)({ subagents: [{ agentId: `native-${id}` }] });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  t.ok('同じフレームに届いた返事は、次のフレームの描き直し 1 回にまとめる', frames.length === 1 && seen.length === 0);
  frames.shift()();
  t.ok('まとめた描き直しには、そのフレームまでに届いた分が全部入る', seen.join() === '1/1/1/0');

  archive.update([...endedChildren, { sessionId: 'cd', status: 'completed', updatedAt: 1 }]);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  answers.get('cd')({ subagents: [{ agentId: 'native-cd' }] });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  t.ok('後から届いた返事は取り残さず、次のフレームにもう 1 回だけ描き直す', reads.join() === 'ca,cb,cc,cd' && frames.length === 1);
  frames.shift()();
  t.ok('追いついた描き直しにも最後の 1 本が入る', seen.join() === '1/1/1/0,1/1/1/1');
  archive.dispose();

  // ---- 一覧のページ単位の読み出し: 出す行の分だけを 1 回の要求でまとめ、1 ページを超えない
  const pages = [], pageAnswers = [];
  const paged = createChildSubagentIndex({
    subagentPages: ids => { pages.push(ids); return new Promise(resolve => pageAnswers.push(resolve)); },
    changed: () => {}, scheduleFrame: fn => fn(),
  });
  const pageTasks = Array.from({ length: CHILD_LIST_PAGE + 2 }, (_, i) => ({ sessionId: `p${i}`, status: 'completed', updatedAt: 1 }));
  paged.update([{ sessionId: 'live', status: 'running' }, { sessionId: 'host', host: true, status: 'completed' }, ...pageTasks]);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  t.ok('ページ単位: 動いている子・ホストの行を除き、1 ページ分を 1 回で問い合わせる',
    pages.length === 1 && pages[0].join() === pageTasks.slice(0, CHILD_LIST_PAGE).map(x => x.sessionId).join());
  paged.update(pageTasks);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  t.ok('ページ単位: 返事を待つ間は次の要求を重ねない', pages.length === 1);
  pageAnswers[0]({ parents: pageTasks.slice(0, CHILD_LIST_PAGE).map(x => ({ sessionId: x.sessionId, total: 1,
    children: [{ agentId: `n-${x.sessionId}`, origin: `tool-${x.sessionId}`, description: `heading ${x.sessionId}`, status: 'completed' }] })) });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  t.ok('ページ単位: 返事の子は親ごとに行になる', paged.rows('p0', []).map(x => x.id).join() === 'n-p0');
  t.ok('ページ単位: 行の見出しは id ではなく返事の見出し', paged.rows('p0', [])[0].description === 'heading p0');
  t.ok('ページ単位: origin が付くので、走っていたときの見出しで上書きできる',
    paged.rows('p0', [{ sessionId: 'p0', origin: 'tool-p0', description: 'live heading' }])[0].description === 'live heading');
  paged.update(pageTasks);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  t.ok('ページ単位: 読み終えた親は読み直さず、残りだけ問い合わせる', pages.length === 2 && pages[1].join() === `p${CHILD_LIST_PAGE},p${CHILD_LIST_PAGE + 1}`);
  paged.dispose();

  // ---- 子が CHILD_ROWS_PER_PARENT 件を超える親: 最初は先頭の分だけ、more で次の分を読む（行は消えない）
  const asks = [], replies = [];
  const tail = createChildSubagentIndex({
    subagentPages: (ids, offsets) => { asks.push({ ids, offsets }); return new Promise(resolve => replies.push(resolve)); },
    changed: () => {}, scheduleFrame: fn => fn(),
  });
  const qChild = k => ({ agentId: `q-${k}`, origin: `tool-q-${k}`, description: `heading q-${k}`, status: 'completed' });
  const answer = (from, to, total = 22) => replies.shift()({ parents: [{ sessionId: 'q', total,
    children: Array.from({ length: to - from }, (_, i) => qChild(from + i)) }] });
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  tail.update([{ sessionId: 'q', status: 'completed', updatedAt: 1 }]);
  await settle();
  answer(0, CHILD_ROWS_PER_PARENT);
  await settle();
  t.ok('続き: 最初は先頭の分だけ読み、残りの数を持つ',
    asks.length === 1 && !asks[0].offsets && tail.rows('q', []).length === CHILD_ROWS_PER_PARENT && tail.remaining('q') === 2);
  tail.more('q');
  tail.more('q');
  await settle();
  t.ok('続き: more は読んだ数を offset にして 1 回だけ頼む', asks.length === 2 && asks[1].ids.join() === 'q' && asks[1].offsets.q === CHILD_ROWS_PER_PARENT);
  answer(CHILD_ROWS_PER_PARENT, 22);
  await settle();
  t.ok('続き: 続きの行が足され、残りは 0', tail.rows('q', []).length === 22 && tail.remaining('q') === 0
    && tail.rows('q', []).at(-1).description === 'heading q-21');
  tail.more('q');
  await settle();
  t.ok('続き: 読み切った親には頼まない', asks.length === 2);
  tail.update([{ sessionId: 'q', status: 'completed', updatedAt: 2 }]);
  await settle();
  answer(0, CHILD_ROWS_PER_PARENT);
  await settle();
  t.ok('続き: 親が変わって先頭を読み直しても、巻いて読んだ行は消えない',
    asks.length === 3 && !asks[2].offsets && tail.rows('q', []).length === 22 && tail.remaining('q') === 0);
  tail.dispose();
}
