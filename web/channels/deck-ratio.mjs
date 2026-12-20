// チャンネルの［流れ｜スレッド］（split）の境目。ドラッグ・左右の矢印・Home／End で流れの割合を変え、ダブルクリックで既定（4:6）へ戻す。
// 境目の見た目と操作は左サイドバーの幅（web/sidebar-width.mjs）と同じ細い棒。好みは見ている端末の localStorage に全チャンネル共通で 1 つ
// （docs/decisions/channel-view-memory-per-pc.md）。窓の幅が変わっても覚えた割合は書き換えず、見せる割合だけをその幅の範囲に収める。
import { bindPaneResize } from '../pane-resize.mjs';

export const DECK_RATIO_KEY = 'pleiad-channel-deck-ratio';
export const DECK_RATIO_DEFAULT = 0.4;
export const DECK_RATIO_MIN = 0.2;
export const DECK_RATIO_MAX = 0.7;
export const DECK_RATIO_STEP = 0.02;
export const DECK_FEED_MIN_PX = 280;
/** スレッドの側は会話の欄と同じ最小幅（web/sidebar-width.mjs の MAIN_MIN） */
export const DECK_THREAD_MIN_PX = 360;

/** 幅 width の窓で取れる流れの割合。割合の上下限と、両側の最小幅の重なり。重ならない狭い窓では上限に寄せる */
export function deckRatioRange(width) {
  const w = Number(width);
  if (!Number.isFinite(w) || w <= 0) return { min: DECK_RATIO_MIN, max: DECK_RATIO_MAX };
  const max = Math.min(DECK_RATIO_MAX, 1 - DECK_THREAD_MIN_PX / w);
  const min = Math.max(DECK_RATIO_MIN, DECK_FEED_MIN_PX / w);
  return min <= max ? { min, max } : { min: Math.max(DECK_RATIO_MIN, max), max: Math.max(DECK_RATIO_MIN, max) };
}

/** 割合を窓の幅に収める。数でなければ既定。width を省くと割合の上下限だけで収める */
export function clampDeckRatio(value, width) {
  const n = value === null || value === undefined || value === '' ? NaN : Number(value);
  const { min, max } = deckRatioRange(width);
  return Math.min(max, Math.max(min, Number.isFinite(n) ? n : DECK_RATIO_DEFAULT));
}

/** 覚えた割合。無い・読めない・0〜1 の外なら既定 */
export function readDeckRatio(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(DECK_RATIO_KEY);
    const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    return Number.isFinite(n) && n > 0 && n < 1 ? clampDeckRatio(n) : DECK_RATIO_DEFAULT;
  } catch { return DECK_RATIO_DEFAULT; }
}

/** 覚える。既定なら消す（既定を変えたときに追いつく）。書けない端末では覚えないだけ */
export function saveDeckRatio(ratio, storage = globalThis.localStorage) {
  try {
    if (Math.abs(ratio - DECK_RATIO_DEFAULT) < 1e-6) storage?.removeItem(DECK_RATIO_KEY);
    else storage?.setItem(DECK_RATIO_KEY, String(Math.round(ratio * 10000) / 10000));
  } catch { /* 覚えないだけ */ }
}

/**
 * 境目を deck に付ける。割合は deck の --deck-feed（cqw）で板の位置と幅に効く（web/channels-thread.css）。
 * 掴めるのは split で、滑っていない（.moving でない）ときだけ。動かした後は onChange で deck の控えの位置を取り直す。
 * @param {{ deck: HTMLElement, handle: HTMLElement, root?: HTMLElement, onChange?: () => void, storage?: Storage, win?: Window }} o
 */
export function mountDeckRatio({ deck, handle, root = document.documentElement, onChange = () => {}, storage = globalThis.localStorage, win = globalThis }) {
  let preferred = readDeckRatio(storage);
  let ratio = preferred;
  const listeners = new win.AbortController();
  const widthOf = () => deck.getBoundingClientRect().width;
  const active = () => deck.dataset.deck === 'split' && !deck.classList.contains('moving');
  const apply = () => {
    const width = widthOf();
    if (!width) return;   // 見えていない間は、前の値のまま
    ratio = clampDeckRatio(preferred, width);
    const { min, max } = deckRatioRange(width);
    deck.style.setProperty('--deck-feed', `${Math.round(ratio * 10000) / 100}cqw`);
    handle.setAttribute('aria-valuemin', String(Math.round(min * 100)));
    handle.setAttribute('aria-valuemax', String(Math.round(max * 100)));
    handle.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  };
  // 確定する。見せる割合が操作の前（before）から変わらなかった（掴んで離しただけ・端でさらに押した）ときは、
  // 窓の幅に収めた値で覚えた割合を上書きせず、操作の前の好みへ戻す（狭い窓で 70% が 60% に化けないように）
  const commit = (before, kept) => {
    if (before !== undefined && Math.abs(ratio - before) < 1e-9) { preferred = kept; apply(); return; }
    preferred = ratio; saveDeckRatio(ratio, storage); onChange();
  };
  apply();
  const unbind = bindPaneResize(handle, event => {
    if (!active()) return null;
    const width = widthOf();
    if (!width) return null;
    event.preventDefault();
    handle.classList.add('dragging');
    root.classList.add('side-resizing');   // 掴んでいる間のカーソルと選択の止め（左サイドバーの幅と同じ印）
    const startX = event.clientX, start = ratio, kept = preferred;
    return {
      move(move) { preferred = start + (move.clientX - startX) / width; apply(); },
      end() {
        handle.classList.remove('dragging');
        root.classList.remove('side-resizing');
        commit(start, kept);
      },
    };
  });
  handle.addEventListener('keydown', event => {
    if (!active()) return;
    const { min, max } = deckRatioRange(widthOf());
    const next = event.key === 'ArrowRight' ? ratio + DECK_RATIO_STEP : event.key === 'ArrowLeft' ? ratio - DECK_RATIO_STEP
      : event.key === 'Home' ? min : event.key === 'End' ? max : null;
    if (next === null) return;
    event.preventDefault();
    const before = ratio, kept = preferred;
    preferred = next;
    apply();
    commit(before, kept);
  }, { signal: listeners.signal });
  handle.addEventListener('dblclick', event => {
    if (!active()) return;
    event.preventDefault();
    preferred = DECK_RATIO_DEFAULT;
    apply();
    commit();
  }, { signal: listeners.signal });
  // 同じ端末の別の窓で変えたら、こちらも追う（端末に 1 つの好み）
  win.addEventListener('storage', event => {
    if (event.key !== DECK_RATIO_KEY && event.key !== null) return;
    const before = ratio;
    preferred = readDeckRatio(storage);
    apply();
    if (ratio !== before) onChange();
  }, { signal: listeners.signal });
  // 窓の幅が変わったら、覚えた割合から収め直す（覚えた割合は変えない）
  const observer = new win.ResizeObserver(() => {
    const before = ratio;
    apply();
    if (ratio !== before) onChange();
  });
  observer.observe(deck);
  return {
    ratio: () => ratio,
    preferred: () => preferred,
    dispose() {
      observer.disconnect();
      listeners.abort();
      unbind();
      handle.classList.remove('dragging');
      root.classList.remove('side-resizing');
    },
  };
}
