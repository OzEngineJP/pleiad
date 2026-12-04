// 会話を開いたときのサーバーの [loadSession] の行（core/load-timing.mjs）に、
// 会話の id・バックエンド・読み方（tail / full / cache / cli / saved）・渡した件数が載る約束。
// 偽のバックエンドを記録の層（wrapBackend）に重ね、サーバーと同じ口（history.loadTranscript に timing.add を渡す）で読んで、出た 1 行を調べる。
// tests/unit/load-read-signal.mjs が別のプロセスで走らせる（データ置き場を AGENT_HOST_DATA で作業用に向ける。core/store.mjs が読み込み時に決める）
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-load-read-signal-'));
process.env.AGENT_HOST_DATA = scratch;
const { createConversation, conversation, wrapBackend } = await import('../../core/conversations.mjs');
const history = await import('../../core/history.mjs');
const { createLoadTiming } = await import('../../core/load-timing.mjs');
const { createDevinBackend } = await import('../../core/backends/devin.mjs');
const { createGrokBackend } = await import('../../core/backends/grok.mjs');

const START = Date.parse('2026-11-01T00:00:00.000Z');
const SECRET = 'SECRET-PROMPT-TEXT';

/** サーバーの loadSession と同じ口で読み、出た [loadSession] の行を返す（しきい値は 0 にして必ず出す） */
async function loadLine(id, backend) {
  const lines = [];
  const timing = createLoadTiming({ sid: id, threshold: 0, log: line => lines.push(line) });
  timing.note({ backend: backend.id });
  const { messages } = await timing.run('transcript', () => history.loadTranscript(id, backend, { timing: timing.add }));
  timing.note({ served: messages.length, total: messages.length });
  timing.finish('open');
  assert.equal(lines.length, 1, '行が 1 本');
  assert.ok(lines[0].startsWith('  [loadSession] '), lines[0]);
  console.log(lines[0].trim());
  return { text: lines[0], row: JSON.parse(lines[0].slice(lines[0].indexOf('{'))) };
}

/** Codex の作り物（末尾だけを読む）。ターンごとに人の発言と返答の 2 行 */
function makeCodex() {
  const threads = new Map();
  let seq = 0, turnSeq = 0;
  const rowsOf = (nativeId) => threads.get(nativeId).flatMap(turn => turn.rows.map(row => ({ row, turn: turn.id })));
  return {
    id: 'codex',
    capabilities: {},
    async getSession(nativeId) { return threads.has(nativeId) ? { sessionId: nativeId, title: null } : null; },
    async getMessages(nativeId) { return structuredClone(rowsOf(nativeId).map(x => x.row)); },
    async getCompactions() { return []; },
    async readTail(nativeId, { anchors = [] } = {}) {
      const all = rowsOf(nativeId), rows = all.map(x => x.row);
      let at = -1;
      for (let i = rows.length - 1; anchors.length && i >= 0; i--) if (rows[i].role === 'assistant' && anchors.includes(rows[i].uuid)) { at = i; break; }
      const replies = (from) => all.flatMap((x, i) => i >= from && x.row.role === 'assistant' ? [[x.row.uuid, x.turn]] : []);
      if (at < 0) return { messages: structuredClone(rows), compactions: [], from: null, replies: replies(0) };
      return { messages: structuredClone(rows.slice(at + 1)), compactions: [],
        from: { id: rows[at].uuid, text: rows[at].text, at: rows[at].at, turn: all[at].turn }, replies: replies(at) };
    },
    async runTurn(args) {
      let nativeId = args.sessionId;
      if (!nativeId) { nativeId = `thr${++seq}`; threads.set(nativeId, []); }
      args.emit({ type: 'session', sessionId: nativeId });
      const n = ++turnSeq, at = new Date(START + n * 60_000).toISOString();
      threads.get(nativeId).push({ id: `turn${n}`, rows: [
        { role: 'user', uuid: `u${n}`, text: String(args.prompt), at },
        { role: 'assistant', uuid: `r${n}`, text: `done ${n}`, at },
      ] });
      return { done: true };
    },
  };
}

const turnArgs = (id, prompt) => ({ sessionId: id, prompt, cwd: scratch, mode: 'ask', signal: new AbortController().signal,
  emit: () => {}, askPermission: async () => ({ allow: true }) });

/** Devin / Grok の偽の CLI。session/load で 2 行の更新を流す */
function fakeAcp(kind) {
  let nextId = 0;
  return class FakeAcp {
    constructor(options) { this.options = options; this.config = kind === 'devin' ? [
      { id: 'mode', category: 'mode', currentValue: 'ask', options: ['ask', 'accept-edits', 'smart', 'plan', 'bypass'].map(value => ({ value, name: value })) },
      { id: 'model', category: 'model', currentValue: 'fx', options: [{ value: 'fx', name: 'fx' }] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'low', options: ['low', 'high'].map(value => ({ value, name: value })) },
    ] : []; }
    notify() {}
    newId() { return ++nextId; }
    async start() {
      return kind === 'devin' ? { agentInfo: { name: 'devin-fixture', version: 'fixture' } }
        : { _meta: { modelState: { currentModelId: 'fx', availableModels: [{ modelId: 'fx', _meta: { totalContextTokens: 1000 } }] } } };
    }
    async call(method, params) {
      const models = { currentModelId: 'fx', availableModels: [{ modelId: 'fx' }] };
      const respond = result => { this.options.onResponse?.({ method, params, result }); return result; };
      const chunks = (user, assistant) => {
        this.options.onUpdate?.({ sessionId: params.sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: user } } });
        this.options.onUpdate?.({ sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: assistant } } });
      };
      if (method === 'session/new') return respond({ sessionId: `${kind}-fx-${++nextId}`, configOptions: this.config, ...(kind === 'grok' ? { models } : {}) });
      if (method === 'session/load') { chunks('loaded question', 'loaded answer'); return respond({ sessionId: params.sessionId, configOptions: this.config, ...(kind === 'grok' ? { models } : {}) }); }
      if (method === 'session/set_config_option') return respond({ configOptions: this.config });
      if (method === 'session/prompt') { chunks(params.prompt?.map(part => part.text ?? '').join('') ?? '', 'turn reply'); return { stopReason: 'end_turn' }; }
      return {};
    }
    async close() {}
  };
}

async function codexContracts() {
  const native = makeCodex();
  const wrapped = wrapBackend(native);
  const id = await createConversation(native, {});
  await wrapped.runTurn(turnArgs(id, SECRET));
  await wrapped.runTurn(turnArgs(id, 'second'));

  const tail = await loadLine(id, wrapped);
  assert.equal(tail.row.read, 'tail', tail.text);
  assert.equal(tail.row.sid, id);
  assert.equal(tail.row.backend, 'codex');
  assert.deepEqual(tail.row.n, { served: 4, total: 4 }, tail.text);
  assert.ok('read.tail' in tail.row && !('read.full' in tail.row), tail.text);

  // 起点の印が無い（記録から消えた）と、readTail でも全部に戻る
  (await conversation(id)).nativeTail = null;
  const full = await loadLine(id, wrapped);
  assert.equal(full.row.read, 'full', full.text);
  assert.ok('read.full' in full.row && !('read.tail' in full.row), full.text);

  // readTail の無いバックエンドは全部読み
  const plain = makeCodex(); delete plain.readTail;
  const plainWrapped = wrapBackend(plain);
  const plainId = await createConversation(plain, {});
  await plainWrapped.runTurn(turnArgs(plainId, 'one'));
  const whole = await loadLine(plainId, plainWrapped);
  assert.equal(whole.row.read, 'full', whole.text);

  // まだネイティブの会話が無い（最初の発言の前）なら、保存分だけ
  const unsent = await createConversation(native, {});
  const saved = await loadLine(unsent, wrapped);
  assert.equal(saved.row.read, 'saved', saved.text);

  for (const line of [tail.text, full.text, whole.text, saved.text]) {
    assert.ok(!line.includes(SECRET) && !line.includes('done ') && !line.includes(scratch), `中身が行に出た: ${line}`);
  }
  console.log('codex contracts passed');
}

async function acpContracts(kind) {
  const create = kind === 'devin' ? createDevinBackend : createGrokBackend;
  const native = create({ Acp: fakeAcp(kind), command: () => [`${kind}-fixture`], dataDir: path.join(scratch, `${kind}-data`) });
  const wrapped = wrapBackend(native);
  const id = await createConversation(native, {});
  await wrapped.runTurn(turnArgs(id, SECRET));

  // ターンを走らせた後は、メモリの写しから返す（CLI を起こさない）
  const cache = await loadLine(id, wrapped);
  assert.equal(cache.row.read, 'cache', cache.text);
  assert.equal(cache.row.sid, id);
  assert.equal(cache.row.backend, kind);
  assert.ok(cache.row.n.served >= 2 && cache.row.n.served === cache.row.n.total, cache.text);
  assert.ok(!('read.cli' in cache.row), cache.text);

  // 写しが無い（再起動後・押し出された後）と、CLI を起こして session/load
  await native.releaseConversation((await conversation(id)).nativeId);
  const cli = await loadLine(id, wrapped);
  assert.equal(cli.row.read, 'cli', cli.text);
  assert.equal(cli.row.backend, kind);
  assert.ok('read.cli' in cli.row && 'read.full' in cli.row, cli.text);
  assert.ok(cli.row.n.served >= 2, cli.text);

  // 読んだ後は写しに入るので、次は cache
  const again = await loadLine(id, wrapped);
  assert.equal(again.row.read, 'cache', again.text);

  for (const line of [cache.text, cli.text, again.text]) {
    assert.ok(!line.includes(SECRET) && !line.includes('loaded') && !line.includes(scratch), `中身が行に出た: ${line}`);
  }
  await native.shutdown?.();
  console.log(`${kind} contracts passed`);
}

try {
  await codexContracts();
  await acpContracts('devin');
  await acpContracts('grok');
} finally {
  await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
}
