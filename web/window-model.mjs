// 動かせるウィンドウの「状態」だけを持つ部品（DOM を知らない）。web/window-frame.mjs が、この状態を画面に描く。
// 使い道: Plus のブラウザーで、土台（クラウドのホスト）の上に、ほかの PC を窓のように浮かべる（web/plus-host-windows.mjs）。
//
// 持つもの: 窓の id・位置・大きさ・最小化・最大化・重なり順・今前に出ている窓。上限（既定 4）を超える開き方は断る。
// 位置と大きさは、置かれる枠（bounds）の中に収める。枠が変われば fit() で収め直す。
// 覚えて戻すために、snapshot()（JSON にできる形）と load()（壊れた中身を捨てて読む）を持つ。

/** 窓の最小の大きさ（これより小さくできない） */
export const WINDOW_MIN = Object.freeze({ w: 420, h: 300 });
/** 同時に開ける数。iframe ごとに接続と Service Worker が 1 組ずつ要るため */
export const WINDOW_LIMIT = 4;
/** 帯の高さ。窓の上の端が、これより下へ出ないようにする（帯をつかめなくならない） */
export const WINDOW_BAR = 38;
/** 窓を動かしても、横にこれだけは枠に残す（つかみ直せる） */
const KEEP_X = 80;
const CASCADE = 4;

const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
const finite = value => typeof value === 'number' && Number.isFinite(value);

/**
 * @param {object} [o]
 * @param {number} [o.limit]
 * @param {() => { w: number, h: number }} [o.bounds]  窓を置く枠の大きさ（px）
 */
export function createWindowModel({ limit = WINDOW_LIMIT, bounds = () => ({ w: 1280, h: 800 }) } = {}) {
  /** @type {Map<string, { id: string, label: string, x: number, y: number, w: number, h: number, min: boolean, max: boolean }>} */
  const wins = new Map();
  let order = [];          // 重なり順（後ろが手前）
  let front = null;        // 前に出ている窓（無ければ土台が前）
  let opened = 0;          // 重ねてずらす位置の数え（閉じたら戻す）
  const listeners = new Set();

  const changed = () => { for (const listener of listeners) listener(); };

  function place(win) {
    const frame = bounds();
    win.w = clamp(win.w, WINDOW_MIN.w, frame.w);
    win.h = clamp(win.h, WINDOW_MIN.h, frame.h);
    win.x = clamp(win.x, KEEP_X - win.w, frame.w - KEEP_X);
    win.y = clamp(win.y, 0, frame.h - WINDOW_BAR);
  }
  function raise(id) {
    order = order.filter(item => item !== id);
    order.push(id);
  }

  const model = {
    limit,
    /**
     * 窓を開く。すでにあれば、最小化を戻して前に出す
     * @returns {{ ok: true, created: boolean } | { ok: false, reason: 'limit' }}
     */
    open(id, { label = id, max = false } = {}) {
      const known = wins.get(id);
      if (known) {
        known.min = false;
        if (max) known.max = true;
        if (label && label !== id) known.label = label;
        raise(id);
        front = id;
        changed();
        return { ok: true, created: false };
      }
      if (wins.size >= limit) return { ok: false, reason: 'limit' };
      const frame = bounds();
      const w = Math.min(820, frame.w - 120);
      const h = Math.min(520, frame.h - 120);
      const step = opened++ % CASCADE;
      const win = { id, label, w, h, min: false, max,
        x: Math.max(20, (frame.w - w) / 2 - 60) + step * 36, y: 40 + step * 30 };
      place(win);
      wins.set(id, win);
      raise(id);
      front = id;
      changed();
      return { ok: true, created: true };
    },
    /** 前に出す（最小化していれば戻す） */
    focus(id) {
      const win = wins.get(id);
      if (!win) return false;
      if (front === id && !win.min && order.at(-1) === id) return true;
      win.min = false;
      raise(id);
      front = id;
      changed();
      return true;
    },
    minimize(id) {
      const win = wins.get(id);
      if (!win || win.min) return false;
      win.min = true;
      if (front === id) front = null;
      changed();
      return true;
    },
    /** 脇の行を押したとき: 最小化していれば戻して前へ、前に出ていれば最小化、後ろにあれば前へ */
    toggleMin(id) {
      const win = wins.get(id);
      if (!win) return false;
      if (win.min || front !== id) return model.focus(id);
      return model.minimize(id);
    },
    toggleMax(id) {
      const win = wins.get(id);
      if (!win) return false;
      win.max = !win.max;
      changed();
      return true;
    },
    /** 土台を前に出す（窓はそのまま）。「クラウドで開く」で、押された窓を最小化して使う */
    showBase() {
      if (front === null) return false;
      front = null;
      changed();
      return true;
    },
    close(id) {
      if (!wins.delete(id)) return false;
      order = order.filter(item => item !== id);
      if (front === id) front = null;
      if (!wins.size) opened = 0;
      changed();
      return true;
    },
    /** 位置を動かす（最大化している間は動かない） */
    move(id, x, y) {
      const win = wins.get(id);
      if (!win || win.max || !finite(x) || !finite(y)) return false;
      win.x = x; win.y = y;
      place(win);
      changed();
      return true;
    },
    resize(id, w, h) {
      const win = wins.get(id);
      if (!win || win.max || !finite(w) || !finite(h)) return false;
      win.w = w; win.h = h;
      place(win);
      changed();
      return true;
    },
    /** 枠が変わったとき、全部の窓を枠の中へ収め直す */
    fit() {
      for (const win of wins.values()) place(win);
      changed();
    },
    /** 表示名を替える（ホスト名が分かったとき） */
    rename(id, label) {
      const win = wins.get(id);
      if (!win || !label || win.label === label) return false;
      win.label = label;
      changed();
      return true;
    },
    has: id => wins.has(id),
    get: id => wins.get(id),
    get size() { return wins.size; },
    get front() { return front; },
    get full() { return wins.size >= limit; },
    /** 開いた順（脇の行の並び）。front は今前に出ている窓 */
    list() { return [...wins.values()].map(win => ({ ...win, front: win.id === front })); },
    /** 重なり順（奥から手前）。z-index に使う */
    stack() { return [...order]; },
    /**
     * 描かなくてよい窓（最小化しているか、前の窓に隠れている）。接続は保ったまま、描画だけを止める。
     * narrow のときは、窓はどれも全画面のシートになるので、一番手前の 1 枚だけが見える
     */
    hidden(id, narrow = false) {
      const win = wins.get(id);
      if (!win) return false;
      if (win.min) return true;
      const above = order.slice(order.indexOf(id) + 1).map(item => wins.get(item)).filter(item => !item.min);
      return above.some(item => narrow || item.max);
    },
    /** 覚えておく中身（JSON にできる）。重なり順の奥から手前の並び */
    snapshot() {
      return { v: 1, windows: order.map(id => {
        const { label, x, y, w, h, min, max } = wins.get(id);
        return { id, label, x, y, w, h, min, max };
      }), front };
    },
    /** 覚えた中身を読む。壊れた行は捨てる。上限を超えた分は、手前の窓から残す */
    load(data) {
      wins.clear();
      order = []; front = null; opened = 0;
      const rows = Array.isArray(data?.windows) ? data.windows : [];
      const seen = new Set();
      for (const row of rows) {
        if (!row || typeof row.id !== 'string' || !row.id || seen.has(row.id)) continue;
        if (![row.x, row.y, row.w, row.h].every(finite)) continue;
        seen.add(row.id);
        const win = { id: row.id, label: typeof row.label === 'string' && row.label ? row.label : row.id,
          x: row.x, y: row.y, w: row.w, h: row.h, min: row.min === true, max: row.max === true };
        place(win);
        wins.set(win.id, win);
        order.push(win.id);
      }
      while (wins.size > limit) { const [oldest] = order; wins.delete(oldest); order.shift(); }
      opened = wins.size;
      const last = order.at(-1);
      front = typeof data?.front === 'string' && wins.has(data.front) && !wins.get(data.front).min ? data.front : null;
      if (front) raise(front);
      else if (last && data?.front === undefined && !wins.get(last).min) front = last;
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return model;
}
