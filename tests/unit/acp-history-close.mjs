// Devin/Grok の履歴読み込み: 読み終わった返事は CLI の close を待たず、
// 同じ会話で次に CLI を起こすときだけ前の close を待つ。close の失敗はログへ出る。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDevinBackend } from '../../core/backends/devin.mjs';
import { createGrokBackend } from '../../core/backends/grok.mjs';

export const name = 'acp-history-close';
export const title = 'Devin/Grok: 履歴の返事は CLI の終了を待たず、次の起動は前の終了を待ち、失敗はログへ出る';

const waitFor = async (pred, what) => {
  for (let i = 0; i < 100; i++) {
    if (pred()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error(`fixture: ${what} did not happen`);
};

function closeControl() {
  let value = 0;
  return { holdNextClose: false, failNextClose: false, tick: () => ++value };
}
async function controlledClose(control, client) {
  client.closeStarted = control.tick();
  if (control.holdNextClose) {
    control.holdNextClose = false;
    await new Promise(resolve => { client.releaseClose = () => { client.closeReleased = control.tick(); resolve(); }; });
  }
  if (control.failNextClose) {
    control.failNextClose = false;
    throw new Error('fixture close failed');
  }
}

function devinConfig() {
  const option = (id, currentValue, values) => ({ id, category: id, currentValue, options: values.map(value => ({ value, name: value })) });
  return [
    option('mode', 'ask', ['ask', 'accept-edits', 'smart', 'plan', 'bypass']),
    option('model', 'devin-fixture', ['devin-fixture']),
    option('thought_level', 'low', ['low', 'high']),
  ];
}

function makeDevinFixture() {
  const instances = [], control = closeControl();
  let nextId = 0;
  class FakeDevinAcp {
    constructor(options) {
      this.options = options; this.instances = instances;
      this.created = control.tick(); this.config = devinConfig(); instances.push(this);
    }
    notify() {}
    newId() { return ++nextId; }
    async start() { return { agentInfo: { name: 'devin-fixture', version: 'fixture' } }; }
    async call(method, params) {
      const respond = result => { this.options.onResponse?.({ method, params, result }); return result; };
      if (method === 'session/new') return respond({ sessionId: `devin-fixture-${++nextId}`, configOptions: this.config });
      if (method === 'session/load') {
        this.options.onUpdate?.({ sessionId: params.sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'fixture question' } } });
        this.options.onUpdate?.({ sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fixture history answer' } } });
        return respond({ sessionId: params.sessionId, configOptions: this.config });
      }
      if (method === 'session/set_config_option') {
        this.config = this.config.map(o => o.id === params.configId || o.category === params.configId ? { ...o, currentValue: params.value } : o);
        return respond({ configOptions: this.config });
      }
      if (method === 'session/prompt') {
        const text = params.prompt?.map(part => part.text ?? '').join('') ?? '';
        this.options.onUpdate?.({ sessionId: params.sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } } });
        this.options.onUpdate?.({ sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fixture reply' } } });
        return { stopReason: 'end_turn' };
      }
      return {};
    }
    async close() { await controlledClose(control, this); }
  }
  return { FakeDevinAcp, instances, control };
}

function makeGrokFixture() {
  const instances = [], control = closeControl();
  let nextId = 0;
  class FakeGrokAcp {
    constructor(options) {
      this.options = options;
      this.created = control.tick(); instances.push(this);
    }
    notify() {}
    async start() {
      this.init = { _meta: { modelState: { currentModelId: 'grok-fixture', availableModels: [{ modelId: 'grok-fixture', _meta: { totalContextTokens: 1000 } }] } } };
      return this.init;
    }
    async call(method, params) {
      if (method === 'session/new') return { sessionId: `grok-fixture-${++nextId}` };
      if (method === 'session/load') {
        this.options.onUpdate?.({ sessionId: params.sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'fixture question' } } });
        this.options.onUpdate?.({ sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fixture history answer' } } });
        return { sessionId: params.sessionId, models: { currentModelId: 'grok-fixture', availableModels: [{ modelId: 'grok-fixture' }] }, configOptions: [] };
      }
      if (method === 'session/resume') return { sessionId: params.sessionId, models: { currentModelId: 'grok-fixture', availableModels: [{ modelId: 'grok-fixture' }] }, configOptions: [] };
      if (method === 'session/close') return { _meta: { 'x.ai/closeOutcome': 'closed' } };
      if (method === 'session/prompt') {
        const text = params.prompt?.map(part => part.text ?? '').join('') ?? '';
        this.options.onUpdate?.({ sessionId: params.sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } } });
        this.options.onUpdate?.({ sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fixture reply' } } });
        return { stopReason: 'end_turn' };
      }
      return {};
    }
    async close() { await controlledClose(control, this); }
  }
  return { FakeGrokAcp, instances, control };
}

async function exercise(t, label, backend, instances, control, cwd, errors) {
  const emit = () => {};
  const first = await backend.runTurn({ prompt: 'hello', mode: 'ask', cwd, emit });
  const id = first.sessionId;
  await backend.releaseConversation(id);

  control.holdNextClose = true;
  const beforeRead = instances.length;
  const messages = await backend.getMessages(id);
  assert.equal(instances.length, beforeRead + 1, `${label}: history read starts one CLI`);
  const reader = instances.at(-1);
  await waitFor(() => reader.closeStarted, `${label} close start`);
  t.ok(`${label}: getMessages は止まっている close を待たずに履歴を返す`, messages.some(m => m.role === 'assistant' && m.text.includes('fixture history answer')));

  const beforeTurn = instances.length;
  const nextTurn = backend.runTurn({ sessionId: id, prompt: 'next', mode: 'ask', cwd, emit });
  await new Promise(resolve => setTimeout(resolve, 30));
  t.ok(`${label}: 前の close の間は次のターンの CLI を起こさない`, instances.length === beforeTurn);
  reader.releaseClose();
  await nextTurn;
  const nextClient = instances.at(-1);
  t.ok(`${label}: 前の close が終わってから次の CLI を起こす`, instances.length === beforeTurn + 1 && nextClient.created > reader.closeReleased,
    JSON.stringify({ created: nextClient.created, released: reader.closeReleased, count: instances.length, beforeTurn }));

  await backend.releaseConversation(id);
  control.holdNextClose = true;
  const shuttingMessages = await backend.getMessages(id);
  t.ok(`${label}: 停止の確かめでも履歴は返る`, shuttingMessages.some(m => m.role === 'assistant'));
  const shuttingReader = instances.at(-1);
  await waitFor(() => shuttingReader.closeStarted, `${label} shutdown close start`);
  let shutdownFinished = false;
  const shutdown = backend.shutdown().then(() => { shutdownFinished = true; });
  await new Promise(resolve => setTimeout(resolve, 20));
  t.ok(`${label}: バックエンドの停止は終わりかけの close を待つ`, !shutdownFinished);
  shuttingReader.releaseClose();
  await shutdown;
  t.ok(`${label}: close が終わるとバックエンドの停止も終わる`, shutdownFinished);

  await backend.releaseConversation(id);
  control.failNextClose = true;
  const beforeErrors = errors.length;
  const again = await backend.getMessages(id);
  t.ok(`${label}: close に失敗しても返った履歴は壊れない`, again.some(m => m.role === 'assistant' && m.text.includes('fixture history answer')));
  await waitFor(() => errors.slice(beforeErrors).some(line => line.includes('履歴を読んだ CLI の終了に失敗') && line.includes('fixture close failed')), `${label} close failure log`);
  t.ok(`${label}: close の失敗をログへ出す`, true);
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-acp-history-close-'));
  const cwd = path.join(root, 'project'); fs.mkdirSync(cwd, { recursive: true });
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => { errors.push(args.map(String).join(' ')); };
  try {
    const devin = makeDevinFixture();
    await exercise(t, 'devin', createDevinBackend({ Acp: devin.FakeDevinAcp, command: () => ['devin-fixture'], dataDir: path.join(root, 'devin-data') }), devin.instances, devin.control, cwd, errors);
    const grok = makeGrokFixture();
    await exercise(t, 'grok', createGrokBackend({ Acp: grok.FakeGrokAcp, command: () => ['grok-fixture'], dataDir: path.join(root, 'grok-data') }), grok.instances, grok.control, cwd, errors);
  } finally {
    console.error = originalError;
    fs.rmSync(root, { recursive: true, force: true });
  }
}
