// Copilot CLI のバックエンド（core/backends/copilot.mjs）を、ACP の身代わりを差し込んで確かめる:
// モデルの一覧とモデルごとの思考の強さ・モデル/エフォート/モードの適用・途中送信（_session/steering）・承認の問い・
// サーバーのオプション（シェルを切る・MCP を止める）・/session/load の再生・内部呼出しの使い捨てホーム。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCopilotBackend } from '../../core/backends/copilot.mjs';
import { createCopilotMapper } from '../../core/backends/copilot-normalize.mjs';
import { COPILOT_INTERNAL_EXCLUDED_TOOLS, prepareCopilotInternalHome, removeHome } from '../../core/backends/copilot-internal.mjs';

export const name = 'copilot-backend';
export const title = 'Copilot CLI: モデルと段の探索・モードの適用・途中送信・承認・サーバーのオプション・内部呼出しの隔離';

const MODE_URL = {
  agent: 'https://agentclientprotocol.com/protocol/session-modes#agent',
  plan: 'https://agentclientprotocol.com/protocol/session-modes#plan',
  autopilot: 'https://agentclientprotocol.com/protocol/session-modes#autopilot',
};
const MODELS = [
  { id: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', description: 'Versatile', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { id: 'claude-haiku-4.5', name: 'Claude Haiku 4.5', description: 'Lightweight', efforts: [], defaultEffort: null },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', description: 'Powerful', efforts: ['low', 'high'], defaultEffort: 'high' },
];
const modelOf = id => MODELS.find(m => m.id === id) ?? MODELS[0];
const configOptions = session => {
  const model = modelOf(session.model);
  const options = [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: session.mode, options: Object.entries(MODE_URL).map(([k, v]) => ({ value: v, name: k })) },
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: session.model, options: MODELS.map(m => ({ value: m.id, name: m.name, description: m.description })) },
  ];
  if (model.efforts.length) options.push({ id: 'reasoning_effort', name: 'Reasoning Effort', category: 'thought_level', type: 'select', currentValue: session.effort, options: model.efforts.map(v => ({ value: v, name: v })) });
  options.push({ id: 'allow_all', name: 'Permissions', category: 'permissions', type: 'select', currentValue: session.allowAll, options: ['off', 'auto', 'on'].map(v => ({ value: v, name: v })) });
  return options;
};

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-copilot-backend-'));
  const dataDir = path.join(root, 'data'), cwd = path.join(root, 'project'), home = path.join(root, 'copilot-home');
  fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  const calls = [];
  let nextId = 0, holdPrompt = false, releasePrompt = null, permissionRequest = null, permissionResponse = null, onSteer = null, compactStopReason = null;
  const sessions = new Map();
  class FakeAcp {
    constructor(options) { this.options = options; this.init = null; }
    notify() {}
    async start() {
      this.init = { protocolVersion: 1, agentCapabilities: { loadSession: true }, _meta: { steering: { supported: true } } };
      return this.init;
    }
    async call(method, params) {
      const entry = { method, params, args: this.options.args, env: this.options.env };
      calls.push(entry);
      if (method === 'session/new') {
        const sessionId = `copilot-fixture-${++nextId}`;
        const session = { sessionId, cwd: params.cwd, model: MODELS[0].id, effort: MODELS[0].defaultEffort, mode: MODE_URL.agent, allowAll: 'off', messages: [] };
        sessions.set(sessionId, session);
        // 実物は session-state の下にセッションのフォルダーを作る（一覧の探索で消えることを確かめる）
        fs.mkdirSync(path.join(this.options.env.COPILOT_HOME, 'session-state', sessionId), { recursive: true });
        return { sessionId, models: { currentModelId: session.model, availableModels: MODELS.map(m => ({ modelId: m.id, name: m.name })) }, configOptions: configOptions(session), modes: { availableModes: [], currentModeId: session.mode } };
      }
      if (method === 'session/load') {
        const session = sessions.get(params.sessionId);
        for (const message of session?.messages ?? []) {
          if (message.role === 'user') this.options.onUpdate({ sessionId: session.sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: message.text } } });
          else this.options.onUpdate({ sessionId: session.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message.text } } });
        }
        return { sessionId: session.sessionId, configOptions: configOptions(session), modes: { availableModes: [], currentModeId: session.mode } };
      }
      if (method === 'session/set_config_option') {
        const session = [...sessions.values()].find(s => s.sessionId === params.sessionId);
        if (params.configId === 'model') {
          if (!MODELS.some(m => m.id === params.value)) throw Object.assign(new Error('Unsupported model'), { code: -32602 });
          session.model = params.value; const m = modelOf(params.value); session.effort = m.efforts.length ? m.defaultEffort : null;
        } else if (params.configId === 'reasoning_effort') {
          const m = modelOf(session.model);
          if (!m.efforts.includes(params.value)) throw Object.assign(new Error('This model does not support reasoning_effort configuration.'), { code: -32602 });
          session.effort = params.value;
        } else if (params.configId === 'mode') {
          if (!Object.values(MODE_URL).includes(params.value)) throw Object.assign(new Error('Unsupported mode'), { code: -32602 });
          session.mode = params.value;
        } else if (params.configId === 'allow_all') session.allowAll = params.value;
        else throw Object.assign(new Error('Unknown config option'), { code: -32602 });
        return { configOptions: configOptions(session), models: { currentModelId: session.model, availableModels: [] } };
      }
      if (method === 'session/close') return {};
      if (method === '_session/steering') {
        const text = (params.prompt ?? []).map(p => p.text ?? '').join('');
        onSteer?.(params.sessionId, text);
        return { outcome: 'injected' };
      }
      if (method === 'session/prompt') {
        const session = [...sessions.values()].find(s => s.sessionId === params.sessionId);
        const text = (params.prompt ?? []).map(p => p.text ?? '').join('');
        session.messages.push({ role: 'user', text });
        if (holdPrompt) await new Promise(resolve => { releasePrompt = resolve; });
        if (permissionRequest) permissionResponse = await this.options.onRequest('session/request_permission', { ...permissionRequest, sessionId: params.sessionId });
        const reply = text.includes('/compact') ? 'compacted' : `fixture: ${text}`;
        this.options.onUpdate({ sessionId: session.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } });
        session.messages.push({ role: 'assistant', text: reply });
        return { stopReason: (text.includes('/compact') && compactStopReason) || 'end_turn', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, thoughtTokens: 2, cachedReadTokens: 4 } };
      }
      return {};
    }
    async close() {}
  }
  const backend = createCopilotBackend({ Acp: FakeAcp, command: () => ['copilot-fixture'], dataDir });
  const turn = args => backend.runTurn({ prompt: 'hello', mode: 'ask', emit: () => {}, ...args });
  const of = (method, from) => calls.slice(from).filter(c => c.method === method);
  const saved = { bin: process.env.PLEIAD_COPILOT_BIN, home: process.env.COPILOT_HOME, internal: process.env.PLEIAD_COPILOT_INTERNAL_HOME };
  process.env.PLEIAD_COPILOT_BIN = `missing-pleiad-test-copilot-${process.pid}`;
  process.env.COPILOT_HOME = home;
  try {
    // 1. モデルの一覧とモデルごとの思考の強さ。探索で作ったセッションのフォルダーは消える
    let mark = calls.length;
    const models = await backend.models(cwd, { refresh: true });
    t.ok('モデルの一覧: 既定の解決先と、モデルごとの思考の強さ・既定の段',
      models[''].resolvesTo === 'claude-sonnet-5.5' && JSON.stringify(models[''].efforts) === '["low","medium","high"]' && models[''].defaultEffort === 'medium'
      && JSON.stringify(models['claude-haiku-4.5'].efforts) === '[]' && models['claude-haiku-4.5'].defaultEffort === null
      && JSON.stringify(models['gpt-6.2-sol'].efforts) === '["low","high"]' && models['gpt-6.2-sol'].defaultEffort === 'high',
      JSON.stringify(models));
    t.ok('モデルの一覧は、既定以外のモデルに set_config_option（model）を送って段を読む', of('session/set_config_option', mark).length === MODELS.length - 1, String(of('session/set_config_option', mark).length));
    t.ok('一覧を読むためだけに作ったセッションのフォルダーは残らない', fs.readdirSync(path.join(home, 'session-state')).length === 0, fs.readdirSync(path.join(home, 'session-state')).join());

    // 2. 新しい会話: MCP・指示・モデル/エフォート/モード・サーバーのオプション
    mark = calls.length;
    const events = [];
    const agentRuntime = { url: 'http://127.0.0.1:1/mcp/agents', headers: { Authorization: 'Bearer t', 'X-Ply': '1' }, instructions: 'PLY-AGENTS-INST' };
    const first = await turn({
      cwd, model: 'gpt-6.2-sol', effort: 'low', mode: 'auto', addedInstructions: 'PLY-INSTRUCTIONS', agentRuntime,
      shellRuntime: { url: 'http://127.0.0.1:1/mcp/shell', headers: {}, nativeOff: true, instructions: 'PLY-SHELL' },
      contextRuntime: { url: 'http://127.0.0.1:1/mcp/context', headers: {}, prompt: 'PLY-CONTEXT', mcp: { named: true, suppress: ['github', 'mine'] } },
      emit: e => events.push(e),
    });
    const created = of('session/new', mark)[0];
    const mcp = created.params.mcpServers;
    t.ok('session/new に Pleiad の MCP を type: http と headers の { name, value } で渡す',
      mcp.some(m => m.name === 'pleiad_agents' && m.type === 'http' && m.url === agentRuntime.url && JSON.stringify(m.headers) === JSON.stringify([{ name: 'Authorization', value: 'Bearer t' }, { name: 'X-Ply', value: '1' }]))
      && mcp.some(m => m.name === 'pleiad_context') && mcp.some(m => m.name === 'pleiad_shell'), JSON.stringify(mcp));
    t.ok('シェルを切る会話は --excluded-tools でシェルの道具を外し、止める MCP を --disable-mcp-server で渡す',
      created.args.includes('--no-auto-update') && created.args.includes('--excluded-tools')
      && created.args[created.args.indexOf('--excluded-tools') + 1].includes('bash') && !created.args[created.args.indexOf('--excluded-tools') + 1].includes('write_bash')
      && created.args.filter((a, i) => a === '--disable-mcp-server' && ['github', 'mine'].includes(created.args[i + 1])).length === 2,
      JSON.stringify(created.args));
    const promptSent = of('session/prompt', mark)[0].params.prompt[0].text;
    t.ok('指示を発言の前に足して送る', promptSent.includes('PLY-INSTRUCTIONS') && promptSent.includes('PLY-AGENTS-INST') && promptSent.includes('PLY-CONTEXT') && promptSent.endsWith('hello'), promptSent);
    const sets = of('session/set_config_option', mark).map(c => [c.params.configId, c.params.value]);
    t.ok('モデル → エフォート → モード → 許可の順に設定し、選択を確認する',
      sets.some(([k, v]) => k === 'model' && v === 'gpt-6.2-sol') && sets.some(([k, v]) => k === 'reasoning_effort' && v === 'low')
      && sets.some(([k, v]) => k === 'mode' && v === MODE_URL.agent) && sets.some(([k, v]) => k === 'allow_all' && v === 'auto'), JSON.stringify(sets));
    const sessionEvent = events.find(e => e.type === 'session');
    t.ok('session イベントに選んだモデルが載り、usage と turnResult が届く',
      sessionEvent?.model === 'gpt-6.2-sol' && sessionEvent?.first === true && events.some(e => e.type === 'usage' && e.inputTokens === 10 && e.outputTokens === 5 && e.cachedTokens === 4)
      && events.find(e => e.type === 'turnResult')?.outcome === 'ok', JSON.stringify(events.filter(e => e.type !== 'text.delta')));
    t.ok('本文が流れる', events.some(e => e.type === 'text.delta' && e.text.includes('fixture:')));

    // 3. 続きの会話: session/load の再生を写し、前の履歴を保つ
    const before = await backend.getMessages(first.sessionId);
    const resumed = await turn({ sessionId: first.sessionId, cwd, prompt: 'again', mode: 'bypass' });
    t.ok('続きの会話は session/load で開き、bypass は allow_all=on', of('session/load', mark).length === 1
      && of('session/set_config_option', mark).some(c => c.params.configId === 'allow_all' && c.params.value === 'on') && resumed.sessionId === first.sessionId);
    const after = await backend.getMessages(first.sessionId);
    t.ok('再生した前の発言の uuid は変わらず、新しい発言が後ろに足される',
      after.length === before.length + 2 && before.every((m, i) => after[i].uuid === m.uuid && after[i].role === m.role)
      && after.at(-2).role === 'user' && after.at(-2).text === 'again', JSON.stringify(after.map(m => [m.uuid, m.role, m.text])));

    // 4. 承認の問い: 常に許可を選べる問いは allow_always、拒否は reject_once
    permissionRequest = { toolCall: { toolCallId: 'tool-1', title: 'echo hi', kind: 'execute', status: 'pending', rawInput: { command: 'echo hi' } },
      options: [{ optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'allow_always', kind: 'allow_always', name: 'Allow for session' }, { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' }] };
    const asked = [];
    await turn({ cwd, prompt: 'perm', mode: 'ask', askPermission: async req => { asked.push(req); return { allow: true, always: true }; } });
    t.ok('承認の問いを Pleiad の承認へ回し、常に許可を allow_always で返す',
      asked.length === 1 && asked[0].toolName === 'echo hi' && asked[0].input.command === 'echo hi' && asked[0].canAlways === true
      && permissionResponse?.outcome?.outcome === 'selected' && permissionResponse.outcome.optionId === 'allow_always', JSON.stringify({ asked, permissionResponse }));
    await turn({ cwd, prompt: 'deny', mode: 'ask', askPermission: async () => ({ allow: false }) });
    t.ok('許可しない答えは reject_once で返す', permissionResponse?.outcome?.optionId === 'reject_once', JSON.stringify(permissionResponse));
    permissionRequest = null;

    // 5. 走っているターンへの途中送信: _session/steering で差し込み、user 行と delivered を出す
    holdPrompt = true;
    const steerEvents = [];
    const control = { touch() {}, persistSteer() {} };
    let steerResult = null, steerCall = null;
    // 偽の ACP は呼ばれたことだけを覚える（delivered の合図はバックエンドが出すものだけを確かめる）
    onSteer = (sessionId, text) => { steerCall = { sessionId, text }; };
    const running = backend.runTurn({ cwd, prompt: 'long task', mode: 'bypass', emit: e => steerEvents.push(e), control });
    await new Promise(resolve => { const timer = setInterval(() => { if (releasePrompt) { clearInterval(timer); resolve(); } }, 5); });
    const runningSessionId = steerEvents.find(e => e.type === 'session')?.sessionId;
    // 6. 走っている最中の切り替え（active に載っている間だけ）
    t.ok('setModelLive / setModeLive / setEffortLive は設定を送って確かめる',
      await backend.setModelLive({ sessionId: runningSessionId }, 'claude-sonnet-5.5') === true
      && await backend.setEffortLive({ sessionId: runningSessionId }, 'high') === true
      && await backend.setModeLive({ sessionId: runningSessionId }, 'plan') === true
      && await backend.setEffortLive({ sessionId: runningSessionId }, 'max') === false
      && await backend.setModeLive({ sessionId: runningSessionId }, 'nope') === false
      && await backend.setModelLive({ sessionId: runningSessionId }, 'no-such-model') === false);
    steerResult = await control.steer({ id: 'steer-1', args: { prompt: 'also do this' } });
    releasePrompt(); releasePrompt = null; holdPrompt = false;
    const done = await running;
    const delivered = steerEvents.find(e => e.type === 'userMessage.delivered');
    t.ok('_session/steering で差し込み、injected の応答でバックエンドが userMessage.delivered（messageId と nativeId）を出す',
      steerResult === true && steerCall?.text === 'also do this'
      && delivered?.messageId === 'steer-1' && typeof delivered.nativeId === 'string' && delivered.nativeId.length > 0,
      JSON.stringify({ steerResult, steerCall, steerEvents }));
    const steeredMessages = await backend.getMessages(done.sessionId);
    const steeredRow = steeredMessages.find(m => m.role === 'user' && m.text === 'also do this');
    t.ok('差し込んだ発言は user 行として履歴に残り、delivered の nativeId はその行を指す',
      !!steeredRow && steeredRow.liveUuid === delivered?.nativeId, JSON.stringify({ steeredRow, delivered, rows: steeredMessages.map(m => [m.role, m.text]) }));

    // 7. 圧縮は /compact を発言として送り、始まりと完了の合図を出す（Copilot は圧縮の通知を返さない）
    mark = calls.length;
    const compactEvents = [];
    const compacted = await backend.compact({ sessionId: done.sessionId, cwd, emit: e => compactEvents.push(e) });
    t.ok('compact は /compact を session/prompt で送る', of('session/prompt', mark).some(c => c.params.prompt[0].text === '/compact') && compacted.sessionId === done.sessionId);
    const compactionPhases = compactEvents.filter(e => e.type === 'compaction').map(e => e.phase);
    t.ok('compact は compaction の start と complete を出す（server は完了の合図が無いと失敗にする）',
      compactionPhases.includes('start') && compactionPhases.indexOf('complete') > compactionPhases.indexOf('start') && !compactionPhases.includes('failed'),
      JSON.stringify(compactEvents.filter(e => e.type === 'compaction' || e.type === 'turnResult')));

    // 7b. 圧縮の回が上限で止まった（end_turn でない）ときは完了にしない。failed は server が結果の理由で 1 回だけ出すので、ここでは出さない
    compactStopReason = 'max_tokens';
    const limitedEvents = [];
    const limitedResult = await backend.compact({ sessionId: done.sessionId, cwd, emit: e => limitedEvents.push(e) });
    compactStopReason = null;
    t.ok('上限で止まった圧縮は complete も failed も出さず、理由（compactionFailureReason）を返す',
      !limitedEvents.some(e => e.type === 'compaction' && (e.phase === 'complete' || e.phase === 'failed'))
      && typeof limitedResult.compactionFailureReason === 'string' && limitedResult.compactionFailureReason.length > 0,
      JSON.stringify({ result: limitedResult, events: limitedEvents.filter(e => e.type === 'compaction' || e.type === 'turnResult') }));

    // 7c. 中止された圧縮も完了にしない（runTurn は中止でも例外を投げずに戻る）
    holdPrompt = true;
    const compactAbort = new AbortController();
    const abortedEvents = [];
    const abortedCompact = backend.compact({ sessionId: done.sessionId, cwd, emit: e => abortedEvents.push(e), signal: compactAbort.signal });
    await new Promise(resolve => { const timer = setInterval(() => { if (releasePrompt) { clearInterval(timer); resolve(); } }, 5); });
    compactAbort.abort();
    releasePrompt(); releasePrompt = null; holdPrompt = false;
    const abortedResult = await abortedCompact;
    t.ok('中止された圧縮は complete も failed も出さず、中止の理由を返す',
      !abortedEvents.some(e => e.type === 'compaction' && (e.phase === 'complete' || e.phase === 'failed'))
      && typeof abortedResult.compactionFailureReason === 'string' && abortedResult.compactionFailureReason !== limitedResult.compactionFailureReason,
      JSON.stringify({ result: abortedResult, events: abortedEvents.filter(e => e.type === 'compaction' || e.type === 'turnResult') }));

    // 8. 内部呼出し: 使い捨ての COPILOT_HOME（config.json・providers.json だけを写す）・全道具を除外・終わったら消す
    const sourceHome = path.join(root, 'source-home');
    fs.mkdirSync(sourceHome, { recursive: true });
    fs.writeFileSync(path.join(sourceHome, 'config.json'), '{"token":"fixture"}');
    fs.writeFileSync(path.join(sourceHome, 'providers.json'), '{"providers":[],"models":[]}');
    fs.writeFileSync(path.join(sourceHome, 'mcp-config.json'), '{"mcpServers":{"x":{"command":"x"}}}');
    const internalRoot = path.join(root, 'internal');
    const prepared = await prepareCopilotInternalHome({ sourceHome, baseEnv: { PATH: process.env.PATH }, root: internalRoot });
    t.ok('使い捨てホームには config.json と providers.json だけを写し、MCP の設定は写さない',
      fs.readFileSync(path.join(prepared.home, 'config.json'), 'utf8') === '{"token":"fixture"}'
      && fs.readFileSync(path.join(prepared.home, 'providers.json'), 'utf8') === '{"providers":[],"models":[]}'
      && !fs.existsSync(path.join(prepared.home, 'mcp-config.json'))
      && prepared.env.COPILOT_HOME === prepared.home && prepared.env.COPILOT_AUTO_UPDATE === 'false', JSON.stringify(prepared.env));
    mark = calls.length;
    const savedInternal = process.env.PLEIAD_COPILOT_INTERNAL_HOME;
    process.env.PLEIAD_COPILOT_INTERNAL_HOME = internalRoot;
    const internal = await backend.internalTurn({ prompt: 'internal question', model: 'claude-haiku-4.5' }).finally(() => {
      if (savedInternal === undefined) delete process.env.PLEIAD_COPILOT_INTERNAL_HOME; else process.env.PLEIAD_COPILOT_INTERNAL_HOME = savedInternal;
    });
    const ic = calls.slice(mark).find(c => c.method === 'session/new');
    await removeHome(prepared.home);
    t.ok('内部呼出しは使い捨ての COPILOT_HOME と --excluded-tools（全内蔵ツール）・--no-custom-instructions で回し、ホームを消す',
      ic?.env.COPILOT_HOME?.startsWith(internalRoot) && ic.args.includes('--no-custom-instructions') && ic.args.includes('--disable-builtin-mcps')
      && ic.args.includes('--excluded-tools') && ic.args[ic.args.indexOf('--excluded-tools') + 1] === COPILOT_INTERNAL_EXCLUDED_TOOLS.join(',')
      && fs.readdirSync(internalRoot).length === 0, JSON.stringify({ args: ic?.args, env: ic?.env?.COPILOT_HOME, left: fs.readdirSync(internalRoot) }));
    t.ok('内部呼出しは本文と使用量を返す', internal.text.includes('fixture: internal question') && internal.usage?.inputTokens === 10, JSON.stringify(internal));

    // 8b. 準備（使い捨てホームの作成）の間に中断された内部呼出しは、Copilot に依頼を送らない
    mark = calls.length;
    process.env.PLEIAD_COPILOT_INTERNAL_HOME = internalRoot;
    const abortController = new AbortController();
    const abortedCall = backend.internalTurn({ prompt: 'must not be sent', signal: abortController.signal });
    abortController.abort();
    const abortedInternal = await abortedCall.finally(() => {
      if (savedInternal === undefined) delete process.env.PLEIAD_COPILOT_INTERNAL_HOME; else process.env.PLEIAD_COPILOT_INTERNAL_HOME = savedInternal;
    });
    t.ok('準備の間に中断された内部呼出しは aborted を返し、session/new も session/prompt も送らず、置き場を消す',
      abortedInternal?.aborted === true && !calls.slice(mark).some(c => c.method === 'session/new' || c.method === 'session/prompt')
      && fs.readdirSync(internalRoot).length === 0,
      JSON.stringify({ abortedInternal, sent: calls.slice(mark).map(c => c.method), left: fs.readdirSync(internalRoot) }));

    // 9. 写し（mapper）: usage_update は文脈の量、道具は kind: execute で shell: true
    const mapEvents = [];
    const mapper = createCopilotMapper('s1', e => mapEvents.push(e));
    mapper.beginTurn('hi', 'hi');
    mapper.accept({ sessionUpdate: 'usage_update', used: 1200, size: 136000 });
    mapper.accept({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'echo ok', kind: 'execute', rawInput: { command: 'echo ok' }, status: 'running' });
    mapper.accept({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok\n' } }] });
    mapper.accept({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
    mapper.finish();
    t.ok('usage_update は contextWindow、シェルの道具は shell: true で tool.start・tool.result を出す',
      mapEvents.some(e => e.type === 'contextWindow' && e.usedTokens === 1200 && e.windowTokens === 136000)
      && mapEvents.some(e => e.type === 'tool.start' && e.id === 't1' && e.name === 'echo ok' && e.shell === true)
      && mapEvents.some(e => e.type === 'tool.result' && e.id === 't1' && e.text === 'ok\n'), JSON.stringify(mapEvents));
    const rows = mapper.messages();
    t.ok('道具の行と本文の行に分かれ、本文は text.delta で流れる', rows.some(m => m.toolCalls?.[0]?.id === 't1') && rows.at(-1).text === 'done' && mapEvents.some(e => e.type === 'text.delta' && e.text === 'done'));
  } finally {
    if (saved.bin === undefined) delete process.env.PLEIAD_COPILOT_BIN; else process.env.PLEIAD_COPILOT_BIN = saved.bin;
    if (saved.home === undefined) delete process.env.COPILOT_HOME; else process.env.COPILOT_HOME = saved.home;
    if (saved.internal === undefined) delete process.env.PLEIAD_COPILOT_INTERNAL_HOME; else process.env.PLEIAD_COPILOT_INTERNAL_HOME = saved.internal;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
