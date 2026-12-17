// タブを別の窓へ移すとき、読み直しても戻したい状態（スクロール・拡大・動画の位置）を取って、移した先で戻す。
// 同じ出どころの文書だけ読める。隔離の origin（viz・html）の文書は読めないので空を返し、先頭から読み直す。

const MAX_MEDIA = 16;

/** 文書の動画・音声（先頭から 16 まで）。別の文書（iframe の中）の要素を読むだけなので、画面の部品は作らない */
function mediaOf(doc) {
  const found = [];
  const walker = doc.createTreeWalker(doc, 1 /* NodeFilter.SHOW_ELEMENT */, { acceptNode: node => /^(video|audio)$/i.test(node.localName) ? 1 : 3 });
  while (found.length < MAX_MEDIA && walker.nextNode()) found.push(walker.currentNode);
  return found;
}

/** @param {Window | null | undefined} win */
export function captureFrameState(win) {
  try {
    const doc = win?.document;
    if (!doc?.documentElement) return null;
    const scroller = doc.scrollingElement ?? doc.documentElement;
    const media = mediaOf(doc).map(el => ({ time: el.currentTime || 0, paused: el.paused, rate: el.playbackRate || 1, volume: el.volume, muted: el.muted }));
    return {
      scroll: { x: scroller.scrollLeft, y: scroller.scrollTop },
      zoom: doc.documentElement.style.zoom || null,
      media: media.some(m => m.time > 0 || !m.paused) ? media : [],
      at: Date.now(),
    };
  } catch { return null; }
}

/** 読み込みが終わった文書へ戻す。動画は読み込みのメタデータが来てから位置を戻し、動いていた動画は続きから流す */
export function restoreFrameState(win, state) {
  if (!state) return;
  try {
    const doc = win.document;
    if (state.zoom) doc.documentElement.style.zoom = state.zoom;
    const scroller = doc.scrollingElement ?? doc.documentElement;
    const apply = () => scroller.scrollTo?.(state.scroll?.x ?? 0, state.scroll?.y ?? 0);
    apply();
    // 描き終えるまで高さが足りない文書のために、少し後にもう一度
    win.requestAnimationFrame?.(() => win.requestAnimationFrame?.(apply));
    mediaOf(doc).forEach((el, i) => {
      const m = state.media?.[i];
      if (!m) return;
      const set = () => {
        try {
          el.currentTime = m.time; el.playbackRate = m.rate; el.volume = m.volume; el.muted = m.muted;
          if (!m.paused) void el.play().catch(() => {});
        } catch { /* 読めない動画は先頭のまま */ }
      };
      if (el.readyState >= 1) set(); else el.addEventListener('loadedmetadata', set, { once: true });
    });
  } catch { /* 隔離の文書は触れない */ }
}
