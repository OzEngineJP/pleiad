// 設定 › ホストと端末 › この PC への接続の状態（画面は web/ui/frame/settings/RemoteSettings.tsx、承認のダイアログは RemoteApproval.tsx）。
//
// 状態はサーバーが持つ（remoteStatus コマンドと、変わるたびに届く remoteStatus イベント）。ここは届いた状態と操作中・失敗の一行・
// 端末を追加している間の入場券（QR とコード）を持ち、画面は subscribe / getSnapshot で読む。
// 登録した端末の一覧の出どころは、この PC のローカルの remote/devices.json（Plus へは問い合わせない）。承認・取り消しの権限はサーバーが決める
// （host_only・HUMAN_ONLY。端末の画面ではホストの画面だけの操作を出さない）。
import { desktopBridge, remoteBridge } from './shell-bridge.mjs';
import { t } from './i18n.mjs';
import { createSettingsOperations } from './settings-operations.mjs';
import { isPersonalKind } from './workspace-key.mjs';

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
 *   openWorkspaceHosts?: () => void }} RemoteSettingsOptions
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
    /** この PC を使うワークスペース（ホスト id ごと）。{ rows: { id, name, kind, enabled, reason }[], busy, error } */
    pcWorkspaces: /** @type {Record<string, { account?: string | null, rows: any[], busy?: boolean, error?: boolean }>} */ ({}),
    /** 組織への共有を ON にする前の確認ダイアログ（B1(a): 組織の仕事専用の PC のみ共有を確かめる） */
    pendingShare: /** @type {{ hostId: string, workspace: { id: string, name: string, kind: string } } | null} */ (null),
    /** WSL の区画の状態（desktop/preload.cjs の wsl の口。Windows の配布版の本体の窓だけ）。止める・写したファイルを消すだけ（使うのは作業場所のホストから） */
    wsl: /** @type {{ phase: 'loading' | 'ready' | 'unavailable' | 'error', distros: { hostId: string, name: string, state: string, awake?: boolean | null, nodeOk?: boolean | null, installed?: boolean | null }[], busy: string, message: string, listError: string }} */
      ({ phase: 'loading', distros: [], busy: '', message: '', listError: '' }),
  }));
  const set = store.setState;
  let remoteVersion = 0, plusVersion = 0, disposed = false;
  // ほかの PC へ（手元のアプリのペアリング済みホストの一覧。web/remote-hosts.mjs）
  const hostsBridge = typeof window !== 'undefined' && !remoteBridge(window) ? desktopBridge(window)?.hosts : null;
  let otherLoading;
  // WSL（Windows のデスクトップ版の本体の窓だけ。desktop/wsl-connections.cjs）
  const wslBridge = typeof window !== 'undefined' && !remoteBridge(window) ? desktopBridge(window)?.wsl : null;
  function wslMessageOf(reply) {
    const code = reply?.code ?? 'error';
    if (code === 'wsl-unavailable') return t('settings.remote.wsl.unavailable');
    return t('settings.remote.wsl.failed', { message: String(reply?.message ?? '') });
  }
  /** WSL のディストロの一覧を読み直す。WSL が使えなければ区画を出さない形にする */
  async function refreshWsl() {
    if (disposed || !wslBridge) return;
    let reply;
    try { reply = await wslBridge.list(); }
    catch (error) { reply = { ok: false, message: String(error?.message ?? error) }; }
    if (disposed) return;
    // 一覧の読み直しは一覧の状態だけを変える。操作の途中（busy）と、操作の失敗の案内（message）はそのまま残す
    if (reply?.ok === true) set(({ wsl }) => ({ wsl: { ...wsl, phase: 'ready', distros: Array.isArray(reply.hosts) ? reply.hosts : [], listError: '' } }));
    else if (reply?.code === 'wsl-unavailable') set(({ wsl }) => ({ wsl: { ...wsl, phase: 'unavailable', distros: [], listError: '' } }));
    else set(({ wsl }) => ({ wsl: { ...wsl, phase: 'error', listError: wslMessageOf(reply) } }));
  }
  /** WSL のディストロを止める（stop）・写したファイルを消す（remove。WSL の中のデータは消さない）。1 つずつ */
  async function manageWsl(action, distro) {
    if (disposed || !wslBridge || store.getState().wsl.busy) return;
    set(({ wsl }) => ({ wsl: { ...wsl, busy: String(distro ?? ''), message: '' } }));
    let reply;
    try { reply = await wslBridge[action](String(distro ?? '')); }
    catch (error) { reply = { ok: false, message: String(error?.message ?? error) }; }
    if (disposed) return;
    set(({ wsl }) => ({ wsl: { ...wsl, busy: '', message: reply?.ok === true ? '' : wslMessageOf(reply) } }));
    void refreshWsl();
  }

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
      const { workspaces } = await request('remotePcWorkspaces', { pcHostId: hostId, ...change });
      if (!disposed && pcAccount() === account) patch({ busy: false, rows: workspaces });
    } catch {
      if (!disposed && pcAccount() === account) patch({ busy: false, error: true });
    }
  }

  /** ワークスペースの共有を切り替える。組織への共有を ON にするときは確認ダイアログを挟む（B1(a)） */
  function requestPcWorkspace(hostId, workspace, enabled) {
    if (!hostId || !workspace?.id) return;
    if (enabled && !isPersonalKind(workspace.kind)) {
      set({ pendingShare: { hostId, workspace } });
      return;
    }
    return pcUpdate(hostId, { tenantId: workspace.id, enabled });
  }
  function confirmPcWorkspaceShare() {
    const pending = store.getState().pendingShare;
    if (!pending) return;
    set({ pendingShare: null });
    return pcUpdate(pending.hostId, { tenantId: pending.workspace.id, enabled: true });
  }
  function cancelPcWorkspaceShare() {
    if (store.getState().pendingShare) set({ pendingShare: null });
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
    const entry = store.getState().pcWorkspaces[hostId];
    const state = entry?.account === account ? entry : { rows: [], busy: false, error: false };
    return parts.workspaceBox({
      row, opened: openRows.has(hostId), busy: Boolean(state.busy), failed: Boolean(state.error), rows: state.rows,
      labels: {
        gearKey: `pc-workspace-${hostId}`,
        title: t('settings.remote.workspaces.title'),
        button: t('settings.remote.workspaces.button', { name }),
        personal: t('settings.remote.workspaces.personal'),
        pcNotAllowed: t('settings.remote.workspaces.pcNotAllowed'),
        loading: t('settings.remote.workspaces.loading'),
        failed: t('settings.remote.workspaces.failed'),
      },
      onGear: () => {
        if (openRows.has(hostId)) openRows.delete(hostId); else { openRows.add(hostId); void pcUpdate(hostId); }
        repaintOther(true);
      },
      onToggle: (workspace, enabled) => void requestPcWorkspace(hostId, workspace, enabled),
    });
  }

  return {
    subscribe: store.subscribe,
    getSnapshot: store.getState,
    event,
    refresh,
    get status() { return store.getState().status; },
    setReviewMode(on) { set({ reviewMode: on === true }); },
    setHostScreen(on) { set({ hostScreen: on === true }); },
    openWorkspaceHosts,
    /** 設定のページを開く（Pleiad Plus の設定など） */
    openPage: open,
    /** ほかの PC へ（デスクトップの手元のアプリだけ。リモートの窓・モバイルの殻・ブラウザーには無い） */
    hasOtherPcs: Boolean(hostsBridge),
    /** WSL（Windows のデスクトップ版の本体の窓だけ） */
    hasWsl: Boolean(wslBridge),
    /** WSL のディストロの一覧を読み直す（区画の表示のたびに呼ぶ） */
    refreshWsl,
    /** WSL のディストロの中の Pleiad を止める */
    stopWsl: distro => manageWsl('stop', distro),
    /** WSL のディストロへ写した Pleiad のファイルを消す */
    removeWsl: distro => manageWsl('remove', distro),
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
    requestPcWorkspace,
    confirmPcWorkspaceShare,
    cancelPcWorkspaceShare,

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
      void otherLoading?.then(loaded => loaded?.hosts.dispose(), () => {});
    },
  };
}

/** @typedef {ReturnType<typeof createRemoteSettings>} RemoteSettingsSourceType */
