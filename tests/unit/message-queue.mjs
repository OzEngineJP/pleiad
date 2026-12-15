import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { blocksNotice, createMessageQueue } from '../../core/message-queue.mjs';
import { readSessions } from '../lib/data-store.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';

export const name = 'message-queue';
export const title = '実行中の送信を保存し、順序・取消・再接続・途中入力を保つ';
export default async function(t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-outbox-'));
  const dataDir = path.join(scratch, 'data');
  const gates = await createFakeGates(scratch);
  let server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', ...gates.env }, dataDir });
  let c = await open(server);
  try {
    const { sessionId } = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });
    await c.cmd('runTurn', { sessionId, prompt: 'ask' });
    const permission = await c.waitFor(e => e.type === 'permission');
    const first = { sessionId, messageId: 'message-0001', prompt: 'echo:first' };
    await Promise.all([c.cmd('sendMessage', first), c.cmd('sendMessage', first)]);
    await c.cmd('sendMessage', { sessionId, messageId: 'message-0002', prompt: 'echo:second' });
    await c.cmd('sendMessage', { sessionId, messageId: 'message-0003', prompt: 'echo:cancel' });
    await c.cmd('messageAction', { sessionId, messageId: 'message-0003', action: 'cancel' });
    let queue = await c.cmd('listMessages', { sessionId });
    t.ok('同じIDの再送は増えず、本文と順序を保持', queue.length === 3 && queue[0].args.prompt === 'echo:first');
    const saved = readSessions(dataDir);
    t.ok('受領応答より先にディスクへ保存', saved[sessionId].outbox[1].args.prompt === 'echo:second');
    c.close(); c = await open(server);
    t.ok('接続し直しても送信待ちを取得できる', (await c.cmd('listMessages', { sessionId }))[0].status === 'queued');
    await c.cmd('resolvePermission', { id: permission.id, allow: true });
    await c.waitFor(e => e.type === 'outbox' && e.messages[1]?.status === 'sent', { ms: 5000 });
    await c.waitFor(e => e.type === 'text.delta' && e.text.includes('second'), { ms: 5000 });
    await c.waitFor(e => e.type === 'running' && e.count === 0, { ms: 5000, from: c.events.findIndex(e => e.type === 'userMessage' && e.messageId === 'message-0002') });
    const history = await c.cmd('loadSession', { sessionId });
    const users = history.messages.filter(m => m.role === 'user').map(m => m.text);
    t.ok('完了後に順番どおり一度だけ実行、取消は実行しない', JSON.stringify(users) === JSON.stringify(['ask', 'echo:first', 'echo:second']), JSON.stringify(users));
    const from = c.mark();
    await c.cmd('runTurn', { sessionId, prompt: 'slow' });
    await c.waitFor(e => e.type === 'activity', { from, ms: 3000 });
    await c.cmd('sendMessage', { sessionId, messageId: 'message-0004', prompt: 'echo:paused' });
    await c.cmd('abort', { sessionId });
    await c.waitFor(e => e.type === 'turnEnd', { from, ms: 3000 });
    t.ok('停止は待機メッセージも保留し、勝手に再開しない', (await c.cmd('listMessages', { sessionId }))[3].status === 'paused');
    c.close(); await server.stop();
    server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', ...gates.env }, dataDir }); c = await open(server);
    queue = await c.cmd('listMessages', { sessionId });
    t.ok('サーバー再起動後も本文を保持', queue[3].args.prompt === 'echo:paused');
    // A fresh conversation permits testing startup validation without relying on fake's volatile history.
    const bad = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });
    await c.cmd('sendMessage', { sessionId: bad.sessionId, messageId: 'message-0005', prompt: 'echo:kept', cwd: path.join(scratch, 'missing') });
    await c.waitFor(e => e.type === 'outbox' && e.messages.some(m => m.status === 'failed'), { ms: 3000 });
    t.ok('開始失敗でも入力が再送可能な状態で残る', (await c.cmd('listMessages', { sessionId: bad.sessionId }))[0].status === 'failed');
    // バックエンドがプロンプトを渡す前に失敗した。送信済みのまま消さず、失敗として残す。失敗の表示は 1 回だけ
    const lost = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });
    const lostFrom = c.mark();
    const lostSend = { sessionId: lost.sessionId, messageId: 'message-0006', prompt: 'undelivered' };
    const accepted = await c.cmd('sendMessage', lostSend);
    t.ok('送信受付の応答に一覧を読み直さず表示できる項目がある', accepted.id === lostSend.messageId);
    await c.waitFor(e => e.type === 'turnEnd', { from: lostFrom, ms: 3000 });
    const lostItem = (await c.cmd('listMessages', { sessionId: lost.sessionId }))[0];
    t.ok('渡す前の失敗は送信済みにせず、エラー付きの失敗で残す', lostItem.status === 'failed' && lostItem.error?.includes('before the prompt'), JSON.stringify(lostItem));
    const errors = c.events.slice(lostFrom).filter(e => e.type === 'turnResult' && e.outcome === 'error');
    t.ok('同じ失敗を 2 回知らせず、失敗した発言の ID を付ける',
      errors.length === 1 && errors[0].messageId === 'message-0006', JSON.stringify(errors));
    t.ok('渡す前の失敗には送信済みの合図を出さない',
      !c.events.slice(lostFrom).some(e => e.type === 'userMessage.delivered' && e.messageId === 'message-0006'));
    const peer = await open(server);
    try {
      const create = { backend: 'fake', cwd: ROOT, requestId: crypto.randomUUID(), includeSession: true };
      const from = peer.mark();
      const created = await c.cmd('newSession', create);
      const announced = await peer.waitFor(e => e.type === 'sessionsChanged' && e.sessionId === created.sessionId, { from });
      const sessionId = created.sessionId;
      t.ok('作成応答と別端末への通知に正式な一覧行がある', created.session.id === sessionId
        && announced.session.id === sessionId && announced.requestId === create.requestId);
      t.ok('従来の監視開始の応答は ok', await c.cmd('watchSession', { sessionId }) === 'ok');
      t.ok('作成直後は空の履歴を読まずに監視を始められる', (await c.cmd('watchSession', { sessionId, checkEmpty: true })).empty === true);
      await peer.cmd('saveDraft', { sessionId, text: '別端末の下書き', revision: 'other-device' });
      const watched = await c.cmd('watchSession', { sessionId, checkEmpty: true });
      t.ok('別端末が先に保存した下書きを受け取り、発言がまだ無いことが分かる', watched.empty === true
        && watched.draft.text === '別端末の下書き' && watched.draft.revision === 'other-device');
      const send = { sessionId, messageId: crypto.randomUUID(), prompt: 'echo:stage 3b' };
      const beforeSend = peer.mark();
      await c.cmd('sendMessage', send);
      c.close();
      c = await open(server);
      const replay = await c.cmd('newSession', create);
      await c.cmd('sendMessage', send);
      await peer.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { from: beforeSend, ms: 5000 });
      const rows = await c.cmd('listSessions');
      const history = await c.cmd('loadSession', { sessionId });
      t.ok('再接続して同じ作成要求を再試行しても会話は一つ', replay.sessionId === sessionId && rows.filter(row => row.id === sessionId).length === 1);
      t.ok('受付直後の再接続で同じ発言を送っても保存と配送は一度', (await c.cmd('listMessages', { sessionId })).filter(item => item.id === send.messageId).length === 1
        && history.messages.filter(message => message.role === 'user' && message.text === send.prompt).length === 1);
    } finally { peer.close(); }
    // contextBridge.open がバックエンドへ渡す前に失敗しても、同じ送信 ID を failed に戻す。
    const overflow = path.join(scratch, 'mcp-overflow');
    await fs.mkdir(path.join(overflow, '.git'), { recursive: true });
    await fs.writeFile(path.join(overflow, '.mcp.json'), JSON.stringify({ mcpServers: Object.fromEntries(
      Array.from({ length: 33 }, (_, i) => [`fixture${i}`, { command: process.execPath, args: ['--version'] }])) }));
    await c.cmd('setContextSettings', { cwd: overflow, place: overflow, kind: 'mcp', value: {
      owner: 'ply', user: { sources: [], excludePaths: [] }, directory: { sources: ['claude'], excludePaths: [] },
    } });
    const bridgeFail = await c.cmd('newSession', { backend: 'fake', cwd: overflow });
    const bridgeFrom = c.mark();
    await c.cmd('sendMessage', { sessionId: bridgeFail.sessionId, messageId: 'message-0007', prompt: 'echo:bridge-fail' });
    await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === bridgeFail.sessionId, { from: bridgeFrom, ms: 3000 });
    const [bridgeItem] = await c.cmd('listMessages', { sessionId: bridgeFail.sessionId });
    const bridgeEvents = c.events.slice(bridgeFrom).filter(e => e.sessionId === bridgeFail.sessionId);
    t.ok('MCP 接続の準備失敗もエラー付き failed に戻り、発言は失敗より先に届く',
      bridgeItem.status === 'failed' && Boolean(bridgeItem.error)
      && bridgeEvents.findIndex(e => e.type === 'userMessage') >= 0
      && bridgeEvents.findIndex(e => e.type === 'userMessage') < bridgeEvents.findIndex(e => e.type === 'turnResult')
      && bridgeEvents.some(e => e.type === 'turnResult' && e.messageId === 'message-0007')
      && !bridgeEvents.some(e => e.type === 'userMessage.delivered' && e.messageId === 'message-0007'),
      JSON.stringify({ item: bridgeItem, events: bridgeEvents.map(e => e.type) }));
    // ターンは始まったが、渡す前に中断された発言（台本 pre-hold。中断は失敗でなく普通に戻る）は、
    // sent のままにせず failed に戻す。failed はエージェントに渡っていないので、再送できる
    const held = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });
    const heldFrom = c.mark();
    await c.cmd('sendMessage', { sessionId: held.sessionId, messageId: 'message-0008', prompt: 'pre-hold:gate-lost' });
    await c.waitFor(e => e.type === 'outbox' && e.sessionId === held.sessionId && e.messages[0]?.status === 'sent', { ms: 3000 });
    await c.cmd('abort', { sessionId: held.sessionId });
    await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === held.sessionId, { from: heldFrom, ms: 3000 });
    const heldEvents = c.events.slice(heldFrom).filter(e => e.sessionId === held.sessionId);
    const heldItem = (await c.cmd('listMessages', { sessionId: held.sessionId }))[0];
    t.ok('渡す前の中断は送信済みにせず、エラー付きの失敗で残す',
      heldItem.status === 'failed' && Boolean(heldItem.error), JSON.stringify(heldItem));
    t.ok('渡す前の中断には送信済みの合図を出さない',
      !heldEvents.some(e => e.type === 'userMessage.delivered' && e.messageId === 'message-0008'));
    // 失敗の発言の「再送する」は、開いたゲートを越えて普通に届く
    await gates.open('gate-lost');
    await c.cmd('messageAction', { sessionId: held.sessionId, messageId: 'message-0008', action: 'retry' });
    await c.waitFor(e => e.type === 'userMessage.delivered' && e.messageId === 'message-0008', { ms: 5000 });
    t.ok('再送すると同じ発言が届く', (await c.cmd('listMessages', { sessionId: held.sessionId }))[0].status === 'sent');
    // failed の発言は、中断した会話の「再開」（resume → retryPaused({failed:true})）でも自動で送り直される。
    // 渡った合図を出せるバックエンドでは「渡っていない」が確かなので、送り直してよい（対極: server-antigravity の quiet）
    const held2 = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });
    await c.cmd('sendMessage', { sessionId: held2.sessionId, messageId: 'message-0009', prompt: 'pre-hold:gate-auto' });
    await c.waitFor(e => e.type === 'outbox' && e.sessionId === held2.sessionId && e.messages[0]?.status === 'sent', { ms: 3000 });
    await c.cmd('abort', { sessionId: held2.sessionId });
    await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === held2.sessionId, { ms: 3000 });
    await gates.open('gate-auto');
    const resumed = await c.cmd('resume', { sessionId: held2.sessionId });
    t.ok('中断した会話の再開は、渡らなかった発言（failed）を自動で送信待ちへ戻す', resumed?.sent === 'outbox', JSON.stringify(resumed));
    await c.waitFor(e => e.type === 'userMessage.delivered' && e.messageId === 'message-0009', { ms: 5000 });
    t.ok('再開の自動再送で同じ発言が届く', (await c.cmd('listMessages', { sessionId: held2.sessionId }))[0].status === 'sent');
  } finally { c.close(); await server.stop(); await fs.rm(scratch, { recursive: true, force: true }); }

  // 会話をまたいだ同時実行の本数に上限は無い。ほかの会話が走っていても、新しい会話の送信は待たずに届く
  // （以前の PLEIAD_MAX_TURNS が残っていても効かない）
  const limitDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-outbox-limit-'));
  const limitServer = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_MAX_TURNS: '1' }, dataDir: path.join(limitDir, 'data') });
  const lc = await open(limitServer);
  try {
    const busy = await lc.cmd('newSession', { backend: 'fake', cwd: ROOT });
    await lc.cmd('runTurn', { sessionId: busy.sessionId, prompt: 'ask' });
    const permission = await lc.waitFor(e => e.type === 'permission');
    const fresh = await lc.cmd('newSession', { backend: 'fake', cwd: ROOT });
    const freshFrom = lc.mark();
    await lc.cmd('sendMessage', { sessionId: fresh.sessionId, messageId: 'message-0101', prompt: 'echo:fresh' });
    await lc.waitFor(e => e.type === 'outbox' && e.sessionId === fresh.sessionId && e.messages[0]?.status === 'sent', { ms: 5000 });
    await lc.waitFor(e => e.type === 'userMessage.delivered' && e.messageId === 'message-0101', { ms: 5000, from: freshFrom });
    const freshEvents = lc.events.slice(freshFrom).filter(e => e.sessionId === fresh.sessionId);
    // 渡った合図を出さないバックエンドでも、返答が届いた時点で「送信中」を外す
    const silent = await lc.cmd('newSession', { backend: 'fake', cwd: ROOT });
    const silentFrom = lc.mark();
    await lc.cmd('sendMessage', { sessionId: silent.sessionId, messageId: 'message-0102', prompt: 'silent:hello' });
    await lc.waitFor(e => e.type === 'turnEnd' && e.sessionId === silent.sessionId, { ms: 5000, from: silentFrom });
    const silentEvents = lc.events.slice(silentFrom).filter(e => e.sessionId === silent.sessionId).map(e => e.type);
    t.ok('合図の無いバックエンドは返答の中身で渡ったとみなす',
      silentEvents.includes('userMessage.delivered') && silentEvents.indexOf('userMessage.delivered') < silentEvents.indexOf('turnEnd'), JSON.stringify(silentEvents));
    const initial = freshEvents.find(e => e.type === 'userMessage' && e.messageId === 'message-0101');
    t.ok('初回発言も送信中として流し、準備後に同じ ID の配達を知らせる', initial?.pending === true
      && freshEvents.findIndex(e => e === initial) < freshEvents.findIndex(e => e.type === 'userMessage.delivered' && e.messageId === 'message-0101'));
    const [sent] = await lc.cmd('listMessages', { sessionId: fresh.sessionId });
    t.ok('ほかの会話が承認待ちで走っていても、新しい会話の送信は待たない', sent.status === 'sent' && !sent.waiting, JSON.stringify(sent));
    await lc.cmd('resolvePermission', { id: permission.id, allow: true });
  } finally { lc.close(); await limitServer.stop(); await fs.rm(limitDir, { recursive: true, force: true }); }

  // A transport failure after delivery must never fall back to a new turn.
  const data = {};
  let calls = 0;
  const store = { get: async id => data[id] ?? {}, getAll: async () => data,
    setSessionData: async (id, field, value) => { (data[id] ??= {})[field] = structuredClone(value); } };
  const queue = createMessageQueue({ store, active: () => ({ steer: async () => { calls++; throw new Error('connection lost'); } }),
    start: () => { throw new Error('must not start'); }, changed: () => {}, delivered: () => {} });
  await queue.accept('s', 'request-1', { prompt: 'do it' });
  await queue.kick('s');
  await queue.kick('s');
  t.ok('途中入力の結果不明は自動再送しない', calls === 1 && (await queue.list('s'))[0].status === 'unknown');
  data.s.outbox.push({ id: 'request-2', status: 'sending', args: { prompt: 'two' } });
  await queue.recover();
  t.ok('配送中に再起動した場合も結果不明として復元', (await queue.list('s'))[1].status === 'unknown');

  const heldData = { s: { outbox: [{ id: 'held-request', status: 'sending', args: { prompt: 'held' } }] } };
  const heldStore = { get: async id => heldData[id] ?? {}, getAll: async () => heldData,
    setSessionData: async (id, field, value) => { (heldData[id] ??= {})[field] = structuredClone(value); } };
  const heldQueue = createMessageQueue({ store: heldStore, active: () => null, start: () => {}, changed: () => {}, delivered: () => {} });
  await heldQueue.recover({ adopted: new Map([['s', new Set()]]) });
  t.ok('保持役に載ったターンでは、札に ID が無い配送中の発言を安全に送信待ちへ戻す', (await heldQueue.list('s'))[0].status === 'queued');

  // requeue: the agent was running a turn Pleiad did not start, nothing was delivered.
  const later = {};
  const starts = [];
  let busy = false;
  const store2 = { get: async id => later[id] ?? {}, getAll: async () => later,
    setSessionData: async (id, field, value) => { (later[id] ??= {})[field] = structuredClone(value); } };
  const requeue = createMessageQueue({ store: store2, active: () => (busy ? { blocked: true } : null),
    start: async (args, onStarted) => {
      starts.push(args.prompt);
      await onStarted();
      if (starts.length === 1) { busy = true; return 'requeue'; }
      return 'ok';
    }, changed: () => {}, delivered: () => {} });
  await requeue.accept('r', 'request-3', { prompt: 'after wake' });
  await requeue.accept('r', 'request-4', { prompt: 'next' });
  for (let i = 0; i < 50 && (await requeue.list('r'))[0].status !== 'queued'; i++) await new Promise(r => setTimeout(r, 10));
  const held = await requeue.list('r');
  t.ok('requeue は送信待ちへ戻し、後続を保留しない', held[0].status === 'queued' && held[1].status === 'queued' && starts.length === 1, JSON.stringify(held.map(m => m.status)));
  busy = false;
  await requeue.kick('r');
  for (let i = 0; i < 50 && (await requeue.list('r'))[1].status !== 'sent'; i++) await new Promise(r => setTimeout(r, 10));
  t.ok('相手のターンが終わると同じ順で送り直す', JSON.stringify(starts) === JSON.stringify(['after wake', 'after wake', 'next']), JSON.stringify(starts));

  for (const [status, blocks] of Object.entries({ failed: false, paused: false, unknown: false, queued: true, sending: true })) {
    const items = [{ status: 'sent' }, { status: 'cancelled' }, { status }, { status: 'queued' }];
    t.ok(`通知は送信待ちの先頭（${status}）が自動で進む間だけ待つ`, blocksNotice(items) === blocks);
  }

  // 送信待ちが何を待っているかを画面へ渡す
  const waitData = {};
  const emitted = [];
  let block = { blocked: true, wait: { reason: 'turn', detail: 'switching' } };
  const store3 = { get: async id => waitData[id] ?? {}, getAll: async () => waitData,
    setSessionData: async (id, field, value) => { (waitData[id] ??= {})[field] = structuredClone(value); } };
  const waiting = createMessageQueue({ store: store3, active: () => block,
    start: async (args, onStarted) => { await onStarted(); return 'ok'; },
    changed: (id, messages) => emitted.push(messages), delivered: () => {} });
  await waiting.accept('w', 'request-5', { prompt: 'first' });
  await waiting.kick('w');
  const limited = (await waiting.list('w'))[0];
  t.ok('待っている理由を添える', limited.status === 'queued' && limited.waiting?.reason === 'turn' && limited.waiting.detail === 'switching', JSON.stringify(limited));
  t.ok('理由の変化も画面へ通知する', emitted.at(-1)?.[0]?.waiting?.detail === 'switching');
  t.ok('理由は保存しない', !('waiting' in waitData.w.outbox[0]));
  block = { blocked: true };
  await waiting.kick('w');
  const plain = (await waiting.list('w'))[0].waiting;
  t.ok('理由の指定が無ければ turn', plain?.reason === 'turn' && !plain.detail, JSON.stringify(plain));
  waitData.w.outbox[0].status = 'paused';
  await waiting.accept('w', 'request-6', { prompt: 'second' });
  await waiting.kick('w');
  const ordered = await waiting.list('w');
  t.ok('先頭が保留なら後続は順番待ち', ordered[1].waiting?.reason === 'order' && !ordered[0].waiting, JSON.stringify(ordered));
  block = null;
  await waiting.action('w', 'request-5', 'cancel');
  for (let i = 0; i < 50 && (await waiting.list('w'))[1].status !== 'sent'; i++) await new Promise(r => setTimeout(r, 10));
  t.ok('送れたら理由は外れる', (await waiting.list('w')).every(m => !m.waiting));

  // 次のターンの設定の予約（nextSettings）と途中送信。main が動いている間はターンの終わりを待ち、
  // 裏だけを待つ間（phase: waiting）は予約を残したまま途中送信する（docs/specs/host.md）
  const reservedData = { r: { nextSettings: { cwd: 'D:/next' } } };
  const steered = [];
  let phase = 'active';
  const reservedStore = { get: async id => reservedData[id] ?? {}, getAll: async () => reservedData,
    setSessionData: async (id, field, value) => { (reservedData[id] ??= {})[field] = structuredClone(value); } };
  const reserved = createMessageQueue({ store: reservedStore,
    active: () => ({ phase, steer: async item => { steered.push(item.args.prompt); return true; } }),
    start: () => { throw new Error('must not start'); }, changed: () => {}, delivered: () => {} });
  await reserved.accept('r', 'reserved-1', { prompt: 'while active' });
  await reserved.kick('r');
  const held2 = (await reserved.list('r'))[0];
  t.ok('予約あり・main が動いている間はターンの終わりを待つ',
    held2.status === 'queued' && steered.length === 0 && held2.waiting?.reason === 'turn' && held2.waiting.detail === 'reserved', JSON.stringify(held2));
  phase = 'waiting';
  await reserved.kick('r');
  t.ok('予約あり・裏だけを待つ間（phase: waiting）は途中送信する',
    (await reserved.list('r'))[0].status === 'sent' && JSON.stringify(steered) === JSON.stringify(['while active']), JSON.stringify(steered));
  t.ok('途中送信しても予約は消さない（次のターンから効く）', reservedData.r.nextSettings?.cwd === 'D:/next');
  await reserved.accept('r', 'reserved-2', { prompt: 'while waiting' });
  await reserved.kick('r');
  t.ok('裏を待つ間に受理した送信もすぐ流れる', (await reserved.list('r'))[1].status === 'sent' && steered.length === 2, JSON.stringify(steered));
  phase = 'active';
  await reserved.accept('r', 'reserved-3', { prompt: 'active again' });
  await reserved.kick('r');
  t.ok('main が動き出したら再び待つ', (await reserved.list('r'))[2].status === 'queued' && steered.length === 2);
  // 待っていた送信は、active から waiting に変わった時点の kick で流れる（core/server.mjs の phase 事象）
  phase = 'waiting';
  await reserved.kick('r');
  t.ok('active から waiting に変わって kick し直すと待っていた送信が流れる', (await reserved.list('r'))[2].status === 'sent' && steered.length === 3, JSON.stringify(steered));

  // 予約が無ければ phase に関わらず今までどおり途中送信、steer が無いバックエンドは予約が無くてもターンを待つ
  const plainData = {};
  const plainStore = { get: async id => plainData[id] ?? {}, getAll: async () => plainData,
    setSessionData: async (id, field, value) => { (plainData[id] ??= {})[field] = structuredClone(value); } };
  let plainTurn = { phase: 'active', steer: async () => true };
  const plain2 = createMessageQueue({ store: plainStore, active: () => plainTurn,
    start: () => { throw new Error('must not start'); }, changed: () => {}, delivered: () => {} });
  await plain2.accept('p', 'plain-1', { prompt: 'no reservation' });
  await plain2.kick('p');
  t.ok('予約が無ければ active でも途中送信する', (await plain2.list('p'))[0].status === 'sent');
  plainTurn = { phase: 'waiting', steer: null };
  await plain2.accept('p', 'plain-2', { prompt: 'no steer' });
  await plain2.kick('p');
  const noSteer = (await plain2.list('p'))[1];
  t.ok('steer が無いバックエンドは phase が waiting でもターンを待つ', noSteer.status === 'queued' && noSteer.waiting?.reason === 'turn' && !noSteer.waiting.detail, JSON.stringify(noSteer));
  plainData.p.nextSettings = { model: 'x' };
  plainTurn = { phase: 'waiting', blocked: true, steer: async () => true };
  await plain2.kick('p');
  t.ok('ターンが終わりかけ（blocked）なら予約があっても待つ', (await plain2.list('p'))[1].status === 'queued');

  // claude.ai のコネクターで止まった発言。止めた理由（connectorsError）を失敗に残し、送り直し・取り消し・送り直しの開始で消す
  const ceData = {};
  const ceStore = { get: async id => ceData[id] ?? {}, getAll: async () => ceData,
    setSessionData: async (id, field, value) => { (ceData[id] ??= {})[field] = structuredClone(value); } };
  const ce = { kind: 'expired', accountId: 'acct-000000000001', accountName: 'x', reauth: true, params: {} };
  let ceStarts = 0;
  const ceQueue = createMessageQueue({ store: ceStore, active: () => null, changed: () => {}, delivered: () => {},
    start: async () => { ceStarts += 1; throw Object.assign(new Error('stopped'), { connectorsError: ce }); } });
  await ceQueue.accept('c', 'ce-1', { prompt: 'x' });
  const waitStatus = async (want) => { for (let i = 0; i < 100; i++) { const [m] = await ceQueue.list('c'); if (m.status === want) return m; await new Promise(r => setTimeout(r, 10)); } return (await ceQueue.list('c'))[0]; };
  const stopped = await waitStatus('failed');
  t.ok('コネクターで起動の前に止まった発言は失敗（failed）に戻り、止めた理由を持つ', stopped.status === 'failed' && stopped.connectorsError?.kind === 'expired' && ceStarts === 1, JSON.stringify(stopped));
  await ceQueue.undelivered('c', 'ce-1', 'again', ce);
  ceData.c.outbox[0].status = 'sent';
  await ceQueue.undelivered('c', 'ce-1', 'again', ce);
  t.ok('渡す前の失敗（undelivered）も止めた理由を残す', (await ceQueue.list('c'))[0].connectorsError?.kind === 'expired');
  await ceQueue.undelivered('c', 'ce-1', 'plain', null);
  t.ok('（念のため）送信済みでない発言の undelivered は何も変えない', (await ceQueue.list('c'))[0].connectorsError?.kind === 'expired');
  await ceQueue.action('c', 'ce-1', 'cancel');
  const ceCancelled = (await ceQueue.list('c'))[0];
  t.ok('取り消すと止めた理由も消える（直す入口を出し直さない）', ceCancelled.status === 'cancelled' && !('connectorsError' in ceCancelled), JSON.stringify(ceCancelled));
  await ceQueue.accept('c', 'ce-2', { prompt: 'y' });
  for (let i = 0; i < 100 && (await ceQueue.list('c'))[1].status !== 'failed'; i++) await new Promise(r => setTimeout(r, 10));
  let retryStarted = null;
  const retrySeen = createMessageQueue({ store: ceStore, active: () => null, changed: (id, items) => { const m = items.find(x => x.id === 'ce-2'); if (m?.status === 'sending') retryStarted ??= m; }, delivered: () => {},
    start: async (_args, accepted) => { await accepted(); return 'ok'; } });
  await retrySeen.action('c', 'ce-2', 'retry');
  for (let i = 0; i < 100 && (await retrySeen.list('c'))[1].status !== 'sent'; i++) await new Promise(r => setTimeout(r, 10));
  const resent = (await retrySeen.list('c'))[1];
  t.ok('再送する（ログインし直した後の自動の送り直し・オフにして送る）は止めた理由を消して送り直す',
    resent.status === 'sent' && !resent.connectorsError && retryStarted && !retryStarted.connectorsError, JSON.stringify({ resent, retryStarted }));
  const durable = {};
  const durableStore = { get: async id => durable[id] ?? {}, getAll: async () => durable,
    setSessionData: async (id, field, value) => { (durable[id] ??= {})[field] = structuredClone(value); } };
  const payload = { prompt: 'saved before preparation', settings: { model: 'first', worktreePending: true } };
  let entered, release;
  const preparing = new Promise(resolve => { entered = resolve; });
  let preparedStarts = 0;
  const adapter = { store: durableStore, active: () => null, changed: () => {}, delivered: () => {},
    start: async () => { preparedStarts++; return 'ok'; } };
  const preparingQueue = createMessageQueue({ ...adapter, prepare: async (_id, item) => {
    if (item.id === 'blocked-one') {
      entered();
      await new Promise(resolve => { release = resolve; });
    } else throw new Error('worktree failed');
  } });
  await preparingQueue.accept('work', 'blocked-one', payload);
  await preparing;
  const duplicate = await preparingQueue.accept('work', 'blocked-one', payload);
  const second = await preparingQueue.accept('work', 'blocked-two', payload);
  const visible = await preparingQueue.list('work');
  t.ok('準備が止まっていても受付・同じ ID の再試行・一覧が返る',
    duplicate.id === 'blocked-one' && second.id === 'blocked-two' && visible.length === 2
    && visible[0].waiting?.reason === 'preparing' && visible[1].waiting?.reason === 'order');
  await preparingQueue.action('work', 'blocked-one', 'cancel');
  release();
  await preparingQueue.kick('work');
  t.ok('準備中の取り消しは配送せず、残った項目の準備失敗だけに理由を付ける',
    durable.work.outbox[0].status === 'cancelled' && durable.work.outbox[1].status === 'failed'
    && durable.work.outbox[1].error === 'worktree failed' && preparedStarts === 0);
  const pending = createMessageQueue({ ...adapter, active: () => ({ blocked: true }) });
  await pending.accept('restart', 'restart-queued', payload);
  await pending.accept('restart', 'restart-sending', payload);
  await pending.kick('restart');
  durable.restart.outbox[1].status = 'sending';
  durable.restart.outbox[1].dispatch = 'initial';
  const resumed = createMessageQueue(adapter);
  await resumed.recover();
  const recovering = await resumed.list('restart');
  t.ok('再起動は配送前の設定を復元し、配送開始済みの項目を結果不明にする',
    recovering[0].status === 'queued' && recovering[0].args.settings.model === 'first' && recovering[1].status === 'unknown');
  // 設定つきの発言を新しいターンで始めるとき、始める直前（userMessage の initial が出る前）の一覧に準備中の印を残さない。
  // 残すと画面は「始めた発言が待ちに戻された」と取り違えて吹き出しを消す
  let seenAtStart = null;
  const lastSeen = new Map();
  const startsClean = createMessageQueue({ ...adapter, prepare: async (_id, item) => item.args,
    changed: (id, items) => lastSeen.set(id, structuredClone(items)),
    start: async (_args, accepted) => { seenAtStart = lastSeen.get('clean')?.find(m => m.id === 'clean-1') ?? null; await accepted(); return 'ok'; } });
  await startsClean.accept('clean', 'clean-1', payload);
  for (let i = 0; i < 100 && (await startsClean.list('clean'))[0].status === 'queued'; i++) await new Promise(r => setTimeout(r, 10));
  t.ok('設定つきの発言は、始める前の一覧で queued・待ちの印なし（画面が始めた吹き出しを消さない）',
    seenAtStart?.status === 'queued' && !seenAtStart.waiting, JSON.stringify(seenAtStart));
}
