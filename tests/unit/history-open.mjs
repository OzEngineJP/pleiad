// 会話を開いてから最新が見えるまでの印（web/history-open.mjs → web/slow-client.mjs → core/slow-log.mjs の history-open）:
//   - 速く開けたときは何も残さない。1 秒以上かかった・最新より先に古い行が見えた・見えないまま閉じたときだけ 1 行
//   - 行には読みの内訳（サーバー・往復・大きさ・件数）、開いた直後の手前の読み足しの回数を載せる
//   - 走っているサブエージェントの読み直しは、作り直しが 1 秒以上のときだけ
//   - 返事の待ち時間と大きさは transport の onReply から取る。本文・題・パスは記録に残らない
//   - [loadSession] の行に会話の id・時刻・件数が載る
import { commandResponse } from '../../core/protocol.mjs';
import { sanitizeSlowEntry } from '../../core/slow-log.mjs';
import { createLoadTiming } from '../../core/load-timing.mjs';
import { createSlowClient } from '../../web/slow-client.mjs';
import { createTransport, replyWatch } from '../../web/transport.mjs';
import { startHistoryOpen, noteOlderLoad, oldRowsShowing, HISTORY_OPEN_SLOW_MS, HISTORY_OPEN_TAIL_MS } from '../../web/history-open.mjs';

export const name = 'history-open';
export const title = '会話を開いてから最新が見えるまでの印（遅い・古い行が先に見えた・閉じたときだけ残す）';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => performance.now();
const reply = (r) => { for (const listener of [...replyWatch.listeners]) listener(r); };

export default async function (t) {
  t.ok('しきい値は 1 秒、見えた後に重さを数え続けるのは 2 秒', HISTORY_OPEN_SLOW_MS === 1000 && HISTORY_OPEN_TAIL_MS === 2000);

  // ---- 古い行が見えているか（欄があふれていて、末尾が下の外にある）
  t.ok('古い行が見えている: 末尾から 60px より上にいるときだけ', oldRowsShowing({ clientHeight: 100, scrollHeight: 1000, scrollTop: 0 })
    && !oldRowsShowing({ clientHeight: 100, scrollHeight: 1000, scrollTop: 850 })
    && !oldRowsShowing({ clientHeight: 100, scrollHeight: 100, scrollTop: 0 })
    && !oldRowsShowing({ clientHeight: 0, scrollHeight: 1000, scrollTop: 0 }) && !oldRowsShowing(null));

  // ---- 印の出る条件。同時に走らせ、見えた後の 2 秒を 1 回だけ待つ
  const records = new Map();
  const record = (key) => { records.set(key, []); return (entry) => records.get(key).push(entry); };
  const before = replyWatch.listeners.size;

  const idle = startHistoryOpen({ record: null, pane: 'child', sessionId: 's-idle' });
  t.ok('印を渡す先が無い（会話だけの窓・記録の口が無い）なら何も見張らない', replyWatch.listeners.size === before && typeof idle.shown === 'function');

  // 速く開けた: 残さない
  const fast = startHistoryOpen({ record: record('fast'), pane: 'child', sessionId: 's-fast', from: 'card' });
  fast.load({ messages: [1, 2] });
  fast.shown();

  // 遅く開けた: 内訳を載せて 1 行
  const slow = startHistoryOpen({ record: record('slow'), pane: 'child', sessionId: 's-slow', from: 'card', at: now() - 1500, running: true, backend: 'codex' });
  reply({ command: 'loadSession', args: { sessionId: 's-slow', older: 5 }, ms: 40, bytes: 10 });   // 手前の読み足しの返事は数えない
  reply({ command: 'loadSession', args: { sessionId: 's-slow' }, ms: 1300, bytes: 4567 });
  reply({ command: 'loadSession', args: { sessionId: 's-slow' }, ms: 9, bytes: 1 });              // 2 回目以降も数えない
  slow.load({ messages: [1, 2, 3], base: 7, serverMs: 1100 });
  noteOlderLoad('s-other');            // ほかの会話の読み足しは数えない
  slow.shown();
  setTimeout(() => noteOlderLoad('s-slow'), 100);   // 見えた直後の読み足しは数える

  // 速くても、最新より先に古い行が見えたら残す
  const log = { clientHeight: 100, scrollHeight: 1000, scrollTop: 0 };
  const oldFirst = startHistoryOpen({ record: record('oldFirst'), pane: 'main', sessionId: 's-old', from: 'list', log });
  oldFirst.load({ messages: new Array(40).fill(0) });
  setTimeout(() => { log.scrollTop = 900; oldFirst.shown(); }, 80);

  // 読む前の欄（前の会話のまま）が上にいても、古い行とは数えない
  const prevLog = { clientHeight: 100, scrollHeight: 1000, scrollTop: 0 };
  const notYet = startHistoryOpen({ record: record('notYet'), pane: 'main', sessionId: 's-prev', log: prevLog });
  setTimeout(() => { prevLog.scrollTop = 900; notYet.load({ messages: [1] }); notYet.shown(); }, 80);

  // 見えないまま閉じた: 1 秒以上なら closed で残す。速く閉じたなら残さない
  let open = true;
  startHistoryOpen({ record: record('closed'), pane: 'child', sessionId: 's-closed', at: now() - 1200, alive: () => open });
  startHistoryOpen({ record: record('closedFast'), pane: 'child', sessionId: 's-closed-fast', alive: () => open });
  setTimeout(() => { open = false; }, 40);

  // 走っているサブエージェントの読み直し: 作り直しが 1 秒以上のときだけ。開いてからの時間は問わない
  const rereadSlow = startHistoryOpen({ record: record('rereadSlow'), pane: 'subagent', sessionId: 's-parent', agentId: 'a-1', phase: 'reread', running: true });
  reply({ command: 'loadSubagent', args: { sessionId: 's-parent', agentId: 'a-2' }, ms: 1, bytes: 1 });   // 別のサブエージェント
  reply({ command: 'loadSubagent', args: { sessionId: 's-parent', agentId: 'a-1' }, ms: 300, bytes: 800 });
  rereadSlow.load({ messages: new Array(300).fill(0), serverMs: 90 });
  rereadSlow.build(1250);
  rereadSlow.shown();
  const rereadFast = startHistoryOpen({ record: record('rereadFast'), pane: 'subagent', sessionId: 's-parent', agentId: 'a-1', phase: 'reread', at: now() - 5000 });
  rereadFast.build(200);
  rereadFast.shown();

  // スレッド: 1 回の開きで出る channels.read をまとめて数え、描いた行数も載せる
  const thread = startHistoryOpen({ record: record('thread'), pane: 'thread', sessionId: 't-1', channelId: 'ch-th', at: now() - 1400 });
  reply({ command: 'invoke', args: { op: 'channels.read', args: { channelId: 'ch-other', threadId: 't-1' } }, ms: 900, bytes: 90000 });   // 別のチャンネル
  reply({ command: 'invoke', args: { op: 'channels.get', args: { channelId: 'ch-th' } }, ms: 900, bytes: 90000 });                        // 別の命令
  reply({ command: 'invoke', args: { op: 'channels.read', args: { channelId: 'ch-th', threadId: 't-1' } }, ms: 210, bytes: 5200 });
  reply({ command: 'invoke', args: { op: 'channels.read', args: { channelId: 'ch-th', threadId: 't-2' } }, ms: 90, bytes: 300 });
  thread.paint(51);
  thread.paint(0);
  thread.shown();
  // 手前の読み足し（phase: older）: 足した行数と、その 1 回の読みを載せる
  const older = startHistoryOpen({ record: record('older'), pane: 'thread', sessionId: 't-1', channelId: 'ch-th', phase: 'older', at: now() - 1300 });
  reply({ command: 'invoke', args: { op: 'channels.read', args: { channelId: 'ch-th', threadId: 't-1', before: 'p-1' } }, ms: 480, bytes: 4000 });
  older.paint(20);
  older.shown();

  // 読めなかった（失敗は別の印が持つ）: 残さない
  startHistoryOpen({ record: record('cancelled'), pane: 'child', sessionId: 's-cancel', at: now() - 3000 }).cancel();
  // 渡す先が投げても、画面の側へは投げない
  const throwing = startHistoryOpen({ record: () => { throw new Error('boom'); }, pane: 'child', sessionId: 's-throw', at: now() - 2000 });
  throwing.load({ messages: [] });
  throwing.shown();

  await wait(HISTORY_OPEN_TAIL_MS + 400);

  t.ok('速く開けたときは残さない', records.get('fast').length === 0, JSON.stringify(records.get('fast')));
  const [s] = records.get('slow');
  t.ok('1 秒以上かかったら 1 行: 窓・入口・走っているか・バックエンド・中継か・かかった時間', records.get('slow').length === 1
    && s.pane === 'child' && s.sessionId === 's-slow' && s.from === 'card' && s.phase === 'open' && s.running === true && s.backend === 'codex'
    && s.relay === false && s.ms >= 1500 && s.ms < 4000 && s.closed === undefined, JSON.stringify(records.get('slow')));
  t.ok('内訳: サーバー・往復の時間と大きさ（最初の返事だけ）・渡った件数と全体の件数', s?.serverMs === 1100 && s.replyMs === 1300 && s.bytes === 4567
    && s.served === 3 && s.total === 10, JSON.stringify(s));
  t.ok('開いた直後の手前の読み足しを数える（同じ会話の分だけ）。古い行が先に見えたかも載る', s?.olderAuto === 1 && s.oldFirst === false, JSON.stringify(s));
  const [o] = records.get('oldFirst');
  t.ok('速くても、最新より先に古い行が見えたら残す', records.get('oldFirst').length === 1 && o.oldFirst === true && o.ms < HISTORY_OPEN_SLOW_MS && o.pane === 'main' && o.from === 'list',
    JSON.stringify(records.get('oldFirst')));
  t.ok('読む前の欄（前の会話）が上にいても、古い行が先に見えたとは数えない', records.get('notYet').length === 0, JSON.stringify(records.get('notYet')));
  const [c] = records.get('closed');
  t.ok('見えないまま閉じたら、1 秒以上なら closed で残し、速く閉じたなら残さない', records.get('closed').length === 1 && c.closed === true && c.ms >= 1200
    && records.get('closedFast').length === 0, JSON.stringify([...records.get('closed'), ...records.get('closedFast')]));
  const [r] = records.get('rereadSlow');
  t.ok('走っているサブエージェントの読み直しは、作り直しが 1 秒以上のときだけ（開いた時間は問わない）', records.get('rereadSlow').length === 1
    && r.phase === 'reread' && r.pane === 'subagent' && r.agentId === 'a-1' && r.buildMs === 1250 && r.replyMs === 300 && r.bytes === 800 && r.served === 300
    && r.olderAuto === undefined && r.oldFirst === undefined && records.get('rereadFast').length === 0, JSON.stringify([...records.get('rereadSlow'), ...records.get('rereadFast')]));
  const [th] = records.get('thread');
  t.ok('スレッド: 同じチャンネルの channels.read だけを回数・時間・大きさにまとめ、描いた行数も載せる', records.get('thread').length === 1
    && th.pane === 'thread' && th.sessionId === 't-1' && th.phase === 'open' && th.reads === 2 && th.readMs === 300 && th.bytes === 5500
    && th.painted === 51 && th.replyMs === undefined && th.serverMs === undefined, JSON.stringify(records.get('thread')));
  const [od] = records.get('older');
  t.ok('スレッドの手前の読み足し: phase が older で、その 1 回の読みと足した行数を持つ（olderAuto は持たない）', records.get('older').length === 1
    && od.pane === 'thread' && od.phase === 'older' && od.reads === 1 && od.readMs === 480 && od.bytes === 4000 && od.painted === 20
    && od.olderAuto === undefined && od.oldFirst === undefined, JSON.stringify(records.get('older')));
  t.ok('読めなかったときは残さない', records.get('cancelled').length === 0);
  t.ok('終わった印は返事の見張りを外す（開いたまま溜まらない）', replyWatch.listeners.size === before, String(replyWatch.listeners.size));

  // ---- 記録の消毒: history-open の欄だけを残し、本文・題・パスを落とす
  const clean = sanitizeSlowEntry({ ...s, kind: 'history-open', source: 'client', text: 'SECRET BODY', title: 'Secret title', path: 'C:/Users/x/secret.txt', prompt: 'leak' });
  const cleanText = JSON.stringify(clean);
  t.ok('history-open の行は、id・数・時間・印だけを残す', clean?.kind === 'history-open' && clean.pane === 'child' && clean.from === 'card'
    && clean.serverMs === 1100 && clean.replyMs === 1300 && clean.bytes === 4567 && clean.served === 3 && clean.total === 10 && clean.olderAuto === 1
    && clean.oldFirst === false && clean.running === true && clean.backend === 'codex' && !/secret|SECRET|leak|Users/.test(cleanText), cleanText);
  const cleanThread = sanitizeSlowEntry({ ...th, kind: 'history-open', source: 'client', text: 'SECRET BODY', title: 'Secret title', path: 'C:/work/secret.txt' });
  const cleanThreadText = JSON.stringify(cleanThread);
  t.ok('history-open: スレッドの行も、窓・回数・時間・描いた行数だけを残す', cleanThread?.pane === 'thread' && cleanThread.reads === 2
    && cleanThread.readMs === 300 && cleanThread.bytes === 5500 && cleanThread.painted === 51 && !/secret|SECRET|Users/.test(cleanThreadText), cleanThreadText);
  t.ok('history-open: 知らない窓・時間の無い行は捨て、印の形でない id は落とす',
    sanitizeSlowEntry({ kind: 'history-open', pane: 'popup', ms: 2000 }) === null && sanitizeSlowEntry({ kind: 'history-open', pane: 'child' }) === null
    && sanitizeSlowEntry({ kind: 'history-open', pane: 'subagent', ms: 2000, agentId: 'a b/c', from: 'menu', phase: 'boot' })?.agentId === undefined
    && sanitizeSlowEntry({ kind: 'history-open', pane: 'subagent', ms: 2000, from: 'menu' })?.from === undefined
    && sanitizeSlowEntry({ kind: 'history-open', pane: 'child', ms: 2000, closed: true })?.closed === true);
  // 開いた印は app.reportSlow（slow-commands.log）へ、時刻を付けて渡る
  const sent = [];
  const slowClient = createSlowClient({ thresholds: { clientMs: 200, submitMs: 200 }, isConnected: () => true, sendBatch: async (entries) => { sent.push(...entries); } });
  slowClient.recordHistoryOpen({ ...s, kind: 'other' });
  await slowClient.flush();
  t.ok('画面の印は history-open として、時刻と client の印を付けて送る', sent.length === 1 && sent[0].kind === 'history-open' && sent[0].source === 'client'
    && typeof sent[0].at === 'string' && sent[0].ms === s.ms, JSON.stringify(sent));

  // ---- 返事の見張り: 命令・引数・待った時間・大きさ（文字数）を渡す。中身は渡さない
  const replies = [];
  const socket = { readyState: WebSocket.OPEN, sent: [], send(m) { this.sent.push(JSON.parse(m)); }, emit(frame) { this.onmessage({ data: JSON.stringify(frame) }); }, close() { this.onclose?.(); } };
  let releaseBulk;
  const wire = createTransport({ message: (k) => k, canSend: () => true, onReply: (x) => replies.push(x),
    fetchBulk: (_url, noteBytes) => new Promise((resolve) => { releaseBulk = () => { noteBytes(12345); resolve({ messages: [] }); }; }) });
  wire.attach(socket, { open() {}, close() {} });
  const small = wire.request('loadSubagent', { sessionId: 's-1', agentId: 'a-1' });
  socket.emit(commandResponse(socket.sent[0].id, true, null, { messages: ['x'] }));
  await small;
  const big = wire.request('loadSession', { sessionId: 's-1' }, { bulk: true });
  socket.emit(commandResponse(socket.sent[1].id, true, null, { bulk: '/bulk/x' }));
  releaseBulk();
  await big;
  t.ok('返事ごとに命令・引数・待った時間・大きさを渡す（大きい返事は運んだ文字数）', replies.length === 2
    && replies[0].command === 'loadSubagent' && replies[0].args.agentId === 'a-1' && replies[0].bytes > 0 && replies[0].ms >= 0 && replies[0].bulk === false
    && replies[1].command === 'loadSession' && replies[1].bytes === 12345 && replies[1].bulk === true && !('result' in replies[0]), JSON.stringify(replies));
  socket.close();

  // ---- サーバーの [loadSession] の行に、会話の id・時刻・件数
  const lines = [];
  let tick = 0;
  const timing = createLoadTiming({ sid: 's-load', now: () => tick, clock: () => Date.parse('2026-12-04T01:02:03Z'), log: (line) => lines.push(line) });
  timing.note({ served: 50, total: 900 });
  tick = 450;
  timing.finish('open');
  const logged = lines.length === 1 ? JSON.parse(lines[0].slice(lines[0].indexOf('{'))) : null;
  t.ok('[loadSession] の行に sid・at・n（渡した件数と全体）が載る', logged?.sid === 's-load' && logged.at === '2026-12-04T01:02:03.000Z'
    && logged.n?.served === 50 && logged.n?.total === 900 && logged.totalMs === 450 && logged.mode === 'open', lines[0]);

  // ---- 画面の history-open の sessionId と、サーバーの [loadSession] の sid は同じ id（loadSession の args.sessionId）。1 本の grep でつながる
  const [slowEntry] = records.get('slow');
  const serverLines = [];
  const serverTiming = createLoadTiming({ sid: 's-slow', threshold: 0, log: (line) => serverLines.push(line) });
  serverTiming.note({ backend: 'codex', served: 3, total: 10 });
  serverTiming.finish('open');
  const serverRow = JSON.parse(serverLines[0].slice(serverLines[0].indexOf('{')));
  t.ok('画面の history-open と [loadSession] は、sessionId と sid・backend が同じ値で突き合わせられる',
    slowEntry.sessionId === serverRow.sid && slowEntry.backend === serverRow.backend && slowEntry.served === serverRow.n.served && slowEntry.total === serverRow.n.total,
    JSON.stringify({ slowEntry, serverRow }));
}
