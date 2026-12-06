import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';

// grok の身代わり。`grok agent [オプション] stdio`（ACP over stdio）だけを真似る（LLM は呼ばない）。
const argv = process.argv.slice(2);
const version = argv.find(v => ['version', '--version'].includes(v));
if (version) { console.log('grok 1.0.62 (fixture)'); process.exit(0); }
// ログイン状態は PLEIAD_GROK_HOME の auth.json（無ければログイン済みとして扱う。本物の ~/.grok には触れない）
const grokHome = process.env.PLEIAD_GROK_HOME || process.env.GROK_HOME || '';
const authFile = grokHome ? path.join(grokHome, 'auth.json') : '';
const loggedIn = () => !authFile || fs.existsSync(authFile);
if (argv[0] === 'login') {
  if (authFile) { fs.mkdirSync(grokHome, { recursive: true }); fs.writeFileSync(authFile, '{"fixture":{"api_key":"fake"}}'); }
  process.exit(0);
}
if (argv[0] === 'logout') {
  try { if (authFile) fs.rmSync(authFile, { force: true }); } catch {}
  process.exit(0);
}
if (argv[0] === 'models') {
  // 実機（1.0.62）は認証が無くても終了コード 0 で終え、標準出力に未認証と出す
  if (!loggedIn()) { console.log('You are not authenticated.\n'); }
  console.log('Default model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5');
  process.exit(0);
}
if (argv[0] !== 'agent' || !argv.includes('stdio')) process.exit(2);

const flag = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const spawnModel = flag('--model') ?? 'grok-4.6';
const spawnEffort = flag('--reasoning-effort') ?? 'high';
const nativeShellOff = (() => {
  const profile = flag('--agent-profile');
  if (!profile) return false;
  try { return fs.readFileSync(profile, 'utf8').includes('run_terminal_cmd'); } catch { return false; }
})();
const compatEndpoint = (() => {
  try {
    const config = fs.readFileSync(path.join(process.env.GROK_HOME ?? '', 'config.toml'), 'utf8');
    return config.includes('[endpoints]') && config.includes('[model.') && config.includes('models_base_url =');
  } catch { return false; }
})();

const EFFORTS = [
  { id: 'xhigh', value: 'xhigh', label: 'Extra High Effort', default: false },
  { id: 'high', value: 'high', label: 'High Effort', default: true },
  { id: 'medium', value: 'medium', label: 'Medium Effort', default: false },
  { id: 'low', value: 'low', label: 'Low Effort', default: false },
];
const MODELS = [
  { modelId: 'grok-4.6', name: 'Grok 4.6', description: "SpaceXAI's latest frontier model" },
  { modelId: 'grok-4.5', name: 'Grok 4.5', description: 'fixture model' },
];
const modelState = (current) => ({
  currentModelId: current,
  availableModels: MODELS.map(m => ({ ...m, _meta: { totalContextTokens: 500000, supportsReasoningEffort: true, reasoningEffort: m.modelId === current ? spawnEffort : 'high', reasoningEfforts: EFFORTS } })),
});
const MODE_IDS = ['default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions', 'plan'];
const modesFor = current => ({ currentModeId: current, availableModes: MODE_IDS.map(id => ({ id, name: id, description: `fixture mode ${id}` })) });
const configOptions = session => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: session.model, options: MODELS.map(m => ({ value: m.modelId, name: m.name })) },
  { id: 'reasoning_effort', name: 'Reasoning Effort', category: 'thought_level', type: 'select', currentValue: session.effort, options: EFFORTS.map(e => ({ value: e.value, name: e.label })) },
];
// Grok のターンの終わりは `_x.ai/session_notification` で届く（内側は同じ sessionUpdate の形）
const notify = (sessionId, value) => write({ method: '_x.ai/session_notification', params: { sessionId, update: value } });

const stateDir = process.env.FAKE_GROK_STATE_DIR || (process.env.GROK_HOME ? path.join(process.env.GROK_HOME, 'sessions') : '');
if (stateDir) fs.mkdirSync(stateDir, { recursive: true });
const sessions = new Map(), running = new Map(), pending = new Map();
const contextServers = new Map();
function rememberContext(sessionId, params) {
  contextServers.set(sessionId, params.mcpServers?.find(server => server.name === 'pleiad_context'));
}

async function callContext(sessionId, method, params) {
  const server = contextServers.get(sessionId);
  if (!server) return null;
  const headers = Object.fromEntries(server.headers.map(({ name, value }) => [name, value]));
  const response = await fetch(server.url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const { result, error } = await response.json();
  if (error) throw new Error(error.message);
  return result;
}
let seq = 0;
const file = id => path.join(stateDir, `${id}.json`);
// ターンの始めに届いた配達物（mcpServers・環境変数・プラグインの hooks）。配達物の試験が読む（devin の身代わりと同じ形）
const seen = (p = {}) => ({
  mcpServers: (p.mcpServers ?? []).map(s => s?.name).filter(Boolean),
  seenEnv: Object.keys(process.env).filter(k => /^(AGENT_BROWSER_|PLEIAD_|DELIVERY_|GROK_.*HOOKS_|GROK_HOME$|GROK_MODELS_BASE_URL$|GROK_MODELS_LIST_URL$|XAI_API_KEY$)/.test(k)),
  pluginDirs: (p._meta?.pluginDirs ?? []).filter(d => typeof d === 'string'),
  nativeShellOff, compatEndpoint,
});
const pluginFiles = dirs => dirs.map(dir => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'hooks', 'hooks.json'), 'utf8')); } catch { return null; } });
// 書きかけのファイルを読ませない。止められても、別のプロセスが読んでも、前か後の完全な版だけが見える
const persist = session => {
  sessions.set(session.sessionId, session);
  if (!stateDir) return;
  const target = file(session.sessionId), temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(session)); fs.renameSync(temp, target);
};
const load = id => {
  if (sessions.has(id)) return sessions.get(id);
  if (!/^grok-fixture-[\w-]+$/.test(id ?? '')) throw new Error('Unknown session');
  const session = stateDir ? JSON.parse(fs.readFileSync(file(id), 'utf8')) : null;
  if (!session) throw new Error('Unknown session');
  sessions.set(id, session); return session;
};
const write = frame => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
const update = (sessionId, value) => write({ method: 'session/update', params: { sessionId, update: value } });
const ask = (method, params) => new Promise((resolve, reject) => { const id = `fixture-request-${++seq}`; pending.set(id, { resolve, reject, sessionId: params.sessionId }); write({ id, method, params }); });
function replay(session) {
  for (const message of session.messages) {
    if (message.role === 'user') update(session.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: message.text } });
    else {
      if (message.thinking) update(session.sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: message.thinking } });
      for (const tool of message.toolCalls ?? []) {
        update(session.sessionId, { sessionUpdate: 'tool_call', toolCallId: tool.id, title: tool.name, rawInput: tool.input, status: 'running' });
        update(session.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: tool.id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: tool.result } }] });
      }
      update(session.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message.text } });
    }
  }
}
function cancel(id) {
  const token = running.get(id);
  if (token && !token.stubborn) { token.cancelled = true; token.wake?.(); }
  const session = sessions.get(id);
  for (const queued of session?.queue ?? []) write({ id: queued.id, result: { stopReason: 'cancelled' } });
  if (session) session.queue = [];
  for (const [key, waiter] of pending) if (waiter.sessionId === id) { pending.delete(key); waiter.resolve({ outcome: { outcome: 'cancelled' } }); }
}

readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', async line => {
  let request; try { request = JSON.parse(line); } catch { return; }
  if (!request.method) {
    const waiter = pending.get(request.id); if (!waiter) return;
    pending.delete(request.id); request.error ? waiter.reject(new Error(request.error.message)) : waiter.resolve(request.result); return;
  }
  if (request.method === 'session/cancel') { cancel(request.params?.sessionId); if (request.id !== undefined) write({ id: request.id, result: {} }); return; }
  if (request.id === undefined) return;
  try {
    let result;
    const p = request.params ?? {};
    switch (request.method) {
      case 'initialize': result = {
        protocolVersion: 1,
        agentInfo: { name: 'fake-grok', version: '1.0.62' },
        agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: true }, mcpCapabilities: { http: true, sse: true }, sessionCapabilities: { list: {}, resume: {}, close: {} } },
        authMethods: [{ id: 'grok.com', name: 'Grok', description: 'Sign in with Grok' }],
        _meta: { modelState: modelState(spawnModel) },
      }; break;
      case '_x.ai/billing': result = {
        subscription_tier: 'SuperGrok',
        config: { creditUsagePercent: 23.5, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: '2033-05-18T03:33:20Z' } },
      }; break;
      case 'session/new': {
        if (process.env.FAKE_GROK_AUTH === '0') throw Object.assign(new Error('Authentication required'), { code: -32002 });
        const session = { sessionId: `grok-fixture-${crypto.randomUUID()}`, cwd: p.cwd, messages: [], mode: 'default', model: spawnModel, effort: spawnEffort,
          delivery: seen(p) };
        persist(session);
        rememberContext(session.sessionId, p);
        // 実機は modes を返さず、models と configOptions（model・reasoning_effort）を返す
        result = { sessionId: session.sessionId, models: { currentModelId: session.model, availableModels: MODELS }, configOptions: configOptions(session) }; break;
      }
      case 'session/load': {
        const session = load(p.sessionId);
        if (p.cwd && session.cwd !== p.cwd) throw new Error('cwd mismatch');
        session.delivery = seen(p); persist(session);
        rememberContext(session.sessionId, p);
        replay(session);
        result = { sessionId: session.sessionId, models: { currentModelId: session.model, availableModels: MODELS }, configOptions: configOptions(session) }; break;
      }
    case 'session/resume': {
        const session = load(p.sessionId);
        if (p.cwd && session.cwd !== p.cwd) throw new Error('cwd mismatch');
        session.delivery = seen(p); persist(session);
        rememberContext(session.sessionId, p);
      result = { sessionId: session.sessionId, models: { currentModelId: session.model, availableModels: MODELS }, configOptions: configOptions(session) }; break;
    }
      case '_x.ai/session/fork': {
        const source = load(p.sourceSessionId);
        if (source.cwd !== p.sourceCwd || typeof p.newCwd !== 'string') throw new Error('fork cwd mismatch');
        const child = { ...structuredClone(source), sessionId: `grok-fixture-${crypto.randomUUID()}`, cwd: p.newCwd };
        persist(child);
        result = { newSessionId: child.sessionId }; break;
      }
      case '_x.ai/session/rename': {
        const session = load(p.sessionId);
        if (typeof p.title !== 'string') throw new Error('title is required');
        session.title = p.title; persist(session); result = {}; break;
      }
      case 'session/fork': {
        const source = load(p.sessionId);
        if (p.cwd && source.cwd !== p.cwd) throw new Error('cwd mismatch');
        const child = { ...structuredClone(source), sessionId: `grok-fixture-${crypto.randomUUID()}` };
        persist(child);
        result = { sessionId: child.sessionId, models: { currentModelId: child.model, availableModels: MODELS }, configOptions: configOptions(child) }; break;
      }
      case 'session/rename': {
        const session = load(p.sessionId);
        if (typeof p.title !== 'string') throw new Error('title is required');
        session.title = p.title; persist(session); result = {}; break;
      }
      case 'session/list': {
        if (stateDir) for (const name of fs.readdirSync(stateDir).filter(name => /^grok-fixture-.*\.json$/.test(name))) { const s = JSON.parse(fs.readFileSync(path.join(stateDir, name), 'utf8')); sessions.set(s.sessionId, s); }
        result = { sessions: [...sessions.values()].filter(s => !p.cwd || s.cwd === p.cwd).map(s => ({ sessionId: s.sessionId, cwd: s.cwd, title: s.title ?? null })) }; break;
      }
      case 'session/close': {
        load(p.sessionId);
        result = { _meta: { 'x.ai/closeOutcome': 'closed' } }; break;
      }
      case 'session/set_mode': {
        const session = load(p.sessionId);
        if (!MODE_IDS.includes(p.modeId)) throw new Error('Unsupported mode');
        session.mode = p.modeId; persist(session);
        notify(session.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: p.modeId });
        result = {}; break;
      }
      case 'session/prompt': {
        const session = load(p.sessionId), text = (p.prompt ?? []).map(v => v.text ?? '').join('');
        // 走っている回への prompt は内蔵の待ち行列に積む（実機の振る舞い。今の回が終わってから続けて回す）
        if (running.has(session.sessionId)) { (session.queue ??= []).push({ id: request.id, text }); return; }
        const token = { cancelled: false, stubborn: text.includes('[stubborn]') }; running.set(session.sessionId, token);
        session.messages.push({ role: 'user', text }); persist(session);
        update(session.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } });
        if (text.includes('[kill]')) process.exit(17);
        // [fail]: このターンの session/prompt を JSON-RPC のエラーで終える（下の catch が応答を書く。共通の契約のエラーの試験）
        if (text.includes('[fail]')) { running.delete(session.sessionId); throw new Error('fake grok failure'); }
        if (text.includes('[slow]') || token.stubborn) await new Promise(resolve => { const timer = setTimeout(resolve, token.stubborn ? 60000 : Number(process.env.FAKE_GROK_SLOW_MS || 5000)); token.wake = () => { clearTimeout(timer); resolve(); }; });
        if (token.cancelled) { running.delete(session.sessionId); result = { stopReason: 'cancelled' }; break; }
        if (text.includes('[frame-malformed]')) { process.stdout.write('{not-json}\n'); break; }
        const tools = [];
        if (text.includes('[permission]') || text.includes('[tool]')) {
          const tool = { id: crypto.randomUUID(), name: 'Fixture permission', input: { command: 'echo fixture' }, result: 'fixture tool result' };
          update(session.sessionId, { sessionUpdate: 'tool_call', toolCallId: tool.id, title: tool.name, kind: 'execute', rawInput: tool.input, status: 'running' });
          if (text.includes('[permission]')) {
            await ask('session/request_permission', { sessionId: session.sessionId, toolCall: { toolCallId: tool.id, title: tool.name, rawInput: tool.input }, options: [{ optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'reject_once', kind: 'reject_once', name: 'Reject once' }] });
          }
          update(session.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: tool.id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: tool.result } }] });
          tools.push(tool);
        }
        update(session.sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'fixture thought' } });
        const delivery = session.delivery ?? {};
        let reply = text.includes('[env]')
          ? JSON.stringify({ ...delivery, hooks: pluginFiles(delivery.pluginDirs ?? []), prompt: text })
          : `fixture: ${text}`;
        if (text.includes('[context-tools]')) reply = JSON.stringify((await callContext(session.sessionId, 'tools/list'))?.tools ?? []);
        const contextMatch = /(?:^|\n)context:(\{[^\n]*\})\s*$/.exec(text);
        if (contextMatch) reply = JSON.stringify((await callContext(session.sessionId, 'tools/call', JSON.parse(contextMatch[1])))?.content?.[0]?.text ?? null);
        const middle = Math.ceil(reply.length / 2);
        update(session.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply.slice(0, middle) } });
        update(session.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply.slice(middle) } });
        session.messages.push({ role: 'assistant', text: reply, thinking: 'fixture thought', toolCalls: tools });
        // 圧縮で履歴を書き換える（最初の 1 往復を落とす）。次の session/load の再生は、位置がずれて返る。
        // 保存は応答を書く前に終える。親は応答を受けるとプロセスを止めるので、後に回すと書きかけで残る
        if (text.includes('[compact-rewrite]')) session.messages.splice(0, 2);
        persist(session); running.delete(session.sessionId);
        notify(session.sessionId, { sessionUpdate: 'turn_completed', stop_reason: token.cancelled ? 'cancelled' : 'end_turn', usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } });
        result = { stopReason: token.cancelled ? 'cancelled' : 'end_turn' };
        write({ id: request.id, result });
        // 待ち行列に積まれた途中送信を、並んだ順に続けて回す
        while (session.queue?.length) {
          const queued = session.queue.shift();
          // [drop-steer]: 受理したが読んだか分からないまま cancelled で決着する（既読不明の試験用）
          if (queued.text.includes('[drop-steer]')) { write({ id: queued.id, result: { stopReason: 'cancelled' } }); continue; }
          const qtoken = { cancelled: false }; running.set(session.sessionId, qtoken);
          session.messages.push({ role: 'user', text: queued.text }); persist(session);
          update(session.sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'fixture thought' } });
          const qreply = `fixture: ${queued.text}`, qmiddle = Math.ceil(qreply.length / 2);
          update(session.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: qreply.slice(0, qmiddle) } });
          update(session.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: qreply.slice(qmiddle) } });
          session.messages.push({ role: 'assistant', text: qreply, thinking: 'fixture thought' }); persist(session); running.delete(session.sessionId);
          notify(session.sessionId, { sessionUpdate: 'turn_completed', stop_reason: qtoken.cancelled ? 'cancelled' : 'end_turn', usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } });
          write({ id: queued.id, result: { stopReason: qtoken.cancelled ? 'cancelled' : 'end_turn' } });
        }
        return;
      }
      case '_x.ai/interject': throw Object.assign(new Error('Unsupported method'), { code: -32601 });
      default: throw new Error(`Unsupported method: ${request.method}`);
    }
    write({ id: request.id, result });
  } catch (error) { write({ id: request.id, error: { code: Number.isInteger(error?.code) ? error.code : -32000, message: error.message } }); }
});
