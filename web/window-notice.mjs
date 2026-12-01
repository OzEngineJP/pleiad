// PC の窓（web/plus-host-windows.mjs）が、窓の中身の上に出す案内。窓の中央に置く（土台の会話の画面は、入力欄の上の案内を使う）。
// 窓のつなぎ方の状態（web/plus-host-transport.mjs の openWindow が出す state）を、帯の状態の文字と、案内の中身に直す。
// 文言は土台の案内と同じ app.hostNotice.*（ホストの案内）・app.remoteStop.*（止まった案内）を使い、窓だけの文は app.hostWindow.*。
import { t as translate } from './i18n.mjs';
import { el } from './dom.mjs';
import { noticeOf } from './plus-host-link.mjs';
import { spinner } from './remote-parts.mjs';

/** 窓の案内のボタン。retry・approve は窓の接続の操作、reload はページの読み込み直し */
export const WINDOW_ACTIONS = new Set(['retry', 'approve', 'reload']);

/**
 * 窓のつなぎ方の状態を、帯の文字と案内に直す。案内が要らないとき（つながっている・つなぎ直している）は overlay が null。
 * @param {{ state: string, host?: { name?: string, id?: string }, reason?: string, code?: string, name?: string }} event
 * @returns {{ label: string, overlay: null | { kind: 'wait' | 'box', id: string, title: string, body: string, action: string, actionLabel: string, code: string, poll: boolean } }}
 */
export function windowView(event, t = translate) {
  const { state, reason, host, code, name } = event;
  const none = { label: '', overlay: null };
  const shown = (id, rest = {}) => ({ kind: 'box', id, title: '', body: '', action: '', actionLabel: '', code: '', poll: false, ...rest });
  switch (state) {
    case 'ready': return none;
    // つながっていたものが切れた: 窓の中身（ホストの画面）は残し、帯に出す
    case 'reconnecting': return { label: t('app.hostWindow.reconnecting'), overlay: null };
    case 'sign-in-required': {
      return { label: '', overlay: shown('signedOut', { title: t('app.hostWindow.signedOut.title'), body: t('app.hostWindow.signedOut.body'),
        action: 'reload', actionLabel: t('app.hostWindow.signedOut.action') }) };
    }
    case 'access-denied': {
      const removed = reason === 'host_removed';
      const id = removed ? 'removed' : 'blocked';
      // i18n-dynamic: app.remoteStop.
      return { label: '', overlay: shown(id, { title: t(`app.remoteStop.${id}.title`), body: t(`app.remoteStop.${id}.body`) }) };
    }
    case 'host-offline': {
      const notice = noticeOf({ state });
      return { label: t('app.hostWindow.offline'), overlay: view(notice, { host, name }, t, shown) };
    }
    case 'connecting':
      return { label: t('app.hostWindow.connecting'), overlay: shown('connecting', { kind: 'wait', title: t('app.hostNotice.connecting.title') }) };
    default: {
      const notice = noticeOf({ state, reason, host, code, name });
      if (!notice) return { label: '', overlay: shown('connecting', { kind: 'wait', title: t('app.hostNotice.connecting.title') }) };
      return { label: '', overlay: view(notice, { host, name, code }, t, shown) };
    }
  }
}

function view(notice, { code }, t, shown) {
  const { id, wait, action, params, poll } = notice;
  if (wait) {
    // i18n-dynamic: app.hostNotice.
    return shown(id, { kind: 'wait', title: t(`app.hostNotice.${id}.title`, params) });
  }
  // 確認コードは大きく別に出す（本文は「上の数字」と書く）
  const approving = id === 'approving';
  return shown(id, {
    // i18n-dynamic: app.hostNotice.
    title: t(`app.hostNotice.${id}.title`, params),
    // i18n-dynamic: app.hostNotice.
    body: approving ? t('app.hostWindow.approvingBody') : t(`app.hostNotice.${id}.body`, params),
    action: action ?? '',
    // i18n-dynamic: app.hostNotice.
    actionLabel: action ? t(`app.hostNotice.${id}.action`) : '',
    code: approving ? String(params?.code ?? code ?? '') : '',
    poll: Boolean(poll),
  });
}

/** 案内を窓の面に描く。overlay が null なら面を空にして隠す。onAction には action（retry | approve | reload）を渡す */
export function paintWindowNotice(root, overlay, onAction) {
  root.replaceChildren();
  root.hidden = !overlay;
  if (!overlay) return;
  root.dataset.notice = overlay.id;
  const box = el('div', 'box');
  if (overlay.kind === 'wait') {
    const line = el('div', 'wait');
    line.append(spinner(), el('span', null, overlay.title));
    box.append(line);
    root.setAttribute('role', 'status');
  } else {
    box.append(el('h6', null, overlay.title));
    if (overlay.code) box.append(el('div', 'code', overlay.code));
    if (overlay.body) box.append(el('p', null, overlay.body));
    if (overlay.action && WINDOW_ACTIONS.has(overlay.action)) {
      const button = el('button', 'btn btn-primary', overlay.actionLabel);
      button.type = 'button';
      button.onclick = () => onAction?.(overlay.action);
      box.append(button);
    }
    root.setAttribute('role', 'alert');
  }
  root.append(box);
}
