// 設定 › ホストと端末 › この PC への接続の状態（画面は web/ui/frame/settings/RemoteSettings.tsx、承認のダイアログは RemoteApproval.tsx）。
//
// 状態はサーバーが持つ（remoteStatus コマンドと、変わるたびに届く remoteStatus イベント）。ここは届いた状態と操作中・失敗の一行・
// 端末を追加している間の入場券（QR とコード）を持ち、画面は subscribe / getSnapshot で読む。
// 登録した端末の一覧の出どころは、この PC のローカルの remote/devices.json（Plus へは問い合わせない）。承認・取り消しの権限はサーバーが決める
// （host_only・HUMAN_ONLY。端末の画面ではホストの画面だけの操作を出さない）。
import { createSettingsOperations } from './settings-operations.mjs';

/** 状態を 1 つ持ち、変わったら購読者へ知らせる最小のストア（このファイルは束ねずに読まれるので、ライブラリーの import を持たない） */
function createStore(initial) {
  let state = initial();
  const listeners = new Set();
  return {
    getState: () => state,
    setState(partial) {
      const next = typeof partial === 'function' ? partial(state) : partial;
      if (!next || Object.is(next, state)) return;
      const previous = state;
      state = { ...state, ...next };
      for (const listener of [...listeners]) listener(state, previous);
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

/**
 * @typedef {{ request: ReturnType<typeof import('./transport.mjs').createTransport>['request'], open?: (page: string) => void,
 *   openWorkspaceHosts?: () => void,
 *   plusHosts?: Parameters<typeof import('./remote-plus-hosts.mjs').createRemotePlusHosts>[0] | null }} RemoteSettingsOptions
 * plusHosts: Plus のブラウザー（デスクトップの設定ではなく、PC の一覧だけを出す。web/remote-plus-hosts.mjs）
 */

/** @param {RemoteSettingsOptions} options */
export function createRemoteSettings(options) {
  const { request, open = () => {}, openWorkspaceHosts } = options;
  const operations = createSettingsOperations(request);
  const store = createStore(() => ({
    /** 最後に届いた RemoteStatus / PlusStatus */
    status: /** @type {any} */ (null),
    plusStatus: /** @type {any} */ (null),
    /** この画面がホストの画面か（hostCapabilities の osActions）。端末の画面ではホストの画面だけの操作を出さない */
    hostScreen: false,
    reviewMode: false,
    /** 操作中か・画面に出す失敗 */
    busy: false,
    message: '',
    /** 端末を追加している間の入場券。offerEnd: null | 'connecting' | 'expired' | 'cancelled' */
    offer: /** @type {{ payload: string, expiresAt: string } | null} */ (null),
    offerEnd: /** @type {null | 'connecting' | 'expired' | 'cancelled'} */ (null),
    offerError: '',
    starting: false,
  }));
  const set = store.setState;
  let remoteVersion = 0, plusVersion = 0, disposed = false;
  // Plus のブラウザーの画面（PC の一覧だけ）の旧い面
  let legacy, legacyLoading;

  const legacyPage = () => {
    if (!options.plusHosts) return Promise.resolve(null);
    legacyLoading ??= import('./remote-plus-hosts.mjs').then(module => {
      if (disposed) return null;
      legacy = module.createRemotePlusHosts(/** @type {any} */ (options.plusHosts));
      const { hostScreen, reviewMode, plusStatus, status } = store.getState();
      legacy.setReviewMode(reviewMode);
      legacy.setHostScreen(hostScreen);
      if (plusStatus) legacy.event({ type: 'plusStatus', status: plusStatus });
      if (status) legacy.event({ type: 'remoteStatus', status });
      return legacy;
    }, error => { legacyLoading = undefined; throw error; });
    return legacyLoading;
  };

  /** 操作を 1 つずつ。失敗の理由は画面の一行に出す */
  async function run(fn) {
    if (store.getState().busy) return;
    set({ busy: true, message: '' });
    try { await fn(); }
    catch (error) { set({ message: String(/** @type {Error} */ (error).message ?? error) }); }
    finally { set({ busy: false }); }
  }
  const takeStatus = status => { if (status) { remoteVersion++; set({ status }); } };
  const dropRequest = id => set(({ status }) => status?.pairing
    ? { status: { ...status, pairing: { ...status.pairing, requests: status.pairing.requests.filter(r => r.id !== id) } } } : {});

  async function refresh() {
    if (disposed) return;
    if (legacy) return legacy.refresh();
    if (options.plusHosts) return; // ブラウザーのホスト（クラウド）には、デスクトップの状態を尋ねる相手が無い（Session not found. になる）
    // 開いたときに account も読み直す（30 秒に 1 回まで。中継の 4401 account の止まりは、読めて plus なら解ける）
    const remoteAt = ++remoteVersion;
    const plusAt = ++plusVersion;
    const [remoteResult, plusResult] = await Promise.allSettled([operations.remoteStatus(), operations.plusStatus(true)]);
    if (disposed) return;
    if (remoteAt === remoteVersion) {
      if (remoteResult.status === 'fulfilled') set({ status: remoteResult.value });
      else set({ message: remoteResult.reason.message });
    }
    if (plusAt === plusVersion) {
      if (plusResult.status === 'fulfilled') set({ plusStatus: plusResult.value });
      else set({ message: plusResult.reason.message });
    }
  }

  function event(ev) {
    if (disposed) return;
    if (ev.type === 'plusStatus') {
      plusVersion++;
      set(({ plusStatus }) => ({ plusStatus: ev.status ?? plusStatus }));
    } else if (ev.type === 'remoteStatus') {
      remoteVersion++;
      set(({ status, offer, offerEnd }) => {
        const next = ev.status ?? status;
        // 表示中の入場券が無くなった。期限なら「作り直す」、ほかの画面で取り下げたなら同じく作り直せるようにする
        // （使われたときは先に remotePairing の connecting が届いている）
        const gone = offer && !offerEnd && !next?.pairing?.offer;
        // wait: 期限の 1 秒前に消えた入場券も「期限切れ」と読む（時計の誤差で「取り下げ」に見せない）
        return { status: next, ...(gone ? { offerEnd: Date.parse(offer.expiresAt) <= Date.now() + 1000 ? 'expired' : 'cancelled' } : {}) };
      });
    } else if (ev.type === 'remotePairing') {
      const { status, offer, offerEnd } = store.getState();
      if (ev.phase === 'connecting' && offer) set({ offerEnd: 'connecting' });
      if (ev.phase === 'request' && ev.request && status?.pairing && !status.pairing.requests.some(r => r.id === ev.request.id)) {
        remoteVersion++;
        set({ status: { ...status, pairing: { ...status.pairing, requests: [...status.pairing.requests, ev.request] } } });
      }
      if (ev.phase === 'expired' && !ev.request && offer && !offerEnd) set({ offerEnd: 'expired' });
      if (ev.request && ev.phase !== 'request') dropRequest(ev.request.id);
    }
    legacy?.event(ev);
  }

  // デスクトップのジャンプリストの「ほかの PC へ」は、この画面ではなく設定を開く（ほかの PC への一覧はリモートの窓の側）
  const bridge = typeof window !== 'undefined' && !window.plyRemote ? window.plyDesktop?.hosts : null;
  const stopOpen = bridge?.onOpen?.(() => open('remote'));

  return {
    subscribe: store.subscribe,
    getSnapshot: store.getState,
    /** Plus のブラウザー（PC の一覧だけの旧い面）か */
    legacy: Boolean(options.plusHosts),
    event,
    refresh,
    prepare: () => legacyPage(),
    get status() { return store.getState().status; },
    setReviewMode(on) { set({ reviewMode: on === true }); legacy?.setReviewMode(on === true); },
    setHostScreen(on) { set({ hostScreen: on === true }); legacy?.setHostScreen(on === true); },
    /** 旧い面（Plus のブラウザー）を、設定の本体の枠へ付ける */
    attachLegacy(/** @type {HTMLElement} */ panel) {
      let active = true, detach;
      void legacyPage().then(page => {
        if (!active || !page) return;
        detach = page.attach(panel);
        void page.refresh();
      }).catch(console.warn);
      return () => { active = false; detach?.(); };
    },
    openWorkspaceHosts,
    /** 設定のページを開く（Pleiad Plus の設定など） */
    openPage: open,

    toggleAllow() {
      const next = !(store.getState().status?.enabled === true);
      return run(async () => takeStatus(await request('setRemoteSettings', { enabled: next })));
    },
    /** 中継先に Pleiad Plus を足す／外す */
    setPlusConnect(connect) {
      return run(async () => takeStatus(await request('setRemoteSettings', connect ? { enabled: true, plusConnect: true } : { plusConnect: false })));
    },
    /** 自分の中継サーバーを足す／直す。変えた欄だけを送る。成功したら true */
    saveRelay(patch) {
      return run(async () => takeStatus(await request('setRemoteSettings', { ...patch, enabled: true }))).then(() => !store.getState().message);
    },
    /** 自分の中継サーバーの設定（URL と登録用の秘密）を消す。この中継でつないだ端末は取り消さない */
    removeRelay() {
      return run(async () => takeStatus(await request('setRemoteSettings', { relayUrl: '', enrollSecret: '' })));
    },
    resumePlus() { return run(async () => takeStatus(await request('remotePlusRequestsResume'))); },
    loginPlus() { return request('plusLogin').catch(() => {}); },
    revoke(id) { return run(async () => takeStatus(await operations.revokeDevice(id))); },
    hideRevoked(key) { return run(async () => takeStatus(await request('remoteRevokedHide', { key }))); },
    clearMessage() { set({ message: '' }); },

    // ---- 端末を追加する（自分の中継サーバーの入場券。QR とコード）
    async startOffer() {
      if (store.getState().starting) return;
      set({ starting: true, offerError: '', offer: null, offerEnd: null });
      try {
        const reply = await operations.startPairing();
        set({ offer: { payload: reply.payload, expiresAt: reply.expiresAt }, offerEnd: null });
      } catch (error) { set({ offerError: String(/** @type {Error} */ (error).message ?? error) }); }
      finally { set({ starting: false }); }
    },
    /** 入場券を取り下げる（追加の窓を閉じるとき） */
    closeOffer() {
      const { offer, offerEnd } = store.getState();
      set({ offer: null, offerEnd: null, offerError: '' });
      if (offer && !offerEnd) operations.cancelPairing().then(takeStatus).catch(() => {});
    },
    /** 承認のダイアログの答え。許可した端末は status.devices に増える */
    async answer(id, yes) {
      const device = await operations.answerPairing(id, yes);
      dropRequest(id);
      return device;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopOpen?.();
      legacy?.dispose?.();
    },
  };
}

/** @typedef {ReturnType<typeof createRemoteSettings>} RemoteSettingsSourceType */
