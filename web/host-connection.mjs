// ホストごとの口 hostConnection(hostId)（U-1-0 の取り決め §1・§2・§4・§5。決定 docs/decisions/single-screen-multi-host.md）。
// 画面は使うホストごとに 1 本の口を持ち、会話・作業場所の表示はその口の state（8 分類 + つながった ready）だけを見る。
//   - 手元のホスト: 今の口（web/transport.mjs）のまま。
//   - ブラウザー（Plus）の土台のクラウドのホスト: Plus の転送（plusHost）の土台の口。
//   - ブラウザー（Plus）のほかの PC: plusHost.openConnection(hostId) が張る PC ごとの口（iframe 無し）。
//   - デスクトップの手元以外のホスト: main が信頼済みの窓にだけ渡す端末内プロキシの URL とトークンで張る口。

import { hostIdOf, isHostId, noHost } from './host-ref.mjs';

/** 口の状態の 8 分類（会話・一覧・作業場所の表示はこれだけを見る）。つながっているときの ready は、その外の 1 つ */
export const HOST_STATES = Object.freeze(['connecting', 'offline', 'cloud-stopped', 'approval-required',
  'sign-in-required', 'no-access', 'update-required', 'error']);
export const HOST_READY = 'ready';

// 一時切断では直前の一覧を残す。認証や承認が必要になったら破棄する。
export function hostAccessLost(state) {
  return state === 'no-access' || state === 'sign-in-required' || state === 'approval-required';
}

// 元の状態の名前 → 8 分類（contract-multi-host.md の表）。知らない名前は error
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
  device: {
    connecting: 'connecting', reconnecting: 'connecting',
    paused: 'offline', offline: 'offline', 'host-offline': 'offline',
    revoked: 'no-access', reapprove: 'no-access', removed: 'no-access',
    update: 'update-required',
    connected: HOST_READY, ready: HOST_READY,
  },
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

/**
 * 会話の鍵 (hostId, sessionId) を解決する純粋な関数（contract-multi-host.md）。
 * 知らないホストや古い鍵ではほかのホストを探して回らず not-found を返す。
 * @param {{ hostId?: string | null, sessionId?: string | null }} key
 * @param {{
 *   issuerHostId?: string | null,
 *   localHostId?: string,
 *   knownHosts?: Iterable<string> | ((hostId: string) => boolean) | null,
 *   stateOf?: ((hostId: string) => string | undefined) | null,
 * }} [ctx]
 * @returns {{ kind: 'open', hostId: string, sessionId: string }
 *   | { kind: 'not-found', hostId: string, sessionId: string }
 *   | { kind: 'unavailable', hostId: string, state: string }}
 */
export function resolveConversation({ hostId = null, sessionId = '' } = {}, {
  issuerHostId = null,
  localHostId = '',
  knownHosts = null,
  stateOf = null,
} = {}) {
  const sid = typeof sessionId === 'string' ? sessionId : '';
  const isLocalId = (id) => localHostId !== '' && id === localHostId;
  const isKnown = (id) => {
    if (isLocalId(id)) return true;
    if (knownHosts == null) return true;
    if (typeof knownHosts === 'function') return Boolean(knownHosts(id));
    if (knownHosts instanceof Set) return knownHosts.has(id);
    for (const item of knownHosts) if (item === id) return true;
    return false;
  };
  // 宛先（hostId）も発行したホストも無ければ、手元へ倒さず NO_HOST で失敗する
  const requested = typeof hostId === 'string' && hostId ? hostId
    : (typeof issuerHostId === 'string' && issuerHostId ? issuerHostId : '');
  if (requested === '') throw noHost('resolveConversation');
  const resolvedHost = requested;
  if (!sid || !isKnown(resolvedHost)) return { kind: 'not-found', hostId: resolvedHost, sessionId: sid };
  const state = stateOf ? stateOf(resolvedHost) : HOST_READY;
  if (state && state !== HOST_READY) return { kind: 'unavailable', hostId: resolvedHost, state };
  return { kind: 'open', hostId: resolvedHost, sessionId: sid };
}

/** command の失敗（transport.request の reject）を口の失敗の形にする */
function commandFailure(hostId, error) {
  if (error?.hostId && error?.state) return error;
  if (error?.disconnected) return failureOf(hostId, 'offline', { code: 'OFFLINE', message: error.message });
  const code = error?.code;
  const state = code === 'HOST_NOT_ALLOWED' ? 'no-access' : code === 'HOST_OFFLINE' || code === 'OFFLINE' ? 'offline'
    : error?.commandRejected && /not connected|notConnected/i.test(String(error.message)) ? 'connecting' : 'error';
  return Object.assign(failureOf(hostId, state, { code, message: error?.message }), {
    commandRejected: error?.commandRejected, noReply: error?.noReply,
  });
}

async function localHttp(path, { method = 'GET', headers = {}, body = null, signal } = {}, send = globalThis.fetch) {
  if (typeof send !== 'function') throw new Error('fetch unavailable');
  const response = await send(path, {
    method, headers, credentials: 'same-origin', cache: 'no-store', signal,
    ...(body != null && method !== 'GET' && method !== 'HEAD' ? { body } : {}),
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers?.entries?.() ?? []),
    bytes,
    text: () => new TextDecoder().decode(bytes),
    json: () => JSON.parse(new TextDecoder().decode(bytes)),
  };
}

/**
 * ホストごとの口の入れ物。
 * @param {object} o
 * @param {string | (() => string)} [o.localHostId] 手元のホスト（この画面を配ったホスト）の ID。hello で分かる。分かるまでは空で、口を張ると NO_HOST
 * @param {{ request: Function, subscribe: Function, connected?: boolean, ready?: object, generation?: number, subscribeStatus?: Function }} o.local 今の口（web/transport.mjs。Plus の土台のときは plusHost 自身）
 * @param {object | null} [o.plus] createPlusHostTransport の返り値（ブラウザー（Plus）の画面のとき）
 * @param {{ create: (hostId: string) => object | null } | null} [o.desktop] デスクトップの端末内プロキシの口を作る橋
 * @param {(hostId: string, connection: object) => void | null} [o.onOpen] 口が開いたときの通知
 * @param {(hostId: string) => boolean} [o.isCloudHost] デスクトップの口のホストがクラウドか（main の一覧の印）
 * @param {typeof fetch} [o.fetch] 手元の HTTP 取得に使う fetch
 */
export function createHostConnections({ localHostId = '', local, plus = null, desktop = null, onOpen = null, isCloudHost = null, stoppedRead = null, fetch: send = globalThis.fetch } = {}) {
  const entries = new Map();
  const observers = new Set();
  const notify = (id, connection) => { for (const listener of observers) listener(id, connection); };
  // Plus のブラウザーでは、この画面の口（local）は土台のクラウドのホストそのもの。土台の実 ID も手元の別名にして 1 つの口にまとめる
  const screenIsBase = Boolean(plus && local === plus);
  const localIdNow = () => (typeof localHostId === 'function' ? localHostId() : localHostId) || '';
  const isLocal = (hostId) => {
    const own = localIdNow();
    if (own !== '' && hostId === own) return true;
    return screenIsBase && Boolean(hostId) && isBaseHost(hostId);
  };
  const isBaseHost = (hostId) => {
    const base = plus?.status?.host;
    // PC の接続から先に一覧が届くことがある。自分のクラウドを peer として記憶しない。
    return base ? base.id === hostId
      : Boolean(plus?.hosts?.some(h => h.id === hostId && h.kind === 'cloud' && h.mine !== false));
  };
  const isCloudRow = (hostId) => Boolean(plus && !isBaseHost(hostId) && plus.hosts?.some?.((h) => h.id === hostId && h.kind === 'cloud'));

  // 初回の起動前だけ、まだ実 ID のない Plus の画面自身の接続で状態を読み、起動を待つ。
  const isFreshCloud = hostId => screenIsBase && plus.status?.freshCloud && hostId && isBaseHost(hostId);

  function build(hostId) {
    const listeners = new Set();
    let state = 'connecting';
    let capabilities = null;
    let capabilitiesPromise = null;
    let protocolVersion = null;
    let peer = null;          // plusHost.openConnection または desktop.create の返り値
    let disposers = [];
    let kind = 'own';
    let approvalCode = null;  // PC の許可待ち（approval-waiting）の確認コード。待っていなければ null
    let peerReason = null;    // Plus の口が最後の状態に添えた理由（クラウドを起こせなかった理由を画面が出す）

    const emit = () => { for (const listener of [...listeners]) listener(state); };
    const set = (next, details = {}) => {
      if (next === state && !details.force) return;
      if (next === 'cloud-stopped') stoppedRead?.forget?.(hostId);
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
    const isBaseLink = () => kind === 'base' || (kind === 'own' && screenIsBase);
    const source = () =>(kind === 'peer' || kind === 'desktop' ? peer : kind === 'base' ? plus : kind === 'own' ? local : null);
    const rawRequest = (command, args, options) => {
      const link = source();
      if (!link) return Promise.reject(failureOf(hostId, 'connecting'));
      return link.request(command, args, options);
    };

    if (isLocal(hostId)) {
      kind = 'own';
      const sync = () => {
        protocolVersion = local.ready?.protocolVersion ?? protocolVersion;
        // 土台のクラウドが手元の口のときは、Plus の状態（停止中・承認待ちなど）の 8 分類をそのまま見せる
        if (screenIsBase && plus.status?.state && !local.connected) set(classifyHostState('plus', plus.status.state));
        else set(local.connected ? HOST_READY : 'connecting');
        if (local.connected && !capabilities) loadCapabilities(rawRequest);
      };
      sync();
      if (local.subscribeStatus) disposers.push(local.subscribeStatus(sync));
    } else if (plus && isBaseHost(hostId)) {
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
        onState: ({ state: raw, code, reason }) => {
          peerReason = reason ?? null;
          protocolVersion = peer?.ready?.protocolVersion ?? protocolVersion;
          // 確認コードは approval-waiting でだけ届く（8 分類では approval-required に畳まれ、状態は変わらない）。届いたら描き直す
          const nextCode = raw === 'approval-waiting' ? code ?? '' : null;
          const codeChanged = nextCode !== approvalCode;
          approvalCode = nextCode;
          set(classifyHostState('plus', raw), codeChanged ? { force: true } : {});
          if (state === HOST_READY && !capabilities && peer) loadCapabilities(rawRequest);
        },
      });
      if (!peer) set('sign-in-required');
    } else if (desktop) {
      // デスクトップの手元以外のホスト。main が信頼済みの窓にだけ返す端末内プロキシの URL とトークンでつなぐ
      kind = 'desktop';
      peer = desktop.create(hostId);
      if (!peer) set('no-access');
      else {
        const applyDesktopState = (raw) => {
          protocolVersion = peer.ready?.protocolVersion ?? protocolVersion;
          set(raw === HOST_READY || HOST_STATES.includes(raw) ? raw : classifyHostState('device', raw), { force: raw === 'offline' });
          if (state === HOST_READY && !capabilities && peer) loadCapabilities(rawRequest);
        };
        if (peer.state) applyDesktopState(peer.state);
        disposers.push(peer.onState(({ state: raw }) => applyDesktopState(raw)));
      }
    } else {
      kind = 'none';
      set('error');
    }

    return {
      hostId,
      get kind() { return kind; },
      get state() { return state; },
      /** この口がクラウドのホストか（止まったクラウドなら、送るときに起こして待つ） */
      get cloud() {
        if (kind === 'own') return Boolean(screenIsBase && plus?.status?.host?.kind === 'cloud');
        if (kind === 'base') return Boolean(plus?.status?.host?.kind === 'cloud');
        // ほかの人のクラウドの行（共有）。PC の口と同じ peer で、起こす・止まったまま読むが、土台と同じ道に乗る
        if (kind === 'peer') return isCloudRow(hostId);
        if (kind === 'desktop') return Boolean(isCloudHost?.(hostId));
        return false;
      },
      get capabilities() { return capabilities; },
      /** state が approval-required で、PC の許可を待っている間の確認コード（まだ頼んでいない・コードが無ければ null） */
      get approvalCode() { return state === 'approval-required' ? approvalCode : null; },
      /** state が no-access / offline のときの元の理由（デスクトップの端末の線だけ。'reapprove' など）。無ければ null */
      get reason() { return kind === 'desktop' && (state === 'no-access' || state === 'offline') ? peer?.reason ?? null : null; },
      /** クラウドを起こせなかった理由（Plus の reason）。分からなければ null */
      get wakeReason() {
        return (kind === 'peer' ? peerReason : kind === 'desktop' ? peer?.wakeReason : isBaseLink() ? plus?.status?.reason : null) ?? null;
      },
      get protocolVersion() { return protocolVersion; },
      get ready() { return source()?.ready ?? null; },
      get generation() { return source()?.generation ?? 0; },
      /** hostCapabilities がまだ取れていなければ読み込み、結果（未接続・失敗なら null）を返す */
      readCapabilities() {
        if (state !== HOST_READY) return Promise.resolve(null);
        if (capabilities !== null) return Promise.resolve(capabilities);
        return loadCapabilities(rawRequest);
      },
      /** 止まったクラウドでも、stopped-read が返せる読み取りなら答えられる（まだ一度も作っていないクラウドはディスクが無いので読まない） */
      get canReadStopped() {
        return state === 'cloud-stopped' && stoppedRead !== null && this.cloud === true
          && !(isBaseLink() && plus?.status?.freshCloud === true);
      },
      /** op を呼ぶ。つながっていなければ、状態に応じた失敗の形（contract §5）で reject する */
      request(op, args = {}, options) {
        if (this.canReadStopped) return stoppedRead.request(hostId, op, args);
        if (state !== HOST_READY) {
          return Promise.reject(failureOf(hostId, state, kind === 'none' ? { code: 'no-transport' } : {}));
        }
        return rawRequest('invoke', { op, args }, options).catch((error) => { throw commandFailure(hostId, error); });
      },
      /** op ではない command（hostCapabilities・newSession・loadSession 等）をそのまま送る */
      command(name, args = {}, options) {
        if (this.canReadStopped) return stoppedRead.command(hostId, name, args, options);
        if (state !== HOST_READY) {
          return Promise.reject(failureOf(hostId, state, kind === 'none' ? { code: 'no-transport' } : {}));
        }
        return rawRequest(name, args, options).catch((error) => { throw commandFailure(hostId, error); });
      },
      /** HTTP の側（/file-preview・/_pleiad/s/...・/bulk 等）をそのホストの口から取る */
      http(path, options) {
        if (state !== HOST_READY) {
          return Promise.reject(failureOf(hostId, state, kind === 'none' ? { code: 'no-transport' } : {}));
        }
        if (kind === 'own') return localHttp(path, options, send).catch((error) => { throw commandFailure(hostId, error); });
        const link = source();
        if (typeof link?.http !== 'function') return Promise.reject(failureOf(hostId, 'error', { code: 'no-http' }));
        return link.http(path, options).catch((error) => { throw commandFailure(hostId, error); });
      },
      /** <img>/<a> が直接読める原本の URL（デスクトップの端末内プロキシ）。無ければ null */
      mediaUrl(path) {
        if (kind === 'own') return path;
        return source()?.mediaUrl?.(path) ?? null;
      },
      /** 通話の声の口（デスクトップのプロキシ越しの口だけ持つ。無ければ undefined で、声は開かない） */
      get createVoiceLink() { return kind === 'desktop' ? peer?.createVoiceLink : undefined; },
      get openChatVoiceSocket() { return state === HOST_READY ? source()?.openChatVoiceSocket : undefined; },
      get chatVoiceSignal() { return source()?.chatVoiceSignal; },
      subscribe(listener) {
        const link = source();
        if (!link?.subscribe) return () => {};
        // 手元以外の口の ready フレームは、手元の画面のリロードや起動処理へ漏らさない
        if (kind === 'own') return link.subscribe(listener);
        return link.subscribe((frame, generation) => {
          if (frame?.kind !== 'ready') listener(frame, generation);
        });
      },
      onState(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      /** cloud-stopped のときだけ。クラウドのホストを起こす（送る前に呼ぶ） */
      /** 起こして口が動き出す見込みがあれば true / undefined、起こせなかった（起こす先が無い・止まったまま）なら false */
      async wake(cause) {
        if (state !== 'cloud-stopped') return undefined;
        if (kind === 'desktop') return peer.wake?.(cause);
        if (kind === 'peer') return peer.wake?.() ?? false;
        if (!isBaseLink()) return false;
        return plus.wakeCloud(cause);
      },
      /** 自分の端末を外した。通信の切断を待って自動でつなぎ直さない。 */
      removed() {
        if (kind !== 'desktop' && kind !== 'peer') return;
        peer?.close?.();
        set('no-access');
      },
      /** つなぎ直す（承認のあとや error の再試行） */
      retry() { return kind === 'peer' || kind === 'desktop' ? peer?.retry?.() : isBaseLink() ? plus.retry() : undefined; },
      approve() { if (kind === 'peer') peer?.approve?.(); else if (isBaseLink()) plus.approve(); },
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
    /** この画面が hostId へ口を張れる手段（手元・Plus・デスクトップのプロキシ橋）を持つか */
    hasTransport(hostId) {
      return isLocal(hostId) || Boolean(plus) || Boolean(desktop);
    },
    /** hostId の口（無ければ張る）。宛先が空なら NO_HOST（手元へ倒さない） */
    hostConnection(hostId) {
      const fresh = isFreshCloud(hostId);
      const key = fresh ? hostId : hostIdOf(hostId, 'hostConnection');
      let entry = entries.get(key);
      // hello より前に別のホストとして開いた口を、画面自身の接続に使い続けない。
      if (entry && entry.kind !== 'own' && isLocal(key)) {
        entries.delete(key);
        entry.close();
        entry = null;
      }
      if (!entry) {
        entries.set(key, entry = build(key));
        if (fresh) {
          entry.onState(state => {
            if (state !== HOST_READY) return;
            entries.delete(key);
            entry.close();
          });
        } else {
          notify(key, entry);
          onOpen?.(key, entry);
        }
      }
      return entry;
    },
    /** すでに張ってある口の状態。一覧に並べただけのホストへ接続を張らない */
    hostStateIfOpen(hostId) {
      return entries.get(hostId)?.state;
    },
    /** すでに張ってある口の no-access / offline の元の理由（'reapprove' など。無ければ undefined） */
    hostReasonIfOpen(hostId) {
      return entries.get(hostId)?.reason ?? undefined;
    },
    /** 一覧だけでは PC のどちら側が切れたか分からない。ブラウザーとクラウドは従来の表示。 */
    offlineReasonOf(hostId) {
      if (desktop && !plus && !isCloudHost?.(hostId)) return entries.get(hostId)?.reason ?? 'unknown';
      return undefined;
    },
    /** すでに張ってある口の能力（未取得なら null） */
    capabilitiesOf(hostId) {
      return entries.get(hostId)?.capabilities ?? null;
    },
    /** 開いているすべての口 */
    openHosts() { return [...entries.keys()].filter(isHostId); },
    /** 口を閉じる（状態の覚えは呼び出し側が持つ） */
    onConnection(listener) { observers.add(listener); return () => observers.delete(listener); },
    closeHost(hostId) {
      const entry = entries.get(hostId);
      entries.delete(hostId);
      notify(hostId, null);
      entry?.close();
    },
    closeAll() { for (const entry of entries.values()) entry.close(); entries.clear(); },
  };
}
