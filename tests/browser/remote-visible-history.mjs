// 画面に出しているもの以外は、内容を読み込まない（リモートの読み込みの原則）を、中継を通す本物の画面で確かめる。
// 本物の relay・端末（createRemoteDevice）・Chromium を通し、WS の要求と返事・HTTP・ホストが開いた会話のファイルを記録して、
// 件数・範囲・バイト数で判定する（時間は待ちの上限にだけ使い、合否に使わない）。build:web の後に流す（CI は test.yml の ui）。
// 場面の足し方（起動・再接続・前面に戻す・スレッド・チャットなど）:
//   1. 要るデータは seed() に足す。見分けは fixture の id と、本文に入れた固有の文（bodyText）で行う。
//   2. run() の最後の場面の後に `const x = await capture.scope(async scene => { 操作; 見える結果か waitReply(scene, …) を待つ })`。
//   3. `expectVisibleHistory(x, ids, [画面に出している fixture の番号])` で、それ以外の本文の要求・配信・ホストの読み取りが 0 件かを見る。
//      一覧の要求は expectPage のように、要求の件数・引数の範囲・返事のバイト数の上限で見る。
//   直す前のコードで落ちることを 1 回確かめてから入れる（待ちを外した写しで流すと、どの検査が効くかが分かる）。
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { CHILD_LIST_PAGE } from '../../web/background-model.mjs';
import { startServer, waitForTestHolders } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const hostMode = process.argv.includes('--host');
if (hostMode) {
  // Observe fixture transcripts at the host's filesystem boundary, including
  // reads that never produce a reply. Keep only IDs and byte counts.
  const read = fs.readFile;
  const root = path.join(process.env.AGENT_HOST_DATA, 'conversations');
  fs.readFile = async (file, ...args) => {
    const data = await read(file, ...args);
    if (typeof file === 'string' && path.dirname(file) === root && file.endsWith('.json')) {
      await fs.appendFile(process.env.VISIBLE_HISTORY_LOG, JSON.stringify({
        sessionId: path.basename(file, '.json'), bytes: Buffer.byteLength(data),
      }) + '\n');
    }
    return data;
  };
  await import('../../core/server.mjs');
}

function bodyText(index) {
  return `Visible-history fixture body ${index}.`;
}

// 長い会話（チャットの切り替えの場面）と、返信の多いスレッド（スレッドの場面）の本文。番号で見分ける
const LONG_CHAT_MESSAGES = 60;
const longChatText = index => `Long chat message ${index}.`;
const THREAD_REPLIES = 60;
const replyText = index => `Thread reply ${index}. ${'The quick brown fox jumps over the lazy dog. '.repeat(4)}`;
// 最初の画面に要る数（web/history-sync.mjs の OPEN_MESSAGES・web/channels/thread.mjs の FIRST_PAGE）。これより多く運んだら落とす
const FIRST_SCREEN = 24;

async function seedLongChat(data, cwd) {
  const id = randomUUID(), now = Date.now(), at = new Date(now).toISOString();
  const info = { sessionId: id, title: 'Fixture long chat', cwd, createdAt: at, lastModified: now + 1 };
  const messages = Array.from({ length: LONG_CHAT_MESSAGES }, (_, index) => ({
    uuid: randomUUID(), role: index % 2 ? 'assistant' : 'user', text: longChatText(index), backend: 'fake', at, sent: true,
  }));
  await fs.writeFile(path.join(data, 'conversations', `${id}.json`), JSON.stringify({ messages }));
  return { id, session: { ...info, backend: 'fake' }, conversation: { backend: 'fake', nativeId: null, base: 1, segments: [], info } };
}

async function seed(data, cwd) {
  const ids = Array.from({ length: CHILD_LIST_PAGE + 3 }, () => randomUUID());
  const now = Date.now(), at = new Date(now).toISOString();
  const sessions = {}, conversations = {}, tasks = {};
  await fs.mkdir(path.join(data, 'conversations'), { recursive: true });
  for (const [index, id] of ids.entries()) {
    const title = index ? `Fixture child ${index}` : 'Fixture parent';
    const info = { sessionId: id, title, cwd, createdAt: at, lastModified: now - index };
    const taskId = index > 1 ? `ply-task-${randomUUID()}` : null;
    sessions[id] = { ...info, backend: 'fake', ...(taskId && { delegation: { taskId, parentSessionId: ids[0] } }) };
    conversations[id] = { backend: 'fake', nativeId: null, base: 1, segments: [], info };
    if (taskId) tasks[taskId] = { taskId, sessionId: id, parentSessionId: ids[0], backend: 'fake', title,
      task: title, manager: 'ply', status: 'completed', notification: 'sent', cwd, createdAt: now - index, updatedAt: now - index };
    const messages = [{ uuid: randomUUID(), role: 'assistant', text: bodyText(index), backend: 'fake', at, sent: true }];
    await fs.writeFile(path.join(data, 'conversations', `${id}.json`), JSON.stringify({ messages }));
  }
  const long = await seedLongChat(data, cwd);
  sessions[long.id] = long.session;
  conversations[long.id] = long.conversation;
  await Promise.all(Object.entries({
    'sessions.json': sessions, 'conversations.json': conversations, 'agent-tasks.json': tasks,
    'prefs.json': { memoryAutoLearn: false, composerSuggestions: false, externalHistoryAutoDiscover: false },
  }).map(([file, value]) => fs.writeFile(path.join(data, file), JSON.stringify(value))));
  return Object.assign(ids, { longChat: long.id });
}

async function record(page, log) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const sockets = new Set(), pending = new Map(), bulk = new Map();
  const readLog = async () => (await fs.readFile(log, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  })).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  let active;
  cdp.on('Network.webSocketCreated', ({ requestId, url }) => {
    if (new URL(url).pathname === '/ws') sockets.add(requestId);
  });
  cdp.on('Network.webSocketFrameSent', ({ requestId, response }) => {
    if (!active || !sockets.has(requestId) || response.opcode !== 1) return;
    const frame = JSON.parse(response.payloadData);
    if (!frame.command) return;
    const row = { name: frame.args?.op ?? frame.command, args: frame.args?.args ?? frame.args,
      bytes: Buffer.byteLength(response.payloadData) };
    active.requests.push(row);
    pending.set(`${requestId}:${frame.id}`, row);
  });
  cdp.on('Network.webSocketFrameReceived', ({ requestId, response }) => {
    if (!active || !sockets.has(requestId) || response.opcode !== 1) return;
    const raw = response.payloadData, frame = JSON.parse(raw);
    const key = `${requestId}:${frame.id}`, request = frame.kind === 'response' && pending.get(key);
    if (request) {
      request.reply = { ok: frame.ok, data: frame.data ?? frame.result, bytes: Buffer.byteLength(raw), raw };
      if (typeof frame.bulk === 'string') bulk.set(frame.bulk.split('/').at(-1), request);
      pending.delete(key);
    } else active.events.push({ sessionId: frame.event?.sessionId ?? frame.sessionId, raw, bytes: Buffer.byteLength(raw) });
  });
  const http = new Map();
  cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
    if (!active) return;
    const url = new URL(request.url);
    if (!['http:', 'https:'].includes(url.protocol)) return;
    const linked = bulk.get(url.pathname.split('/').at(-1));
    const row = { path: url.pathname.startsWith('/bulk/') ? '/bulk/' : url.pathname,
      sessionId: linked?.args?.sessionId, bytes: 0 };
    active.http.push(row);
    http.set(requestId, row);
  });
  cdp.on('Network.dataReceived', ({ requestId, dataLength }) => {
    const row = http.get(requestId);
    if (row) row.bytes += dataLength;
  });
  cdp.on('Network.loadingFinished', ({ requestId }) => http.delete(requestId));
  cdp.on('Network.loadingFailed', ({ requestId }) => http.delete(requestId));
  return { async scope(action) {
    const offset = (await readLog()).length;
    active = { requests: [], events: [], http: [] };
    try {
      await action(active);
      return { ...active, reads: (await readLog()).slice(offset) };
    } finally { active = null; }
  } };
}

function expectVisibleHistory(scene, ids, visible = []) {
  const allowed = new Set(visible.map(index => ids[index]));
  const hidden = new Set(ids.filter(id => !allowed.has(id)));
  const content = new Set(['loadSession', 'loadSubagent', 'sessions.readSubagent', 'agentTaskTimeline', 'listMessages']);
  assert.deepEqual(scene.reads.filter(row => hidden.has(row.sessionId)), [], 'host opened hidden transcripts');
  assert.deepEqual(scene.requests.filter(row => content.has(row.name) && hidden.has(row.args?.sessionId)), [], 'hidden history requested');
  assert.deepEqual(scene.http.filter(row => row.path === '/bulk/' && !allowed.has(row.sessionId)), [], 'hidden or unlinked bulk response');
  const raw = [...scene.events.map(row => row.raw), ...scene.requests.map(row => row.reply?.raw ?? '')];
  for (const [index, id] of ids.entries()) {
    if (hidden.has(id)) assert.ok(raw.every(frame => !frame.includes(bodyText(index))), `hidden body delivered for fixture ${index}`);
  }
}

// 返事を遅らせる口。頼みを送った時点で「この要求の返事」を覚え、返事の WS フレームが届いても画面の受け口には release まで渡さない
// （CDP の記録には届いた時点で載る。画面だけが遅れて受け取る＝遅れて着く返事を作る）
const gateScript = () => {
  const Native = window.WebSocket;
  const gate = window.__gate = {
    spec: null, ids: new Set(), queue: [],
    hold(spec) { gate.spec = spec; },
    release() { const run = gate.queue.splice(0); gate.ids.clear(); for (const fn of run) fn(); return run.length; },
  };
  const wrap = fn => function (event) {
    let held = false;
    try { const frame = JSON.parse(event.data); held = frame.kind === 'response' && gate.ids.has(frame.id); } catch { /* 本文でない */ }
    if (held) gate.queue.push(() => fn.call(this, event)); else fn.call(this, event);
  };
  const onmessage = Object.getOwnPropertyDescriptor(Native.prototype, 'onmessage');
  window.WebSocket = class extends Native {
    send(data) {
      try {
        const frame = JSON.parse(data), spec = gate.spec;
        if (spec && frame.command) {
          const name = frame.args?.op ?? frame.command, args = frame.args?.args ?? frame.args ?? {};
          if (name === spec.name && args[spec.key] === spec.value && !(spec.without ?? []).some(key => args[key])) {
            gate.ids.add(frame.id); gate.spec = null;
          }
        }
      } catch { /* 本文でない */ }
      return super.send(data);
    }
    addEventListener(type, fn, options) { return super.addEventListener(type, type === 'message' && typeof fn === 'function' ? wrap(fn) : fn, options); }
    get onmessage() { return onmessage.get.call(this); }
    set onmessage(fn) { onmessage.set.call(this, typeof fn === 'function' ? wrap(fn) : fn); }
  };
};

function sentAfter(scene, mark, id) {
  return scene.requests.slice(mark).filter(row => JSON.stringify(row.args ?? {}).includes(id));
}

/** スレッドを開く最初の読みは、最初の画面に要る返信だけ（手前の返信の本文は運ばない） */
function expectThreadFirstScreen(scene, threadId, replies) {
  const reads = scene.requests.filter(row => row.name === 'channels.read' && row.args?.threadId === threadId && !row.args.before);
  assert.equal(reads.length, 1, 'one first thread read');
  assert.ok(reads[0].reply?.ok);
  assert.ok(reads[0].args.limit <= FIRST_SCREEN, `thread first read asked for ${reads[0].args.limit} replies`);
  const raw = [...scene.events.map(row => row.raw), ...scene.requests.map(row => row.reply?.raw ?? '')];
  for (let index = 1; index <= replies - FIRST_SCREEN; index++) {
    assert.ok(raw.every(frame => !frame.includes(`Thread reply ${index}. `)), `hidden thread reply ${index} delivered`);
  }
}

function expectPage(scene, ids) {
  const pages = scene.requests.filter(row => row.name === 'sessions.subagentPage');
  assert.equal(pages.length, 1);
  const [page] = pages;
  assert.deepEqual(page.args.sessionIds, ids);
  assert.ok(page.reply?.ok);
  assert.deepEqual(page.reply.data.parents.map(parent => parent.sessionId), ids);
  assert.ok(page.reply.bytes <= 256 * CHILD_LIST_PAGE, 'empty native listings must fit their metadata budget');
  assert.ok(!scene.requests.some(row => ['sessions.subagents', 'delegation.tasks'].includes(row.name)));
  // 開いたら、見えている行の分だけ行の中身を読む（木の全部ではない）
  expectNoFullTree(scene);
  const tasks = scene.requests.filter(row => row.name === 'agentTasks');
  assert.ok(tasks.length > 0, 'opening the panel reads the rows it shows');
  assert.ok(tasks.every(row => Array.isArray(row.args?.taskIds) && row.args.taskIds.length <= CHILD_LIST_PAGE), 'only the visible rows are read on open');
}

/** 補助パネルを閉じている間・木の全部を読む要求（tree の全行・ids 指定なしの行の中身）は出さない。骨組み（outline）と見えている行の指定だけ */
function expectNoFullTree(scene) {
  const full = scene.requests.filter(row => row.name === 'agentTasks' && !row.args?.outline && !Array.isArray(row.args?.taskIds));
  assert.deepEqual(full.map(row => row.args), [], 'the whole child tree was read');
}

async function run() {
  const scratch = await fs.mkdtemp(path.join(tmpdir(), 'pleiad-visible-history-'));
  const data = path.join(scratch, 'host'), cwd = path.join(scratch, 'work'), home = path.join(scratch, 'home');
  const log = path.join(scratch, 'history.jsonl');
  let server, client, relay, device, browser;
  try {
    await Promise.all([fs.mkdir(cwd), fs.mkdir(home)]);
    const ids = await seed(data, cwd);
    server = await startServer({ dataDir: data, entry: fileURLToPath(import.meta.url), args: ['--host'],
      env: { PLEIAD_BACKENDS: 'fake', PLEIAD_RUNTIME_ROOT: path.join(scratch, 'runtime'), VISIBLE_HISTORY_LOG: log,
        HOME: home, USERPROFILE: home, CODEX_HOME: home, CLAUDE_CONFIG_DIR: home, PLEIAD_SCAN_HOME: home, PLEIAD_LOCALE: 'en' } });
    client = await open(server);
    await client.cmd('authLogin', { backend: 'fake' });
    await client.cmd('completeSetup', { backend: 'fake' });
    const key = randomBytes(32).toString('base64url');
    relay = createRelay({ enrollSecret: key, trustProxy: false, logger: () => {} });
    const { port } = await relay.listen(0, '127.0.0.1');
    let mark = client.mark();
    await client.cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${port}`, enrollSecret: key, enabled: true, hostName: 'Fixture host' });
    await client.waitFor(e => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from: mark, ms: 25_000 });
    const cipher = { status: async () => ({ encrypted: true, backend: 'fixture' }), encrypt: async value => value, decrypt: async value => value };
    device = createRemoteDevice({ dir: path.join(scratch, 'device'), cipher, app: 'test', name: 'Fixture phone', platform: 'android' });
    const offer = await client.cmd('remotePairingStart');
    mark = client.mark();
    const pairing = device.pair(offer.payload, { onCode() {} });
    const request = await client.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from: mark, ms: 20_000 });
    await client.cmd('remotePairingApprove', { id: request.request.id });
    const proxy = await device.open((await pairing).hostId);
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en' });
    const capture = await record(page, log);
    const dialog = page.locator('#workDialog');
    const detail = dialog.locator('#workBody');
    const rows = dialog.locator('#workList [data-key]');
    const openList = () => page.locator('#workEntryButton').click();
    const pressChild = index => rows.getByText(`Fixture child ${index}`, { exact: true }).click();
    const waitList = () => rows.first().waitFor({ state: 'visible' });
    const waitBody = index => detail.getByText(bodyText(index), { exact: true }).waitFor();
    const waitReply = async (scene, name, matches = () => true) => {
      // Wait for the command to complete before checking the full scene.
      await assertEventually(() => scene.requests.some(row => row.name === name && matches(row) && row.reply?.ok),
        () => `expected an acknowledged ${name} (sent: ${scene.requests.map(row => row.name).join(', ') || 'none'})`);
    };
    await page.addInitScript(gateScript);
    // 起動（補助パネルは閉じている）: 子の木の全部は読まない。入口の数に要る骨組みだけ
    const startup = await capture.scope(async scene => {
      await page.goto(`${proxy.url}#pleiad/chats/${ids[0]}`);
      await page.locator('#thread').getByText(bodyText(0), { exact: true }).waitFor();
      await page.locator('#workEntryButton').waitFor();
      await page.waitForTimeout(1000); // wait: let startup reads that are wrongly issued arrive
      assert.equal(await dialog.isVisible(), false);
    });
    expectNoFullTree(startup);
    assert.ok(startup.requests.some(row => row.name === 'agentTasks' && row.args?.outline), 'the closed panel reads the skeleton for its count');

    const list = await capture.scope(async scene => {
      await openList();
      await waitList();
      assert.equal(await rows.count(), CHILD_LIST_PAGE);
      assert.equal(await detail.isVisible(), false);
      await waitReply(scene, 'sessions.subagentPage');
    });
    expectVisibleHistory(list, ids, [0]);
    expectPage(list, ids.slice(2, 2 + CHILD_LIST_PAGE));
    assert.ok(!list.requests.some(row => row.name === 'agentTaskInstructions' || row.args?.slot === 'modal'));

    const selected = await capture.scope(async scene => {
      await pressChild(3);
      await waitBody(3);
      await waitReply(scene, 'watchSession', row => row.args?.slot === 'modal' && row.args.sessionId === ids[3]);
    });
    expectVisibleHistory(selected, ids, [0, 3]);
    assert.ok(selected.reads.some(row => row.sessionId === ids[3] && row.bytes > 0), 'positive control for host read observer');

    const back = await capture.scope(async scene => {
      await dialog.locator('.bg-back').click();
      await detail.waitFor({ state: 'hidden' });
      await waitReply(scene, 'watchSession', row => row.args?.slot === 'modal' && row.args.sessionId === null);
    });
    expectVisibleHistory(back, ids, [0]);

    const wide = await capture.scope(async () => {
      await page.setViewportSize({ width: 1350, height: 900 });
      await waitBody(3);
    });
    expectVisibleHistory(wide, ids, [0, 3]);
    assert.ok(wide.requests.some(row => row.name === 'loadSession' && row.args.sessionId === ids[3]));

    // ---- スレッド・チャット（最初の画面に要る分だけ読む。見えなくなった相手の返事は画面を変えない）
    const invoke = (op, args) => client.cmd('invoke', { op, args });
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
    const channel = await invoke('channels.create', { name: 'Fixture channel', members: [bot.id] });
    const threadA = await invoke('channels.post', { channelId: channel.id, text: 'Fixture thread A root' });
    const threadB = await invoke('channels.post', { channelId: channel.id, text: 'Fixture thread B root' });
    for (let index = 1; index <= THREAD_REPLIES; index++) {
      await invoke('channels.post', { channelId: channel.id, threadId: threadA.id, text: replyText(index) });
    }
    for (let index = 1; index <= 3; index++) {
      await invoke('channels.post', { channelId: channel.id, threadId: threadB.id, text: `Other thread reply ${index}.` });
    }
    const threadHash = root => `#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root.id)}`;
    const go = hash => page.evaluate(next => { location.hash = next; }, hash);
    const replyRows = () => page.locator('#chThread .th-replies [data-post-id]');
    const threadText = () => page.locator('#chThread .th-replies').innerText();

    const threadOpen = await capture.scope(async scene => {
      await go(threadHash(threadA));
      await replyRows().first().waitFor();
      await waitReply(scene, 'channels.read', row => row.args?.threadId === threadA.id && !row.args.before);
      await page.locator('#chThread .th-replies').getByText(`Thread reply ${THREAD_REPLIES}. `).waitFor();
    });
    expectThreadFirstScreen(threadOpen, threadA.id, THREAD_REPLIES);
    assert.ok(await replyRows().count() <= FIRST_SCREEN, 'first screen renders only the first page');

    const older = await capture.scope(async scene => {
      await page.evaluate(() => { document.querySelector('#chThread .th-log').scrollTop = 0; });
      await waitReply(scene, 'channels.read', row => row.args?.threadId === threadA.id && Boolean(row.args.before));
      await page.locator('#chThread .th-replies').getByText('Thread reply 1. ').waitFor();
    });
    assert.ok(older.requests.every(row => row.name !== 'channels.read' || row.args.threadId === threadA.id), 'older read stays on the open thread');

    // B の最初の読みの返事を遅らせたまま A へ戻り、あとから着いた B の返事が A の画面・購読・要求を動かさないこと
    const lateReply = await capture.scope(async scene => {
      await page.evaluate(spec => window.__gate.hold(spec), { name: 'channels.read', key: 'threadId', value: threadB.id, without: ['before'] });
      await go(threadHash(threadB));
      await waitReply(scene, 'channels.read', row => row.args?.threadId === threadB.id && !row.args.before);
      assert.equal(await page.evaluate(() => window.__gate.queue.length), 1, 'the thread B reply is held in the page');
      await go(threadHash(threadA));
      await page.locator('#chThread .th-replies').getByText(`Thread reply ${THREAD_REPLIES}. `).waitFor();
      const mark = scene.requests.length;
      assert.equal(await page.evaluate(() => window.__gate.release()), 1);
      await page.waitForTimeout(500); // wait: let a wrongly-applied late reply paint and send follow-ups
      assert.ok(!(await threadText()).includes('Other thread reply'), 'late reply painted on the old screen');
      assert.deepEqual(sentAfter(scene, mark, threadB.id), [], 'follow-up requests for the thread that is no longer shown');
      const watches = scene.requests.filter(row => row.name === 'watchSession' && row.args?.threadId);
      assert.equal(watches.at(-1)?.args.threadId, threadA.id, 'the thread subscription follows the visible thread');
    });
    assert.ok(lateReply.requests.length > 0);

    // チャットへ移る: スレッドの購読を外し、会話は最近の最初の画面の分だけ読む
    const chat = await capture.scope(async scene => {
      await go(`#pleiad/chats/${ids.longChat}`);
      await page.locator('#thread').getByText(longChatText(LONG_CHAT_MESSAGES - 1), { exact: true }).waitFor();
      await waitReply(scene, 'loadSession', row => row.args?.sessionId === ids.longChat);
    });
    const loads = chat.requests.filter(row => row.name === 'loadSession' && row.args?.sessionId === ids.longChat);
    assert.equal(loads.length, 1, 'one chat load');
    assert.ok(loads[0].args.tail <= FIRST_SCREEN, `chat first load asked for ${loads[0].args.tail} messages`);
    const chatRaw = [...chat.events.map(row => row.raw), ...chat.requests.map(row => row.reply?.raw ?? '')];
    for (let index = 0; index < LONG_CHAT_MESSAGES - FIRST_SCREEN; index++) {
      assert.ok(chatRaw.every(frame => !frame.includes(`"${longChatText(index)}"`)), `hidden chat message ${index} delivered`);
    }
    assert.deepEqual(chat.requests.filter(row => row.name === 'watchSession' && row.args?.threadId), [], 'a thread subscription was opened for the chat');
    assert.deepEqual(chat.reads.filter(row => ids.includes(row.sessionId)), [], 'host opened an unrelated transcript');
    console.log('remote visible history: list, detail, back, wide, thread and chat scenes passed');
  } finally {
    await browser?.close();
    await device?.closeAll();
    client?.close();
    await server?.stop();
    await relay?.close();
    await waitForTestHolders();
    await fs.rm(scratch, { recursive: true, maxRetries: 6, retryDelay: 250 });
  }
}

async function assertEventually(check, describe) {
  const { setTimeout: pause } = await import('node:timers/promises');
  const deadline = performance.now() + 10_000; // wait: commands over the loopback relay
  while (!check()) {
    if (performance.now() >= deadline) assert.fail(describe());
    await pause(25); // wait: allow DevTools to deliver the next frame
  }
}

// 定数・補助関数をすべて定義した後で流す（上で流すと const の初期化の前に触る）
if (!hostMode) await run();
