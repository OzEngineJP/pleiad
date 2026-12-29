import { clearBrowserHostCache, mountBrowserHost } from './remote/browser-shell.mjs';
import { createHostMemory } from './plus-host-memory.mjs';
import { hostSummary } from './host-ref.mjs';
import { isOwnPersonal } from './workspace-key.mjs';

const STREAM_TIMEOUT = 30_000;
const BULK_TIMEOUT = 60_000;
/** HTTP の返事の本文を、読み手が読まないまま放っておける時間。過ぎたら口を閉じる（ok/status だけ見て捨てた呼び手で、相手を止めたままチャネルを残さない） */
const HTTP_UNREAD_TIMEOUT = 30_000;
/** 止まったクラウドのホストを、起こさずに見に行く間隔（別の人の投稿・ルーティンが起こしたら、つなぎ直す） */
const STOPPED_WATCH_MS = 15_000;
/** HTTP の返事の本文の上限（原本の上限と同じ 10 進の 500 MB。超えたものは理由を付けて断る） */
const HTTP_MAX_BYTES = 500_000_000;
const bulkPath = /^\/bulk\/[0-9a-f]{32}$/;
/** まだ作っていないクラウドのホスト（Plus の一覧に無い）。id は中継の id と重ならない形にする */
const NEW_CLOUD = Object.freeze({ id: 'cloud:new', kind: 'cloud', status: 'offline' });

function pause(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

function openStream(bus, type, head, receive, body = undefined, { manualCredit = false } = {}) {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = ({ data }) => {
    if (data.type === 'data') {
      const credit = () => port1.postMessage({ type: 'credit', index: data.index });
      if (!manualCredit) credit();
      receive(data, credit);
      return;
    }
    receive(data, () => {});
  };
  bus.postMessage({ type, head, ...(body !== undefined ? { body } : {}) }, [port2]);
  return {
    send(data) { port1.postMessage({ type: 'send', data }); },
    close() {
      port1.postMessage({ type: 'cancel' });
      port1.close();
    },
  };
}

function tooLarge() {
  return Object.assign(new Error('Host HTTP reply too large'), { code: 'too-large' });
}

function readHttp(bus, path, { method = 'GET', headers = {}, body = null, signal, maxBytes = HTTP_MAX_BYTES, unreadMs = HTTP_UNREAD_TIMEOUT } = {}) {
  if (!bus) return Promise.reject(new Error('Host HTTP channel unavailable'));
  if (!/^\/(?!\/)[^\r\n\0]*$/.test(String(path ?? ''))) return Promise.reject(new Error('Invalid host HTTP path'));
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const pending = [];
    let controller = null;
    let responded = false;
    let ended = false;
    let failed = null;
    let total = 0;
    let closed = false;
    let done = false;
    let idleTimer = null;
    const bodyBytes = typeof body === 'string' ? new TextEncoder().encode(body)
      : body instanceof Uint8Array ? body : undefined;
    const streamBody = new ReadableStream({
      start(next) { controller = next; },
      pull() { settleIdle(false); pump(); },
      cancel(reason) { stop(reason instanceof Error ? reason : new Error('Host HTTP reply cancelled')); },
    });
    const readAll = async () => new Uint8Array(await new Response(streamBody).arrayBuffer());
    const stream = openStream(bus, 'http', { path, method, headers }, ({ type, head, data }, credit) => {
      if (type === 'response') {
        const responseHeaders = head?.headers ?? {};
        // 申告された大きさが上限を超えるなら、本文を読み始める前に断る（Range の partial では内容の長さだけを見る）
        const declared = Number(Object.entries(responseHeaders).find(([key]) => key.toLowerCase() === 'content-length')?.[1]);
        if (Number.isFinite(declared) && declared > maxBytes) return stop(tooLarge());
        responded = true;
        clearTimeout(timer);
        resolve({
          status: head?.status ?? 502,
          headers: responseHeaders,
          body: streamBody,
          async arrayBuffer() { const bytes = await readAll(); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); },
          async text() { return new TextDecoder().decode(await readAll()); },
          async json() { return JSON.parse(await this.text()); },
        });
        return;
      }
      if (type === 'data' && data) {
        const chunk = data instanceof Uint8Array ? data : new Uint8Array(data);
        total += chunk.length;
        // 相手が上限を超えて送り続けても、貯め込まない（読むのをやめて口を閉じる）
        if (total > maxBytes) { credit(); return stop(tooLarge()); }
        pending.push({ chunk, credit });
        pump();
        return;
      }
      if (type === 'reset' || type === 'close') return stop(new Error('Host HTTP reply disconnected'));
      if (type === 'end') {
        ended = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        pump();
        stream.close();
      }
    }, bodyBytes, { manualCredit: true });
    const timer = setTimeout(() => stop(new Error('Host HTTP reply timed out')), STREAM_TIMEOUT);
    const abort = () => stop(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    function pump() {
      if (!controller) return;
      while (pending.length && controller.desiredSize > 0) {
        const next = pending.shift();
        controller.enqueue(next.chunk);
        next.credit();
      }
      if (failed) { done = true; controller.error(failed); }
      else if (ended && !pending.length) { done = true; controller.close(); }
      // 読み手が受け取っていない分が溜まったままなら、一定時間で諦める（読むたびに pull が数え直す）
      settleIdle(!done && (pending.length > 0 || controller.desiredSize <= 0));
    }
    function settleIdle(unread) {
      if (!unread || closed || done) { clearTimeout(idleTimer); idleTimer = null; return; }
      idleTimer ??= setTimeout(() => stop(new Error('Host HTTP reply was not read')), unreadMs);
    }
    function stop(error) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      clearTimeout(idleTimer);
      idleTimer = null;
      signal?.removeEventListener('abort', abort);
      failed = error instanceof Error ? error : new Error(String(error ?? 'Host HTTP reply cancelled'));
      for (const next of pending.splice(0)) next.credit();
      stream.close();
      if (!responded) reject(failed);
      else pump();
    }
  });
}

function readBulk(bus, path, signal) {
  if (!bulkPath.test(path)) return Promise.reject(new Error('Invalid host bulk reply path'));
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const decoder = new TextDecoder();
    const chunks = [];
    let status;
    const stream = openStream(bus, 'http', { path, method: 'GET' }, ({ type, head, data }) => {
      if (type === 'response') status = head.status;
      if (type === 'data') chunks.push(decoder.decode(data, { stream: true }));
      if (type === 'reset' || type === 'close') finish(new Error('Host bulk reply disconnected'));
      if (type === 'end') {
        if (status !== 200) return finish(new Error('Host bulk reply failed'));
        try {
          chunks.push(decoder.decode());
          finish(null, JSON.parse(chunks.join('')));
        } catch (error) { finish(error); }
      }
    });
    const timer = setTimeout(() => finish(new Error('Host bulk reply timed out')), BULK_TIMEOUT);
    const abort = () => finish(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    function finish(error, result) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      stream.close();
      if (error) reject(error);
      else resolve(result);
    }
  });
}

async function loadHostCaches() {
  const { createHostCaches } = await import('/lib/host-cache.mjs');
  return createHostCaches({ clear: clearBrowserHostCache });
}

/**
 * Connect a pinned Plus browser release to its base host (the cloud host) using the existing host command protocol.
 * Other hosts (PCs) open as windows: openWindow() runs an independent connection that fills one iframe.
 */
export function createPlusHostTransport({ createTransport, onHostChanged, plusBrowser, protocolVersion, message, canSend = () => true,
  fetch: send = globalThis.fetch.bind(globalThis), mountHost = mountBrowserHost, wait = pause, hostMemory = createHostMemory() }) {
  const statusListeners = new Set();
  const hostListeners = new Set();
  /** 窓の接続（土台の接続とは別。土台のやり直しでは切れない） */
  const windowConnections = new Set();
  let active;
  let hostCaches;
  let status = Object.freeze({ state: 'idle', generation: 0 });
  /** 接続ごとの「ready の知らせ」と command の口。土台は 1 つ、ほかのホストの接続（openConnection）は 1 本ずつ持つ */
  const baseLink = { ready: null, transport: null };
  const transport = baseLink.transport = createTransport({
    message, onHostChanged,
    canSend: (command, args) => baseLink.ready !== null && canSend(command, args),
    fetchBulk: path => readBulk(active.bus, path, active.socket.signal),
  });
  /** 土台以外のホストの接続の口。大きい返事の別取り（bulk）と HTTP も、同じ暗号化チャネルのストリームで読む */
  function createPeerLink() {
    const link = { ready: null, transport: null, connection: null };
    link.transport = createTransport({
      message,
      canSend: (command, args) => link.ready !== null && canSend(command, args),
      fetchBulk: path => {
        const bus = link.connection?.bus;
        const signal = link.connection?.socket?.signal;
        if (!bus || !signal) return Promise.reject(new Error('Host bulk reply unavailable'));
        return readBulk(bus, path, signal);
      },
    });
    return link;
  }

  function publish(state, details = {}) {
    const host = active?.host;
    status = Object.freeze({ state, generation: transport.generation, accountId: active?.account?.accountId,
      tenant: active?.tenant, tenants: active?.tenants ?? [], hosts: active?.hosts ?? [],
      updatesRequired: active?.updatesRequired ?? [], cloudEnabled: Boolean(active?.cloudEnabled),
      freshCloud: host?.id === NEW_CLOUD.id,
      canReadCredits: isOwnPersonal(active?.tenant) || active?.tenant?.role === 'owner',
      host: host && hostSummary(host), ...details });
    for (const listener of statusListeners) listener(status);
  }

  const remembered = connection => [connection.account?.accountId, connection.tenant?.id];

  function closeRemote(connection) {
    connection.remoteRun = (connection.remoteRun ?? 0) + 1;
    connection.workerReady = false;
    clearTimeout(connection.reopen);
    connection.socket?.close();
    connection.unbind?.();
    connection.bus?.close();
    connection.bus = null;
    void connection.remote?.close();
    connection.remote = null;
    connection.unbind = null;
  }

  /** 窓の接続の emit。土台は publish、窓は openWindow が渡す listener */
  const emit = (connection, state, details) => (connection.emit ?? publish)(state, details);

  /** ホストの一覧を持つ側（土台の接続。窓の接続は、同じワークスペースの土台の一覧を更新する） */
  function sharedOf(connection) {
    if (!connection.window) return connection;
    return active?.tenant?.id === connection.tenant.id ? active : null;
  }
  function notifyHosts(target) {
    if (target !== active) return;
    // status は状態を最後に知らせた時の写し。画面の多くは status.hosts を読むので、状態が変わらなくても新しい一覧に替える
    // （替えないと、クラウドが止まったままの画面では、戻った PC がいつまでもオフラインに見える）
    status = Object.freeze({ ...status, hosts: target.hosts ?? [] });
    for (const listener of hostListeners) listener(target.hosts ?? []);
  }
  function markHost(connection, hostId, approved) {
    const target = sharedOf(connection);
    if (!target?.hosts) return;
    target.hosts = target.hosts.map(host => {
      if (host.id !== hostId) return host;
      const { approved: _was, ...rest } = host;
      return approved ? { ...rest, approved: true } : rest;
    });
    notifyHosts(target);
  }

  function replace(tenantId) {
    const old = active;
    active = { tenantId, abort: new AbortController() };
    active.signal = active.abort.signal;
    old?.abort.abort();
    if (old) closeRemote(old);
    return active;
  }

  async function api(connection, path, { post = false, body, cloud = false, renewed = false } = {}) {
    const { signal } = connection;
    signal.throwIfAborted();
    const csrf = connection.csrf;
    const response = await send(path, { signal, credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      ...(post && { method: 'POST', headers: { 'X-CSRF-Token': csrf,
        ...(body !== undefined && { 'Content-Type': 'application/json' }) }, body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (response.ok || (cloud && [429, 503].includes(response.status) && data?.state)) return data;
    const { code } = data?.error ?? {};
    if (post && !renewed && response.status === 403 && code === 'forbidden' && await renewCsrf(connection, csrf)) {
      return api(connection, path, { post, body, cloud, renewed: true });
    }
    throw Object.assign(new Error('Plus host request failed'), { status: response.status, code });
  }

  /** 書き込みの印を読み直す。used から変わっていれば true（送り直せる） */
  async function renewCsrf(connection, used) {
    const updated = await api(connection, '/session');
    if (updated.accountId !== connection.account.accountId) {
      throw Object.assign(new Error('Plus account changed'), { code: 'stale_session' });
    }
    if (!updated.csrf || updated.csrf === used) return false;
    connection.csrf = updated.csrf;
    return true;
  }

  /** 一覧の行と正本の口（web/rows/client.mjs・relay/items/client.mjs の send）。このアカウントのセッションで送る */
  async function sendRows(connection, path, init) {
    const signal = AbortSignal.any([connection.signal, init.signal]);
    // ブラウザー版は Cookie と CSRF の口。デスクトップ版の ID トークンの口（/v1/rows/*・/v1/items/*）とは場所が違う
    const browserPath = path.replace(/^\/v1\/(rows|items)\//, '/session/$1/');
    const attempt = () => send(browserPath, { ...init, signal, credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: { ...init.headers, ...(init.method === 'POST' && { 'X-CSRF-Token': connection.csrf }) } });
    const used = connection.csrf;
    const response = await attempt();
    if (init.method !== 'POST' || response.status !== 403 || !await renewCsrf(connection, used)) return response;
    await response.body?.cancel();
    return attempt();
  }

  function failure(connection, error, wakeCause) {
    if (connection.signal.aborted) return;
    // URL のワークスペースが無い: 別のワークスペースへ黙って移らないので、理由を保ったまま止める
    const missingWorkspace = error.reason === 'workspace_not_found';
    const state = missingWorkspace ? 'access-denied'
      : error.status === 401 || error.code === 'stale_session' ? 'sign-in-required'
      : error.status === 403 || error.status === 404 ? 'access-denied' : 'error';
    closeRemote(connection);
    // 設定からの起動要求が届かなければ、停止中の値を保ったまま行から起動をやり直せるようにする。
    if (state === 'error' && wakeCause === 'settings') {
      emit(connection, 'cloud-unavailable', { wakeCause, reason: error.code });
      return;
    }
    emit(connection, state, { reason: missingWorkspace ? error.reason : error.code, httpStatus: error.status });
  }

  async function confirmTicket404(connection, target, remoteRun) {
    try {
      const listed = await listHosts(connection);
      if (connection.signal.aborted || connection.remoteRun !== remoteRun) return;
      if (listed.hosts.some(host => host.id === target.id)) {
        emit(connection, 'access-denied', { reason: 'host_unavailable', httpStatus: 404 });
        return;
      }
      hostMemory.forget(connection.account.accountId, connection.tenant.id, target.id);
      markHost(connection, target.id, false);
      emit(connection, 'access-denied', { reason: 'host_removed', httpStatus: 404 });
    } catch (error) {
      if (connection.remoteRun !== remoteRun) return;
      failure(connection, error);
    }
  }

  function freshCloudHost(tenant) {
    return { ...NEW_CLOUD, ...(tenant?.id && { workspaces: [{ tenantId: tenant.id, shared: false }] }) };
  }

  /**
   * ホストの一覧を読み、持つ側（土台の接続）の hosts・updatesRequired に写す。PC には、このブラウザーを許可済みかの印を付ける。
   * 窓の接続が呼んだときは、窓が見ている PC のものだけでなく、一覧全体を更新する（脇の PC の一覧が、同じ一覧を見る）
   */
  async function listHosts(connection, { notify = true } = {}) {
    const listed = await api(connection, '/session/hosts?' + new URLSearchParams({ tenantId: connection.tenant.id }));
    const approved = new Set(hostMemory.read(...remembered(connection)).approved);
    const target = sharedOf(connection);
    if (target) {
      const hosts = listed.hosts.map(host => ({ ...hostSummary(host),
        ...(host.kind === 'pc' && approved.has(host.id) && { approved: true }) }));
      if (target.cloudEnabled && !listed.hosts.some(host => host.kind === 'cloud' && host.mine !== false)) {
        hosts.push(hostSummary(freshCloudHost(target.tenant)));
      }
      target.hosts = hosts;
      target.updatesRequired = listed.updatesRequired ?? [];
      if (notify) notifyHosts(target);
    }
    return listed;
  }

  /**
   * 土台のホスト = クラウドのホスト。Plus は、一度も起動していない（行の無い）クラウドのホストを一覧に載せない。
   * 起動できるアカウントには、止まっているクラウドのホストとして見せる（起動して作る。Pleiad Agent はクラウドのホストに入っている）。
   * 起動できないアカウントで、一覧にも無ければ undefined（利用できない理由を案内する）
   * ほかの人のもの（`mine === false`）のクラウドのホストは、土台に選ばない（共有の一覧に載っていても、自分のクラウドではない）
   */
  async function catalog(connection, options) {
    const listed = await listHosts(connection, options);
    const cloud = listed.hosts.filter(host => host.mine !== false).find(host => host.kind === 'cloud');
    if (cloud) return cloud;
    if (!connection.cloudEnabled) return undefined;
    return freshCloudHost(connection.tenant);
  }

  // ほかの人のクラウド（窓の接続が開く共有の行）は、そのホストの relay id を付けた共有の道を通る
  const cloudPath = connection => '/session/cloud-host/' + encodeURIComponent(connection.tenant.id)
    + (connection.sharedCloud ? '/shared/' + encodeURIComponent(connection.hostId) : '');
  const inspectCloud = connection => api(connection, cloudPath(connection), { cloud: true });
  const cloudDelay = host => Math.max(1000, Math.min(10_000, Date.parse(host.retryAt) - Date.now() || 1500));

  async function awaitCloud(connection, cloud, waking = false) {
    let rewoken = false;
    while (cloud.state === 'starting' || cloud.state === 'stopping') {
      connection.signal.throwIfAborted();
      emit(connection, 'cloud-starting', { cloudState: cloud.state, reason: cloud.reason, retryAt: cloud.retryAt });
      await wait(cloudDelay(cloud), connection.signal);
      cloud = await inspectCloud(connection);
      if (waking && !rewoken && cloud.state === 'stopped' && !cloud.reason) {
        rewoken = true;
        cloud = await api(connection, cloudPath(connection) + '/wake', { post: true, cloud: true });
      }
    }
    return cloud;
  }

  /**
   * 開いたままの画面で、ホストが止まった後の見守り。止まったホストはチケットの要求を 404 で断るので、
   * 画面は「使えない」へ落ちずに止まった状態へ移る。ここでは GET で見るだけで、起こさない（起こすのは送信だけ）。
   * 別の人の投稿・ルーティンがホストを起こしたら、running を見てつなぎ直す（通知が前と同じく届く）
   */
  async function watchStoppedCloud(connection) {
    const run = connection.remoteRun;
    const current = () => !connection.signal.aborted && connection.remoteRun === run;
    try {
      while (current()) {
        const cloud = await inspectCloud(connection);
        if (!current()) return;
        if (cloud.state === 'starting' || cloud.state === 'stopping') {
          const settled = await awaitCloud(connection, cloud);
          if (!current()) return;
          if (settled.state !== 'stopped') { mountCloud(connection, settled); return; }
        } else if (cloud.state !== 'stopped') { mountCloud(connection, cloud); return; }
        emit(connection, 'cloud-stopped', { cloudState: 'stopped', reason: cloud.reason, retryAt: cloud.retryAt });
        await wait(STOPPED_WATCH_MS, connection.signal);
      }
    } catch (error) { if (current()) failure(connection, error); }
  }

  // The ready frame belongs to the live screen socket only. PC fallback never supplies cloud audio.
  function chatVoiceSignal() {
    return active?.host?.kind === 'cloud' && baseLink.ready?.cloudChatVoice === 1
      ? active.socket?.signal : null;
  }

  // 通話の声は組織のメンバー全員に開く（AI チャットの声は持ち主だけ）。
  function callVoiceSignal() {
    return active?.host?.kind === 'cloud' && baseLink.ready?.cloudCallVoice === 1
      ? active.socket?.signal : null;
  }

  function openChatVoiceSocket(mode) {
    const signal = mode === 'call' ? callVoiceSignal() : chatVoiceSignal();
    return openVoiceStream(active, signal, mode);
  }

  function openVoiceStream(connection, signal, mode) {
    if (!signal || signal.aborted) throw new Error('Cloud chat voice unavailable');
    const socket = {
      readyState: WebSocket.CONNECTING,
      send(data) { if (socket.readyState === WebSocket.OPEN) stream.send(data); },
      close() { finish(1000); },
    };
    function finish(code) {
      if (socket.readyState === WebSocket.CLOSED) return;
      socket.readyState = WebSocket.CLOSED;
      clearTimeout(deadline);
      signal.removeEventListener('abort', fail);
      stream.close();
      if (code !== 1000) socket.onerror?.();
      socket.onclose?.({ code });
    }
    const fail = () => finish(1006);
    const stream = openStream(connection.bus, 'ws', { path: mode === 'call' || mode === 'dictate' ? `/voice-ws?mode=${mode}` : '/voice-ws' }, ({ type, data }) => {
      if (socket.readyState === WebSocket.CLOSED) return;
      if (type === 'open') {
        clearTimeout(deadline);
        socket.readyState = WebSocket.OPEN;
        socket.onopen?.();
      } else if (type === 'data' && socket.readyState === WebSocket.OPEN) socket.onmessage?.({ data });
      else if (type === 'reset' || type === 'error') fail();
      else if (type === 'close') finish(1000);
    });
    const deadline = setTimeout(fail, STREAM_TIMEOUT);
    signal.addEventListener('abort', fail, { once: true });
    return socket;
  }

  function openSocket(connection) {
    if (connection.socket || !connection.workerReady || connection.signal.aborted) return;
    const link = connection.link ?? baseLink;
    const lifetime = new AbortController();
    const socket = {
      readyState: WebSocket.CONNECTING,
      signal: lifetime.signal,
      send(data) { stream.send(data); },
      close() {
        if (lifetime.signal.aborted) return;
        clearTimeout(deadline);
        lifetime.abort();
        stream.close();
        socket.readyState = WebSocket.CLOSED;
        connection.socket = null;
        link.ready = null;
        socket.onclose();
      },
    };
    const stream = openStream(connection.bus, 'ws', { path: '/ws' }, ({ type, data }) => {
      if (lifetime.signal.aborted) return;
      if (type === 'open') {
        socket.readyState = WebSocket.OPEN;
        socket.onopen();
      }
      if (type === 'data' && typeof data === 'string') {
        let frame;
        try { frame = JSON.parse(data); } catch { return; }
        if (frame?.kind === 'ready') {
          if (link.ready) return;
          if (frame.protocolVersion !== protocolVersion) {
            closeRemote(connection);
            emit(connection, 'version-mismatch', { expectedProtocolVersion: protocolVersion,
              protocolVersion: frame.protocolVersion, version: frame.version, build: frame.build });
            return;
          }
          clearTimeout(deadline);
          link.ready = frame;
          connection.wasReady = true;
          if (connection.host) {
            hostMemory.used(...remembered(connection), connection.host);
            if (connection.window) markHost(connection, connection.host.id, true);
          }
          emit(connection, 'ready', { ready: frame });
        }
        if (link.ready && frame && !lifetime.signal.aborted) socket.onmessage({ data });
      }
      if (type === 'reset' || type === 'close') socket.close();
    });
    const deadline = setTimeout(() => socket.close(), STREAM_TIMEOUT);
    connection.socket = socket;
    link.transport.attach(socket, { open() {}, close() {
      if (!connection.workerReady || connection.signal.aborted) return;
      connection.reopen = setTimeout(() => openSocket(connection), 1000);
      emit(connection, 'reconnecting');
    } });
    emit(connection, connection.wasReady ? 'reconnecting' : 'connecting');
  }

  function mount(connection, target, interactive = false) {
    connection.signal.throwIfAborted();
    closeRemote(connection);
    const { tenant, account, cloud, frame } = connection;
    const path = `/v1/tenants/${encodeURIComponent(tenant.id)}/hosts/${encodeURIComponent(target.id)}/ticket`;
    let workspace;
    const remote = connection.remote = mountHost({ account: account.accountId, hostId: target.id,
      hostKey: target.publicKey, hostOrigin: target.origin, relayUrl: target.relayUrl ?? account.relayUrl,
      // 窓の接続は、窓の中の iframe にホストの画面を出す（土台は、この画面が command の口でつなぐ）
      ...(frame && { iframe: frame, sessionId: connection.sessionId }),
      name: 'Pleiad Plus ブラウザー', interactive, // i18n-ignore: ホストへ送って端末の一覧に残る固定の呼び名（画面の言語で変えない）
      async getTickets({ hostId, devicePub, prove, refresh = false }) {
        if (hostId !== target.id || connection.signal.aborted || connection.remote !== remote) return { error: 'host' };
        connection.devicePub = devicePub;
        try {
          const challenge = await api(connection, path + '/challenge', { post: true, body: { publicKey: devicePub } });
          const proof = await prove(challenge);
          if (connection.remote !== remote) return { error: 'host' };
          return await api(connection, path, { post: true, body: { challengeId: challenge.challengeId, proof } });
        } catch (error) {
          const retry = (!error.status && !error.code) || error.status === 429 || error.status >= 500;
          // つないだままの証の取り直し（refresh）の失敗は、今の接続を止めた理由にしない
          if (!retry && !refresh && connection.remote === remote) connection.ticketError = error;
          return { error: 'ticket', retry: !connection.signal.aborted && retry };
        }
      },
      onStatus(event) {
        if (connection.signal.aborted || connection.remote !== remote) return;
        const { state, reason } = event;
        if (state === 'ready') {
          workspace = event.workspace;
          clearTimeout(connection.reopen);
          connection.workerReady = true;
          if (frame) {
            connection.wasReady = true;
            hostMemory.used(account.accountId, tenant.id, target);
            markHost(connection, target.id, true);
            emit(connection, 'ready');
          } else openSocket(connection);
        } else if (state === 'waiting') {
          emit(connection, 'approval-waiting', { code: event.code });
        } else if (state === 'disconnected' || state === 'connecting') {
          clearTimeout(connection.reopen);
          connection.workerReady = false;
          connection.socket?.close();
          emit(connection, connection.wasReady || state === 'disconnected' ? 'reconnecting' : 'connecting',
            { reason, retryInMs: event.retryInMs });
        } else if (state === 'stopped') {
          closeRemote(connection);
          const refused = reason === 'revoked' || (connection.ticketError?.status === 403 && connection.ticketError.code !== 'reauth_required');
          // 断った PC は、次に開いたとき許可済みとして扱わない（許可済みの印と、最後に使った PC から外す）
          if (refused || (reason === 'approval' && !cloud)) {
            hostMemory.forget(account.accountId, tenant.id, target.id);
            markHost(connection, target.id, false);
          }
          if (refused) {
            const cacheTarget = { hostOrigin: target.origin, account: account.accountId, hostId: target.id };
            const tenantId = reason === 'revoked' ? undefined : tenant.id;
            void (hostCaches ??= loadHostCaches()).then(cache => {
              if (tenantId) cache.ready(cacheTarget, tenantId, workspace);
              return cache.revoke({ ...cacheTarget, tenantId });
            }).catch(() => { hostCaches = undefined; });
          }
          if (reason === 'approval' && !cloud) emit(connection, 'approval-required');
          // 古いクラウドのホストは確認の道を持たない。新しい版へ進むまで、つなぎ直せる状態として案内する
          else if (cloud && reason === 'approval') emit(connection, 'cloud-unavailable', { reason: 'approval' });
          else if (connection.ticketError?.code === 'reauth_required') {
            emit(connection, 'sign-in-required', { reason: connection.ticketError.code, httpStatus: connection.ticketError.status });
          } else if (!cloud && connection.ticketError?.status === 404) {
            void confirmTicket404(connection, target, connection.remoteRun);
          } else if (cloud && connection.ticketError?.status === 404) {
            // 止まったクラウドのホストはチケットを 404 で断る。使えないのではなく、止まっているだけ
            void watchStoppedCloud(connection);
          } else if (connection.ticketError) failure(connection, connection.ticketError);
          else emit(connection, 'stopped', { reason });
        }
      },
    });
    connection.ticketError = null;
    if (!frame) {
      const { port1, port2 } = new MessageChannel();
      connection.bus = port1;
      try { connection.unbind = remote.bindRequests(port2); }
      catch (error) { port2.close(); throw error; }
    }
    emit(connection, 'connecting');
  }

  function mountCloud(connection, cloud, cause) {
    connection.signal.throwIfAborted();
    if (cloud.state !== 'running' || cloud.reason || !cloud.relayHostId || !cloud.relayHostKey || !cloud.origin || !cloud.relayUrl) {
      emit(connection, cloud.state === 'stopped' ? 'cloud-stopped' : 'cloud-unavailable',
        { cloudState: cloud.state, reason: cloud.reason, retryAt: cloud.retryAt, wakeCause: cause });
      return;
    }
    connection.cloud = cloud;
    connection.host = { ...connection.host, id: cloud.relayHostId, kind: 'cloud', status: 'ready',
      origin: cloud.origin, publicKey: cloud.relayHostKey, relayUrl: cloud.relayUrl };
    mount(connection, connection.host);
  }

  // ページから開いても、許可済みの PC に保存先を聞けるようにする。クラウドには接続しない。
  async function personalHosts({ account, tenant }) {
    if (active || !isOwnPersonal(tenant) || account.personalAccess?.mode === 'read_only'
      || !hostMemory.read(account.accountId, tenant.id).approved.length) return;
    const connection = replace(tenant.id);
    Object.assign(connection, { account, tenant, tenants: account.tenants, csrf: account.csrf });
    await listHosts(connection, { notify: false });
    if (connection === active) return { hosts: connection.hosts, accountId: account.accountId, tenant };
  }

  async function connect({ tenantId } = {}) {
    const connection = replace(tenantId);
    publish('loading-hosts');
    try {
      const { tenant: initialTenant, account } = await plusBrowser.loadSession();
      connection.signal.throwIfAborted();
      const tenant = tenantId ? account.tenants.find(item => item.id === tenantId) : initialTenant;
      Object.assign(connection, { account, tenant, tenants: account.tenants, csrf: account.csrf });
      // 別のアカウント・ワークスペースの窓は、ここで閉じる（同じなら、土台のやり直しでは窓を切らない）
      for (const other of [...windowConnections]) {
        // 切る前に、窓へ「このアカウント・ワークスペースでは使えない」と知らせる（閉じたあとの emit は届かないので、先に出す）
        if (other.account.accountId !== account.accountId || other.tenant.id !== tenant?.id) {
          closeWindow(other, ['access-denied', { reason: 'account_changed', httpStatus: 403 }]);
        }
      }
      if (!tenant || tenant.role === 'guest') return publish('access-denied');
      if (account.personalAccess?.mode === 'read_only' && isOwnPersonal(tenant)) {
        // Stopped reads address the owner's disk by workspace. Never discover PCs, connect or wake during grace.
        const id = account.personalAccess.stoppedHostId;
        connection.hosts = id ? [hostSummary({ kind: 'cloud', id, status: 'stopped', name: tenant.name })] : [];
        notifyHosts(connection);
        return publish('cloud-stopped', { cloudState: 'stopped', readOnly: true });
      }
      connection.cloudEnabled = Boolean(account.cloudEnabled);
      const host = connection.host = await catalog(connection);
      connection.signal.throwIfAborted();
      if (!host) {
        if (connection.hosts.some(item => item.kind === 'pc')) return publish('access-denied', { reason: 'cloud_hosts_pending', httpStatus: 403 });
        // 組織の古い版の PC は一覧から外れて、名前だけが届く。ほかにホストが無ければ、その PC の更新を案内する
        const [stale] = connection.updatesRequired;
        return stale ? publish('update-required', { name: stale }) : publish('no-host');
      }
      // まだ作っていないクラウドのホストは、問い合わせると 404 になる。止まっているものとして扱い、起動で作る
      if (host.id === NEW_CLOUD.id) {
        // 開いただけではクラウドを作らない。
        publish('cloud-stopped', { cloudState: 'stopped' });
      } else mountCloud(connection, await awaitCloud(connection, await inspectCloud(connection)));
    } catch (error) { failure(connection, error); }
  }

  /** @param {[string, object?]} [finalState] 閉じる前に窓へ最後に伝える状態（閉じたあとの emit は届かない） */
  function closeWindow(connection, finalState) {
    if (finalState && windowConnections.has(connection)) connection.emit(...finalState);
    windowConnections.delete(connection);
    connection.abort.abort();
    closeRemote(connection);
  }

  /**
   * PC のホストを窓の中（iframe）に開く。土台の接続とは別の接続で、閉じるまで保つ（土台のやり直しでは切れない）。
   * @param {string} hostId
   * @param {{ frame: HTMLIFrameElement, sessionId?: string, onState: (state: { state: string, host?: object, code?: string, reason?: string }) => void }} o
   * @returns {null | { retry(): Promise<void>, approve(): void, close(): void, readonly state: string }}  接続がまだ決まっていなければ null
   */
  function openWindow(hostId, { frame, sessionId, onState }) {
    return openPeer(hostId, { frame, sessionId, onState });
  }

  /**
   * 土台以外のホスト（PC）に、画面のない自前の接続を 1 本張る（U-1-0 の hostConnection(hostId)）。窓（iframe）は持たず、
   * command を送る request / subscribe と HTTP を読む http を返す。土台のやり直しでは切れない。
   * @param {string} hostId
   * @param {{ onState: (state: { state: string, host?: object, code?: string, reason?: string }) => void }} o
   */
  function openConnection(hostId, { onState }) {
    const link = createPeerLink();
    const peer = openPeer(hostId, { onState, link });
    if (!peer) return null;
    return { ...peer, request: link.transport.request, subscribe: link.transport.subscribe,
      http: (path, options) => readHttp(link.connection?.bus, path, { ...options, signal: options?.signal ?? link.connection?.socket?.signal }),
      get ready() { return link.ready; }, get generation() { return link.transport.generation; },
      get chatVoiceSignal() {
        return link.ready?.voice === 1 || link.ready?.cloudChatVoice === 1 ? link.connection?.socket?.signal : null;
      },
      get openChatVoiceSocket() {
        const connection = link.connection, signal = this.chatVoiceSignal;
        return signal && !signal.aborted ? mode => openVoiceStream(connection, signal, mode) : undefined;
      },
      get connected() { return link.ready !== null; } };
  }

  function openPeer(hostId, { frame, sessionId, onState, link }) {
    const base = active;
    if (!base?.account || !base.tenant) return null;
    const abort = new AbortController();
    let last = 'connecting';
    const connection = { window: true, hostId, frame, sessionId, link, abort, signal: abort.signal,
      account: base.account, tenant: base.tenant, csrf: base.csrf,
      emit(state, details) {
        if (abort.signal.aborted) return;
        last = state;
        onState(Object.freeze({ state, host: connection.host && hostSummary(connection.host), ...details }));
      } };
    if (link) link.connection = connection;
    windowConnections.add(connection);
    let run = 0;
    // quiet: 見に行くだけで、案内は替えない（PC が起きるのを待つ間、10 秒ごとに点滅させない）
    async function start({ quiet = false } = {}) {
      const mine = ++run;
      closeRemote(connection);
      connection.wasReady = false;
      if (!quiet) connection.emit('connecting');
      try {
        const listed = await listHosts(connection);
        abort.signal.throwIfAborted();
        if (mine !== run) return;
        // PC と、ほかの人のクラウド（共有の行）。自分のクラウドは土台なので、窓にも自前の口にも開かない
        const host = connection.host = listed.hosts.find(item => item.id === hostId
          && (item.kind === 'pc' || (item.kind === 'cloud' && item.mine === false)));
        if (!host) return connection.emit('access-denied', { reason: 'host_removed', httpStatus: 404 });
        connection.sharedCloud = host.kind === 'cloud';
        if (host.updateRequired) connection.emit('update-required', { name: host.name });
        // 止まっているクラウドの行は offline で届く。起こすのは wake の仕事で、開いただけでは起こさない
        else if (connection.sharedCloud) {
          const cloud = await awaitCloud(connection, await inspectCloud(connection));
          if (mine === run) mountCloud(connection, cloud);
        } else if (host.status === 'offline') connection.emit('host-offline');
        else mount(connection, host);
      } catch (error) { if (mine === run) failure(connection, error); }
    }
    // ほかの人のクラウドを起こして、つなぐ（土台の wakeCloud と同じ手順）。起こしても動かなかったら false
    async function wake() {
      if (!connection.sharedCloud || abort.signal.aborted) return false;
      if (last === 'cloud-starting') return undefined;
      const mine = ++run;
      closeRemote(connection);
      connection.emit('cloud-starting');
      try {
        const path = cloudPath(connection);
        const cloud = await awaitCloud(connection, await api(connection, path + '/wake', { post: true, cloud: true }), true);
        const inspected = cloud.state === 'running' && !cloud.reason ? await inspectCloud(connection) : cloud;
        if (mine !== run) return false;
        mountCloud(connection, inspected);
        return !['cloud-stopped', 'cloud-unavailable'].includes(last);
      } catch (error) { if (mine === run) failure(connection, error); return false; }
    }
    void start();
    return {
      retry: options => start(options),
      wake,
      approve() {
        if (last !== 'approval-required' || !connection.host) return;
        try { mount(connection, connection.host, true); } catch (error) { failure(connection, error); }
      },
      close: () => closeWindow(connection),
      get state() { return last; },
    };
  }

  function close() {
    const connection = active;
    active = undefined;
    connection?.abort.abort();
    if (connection) closeRemote(connection);
    for (const other of [...windowConnections]) closeWindow(other);
    publish('idle');
  }

  return {
    request: transport.request, subscribe: transport.subscribe,
    http: (path, options) => readHttp(active?.bus, path, { ...options, signal: options?.signal ?? active?.socket?.signal }),
    get generation() { return transport.generation; },
    get connected() { return baseLink.ready !== null; },
    get ready() { return baseLink.ready; },
    get helloHostId() { return transport.helloHostId; },
    get chatVoiceSignal() { return chatVoiceSignal(); },
    get callVoiceSignal() { return callVoiceSignal(); },
    openChatVoiceSocket,
    get status() { return status; },
    subscribeStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    connect, personalHosts,
    retry() { return connect({ tenantId: active?.tenant?.id ?? active?.tenantId }); },
    openWindow,
    openConnection,
    /** 覚えていること（許可済みの PC・最後に使った PC。web/plus-host-memory.mjs） */
    memory: hostMemory,
    /** 一覧の行の保存先（web/rows/sources.mjs）。ログインしていなければ null */
    get rowStore() {
      const connection = active;
      return connection?.account?.accountId ? { key: `plus:${connection.account.accountId}`, send: (path, init) => sendRows(connection, path, init) } : null;
    },
    /** 今のホストの一覧（クラウドの土台も含む。PC に許可済みの印が付く）と、古い版で開けない組織の PC の名前 */
    get hosts() { return active?.hosts ?? []; },
    get updatesRequired() { return active?.updatesRequired ?? []; },
    /** 一覧を読み直す（脇の PC の一覧を開くとき）。つながっていなければ何もしない */
    async refreshHosts() {
      const connection = active;
      if (!connection?.account || !connection.tenant) return;
      try { await listHosts(connection); } catch (error) { if (!connection.signal.aborted) console.error(error); }
    },
    subscribeHosts(listener) {
      hostListeners.add(listener);
      return () => hostListeners.delete(listener);
    },
    approve() {
      if (status.state !== 'approval-required') return;
      try { mount(active, active.host, true); } catch (error) { failure(active, error); }
    },
    async readCredits(tenantId) {
      const connection = active;
      const tenant = connection?.tenant;
      if (!tenant || tenant.id !== tenantId || !status.canReadCredits) return null;
      const billing = await api(connection, `/session/billing/${encodeURIComponent(tenantId)}`);
      return billing?.credits;
    },
    async wakeCloud(cause) {
      const connection = active;
      if (!connection?.cloudEnabled) return false;
      // 起動の途中は、いま起こしている呼び出しに任せる（呼び側は ready を待つ）
      if (['loading-hosts', 'cloud-starting'].includes(status.state)) return undefined;
      closeRemote(connection);
      // 起動待ちの間も選んだクラウドの名前と一覧を保つ。起動後に実際の接続先へ差し替える。
      publish('cloud-starting');
      try {
        const path = cloudPath(connection);
        const cloud = await awaitCloud(connection, await api(connection, path + '/wake', { post: true, cloud: true }), true);
        const inspected = cloud.state === 'running' && !cloud.reason ? await inspectCloud(connection) : cloud;
        // 初回起動で新しい一覧だけを先に知らせると、自分のクラウドに別ホストとして接続してしまう。
        if (inspected.relayHostId) connection.host = await catalog(connection, { notify: false });
        mountCloud(connection, inspected, cause);
        if (inspected.relayHostId) notifyHosts(connection);
        // 起こしても動かなかった（止まったまま・使えない）なら、ready を待っても来ないので false
        return !['cloud-stopped', 'cloud-unavailable'].includes(status.state);
      } catch (error) { failure(connection, error, cause); return false; }
    },
    close,
    async clearHostCaches() {
      close();
      hostMemory.clear();
      // This release mounts no host frame. Clear any bundles kept by the legacy shell on sign-out.
      return (await (hostCaches ??= loadHostCaches())).clearAll();
    },
  };
}
