// モバイル版の殻（mobile/android・mobile/ios の HostActivity が window.plyRemote を渡すとき）の補助と上端の帯。
// U-5-1: デスクトップ側のサイドバーのリモート印（web/remote-badge.mjs）は撤去した。
import { remoteBridge } from './shell-bridge.mjs';
import { t } from './i18n.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';
import { el, icon } from './dom.mjs';

const ARROWS = 'M4 8h13l-3-3M20 16H7l3 3';
const BACK = 'M15 6l-6 6 6 6';
const RETRYABLE = new Set(['offline', 'host-offline']);
const STATES = new Set(['connecting', 'connected', 'offline', 'host-offline', 'revoked', 'reapprove', 'removed', 'blocked', 'limit', 'update', 'signed-out', 'paused', 'stopped']);

/** plyRemote を画面で使う形に。無い・形が違えば null（ローカルの窓・ブラウザー版） */
export function remoteInfo(remote) {
  if (!remote || typeof remote !== 'object' || typeof remote.hostId !== 'string' || !remote.hostId) return null;
  const text = v => (typeof v === 'string' ? v : '');
  const hostName = text(remote.hostName);
  return { hostId: remote.hostId, hostName, host: hostName || remote.hostId.slice(0, 8), relay: text(remote.relay), device: text(remote.device), platform: text(remote.platform), shell: text(remote.shell) || 'desktop' };
}

/** サイドバーや添付に出すホスト名。殻が名前を渡せなかった（空の）ときは、ホストが申告した名前へ退かす */
export function remoteHostDisplay(remote, fallback = '') {
  const info = remoteInfo(remote);
  return info?.hostName || fallback || info?.host || '';
}

/**
 * モバイル（Android・iOS）のアプリの殻の中か。殻が plyRemote に shell: 'mobile' を付ける。
 * モバイルでは Plus の購入への誘導（値段・プランの案内・Web の購入画面へのリンク）を出さない。
 */
export const inMobileShell = (remote = remoteBridge(globalThis.window)) => remoteInfo(remote)?.shell === 'mobile';

/**
 * この窓から通話の音声（/voice-ws）がホストへ届くか。デスクトップのリモートの窓（core/remote/device-proxy.mjs）とローカル・ブラウザーは通す。
 * モバイルのアプリは、殻のプロキシ（DeviceProxy.kt・DeviceProxy.swift）が /voice-ws を通す版だけが plyRemote.voice を付ける。
 * 付けていない古いアプリは /voice-ws を 404 で断るので、マイクを求めずに「アプリを更新する」と知らせる（web/voice/index.mjs・設定 › 通話）
 */
export const shellPassesVoice = (remote = remoteBridge(globalThis.window)) => !inMobileShell(remote) || remote.voice === true;

/** チャンネルの通話でカメラを許す殻の印（plyRemote.call）。HostActivity.kt・pleiad-remote.js が付ける */
export const SHELL_CALL_CAMERA = 2;

/**
 * この窓でチャンネルの通話のカメラを使えるか。モバイルのアプリは、殻が WebView の映像の要求に応える版（plyRemote.call >= 2）だけ。
 * 古いアプリは映像の要求を断るので、カメラを求めずに声と見るだけにして、アプリの更新を知らせる（web/ui/call/controller.mjs）。
 * モバイル以外は今のまま（デスクトップのリモートの窓のカメラの扱いはここでは変えない）
 */
export const shellAllowsCallCamera = (remote = remoteBridge(globalThis.window)) =>
  !inMobileShell(remote) || (Number.isInteger(remote.call) && remote.call >= SHELL_CALL_CAMERA);

/**
 * モバイル版の殻の上端の帯と状態の文言。
 * まだ受け取っていない（無い）間は「接続しています…」を添える。知らない状態はつながっているとみなす
 */
export function badgeView(info, status) {
  const state = status == null ? 'connecting' : STATES.has(status.state) ? status.state : 'connected';
  return {
    host: info.host,
    label: t('remote.badgeLabel'),
    // i18n-dynamic: remote.state.
    stateText: t(`remote.state.${state}`),
    suffix: state === 'connected' ? '' : t(`remote.state.${state}`),
    title: t('remote.badgeTitle', { host: info.host }),
    state,
    connectedAt: Number.isFinite(status?.connectedAt) ? status.connectedAt : null,
    retry: RETRYABLE.has(state),
  };
}

/**
 * モバイル版の殻（docs/specs/remote-relay.md の H1 配置・塗りなし）。
 * 殻のウィンドウ以外（plyRemote.shell !== 'mobile'）では何もしない（null）。
 */
export function setupHostBar({ remote = remoteBridge(globalThis.window), doc = document, back } = {}) {
  const info = remoteInfo(remote);
  if (!info || info.shell !== 'mobile') return null;
  doc.documentElement.classList.add('remote', 'remote-mobile');
  const bar = el('div', 'host-bar');
  bar.id = 'hostBar';
  const badge = el('button', 'remote-badge host-back');
  badge.type = 'button';
  badge.id = 'remoteBadge';
  const host = el('span', 'host'), suffix = el('span', 'state');
  const backIcon = icon(BACK);
  backIcon.classList.add('back');
  badge.append(backIcon, icon(ARROWS), host, suffix);
  bar.append(badge);
  const col = doc.querySelector?.('.title-col');
  let sub = null, subHost = null, subState = null;
  if (col) {
    sub = el('button', 'host-sub');
    sub.type = 'button';
    sub.id = 'hostSub';
    subHost = el('span', 'host');
    subState = el('span', 'state');
    const arrows = icon(ARROWS);
    arrows.setAttribute('aria-hidden', 'true');
    sub.append(arrows, subHost, subState);
    const line = col.querySelector('.title-sub');
    if (line) line.insertBefore(sub, line.children[0] ?? null); else col.append(sub);
  }

  let view = badgeView(info, null);
  function paint(status) {
    if (status !== undefined) view = badgeView(info, status);
    host.textContent = view.host;
    suffix.textContent = view.suffix ? `· ${view.suffix}` : '';
    setShownOnChange(suffix, Boolean(view.suffix), { kind: 'fast' });
    badge.title = t('remote.backToHostsTitle', { host: view.host });
    badge.setAttribute('aria-label', `${t('remote.backToHosts')}: ${view.host}${view.suffix ? ` · ${view.suffix}` : ''}`);
    badge.dataset.state = view.state;
    if (sub) {
      subHost.textContent = view.host;
      subState.textContent = view.suffix ? ` · ${view.suffix}` : '';
      setShownOnChange(subState, Boolean(view.suffix), { kind: 'fast' });
      sub.title = badge.title;
      sub.setAttribute('aria-label', badge.getAttribute('aria-label'));
      sub.dataset.state = view.state;
    }
  }
  badge.onclick = () => {
    const fn = back ?? globalThis.window?.backToHosts;
    const go = typeof remote.backToHosts === 'function' ? () => remote.backToHosts() : typeof fn === 'function' ? fn : null;
    if (go) Promise.resolve().then(go).catch(() => {});
  };
  if (sub) sub.onclick = () => badge.onclick();
  doc.body.prepend(bar);
  paint();
  Promise.resolve(remote.status?.()).then(s => { if (s) paint(s); }).catch(() => {});
  remote.onStatus?.(s => paint(s));
  return { bar, badge, sub, pop: null, paint, view: () => view };
}
