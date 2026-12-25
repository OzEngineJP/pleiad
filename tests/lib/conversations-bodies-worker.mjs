// 本文を外す仕組みを、記録の層（core/conversations.mjs）を通して確かめる。tests/unit/conversations-bodies.mjs が別のプロセスで走らせる
// （データ置き場を PLEIAD_DATA で作業用に向ける。core/store.mjs が読み込み時に決める）。
// 上限を 0 にすると、直近に使った 1 件のほかは全部外れる
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readConversationIndex } from './data-store.mjs';
import { readConversationText } from '../../core/conversation-file.mjs';

const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'ply-bodies-contract-'));
process.env.PLEIAD_DATA = scratch;
const { createConversation, conversation, conversationMeta, wrapBackend, closeConversations, setConversationBodyLimit, loadedConversationIds } =
  await import('../../core/conversations.mjs');

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(done => setImmediate(done)); };
const gate = () => { let open; const wait = new Promise(done => { open = done; }); return { open, wait }; };
const file = id => path.join(scratch, 'conversations', `${id}.json`);
const onDisk = async id => JSON.parse(await readConversationText(file(id))).messages;
const texts = rows => rows.map(m => m.text);
const loaded = id => loadedConversationIds().includes(id);

const threads = new Map();
let seq = 0, held = null;
const native = {
  id: 'fake',
  capabilities: { rewind: 'thread' },
  async getSession(nativeId) { return { sessionId: nativeId, title: null }; },
  async listSessions() { return []; },
  async getMessages(nativeId) { return structuredClone(threads.get(nativeId) ?? []); },
  async runTurn(args) {
    const nativeId = args.sessionId ?? `thread${++seq}`;
    if (!threads.has(nativeId)) threads.set(nativeId, []);
    args.emit({ type: 'session', sessionId: nativeId });
    const n = ++seq, at = new Date(Date.parse('2026-11-01T00:00:00Z') + n * 1000).toISOString();
    threads.get(nativeId).push({ role: 'user', uuid: `u${n}`, text: String(args.prompt), at });
    if (held) await held(nativeId);
    threads.get(nativeId).push({ role: 'assistant', uuid: `r${n}`, text: `done: ${args.prompt}`, at });
    return { done: true };
  },
  async rewind(nativeId, { beforeMessageId }) {
    const rows = threads.get(nativeId);
    rows.length = rows.findIndex(m => m.uuid === beforeMessageId);
    return { sessionId: nativeId };
  },
};
const wrapped = wrapBackend(native);
const turn = (id, prompt) => wrapped.runTurn({ sessionId: id, prompt, cwd: scratch, signal: new AbortController().signal,
  emit: () => {}, askPermission: async () => ({ allow: true }) });
const create = () => createConversation(native, {});
/** other を読んで直近にし、ほかを外させる */
const push = async other => { await conversation(other); await settle(); };
/** 外れるまで待つ（書いていない変更があるときは、外す前の保存が先に走る） */
const evicted = async id => {
  for (let i = 0; loaded(id) && i < 500; i++) await new Promise(done => setTimeout(done, 10));
  assert.equal(loaded(id), false, 'まだ外れていない');
};
const passed = key => console.log(`${key} contracts passed`);

const other = await create();
await turn(other, 'other');

async function reload() {
  const id = await create();
  await turn(id, 'one');
  const first = (await conversation(id)).messages;
  await settle();
  assert.equal((await conversation(id)).messages, first, '上限の内なら同じ配列のまま');
  setConversationBodyLimit(0);
  await push(other);
  assert.equal(loaded(id), false);
  assert.equal((await conversationMeta(id)).messages, undefined);
  assert.deepEqual(texts(await wrapped.getMessages(id)), ['one', 'done: one']);
  await push(other);
  setConversationBodyLimit(1e9);
  await wrapped.getMessages(id, { retain: false });
  await settle();
  assert.equal(loaded(id), false, 'retain: false の読みは残さない');
  await wrapped.getMessages(id);
  await settle();
  assert.equal(loaded(id), true);
  setConversationBodyLimit(0);
  passed('reload');
}

async function bodyLessSave() {
  const id = await create();
  await turn(id, 'keep me');
  await push(other);
  const row = await conversationMeta(id);
  assert.equal(row.messages, undefined);
  row.info = { ...row.info, title: 'renamed' };
  row._dirty = true;
  await create();   // 保存を起こす
  assert.deepEqual(texts(await onDisk(id)), ['keep me', 'done: keep me']);
  assert.equal(readConversationIndex(scratch)[id].info.title, 'renamed');
  passed('body-less save');
}

async function runningTurn() {
  const id = await create();
  await turn(id, 'before');
  const reached = gate(), release = gate();
  held = async () => { reached.open(); await release.wait; };
  const running = turn(id, 'during');
  await reached.wait;
  held = null;
  await push(other);
  assert.equal(loaded(id), true, 'ターンの間は外さない');
  const mid = await wrapped.getMessages(id);
  assert.deepEqual(texts(mid), ['before', 'done: before', 'during']);
  await push(other);
  assert.equal(loaded(id), true, '途中の読みが終わっても、ターンの間は外さない');
  release.open();
  await running;
  await push(other);
  assert.equal(loaded(id), false, 'ターンが終われば外す');
  assert.deepEqual(texts(await onDisk(id)), ['before', 'done: before', 'during', 'done: during']);
  passed('running turn');
}

/** 次に id の一時ファイルを書くところで止める */
function holdWrite(id) {
  const reached = gate(), release = gate();
  const original = fsp.writeFile;
  fsp.writeFile = async (target, ...rest) => {
    if (String(target).startsWith(file(id))) {
      fsp.writeFile = original;
      reached.open();
      await release.wait;
    }
    return original.call(fsp, target, ...rest);
  };
  return { reached: reached.wait, release: release.open };
}

async function saveInProgress() {
  const id = await create();
  await turn(id, 'saved');
  const record = await conversation(id);
  record.messages = [...record.messages, { role: 'user', uuid: 'first', text: 'first change' }];
  record._dirty = true;
  const writing = holdWrite(id);
  const saving = create();
  await writing.reached;
  await push(other);
  assert.equal(loaded(id), true, '保存の途中は外さない');
  record.messages = [...record.messages, { role: 'user', uuid: 'second', text: 'second change' }];
  record._dirty = true;
  writing.release();
  await saving;
  await push(other);
  await evicted(id);   // 残った変更は、外す前の保存が書く
  assert.deepEqual(texts(await onDisk(id)).slice(-2), ['first change', 'second change']);
  assert.deepEqual(texts((await conversation(id)).messages).slice(-2), ['first change', 'second change']);
  passed('save in progress');
}

async function saveFailure() {
  const id = await create();
  await turn(id, 'safe');
  const record = await conversation(id);
  record.messages = [...record.messages, { role: 'user', uuid: 'unsaved', text: 'unsaved change' }];
  record._dirty = true;
  // 置き換え先をフォルダーにして、書けなくする
  await fsp.rm(file(id));
  await fsp.mkdir(file(id));
  const errors = console.error;
  console.error = () => {};
  try {
    await assert.rejects(create());
    await push(other);
    await new Promise(done => setTimeout(done, 3000));   // Windows の rename のやり直し（合計約 1.1 秒）が終わるのを待つ
  } finally { console.error = errors; }
  assert.equal(loaded(id), true, '書けていない本文は持ち続ける');
  assert.equal(record.messages.at(-1).text, 'unsaved change');
  await fsp.rmdir(file(id));
  await create();
  await push(other);
  assert.equal(loaded(id), false);
  assert.deepEqual(texts(await onDisk(id)), ['safe', 'done: safe', 'unsaved change']);
  passed('save failure');
}

async function concurrentReload() {
  const id = await create();
  await turn(id, 'shared');
  await push(other);
  assert.equal(loaded(id), false);
  const [a, b] = await Promise.all([conversation(id), conversation(id)]);
  assert.equal(a.messages, b.messages);
  passed('concurrent reload');
}

async function metaOnly() {
  const id = await create();
  await turn(id, 'meta');
  await push(other);
  const row = await conversationMeta(id);
  await wrapped.getSession(id);
  await wrapped.listSessions({});
  await settle();
  assert.equal(row.messages, undefined);
  assert.equal(loaded(id), false);
  passed('meta only');
}

async function forkAndRewind() {
  const id = await create();
  await turn(id, 'alpha');
  await turn(id, 'beta');
  await push(other);
  const forked = await wrapped.fork(id, {});
  await push(other);
  assert.deepEqual(texts(await wrapped.getMessages(forked.sessionId)), ['alpha', 'done: alpha', 'beta', 'done: beta']);
  await push(other);
  const beta = (await wrapped.getMessages(id)).find(m => m.text === 'beta').uuid;
  await push(other);
  await wrapped.rewind(id, { beforeMessageId: beta });
  await push(other);
  assert.deepEqual(texts(await onDisk(id)), ['alpha', 'done: alpha']);
  assert.deepEqual(texts(await wrapped.getMessages(id)), ['alpha', 'done: alpha']);
  await push(other);
  await turn(id, 'gamma');
  assert.deepEqual(texts(await wrapped.getMessages(id)), ['alpha', 'done: alpha', 'gamma', 'done: gamma']);
  passed('fork and rewind');
}

try {
  for (const run of [reload, bodyLessSave, runningTurn, saveInProgress, saveFailure, concurrentReload, metaOnly, forkAndRewind]) {
    await run();
  }
} finally {
  // データ置き場を消す前に DB の接続を離す（Windows は開いたままのファイルを消せない）
  await closeConversations();
  (await import('../../core/store.mjs')).closeStore();
  await fsp.rm(scratch, { recursive: true, force: true });
}
