import { isComposingKey } from "./keyboard.mjs";
import { el, svgEl } from "./dom.mjs";
import { t } from "./i18n.mjs";
import { runMark } from "./arc.mjs";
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
  const svg = svgEl("svg", { viewBox: "0 0 14 14" });
  svg.append(svgEl("path", { pathLength: 1, d: "M2.8 7.5l2.7 2.7 5.7-6.3" }));
  span.append(svg);
  return span;
}

const rowKey = (s) => (s.command ? "c:" : "s:") + s.name;

/**
 * @param {object} o
 * @param {HTMLElement} o.input 入力欄（textarea と同じ窓口を持つ編集欄。value・selectionStart / End・setRangeText）
 * @param {HTMLElement} o.list 候補の ul（.clist）
 * @param {HTMLElement} [o.hint] 引数の書き方を出す場所
 * @param {(cwd:string, backend?:string) => Promise<Array<object>>|AsyncIterable<{from:number, skills:object[], read:number, total:number, done:boolean}>} o.load
 *   候補を取りに行く（cwd は今の作業ディレクトリ、backend は対象エージェント）。配列を返す（全部が一度に届く）か、
 *   読めた分から順に返すイテレーター（from が 0 なら持っている分を捨てて置き換える。そうでなければ from 件目からの続き。read / total は棒の割合）
 * @param {() => string} [o.cwd] 今の作業ディレクトリ
 * @param {() => string} [o.backend] 対象エージェント（省略時はエージェントを絞らない）
 * @param {() => number} [o.now] 取得した時刻の測り方（テストのためだけに差し替えられる）
 * @param {string} [o.idPrefix] 候補の行の id の頭（入力欄ごとに違える）
 * @param {boolean} [o.compact] 先頭に会話を圧縮する /compact の行を足すか（会話を持つ入力欄だけ。既定は足す）
 * @param {(key:string) => Node|string|null} [o.headLabel] 見出しの「スキル」の代わりに出すもの（取れた候補の元の key を渡す。例: 「Owl のスキル · パス」）
 * @param {(skill:object) => Node|null} [o.badge] 行の先頭（名前の前）に足すもの（例: そのスキルを持つ bot の顔）
 * @param {{showAfter?:number, fade?:number, barHold?:number, okHold?:number}} [o.timing] 待ちの印を出すまで・薄れる時間・棒と ✓ を残す時間（ms。テストのためだけに差し替えられる）
 */
export function setupSlashSkills({ input, list, hint, load, cwd = () => "", backend = () => "", canCompact = () => true, compactNote = () => "", now = () => Date.now(), off = () => false, idPrefix = "slash-option", compact = true, headLabel = () => null, badge = () => null, timing = {} }) {
  // 同じ作業ディレクトリ・エージェントなら使い回す。ただし古くなったら取り直す（編集中に足したスキルを拾う）
  const FRESH_MS = 60_000;
  // 待ちの印は 150ms 経ってから出す（それまでに揃えば一度も出さない）。揃ったら、語は --dur で薄れ、棒は満ちてから、✓ は少し見せてから薄れる
  const T = { showAfter: 150, fade: 240, barHold: 450, okHold: 900, ...timing };

  let skills = [], skillsKey = null, skillsAt = 0;
  let run = null, serial = 0;          // 今の読み込み。{ key, got, read, total, done, reopen, shown }
  let fin = null;                      // 揃った直後の印の薄れ方 { mark, words, bar }
  let failed = false, headVersion = 0;
  let items = [], activeKey = null, chosen = null, lastQ = null;
  let inside = false, lockH = null;
  const nodes = new Map();             // 行の key → 要素（出ている行は作り直さず、並べ替えと更新だけ）
  const timers = new Set();
  const later = (fn, ms) => { const h = setTimeout(() => { timers.delete(h); fn(); }, ms); timers.add(h); };
  const clearTimers = () => { for (const h of timers) clearTimeout(h); timers.clear(); };

  const token = () => skillToken(input.value, input.selectionStart, input.selectionEnd);
  const query = () => token()?.query ?? null;

  const isOpen = () => !list.hidden;
  const cwdVal = () => String(cwd() ?? "").trim();
  const backendVal = () => String(backend() ?? "").trim();
  const cacheKey = () => { const c = cwdVal(), b = backendVal(); return b ? `${c}\0${b}` : c; };
  const loading = () => Boolean(run && !run.done);

  // 候補は入力欄のすぐ上（.cbox）に浮かせる。上に残っている高さまでにして、画面の外へ出さない
  // （「次のターンから適用」の帯が出ていても、その上に重ねる）
  const fit = () => {
    const box = list.parentElement;
    const top = box?.getBoundingClientRect?.().top;
    if (!Number.isFinite(top)) return;
    list.style.maxHeight = `${Math.max(0, Math.min(312, Math.round(top - 8)))}px`;
  };

  const unlock = () => { lockH = null; list.style.height = ""; };
  const close = () => {
    if (!isOpen()) return;
    list.hidden = true;
    list.replaceChildren();
    list.classList?.remove("scrolled");
    nodes.clear();
    items = [];
    lastQ = null;
    unlock();
    input.removeAttribute("aria-activedescendant");
  };

  const parts = (text, q) => {
    const [a, b] = matchRange(text, q);
    if (!a && !b) return [el("span", null, text)];
    return [el("span", null, text.slice(0, a)), el("b", null, text.slice(a, b)), el("span", null, text.slice(b))];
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
      const track = el("i"), fill = el("b");
      track.append(fill);
      li.append(track);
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
    // 語: 「読み込み中…」（光る）→ 薄れる → 外す
    let w = li._w;
    if (!st?.words) { w?.remove(); li._w = null; }
    else {
      if (!w) { w = el("span", "sk-w pending-glint", t("common.loading")); li._st.append(w); li._w = w; }
      w.classList.toggle("out", st.words === "out");
    }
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
    list.hidden = false;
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
    list.hidden = false;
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

  const finish = (r, replaced) => {
    r.done = true;
    r.read = r.total;
    skills = r.got;
    skillsKey = r.key;
    skillsAt = now();
    headVersion++;
    failed = false;
    // 古い一覧を見せていた（開き直し）か、並びが組み直された: 新しい一覧に差し替える。指している行は名前で保つ
    if ((r.reopen || replaced) && isOpen() && lastQ !== null) items = filterSkills(pool(), lastQ);
    if (r.shown) startFin(r);
    repaint();
  };

  const fail = (r) => {
    r.done = true;
    skillsKey = r.key;
    skillsAt = now();
    failed = !r.reopen;
    if (!r.reopen) skills = r.got;
    fin = null;
    repaint();
  };

  const receive = (r, chunk) => {
    if (run !== r) return;
    const had = r.got.length;
    const from = Number.isInteger(chunk.from) && chunk.from >= 0 ? chunk.from : had;
    const added = Array.isArray(chunk.skills) ? chunk.skills : [];
    const replaced = from < had;
    r.got = from === 0 ? added.slice() : r.got.slice(0, from).concat(added);
    r.read = Number(chunk.read) || 0;
    r.total = Number(chunk.total) || 0;
    if (!r.reopen && isOpen() && lastQ !== null) {
      if (replaced || !had) {
        // 最初に届いた分（と、組み直し）は、打った語の順位で並べる。指している行は名前で保つ
        const keep = activeKey;
        items = filterSkills(pool(), lastQ);
        activeKey = items.some((s) => rowKey(s) === keep) ? keep : items[0] ? rowKey(items[0]) : null;
      } else {
        // 続きは、探す順のまま末尾に足す（出ている行は動かさない。並べ直すのは次に打ったとき）
        items = items.concat(filterSkills(added, lastQ));
      }
    }
    if (chunk.done) return finish(r, replaced);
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
    const r = { key, got: [], read: 0, total: 0, done: false, reopen, shown: false, id: ++serial };
    run = r;
    open(q);
    later(() => { if (run === r && !r.done) { r.shown = true; repaint(); } }, T.showAfter);
    consume(r, (async () => (b ? load(c, b) : load(c)))());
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
    // 入力欄がシェルの形の間は出さない（web/shell-composer.mjs。`/` はパスの一部）
    const q = off() ? null : query();
    if (q === null) return close();
    const c = cwdVal(), b = backendVal(), key = cacheKey();
    const readingHere = loading() && run.key === key;
    if (!readingHere && (skillsKey !== key || now() - skillsAt >= FRESH_MS)) return ensure(key, c, b, q);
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
  input.addEventListener("blur", () => { setTimeout(close, 120); });
  // 一覧の上端の棒の下地は、スクロールしている間だけ濃くする（行の字が棒のすぐ下でぶつ切りに見えないように）
  list.addEventListener?.("scroll", () => list.classList.toggle("scrolled", list.scrollTop > 0), { passive: true });
  // マウスが乗っている間は一覧の高さを固定する（読み込みで行が増えても、指している行が動かない）。離れる・打ち直すと解く
  list.addEventListener?.("pointerenter", () => {
    inside = true;
    if (isOpen() && (loading() || status()) && Number.isFinite(list.offsetHeight)) { lockH = list.offsetHeight; list.style.height = `${lockH}px`; }
  });
  list.addEventListener?.("pointerleave", () => { inside = false; if (lockH != null) unlock(); });
  // 入力欄が伸びる・キーボードで画面が低くなる・帯が出る、で上に残る高さが変わる
  const onResize = () => { if (isOpen()) fit(); };
  globalThis.addEventListener?.("resize", onResize);
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null;
  if (list.parentElement) resize?.observe(list.parentElement);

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
    globalThis.removeEventListener?.("resize", onResize);
    resize?.disconnect();
    clearTimers();
    run = null;
    close();
  } };
}
