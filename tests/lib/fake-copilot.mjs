import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';

// Copilot CLI の身代わり。`copilot --acp --stdio`（ACP over stdio）と、認証・版の小さなコマンドだけを真似る（LLM は呼ばない）。
const argv = process.argv.slice(2);
const authFile = process.env.FAKE_COPILOT_AUTH_FILE || '';
const loggedOut = () => process.env.FAKE_COPILOT_AUTH === '0' || process.env.FAKE_COPILOT_LOGGED_OUT === '1' || (authFile && !fs.existsSync(authFile));
const version = argv.find(v => ['version', '--version'].includes(v));
if (version) { console.log('GitHub Copilot CLI 1.0.129 (fixture).'); process.exit(0); }
// ログイン状態の確認（sessions list --remote --json）。FAKE_COPILOT_LOGGED_OUT=1、FAKE_COPILOT_AUTH=0、FAKE_COPILOT_AUTH_FILE のファイルが無いときは未ログイン
if (argv[0] === 'sessions' && argv.includes('--remote')) {
  if (loggedOut()) {
    process.stderr.write('copilot: failed to list remote sessions: Not authenticated. Please authenticate first. Run `copilot login` to authenticate.\n');
    process.exit(1);
  }
  console.log(JSON.stringify({ sessions: [] }));
  process.exit(0);
}
// `copilot login --device-code`（1.0.129 の出力の形）。承認を待つふりをして、COPILOT_HOME の settings.json が storeTokenPlaintext のときだけ
// config.json にトークンを書いて終わる（実物は鍵束に書くので、その場合 config.json にはログインが残らない）。
// FAKE_COPILOT_LOGIN_MS: 承認までの時間、FAKE_COPILOT_LOGIN_FAIL=1: 失敗、FAKE_COPILOT_LOGIN_USER: ログインするユーザー名
if (argv[0] === 'login') {
  if (process.env.FAKE_COPILOT_LOGIN_FAIL === '1') { process.stderr.write('login failed\n'); process.exit(1); }
  console.log('To authenticate, visit https://github.com/login/device and enter code ABCD-1234');
  console.log('Waiting for authorization...');
  setTimeout(() => {
    const home = process.env.COPILOT_HOME;
    let plaintext = false;
    try { plaintext = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')).storeTokenPlaintext === true; } catch {}
    if (plaintext) {
      const login = process.env.FAKE_COPILOT_LOGIN_USER || 'fixture-user';
      fs.writeFileSync(path.join(home, 'config.json'), `// User settings belong in settings.json.\n// This file is managed automatically.\n${JSON.stringify({
        authTokens: { [`https://github.com:${login}`]: { token: `fixture-token-${login}` } },
        loggedInUsers: [{ host: 'https://github.com', login, kind: 'githubDotCom' }], lastLoggedInUser: { host: 'https://github.com', login },
      }, null, 2)}\n`);
    }
    process.exit(0);
  }, Number(process.env.FAKE_COPILOT_LOGIN_MS || 100));
  await new Promise(() => {});
}
if (!argv.includes('--acp')) process.exit(2);

const flag = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const excludedTools = (flag('--excluded-tools') ?? '').split(',').map(s => s.trim()).filter(Boolean);
const nativeShellOff = excludedTools.includes('bash') || excludedTools.includes('powershell');
const disabledMcpServers = [];
for (let i = 0; i < argv.length; i++) if (argv[i] === '--disable-mcp-server' && argv[i + 1]) disabledMcpServers.push(argv[i + 1]);

const MODE_URL = {
  agent: 'https://agentclientprotocol.com/protocol/session-modes#agent',
  plan: 'https://agentclientprotocol.com/protocol/session-modes#plan',
  autopilot: 'https://agentclientprotocol.com/protocol/session-modes#autopilot',
};
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODELS = [
  { modelId: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', description: 'Versatile · Medium cost', efforts: EFFORTS, defaultEffort: 'medium' },
  { modelId: 'claude-haiku-4.5', name: 'Claude Haiku 4.5', description: 'Lightweight · Low cost', efforts: [], defaultEffort: null },
  { modelId: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', description: 'Powerful · Medium cost', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
];
const modelOf = id => MODELS.find(m => m.modelId === id) ?? MODELS[0];
const modelsFor = session => ({ availableModels: MODELS.map(m => ({ modelId: m.modelId, name: m.name, description: m.description })), currentModelId: session.model });
const modesFor = session => ({ availableModes: Object.entries(MODE_URL).map(([key, id]) => ({ id, name: key, description: `fixture mode ${key}` })), currentModeId: session.mode });
const configOptions = session => {
  const model = modelOf(session.model);
  const options = [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: session.mode, options: Object.entries(MODE_URL).map(([key, value]) => ({ value, name: key, description: `fixture mode ${key}` })) },
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: session.model, options: MODELS.map(m => ({ value: m.modelId, name: m.name, description: m.description })) },
  ];
  if (model.efforts.length) options.push({ id: 'reasoning_effort', name: 'Reasoning Effort', category: 'thought_level', type: 'select', currentValue: session.effort ?? model.defaultEffort, options: model.efforts.map(value => ({ value, name: value, description: `${value} effort` })) });
  options.push({ id: 'allow_all', name: 'Permissions', category: 'permissions', type: 'select', currentValue: session.allowAll, options: [
    { value: 'off', name: 'Manual' }, { value: 'auto', name: 'Assisted' }, { value: 'on', name: 'Allow All' },
  ] });
  return options;
};

const stateDir = process.env.FAKE_COPILOT_STATE_DIR || '';
if (stateDir) fs.mkdirSync(stateDir, { recursive: true });
const sessions = new Map(), running = new Map(), pending = new Map();
const contextServers = new Map();
function rememberContext(sessionId, params) {
  contextServers.set(sessionId, params.mcpServers?.find(server => server.name === 'pleiad_context'));
}
async function callContext(sessionId, method, params) {
  const server = contextServers.get(sessionId);
  if (!server) return null;
  const headers = Object.fromEntries((server.headers ?? []).map(({ name, value }) => [name, value]));
  const response = await fetch(server.url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const { result, error } = await response.json();
  if (error) throw new Error(error.message);
  return result;
}
let seq = 0;
const file = id => path.join(stateDir, `${id}.json`);
// ターンの始めに届いた配達物（mcpServers・環境変数・サーバーのオプション）。配達物の試験が読む
const seen = (p = {}) => ({
  mcpServers: (p.mcpServers ?? []).map(s => s?.name).filter(Boolean),
  mcpTypes: (p.mcpServers ?? []).map(s => s?.type ?? null),
  seenEnv: Object.keys(process.env).filter(k => /^(AGENT_BROWSER_|PLEIAD_|DELIVERY_|COPILOT_)/.test(k)),
  excludedTools, nativeShellOff, disabledMcpServers,
  copilotHome: process.env.COPILOT_HOME ?? null,
  // 互換の接続先（BYOK）と自動圧縮の閾値の環境変数（値。鍵は有無だけ）
  byok: {
    baseUrl: process.env.COPILOT_PROVIDER_BASE_URL ?? null, model: process.env.COPILOT_MODEL ?? null, keyed: Boolean(process.env.COPILOT_PROVIDER_API_KEY),
    maxPromptTokens: process.env.COPILOT_PROVIDER_MAX_PROMPT_TOKENS ?? null, compactThreshold: process.env.COPILOT_BACKGROUND_COMPACTION_THRESHOLD ?? null,
  },
  tokenEnv: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'].filter(k => process.env[k]),
});
const persist = session => {
  sessions.set(session.sessionId, session);
  if (!stateDir || !session.messages?.length) return;
  session.updatedAt = Date.now();
  const target = file(session.sessionId), temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(session)); fs.renameSync(temp, target);
};
const load = id => {
  if (sessions.has(id)) return sessions.get(id);
  if (!/^copilot-fixture-[\w-]+$/.test(id ?? '')) throw new Error('Unknown session');
  const session = stateDir ? JSON.parse(fs.readFileSync(file(id), 'utf8')) : null;
  if (!session) throw new Error('Unknown session');
  sessions.set(id, session); return session;
};
const write = frame => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
const update = (sessionId, value) => write({ method: 'session/update', params: { sessionId, update: value } });
const ask = (method, params) => new Promise((resolve, reject) => { const id = `fixture-request-${++seq}`; pending.set(id, { resolve, reject, sessionId: params.sessionId }); write({ id, method, params }); });
function replay(session) {
  update(session.sessionId, { sessionUpdate: 'session_info_update', title: session.title ?? '' });
  for (const message of session.messages) {
    if (message.role === 'user') update(session.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: message.text } });
    else {
      if (message.thinking) update(session.sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: message.thinking } });
      for (const tool of message.toolCalls ?? []) {
        update(session.sessionId, { sessionUpdate: 'tool_call', toolCallId: tool.id, title: tool.name, kind: 'execute', rawInput: tool.input, status: 'running' });
        update(session.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: tool.id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: tool.result } }] });
      }
      update(session.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message.text } });
    }
  }
}
function cancel(id) {
  const token = running.get(id);
  if (token && !token.stubborn) { token.cancelled = true; token.wake?.(); }
  for (const [key, waiter] of pending) if (waiter.sessionId === id) { pending.delete(key); waiter.resolve({ outcome: { outcome: 'cancelled' } }); }
}
const DEFAULT_MODEL = MODELS[0];
const newSession = p => ({
  sessionId: `copilot-fixture-${crypto.randomUUID()}`, cwd: p.cwd, messages: [], model: DEFAULT_MODEL.modelId,
  effort: DEFAULT_MODEL.defaultEffort, mode: MODE_URL.agent, allowAll: 'off', title: null, delivery: seen(p), updatedAt: Date.now(),
});
const stateResult = session => ({ sessionId: session.sessionId, models: modelsFor(session), configOptions: configOptions(session), modes: modesFor(session) });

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
        agentInfo: { name: 'Copilot', title: 'Copilot', version: '1.0.129' },
        agentCapabilities: { auth: { logout: {} }, loadSession: true, mcpCapabilities: { http: true, sse: true },
          promptCapabilities: { image: true, audio: false, embeddedContext: true }, sessionCapabilities: { close: {}, list: {} } },
        authMethods: [{ id: 'copilot-login', name: 'Log in with Copilot CLI', description: 'Run `copilot login` in the terminal' }],
        _meta: { steering: { supported: true }, 'github.com/copilot': { approveReadOnlyShellCommands: false } },
      }; break;
      case 'logout':
        if (process.env.FAKE_COPILOT_LOGOUT_EXTERNAL === '1') throw Object.assign(new Error('Internal error'), { code: -32603, data: { details: 'The active authentication source is not managed by Copilot and cannot be logged out' } });
        result = {}; break;
      case 'authenticate': result = {}; break;
      case 'session/new': {
        if (loggedOut()) throw Object.assign(new Error('Authentication required'), { code: -32000 });
        const session = newSession(p);
        sessions.set(session.sessionId, session);
        rememberContext(session.sessionId, p);
        update(session.sessionId, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Compact' }] });
        result = stateResult(session); break;
      }
      case 'session/load': {
        const session = load(p.sessionId);
        if (p.cwd && session.cwd !== p.cwd) throw new Error('cwd mismatch');
        session.delivery = seen(p);
        rememberContext(session.sessionId, p);
        replay(session);
        result = stateResult(session); break;
      }
      case 'session/list': {
        if (stateDir) for (const name of fs.readdirSync(stateDir).filter(name => /^copilot-fixture-.*\.json$/.test(name))) {
          const s = JSON.parse(fs.readFileSync(path.join(stateDir, name), 'utf8'));
          if (s.messages?.length) sessions.set(s.sessionId, s);
        }
        result = { sessions: [...sessions.values()].filter(s => s.messages?.length && (!p.cwd || s.cwd === p.cwd)).map(s => ({ sessionId: s.sessionId, cwd: s.cwd, title: s.title ?? null, updatedAt: new Date(s.updatedAt ?? Date.now()).toISOString() })) };
        break;
      }
      case 'session/close': { load(p.sessionId); result = {}; break; }
      case 'session/set_config_option': {
        const session = load(p.sessionId);
        const beforeMode = session.mode;
        if (p.configId === 'mode') {
          if (!Object.values(MODE_URL).includes(p.value)) throw Object.assign(new Error('Unsupported mode'), { code: -32602 });
          session.mode = p.value;
        } else if (p.configId === 'model') {
          if (!MODELS.some(m => m.modelId === p.value)) throw Object.assign(new Error('Unsupported model'), { code: -32602 });
          session.model = p.value;
          const model = modelOf(p.value);
          session.effort = model.efforts.length ? model.defaultEffort : null;
        } else if (p.configId === 'reasoning_effort') {
          const model = modelOf(session.model);
          if (!model.efforts.includes(p.value)) throw Object.assign(new Error('This model does not support reasoning_effort configuration.'), { code: -32602 });
          session.effort = p.value;
        } else if (p.configId === 'allow_all') {
          if (!['off', 'auto', 'on'].includes(p.value)) throw Object.assign(new Error('Unsupported permissions'), { code: -32602 });
          session.allowAll = p.value;
        } else throw Object.assign(new Error('Unknown config option'), { code: -32602 });
        persist(session);
        update(session.sessionId, { sessionUpdate: 'config_option_update', configOptions: configOptions(session) });
        if (session.mode !== beforeMode) update(session.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: session.mode });
        result = { configOptions: configOptions(session), models: modelsFor(session) }; break;
      }
      case 'session/set_mode': {
        const session = load(p.sessionId);
        if (!Object.values(MODE_URL).includes(p.modeId)) throw new Error('Unsupported mode');
        session.mode = p.modeId; persist(session);
        update(session.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: p.modeId });
        result = {}; break;
      }
      case 'session/prompt': {
        const session = load(p.sessionId), text = (p.prompt ?? []).map(v => v.text ?? '').join('');
        if (running.has(session.sessionId)) throw new Error('session busy');
        const token = { cancelled: false, stubborn: text.includes('[stubborn]'), steered: [] };
        running.set(session.sessionId, token);
        session.messages.push({ role: 'user', text });
        if (!session.title) session.title = text.slice(0, 80);
        if (text.includes('[kill]')) process.exit(17);
        // [fail]: このターンの session/prompt を JSON-RPC のエラーで終える（共通の契約のエラーの試験）
        if (text.includes('[fail]')) { running.delete(session.sessionId); throw new Error('fake copilot failure'); }
        if (text.includes('[slow]') || token.stubborn) await new Promise(resolve => { const timer = setTimeout(resolve, token.stubborn ? 60000 : Number(process.env.FAKE_COPILOT_SLOW_MS || 5000)); token.wake = () => { clearTimeout(timer); resolve(); }; });
        if (token.cancelled) { running.delete(session.sessionId); persist(session); result = { stopReason: 'cancelled' }; break; }
        const tools = [];
        if (text.includes('[permission]') || text.includes('[tool]')) {
          const tool = { id: crypto.randomUUID(), name: 'echo fixture', input: { command: 'echo fixture' }, result: 'fixture tool result' };
          update(session.sessionId, { sessionUpdate: 'tool_call', toolCallId: tool.id, title: tool.name, kind: 'execute', rawInput: tool.input, status: 'running' });
          if (text.includes('[permission]')) {
            const options = [{ optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' }];
            if (text.includes('[permission-always]')) options.push({ optionId: 'allow_always', kind: 'allow_always', name: 'Allow for this session' });
            const answer = await ask('session/request_permission', { sessionId: session.sessionId, toolCall: { toolCallId: tool.id, title: tool.name, kind: 'execute', status: 'pending', rawInput: tool.input }, options, _meta: { 'github.com/copilot': { readOnly: false } } });
            if (answer?.outcome?.outcome === 'cancelled' || answer?.outcome?.optionId === 'reject_once') tool.result = 'fixture tool denied';
          }
          update(session.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: tool.id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: tool.result } }] });
          tools.push(tool);
        }
        update(session.sessionId, { sessionUpdate: 'usage_update', used: 1000, size: 136000 });
        update(session.sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'fixture thought' } });
        const delivery = session.delivery ?? {};
        // [subagent]: 実物の CLI が <COPILOT_HOME>/session-state/<id>/events.jsonl に書く子の出来事（agentId 付き）を書く
        if (text.includes('[subagent]') && process.env.COPILOT_HOME) {
          const dir = path.join(process.env.COPILOT_HOME, 'session-state', session.sessionId);
          fs.mkdirSync(dir, { recursive: true });
          const event = (type, agentId, data) => JSON.stringify({ type, id: crypto.randomUUID(), timestamp: new Date().toISOString(), ...(agentId ? { agentId } : {}), data });
          fs.writeFileSync(path.join(dir, 'events.jsonl'), [
            event('subagent.started', 'fixture-child', { toolCallId: 'fixture-task', agentDisplayName: 'kid' }),
            event('assistant.message', 'fixture-child', { content: 'child says hi', toolRequests: [] }),
            event('subagent.completed', 'fixture-child', { toolCallId: 'fixture-task' }),
          ].join('\n') + '\n');
        }
        let reply;
        if (text.includes('[env]')) reply = JSON.stringify({ ...delivery, prompt: text, excludedTools, nativeShellOff, disabledMcpServers });
        else if (text.includes('[context-tools]')) reply = JSON.stringify((await callContext(session.sessionId, 'tools/list'))?.tools ?? []);
        else if (/(?:^|\n)context:(\{[^\n]*\})\s*$/.exec(text)) reply = JSON.stringify((await callContext(session.sessionId, 'tools/call', JSON.parse(/(?:^|\n)context:(\{[^\n]*\})\s*$/.exec(text)[1])))?.content?.[0]?.text ?? null);
        else if (text.trim() === '/compact') reply = 'compacted';
        else reply = `fixture: ${text}`;
        if (token.steered.length) reply += `\n${token.steered.map(s => `fixture steer: ${s}`).join('\n')}`;
        const middle = Math.ceil(reply.length / 2);
        update(session.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply.slice(0, middle) } });
        update(session.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply.slice(middle) } });
        session.messages.push({ role: 'assistant', text: reply, thinking: 'fixture thought', toolCalls: tools });
        for (const steered of token.steered) session.messages.push({ role: 'user', text: steered });
        persist(session); running.delete(session.sessionId);
        result = { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150, thoughtTokens: 20, cachedReadTokens: 10, cachedWriteTokens: 0 } };
        break;
      }
      case '_session/steering': {
        const session = load(p.sessionId), text = (p.prompt ?? []).map(v => v.text ?? '').join('');
        const token = running.get(session.sessionId);
        if (!token) { result = { outcome: 'promptRequired', reason: 'noRunningTurn' }; break; }
        token.steered.push(text);
        result = { outcome: 'injected' };
        break;
      }
      default: throw Object.assign(new Error(`Unsupported method: ${request.method}`), { code: -32601 });
    }
    write({ id: request.id, result });
  } catch (error) { write({ id: request.id, error: { code: Number.isInteger(error?.code) ? error.code : -32000, message: error.message, ...(error?.data ? { data: error.data } : {}) } }); }
});
