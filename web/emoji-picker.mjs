// 絵文字ピッカー部品。
// 状態のアイコン選択（web/side.mjs）、チャンネルのリアクション（W2）、bot のアイコン（W4）などで共有する。
// 外部依存なし。絵文字の一覧（web/emoji.mjs）は初回起動の空き時間に先読みする。

import { isComposingKey } from "./keyboard.mjs";
import { el, icon } from "./dom.mjs";
import { runMark } from "./arc.mjs";
import { dismissPopup } from "./dismiss-popup.mjs";
import { t } from "./i18n.mjs";
import { show, hide } from "./motion.mjs";

const RECENT_KEY = "pleiad-emoji-recent";
const RECENT_MAX = 16;
// 既定のアイコン。フォルダ（他のアイコンと同じ線幅 1.6・丸端）
const FOLDER = "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z";

// 絵文字の一覧（1363 件）は重いので、起動後の空き時間に先読みし、押した瞬間は面と弧を先に出す
let emojiMod = null;
const loadEmoji = () => (emojiMod ??= import("./emoji.mjs"));

/** 絵文字のカテゴリの名前。辞書に無い id は emoji.mjs の名前のまま */
// i18n-dynamic: sidebar.emoji.category.
const CATEGORY_IDS = ["smileys", "nature", "food", "activity", "travel", "objects", "symbols", "flags"];
const categoryLabel = (c) => (CATEGORY_IDS.includes(c.id) ? t(`sidebar.emoji.category.${c.id}`) : c.label);

(globalThis.requestIdleCallback ?? ((f) => setTimeout(f, 1500)))(() => { loadEmoji().catch(() => {}); });

// 格子の行の間と 1 行の高さ（style.css の .egrid: ボタン 30px + 行の間 2px）。描かない行の分はこの高さで空けておき、
// 全部を描いたときと同じスクロールの長さ・タブで飛ぶ位置にする
const GAP = 2;
const ROW = 30 + GAP;
// 開いた直後に、見えている範囲の前後を 1 コマに広げる画面の割合
const GROW = 0.25;

const loadRecent = () => {
  try {
    const a = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(a) ? a.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

const pushRecent = (e) => {
  const next = [e, ...loadRecent().filter((x) => x !== e)].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* 保存できなくても動く */
  }
};

/** 最近使った絵文字（新しい順。発言のメニューの頭の列が先頭 5 つを使う） */
export const recentEmoji = () => loadRecent();
/** メニューの頭の列から選んだ絵文字も「最近」に入れる */
export const rememberEmoji = (e) => pushRecent(e);

let activePicker = null;

/** 開いている絵文字ピッカーを閉じる */
export function closeEmojiPicker() {
  if (activePicker) {
    activePicker.close();
  }
}

function getPickerElement() {
  let p = document.getElementById("iconPop");
  if (!p) {
    p = document.createElement("div");
    p.id = "iconPop";
    p.className = "pop emoji-picker-pop";
    hide(p); // まだ文書に付いていないので、動かさずにその場で隠すだけ
    document.body.append(p);
  }
  return p;
}

function placePicker(p, anchor, within) {
  if (within) {
    p.style.position = "absolute";
    const r = anchor.getBoundingClientRect();
    const side = within.getBoundingClientRect();
    p.style.left = `${Math.max(4, Math.min(r.left - side.left, side.width - 316))}px`;
    p.style.top = `${r.bottom - side.top + 4}px`;
  } else {
    p.style.position = "fixed";
    p.style.zIndex = "140";
    const r = anchor.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const popW = Math.min(312, vw - 16);
    p.style.width = `${popW}px`;
    const left = Math.max(8, Math.min(r.left, vw - popW - 8));
    let top = r.bottom + 4;
    if (top + 360 > vh) {
      top = r.top - 4 - 360 >= 8 ? r.top - 4 - 360 : Math.max(8, vh - 368);
    }
    p.style.left = `${Math.round(left)}px`;
    p.style.top = `${Math.round(top)}px`;
  }
}

/**
 * どこからでも呼べる絵文字ピッカーを開く。
 *
 * @param {object} options
 * @param {HTMLElement} options.anchor 基準となる要素
 * @param {HTMLElement} [options.within] 配置の枠となる要素（例: #sidebar）。無ければ画面全体で位置決め
 * @param {(emoji: string) => void} options.onPick 絵文字が選ばれたときのコールバック
 * @param {(() => void)|null} [options.onReset] 既定に戻すボタンを押したときのコールバック（省略時はボタンなし）
 * @param {string} [options.current] 現在選ばれている絵文字（格子で .on を付ける）
 * @param {string} [options.title] 見出しの文言（省略時は見出しなし）
 * @param {() => void} [options.onClose] 閉じた後の焦点を呼び出し元へ戻すためのコールバック
 * @param {string} [options.resetLabel] リセットボタンのラベル（既定: t("sidebar.emoji.reset")）
 * @param {string} [options.resetHint] リセットボタンの補足（既定: t("sidebar.emoji.folder")。空文字で非表示）
 * @param {string|null} [options.resetIcon] リセットボタンのアイコン path（既定: FOLDER。null / 空文字でアイコンなし）
 */
export async function openEmojiPicker({
  anchor,
  within,
  onPick,
  onReset,
  current = "",
  title,
  resetLabel,
  resetHint,
  resetIcon = FOLDER,
  onClose,
}) {
  if (!anchor) return;
  closeEmojiPicker();

  const p = getPickerElement();
  const container = within ?? document.body;
  if (p.parentElement !== container) {
    container.append(p);
  }

  show(p, { kind: "fast" });
  p.setAttribute("role", "dialog");
  if (title) p.setAttribute("aria-label", title);
  else p.removeAttribute("aria-label");
  placePicker(p, anchor, within);

  const cur = current ?? "";
  let isClosed = false;
  let dispose = null;

  const close = () => {
    if (isClosed) return;
    isClosed = true;
    hide(p, { kind: "fast" });
    dispose?.();
    dispose = null;
    if (activePicker === self) {
      activePicker = null;
    }
    onClose?.();
  };

  const choose = (e) => {
    close();
    pushRecent(e);
    onPick?.(e);
  };

  const self = { close, pop: p, anchor };
  activePicker = self;

  dispose = dismissPopup({
    doc: document,
    stacked: true,
    isOpen: () => !isClosed && !p.hidden && p.isConnected,
    surfaces: () => [p],
    opener: anchor,
    close,
  });

  // 押した瞬間に面を出す。一覧の読み込みを待つ間は弧
  if (title) p.replaceChildren(el("div", "head", title));
  else p.replaceChildren();

  const q = document.createElement("input");
  q.className = "field";
  q.placeholder = t("sidebar.emoji.placeholder");
  q.setAttribute("aria-label", t("sidebar.emoji.search"));
  p.append(q);

  const tabs = el("div", "etabs");
  const body = el("div", "ebody");
  const wait = el("div", "empty ewait");
  wait.append(runMark(t("sidebar.emoji.loadingMark")), el("span", null, t("sidebar.emoji.loading")));
  body.append(wait);
  p.append(tabs, body);

  if (onReset) {
    const reset = el("button", "li");
    reset.type = "button";
    if (resetIcon) reset.append(icon(resetIcon));
    reset.append(el("span", "lbl", resetLabel ?? t("sidebar.emoji.reset")));
    const hint = resetHint ?? t("sidebar.emoji.folder");
    if (hint) reset.append(el("span", "hint", hint));
    reset.onclick = () => {
      close();
      onReset();
    };
    p.append(reset);
  }
  setTimeout(() => q.focus(), 0);

  const opened = (p.dataset.seq = String(Number(p.dataset.seq ?? 0) + 1));
  let mod;
  try {
    mod = await loadEmoji();
  } catch {
    wait.textContent = t("sidebar.emoji.loadFailed");
    return;
  }
  if (p.hidden || p.dataset.seq !== opened || isClosed) return; // 待っている間に閉じた・別のを開いた

  const { CATEGORIES, EMOJI_RE } = mod;

  // 見えている行と、その前後 1 画面分の行だけを描く（全部で 1363 個のボタンを毎回組み直すと、開くたびに重い）。
  // 節（.esec）と見出しは全部置き、描かない行の分は格子の上下の余白（--rows-before・--rows-after）で空けておく
  let secs = []; // { grid, items, rows, top, a, b }。a〜b 行目を描いている
  let cols = 8;
  let reach = 1; // 見えている範囲の前後に描く画面の数（開いた直後は 0 から 1 へ広げる）
  let later = 0; // 次に広げるコマ

  const button = ([e, en, ja]) => {
    const b = el("button", null, e);
    b.type = "button";
    b.dataset.e = e;
    b.title = `${ja} ${en}`.trim();
    if (cur && e === cur) b.classList.add("on");
    return b;
  };
  const buttons = (s, from, to) => s.items.slice(from * cols, to * cols).map(button);

  /** s の a〜b 行目を描く。重なる行は残し、端だけ足す・削る */
  const fill = (s, a, b) => {
    const none = a >= b;
    if (none || s.b <= a || b <= s.a || s.a >= s.b) {
      // 前と重ならない: 全部外してから描き直す
      while (s.grid.lastElementChild) s.grid.lastElementChild.remove();
      if (!none) s.grid.append(...buttons(s, a, b));
    } else {
      if (a > s.a) for (let n = (a - s.a) * cols; n > 0; n--) s.grid.firstElementChild.remove();
      else if (a < s.a) s.grid.prepend(...buttons(s, a, s.a));
      if (b > s.b) s.grid.append(...buttons(s, s.b, b));
      else if (b < s.b) {
        const keep = Math.min(b * cols, s.items.length) - a * cols;
        while (s.grid.childElementCount > keep) s.grid.lastElementChild.remove();
      }
    }
    s.a = a;
    s.b = b;
    // 1 行も描かないときは、行の間（GAP）が 1 つ少ない分を引く
    s.grid.style.setProperty("--rows-before", `${none ? 0 : a * ROW}px`);
    s.grid.style.setProperty("--rows-after", `${none ? Math.max(0, s.rows * ROW - GAP) : (s.rows - b) * ROW}px`);
  };

  /** 今のスクロールの位置から、描く行を決める */
  const view = () => {
    const h = body.clientHeight;
    const from = body.scrollTop - reach * h;
    const to = body.scrollTop + (1 + reach) * h;
    for (const s of secs) {
      const a = Math.min(s.rows, Math.max(0, Math.floor((from - s.top) / ROW)));
      const b = Math.min(s.rows, Math.max(0, Math.ceil((to - s.top) / ROW)));
      fill(s, a, b);
    }
  };

  /** 列の数（狭い画面では幅で変わる）を読み、行の数と節の位置を測り直してから描く */
  const layout = () => {
    if (!secs.length) return;
    // 空けた高さでスクロールの棒が出ると、狭い画面（列の数が幅で決まる）では列の数が変わる。変わったら空け直す
    let n = cols;
    for (let pass = 0; pass < 3; pass++) {
      cols = n;
      for (const s of secs) {
        s.rows = Math.ceil(s.items.length / cols);
        fill(s, 0, 0);
      }
      n = getComputedStyle(secs[0].grid).gridTemplateColumns.split(" ").filter((x) => x.endsWith("px")).length || cols;
      if (n === cols) break;
    }
    for (const s of secs) s.top = s.grid.offsetTop; // .ebody の中での位置（.ebody が基準。動きの拡大縮小に左右されない）
    // 見えている行だけを先に出し、前後は出た後に 1 コマに 1/4 画面ずつ足して 1 画面分まで広げる。初めて開くときは
    // 絵文字の字形を組む分だけ重く（1 個 0.5ms ほど）、1 度に描く数がそのまま、そのコマの重さになる
    reach = 0;
    view();
    grow();
  };

  /** 描いたコマの後に、前後を少し広げる（スクロールしたら待たずに 1 画面分） */
  const grow = () => {
    cancelAnimationFrame(later);
    later = requestAnimationFrame(() => setTimeout(() => {
      if (isClosed || reach >= 1) return;
      reach = Math.min(1, reach + GROW);
      view();
      grow();
    }));
  };

  const place = (list) => {
    secs = list.map(([id, label, items]) => {
      const sec = el("div", "esec");
      sec.dataset.cat = id;
      const grid = el("div", "egrid");
      sec.append(el("div", "head", label), grid);
      body.append(sec);
      return { grid, items, rows: 0, top: 0, a: 0, b: 0 };
    });
    layout();
  };

  /** 格子の先頭の絵文字（Enter で確定する） */
  const first = () => secs[0]?.items[0]?.[0];

  // 触れると薄い丸、押すと確定。押した先は body で受ける（行は描き直すので、ボタンには結ばない）
  body.onclick = (e) => {
    const b = e.target.closest(".egrid button");
    if (b) choose(b.dataset.e);
  };
  body.onscroll = () => {
    reach = 1;
    view();
  };
  const onResize = () => layout();
  window.addEventListener("resize", onResize);
  const undismiss = dispose;
  dispose = () => {
    undismiss?.();
    window.removeEventListener("resize", onResize);
  };

  for (const c of CATEGORIES) {
    const tab = el("button", "etab", c.icon);
    tab.type = "button";
    tab.title = categoryLabel(c);
    tab.onclick = () => {
      q.value = "";
      renderAll();
      body.querySelector(`.esec[data-cat="${c.id}"]`)?.scrollIntoView({ block: "start" });
      view(); // スクロールの知らせ（次のコマ）を待たずに、飛んだ先の行を描く
    };
    tabs.append(tab);
  }

  const renderAll = () => {
    body.replaceChildren();
    const list = [];
    const recent = loadRecent();
    if (recent.length) {
      const all = new Map(CATEGORIES.flatMap((c) => c.items).map((it) => [it[0], it]));
      list.push(["recent", t("sidebar.emoji.recent"), recent.map((e) => all.get(e) ?? [e, "", ""])]);
    }
    for (const c of CATEGORIES) list.push([c.id, categoryLabel(c), c.items]);
    place(list);
  };

  const renderSearch = (text) => {
    body.replaceChildren();
    const typed = text.trim();
    // 貼り付けた絵文字はそのまま候補の先頭に。一覧に無いものでも選べる
    const pasted = [...new Set([...typed.matchAll(EMOJI_RE)].map((m) => m[0]))];
    const words = typed.replace(EMOJI_RE, " ").toLowerCase().split(/\s+/).filter(Boolean);
    const hits = words.length
      ? CATEGORIES.flatMap((c) => c.items).filter(([e, en, ja]) => {
          const hay = `${en} ${ja}`.toLowerCase();
          return words.every((w) => hay.includes(w)) && !pasted.includes(e);
        })
      : [];
    const items = [...pasted.map((e) => [e, "", ""]), ...hits];
    if (items.length) place([["search", t("sidebar.emoji.hits", { count: items.length }), items]]);
    else {
      secs = [];
      body.append(el("div", "empty", t("sidebar.noMatch")));
    }
  };

  q.oninput = () => (q.value.trim() ? renderSearch(q.value) : renderAll());
  q.onkeydown = (e) => {
    if (isComposingKey(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
    // Enter は先頭の候補で確定
    if (e.key === "Enter") {
      e.preventDefault();
      const pick = first();
      if (pick) choose(pick);
    }
  };

  if (q.value.trim()) renderSearch(q.value);
  else renderAll(); // 待っている間に打ち始めていたらその結果から
}
