import '../lib/source-read-guard.cjs';
// 画面に出しているもの以外は、内容を読み込まない（リモートの読み込みの原則）を、中継を通す本物の画面で確かめる。
// 本物の relay・端末（createRemoteDevice）・Chromium を通し、WS の要求と返事・HTTP・ホストが開いた会話のファイルを記録して、
// 件数・範囲・バイト数で判定する（時間は待ちの上限にだけ使い、合否に使わない）。build:web の後に流す（CI は test.yml の ui）。
// 場面の足し方（起動・再接続・前面に戻す・スレッド・チャットなど）:
//   1. 要るデータは seed() に足す。見分けは fixture の id と、本文に入れた固有の文（bodyText）で行う。
//   2. run() の最後の場面の後に `const x = await capture.scope(async scene => { 操作; 見える結果か waitReply(scene, …) を待つ })`。
//   3. `expectVisibleHistory(x, ids, [画面に出している fixture の番号])` で、それ以外の本文の要求・配信・ホストの読み取りが 0 件かを見る。
//      一覧の要求は expectPage のように、要求の件数・引数の範囲・返事のバイト数の上限で見る。
//      画面に出す行の見出し・状態・origin は読んでよい（一覧の子の行は畳まずに親の下に出る。ページの親の子は先頭
//      CHILD_ROWS_PER_PARENT 件、読み込んだ最後の子の行が巻いて見えたら次の分）。発言（本文）とページの外の親の子は読まない。
//   直す前のコードで落ちることを 1 回確かめてから入れる（待ちを外した写しで流すと、どの検査が効くかが分かる）。
import { crc32, deflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { checkPages, checkVolume, selectors, visible } from '../lib/visible-pages.mjs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { CHILD_LIST_PAGE, CHILD_ROWS_PER_PARENT } from '../../web/background-model.mjs';
import { startServer, waitForTestHolders } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { writeAgentTasks, writeConversationIndex, writeSessions } from '../lib/data-store.mjs';

const measureLists = process.argv.includes('--lists');
const large = process.argv[1]?.endsWith('visible-pages.mjs');
const ARCHIVE_COUNT = large || measureLists ? 400 : 150;   // 一覧に載るだけの古い会話の数（seed）。run() は下で読み込みの途中に走るので、定数は先に宣言する

// Native children (subagents) of the delegated fixtures. The first line of the first message is the row
// heading the list may read; the second line is body text that must never reach the screen.
// The native parent is the last parent on the page, so its last read child row starts below the fold.
const NATIVE_PARENT = CHILD_LIST_PAGE + 1, HIDDEN_NATIVE_PARENT = CHILD_LIST_PAGE + 2;
const nativeCount = index => ({ [NATIVE_PARENT]: CHILD_ROWS_PER_PARENT + 2, [HIDDEN_NATIVE_PARENT]: 1 })[index] ?? 0;
const nativeHeading = (index, k) => `Native heading ${index}-${String(k).padStart(3, '0')}`;
const nativeBody = (index, k) => `Native body ${index}-${String(k).padStart(3, '0')}.`;
// The fixture child that delegates a grandchild while the dialog is closed.
const GRAND_PARENT = 4;

const pages = process.argv.includes('--pages');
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
  if (pages) {
    const { watchFile } = await import('node:fs');
    const { conversation } = await import('../../core/conversations.mjs');
    const signal = path.join(process.env.AGENT_HOST_DATA, 'grow');
    watchFile(signal, { interval: 50 }, async stat => {
      if (!stat.size) return;
      const record = await conversation(await read(signal, 'utf8'));
      const start = record.messages.length;
      for (let i = start; i < start + 2000; i++) record.messages.push({ ...record.messages[i % 2], uuid: randomUUID(), text: longChatText(i) });
      await fs.writeFile(signal + '.done', String(record.messages.length));
    });
  }
}

function bodyText(index) {
  return `Visible-history fixture body ${index}.`;
}

// 長い会話（チャットの切り替えの場面）と、返信の多いスレッド（スレッドの場面）の本文。番号で見分ける
const LONG_CHAT_MESSAGES = pages || large ? 2400 : 60;
const longChatText = index => `Long chat message ${index}.`;
const THREAD_REPLIES = 60;
const replyText = index => `Thread reply ${index}. ${'The quick brown fox jumps over the lazy dog. '.repeat(4)}`;
// 最初の画面に要る数（web/history-sync.mjs の OPEN_MESSAGES・web/channels/thread.mjs の FIRST_PAGE）。これより多く運んだら落とす
const FIRST_SCREEN = 24;

async function seedLongChat(data, cwd, id = randomUUID()) {
  const now = Date.now(), at = new Date(now).toISOString();
  const info = { sessionId: id, title: 'Fixture long chat', cwd, createdAt: at, lastModified: now + 1 };
  const messages = Array.from({ length: LONG_CHAT_MESSAGES }, (_, index) => ({
    uuid: randomUUID(), role: index % 2 ? 'assistant' : 'user', text: longChatText(index) + (large && index === 120 ? ' NeedleFixture' : large && index % 17 === 1 ? ' long'.repeat(180) : ''), backend: 'fake', at, sent: true,
  }));
  await fs.writeFile(path.join(data, 'conversations', `${id}.json`), JSON.stringify({ messages }));
  return { id, session: { ...info, backend: 'fake' }, conversation: { backend: 'fake', nativeId: null, base: 1, segments: [], info } };
}

async function seed(data, cwd) {
  const ids = Array.from({ length: large || measureLists ? 302 : CHILD_LIST_PAGE + 3 }, () => randomUUID());
  const now = Date.now(), at = new Date(now).toISOString();
  const sessions = {}, conversations = {}, tasks = {}, natives = {};
  await fs.mkdir(path.join(data, 'conversations'), { recursive: true });
  for (const [index, id] of ids.entries()) {
    const title = index ? `Fixture child ${index}` : 'Fixture parent';
    const info = { sessionId: id, title, cwd, createdAt: at, lastModified: now - index };
    const taskId = index > 1 ? `ply-task-${randomUUID()}` : null;
    // The grandchild's parent continues a native session, so its turn reaches the fake agent as written.
    const nativeId = !large && (nativeCount(index) || index === GRAND_PARENT || pages && index === 1) ? `n-${id}` : null;
    if (nativeId) natives[nativeId] = Array.from({ length: nativeCount(index) }, (_, k) => ({
      id: `agent-${index}-${k}`, toolUseId: `tool-${index}-${k}`, status: 'completed', startedAt: now - 60_000, endedAt: now - 30_000,
      messages: [{ uuid: randomUUID(), role: 'user', text: `${nativeHeading(index, k)}\n${nativeBody(index, k)}`, at }],
    }));
    sessions[id] = { ...info, backend: 'fake', ...(taskId && { delegation: { taskId, parentSessionId: ids[0] } }) };
    conversations[id] = { backend: 'fake', nativeId, base: 1, segments: nativeId ? [{ backend: 'fake', nativeId }] : [], info };
    if (taskId) tasks[taskId] = { taskId, sessionId: id, parentSessionId: ids[0], backend: 'fake', title,
      task: title, manager: 'ply', status: 'completed', notification: 'sent', cwd, createdAt: now - index, updatedAt: now - index };
    const messages = [{ uuid: randomUUID(), role: 'assistant', text: bodyText(index), backend: 'fake', at, sent: true }];
    if (pages && index === 1) {
      for (let i = 1; i < 20; i++) messages.push({ ...messages[0], role: i % 2 ? 'assistant' : 'user', uuid: randomUUID(), text: 'active ' + i });
    }
    if (pages && index === 2) {
      for (let i = 1; i < 2400; i++) messages.push({ ...messages[0], role: i % 2 ? 'user' : 'assistant', uuid: randomUUID(), text: longChatText(i) });
    }
    await fs.writeFile(path.join(data, 'conversations', `${id}.json`), JSON.stringify({ messages }));
  }
  if (large) await seedLongChat(data, cwd, ids[2]);
  const long = await seedLongChat(data, cwd);
  sessions[long.id] = long.session;
  conversations[long.id] = long.conversation;
  // 会話の一覧に載るだけの古い会話（中身は空）。一覧を開いていない間は、この行を端末へ送らない（LIST_WINDOW より十分多く）
  ids.archive = Array.from({ length: ARCHIVE_COUNT }, (_, index) => {
    const id = randomUUID(), info = { sessionId: id, title: `Fixture archive ${index}`, cwd, createdAt: at, lastModified: now - 100_000 - index };
    sessions[id] = { ...info, backend: 'fake' };
    conversations[id] = { backend: 'fake', nativeId: null, base: 1, segments: [], info };
    return id;
  });
  if (pages) {
    const at = new Date(now).toISOString();
    const chunk = (name, bytes) => {
      const result = Buffer.alloc(12 + bytes.length);
      result.writeUInt32BE(bytes.length);
      result.write(name, 4);
      bytes.copy(result, 8);
      result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
      return result;
    };
    const image = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', Buffer.from('000004b00000012c0800000000', 'hex')), // 1200 × 300
      chunk('IDAT', deflateSync(Buffer.alloc(1201 * 300))), chunk('IEND', Buffer.alloc(0)),
    ]);
    const presents = [
      { kind: 'html', at, content: '<p>' + 'a'.repeat(5000) + '</p>' },
      { kind: 'visualization', at, content: '<p>' + 'b'.repeat(5000) + '</p>' },
      { kind: 'image', at, dataUri: 'data:image/png;base64,' + image.toString('base64') },
      // ボタンだけの行（動画は必ず）。見えていても、押すまで原本を取りに行かない
      { kind: 'file', at, path: path.join(data, 'press-clip.mp4'), caption: 'press-clip.mp4', file: { name: 'press-clip.mp4', mime: 'video/mp4', type: 'video', size: 3_000_000, store: 'path', mtimeMs: 1 } },
    ];
    await fs.writeFile(path.join(data, 'conversations', ids.archive[0] + '.json'), JSON.stringify({ messages: [], presents }));
  }
  writeSessions(data, sessions);
  writeConversationIndex(data, conversations);
  writeAgentTasks(data, tasks);
  await Promise.all(Object.entries({
    'fake-subagents.json': natives,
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
  const raw = rawFrames(scene);
  for (const [index, id] of ids.entries()) {
    if (hidden.has(id)) assert.ok(raw.every(frame => !frame.includes(bodyText(index))), `hidden body delivered for fixture ${index}`);
    // No scene opens a native child, so their messages past the heading line never travel.
    for (let k = 0; k < nativeCount(index); k++) {
      assert.ok(raw.every(frame => !frame.includes(nativeBody(index, k))), `native child body delivered for fixture ${index}-${k}`);
    }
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
    try {
      const frame = JSON.parse(event.data);
      held = frame.kind === 'response' && (gate.ids.has(frame.id) ||
        (gate.holdTail && (frame.data ?? frame.result)?.stream?.events));
      if (held) gate.holdTail = false;
    } catch { /* 本文でない */ }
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

function rawFrames(scene) {
  return [...scene.events.map(row => row.raw), ...scene.requests.map(row => row.reply?.raw ?? '')];
}

// One list request per page. It may read the row fields (heading, status, origin) of at most
// CHILD_ROWS_PER_PARENT native children per parent on the page, and nothing of parents off the page.
function expectPage(scene, ids, all) {
  const pages = scene.requests.filter(row => row.name === 'sessions.subagentPage');
  assert.equal(pages.length, 1);
  const [page] = pages;
  assert.deepEqual(page.args.sessionIds, ids);
  assert.ok(page.reply?.ok);
  const parents = page.reply.data.parents;
  assert.deepEqual(parents.map(parent => parent.sessionId), ids);
  const children = parents.flatMap(parent => parent.children);
  assert.ok(parents.every(parent => parent.children.length <= CHILD_ROWS_PER_PARENT), 'children per parent stay within the page');
  assert.ok(page.reply.bytes <= 256 * parents.length + 512 * children.length, `list reply ${page.reply.bytes} B exceeds its row budget`);
  const native = parents.find(parent => parent.sessionId === all[NATIVE_PARENT]);
  assert.equal(native.total, nativeCount(NATIVE_PARENT));
  assert.equal(native.children.length, CHILD_ROWS_PER_PARENT);
  assert.ok(native.children.every(child => /^Native heading /.test(child.description ?? '') && child.origin && child.status === 'completed'),
    'visible native rows carry their heading, origin and status');
  const raw = rawFrames(scene);
  const headings = Array.from({ length: nativeCount(NATIVE_PARENT) }, (_, k) => nativeHeading(NATIVE_PARENT, k))
    .filter(text => raw.some(frame => frame.includes(text)));
  assert.equal(headings.length, CHILD_ROWS_PER_PARENT, 'headings of children past the per-parent limit were read');
  assert.ok(raw.every(frame => !frame.includes(nativeHeading(HIDDEN_NATIVE_PARENT, 0))), 'native heading of a parent off the page was read');
  assert.ok(!scene.requests.some(row => ['sessions.subagents', 'delegation.tasks'].includes(row.name)));
  // 開いたら、木の全部ではなく見えている行の分（taskIds 指定）か骨組み（outline）だけを読む
  expectNoFullTree(scene);
  const tasks = scene.requests.filter(row => row.name === 'agentTasks');
  assert.ok(tasks.every(row => row.args?.outline || (Array.isArray(row.args?.taskIds) && row.args.taskIds.length <= CHILD_LIST_PAGE)), 'only the skeleton or the visible rows are read on open');
}

/** 補助パネルを閉じている間・木の全部を読む要求（tree の全行・ids 指定なしの行の中身）は出さない。骨組み（outline）と見えている行の指定だけ */
function expectNoFullTree(scene) {
  const full = scene.requests.filter(row => row.name === 'agentTasks' && !row.args?.outline && !Array.isArray(row.args?.taskIds));
  assert.deepEqual(full.map(row => row.args), [], 'the whole child tree was read');
}

const waitReply = async (scene, name, matches = () => true) => {
  // Wait for the command to complete before checking the full scene.
  await assertEventually(() => scene.requests.some(row => row.name === name && matches(row) && row.reply?.ok),
    () => `expected an acknowledged ${name} (sent: ${scene.requests.map(row => row.name).join(', ') || 'none'})`);
};

async function checkLists(browser, viewport, url, ids, log) {
  const page = await browser.newPage({ viewport, locale: 'en' });
  const capture = await record(page, log);
  const narrow = viewport.width < 500;
  const calls = (scene, name) => scene.requests.filter(row => row.name === name);
  const start = await capture.scope(async scene => {
    await page.goto(url + '#pleiad/chats/' + ids[0]);
    await page.locator('#workEntryButton').waitFor({ timeout: 12000 });
    await waitReply(scene, 'listSessions');
    await page.locator('#prompt').focus();
    await pause(600); // wait: catch accidental focus prefetch
  });
  assert.equal(calls(start, 'sessions.sentMessages').length, 0);
  const counts = scene => calls(scene, 'agentTasks').flatMap(row => row.reply?.data?.groups ?? []).reduce((n, g) => n + g.rows.length, 0);
  assert.equal(counts(start), 0);
  assert.ok(calls(start, 'agentTasks').some(row => row.reply?.data?.groups?.[0]?.ended === 300));
  const tabs = start.events.filter(row => JSON.parse(row.raw).event?.type === 'tab:info');
  assert.ok(tabs.length <= 1);
  const history = await capture.scope(async scene => {
    await page.locator('#prompt').press('ArrowUp');
    await waitReply(scene, 'sessions.sentMessages');
  });
  const sent = calls(history, 'sessions.sentMessages');
  assert.deepEqual(sent.map(row => row.args.limit), [1]);
  await page.locator('#prompt').press('Escape');
  const work = await capture.scope(async scene => {
    await page.locator('#workEntryButton').click();
    await page.locator('#workList [data-key]').first().waitFor();
    await waitReply(scene, 'sessions.subagentPage');
    if (!narrow) await page.locator('#workBody').getByText(bodyText(2), { exact: true }).waitFor();
  });
  const details = calls(work, 'agentTasks').reduce((n, row) => n + (row.args.taskIds?.length ?? 0), 0);
  assert.ok(counts(work) > 0 && counts(work) <= CHILD_LIST_PAGE && details === 0);
  await page.keyboard.press('Escape');
  await page.locator('#workDialog').waitFor({ state: 'hidden' });
  const opened = narrow ? await capture.scope(async scene => {
    await page.locator('#openSidebar').evaluate(element => element.click());
    await waitReply(scene, 'listSessions');
  }) : start;
  const lists = scene => calls(scene, 'listSessions').map(row => row.reply?.data?.rows?.length);
  console.log(JSON.stringify({ viewport, tabs: tabs.length, focus: 0, up: sent[0].reply.data.items.length,
    closed: counts(start), opened: counts(work), details, initial: lists(start), list: lists(opened) }));
  assert.ok(lists(opened).reduce((sum, n) => sum + n, 0) <= (narrow ? 15 : 16));
  const scroll = await capture.scope(async scene => {
    await page.locator('#groups').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await waitReply(scene, 'listSessions', row => Boolean(row.args.cursor));
  });
  assert.ok(lists(scroll).every(n => n <= 18));
  await page.close();
}

async function run() {
  const scratch = await fs.mkdtemp(path.join(tmpdir(), 'pleiad-visible-history-'));
  const data = path.join(scratch, 'host'), cwd = path.join(scratch, 'work'), home = path.join(scratch, 'home');
  const log = path.join(scratch, 'history.jsonl');
  let server, client, relay, device, browser;
  try {
    await Promise.all([fs.mkdir(cwd), fs.mkdir(home)]);
    const ids = await seed(data, cwd);
    server = await startServer({ dataDir: data, entry: fileURLToPath(import.meta.url), args: pages ? ['--host', '--pages'] : ['--host'],
      env: { PLEIAD_BACKENDS: 'fake', PLEIAD_FAKE_SUBAGENTS: path.join(data, 'fake-subagents.json'), PLEIAD_RUNTIME_ROOT: path.join(scratch, 'runtime'), VISIBLE_HISTORY_LOG: log,
        HOME: home, USERPROFILE: home, CODEX_HOME: home, CLAUDE_CONFIG_DIR: home, PLEIAD_SCAN_HOME: home, PLEIAD_LOCALE: 'en' } });
    client = await open(server);
    await client.cmd('authLogin', { backend: 'fake' });
    await client.cmd('completeSetup', { backend: 'fake' });
    if (large) {
      browser = await chromium.launch();
      return await checkPages({ browser, server, client, ids, record, log });
    }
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
    if (measureLists) {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
        await checkLists(browser, viewport, proxy.url, ids, log);
      }
      return;
    }
    const page = await browser.newPage({ viewport: { width: process.argv.includes('--wide') ? 1280 : 390, height: process.argv.includes('--wide') ? 800 : 844 }, locale: 'en' });
    const capture = await record(page, log);
    const dialog = page.locator('#workDialog');
    const detail = dialog.locator('#workBody');
    const rows = dialog.locator('#workList [data-key]');
    const openList = () => page.locator('#workEntryButton').click();
    const pressChild = index => rows.getByText(`Fixture child ${index}`, { exact: true }).click();
    const waitList = () => rows.first().waitFor({ state: 'visible' });
    const waitBody = index => detail.getByText(bodyText(index), { exact: true }).waitFor();
    await page.addInitScript(gateScript);
    await page.addInitScript(() => {
      // 再接続を起こして終わりを待つための印（接続を握る・ready を数える）。画面の動きは変えない
      const Original = window.WebSocket;
      window.__ready = 0;
      window.WebSocket = class extends Original {
        constructor(...args) {
          super(...args);
          if (new URL(args[0], location.href).pathname !== '/ws') return;
          window.__socket = this;
          // 返事を握る印（gateScript）の外で数える（ready の知らせは握らない）
          EventTarget.prototype.addEventListener.call(this, 'message', event => {
            if (typeof event.data === 'string' && event.data.slice(0, 90).includes('"ready"')) window.__ready++;
          });
        }
      };
    });
    const listCalls = scene => scene.requests.filter(row => row.name === 'listSessions');
    const smallList = row => Number.isInteger(row.args?.window) && row.args.window > 0 && row.args.window <= 50 && row.args.keep?.includes(ids[0]);
    const expectNoArchiveContent = scene => assert.deepEqual(scene.requests.filter(row =>
      ['loadSession', 'listMessages', 'watchSession'].includes(row.name) && ids.archive.includes(row.args?.sessionId)), [], 'archive conversation read');

    // 起動: 引き出しを閉じた画面は、会話の一覧も小さく（先頭・今の会話とその親子だけ）頼む
    if (pages) {
      page.setDefaultTimeout(7000);
      page.on('pageerror', e => console.error(e.message));
      const go = id => page.evaluate(id => { location.hash = '#pleiad/chats/' + id; }, id);
      const chat = ids.longChat;
      const measure = async (label, action) => {
        const scene = await capture.scope(async scene => {
          await action();
          if (label === 'latest') await waitReply(scene, 'loadSession', row => row.args.sessionId === chat);
          await pause(1100); // wait: include all follow-up reads after layout
        });
        const requests = scene.requests.filter(r => r.name === 'loadSession');
        if (label === 'child') {
          assert.equal(requests[0].args.tail, 1);
          assert.ok(requests.some(r => r.args.older?.before));
        }
        if (['latest', 'back', 'reselect'].includes(label)) assert.equal(requests[0]?.reply?.data?.total, label === 'latest' ? 2400 : 4400);
        const sizes = requests.map(r => r.reply?.data?.messages?.length ?? r.reply?.data?.rows?.length ?? 0);
        const info = await page.evaluate(() => {
          const log = document.querySelector('#workDialog[open] #workBody') ?? document.querySelector('#log'), box = log.getBoundingClientRect();
          const visible = [...log.querySelectorAll('.mw[data-key^="m:"]')].filter(row => {
            const rect = row.getBoundingClientRect();
            return rect.bottom > box.top && rect.top < box.bottom;
          });
          const target = visible.find(row => row.dataset.key === 'm:111') ?? visible[0];
          return [visible.length, target?.dataset.key, visible.at(-1)?.dataset.key, Math.round(target?.getBoundingClientRect().top - box.top)];
        });
        console.log(label, info, sizes, requests.reduce((n,r) => n + (r.reply?.bytes ?? 0),0), scene.reads.filter(r => r.sessionId === chat).map(r => r.bytes));
        const count = sizes.reduce((n, x) => n + x, 0);
        if (label.startsWith('toc')) {
          assert.ok(requests.every(r => !r.reply?.data?.messages && r.reply?.data?.rows));
          assert.ok(count > 0 && count <= 16);
        } else {
          assert.ok(count > 0 && count <= info[0] + (['jump', 'back'].includes(label) ? 4 : 2));
        }
        return info;
      };
      await measure('latest', () => page.goto(proxy.url + '#pleiad/chats/' + chat));
      await measure('up', async () => {
        await page.locator('#log').hover();
        await page.mouse.wheel(0, -420);
      });
      await measure('toc', async () => {
        await page.keyboard.press('Control+f');
        await page.locator('.toc-row').first().waitFor();
      });
      await measure('toc scroll', () => page.locator('.toc-list').evaluate(node => { node.scrollTop = node.scrollHeight; }));
      const first = await measure('contents', () => page.locator('.toc-row').first().click());
      assert.equal(first[1], 'm:0');
      await page.keyboard.press('Escape');
      const end = await measure('end', () => page.locator('.nav-latest:visible').first().click());
      assert.equal(end[2], 'm:2399');
      if (await page.locator('#openSidebar').isVisible()) await page.locator('#openSidebar').click();
      await page.locator('#q').fill(longChatText(111));
      const target = page.locator('#groups .row.res').first();
      await target.waitFor();
      const before = await measure('jump', () => target.click());
      await go(ids[0]);
      await page.locator('#thread').getByText(bodyText(0), { exact: true }).waitFor();
      const signal = path.join(data, 'grow');
      await fs.writeFile(signal, chat);
      await assertEventually(async () => await fs.readFile(signal + '.done', 'utf8').catch(() => '') === '4400', () => 'growth');
      const back = await measure('back', () => page.goBack());
      await go(ids[0]);
      await page.locator('#thread').getByText(bodyText(0), { exact: true }).waitFor();
      if (await page.locator('#openSidebar').isVisible()) await page.locator('#openSidebar').click();
      await page.locator('#q').fill('');
      const latest = await measure('reselect', () => page.locator('#groups .row:not(.res)', { hasText: 'Fixture long chat' }).first().click());
      assert.equal(latest[2], 'm:4399');
      assert.equal(before[1], 'm:111');
      assert.equal(back[1], before[1]);
      assert.ok(Math.abs(back[3] - before[3]) <= 2);
      await page.goto(proxy.url + '#pleiad/chats/' + ids[1]);
      await page.getByText('active 19', { exact: true }).first().waitFor();
      const script = path.join(data, 'page-steps.json');
      await fs.writeFile(script, JSON.stringify({ steps: [
        { tool: 'Read', ms: 2500 }, { text: 'during-window' },
        { tool: 'Read', ms: 3500 }, { text: 'after-latest' },
      ] }));
      await client.cmd('sendMessage', { sessionId: ids[1], messageId: randomUUID(), prompt: 'steps:@' + script });
      await page.locator('#thread .tc').last().waitFor();
      await page.keyboard.press('Control+f');
      await page.locator('.toc-query:visible').fill('');
      await page.locator('.toc-row', { hasText: 'active 2' }).first().click();
      await page.keyboard.press('Escape');
      await page.locator('#thread [data-key="m:2"]').waitFor();
      const dot = page.locator('.nav-latest:visible .nav-unread').first();
      await page.locator('.nav-latest.running:visible').first().waitFor();
      await dot.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#thread .tc, #thread [data-key^="live:"]').count(), 0);
      assert.ok(!(await page.locator('#thread').innerText()).includes('during-window'));
      await page.locator('.nav-latest:visible').first().click();
      await page.getByText('during-window', { exact: true }).first().waitFor();
      await page.getByText('after-latest', { exact: true }).first().waitFor();
      await assertEventually(async () => page.locator('#log').evaluate(log => log.scrollHeight - log.clientHeight - log.scrollTop < 3), () => 'follow');
      console.log('live window and follow passed');
      const scrollToStream = async delay => {
        const answer = delay ? 'ended-during-read' : 'after-scroll';
        await fs.writeFile(script, JSON.stringify({ steps: [
          { tool: 'Read', ms: 2500 }, { tool: 'Edit', ask: true, input: { file_path: 'gate.txt' }, ms: 6000 },
          { text: answer },
        ] }));
        await client.cmd('sendMessage', { sessionId: ids[1], messageId: randomUUID(), prompt: 'steps:@' + script });
        await page.keyboard.press('Control+f');
        await page.locator('.toc-query:visible').fill('');
        await page.locator('.toc-row', { hasText: 'active 2' }).first().click();
        await page.keyboard.press('Escape');
        await page.locator('#thread [data-key="m:2"]').waitFor();
        const approve = page.locator(':is(.mw[data-key^="perm:"], .tc-appr) .btn-primary:visible').first();
        await approve.waitFor();
        assert.equal(await page.locator('#thread [data-key="m:19"]').count(), 0);
        await approve.click();
        if (delay) await page.evaluate(() => { window.__gate.holdTail = true; });
        let position;
        const down = await capture.scope(async scene => {
          await assertEventually(async () => {
            if (scene.requests.some(r => r.reply?.data?.stream)) return true;
            position = await page.locator('#log').evaluate(log => {
              log.scrollTop = log.scrollHeight;
              log.dispatchEvent(new WheelEvent('wheel', { deltaY: 60 }));
              return log.scrollTop;
            });
            return false;
          }, () => 'scroll to stream');
        });
        const pagesRead = down.requests.filter(r => r.name === 'loadSession');
        console.log('down', pagesRead.map(r => [r.reply?.data?.base, r.reply?.data?.next]));
        assert.ok(pagesRead.length && pagesRead.every(r => r.args.older?.after));
        assert.ok(pagesRead.at(-1).reply.data.stream);
        if (delay) {
          await page.waitForFunction(() => window.__gate.queue.length > 0);
          await dot.waitFor();
          assert.ok(!(await page.locator('#thread').innerText()).includes(answer));
          const sync = await capture.scope(async scene => {
            assert.equal(await page.evaluate(() => window.__gate.release()), 1);
            await page.locator('#thread [data-key^="m:"]').getByText(answer, { exact: true }).waitFor();
            await waitReply(scene, 'loadSession');
          });
          assert.ok(sync.requests.some(r => r.name === 'loadSession' && !r.args.older));
          assert.equal(await page.locator('#thread').getByText(answer, { exact: true }).count(), 1);
          assert.equal(await page.locator('#thread .tc-running').count(), 0);
          return;
        }
        await page.locator('#thread .tc').last().waitFor();
        assert.ok(Math.abs(await page.locator('#log').evaluate(log => log.scrollTop) - position) < 3);
        await page.locator('#thread [data-key="m:2"]').waitFor();
        await page.getByText(answer, { exact: true }).first().waitFor();
      };
      await scrollToStream(false);
      await page.reload();
      await page.getByText('after-scroll', { exact: true }).first().waitFor();
      await scrollToStream(true);
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      await page.route('**/present-body?*', async route => { await gate; await route.continue(); });
      const originalRequests = [];
      await page.route('**/local-file?*', async route => { originalRequests.push(route.request().url()); await route.continue(); });
      await go(ids.archive[0]);
      const cards = page.locator('#thread .present-body');
      await cards.nth(3).waitFor();
      const sizes = () => cards.evaluateAll(nodes => nodes.map(n => Math.round(n.getBoundingClientRect().height)));
      const pending = await sizes();
      assert.equal(await page.locator('#thread .present-lazy').count(), 2);
      assert.equal(await page.locator('#thread img.present-pending').count(), 1);
      console.log('pending', pending);
      release();
      await cards.first().scrollIntoViewIfNeeded();
      await page.locator('#thread .present-html iframe').waitFor();
      await cards.nth(2).scrollIntoViewIfNeeded();
      await page.locator('#thread .present-image img:not(.present-pending)').waitFor();
      await page.locator('#thread .visualize-frame').waitFor();
      await pause(400); // wait: include the embedded frame's height notification
      console.log('loaded', await sizes());
      const loaded = await sizes();
      assert.equal(loaded[0], pending[0]);
      assert.ok(loaded[1] > 600);
      assert.equal(loaded[2], pending[2]);
      // ボタンだけの行は見えていても原本を取らず、［プレビュー］を押して初めて取りに行く
      const pressRow = page.locator('#thread .present-large-row');
      await pressRow.scrollIntoViewIfNeeded();
      await pause(400);
      assert.equal(originalRequests.length, 0, 'press row fetched its original before being pressed: ' + originalRequests.join(' '));
      await pressRow.getByRole('button', { name: /プレビュー|Preview/ }).first().click();
      await assertEventually(async () => originalRequests.length > 0, () => 'pressing the row did not fetch the original');
      await page.keyboard.press('Escape');
      assert.ok(await page.locator('#thread .present-image img').evaluate(img =>
        img.naturalWidth === 1200 && img.width <= img.parentElement.clientWidth && img.width <= window.innerWidth));
      await go(ids[0]);
      await page.locator('#thread').getByText(bodyText(0), { exact: true }).waitFor();
      await go(ids.archive[0]);
      await cards.nth(1).waitFor();
      await assertEventually(async () => cards.nth(1).evaluate(node =>
        parseFloat(node.style.getPropertyValue('--measured-height')) > 600), () => 'reserved visualization height');
      assert.equal((await sizes())[1], loaded[1]);
      await go(ids[0]);
      await page.locator('#thread').getByText(bodyText(0), { exact: true }).waitFor();
      await measure('child', async () => {
        const hidden = await page.addStyleTag({ content: '#workBody { display: none !important; }' });
        await openList();
        await waitList();
        if (page.viewportSize().width < 600) await pressChild(2);
        await detail.locator('[data-key="m:2399"]').waitFor({ state: 'attached' });
        await detail.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await hidden.evaluate(node => node.remove());
        await detail.getByText(longChatText(2399), { exact: true }).waitFor();
        await assertEventually(() => detail.evaluate(body => body.clientHeight > 0 && body.scrollHeight > body.clientHeight
          && body.scrollHeight - body.scrollTop - body.clientHeight < 3), () => 'fill the child history after layout');
      });
      return;
    }
    const initial = await capture.scope(async scene => {
      await page.goto(`${proxy.url}#pleiad/chats/${ids[0]}`);
      await page.locator('#thread').getByText(bodyText(0), { exact: true }).waitFor();
      await waitReply(scene, 'listSessions');
      await page.locator('#workEntryButton').waitFor();
      await page.waitForTimeout(1000); // wait: let startup reads that are wrongly issued arrive
      assert.equal(await dialog.isVisible(), false);
    });
    expectVisibleHistory(initial, ids, [0]);
    // 起動（補助パネルは閉じている）: 子の木の全部は読まない。入口の数に要る骨組みだけ
    expectNoFullTree(initial);
    assert.ok(initial.requests.some(row => row.name === 'agentTasks' && row.args?.outline), 'the closed panel reads the skeleton for its count');
    expectNoArchiveContent(initial);
    // つないだら主の監視先を宣べる（空でもよい）。宣べない接続には、すべての会話の流れの細かい知らせが届き続ける
    assert.ok(initial.requests.some(row => row.name === 'watchSession' && !row.args?.slot && typeof row.args?.sessionId === 'string'), `the device must declare its main watch on connect: ${JSON.stringify(initial.requests.filter(row => row.name === 'watchSession').map(row => row.args))}`);
    // 古いサーバーでは空の宣べは監視を外すだけ（今までどおり全部届く）。新しいサーバーでは、開くまで流れの知らせを止める
    assert.ok(listCalls(initial).length >= 1 && listCalls(initial).every(smallList), `initial list must ask for a small list: ${JSON.stringify(listCalls(initial).map(row => row.args))}`);

    // 会話の一覧を開く: 行が見えるまで待つ（骨組みのあと、届いたら描く）。見えない会話の中身は読まない
    const sidebarRow = title => page.locator('#groups .row', { hasText: title }).first();
    const listOpen = await capture.scope(async scene => {
      assert.equal(await sidebarRow('Fixture archive 0').isVisible(), false, 'archive row must not be in the closed list');
      await page.locator('#openSidebar').evaluate(element => element.click());
      await sidebarRow('Fixture archive 0').waitFor({ state: 'visible' });
    });
    expectVisibleHistory(listOpen, ids, [0]);
    expectNoArchiveContent(listOpen);
    assert.ok(listCalls(listOpen).some(row => row.args?.paged && row.args.window <= 18), 'opening the list must ask for one page');
    assert.ok(!initial.http.some(row => row.path === '/bulk/' && row.command === 'listSessions'), 'the small list must not need a large reply');

    // つなぎ直し: 引き出しを閉じていれば、最後に見ていた会話だけを読み直し、一覧は小さく頼み直す
    await sidebarRow('Fixture child 1').click();
    await page.locator('#thread').getByText(bodyText(1), { exact: true }).waitFor();
    await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'));
    const reconnect = await capture.scope(async scene => {
      const expected = await page.evaluate(() => { const next = window.__ready + 1; window.__socket.close(); return next; });
      await page.waitForFunction(count => window.__ready >= count, expected, { timeout: 25_000 });
      await waitReply(scene, 'listSessions');
      await waitReply(scene, 'loadSession', row => row.args?.sessionId === ids[1]);
      await pause(800); // wait: let the rest of the reconnect requests finish before judging the scene
    });
    expectVisibleHistory(reconnect, ids, [1]);
    expectNoArchiveContent(reconnect);
    assert.ok(reconnect.requests.some(row => row.name === 'watchSession' && !row.args?.slot && typeof row.args?.sessionId === 'string'), 'the device must declare its main watch again after reconnecting');
    assert.ok(listCalls(reconnect).length >= 1 && listCalls(reconnect).every(smallList), `reconnect list must be small: ${JSON.stringify(listCalls(reconnect).map(row => row.args))}`);
    assert.ok(!reconnect.http.some(row => row.path === '/bulk/' && row.command === 'listSessions'), 'reconnect must not fetch the whole list again');
    assert.deepEqual([...new Set(reconnect.requests.filter(row => row.name === 'loadSession').map(row => row.args.sessionId))], [ids[1]]);
    assert.equal(new URL(page.url()).hash, `#pleiad/chats/${ids[1]}`);
    await page.locator('#openSidebar').evaluate(element => element.click());
    await sidebarRow('Fixture parent').click();
    await page.locator('#thread').getByText(bodyText(0), { exact: true }).waitFor();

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
      assert.equal(await detail.isVisible(), false);
      await waitReply(scene, 'sessions.subagentPage');
      // The parent rows of the page, plus the native children drawn under the one parent that has them.
      let count = 0;
      await assertEventually(async () => (count = await rows.count()) === CHILD_LIST_PAGE + CHILD_ROWS_PER_PARENT,
        () => `expected ${CHILD_LIST_PAGE + CHILD_ROWS_PER_PARENT} rows, got ${count}`);
      // Let the list observe its rows (two frames) so a read of the next children would have started.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    });
    expectVisibleHistory(list, ids, [0]);
    expectPage(list, ids.slice(2, 2 + CHILD_LIST_PAGE), ids);
    const titles = await rows.allInnerTexts();
    assert.equal(titles.filter(text => text.includes(`Native heading ${NATIVE_PARENT}-`)).length, CHILD_ROWS_PER_PARENT,
      'native rows show the first line of their request');
    assert.ok(titles.every(text => !text.includes(`agent-${NATIVE_PARENT}-`)), 'a native row fell back to its id');
    assert.ok(!list.requests.some(row => row.name === 'agentTaskInstructions' || row.args?.slot === 'modal'));

    // Scrolling the last read child row of the parent into view reads the next children (row fields only),
    // until every child of that parent is listed as before.
    const scrolled = await capture.scope(async scene => {
      const all = CHILD_LIST_PAGE + nativeCount(NATIVE_PARENT);
      let count = 0;
      await assertEventually(async () => {
        await page.locator('#workList').evaluate(list => { list.scrollTop = list.scrollHeight; });
        return (count = await rows.count()) === all;
      }, () => `expected ${all} rows after scrolling to the end, got ${count} (asked: ${scene.requests.filter(row => row.name === 'sessions.subagentPage').length})`);
    });
    expectVisibleHistory(scrolled, ids, [0]);
    const more = scrolled.requests.filter(row => row.name === 'sessions.subagentPage');
    assert.equal(more.length, 1, 'one read for the rest of the children');
    assert.deepEqual(more[0].args, { sessionIds: [ids[NATIVE_PARENT]], offsets: { [ids[NATIVE_PARENT]]: CHILD_ROWS_PER_PARENT } });
    assert.deepEqual(more[0].reply.data.parents[0].children.map(child => child.description).sort(),
      Array.from({ length: nativeCount(NATIVE_PARENT) - CHILD_ROWS_PER_PARENT }, (_, k) => nativeHeading(NATIVE_PARENT, k)));
    assert.ok(rawFrames(scrolled).every(frame => !frame.includes(nativeHeading(HIDDEN_NATIVE_PARENT, 0))), 'native heading of a parent off the page was read');
    const allTitles = await rows.allInnerTexts();
    assert.equal(allTitles.filter(text => text.includes(`Native heading ${NATIVE_PARENT}-`)).length, nativeCount(NATIVE_PARENT),
      'every child of the parent is listed after scrolling');
    await page.locator('#workList').evaluate(list => { list.scrollTop = 0; });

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

    // While the dialog is closed, a child on the page delegates a grandchild that starts and finishes.
    // Reopening the list must show it under that child (without reading any hidden history).
    await page.setViewportSize({ width: 390, height: 844 });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    const grandTitle = 'Fixture grandchild';
    let grand;
    await capture.scope(async () => {
      grand = await delegate(client, ids[GRAND_PARENT], grandTitle);
      let grandStatus;
      await assertEventually(async () => (grandStatus = (await client.cmd('agentTasks')).find(row => row.taskId === grand.taskId)?.status) === 'completed',
        () => `grandchild task did not complete (status ${grandStatus})`, 30_000);
    });
    const reopened = await capture.scope(async () => {
      await openList();
      await waitList();
      await rows.getByText(grandTitle, { exact: true }).waitFor({ timeout: 15_000 }); // wait: list rows after reopening
    });
    expectVisibleHistory(reopened, ids, [0]);
    // Reopening may re-read the delegation tree, but only of the open conversation (never of others).
    for (const row of reopened.requests.filter(row => row.name === 'agentTasks' && row.args?.tree)) {
      assert.deepEqual([row.args.sessionId ?? row.args.sessionIds].flat(), [ids[0]], 'reopening re-read the tree of a conversation not in view');
    }

    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });

    // ---- スレッド・チャット（最初の画面に要る分だけ読む。見えなくなった相手の返事は画面を変えない）
    const invoke = (op, args) => client.cmd('invoke', { op, args });
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
    const channel = await invoke('channels.create', { name: 'Fixture channel', members: [bot.id] });
    const threadA = await invoke('channels.post', { channelId: channel.id, text: 'Fixture thread A root' });
    const threadB = await invoke('channels.post', { channelId: channel.id, text: 'Fixture thread B root' });
    let target;
    for (let index = 1; index <= THREAD_REPLIES; index++) {
      const reply = await invoke('channels.post', { channelId: channel.id, threadId: threadA.id, text: replyText(index) });
      if (index === 15) target = reply.id;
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
    for (const { name, args } of threadOpen.requests) {
      if (name === 'channels.threads') assert.ok(args.homeOnly || args.rootIds?.length, 'no full channel index');
      if (name === 'channels.list') assert.ok(args.channelId || args.summaryOnly || args.limit <= 30, 'bounded channel directory');
      if (name === 'channels.read') assert.ok(args.limit <= 15, 'bounded feed and thread');
    }
    assert.ok(await replyRows().count() <= FIRST_SCREEN, 'first screen renders only the first page');

    const older = await capture.scope(async scene => {
      await page.evaluate(() => { document.querySelector('#chThread .th-log').scrollTop = 0; });
      await waitReply(scene, 'channels.read', row => row.args?.threadId === threadA.id && Boolean(row.args.before));
      const first = threadOpen.requests.find(row => row.name === 'channels.read' && row.args.threadId === threadA.id);
      await page.locator('#chThread .th-replies').getByText(`Thread reply ${THREAD_REPLIES - first.args.limit}. `).waitFor();
    });
    assert.ok(older.requests.filter(row => row.name === 'channels.read').every(row => row.args.limit <= 15), 'bounded scroll');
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

    const jump = await capture.scope(async scene => {
      await go(threadHash(threadA) + '?msg=' + target);
      await waitReply(scene, 'channels.read', row => row.args?.around === target);
      await page.locator('#chThread .th-replies').getByText('Thread reply 15. ').waitFor();
    });
    const reads = jump.requests.filter(row => row.name === 'channels.read' && row.args.threadId === threadA.id);
    assert.deepEqual(reads.map(row => row.args.around), [target], 'jump directly to an old reply');
    assert.ok(reads[0].args.limit <= 15);

    const incoming = 'Reply while reading history';
    await invoke('channels.post', { channelId: channel.id, threadId: threadA.id, text: incoming });
    const latest = page.locator('#chThread .nav-latest');
    await latest.locator('.nav-unread:visible').waitFor();
    assert.ok(!(await threadText()).includes(incoming), 'new reply must not bridge a gap in history');
    await latest.click();
    await page.locator('#chThread .th-replies').getByText(incoming).waitFor();

    // チャットへ移る: スレッドの購読を外し、会話は最近の最初の画面の分だけ読む
    const chat = await capture.scope(async scene => {
      await go(`#pleiad/chats/${ids.longChat}`);
      await page.locator('#thread').getByText(longChatText(LONG_CHAT_MESSAGES - 1), { exact: true }).waitFor();
      await waitReply(scene, 'loadSession', row => row.args?.sessionId === ids.longChat);
      await page.waitForTimeout(500); // wait: settle the transition from the thread and include follow-up reads
    });
    const loads = chat.requests.filter(row => row.name === 'loadSession' && row.args?.sessionId === ids.longChat);
    assert.equal(loads.filter(r => !r.args.older).length, 1, 'one initial chat load');
    assert.ok(loads[0].args.tail <= FIRST_SCREEN, `chat first load asked for ${loads[0].args.tail} messages`);
    const chatView = await page.evaluate(visible, selectors);
    assert.ok(chatView.chat.some(row => row.text.includes(longChatText(LONG_CHAT_MESSAGES - 1))), 'remote chat: latest row not visible');
    checkVolume('remote chat', 'open', chatView, null, chat);
    const chatRaw = [...chat.events.map(row => row.raw), ...chat.requests.map(row => row.reply?.raw ?? '')];
    for (let index = 0; index < LONG_CHAT_MESSAGES - FIRST_SCREEN; index++) {
      assert.ok(chatRaw.every(frame => !frame.includes(`"${longChatText(index)}"`)), `hidden chat message ${index} delivered`);
    }
    assert.deepEqual(chat.requests.filter(row => row.name === 'watchSession' && row.args?.threadId), [], 'a thread subscription was opened for the chat');
    assert.deepEqual(chat.reads.filter(row => ids.includes(row.sessionId)), [], 'host opened an unrelated transcript');

    // 広い画面（脇の一覧が初めから見える）で開き直す: 脇に出ない行（親が一覧にある委譲された子・孫）は送らない
    const widePage = await browser.newPage({ viewport: { width: 1350, height: 900 }, locale: 'en' });
    await widePage.addInitScript(() => {
      // 大きい返事（/bulk/）は WS の外で届くので、本文をここで控える（画面の動きは変えない）
      const original = window.fetch.bind(window);
      window.__bulkBodies = [];
      window.fetch = async (...args) => {
        const res = await original(...args);
        const url = String(args[0]?.url ?? args[0]);
        if (url.includes('/bulk/')) window.__bulkBodies.push({ id: url.split('/').at(-1), text: await res.clone().text() });
        return res;
      };
    });
    const wideCapture = await record(widePage, log);
    const wideStart = await wideCapture.scope(async scene => {
      await widePage.goto(`${proxy.url}#pleiad/chats/${ids.longChat}`);
      await widePage.locator('#groups .row', { hasText: 'Fixture archive 0' }).first().waitFor({ state: 'visible' });
      await waitReply(scene, 'listSessions');
      await pause(800); // wait: let a wrongly issued second list request arrive
    });
    const wideLists = listCalls(wideStart);
    // 一覧の返事だけを見る（/bulk/ に置かれた返事は、WS の返事の bulk の番号で本文と結ぶ）
    const bulkIds = new Set(wideLists.map(row => JSON.parse(row.reply?.raw ?? '{}').bulk?.split('/').at(-1)).filter(Boolean));
    const bulkBodies = (await widePage.evaluate(() => window.__bulkBodies)).filter(body => bulkIds.has(body.id)).map(body => body.text);
    const sentRows = [...wideLists.map(row => row.reply?.data), ...bulkBodies.map(text => JSON.parse(text))]
      .flatMap(data => (Array.isArray(data) ? data : data?.rows) ?? []);
    // 大きさは比べず、記録だけ出す（直す前との比べは PR に書く）
    console.log(`remote visible history: wide start sent ${sentRows.length} list rows (${wideLists.reduce((sum, row) => sum + (row.reply?.bytes ?? 0), 0)} bytes over WS, ${bulkBodies.reduce((sum, text) => sum + Buffer.byteLength(text), 0)} bytes over /bulk/)`);
    assert.ok(wideLists.length >= 1 && wideLists.every(row => row.args?.paged && row.args.window <= 24), `the wide screen must ask for a page: ${JSON.stringify(wideLists.map(row => row.args))}`);
    const sentIds = new Set(sentRows.map(row => row.id));
    assert.ok([ids[0], ids[1], ids.longChat, ids.archive[0]].every(id => sentIds.has(id)) && sentRows.length <= 24, `only visible rows should be sent (${sentIds.size} sent)`);
    const listScene = { requests: [{ name: 'listSessions', reply: { data: sentRows, bytes: Buffer.byteLength(JSON.stringify(sentRows)) } }], events: [] };
    checkVolume('remote wide', 'open', await widePage.evaluate(visible, selectors), null, listScene);
    const hiddenSent = [...ids.slice(2), grand.sessionId].filter(id => sentIds.has(id));
    assert.deepEqual(hiddenSent, [], `delegated children that the list does not show were sent (${hiddenSent.length} of ${ids.length - 1})`);
    assert.ok(await widePage.locator('#groups .row', { hasText: 'Fixture parent' }).first().isVisible(), 'the parent row is listed');
    assert.equal(await widePage.locator('#groups .row', { hasText: 'Fixture child 2' }).count(), 0, 'a delegated child is not listed');
    await widePage.close();
    console.log('remote visible history: initial, list open, reconnect, foreground, list, scroll, detail, back, wide, reopened, thread, chat and wide start scenes passed');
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

/** Runs pleiad_delegate in a turn of the given conversation through the fake agent and returns { taskId }. */
async function delegate(client, sessionId, title) {
  const prompt = 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: { backend: 'fake', kind: 'mechanical', title, task: 'echo:grandchild done' } });
  const mark = client.mark();
  await client.cmd('runTurn', { sessionId, prompt });
  let row;
  await assertEventually(async () => (row = (await client.cmd('agentTasks')).find(task => task.parentSessionId === sessionId && task.title === title)),
    () => `no delegated task from the turn: ${JSON.stringify(client.since(mark).filter(e => e.sessionId === sessionId)
      .map(e => ({ type: e.type, text: e.text ?? e.message ?? e.error })))?.slice(0, 1500)}`, 30_000);
  return row;
}

async function assertEventually(check, describe, ms = 10_000) {
  const { setTimeout: pause } = await import('node:timers/promises');
  const deadline = performance.now() + ms; // wait: commands over the loopback relay
  while (!(await check())) {
    if (performance.now() >= deadline) assert.fail(describe());
    await pause(25); // wait: allow DevTools to deliver the next frame
  }
}

// 定数・補助関数をすべて定義した後で流す（上で流すと const の初期化の前に触る）
if (!hostMode) await run();
