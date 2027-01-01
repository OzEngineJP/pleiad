import { browserPerson } from './person-storage.mjs';
import { remoteBridge } from './shell-bridge.mjs';
import { isHostId } from './host-ref.mjs';
import { createSlowClient } from './slow-client.mjs';
import { createPlusHostTransport } from './plus-host-transport.mjs';
import { ownPersonalTenant } from './workspace-key.mjs';

/**
 * Workspace data uses the host's authenticated HTTP channel.
 * places: the host keeps pages on this PC and on Plus and answers each when a request names it (`place`). The screen then
 * reads both and shows them as two sections. Without it, the host's one list is shown as it always was.
 * @param {{ fetch?: typeof fetch, generation?: () => unknown, places?: boolean }} options
 */
export function createWorkspaceHttpTransport({ fetch: send = globalThis.fetch.bind(globalThis), generation = () => 0, places = false } = {}) {
  return {
    places,
    /**
     * @param {string} operation
     * @param {Record<string, unknown>} input
     * @param {{ signal?: AbortSignal }} options
     */
    async requestWorkspace(operation, input, { signal } = {}) {
      if (!/^[a-z][a-zA-Z]+$/.test(operation)) throw new TypeError('Invalid workspace operation');
      const started = generation();
      const response = await send('/workspace-data/' + operation, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      });
      const result = await response.json();
      signal?.throwIfAborted();
      if (started !== generation()) throw new DOMException('Workspace connection changed', 'AbortError');
      if (!response.ok) {
        throw Object.assign(new Error(result.message ?? 'Workspace request failed'), {
          code: result.code, status: response.status, quota: result.quota, detail: result.detail,
        });
      }
      return result;
    },
  };
}

/**
 * Select the Plus reader when the application was started from a pinned release.
 * @param {{
 *   plus?: ReturnType<typeof import('./ui/data/plus-workspace.mjs').createPlusWorkspaceReader>,
 *   fetch?: typeof fetch,
 *   generation?: () => unknown,
 * }} options
 */
export function createWorkspaceDataTransport({ plus, ...hostOptions } = {}) {
  return plus ?? createWorkspaceHttpTransport({ places: true, ...hostOptions });
}

export const PLUS_WORKSPACE_KEY = 'pleiad.plusWorkspace.v1';
const releaseStartup = /^\/_app\/releases\/([a-f0-9]{64})\/startup\.json$/;
const reloginKey = 'pleiad.plus.relogin';
const reloginIntervalMs = 60_000;

/**
 * The release server injects the startup URL only into the pinned browser app.
 * @param {string} startup
 * @param {Location} location
 * @param {typeof fetch} send
 */
export function createPlusBrowserTransport(startup, location, send = globalThis.fetch.bind(globalThis), {
  reload = () => location.reload?.(),
  // sessionStorage は、使えない設定では触るだけで例外になる。使うときに取る（取れなければ読み直さない）。
  storage = () => globalThis.window?.sessionStorage,
  workspaceStorage = () => globalThis.window?.localStorage,
  // entrance: 起動の入口（web/plus-entrance.mjs）がログインを確かめ、admit() を呼ぶまで、quiet でない読み込み（loadSession と、
  // それを通る loadScope・workspaceRequest など）を始めない。入口より先に走った部品（左の列のワークスペースの切り替えが起動時に読む
  // client など）の 401 が、ログアウト中・ログインの途中に「期限切れ」の印を付けて読み直すのを防ぐ。印はログイン中の 401 にだけ付く
  entrance = false,
} = {}) {
  const query = new URLSearchParams(location.search);
  let session;
  let workspace;
  let admit = () => {};
  /** @type {Promise<void> | null} */
  let admitted = entrance ? new Promise(resolve => { admit = resolve; }) : null;

  // ログインの期限が切れた（401）とき、同じ画面を 1 回だけ読み直す。入口（web/plus-entrance.mjs）が Google のログインを黙って確かめて
  // （アカウントのログインが残っていれば）このページへ戻してくれるので、画面の中でログインを持ち直す必要は無い。
  // 戻ってもまた 401 のとき（ログアウト直後・アカウント側のログインも切れている）に読み直しを繰り返さないよう、直前の 1 分は見送る。
  function reloadForLogin() {
    try {
      const memory = storage();
      if (!memory) return;
      const last = Number(memory.getItem(reloginKey));
      if (Date.now() - last < reloginIntervalMs) return;
      memory.setItem(reloginKey, String(Date.now()));
      reload();
    } catch {
      // 記録できなければ読み直さない（繰り返しになりうるため）。呼び出し元は今までどおり 401 の失敗を受け取る。
    }
  }

  async function request(path, { body, csrf, signal, quiet } = {}) {
    const response = await send(path, {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      ...(csrf && { method: 'POST', headers: { 'X-CSRF-Token': csrf,
        ...(body !== undefined && { 'Content-Type': 'application/json' }) }, body: JSON.stringify(body) }),
    });
    if (response.status === 401 && !quiet) reloadForLogin(); // quiet: 入口（起動時）が 401 を受ける。読み直さない
    if (!response.ok) {
      const json = await response.json().catch(() => ({}));
      const error = json.error ?? json;
      const codes = { 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND' };
      throw Object.assign(new Error(error.message ?? 'Plus request failed'), {
        code: /^[A-Z_]+$/.test(error.code) ? error.code : codes[response.status] ?? error.code,
        status: response.status, reason: error.code, quota: error.quota,
      });
    }
    return response.json();
  }

  function loadSession({ quiet } = {}) {
    // 入口がログインを確かめるまでは待つ（ログインしていなければ、入口の画面が覆ったまま終わらない）
    if (admitted && !quiet) return admitted.then(() => loadSession());
    session ??= (async () => {
      const release = releaseStartup.exec(startup)?.[1];
      if (!release) throw new Error('Invalid Plus startup URL');
      const [manifest, account] = await Promise.all([request(startup, { quiet }), request('/session', { quiet })]);
      if (manifest.release !== release || !account.csrf || manifest.api?.browser !== 1 || account.appApi?.browser !== 1) {
        throw new Error('Incompatible Plus startup contract');
      }
      const requested = query.get('workspace') ?? query.get('tenant');
      const uid = account.uid ?? account.accountId ?? '';
      const screenOwner = browserPerson(uid, workspaceStorage, PLUS_WORKSPACE_KEY);
      let savedWorkspace = null;
      try {
        const raw = JSON.parse(workspaceStorage()?.getItem(PLUS_WORKSPACE_KEY) ?? 'null');
        if (raw && raw.uid === uid && typeof raw.tenantId === 'string') savedWorkspace = raw.tenantId;
      } catch {}
      if (requested && account.personalAccess?.mode !== 'blocked' && !account.tenants.some(item => item.id === requested.toLowerCase())) {
        throw Object.assign(new Error('Plus workspace not found'), { code: 'FORBIDDEN', status: 403, reason: 'workspace_not_found' });
      }
      const tenant = (requested ? account.tenants.find(item => item.id === requested.toLowerCase()) : null)
        ?? (savedWorkspace ? account.tenants.find(item => item.id === savedWorkspace) : null)
        ?? account.tenants.find(item => item.id === account.preferredTenant)
        ?? ownPersonalTenant(account.tenants) ?? account.tenants[0];
      if (uid && tenant?.id) {
        try { workspaceStorage()?.setItem(PLUS_WORKSPACE_KEY, JSON.stringify({ uid, tenantId: tenant.id })); } catch {}
      }
      return { manifest, account, tenant, screenOwner };
    })().catch(error => { session = undefined; throw error; });
    return session;
  }

  /** GET /session をもう一度読む。別の人・違う契約の答えと、今のワークスペースが無い答えは null */
  async function rereadSession({ account, tenant }) {
    const next = await request('/session', { quiet: true });
    const uid = account.uid ?? account.accountId;
    const current = next.tenants?.find(item => item.id === tenant.id);
    if (!uid || (next.uid ?? next.accountId) !== uid || !current || !next.csrf || next.appApi?.browser !== 1) return null;
    return { next, current };
  }

  // 契約の再開から戻った時は、接続が参照する同じセッションを更新する。
  async function refreshPersonalAccess() {
    const { account, tenant } = await loadSession({ quiet: true });
    if (!tenant?.own || account.personalAccess?.mode !== 'read_only') return false;
    const answer = await rereadSession({ account, tenant });
    if (!answer?.current.own || (answer.next.personalAccess && answer.next.personalAccess.mode !== 'active')) return false;
    Object.assign(account, answer.next, { personalAccess: answer.next.personalAccess });
    return true;
  }

  // 設定でワークスペースの名前・削除予定を変えた、組織をつくったあとに、覚えているワークスペースの一覧だけを新しくする。
  // 接続などが参照している今のワークスペースは、同じ物のまま中身を替える（deleteAt は、予定が無いとき答えに入らない）
  async function refreshTenants() {
    const { account, tenant } = await loadSession({ quiet: true });
    const answer = tenant && await rereadSession({ account, tenant });
    if (!answer) return false;
    Object.assign(tenant, { deleteAt: undefined }, answer.current);
    account.tenants = answer.next.tenants.map(item => item.id === tenant.id ? tenant : item);
    return true;
  }

  function loadScope() {
    workspace ??= (async () => {
      const { account, tenant } = await loadSession();
      if (!account.pagesEnabled || !tenant) throw Object.assign(new Error('Plus workspace unavailable'), { code: 'FORBIDDEN' });
      const { workspace_id: workspaceId } = await request('/session/tenants/' + encodeURIComponent(tenant.id) + '/workspace', {
        csrf: account.csrf,
      });
      if (!workspaceId) throw Object.assign(new Error('Plus workspace unavailable'), { code: 'NOT_FOUND' });
      return { csrf: account.csrf, scope: { tenantId: tenant.id, workspaceId } };
    })().catch(error => { workspace = undefined; throw error; });
    return workspace;
  }

  async function workspaceRequest(operation, input, { signal } = {}) {
    if (!/^[a-z][a-zA-Z]+$/.test(operation)) throw new TypeError('Invalid workspace operation');
    const { scope, csrf } = await loadScope();
    signal?.throwIfAborted();
    return request('/session/workspace-data-v2/' + operation, { csrf, signal, body: { ...input, version: 1, scope } });
  }

  async function syncRequest(operation, body, { signal } = {}) {
    if (operation !== 'authorize' && operation !== 'exchange') throw new TypeError('Invalid page sync operation');
    const { csrf } = await loadScope();
    return request('/session/workspace-page-sync/' + operation, { csrf, body, signal });
  }

  // データベースの変更の知らせに使う接続券（Plus の POST /session/.../databases/{id}/connection-ticket）
  async function databaseTicket(databaseId, { signal } = {}) {
    const { csrf, scope } = await loadScope();
    return request(`/session/tenants/${encodeURIComponent(scope.tenantId)}/workspaces/${encodeURIComponent(scope.workspaceId)}`
      + `/databases/${encodeURIComponent(databaseId)}/connection-ticket`, { csrf, body: {}, signal });
  }

  // writable: ページ・データベースの書き込みも同じ口（クッキー + CSRF）で送る。読み手（plus-workspace.mjs）が見て、書く操作を開く
  /** 入口がログイン済みと確かめた。待たせていた読み込みを始める（entrance が無ければ何もしない） */
  function admitSession() {
    admitted = null;
    admit();
  }

  return { loadSession, refreshPersonalAccess, refreshTenants, loadScope, workspaceRequest, syncRequest, databaseTicket, admitSession, writable: true };
}

/**
 * Read host capabilities per host (U-1-0).
 * The local host uses the main transport generation; remote hosts use their own hostConnection
 * so capabilities from one host never overwrite another host's capabilities.
 */
export function createHostStartupOperations({ request, transport, hostConnections = null, ownHostId = () => transport.helloHostId ?? '' }) {
  const byHost = new Map();
  const isOwn = (hostId) => !hostId || hostId === ownHostId();
  return {
    async hostCapabilities(apply, hostId = null) {
      if (isOwn(hostId)) {
        const generation = transport.generation;
        const capabilities = await request('hostCapabilities');
        if (transport.connected && transport.generation === generation) {
          // 自分のホストの ID は、能力の hostId（hello と同じ値）か hello から。どちらも無ければ覚えない
          const own = capabilities?.hostId || ownHostId();
          if (own) byHost.set(own, capabilities ?? null);
          apply?.(capabilities);
        }
        return capabilities;
      }
      const connection = hostConnections?.hostConnection?.(hostId);
      if (!connection || connection.state !== 'ready') return null;
      const generation = connection.generation;
      const capabilities = await connection.command('hostCapabilities');
      if (connection.state === 'ready' && connection.generation === generation) {
        byHost.set(hostId, capabilities ?? null);
        apply?.(capabilities);
      }
      return capabilities;
    },
    capabilitiesFor(hostId = null) {
      const key = isOwn(hostId) ? ownHostId() : hostId;
      if (!key) return null;
      if (!isOwn(key)) {
        const live = hostConnections?.capabilitiesOf?.(key);
        if (live) return live;
      }
      return byHost.get(key) ?? null;
    },
    clearHost(hostId) {
      if (hostId) byHost.delete(hostId);
      else byHost.clear();
    },
  };
}

/**
 * Owns one connection generation, including replies fetched outside the socket.
 * @param {{
 *   message: (key: string) => string,
 *   canSend: (command: string, args: Record<string, unknown>) => boolean,
 *   fetchBulk: (url: string, noteBytes?: (bytes: number) => void) => Promise<unknown>,
 *   onHostChanged?: () => void,
 *   onReply?: (reply: { command: string, args: Record<string, any>, ms: number, bytes: number, bulk: boolean }) => void
 * }} options
 */
export function createTransport({ message, canSend, fetchBulk, onHostChanged, onReply = null }) {
  let connection = null;
  let readyFrame = null;
  let helloHostId = null; // 接続の hello が名乗った、つないだホスト自身の ID。つなぎ直しの間も覚えておく
  let sequence = 0;
  let generation = 0;
  const pending = new Map();
  const listeners = new Set();
  const statusListeners = new Set();
  const clock = () => globalThis.performance?.now?.() ?? Date.now();
  const notifyStatus = () => { for (const listener of statusListeners) listener(); };

  // 返事を待った時間と大きさ（文字数）を onReply へ渡す（会話を開く印 web/history-open.mjs が使う）。返事の中身は渡さない
  function report(entry, bytes) {
    if (!onReply) return;
    try { onReply({ command: entry.command, args: entry.args, ms: clock() - entry.sentAt, bytes, bulk: entry.fetching }); }
    catch { /* 印のための口。落ちても返事は渡す */ }
  }

  function settle(id, entry, complete, value) {
    if (pending.get(id) !== entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    complete(value);
  }

  function disconnect() {
    if (!connection) return;
    connection = null;
    readyFrame = null;
    const error = Object.assign(new Error(message('disconnected')), { disconnected: true });
    for (const [id, entry] of pending) settle(id, entry, entry.reject, error);
    notifyStatus();
  }

  function receive(data, opened) {
    if (connection !== opened) return;
    const frame = JSON.parse(data);
    if (frame.kind !== 'response') {
      if (frame.kind === 'ready') {
        // 自分の ID が変わったら、古い持ち主・未読・パネルの表へ新しい接続の出来事を流さない。
        if (onHostChanged && helloHostId && isHostId(frame.hostId) && helloHostId !== frame.hostId) {
          disconnect();
          onHostChanged();
          return;
        }
        readyFrame = frame;
        if (isHostId(frame.hostId)) helloHostId = frame.hostId;
      }
      const notify = message => {
        for (const listener of listeners) {
          if (connection !== opened) return;
          listener(message, opened.generation);
        }
      };
      // スレッドの ToDo は一覧を共有したまま、従来の会話ごとの知らせに戻す。
      if (frame.kind === 'event' && frame.event?.type === 'todosChanged' && frame.event.scopeKind === 'thread' && Array.isArray(frame.event.sessionIds)) {
        const { sessionIds, ...event } = frame.event;
        for (const sessionId of sessionIds) notify({ ...frame, event: { ...event, sessionId } });
      } else notify(frame);
      if (frame.kind === 'ready') notifyStatus();
      return;
    }
    const entry = pending.get(frame.id);
    if (!entry || entry.fetching) return;
    if (!frame.ok) {
      const error = Object.assign(new Error(String(frame.error)), { commandRejected: true, code: frame.code });
      settle(frame.id, entry, entry.reject, error);
    } else if (typeof frame.bulk === 'string') {
      entry.fetching = true;
      let bulkBytes = 0;
      fetchBulk(frame.bulk, bytes => { bulkBytes = bytes; }).then(
        value => { if (pending.get(frame.id) === entry) report(entry, bulkBytes || data.length); settle(frame.id, entry, entry.resolve, value); },
        error => settle(frame.id, entry, entry.reject, error),
      );
    } else {
      report(entry, data.length);
      settle(frame.id, entry, entry.resolve, frame.result);
    }
  }

  return {
    /** @param {WebSocket} socket @param {{ open: () => void, close: () => void }} lifecycle */
    attach(socket, lifecycle) {
      disconnect();
      const opened = connection = { socket, generation: ++generation, announced: false };
      socket.onopen = () => { if (connection === opened) { lifecycle.open(); notifyStatus(); } };
      socket.onmessage = event => receive(event.data, opened);
      socket.onclose = () => {
        if (connection !== opened) return;
        disconnect();
        lifecycle.close();
      };
      socket.onerror = () => socket.close();
    },
    get generation() { return generation; },
    get connected() { return connection?.socket.readyState === WebSocket.OPEN; },
    get ready() { return readyFrame; },
    get helloHostId() { return helloHostId; },
    close() { connection?.socket.close(); },
    // 接続を捨てるときは close イベントを待たない。遅れた応答や通知、自動再接続をここで止める。
    retire() {
      const socket = connection?.socket;
      disconnect();
      socket?.close();
    },
    /** @param {(frame: any, generation: number) => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** 接続が開いた・ready を受け取った・切れたことを知らせる（web/host-connection.mjs） */
    subscribeStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    /** @param {string} command @param {Record<string, any>} args */
    request(command, args = {}, { timeoutMs = 0, bulk = false } = {}) {
      const socket = connection?.socket;
      return new Promise((resolve, reject) => {
        if (socket?.readyState !== WebSocket.OPEN || !canSend(command, args)) {
          reject(Object.assign(new Error(message('notConnected')), { commandRejected: true }));
          return;
        }
        const id = String(++sequence);
        const entry = { resolve, reject, timer: null, fetching: false, command, args, sentAt: onReply ? clock() : 0 };
        pending.set(id, entry);
        if (timeoutMs) entry.timer = setTimeout(() => {
          settle(id, entry, reject, Object.assign(new Error(message('noReply')), { noReply: true }));
        }, timeoutMs);
        try {
          const opened = connection;
          socket.send(JSON.stringify({ kind: 'command', command, id, args, ...(bulk ? { bulk: true } : {}), ...(!opened.announced ? { threadTodos: true } : {}) }));
          opened.announced = true;
          if (command === 'loadSession' && args?.historyRequestId) console.info('[history-request]', args.historyRequestId, 'sent');
        } catch (error) {
          settle(id, entry, reject, error);
        }
      });
    },
  };
}

/** WS の外に置かれた返事を取る（同じ源なのでクッキーのトークンで通る）。noteBytes には運んだ文字数を渡す */
async function fetchBulk(url, noteBytes) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`bulk ${res.status}`);
  const text = await res.text();
  noteBytes?.(text.length);
  return JSON.parse(text);
}

/**
 * 返事を見る口（会話を開く印 web/history-open.mjs が、開いている間だけ足す）。
 * relay は中継越しの線か（Plus の土台・ほかの PC）。createClientTransport が決める
 */
export const replyWatch = { listeners: new Set(), relay: false };
const notifyReply = (reply) => { for (const listener of replyWatch.listeners) listener(reply); };

/** @param {Omit<Parameters<typeof createTransport>[0], 'fetchBulk'> & {
 *   protocolVersion?: number, document?: Document, location?: Location, fetch?: typeof fetch
 * }} options */
export function createClientTransport({ document = globalThis.document, location = globalThis.location,
  protocolVersion, fetch: send, ...options }) {
  const startup = document?.querySelector('meta[name="pleiad-plus-startup"]');
  // 起動は必ず入口（web/client-wire/frame.mjs の enterPlus）を通るので、入口の判定まで quiet でない読み込みを待たせる
  const plusBrowser = startup ? createPlusBrowserTransport(startup.content, location, send, { entrance: true }) : null;
  const watched = (opts) => createTransport({ ...opts, onReply: notifyReply });
  const onHostChanged = () => location.reload();
  const plusHost = plusBrowser ? createPlusHostTransport({ createTransport: watched, onHostChanged, plusBrowser, protocolVersion, fetch: send, ...options }) : null;
  const transport = plusHost ?? watched({ ...options, fetchBulk, onHostChanged });
  replyWatch.relay = Boolean(plusHost) || Boolean(remoteBridge(globalThis.window));
  const slowClient = createSlowClient({
    isConnected: () => transport.connected,
    sendBatch: (entries) => {
      if (!transport.connected) return Promise.reject(new Error('not connected'));
      return transport.request('invoke', { op: 'app.reportSlow', args: { entries } });
    },
  });

  /**
   * timeoutMs を渡すと、その間に返事が無ければ失敗にする（返事を待ち続けて後の処理まで止めないため。refresh）
   * bulk を渡すと、大きい返事をサーバーが WS の外（/bulk/<id>）に置いてよい。中継越しの線で後の返事・出来事を待たせない。
   * 返事は HTTP で取ってから渡すので、その間に届いた出来事より後になる。順が要るコマンドには付けない
   */
  function requestHost(command, args = {}, options) {
    const sent = transport.request(command, args, options);
    return slowClient.track(command, args, sent);
  }

  return {
    transport, requestHost, slowClient, plusBrowser, plusHost,
    readyDiagnostics(ready, enableWaitingTrace) {
      slowClient.configure(ready.slow);
      enableWaitingTrace(ready.waitingTrace === true);
      slowClient.flush();
    },
  };
}
