import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { cliCommand, spawnCli } from '../cli-installation.mjs';
import { t, agentT } from '../i18n.mjs';
import { readAccountQuotas } from '../usage.mjs';
import { createLoginWatch, loginTimeoutError } from '../auth/login-watch.mjs';
import { BROWSER_SERVER } from '../browser-bridge.mjs';
import { CONTROL_SERVER } from '../ops/surfaces/mcp.mjs';
import { SHELL_SERVER } from '../shell-bridge.mjs';
import { COMPUTER_SERVER, computerPrompt } from './computer-delivery.mjs';
import * as store from '../store.mjs';
import { conversation } from '../conversations.mjs';
import { undelivered } from './undelivered.mjs';
import { createCopilotMapper } from './copilot-normalize.mjs';
import { createAcpSteer, PROTOCOL_REJECT_CODES } from './acp-steer.mjs';
import { createHeldAcp, heldAcpPlan } from './acp-held.mjs';
import { createAcpCloseTracker } from './acp-close-tracker.mjs';
import { CAPABILITY_STATES, AGENT_TRAITS } from './agent-marks.mjs';
import { WIRE_DETAIL } from './acp-error.mjs';
import { prepareCopilotAccount, readCopilotCredential } from './copilot-accounts.mjs';
import { listCopilotSubagents, getCopilotSubagentMessages, getCopilotSubagentOrigin, getCopilotSubagentState, getCopilotSubagentSummary } from './copilot-subagents.mjs';
import { copilotHome, COPILOT_INTERNAL_ARGS, prepareCopilotInternalHome, promptUsage, removeHome, sweepInternal } from './copilot-internal.mjs';

/** 札（backendCard）に入れる発言の本文の上限（バイト）。超えたら人に書いた分だけにして、写しは人に書いた分で組み立てる */
const CARD_TEXT_MAX = 16 * 1024;

// i18n-dynamic: copilot.errors.modelUnavailable
// i18n-dynamic: copilot.errors.effortUnavailable
// i18n-dynamic: copilot.errors.modeUnavailable
// i18n-dynamic: copilot.errors.loginRequired
// i18n-dynamic: copilot.errors.selectionUnavailable
// i18n-dynamic: copilot.errors.modelsUnavailable
const fail = (key, values = {}) => Object.assign(new Error(t(`copilot.errors.${key}`, values)), {});

const abortError = () => Object.assign(new Error('Copilot turn cancelled'), { aborted: true });
const isAuthError = error => error?.authRequired === true || (!error?.[WIRE_DETAIL] && /auth|credential|login|unauthorized/i.test(String(error?.message ?? '')));
const LOGIN_TIMEOUT_MS = Number(process.env.PLEIAD_COPILOT_LOGIN_MS ?? 10 * 60_000);
const LOGIN_POLL_MS = Number(process.env.PLEIAD_COPILOT_POLL_MS ?? 3_000);

// Copilot CLI 1.0.129 の ACP のモードは configOptions の 2 つ（mode と allow_all）で決まる。
// mode: agent / plan / autopilot（値は ACP の session-modes の URL）。allow_all: off（Manual）/ auto（Assisted）/ on（Allow All）
const SESSION_MODE_URL = {
  agent: 'https://agentclientprotocol.com/protocol/session-modes#agent',
  plan: 'https://agentclientprotocol.com/protocol/session-modes#plan',
  autopilot: 'https://agentclientprotocol.com/protocol/session-modes#autopilot',
};
const COPILOT_MODES = {
  ask: { mode: 'agent', allowAll: 'off' },
  auto: { mode: 'agent', allowAll: 'auto' },
  plan: { mode: 'plan', allowAll: 'off' },
  bypass: { mode: 'agent', allowAll: 'on' },
};
const modes = () => ({
  ask: { label: t('modes.ask'), note: t('copilot.modes.askNote'), scope: 'workspace', autonomy: 'ask', enforced: false },
  auto: { label: t('copilot.modes.auto'), note: t('copilot.modes.autoNote'), scope: 'full', autonomy: 'judge', enforced: false },
  plan: { label: t('modes.plan'), note: t('copilot.modes.planNote'), scope: 'readonly', autonomy: 'ask', enforced: false },
  bypass: { label: 'Bypass', note: t('copilot.modes.bypassNote'), scope: 'full', autonomy: 'never', enforced: false },
});

/** エージェントのシェルを切るときに --excluded-tools へ渡す内蔵ツールの名前（copilot help の Shell tools。1.0.129） */
// write_bash・write_powershell は公式の表にあるが 1.0.129 の --excluded-tools は知らない名前として Info を出すので渡さない（copilot-internal.mjs と同じ）
const COPILOT_SHELL_TOOLS = ['bash', 'powershell', 'list_bash', 'list_powershell', 'read_bash', 'read_powershell', 'stop_bash', 'stop_powershell'];

/** ACP select の選択肢（入れ子のグループを含む）を平坦にして value だけを返す */
const choices = (values) => (values ?? []).flatMap(v => Array.isArray(v?.options) ? choices(v.options) : (typeof v?.value === 'string' && v.value ? [v.value] : []));
const entriesOf = (values) => (values ?? []).flatMap(v => Array.isArray(v?.options) ? entriesOf(v.options) : (typeof v?.value === 'string' && v.value ? [v] : []));
/** configOptions から 1 つの設定（id か category）。無ければ null、重複したら例外 */
function settingOf(options, id, category) {
  const found = (options ?? []).filter(o => o?.id === id || o?.category === category);
  if (found.length !== 1 || typeof found[0].id !== 'string' || !found[0].id) return null;
  return found[0];
}

/**
 * 互換の接続先（BYOK）につなぐ環境変数（Copilot CLI 1.0.129: COPILOT_PROVIDER_*・COPILOT_MODEL）。
 * OpenAI Chat Completions 互換だけ（{baseUrl}/chat/completions へ送る）。鍵は値を環境変数でだけ渡し、ファイルには書かない。
 * 鍵を要らない接続先は鍵を渡さない（Authorization を付けずに送る）。BYOK の会話は保存済みの providers.json を使わない
 */
export function endpointEnv(endpoint, model = '') {
  if (endpoint?.kind !== 'openai-chat-completions' || !endpoint.baseUrl || !endpoint.roles?.main) throw new Error(t('accounts.badBackend'));
  const tokens = Number(endpoint.options?.contextTokens);
  return {
    COPILOT_PROVIDER_BASE_URL: endpoint.baseUrl, COPILOT_PROVIDER_TYPE: 'openai', COPILOT_PROVIDER_WIRE_API: 'completions',
    COPILOT_MODEL: model || endpoint.roles.main,
    ...(endpoint.key && endpoint.auth !== 'none' ? { COPILOT_PROVIDER_API_KEY: endpoint.key } : {}),
    ...(Number.isInteger(tokens) && tokens > 0 ? { COPILOT_PROVIDER_MAX_PROMPT_TOKENS: String(tokens) } : {}),
  };
}

/**
 * 接続先の環境変数を、起動する環境へ重ねる。接続先を使う起動では、引き継いだ COPILOT_PROVIDER_*・COPILOT_MODEL を先にすべて外す
 * （別のサービスの COPILOT_PROVIDER_API_KEY が、鍵の無い接続先へ送られないように）。接続先が無ければ重ねるだけ
 */
export function mergeEndpointEnv(env, extra) {
  const merged = { ...env };
  if (extra && Object.hasOwn(extra, 'COPILOT_PROVIDER_BASE_URL')) {
    for (const key of Object.keys(merged)) if (key.startsWith('COPILOT_PROVIDER_') || key === 'COPILOT_MODEL') delete merged[key];
  }
  return Object.assign(merged, extra ?? {});
}

/**
 * 自動圧縮の閾値（トークン数）を窓に対する割合にして渡す（COPILOT_BACKGROUND_COMPACTION_THRESHOLD。割合・既定 0.8。1.0.129）。
 * 窓が分からない・閾値が窓以上（0.95 の COPILOT_BUFFER_EXHAUSTION_THRESHOLD と並ぶ）なら何も渡さず、CLI の既定に任せる
 */
export function compactEnv(threshold, windowTokens) {
  if (!Number.isFinite(threshold) || threshold <= 0 || !Number.isFinite(windowTokens) || windowTokens <= 0) return {};
  const ratio = Math.round(threshold / windowTokens * 1000) / 1000;
  if (ratio < 0.01 || ratio >= 0.95) return {};
  return { COPILOT_BACKGROUND_COMPACTION_THRESHOLD: String(ratio) };
}

/** accountScope は会話アカウント（core/agent-accounts.mjs）の置き場と環境（copilot-accounts.mjs）。無ければ本人の ~/.copilot と今の環境 */
export function createCopilotBackend({ Acp = null, command = () => cliCommand('copilot'), dataDir = store.dataDir, cancelGraceMs = 2000, accountScope = null } = {}) {
  const dataPath = () => path.resolve(typeof dataDir === 'function' ? dataDir() : dataDir);
  const homeDir = () => accountScope?.dir ?? copilotHome();
  const baseEnv = () => accountScope?.env ?? process.env;
  const scopedBackends = new Map();
  const cache = new Map(), rows = new Map(), active = new Map(), queues = new Map();
  const contextWindows = new Map();   // モデル（と接続先）ごとに、直近のターンで見えた窓（usage_update の size）
  const historyCloses = createAcpCloseTracker({ label: 'copilot' });
  const metadataQueue = Symbol('metadata');
  function remember(id, mapper) {
    cache.delete(id); cache.set(id, mapper);
    while (cache.size > 16) cache.delete(cache.keys().next().value);
  }
  function serial(key, fn) {
    const job = (queues.get(key) ?? Promise.resolve()).then(fn);
    const tail = job.catch(() => {}); queues.set(key, tail);
    tail.finally(() => { if (queues.get(key) === tail) queues.delete(key); });
    return job;
  }
  function argv() {
    const value = command();
    if (!value) throw Object.assign(new Error(t('copilot.errors.notInstalled')), { code: 'NOT_INSTALLED' });
    return value;
  }
  const envForScope = () => ({ ...baseEnv(), COPILOT_AUTO_UPDATE: 'false' });
  const denyPermission = async (method, params) => {
    if (method !== 'session/request_permission') throw Object.assign(new Error('Unsupported ACP client request'), { code: -32601 });
    const deny = params?.options?.find(o => o.kind === 'reject_once') ?? params?.options?.find(o => o.kind === 'reject_always');
    return { outcome: typeof deny?.optionId === 'string' ? { outcome: 'selected', optionId: deny.optionId } : { outcome: 'cancelled' } };
  };
  async function openClient(cwd, args = [], handlers = {}, extraEnv = null, { held = null, adopt = null } = {}) {
    const Client = Acp ?? (await import('./copilot-acp.mjs')).CopilotAcp;
    const client = new Client({ command: argv(), args, cwd: path.resolve(cwd), env: mergeEndpointEnv(envForScope(), extraEnv), ...handlers, held, adopt,
      onRequest: handlers.onRequest ?? denyPermission });
    try { await client.start(); return client; } catch (error) { await client.close().catch(() => {}); throw error; }
  }
  async function cwdFor(id) {
    if (rows.has(id)) return rows.get(id).cwd;
    for (const [hostId, meta] of Object.entries(await store.getAll())) {
      if (meta.backend !== 'copilot') continue;
      if (hostId === id && meta.cwd) return meta.cwd;
      const record = await conversation(hostId);
      if (record?.backend === 'copilot' && (record.nativeId === id || record.segments?.some(s => s.backend === 'copilot' && s.nativeId === id))) return meta.cwd ?? record.info?.cwd ?? null;
    }
    return null;
  }

  /** モデルと思考の強さを configOptions で選ぶ。選択肢に無い名前・段は送らずに断る */
  async function applySelection(client, sessionId, state, model, effort) {
    let latest = state;
    const modelOpt = settingOf(latest?.configOptions, 'model', 'model');
    if (!modelOpt) throw fail('selectionUnavailable');
    if (model) {
      if (!choices(modelOpt.options).includes(model)) throw fail('modelUnavailable', { model });
      if (modelOpt.currentValue !== model) latest = await client.call('session/set_config_option', { sessionId, configId: modelOpt.id, value: model });
      if (settingOf(latest?.configOptions, 'model', 'model')?.currentValue !== model) throw fail('modelUnavailable', { model });
    }
    if (effort) {
      const effortOpt = settingOf(latest?.configOptions, 'reasoning_effort', 'thought_level');
      if (!effortOpt || !choices(effortOpt.options).includes(effort)) throw fail('effortUnavailable', { effort });
      if (effortOpt.currentValue !== effort) latest = await client.call('session/set_config_option', { sessionId, configId: effortOpt.id, value: effort });
      if (settingOf(latest?.configOptions, 'reasoning_effort', 'thought_level')?.currentValue !== effort) throw fail('effortUnavailable', { effort });
    }
    return latest;
  }
  /** Pleiad の承認モードを Copilot の mode と allow_all に写して送る（走っているターンの途中でも効く） */
  async function applyMode(client, sessionId, state, mode) {
    const wanted = COPILOT_MODES[mode];
    if (!wanted) throw fail('modeUnavailable');
    const modeOpt = settingOf(state?.configOptions, 'mode', 'mode');
    const modeValue = (() => {
      const values = choices(modeOpt?.options);
      return values.find(v => v === SESSION_MODE_URL[wanted.mode]) ?? values.find(v => typeof v === 'string' && v.endsWith(`#${wanted.mode}`)) ?? SESSION_MODE_URL[wanted.mode];
    })();
    let latest = await client.call('session/set_config_option', { sessionId, configId: modeOpt?.id ?? 'mode', value: modeValue });
    const modeActual = settingOf(latest?.configOptions, 'mode', 'mode')?.currentValue;
    if (typeof modeActual === 'string' && modeActual !== modeValue && !modeActual.endsWith(`#${wanted.mode}`)) throw fail('modeUnavailable');
    const permOpt = settingOf(latest?.configOptions, 'allow_all', 'permissions');
    if (permOpt) {
      if (!choices(permOpt.options).includes(wanted.allowAll)) throw fail('modeUnavailable');
      latest = await client.call('session/set_config_option', { sessionId, configId: permOpt.id, value: wanted.allowAll });
      if (settingOf(latest?.configOptions, 'allow_all', 'permissions')?.currentValue !== wanted.allowAll) throw fail('modeUnavailable');
    } else if (wanted.allowAll !== 'off') throw fail('modeUnavailable');
    return latest;
  }
  const currentModel = state => settingOf(state?.configOptions, 'model', 'model')?.currentValue ?? null;

  // モデルの一覧（と、モデルごとの思考の強さ）は ACP の session/new が返す configOptions から読む。
  // 起動に秒かかるので、直近の値と取りかけを分け合う（grok.mjs と同じ形）。一覧は場所の設定で変わりうるので置き場（cwd）ごとに覚える
  const modelsTtlMs = () => { const v = Number(process.env.PLEIAD_COPILOT_MODELS_TTL_MS); return Number.isFinite(v) ? v : 300_000; };
  const modelsCache = new Map(), modelsFetch = new Map();
  async function fetchModels(cwd) {
    return serial(metadataQueue, async () => {
      let client = null, sessionId = null;
      try {
        client = await openClient(cwd).catch(error => { throw isAuthError(error) ? fail('loginRequired') : error; });
        const state = await client.call('session/new', { cwd, mcpServers: [] });
        sessionId = typeof state?.sessionId === 'string' ? state.sessionId : null;
        if (!sessionId) throw fail('modelsUnavailable');
        const modelOpt = settingOf(state?.configOptions, 'model', 'model');
        if (!modelOpt) throw fail('modelsUnavailable');
        const list = [], seen = new Set();
        for (const opt of entriesOf(modelOpt.options)) {
          if (seen.has(opt.value)) continue;
          seen.add(opt.value);
          list.push({ id: opt.value, label: typeof opt.name === 'string' && opt.name.trim() ? opt.name : opt.value, note: typeof opt.description === 'string' ? opt.description : '' });
        }
        if (!list.length) throw fail('modelsUnavailable');
        const current = typeof modelOpt.currentValue === 'string' && seen.has(modelOpt.currentValue) ? modelOpt.currentValue : null;
        const efforts = new Map();
        const noteEffort = (id, options) => {
          if (typeof id !== 'string') return;
          const opt = settingOf(options, 'reasoning_effort', 'thought_level');
          const values = opt ? [...new Set(choices(opt.options))] : [];
          efforts.set(id, { efforts: values, defaultEffort: opt && values.includes(opt.currentValue) ? opt.currentValue : null });
        };
        noteEffort(current, state.configOptions);
        for (const model of list) {
          if (efforts.has(model.id)) continue;
          try {
            const result = await client.call('session/set_config_option', { sessionId, configId: modelOpt.id, value: model.id });
            noteEffort(model.id, result?.configOptions);
          } catch { efforts.set(model.id, { efforts: [], defaultEffort: null }); }
        }
        const shape = id => efforts.get(id) ?? { efforts: [], defaultEffort: null };
        const out = { '': { label: t('models.default'), note: list.find(m => m.id === current)?.label ?? '', ...(current ? { resolvesTo: current, ...shape(current) } : {}) } };
        for (const model of list) out[model.id] = { label: model.label, note: model.note, ...shape(model.id) };
        return out;
      } catch (error) {
        throw isAuthError(error) ? fail('loginRequired') : error;
      } finally {
        if (client) await client.close().catch(() => {});
        // 一覧を読むためだけに作ったセッションの置き場を消す（利用者の ~/.copilot に残さない）
        if (sessionId) await fs.promises.rm(path.join(homeDir(), 'session-state', sessionId), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {}); // wait: CLI の子が閉じた直後の EBUSY をやり直す
      }
    });
  }
  // ログインの案内が同時に走らないよう掴む旗と、待っている見張りをやめる口（authCancel）
  let pendingAuth = null;
  const loginWatch = createLoginWatch('Copilot');

  const api = {
    id: 'copilot', label: 'Copilot CLI', get description() { return t('copilot.description'); },
    capabilities: CAPABILITY_STATES.copilot,
    traits: AGENT_TRAITS.copilot,
    // 子は <COPILOT_HOME>/session-state/<id>/events.jsonl の subagent.* の出来事から読むので、委譲を呼ぶツール名は申告しない（契約: contract.mjs の checkBackendShape）
    subagentToolsAbsent: 'events.jsonl の subagent.started・completed から子を読むので、ツール名では見分けない', // i18n-ignore: 契約の申告の理由（開発者向け）
    modes,
    get activeCount() { return active.size; },
    async shutdown() {
      await historyCloses.shutdown();
      await Promise.allSettled([...scopedBackends.values()].map(backend => backend.shutdown?.()));
    },
    // ---- 会話アカウント（置き場ごとの COPILOT_HOME。copilot-accounts.mjs）----
    async forAccount(account) {
      const { dir, env } = await prepareCopilotAccount(account, dataPath());
      const key = path.resolve(dir);
      if (!scopedBackends.has(key)) scopedBackends.set(key, createCopilotBackend({ Acp, command, dataDir, cancelGraceMs, accountScope: { ...account, dir, env } }));
      return scopedBackends.get(key);
    },
    async accountStatus({ account }) {
      await prepareCopilotAccount(account, dataPath(), { allowUnauthenticated: true });
      const credential = await readCopilotCredential(account, dataPath());
      return { hasCredential: Boolean(credential), ...(credential ? { label: account.name || t('copilot.auth.account') } : {}) };
    },
    /**
     * `copilot login --device-code` をこの置き場の COPILOT_HOME で走らせ、画面の案内（URL とコード）を auth イベントで出して、
     * 終わるのを待つ。ブラウザーでの承認は利用者が行う。終わったら config.json のログインを台帳へ返す
     */
    async accountLogin({ account, emit, signal }) {
      const scope = await prepareCopilotAccount(account, dataPath(), { login: true, allowUnauthenticated: true });
      await runDeviceLogin(scope.env, { emit, signal });
      const credential = await readCopilotCredential(account, dataPath());
      if (!credential) throw new Error(t('accounts.backend.loginNoCredential', { agent: 'Copilot CLI' }));
      emit?.({ type: 'auth', phase: 'done', message: t('copilot.auth.loggedIn') });
      return { credential, label: account.name || t('copilot.auth.account') };
    },
    async accountRemove({ account }) {
      const key = path.resolve(account.dir);
      const scoped = scopedBackends.get(key);
      if (scoped) {
        if (scoped.activeCount) throw new Error(t('accounts.backend.inUse', { agent: 'Copilot CLI' }));
        await scoped.shutdown?.();
        scopedBackends.delete(key);
      }
    },
    // ---- 子エージェント（ACP は公開しない。CLI が書く events.jsonl から読む。copilot-subagents.mjs）----
    async listSubagents(sessionId) { return listCopilotSubagents({ home: homeDir(), sessionId }); },
    async getSubagentMessages(sessionId, agentId, { limit = 200 } = {}) { return getCopilotSubagentMessages({ home: homeDir(), sessionId, agentId, limit }); },
    async getSubagentOrigin(sessionId, agentId) { return getCopilotSubagentOrigin({ home: homeDir(), sessionId, agentId }); },
    async getSubagentState(sessionId, agentId) { return getCopilotSubagentState({ home: homeDir(), sessionId, agentId }); },
    async getSubagentSummary(sessionId, agentId) { return getCopilotSubagentSummary({ home: homeDir(), sessionId, agentId }); },
    async models(cwd = process.cwd(), { refresh = false } = {}) {
      const key = path.resolve(cwd);
      const hit = modelsCache.get(key);
      if (!refresh && hit && Date.now() - hit.at < modelsTtlMs()) return hit.value;
      if (!modelsFetch.has(key)) {
        modelsFetch.set(key, fetchModels(key)
          .then(value => { modelsCache.set(key, { value, at: Date.now() }); return value; })
          .finally(() => modelsFetch.delete(key)));
      }
      return modelsFetch.get(key);
    },
    async warmModels(cwd = process.cwd()) { await models(cwd); },
    async listSessions({ cwd } = {}) {
      if (cwd && command()) {
        const client = await openClient(cwd).catch(() => null);
        if (client) try {
          const result = await client.call('session/list', { cwd: path.resolve(cwd) });
          for (const s of result?.sessions ?? []) if (typeof s.sessionId === 'string') rows.set(s.sessionId, { sessionId: s.sessionId, cwd: s.cwd ?? path.resolve(cwd), title: s.title ?? null, createdAt: null, lastModified: s.updatedAt ? Date.parse(s.updatedAt) : null });
        } finally { await client.close(); }
      }
      return [...rows.values()].filter(s => !cwd || s.cwd === path.resolve(cwd)).map(s => ({ ...s }));
    },
    async getSession(id) {
      if (rows.has(id)) return { ...rows.get(id) };
      const cwd = await cwdFor(id);
      return cwd ? { sessionId: id, cwd, title: null, createdAt: null, lastModified: null } : null;
    },
    // options.timing: 読み方の印（core/load-timing.mjs。read.cache = メモリの写し、read.cli = CLI を起こして session/load）
    async getMessages(id, options) {
      if (cache.has(id)) { options?.timing?.('read.cache', 0); return cache.get(id).messages(); }
      const cwd = await cwdFor(id);
      if (!cwd || !command()) return [];
      return serial(id, async () => {
        if (cache.has(id)) { options?.timing?.('read.cache', 0); return cache.get(id).messages(); }
        const mapper = createCopilotMapper(id);
        const reading = performance.now();
        let client, finishClose;
        try {
          await historyCloses.wait(id);
          client = await openClient(cwd, [], { onUpdate: p => { if (p.sessionId === id) mapper.accept(p.update); } });
          finishClose = historyCloses.begin(id, client);
          await client.call('session/load', { sessionId: id, cwd, mcpServers: [] });
          remember(id, mapper); return mapper.messages();
        } catch { return []; } // The common conversation keeps its persisted transcript.
        finally { finishClose?.(); options?.timing?.('read.cli', performance.now() - reading); }
      });
    },
    // adopt は付け直し（{ source, card }。adoptTurn だけが渡す）。無ければ普通のターン（保持役に載せるかは acp-held.mjs の heldAcpPlan が決める）
    async runTurn(args, adopt = null) {
      return serial(args.sessionId ?? Symbol('new'), async () => {
        const { emit, onPromptDelivered, control } = args;
        const hostSignal = args.signal?.signal ?? args.signal;
        const local = new AbortController();
        let client, closePromise, sessionId = args.sessionId ?? null, mapper, prompting = false, sent = false, fatal = null, closing = false, watchdog, steered = null;
        // 保持役（無停止の更新 段 2b）: 子を載せたターンだけ
        let held = null, promptId = null, replaying = false, sentText = '', shownText = '';
        const closeClient = () => closePromise ??= Promise.resolve().then(() => client.close());
        let forceReject;
        const stopped = new Promise((_, reject) => { forceReject = reject; }); stopped.catch(() => {});
        const stop = error => {
          if (error && !fatal) fatal = error;
          local.abort();
          try { if (client && sessionId) client.notify('session/cancel', { sessionId }); } catch {}
          if (prompting && !watchdog) watchdog = setTimeout(() => { forceReject(fatal ?? abortError()); void closeClient().catch(() => {}); }, cancelGraceMs);
          else if (!prompting && client) void closeClient().catch(() => {});
        };
        const onAbort = () => stop();
        hostSignal?.addEventListener('abort', onAbort, { once: true });
        if (hostSignal?.aborted) local.abort();
        const check = () => { if (fatal) throw fatal; if (local.signal.aborted) throw abortError(); };
        // 付け直しの再生（印から ack まで）は画面へ流さない（server の makeEmit が状態だけ作る）
        let resolvedModel = '';
        const windowKey = () => args.endpoint ? `endpoint:${args.endpoint.id ?? ''}:${resolvedModel}` : `model:${resolvedModel}`;
        const mapEmit = event => {
          if (event.type === 'contextWindow' && resolvedModel) {
            contextWindows.set(windowKey(), event.windowTokens);
            event = { ...event, model: resolvedModel };
          }
          emit(event, replaying ? { replay: true } : undefined);
        };
        const backendCard = () => ({ held: true, copilot: { promptId, sessionId,
          sent: Buffer.byteLength(sentText) <= CARD_TEXT_MAX ? sentText : null,
          shown: Buffer.byteLength(shownText) <= CARD_TEXT_MAX ? shownText : null,
          prompts: client?.pendingPromptIds?.() ?? [] } });
        const bindHolder = () => {
          if (!control || !held) return;
          control.holder = { label: card => held.label(card) };
          control.backendCard = backendCard;
          control.touch?.();
        };
        let error = null, outcome = 'ok';
        try {
          check();
          if (!adopt) emit({ type: 'activity', state: 'preparing' });
          const cwd = path.resolve(args.cwd ?? (sessionId && await cwdFor(sessionId)) ?? process.cwd());
          const model = typeof args.model === 'string' && args.model ? args.model : '';
          const effort = typeof args.effort === 'string' && args.effort ? args.effort : '';
          let extraEnv = { ...(args.browserEnv ?? {}), ...(args.controlRuntime?.env ?? {}), ...(args.secretsRuntime?.env ?? {}) };
          if (args.endpoint) extraEnv = { ...extraEnv, ...endpointEnv(args.endpoint, model) };
          // 委譲の子の自動圧縮の閾値（トークン数）→ 窓に対する割合。窓が分からない（初回で、接続先も宣言していない）ターンは何も渡さない
          // 再起動の直後は contextWindows が空なので、会話に保存した窓（前のターンの終わりに測ったもの）を、同じモデル・接続先のときだけ使う
          const saved = args.savedContextWindow;
          resolvedModel = args.endpoint ? extraEnv.COPILOT_MODEL : model;
          // 圧縮率は起動時に必要。公式でモデル未指定の再開時だけ、保存値を使う前に ACP で今のモデルを確かめる。
          if (!adopt && !args.endpoint && !model && sessionId && args.autoCompactThreshold && saved?.model && !saved.endpoint) {
            await historyCloses.wait(sessionId);
            const probe = await openClient(cwd, [], { onUpdate: () => {} }).catch(() => null);
            if (probe) try {
              const state = await probe.call('session/load', { sessionId, cwd, mcpServers: [] });
              resolvedModel = currentModel(state);
            } catch { /* 確認できなければ CLI の既定に任せる */ }
            finally { await probe.close().catch(() => {}); }
            check();
          }
          const savedTokens = resolvedModel && saved?.model === resolvedModel && (saved.endpoint ?? '') === (args.endpoint?.id ?? '') && Number.isFinite(saved.windowTokens) && saved.windowTokens > 0 ? saved.windowTokens : undefined;
          const windowTokens = args.endpoint?.options?.contextTokens ?? (resolvedModel ? contextWindows.get(windowKey()) : undefined) ?? savedTokens;
          extraEnv = { ...extraEnv, ...compactEnv(args.autoCompactThreshold, windowTokens) };
          const handlers = {
            onGone: e => { if (!closing) { fatal = e; local.abort(); forceReject(e); } },
            onUpdate: (params, opts) => {
              if (sessionId && params.sessionId !== sessionId) return;
              if (fatal) return;
              replaying = Boolean(opts?.replay);
              try { mapper?.accept(params.update); } finally { replaying = false; }
            },
            onRequest: async (method, params) => {
              if (method !== 'session/request_permission') throw Object.assign(new Error('Unsupported ACP client request'), { code: -32601 });
              if (!prompting || params.sessionId !== sessionId || local.signal.aborted) return { outcome: { outcome: 'cancelled' } };
              const allow = params.options?.find(o => o.kind === 'allow_once'), deny = params.options?.find(o => o.kind === 'reject_once') ?? params.options?.find(o => o.kind === 'reject_always');
              const always = params.options?.find(o => o.kind === 'allow_always');
              mapper.accept({ ...params.toolCall, sessionUpdate: 'tool_call_update' });
              const tool = mapper.getToolCall(params.toolCall?.toolCallId);
              const title = tool?.title ?? tool?.name;
              if (typeof title !== 'string' || !title.trim()) return { outcome: typeof deny?.optionId === 'string' ? { outcome: 'selected', optionId: deny.optionId } : { outcome: 'cancelled' } };
              emit({ type: 'activity', state: 'waiting', sessionId });
              const answer = await Promise.resolve(args.askPermission?.({ toolName: title, input: tool.rawInput ?? {}, sessionId,
                toolUseID: params.toolCall?.toolCallId ?? null, signal: local.signal, canAlways: typeof always?.optionId === 'string', kind: 'tool', locale: args.locale }) ?? { allow: false }).catch(() => ({ allow: false }));
              if (local.signal.aborted) return { outcome: { outcome: 'cancelled' } };
              const selected = answer?.allow ? (answer.always && typeof always?.optionId === 'string' ? always : allow) : deny;
              return { outcome: typeof selected?.optionId === 'string' ? { outcome: 'selected', optionId: selected.optionId } : { outcome: 'cancelled' } };
            },
          };
          // 途中送信: 走っているターンへ `_session/steering` で差し込む（Copilot 1.0.129。initialize の _meta.steering.supported）。
          // 応答は { outcome: 'injected' } で返り、走っている session/prompt はその発言を含めて続く。回が無いと promptRequired
          const makeSteer = () => createAcpSteer({ client, sessionId, emit, ready: () => prompting && !closing && !fatal && !local.signal.aborted,
            onSent: text => mapper?.queueUser(text), confirmOnAccept: true, onCall: () => control?.persistSteer?.() ?? control?.touch?.(),
            interject: async (text, item, key) => {
              try {
                const result = await client.call('_session/steering', { sessionId, prompt: [{ type: 'text', text }] }, { timeoutMs: 15000 });
                if (result?.outcome === 'injected') {
                  const nativeId = mapper?.injectUser?.(text, key);
                  steered?.confirmed(key, nativeId);
                  return true;
                }
                if (result?.outcome === 'promptRequired') return false;
                throw new Error('Unrecognized Copilot steering acknowledgement');
              } catch (error) {
                if (error?.code === -32601) return 'unsupported';     // この経路が無い版 → session/prompt へ
                if (PROTOCOL_REJECT_CODES.has(error?.code)) return false;
                throw error;   // 結果不明（読まれたか分からない）— 呼ぶ側は送り直さない
              }
            } });
          let prompt = null, response = null, initialNativeId = null;
          if (adopt) {
            // 付け直し: 子は initialize 済みで、session も設定も済んでいる。走っている session/prompt の応答を拾い直し、
            // 印から ack までの記録を再生して状態を作る（initialize・session/load・設定の適用・発言は送らない）
            const card = adopt.card?.copilot;
            if (!adopt.card?.held || !card || typeof adopt.source?.write !== 'function') throw new Error('copilot: the turn was not on the holder');
            if (typeof card.promptId !== 'string' && typeof card.promptId !== 'number') throw new Error('copilot: the card has no prompt id');
            promptId = card.promptId;
            sentText = typeof card.sent === 'string' ? card.sent : String(args.prompt ?? '');
            shownText = typeof card.shown === 'string' ? card.shown : String(args.prompt ?? '');
            held = createHeldAcp({ source: adopt.source });
            await historyCloses.wait(sessionId);
            client = await openClient(cwd, [], handlers, extraEnv, { held, adopt: { promptId } });
            check();
            mapper = createCopilotMapper(sessionId, mapEmit);
            mapper.beginTurn(sentText, shownText);
            for (const message of args.restoredSteers ?? []) mapper.queueUser(message.prompt);
            remember(sessionId, mapper); active.set(sessionId, client);
            await client.open(1);
            client.adoptTrailing((Array.isArray(card.prompts) ? card.prompts : []).filter(id => id !== promptId));
            steered = makeSteer();
            if (control) { control.handle = { sessionId }; control.steer = item => steered.steer(item); control.steerConfirms = true; }
            bindHolder();
            sent = true;
            prompting = true;
            client.begin();
            response = client.running;
          } else {
            check();
            const plan = await heldAcpPlan({ dataDir, argv: argv(), envName: 'PLEIAD_COPILOT_HOLDER' });
            held = plan ? createHeldAcp({ client: plan.client }) : null;
            const disabledMcp = args.contextRuntime?.mcp?.named ? args.contextRuntime.mcp.suppress ?? [] : [];
            const launchArgs = ['--no-auto-update', ...(args.shellRuntime?.nativeOff ? ['--excluded-tools', COPILOT_SHELL_TOOLS.join(',')] : []),
              ...disabledMcp.flatMap(name => ['--disable-mcp-server', name])];
            await historyCloses.wait(sessionId);
            client = await openClient(cwd, launchArgs, handlers, extraEnv, { held });
            check();
            // MCP は新規・再開の両方に、そのターンの接続情報だけを渡す
            const acpMcp = (name, runtime) => runtime?.url ? [{ name, type: 'http', url: runtime.url,
              headers: Object.entries(runtime.headers ?? {}).map(([header, value]) => ({ name: header, value })) }] : [];
            const mcpServers = [...acpMcp('pleiad_context', args.contextRuntime), ...acpMcp(BROWSER_SERVER, args.browserRuntime), ...acpMcp(CONTROL_SERVER, args.controlRuntime),
              ...acpMcp(COMPUTER_SERVER, args.computerRuntime), ...acpMcp(SHELL_SERVER, args.shellRuntime), ...acpMcp('pleiad_agents', args.agentRuntime)];
            let state;
            if (sessionId) {
              mapper = createCopilotMapper(sessionId, mapEmit);
              state = await client.call('session/load', { sessionId, cwd, mcpServers });
            } else {
              state = await client.call('session/new', { cwd, mcpServers });
              sessionId = state?.sessionId;
              if (typeof sessionId !== 'string' || !sessionId) throw new Error(t('copilot.errors.notConnected'));
              mapper = createCopilotMapper(sessionId, mapEmit);
            }
            remember(sessionId, mapper); active.set(sessionId, client);
            check();
            state = await applySelection(client, sessionId, state, model, effort);
            if (!args.endpoint) resolvedModel = currentModel(state) || model;
            await applyMode(client, sessionId, state, args.mode || 'ask');
            check();
            const browserInstructions = args.browserEnv && modes()[args.mode || 'ask']?.scope === 'readonly'
              ? agentT(args.locale, 'browser.readonlyInstructions') : args.browserInstructions;
            prompt = [...(args.shellAppends ?? []), ...(args.notes ?? []), args.botInstructions, args.addedInstructions, args.contextRuntime?.prompt, args.agentRuntime?.instructions,
              args.visualizeInstructions, browserInstructions, computerPrompt(args.computerRuntime, { locale: args.locale }),
              args.controlRuntime?.instructions, args.shellRuntime?.instructions, args.secretsRuntime?.instructions, String(args.prompt ?? '')].filter(Boolean).join('\n\n');
            sentText = prompt;
            shownText = [...(args.shellAppends ?? []), ...(args.notes ?? []), String(args.prompt ?? '')].filter(Boolean).join('\n\n');
            // ACP には指示の欄が無いので、指示は本文の前に足して送る。記録の発言には人が書いた分だけを残す（#97）
            initialNativeId = mapper.beginTurn(prompt, shownText);
            rows.set(sessionId, { sessionId, cwd, title: rows.get(sessionId)?.title ?? String(args.prompt ?? '').slice(0, 80), createdAt: rows.get(sessionId)?.createdAt ?? new Date().toISOString(), lastModified: Date.now() });
            emit({ type: 'session', sessionId, model: resolvedModel || undefined, ...(args.sessionId ? {} : { first: true }) });
            steered = makeSteer();
            if (control) { control.handle = { sessionId }; control.steer = item => steered.steer(item); control.steerConfirms = true; }
            check();
            prompting = true;
            promptId = typeof client.newId === 'function' ? client.newId() : null;
            bindHolder();
            await new Promise(resolve => setImmediate(resolve));
            held?.markTurn();
            emit({ type: 'activity', state: 'thinking' });
            response = client.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] }, { timeoutMs: 0, ...(promptId ? { id: promptId } : {}) });
            sent = true; onPromptDelivered?.(initialNativeId);
            control?.onReady?.();
          }
          const result = await Promise.race([response, stopped]);
          if (fatal) throw fatal;
          const usage = promptUsage(result?.usage);
          if (usage) emit({ type: 'usage', ...usage });
          if (local.signal.aborted || result?.stopReason === 'cancelled') outcome = 'aborted';
          else if (['max_tokens', 'max_turn_requests'].includes(result?.stopReason)) outcome = 'limited';
          else if (result?.stopReason !== 'end_turn') throw new Error(t('copilot.errors.promptFailed'));
        } catch (e) {
          error = fatal ?? (isAuthError(e) ? fail('loginRequired') : e);
          outcome = !fatal && (hostSignal?.aborted || error.aborted) ? 'aborted' : 'error';
        } finally {
          clearTimeout(watchdog); hostSignal?.removeEventListener('abort', onAbort);
          closing = true;
          if (outcome === 'ok') await steered?.drain({ alive: () => !local.signal.aborted && !fatal });
          if (adopt) await client?.settleTrailing?.(1500);
          prompting = false; local.abort();
          held?.endTurn();
          if (client) {
            try { await closeClient(); }
            catch (closeError) {
              error = error ? new AggregateError([error, closeError], `${error.message}; ${closeError.message}`) : closeError;
              outcome = 'error';
            }
          }
          if (sessionId) active.delete(sessionId);
          if (control) { control.handle = null; control.steer = null; control.steerConfirms = false; control.holder = null; control.backendCard = null; }
          mapper?.finish();
          emit({ type: 'turnResult', outcome, ...(sessionId ? { sessionId } : {}), ...(outcome === 'error' ? { error: String(error?.message ?? t('copilot.errors.promptFailed')) } : {}) });
        }
        if (outcome === 'error') throw sent ? error : undelivered(error);
        return { sessionId };
      });
    },
    async adoptTurn(args) {
      if (!args.card?.held || !args.card?.copilot || typeof args.source?.write !== 'function') throw new Error('copilot: the turn was not on the holder');
      return this.runTurn(args, { source: args.source, card: args.card });
    },
    /**
     * 手動の圧縮。Copilot は /compact を発言として受け付け、圧縮の知らせ（ACP の session/update）は返さない
     * （1.0.129 実測: usage_update と本文「Compacted conversation history …」だけ）。server の afterResult は完了の合図が無いと
     * 圧縮の失敗として知らせるので、始まりと完了はここで emit する。
     * runTurn は中止（aborted）・上限（limited）でも例外を投げずに戻るので、完了かどうかは turnResult の outcome で決める。
     * 失敗はここでは emit しない（server の afterResult・driveTurn が理由つきで 1 回だけ failed を出す。二重に保存させない）
     */
    async compact(args) {
      const { emit, trigger = 'manual' } = args;
      emit({ type: 'compaction', phase: 'start', trigger });
      let outcome = null;
      const capture = event => { if (event?.type === 'turnResult') outcome = event.outcome; emit(event); };
      const result = await this.runTurn({ ...args, emit: capture, prompt: '/compact' });
      if (outcome === 'ok') {
        emit({ type: 'compaction', phase: 'complete', trigger });
        return result;
      }
      return { ...result, compactionFailureReason: outcome === 'aborted' ? t('turn.aborted') : t('copilot.errors.promptFailed') };
    },
    /**
     * 履歴に残さない 1 回きりの内部呼出し（Issue #180。core/internal-call.mjs → 題・次の発言の候補・bot の心拍・記憶の整理）。
     * 呼出しごとの使い捨ての COPILOT_HOME と空の作業場所で、全内蔵ツールを --excluded-tools で外して回す（copilot-internal.mjs）。
     */
    async internalTurn({ prompt, model, effort, signal, endpoint = null } = {}) {
      if (signal?.aborted) return null;
      // 互換の接続先の会話の内部呼出しは、接続先の環境変数で回す。使えない接続先は、何も起動・送信せずに止める（公式へ落とさない）。
      // 呼び出し側がモデルを指定したら（議事録の要約・心拍・記憶の整理など。使用量の記録もそのモデルで付く）それで回し、無いときだけ接続先の main（COPILOT_MODEL）。
      // 接続先ではモデルを COPILOT_MODEL で決めるので、公式のモデル選択・思考の深さは使わない
      const viaEndpoint = endpoint ? endpointEnv(endpoint, typeof model === 'string' ? model : '') : null;
      await sweepInternal();
      const targetModel = !viaEndpoint && typeof model === 'string' && model ? model : '';
      const targetEffort = !viaEndpoint && typeof effort === 'string' && effort ? effort : '';
      const prepared = await prepareCopilotInternalHome({ sourceHome: homeDir(), baseEnv: baseEnv() });
      if (viaEndpoint) prepared.env = mergeEndpointEnv(prepared.env, viaEndpoint);
      let client = null, sessionId = null, text = '', usage = null, fatal = null, aborted = false, graceTimer = null;
      const cancel = () => {
        aborted = true;
        if (!client) return;
        if (sessionId) { try { client.notify('session/cancel', { sessionId }); } catch {} }
        graceTimer = setTimeout(() => { void client.close().catch(() => {}); }, sessionId ? cancelGraceMs : 0);
        graceTimer.unref?.();
      };
      signal?.addEventListener('abort', cancel, { once: true });
      // 準備（sweepInternal・prepareCopilotInternalHome）の間に中断された。リスナーはその後に付けるので、もう一度確かめる
      if (signal?.aborted) aborted = true;
      const done = (extra = {}) => ({ text, usage, nativeId: sessionId, ...extra });
      try {
        if (aborted) return done({ aborted: true });
        const Client = Acp ?? (await import('./copilot-acp.mjs')).CopilotAcp;
        client = new Client({
          command: argv(), args: [...COPILOT_INTERNAL_ARGS], cwd: prepared.work, env: prepared.env,
          onGone: (error) => { fatal ??= error; },
          onUpdate: (params) => {
            const u = params?.update;
            if (sessionId && params.sessionId !== sessionId) return;
            if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') text += String(u.content.text ?? '');
          },
          onRequest: denyPermission,
        });
        if (aborted) return done({ aborted: true });
        await client.start();
        if (aborted) return done({ aborted: true });
        let state = await client.call('session/new', { cwd: prepared.work, mcpServers: [] });
        sessionId = typeof state?.sessionId === 'string' && state.sessionId ? state.sessionId : null;
        if (!sessionId) throw new Error(t('copilot.errors.notConnected'));
        if (aborted) return done({ aborted: true });
        state = await applySelection(client, sessionId, state, targetModel, targetEffort);
        if (fatal) throw fatal;
        if (aborted) return done({ aborted: true });
        const result = await client.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: String(prompt ?? '') }] }, { timeoutMs: 0 });
        usage = promptUsage(result?.usage);
        if (aborted || result?.stopReason === 'cancelled') return done({ aborted: true });
        if (fatal) throw fatal;
        if (result?.stopReason !== 'end_turn') throw new Error(t('copilot.errors.promptFailed'));
        return done();
      } catch (error) {
        if (aborted || signal?.aborted) return done({ aborted: true });
        const failure = error instanceof Error ? error : new Error(String(error));
        failure.usage ??= usage;
        failure.nativeId ??= sessionId;
        throw failure;
      } finally {
        signal?.removeEventListener('abort', cancel);
        clearTimeout(graceTimer);
        if (client) await client.close().catch(() => {});
        await removeHome(prepared.home);
      }
    },
    async suggestNext({ prompt, endpoint = null, signal } = {}) {
      const out = await api.internalTurn({ prompt, endpoint, signal });
      return out?.aborted ? null : (out?.text ?? null);
    },
    async setModelLive(handle, model) {
      const client = active.get(handle?.sessionId);
      if (!client || !model) return false;
      try {
        const result = await client.call('session/set_config_option', { sessionId: handle.sessionId, configId: 'model', value: model });
        return settingOf(result?.configOptions, 'model', 'model')?.currentValue === model;
      } catch { return false; }
    },
    async setModeLive(handle, mode) {
      const client = active.get(handle?.sessionId);
      if (!client || !COPILOT_MODES[mode]) return false;
      try { await applyMode(client, handle.sessionId, null, mode); return true; } catch { return false; }
    },
    async setEffortLive(handle, effort) {
      const client = active.get(handle?.sessionId);
      if (!client || !effort) return false;
      try {
        const result = await client.call('session/set_config_option', { sessionId: handle.sessionId, configId: 'reasoning_effort', value: effort });
        return settingOf(result?.configOptions, 'reasoning_effort', 'thought_level')?.currentValue === effort;
      } catch { return false; }
    },
    async releaseConversation(id) {
      let client = active.get(id);
      if (!client) {
        const cwd = await cwdFor(id);
        if (cwd && command()) {
          await historyCloses.wait(id);
          try { client = await openClient(cwd); } catch {}
        }
      }
      if (client) {
        try { await client.call('session/close', { sessionId: id }); } catch {}
        await client.close().catch(() => {});
      }
      active.delete(id);
      cache.delete(id);
    },

    /**
     * 口座の使用枠。ACP には流れないので、GitHub の copilot_internal/user を読む（copilot-usage.mjs）。
     * 本人のログインは CLI と同じトークン、追加した会話アカウントはそのアカウントの置き場のトークン。
     * 形は Grok・Antigravity と同じ（accounts があれば本人 + アカウントごとの行。readAccountQuotas）
     */
    async usage({ account = null, accounts = [], skip = [] } = {}) {
      const { readCopilotUsage, readCopilotAccountUsage } = await import('./copilot-usage.mjs');
      const signedOut = () => ({ windows: [], checkedAt: null, reason: 'no-login', message: t('copilot.usageAccountNoCredentials') });
      const read = async entry => {
        if (!entry) return readCopilotUsage();
        if (entry.ready === false) return signedOut();
        try {
          // 設定が無ければ会話と同じ手順で台帳から復元する。本人の環境変数や gh は使わない。
          let credential = await readCopilotCredential(entry, dataPath());
          if (!credential && entry.credential != null) {
            await prepareCopilotAccount(entry, dataPath(), { allowUnauthenticated: true });
            credential = await readCopilotCredential(entry, dataPath());
          }
          return credential ? await readCopilotAccountUsage(credential.config) : signedOut();
        } catch {
          return { windows: [], checkedAt: null, reason: 'error', message: t('copilot.usageFetchFailed') };
        }
      };
      if (accountScope || account) return read(accountScope ?? account);
      if (accounts.length) return readAccountQuotas(accounts, skip, read);
      return readCopilotUsage();
    },

    // ---- 認証 ---------------------------------------------------------------
    //
    // ログインは `copilot login`（ブラウザー）。資格情報は Copilot の鍵束か ~/.copilot/config.json、または gh CLI のログイン・
    // 環境変数のトークン（COPILOT_GITHUB_TOKEN・GH_TOKEN・GITHUB_TOKEN）。Pleiad はコマンドを案内して済むのを見届ける
    auth: {
      async status() {
        const state = await signedInState();
        if (state === 'in') return { loggedIn: true, account: t('copilot.auth.account'), detail: null };
        if (state === 'unknown') return { loggedIn: false, account: null, unconfirmed: true, detail: null };
        return { loggedIn: false, account: null, detail: t('copilot.auth.notLoggedIn') };
      },
      async login({ emit, signal }) {
        if (pendingAuth) throw new Error(t('copilot.auth.loginRunning'));
        pendingAuth = {};
        const watch = loginWatch.begin();
        const abort = () => { void loginWatch.cancel(); };
        signal?.addEventListener('abort', abort, { once: true });
        try {
          if (await signedIn()) {
            emit?.({ type: 'auth', phase: 'done', message: t('copilot.auth.alreadyLoggedIn') });
            return;
          }
          const login = [...argv(), 'login'].map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
          emit?.({ type: 'auth', phase: 'url', url: login, message: t('copilot.auth.runCommand') });
          const until = Date.now() + LOGIN_TIMEOUT_MS;
          while (Date.now() < until) {
            await watch.pause(LOGIN_POLL_MS);
            const done = await signedIn();
            watch.check();
            if (done) {
              emit?.({ type: 'auth', phase: 'done', message: t('copilot.auth.loggedIn') });
              return;
            }
          }
          const message = t('copilot.auth.loginTimeout');
          emit?.({ type: 'auth', phase: 'error', code: 'TIMEOUT', message });
          throw loginTimeoutError(message);
        } finally {
          signal?.removeEventListener('abort', abort);
          pendingAuth = null;
          watch.end();
        }
      },
      async cancel() { return loginWatch.cancel(); },
      /** ACP の logout。Copilot が管理するログイン（copilot login・鍵束・config.json）だけを外す */
      async logout() {
        let client = null;
        try {
          client = await openClient(process.cwd());
          await client.call('logout', {});
        } catch (error) {
          if (error?.logoutExternal) throw new Error(t('copilot.auth.logoutExternal'));
          throw error;
        } finally { await client?.close().catch(() => {}); }
      },
    },
    async cliInfo() {
      const argv = command();
      if (!argv) return null;
      const { code, out } = await runAuth(['--version']).catch(() => ({ code: -1, out: '' }));
      const version = code === 0 ? (/(\d+\.\d+\.\d+)/.exec(out)?.[1] ?? null) : null;
      return { path: argv[0] === process.execPath && argv[1] ? argv[1] : argv[0], ...(version ? { version } : {}) };
    },
  };
  return api;

  /**
   * `copilot login --device-code`（1.0.129）。標準出力に「To authenticate, visit <URL> and enter code <CODE>」と出て、承認されるまで待つ。
   * 案内は 1 回だけ emit する。中断・時間切れでは子を止める。終了コード 0 で完了（ログインの中身は呼び出し側が置き場から読む）
   */
  function runDeviceLogin(env, { emit, signal } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawnCli(argv(), ['login', '--device-code'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let out = '', announced = false, settled = false;
      const finish = (error) => {
        if (settled) return; settled = true;
        clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
        try { child.kill(); } catch {}
        error ? reject(error) : resolve();
      };
      const onAbort = () => finish(Object.assign(new Error(t('accounts.backend.loginCancelled', { agent: 'Copilot CLI' })), { name: 'AbortError', aborted: true }));
      const timer = setTimeout(() => {
        const message = t('copilot.auth.loginTimeout');
        emit?.({ type: 'auth', phase: 'error', code: 'TIMEOUT', message });
        finish(loginTimeoutError(message));
      }, LOGIN_TIMEOUT_MS);
      timer.unref?.();
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) return onAbort();
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        out += chunk;
        if (announced) return;
        const found = /(https:\/\/\S+)\s+and enter (?:the )?code\s+([A-Z0-9]{4}(?:-[A-Z0-9]{4})+)/i.exec(out);
        if (!found) return;
        announced = true;
        emit?.({ type: 'auth', phase: 'url', url: found[1], message: t('copilot.auth.deviceCode', { url: found[1], code: found[2] }) });
      });
      child.stderr.on('data', () => {});
      child.once('error', finish);
      child.once('close', code => {
        if (settled) return;
        if (code === 0) { settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(); }
        else finish(new Error(t('accounts.backend.loginFailed', { agent: 'Copilot CLI' })));
      });
    });
  }
  /** 認証まわりの小さな起動（status・--version）。ターンの ACP とは別経路 */
  function runAuth(args, { timeoutMs = 15000 } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawnCli(argv(), args, { env: envForScope(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let out = '', err = '', settled = false;
      const finish = (error, code = null) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve({ code, out, err }); };
      const timer = setTimeout(() => { try { child.kill(); } catch {} finish(new Error(t('copilot.errors.timeout', { method: args.join(' '), ms: timeoutMs }))); }, timeoutMs);
      timer.unref?.();
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', c => { out += c; });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', c => { err += c; });
      child.once('error', finish);
      child.once('close', code => finish(null, code));
    });
  }
  /**
   * 'in' | 'out' | 'unknown'（CLI を起こせなかった・時間切れ。ログインしていないとは言えない）。
   * 使い捨ての COPILOT_HOME（ログインの config.json と providers.json だけを写す）で ACP を起こし、session/new が通るかで見る。
   * 認証が無ければ session/new はすぐ -32000「Authentication required」で断る（1.0.129 実測）。利用者の ~/.copilot には何も残さない。
   * 環境変数のトークン（COPILOT_GITHUB_TOKEN・GH_TOKEN・GITHUB_TOKEN）も CLI がそのまま使う（写した置き場にも環境変数は渡る）ので、
   * 変数の有無では決めず、実際に session/new が通るかで見る（拒否されたトークンをログイン済みにしない）
   */
  async function signedInState() {
    if (!command()) return 'out';
    let client = null, prepared = null;
    try {
      await sweepInternal();
      prepared = await prepareCopilotInternalHome({ sourceHome: homeDir(), baseEnv: baseEnv() });
      const Client = Acp ?? (await import('./copilot-acp.mjs')).CopilotAcp;
      client = new Client({ command: argv(), args: ['--no-auto-update'], cwd: prepared.work, env: prepared.env, timeoutMs: 15000 });
      await client.start();
      const state = await client.call('session/new', { cwd: prepared.work, mcpServers: [] });
      return typeof state?.sessionId === 'string' && state.sessionId ? 'in' : 'unknown';
    } catch (error) {
      return error?.authRequired ? 'out' : 'unknown';
    } finally {
      if (client) await client.close().catch(() => {});
      if (prepared) await removeHome(prepared.home);
    }
  }
  async function signedIn() { return (await signedInState()) === 'in'; }
}

export const backend = createCopilotBackend();
