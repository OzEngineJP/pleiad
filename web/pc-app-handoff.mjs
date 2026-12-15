// 組織のリンク（https://app.pleiad.dev/?workspace=…#pleiad/…）を PC 版へ渡す（デスクトップ版は desktop/plus-link.cjs の openLinkTarget が受ける）。
// - ブラウザーの外から押されたリンクで、PC に PC 版が入っていれば PC 版で開く。タブには「PC 版で開きました」を残す。
// - ブラウザーからは PC 版が入っているか分からないので、pleiad://open を 1 度だけ投げる。画面が動かなければ（PC 版が無ければ）そのままブラウザーで続ける。
// - 「ブラウザーで開く」を押したタブは、読み直しても PC 版へ投げ直さない。
import { readFrameRoute } from './frame-routes.mjs';

export const OPEN_SCHEME = 'pleiad://open';
const DONE_KEY = 'pleiad.pcHandoff.v1';
/** PC 版へ投げてから、画面が動かなければ PC 版が無いと見なして続けるまで（ミリ秒） */
export const HANDOFF_WAIT_MS = 4000;
const MOBILE = /Android|iPhone|iPad|iPod/i;

/** このタブでブラウザー表示を選んだ行き先を覚える。
 * @param {string} href
 * @param {Pick<Storage, 'setItem'> | null} [storage]
 */
export function rememberBrowserChoice(href, storage) {
  try { (storage === undefined ? globalThis.sessionStorage : storage)?.setItem(`${DONE_KEY}:${href}`, '1'); } catch { /* 保存できなくても移動は続ける */ }
}

/**
 * このタブの住所が PC 版へ渡せる組織のリンクなら、pleiad://open の住所。そうでなければ null
 * @param {{ search: string, hash: string }} loc
 */
export function handoffUrl(loc) {
  const workspace = new URLSearchParams(loc?.search ?? '').get('workspace');
  const hash = String(loc?.hash ?? '');
  if (!workspace || !readFrameRoute(hash)) return null;
  return `${OPEN_SCHEME}?workspace=${encodeURIComponent(workspace)}&hash=${encodeURIComponent(hash)}`;
}

/**
 * @param {object} o
 * @param {{ search: string, hash: string, href: string, assign: (url: string) => void }} o.location
 * @param {Document} o.document 前面を離れたかを見るだけ（画面は触らない）
 * @param {(onBrowser: () => void) => () => void} o.show 「PC 版で開きました」を出す。返す関数で消す
 * @param {Pick<Storage, 'getItem' | 'setItem'> | null} [o.storage]
 * @param {string} [o.userAgent]
 * @param {boolean} [o.desktop] PC 版の中（渡す先そのもの）
 * @param {number} [o.wait]
 * @returns {{ dispose: () => void } | null} 渡さなかったときは null
 */
export function mountPcAppHandoff({ location, document, show, storage = null, userAgent = '', desktop = false, wait = HANDOFF_WAIT_MS }) {
  const url = handoffUrl(location);
  if (!url || desktop || MOBILE.test(userAgent)) return null;
  // 再読み込みは外からリンクを開いた操作ではない。外部アプリの確認が残ると画面をクリックできなくなる。
  const navigation = /** @type {PerformanceNavigationTiming | undefined} */ (document.defaultView?.performance.getEntriesByType?.('navigation')[0]);
  if (navigation?.type === 'reload') return null;
  const { href } = location;
  const mark = `${DONE_KEY}:${href}`;
  try { if (storage?.getItem(mark)) return null; } catch { /* 読めなければ投げる */ }

  let timer = 0;
  let left = false;
  let hide = () => {};
  const away = () => { left = true; };
  const events = [['blur', globalThis], ['visibilitychange', document]];
  for (const [name, target] of events) target?.addEventListener?.(name, away);
  const close = ({ remember }) => {
    clearTimeout(timer);
    for (const [name, target] of events) target?.removeEventListener?.(name, away);
    hide();
    if (remember) rememberBrowserChoice(href, storage);
  };
  hide = show(() => close({ remember: true }));
  // PC 版へ移った（このタブが前面でなくなった）なら画面を残し、動かなければ PC 版が無いのでブラウザーで続ける
  timer = setTimeout(() => { if (!left && !document.hidden) close({ remember: true }); }, wait);
  location.assign(url);
  return { dispose: () => close({ remember: false }) };
}
