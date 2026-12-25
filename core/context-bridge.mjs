import crypto from 'node:crypto';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { ContextAgentError, contextTools, mcpTransportConfig, hash } from './context-runtime.mjs';
import { t, agentT } from './i18n.mjs';
import { createContextConnections, WARM_IDLE_MS } from './context-connections.mjs';
import { insideDir } from './worktrees.mjs';
import { bootEnv } from './boot-env.mjs';
import { dataDirFromEnv } from './paths.cjs';
import { holderSource } from './adopt.mjs';
import { startHeldMcp, readHeldMcpChildren, initOfLabel, heldMcpPlan, holderRelink, HeldMcpTransport } from './context-mcp-held.mjs';
import { planExternalTools, genericMcpTools, overflowGuideText, searchExternalTools, resolveGenericCall } from './context-mcp-tools.mjs';

export const CONTEXT_MCP_PATH = '/mcp/context';
const CONNECT_CONCURRENCY = 8;
// 開き直しを待つ上限（外部の MCP を起こし直すのに手間取っても、呼び出しを止めっぱなしにしない）
const REOPEN_WAIT_MS = 120_000;
/** 依頼の本文を読む間だけの、無通信の上限（読み終えたら外す。ツールの待ちは tool_timeout_sec が決める） */
const BODY_IDLE_MS = 15_000;
// MCP_CONFIG は mcpTransportConfig（core/context-runtime.mjs）の設定の誤り。文言は言語で変わるので code で見る
const configError = e => e?.code === 'INVALID' || e?.code === 'SECRET_LOCKED' || e?.code === 'MCP_CONFIG';

/**
 * 外部 MCP の実効設定・認証状態を解決する。失敗も状態として返す。
 * 失敗時の status は needs-auth（ログインが要る・トークンが拒まれた）/ failed。
 * item の出所が Pleiad の登録（source: 'ply'）なら、秘密と OAuth のトークンは plyMcp / oauth から取る。
 */
async function resolveServer(item, { cwd, plyMcp, oauth } = {}) {
  const ply = item.origins?.[0]?.source === 'ply';
  const tracker = {};
  let config;
  try {
    if (ply) {
      if (!plyMcp) throw Object.assign(new Error(t('context.bridge.plyUnavailable')), { code: 'INVALID' });
      config = await plyMcp.connection(item.name, cwd);
      if (config.definition.auth === 'oauth') {
        if (!oauth) throw Object.assign(new Error(t('context.bridge.oauthUnavailable')), { code: 'INVALID' });
        // トークンが無ければここで「要ログイン」。ターンの中ではブラウザを開かない
        await oauth.accessToken(item.name, config.definition, config);
        config.fetch = oauth.authFetch(item.name, config.definition, config, tracker);
      }
    } else config = mcpTransportConfig(item, cwd);
  } catch (e) {
    if (e?.code === 'MCP_AUTH_REQUIRED') return { status: 'needs-auth', reason: e.message, ...(e.message === t('mcp.oauth.loginRequired') ? { reasonCode: 'MCP_AUTH_REQUIRED' } : {}) };
    if (!configError(e)) return { status: 'failed', reason: t('context.bridge.configUnreadable') };
    return { status: 'failed', reason: e.unsupported ? t('context.bridge.unsupportedHint', { message: e.message }) : e.message };
  }
  return { config, tracker, ply };
}

/**
 * MCP の一覧（tools / resources / prompts）を nextCursor で全ページ読む。件数・全体の時間の上限は設けない（大きく遅いサーバーも読める）。
 * 暴走の防止は「進んでいるか」で行う: (1) 一度見たカーソルがまた返ったら止める、
 * (2) 新しい項目（keyOf が今までに無い値）が 1 件も無いのに nextCursor があるページが来たら止める。(2) は絞り込み前の生の項目で見る。
 * 1 ページごとの待ちは fetchPage 側の timeout、中断は signal で行う。失敗は code: 'PAGING_LOOP'（文言は呼び出し側が言語で出す）。
 */
export async function listAllPages(fetchPage, { itemsOf = page => page.tools, keyOf = item => item.name, signal } = {}) {
  const cursors = new Set(), keys = new Set(), pages = [];
  let cursor;
  do {
    signal?.throwIfAborted();
    const page = await fetchPage(cursor, { signal });
    pages.push(page);
    let fresh = 0;
    for (const item of itemsOf(page) ?? []) { const key = keyOf(item); if (!keys.has(key)) { keys.add(key); fresh++; } }
    cursor = page.nextCursor;
    if (cursor && (cursors.has(cursor) || !fresh)) throw Object.assign(new Error('paging does not advance'), { code: 'PAGING_LOOP' });
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return pages;
}
const pagingError = e => e?.code === 'PAGING_LOOP' ? t('context.bridge.pagingLoop') : null;
const coreUrl = new URL('./', import.meta.url).href;
const diagnosticCodes = new Set(['PAGING_LOOP', 'MCP_START', 'MCP_AUTH_REQUIRED', 'ENOENT', 'EACCES', 'EPERM',
  'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'ABORT_ERR', 'ERR_INVALID_ARG_TYPE']);

function errorStack(error) {
  // The stack header may contain an upstream message, including multiple lines.
  // Keep only source locations from the local bridge, SDK, and Node runtime.
  if (!(error instanceof Error)) return [];
  const stack = String(error.stack ?? '');
  const header = Error.prototype.toString.call(error);
  if (!stack.startsWith(header + '\n')) return [];
  const frames = [];
  for (const line of stack.slice(header.length + 1).split('\n')) {
    const source = /^\s+at (?:[^()]* \()?((?:file:\/\/\/|node:)[^\s()?\x23]+:\d+:\d+)\)?\s*$/.exec(line)?.[1];
    if (!source) continue;
    if (source.startsWith(coreUrl)) frames.push(`core/${source.slice(coreUrl.length)}`);
    else if (source.startsWith('node:')) frames.push(source);
    else {
      const sdk = /\/node_modules\/(@modelcontextprotocol\/sdk\/[\w/.-]+:\d+:\d+)$/.exec(source)?.[1];
      if (sdk) frames.push(sdk);
    }
  }
  return frames;
}

async function listMetadata(client, kind, signal) {
  const resources = kind === 'resources';
  const fetchPage = (cursor, options) => client[resources ? 'listResources' : 'listPrompts'](cursor ? { cursor } : {}, options);
  const pages = await listAllPages(fetchPage, { itemsOf: page => page[kind], keyOf: item => resources ? item.uri : item.name, signal });
  return pages.flatMap(page => page[kind] ?? []);
}

// 同名ツールを捨てたログは、接続（client）ごと・ツール名ごとに 1 回だけ（一覧の更新のたびに繰り返さない）
const duplicateLogged = new WeakMap();
async function listServerCatalog(client, item, config, log = () => {}, signal) {
  const caps = client.getServerCapabilities(), tools = [], names = new Set();
  const pages = caps?.tools ? await listAllPages((cursor, opts) => client.listTools(cursor ? { cursor } : {}, { timeout: config.timeout, signal: opts.signal }), { signal }) : [];
  for (const list of pages) for (const tool of list.tools) {
    if (item.definition.enabled_tools && !item.definition.enabled_tools.includes(tool.name)) continue;
    if (item.definition.disabled_tools?.includes(tool.name)) continue;
    // 同じサーバーが同名のツールを返したら最初の 1 件だけ使う（tools と binding.calls を食い違わせない）
    if (names.has(tool.name)) {
      const logged = duplicateLogged.get(client) ?? duplicateLogged.set(client, new Set()).get(client);
      if (!logged.has(tool.name)) { logged.add(tool.name); log(`  external MCP: ${item.name} returned duplicate tool "${tool.name}"; ignoring the later one`); }
      continue;
    }
    names.add(tool.name);
    tools.push(tool);
  }
  const snapshot = { caps, tools };
  // 欄なしは未取得（旧版）、[] は 0 件、null は取得失敗。失敗した分は次の実接続で再試行する。
  await Promise.all(['resources', 'prompts'].map(async kind => {
    if (caps?.[kind]) snapshot[kind] = await listMetadata(client, kind, signal).catch(() => null);
  }));
  return snapshot;
}

/**
 * 1 つの外部 MCP につなぐ。stdio は必ず保持役の子として起こす（規則 ①）。
 * held は付け直す子（{ id, source, adopted, init, label }）。保持役を使えない場合は直起動せず接続を失敗させる。
 */
export async function connectServer(item, { cwd, plyMcp, oauth, resolved, cached, onClient = () => {}, key = null, name = null,
  dataDir = null, appVersion = '', held = null, log = () => {} } = {}) {
  resolved ??= await resolveServer(item, { cwd, plyMcp, oauth });
  if (resolved.status) return resolved;
  const { config, tracker, ply } = resolved;
  const client = new Client({ name: 'pleiad-context', version: '1.0.0' }, { capabilities: {} });
  try {
    const fetchImpl = config.fetch ?? fetch;
    // stdio MCP は保持役でしか起こさない。保持役を使えない場合は直起動せず失敗させる。
    let heldChild = held;
    if (!heldChild && config.type === 'stdio') {
      const started = await startHeldMcp({ command: config.command, args: config.args, cwd: config.cwd, env: config.env,
        key: key ?? item.id, serverId: item.id, name: item.name, dataDir: dataDir ?? dataDirFromEnv(), root: bootEnv('PLEIAD_RUNTIME_ROOT'), appVersion, log });
      if (!started) throw Object.assign(new Error('stdio MCP requires the process holder'), { code: 'MCP_HOLDER_REQUIRED' });
      heldChild = { id: started.id, source: started.source, adopted: false, init: null, label: started.label };
    }
    const transport = config.type === 'stdio' ? new HeldMcpTransport({ ...heldChild, relink: holderRelink({ dataDir: dataDir ?? dataDirFromEnv(), root: bootEnv('PLEIAD_RUNTIME_ROOT'), appVersion, log }), log })
      : config.type === 'sse' ? new SSEClientTransport(new URL(config.url), { requestInit: { headers: config.headers, redirect: 'error' }, ...(config.fetch ? { fetch: config.fetch } : {}), eventSourceInit: { fetch: (url, options) => fetchImpl(url, { ...options, headers: { ...options?.headers, ...config.headers }, redirect: 'error' }) } })
      : new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers, redirect: 'error' }, ...(config.fetch ? { fetch: config.fetch } : {}) });
    transport.stderr?.resume(); // Do not publish third-party stderr (may contain credentials).
    onClient(client, transport);
    await client.connect(transport, { timeout: config.timeout });
    transport.stderr?.resume();
    const list = () => listServerCatalog(client, item, config, log);
    // version: 一覧の違いがフォルダーによるものか、版が上がったためかを見分ける（core/context-connections.mjs）
    return { status: 'connected', client, ...(cached ?? await list()), version: client.getServerVersion()?.version, list, cached: !!cached };
  } catch (e) {
    await client.close().catch(() => {});
    if (tracker.authRequired || e?.code === 'MCP_AUTH_REQUIRED') {
      const reason = tracker.authRequired ?? e.message;
      // 「ログインが必要」の定型文なら画面は理由を重ねて出さない（文言ではなく reasonCode で見分ける）
      return { status: 'needs-auth', reason, error: e, ...(reason === t('mcp.oauth.loginRequired') ? { reasonCode: 'MCP_AUTH_REQUIRED' } : {}) };
    }
    if (e?.code === 401 || /\b401\b/.test(String(e?.message ?? ''))) {
      return { status: 'needs-auth', reason: ply ? t('context.bridge.authRequiredPly') : t('context.bridge.authRequiredNative'), error: e };
    }
    return { status: 'failed', reason: pagingError(e) ?? t('context.bridge.connectFailed'), error: e };
  }
}

/**
 * 外部 MCP の口。stdio の MCP を保持役の子として起こし、サーバーを起こし直しても付け直す。
 */
export function createContextBridge({ plyMcp, oauth, warmIdleMs, ledger = null, dataDir = null, appVersion = '', log = () => {}, bodyIdleMs = BODY_IDLE_MS, directToolBudget = null } = {}) {
  const holderDataDir = dataDir ?? dataDirFromEnv();
  const bindings = new Map();
  const opening = new Set();
  const held = new Map();          // 鍵 -> { id, client, child, init, label }（起動で拾った、まだ使っていない保持役の子）
  const heldTimers = new Map();
  const connections = createContextConnections({
    connect: (item, opts) => connectServer(item, { ...opts, plyMcp, oauth, dataDir: holderDataDir, appVersion, log }),
    idleMs: warmIdleMs, snapshots: ledger?.snapshots ?? null,
  });
  let disposed = false;

  function failureMessage(b, request, error, fallback) {
    if (error instanceof ContextAgentError) return error.message;
    log(`  pleiad_context failure ${JSON.stringify({
      at: new Date().toISOString(), sessionId: b.sessionId, ...request,
      type: error instanceof Error ? error.constructor.name : typeof error,
      code: Number.isSafeInteger(error?.code) || diagnosticCodes.has(error?.code) ? error.code : null,
      stack: errorStack(error),
    })}`);
    return pagingError(error) ?? fallback;
  }

  const samePath = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
    const left = path.resolve(a), right = path.resolve(b);
    return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
  };
  /**
   * 保持役の子を木ごと止めて、記録を捨てる（止まったのを待ってから release する）。
   * 起動で拾った子にはこの接続の sub が無く、付けずに kill しても保持役は捨てる。HolderClient.stopChild が先に attach する
   */
  async function stopHeldChild({ client, id, child }, { timeoutMs = 3000 } = {}) {
    const from = Number.isInteger(child?.seq) ? child.seq + 1 : undefined;
    try { return await client.stopChild(id, { waitMs: timeoutMs, from }); } catch { return false; }
  }
  function forgetHeld(key) {
    clearTimeout(heldTimers.get(key));
    heldTimers.delete(key);
    return held.delete(key);
  }
  /** 付け直す保持役の子（この鍵の分）。使ったら地図から外す（子の持ち主は接続になる） */
  function heldFor(key) {
    const entry = held.get(key);
    if (!entry) return null;
    forgetHeld(key);
    const source = holderSource(entry.client, entry.child, { redelivered: true });
    return { id: entry.id, source, adopted: true, init: entry.init, label: entry.label };
  }
  /** この場所の設定から外れた保持役の子を止める（prune と同じ扱い。使われないまま残さない） */
  function closeStaleHeld(keys, cwd) {
    for (const [key, entry] of [...held]) {
      if (keys.has(key) || !samePath(entry.label?.cwd, cwd)) continue;
      forgetHeld(key);
      log(`  external MCP: ${entry.label?.name || key} is no longer in the settings of this place; stopping it`);
      void stopHeldChild(entry);
    }
  }
  /**
   * 起動で、前のサーバーが保持役に残した MCP の子（札の種類が mcp）を拾う（規則 ③: 起動の処理が復元の処理）。
   * 子はまだ使わない（次の利用で acquire が heldFor で取る）。WARM_IDLE_MS 使われなければ止める
   */
  async function adoptHeld() {
    if (disposed || !holderDataDir || !heldMcpPlan()) return 0;
    const { client, children } = await readHeldMcpChildren({ dataDir: holderDataDir, root: bootEnv('PLEIAD_RUNTIME_ROOT'), appVersion, log });
    let count = 0;
    for (const child of children) {
      const key = child.label?.key;
      const init = initOfLabel(child.label);
      if (!key || !init || child.alive === false || held.has(key)) { void stopHeldChild({ client, id: child.id, child }); continue; }
      held.set(key, { id: child.id, client, child, init, label: child.label });
      const timer = setTimeout(() => {
        if (!forgetHeld(key)) return;
        log(`  external MCP: ${child.label?.name || key} was not used after the restart; stopping it`);
        void stopHeldChild({ client, id: child.id, child });
      }, WARM_IDLE_MS);
      timer.unref?.();
      heldTimers.set(key, timer);
      count++;
    }
    return count;
  }

  // 並列の接続や一覧の更新が先に終わっても、登録は常に設定の順（同名のツールは先に登録したもの）。
  function register(binding) {
    binding.dirty = false;
    binding.tools = [...binding.helpers.tools];
    binding.calls.clear(); binding.entries.clear();
    const candidates = [];
    let serverOrder = 0;
    for (const item of binding.runtime.servers) {
      const lease = binding.leases.get(item.id);
      if (!lease) continue;
      const { result, entry } = lease;
      const row = binding.runtime.report.entries.find(e => e.id === item.id);
      const lazy = result.status === 'standby';
      if (result.status !== 'connected' && !lazy) {
        row.status = result.status;
        row.reason = result.reason;
        if (result.reasonCode) row.reasonCode = result.reasonCode; else delete row.reasonCode;
        row.tools = 0; delete row.capabilities;
        continue;
      }
      const { caps } = result;
      let toolOrder = 0;
      for (const tool of result.tools) {
        const name = `m_${hash([item.id, tool.name]).slice(0,24)}`;
        const declaration = { ...tool, name, description: `[${item.name} / ${tool.name}] ${tool.description ?? ''}` };
        binding.calls.set(name, lazy
          ? { lazy: true, entry, item, name: tool.name, tool, lease, serverOrder, toolOrder, direct: false }
          : { client: result.client, name: tool.name, item, entry, tool, serverOrder, toolOrder, direct: false });
        candidates.push({ key: name, serverId: item.id, serverName: item.name, serverOrder, toolOrder, tool, declaration });
        toolOrder++;
      }
      serverOrder++;
      row.status = lazy ? 'standby' : 'connected'; row.tools = result.tools.length; delete row.reason; delete row.reasonCode;
      row.capabilities = Object.keys(caps ?? {});
      const failures = binding.metadataFailures.get(item.id);
      if (failures?.size) { row.status = 'failed'; row.reason = [...failures.values()].join('\n'); }
      binding.entries.set(item.id, { item, caps, lease });
    }
    const plan = planExternalTools(candidates, directToolBudget);
    for (const key of plan.directKeys) {
      const callEntry = binding.calls.get(key);
      if (callEntry) callEntry.direct = true;
    }
    binding.tools.push(...plan.direct);
    binding.deferred = { count: plan.deferredCount, servers: plan.deferredServers };
    binding.overflowGuide = overflowGuideText(binding.runtime.locale, binding.deferred);
    if (plan.deferredCount > 0) {
      binding.tools.push(...genericMcpTools(binding.runtime.locale));
    }
    if (binding.entries.size) {
      binding.tools.push({ name: 'mcp_resources', description: agentT(binding.runtime.locale, 'context.tools.mcp_resources'), inputSchema: { type:'object',properties:{uri:{type:'string'}},additionalProperties:false } });
      binding.tools.push({ name: 'mcp_prompts', description: agentT(binding.runtime.locale, 'context.tools.mcp_prompts'), inputSchema: { type:'object',properties:{name:{type:'string'},arguments:{type:'object',additionalProperties:{type:'string'}}},additionalProperties:false } });
    }
  }
  // 付け直したターンの口を開き直している間の token → 開き終わりの待ち。保持役の CLI は新しいサーバーが待ち受けた直後から pleiad_context を呼べるので、
  // 外部の MCP を起こし直している間に届いた呼び出しは断らずに待たせる
  const reopening = new Map();
  /** token の口をこれから開き直す（open より前、待ち受けた時点で呼ぶ）。返す関数で待ちを解く（開き終えた・開かないと決めた。何度呼んでもよい） */
  function reserve(token) {
    let release;
    const wait = new Promise(resolve => { release = () => { if (reopening.get(token) === wait) reopening.delete(token); resolve(); }; });
    reopening.set(token, wait);
    return release;
  }
  /**
   * token を渡すと、その値で束ねる（会話のあいだ同じ値を使うバックエンド向け。antigravity は agy を会話ごとに
   * 1 本生かし、起動時に受け取った値をターンをまたいで使い続ける）。受け付けるのはこの open が開いている間だけ。
   * 省略時はターンごとに新しい値を作る。
   * restarted: true は、無停止の更新で付け直したターンの開き直し（同じ token。外部の MCP は起こし直すので状態が消えている。R15）。
   * 外部の MCP ごとに、起こし直した後の最初の呼び出しの結果へその旨を添える
   */
  async function open({ runtime, prompt, origin, sessionId = crypto.randomUUID(), isActive, changed = async () => {}, progress = () => {}, authorize = async () => true, signal, token: fixed, restarted = false, activity = () => {} }) {
    if (disposed) throw new Error(t('context.bridge.aborted'));
    if (fixed !== undefined && !/^[a-f0-9]{64}$/.test(fixed)) throw new Error(t('context.bridge.invalidToken'));
    const token = fixed ?? crypto.randomBytes(32).toString('hex'), helpers = contextTools(runtime, prompt);
    const binding = { origin, sessionId, isActive, runtime, helpers, controller: new AbortController(), tools: [...helpers.tools], leases: new Map(), entries: new Map(), metadataFailures: new Map(), calls: new Map(), pending: new Set(), changed, authorize, activity, closed: false,
      restarted: new Set(restarted ? runtime.servers.map(item => item.id) : []) };
    let closing;
    const close = () => {
      if (closing) return closing;
      binding.closed = true;
      binding.controller.abort();
      signal?.removeEventListener('abort', aborted);
      // 同じ token で次のターンが先に束ね直していれば、そちらは消さない
      if (bindings.get(token) === binding) bindings.delete(token);
      closing = (async () => {
        await Promise.allSettled([
          ...[...binding.leases.values()].map(lease => lease.release(binding.discard)),
          ...binding.pending,
        ]);
      })();
      return closing;
    };
    const aborted = () => { binding.discard = true; void close(); };
    binding.close = close;
    binding.refresh = async () => {
      binding.dirty = true;
      if (binding.ready && !binding.closed) { register(binding); await changed(); }
    };
    // 共有の接続が起きた・失敗したとき、standby（起動中）の行を確定の状態へ進める（core/context-connections.mjs が全利用者に知らせる）
    binding.mcpStarted = (entry, result) => {
      // 呼んでいない会話も、写しではなく接続の結果を見る（起きた後に取り直した一覧が、この会話にも登録される）
      const lease = binding.leases.get(entry.id);
      if (result.status === 'connected' && lease?.entry === entry) lease.result = result;
      const row = binding.runtime.report.entries.find(e => e.id === entry.id);
      if (!row || !['standby', 'starting'].includes(row.status)) return;
      if (result.status === 'connected') { row.status = 'connected'; row.tools = result.tools.length; row.capabilities = Object.keys(result.caps ?? {}); delete row.reason; delete row.reasonCode; }
      else { row.status = result.status === 'needs-auth' ? 'needs-auth' : 'failed'; row.reason = result.reason; if (result.reasonCode) row.reasonCode = result.reasonCode; }
      void binding.changed();
    };
    signal?.addEventListener('abort', aborted, { once: true });
    opening.add(binding);
    try {
      if (runtime.servers.length > 32) throw new Error(t('context.bridge.tooManyServers'));
      const results = new Array(runtime.servers.length), keys = new Set();
      let next = 0;
      const worker = async () => {
        while (next < runtime.servers.length) {
          const index = next++, item = runtime.servers[index];
          if (signal?.aborted || binding.closed) return;
          const resolved = await resolveServer(item, { cwd: runtime.policy.cwd, plyMcp, oauth });
          if (signal?.aborted || binding.closed) return;
          if (resolved.status) results[index] = { result: resolved, release: () => {} };
          else {
            const key = connections.keyFor(item, resolved.config);
            keys.add(key);
            // 一覧の写しがあれば起こさず standby。無いものだけ、従来どおりこの場で 1 回つないで一覧を覚える（progress はつなぐものだけ）
            const snapshot = connections.snapshotFor(item, resolved.config);
            if (!snapshot) progress({ current: index + 1, total: runtime.servers.length, name: item.name });
            const lease = await connections.acquire(item, resolved, binding, restarted, { lazy: Boolean(snapshot), heldFor });
            if (signal?.aborted || binding.closed) { await lease.release(true); return; }
            results[index] = lease;
            binding.leases.set(item.id, lease);
          }
        }
      };
      // 全 worker の回収を待つ。1 本の例外で残りの接続を置き去りにしない。
      const workers = await Promise.allSettled(Array.from({ length: Math.min(CONNECT_CONCURRENCY, runtime.servers.length) }, worker));
      const failed = workers.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      if (signal?.aborted || binding.closed) throw new Error(t('context.bridge.aborted'));
      connections.prune(keys, runtime.policy.cwd);
      closeStaleHeld(keys, runtime.policy.cwd);
      for (const [index, item] of runtime.servers.entries()) binding.leases.set(item.id, results[index]);
      register(binding);
      // 保持役の子に付け直した分は、状態が消えていない（initialize も送り直していない）。「起こし直した」の断りを付けない
      for (const [id, lease] of binding.leases) if (lease?.held) binding.restarted.delete(id);
      for (const item of runtime.servers) {
        const row = runtime.report.entries.find(e => e.id === item.id);
        if (row.status !== 'connected' && row.status !== 'standby') {
          await binding.leases.get(item.id)?.release(true);
          binding.leases.delete(item.id);
          await changed();
        }
      }
      if (signal?.aborted || binding.closed || disposed) throw new Error(t('context.bridge.aborted'));
      // 失敗行の changed/close を待つ間に届いた一覧も、公開する前に取り込む。
      if (binding.dirty) register(binding);
      binding.ready = true;
      bindings.set(token, binding);
      runtime.report.status = 'ready'; await changed();
      if (signal?.aborted || binding.closed || disposed) throw new Error(t('context.bridge.aborted'));
      // locale は会話の言語。agy（antigravity）はエージェント定義の文と中継のエラーをこの言語で作る。
      // shape: 担当と渡すツールの名前。会話のあいだプロセスを生かすバックエンド（antigravity）は、これが変わったら起こし直す
      // （設定の変更で担当や外部 MCP が変わっても、起動時に受け取ったツール一覧のままになるため）
      // 止める名前（名前ごとの一覧）は、あるときだけ含める。無ければ今までの値のまま（更新の直後に待機中のエージェントを起こし直さない）
      const suppress = runtime.mcp?.suppress ?? [];
      const docSig = runtime.docs
        ? [[
            (runtime.docs.instruction?.suppress ?? []).map(x => x.realPath),
            (runtime.docs.instruction?.deliver ?? []).map(x => x.realPath),
            (runtime.docs.skill?.suppress ?? []).map(x => x.id),
            (runtime.docs.skill?.deliver ?? []).map(x => x.id),
          ]]
        : [];
      const shape = hash([runtime.owners, binding.tools.map(tool => tool.name), ...(suppress.length ? [suppress] : []), ...docSig]);
      // held: 保持役の子に付け直した外部 MCP の id（起こし直していない。状態が残っている）
      const heldIds = [...binding.leases].filter(([, lease]) => lease?.held).map(([id]) => id);
      // sections: prompt の内訳（Pleiad が足した文の量を数える。core/instruction-amount.mjs）
      // partial: 読めないファイルがあって、この回の prompt は一部が欠けている（会話の最初の prompt は固定され、次に読めた分は末尾の知らせで渡る。core/prompt-freeze.mjs）
      // markUnstopped: 止めるはずだった自分の MCP（mcp.suppress）を、起動のときに止められなかった（写しの置き場のリンクを作れなかった）。
      // その行を「自分の側を使う」に戻し、鍵の理由 'nolinks' を付ける（右パネルが、off なのにつながっていることと、その理由を出す）
      const markUnstopped = async (names = []) => {
        const set = new Set(names);
        let touched = false;
        for (const row of runtime.report.entries) {
          if (row.kind !== 'mcp' || !set.has(row.name) || row.status !== 'removed' || row.nativeLock) continue;
          row.status = 'excluded';
          row.reason = t('context.runtime.agentOwn');
          row.nativeLock = 'nolinks';
          delete row.tools;
          touched = true;
        }
        if (touched && !binding.closed) await changed();
      };
      const promptText = binding.overflowGuide ? [helpers.prompt, binding.overflowGuide].filter(Boolean).join('\n\n') : helpers.prompt;
      const sections = binding.overflowGuide
        ? { ...helpers.sections, guide: [helpers.sections.guide, binding.overflowGuide].filter(Boolean).join('\n\n') }
        : helpers.sections;
      return { owners: runtime.owners, mcp: runtime.mcp ?? { named: false, suppress: [] }, docs: runtime.docs ?? null, prompt: promptText, partial: Boolean(helpers.partial), sections, locale: runtime.locale, url: `${origin}${CONTEXT_MCP_PATH}`, headers: { Authorization: `Bearer ${token}` }, shape, held: heldIds, close, markUnstopped };
    } catch (e) { binding.discard = true; await close(); throw e; }
    finally { opening.delete(binding); }
  }
  function metadataFallback(b, request) {
    return request.tool ? agentT(b.runtime.locale, 'context.errors.callFailed') : 'MCP metadata request failed';
  }
  async function metadata(b, request, kind, params = {}) {
    const resource = kind === 'resources';
    const selected = resource ? params.uri : params.name;
    let reportChanged = false;
    async function clientOf({ lease }, diagnostic) {
      if (lease.result.status === 'connected') return lease.result.client;
      diagnostic.phase = 'wake';
      const { result } = await connections.wake(lease, b);
      if (result.status !== 'connected') throw result.error ?? Object.assign(new Error(), { code: 'MCP_START' });
      reportChanged = true;
      return result.client;
    }
    if (selected) {
      const match = /^(?:pleiad|ply)-mcp:([a-f0-9]+):(.*)$/.exec(selected); // legacy-name-ok
      const entry = match && b.entries.get(match[1]);
      const item = entry?.item ?? (match && b.runtime.servers.find(item => item.id === match[1]));
      if (!item) throw new Error('Unknown MCP metadata');
      const diagnostic = { ...request, server: item.name, phase: 'read' };
      try {
        if (!entry) throw Object.assign(new Error(), { code: 'MCP_START' });
        const client = await clientOf(entry, diagnostic);
        diagnostic.phase = 'read';
        const key = decodeURIComponent(match[2]);
        const options = { signal: b.controller.signal };
        return await (resource ? client.readResource({ uri: key }, options) : client.getPrompt({ name: key, arguments: params.arguments }, options));
      } catch (e) {
        const reason = failureMessage(b, diagnostic, e, metadataFallback(b, request));
        throw new ContextAgentError(`${reason} (${item.name})`);
      } finally {
        if (reportChanged && !b.closed) { register(b); await b.changed(); }
      }
    }
    const rows = [], field = resource ? 'uri' : 'name', signal = b.controller.signal;
    for (const [id, entry] of [...b.entries]) {
      if (!entry.caps?.[kind]) continue;
      const diagnostic = { ...request, server: entry.item.name, phase: 'list' };
      try {
        const { lease } = entry;
        let listed;
        if (lease.result.status === 'standby') {
          if (lease.result[kind] === undefined) {
            // 旧版の写し。起動に伴う取り直しで両方の一覧を覚える。
            await clientOf(entry, diagnostic);
            diagnostic.phase = 'list';
            await lease.entry.background;
          }
          listed = lease.result[kind];
        } else {
          listed = await listMetadata(lease.result.client, kind, signal);
        }
        if (!listed) throw new Error('MCP metadata unavailable');
        for (const item of listed) rows.push({ ...item, [field]: `pleiad-mcp:${id}:${encodeURIComponent(item[field])}` });
        const failures = b.metadataFailures.get(id);
        if (failures?.delete(kind)) {
          if (!failures.size) b.metadataFailures.delete(id);
          reportChanged = true;
        }
      } catch (e) {
        signal.throwIfAborted();
        const fallback = diagnostic.phase === 'wake' ? t('context.bridge.connectFailed') : t('context.bridge.metadataListFailed', { kind });
        const failures = b.metadataFailures.get(id) ?? new Map();
        failures.set(kind, failureMessage(b, diagnostic, e, fallback));
        b.metadataFailures.set(id, failures);
        reportChanged = true;
      }
    }
    if (reportChanged && !b.closed) { register(b); await b.changed(); }
    return { [kind]: rows };
  }
  async function callExternal(b, call, args, diagnostic) {
    // standby の MCP は最初の呼び出しで起きる。起きる間は行を「起動しています」にし、活動の帯にも出す（承認は呼び出し側が先に済ませる）。
    // 起動に失敗したら lazy のまま残し、次の呼び出しで起こし直す（失敗した entry は退役済みなので、wake が新しく取り直す）
    if (call.lazy) {
      diagnostic.phase = 'wake';
      const row = b.runtime.report.entries.find(e => e.id === call.item.id);
      if (row && ['standby', 'failed', 'needs-auth'].includes(row.status)) { row.status = 'starting'; await b.changed(); }
      b.activity?.('mcpStart', call.item.name);
      let woken;
      try { woken = await connections.wake(call.lease, b); }
      catch (e) { woken = { result: { status: 'failed', error: e } }; }
      b.activity?.('thinking');
      if (woken.entry) call.entry = woken.entry;
      if (woken.result.status !== 'connected') {
        // 一覧を作り直しても（register）、写しのツールを standby のまま広告し続ける
        if (row && row.status === 'starting') { row.status = woken.result.status === 'needs-auth' ? 'needs-auth' : 'failed'; row.reason = woken.result.reason ?? t('context.bridge.connectFailed'); if (woken.result.reasonCode) row.reasonCode = woken.result.reasonCode; }
        await b.changed();
        throw woken.result.error ?? Object.assign(new Error(), { code: 'MCP_START' });
      }
      call.lazy = false; call.client = woken.result.client;
    }
    diagnostic.phase = 'call';
    const invoke = () => call.client.callTool({ name: call.name, arguments: args }, undefined,
      { timeout: Math.min(300000, (call.item.definition.tool_timeout_sec ?? 60) * 1000), signal: b.controller.signal });
    let result, failure;
    try { result = await invoke(); } catch (e) { failure = e; }
    if (!failure && !result?.isError) return result;
    if (b.closed || !b.isActive()) throw new Error('Turn ended');
    // 接続を再利用している間の一覧変更も拾う。仕様が同じ業務エラーを二重実行しない。
    const snapshot = await call.entry.refresh();
    const current = snapshot.tools.find(tool => tool.name === call.name);
    // 実行前のツール/引数検証で拒まれ、入力仕様が変わった場合だけ再試行する。
    const rejectedBeforeCall = [-32601, -32602].includes(failure?.code);
    if (rejectedBeforeCall && current && hash(current.inputSchema) !== hash(call.tool.inputSchema) && !b.closed && b.isActive()) return invoke();
    if (!current) throw new Error('Unknown tool');
    if (failure) throw failure;
    return result;
  }
  async function handle(req, res) {
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '')?.[1];
    if (!bindings.has(token) && reopening.has(token)) {
      let timer;
      await Promise.race([reopening.get(token), new Promise(resolve => { timer = setTimeout(resolve, REOPEN_WAIT_MS); })]);
      clearTimeout(timer);
    }
    const b = bindings.get(token);
    if (!b || b.closed || !b.isActive()) return json(401, { error: 'Active context required' });
    if (req.headers.origin && req.headers.origin !== b.origin) return json(403, { error: 'Origin not allowed' });
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
    let m;
    try {
      const chunks = []; let bytes = 0;
      req.setTimeout(bodyIdleMs, () => req.destroy());
      for await (const c of req) { bytes += c.length; if (bytes > 1024*1024) return json(413, {}); chunks.push(c); }
      // 外部 MCP の起動とツールの実行は 15 秒を超えうる。本文の上限を残すと、返す前に接続を切ってしまう
      req.setTimeout(0);
      m = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { return json(400, { error: 'Invalid JSON' }); }
    if (m?.jsonrpc !== '2.0' || typeof m.method !== 'string') return json(400, {});
    if (!Object.hasOwn(m,'id')) { res.writeHead(202); return res.end(); }
    const reply = result => json(200, { jsonrpc: '2.0', id: m.id, result });
    const error = message => json(200, { jsonrpc: '2.0', id: m.id, error: { code: -32602, message } });
    if (!b.isActive() || b.closed) return error('Turn ended');
    if (m.method === 'initialize') {
      const instructions = [b.helpers.externalMcp, b.overflowGuide].filter(Boolean).join('\n');
      return reply({ protocolVersion: ['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(m.params?.protocolVersion) ? m.params.protocolVersion : '2025-06-18', capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: 'Pleiad Context', version: '1.0.0' }, ...(instructions ? { instructions } : {}) });
    }
    if (m.method === 'ping') return reply({});
    if (m.method === 'ply/bootstrap') return reply({ prompt: b.overflowGuide ? [b.helpers.prompt, b.overflowGuide].filter(Boolean).join('\n\n') : b.helpers.prompt });
    if (m.method === 'tools/list') return reply({ tools: b.tools });
    if (['resources/list','resources/read','prompts/list','prompts/get'].includes(m.method)) {
      const request = { method: m.method, tool: null, phase: 'metadata' };
      try { return reply(await metadata(b, request, m.method.startsWith('resources') ? 'resources' : 'prompts', m.params)); }
      catch (e) { return error(failureMessage(b, request, e, metadataFallback(b, request))); }
    }
    if (m.method !== 'tools/call') return error('Method not supported');
    const toolName = m.params?.name;
    if (!b.tools.some(t => t.name === toolName)) return error('Unknown tool');
    const directCall = b.calls.get(toolName);
    const isGenericSearch = toolName === 'mcp_search';
    const isGenericCall = toolName === 'mcp_call';
    const request = { method: m.method, tool: toolName, ...(directCall && { server: directCall.item.name }), phase: isGenericCall ? 'resolve' : 'authorize' };
    const work = (async () => {
      try {
        if (isGenericSearch) {
          request.phase = 'search';
          const found = searchExternalTools(b.calls, m.params.arguments ?? {}, b.runtime.locale);
          return { content: [{ type: 'text', text: JSON.stringify(found) }] };
        }
        let call = directCall;
        let callArgs = m.params.arguments ?? {};
        if (isGenericCall) {
          const resolved = resolveGenericCall(b.calls, m.params.arguments, b.runtime.locale);
          call = resolved.call;
          callArgs = resolved.toolArgs;
          request.tool = resolved.key;
          request.server = call.item.name;
          request.via = 'mcp_call';
          request.phase = 'authorize';
        }
        const verdict = call ? await b.authorize(call.item.name, call.name, callArgs) : true;
        // 更新で承認の依頼を取り下げた（断ったのではない）。取り下げの文をそのまま返す
        if (verdict?.withdrawn) return { isError: true, content: [{type:'text',text:verdict.withdrawn}] };
        if (!verdict) return { isError: true, content: [{type:'text',text:agentT(b.runtime.locale, 'context.errors.mcpDeclined')}] };
        if (b.closed || !b.isActive()) throw new Error('Turn ended');
        const isMetadata = ['mcp_resources', 'mcp_prompts'].includes(toolName);
        request.phase = isMetadata ? 'metadata' : 'call';
        const result = call
          ? await callExternal(b, call, callArgs, request)
          : isMetadata
            ? { content: [{ type: 'text', text: JSON.stringify(await metadata(b, request, toolName === 'mcp_resources' ? 'resources' : 'prompts', m.params.arguments)) }] }
            : await b.helpers.call(toolName, m.params.arguments);
        request.phase = 'report';
        if (call) { const row = b.runtime.report.entries.find(e => e.id === call.item.id); row.calls = (row.calls ?? 0) + 1; }
        await b.changed();
        if (call && b.restarted.delete(call.item.id)) return { ...result, content: [{ type: 'text', text: agentT(b.runtime.locale, 'context.errors.mcpRestarted') }, ...(result?.content ?? [])] };
        return result;
      } catch (e) { return { isError: true, content: [{ type: 'text', text: failureMessage(b, request, e, agentT(b.runtime.locale, 'context.errors.callFailed')) }] }; }
    })();
    b.pending.add(work);
    try { return reply(await work); } finally { b.pending.delete(work); }
  }
  /**
   * dir の中（同じ場所を含む）を cwd に起こした stdio の MCP を畳む（worktree を消す前）。
   * http/sse はプロセスを起こさないので対象外。畳まれた分は次の利用で起き直る（遅延起動と同じ形）。
   * 保持役に残っていてまだ使っていない子（起動で拾った分）も、同じ場所なら止める
   */
  const closeUnder = async dir => {
    const unused = [...held].filter(([, entry]) => insideDir(entry.label?.cwd, dir));
    for (const [key] of unused) forgetHeld(key);
    const [folded] = await Promise.all([
      connections.closeWhere(entry => entry.resolved?.config?.type === 'stdio' && insideDir(entry.resolved.config.cwd, dir)),
      ...unused.map(([, entry]) => stopHeldChild(entry)),
    ]);
    return folded + unused.length;
  };
  /** 使用中の子と、起動で拾ってまだ使っていない子を止める。 */
  function dispose() {
    disposed = true;
    const unused = [...held.values()];
    for (const key of [...held.keys()]) forgetHeld(key);
    const closed = [...new Set([...bindings.values(), ...opening])].map(b => { b.discard = true; return b.close(); });
    return Promise.allSettled([connections.dispose(), ...closed, ...unused.map(entry => stopHeldChild(entry))]);
  }
  return { open, handle, reserve, closeUnder, dispose, adoptHeld };
}
