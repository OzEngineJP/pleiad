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
import { setTimeout as pause } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { CHILD_LIST_PAGE } from '../../web/background-model.mjs';import { startServer, waitForTestHolders } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const ARCHIVE_COUNT = 150;   // 一覧に載るだけの古い会話の数（seed）。run() は下で読み込みの途中に走るので、定数は先に宣言する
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
} else {
  await run();
}

function bodyText(index) {
  return `Visible-history fixture body ${index}.`;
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
  // 会話の一覧に載るだけの古い会話（中身は空）。一覧を開いていない間は、この行を端末へ送らない（LIST_WINDOW より十分多く）
  ids.archive = Array.from({ length: ARCHIVE_COUNT }, (_, index) => {
    const id = randomUUID(), info = { sessionId: id, title: `Fixture archive ${index}`, cwd, createdAt: at, lastModified: now - 100_000 - index };
    sessions[id] = { ...info, backend: 'fake' };
    conversations[id] = { backend: 'fake', nativeId: null, base: 1, segments: [], info };
    return id;
  });
  await Promise.all(Object.entries({
    'sessions.json': sessions, 'conversations.json': conversations, 'agent-tasks.json': tasks,
    'prefs.json': { memoryAutoLearn: false, composerSuggestions: false, externalHistoryAutoDiscover: false },
  }).map(([file, value]) => fs.writeFile(path.join(data, file), JSON.stringify(value))));
  return ids;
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
      sessionId: linked?.args?.sessionId, command: linked?.name, bytes: 0 };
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
  assert.deepEqual(scene.http.filter(row => row.path === '/bulk/' && row.command !== 'listSessions' && !allowed.has(row.sessionId)), [], 'hidden or unlinked bulk response');
  const raw = [...scene.events.map(row => row.raw), ...scene.requests.map(row => row.reply?.raw ?? '')];
  for (const [index, id] of ids.entries()) {
    if (hidden.has(id)) assert.ok(raw.every(frame => !frame.includes(bodyText(index))), `hidden body delivered for fixture ${index}`);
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
  assert.ok(!scene.requests.some(row => ['sessions.subagents', 'agentTasks', 'delegation.tasks'].includes(row.name)));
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
    await page.addInitScript(() => {
      // 再接続を起こして終わりを待つための印（接続を握る・ready を数える）。画面の動きは変えない
      const Original = window.WebSocket;
      window.__ready = 0;
      window.WebSocket = class extends Original {
        constructor(...args) {
          super(...args);
          if (new URL(args[0], location.href).pathname !== '/ws') return;
          window.__socket = this;
          this.addEventListener('message', event => {
            if (typeof event.data === 'string' && event.data.slice(0, 90).includes('"ready"')) window.__ready++;
          });
        }
      };
    });
    const listCalls = scene => scene.requests.filter(row => row.name === 'listSessions');
    const smallList = row => Number.isInteger(row.args?.window) && row.args.window > 0 && row.args.window <= 50 && row.args.keep?.includes(ids[0]);
    const listBytes = scene => scene.http.filter(row => row.path === '/bulk/').reduce((sum, row) => sum + row.bytes, 0)
      + listCalls(scene).reduce((sum, row) => sum + (row.reply?.bytes ?? 0), 0);
    const expectNoArchiveContent = scene => assert.deepEqual(scene.requests.filter(row =>
      ['loadSession', 'listMessages', 'watchSession'].includes(row.name) && ids.archive.includes(row.args?.sessionId)), [], 'archive conversation read');

    // 起動: 引き出しを閉じた画面は、会話の一覧も小さく（先頭・今の会話とその親子だけ）頼む
    const initial = await capture.scope(async scene => {
      await page.goto(`${proxy.url}#pleiad/chats/${ids[0]}`);
      await page.locator('#thread').getByText(bodyText(0), { exact: true }).waitFor();
      await waitReply(scene, 'listSessions');
    });
    expectVisibleHistory(initial, ids, [0]);
    expectNoArchiveContent(initial);
    assert.ok(listCalls(initial).length >= 1 && listCalls(initial).every(smallList), `initial list must ask for a small list: ${JSON.stringify(listCalls(initial).map(row => row.args))}`);

    // 会話の一覧を開く: ここで初めて全部を頼む（骨組みのあと、届いたら描く）。見えない会話の中身は読まない
    const sidebarRow = title => page.locator('#groups .row', { hasText: title }).first();
    const listOpen = await capture.scope(async scene => {
      assert.equal(await sidebarRow('Fixture archive 0').isVisible(), false, 'archive row must not be in the closed list');
      await page.locator('#openSidebar').evaluate(element => element.click());
      await sidebarRow('Fixture archive 0').waitFor({ state: 'visible' });
    });
    expectVisibleHistory(listOpen, ids, [0]);
    expectNoArchiveContent(listOpen);
    assert.ok(listCalls(listOpen).some(row => !('window' in (row.args ?? {}))), 'opening the list must ask for the whole list');
    assert.ok(listBytes(listOpen) > listBytes(initial), 'the whole list is larger than the small list');

    // つなぎ直し: 引き出しを閉じていれば、最後に見ていた会話だけを読み直し、一覧は小さく頼み直す
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'));
    const reconnect = await capture.scope(async scene => {
      const expected = await page.evaluate(() => { const next = window.__ready + 1; window.__socket.close(); return next; });
      await page.waitForFunction(count => window.__ready >= count, expected, { timeout: 25_000 });
      await waitReply(scene, 'listSessions');
      await waitReply(scene, 'loadSession', row => row.args?.sessionId === ids[0]);
      await pause(800); // wait: let the rest of the reconnect requests finish before judging the scene
    });
    expectVisibleHistory(reconnect, ids, [0]);
    expectNoArchiveContent(reconnect);
    assert.ok(listCalls(reconnect).length >= 1 && listCalls(reconnect).every(smallList), `reconnect list must be small: ${JSON.stringify(listCalls(reconnect).map(row => row.args))}`);
    assert.ok(listBytes(reconnect) < listBytes(listOpen), 'reconnect must not fetch the whole list again');
    assert.deepEqual([...new Set(reconnect.requests.filter(row => row.name === 'loadSession').map(row => row.args.sessionId))], [ids[0]]);

    // 前面に戻す: 何も変わっていなければ、会話も一覧も読み直さない（印と既読に要る分だけ）
    await pause(2500); // wait: let the reconnect's own retries (backoff) settle so they are not counted as the foreground return
    const foreground = await capture.scope(async () => {
      await page.evaluate(() => {
        Object.defineProperties(document, { hidden: { get: () => window.__hidden, configurable: true },
          visibilityState: { get: () => window.__hidden ? 'hidden' : 'visible', configurable: true } });
        window.__hidden = true; document.dispatchEvent(new Event('visibilitychange'));
      });
      await pause(300); // wait: the hidden page must stay quiet before it comes back
      await page.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
      await pause(1500); // wait: a foreground return must not start a refetch; give it time to (wrongly) start one
    });
    expectVisibleHistory(foreground, ids, [0]);
    assert.deepEqual(foreground.requests.filter(row => ['listSessions', 'loadSession', 'listMessages', 'sessions.list'].includes(row.name)), [], 'foreground return refetched the list or the conversation');
    assert.equal(foreground.http.filter(row => row.path === '/bulk/').length, 0, 'foreground return fetched a large reply');
    assert.ok(foreground.requests.length <= 2, `foreground return sent ${foreground.requests.map(row => row.name).join(', ')}`);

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
    console.log('remote visible history: list, detail, back and wide scenes passed');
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
  const deadline = performance.now() + 10_000; // wait: commands over the loopback relay
  while (!check()) {
    if (performance.now() >= deadline) assert.fail(describe());
    await pause(25); // wait: allow DevTools to deliver the next frame
  }
}
