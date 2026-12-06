// 左サイドバーの幅。境目の見た目はファイルプレビューと同じ細い棒で、ドラッグと左右の矢印で変える。
// 端末ごとの好みなのでブラウザーに保存する（開閉の pleiad-sidebar と同じ考え方）。
import { bindPaneResize } from './pane-resize.mjs';

export const SIDEBAR_WIDTH_KEY = 'pleiad-sidebar-width';
export const SIDEBAR_WIDTH_DEFAULT = 368;
export const SIDEBAR_WIDTH_MIN = 320;
export const SIDEBAR_WIDTH_MAX = 520;
export const SIDEBAR_WIDTH_STEP = 16;
const MAIN_MIN = 360;

/** 会話の欄に MAIN_MIN だけ残せる範囲での上限。狭い窓でも最小幅は使える */
export function sidebarWidthLimit(viewportWidth) {
  return Math.max(SIDEBAR_WIDTH_MIN, Math.min(SIDEBAR_WIDTH_MAX, Math.floor(viewportWidth) - MAIN_MIN));
}

export function clampSidebarWidth(value, viewportWidth) {
  const n = Number(value);
  const limit = sidebarWidthLimit(viewportWidth);
  if (!Number.isFinite(n)) return Math.max(SIDEBAR_WIDTH_MIN, Math.min(limit, SIDEBAR_WIDTH_DEFAULT));
  return Math.max(SIDEBAR_WIDTH_MIN, Math.min(limit, Math.round(n)));
}

export function readSidebarWidth(storage, viewportWidth) {
  try {
    const saved = storage?.getItem(SIDEBAR_WIDTH_KEY);
    return clampSidebarWidth(saved === null || saved === undefined ? NaN : saved, viewportWidth);
  } catch { return clampSidebarWidth(NaN, viewportWidth); }
}

export function saveSidebarWidth(storage, width) {
  try { storage?.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(width))); } catch { /* 保存できなくても動く */ }
}

/** 脇の右端の separator を付ける。広い画面だけ。幅を live に反映し、指を離したとき・キー操作のとき保存する */
export function mountSidebarWidth({ handle, root, narrowView, onLayout = () => {}, storage = globalThis.localStorage, win = globalThis }) {
  if (!handle) return { dispose() {} };
  let preferred = readSidebarWidth(storage, SIDEBAR_WIDTH_MAX + MAIN_MIN);
  const listeners = new win.AbortController();
  let width;
  const persist = () => {
    preferred = width;
    saveSidebarWidth(storage, width);
  };
  const apply = () => {
    width = clampSidebarWidth(preferred, win.innerWidth ?? 1280);
    root.style.setProperty('--side-w-saved', `${width}px`);
    handle.setAttribute('aria-valuemin', String(SIDEBAR_WIDTH_MIN));
    handle.setAttribute('aria-valuemax', String(sidebarWidthLimit(win.innerWidth ?? 1280)));
    handle.setAttribute('aria-valuenow', String(width));
  };
  apply();
  const unbind = bindPaneResize(handle, event => {
    if (narrowView?.matches) return;
    event.preventDefault();
    handle.classList.add('dragging');
    root.classList.add('side-resizing');   // 掴んでいる間のカーソルと選択の止めは、body:has(.dragging) にせず印で（:has は DOM の変更のたびに全体を調べる）
    const startX = event.clientX, startWidth = width;
    return {
      move(move) {
        preferred = startWidth + move.clientX - startX;
        apply();
        onLayout();
      },
      end() {
        handle.classList.remove('dragging');
        root.classList.remove('side-resizing');
        persist();
        onLayout();
      },
    };
  });
  handle.addEventListener('keydown', event => {
    const delta = event.key === 'ArrowRight' ? SIDEBAR_WIDTH_STEP : event.key === 'ArrowLeft' ? -SIDEBAR_WIDTH_STEP : 0;
    if (!delta && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    preferred = event.key === 'Home' ? SIDEBAR_WIDTH_MIN : event.key === 'End' ? sidebarWidthLimit(win.innerWidth ?? 1280) : width + delta;
    apply();
    persist();
    onLayout();
  }, { signal: listeners.signal });
  const resize = () => { apply(); onLayout(); };
  win.addEventListener?.('resize', resize);
  narrowView?.addEventListener?.('change', resize);
  return {
    width: () => width,
    dispose() {
      win.removeEventListener?.('resize', resize);
      narrowView?.removeEventListener?.('change', resize);
      listeners.abort();
      unbind();
      handle.classList.remove('dragging');
      root.classList.remove('side-resizing');
    },
  };
}
