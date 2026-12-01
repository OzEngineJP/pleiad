import { clearBrowserHostCache, mountBrowserHost } from './remote/browser-shell.mjs';
import { exactOrigin } from './remote/browser-wire.mjs';
import { chooseHost, createHostMemory } from './plus-host-choice.mjs';

const STREAM_TIMEOUT = 30_000;
const BULK_TIMEOUT = 60_000;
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

function openStream(bus, type, head, receive) {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = ({ data }) => {
    if (data.type === 'data') port1.postMessage({ type: 'credit', index: data.index });
    receive(data);
  };
  bus.postMessage({ type, head }, [port2]);
  return {
    send(data) { port1.postMessage({ type: 'send', data }); },
    close() {
      port1.postMessage({ type: 'cancel' });
      port1.close();
    },
  };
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
  const { createHostCaches } = await import('/shell/host-cache.mjs');
  return createHostCaches({ clear: clearBrowserHostCache });
}

/** Connect a pinned Plus browser release to one host using the existing host command protocol. */
export function createPlusHostTransport({ createTransport, plusBrowser, protocolVersion, message, canSend = () => true,
  fetch: send = globalThis.fetch.bind(globalThis), mountHost = mountBrowserHost, wait = pause, hostMemory = createHostMemory() }) {
  const statusListeners = new Set();
  let active;
  let ready = null;
  let hostCaches;
  let status = Object.freeze({ state: 'idle', generation: 0 });
  const transport = createTransport({
    message,
    canSend: (command, args) => ready !== null && canSend(command, args),
    fetchBulk: path => readBulk(active.bus, path, active.socket.signal),
  });

  function publish(state, details = {}) {
    const host = active?.host;
    status = Object.freeze({ state, generation: transport.generation, tenant: active?.tenant,
      tenants: active?.tenants ?? [], hosts: active?.hosts ?? [],
      updatesRequired: active?.updatesRequired ?? [], cloudEnabled: Boolean(active?.cloudEnabled),
      host: host && hostSummary(host), ...details });
    for (const listener of statusListeners) listener(status);
  }

  // updateRequired: Plus が「このブラウザーで開けない古い版の PC」と印を付けたもの
  function hostSummary({ id, name, kind, status, updateRequired }) {
    return { id, name, kind, status, ...(updateRequired === true && { updateRequired: true }) };
  }
  const remembered = connection => [connection.account?.accountId, connection.tenant?.id];

  function closeRemote(connection) {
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

  function replace(tenantId, hostId) {
    const old = active;
    active = { tenantId, hostId, abort: new AbortController() };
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
    if (post && !renewed && response.status === 403 && code === 'forbidden') {
      const updated = await api(connection, '/session');
      if (updated.accountId !== connection.account.accountId) {
        throw Object.assign(new Error('Plus account changed'), { code: 'stale_session' });
      }
      if (updated.csrf && updated.csrf !== csrf) {
        connection.csrf = updated.csrf;
        return api(connection, path, { post, body, cloud, renewed: true });
      }
    }
    throw Object.assign(new Error('Plus host request failed'), { status: response.status, code });
  }

  function failure(connection, error) {
    if (connection.signal.aborted) return;
    const state = error.status === 401 || error.code === 'stale_session' ? 'sign-in-required'
      : error.status === 403 || error.status === 404 ? 'access-denied' : 'error';
    closeRemote(connection);
    publish(state, { reason: error.code, httpStatus: error.status });
  }

  async function catalog(connection, hostId, preferredHostId) {
    const listed = await api(connection, '/session/hosts?' + new URLSearchParams({ tenantId: connection.tenant.id }));
    const { updatesRequired = [] } = listed;
    // Plus は、一度も起動していない（行の無い）クラウドのホストを一覧に載せない。起動できるアカウントには、
    // 止まっているクラウドのホストとして見せる（選ぶと起動して作る。Pleiad Agent はクラウドのホストに入っている）。
    // 黙って作らないよう、自分から選ぶのは、ほかにホストが 1 つも無いときだけ（PC があれば、ホストの切り替えから選ぶ）
    const fresh = connection.cloudEnabled && !listed.hosts.some(host => host.kind === 'cloud') ? { ...NEW_CLOUD } : null;
    const hosts = fresh ? [...listed.hosts, fresh] : listed.hosts;
    // まだ作っていないクラウドを指していたのに、もう作られていれば、そのクラウドのホスト
    const find = id => hosts.find(host => host.id === id) ?? (id === NEW_CLOUD.id ? hosts.find(host => host.kind === 'cloud') : undefined);
    const memory = hostMemory.read(...remembered(connection));
    const approved = new Set(memory.approved);
    connection.hosts = hosts.map(host => ({ ...hostSummary(host),
      ...(host.kind === 'pc' && approved.has(host.id) && { approved: true }) }));
    connection.updatesRequired = updatesRequired;
    if (hostId) return find(hostId);
    // 画面で選び直したホストは、使えなくても（オフライン・許可が要る・版が古い）そこへつなぎ、そのホストの案内を出す
    const chosen = memory.chosen && hostMemory.take(...remembered(connection));
    return (chosen && find(chosen)) ?? chooseHost(listed.hosts,
      { preferred: preferredHostId, last: memory.last, approved, cloudEnabled: connection.cloudEnabled }) ?? fresh ?? undefined;
  }

  const cloudPath = connection => '/session/cloud-host/' + encodeURIComponent(connection.tenant.id);
  const inspectCloud = connection => api(connection, cloudPath(connection), { cloud: true });
  const cloudDelay = host => Math.max(1000, Math.min(10_000, Date.parse(host.retryAt) - Date.now() || 1500));

  async function awaitCloud(connection, cloud, waking = false) {
    let rewoken = false;
    while (cloud.state === 'starting' || cloud.state === 'stopping') {
      connection.signal.throwIfAborted();
      publish('cloud-starting', { cloudState: cloud.state, reason: cloud.reason, retryAt: cloud.retryAt });
      await wait(cloudDelay(cloud), connection.signal);
      cloud = await inspectCloud(connection);
      if (waking && !rewoken && cloud.state === 'stopped' && !cloud.reason) {
        rewoken = true;
        cloud = await api(connection, cloudPath(connection) + '/wake', { post: true, cloud: true });
      }
    }
    return cloud;
  }

  function openSocket(connection) {
    if (connection.socket || !connection.workerReady || connection.signal.aborted) return;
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
        ready = null;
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
          if (ready) return;
          if (frame.protocolVersion !== protocolVersion) {
            closeRemote(connection);
            publish('version-mismatch', { expectedProtocolVersion: protocolVersion,
              protocolVersion: frame.protocolVersion, version: frame.version, build: frame.build });
            return;
          }
          clearTimeout(deadline);
          ready = frame;
          connection.wasReady = true;
          if (connection.host) {
            const { id, kind } = connection.host;
            hostMemory.used(...remembered(connection), connection.host);
            if (kind === 'pc') connection.hosts = connection.hosts?.map(host => host.id === id ? { ...host, approved: true } : host);
          }
          publish('ready', { ready: frame });
        }
        if (ready && frame && !lifetime.signal.aborted) socket.onmessage({ data });
      }
      if (type === 'reset' || type === 'close') socket.close();
    });
    const deadline = setTimeout(() => socket.close(), STREAM_TIMEOUT);
    connection.socket = socket;
    transport.attach(socket, { open() {}, close() {
      if (!connection.workerReady || connection.signal.aborted) return;
      connection.reopen = setTimeout(() => openSocket(connection), 1000);
      publish('reconnecting');
    } });
    publish(connection.wasReady ? 'reconnecting' : 'connecting');
  }

  function mount(connection, target, interactive = false) {
    connection.signal.throwIfAborted();
    closeRemote(connection);
    const { tenant, account, cloud } = connection;
    const path = `/v1/tenants/${encodeURIComponent(tenant.id)}/hosts/${encodeURIComponent(target.id)}/ticket`;
    const approval = account.cloudApproval;
    const approved = cloud && approval?.tenantId === tenant.id && approval.hostId === target.id &&
      approval.generation === cloud.generation;
    let workspace;
    const remote = connection.remote = mountHost({ account: account.accountId, hostId: target.id,
      hostKey: target.publicKey, hostOrigin: target.origin, relayUrl: target.relayUrl ?? account.relayUrl,
      name: 'Pleiad Plus ブラウザー', interactive, // i18n-ignore: ホストへ送って端末の一覧に残る固定の呼び名（画面の言語で変えない）
      async getTickets({ hostId, devicePub, prove }) {
        if (hostId !== target.id || connection.signal.aborted || connection.remote !== remote) return { error: 'host' };
        connection.devicePub = devicePub;
        try {
          const confirm = approved && !connection.confirmed && approval.publicKey === devicePub;
          const challenge = await api(connection, path + '/challenge', { post: true, body: { publicKey: devicePub } });
          const proof = await prove(challenge);
          if (connection.remote !== remote) return { error: 'host' };
          const tickets = await api(connection, path, { post: true, body: { challengeId: challenge.challengeId, proof,
            ...(confirm && { confirm: true }) } });
          if (confirm) {
            connection.confirmed = true;
            if (connection.remote === remote) remote.allowApproval();
          }
          return tickets;
        } catch (error) {
          const retry = (!error.status && !error.code) || error.status === 429 || error.status >= 500;
          if (!retry && connection.remote === remote) connection.ticketError = error;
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
          openSocket(connection);
        } else if (state === 'waiting') {
          publish('approval-waiting', { code: event.code });
        } else if (state === 'disconnected' || state === 'connecting') {
          clearTimeout(connection.reopen);
          connection.workerReady = false;
          connection.socket?.close();
          publish(connection.wasReady || state === 'disconnected' ? 'reconnecting' : 'connecting',
            { reason, retryInMs: event.retryInMs });
        } else if (state === 'stopped') {
          closeRemote(connection);
          const refused = reason === 'revoked' || (connection.ticketError?.status === 403 && connection.ticketError.code !== 'reauth_required');
          // 断った PC は、次に開いたとき先に選ばない（許可済みの印と、最後に使ったホストから外す）
          if (refused || (reason === 'approval' && !cloud)) {
            hostMemory.forget(account.accountId, tenant.id, target.id);
            connection.hosts = connection.hosts?.map(host => host.id === target.id ? hostSummary(host) : host);
          }
          if (refused) {
            const cacheTarget = { hostOrigin: target.origin, account: account.accountId, hostId: target.id };
            const tenantId = reason === 'revoked' ? undefined : tenant.id;
            void (hostCaches ??= loadHostCaches()).then(cache => {
              if (tenantId) cache.ready(cacheTarget, tenantId, workspace);
              return cache.revoke({ ...cacheTarget, tenantId });
            }).catch(() => { hostCaches = undefined; });
          }
          if (reason === 'approval' && !cloud) publish('approval-required');
          else if (cloud && (reason === 'approval' || connection.ticketError?.code === 'reauth_required')) {
            connection.confirmed = true;
            publish('cloud-confirmation-required');
          } else if (connection.ticketError) failure(connection, connection.ticketError);
          else publish('stopped', { reason });
        }
      },
    });
    connection.ticketError = null;
    const { port1, port2 } = new MessageChannel();
    connection.bus = port1;
    try { connection.unbind = remote.bindRequests(port2); }
    catch (error) { port2.close(); throw error; }
    publish('connecting');
  }

  function mountCloud(connection, cloud) {
    connection.signal.throwIfAborted();
    if (cloud.state !== 'running' || cloud.reason || !cloud.relayHostId || !cloud.relayHostKey || !cloud.origin || !cloud.relayUrl) {
      publish(cloud.state === 'stopped' ? 'cloud-stopped' : 'cloud-unavailable',
        { cloudState: cloud.state, reason: cloud.reason, retryAt: cloud.retryAt });
      return;
    }
    connection.cloud = cloud;
    connection.host = { ...connection.host, id: cloud.relayHostId, kind: 'cloud', status: 'ready',
      origin: cloud.origin, publicKey: cloud.relayHostKey, relayUrl: cloud.relayUrl };
    mount(connection, connection.host);
  }

  async function connect({ tenantId, hostId } = {}) {
    const connection = replace(tenantId, hostId);
    publish('loading-hosts');
    try {
      const { tenant: initialTenant, account } = await plusBrowser.loadSession();
      connection.signal.throwIfAborted();
      const tenant = tenantId ? account.tenants.find(item => item.id === tenantId) : initialTenant;
      Object.assign(connection, { account, tenant, tenants: account.tenants, csrf: account.csrf });
      if (!tenant || tenant.role === 'guest') return publish('access-denied');
      connection.cloudEnabled = Boolean(account.cloudEnabled);
      const approvedHost = account.cloudApproval?.tenantId === tenant.id ? account.cloudApproval.hostId : undefined;
      const host = connection.host = await catalog(connection, hostId, approvedHost);
      connection.signal.throwIfAborted();
      if (!host) {
        if (hostId) return publish('access-denied');
        // 組織の古い版の PC は一覧から外れて、名前だけが届く。ほかにホストが無ければ、その PC の更新を案内する
        const [stale] = connection.updatesRequired;
        return stale ? publish('update-required', { name: stale }) : publish('no-host');
      }
      // まだ作っていないクラウドのホストは、問い合わせると 404 になる。止まっているものとして扱い、起動で作る
      if (host.id === NEW_CLOUD.id) publish('cloud-stopped', { cloudState: 'stopped' });
      else if (host.kind === 'cloud') {
        mountCloud(connection, await awaitCloud(connection, await inspectCloud(connection)));
      } else if (host.updateRequired) publish('update-required', { name: host.name });
      else if (host.status === 'offline') publish('host-offline');
      else mount(connection, host);
    } catch (error) { failure(connection, error); }
  }

  function close() {
    const connection = active;
    active = undefined;
    connection?.abort.abort();
    if (connection) closeRemote(connection);
    publish('idle');
  }

  return {
    request: transport.request, subscribe: transport.subscribe,
    get generation() { return transport.generation; },
    get connected() { return ready !== null; },
    get ready() { return ready; },
    get status() { return status; },
    subscribeStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    connect,
    retry() { return connect({ tenantId: active?.tenant?.id ?? active?.tenantId, hostId: active?.host?.id ?? active?.hostId }); },
    /**
     * 画面でホストを選び直した。次に開いたとき（呼び手が読み込み直す）に 1 回だけ、そのホストへつなぐ。
     * 読み込み直すのは、前のホストの会話や画面の状態を、別のホストのものと混ぜないため（ワークスペースの切り替えと同じ）
     * @returns {boolean} 覚えた（アカウントとワークスペースが決まっている）
     */
    choose(hostId) {
      const [account, tenant] = active ? remembered(active) : [];
      if (!account || !tenant || !hostId) return false;
      hostMemory.choose(account, tenant, hostId);
      return true;
    },
    approve() {
      if (status.state !== 'approval-required') return;
      try { mount(active, active.host, true); } catch (error) { failure(active, error); }
    },
    async wakeCloud() {
      const connection = active;
      if (!connection?.cloudEnabled || ['loading-hosts', 'cloud-starting'].includes(status.state)) return;
      closeRemote(connection);
      connection.host = undefined;
      publish('cloud-starting');
      try {
        const path = cloudPath(connection);
        const cloud = await awaitCloud(connection, await api(connection, path + '/wake', { post: true, cloud: true }), true);
        const inspected = cloud.state === 'running' && !cloud.reason ? await inspectCloud(connection) : cloud;
        if (inspected.relayHostId) connection.host = await catalog(connection, inspected.relayHostId);
        mountCloud(connection, inspected);
      } catch (error) { failure(connection, error); }
    },
    async confirmCloud() {
      const connection = active;
      if (status.state !== 'cloud-confirmation-required' || !connection.devicePub) return;
      publish('cloud-confirming');
      try {
        const { redirect } = await api(connection, cloudPath(connection) + '/confirm-device', { post: true,
          body: { hostId: connection.host.id, publicKey: connection.devicePub,
            returnTo: '/?' + new URLSearchParams({ workspace: connection.tenant.id }) } });
        connection.signal.throwIfAborted();
        const url = new URL(redirect);
        if (exactOrigin(new URL(connection.account.accountUrl).origin) !== url.origin || url.username || url.password) {
          throw new Error('Invalid Plus account redirect');
        }
        return url.href;
      } catch (error) {
        if (error.status === 401 || error.code === 'stale_session') failure(connection, error);
        else if (!connection.signal.aborted) publish('cloud-confirmation-required', { reason: error.code, httpStatus: error.status });
      }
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
