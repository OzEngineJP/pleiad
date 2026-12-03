// 設定 › Pleiad Plus。ログイン・プラン・今月の利用・アカウントの管理・ログアウト。
// 状態はサーバーが持つ（plusStatus コマンドと、変わるたびに届く plusStatus イベント）。
// この画面は表示と、B1 のコマンド（plusLogin・plusLoginCancel・plusLogout・plusHostRebind）を送ることだけをする。
// 利用者が外した PC（host.state removed）は「この PC を登録し直す」で plus.hostReregister 操作を送る。
// 外した hostId を api が登録し直さないとき（host.error.permanent）は、同じボタンが鍵の作り直し（plusHostRebind）の確かめを出す。
// api が更新を求めたとき（host.state update）は「Pleiad を更新してください」。
// 見た目の部品は設定 › リモートと同じ（web/remote-parts.mjs、web/manage-panel.css の .rm-*）。見出しの丸は .rm-av。
// 「同期」の「届いた変更 N 件」を押すと、このページの中身を届いた変更の面（web/plus-inbox.mjs）に替える。
// 通知の一覧の ◆ の行からは openInbox で直に開く。届いた変更が増えたら（plusSyncStatus）一覧を読み直し、新しいものを上に足す
import { createPlusSettings } from './plus-settings-source.mjs';
import { el } from './dom.mjs';
import { t, lang } from './i18n.mjs';
import { button, rmIcon, keyValues, errorLine, waitLine, paintInto, focusRemoteControl } from './remote-parts.mjs';
import { openExternalLink } from './link-open.mjs';
import { billingText, plansLink, managementLink, billingContracts, contractRows, offerRows } from './plus-billing.mjs';
import { inMobileShell } from './remote-badge.mjs';
import { renderSync } from './plus-sync.mjs';
import { mountPlusApproval } from './plus-approval.mjs';
import { loadingMark } from './plus-key-row.mjs';

/** ボタン。外のブラウザーで開くものは外へのリンクの印を付ける */
function actButton(text, onclick, className, { external = false, fk } = {}) {
  const b = button(text, onclick, className);
  if (fk) b.dataset.fk = fk;
  if (external) b.append(rmIcon('external'));
  return b;
}

/** 丸の中にメールの頭の 1 文字（大文字） */
function avatar(email) {
  const letter = String(email ?? '').trim().charAt(0).toUpperCase() || '?';
  return el('span', 'rm-av', letter);
}

/** アカウントの行: 丸・メール・その下に入り方（google.com のときだけ） */
function accountRow(account) {
  const row = el('div', 'rm-row');
  const text = el('span', 'rm-rt');
  text.append(el('span', 'rm-nm rm-strong', account?.email ?? ''));
  if (account?.provider === 'google.com') text.append(el('span', 'rm-sub', t('settings.plus.providerGoogle')));
  row.append(avatar(account?.email), text);
  return row;
}

/**
 * プランの行の値。名前はサーバーの plan.name をそのまま出す（招待の人は「Pleiad Plus（招待）」）。
 * 「無料」は status が free と読めたときだけ。読み込み中は場所取り、読めなかったときは「読み込めませんでした」と「再試行」（承認 2026-10-21）
 */
export function planValue(s, { retrying = false, onRetry = () => {} } = {}) {
  const account = s?.account ?? null;
  if (account?.billing?.state === 'invited' || account?.plan?.id === 'internal') return billingText('invitedPlan');
  if (account?.status === 'plus') return account.plan?.name || 'Pleiad Plus';
  if (account?.status === 'free') return t('settings.plus.free');
  if (account?.status) return account.plan?.name || '';
  if (s?.reachable === false && !retrying) {
    const box = el('span', 'rm-plan-failed');
    const retry = button(t('settings.plus.retry'), onRetry, 'btn btn-quiet');
    retry.dataset.fk = 'planRetry';
    box.append(el('span', 'rm-strong', t('settings.plus.loadFailed')), retry);
    return box;
  }
  return loadingMark();
}

/**
 * 状態から DOM を作る純粋な関数（tests/unit/plus-settings.mjs が tests/lib/dom-stub.mjs で動かす）。
 * @param status  plusStatus の形
 * @param send    WS コマンドを送る受け手（'plusLogin'・'plusLoginCancel'・'plusLogout'・'plusHostRebind'）
 * @param openExternal  URL を外のブラウザーで開く受け手
 * @param askRebind / cancelRebind  「つなぎ直す」の確かめの出し入れ（画面の中だけの状態）
 * @param confirming  確かめを出しているか
 * @param syncView    「同期」の中身に渡す引数（web/plus-sync.mjs の renderSync）
 * @param retrying / onRetry  プランを読めなかったときの「再試行」（読み直している間は場所取りに戻す）
 * @param reregister  利用者が外した PC を登録し直す（plus.hostReregister 操作）
 */
export function renderPlus(status, { send = () => {}, openExternal = () => {}, askRebind = () => {}, cancelRebind = () => {}, confirming = false, syncView = {},
  retrying = false, onRetry = () => {}, reregister = () => {}, openBilling = openExternal, onBillingRefresh = () => {} } = {}) {
  const s = status ?? {};
  const account = s.account ?? null;
  const out = [];
  // 届かないときは、当てはまった中身（最後に知ったアカウント）の上に 1 行（⚠ は付けない）。
  // まだ 1 度も読めていないときは、プランの行の「読み込めませんでした」と「再試行」で伝える
  if (s.reachable === false && (account || !s.signedIn)) out.push(el('p', 'rm-warn', t('settings.remote.failed')));

  if (s.needsUpdate) {
    out.push(el('p', 'rm-warn', t('settings.plus.needsUpdate')));
    return out;
  }
  if (s.state === 'maintenance') {
    out.push(el('p', 'rm-warn', t('settings.plus.maintenance')));
    if (s.signedIn && account) out.push(el('div', 'rm-gh', t('settings.plus.account')), accountRow(account));
    return out;
  }
  const phase = s.login?.phase;
  if (phase === 'waiting' || phase === 'finishing') {
    out.push(waitLine(t('settings.plus.signingIn')));
    const acts = el('div', 'rm-acts');
    acts.append(actButton(t('settings.plus.cancel'), () => send('plusLoginCancel'), 'btn', { fk: 'cancel' }));
    out.push(acts);
    return out;
  }
  if (phase === 'failed') {
    out.push(errorLine(t('settings.plus.signInFailed')));
    const acts = el('div', 'rm-acts');
    acts.append(actButton(t('settings.plus.tryAgain'), () => send('plusLogin'), 'btn btn-primary', { fk: 'retry' }));
    out.push(acts);
    return out;
  }
  if (s.error?.code === 'locked') {
    // API キーの画面が保管を読めないときに出す文言（mcp.state.locked）
    out.push(el('p', 'rm-warn', t('mcp.state.locked')));
    return out;
  }
  if (!s.signedIn) {
    out.push(el('div', 'rm-gh', t('settings.plus.account')));
    const row = el('div', 'rm-mrow');
    row.append(el('span', 'rm-lbl rm-plain', s.error?.code === 'relogin' ? t('settings.plus.relogin') : t('settings.plus.signedOut')),
      actButton(t('settings.plus.signIn'), () => send('plusLogin'), 'btn btn-primary', { external: true, fk: 'login' }));
    out.push(row);
    return out;
  }

  // ---- ログインしている ----
  out.push(el('div', 'rm-gh', t('settings.plus.account')));
  // account を読めるまでは、ログインのときに覚えたメールだけで行を出す
  if (account) out.push(accountRow(account));
  else if (s.email) out.push(accountRow({ email: s.email }));
  const billing = account?.billing ?? (account?.plan?.id === 'internal' ? { state: 'invited' } : null);
  const contracts = billingContracts(billing);
  const planRows = [[t('settings.plus.plan'), planValue(s, { retrying, onRetry })]];
  if (!inMobileShell() && billing) {
    planRows.push(...contractRows(billing));
    if (billing.state === 'none') planRows.push(...offerRows(s.billingConfig?.plan));
  }
  if (account?.status !== 'disabled' || billing) out.push(keyValues(planRows));
  if (!inMobileShell()) {
    for (const contract of contracts.length > 1 ? contracts : []) out.push(keyValues(contractRows(contract)));
    if (billing?.state === 'pending') out.push(el('p', 'rm-weak', billingText('confirmHint')));
  }
  const billingActions = acts => {
    if (inMobileShell()) return;
    const plans = plansLink(s);
    if (plans) acts.append(actButton(t('settings.plus.getPlus'), () => openBilling(plans), 'btn btn-primary', { external: true, fk: 'getPlus' }));
    if (billing?.state === 'pending') acts.append(actButton(billingText('confirm'), onBillingRefresh, 'btn btn-quiet', { fk: 'billingRefresh' }));
    for (const contract of contracts) {
      const url = managementLink(s, contract);
      if (!url) continue;
      const paymentFailed = contract.state === 'past_due';
      const label = paymentFailed
        ? billingText(contract.source === 'web' ? 'paymentWeb' : 'paymentStore', { store: billingText(contract.source) })
        : billingText(contracts.length > 1 && contract.source !== 'web' ? 'manageStore' : 'manage', { store: billingText(contract.source) });
      acts.append(actButton(label, () => openBilling(url), paymentFailed ? 'btn btn-primary' : 'btn btn-quiet',
        { external: true, fk: `billingManage:${contract.source}` }));
    }
  };
  if (account?.status === 'disabled') {
    out.push(el('p', 'rm-warn', t('settings.plus.disabled')));
    const acts = el('div', 'rm-acts');
    billingActions(acts);
    acts.append(actButton(t('settings.plus.signOut'), () => send('plusLogout'), 'btn', { fk: 'logout' }));
    out.push(acts);
    return out;
  }

  if (account?.status === 'plus' && account?.usage && account?.limits) {
    const num = new Intl.NumberFormat(lang);
    const used = num.format(account.usage.credits ?? 0), limit = num.format(account.limits.creditsPerMonth ?? 0);
    const date = account.usage.resetAt ? new Intl.DateTimeFormat(lang, { month: 'long', day: 'numeric' }).format(new Date(account.usage.resetAt)) : '';
    out.push(el('p', 'rm-weak', t('settings.plus.usage', { used, limit, date })));
    if ((account.usage.credits ?? 0) >= (account.limits.creditsPerMonth ?? Infinity)) out.push(el('p', 'rm-warn', t('settings.plus.limitReached')));
  }
  // 同期（web/plus-sync.mjs）。plus のときだけ
  if (account?.status === 'plus') {
    const sync = el('div', null);
    sync.id = 'plusSyncSection';
    sync.append(...renderSync(syncView));
    out.push(sync);
  }

  // この PC の行（host は B4 が埋める。null なら出さない）
  // ほかのアカウントの PC と同じ鍵で登録できないときは「つなぎ直す」を確かめる
  const rebindRow = () => {
    if (confirming) {
      // 確かめの窓は今の設定の画面の確かめと同じ作り（.rm-confirm）
      const box = el('div', 'rm-confirm');
      box.append(el('p', null, t('settings.plus.rebindConfirm')));
      const acts = el('div', 'rm-acts');
      acts.append(actButton(t('settings.plus.cancel'), cancelRebind, 'btn btn-quiet', { fk: 'rebindNo' }),
        actButton(t('settings.plus.rebindYes'), () => send('plusHostRebind'), 'btn btn-primary', { fk: 'rebindYes' }));
      box.append(acts);
      out.push(box);
    } else {
      const acts = el('div', 'rm-acts');
      acts.append(actButton(t('settings.plus.rebind'), askRebind, 'btn btn-quiet', { fk: 'rebind' }));
      out.push(acts);
    }
  };
  if (s.host?.state === 'taken') {
    out.push(el('p', 'rm-warn', t('settings.plus.hostTaken')));
    rebindRow();
  } else if (s.host?.state === 'limit') {
    out.push(el('p', 'rm-warn', t('settings.plus.hostLimit')));
  } else if (s.host?.state === 'update') {
    if (!s.needsUpdate) out.push(el('p', 'rm-warn', t('settings.plus.needsUpdate')));
  } else if (s.host?.state === 'removed') {
    // 利用者がこの PC を外した: 自分では登録し直さない
    out.push(el('p', 'rm-warn', t('settings.plus.hostRemoved')));
    const acts = el('div', 'rm-acts');
    acts.append(actButton(t('settings.plus.hostReregister'), reregister, 'btn', { fk: 'hostReregister' }));
    out.push(acts);
  } else if (s.host?.notice === 'reregistered') {
    out.push(el('p', 'rm-weak', t('settings.plus.hostReregistered')));
  }

  const acts = el('div', 'rm-acts');
  billingActions(acts);
  const manageUrl = inMobileShell() ? s.urls?.profile : s.urls?.account;
  if (manageUrl) acts.append(actButton(t('settings.plus.manage'), () => openExternal(manageUrl), 'btn btn-quiet', { external: true, fk: 'manage' }));
  acts.append(actButton(t('settings.plus.signOut'), () => send('plusLogout'), 'btn', { fk: 'logout' }));
  out.push(acts);
  return out;
}

export function setupPlusSettings({ cmd, request = cmd, page, getPrefs = () => ({}), refreshBilling }) {
  const root = document.getElementById('plusPanel');
  const tab = document.getElementById('plusTab');
  const source = createPlusSettings({ request, getPrefs, refreshBilling });
  mountPlusApproval(source);
  let lastFocus;
  let inboxSurface;
  function paint() {
    const state = source.getSnapshot();
    const { status, inbox, focusRequest, sync, confirming, retrying, message, autoNotice } = state;
    if (status) tab.hidden = status.available === false;
    if (inbox) {
      void import('./generated/react.mjs').then(({ mountPlusInbox }) => {
        const view = source.getSnapshot().inbox;
        if (!view) return;
        if (!inboxSurface) {
          inboxSurface = mountPlusInbox(root);
          delete root.dataset.sig;
        }
        inboxSurface.render(view);
        if (focusRequest && source.getSnapshot().focusRequest === focusRequest) focusRemoteControl(root, focusRequest);
      });
      return;
    }
    inboxSurface?.dispose();
    inboxSurface = null;
    paintInto(root, JSON.stringify([status, confirming, retrying, message, autoNotice, sync]), () => {
      const nodes = renderPlus(status, { send: source.send, openExternal: openExternalLink, askRebind: source.askRebind,
        cancelRebind: source.cancelRebind, confirming, syncView: sync, retrying, onRetry: source.retryPlan, reregister: source.hostReregister,
        openBilling: source.openBilling, onBillingRefresh: () => source.billingRefresh(true) });
      if (autoNotice) nodes.unshift(autoNoticeRow());
      if (message) nodes.push(errorLine(message));
      return nodes;
    });
    if (focusRequest && lastFocus !== focusRequest) {
      lastFocus = focusRequest;
      queueMicrotask(() => focusRemoteControl(root, focusRequest));
    }
  }

  function autoNoticeRow() {
    const box = el('div', 'mp-card');
    const row = el('div', 'mp-row');
    const info = el('div', 'mp-card-info');
    info.append(el('small', null, t('settings.plus.autoNotice')));
    const actions = el('div', 'mp-card-actions');
    actions.append(button(t('voice.note.close'), source.dismissAutoNotice, 'btn btn-quiet'));
    row.append(info, actions);
    box.append(row);
    return box;
  }

  tab.onclick = () => { source.openMain(); page('plus'); source.refresh(); };
  source.subscribe(paint);
  paint();
  return { refresh: source.refresh, event: source.event, reconnected: () => source.reconnected({ refreshSync: !root.hidden }),
    openInbox: () => { source.refresh(); source.openInbox(); }, openMain: () => { source.openMain(); source.refresh(); },
    get status() { return source.getSnapshot().status; } };
}
