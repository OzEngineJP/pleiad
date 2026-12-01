import { createSettingsOperations } from './settings-operations.mjs';

/**
 * @param {Omit<Parameters<typeof import('./remote.mjs').createRemoteSettings>[0], 'watchHostOpen'> & {
 *   plusHosts?: Parameters<typeof import('./remote-plus-hosts.mjs').createRemotePlusHosts>[0] | null }} options
 *   plusHosts: Plus のブラウザー（デスクトップの設定ではなく、PC の一覧だけを出す。web/remote-plus-hosts.mjs）
 */
export function createRemoteSettings(options) {
  const operations = createSettingsOperations(options.request);
  let controller, loading, disposed = false;
  let status, plusStatus, hostScreen = false, reviewMode = false, jump = false;
  let remoteVersion = 0, plusVersion = 0;

  const importPage = () => options.plusHosts
    ? import('./remote-plus-hosts.mjs').then(module => module.createRemotePlusHosts(options.plusHosts))
    : import('./remote.mjs').then(module => module.createRemoteSettings({ ...options, watchHostOpen: false }));

  function load() {
    if (disposed) return Promise.resolve(null);
    loading ??= importPage().then(page => {
      if (disposed) return null;
      controller = page;
      controller.setReviewMode(reviewMode);
      controller.setHostScreen(hostScreen);
      if (plusStatus) controller.event({ type: 'plusStatus', status: plusStatus });
      if (status) controller.event({ type: 'remoteStatus', status });
      if (jump) controller.openOther();
      return controller;
    }, error => {
      loading = undefined;
      throw error;
    });
    return loading;
  }

  function showPendingApproval() {
    if (hostScreen && !controller && status?.pairing?.requests?.length) void load().catch(console.warn);
  }

  function event(ev) {
    if (disposed) return;
    if (ev.type === 'plusStatus') {
      plusVersion++;
      plusStatus = ev.status ?? plusStatus;
    } else if (ev.type === 'remoteStatus') {
      remoteVersion++;
      status = ev.status ?? status;
    } else if (ev.type === 'remotePairing' && ev.request && !controller) {
      remoteVersion++;
      const requests = (status?.pairing?.requests ?? []).filter(request => request.id !== ev.request.id);
      if (ev.phase === 'request') requests.push(ev.request);
      status = { ...status, pairing: { ...status?.pairing, requests } };
    }
    if (controller) controller.event(ev);
    else showPendingApproval();
  }

  async function refresh() {
    if (disposed) return;
    if (controller) return controller.refresh();
    if (options.plusHosts) return; // ブラウザーのホスト（クラウド）には、デスクトップの状態を尋ねる相手が無い（Session not found. になる）
    const remoteAt = ++remoteVersion;
    const plusAt = ++plusVersion;
    const [remoteResult, plusResult] = await Promise.allSettled([operations.remoteStatus(), operations.plusStatus(true)]);
    if (disposed) return;
    if (remoteAt === remoteVersion && remoteResult.status === 'fulfilled') event({ type: 'remoteStatus', status: remoteResult.value });
    if (plusAt === plusVersion && plusResult.status === 'fulfilled') event({ type: 'plusStatus', status: plusResult.value });
  }

  const bridge = typeof window !== 'undefined' && !window.plyRemote ? window.plyDesktop?.hosts : null;
  const stopOpen = bridge?.onOpen?.(() => {
    if (controller) controller.openOther();
    else { jump = true; void load().catch(console.warn); }
  });

  return {
    event,
    refresh,
    prepare: load,
    get status() { return controller?.status ?? status; },
    setReviewMode(on) { reviewMode = on === true; controller?.setReviewMode(reviewMode); },
    setHostScreen(on) { hostScreen = on === true; controller?.setHostScreen(hostScreen); showPendingApproval(); },
    /** @param {HTMLElement} panel */
    attach(panel) {
      let active = true, detach;
      void load().then(page => {
        if (!active || !page) return;
        detach = page.attach(panel);
        void page.refresh();
      }).catch(console.warn);
      return () => { active = false; detach?.(); };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopOpen?.();
      controller?.dispose();
    },
  };
}
