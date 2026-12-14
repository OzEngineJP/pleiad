import { isComposingKey } from "./keyboard.mjs";
import { el } from "./dom.mjs";
import { t } from "./i18n.mjs";
import { runMark } from "./arc.mjs";
import { setMark } from "./session-todo.mjs";
import { show, hide } from "./motion.mjs";
// カーソル位置の「/名前」だけを補完する（前後の文章・他のスキルは保持）。
//
// 日本語の文中は空白なしでも使える。URL・パスの内部では出さない。
// 候補は core の探索（コンテキスト画面と同じ結果）から来る。ここでは絞り込みと描画だけを行う。
// 候補は読めたものから順に届く（web/ui/data/skill-stream.mjs）。届くたびに末尾へ足し、出ている行は動かさない。
//
// 確定は Enter / Tab / クリック。`/名前 ` まで入り、続けて引数を打てる。
// Ctrl+Enter は候補が開いていても送信のまま（keydown が false を返す）。
//
// 入力欄は編集欄（役割は textbox。web/md-editor.mjs）なので aria-expanded を持てない（combobox の役割も付けない）。
// 開いているかは候補の一覧（listbox）が出ているかで伝え、欄には aria-controls・aria-haspopup・今指している候補（aria-activedescendant）だけを置く。

/** 入力欄の値から打ち込まれた名前を取り出す。候補を出す条件を満たさなければ null */
export function parseQuery(value, caret, end) {
  return skillToken(value, caret, end)?.query ?? null;
}

export function skillToken(value, caret = String(value ?? "").length, end = caret) {
  const text = String(value ?? "");
  if (caret !== end || caret < 0 || caret > text.length) return null;
  const start = text.lastIndexOf("/", caret - 1);
  if (start < 0 || start >= caret) return null;
  if (start && !/[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}（(「『、。，,]/u.test(text[start - 1])) return null;
  const query = text.slice(start + 1, caret);
  if (!/^[\p{L}\p{N}_.:-]*$/u.test(query)) return null;
  const tail = /^[\p{L}\p{N}_.:-]*/u.exec(text.slice(caret))[0];
  const finish = caret + tail.length;
  if (text[finish] === "/" || text[finish] === "\\") return null;
  return { query, start, end: finish };
}

/** 一致した文字の範囲（青くする場所）。無ければ空 */
export function matchRange(text, q) {
  const needle = String(q ?? "").toLowerCase();
  if (!needle) return [];
  const at = String(text ?? "").toLowerCase().indexOf(needle);
  return at < 0 ? [] : [at, at + needle.length];
}

/**
 * 名前と説明の部分一致。名前の前方一致 → 名前の部分一致 → 説明だけの一致、の順。
 * 同じ順位の中は元の並び（core が名前順で返す）を保つ。
 */
export function filterSkills(skills, q) {
  const needle = String(q ?? "").toLowerCase();
  const rank = (s) => {
    const name = String(s.name ?? "").toLowerCase();
    if (!needle) return 0;
    if (name.startsWith(needle)) return 0;
    if (name.includes(needle)) return 1;
    return 2;
  };
  return (skills ?? [])
    .filter((s) => !needle
      || String(s.name ?? "").toLowerCase().includes(needle)
      || String(s.description ?? "").toLowerCase().includes(needle))
    .map((s, i) => ({ s, rank: rank(s), i }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.s);
}

/** 読み終わった印（✓）。会話の ToDo の完了の ✓（web/session-todo.mjs）と同じ形・描き方。14 の箱 */
function okMark() {
  const span = el("span", "sk-ok");
  span.setAttribute("aria-hidden", "true");
  setMark(span, "done");
  return span;
}

const rowKey = (s) => (s.command ? "c:" : "s:") + s.name;

/**
 * @param {object} o
 * @param {HTMLElement} o.input 入力欄（textarea と同じ窓口を持つ編集欄。value・selectionStart / End・setRangeText）
 * @param {HTMLElement} o.list 候補の ul（.clist）
 * @param {HTMLElement} [o.hint] 引数の書き方を出す場所
 * @param {(cwd:string, backend?:string, options?:{current:() => boolean}) => Promise<Array<object>>|AsyncIterable<{from:number, skills:object[], read:number, total:number, done:boolean}>} o.load
 *   候補を取りに行く（cwd は今の作業ディレクトリ、backend は対象エージェント）。配列を返す（全部が一度に届く）か、
 *   読めた分から順に返すイテレーター（options.current は、この読み込みがまだ要るか。替わった・閉じたら false で、続きを呼ばないために使う。from が 0 なら持っている分を捨てて置き換える。そうでなければ from 件目からの続き。read / total は棒の割合）
 * @param {() => string} [o.cwd] 今の作業ディレクトリ
 * @param {() => string} [o.backend] 対象エージェント（省略時はエージェントを絞らない）
 * @param {() => number} [o.now] 取得した時刻の測り方（テストのためだけに差し替えられる）
 * @param {string} [o.idPrefix] 候補の行の id の頭（入力欄ごとに違える）
 * @param {boolean} [o.compact] 先頭に会話を圧縮する /compact の行を足すか（会話を持つ入力欄だけ。既定は足す）
 * @param {(key:string) => Node|string|null} [o.headLabel] 見出しの「スキル」の代わりに出すもの（取れた候補の元の key を渡す。例: 「Owl のスキル · パス」）
 * @param {(skill:object) => Node|null} [o.badge] 行の先頭（名前の前）に足すもの（例: そのスキルを持つ bot の顔）
 * @param {{showAfter?:number, fade?:number, barHold?:number, okHold?:number}} [o.timing] 待ちの印を出すまで・薄れる時間・棒と ✓ を残す時間（ms。テストのためだけに差し替えられる）
 * @param {{setTimeout:(fn:() => void, ms:number) => unknown, clearTimeout:(h:unknown) => void}} [o.clock] 待ち（印・間引き・閉じる遅れ）の時計（テストのためだけに、手で進める時計へ差し替えられる。既定は setTimeout）
 */
export function setupSlashSkills({ input, list, hint, load, cwd = () => "", backend = () => "", canCompact = () => true, compactNote = () => "", now = () => Date.now(), off = () => false, idPrefix = "slash-option", compact = true, headLabel = () => null, badge = () => null, timing = {}, clock = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h) } }) {
  // 同じ作業ディレクトリ・エージェントなら使い回す。ただし古くなったら取り直す（編集中に足したスキルを拾う）
  const FRESH_MS = 60_000;
  // 待ちの印は 150ms 経ってから出す（それまでに揃えば一度も出さない）。揃ったら、語は --dur で薄れ、棒は満ちてから、✓ は少し見せてから薄れる。
  // 読み上げ（見えない role="status"）の件数の更新は announce ms ごとに 1 回まで。失敗したあとの取り直しは retry ms 経ってから（打つたびに取り直さない）
  const T = { showAfter: 150, fade: 240, barHold: 450, okHold: 900, announce: 1500, retry: 2000, ...timing };

  let skills = [], skillsKey = null, skillsAt = 0;
  let run = null, serial = 0;          // 今の読み込み。{ key, got, read, total, done, reopen, shown }
  let fin = null;                      // 揃った直後の印の薄れ方 { mark, words, bar }
  let failed = false, headVersion = 0;
  let failedKey = null, failedAt = 0;  // 最後に失敗した場所と時刻（失敗は一覧を「読めた」と見なさない。次に開いたとき取り直す）
  let announcing = null;               // 読み上げの更新の待ち（間引き）
  let items = [], activeKey = null, chosen = null, lastQ = null;
  let inside = false, lockH = null, blurTimer = null;
  const nodes = new Map();             // 行の key → 要素（出ている行は作り直さず、並べ替えと更新だけ）
  const timers = new Set();
  const later = (fn, ms) => { const h = clock.setTimeout(() => { timers.delete(h); fn(); }, ms); timers.add(h); return h; };
  const cancelBlur = () => { if (blurTimer != null) { clock.clearTimeout(blurTimer); blurTimer = null; } };
  const clearTimers = () => { for (const h of timers) clock.clearTimeout(h); timers.clear(); announcing = null; cancelBlur(); };

  // 目に見えない読み上げの場所（読み込み中と、読めた件数）。一覧のすぐ後ろに置く
  const speaker = el("div", "visually-hidden");
  speaker.setAttribute("role", "status");
  list.after?.(speaker);
  const say = (text) => { if (speaker.textContent !== text) speaker.textContent = text; };

  const token = () => skillToken(input.value, input.selectionStart, input.selectionEnd);
  const query = () => token()?.query ?? null;

  // 開いているか。隠す動きの間は hidden がまだ外れているので、自分で持つ（開いている間だけ true）
  let opened = !list.hidden, pendingClear = false;
  const isOpen = () => opened;
  /** 一覧の中身を空にする。閉じる動きが終わるまで残す（薄くなる間、中身が消えて空の箱にならないように）。開き直すときは先に済ませる */
  const clearList = () => {
    pendingClear = false;
    list.replaceChildren();
    list.classList?.remove("scrolled", "sk-stuck");
    nodes.clear();
  };
  const showList = () => {
    if (opened) return;
    if (pendingClear) clearList();
    opened = true;
    show(list, { kind: "fast" });
  };
  const cwdVal = () => String(cwd() ?? "").trim();
  const backendVal = () => String(backend() ?? "").trim();
  const cacheKey = () => { const c = cwdVal(), b = backendVal(); return b ? `${c}\0${b}` : c; };
  const loading = () => Boolean(run && !run.done);

  // 候補の位置決めに使う入力欄の箱（.cbox）。list は開くときに浮く層（dialog または body）へ移すので、最初の親を控えておく
  const anchor = list.parentElement ?? null;
  const GAP_PX = 6;
  const TOP_MARGIN_PX = 8;
  const MAX_HEIGHT_PX = 312;
  const layerOf = () => anchor?.closest?.("dialog") ?? list.ownerDocument?.body ?? null;
  const mountLayer = () => {
    const layer = layerOf();
    if (layer && list.parentNode !== layer) layer.append(list);
  };

  // 候補は入力欄の箱（.cbox）のすぐ上に浮かせる。祖先の overflow で切れないよう浮く層へ移し、
  // 画面座標で箱の左右端と上端に合わせる。上に残っている高さまでにして、画面の外へ出さない
  // （「次のターンから適用」の帯が出ていても、その上に重ねる）
  const fit = () => {
    mountLayer();
    const r = anchor?.getBoundingClientRect?.();
    if (!r || !Number.isFinite(r.top)) return;
    if (r.width <= 0 && r.height <= 0) { if (isOpen()) close(); return; }
    const docEl = list.ownerDocument?.documentElement;
    const vh = globalThis.innerHeight || docEl?.clientHeight || 0;
    const vw = globalThis.innerWidth || docEl?.clientWidth || 0;
    if (r.width > 0 && vh > 0) {
      const width = vw > 0 ? Math.min(r.width, Math.max(0, vw - r.left)) : r.width;
      list.style.left = `${r.left}px`;
      list.style.width = `${width}px`;
      list.style.bottom = `${vh - r.top + GAP_PX}px`;
    }
    list.style.maxHeight = `${Math.max(0, Math.min(MAX_HEIGHT_PX, Math.round(r.top - GAP_PX - TOP_MARGIN_PX)))}px`;
  };

  /** 見出しが上の端に留まっている（下に行が潜っている）間だけ .sk-stuck を付ける。自然な位置では見出しの影が前の行にかぶらない */
  const syncStuck = () => {
    const head = list.querySelector?.(".head.sk-pin");
    const pad = parseFloat(globalThis.getComputedStyle?.(list)?.paddingTop) || 0;
    const stuck = Boolean(head) && list.scrollTop > 0 && head.offsetTop - list.scrollTop <= pad + 0.5;
    list.classList.toggle("sk-stuck", stuck);
  };
  const unlock = () => { lockH = null; list.style.height = ""; };
  const close = () => {
    if (!isOpen()) return;
    opened = false;
    pendingClear = true;
    const hiding = hide(list, { kind: "fast" });
    if (list.hidden) clearList(); else hiding.then(() => { if (pendingClear) clearList(); });
    list.removeAttribute?.("aria-busy");
    items = [];
    lastQ = null;
    unlock();
    input.removeAttribute("aria-activedescendant");
  };

  const parts = (text, q) => {
    const [a = 0, b = 0] = matchRange(text, q);
    // 一致が無ければ全体を 1 つ、あれば 前・一致（太字）・後 の 3 つ
    const cuts = a || b ? [["span", 0, a], ["b", a, b], ["span", b, undefined]] : [["span", 0, undefined]];
    return cuts.map(([tag, x, y]) => el(tag, null, text.slice(x, y)));
  };

  // ---- 並べる候補
  // 読み込み中は届いた分（古い一覧を見せている開き直しの間は古い一覧のまま）
  const live = () => (loading() && !run.reopen ? run.got : skills);
  const commandRow = () => ({ name: "compact", command: true, from: "", description: t("compaction.compact") });
  const pool = () => [...(compact ? [commandRow()] : []), ...live()];
  /** 打ち直した（開いた）とき: 順位で並べ直し、指す行を先頭に戻す。届いた分は、次に打つまでこの並びの末尾へ足すだけ */
  const resort = (q) => {
    items = filterSkills(pool(), q);
    lastQ = q;
    activeKey = items[0] ? rowKey(items[0]) : null;
  };
  const activeIndex = () => { const i = items.findIndex((s) => rowKey(s) === activeKey); return i < 0 ? 0 : i; };

  // ---- 待ちの印（見出しの弧と語・上の端の棒）
  const status = () => {
    if (loading()) {
      if (!run.shown) return null;
      return { mark: "run", words: run.reopen ? null : "on", bar: "on", p: run.total > 0 ? Math.min(1, run.read / run.total) : 0 };
    }
    return fin && (fin.mark || fin.words || fin.bar) ? { ...fin, p: 1 } : null;
  };

  // ---- 行
  const rows = () => {
    const st = status();
    const out = [];
    if (st?.bar) out.push({ key: "prog", type: "prog", st });
    const nSk = items.filter((s) => !s.command).length;
    const hasCmd = items.some((s) => s.command);
    // スキルの組の見出しは件数付き（コマンドの組ができる前と同じ形）。待っている間は印を持つ（一覧の中で留める）
    const skHead = { key: "head-sk", type: "skHead", n: nSk, st };
    if (hasCmd) out.push({ key: "head-cmd", type: "cmdHead" });
    else if (items.length || !failed) out.push(skHead);
    const seen = new Set();
    items.forEach((s, i) => {
      const key = rowKey(s);
      if (seen.has(key)) return;
      seen.add(key);
      if (!s.command && i > 0 && items[i - 1]?.command) out.push(skHead);
      out.push({ key, type: "it", s, i });
    });
    if (hasCmd && !nSk && st) out.push(skHead);
    if (failed) out.push({ key: "none", type: "none", text: t("composer.skills.failed") });
    else if (!items.length && !loading()) out.push({ key: "none", type: "none", text: t("composer.skills.none") });
    return out;
  };

  const make = (r) => {
    if (r.type === "prog") {
      const li = el("li", "sk-prog");
      li.setAttribute("aria-hidden", "true");
      li.append(el("i"));   // 満ちる部分は i::after（--p）
      return li;
    }
    if (r.type === "cmdHead") { const li = el("li", "head", t("compaction.commandGroup")); li.setAttribute("role", "presentation"); return li; }
    if (r.type === "skHead") {
      const li = el("li", "head");
      li.setAttribute("role", "presentation");
      const label = headLabel(run?.key ?? skillsKey);
      li.append(label == null ? el("span", null, t("chat.composer.skills")) : typeof label === "string" ? el("span", "lead", label) : label);
      li._st = el("span", "sk-st");
      li._n = el("span", "n", "");
      li.append(li._st, li._n);
      return li;
    }
    if (r.type === "none") { const li = el("li", "none", r.text); li.setAttribute("role", "presentation"); return li; }
    const s = r.s, li = el("li", "it");
    li.setAttribute("role", "option");
    if (s.command && !canCompact()) li.setAttribute("aria-disabled", "true");
    const name = el("span", "name");
    const face = s.command ? null : badge(s);
    if (face) name.append(face);
    name.append(el("span", null, "/"), ...parts(s.name, lastQ ?? ""));
    if (s.hint) name.append(el("span", "args", s.hint));
    li.append(name, el("span", "from", s.from ?? ""));
    li.append(el("span", "desc", s.command && !canCompact() ? compactNote() : s.description ?? ""));
    // click だと blur が先に走る。mousedown で取る（combo と同じ）。行の並びは変わるので、名前で引く
    li.onmousedown = (e) => { e.preventDefault(); commit(items.findIndex((x) => rowKey(x) === r.key)); };
    return li;
  };

  const sigOf = (r) => {
    if (r.type === "it") return `it:${lastQ ?? ""}:${r.s.command && !canCompact()}:${r.s.description ?? ""}:${r.s.from ?? ""}`;
    if (r.type === "skHead") return `head:${run?.key ?? skillsKey}:${headVersion}`;
    if (r.type === "none") return `none:${r.text}`;
    return r.type === "prog" ? "prog" : "cmd";
  };

  /** 見出しの弧・語・✓ と件数 */
  const updateHead = (li, r, animate) => {
    const v = String(r.n), was = li._n.textContent;
    if (was !== v) {
      li._n.textContent = v;
      if (animate && was !== "") { li._n.classList.remove("bump"); li._n.classList.add("bump"); }
    }
    const st = r.st;
    li.classList.toggle("sk-pin", Boolean(st));
    // 印: 回る弧 → ✓（描く）→ 薄れる → 外す
    const kind = st?.mark === "run" ? "run" : st?.mark ? "ok" : null;
    let mk = li._mk;
    if (!kind) { mk?.remove(); li._mk = mk = null; }
    else {
      if (!mk || mk.dataset.kind !== kind) {
        const next = kind === "run" ? runMark(t("common.loading")) : okMark();
        next.classList.add("sk-mk");
        next.dataset.kind = kind;
        if (kind === "run") next.setAttribute("aria-label", t("common.loading"));
        if (mk) mk.replaceWith(next); else li._st.prepend(next);
        li._mk = mk = next;
      }
      mk.classList.toggle("out", st.mark === "out");
    }
    li._w?.remove();
    li._w = null;
  };

  const paint = () => {
    const rs = rows();
    const animate = nodes.size > 0;
    const keep = new Set(rs.map((r) => r.key));
    for (const [k, n] of nodes) if (!keep.has(k)) { n.remove(); nodes.delete(k); }
    const at = activeIndex();
    rs.forEach((r, i) => {
      let n = nodes.get(r.key);
      const isNew = !n;
      if (n && n._sig !== sigOf(r)) { n.remove(); n = null; }   // 打った字・説明が変わった行は作り直す（出方は付けない）
      if (!n) { n = make(r); n._sig = sigOf(r); nodes.set(r.key, n); }
      if (list.children[i] !== n) list.insertBefore(n, list.children[i] ?? null);
      if (r.type === "it") {
        const on = r.i === at;
        n.id = `${idPrefix}-${r.i}`;
        n.classList.toggle("on", on);
        n.setAttribute("aria-selected", String(on));
        // 届いた行は下から浮かんで出る（動きを減らす設定では出すだけ）。読み込み中に足されたものだけ
        if (isNew && animate && loading()) {
          n.classList.add("sk-arrive");
          n.addEventListener?.("animationend", () => n.classList.remove("sk-arrive"), { once: true });
        }
      }
      if (r.type === "skHead") updateHead(n, r, animate);
      if (r.type === "prog") {
        n.style.setProperty("--p", String(r.st.bar === "on" ? r.st.p : 1));
        n.classList.toggle("out", r.st.bar === "out");
      }
    });
    while (list.children.length > rs.length) list.children[list.children.length - 1].remove();
    fit();
    showList();
    list.setAttribute?.("aria-busy", String(loading()));
    syncStuck();
    // マウスが上に乗っている間は、読み込みで行が増えても一覧の高さを変えない（指している行が動かない）
    if (inside && (loading() || status()) && lockH == null && Number.isFinite(list.offsetHeight)) lockH = list.offsetHeight;
    if (lockH != null) list.style.height = `${lockH}px`;
    input.removeAttribute("aria-activedescendant");
    if (items.length) input.setAttribute("aria-activedescendant", `${idPrefix}-${at}`);
  };

  /** 読み込みの進みで描き直す（開いていて、入力に「/名前」がある間だけ） */
  const repaint = () => {
    if (!isOpen()) return;
    if (lastQ === null || query() === null) return close();
    paint();
  };

  const open = (q) => {
    resort(q);
    unlock();                           // 打ち直した（開いた）: 高さの固定は解いて、並べ直した高さから固定し直す
    fit();
    showList();
    if (list.scrollTop) list.scrollTop = 0;
    paint();
  };

  // ---- 読み込み
  const startFin = (r) => {
    const mine = { mark: "ok", words: r.reopen ? null : "out", bar: "full" };
    fin = mine;
    const step = (ms, fn) => later(() => { if (fin === mine) { fn(); repaint(); } }, ms);
    step(T.fade, () => { mine.words = null; });
    step(T.barHold, () => { mine.bar = "out"; });
    step(T.barHold + T.fade, () => { mine.bar = null; });
    step(T.okHold, () => { mine.mark = "out"; });
    step(T.okHold + T.fade, () => { mine.mark = null; });
  };

  /** 見えている一覧を、読めた分と打った語から組み直す。指している行は名前で保つ（無くなったら先頭） */
  const refilter = () => {
    const keep = activeKey;
    items = filterSkills(pool(), lastQ);
    activeKey = items.some((s) => rowKey(s) === keep) ? keep : items[0] ? rowKey(items[0]) : null;
  };

  const finish = (r) => {
    r.done = true;
    r.read = r.total;
    skills = r.got;
    skillsKey = r.key;
    skillsAt = now();
    headVersion++;
    failed = false;
    failedKey = null;
    // 古い一覧を見せていた（開き直し）: 新しい一覧に差し替える
    if (r.reopen && isOpen() && lastQ !== null) refilter();
    if (r.shown) startFin(r);
    if (announcing != null) { clock.clearTimeout(announcing); timers.delete(announcing); announcing = null; }
    if (r.shown && !r.reopen) say(t("composer.skills.loadedLive", { n: r.got.length }));
    repaint();
  };

  const fail = (r) => {
    r.done = true;
    // 失敗は「読めた」ことにしない（部分の一覧は見せるが、次に開いたとき取り直す。打つたびに取り直さないよう、retry の間は待つ）
    failedKey = r.key;
    failedAt = now();
    failed = !r.reopen;
    if (!r.reopen) { skills = r.got; skillsKey = null; }
    fin = null;
    if (announcing != null) { clock.clearTimeout(announcing); timers.delete(announcing); announcing = null; }
    say(failed ? t("composer.skills.failed") : "");
    repaint();
  };

  const receive = (r, chunk) => {
    if (run !== r) return;
    const had = r.got.length;
    const from = Number.isInteger(chunk.from) && chunk.from >= 0 ? chunk.from : had;
    const added = Array.isArray(chunk.skills) ? chunk.skills : [];
    r.got = from === 0 ? added.slice() : r.got.slice(0, from).concat(added);
    r.read = Number(chunk.read) || 0;
    r.total = Number(chunk.total) || 0;
    // 見えている一覧は、いつも「読めた分を、打った語で絞って並べた」ものと同じ。語が空なら末尾に足すだけで行は動かず、
    // 語があるときは、後から届いたよい一致が上に入ってよい
    if (!r.reopen && isOpen() && lastQ !== null) refilter();
    if (chunk.done) return finish(r);
    // 読み上げの件数は間引く（届くたびには読まない）
    if (r.shown && !r.reopen && announcing == null) {
      announcing = later(() => { announcing = null; if (run === r && !r.done) say(t("composer.skills.loadedLive", { n: r.got.length })); }, T.announce);
    }
    repaint();
  };

  async function consume(r, source) {
    try {
      const got = await source;
      if (got && typeof got[Symbol.asyncIterator] === "function") {
        for await (const chunk of got) {
          if (run !== r) return;
          receive(r, chunk);
        }
        if (run === r && !r.done) receive(r, { from: r.got.length, skills: [], read: r.total, total: r.total, done: true });
      } else {
        if (run !== r) return;
        const all = Array.isArray(got) ? got : [];
        receive(r, { from: 0, skills: all, read: all.length, total: all.length, done: true });
      }
    } catch {
      if (run === r) fail(r);
    }
  }

  /** 候補を取りに行く。同じ作業ディレクトリ・エージェントの新しい結果があれば使う */
  function ensure(key, c, b, q) {
    clearTimers();
    fin = null;
    failed = false;
    const reopen = skillsKey === key;   // 古くなった一覧が手元にある: すぐ出し、裏で読み直して揃ったら差し替える
    if (!reopen) { skills = []; skillsKey = null; }
    say("");
    const r = { key, got: [], read: 0, total: 0, done: false, reopen, shown: false, id: ++serial };
    run = r;
    open(q);
    later(() => {
      if (run !== r || r.done) return;
      r.shown = true;
      if (!r.reopen) say(t("composer.skills.loadingLive"));
      repaint();
    }, T.showAfter);
    // current: 画面が別の場所・閉じるに替わったら、受け取る側が探索の続きを呼ばないようにする（要らない探索を始めさせない）
    const opt = { current: () => run === r };
    consume(r, (async () => (b ? load(c, b, opt) : load(c, undefined, opt)))());
  }

  const commit = (i) => {
    const s = items[i];
    const at = token();
    if (!s || !at) return close();
    if (s.command && !canCompact()) return close();
    const suffix = input.value.slice(at.end);
    const insertion = `/${s.name}` + (s.command || /^\s/.test(suffix) ? "" : " ");
    // 編集欄（web/md-editor.mjs）では、行の書式を壊さないよう token の範囲だけを置き換える
    if (typeof input.setRangeText === "function") input.setRangeText(insertion, at.start, at.end, "end");
    else input.value = input.value.slice(0, at.start) + insertion + suffix;
    const caret = at.start + insertion.length + (/^\s/.test(suffix) ? 1 : 0);
    chosen = { value: input.value };
    if (hint) hint.textContent = s.hint ? t("composer.skills.args", { hint: s.hint }) : "";
    close();
    input.focus?.();
    input.setSelectionRange?.(caret, caret);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  /** 入力が変わったら候補の出し入れと、選んだ直後の引数ヒントの後始末 */
  const sync = () => {
    cancelBlur();
    // 入力欄がシェルの形の間は出さない（web/shell-composer.mjs。`/` はパスの一部）
    const q = off() ? null : query();
    if (q === null) return close();
    const c = cwdVal(), b = backendVal(), key = cacheKey();
    const readingHere = loading() && run.key === key;
    // 失敗したばかりの場所は、少し待つ（打つたびに取り直さない）。それ以外で、手元に無い・古いなら取りに行く
    const justFailed = failedKey === key && now() - failedAt < T.retry;
    if (!readingHere && !justFailed && (skillsKey !== key || now() - skillsAt >= FRESH_MS)) return ensure(key, c, b, q);
    // 同じ語のまま（カーソルだけ動いた）: 並びも指している行も変えない
    if (isOpen() && q === lastQ) return;
    open(q);
  };

  input.addEventListener("input", () => {
    if (chosen && chosen.value !== input.value) {
      chosen = null;
      if (hint) hint.textContent = "";
    }
    sync();
  });
  input.addEventListener("focus", sync);
  input.addEventListener("click", sync);
  input.addEventListener("keyup", e => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) sync();
  });
  input.addEventListener("blur", () => { cancelBlur(); blurTimer = clock.setTimeout(() => { blurTimer = null; close(); }, 120); });
  // 一覧の上端の棒の下地は、スクロールしている間だけ濃くする（行の字が棒のすぐ下でぶつ切りに見えないように）
  list.addEventListener?.("scroll", () => { list.classList.toggle("scrolled", list.scrollTop > 0); syncStuck(); }, { passive: true });
  // マウスが乗っている間は一覧の高さを固定する（読み込みで行が増えても、指している行が動かない）。離れる・打ち直すと解く
  list.addEventListener?.("pointerenter", () => {
    inside = true;
    if (isOpen() && (loading() || status()) && Number.isFinite(list.offsetHeight)) { lockH = list.offsetHeight; list.style.height = `${lockH}px`; }
  });
  list.addEventListener?.("pointerleave", () => { inside = false; if (lockH != null) unlock(); });
  // 入力欄が伸びる・キーボードで画面が低くなる・帯が出る・スクロールや開閉で動く、で座標と上に残る高さが変わる
  const onMove = () => { if (isOpen()) fit(); };
  const doc = list.ownerDocument;
  globalThis.addEventListener?.("resize", onMove);
  doc?.addEventListener?.("scroll", onMove, { capture: true, passive: true });
  doc?.addEventListener?.("transitionend", onMove, true);
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(onMove) : null;
  if (anchor) resize?.observe(anchor);
  if (anchor?.parentElement) resize?.observe(anchor.parentElement);

  /** 候補が開いている間のキーを取る。取ったら true（呼び出し側は以降を処理しない） */
  const keydown = (e) => {
    if (isComposingKey(e)) return false;
    if (e.ctrlKey || e.metaKey || e.altKey) return false;   // Ctrl+Enter は送信のまま
    if (!isOpen()) return false;
    const q = query();
    if (q === null) { close(); return false; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return true;
      const next = (activeIndex() + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      activeKey = rowKey(items[next]);
      paint();
      nodes.get(activeKey)?.scrollIntoView?.({ block: "nearest" });
      return true;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      if (!items.length) return false;
      e.preventDefault();
      commit(activeIndex());
      return true;
    }
    if (e.key === "Escape") { e.preventDefault(); close(); return true; }
    return false;
  };

  return { keydown, close, isOpen, destroy() {
    globalThis.removeEventListener?.("resize", onMove);
    doc?.removeEventListener?.("scroll", onMove, true);
    doc?.removeEventListener?.("transitionend", onMove, true);
    resize?.disconnect();
    clearTimers();
    run = null;
    close();
    if (anchor && list.parentNode && list.parentNode !== anchor) list.remove?.();
    speaker.remove?.();
  } };
}
