// Copilot CLI のバックエンド（core/backends/copilot.mjs）を、ACP の身代わりを差し込んで確かめる:
// モデルの一覧とモデルごとの思考の強さ・モデル/エフォート/モードの適用・途中送信（_session/steering）・承認の問い・
// サーバーのオプション（シェルを切る・MCP を止める）・/session/load の再生・内部呼出しの使い捨てホーム。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCopilotBackend, compactEnv, mergeEndpointEnv } from '../../core/backends/copilot.mjs';
import { createCopilotMapper } from '../../core/backends/copilot-normalize.mjs';
import { COPILOT_INTERNAL_EXCLUDED_TOOLS, prepareCopilotInternalHome, removeHome } from '../../core/backends/copilot-internal.mjs';

export const name = 'copilot-backend';
export const title = 'Copilot CLI: モデルと段の探索・モードの適用・途中送信・承認・サーバーのオプション・内部呼出しの隔離・互換の接続先・自動圧縮の閾値・子エージェントの読み出し';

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
  let nextId = 0, holdPrompt = false, releasePrompt = null, permissionRequest = null, permissionResponse = null, onSteer = null, compactStopReason = null, usageSize = 0;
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
        if (usageSize) this.options.onUpdate({ sessionId: session.sessionId, update: { sessionUpdate: 'usage_update', used: 1000, size: usageSize } });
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

    // 8c. 互換の接続先（BYOK）: 環境変数で OpenAI Chat Completions 互換へつなぐ。鍵は環境変数だけ、鍵の要らない接続先には鍵を渡さない
    const endpoint = { id: 'ep-0123456789ab', agent: 'copilot', kind: 'openai-chat-completions', baseUrl: 'http://127.0.0.1:9/v1', auth: 'bearer', key: 'sk-fixture', roles: { main: 'gateway-model' }, options: { contextTokens: 64000 } };
    mark = calls.length;
    await turn({ cwd, prompt: 'byok', mode: 'ask', endpoint });
    const byokEnv = of('session/new', mark)[0].env;
    t.ok('endpoint の会話は BYOK の環境変数（COPILOT_PROVIDER_*・COPILOT_MODEL）で OpenAI Chat Completions 互換へつなぐ',
      byokEnv.COPILOT_PROVIDER_BASE_URL === endpoint.baseUrl && byokEnv.COPILOT_PROVIDER_TYPE === 'openai' && byokEnv.COPILOT_PROVIDER_WIRE_API === 'completions'
      && byokEnv.COPILOT_MODEL === 'gateway-model' && byokEnv.COPILOT_PROVIDER_API_KEY === 'sk-fixture' && byokEnv.COPILOT_PROVIDER_MAX_PROMPT_TOKENS === '64000',
      JSON.stringify(Object.keys(byokEnv).filter(k => k.startsWith('COPILOT_'))));
    mark = calls.length;
    await turn({ cwd, prompt: 'byok-nokey', mode: 'ask', endpoint: { ...endpoint, auth: 'none', key: '', options: {} }, model: 'claude-haiku-4.5' });
    const noKeyEnv = of('session/new', mark)[0].env;
    t.ok('鍵の要らない接続先は鍵を渡さず、選んだモデルを COPILOT_MODEL にする（窓を宣言していなければ最大入力も渡さない）',
      !('COPILOT_PROVIDER_API_KEY' in noKeyEnv) && noKeyEnv.COPILOT_MODEL === 'claude-haiku-4.5' && !('COPILOT_PROVIDER_MAX_PROMPT_TOKENS' in noKeyEnv), JSON.stringify(Object.keys(noKeyEnv).filter(k => k.startsWith('COPILOT_'))));
    let badKind = null;
    try { await turn({ cwd, prompt: 'bad', mode: 'ask', endpoint: { ...endpoint, kind: 'anthropic-messages' } }); } catch (e) { badKind = e; }
    t.ok('OpenAI Chat Completions 互換でない接続先は、CLI を起こす前に断る', badKind instanceof Error && !calls.slice(mark).some(c => c.params?.prompt?.[0]?.text === 'bad'), String(badKind?.message));
    mark = calls.length;
    await turn({ cwd, prompt: 'official', mode: 'ask' });
    t.ok('endpoint の無い会話には BYOK の変数を渡さない', !Object.keys(of('session/new', mark)[0].env).some(k => k.startsWith('COPILOT_PROVIDER_')) && of('session/new', mark)[0].env.COPILOT_MODEL === process.env.COPILOT_MODEL);

    // 8c-2. 内部呼出し（題・次の発言の候補）も、会話で選んだ接続先へ送る。使えない接続先は何も起動せず止める（公式の Copilot へ落とさない）
    const savedInternalHome = process.env.PLEIAD_COPILOT_INTERNAL_HOME, savedProviderKey = process.env.COPILOT_PROVIDER_API_KEY;
    const savedProviderUrl = process.env.COPILOT_PROVIDER_BASE_URL, savedCopilotModel = process.env.COPILOT_MODEL;
    const restoreEnv = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
    process.env.PLEIAD_COPILOT_INTERNAL_HOME = internalRoot;
    try {
      mark = calls.length;
      const viaEndpoint = await backend.internalTurn({ prompt: 'endpoint question', model: 'claude-haiku-4.5', effort: 'high', endpoint });
      const ie = calls.slice(mark).find(c => c.method === 'session/new');
      t.ok('接続先を選んだ会話の内部呼出しは、接続先の環境変数（COPILOT_PROVIDER_*）で回し、呼び出し側が指定したモデルを COPILOT_MODEL にする（公式のモデル・思考の深さは選ばない）',
        ie?.env.COPILOT_PROVIDER_BASE_URL === endpoint.baseUrl && ie.env.COPILOT_PROVIDER_API_KEY === 'sk-fixture' && ie.env.COPILOT_MODEL === 'claude-haiku-4.5'
        && ie.env.COPILOT_HOME?.startsWith(internalRoot) && !calls.slice(mark).some(c => c.method === 'session/set_config_option') && viaEndpoint.text.includes('endpoint question'),
        JSON.stringify({ env: Object.keys(ie?.env ?? {}).filter(k => k.startsWith('COPILOT_')), methods: calls.slice(mark).map(c => c.method) }));
      mark = calls.length;
      const suggested = await backend.suggestNext({ prompt: 'suggest question', endpoint });
      const se = calls.slice(mark).find(c => c.method === 'session/new');
      t.ok('次の発言の候補も接続先の環境変数で回す', se?.env.COPILOT_PROVIDER_BASE_URL === endpoint.baseUrl && se.env.COPILOT_MODEL === 'gateway-model' && suggested.includes('suggest question'), JSON.stringify(suggested));
      mark = calls.length;
      let badInternal = null;
      try { await backend.internalTurn({ prompt: 'must not reach official', endpoint: { ...endpoint, kind: 'anthropic-messages' } }); } catch (e) { badInternal = e; }
      t.ok('使えない接続先の内部呼出しは、CLI を起こさず依頼も送らずに断る（置き場も残さない）',
        badInternal instanceof Error && calls.length === mark && fs.readdirSync(internalRoot).length === 0, String(badInternal?.message));
      mark = calls.length;
      await backend.internalTurn({ prompt: 'official internal' });
      t.ok('接続先の無い内部呼出しには BYOK の変数を渡さない', !Object.keys(calls.slice(mark).find(c => c.method === 'session/new').env).some(k => k.startsWith('COPILOT_PROVIDER_')));

      // 8c-3. 利用者の環境にほかのサービスの COPILOT_PROVIDER_*・COPILOT_MODEL があっても、接続先の起動へは引き継がない
      process.env.COPILOT_PROVIDER_API_KEY = 'sk-other-service'; process.env.COPILOT_PROVIDER_BASE_URL = 'http://other.invalid/v1'; process.env.COPILOT_MODEL = 'other-model';
      mark = calls.length;
      await turn({ cwd, prompt: 'inherit-nokey', mode: 'ask', endpoint: { ...endpoint, auth: 'none', key: '', options: {} } });
      const inheritedTurn = of('session/new', mark)[0].env;
      t.ok('鍵の無い接続先の会話へ、引き継いだ COPILOT_PROVIDER_API_KEY は届かず、接続先の値だけになる',
        !('COPILOT_PROVIDER_API_KEY' in inheritedTurn) && inheritedTurn.COPILOT_PROVIDER_BASE_URL === endpoint.baseUrl && inheritedTurn.COPILOT_MODEL === 'gateway-model',
        JSON.stringify(Object.keys(inheritedTurn).filter(k => k.startsWith('COPILOT_'))));
      mark = calls.length;
      await backend.internalTurn({ prompt: 'inherit-internal', endpoint: { ...endpoint, auth: 'none', key: '', options: {} } });
      const inheritedInternal = calls.slice(mark).find(c => c.method === 'session/new').env;
      t.ok('鍵の無い接続先の内部呼出しへも、引き継いだ鍵・URL・モデルは届かない',
        !('COPILOT_PROVIDER_API_KEY' in inheritedInternal) && inheritedInternal.COPILOT_PROVIDER_BASE_URL === endpoint.baseUrl && inheritedInternal.COPILOT_MODEL === 'gateway-model',
        JSON.stringify(Object.keys(inheritedInternal).filter(k => k.startsWith('COPILOT_'))));
      mark = calls.length;
      await turn({ cwd, prompt: 'inherit-official', mode: 'ask' });
      t.ok('接続先を選んでいない会話は、利用者自身の環境変数をそのまま引き継ぐ（接続先の有無でだけ変える）',
        of('session/new', mark)[0].env.COPILOT_PROVIDER_API_KEY === 'sk-other-service');
      const merged = mergeEndpointEnv({ A: '1', COPILOT_PROVIDER_API_KEY: 'x', COPILOT_PROVIDER_BASE_URL: 'u', COPILOT_MODEL: 'm' }, { COPILOT_PROVIDER_BASE_URL: 'new', COPILOT_MODEL: 'n' });
      t.ok('mergeEndpointEnv は接続先があるときだけ引き継ぎを外し、無ければ重ねるだけ',
        merged.A === '1' && !('COPILOT_PROVIDER_API_KEY' in merged) && merged.COPILOT_PROVIDER_BASE_URL === 'new'
        && mergeEndpointEnv({ COPILOT_PROVIDER_API_KEY: 'x' }, { COPILOT_BACKGROUND_COMPACTION_THRESHOLD: '0.5' }).COPILOT_PROVIDER_API_KEY === 'x');
    } finally {
      restoreEnv('PLEIAD_COPILOT_INTERNAL_HOME', savedInternalHome); restoreEnv('COPILOT_PROVIDER_API_KEY', savedProviderKey);
      restoreEnv('COPILOT_PROVIDER_BASE_URL', savedProviderUrl); restoreEnv('COPILOT_MODEL', savedCopilotModel);
    }

    // 8d. 委譲の子の自動圧縮: トークン数の閾値を窓に対する割合に直して COPILOT_BACKGROUND_COMPACTION_THRESHOLD で渡す
    t.ok('percent の印: 閾値 ÷ 窓（1000 分の 1 まで）。窓が分からない・閾値が窓に近い・不正な値は何も渡さない',
      compactEnv(32000, 128000).COPILOT_BACKGROUND_COMPACTION_THRESHOLD === '0.25' && compactEnv(100000, 128000).COPILOT_BACKGROUND_COMPACTION_THRESHOLD === '0.781'
      && Object.keys(compactEnv(32000, undefined)).length === 0 && Object.keys(compactEnv(127000, 128000)).length === 0
      && Object.keys(compactEnv(0, 128000)).length === 0 && Object.keys(compactEnv(NaN, 128000)).length === 0 && Object.keys(compactEnv(10, 128000)).length === 0);
    mark = calls.length;
    await turn({ cwd, prompt: 'compact-byok', mode: 'ask', endpoint, autoCompactThreshold: 16000 });
    t.ok('接続先が窓（contextTokens）を宣言していれば、最初のターンから閾値を渡す', of('session/new', mark)[0].env.COPILOT_BACKGROUND_COMPACTION_THRESHOLD === '0.25', of('session/new', mark)[0].env.COPILOT_BACKGROUND_COMPACTION_THRESHOLD);
    mark = calls.length;
    await turn({ cwd, prompt: 'compact-unknown', mode: 'ask', model: 'gpt-6.2-sol', autoCompactThreshold: 30000 });
    t.ok('窓が分からない最初のターンは閾値を渡さず CLI の既定に任せる', !('COPILOT_BACKGROUND_COMPACTION_THRESHOLD' in of('session/new', mark)[0].env));
    usageSize = 128000;
    await turn({ cwd, prompt: 'observe', mode: 'ask', model: 'gpt-6.2-sol' });
    mark = calls.length;
    await turn({ cwd, prompt: 'compact-known', mode: 'ask', model: 'gpt-6.2-sol', autoCompactThreshold: 32000 });
    usageSize = 0;
    t.ok('前のターンの usage_update の size を、そのモデルの窓として次のターンの換算に使う', of('session/new', mark)[0].env.COPILOT_BACKGROUND_COMPACTION_THRESHOLD === '0.25', of('session/new', mark)[0].env.COPILOT_BACKGROUND_COMPACTION_THRESHOLD);
    t.ok('自動圧縮は percent（トークン数の閾値を受ける）', backend.capabilities.autoCompactWindow === 'percent');

    // 8d-2. 再起動の直後（窓の記憶が空）でも、保存しておいた同じモデル・接続先の窓で最初のターンから閾値を換算する
    const restarted = createCopilotBackend({ Acp: FakeAcp, command: () => ['copilot-fixture'], dataDir });
    const restartedTurn = args => restarted.runTurn({ prompt: 'hello', mode: 'ask', emit: () => {}, cwd, ...args });
    mark = calls.length;
    await restartedTurn({ prompt: 'resume-nosaved', model: 'gpt-6.2-sol', autoCompactThreshold: 32000 });
    t.ok('保存した窓が無く記憶も空なら、閾値は渡さない', !('COPILOT_BACKGROUND_COMPACTION_THRESHOLD' in of('session/new', mark)[0].env));
    mark = calls.length;
    await restartedTurn({ sessionId: first.sessionId, prompt: 'resume-saved', model: 'gpt-6.2-sol', autoCompactThreshold: 32000, savedContextWindow: { usedTokens: 1000, windowTokens: 128000, model: 'gpt-6.2-sol', endpoint: '' } });
    t.ok('再起動の直後でも、保存した窓（同じモデル・接続先）で閾値を換算して最初のターンから渡す',
      of('session/load', mark)[0].env.COPILOT_BACKGROUND_COMPACTION_THRESHOLD === '0.25', of('session/load', mark)[0].env.COPILOT_BACKGROUND_COMPACTION_THRESHOLD);
    mark = calls.length;
    await restartedTurn({ prompt: 'resume-other-model', model: 'claude-haiku-4.5', autoCompactThreshold: 32000, savedContextWindow: { usedTokens: 1000, windowTokens: 128000, model: 'gpt-6.2-sol', endpoint: '' } });
    await restartedTurn({ prompt: 'resume-other-endpoint', model: 'gpt-6.2-sol', autoCompactThreshold: 32000, savedContextWindow: { usedTokens: 1000, windowTokens: 128000, model: 'gpt-6.2-sol', endpoint: 'ep-other' } });
    t.ok('別のモデル・別の接続先で保存した窓は使わない（閾値を渡さない）',
      of('session/new', mark).length === 2 && of('session/new', mark).every(c => !('COPILOT_BACKGROUND_COMPACTION_THRESHOLD' in c.env)));

    const measured = [];
    const observeWindow = e => { if (e.type === 'contextWindow') measured.push(e); };
    const gateway = { ...endpoint, options: {} };
    usageSize = 128000;
    await turn({ cwd, endpoint: gateway, emit: observeWindow });
    const official = await turn({ cwd, emit: observeWindow });
    usageSize = 0;
    t.ok('指定が空でも接続先の既定と公式の現在のモデルをそれぞれ窓に記録する',
      measured[0]?.model === gateway.roles.main && measured[1]?.model === MODELS[0].id);
    const savedGateway = { ...measured[0], endpoint: gateway.id };
    const changed = { ...gateway, roles: { main: 'new-default' } };
    mark = calls.length;
    await restartedTurn({ endpoint: gateway, savedContextWindow: savedGateway, autoCompactThreshold: 32000 });
    await restartedTurn({ endpoint: changed, savedContextWindow: savedGateway, autoCompactThreshold: 32000 });
    await turn({ cwd, endpoint: changed, autoCompactThreshold: 32000 });
    const thresholds = of('session/new', mark).map(c => c.env.COPILOT_BACKGROUND_COMPACTION_THRESHOLD);
    t.ok('同じ接続先でも既定モデルが替われば保存した窓もメモリの窓も使わない',
      thresholds.length === 3 && thresholds[0] === '0.25' && thresholds.slice(1).every(v => v === undefined));
    // 再起動中に公式の既定が変わった場合。保存値を同じままにして、次から実測を優先することを確かめる。
    sessions.get(official.sessionId).model = MODELS[1].id;
    const resumeOfficial = async () => {
      const start = calls.length;
      await restartedTurn({ sessionId: official.sessionId, savedContextWindow: measured[1], autoCompactThreshold: 32000 });
      return { created: of('session/new', start).length, loaded: of('session/load', start).length,
        threshold: of('session/prompt', start).at(-1)?.env.COPILOT_BACKGROUND_COMPACTION_THRESHOLD };
    };
    usageSize = 256000;
    const initial = await resumeOfficial();
    usageSize = 0;
    t.ok('公式のモデル未指定の再開で確認用の CLI を起動せず、保存した窓で閾値を渡す',
      initial.created === 0 && initial.loaded === 1 && initial.threshold === '0.25', JSON.stringify(initial));
    const following = await resumeOfficial();
    t.ok('次のターンも読み込みは1回で、この会話で実際に使ったモデルの窓を優先する',
      following.created === 0 && following.loaded === 1 && following.threshold === '0.125', JSON.stringify(following));

    // 8e. 子エージェント: ACP は子を公開しないので、CLI が書く events.jsonl の subagent.* から読む
    const parentId = 'copilot-fixture-subagents';
    const childId = '2c756980-aa92-48fc-9507-e363bc81b220', otherChild = 'aaaaaaaa-0000-4000-8000-000000000001';
    const ev = (type, agentId, data, timestamp) => JSON.stringify({ type, id: `id-${Math.random().toString(16).slice(2, 10)}`, timestamp, ...(agentId ? { agentId } : {}), data });
    fs.mkdirSync(path.join(home, 'session-state', parentId), { recursive: true });
    fs.writeFileSync(path.join(home, 'session-state', parentId, 'events.jsonl'), [
      ev('user.message', null, { content: 'SPAWN please' }, '2026-12-21T06:00:00.000Z'),
      ev('assistant.message', null, { content: '', toolRequests: [{ toolCallId: 'call_10', name: 'task', arguments: { prompt: 'say hi from child' } }] }, '2026-12-21T06:00:01.000Z'),
      ev('subagent.started', childId, { toolCallId: 'call_10', agentDisplayName: 'kid', model: 'fixture-model' }, '2026-12-21T06:00:02.000Z'),
      ev('user.message', childId, { content: 'say hi from child' }, '2026-12-21T06:00:03.000Z'),
      ev('assistant.message', childId, { content: '', model: 'fixture-model', toolRequests: [{ toolCallId: 'call_c1', name: 'view', arguments: { path: 'a.txt' } }] }, '2026-12-21T06:00:04.000Z'),
      ev('tool.execution_complete', childId, { toolCallId: 'call_c1', success: true, result: { content: 'file body' } }, '2026-12-21T06:00:05.000Z'),
      ev('assistant.message', childId, { content: 'hi from child', model: 'fixture-model', toolRequests: [] }, '2026-12-21T06:00:06.000Z'),
      ev('subagent.completed', childId, { toolCallId: 'call_10', durationMs: 4000 }, '2026-12-21T06:00:07.000Z'),
      ev('tool.execution_complete', null, { toolCallId: 'call_10', success: true, result: { content: 'Agent response' } }, '2026-12-21T06:00:08.000Z'),
      ev('subagent.started', otherChild, { toolCallId: 'call_20', agentDisplayName: 'second' }, '2026-12-21T06:00:09.000Z'),
      ev('assistant.message', otherChild, { content: 'working', toolRequests: [] }, '2026-12-21T06:00:10.000Z'),
      '{"type":"assistant.message","data":{"content":"書きかけ',   // 書き込み中の最終行は飛ばす
    ].join('\n'));
    t.ok('listSubagents: subagent.started の agentId を新しい順に返す（親の発言は含めない）',
      JSON.stringify(await backend.listSubagents(parentId)) === JSON.stringify([otherChild, childId]) && (await backend.listSubagents('no-such-session')).length === 0);
    const childMessages = await backend.getSubagentMessages(parentId, childId);
    t.ok('getSubagentMessages: 子の発言とツール（結果つき）だけを古い順に返し、親の行・書きかけの行は混ざらない',
      childMessages.length === 3 && childMessages[0].role === 'user' && childMessages[0].text === 'say hi from child'
      && childMessages[1].toolCalls?.[0]?.id === 'call_c1' && childMessages[1].toolCalls[0].name === 'view' && childMessages[1].toolCalls[0].input.path === 'a.txt' && childMessages[1].toolCalls[0].result === 'file body'
      && childMessages[2].text === 'hi from child' && childMessages[2].model === 'fixture-model' && new Set(childMessages.map(m => m.uuid)).size === 3,
      JSON.stringify(childMessages));
    t.ok('getSubagentMessages は limit で後ろから切る', (await backend.getSubagentMessages(parentId, childId, { limit: 1 })).map(m => m.text).join() === 'hi from child');
    t.ok('getSubagentOrigin: 子を起こした親の task ツールの呼び出し id（ACP の toolCallId と同じ）',
      await backend.getSubagentOrigin(parentId, childId) === 'call_10' && await backend.getSubagentOrigin(parentId, 'unknown') === null);
    const doneState = await backend.getSubagentState(parentId, childId), runningState = await backend.getSubagentState(parentId, otherChild);
    t.ok('getSubagentState: completed の出来事があれば completed、無ければ running、知らない子は null',
      doneState?.status === 'completed' && doneState.startedAt === '2026-12-21T06:00:02.000Z' && doneState.endedAt === '2026-12-21T06:00:07.000Z'
      && runningState?.status === 'running' && runningState.endedAt === null && await backend.getSubagentState(parentId, 'unknown') === null, JSON.stringify({ doneState, runningState }));
    const summary = await backend.getSubagentSummary(parentId, childId);
    t.ok('getSubagentSummary は件数・最初の発言・最後の時刻・モデルを返す', summary?.messages === 3 && summary.said === 'say hi from child' && summary.lastAt === '2026-12-21T06:00:06.000Z' && summary.model === 'fixture-model', JSON.stringify(summary));
    t.ok('子を作るツール名は申告しない（子は events.jsonl から読む）', typeof backend.subagentToolsAbsent === 'string' && backend.capabilities.subagents === true);

    // 8e-2. 一覧は親の events.jsonl を 1 回だけ読み、子ごとの問い合わせで読み直さない。ファイルが変われば読み直す
    const thirdChild = 'bbbbbbbb-0000-4000-8000-000000000002';
    const eventsFile = path.join(home, 'session-state', parentId, 'events.jsonl');
    fs.appendFileSync(eventsFile, `\n${ev('subagent.started', thirdChild, { toolCallId: 'call_30', agentDisplayName: 'third' }, '2026-12-21T06:00:12.000Z')}\n`);
    const realReadFile = fs.promises.readFile;
    let eventReads = 0;
    fs.promises.readFile = function (file, ...rest) {
      if (path.resolve(String(file)) === path.resolve(eventsFile)) eventReads++;
      return realReadFile.call(this, file, ...rest);
    };
    let listed, perChild = [];
    try {
      listed = await backend.listSubagents(parentId);
      for (const id of listed) {
        perChild.push([await backend.getSubagentState(parentId, id), await backend.getSubagentOrigin(parentId, id), (await backend.getSubagentMessages(parentId, id)).length, await backend.getSubagentSummary(parentId, id)]);
      }
    } finally { fs.promises.readFile = realReadFile; }
    t.ok('子の一覧と、子ごとの状態・起点・発言・要約の問い合わせで、親の events.jsonl は 1 回しか読まない',
      listed.length === 3 && listed[0] === thirdChild && perChild.length === 3 && eventReads === 1, JSON.stringify({ listed, eventReads }));
    t.ok('ファイルが変わるまでの間に共有した索引が、子ごとに正しい値を返す', perChild[2][0]?.status === 'completed' && perChild[2][1] === 'call_10' && perChild[0][1] === 'call_30', JSON.stringify(perChild.map(p => [p[0]?.status, p[1]])));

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
