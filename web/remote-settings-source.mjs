// 設定 › ホストと端末 › この PC への接続の状態（画面は web/ui/frame/settings/RemoteSettings.tsx、承認のダイアログは RemoteApproval.tsx）。
//
// 状態はサーバーが持つ（remoteStatus コマンドと、変わるたびに届く remoteStatus イベント）。ここは届いた状態と操作中・失敗の一行・
// 端末を追加している間の入場券（QR とコード）を持ち、画面は subscribe / getSnapshot で読む。
// 登録した端末の一覧の出どころは、この PC のローカルの remote/devices.json（Plus へは問い合わせない）。承認・取り消しの権限はサーバーが決める
// （host_only・HUMAN_ONLY。端末の画面ではホストの画面だけの操作を出さない）。
import { t } from './i18n.mjs';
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
    /** ジャンプリスト・Dock・--remote-hosts から「ほかの PC へ」を開かれた回数（画面がその区画まで寄せる） */
    otherFocus: 0,
    /** この PC を使うワークスペース（ホスト id ごと）。{ rows: { id, name, kind, enabled, reason }[], busy, error } */
    pcWorkspaces: /** @type {Record<string, { account?: string | null, rows: any[], busy?: boolean, error?: boolean }>} */ ({}),
  }));
  const set = store.setState;
  let remoteVersion = 0, plusVersion = 0, disposed = false;
  // Plus のブラウザーの画面（PC の一覧だけ）の旧い面
  let legacy, legacyLoading;
  // ほかの PC へ（手元のアプリのペアリング済みホストの一覧。web/remote-hosts.mjs）
  const hostsBridge = typeof window !== 'undefined' && !window.plyRemote ? window.plyDesktop?.hosts : null;
  let otherLoading;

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

  /** この PC を使うワークスペースの一覧を読む／1 つ切り替える。アカウントが変わったあとに届いた答えは捨てる */
  const pcAccount = () => { const s = store.getState().plusStatus; return s?.signedIn ? s.uid ?? s.account?.email ?? null : null; };
  async function pcUpdate(hostId, change) {
    const account = pcAccount();
    if (!hostId || !account) return;
    const patch = next => set(({ pcWorkspaces }) => {
      const before = pcWorkspaces[hostId]?.account === account ? pcWorkspaces[hostId] : { rows: [] };
      return { pcWorkspaces: { ...pcWorkspaces, [hostId]: { ...before, account, error: false, ...next } } };
    });
    patch({ busy: true });
    try {
      const { workspaces } = await request('remotePcWorkspaces', { hostId, ...change });
      if (!disposed && pcAccount() === account) patch({ busy: false, rows: workspaces });
    } catch {
      if (!disposed && pcAccount() === account) patch({ busy: false, error: true });
    }
  }

  // ---- ほかの PC へ（デスクトップの手元のアプリのペアリング済みホスト。一覧の描画は web/remote-hosts.mjs）
  /** 一覧の描き直しの宛先（区画が付いている間だけ） */
  let repaintOther = () => {};
  /** 「この PC を使うワークスペース」を開いているホスト（一覧の中の行。画面の側の行は React が持つ） */
  const openRows = new Set();
  function otherPcs() {
    otherLoading ??= Promise.all([import('./remote-hosts.mjs'), import('./remote-parts.mjs')]).then(([hostsModule, parts]) => {
      if (disposed) return null;
      const hosts = hostsModule.setupRemoteHosts({
        onChange: () => repaintOther(), request, page: name => open(name),
        pcWorkspaces: { row: (row, hostId, name) => workspaceRow(parts, row, hostId, name) },
      });
      return { hosts, parts };
    }, error => { otherLoading = undefined; throw error; });
    return otherLoading;
  }
  /** 一覧の Plus の PC の行。歯車で「この PC を使うワークスペース」を開く */
  function workspaceRow(parts, row, hostId, name) {
    const account = pcAccount();
    if (!hostId || !account) return row;
    // i18n-dynamic: settings.remote.workspaces.
    const label = key => t(`settings.remote.workspaces.${key}`);
    const entry = store.getState().pcWorkspaces[hostId];
    const state = entry?.account === account ? entry : { rows: [], busy: false, error: false };
    const opened = openRows.has(hostId);
    const box = document.createElement('div');
    const header = document.createElement('div');
    header.className = 'hs-other-ws-head';
    const gear = parts.button('', () => {
      if (opened) openRows.delete(hostId); else { openRows.add(hostId); void pcUpdate(hostId); }
      repaintOther(true);
    }, 'btn hs-other-ws-gear');
    gear.append(parts.rmIcon('gear'));
    gear.dataset.fk = `pc-workspace-${hostId}`;
    gear.title = label('title');
    gear.setAttribute('aria-label', t('settings.remote.workspaces.button', { name }));
    gear.setAttribute('aria-expanded', String(opened));
    header.append(row, gear);
    box.append(header);
    if (!opened) return box;
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'hs-other-ws';
    fieldset.setAttribute('aria-busy', String(Boolean(state.busy)));
    const legend = document.createElement('legend');
    legend.textContent = label('title');
    fieldset.append(legend);
    for (const workspace of state.rows) {
      const choice = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = workspace.enabled;
      check.disabled = Boolean(state.busy) || workspace.reason !== null;
      check.dataset.fk = `pc-workspace-${hostId}-${workspace.id}`;
      check.onchange = () => {
        const enabled = check.checked;
        check.checked = workspace.enabled;
        void pcUpdate(hostId, { tenantId: workspace.id, enabled });
      };
      const text = document.createElement('span');
      text.textContent = workspace.kind === 'personal' ? label('personal') : workspace.name;
      choice.append(check, text);
      if (workspace.reason === 'pc_not_allowed') {
        const why = document.createElement('small');
        why.textContent = label('pcNotAllowed');
        choice.append(why);
      }
      fieldset.append(choice);
    }
    for (const [show, key, role] of [[state.busy && !state.rows.length, 'loading', 'status'], [state.error, 'failed', 'alert']]) {
      if (!show) continue;
      const line = document.createElement('p');
      line.setAttribute('role', role);
      line.textContent = label(key);
      fieldset.append(line);
    }
    box.append(fieldset);
    return box;
  }

  // デスクトップのジャンプリスト・Dock・--remote-hosts の「ほかの PC へ」は、設定のこの画面（ほかの PC への区画）を開く
  const stopOpen = hostsBridge?.onOpen?.(() => {
    open('remote');
    set(({ otherFocus }) => ({ otherFocus: otherFocus + 1 }));
  });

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
    /** ほかの PC へ（デスクトップの手元のアプリだけ。リモートの窓・モバイルの殻・ブラウザーには無い） */
    hasOtherPcs: Boolean(hostsBridge) && !options.plusHosts,
    /** ほかの PC への一覧を、設定の本体の枠へ付ける。付けている間だけ 30 秒ごとに読み直す */
    attachOtherPcs(/** @type {HTMLElement} */ panel) {
      let active = true, unsubscribe, hostsApi;
      void otherPcs().then(loaded => {
        if (!active || !loaded) return;
        const { hosts, parts } = loaded;
        hostsApi = hosts;
        const paint = () => {
          const { pcWorkspaces, plusStatus } = store.getState();
          parts.paintInto(panel, JSON.stringify([hosts.sig(), pcWorkspaces, [...openRows], pcAccount(), Boolean(plusStatus)]), () => hosts.build());
        };
        repaintOther = paint;
        unsubscribe = store.subscribe(paint);
        paint();
        void hosts.refresh();
        hosts.startPolling();
      }).catch(console.warn);
      return () => {
        active = false;
        unsubscribe?.();
        hostsApi?.stopPolling();
        repaintOther = () => {};
      };
    },
    /** 「ほかの PC を足す」の手順の窓を開く */
    async openAddOtherPc() { (await otherPcs())?.hosts.openAdd(); },
    /** この PC を使うワークスペースを読む／1 つ切り替える（ワークスペースの見せ先のホストごと） */
    loadPcWorkspaces: hostId => pcUpdate(hostId),
    setPcWorkspace: (hostId, tenantId, enabled) => pcUpdate(hostId, { tenantId, enabled }),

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
      void otherLoading?.then(loaded => loaded?.hosts.dispose(), () => {});
    },
  };
}

/** @typedef {ReturnType<typeof createRemoteSettings>} RemoteSettingsSourceType */
