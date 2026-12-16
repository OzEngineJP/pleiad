import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnCli } from '../cli-installation.mjs';
import { dataDir, get, setSessionData } from '../store.mjs';
import { t } from '../i18n.mjs';
import { editableField, hostTools, interactionQuestions } from './pleiad-agent-tools.mjs';
import { managedBackendIds } from './host-policy.mjs';
import { createChatGptConnections } from './pleiad-agent-chatgpt.mjs';
import { AGENT_TRAITS, CAPABILITY_STATES } from './agent-marks.mjs';
import { docStopsNative } from './context-capabilities.mjs';
import { createHookRunner } from './opencode-hooks.mjs';
import { computerResult, computerToolInput, isComputerTool, mcpText } from './computer-delivery.mjs';
import { PlusError } from '../plus/client.mjs';
import { PlusModelError } from '../plus/model-connection.mjs';
import { ACTOR_PROOF_STOP_CODES as ACTOR_PROOF_STOPS } from '../plus/actor-proofs.mjs';
import { managedFailure, managedFailureBody, managedRetryWait, waitForRetry } from './pleiad-agent-retry.mjs';
import { createHeldAcp, heldAcpPlan } from './acp-held.mjs';
import { CHILD_PREFIX, HOLDER_ENV, heldChunks, historyLines } from './pleiad-agent-held.mjs';

const ID = 'pleiad-agent';
const require = createRequire(import.meta.url);
const active = new Set();
const homeDir = path.join(dataDir, ID);
let resolveKey, plus;

function cliPath() {
  try {
    const override = process.env.PLEIAD_AGENT_BIN;
    return override ? path.resolve(override) : require.resolve('pleiad-agent/cli');
  } catch { return null; }
}

function adapter(cli, module) {
  return import(pathToFileURL(path.join(path.dirname(cli), 'adapters', 'stdio', module + '.mjs')).href);
}

export const chatGptConnections = createChatGptConnections(loadChatGptAdapter);

function loadChatGptAdapter() {
  const cli = cliPath();
  if (!cli) throw new Error('Configure the Pleiad Agent executable first');
  return adapter(cli, 'chatgpt');
}

function modelSettings() {
  const prefix = 'PLEIAD_AGENT_';
  const protocol = process.env[prefix + 'PROVIDER'] || 'openai';
  const model = process.env[prefix + 'MODEL'];
  if (!model || !['openai', 'anthropic'].includes(protocol)) return null;
  const official = protocol === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1';
  const url = new URL(process.env[prefix + 'BASE_URL'] || official);
  const loopback = ['127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) throw new Error('Invalid Pleiad Agent model endpoint');
  url.pathname = url.pathname.replace(/\/+$/, '') + (protocol === 'anthropic' ? '/messages' : '/chat/completions');
  return { model, protocol, url, official: new URL(official).origin, keyId: process.env[prefix + 'KEY_ID'],
    vision: process.env[prefix + 'VISION'] === '1', loopback };
}

function childEnvironment() {
  const inheritable = new Set(['SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'TEMP', 'TMP', 'TMPDIR']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => inheritable.has(key.toUpperCase())));
  return { ...env, HOME: homeDir, USERPROFILE: homeDir, ELECTRON_RUN_AS_NODE: '1' };
}

export async function readAgentHistory(sessionId, directory = homeDir) {
  const cli = cliPath();
  if (!cli) return null;
  const { readHistory } = await adapter(cli, 'history');
  return readHistory({ homeDir: directory, sessionId });
}

function textOf(content = []) {
  return content.filter(block => block.kind === 'text').map(block => block.text).join('');
}

export function historyMessages(messages) {
  const rows = [];
  const calls = new Map();
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue;
    const { role, content, id: uuid, createdAt } = message;
    const blocks = Array.isArray(content) ? content : [];
    if (role === 'tool') {
      for (const block of blocks) {
        if (!block || typeof block !== 'object') continue;
        const call = calls.get(block.toolCallId);
        if (call && block.kind === 'tool_result') {
          call.result = block.result?.data ?? block.result?.summary ?? block.result;
          if (isComputerTool(call.name) && block.result?.data?.response) {
            const { text, ...display } = computerResult(mcpText(block.result.data.response), text => ({ text }));
            Object.assign(call, display, { result: text });
          }
          call.isError = block.ok === false;
        }
      }
      continue;
    }
    if (role !== 'user' && role !== 'assistant') continue;
    const toolCalls = blocks.filter(block => block && typeof block === 'object' && block.kind === 'tool_use').map(block => {
      const input = isComputerTool(block.name) ? computerToolInput(block.name, block.args) : block.args;
      const call = { id: block.toolCallId, name: block.name, input };
      calls.set(call.id, call);
      return call;
    });
    const text = textOf(blocks.filter(Boolean));
    if (text || toolCalls.length) rows.push({ role, uuid, text, at: createdAt, ts: createdAt, ...(toolCalls.length ? { toolCalls } : {}) });
  }
  return rows;
}

const DELTA_EVENTS = new Set(['assistant.message.delta', 'assistant.reasoning.delta']);

/**
 * 子の出来事を画面の出来事にする。付け直したターン（無停止の更新）だけ、本文と考えの差分を発言ごとに控える（hold）:
 * 更新で落ちた回のモデルの応答は、新しいサーバーが model.retry で取り直し、途中まで流れていた発言は assistant.message.reset で捨てられる。
 * 画面へ流した本文は取り消せないので、取り直しの結果が分かる（reset・別の出来事・回の終わり）まで流さない。
 * replaying は、今の行が保持役の記録の再生か（再生の出来事は画面へ出さず、状態だけを作る）
 */
export function liveEvents(emit,trigger, replaying = () => false) {
  const textIds = new Set();
  const computerCalls = new Set();
  const usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  let costKnown = true;
  let holding = false;
  const held = new Map();
  const deltaOut = (messageId, event) => {
    if (!holding) return emit(event, replaying() ? { replay: true } : undefined);
    if (!held.has(messageId)) held.set(messageId, []);
    held.get(messageId).push({ event, replay: replaying() });
  };
  const flush = () => {
    for (const items of held.values()) for (const item of items) emit(item.event, item.replay ? { replay: true } : undefined);
    held.clear();
  };
  const out = event => emit(event, replaying() ? { replay: true } : undefined);
  const handle = event => {
    if (holding && !DELTA_EVENTS.has(event.type)) {
      if (event.type === 'assistant.message.reset') {
        held.delete(event.messageId);
        textIds.delete(event.messageId);
        if (!replaying()) holding = false;
        return;
      }
      // reset 以外の出来事が来たら、取り直しは無かった（応答は最後まで届いていた）
      flush();
      if (!replaying()) holding = false;
    }
    switch (event.type) {
      case 'assistant.message.delta':
        textIds.add(event.messageId);
        deltaOut(event.messageId, { type: 'text.delta', text: event.deltaText });
        break;
      case 'assistant.reasoning.delta':
        deltaOut(event.messageId, { type: 'thinking.delta', text: event.deltaText });
        break;
      case 'assistant.message.completed': {
        const text = textOf(event.content);
        const streamed = textIds.delete(event.messageId);
        if (!streamed && text) out({ type: 'text.delta', text });
        if (streamed || text) out({ type: 'text.end', uuid: event.messageId });
        break;
      }
      case 'tool.call.scheduled': {
        const computer = isComputerTool(event.name);
        if (computer) computerCalls.add(event.toolCallId);
        out({ type: 'tool.start', id: event.toolCallId, name: event.name,
          input: computer ? computerToolInput(event.name, event.args) : event.args });
        break;
      }
      case 'tool.call.completed': {
        const text = event.result?.data?.content ?? event.result?.summary ?? '';
        const raw = computerCalls.delete(event.toolCallId) && event.result?.data?.response;
        const display = raw ? computerResult(mcpText(raw), text => ({ text }))
          : { text: typeof text === 'string' ? text : JSON.stringify(text) };
        out({ type: 'tool.result', id: event.toolCallId, ...display, isError: !event.ok });
        break;
      }
      case 'compact.started':
        out({ type: 'compaction', phase: 'start', trigger });
        break;
      case 'compact.applied':
        out({ type: 'compaction', phase: 'complete', trigger, summary: event.summary, compacted: event.compacted !== false });
        break;
      case 'usage.recorded':
        usage.inputTokens += event.inputTokens ?? 0;
        usage.outputTokens += event.outputTokens ?? 0;
        // キャッシュの読みと書き込みを数える（書き込みも入力として課金される。Claude の経路・ACP の経路と同じく、cachedTokens は読み + 書き込み）
        usage.cachedTokens += (event.cacheReadTokens ?? 0) + (event.cacheWriteTokens ?? 0);
        costKnown &&= Number.isFinite(event.costUsd);
        usage.costUsd = costKnown ? (usage.costUsd ?? 0) + event.costUsd : null;
        out({ type: 'usage', ...usage });
        break;
    }
  };
  return Object.assign(handle, {
    // 付け直しの前に呼ぶ（本文を控え始める）
    hold() { holding = true; },
    // 取り直しが要らないと分かった・回が終わった: 控えた分を流して、控えをやめる
    release() { flush(); holding = false; },
  });
}

// Keep authentication in the parent, including when a provider returns an error.
async function relayModel(frame, config, getKey, write, signal, onManagedError) {
  if (frame.body?.model !== config.model) throw new Error('Unexpected model');
  if (config.chatGpt) {
    const response = await config.chatGpt.openChatGptResponse(frame.body,
      { id: config.registration, signal });
    await write({ type: 'model.headers', id: frame.id, status: response.status,
      headers: { 'content-type': response.headers.get('content-type') } });
    if (response.body) {
      for await (const chunk of response.body) {
        await write({ type: 'model.chunk', id: frame.id, data: Buffer.from(chunk).toString('base64') });
      }
    }
    await write({ type: 'model.end', id: frame.id });
    return;
  }
  if (config.managed && frame.body.stream !== true) throw new Error('Plus requires streaming');
  const body = { ...frame.body };
  // OpenRouter and the Plus proxy use the reasoning object.
  if (config.openRouter && body.reasoning_effort) {
    body.reasoning = { effort: body.reasoning_effort };
    delete body.reasoning_effort;
  }
  let response, key, failure = null;
  // Plus の一時的な失敗（429・502・503）は、Agent へヘッダを書く前にだけここでやり直す（理由は pleiad-agent-retry.mjs の冒頭）
  for (let attempt = 0; ; attempt++) {
    const authorization = config.managed ? await getKey(signal) : { key: await getKey(signal) };
    key = authorization.key;
    const headers = { 'content-type': 'application/json', ...authorization.headers };
    if (config.protocol === 'anthropic') {
      headers['anthropic-version'] = '2023-06-01';
    }
    if (key) {
      const auth = config.auth ?? (config.protocol === 'anthropic' ? 'x-api-key' : 'bearer');
      if (auth === 'bearer') headers.authorization = 'Bearer ' + key;
      else if (auth === 'x-api-key' || auth === 'api-key') headers[auth] = key;
    }
    response = await fetch(config.url, { method: 'POST', headers,
      body: JSON.stringify(body), signal, redirect: 'error' });
    if (response.status === 401 && config.managed) getKey.invalidate?.(key);
    failure = null;
    if (!config.managed || response.ok || signal.aborted) break;
    failure = await managedFailure(response);
    const wait = managedRetryWait(failure, attempt);
    if (wait == null) break;
    await waitForRetry(wait, signal);
  }
  // Plus 中継の課金・権限の断り（402/403/429）は状態と code だけを持ち帰る。上流の混雑（upstream_rate_limited）は Plus の断りではない
  if (failure && !signal.aborted && [402, 403, 429].includes(failure.status) && failure.code !== 'upstream_rate_limited') {
    onManagedError?.({ status: failure.status, ...(failure.code ? { code: failure.code } : {}) });
  }
  // The body of an upstream error can include credentials. Send only the status and, for Plus, the safe fields.
  await write({ type: 'model.headers', id: frame.id, status: response.status,
    headers: { 'content-type': failure ? 'application/json' : response.headers.get('content-type') || 'application/json' } });
  if (failure) {
    await write({ type: 'model.chunk', id: frame.id, data: Buffer.from(managedFailureBody(failure)).toString('base64') });
  } else if (response.ok && response.body) {
    const decoder = new TextDecoder();
    let pending = '';
    async function chunk(value, final = false) {
      pending += value;
      const limit = final || !key ? pending.length : Math.max(0, pending.length - key.length + 1);
      let index = 0;
      let safe = '';
      while (index < limit) {
        if (key && pending.startsWith(key, index)) {
          safe += '[redacted]';
          index += key.length;
        } else safe += pending[index++];
      }
      // Preserve surrogate pairs when the retained suffix starts mid-character.
      if (!final && index > 0 && /[\uD800-\uDBFF]$/.test(safe)) {
        index--;
        safe = safe.slice(0, -1);
      }
      pending = pending.slice(index);
      if (safe) await write({ type: 'model.chunk', id: frame.id, data: Buffer.from(safe).toString('base64') });
    }
    for await (const buffer of response.body) await chunk(decoder.decode(buffer, { stream: true }));
    await chunk(decoder.decode(), true);
  } else await response.body?.cancel();
  await write({ type: 'model.end', id: frame.id });
}

function endpointSettings(endpoint, model) {
  const protocol = endpoint.kind === 'anthropic-messages' ? 'anthropic' : 'openai';
  model ||= endpoint.roles.main || endpoint.models[0];
  const url = new URL(endpoint.baseUrl + (protocol === 'anthropic' ? '/v1/messages' : '/chat/completions'));
  return { model, protocol, url, auth: endpoint.auth, openRouter: endpoint.preset === 'openrouter' || url.hostname === 'openrouter.ai',
    vision: endpoint.modelInfo?.[model]?.vision === true, windowTokens: endpoint.modelInfo?.[model]?.context };
}

function settingsFor(runtime, hooksRuntime, scanOptions) {
  const source = kind => managedBackendIds || runtime?.owners?.[kind] === 'ply' || docStopsNative(runtime?.docs?.[kind])
    ? 'host' : 'native';
  const settingsSources = {
    instructions: source('instruction'),
    skills: source('skill'),
    hooks: hooksRuntime ? 'host' : source('hooks'),
  };
  const native = Object.values(settingsSources).includes('native');
  return { settingsSources, ...(native ? { settingsHome: scanOptions?.home ?? os.homedir() } : {}) };
}

const hookTools = { read_file: 'read', write_file: 'write', apply_patch: 'patch', Glob: 'glob', Grep: 'grep', search_files: 'grep', list_files: 'list' };

async function replyToHook(runner, frame, signal) {
  const input = frame.input ?? {};
  const tool = hookTools[input.toolName] ?? input.toolName;
  const args = input.args;
  switch (frame.phase) {
    case 'runUserPromptSubmit': {
      const result = await runner.promptSubmit(input.prompt, { signal });
      return { blocked: Boolean(result.block), additionalContext: result.context };
    }
    case 'runPreToolUse': {
      const result = await runner.beforeTool({ tool, args }, { signal });
      return { blocked: Boolean(result.block), updatedInput: result.args };
    }
    case 'runPostToolUse': {
      const result = await runner.afterTool({ tool, args, output: input.result }, { signal });
      return { blocked: false, additionalContext: result.append };
    }
    default: return { blocked: true };
  }
}

// adopt は付け直し（{ source, card }。adoptTurn だけが渡す）。無ければ普通のターン（保持役に載せるかは acp-held.mjs の heldAcpPlan が決める）
async function runTurn({ prompt, sessionId, hostSessionId, messageId, cwd, model, mode, effort, endpoint, emit, onPromptDelivered,
  signal: controller, control, askPermission, agentRuntime, contextRuntime, controlRuntime, shellRuntime,
  computerRuntime, browserRuntime, browserInstructions, pendingDecision, addedInstructions, botInstructions, visualizeInstructions,
  hooksRuntime, scanOptions, trigger, internal, billing, onManagedError, restoredSteers, notes = [] }, adopt = null) {
  const signal = controller?.signal;
  const cli = cliPath();
  if (!cli) throw new Error('Configure the Pleiad Agent executable first');
  // 付け直しに要る、再生では作れないもの（backendCard が置いた分）
  const resumed = adopt?.card?.pleiadAgent;
  if (adopt) {
    if (!adopt.card?.held || !resumed?.turnId || typeof adopt.source?.write !== 'function') throw new Error('pleiad-agent: the turn was not on the holder');
    hostSessionId = resumed.hostSessionId ?? undefined;
    trigger = resumed.trigger ?? undefined;
    model = resumed.model;
  }
  const conversation = hostSessionId ?? sessionId ?? messageId;
  if (active.has(conversation)) throw new Error('A Pleiad Agent turn is already active for this conversation');
  active.add(conversation);
  const id = resumed?.turnId ?? pendingDecision?.turnId ?? messageId ?? randomUUID();
  const pendingSteers = new Map(restoredSteers?.map(item => [item.id, true]));
  // 付け直しの履歴（印から ack まで。保持役の記録）で見つけた、まだ答えが無いもの
  const replayed = { decisions: new Map(), request: null };
  const state = { replay: false };
  const replayOption = () => state.replay ? { replay: true } : undefined;
  let held = null;
  const requests = new Map();
  const decisions = new Map();
  const modes = new Map();
  // The agent denies a call whose approval is answered after its mode changed,
  // so switching to bypass while a card waits used to skip the very call the
  // user wanted to let through. The host answers those cards itself and tells
  // the agent about bypass only once the calls it allowed have finished.
  const approvals = new Map();
  const allowed = new Map();
  // 使った人の証が無い・切れていて Plus がモデルの券を断ったときは、ターンの結果に code を載せる（スレッドの知らせは server が出す）
  let stopCode = null;
  const managedStop = failure => {
    if (ACTOR_PROOF_STOPS.has(failure?.code)) stopCode ??= failure.code;
    onManagedError?.(failure);
  };
  let hostMode = mode ?? 'default';
  let agentMode = resumed?.agentMode ?? hostMode;
  let deferredMode = null;
  const sendMode = next => {
    agentMode = next;
    control?.touch?.();
    const request = randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => settle(false), 3000);
      const settle = value => { clearTimeout(timer); modes.delete(request); resolve(value); };
      modes.set(request, settle);
      void send({ type: 'mode.set', id: request, turnId: id, mode: next });
    });
  };
  const allowNow = frame => {
    allowed.set(frame.id, frame.toolCallId);
    void send({ type: 'approval.resolve', id: randomUUID(), requestId: frame.id, turnId: id, allow: true });
  };
  const releaseMode = () => {
    if (allowed.size || deferredMode === null) return;
    const next = deferredMode;
    deferredMode = null;
    if (next !== agentMode) void sendMode(next);
  };
  const handle = { setMode(next) {
    if (!turnSent || signal?.aborted || !supportsTools) return false;
    hostMode = next;
    if (next === 'bypass') {
      for (const [requestId, { frame, decision }] of approvals) {
        approvals.delete(requestId);
        decision.abort({ allowedByMode: true });
        allowNow(frame);
      }
    }
    if (allowed.size) {
      deferredMode = next;
      return true;
    }
    deferredMode = null;
    return next === agentMode ? true : sendMode(next);
  } };
  let send, supportsTools = Boolean(resumed?.supportsTools);
  let child, closed, exit, timer, stopTimer, abort, protocolError;
  let outcome = 'error';
  let turnSent = Boolean(adopt);
  let nativeId = resumed?.nativeId ?? sessionId;
  const normalize = liveEvents(emit, trigger, () => state.replay);
  // 保持役に載せたターンの札の欄（server の takeCard が control.backendCard から読み、付け直す側の adoptTurn の card になる）。
  // 付け直しに要る、再生では作れないもの: 子の session の id・今のモード・billing の外のもの
  const backendCard = () => ({ held: true, pleiadAgent: { turnId: id, nativeId, model: modelName,
    hostSessionId: hostSessionId ?? null, trigger: trigger ?? null, agentMode, supportsTools } });
  let modelName = model;
  const bindHolder = () => {
    if (!control || !held) return;
    control.holder = { label: card => held.label(card) };
    control.backendCard = backendCard;
    control.touch?.();
  };
  // 答えを待つ承認・質問を、人へ出す（bypass の承認は自分で通す）。付け直しで出し直すものも同じ道
  const present = (frame, restoring = false) => {
    if (frame.type === 'approval.request' && hostMode === 'bypass') return allowNow(frame);
    const decision = new AbortController();
    decisions.set(frame.id, decision);
    if (frame.type === 'approval.request') approvals.set(frame.id, { frame, decision });
    const decisionSignal = signal ? AbortSignal.any([signal, decision.signal]) : decision.signal;
    void resolveDecision(frame, { sessionId: hostSessionId ?? nativeId, askPermission, signal: decisionSignal, restoring })
      .catch(() => ({ allow: false }))
      .then(answer => {
        approvals.delete(frame.id);
        if (!decisionSignal.aborted) return send({ type: frame.type.replace('.request', '.resolve'), id: randomUUID(),
          requestId: frame.id, turnId: id, ...answer });
      }).finally(() => decisions.delete(frame.id));
  };
  const hooks = new AbortController();
  const hookSignal = signal ? AbortSignal.any([signal, hooks.signal]) : hooks.signal;
  let hookRunner;
  try {
    let config, getKey;
    const local = !managedBackendIds && !endpoint && modelSettings();
    if (endpoint?.kind === 'chatgpt-plan') {
      if (managedBackendIds) throw new Error(t('chatgpt.localOnly'));
      if (internal) throw new Error(t('chatgpt.foregroundOnly'));
      model ||= endpoint.roles.main;
      if (!endpoint.models.includes(model)) throw new Error(t('chatgpt.refreshRequired'));
      config = { protocol: 'openai-chatgpt', chatGpt: await loadChatGptAdapter(),
        registration: endpoint.registration, model, vision: true };
    } else if (local) {
      config = local;
      if (model && model !== config.model) throw new Error('The Pleiad Agent model configuration has changed');
      const key = config.keyId ? await resolveKey?.(config) : process.env.PLEIAD_AGENT_API_KEY ||
        (config.url.origin === config.official ? process.env[config.protocol === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'] : null);
      if (!key && (!config.loopback || config.keyId)) throw new Error('Configure the Pleiad Agent model key');
      getKey = () => key;
    } else if (!managedBackendIds && endpoint) {
      config = endpointSettings(endpoint, model);
      getKey = () => endpoint.key;
    } else {
      const catalog = await plus?.models(signal);
      model ||= Object.keys(catalog ?? {})[0];
      if (!model || !catalog || !Object.hasOwn(catalog, model)) throw new Error('Select an available Pleiad Plus model');
      config = { model, protocol: 'openai', url: plus.url, managed: true, openRouter: true, vision: catalog[model].vision === true, windowTokens: catalog[model].context };
      // 払うワークスペースと使った人（料金 v2）。billing の無い呼び出し（古い呼び元）は今までどおり個人
      getKey = requestSignal => plus.authorization(model, requestSignal, billing);
      // チャットが券を断ったら（401。PC の時計のずれ・券の失効）、その券は使い回さず次の呼びで取り直す
      getKey.invalidate = key => plus.invalidate?.(key);
    }
    if (!config.model) throw new Error('Select a Pleiad Agent model');
    modelName = config.model;
    if (!internal) await mkdir(homeDir, { recursive: true });
    const { VERSION, readFrames, writeFrame } = await adapter(cli, 'frames');
    if (signal?.aborted) { outcome = 'aborted'; return; }
    // 保持役に載せるか（実行場所の置き場があるときだけ。acp-held.mjs）。載せると、CLI はサーバーの入れ替えをまたいで走り続ける。
    // 接続先（endpoint）のターンは、鍵が札に残らず新しいサーバーが渡し直せないので載せない。独立した呼び出し（internal）も載せない
    const argv = [process.execPath, cli, 'stdio'];
    const plan = adopt || internal || endpoint ? null : await heldAcpPlan({ dataDir, argv, envName: HOLDER_ENV });
    if (adopt) held = createHeldAcp({ source: adopt.source, childPrefix: CHILD_PREFIX });
    else if (plan) held = createHeldAcp({ client: plan.client, childPrefix: CHILD_PREFIX });
    child = held ? held.start({ argv, cwd, env: childEnvironment() })
      : spawnCli(argv.slice(0, 2), argv.slice(2), { cwd, env: childEnvironment(), stdio: ['pipe', 'pipe', 'ignore'] });
    child.on('error', () => {});
    child.stdin.on('error', () => { child.kill(); });
    closed = new Promise(resolve => child.once('close', (code) => { exit = code; resolve(); }));
    const write = frame => writeFrame(child.stdin, frame);
    send = frame => write(frame).catch(() => { child.kill(); });
    const openId = randomUUID();
    const interruptId = randomUUID();
    abort = () => {
      if (turnSent) void send({ type: 'interrupt', id: interruptId, turnId: id });
      else child.kill();
      stopTimer ??= setTimeout(() => child.kill(), 3000);
    };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    // 付け直しは hello も open も済んでいる（印の前）。答えの無い承認の出し直しと model.retry は、履歴を読み終えたところで出す
    const onHistory = async () => {
      for (const frame of replayed.decisions.values()) present(frame, true);
      replayed.decisions.clear();
      if (replayed.request) {
        // 子は、ヘッダの前なら同じ要求を送り直し、後なら本文を捨てて新しい要求を出す（その前に assistant.message.reset）。答え済みの id は無視する
        void send({ type: 'model.retry', id: replayed.request.id });
        replayed.request = null;
      } else normalize.release();
      if (hostMode !== agentMode) void sendMode(hostMode);
    };
    const chunks = held ? heldChunks(held, child, { history: adopt ? historyLines(adopt.source) : null, onHistory, state }) : child.stdout;
    if (adopt) {
      normalize.hold();
      if (hooksRuntime) hookRunner = createHookRunner(hooksRuntime, {
        base: { cwd, session_id: hostSessionId ?? nativeId }, onRun: run => emit({ type: 'hookRun', ...run }),
      });
      bindHolder();
    } else timer = setTimeout(() => child.kill(), 15000);
    let greeted = Boolean(adopt);
    for await (const frame of readFrames(chunks)) {
      if (!greeted) {
        if (frame.type !== 'hello' || frame.version !== VERSION) throw new Error('Unsupported Pleiad Agent protocol');
        if (config.chatGpt && !frame.capabilities?.includes('openai-chatgpt')) throw new Error('Update Pleiad Agent to use ChatGPT sign-in');
        greeted = true;
        if (internal) {
          if (!frame.capabilities?.includes('completion')) throw new Error('Independent model calls are unavailable');
          // 起動の待ち（hello が来るまで）のタイマーはここで外す。内部の呼び出しに opened は来ないので、残すと応答の途中で 15 秒の強制終了が効く
          clearTimeout(timer);
          if (signal?.aborted) break;
          turnSent = true;
          await write({ type: 'complete', id, prompt, protocol: config.protocol, model: config.model, reasoningEffort: effort });
          continue;
        }
        supportsTools = frame.capabilities?.includes('host-tools');
        if (pendingDecision && !frame.capabilities?.includes('resume-decision')) throw new Error('Decision recovery is unavailable');
        if (trigger && !frame.capabilities?.includes('compact')) throw new Error('Compaction is unavailable');
        if (hooksRuntime && !frame.capabilities?.includes('host-hooks')) throw new Error('Host hooks are unavailable');
        const tools = supportsTools ? { mode: mode ?? 'default', ...hostTools({ pleiad_agents: agentRuntime, pleiad_context: contextRuntime,
          pleiad_control: controlRuntime, pleiad_shell: shellRuntime, pleiad_computer: computerRuntime,
          pleiad_browser: browserRuntime && { ...browserRuntime, instructions: browserInstructions } }) } : {};
        if (supportsTools) tools.instructions = [tools.instructions, addedInstructions, botInstructions, visualizeInstructions].filter(Boolean).join('\n\n');
        const settings = frame.capabilities?.includes('settings-sources') ? settingsFor(contextRuntime, hooksRuntime, scanOptions) : {};
        await write({ type: 'open', id: openId, version: VERSION, ...(sessionId ? { sessionId, resume: true } : {}),
          protocol: config.protocol, model: config.model, vision: config.vision, reasoningEffort: effort, ...tools, ...settings, hostHooks: Boolean(hooksRuntime) });
      } else if (internal && frame.type === 'completion' && frame.id === id && !signal?.aborted) {
        emit(frame);
      } else if (!internal && frame.type === 'opened' && frame.id === openId && !turnSent) {
        clearTimeout(timer);
        nativeId = frame.sessionId;
        await emit({ type: 'session', sessionId: nativeId, first: !sessionId, model: config.model });
        if (signal?.aborted) break;
        if (hooksRuntime) hookRunner = createHookRunner(hooksRuntime, {
          base: { cwd, session_id: hostSessionId ?? nativeId }, onRun: run => emit({ type: 'hookRun', ...run }),
        });
        // 札を先に置き、印を打ってから書く（落ちたとき、新しいサーバーがこのターンを拾えるように）。印は子の次の出力（accepted）から
        if (held) {
          bindHolder();
          await new Promise(resolve => setImmediate(resolve));
          held.markTurn();
        }
        await write(trigger ? { type: 'compact', id } : pendingDecision
          ? { type: 'turn.resume', id, requestId: pendingDecision.id } : { type: 'turn', id, prompt: [...notes, prompt].filter(Boolean).join('\n\n') });   // notes = ターン末尾の知らせ（共通の指示が変わったこと。core/prompt-freeze.mjs）
        turnSent = true;
        emit({ type: 'activity', state: 'thinking' });
      } else if (frame.type === 'accepted' && frame.id === id) {
        if (control && !trigger) {
          control.handle = handle;
          control.steerConfirms = true;
          control.steerAttachments = false; // 途中送信は添付を受けない（bot の投稿は本文の [添付] パスだけで渡す。core/bots/dispatch.mjs）
          control.steer = item => {
            if (!item.id || !item.args?.prompt || item.args.attachments?.length || signal?.aborted) return false;
            if (!pendingSteers.has(item.id)) {
              pendingSteers.set(item.id, true);
              void send({ type: 'steer', id: item.id, turnId: id, prompt: item.args.prompt });
            }
            return true;
          };
        }
      } else if (frame.type === 'delivered' && frame.turnId === id) {
        if (frame.id === id) { if (!state.replay) onPromptDelivered?.(frame.messageId); }
        else if (pendingSteers.delete(frame.id)) emit({ type: 'userMessage.delivered', messageId: frame.id, nativeId: frame.messageId }, replayOption());
      } else if (frame.type === 'event' && frame.turnId === id) {
        normalize(frame.event);
        if (state.replay) {
          // 履歴の中で答えが付いたものを外す（答えの無いものだけを、履歴の後に出し直す）
          if (frame.event?.type === 'tool.call.completed') {
            for (const [requestId, pending] of replayed.decisions) if (pending.toolCallId === frame.event.toolCallId) replayed.decisions.delete(requestId);
          }
          if (!DELTA_EVENTS.has(frame.event?.type)) replayed.request = null;
        }
        if (frame.event?.type === 'tool.call.completed') {
          for (const [requestId, toolCallId] of allowed) if (toolCallId === frame.event.toolCallId) allowed.delete(requestId);
          releaseMode();
        }
      } else if (frame.type === 'context' && frame.turnId === id && Number.isFinite(frame.estimatedTokens)) {
        const windowTokens = config.windowTokens ?? frame.estimatedTokensThreshold;
        if (Number.isFinite(windowTokens) && windowTokens > 0) {
          emit({ type: 'contextWindow', usedTokens: frame.estimatedTokens, windowTokens }, replayOption());
        }
        // 履歴の hook.request は、答えを返したか分からない（やり直すと副作用が二重になる）ので動かさない
      } else if (frame.type === 'hook.request' && frame.turnId === id && hookRunner && !state.replay) {
        void replyToHook(hookRunner, frame, hookSignal).catch(() => ({ blocked: true })).then(result => {
          if (!hookSignal.aborted) return send({ type: 'hook.resolve', id: frame.id, turnId: id, ...result });
        });
      } else if ((frame.type === 'accepted' || frame.type === 'error') && modes.has(frame.id)) {
        modes.get(frame.id)(frame.type === 'accepted');
      } else if (frame.type === 'decision.cancel' && frame.turnId === id) {
        replayed.decisions.delete(frame.id);
        decisions.get(frame.id)?.abort();
        if (allowed.delete(frame.id)) releaseMode();
      } else if ((frame.type === 'approval.request' || frame.type === 'interaction.request') && frame.turnId === id && state.replay) {
        replayed.decisions.set(frame.id, frame);
      } else if ((frame.type === 'approval.request' || frame.type === 'interaction.request') && frame.turnId === id && !decisions.has(frame.id)) {
        present(frame, pendingDecision?.id === frame.id);
      } else if (frame.type === 'model.request' && frame.turnId === id && state.replay) {
        replayed.request = frame;
      } else if (frame.type === 'model.request' && frame.turnId === id && !requests.has(frame.id)) {
        const request = new AbortController();
        requests.set(frame.id, request);
        void relayModel(frame, config, getKey, write, request.signal, managedStop).catch(error => {
          if (config.chatGpt && !request.signal.aborted) protocolError = error.message;
          if (config.managed && !request.signal.aborted && !signal?.aborted) {
            if (error instanceof PlusModelError) managedStop(error);
            else if (error instanceof PlusError && (error.status === 402 || error.status === 403 || error.status === 429)) {
              managedStop({ status: error.status, code: error.code });
            }
          }
          if (!request.signal.aborted) return send({ type: 'model.error', id: frame.id });
        }).finally(() => requests.delete(frame.id));
      } else if (frame.type === 'model.cancel') {
        if (replayed.request?.id === frame.id) replayed.request = null;
        requests.get(frame.id)?.abort();
      } else if (frame.type === 'finished' && frame.turnId === id) {
        outcome = ({ ok: 'ok', duplicate: 'ok', aborted: 'aborted' })[frame.outcome] ?? 'error';
        if (outcome === 'error') {
          const { accounts } = await config.chatGpt?.chatGptSession.status().catch(() => ({})) ?? {};
          if (accounts?.some(row => row.id === config.registration && row.limited)) {
            protocolError = t('chatgpt.limitTurn');
          } else {
            protocolError ??= 'Pleiad Agent could not complete the turn';
          }
        }
        break;
      } else if (frame.type === 'error' && pendingSteers.delete(frame.id)) {
        emit({ type: 'userMessage.dropped', messageId: frame.id }, replayOption());
      } else if ((frame.type === 'error' && [id, openId].includes(frame.id)) || frame.type === 'fatal') {
        protocolError = 'Pleiad Agent rejected the request';
        break;
      }
    }
  } catch (error) {
    protocolError = error instanceof Error && !child ? error.message : 'Pleiad Agent connection failed';
  } finally {
    clearTimeout(timer);
    clearTimeout(stopTimer);
    signal?.removeEventListener('abort', abort);
    hooks.abort();
    for (const request of requests.values()) request.abort();
    for (const decision of decisions.values()) decision.abort();
    for (const settle of modes.values()) settle(false);
    if (control) { control.steer = null; control.steerConfirms = false; control.steerAttachments = true; if (control.handle === handle) control.handle = null; }
    normalize.release?.();
    // ターンが終わった子は、付け直す対象から外してから止める
    held?.endTurn();
    if (control && held) { control.holder = null; control.backendCard = null; }
    if (child) {
      if (!held?.exited) child.stdin.end();
      const reap = setTimeout(() => child.kill(), 3000);
      await closed;
      clearTimeout(reap);
    }
    for (const messageId of pendingSteers.keys()) emit({ type: 'userMessage.dropped', messageId, unknown: outcome === 'error' });
    active.delete(conversation);
    if (signal?.aborted) outcome = 'aborted';
    else if (exit !== 0) outcome = 'error';
    emit({ type: 'turnResult', outcome, ...(nativeId ? { sessionId: nativeId } : {}),
      ...(outcome === 'error' ? { error: protocolError ?? 'Pleiad Agent exited before completing the turn' } : {}),
      ...(outcome === 'error' && stopCode ? { code: stopCode } : {}) });
  }
}

async function resolveDecision(frame, { sessionId, askPermission, signal, restoring }) {
  if (!sessionId || signal.aborted || typeof askPermission !== 'function') return { allow: false };
  const question = frame.type === 'interaction.request';
  const questions = question ? interactionQuestions(frame, [['approved', t('ui:chat.approval.allow')], ['denied', t('ui:chat.approval.deny')]]) : null;
  if (question && !questions.length) return { allow: false };
  const field = editableField(frame.toolName);
  const canAlways = !question && (field !== null || frame.toolName === 'Edit');
  const granted = canAlways ? (await get(sessionId)).pleiadAgentAlwaysAllow ?? [] : [];
  if (!restoring && granted.includes(frame.toolName)) return { allow: !signal.aborted };
  const answer = await askPermission({ sessionId, signal, toolName: frame.toolName, title: frame.summary,
    toolUseID: frame.id, input: question ? { questions } : frame.input, canAlways,
    kind: question ? 'question' : 'tool', questions, editableField: field });
  if (signal.aborted || !answer?.allow) return { allow: false };
  if (answer.always && canAlways) await setSessionData(sessionId, 'pleiadAgentAlwaysAllow', [...new Set([...granted, frame.toolName])], { durable: true });
  if (question) {
    return { allow: true, answers: Object.fromEntries(questions.filter(q => Object.hasOwn(answer.answers ?? {}, q.question))
      .map(q => [q.id, answer.answers[q.question]])) };
  }
  return { allow: true, ...(field && typeof answer.editedInput === 'string' ? { [field]: answer.editedInput } : {}) };
}

export const backend = {
  id: 'pleiad-agent',
  label: 'Pleiad Agent',
  defaultConnectionLabel: 'Pleiad Plus',
  chatGptConnection: true,
  capabilities: CAPABILITY_STATES[ID],
  traits: AGENT_TRAITS[ID],
  internalCallSettings: ({ model, effort }) => ({ model, effort }),
  async internalTurn({ prompt, model, effort, cwd, endpoint, signal, billing }) {
    let completion, failure, managedFailure;
    const onManagedError = error => { managedFailure ??= error; };
    await runTurn({ prompt, model, effort, cwd: cwd || os.tmpdir(), endpoint, signal: { signal }, internal: true, billing, onManagedError, emit(frame) {
      if (frame.type === 'completion') completion = { text: frame.text, usage: frame.usage };
      if (frame.type === 'turnResult' && frame.outcome === 'error') failure = frame.error;
    } });
    if (signal?.aborted) return { ...completion, aborted: true };
    if (failure || !completion) {
      if (managedFailure instanceof PlusModelError) throw managedFailure;
      const err = new Error(failure ?? 'Pleiad Agent returned no completion');
      if (managedFailure?.code != null) err.code = managedFailure.code;
      if (managedFailure?.status != null) err.status = managedFailure.status;
      // Plus が断った（402/403/429 + 課金のコード）印。記憶の整理はこの印だけで「払い先が理由の止まり」と決める（ほかの backend の 429 とは区別する）
      if (managedFailure) err.plusStop = true;
      throw err;
    }
    return completion;
  },
  async suggestNext(args) {
    const result = await backend.internalTurn(args);
    return result.aborted ? null : result.text;
  },
  // 選べるのは 3 つ。キーは CLI のモード名のまま。外した auto・acceptEdits・readonly の会話は aliases で近いものへ寄せる（core/modes.mjs の knownMode）。
  // 何も選んでいない会話は、ほかのエージェントと同じく全部許可（bypass）から始める（web/mode-defaults.mjs の defaultModeOf が、
  // 印が無ければ範囲が全部で聞かないモードを選ぶ）。印（isDefault）は前の版と同じくクラウドのホストの bypass にだけ付ける。
  // 前の版の既定（印 → default → 先頭。PC のホストは毎回確認）は、一度きりの移行が今までの利用者に書き残す（core/prefs-migrations.mjs）
  modes: () => ({
    default: { label: t('pleiadAgent.modes.ask'), short: t('pleiadAgent.modes.askShort'), note: t('pleiadAgent.modes.askNote'),
      scope: 'workspace', autonomy: 'ask', enforced: false, aliases: ['auto', 'acceptEdits'] },
    plan: { label: t('pleiadAgent.modes.readOnly'), short: t('pleiadAgent.modes.readOnlyShort'), note: t('pleiadAgent.modes.readOnlyNote'),
      scope: 'readonly', autonomy: 'ask', enforced: true, aliases: ['readonly'] },
    bypass: { label: t('pleiadAgent.modes.allowAll'), short: t('pleiadAgent.modes.allowAllShort'), note: t('pleiadAgent.modes.allowAllNote'),
      scope: 'full', autonomy: 'never', enforced: false, ...(managedBackendIds ? { isDefault: true } : {}) },
  }),
  async setModeLive(handle, mode) { return await handle?.setMode?.(mode) === true; },
  models: async () => {
    const config = !managedBackendIds && modelSettings();
    return config ? { [config.model]: { label: config.model, efforts: ['minimal', 'low', 'medium', 'high'] } }
      : await plus?.models().catch(() => ({})) ?? {};
  },
  async listSessions({ limit = 100 } = {}) {
    const cli = cliPath();
    if (!cli) return [];
    const { listHistory } = await adapter(cli, 'history');
    return listHistory({ homeDir, limit });
  },
  async getSession(sessionId) {
    const { meta } = (await readAgentHistory(sessionId)) ?? {};
    return meta ? { ...meta, lastModified: meta.updatedAt } : null;
  },
  async getMessages(sessionId) {
    return historyMessages((await readAgentHistory(sessionId))?.messages ?? []);
  },
  async getPendingDecision(sessionId) {
    const cli = cliPath();
    if (!cli) return null;
    const { readPendingDecision } = await adapter(cli, 'history');
    return readPendingDecision?.({ homeDir, sessionId }) ?? null;
  },
  attachHost(host) {
    resolveKey = host.pleiadAgentModelKey;
    plus = host.pleiadAgentPlus;
  },
  forkBefore: true,
  rewindFirst: true,
  async fork(sessionId, { beforeMessageId, upToMessageId, title } = {}) {
    const { forkHistory } = await adapter(cliPath(), 'history');
    return forkHistory({ homeDir, sessionId, before: beforeMessageId, through: upToMessageId, title });
  },
  async rewind(sessionId, { beforeMessageId } = {}) {
    const { rewindHistory } = await adapter(cliPath(), 'history');
    return rewindHistory({ homeDir, sessionId, before: beforeMessageId });
  },
  compact: runTurn,
  runTurn,
  // 付け直し（無停止の更新。acp-held.mjs）: 保持役が持つ走っているターンの続きを受ける。card は runTurn が札に置いた分（control.backendCard）、
  // source は保持役の子（core/adopt.mjs の holderSource）。印から ack までは記録を読み直して状態を作り、答えの無い承認の出し直しと
  // model.retry（モデルの応答の取り直し）を出してから、続きを普通に流す
  adoptTurn: args => runTurn(args, { source: args.source, card: args.card }),
};
