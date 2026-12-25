// 会話の本文のファイル（core/conversation-file.mjs）を、記録の層（core/conversations.mjs）を通して確かめる。
// tests/unit/conversation-file.mjs が別のプロセスで走らせる（データ置き場を PLEIAD_DATA で作業用に向ける。core/store.mjs が読み込み時に決める）
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isCompressed, readConversationText } from '../../core/conversation-file.mjs';

const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'ply-conversation-file-host-'));
process.env.PLEIAD_DATA = scratch;
const { conversation, createConversation, deleteConversation, switchBackend, wrapBackend, closeConversations, loadedConversationIds, startConversationCompression, settleConversationWrites } =
  await import('../../core/conversations.mjs');

const file = id => path.join(scratch, 'conversations', `${id}.json`);
const compressed = async id => isCompressed(await fsp.readFile(file(id)));
const texts = rows => rows.map(m => m.text);
const compress = (options = {}) => startConversationCompression({ delayMs: 0, restRatio: 0, ...options });
const passed = key => console.log(`${key} contracts passed`);

let seq = 0;
const threads = new Map(), prompts = [];
const backend = id => ({
  id, capabilities: {}, modes: () => ({ default: {} }),
  async getSession() { return { title: 'T' }; },
  async listSessions() { return []; },
  async getMessages(nativeId) { return structuredClone(threads.get(nativeId) ?? []); },
  async runTurn(args) {
    const nativeId = args.sessionId ?? `${id}-${++seq}`;
    prompts.push(args.prompt);
    args.emit({ type: 'session', sessionId: nativeId });
    threads.set(nativeId, [...(threads.get(nativeId) ?? []), { role: 'user', uuid: `u${++seq}`, text: args.prompt }]);
    return 'ok';
  },
});
const one = backend('one'), two = backend('two');

/** 発言を持つ会話を作り、保存する */
async function seeded(...rows) {
  const id = await createConversation(one, { title: 'T' });
  Object.assign(await conversation(id), { messages: rows.map((text, i) => ({ role: i % 2 ? 'assistant' : 'user', uuid: `${id}-${i}`, text })), base: rows.length, _dirty: true });
  await createConversation(one, {});   // 保存を起こす
  return id;
}
/** 前の版が書いた形（平文）に戻し、開き直す（本文はメモリに載っていない） */
async function asPlain(...ids) {
  const plain = {};
  for (const id of ids) plain[id] = await readConversationText(file(id));
  await closeConversations();
  for (const id of ids) await fsp.writeFile(file(id), plain[id]);
  await fsp.rm(path.join(scratch, 'conversations', '.compressed'), { force: true });
  return plain;
}

async function save() {
  const id = await seeded('最初の発言 😀', '答え');
  const record = await conversation(id);
  Object.assign(record, { presents: [{ kind: 'image', path: 'a.png', at: '2026-01-01T00:00:00Z' }], nativeTail: { id: 'tail' }, _dirty: true });
  await createConversation(one, {});
  assert.equal(await compressed(id), true);
  await closeConversations();
  const again = await conversation(id);
  assert.deepEqual([texts(again.messages), again.presents[0].path, again.nativeTail], [['最初の発言 😀', '答え'], 'a.png', { id: 'tail' }]);
  // 前の版の平文も同じに開き、次の保存で圧縮した形になる
  await asPlain(id);
  const plain = await conversation(id);
  assert.deepEqual(texts(plain.messages), ['最初の発言 😀', '答え']);
  plain.messages = [...plain.messages, { role: 'user', uuid: 'next', text: '続き' }];
  plain._dirty = true;
  await createConversation(one, {});
  assert.equal(await compressed(id), true);
  assert.deepEqual(texts(JSON.parse(await readConversationText(file(id))).messages), ['最初の発言 😀', '答え', '続き']);
  passed('save');
}

async function damaged() {
  const id = await seeded('失ってはいけない');
  await closeConversations();
  const good = await fsp.readFile(file(id));
  const bad = good.subarray(0, good.length - 10);
  await fsp.writeFile(file(id), bad);
  await assert.rejects(conversation(id), { code: 'CONVERSATION_DAMAGED' });
  // 圧縮の印の 1 ビット違い
  const mark = Buffer.from(good); mark[0] ^= 1;
  await fsp.writeFile(file(id), mark);
  await assert.rejects(conversation(id), { code: 'CONVERSATION_DAMAGED' });
  await createConversation(one, {});
  assert.deepEqual(await fsp.readFile(file(id)), mark, '印の壊れたファイルを上書きしない');
  await fsp.writeFile(file(id), bad);
  await assert.rejects(wrapBackend(one).runTurn({ sessionId: id, prompt: 'x', cwd: scratch, signal: new AbortController().signal, emit() {}, askPermission: async () => ({}) }), { code: 'CONVERSATION_DAMAGED' });
  await createConversation(one, {});
  const result = await compress();
  assert.equal(result.failed, 0);
  assert.deepEqual(await fsp.readFile(file(id)), bad, '壊れたファイルに触らない');
  await fsp.writeFile(file(id), good);
  assert.deepEqual(texts((await conversation(id)).messages), ['失ってはいけない'], 'ファイルを戻せば、また開ける');
  await closeConversations();
  passed('damaged');
}

async function background() {
  const ids = [await seeded('a'), await seeded('b'), await seeded('c')];
  const plain = await asPlain(...ids);
  await conversation(ids[1]);
  assert.ok(loadedConversationIds().includes(ids[1]));
  const result = await compress();
  assert.equal(result.failed, 0);
  assert.deepEqual([await compressed(ids[0]), await compressed(ids[1]), await compressed(ids[2])], [true, false, true]);
  for (const id of ids) assert.equal(await readConversationText(file(id)), plain[id]);
  await closeConversations();
  for (const [i, id] of ids.entries()) assert.deepEqual(texts((await conversation(id)).messages), ['abc'[i]]);
  // 終了の処理は、裏の圧縮を待ち続けない
  await asPlain(...ids);
  const waiting = startConversationCompression();   // 既定の 60 秒待ち
  await settleConversationWrites();
  assert.equal(await waiting, null);
  await closeConversations();
  passed('background');
}

async function remove() {
  const id = await seeded('消す会話');
  await asPlain(id);
  await conversation(id);
  await closeConversations();
  // 圧縮した一時ファイルを書いた所で止め、その間に消す
  const original = fsp.writeFile;
  let reached, release;
  const atWrite = new Promise(done => { reached = done; }), go = new Promise(done => { release = done; });
  fsp.writeFile = async (target, ...rest) => {
    const done = await original.call(fsp, target, ...rest);
    if (String(target).startsWith(file(id))) { reached(); await go; }
    return done;
  };
  try {
    const running = compress();
    await atWrite;
    assert.equal(await deleteConversation(id), true);
    release();
    assert.equal((await running).failed, 0);
  } finally { fsp.writeFile = original; }
  assert.deepEqual((await fsp.readdir(path.join(scratch, 'conversations'))).filter(name => name.startsWith(id)), []);
  await closeConversations();
  passed('delete');
}

async function branch() {
  const id = await seeded('分ける前の発言', '分ける前の答え');
  await asPlain(id);
  await compress();
  assert.equal(await compressed(id), true);
  await closeConversations();
  const first = wrapBackend(one), second = wrapBackend(two);
  const child = await first.fork(id, {});
  assert.equal(await compressed(child.sessionId), true);
  assert.deepEqual(texts(JSON.parse(await readConversationText(file(child.sessionId))).messages), ['分ける前の発言', '分ける前の答え']);
  await closeConversations();
  await switchBackend(id, first, second);
  await closeConversations();
  await second.runTurn({ sessionId: id, prompt: '引き継いだ後', cwd: scratch, signal: new AbortController().signal, emit() {}, askPermission: async () => ({}) });
  assert.ok(prompts.at(-1).includes('分ける前の発言') && prompts.at(-1).includes('分ける前の答え'), prompts.at(-1));
  await closeConversations();
  assert.deepEqual(texts((await conversation(id)).messages).slice(0, 2), ['分ける前の発言', '分ける前の答え']);
  passed('branch');
}

const alive = setInterval(() => {}, 1000);   // 裏の圧縮のタイマーはプロセスを留めない
try {
  for (const run of [save, damaged, background, remove, branch]) await run();
} finally {
  clearInterval(alive);
  await closeConversations();
  (await import('../../core/store.mjs')).closeStore();
  await fsp.rm(scratch, { recursive: true, force: true });
}
