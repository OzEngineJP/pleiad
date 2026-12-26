import { t } from './i18n.mjs';
import { billingText } from './plus-billing.mjs';
import { openExternalLink } from './link-open.mjs';
import { desktopAvatarActions } from './plus-avatar.mjs';
import { desktopProfileActions } from './plus-profile.mjs';

/** Plus account and sync state shared by the settings page and app-level approval. */
export function createPlusSettings({ request, getPrefs = () => ({}),
  confirmLogout = () => undefined,
  refreshBilling = reconcile => request('plusBillingRefresh', { reconcile }),
}) {
  const listeners = new Set();
  let snapshot, focusRequest;
  let status = null;
  /** 「つなぎ直す」の確かめ中か・操作中か・画面に出す失敗 */
  let confirming = false, busy = false, message = '';
  /** ログアウトの返事が戻るまでの約束 */
  let loggingOut = null;
  /** ログインで委譲と通話に plus が自動で選ばれた案内を出す（閉じたら prefs.plus.autoNoticeSeen に書いて二度と出さない） */
  let autoNotice = false;
  /** 同期の状態（plus.syncStatus 操作と plusSyncStatus 出来事）・同期の操作の失敗 */
  let syncStatus = null, syncBusy = false, syncMessage = '';
  /** プランの「再試行」で読み直している間 */
  let retrying = false;
  /** 始め直しを止める操作の結果の一言（plus-sync.mjs の recoveryNote） */
  let recoveryNote = '';

  function syncView() {
    return {
      enabled: status?.account?.sync?.enabled !== false, sync: syncStatus,
      message: syncMessage, busy: syncBusy,
      onToggle: syncToggle, onNow: () => syncSend('plus.syncNow'),
      recoveryNote, onRecoveryStop: stopSyncRecovery, onAcceptRestart: acceptSyncRestart, onLogin: () => send('plusLogin'),
    };
  }

  function paint() {
    snapshot = { status, confirming, busy, message, autoNotice, retrying, sync: syncView(), focusRequest };
    for (const listener of listeners) listener();
  }

  function focus(keys, whenOutside = false) {
    focusRequest = { keys, whenOutside };
    paint();
  }

  function dismissAutoNotice() {
    autoNotice = false;
    request('setPref', { key: 'plus', value: { ...(getPrefs().plus ?? {}), autoNoticeSeen: true } }).catch(() => {});
    paint();
  }

  async function decideApproval(a, yes) {
    const out = await request('invoke', yes
      ? { op: 'plus.syncApprove', args: { hostId: a.hostId, code: a.code } }
      : { op: 'plus.syncDeny', args: { hostId: a.hostId } });
    if (out?.status && typeof out.status === 'object') syncStatus = out.status;
    if (yes && out?.shared === false && out.reason !== 'changed') {
      syncMessage = out.reason === 'no_key' ? t('settings.plus.syncApprove.noKey') : t('settings.plus.syncApprove.gone');
    }
    return out;
  }

  function askRebind() {
    confirming = true;
    paint();
    focus(['rebindNo']);
  }
  function cancelRebind() { confirming = false; paint(); }

  /** ほかの PC の始め直しを、この PC の K の署名で止める（scene 05）。結果を一言にして出す */
  async function stopSyncRecovery() {
    if (syncBusy) return;
    syncBusy = true; syncMessage = ''; recoveryNote = '';
    paint();
    try {
      const out = await request('invoke', { op: 'plus.syncRecoveryStop', args: {} });
      if (out?.status && typeof out.status === 'object') syncStatus = out.status;
      recoveryNote = out?.stopped ? 'stopped' : out?.reason === 'gone' ? 'gone' : 'stopFailed';
    } catch (e) { syncMessage = e.message; }
    finally { syncBusy = false; paint(); }
  }

  /** ほかの PC で始め直された同期に加わる（「{name} と同期する」）。この後、ほかの PC の許可の窓を通して届く */
  async function acceptSyncRestart(keyId) {
    if (syncBusy || !keyId) return;
    syncBusy = true; syncMessage = '';
    paint();
    try {
      const out = await request('invoke', { op: 'plus.syncAcceptRestart', args: { keyId } });
      if (out?.status && typeof out.status === 'object') syncStatus = out.status;
      if (out?.changed) syncMessage = t('settings.plus.syncRestartChanged');
    } catch (e) { syncMessage = e.message; }
    finally { syncBusy = false; paint(); }
  }

  /** 利用者が外した PC を登録し直す。状態は届く plusStatus で描き直す */
  async function hostReregister() {
    if (busy) return;
    busy = true; message = '';
    paint();
    try { await request('invoke', { op: 'plus.hostReregister', args: {} }); }
    catch (e) { message = e.message; }
    finally { busy = false; paint(); }
  }

  /** 同期の操作（plus.sync* 操作）。状態は届く plusSyncStatus で描き直す */
  async function syncSend(op) {
    if (syncBusy) return;
    syncBusy = true; syncMessage = '';
    paint();
    try { await request('invoke', { op, args: {} }); }
    catch (e) { syncMessage = e.message; }
    finally { syncBusy = false; paint(); }
  }

  /** スイッチの入り切り（アカウントの sync.enabled）。失敗したら戻して「変えられませんでした」 */
  async function syncToggle(next) {
    if (syncBusy || !status?.account) return;
    syncBusy = true; syncMessage = '';
    const before = status.account.sync ?? null;
    status = { ...status, account: { ...status.account, sync: { ...before, enabled: next } } };
    paint();
    try {
      const out = await request('invoke', { op: 'plus.syncSetEnabled', args: { enabled: next } });
      if (out && typeof out === 'object') status = { ...status, account: { ...status.account, ...out } };
    } catch (e) {
      status = { ...status, account: { ...status.account, sync: before } };
      syncMessage = t('settings.plus.syncChangeFailed');
    } finally { syncBusy = false; paint(); }
  }

  async function send(command) {
    // ログインの入口は、ログアウトの返事より先に届く状態の知らせで出る。そこで押した［ログイン］は捨てず、返事の後に始める
    if (command === 'plusLogin' && loggingOut) await loggingOut;
    if (busy) return;
    if (command === 'plusLogout') {
      const confirmation = confirmLogout();
      if (confirmation && !(await confirmation)) return;
    }
    busy = true; message = '';
    let settled;
    if (command === 'plusLogout') loggingOut = new Promise(resolve => { settled = resolve; });
    if (command === 'plusHostRebind') confirming = false;
    paint();
    try {
      const next = await request(command);
      if (next && typeof next === 'object' && 'signedIn' in next) status = next;
      return next;
    } catch (e) {
      // plusHostRebind は B4 が作る。B4 が入る前の「知らないコマンド」は何も出さない
      if (command !== 'plusHostRebind') message = e.message;
    } finally { busy = false; loggingOut = null; settled?.(); paint(); }
  }

  /** プランの「再試行」: アカウントを読み直す（まだ読めていないときは 30 秒の間引きを越えて読み、読み終えるまで待つ） */
  async function retryPlan() {
    if (retrying) return;
    retrying = true; paint();
    try { status = await request('plusStatus', { refresh: true }); }
    catch (e) { message = e.message; }
    finally {
      retrying = false; paint();
      focus(['planRetry'], true);
    }
  }

  let billingBrowserOpen = false;
  function openBilling(url) {
    billingBrowserOpen = openExternalLink(url);
  }

  async function billingRefresh(reconcile) {
    if (busy) return;
    busy = true;
    message = '';
    const previous = status;
    try {
      const next = await refreshBilling(reconcile);
      if (status === previous) status = next;
    } catch {
      message = billingText('failed');
    } finally {
      busy = false;
      paint();
    }
  }

  globalThis.window?.addEventListener?.('focus', () => {
    if (!billingBrowserOpen || busy) return;
    billingBrowserOpen = false;
    void billingRefresh(false);
  });

  async function refresh() {
    try { status = await request('plusStatus', { refresh: true }); }
    catch (e) { message = e.message; }
    request('invoke', { op: 'plus.syncStatus', args: {} }).then(s => { syncStatus = s; paint(); }).catch(() => {});
    paint();
  }
  function event(ev) {
    if (ev?.type === 'apiKeysChanged') {
      // ログインで委譲に plus が自動で選ばれた（core/api-keys.mjs の onChange の autoPlus）
      if (ev.autoPlus === true && !getPrefs().plus?.autoNoticeSeen) { autoNotice = true; paint(); }
      return;
    }
    if (ev?.type === 'plusSyncStatus') {
      syncStatus = ev.status ?? syncStatus;
      paint();
      return;
    }
    if (ev?.type !== 'plusStatus') return;
    status = ev.status ?? status;
    paint();
  }

  function reconnected({ refreshSync = false } = {}) {
    const previous = status;
    const pending = request('plusStatus').then(next => {
      if (status === previous) { status = next; paint(); }
      return status;
    }).catch(() => null);
    if (refreshSync) request('invoke', { op: 'plus.syncStatus', args: {} }).then(s => { syncStatus = s; paint(); }).catch(() => {});
    return pending;
  }

  // プロフィール画像の操作（アカウントのメニュー・設定のアカウントの行）。変えた版は plusStatus の出来事でも届くが、待たずに今の状態へ書く
  const avatar = desktopAvatarActions(request, avatarVersion => {
    if (!status?.account || !Object.hasOwn(status.account, 'avatarVersion')) return;
    status = { ...status, account: { ...status.account, avatarVersion } };
    paint();
  });
  // 表示名の操作（設定のアカウントの行）。変えた名前は plusStatus の出来事でも届くが、待たずに今の状態へ書く
  const profile = desktopProfileActions(request, displayName => {
    if (!status?.account) return;
    const { displayName: _before, ...account } = status.account;
    status = { ...status, account: { ...account, ...(displayName && { displayName }) } };
    paint();
  });

  paint();
  return {
    getSnapshot: () => snapshot,
    avatar,
    profile,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh, event, reconnected, send, askRebind, cancelRebind, retryPlan, hostReregister, dismissAutoNotice,
    decideApproval, publishApproval: paint,
    openBilling, billingRefresh,
    get status() { return status; },
    openMain() { recoveryNote = ''; paint(); },
  };
}
