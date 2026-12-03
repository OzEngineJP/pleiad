// 左サイドバーの幅。境目の見た目はファイルプレビューと同じ細い棒で、ドラッグと左右の矢印で変える。
// 端末ごとの好みなのでブラウザーに保存する（開閉の agent-host-sidebar と同じ考え方）。
import { bindPaneResize } from './pane-resize.mjs';

export const SIDEBAR_WIDTH_KEY = 'agent-host-sidebar-width';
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
export function mountSidebarWidth({ sidebar, narrowView, label, onLayout = () => {}, storage = globalThis.localStorage, win = globalThis }) {
  if (!sidebar || !win.document?.body) return { dispose() {} };
  const document = win.document;
  const handle = document.createElement('div');
  handle.className = 'file-preview-resize side-resize';
  handle.tabIndex = 0;
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-controls', sidebar.id);
  if (label) handle.setAttribute('aria-label', label);
  sidebar.append(handle);
  let preferred = readSidebarWidth(storage, SIDEBAR_WIDTH_MAX + MAIN_MIN);
  let width;
  const persist = () => {
    preferred = width;
    saveSidebarWidth(storage, width);
  };
  const apply = () => {
    width = clampSidebarWidth(preferred, win.innerWidth ?? 1280);
    document.body.style.setProperty('--side-w-saved', `${width}px`);
    handle.setAttribute('aria-valuemin', String(SIDEBAR_WIDTH_MIN));
    handle.setAttribute('aria-valuemax', String(sidebarWidthLimit(win.innerWidth ?? 1280)));
    handle.setAttribute('aria-valuenow', String(width));
  };
  apply();
  bindPaneResize(handle, event => {
    if (narrowView?.matches) return;
    event.preventDefault();
    handle.classList.add('dragging');
    document.body.classList.add('side-resizing');
    const startX = event.clientX, startWidth = width;
    return {
      move(move) {
        preferred = startWidth + move.clientX - startX;
        apply();
        onLayout();
      },
      end() {
        handle.classList.remove('dragging');
        document.body.classList.remove('side-resizing');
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
  });
  const resize = () => { apply(); onLayout(); };
  win.addEventListener?.('resize', resize);
  narrowView?.addEventListener?.('change', resize);
  return {
    width: () => width,
    dispose() {
      win.removeEventListener?.('resize', resize);
      narrowView?.removeEventListener?.('change', resize);
      handle.remove();
      document.body.classList.remove('side-resizing');
    },
  };
}
