import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test as nodeTest } from 'node:test';
import { JSDOM } from 'jsdom';
import { createConversationOperations } from '../../web/ui/data/conversation-writes.mjs';
import { mountChildComposer } from '../../web/composer/work-composer.mjs';
import { rememberComposerTemplate } from '../../web/composer/composer.mjs';
import { createChatVoiceSender } from '../../web/voice/chat-send.mjs';

export const name = 'conversation-operations';
export const title = '会話を開く、下書きを保存する、送信先ごとに操作を調停する';
const tests = [];
const test = process.env.NODE_TEST_CONTEXT ? nodeTest : (label, run) => tests.push([label, run]);

export default async function (t) {
  for (const [label, run] of tests) {
    await run();
    t.ok(label, true);
  }
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

test('a mounted child uses the shared operations for drafts and sends and releases its input', async () => {
  const html = await readFile(new URL('../../web/index.html', import.meta.url), 'utf8');
  const { window } = new JSDOM(html);
  const globals = {
    window, document: window.document, Event: window.Event, HTMLElement: window.HTMLElement,
    getComputedStyle: window.getComputedStyle.bind(window), innerHeight: 800, CSS: { escape: id => id },
    getSelection: window.getSelection.bind(window),
    addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
    Node: window.Node, NodeFilter: window.NodeFilter, MutationObserver: window.MutationObserver, CustomEvent: window.CustomEvent,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    ResizeObserver: class { observe() {} disconnect() {} },
    // 入力欄が発言へのリンクのプレビューの描き直しを予約する（web/composer/ref-preview.mjs）。この試験は札を見ないので、走らせない
    requestAnimationFrame: () => 1,
  };
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const requests = [];
  const sent = deferred();
  let revision = 0;
  const operations = createConversationOperations({
    transport: { async request(name, args) {
      requests.push([name, args]);
      if (name === 'sendMessage') { sent.resolve(); return { id: args.messageId }; }
      return {};
    } },
    randomId: () => String(++revision),
  });
  let child;
  try {
    rememberComposerTemplate(document.getElementById('composer'));
    const slot = document.body.appendChild(document.createElement('main'));
    child = mountChildComposer(operations, {
      slot, send: { shown: () => false, paintRow() {} }, mountContextMeterMenu: () => () => {}, mountAgentCard: () => ({ reset() {}, render() {}, paint() {} }), mountWorkspacePlace: () => ({ reset() {}, render() {}, paint() {}, cancel() {} }),
      controls: { on: {}, get: () => ({ modes: {}, models: {}, cwd: '' }) }, cwdOf: () => '',
      agentLang: () => 'ja', sendOptions: () => ({}), captureSettings: () => ({ mode: 'plan' }),
      format: { attachedKey: path => path },
    });
    await operations.saveDraft('main', { text: 'main draft' });
    child.show({ source: 'task', childId: 'a' });
    child.insert({ text: 'child draft' });
    child.show({ source: 'task', childId: 'b' });
    assert.equal(child.els.prompt.value, '');
    child.show({ source: 'task', childId: 'a' });
    assert.equal(child.els.prompt.value, 'child draft');
    child.els.send.click();
    await Promise.race([sent.promise, operations.settingsSettled('a').then(() => new Promise(resolve => setImmediate(resolve)))]);
    assert.deepEqual(requests.filter(([name]) => name === 'sendMessage').map(([, args]) => [args.sessionId, args.prompt]), [['a', 'child draft']]);
    assert.equal(operations.getDraft('main').text, 'main draft');
    let fits = 0;
    child.composer.controls.fit = () => { fits++; };
    child.setStop({ show: true });
    child.setStop({ show: true });
    child.setStop({ show: true, disabled: true });
    assert.equal(fits, 1);
    child.setStop({ show: false });
    child.setStop({ show: false, disabled: true });
    assert.equal(fits, 2);
    await child.destroy();
    child = null;
    assert.equal(slot.childElementCount, 0);
  } finally {
    await child?.destroy();
    operations.dispose();
    window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('a delayed open and its buffered events cannot update a newer conversation', async () => {
  const waiting = deferred();
  const painted = [];
  const operations = createConversationOperations({
    transport: { request: (_name, { sessionId }) => sessionId === 'a' ? waiting.promise : Promise.resolve({ messages: [] }) },
    randomId: () => 'revision',
    history: {
      async paint(id, data, { replay }) {
        painted.push(id);
        await replay(data, { apply: event => painted.push(event.sessionId) });
      },
    },
  });
  const opening = operations.openConversation('a');
  assert.equal(operations.receiveEvent({ type: 'text.delta', sessionId: 'a', streamSeq: 1 }), true);
  assert.equal(await operations.openConversation('b'), true);
  waiting.resolve({ messages: [], streamCursor: 0 });
  assert.equal(await opening, false);
  assert.deepEqual(painted, ['b']);
  operations.dispose();
});

test('a draft edit made before history arrives survives restoration and saves only once', async () => {
  const history = deferred();
  const saved = deferred();
  const calls = [];
  let revision = 0;
  const operations = createConversationOperations({
    transport: { request(name, args) {
      if (name === 'loadSession') return history.promise;
      calls.push([name, args]);
      return saved.promise;
    } },
    randomId: () => String(++revision),
    hostOf: () => 'ownhostownhostownhoqgp5zic',
    history: { paint() {} },
  });
  const opening = operations.openConversation('a');
  operations.editDraft('a', { text: 'typed', attached: [] });
  const flushing = operations.flushDraft();
  const alsoFlushing = operations.flushDraft();
  history.resolve({ draft: { text: 'old' } });
  await opening;
  assert.equal(operations.getDraft('a').text, 'typed');
  assert.deepEqual(calls.map(([name, args]) => [name, args.text]), [['saveDraft', 'typed']]);
  saved.resolve({});
  await Promise.all([flushing, alsoFlushing]);
  assert.equal(operations.getDraft('a').dirty, false);
  operations.dispose();
});

test('updating is not blocked while opening or by a draft that belongs to no conversation; the draft stays on the device', async () => {
  const history = deferred();
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const operations = createConversationOperations({
    transport: { request: () => history.promise }, randomId: () => 'revision', storage,
  });
  const opening = operations.openConversation('a');
  await operations.flushBeforeUpdate();
  history.resolve({ messages: [] });
  await opening;
  await operations.closeConversation();
  await operations.editDraft(null, { text: 'unsaved', attached: [] });
  await operations.flushBeforeUpdate();
  assert.equal(new Map(JSON.parse(store.get('pleiad-drafts-v1'))).get('').text, 'unsaved');
  operations.dispose();
});

test('updating is refused only when the draft cannot be kept on the device', async () => {
  const operations = createConversationOperations({
    transport: { request: async () => ({}) }, randomId: () => 'revision',
    storage: { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } },
  });
  await operations.editDraft(null, { text: 'unsaved', attached: [] });
  await assert.rejects(operations.flushBeforeUpdate());
  operations.dispose();
});

test('send waits for the saved setting of its target and does not block another conversation', async () => {
  const setting = deferred();
  const sent = [];
  const operations = createConversationOperations({
    transport: { request(name, args) {
      if (name === 'setTurnSettings') return setting.promise;
      sent.push([name, args.sessionId]);
      return Promise.resolve({ id: args.messageId });
    } },
    randomId: () => 'id',
  });
  const writing = operations.reserveSettings('a', { mode: 'plan' });
  const first = operations.accept({ sessionId: 'a', messageId: 'm1' });
  await operations.accept({ sessionId: 'b', messageId: 'm2' });
  assert.deepEqual(sent, [['sendMessage', 'b']]);
  setting.resolve({});
  await Promise.all([writing, first]);
  assert.deepEqual(sent, [['sendMessage', 'b'], ['sendMessage', 'a']]);
  operations.dispose();
});

test('a delegated child whose work surface opens late cannot reveal after another selection', async () => {
  const opened = deferred();
  const called = deferred();
  const revealed = [];
  const operations = createConversationOperations({
    transport: { request: async () => ({ messages: [] }) },
    randomId: () => 'id',
    route: {
      sessions: () => [{ id: 'root' }, { id: 'child', delegation: { parentSessionId: 'root', taskId: 'task' } }],
      async openChild(target, options) {
        called.resolve();
        await opened.promise;
        if (options.current()) revealed.push([target, options.jump]);
        return options.current();
      },
    },
  });
  const opening = operations.openConversation('child', { jump: 'message' });
  assert.equal(await Promise.race([called.promise.then(() => true), opening.then(() => false)]), true);
  assert.equal(operations.currentId, 'root');
  await operations.openConversation('other');
  opened.resolve();
  assert.equal(await opening, false);
  assert.deepEqual(revealed, []);
  operations.dispose();
});

test('a creation reply transfers the latest blank draft and cannot take focus back', async () => {
  const created = deferred();
  const calls = [];
  let next = 0;
  const operations = createConversationOperations({
    transport: { request(name, args) {
      calls.push([name, args]);
      if (name === 'newSession') return created.promise;
      return Promise.resolve({ messages: [] });
    } },
    randomId: () => String(++next),
  });
  operations.editDraft('', { text: 'first', attached: [] });
  const opening = operations.createAndOpen({ backend: 'fake' });
  const requestId = operations.creatingId;
  operations.editDraft('', { text: 'added while creating', attached: [] });
  await operations.openConversation('other');
  created.resolve({ sessionId: 'new' });
  await opening;
  await operations.flushDraft();
  assert.equal(operations.currentId, 'other');
  assert.equal(operations.getDraft(''), undefined);
  assert.equal(operations.getDraft('new').text, 'added while creating');
  assert.equal(calls.find(([name]) => name === 'newSession')[1].requestId, requestId);
  operations.dispose();
});

test('refresh cannot override a newer outbox event, which settles the persisted send receipt', () => {
  const store = new Map();
  const storage = { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) };
  const config = { transport: { request: async () => {} }, randomId: () => 'id', storage };
  const initial = createConversationOperations(config);
  initial.rememberReceipt('chat', { messageId: 'm1', sessionId: 'chat' });
  initial.dispose();
  const operations = createConversationOperations(config);
  assert.equal(operations.getReceipt('chat').messageId, 'm1');
  const snapshot = operations.beforeRefresh();
  const messages = [{ id: 'm1', status: 'accepted' }];
  operations.receiveEvent({ type: 'outbox', sessionId: 'chat', messages });
  operations.applyRefresh({ snapshot, outboxes: new Map([['chat', []]]) });
  assert.deepEqual(operations.getOutbox('chat'), messages);
  assert.equal(operations.getReceipt('chat'), null);
  operations.dispose();
});

test('the first send waits for its fresh conversation while another conversation can send', async () => {
  const watch = deferred();
  const sent = [];
  const operations = createConversationOperations({
    transport: { request(name, args) {
      if (name === 'watchSession') return watch.promise;
      sent.push(args.sessionId);
      return Promise.resolve({ id: args.messageId });
    } },
    randomId: () => 'id',
  });
  const opening = operations.openConversation('fresh', { fresh: true });
  assert.equal(operations.freshId, 'fresh');
  const first = operations.accept({ sessionId: 'fresh', messageId: 'one', settings: { mode: 'plan' } });
  await operations.accept({ sessionId: 'other', messageId: 'two' });
  assert.deepEqual(sent, ['other']);
  watch.resolve({ empty: true });
  await opening;
  await first;
  assert.deepEqual(sent, ['other', 'fresh']);
  assert.equal(operations.freshId, null);
  operations.dispose();
});

test('taking a schedule for editing keeps its time and a delayed fetch cannot replace an event', async () => {
  const list = deferred();
  const entry = { kind: 'send', id: 'schedule', at: 100, sessionId: 'chat' };
  const operations = createConversationOperations({
    transport: { request: async (_name, { op }) => op === 'sessions.schedules' ? list.promise : { cancelled: true, entry } },
    randomId: () => 'id',
  });
  const fetching = operations.refreshSchedules();
  operations.receiveEvent({ type: 'schedules', entries: [entry, { kind: 'compact', sessionId: 'chat' }] });
  list.resolve([]);
  await fetching;
  assert.deepEqual(operations.getSchedules('chat'), [entry]);
  assert.equal(await operations.takeScheduleForEdit(entry.id), entry);
  assert.equal(operations.getArmedSchedule('chat'), entry.at);
  operations.dispose();
});

test('voice acceptance is bound to the conversation where the utterance was heard', async () => {
  const receipt = deferred();
  const calls = [];
  const operations = createConversationOperations({
    transport: { request: async (name, args) => {
      if (name !== 'sendMessage') return { messages: [] };
      calls.push(args);
      return receipt.promise;
    } },
    randomId: () => 'message',
  });
  await operations.openConversation('spoken');
  const placed = [], released = [];
  const send = createChatVoiceSender({
    operations, freshId: () => null, captureSettings: () => ({ mode: 'plan' }),
    delivery: { claim() {}, release: id => released.push(id) }, place: (...args) => placed.push(args),
  });
  const sent = send('voice');
  await operations.openConversation('other');
  receipt.resolve({ id: 'message' });
  await sent;
  assert.deepEqual(calls, [{ sessionId: 'spoken', messageId: 'message', prompt: 'voice', settings: { mode: 'plan' } }]);
  assert.deepEqual(placed, []);
  assert.deepEqual(released, ['message']);
  operations.dispose();
});
