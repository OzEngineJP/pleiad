import path from 'node:path';
import { cliCommand, spawnCli } from '../cli-installation.mjs';
import { t, agentT } from '../i18n.mjs';
import { createLoginWatch, loginTimeoutError } from '../auth/login-watch.mjs';
import { BROWSER_SERVER } from '../browser-bridge.mjs';
import { CONTROL_SERVER } from '../ops/surfaces/mcp.mjs';
import { SHELL_SERVER } from '../shell-bridge.mjs';
import * as store from '../store.mjs';
import { conversation } from '../conversations.mjs';
import { undelivered } from './undelivered.mjs';
import { prepareDevinLaunch, devinTurnConfig } from './devin-config.mjs';
import { readDevinList, readDevinFree, buildDevinModels, applyDevinSelection, devinThought } from './devin-models.mjs';
import { createDevinMapper } from './devin-normalize.mjs';
import { COMPUTER_SERVER, computerPrompt } from './computer-delivery.mjs';
import { createAcpSteer } from './acp-steer.mjs';
import { createHeldAcp, heldAcpPlan } from './acp-held.mjs';
import { createAcpCloseTracker } from './acp-close-tracker.mjs';
import { devinCompactionsFromDb, devinCompactionFromNotification, devinSessionsDb } from './devin-compaction.mjs';
import { getDevinSubagentMessages, getDevinSubagentOrigin, listDevinSubagents } from './devin-subagents.mjs';
import { lightEffort, prepareDevinInternalHome, promptUsage, removeHome, sweepInternal } from './devin-internal.mjs';
import { CAPABILITY_STATES, AGENT_TRAITS } from './agent-marks.mjs';

/** 札（backendCard）に入れる発言の本文の上限（バイト）。超えたら人に書いた分だけにして、写しは人に書いた分で組み立てる */
const CARD_TEXT_MAX = 16 * 1024;

const choices = values => (values ?? []).flatMap(v => Array.isArray(v?.options) ? choices(v.options) : [v?.value]);
const abortError = () => Object.assign(new Error('Devin turn cancelled'), { aborted: true });
const LOGIN_TIMEOUT_MS = Number(process.env.PLEIAD_DEVIN_LOGIN_MS ?? 10 * 60_000);
const LOGIN_POLL_MS = Number(process.env.PLEIAD_DEVIN_POLL_MS ?? 3_000);
// 数値でない環境変数は NaN になり、NaN との比較は常に false で待ちが止まらなくなる。数値でなければ既定に戻す
const envMs = (name, fallback) => { const v = Number(process.env[name]); return Number.isFinite(v) ? v : fallback; };
// /compact の応答は圧縮の前に返る。圧縮が効いたかの合図（通知・使用量の減少・継続ノードの追加）を待つ上限と、
// 何も合図が来なければ「圧縮するものが無い」と判断するまでの待ち（CLI 3000.11.92 は通知を 1 秒ほどで送る）
const COMPACT_VERIFY_MS = envMs('PLEIAD_DEVIN_COMPACT_WAIT_MS', 120_000);
const COMPACT_QUIET_MS = envMs('PLEIAD_DEVIN_COMPACT_QUIET_MS', 15_000);
const configSetting = (options, kind) => options.filter(o => o?.id === kind || o?.category === kind);
function matchesVerified(options, verified) {
  if (!Array.isArray(options) || options.some(o => typeof o?.id !== 'string') || new Set(options.map(o => o.id)).size !== options.length) return false;
  return [...verified].every(([kind, expected]) => {
    const actual = configSetting(options, kind);
    return actual.length === 1 && actual[0].id === expected.id && actual[0].currentValue === expected.value;
  });
}

/** ACP が断った設定（devin-acp.mjs の configRejected）か、選択肢に無くて送らなかった設定（devin-models.mjs の rejected）が、モデル・思考の強さか */
const modelRejection = error => ['model', 'thought_level'].includes(error?.rejected ?? error?.configRejected?.option);

export function createDevinBackend({ Acp = null, command = () => cliCommand('devin'), dataDir = store.dataDir, cancelGraceMs = 2000 } = {}) {
  const cache = new Map(), rows = new Map(), active = new Map(), liveControls = new Map(), queues = new Map();
  const historyCloses = createAcpCloseTracker({ label: 'devin' });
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
    if (!value) throw Object.assign(new Error(t('devin.errors.notInstalled')), { code: 'NOT_INSTALLED' });
    return value;
  }
  // モデルの一覧は、Devin CLI の ACP が出す `model` の選択肢そのもの。Pleiad 専用の置き場（devin-config.mjs の
  // metadata。利用者の設定・会話に触れない）で session/new を開いて読む。起動に秒かかるので、直近の値と取りかけを分け合う
  // （codex.mjs の modelCache/modelFetch と同じ形）。成功した取得だけを覚え、失敗は次の要求で取り直す。
  // 思考の強さ（`thought_level`）はモデルを選んで初めて見えるので、同じ会話でモデルを順に選んで裏で読む（170 個で 1 分ほど）。
  // 読んだ分はサーバーが動く間覚え、一覧を取り直したときは新しいモデルだけを読む
  const modelsTtlMs = () => envMs('PLEIAD_DEVIN_MODELS_TTL_MS', 300_000);
  // 強さは CLI の版ごとに覚える。initialize の agentInfo.version が変わったら（一覧の取り直しでも、ターンの起動でも）忘れて読み直す
  let listCache = null, listFetch = null, probeJob = null, probeRun = null, effortsVersion;
  const efforts = new Map(), wanted = [], waiters = new Map();
  function noteVersion(version) {
    if (typeof version !== 'string' || !version || version === effortsVersion) return;
    const known = effortsVersion !== undefined;
    effortsVersion = version;
    if (!known) return;
    efforts.clear(); listCache = null;
    if (probeRun) { probeRun.stopped = true; void probeRun.client.close().catch(() => {}); }
  }
  // モデルを切り替えた直後の応答（段はそのモデルの既定）から、そのモデルの強さの選択肢と既定を覚える
  function learn(id, configOptions) {
    try { efforts.set(id, devinThought(configOptions)); } catch { return; }
    for (const resolve of waiters.get(id) ?? []) resolve();
    waiters.delete(id);
  }
  async function metadataSession(cwd) {
    const launch = await prepareDevinLaunch({ command: argv(), cwd, dataDir, metadata: true });
    const client = await openClient(launch.cwd, {}, null, { launch });
    try {
      const state = await client.call('session/new', { cwd: launch.cwd, mcpServers: [] });
      if (typeof state?.sessionId !== 'string' || !state.sessionId) throw new Error(t('devin.errors.notConnected'));
      return { client, sessionId: state.sessionId, configOptions: state.configOptions };
    } catch (error) { await client.close().catch(() => {}); throw error; }
  }
  function listJob(cwd) {
    // 起動する作業場所は固定（devin-config.mjs の metadata）なので、先に来た呼び出しの cwd でよい
    listFetch ??= serial(metadataQueue, async () => {
      const freeRead = freeModels();   // 会話を開く間に並べて読む（失敗は null。無料と見なさないだけで、一覧は読める）
      const session = await metadataSession(cwd);
      try {
        const list = { ...readDevinList(session.configOptions), free: await freeRead };
        if (list.current) learn(list.current, session.configOptions);
        return { list, session };
      } catch (error) { await session.client.close().catch(() => {}); throw error; }
    }).then(({ list, session }) => { listCache = { value: list, at: Date.now() }; probe(session); return list; })
      .finally(() => { listFetch = null; });
    return listFetch;
  }
  // 強さを読んでいないモデルを、一覧を読んだ会話で順に選んで読む。待っている人がいるモデル（wanted）を先にする
  // 版が変わって止めた読み取り（stopped）は覚えず、新しい版の会話で読み直す。会話は読み終えたら閉じ、置き場ごと消える（devin-config.mjs の cleanup）
  function probe(session) {
    if (probeRun && !probeRun.stopped) { void session.client.close().catch(() => {}); return; }
    const { client, sessionId } = session;
    const run = { client, stopped: false };
    const configId = session.configOptions.find(o => o?.id === 'model' || o?.category === 'model')?.id ?? 'model';
    const job = (async () => {
      const tried = new Set();
      try {
        while (!run.stopped) {
          const listed = new Set(listCache?.value.models.map(m => m.id) ?? []);
          const pending = id => listed.has(id) && !efforts.has(id) && !tried.has(id);
          const next = wanted.find(pending) ?? [...listed].find(pending);
          if (!next) break;
          tried.add(next);
          let result = null;
          try { result = await client.call('session/set_config_option', { sessionId, configId, value: next }); }
          catch { if (client.alive === false) break; }
          if (run.stopped) break;
          const model = result?.configOptions?.find?.(o => o?.id === configId);
          if (model?.currentValue === next) learn(next, result.configOptions);
        }
      } finally {
        await client.close().catch(() => {});
      }
    })().catch(() => {}).finally(() => {
      if (probeRun !== run) return;
      probeRun = null; probeJob = null;
      // 読めなかったモデルを待っている人には、読み終えたことだけを返す（強さの候補が無いまま判定される）
      for (const list of waiters.values()) for (const resolve of list) resolve();
      waiters.clear(); wanted.length = 0;
    });
    probeRun = run; probeJob = job;
  }
  async function rawList(cwd, signal, { refresh = false } = {}) {
    const fresh = listCache && Date.now() - listCache.at < modelsTtlMs();
    const job = !refresh && fresh ? Promise.resolve(listCache.value) : listJob(cwd);
    if (!signal) return job;
    // 共有の取得を呼び出し側の中断で止めない。中断はこの待ちだけを切る
    if (signal.aborted) throw abortError();
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(abortError());
      signal.addEventListener('abort', onAbort, { once: true });
      job.then(value => { signal.removeEventListener('abort', onAbort); resolve(value); },
            error => { signal.removeEventListener('abort', onAbort); reject(error); });
    });
  }
  // そのモデル（'' は既定のモデル）の強さを読み終えるまで待つ。読み終えていて裏の読み取りも終わっていれば、一覧を取り直して読む
  async function requireEfforts(cwd, model = '') {
    let list = await rawList(cwd);
    const id = model || list.current;
    if (!id || efforts.has(id)) return;
    if (!probeJob) { list = await rawList(cwd, undefined, { refresh: true }); if (efforts.has(id)) return; }
    if (!probeJob || !list.models.some(m => m.id === id)) return;
    wanted.unshift(id);
    await new Promise(resolve => { const list = waiters.get(id) ?? []; list.push(resolve); waiters.set(id, list); });
  }
  // 夜の整理（sweepStorage）が DB を作り直す間は、新しい Devin を起こさない（排他ロックを取れずに整理が空振りするのと、起動が DB の入れ替えに当たるのを避ける）
  let maintenance = null;
  async function openClient(cwd, handlers = {}, extraEnv = null, { held = null, adopt = null, launch = null } = {}) {
    while (maintenance) await maintenance.catch(() => {});
    launch ??= await prepareDevinLaunch({ command: argv(), cwd, dataDir, env: extraEnv ? { ...process.env, ...extraEnv } : process.env });
    const Client = Acp ?? (await import('./devin-acp.mjs')).DevinAcp;
    const client = new Client({ ...launch, ...handlers, held, adopt, onRequest: handlers.onRequest ?? (async method => {
      if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } };
      throw Object.assign(new Error('Unsupported ACP client request'), { code: -32601 });
    }) });
    // 会話限定の設定（--config）は、プロセスが終わるまで消さない。Devin CLI は起動の後（session/new のとき）に読むので、
    // 起動の直後に消すと Hooks・シェルの制限が載らない（2026-11-15 実機で確認）
    if (launch.cleanup) {
      const close = client.close.bind(client);
      client.close = async (...a) => { try { return await close(...a); } finally { await launch.cleanup().catch(() => {}); } };
    }
    try {
      const init = await client.start();
      // 一覧を読む会話でもターンの会話でも、CLI の版が変わっていたら覚えた強さを忘れる（次の一覧で読み直す）
      noteVersion(init?.agentInfo?.version);
      return client;
    } catch (error) { await client.close().catch(() => {}); throw error; }
  }
  async function cwdFor(id) {
    if (rows.has(id)) return rows.get(id).cwd;
    for (const [hostId, meta] of Object.entries(await store.getAll())) {
      if (meta.backend !== 'devin') continue;
      if (hostId === id && meta.cwd) return meta.cwd;
      const record = await conversation(hostId);
      if (record?.backend === 'devin' && (record.nativeId === id || record.segments?.some(s => s.backend === 'devin' && s.nativeId === id))) return meta.cwd ?? record.info?.cwd ?? null;
    }
    return null;
  }
  const modes = () => ({
    ask: { label: t('devin.modes.ask'), note: t('devin.modes.askNote'), scope: 'readonly', autonomy: 'ask', enforced: false },
    'accept-edits': { label: t('modes.acceptEdits'), note: t('devin.modes.editNote'), scope: 'full', autonomy: 'judge', enforced: false },
    smart: { label: t('devin.modes.smart'), note: t('devin.modes.smartNote'), scope: 'full', autonomy: 'judge', enforced: false },
    plan: { label: t('modes.plan'), note: t('devin.modes.planNote'), scope: 'readonly', autonomy: 'ask', enforced: false },
    bypass: { label: 'Bypass', note: t('devin.modes.bypassNote'), scope: 'full', autonomy: 'never', enforced: false },
  });
  // ログインの案内が同時に走らないよう掴む旗と、待っている見張りをやめる口（authCancel）
  let pendingAuth = null;
  const loginWatch = createLoginWatch('Devin');
  return {
    id: 'devin', label: 'Devin CLI', get description() { return t('devin.description'); },
    // 能力の印と性質は core/backends/agent-marks.mjs（公開文書も同じデータから作る）
    capabilities: CAPABILITY_STATES.devin,
    traits: AGENT_TRAITS.devin,
    // 子は sessions.db の subagent_heads / message_nodes から読むので、委譲を呼ぶツール名は申告しない（契約: contract.mjs の checkBackendShape）
    subagentToolsAbsent: 'sessions.db の subagent_heads から子を読むので、ツール名では見分けない', // i18n-ignore: 契約の申告の理由（開発者向け）
    modes,
    async usage() { return (await import('./devin-usage.mjs')).readDevinUsage(); },
    async models(cwd = process.cwd(), { refresh = false } = {}) {
      const list = await rawList(cwd, undefined, { refresh });
      return buildDevinModels(list, efforts, { probing: Boolean(probeJob), free: list.free });
    },
    // 起動時に一覧を取り置く（初めての振り分けで CLI の起動を待たない。強さは裏で読み始める）
    async warmModels(cwd = process.cwd()) { await rawList(cwd); },
    // 思考の強さの判定の前に、そのモデルの強さを読み終えるまで待つ（core/effort.mjs の validateEffort が呼ぶ）
    async requireModelCatalog(cwd = process.cwd(), model = '') { await requireEfforts(cwd, model); },
    async listSessions({ cwd } = {}) {
      // Common conversations add their persisted rows without starting a CLI. An
      // explicit directory may also discover native sessions in Pleiad's session root.
      if (cwd && command()) {
        const client = await openClient(cwd);
        try {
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
        const mapper = createDevinMapper(id);
        const reading = performance.now();
        let client, finishClose;
        try {
          await historyCloses.wait(id);
          client = await openClient(cwd, { onUpdate: p => { if (p.sessionId === id) mapper.accept(p.update); } });
          finishClose = historyCloses.begin(id, client);
          await client.call('session/load', { sessionId: id, cwd, mcpServers: [] });
          remember(id, mapper); return mapper.messages();
        } catch { return []; } // The common conversation keeps its persisted transcript.
        finally { finishClose?.(); options?.timing?.('read.cli', performance.now() - reading); }
      });
    },
    async listSubagents(sessionId) {
      return listDevinSubagents({ dataDir, sessionId });
    },
    async getSubagentMessages(sessionId, agentId, { limit = 200 } = {}) {
      return getDevinSubagentMessages({ dataDir, sessionId, agentId, limit });
    },
    async getSubagentOrigin(sessionId, agentId) {
      return getDevinSubagentOrigin({ dataDir, sessionId, agentId });
    },
    // adopt は付け直し（{ source, card }。adoptTurn だけが渡す）。無ければ普通のターン（保持役に載せるかは acp-held.mjs の heldAcpPlan が決める）
    async runTurn(args, adopt = null) {
      return serial(args.sessionId ?? Symbol('new'), async () => {
        const { emit, onPromptDelivered, control } = args;
        const hostSignal = args.signal?.signal ?? args.signal;
        const local = new AbortController();
        let client, closePromise, sessionId = args.sessionId ?? null, mapper, verified = null, selectedMode = null, prompting = false, sent = false, fatal = null, closing = false, watchdog, steered = null;
        let latestSession = null, latestSnapshot = null, latestMode = null;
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
        const observe = (id, config, modeOnly = false) => {
          if (typeof id !== 'string' || (sessionId && id !== sessionId)) return;
          if (latestSession !== id) { latestSession = id; latestSnapshot = null; latestMode = null; }
          if (modeOnly) latestMode = config;
          else {
            latestSnapshot = structuredClone(config);
            const mode = Array.isArray(config) ? configSetting(config, 'mode') : [];
            latestMode = mode.length === 1 ? mode[0].currentValue : null;
          }
          if (verified && (!matchesVerified(latestSnapshot, verified) || latestMode !== selectedMode)) stop(new Error(t('devin.errors.configChanged')));
        };
        // 付け直しの再生（印から ack まで）は画面へ流さない（server の makeEmit が状態だけ作る）
        const mapEmit = event => emit(event, replaying ? { replay: true } : undefined);
        /**
         * 札のバックエンドの欄（保持役に載せたターンだけ。server の takeCard が control.backendCard から読み、付け直す側の adoptTurn の card になる）。
         * 付け直しに要る、再生では作れないもの: 走っている session/prompt の id（応答を拾い直す）と、送った本文・人が書いた分（写しのエコー合わせ。
         * 大きいときは入れない＝人に書いた分で組み立て直す）
         */
        const backendCard = () => ({ held: true, devin: { promptId, sessionId,
          sent: Buffer.byteLength(sentText) <= CARD_TEXT_MAX ? sentText : null,
          shown: Buffer.byteLength(shownText) <= CARD_TEXT_MAX ? shownText : null,
          // 走っている途中送信の id（回の終わりの後に答えるので、付け直した側が決着を待ってから閉じる）
          prompts: client?.pendingPromptIds?.() ?? [] } });
        // 札を保持役の子に置く口（server の touchCard が札の中身の変わるたびに呼ぶ）
        const bindHolder = () => {
          if (!control || !held) return;
          control.holder = { label: card => held.label(card) };
          control.backendCard = backendCard;
          control.touch?.();
        };
        let error = null, outcome = 'ok';
        try {
          if (args.account != null || args.endpoint) throw new Error(t('accounts.badBackend'));
          check();
          await historyCloses.wait(sessionId);
          // モデル一覧・CLI の起動・履歴の再生・設定の適用は送る前に済ませるが、数秒黙る。
          // その間も画面が止まって見えないよう、準備中から稼働表示に出す
          // 付け直しは、記録の再生が稼働表示を作り直す（準備中から出し直さない）
          if (!adopt) emit({ type: 'activity', state: 'preparing' });
          const cwd = path.resolve(args.cwd ?? (sessionId && await cwdFor(sessionId)) ?? process.cwd());
          // ブラウザー（AGENT_BROWSER_*）・pleiad_control の CLI・秘密情報と変数は、起動する CLI の env で渡す（会話のシェルへ届く）
          const extraEnv = { ...(args.browserEnv ?? {}), ...(args.controlRuntime?.env ?? {}), ...(args.secretsRuntime?.env ?? {}) };
          const handlers = {
            onGone: e => { if (!closing) { fatal = e; local.abort(); forceReject(e); } },
            onResponse: ({ method, params, result }) => {
              if (!['session/new', 'session/load', 'session/set_config_option'].includes(method)) return;
              const id = params?.sessionId ?? result?.sessionId;
              if (method === 'session/new' && typeof id === 'string') sessionId = id;
              observe(id, result?.configOptions);
            },
            onUpdate: (params, opts) => {
              if (sessionId && params.sessionId !== sessionId) return;
              const update = params.update;
              if (update?.sessionUpdate === 'config_option_update') observe(params.sessionId, update.configOptions);
              if (update?.sessionUpdate === 'current_mode_update') observe(params.sessionId, update.currentModeId, true);
              if (fatal) return;
              replaying = Boolean(opts?.replay);
              try { mapper?.accept(update); } finally { replaying = false; }
            },
            // Devin 内部の自動圧縮の合図。transcript にも残る（getCompactions が区切りとして読む）が、
            // 走っているターンではここで区切りを出す（読み直すまで見えないため）
            onNotification: (method, params, opts) => {
              if (method !== '_cognition.ai/compaction' || fatal) return;
              if (sessionId && params?.sessionId && params.sessionId !== sessionId) return;
              const event = devinCompactionFromNotification(params);
              if (!event) return;
              const send = value => emit(value, opts?.replay ? { replay: true } : undefined);
              if (event.status === 'started') { send({ type: 'compaction', phase: 'start', trigger: 'auto' }); send({ type: 'activity', state: 'compacting' }); }
              // 完了・失敗のあとは稼働表示を compacting のまま残さない。ターンは続くので thinking に戻す（次の出来事で更に変わる）
              else if (event.status === 'completed') { send({ type: 'compaction', phase: 'complete', trigger: 'auto', ...(event.summary ? { summary: event.summary } : {}) }); send({ type: 'activity', state: 'thinking' }); }
              else if (event.status === 'failed') { send({ type: 'compaction', phase: 'failed', trigger: 'auto', reason: event.reason ?? t('compaction.noCompletion') }); send({ type: 'activity', state: 'thinking' }); }
            },
            onRequest: async (method, params) => {
              if (method !== 'session/request_permission') throw Object.assign(new Error('Unsupported ACP client request'), { code: -32601 });
              if (!prompting || params.sessionId !== sessionId || local.signal.aborted) return { outcome: { outcome: 'cancelled' } };
              const allow = params.options?.find(o => o.kind === 'allow_once'), deny = params.options?.find(o => o.kind === 'reject_once');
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
          let prompt = null, response = null, initialNativeId = null;
          if (adopt) {
            // 付け直し: 子は initialize 済みで、session も設定も済んでいる。走っている session/prompt の応答を拾い直し、
            // 印から ack までの記録を再生して状態を作る（initialize・session/load・設定の適用・発言は送らない）
            const card = adopt.card?.devin;
            if (!adopt.card?.held || !card || typeof adopt.source?.write !== 'function') throw new Error('devin: the turn was not on the holder');
            if (typeof card.promptId !== 'string' && typeof card.promptId !== 'number') throw new Error('devin: the card has no prompt id');
            promptId = card.promptId;
            sentText = typeof card.sent === 'string' ? card.sent : String(args.prompt ?? '');
            shownText = typeof card.shown === 'string' ? card.shown : String(args.prompt ?? '');
            held = createHeldAcp({ source: adopt.source });
            client = await openClient(cwd, handlers, extraEnv, { held, adopt: { promptId } });
            check();
            mapper = createDevinMapper(sessionId, mapEmit);
            mapper.beginTurn(sentText, shownText);
            for (const message of args.restoredSteers ?? []) mapper.queueUser(message.prompt);
            remember(sessionId, mapper); active.set(sessionId, client);
            // attach の答え（答えていない依頼）。再生の依頼のうち、これに入っているものだけを聞き直す
            await client.open(1);
            // 走っている途中送信の応答の枠を開ける（本文の応答の後に続けて届く返答を、閉じる前に読む）
            client.adoptTrailing((Array.isArray(card.prompts) ? card.prompts : []).filter(id => id !== promptId));
            steered = createAcpSteer({ client, sessionId, emit, ready: () => prompting && !closing && !fatal && !local.signal.aborted,
              onSent: text => mapper.queueUser(text), confirmOnAccept: true, onCall: () => control?.persistSteer?.() ?? control?.touch?.() });
            if (control) { control.handle = { sessionId }; control.steer = item => steered.steer(item); control.steerConfirms = true; }
            bindHolder();
            sent = true;
            prompting = true;
            // 再生と続き（印から）。応答は replay の途中か、その後に届く
            client.begin();
            response = client.running;
          } else {
            // モデルと思考の強さは、開いた会話の ACP の選択肢だけで確かめる（一覧の取得を待たない）
            const requested = { model: typeof args.model === 'string' ? args.model : '', effort: typeof args.effort === 'string' ? args.effort : '' };
            // 保持役に載せるか（実行場所の置き場があるときだけ。acp-held.mjs）。載せると、CLI はサーバーの入れ替えをまたいで走り続ける
            // 名前ごとの外部 MCP で Devin 自身の MCP を止める名前があるターンだけ、設定の置き場を写しに替える（devin-config.mjs の prepareDevinMcpOff）
            const launch = await prepareDevinLaunch({ command: argv(), cwd, dataDir, env: { ...process.env, ...extraEnv },
              turnConfig: devinTurnConfig({ hooksRuntime: args.hooksRuntime, nativeShellOff: Boolean(args.shellRuntime?.nativeOff) }),
              mcpOff: args.contextRuntime?.mcp?.named ? args.contextRuntime.mcp.suppress ?? [] : [] });
            // 写しのリンクを作れず、止める名前を止められなかった: 右パネルの行に「止められなかった」の印を付ける（ターンは今までと同じ起動で続ける）
            if (launch.mcpOffFailed?.length) await Promise.resolve(args.contextRuntime?.markUnstopped?.(launch.mcpOffFailed)).catch(() => {});
            // ACP の起動時設定はプロセス全体に適用される。会話限定設定を共有保持役へ混ぜない。
            const plan = launch.cleanup ? null : await heldAcpPlan({ dataDir, argv: launch.command, envName: 'PLEIAD_DEVIN_HOLDER' });
            held = plan ? createHeldAcp({ client: plan.client }) : null;
            client = await openClient(cwd, handlers, extraEnv, { held, launch });
            check();
            // Pleiad の MCP は ACP の mcpServers で渡す（type: 'http' が要る。外すと session/new が Invalid params で断る）
            const acpMcp = (name, runtime) => (runtime?.url ? [{ name, type: 'http', url: runtime.url, headers: Object.entries(runtime.headers ?? {}).map(([header, value]) => ({ name: header, value })) }] : []);
            const mcpServers = [...acpMcp('pleiad_context', args.contextRuntime), ...acpMcp(BROWSER_SERVER, args.browserRuntime), ...acpMcp(CONTROL_SERVER, args.controlRuntime), ...acpMcp(COMPUTER_SERVER, args.computerRuntime), ...acpMcp(SHELL_SERVER, args.shellRuntime), ...acpMcp('pleiad_agents', args.agentRuntime)];
            let state;
            if (sessionId) {
              mapper = createDevinMapper(sessionId, mapEmit);
              state = await client.call('session/load', { sessionId, cwd, mcpServers });
            } else {
              state = await client.call('session/new', { cwd, mcpServers });
              sessionId = state?.sessionId;
              if (typeof sessionId !== 'string' || !sessionId) throw new Error(t('devin.errors.notConnected'));
              mapper = createDevinMapper(sessionId, mapEmit);
            }
            remember(sessionId, mapper); active.set(sessionId, client);
            check();
            const mode = args.mode || 'ask';
            if (!Object.hasOwn(modes(), mode)) throw new Error(t('devin.errors.modeUnavailable'));
            const modeOptions = state?.configOptions?.filter(o => o.id === 'mode' || o.category === 'mode') ?? [];
            if (modeOptions.length !== 1 || !choices(modeOptions[0].options).includes(mode)) throw new Error(t('devin.errors.modeUnavailable'));
            state = await client.call('session/set_config_option', { sessionId, configId: modeOptions[0].id, value: mode });
            if (state?.configOptions?.find(o => o.id === modeOptions[0].id)?.currentValue !== mode) throw new Error(t('devin.errors.modeUnavailable'));
            const applied = await applyDevinSelection(client.call.bind(client), sessionId, state.configOptions, requested, { onModel: learn });
            const config = applied.configOptions;
            if (config.find(o => o.id === modeOptions[0].id)?.currentValue !== mode) throw new Error(t('devin.errors.modeUnavailable'));
            verified = new Map([['mode', { id: modeOptions[0].id, value: mode }], ...applied.verified]);
            if (!matchesVerified(config, verified)) throw new Error(t('devin.errors.configChanged'));
            selectedMode = mode;
            liveControls.set(sessionId, {
              setMode: async next => {
                if (!Object.hasOwn(modes(), next)) return false;
                const options = latestSnapshot?.filter(o => o.id === 'mode' || o.category === 'mode') ?? [];
                if (options.length !== 1 || !choices(options[0].options).includes(next)) return false;
                const oldVerified = verified;
                const oldMode = selectedMode;
                verified = null;
                try {
                  const result = await client.call('session/set_config_option', { sessionId, configId: options[0].id, value: next });
                  if (result?.configOptions?.find(o => o.id === options[0].id)?.currentValue !== next) { verified = oldVerified; return false; }
                  selectedMode = next;
                  const nextVerified = new Map(oldVerified);
                  nextVerified.set('mode', { id: options[0].id, value: next });
                  if (!matchesVerified(result.configOptions, nextVerified) || latestSession !== sessionId || !matchesVerified(latestSnapshot, nextVerified)) { verified = oldVerified; selectedMode = oldMode; return false; }
                  verified = nextVerified;
                  return true;
                } catch { verified = oldVerified; selectedMode = oldMode; return false; }
              },
              setModel: async requested => {
                if (!requested || !client?.alive) return false;
                const oldVerified = verified;
                verified = null;
                try {
                  // 途中でモデルを替えると、段はそのモデルの既定に戻る（会話の強さは次のターンで送り直す）
                  const appliedLive = await applyDevinSelection(client.call.bind(client), sessionId, latestSnapshot, { model: requested }, { onModel: learn });
                  const nextVerified = new Map([['mode', { id: [...oldVerified.values()].find(v => v.value === selectedMode)?.id ?? 'mode', value: selectedMode }], ...appliedLive.verified]);
                  if (!matchesVerified(appliedLive.configOptions, nextVerified) || latestSession !== sessionId || !matchesVerified(latestSnapshot, nextVerified)) { verified = oldVerified; return false; }
                  verified = nextVerified;
                  return true;
                } catch { verified = oldVerified; return false; }
              },
            });
            if (latestSession !== sessionId || !matchesVerified(latestSnapshot, verified) || latestMode !== mode) throw new Error(t('devin.errors.configChanged'));
            check();
            // 読み取り専用のモードでは、ブラウザーの指示を「操作しない」に読み替える（agent-browser は読むだけでもデーモンの書き込みが要る。Codex と同じ）
            let browserInstructions = args.browserInstructions;
            if (args.browserEnv && modes()[mode]?.scope === 'readonly') browserInstructions = agentT(args.locale, 'browser.readonlyInstructions');
            prompt = [...(args.shellAppends ?? []), ...(args.notes ?? []), args.botInstructions, args.addedInstructions, args.agentRuntime?.instructions, args.contextRuntime?.prompt, args.visualizeInstructions, browserInstructions, computerPrompt(args.computerRuntime, { locale: args.locale, agent: 'devin' }), args.controlRuntime?.instructions, args.shellRuntime?.instructions, args.secretsRuntime?.instructions, String(args.prompt ?? '')].filter(Boolean).join('\n\n');
            sentText = prompt;
            shownText = [...(args.shellAppends ?? []), ...(args.notes ?? []), String(args.prompt ?? '')].filter(Boolean).join('\n\n');
            // ACP には指示の欄が無いので、指示は本文の前に足して送る。記録の発言には人が書いた分だけを残す（#97）
            initialNativeId = mapper.beginTurn(prompt, shownText);
            rows.set(sessionId, { sessionId, cwd, title: rows.get(sessionId)?.title ?? String(args.prompt ?? '').slice(0, 80), createdAt: rows.get(sessionId)?.createdAt ?? new Date().toISOString(), lastModified: Date.now() });
            emit({ type: 'session', sessionId, model: applied.model, ...(args.sessionId ? {} : { first: true }) });
            // 途中送信: 走っているターンへ session/prompt を重ねる。Devin は同じ回に折り込む（実測 3000.11.92）
            steered = createAcpSteer({ client, sessionId, emit, ready: () => prompting && !closing && !fatal && !local.signal.aborted,
              onSent: text => mapper.queueUser(text),
              // 応答は回の終わりまで返らない（実測 3000.11.92）。折り込んだ時点で渡ったことにする（docs/design.md「配送」）
              confirmOnAccept: true, onCall: () => control?.persistSteer?.() ?? control?.touch?.() });
            if (control) { control.handle = { sessionId }; control.steer = item => steered.steer(item); control.steerConfirms = true; }
            check();
            prompting = true;
            // 再起動直後から応答を拾えるよう、最初の札に要求の id を含める。
            promptId = typeof client.newId === 'function' ? client.newId() : null;
            // 札を先に置き、印を打ってから書く（落ちたとき、新しいサーバーがこのターンを拾えるように）
            bindHolder();
            await new Promise(resolve => setImmediate(resolve));
            held?.markTurn();
            // prompt を渡してから最初の session/update が来るまでも黙っている（Codex・Antigravity と同じく、送る直前に出す）
            emit({ type: 'activity', state: 'thinking' });
            response = client.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] }, { timeoutMs: 0, ...(promptId ? { id: promptId } : {}) });
            sent = true; onPromptDelivered?.(initialNativeId);
            control?.onReady?.();
          }
          const result = await Promise.race([response, stopped]);
          if (fatal) throw fatal;
          if (local.signal.aborted || result?.stopReason === 'cancelled') outcome = 'aborted';
          else if (['max_tokens', 'max_turn_requests'].includes(result?.stopReason)) outcome = 'limited';
          else if (result?.stopReason !== 'end_turn') throw new Error(t('devin.errors.promptFailed'));
        } catch (e) {
          error = fatal ?? e;
          // 再試行可能な一時的な上限（rate limit。解除時刻が読めないものも）は limited へ。sent（session/prompt を書き込み済み）
          // の応答だけに限る: 書き込み前の失敗は undelivered の流れを変えず、送信待ちへ戻せるようにする
          outcome = !fatal && (hostSignal?.aborted || error.aborted) ? 'aborted'
            : (!fatal && sent && error?.backendLimit ? 'limited' : 'error');
        } finally {
          clearTimeout(watchdog); hostSignal?.removeEventListener('abort', onAbort);
          // 途中送信で並んだ分がまだ回っていれば、その決着まで待つ（区切りが来ず次の回に回った分）。
          // 中断・失敗・打ち切りでは待たず、残りは close で拒否されて userMessage.dropped になる。
          // closing を先に立て、drain の間に届いた新しい途中送信は受理しない（次のターンで送る）。
          // drain 中に並んだ分の回が承認を求められるよう、prompting は drain が済むまで下ろさない
          closing = true;
          if (outcome === 'ok') await steered?.drain({ alive: () => !local.signal.aborted && !fatal });
          // 付け直したターンは、走っている途中送信の決着（回の終わりの後に届く返答）を待ってから閉じる
          if (adopt) await client?.settleTrailing?.(1500);
          prompting = false; verified = null; local.abort();
          // ターンが終わった子は、付け直す対象から外してから止める
          held?.endTurn();
          if (client) {
            try { await closeClient(); }
            catch (closeError) {
              error = error ? new AggregateError([error, closeError], `${error.message}; ${closeError.message}`) : closeError;
              outcome = 'error';
            }
          }
          if (sessionId) active.delete(sessionId);
          if (sessionId) liveControls.delete(sessionId);
          if (control) { control.handle = null; control.steer = null; control.steerConfirms = false; control.holder = null; control.backendCard = null; }
          mapper?.finish();
          // 選んだモデル・思考の強さを CLI が断った（送る前に選択肢に無かったものも）: kind: 'model' で知らせ、委譲の自動の振り分けでは次の候補へ回す
          emit({ type: 'turnResult', outcome, ...(sessionId ? { sessionId } : {}), ...(outcome === 'error' ? { error: String(error?.message ?? t('devin.errors.promptFailed')) } : {}),
            ...(outcome === 'error' && modelRejection(error) ? { kind: 'model', pristine: !sent } : {}),
            ...(outcome === 'limited' && error?.backendLimit ? { error: String(error.message), resetsAt: error.backendLimit.resetsAt, window: null } : {}) });
        }
        if (outcome === 'error') throw sent ? error : undelivered(error);
        return { sessionId };
      });
    },
    /**
     * 付け直し（無停止の更新 段 2b。acp-held.mjs）: 保持役が持つ走っている ACP の続きを受ける。card は runTurn が札に置いた分
     * （control.backendCard の { held, devin }）、source は保持役の子（core/adopt.mjs の holderSource）。印から ack までは記録を読み直して
     * 状態を作り（emit の replay）、続きは普通に流して行ごとに ack する。initialize も session の作成も設定の適用も送らない
     */
    async adoptTurn(args) {
      if (!args.card?.held || !args.card.devin || typeof args.source?.write !== 'function') throw new Error('devin: the turn was not on the holder');
      return this.runTurn(args, { source: args.source, card: args.card });
    },
    /**
     * 履歴に残さない 1 回きりの内部呼出し（Issue #180。core/internal-call.mjs → 題・次の発言の候補・bot の心拍・記憶の整理）。
     * DEVIN_SESSIONS_DIR・DEVIN_CONFIG_HOME・XDG_DATA_HOME を呼出しごとの使い捨ての場所へ向け、`--process-model in-process` で
     * 1 回だけ回す（devin-internal.mjs）。`--config` で内蔵ツールを無効化・取り込みを停止し、残余ツールも PreToolUse フックで拒否する。
     */
    // モデルと段の指定が無いときだけ、題と同じ軽い段を選ぶ。
    summaryDefaults: () => ({ model: '' }),
    async internalTurn({ prompt, model, effort, signal } = {}) {
      if (signal?.aborted) return null;
      await sweepInternal();
      const prepared = await prepareDevinInternalHome({ command: argv() });
      let client = null, sessionId = null, text = '', usage = null, lastUsage = null, fatal = null, aborted = false, graceTimer = null;
      const currentUsage = () => usage ?? promptUsage(lastUsage);
      const cancel = () => {
        aborted = true;
        if (!client) return;
        if (sessionId) { try { client.notify('session/cancel', { sessionId }); } catch {} }
        graceTimer = setTimeout(() => { void client.close().catch(() => {}); }, sessionId ? cancelGraceMs : 0);
        graceTimer.unref?.();
      };
      signal?.addEventListener('abort', cancel, { once: true });
      const done = (extra = {}) => ({ text, usage: currentUsage(), nativeId: sessionId, ...extra });
      try {
        const Client = Acp ?? (await import('./devin-acp.mjs')).DevinAcp;
        client = new Client({
          command: prepared.command,
          args: prepared.args,
          cwd: prepared.work,
          env: prepared.env,
          onGone: (error) => { fatal ??= error; },
          onUpdate: (params) => {
            const u = params?.update;
            if (sessionId && params.sessionId !== sessionId) return;
            if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') text += String(u.content.text ?? '');
            if (u?.sessionUpdate === 'usage_update' && u?._meta) {
              lastUsage = {
                inputTokens: u._meta['cognition.ai/inputTokens'],
                outputTokens: u._meta['cognition.ai/outputTokens'],
                cachedReadTokens: u._meta['cognition.ai/cachedReadTokens'],
                totalTokens: u.used,
              };
            }
          },
          onRequest: async (method, params) => {
            if (method !== 'session/request_permission') throw Object.assign(new Error('Unsupported ACP client request'), { code: -32601 });
            const deny = params?.options?.find((o) => o.kind === 'reject_once');
            return { outcome: typeof deny?.optionId === 'string' ? { outcome: 'selected', optionId: deny.optionId } : { outcome: 'cancelled' } };
          },
        });
        if (aborted) return done({ aborted: true });
        const init = await client.start();
        noteVersion(init?.agentInfo?.version);
        if (aborted) return done({ aborted: true });
        const state = await client.call('session/new', { cwd: prepared.work, mcpServers: [] });
        sessionId = typeof state?.sessionId === 'string' && state.sessionId ? state.sessionId : null;
        if (!sessionId) throw new Error(t('devin.errors.notConnected'));
        if (aborted) return done({ aborted: true });
        const requested = {
          ...(typeof model === 'string' && model ? { model } : {}),
          ...(typeof effort === 'string' && effort ? { effort } : {}),
        };
        if (requested.model || requested.effort) {
          await applyDevinSelection(client.call.bind(client), sessionId, state?.configOptions, requested, { onModel: learn });
        } else {
          const low = lightEffort(state?.configOptions);
          if (low) await applyDevinSelection(client.call.bind(client), sessionId, state?.configOptions, { effort: low }, { onModel: learn }).catch(() => {});
        }
        if (fatal) throw fatal;
        if (aborted) return done({ aborted: true });
        const result = await client.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: String(prompt ?? '') }] }, { timeoutMs: 0 });
        usage = promptUsage(result?.usage ?? lastUsage);
        if (aborted || result?.stopReason === 'cancelled') return done({ aborted: true });
        if (fatal) throw fatal;
        if (result?.stopReason !== 'end_turn') throw new Error(t('devin.errors.promptFailed'));
        return done();
      } catch (error) {
        if (aborted || signal?.aborted) return done({ aborted: true });
        const failure = error instanceof Error ? error : new Error(String(error));
        failure.usage ??= currentUsage();
        failure.nativeId ??= sessionId;
        throw failure;
      } finally {
        signal?.removeEventListener('abort', cancel);
        clearTimeout(graceTimer);
        if (client) await client.close().catch(() => {});
        await removeHome(prepared.home);
      }
    },
    /** 次の発言の候補（core/prompt-suggestions.mjs）。内部呼出しと同じ使い捨ての 1 回 */
    async suggestNext({ prompt, signal } = {}) {
      const out = await this.internalTurn({ prompt, signal });
      return out?.aborted ? null : (out?.text ?? null);
    },
    /**
     * 会話の圧縮（/compact）。ACP のスラッシュコマンドは、host が prompt の本文として送る。
     * 手動の区切りはここで出す。Devin 内部の自動圧縮は `_cognition.ai/compaction` 通知で拾い、
     * 走っているターンでは runTurn の onNotification が区切りを出す（transcript の継続ノードは getCompactions が読む）。
     * 第 1 引数の sessionId はネイティブの id（core/conversations.mjs が host の id から訳す）。
     * 前後の文脈量は、Devin が流す usage_update（文脈の占有）から取る。来なければ量は付けない
     *
     * /compact の応答（end_turn）は圧縮が走る**前**に返る（実測 CLI 3000.11.92。圧縮は裏で進み、
     * `_cognition.ai/compaction` 通知と usage_update の減少があとから来る）。返っただけでは完了とせず、
     * 実効を検証する: 通知の completed・使用量の減少・transcript（sessions.db）への継続ノードの追加の
     * どれかを待つ。何も来なければ「圧縮するものがありませんでした」、始まって終わらなければ失敗にする
     */
    async compact({ sessionId, emit, cwd, trigger = 'manual', signal, hostSessionId, hostBackend }) {
      const dir = path.resolve(cwd ?? (await cwdFor(sessionId)) ?? process.cwd());
      const dbFile = devinSessionsDb(dataDir);
      const hostSignal = signal?.signal ?? signal;
      const local = new AbortController();
      let client, fatal = null, usage = null;
      const events = [];   // _cognition.ai/compaction の通知
      let nothingShown = false;
      const onAbort = () => { local.abort(); try { client?.notify('session/cancel', { sessionId }); } catch {} };
      hostSignal?.addEventListener('abort', onAbort, { once: true });
      // リスナーを登録したあとの await は try の中へ（ここで投げるとリスナーが外れない）
      try {
        // 区切りの位置（issue #105）: 直前の発言の uuid を afterMessageId にする（codex.mjs の区切りと同じ形。
        // Devin の発言は時刻を持たないので、画面は uuid アンカーでしか置けない）。
        // ホスト記録の会話は記録の行の uuid、ネイティブだけの会話は再生の行の uuid（どちらも画面の data-uuid と同じ値）
        const last = (hostBackend && hostSessionId
          ? await hostBackend.getMessages(hostSessionId).catch(() => [])
          : cache.get(sessionId)?.messages() ?? []
        ).filter(m => m?.uuid).at(-1);
        const boundary = last?.uuid ? { afterMessageId: last.uuid } : {};
        const known = new Set(devinCompactionsFromDb({ dataDir, sessionId, dbFile }).map(e => e.nativeId));
        const newBoundary = () => devinCompactionsFromDb({ dataDir, sessionId, dbFile }).find(e => !known.has(e.nativeId)) ?? null;
        await historyCloses.wait(sessionId);
        client = await openClient(dir, {
          onGone: error => { fatal = error; local.abort(); },
          onUpdate: params => {
            if (params.sessionId !== sessionId) return;
            const u = params.update;
            if (u?.sessionUpdate === 'usage_update') {
              const used = Number(u.used), size = Number(u.size);
              if (!Number.isFinite(used) || !Number.isFinite(size) || size <= 0) return;
              usage = { usedTokens: used, windowTokens: size };
              emit({ type: 'contextWindow', usedTokens: used, windowTokens: size });
            } else if (u?.sessionUpdate === 'agent_message_chunk' && u._meta?.['cognition.ai/displayMessage']
              && /nothing to compact/i.test(String(u.content?.text ?? ''))) nothingShown = true;
          },
          onNotification: (method, params) => {
            if (method !== '_cognition.ai/compaction' || (params?.sessionId && params.sessionId !== sessionId)) return;
            const event = devinCompactionFromNotification(params);
            if (event) events.push(event);
          },
        });
        await client.call('session/load', { sessionId, cwd: dir, mcpServers: [] });
        if (fatal) throw fatal;
        const before = usage?.usedTokens;
        emit({ type: 'compaction', phase: 'start', trigger, ...boundary });
        emit({ type: 'activity', state: 'compacting' });
        const result = await client.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/compact' }] }, { timeoutMs: 0 });
        if (fatal) throw fatal;
        if (result?.stopReason !== 'end_turn') {
          emit({ type: 'compaction', phase: 'failed', trigger, ...boundary,
            reason: result?.stopReason === 'cancelled' || local.signal.aborted ? t('turn.aborted') : t('devin.errors.promptFailed') });
          return { sessionId };
        }
        // 実効の検証。圧縮は裏で進むので、合図を上限つきで待つ
        const quiet = Date.now() + COMPACT_QUIET_MS, deadline = Date.now() + COMPACT_VERIFY_MS;
        const started = () => events.some(e => e.status === 'started');
        for (let node = null, nextDb = 0;;) {
          const done = events.find(e => e.status === 'completed');
          const declined = events.find(e => e.status === 'failed');
          const after = usage?.usedTokens;
          const dropped = Number.isFinite(before) && Number.isFinite(after) && after < before;
          if (!node && (done || !events.length) && Date.now() >= nextDb) {
            nextDb = Date.now() + 1000;
            node = newBoundary();
          }
          if (done || dropped || node) {
            emit({ type: 'compaction', phase: 'complete', trigger, ...boundary,
              // DB の継続ノードの id を載せると、読み直し（getCompactions）の区切りと照合できる
              ...(node ? { nativeId: node.nativeId } : {}),
              ...(dropped ? { beforeTokens: before, afterTokens: after } : {}),
              ...(done?.summary ?? node?.summary ? { summary: done?.summary ?? node.summary } : {}) });
            return { sessionId };
          }
          if (declined) { emit({ type: 'compaction', phase: 'failed', trigger, ...boundary, reason: declined.reason ?? t('compaction.noCompletion') }); return { sessionId }; }
          if (fatal) throw fatal;
          if (local.signal.aborted) { emit({ type: 'compaction', phase: 'failed', trigger, ...boundary, reason: t('turn.aborted') }); return { sessionId }; }
          // 始まりの合図も無く静かなら「圧縮するものが無かった」。displayMessage の "Nothing to compact." は早めの確定
          if (!started() && (Date.now() > quiet || (nothingShown && !events.length))) {
            emit({ type: 'compaction', phase: 'failed', trigger, ...boundary, reason: t('compaction.nothingToCompact') });
            return { sessionId };
          }
          if (Date.now() > deadline) { emit({ type: 'compaction', phase: 'failed', trigger, ...boundary, reason: t('compaction.noCompletion') }); return { sessionId }; }
          await new Promise(r => { const timer = setTimeout(r, 250); timer.unref?.(); });
        }
      } finally {
        hostSignal?.removeEventListener('abort', onAbort);
        if (client) await client.close().catch(() => {});
      }
    },
    // 自動圧縮を含む区切りを、会話の DB（sessions.db の継続ノード）から読む（core/compaction-history.mjs の形）
    async getCompactions(sessionId) {
      return devinCompactionsFromDb({ dataDir, sessionId });
    },
    async setModelLive(handle, model) {
      return liveControls.get(handle?.sessionId)?.setModel(model) ?? false;
    },
    async setModeLive(handle, mode) {
      return liveControls.get(handle?.sessionId)?.setMode(mode) ?? false;
    },
    async releaseConversation(id) { const client = active.get(id); if (client) await client.close(); cache.delete(id); },
    /**
     * Devin CLI は記録の保持も削除もしないので、Pleiad が夜の整理で古い会話を `devin rm` で消し、空きをファイルから返す（devin-retention.mjs）。
     * 走っているターン（active）の会話は消さず、縮める（DB の入れ替え）のは走っているターンが無いときだけ
     */
    async sweepStorage({ now = Date.now(), ...options } = {}) {
      if (maintenance) return null;
      const retention = await import('./devin-retention.mjs');
      let release;
      const job = retention.sweepDevinSessions({ dataDir, command, now, protect: [...active.keys()], canShrink: () => active.size === 0 && !maintenance, ...options,
        shrink: async args => {
          maintenance = new Promise(resolve => { release = resolve; });
          try { return await (options.shrink ?? retention.shrinkDevinDb)(args); } finally { maintenance = null; release(); }
        } });
      return job;
    },
    /** 会話の記録（Devin の sessions.db の行）が消えていれば true（core/conversations.mjs が、再開の前に記録から新しい会話へ引き継ぐ）。不明は null */
    async transcriptFileMissing(sessionId, { hasMessages = true } = {}) {
      // Devin は最初の発言を送るまで sessions の行を作らない（session/new だけでは `devin rm` も「無い」と答える）。発言の無い会話は消えたとは言えない
      if (!hasMessages || active.has(sessionId)) return false;
      return (await import('./devin-retention.mjs')).devinSessionMissing({ dataDir, sessionId });
    },
    /** サーバーの終了時に、履歴を読むためだけに起こした CLI を残さない。走っているターン（active）はここでは止めない。 */
    async shutdown() { await historyCloses.shutdown(); },

    // ---- 認証 ---------------------------------------------------------------
    //
    // `devin auth` に status / login / logout がある。ログインはブラウザーで行うので端末が要る:
    // Pleiad はコマンドを案内し、`devin auth status` が通るのを見届ける（Antigravity と同じ流れ）。
    // 資格情報は credentials.toml（windsurf_api_key）。使用量は同じ資格情報で読む（devin-usage.mjs）。

    auth: {
      /** `devin auth status` を読む。人向けの文（Logged in … / User: Name:）と、fixture の JSON の両方を受ける */
      async status() {
        // 起動の失敗・時間切れは「ログインしていない」ではない（確かめられなかった）。断定すると、これが唯一のエージェントの人に窓が出る
        let ran = true;
        const { code, out, err } = await runAuth(['auth', 'status']).catch(e => { ran = false; return { code: -1, out: '', err: String(e?.message ?? e) }; });
        const text = `${out}\n${err}`.trim();
        if (!ran) return { loggedIn: false, account: null, unconfirmed: true, detail: null };
        try {
          const parsed = JSON.parse(out.trim());
          if (typeof parsed.authenticated === 'boolean') return { loggedIn: parsed.authenticated, account: parsed.authenticated ? (parsed.name ?? parsed.user ?? null) : null, detail: text.slice(0, 200) || null };
        } catch {}
        if (/logged in/i.test(text)) {
          const account = /^\s*Name:\s*(.+)$/m.exec(text)?.[1]?.trim() || null;
          return { loggedIn: true, account, detail: /via\s+(.+?)[).]/i.exec(text)?.[1]?.trim() || null };
        }
        return { loggedIn: false, account: null, detail: text.slice(0, 200) || null };
      },
      /** ログインは端末でしか受け付けない（OAuth はブラウザー）。コマンドを出し、status が通るまで見張る */
      async login({ emit }) {
        if (pendingAuth) throw new Error(t('devin.auth.loginRunning'));
        pendingAuth = {};
        const watch = loginWatch.begin();
        try {
          if (await signedIn()) {
            emit?.({ type: 'auth', phase: 'done', message: t('devin.auth.alreadyLoggedIn') });
            return;
          }
          const command = [...argv(), 'auth', 'login'].map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
          emit?.({ type: 'auth', phase: 'url', url: command, message: t('devin.auth.runCommand') });
          const until = Date.now() + LOGIN_TIMEOUT_MS;
          while (Date.now() < until) {
            await watch.pause(LOGIN_POLL_MS);
            const done = await signedIn();
            watch.check();
            if (done) {
              emit?.({ type: 'auth', phase: 'done', message: t('devin.auth.loggedIn') });
              return;
            }
          }
          const message = t('devin.auth.loginTimeout');
          emit?.({ type: 'auth', phase: 'error', code: 'TIMEOUT', message });
          throw loginTimeoutError(message);
        } finally {
          pendingAuth = null;
          watch.end();
        }
      },
      /** 待っているログインをやめる（見張りを止める）。login は CANCELLED で返る */
      async cancel() { return loginWatch.cancel(); },
      /** `devin auth logout`。対話は要らないので Pleiad から実行する */
      async logout() {
        const { code, err, out } = await runAuth(['auth', 'logout']);
        if (code !== 0) throw new Error((err || out || t('devin.errors.promptFailed')).trim().slice(0, 300));
      },
    },
    /** 使っている devin の実行ファイルと版（設定の行の名前の下。Claude の cliInfo と同じ形） */
    async cliInfo() {
      const argv = command();
      if (!argv) return null;
      const { code, out } = await runAuth(['--version']).catch(() => ({ code: -1, out: '' }));
      const version = code === 0 ? (/(\d[\d.]*)/.exec(out)?.[1] ?? null) : null;
      return { path: argv[0] === process.execPath && argv[1] ? argv[1] : argv[0], ...(version ? { version } : {}) };
    },
  };

  /** 認証まわりの小さな起動（status・logout・--version）。ターン・モデル一覧の ACP とは別経路 */
  function runAuth(args, { timeoutMs = 15000 } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawnCli(argv(), args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let out = '', err = '', settled = false;
      const finish = (error, code = null) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve({ code, out, err }); };
      const timer = setTimeout(() => { try { child.kill(); } catch {} finish(new Error(t('devin.errors.timeout', { method: args.join(' '), ms: timeoutMs }))); }, timeoutMs);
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
   * 使用枠を使わない（費用の区分が Free の）モデルの id の集まり。`devin models list --format json` だけが費用を持つ（ACP の選択肢には無い）。
   * 会話も常駐の役も起こさない読み取り（in-process）。読めなければ null
   */
  async function freeModels() {
    try {
      const { code, out } = await runAuth(['models', 'list', '--format', 'json', '--process-model', 'in-process']);
      return code === 0 ? readDevinFree(JSON.parse(out)) : null;
    } catch { return null; }
  }
  async function signedIn() {
    return (await authStatusForLogin().catch(() => ({ loggedIn: false }))).loggedIn === true;
  }
  // login の見張りは status() と同じ判定を使う（循環を避けるため分離）
  async function authStatusForLogin() {
    const { out, err } = await runAuth(['auth', 'status']);
    const text = `${out}\n${err}`.trim();
    try {
      const parsed = JSON.parse(out.trim());
      if (typeof parsed.authenticated === 'boolean') return { loggedIn: parsed.authenticated };
    } catch {}
    return { loggedIn: /logged in/i.test(text) };
  }
}

export const backend = createDevinBackend();
