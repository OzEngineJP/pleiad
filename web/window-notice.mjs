// PC の窓（web/plus-host-windows.mjs）が、窓の中身の上に出す案内。窓の中央に置く（土台の会話の画面は、入力欄の上の案内を使う）。
// 窓のつなぎ方の状態（web/plus-host-transport.mjs の openWindow が出す state）を、帯の状態の文字と、案内の中身に直す。
// 文言は土台の案内と同じ app.hostNotice.*（ホストの案内）・app.remoteStop.*（止まった案内）を使い、窓だけの文は app.hostWindow.*。
import { t as translate } from './i18n.mjs';
import { noticeOf } from './plus-host-link.mjs';
import { createWindowNotice } from './generated/react.mjs';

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
      const unavailable = reason === 'host_unavailable' && noticeOf({ state, reason, host, code, name });
      if (unavailable) return { label: '', overlay: view(unavailable, { host, name, code }, t, shown) };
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

const presentations = new WeakMap();

/** 案内を窓の面に描く。overlay が null なら面を空にして隠す。onAction には action（retry | approve | reload）を渡す */
export function paintWindowNotice(root, overlay, onAction) {
  root.hidden = !overlay;
  let present = presentations.get(root);
  if (!overlay) { present?.(null); return; }
  if (!present) {
    present = createWindowNotice(root);
    presentations.set(root, present);
  }
  root.dataset.notice = overlay.id;
  root.setAttribute('role', overlay.kind === 'wait' ? 'status' : 'alert');
  present(overlay, WINDOW_ACTIONS.has(overlay.action) ? () => onAction?.(overlay.action) : undefined);
}
