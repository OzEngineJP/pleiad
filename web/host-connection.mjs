// ホストごとの口 hostConnection(hostId)（U-1-0 の取り決め §1・§4・§5。決定 docs/decisions/single-screen-multi-host.md）。
// 画面は使うホストごとに 1 本の口を持ち、会話・作業場所の表示はその口の state（8 分類 + つながった ready）だけを見る。
//   - 手元のホスト: 今の口（web/transport.mjs）のまま。
//   - ブラウザー（Plus）の土台のクラウドのホスト: Plus の転送（plusHost）の土台の口。
//   - ブラウザー（Plus）のほかの PC: plusHost.openConnection(hostId) が張る PC ごとの口。大きい返事の別取り（bulk）は使わない。
//   - デスクトップの手元以外のホスト（端末内プロキシのトークンの受け渡し）はまだ無い。state は error（code: no-transport）で返す。

/** 口の状態の 8 分類（会話・一覧・作業場所の表示はこれだけを見る）。つながっているときの ready は、その外の 1 つ */
export const HOST_STATES = Object.freeze(['connecting', 'offline', 'cloud-stopped', 'approval-required',
  'sign-in-required', 'no-access', 'update-required', 'error']);
export const HOST_READY = 'ready';

// 元の状態の名前 → 8 分類（contract-multi-host.md §4 の表）。知らない名前は error
const TABLES = Object.freeze({
  plus: {
    idle: 'connecting', connecting: 'connecting', reconnecting: 'connecting', 'loading-hosts': 'connecting',
    'host-offline': 'offline',
    'cloud-stopped': 'cloud-stopped', 'cloud-starting': 'cloud-stopped', 'cloud-unavailable': 'cloud-stopped',
    'approval-required': 'approval-required', 'approval-waiting': 'approval-required',
    'sign-in-required': 'sign-in-required',
    'access-denied': 'no-access',
    'update-required': 'update-required', 'version-mismatch': 'update-required',
    ready: HOST_READY,
  },
  device: { paused: 'offline', revoked: 'no-access', reapprove: 'no-access', removed: 'no-access', ready: HOST_READY },
  delegation: { HOST_OFFLINE: 'offline', OFFLINE: 'offline', HOST_NOT_ALLOWED: 'no-access' },
  view: { denied: 'no-access', unsupported: 'update-required' },
  code: { reauth_required: 'sign-in-required' },
});

/**
 * 元の状態の名前を 8 分類（と ready）に直す純粋な関数。
 * @param {'plus' | 'device' | 'delegation' | 'view' | 'code'} source 名前の出どころ（Plus の転送・端末の線・委譲の失敗・経過の読み出し・符号）
 * @param {string} value 元の状態の名前
 */
export function classifyHostState(source, value) {
  const table = TABLES[source];
  return (table && Object.hasOwn(table, value) ? table[value] : null) ?? 'error';
}

/**
 * 失敗の形 { hostId, state, code?, message? }（contract §5）。Error として投げられる（message は人向けでなく記録用）
 * @param {string} hostId
 * @param {string} state 8 分類
 * @param {{ code?: string, message?: string }} [detail]
 */
export function failureOf(hostId, state, { code, message } = {}) {
  return Object.assign(new Error(message ?? code ?? state), { hostId, state, ...(code && { code }) });
}

/** command の失敗（transport.request の reject）を口の失敗の形にする */
function commandFailure(hostId, error) {
  if (error?.hostId && error?.state) return error;
  if (error?.disconnected) return failureOf(hostId, 'offline', { code: 'OFFLINE', message: error.message });
  const code = error?.code;
  const state = code === 'HOST_NOT_ALLOWED' ? 'no-access' : code === 'HOST_OFFLINE' || code === 'OFFLINE' ? 'offline'
    : error?.commandRejected && /not connected|notConnected/i.test(String(error.message)) ? 'connecting' : 'error';
  return failureOf(hostId, state, { code, message: error?.message });
}

/**
 * ホストごとの口の入れ物。
 * @param {object} o
 * @param {string} [o.localHostId] 手元のホストの中継の ID（無ければ 'local' だけが手元を指す）
 * @param {{ request: Function, subscribe: Function, connected?: boolean, ready?: object, subscribeStatus?: Function }} o.local 今の口（web/transport.mjs。Plus の土台のときは plusHost 自身）
 * @param {object | null} [o.plus] createPlusHostTransport の返り値（ブラウザー（Plus）の画面のとき）
 */
export function createHostConnections({ localHostId = '', local, plus = null }) {
  const entries = new Map();
  const isLocal = (hostId) => hostId === 'local' || (localHostId !== '' && hostId === localHostId);
  const isBase = (hostId) => Boolean(plus && (plus.status?.host?.id === hostId || plus.hosts?.some?.((h) => h.id === hostId && h.kind === 'cloud')));

  function build(hostId) {
    const listeners = new Set();
    let state = 'connecting';
    let capabilities = null;
    let capabilitiesPromise = null;
    let protocolVersion = null;
    let peer = null;          // plusHost.openConnection の返り値（ほかの PC）
    let disposers = [];
    let kind = 'local';

    const emit = () => { for (const listener of listeners) listener(state); };
    const set = (next, details = {}) => {
      if (next === state && !details.force) return;
      state = next;
      if (next !== HOST_READY) { capabilities = null; capabilitiesPromise = null; }
      emit();
    };
    // ready になったら、そのホストの hostCapabilities を読む（ホストごとに持つ。名乗らない機能はそのホストの会話で出さない）
    function loadCapabilities(read) {
      if (capabilities !== null) return Promise.resolve(capabilities);
      if (capabilitiesPromise) return capabilitiesPromise;
      const promise = Promise.resolve(read('hostCapabilities', {})).then((value) => {
        if (capabilitiesPromise === promise && state === HOST_READY) {
          capabilities = value ?? {};
          capabilitiesPromise = null;
          emit();
        }
        return capabilities;
      }, () => {
        if (capabilitiesPromise === promise) capabilitiesPromise = null;
        return null;
      });
      capabilitiesPromise = promise;
      return promise;
    }
    const source = () => (kind === 'peer' ? peer : kind === 'base' ? plus : kind === 'local' ? local : null);
    const rawRequest = (command, args) => {
      const link = source();
      if (!link) return Promise.reject(failureOf(hostId, 'connecting'));
      return link.request(command, args);
    };

    if (isLocal(hostId)) {
      kind = 'local';
      const sync = () => {
        protocolVersion = local.ready?.protocolVersion ?? protocolVersion;
        set(local.connected ? HOST_READY : 'connecting');
        if (local.connected && !capabilities) loadCapabilities(rawRequest);
      };
      sync();
      if (local.subscribeStatus) disposers.push(local.subscribeStatus(sync));
    } else if (plus && isBase(hostId)) {
      kind = 'base';
      const sync = (status = plus.status) => {
        protocolVersion = plus.ready?.protocolVersion ?? protocolVersion;
        set(classifyHostState('plus', status.state));
        if (state === HOST_READY && !capabilities) loadCapabilities(rawRequest);
      };
      sync();
      disposers.push(plus.subscribeStatus(sync));
    } else if (plus) {
      kind = 'peer';
      peer = plus.openConnection(hostId, {
        onState: ({ state: raw }) => {
          protocolVersion = peer?.ready?.protocolVersion ?? protocolVersion;
          set(classifyHostState('plus', raw));
          if (state === HOST_READY && !capabilities && peer) loadCapabilities(rawRequest);
        },
      });
      if (!peer) set('sign-in-required');
    } else {
      // デスクトップの手元以外のホスト。端末内プロキシのトークンの受け渡し（main → preload）がまだ無いので、つなげない
      kind = 'none';
      set('error');
    }

    return {
      hostId,
      get state() { return state; },
      get capabilities() { return capabilities; },
      get protocolVersion() { return protocolVersion; },
      /** hostCapabilities がまだ取れていなければ読み込み、結果（未接続・失敗なら null）を返す */
      readCapabilities() {
        if (state !== HOST_READY) return Promise.resolve(null);
        if (capabilities !== null) return Promise.resolve(capabilities);
        return loadCapabilities(rawRequest);
      },
      /** op を呼ぶ。つながっていなければ、状態に応じた失敗の形（contract §5）で reject する */
      request(op, args = {}) {
        if (state !== HOST_READY) {
          return Promise.reject(failureOf(hostId, state, kind === 'none' ? { code: 'no-transport' } : {}));
        }
        return rawRequest('invoke', { op, args }).catch((error) => { throw commandFailure(hostId, error); });
      },
      /** op ではない command（hostCapabilities など）をそのまま送る */
      command(name, args = {}) {
        if (state !== HOST_READY) return Promise.reject(failureOf(hostId, state));
        return rawRequest(name, args).catch((error) => { throw commandFailure(hostId, error); });
      },
      subscribe(listener) { return source()?.subscribe?.(listener) ?? (() => {}); },
      onState(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      /** cloud-stopped のときだけ。クラウドのホストを起こす（送る前に呼ぶ） */
      async wake() {
        if (state !== 'cloud-stopped' || kind !== 'base') return;
        await plus.wakeCloud();
      },
      /** つなぎ直す（承認のあとや error の再試行） */
      retry() { return kind === 'peer' ? peer?.retry?.() : kind === 'base' ? plus.retry() : undefined; },
      approve() { if (kind === 'peer') peer?.approve?.(); else if (kind === 'base') plus.approve(); },
      close() {
        for (const dispose of disposers) dispose();
        disposers = [];
        listeners.clear();
        peer?.close?.();
        peer = null;
      },
    };
  }

  return {
    /** hostId の口（無ければ張る）。手元は 'local' でも手元のホストの ID でも同じ口 */
    hostConnection(hostId) {
      const key = isLocal(hostId) ? 'local' : hostId;
      let entry = entries.get(key);
      if (!entry) entries.set(key, entry = build(key));
      return entry;
    },
    /** 口を閉じる（状態の覚えは呼び出し側が持つ） */
    closeHost(hostId) {
      const key = isLocal(hostId) ? 'local' : hostId;
      entries.get(key)?.close();
      entries.delete(key);
    },
    closeAll() { for (const entry of entries.values()) entry.close(); entries.clear(); },
  };
}
