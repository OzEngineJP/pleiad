import { t } from '../i18n.mjs';
import { retryBeforeRead } from '../host-router.mjs';
import { desktopBridge } from '../shell-bridge.mjs';

/** PC の許可が足りない口の段（need: まだ頼んでいない / waiting: PC の返事待ち / declined: 断られた・時間切れ）。
 *  ここから頼める状態でなければ null（呼び出し元の失敗の表示のまま） */
function approvalStep(connection) {
  if (connection?.kind === 'desktop') {
    return connection.state === 'no-access' && connection.reason === 'reapprove' && desktopBridge(globalThis)?.hosts?.admit
      ? { step: 'need' } : null;
  }
  if (connection?.state === 'approval-required') {
    const code = connection.approvalCode;
    return code === null || code === undefined ? { step: 'need' } : { step: 'waiting', code };
  }
  // PC で断られた・時間切れになったブラウザーの口は、approval-required ではなく error で止まる
  return connection?.state === 'error' && ['rejected', 'expired'].includes(connection.wakeReason)
    ? { step: 'declined', expired: connection.wakeReason === 'expired' } : null;
}

/** 自動復帰とボタンの両方から読み直さない。待っている間に別の画面へ移ったら破棄する。
 *  PC の許可が足りないときは、同じ位置に許可の案内を出す。頼むのはボタンを押したときだけ。
 *  onlyApproval は、読めてはいるが出すものが無い面で、許可の案内だけを出す。 */
export function failedLoad({ host, state, error, pane, loading, message, read, onlyApproval = false }) {
  const seq = state.seq;
  let waiting = false, gated = false, askAgain = false, done = false, stopWatching = null;
  let device = null; // PC 版で頼んでいる段。main の admit は接続の状態を変えないので、ここで持つ
  const current = () => !done && state.seq === seq;
  const connection = error?.hostId ? host.hostConnections?.hostConnection(error.hostId) : null;
  const step = () => {
    const found = approvalStep(connection);
    return found && connection.kind === 'desktop' && device ? device : found;
  };
  const retry = async () => {
    if (waiting || !current()) return;
    waiting = true;
    const reconnecting = error?.hostId && retryBeforeRead(host.hostConnections?.hostConnection(error.hostId));
    if (reconnecting) { pane.show(loading); await reconnecting; }
    if (current()) read();
  };
  async function askDevice() {
    const hosts = desktopBridge(globalThis).hosts;
    const asking = device = { step: 'waiting', code: '' };
    paint();
    const stopCode = hosts.onCode?.((code) => { asking.code = code; if (device === asking) paint(); });
    let result;
    try { result = await hosts.admit(error.hostId); }
    catch (failure) { result = { ok: false, message: failure?.message ?? String(failure) }; }
    stopCode?.();
    if (result?.ok) { device = null; await connection.retry(); return; }
    device = result?.code === 'aborted' ? null
      : { step: 'declined', expired: result?.code === 'expired', text: ['denied', 'expired'].includes(result?.code) ? null : result?.message };
    paint();
  }
  const ask = () => {
    const found = current() && step();
    if (!found || found.step === 'waiting') return;
    if (connection.kind === 'desktop') { void askDevice(); return; }
    // 断られて止まった口は approve を受けないので、つなぎ直して approval-required に戻ってから頼む
    if (found.step === 'declined') { askAgain = true; connection.retry(); } else connection.approve();
  };
  const approvalView = ({ step: at, code, expired, text }) => {
    const name = host.hostName?.(error.hostId) || error.hostId;
    if (at === 'waiting') {
      return { message: code ? t('composer.place.pending.approval', { host: name, code }) : t('composer.place.pending.approvalNoCode', { host: name }) };
    }
    const desktop = connection.kind === 'desktop';
    return {
      // PC は断った相手の申し込みを 1 時間、窓を出さずに断る（core/remote/connector.mjs）ので、文で伝える
      message: at === 'declined' ? text || (expired ? t('channels:feed.approvalExpired', { host: name }) : t('channels:feed.approvalDeclined', { host: name }))
        : desktop ? t('settingsHost.denied', { name }) : t('app.hostNotice.approve.title', { host: name }),
      retryLabel: desktop ? t('settingsHost.approve') : t('app.hostNotice.approve.action'),
      retry: ask,
    };
  };
  const paint = () => {
    if (waiting || !current()) return;
    const found = step();
    if (!found && onlyApproval) return;
    gated ||= Boolean(found);
    pane.show({ error: found ? approvalView(found) : { message: message(), retryLabel: t('channels:feed.retry'), retry } });
  };
  const finish = () => { done = true; stopWatching?.(); read(); };
  // PC 版は停止の返事より後に一覧が届くと、接続状態は変わらず読み取りだけが可能になる。
  // 断られてからここに届く間に一覧が来た場合も拾う。操作自体の失敗（code 付き）は再送しない。
  const readable = () => {
    if (connection?.kind !== 'desktop' || host.channelVisible?.() === false) return false;
    if (error.workspacePending) return Boolean(host.workspace?.()?.id);
    if (error.connecting) return connection.state === 'ready' || connection.canReadStopped;
    if (error.state !== 'cloud-stopped' || error.code) return false;
    return connection.canReadStopped || (host.workspace?.()?.id && host.blockedHost?.(error.hostId));
  };
  if (readable()) { finish(); return null; }
  paint();
  stopWatching = connection?.onState?.(() => {
    if (waiting || !current()) { stopWatching(); return; }
    if (readable()) { finish(); return; }
    const found = step();
    if (found) {
      if (askAgain && found.step === 'need') { askAgain = false; connection.approve(); } else paint();
    } else if (gated) {
      // 許可の案内を出した後で状態が変わった。つなぎ直しの途中は待ち、ほかは読み直してその結果を出す
      if (connection.state === 'connecting') pane.show(loading); else finish();
    }
  });
  const ready = () => { if (!waiting && current()) finish(); };
  return { paint, approving: () => Boolean(step()), ready, hostsChanged() { if (readable()) ready(); } };
}
