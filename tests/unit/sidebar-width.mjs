// 左サイドバーの幅（web/sidebar-width.mjs）の既定・ドラッグ・キーボード・保存・会話欄を残す上限。
import { JSDOM } from 'jsdom';
import { SIDEBAR_WIDTH_KEY, clampSidebarWidth, mountSidebarWidth, readSidebarWidth, sidebarWidthLimit } from '../../web/sidebar-width.mjs';

export const name = 'sidebar-width';
export const title = '左サイドバーの幅: 既定 368px・ドラッグとキーボード・保存・上限';

export default async function (t) {
  t.ok('既定は 368px、範囲は 320〜520px', clampSidebarWidth(NaN, 1280) === 368 && clampSidebarWidth(100, 1280) === 320 && clampSidebarWidth(900, 1280) === 520);
  t.ok('会話の欄に 360px 残す範囲で上限を下げる（最小幅は保つ）', sidebarWidthLimit(1280) === 520 && sidebarWidthLimit(800) === 440 && sidebarWidthLimit(500) === 320);
  t.ok('保存した幅を読む。無ければ既定', readSidebarWidth({ getItem: () => '450' }, 1280) === 450 && readSidebarWidth({ getItem: () => null }, 1280) === 368);

  const dom = new JSDOM('<!doctype html><html><body><aside id="sidebar"><div class="side-resize" role="separator"></div></aside></body></html>', { url: 'http://localhost/' });
  const { window } = dom;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  window.HTMLElement.prototype.setPointerCapture ??= function () {};
  const narrowView = {
    matches: false,
    addEventListener() {}, removeEventListener() {},
  };
  const handle = window.document.querySelector('.side-resize');
  const root = window.document.documentElement;
  const mounted = mountSidebarWidth({ handle, root, narrowView, storage: window.localStorage, win: window });
  t.ok('境目は separator で、初期値 368px', handle?.getAttribute('role') === 'separator' && handle.getAttribute('aria-valuenow') === '368'
    && root.style.getPropertyValue('--side-w-saved') === '368px');

  handle.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 368 }));
  const grabbing = root.classList.contains('side-resizing') && handle.classList.contains('dragging');
  handle.onpointermove?.(new window.MouseEvent('pointermove', { bubbles: true, clientX: 450 }));
  handle.onpointerup?.(new window.MouseEvent('pointerup', { bubbles: true, clientX: 450 }));
  t.ok('ドラッグで広げてブラウザーに保存する', handle.getAttribute('aria-valuenow') === '450' && window.localStorage.getItem(SIDEBAR_WIDTH_KEY) === '450');
  t.ok('掴んでいる間だけ root に side-resizing が付き、離すと外れる', grabbing && !root.classList.contains('side-resizing') && !handle.classList.contains('dragging'));

  handle.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' }));
  t.ok('左矢印で 16px 縮めて保存する', handle.getAttribute('aria-valuenow') === '434' && window.localStorage.getItem(SIDEBAR_WIDTH_KEY) === '434');

  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
  window.dispatchEvent(new window.Event('resize'));
  t.ok('窓を狭めたら会話欄を残す上限へ畳む', handle.getAttribute('aria-valuemax') === '440' && handle.getAttribute('aria-valuenow') === '434');

  handle.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: 'End' }));
  t.ok('End はその窓の上限まで広げる', handle.getAttribute('aria-valuenow') === '440');
  mounted.dispose();
  window.close();
}
