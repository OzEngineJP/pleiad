import { t } from './i18n.mjs';
import { billingText } from './plus-billing.mjs';
import { desktopHost, openExternalLink } from './link-open.mjs';

/** Plus account, sync and inbox state shared by the settings page and app-level approval. */
export function createPlusSettings({ request, getPrefs = () => ({}),
  refreshBilling = reconcile => request('plusBillingRefresh', { reconcile }),
}) {
  const listeners = new Set();
  let snapshot, focusRequest;
  let status = null;
  /** 「つなぎ直す」の確かめ中か・操作中か・画面に出す失敗 */
  let confirming = false, busy = false, message = '';
  /** ログインで委譲と通話に plus が自動で選ばれた案内を出す（閉じたら prefs.plus.autoNoticeSeen に書いて二度と出さない） */
  let autoNotice = false;
  /** 同期の状態（plus.syncStatus 操作と plusSyncStatus 出来事）・「同期をリセット」の確かめ（容量の上限のとき）・同期の操作の失敗 */
  let syncStatus = null, syncConfirming = false, syncBusy = false, syncMessage = '';
  /** プランの「再試行」で読み直している間 */
  let retrying = false;
  /**
   * 届いた変更の面（null は Pleiad Plus のページ）: { items, open, details: id → 中身, results: id → 押した結果, busy, loading, message }。
   * 押し終えた行は一覧から外さずに残す（「取り込みました」）
   */
  let inbox = null;
  /** 前に受けた受け入れ待ちの件数と時刻（変わったときだけ一覧を読み直す） */
  let inboxSeen = { at: null, count: 0 };
  /** 始め直しを止める操作の結果の一言（plus-sync.mjs の recoveryNote） */
  let recoveryNote = '';

  function syncView() {
    return {
      enabled: status?.account?.sync?.enabled !== false, sync: syncStatus,
      confirming: syncConfirming, message: syncMessage, busy: syncBusy,
      onToggle: syncToggle, onNow: () => syncSend('plus.syncNow'),
      onAskReset: askSyncReset, onCancelReset: cancelSyncReset, onReset: syncReset,
      onOpenConflicts: () => syncSend('plus.syncOpenConflicts'),
      onOpenInbox: openInbox,
      recoveryNote, onRecoveryStop: stopSyncRecovery, onAcceptRestart: acceptSyncRestart, onLogin: () => send('plusLogin'),
    };
  }

  function inboxView() {
    return { ...inbox, onBack: closeInbox, onToggle: toggleInboxItem, onTake: id => inboxAct(id, 'take'), onDrop: id => inboxAct(id, 'drop'),
      onAskTake: askInboxTake, onCancelTake: cancelInboxTake };
  }

  /** 届いた変更の面を開き、一覧を読んで最初の 1 件を開く */
  function openInbox() {
    if (!inbox) inbox = { items: [], open: null, details: {}, results: {}, renewed: {}, confirming: null, busy: false, loading: true, message: '' };
    paint();
    loadInbox({ openFirst: true });
  }
  function closeInbox() {
    inbox = null;
    paint();
    focus(['syncInbox', 'syncToggle']);
  }

  /** 次に開く 1 件（押し終えていないもの。after の後ろを先に、無ければ前から） */
  function nextOpen(after = null) {
    const rest = inbox.items.filter(i => !inbox.results[i.id]?.done);
    const at = after ? inbox.items.findIndex(i => i.id === after) : -1;
    return (rest.find(i => inbox.items.indexOf(i) > at) ?? rest[0])?.id ?? null;
  }

  /**
   * 一覧を読み直す。新しく届いたものは上に足し、押し終えたものは残す。同じ id で届き直した（届いた時刻が変わった）ものは
   * 中身を読み直し、押した結果を消す（捨てた後に新しい版が届いた）。開いていたものなら「新しい版が届きました」を出す
   */
  async function loadInbox({ openFirst = false } = {}) {
    let list;
    try { list = (await request('invoke', { op: 'plus.syncInbox', args: {} }))?.items ?? []; }
    catch (e) { if (inbox) { inbox.loading = false; inbox.message = e.message; paint(); } return; }
    if (!inbox) return;
    const server = new Map(list.map(i => [i.id, i]));
    const known = new Map(inbox.items.map(i => [i.id, i]));
    for (const [id, was] of known) {
      const now = server.get(id);
      if (now && now.at !== was.at) {
        if (inbox.open === id && inbox.details[id]) inbox.renewed[id] = true;
        if (inbox.confirming === id) inbox.confirming = null;
        delete inbox.details[id]; delete inbox.results[id];
      }
    }
    const fresh = list.filter(i => !known.has(i.id));
    inbox.items = [...fresh, ...inbox.items.filter(i => server.has(i.id) || inbox.results[i.id]?.done).map(i => server.get(i.id) ?? i)];
    inbox.loading = false;
    if (inbox.open && !server.has(inbox.open)) inbox.open = null;
    if (openFirst || !inbox.open) inbox.open = inbox.open ?? nextOpen();
    paint();
    if (inbox.open) loadInboxItem(inbox.open);
  }

  async function loadInboxItem(id) {
    if (!inbox || inbox.details[id]) return;
    try {
      const out = await request('invoke', { op: 'plus.syncInboxItem', args: { id } });
      if (!inbox) return;
      if (out?.item) inbox.details[id] = out.item;
      else inbox.results[id] = { done: 'gone' };
    } catch (e) { if (inbox) inbox.message = e.message; }
    paint();
  }

  function toggleInboxItem(id) {
    if (!inbox || inbox.results[id]?.done) return;
    inbox.open = inbox.open === id ? null : id;
    inbox.confirming = null;
    paint();
    if (inbox.open) loadInboxItem(id);
  }

  /** 文字として見せられないものの「取り込む」: もう一度確かめる */
  function askInboxTake(id) {
    if (!inbox || inbox.busy || !inbox.details[id]) return;
    inbox.confirming = id;
    paint();
    focus([`takeNo:${id}`]);
  }
  function cancelInboxTake() {
    if (!inbox) return;
    const id = inbox.confirming;
    inbox.confirming = null;
    paint();
    if (id) focus([`take:${id}`]);
  }

  /**
   * 取り込む（take）・捨てる（drop）。人が見た版（sha256・rev）を一緒に送る。済んだら次の 1 件を開く。
   * 手元が変わっていて取り込めなかったものは開いたまま。見ている間に新しい版が届いていたら（changed）、差分を読み直す
   */
  async function inboxAct(id, act) {
    if (!inbox || inbox.busy) return;
    const seen = inbox.details[id];
    if (!seen) return;
    inbox.busy = true; inbox.message = '';
    inbox.confirming = null;
    delete inbox.results[id];
    delete inbox.renewed[id];
    paint();
    try {
      const op = act === 'take' ? 'plus.syncInboxTake' : 'plus.syncInboxDrop';
      const out = await request('invoke', { op, args: { id, sha256: seen.sha256 ?? null, rev: seen.rev } });
      if (!inbox) return;
      if (out?.reason === 'changed') {
        inbox.renewed[id] = true;
        delete inbox.details[id];
        inbox.busy = false;
        inbox.open = id;
        paint();
        await loadInbox();
        focus([`inx:${id}`]);
        return;
      }
      if (act === 'take' && out?.taken !== true) {
        inbox.results[id] = out?.reason === 'gone' ? { done: 'gone' } : { error: out?.reason === 'local_changed' ? 'local_changed' : 'not_applied' };
      } else inbox.results[id] = { done: act === 'take' ? 'taken' : (out?.dropped === false ? 'gone' : 'dropped') };
    } catch (e) { if (inbox) inbox.results[id] = { error: e.message }; }
    if (!inbox) return;
    inbox.busy = false;
    if (inbox.results[id]?.done) {
      inbox.open = nextOpen(id);
      if (inbox.open) loadInboxItem(inbox.open);
    }
    paint();
    const target = inbox.open ? `inx:${inbox.open}` : 'back';
    focus([target]);
  }

  function paint() {
    if (inbox && status && (status.signedIn === false || (status.account && status.account.status !== 'plus'))) inbox = null;
    snapshot = { status, confirming, busy, message, autoNotice, retrying, sync: syncView(),
      inbox: inbox ? inboxView() : null, focusRequest };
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

  function askSyncReset() {
    syncConfirming = true;
    paint();
    focus(['syncResetNo']);
  }
  function cancelSyncReset() { syncConfirming = false; paint(); }

  /** 「同期をリセット」（容量の上限のときだけ。core は上限でなければ 409 NOT_QUOTA で断る） */
  async function syncReset() {
    if (syncBusy) return;
    syncBusy = true; syncMessage = '';
    paint();
    try {
      const out = await request('invoke', { op: 'plus.syncReset', args: {} });
      if (out?.status && typeof out.status === 'object') syncStatus = out.status;
    } catch (e) { syncMessage = e.message; }
    finally { syncConfirming = false; syncBusy = false; paint(); }
  }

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

  /** 同期の操作（plus.sync* 操作。docs/plus.md「同期」）。状態は届く plusSyncStatus で描き直す */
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
    if (busy) return;
    busy = true; message = '';
    if (command === 'plusHostRebind') confirming = false;
    paint();
    try {
      const next = await request(command);
      if (next && typeof next === 'object' && 'signedIn' in next) status = next;
    } catch (e) {
      // plusHostRebind は B4 が作る。B4 が入る前の「知らないコマンド」は何も出さない
      if (command !== 'plusHostRebind') message = e.message;
    } finally { busy = false; paint(); }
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
    billingBrowserOpen = openExternalLink(url) && desktopHost();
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
      // ログインで委譲と通話の両方に plus が自動で選ばれた（core/api-keys.mjs の onChange の autoPlus）
      if (ev.autoPlus === true && !getPrefs().plus?.autoNoticeSeen) { autoNotice = true; paint(); }
      return;
    }
    if (ev?.type === 'plusSyncStatus') {
      syncStatus = ev.status ?? syncStatus;
      // 容量の上限から外れた: 「同期をリセット」の確かめを閉じる
      if (syncConfirming && syncStatus?.state !== 'quota') syncConfirming = false;
      // 届いた変更の面を開いている間に、届いたもの・残りの数が変わった: 一覧を読み直す
      if (inbox && !inbox.loading && (syncStatus?.inboxAt !== inboxSeen.at || syncStatus?.inbox !== inboxSeen.count)) loadInbox();
      inboxSeen = { at: syncStatus?.inboxAt ?? null, count: syncStatus?.inbox ?? 0 };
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

  paint();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh, event, reconnected, send, askRebind, cancelRebind, retryPlan, hostReregister, dismissAutoNotice,
    openInbox, closeInbox, decideApproval, publishApproval: paint,
    openBilling, billingRefresh,
    get status() { return status; },
    openMain() { inbox = null; recoveryNote = ''; paint(); },
  };
}
