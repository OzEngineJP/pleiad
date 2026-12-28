// 入力欄の Markdown 文書モデル（DOM を触らない）。
//
// 入力欄（web/md-editor.mjs）は「編集上の 1 行 = 1 ブロック」の編集欄。正本は Markdown の文字列で、この文書モデルとの往復では
// 文字が 1 つも変わらない（docToMarkdown(markdownToDoc(s)) === s）。往復を保つため、ブロックの記号（`## `・`- `・`> `）と、
// インラインの区切り（`**`・`_`・`` ` ``・URL）は捨てずにモデルが持つ。行の入れ子（リスト・引用・項目の中の見出しやコード）は、
// 履歴と同じ CommonMark の構造の解析（web/md-structure.mjs の parseStructure）で読む。入力欄で整えない構造（表・HTML・
// チェック欄・打ち消し線・setext の見出し・横線）は平文の行のまま残す。
//
// ブロック: { kind, marker, runs, raw?, path?, pid?, pad? }
//   kind   'p' | 'h' | 'ul' | 'ol' | 'quote' | 'cont' | 'code' | 'att'
//          cont は項目の中の続きの行（項目の 2 つ目の段落など）。quote は引用の中の段落の行。引用や項目の中の見出し・リスト・コードは
//          h・ul・ol・code で、外側の記号（`> `・字下げ）は marker に含む
//   marker 行頭の記号と字下げ（`## `・`  - `・`3. `・`> > `・`> # `・cont は項目の中身の始まりまでの空白）。p は ''、code は外側の分だけ
//   runs   インラインの並び [{ text, marks: [{ id, t: 'strong'|'em'|'code'|'link', d?, url? }] }]。code の行は印の無い 1 つの run
//   att    添付の 1 行（原子）。raw は送る 1 行（`[添付] パス`）、path は解決済みのパス、pid は送っている途中の仮の ID
//   pad    添付の前後・閉じたコードブロックの後ろに、キャレットを置くために足した空行。空のうちは Markdown に出さない
// 位置: { b: ブロックの添字, v: ブロックの見える文字の中の位置 }（記号・区切りは数えない）。選択は { s, e }（s ≤ e）
//
// 操作はどれも状態 { blocks, sel } を受けて新しい状態を返す（元は変えない）。DOM との結び付けは md-editor.mjs。
import { editingState, textHash } from './md-editing-state.mjs';
import { parseStructure, prefixEnd, containersOf } from './md-structure.mjs';
import { createMatcher, sepBetween, escapeContent, unescapeContent, RE_HR } from './md-rows.mjs';
import { ATTACHMENT_LINE, ATTACHMENT_MARKS, attachmentLine, normalizeAttachmentPath } from './timeline.mjs';

export { attachmentLine, normalizeAttachmentPath };

let markSeq = 0;
export const newMark = (t, props = {}) => ({ id: ++markSeq, t, ...props });
const sameMark = (a, b) => a.id === b.id;
const sameMarks = (a, b) => a.length === b.length && a.every((m, i) => sameMark(m, b[i]));
const commonPrefix = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i].id === b[i].id) i++; return i; };
const clone = (x) => structuredClone(x);

// ------------------------------------------------------------------ runs
export const runsText = (runs) => runs.map(r => r.text).join('');
export const runsLength = (runs) => runs.reduce((n, r) => n + r.text.length, 0);

/** 隣り合って同じ印を持つ run をまとめる（空の run は捨てる） */
export function mergeRuns(runs) {
  const out = [];
  for (const r of runs) {
    if (!r.text) continue;
    const last = out.at(-1);
    if (last && sameMarks(last.marks, r.marks)) last.text += r.text;
    else out.push({ text: r.text, marks: r.marks });
  }
  return out;
}

/** 見える文字の [a, b) を切り出す */
export function sliceRuns(runs, a, b = Infinity) {
  const out = [];
  let at = 0;
  for (const r of runs) {
    const from = Math.max(a - at, 0), to = Math.min(b - at, r.text.length);
    if (to > from) out.push({ text: r.text.slice(from, to), marks: r.marks });
    at += r.text.length;
    if (at >= b) break;
  }
  return out;
}

const plainRun = (text) => (text ? [{ text, marks: [] }] : []);

// ------------------------------------------------------------------ インラインの読み取り
const WORD = /[\p{L}\p{N}]/u;
const PUNCT = /[\\`*_{}\[\]()#+\-.!>~|<]/;

function findCodeClose(s, from, n) {
  let k = from;
  while (k < s.length) {
    if (s[k] !== '`') { k++; continue; }
    let e = k;
    while (s[e] === '`') e++;
    if (e - k === n) return k;
    k = e;
  }
  return -1;
}

/** 太字・斜体の閉じの区切りを探す。コードスパンの中とエスケープは飛ばす。斜体（1 字）は連続 1 つだけ、太字（2 字）は 2 つ以上の連続の頭 */
function findEmphasisClose(s, from, d) {
  const c = d[0], n = d.length;
  let k = from;
  while (k < s.length) {
    const ch = s[k];
    if (ch === '\\') { k += 2; continue; }
    if (ch === '`') {
      let e = k;
      while (s[e] === '`') e++;
      const close = findCodeClose(s, e, e - k);
      k = close >= 0 ? close + (e - k) : e;
      continue;
    }
    if (ch === c) {
      let e = k;
      while (s[e] === c) e++;
      const run = e - k;
      if (n === 1 ? run === 1 : run >= 2) return k;
      k = e;
      continue;
    }
    k++;
  }
  return -1;
}

const LINK = /^\[((?:\\.|[^\[\]\\])+)\]\(([^()\s]+)\)/;

function scan(s, marks, out, depth) {
  let buf = '', i = 0;
  const flush = () => { if (buf) { out.push({ text: buf, marks }); buf = ''; } };
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length && PUNCT.test(s[i + 1])) { buf += c + s[i + 1]; i += 2; continue; }
    if (c === '`') {
      let e = i;
      while (s[e] === '`') e++;
      const n = e - i, close = findCodeClose(s, e, n);
      if (close > e) {
        let content = s.slice(e, close);
        // 中身が ` で始まる・終わるときに足す空白（serializeRuns が同じ条件で足す）
        if (content.length > 2 && content[0] === ' ' && content.at(-1) === ' ' && (content[1] === '`' || content.at(-2) === '`')) content = content.slice(1, -1);
        flush();
        out.push({ text: content, marks: [...marks, newMark('code', { d: s.slice(i, e) })] });
        i = close + n;
        continue;
      }
      buf += s.slice(i, e);
      i = e;
      continue;
    }
    if ((c === '*' || c === '_') && depth < 4) {
      const d = s[i + 1] === c ? c + c : c;
      // 斜体は、開きが別の * のすぐ隣なら読まない（太字が閉じないまま残っている形）
      const open = i + d.length, close = d.length === 2 || s[i + 1] !== c ? findEmphasisClose(s, open, d) : -1;
      const content = close > open ? s.slice(open, close) : '';
      const ok = content && !/^\s|\s$/.test(content)
        && !(c === '_' && ((i > 0 && WORD.test(s[i - 1])) || WORD.test(s[close + d.length] ?? '')));
      if (ok) {
        flush();
        scan(content, [...marks, newMark(d.length === 2 ? 'strong' : 'em', { d })], out, depth + 1);
        i = close + d.length;
        continue;
      }
    }
    if (c === '[' && depth < 4 && s[i - 1] !== '!') {
      const m = LINK.exec(s.slice(i));
      if (m) {
        flush();
        scan(m[1], [...marks, newMark('link', { url: m[2] })], out, depth + 1);
        i += m[0].length;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
}

/** 1 行の中身を run の並びにする。serializeRuns で必ず元の文字に戻る */
export function parseInline(text) {
  const out = [];
  scan(String(text ?? ''), [], out, 0);
  return mergeRuns(out);
}

// ------------------------------------------------------------------ インラインの書き出し
const codeTick = (mark, text) => {
  const used = new Set([...text.matchAll(/`+/g)].map(m => m[0].length));
  let n = Math.max(1, (mark.d ?? '`').length);
  while (used.has(n)) n++;
  return '`'.repeat(n);
};

/**
 * run の並びを Markdown の文字にする。text は文字、after[v]（v 番目の見える文字の直後で閉じの区切りの前）と
 * before[v]（v 番目の見える文字の頭。開きの区切りの後）は、見える位置から文字の位置への写し
 */
export function serializeRunsMapped(runs) {
  const codeText = new Map();
  for (const r of runs) for (const m of r.marks) if (m.t === 'code') codeText.set(m.id, (codeText.get(m.id) ?? '') + r.text);
  const ticks = new Map();
  const padded = (m) => /^`|`$/.test(codeText.get(m.id) ?? '');
  const tickOf = (m) => { if (!ticks.has(m.id)) ticks.set(m.id, codeTick(m, codeText.get(m.id) ?? '')); return ticks.get(m.id); };
  const open = (m) => (m.t === 'strong' || m.t === 'em' ? (m.d ?? (m.t === 'strong' ? '**' : '*')) : m.t === 'code' ? tickOf(m) + (padded(m) ? ' ' : '') : '[');
  const close = (m) => (m.t === 'strong' || m.t === 'em' ? (m.d ?? (m.t === 'strong' ? '**' : '*')) : m.t === 'code' ? (padded(m) ? ' ' : '') + tickOf(m) : `](${m.url ?? ''})`);
  let out = '', stack = [], v = 0;
  const before = [], after = [0];
  for (const r of runs) {
    const p = commonPrefix(stack, r.marks);
    for (let k = stack.length - 1; k >= p; k--) out += close(stack[k]);
    for (let k = p; k < r.marks.length; k++) out += open(r.marks[k]);
    stack = r.marks;
    for (let k = 0; k < r.text.length; k++) {
      before[v] = out.length;
      out += r.text[k];
      after[++v] = out.length;
    }
  }
  for (let k = stack.length - 1; k >= 0; k--) out += close(stack[k]);
  before[v] = out.length;
  return { text: out, before, after };
}

export const serializeRuns = (runs) => serializeRunsMapped(runs).text;

/** [a, b) を Markdown の文字で取り出す（コピー）。全部が範囲に入っている強調・リンクだけ区切りを付ける */
export function sliceRaw(runs, a, b) {
  const extent = new Map();
  let at = 0;
  for (const r of runs) {
    for (const m of r.marks) { const e = extent.get(m.id); if (e) e[1] = at + r.text.length; else extent.set(m.id, [at, at + r.text.length]); }
    at += r.text.length;
  }
  const clipped = sliceRuns(runs, a, b).map(r => ({ text: r.text, marks: r.marks.filter(m => { const e = extent.get(m.id); return e[0] >= a && e[1] <= b; }) }));
  return serializeRuns(mergeRuns(clipped));
}

// ------------------------------------------------------------------ ブロック
export const emptyBlock = (kind = 'p') => ({ kind, marker: '', runs: [] });
export const isEmptyBlock = (b) => b.kind !== 'att' && !runsLength(b.runs);
const isPending = (b) => b.kind === 'att' && !b.path;
/** Markdown に出さないブロック（送っている途中の添付・空の pad） */
const omitted = (b) => (b.pad && isEmptyBlock(b)) || isPending(b);

export function blockRaw(b) {
  if (b.kind === 'att') return b.raw ?? '';
  if (b.kind === 'code') return b.marker + runsText(b.runs);
  return b.marker + serializeRuns(b.runs);
}

/** Enter を押したときだけ箇条書きと見なす行頭の中点（打っただけでは変えない。送る本文は打ったとおり） */
const RE_BULLET_CHAR = /^[・•･][ \t　]*/;
const RE_CHECK = /^\[[ xX]\] ?/;
const CODE_ROLES = new Set(['fence-open', 'code', 'fence-close', 'icode']);

const codeBlock = (line, marker = '') => ({ kind: 'code', marker, runs: plainRun(line) });

// ------------------------------------------------------------------ 行の文字と送る Markdown（編集行だけが構造の正本）
// 行の文字（rowLine）は、行の記号と、頭の空白を除いてエスケープした中身（web/md-rows.mjs の escapeContent。記号の無い字は記号にしない）。
// 送る Markdown は、行の文字を上から並べ、段落の続きとして読まれてしまうところにだけ区切りの空行（sepBetween）を足したもの。
// 行の入れ物（描き方・番号・字下げの操作）も、同じ行の文字を読んだ木（rowTree）で決める。遅延の続きは使わない。
// 読み込んだ Markdown は、どの行も変えないうちは元の文字のまま送る（ブロックの src。遅延の続き・余分な空白・区切りをそのまま残す）

/** 行の文字と、見える位置から文字の位置への写し。位置は base + after[v]（after が無ければ base + v） */
function rowLine(b, plain = false, lead = false) {
  if (b.kind === 'att') { const raw = b.raw ?? ''; return { text: raw, base: 0, after: null, len: raw.length }; }
  if (b.kind === 'code') return { text: b.marker + runsText(b.runs), base: b.marker.length, after: null, len: runsLength(b.runs) };
  const s = serializeRunsMapped(b.runs), len = runsLength(b.runs);
  if (plain) return { text: b.marker + s.text, base: b.marker.length, after: s.after, len };
  // lead: 頭の空白も残す（段落の続きの行だけ。leadLine）
  const k = /^[ \t]*/.exec(s.text)[0].length, keep = lead ? k : 0;
  const e = escapeContent(s.text.slice(k), b.kind, b.marker);
  const after = s.after.map((o) => (o <= k ? Math.min(o, keep) : o - k + keep + (e.esc && o - k > e.p ? 1 : 0)));
  return { text: b.marker + s.text.slice(0, keep) + e.text, base: b.marker.length, after, len };
}

/**
 * 段落の続きの行（手前の段落と同じ入れ物の中で、新しい入れ物を開かない本文・引用の行）は、中身の頭の空白も送る（貼った字の字下げを残す）。
 * CommonMark は段落の続きの行の頭の空白で構造を変えない（字下げのコードは段落を打ち切れない。頭の記号は逃がしてある）。
 * ほかの行の頭の空白は、字下げのコード・項目の中身に読まれるので送らない。A は手前の行まで読んだ結果、prev はその行の文字、L は頭の空白を除いた行の文字。
 * 字のまま送る区切り線・表・setext の下線（行の読み方では段落、履歴では別の物）に関わる行は、頭の空白を送らない
 */
const RE_UNDERLINE = /^(?:=+|-+)[ \t]*$/;
function leadLine(m, A, b, L, prev) {
  if (!A || A.role !== 'para' || prev == null || (b.kind !== 'p' && b.kind !== 'quote') || blankRow(b)) return L;
  const before = prev.slice(A.end).trim(), own = L.text.slice(b.marker.length).trim();
  if (RE_HR.test(before) || RE_UNDERLINE.test(before) || before.includes('|') || RE_UNDERLINE.test(own) || own.includes('|')) return L;
  const K = rowLine(b, false, true);
  if (K.text === L.text) return L;
  for (const t of [L.text, K.text]) {
    const B = m.peek(t, b.kind);
    if (B.role !== 'para' || B.opens || B.kept !== A.path.length || B.path.length !== A.path.length) return L;
  }
  return K;
}

/** 行の文字（memo は WeakMap。ブロックは作った後に書き換えない） */
function lineOf(b, memo, plain) {
  let e = memo?.get(b);
  if (!e || e.plain !== plain) { e = { ...rowLine(b, plain), plain, sig: undefined }; memo?.set(b, e); }
  return e;
}

/** 読み込んだときの行と同じか（src の sig） */
const rowSig = (b) => textHash(`${b.kind}|${b.marker}|${b.kind === 'att' ? b.raw ?? '' : serializeRuns(b.runs)}`);

/** どの行も、読み込んだ Markdown のときのまま（並び・数・中身）なら、その読み込みの src の並び */
function uneditedRows(blocks, memo) {
  let id = null, n = 0, total = 0;
  for (const b of blocks) {
    if (omitted(b)) continue;
    const s = b.src;
    if (!s || (id !== null && s.id !== id) || s.i !== n) return null;
    const e = memo?.get(b);
    const sig = e ? (e.sig ??= rowSig(b)) : rowSig(b);
    if (sig !== s.sig) return null;
    id = s.id; total = s.n; n++;
  }
  return n && n === total ? id : null;
}

const canonical = (path) => path.map((e) => (e.t === 'bq' ? '> ' : ' '.repeat(e.need))).join('');
const kindOfPath = (path) => (!path.length ? 'p' : path.at(-1).t === 'bq' ? 'quote' : 'cont');

/** 行の読み方の結果から行の種類（最後の記号が引用なら引用、その行で始まった項目なら箇条書き・番号、続けた項目なら項目の中の続きの行） */
function kindOfMatch(r) {
  const m = r.marks.at(-1);
  if (!m) return 'p';
  const e = r.path[m.k];
  return e.t === 'bq' ? 'quote' : m.opened ? (e.ordered ? 'ol' : 'ul') : 'cont';
}

/** 字の無い（空白だけの）引用・続きの行・本文の行（Markdown では空行。中身の頭の空白は送らないので、記号は入れ物を続けるだけ） */
const blankRow = (b) => (b.kind === 'p' || b.kind === 'quote' || b.kind === 'cont') && (!runsLength(b.runs) || !/[^ \t]/.test(rowLine(b).text.slice(b.marker.length)));

/**
 * j 番目の行の前に要る区切りの空行（要らなければ null）。A は手前の行まで読んだ結果、n は行の数、text(k)・kind(k)・blank(k) は k 番目の行。
 * 段落の後の空の行の並びは、その頭の 1 行が区切りとして読まれる（markdownToDoc）ので、並びの次の行が同じ区切りを要るなら、
 * 並びの頭にも区切りを足す（足さないと空の行が 1 つ減る）。送るとき・読むとき・整えるときで同じ決まりを使う
 */
function sepBefore(m, A, j, n, text, kind, blank) {
  if (!blank(j)) return sepBetween(A, m.peek(text(j), kind(j)));
  if (!A || (A.role !== 'para' && A.role !== 'att')) return null;
  let k = j + 1;
  while (k < n && blank(k)) k++;
  if (k >= n) return null;
  const s = sepBetween(A, m.peek(text(k), kind(k)));
  return s !== null && s === text(j).trimEnd() ? s : null;
}

/** 行の並びを上から読み、要るところに区切りの空行を足す。emit(item) は行 { bi, line, r } と区切り { sep, r } を 1 つずつ受ける（r は読んだ結果） */
function eachLine(blocks, m, line, emit) {
  const rows = [];
  blocks.forEach((b, i) => { if (!omitted(b)) rows.push(i); });
  const at = (k) => blocks[rows[k]];
  let A = null, prev = null;
  rows.forEach((bi, j) => {
    const b = blocks[bi];
    const sep = sepBefore(m, A, j, rows.length, (k) => line(at(k)).text, (k) => at(k).kind, (k) => blankRow(at(k)));
    if (sep !== null) { A = m.step(sep, 'sep'); prev = sep; emit({ sep, r: A }); }
    const L = leadLine(m, A, b, line(b), prev);
    A = m.step(L.text, b.kind); prev = L.text;
    emit({ bi, line: L, r: A });
  });
}

/**
 * 送る Markdown の行の並び { lines: [{ b, start, raw, base, after, len, sep? }], text, length }。lines は Markdown に出るブロックだけ
 * （sep はその行の前の区切りの空行）。出ないブロック（送っている途中の添付・空の pad）は、次に出るブロックの頭と同じ位置に写る。
 * memo（WeakMap）を渡すと、変わらないブロックの行の文字を使い回す。plain は整形しない平文の欄（エスケープも区切りも足さない）
 */
export function docLayout(blocks, memo = null, { plain = false } = {}) {
  const lines = [];
  let text = '';
  const push = (b, sep, raw, base, after, len) => {
    if (lines.length) text += '\n';
    if (sep !== undefined && lines.length) text += sep + '\n';
    lines.push({ b, start: text.length, raw, base, after, len, ...(sep !== undefined && lines.length ? { sep } : {}) });
    text += raw;
  };
  if (plain) {
    blocks.forEach((b, i) => { if (!omitted(b)) { const L = lineOf(b, memo, true); push(i, undefined, L.text, L.base, L.after, L.len); } });
  } else if (uneditedRows(blocks, memo)) {
    blocks.forEach((b, i) => {
      if (omitted(b)) return;
      const s = b.src, L = lineOf(b, memo, false);
      const after = L.after && b.kind !== 'code' ? serializeRunsMapped(b.runs).after.map((o) => o + (s.esc && o > s.p ? 1 : 0)) : null;
      push(i, s.pre, s.line, Math.min(s.c0, s.line.length), after, L.len);
    });
  } else {
    let sep;
    eachLine(blocks, createMatcher(), (b) => lineOf(b, memo, false), (x) => {
      if (x.sep !== undefined) { sep = x.sep; return; }
      push(x.bi, sep, x.line.text, x.line.base, x.line.after, x.line.len);
      sep = undefined;
    });
  }
  return { lines, text, length: text.length };
}

export function docToMarkdown(blocks, opts = {}) {
  return docLayout(blocks, null, opts).text;
}

export const layoutMarkdown = (layout) => layout.text;

/**
 * 行の入れ物の木（描き方・番号・字下げの操作が使う）。行の文字を上から読んだもので、遅延の続きは無い。
 * { root, lines, info, idx }: lines[行] は送る Markdown の行ごとの情報（区切りの空行も 1 行）、idx[行] はブロックの添字（区切りは null）、
 * info[i] はブロック i の行の情報 { marks: [{ node, at, end, opened }], node, role, at }（Markdown に出ないブロックは null）。
 * 節の形は web/md-structure.mjs と同じ（lineIndent・itemMarker がそのまま使える）
 */
export function rowTree(blocks, memo = null) {
  const m = createMatcher({ tree: true });
  const lines = [], idx = [], info = blocks.map(() => null);
  eachLine(blocks, m, (b) => lineOf(b, memo, false), (x) => {
    lines.push(x.r.info);
    idx.push(x.bi ?? null);
    if (x.bi !== undefined) info[x.bi] = x.r.info;
  });
  return { root: m.root, lines, info, idx };
}

/** 行の入れ物の記号のうち、ブロックの記号（marker）の中に収まるもの（外から内へ）。空行上の幅 0 の項目の続きは、その行が持つ記号ではない */
export const ownMarks = (li, b) => (li ? li.marks.filter((m) => m.end <= b.marker.length && m.end > m.at) : []);

/** 文字の位置 upto の桁（タブは 4 の倍数へ進む） */
function columnOf(text, upto) {
  let c = 0;
  for (let i = 0; i < upto; i++) c = text[i] === '\t' ? c + 4 - (c % 4) : c + 1;
  return c;
}

/** 続きの行の頭: 記号の並びの upto 個目の手前までを写す。項目の記号は同じ幅の空白に（タブは残す）、引用の `>` はそのまま */
export function contPrefix(text, marks, upto = marks.length) {
  let out = '', prev = 0;
  for (let k = 0; k < upto; k++) {
    const m = marks[k], seg = text.slice(prev, m.end);
    if (m.node.t !== 'item') out += seg;
    else {
      const s = seg.replace(/[^\t]/g, ' ');
      // 記号だけで終わる項目（`-`）も、中身の桁まで空ける
      out += m.opened && !s.includes('\t') ? s.padEnd(m.node.markerOffset + m.node.padding) : s;
    }
    prev = m.end;
  }
  return out;
}

/** 記号の並びの k 個目の記号の部分（前の記号の後ろから） */
const segOf = (text, marks, k) => text.slice(marks[k - 1]?.end ?? 0, marks[k].end);

/** 項目の記号の部分の番号を 1 つ進める（箇条書きはそのまま）。後ろに空白が無ければ足す */
function nextItemSeg(seg) {
  const s = seg.replace(/(\d{1,9})([.)])(?=[ \t]*$)/, (_, n, d) => `${Number(n) + 1}${d}`);
  return /[ \t]$/.test(s) ? s : `${s} `;
}

/** 記号の並びの先頭 n 個で始まる続きの行の種類（最後が引用なら引用、項目なら項目の中の続きの行。記号が無ければ段落） */
const contKind = (marks, n) => (n <= 0 ? 'p' : marks[n - 1].node.t === 'bq' ? 'quote' : 'cont');

/**
 * 読み込んだ Markdown の 1 行を、行の候補にする（li は CommonMark で読んだ行の情報。履歴と同じ構造）。
 * 遅延の続きの行は、続けている入れ物の記号を足した行にする（送る文字は元のまま。src）。空行は null（記号は前の行で決める）
 */
function candidate(text, li, { resolve = () => null } = {}) {
  // 空の行（中身の無い項目は、項目の行）
  if (!li || (li.role === 'blank' && !li.marks.some((m) => m.opened && m.node.t === 'item'))) return null;
  const end = prefixEnd(li);
  if (CODE_ROLES.has(li.role)) return { ...codeBlock(text.slice(end), text.slice(0, end)), c0: end };
  const mark = ATTACHMENT_LINE.exec(text.trim());
  if (mark && resolve(mark[1])) return { kind: 'att', marker: '', runs: [], raw: text, path: mark[1], c0: 0 };
  if (li.role === 'heading' && /^[ \t]{0,3}#{1,6}(?:[ \t]+|$)/.test(text.slice(end, li.at))) {
    const head = text.slice(0, li.at);
    return { kind: 'h', marker: /#$/.test(head) ? `${head} ` : head, runs: parseInline(text.slice(li.at)), c0: li.at };
  }
  let marker = text.slice(0, end), kind;
  if (li.role === 'lazy') {
    const own = new Set(li.marks.map((m) => m.node));
    const open = containersOf(li.node).filter((n) => n.t !== 'list');
    for (const n of open) if (!own.has(n)) marker += n.t === 'bq' ? '> ' : ' '.repeat(n.markerOffset + n.padding);
    kind = !open.length ? 'p' : open.at(-1).t === 'bq' ? 'quote' : 'cont';
  } else {
    const m = end ? li.marks.at(-1) : null;
    kind = !m ? 'p' : m.node.t === 'bq' ? 'quote' : m.opened ? (m.node.parent.ordered ? 'ol' : 'ul') : 'cont';
  }
  const rest = text.slice(end), k = /^[ \t]*/.exec(rest)[0].length;
  const u = unescapeContent(rest.slice(k), kind, marker);
  // lead: 段落の続きの行なら中身に残す頭の空白（markdownToDoc が leadLine で決める）
  return { kind, marker, runs: parseInline(u.text), c0: end + k, esc: u.esc, p: u.p, ...(k && (kind === 'p' || kind === 'quote') ? { lead: { runs: parseInline(rest.slice(0, k) + u.text), k } } : {}) };
}

let docSeq = 0;

/**
 * Markdown の文字列 → ブロック。どの行も変えないうちは、docToMarkdown で元の文字に戻る（src）。行の種類と記号は、
 * 履歴と同じ構造の読み方（web/md-structure.mjs）で決め、遅延の続きの行には入れ物の記号を足す。空行の記号は、前の行を読んだ入れ物のうち
 * その空行が続けるもの。行の文字から作り直すと付く区切りの空行（sepBetween）と同じ空行は、行にしない（次の行の src.pre に持つ）
 */
export function markdownToDoc(md, opts = {}) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  if (opts.plain) return ensureShape(lines.map((line) => ({ kind: 'p', marker: '', runs: plainRun(line) })));
  const info = parseStructure(lines).lines;
  const C = lines.map((line, i) => candidate(line, info[i], opts));
  const m = createMatcher(), out = [];
  const textOf = (j) => (C[j] ? rowLine(C[j]).text : lines[j]);
  const kindOf = (j) => C[j]?.kind ?? 'p';
  let P = null, prevText = null, absorbed = false, pre;
  for (let j = 0; j < lines.length; j++) {
    let b = C[j];
    if (!b) {
      if (!absorbed) {
        const sep = sepBefore(m, P, j, lines.length, (k) => (k === j ? lines[j] : textOf(k)), kindOf, (k) => !C[k] || k === j);
        if (sep !== null) { P = m.step(sep, 'sep'); prevText = sep; pre = lines[j]; absorbed = true; continue; }
      }
      const B = m.peek(lines[j], 'p'), marker = canonical(B.path);
      b = { kind: kindOfPath(B.path), marker, runs: [], c0: lines[j].length };
      C[j] = b;
    }
    absorbed = false;
    if (b.lead) {
      const { lead } = b;
      delete b.lead;
      const wide = { ...b, runs: lead.runs }, L = rowLine(wide);
      if (leadLine(m, P, wide, L, prevText) !== L) { b = Object.assign(wide, { c0: b.c0 - lead.k, p: b.p + lead.k }); C[j] = b; }
    }
    b.src = { line: lines[j], c0: b.c0, ...(b.esc ? { esc: true, p: b.p } : {}), ...(pre !== undefined ? { pre } : {}) };
    delete b.c0; delete b.esc; delete b.p;
    pre = undefined;
    prevText = leadLine(m, P, b, rowLine(b), prevText).text;
    P = m.step(prevText, b.kind);
    out.push(b);
  }
  const id = `${Date.now().toString(36)}.${++docSeq}`;
  out.forEach((b, i) => { b.src = { id, i, n: out.length, ...b.src, sig: rowSig(b) }; });
  return ensureShape(out);
}

/** 行 1 つ（前後の行とつながらないもの）をブロックにする */
export function classifyLine(line, opts = {}) {
  const { src, ...b } = markdownToDoc(line, opts).find((x) => !x.pad);
  return b;
}

/** キャレットを置けるように、添付の前後・閉じたコードブロックの後ろに空の pad を足す（Markdown には出ない） */
export function ensureShape(blocks) {
  if (!blocks.length) blocks.push(emptyBlock());
  if (blocks[0].kind === 'att') blocks.unshift({ ...emptyBlock(), pad: true });
  const last = blocks.at(-1);
  if (last.kind === 'att') blocks.push({ ...emptyBlock(), pad: true });
  else if (last.kind === 'code' && rowTree(blocks).info.at(-1)?.role === 'fence-close') blocks.push({ ...emptyBlock(), pad: true });
  return blocks;
}

/**
 * 下書きの付属（行の種類と記号）。行は Markdown から読み直すので読まないが、前の版が読めるように、
 * 記号が行の頭にそのまま書いてある行だけで作る（作れなければ null）
 */
// 行の記号は、送る行に書いた記号（読み込んだまま送る行は、元の字の記号。`>` だけの行の記号は `> ` でなく `>`）
const writtenMarker = (b, l) => (b.kind === 'att' ? '' : l.raw.startsWith(b.marker) ? b.marker : l.raw.slice(0, l.base));
export function snapshotEditing(blocks) {
  const layout = docLayout(blocks);
  return editingState(layout.text, layout.lines.map((l) => ({ at: l.start, kind: blocks[l.b].kind, marker: writtenMarker(blocks[l.b], l), ...(l.sep !== undefined ? { before: l.sep } : {}) })));
}

/** 下書きを読む。行は Markdown だけから読み直す（付属の行の情報は使わない） */
export function restoreEditing(text, saved, opts = {}) {
  return markdownToDoc(text, opts);
}

/** Markdown の文字の範囲 [start, end) を value に置き換えて読み直す（キャレットは置き換えた文字の後ろ） */
export function replaceMarkdownRange(st, value, start, end, opts = {}) {
  const text = docLayout(st.blocks, null, opts).text;
  start = Math.max(0, Math.min(text.length, Math.trunc(start) || 0));
  end = Math.max(start, Math.min(text.length, Math.trunc(end) || 0));
  value = String(value).replace(/\r\n?/g, '\n');
  const blocks = markdownToDoc(text.slice(0, start) + value + text.slice(end), opts);
  const p = offsetToPos(blocks, start + value.length);
  return { blocks, sel: caret(p.b, p.v) };
}

/**
 * replaceMarkdownRange と同じ置き換えで、送っている途中の添付の札を残す。札は Markdown に出ないので、読み直すと消えてしまう
 * （消えると、添付を外したことになって送るのをやめる）。置き換えた範囲の前の札は同じ位置、後ろの札はずらした位置、中の札は置き換えた文の後ろ
 */
export function replaceKeepingPending(st, value, start, end, opts = {}) {
  const next = replaceMarkdownRange(st, value, start, end, opts);
  if (!st.blocks.some(isPending)) return next;
  const old = docLayout(st.blocks, null, opts);
  start = Math.max(0, Math.min(old.length, Math.trunc(start) || 0));
  end = Math.max(start, Math.min(old.length, Math.trunc(end) || 0));
  const length = String(value).replace(/\r\n?/g, '\n').length;
  const { blocks } = next;
  st.blocks.forEach((b, i) => {
    if (!isPending(b)) return;
    const at = old.lines.find((l) => l.b > i)?.start ?? old.length;
    const to = at <= start ? at : at >= end ? at + length - (end - start) : start + length;
    const line = docLayout(blocks, null, opts).lines.find((l) => l.start >= to);
    blocks.splice(line ? line.b : blocks.length, 0, { ...b });
  });
  ensureShape(blocks);
  const p = offsetToPos(blocks, start + length, docLayout(blocks, null, opts));
  return { blocks, sel: caret(p.b, p.v) };
}

// ------------------------------------------------------------------ 話した文の書き込み（音声入力）
/** 字の行（添付と、添付の前後の余白の行でない行） */
const isTextRow = (b) => b.kind !== 'att' && !(b.pad && isEmptyBlock(b));
/** 字の行の中身の控え。添付が出入りしても、届いても変わらない */
export const textSignature = (blocks) => blocks.filter(isTextRow).map(rowSig).join();
/** 送っている途中の添付の札は Markdown に出ず、前後の行がつながって読まれる。読み直すときだけ仮のパスを持たせて行にする */
const SPEECH_ATT = 'speech-att-';

/**
 * st の pos の位置に話した文を書く。差し替えるのは話した所の行だけで、ほかの行と添付は、元のブロックのまま
 * （添付が変わっていなければ録音を始めた文書、変わっていればいまの文書 now）。
 * 話した所は、前後の字の行の数で見つける。添付の上・添付の余白の行で話し始めたら、文は新しい行に入る。
 * keyOf は、届いて仮の ID がパスに替わっても同じ値を返す
 */
export function createSpeech(st, pos, opts = {}, keyOf = (b) => b.pid ?? b.path) {
  const cur = st.blocks[pos.b];
  const alone = cur.kind === 'att' || Boolean(cur.pad && isEmptyBlock(cur));
  const own = alone ? [] : [cur];   // 話す前の、話す所の行
  const opening = alone ? emptyBlock() : cur;   // 話し始めに開いている行
  const column = alone ? 0 : pos.v;
  const head = st.blocks.slice(0, pos.b).filter(isTextRow).length;
  const tail = st.blocks.filter(isTextRow).length - head - own.length;
  const attsOf = (blocks) => blocks.filter((b) => b.kind === 'att');
  const front = new Set(attsOf(st.blocks.slice(0, pos.b)).map(keyOf));
  const initial = attsOf(st.blocks).map(keyOf).join('\n');
  // 話す行の、話した文より前と後ろの字（行の記号・強調の印を含む）
  const line = alone ? null : docLayout(st.blocks, null, opts).lines.find((l) => l.b === pos.b);
  const cut = line ? posToOffset(st.blocks, pos, { lines: [line], length: line.start + line.raw.length }) - line.start : 0;
  const prefix = line?.raw.slice(0, cut) ?? '', suffix = line?.raw.slice(cut) ?? '';

  /** blocks の中の話した所 [from, to)。まだ行が無ければ、話し始める前にあった添付の後ろ（余白の行があれば、その行） */
  function region(blocks) {
    const rows = blocks.flatMap((b, i) => (isTextRow(b) ? [i] : []));
    if (rows.length > head + tail) return [rows[head], rows[rows.length - tail - 1] + 1];
    const isFront = (b) => b?.kind === 'att' && front.has(keyOf(b));
    let i = head ? rows[head - 1] + 1 : 0;
    while (isFront(blocks[i]) || (blocks[i] && !isTextRow(blocks[i]) && isFront(blocks[i + 1]))) i++;
    return [i, blocks[i] && blocks[i].kind !== 'att' && !isTextRow(blocks[i]) ? i + 1 : i];
  }

  /** 話した所を rows に差し替える。中に挟まった添付は後ろへ回す */
  function put(blocks, rows) {
    const [from, to] = region(blocks);
    const out = [...blocks.slice(0, from), ...rows, ...attsOf(blocks.slice(from, to)), ...blocks.slice(to)];
    for (let i = out.length - 1; i > 0; i--) if (out[i].kind === 'att' && out[i - 1].kind === 'att') out.splice(i, 0, { ...emptyBlock(), pad: true });
    return ensureShape(out);
  }

  /**
   * from の話す行に value を入れて読んだ、話した所の行とキャレット。行の種類（箇条書きの続きか・コードの中かなど）は、
   * 添付の行も並んだ文書全体を読んで決める。source は、読んだ文書の Markdown に出る行の元の文字（src）
   */
  function read(from, value) {
    let n = 0;
    const base = put(from, [opening]).map((b) => (b.kind === 'att' && !b.path ? newAtom({ path: SPEECH_ATT + n++ }) : b));
    const paths = new Set(attsOf(base).map((b) => b.path));
    const index = base.indexOf(opening);
    const L = docLayout(base, null, opts);
    const { start, raw } = L.lines.find((l) => l.b === index);
    const at = posToOffset(base, { b: index, v: column }, L);
    const resolve = (path) => (paths.has(path) ? {} : opts.resolve?.(path) ?? null);
    const parsed = markdownToDoc(L.text.slice(0, at) + value + L.text.slice(at), { ...opts, resolve });
    const P = docLayout(parsed, null, opts);
    const end = start + raw.length + value.length;
    const rows = P.lines.filter((l) => l.start >= start && l.start <= end).map((l) => parsed[l.b]).filter(isTextRow);
    const p = offsetToPos(parsed, at + value.length, P);
    return { rows, row: Math.max(0, rows.indexOf(parsed[p.b])), v: p.v, source: parsed.filter((b) => !omitted(b)).map((b) => b.src) };
  }

  /** now の話した所を value にした状態。value は話した文（'' は話す行を開くだけ。null は話す前） */
  function compose(now, value) {
    const current = attsOf(now.blocks);
    const unchanged = current.map(keyOf).join('\n') === initial;
    // 添付が変わっていなければ、録音を始めた文書に書く（読み込んだままの行を持つ）。送っている途中だった添付は、今のもの（届いていればパス）
    let k = 0;
    const from = !unchanged ? now.blocks : st.blocks.map((b) => {
      if (b.kind !== 'att') return b;
      const att = current[k++];
      return b.path ? b : { ...att };
    });
    if (value === null && unchanged) return { blocks: from, sel: structuredClone(st.sel) };
    const spoken = value ? read(from, value.replace(/\r\n?/g, '\n')) : { rows: value === null ? own : [opening], row: 0, v: column };
    const blocks = put(from, spoken.rows);
    const i = spoken.rows.length ? blocks.indexOf(spoken.rows[spoken.row]) : Math.min(region(from)[0], blocks.length - 1);
    // 行の元の文字は、話した文を入れて読んだ文書のもの。話していない行は、読み込んだままの文字で送れる
    // （読み方が 1 行でも違えば、docLayout はどの行も行の文字から作り直す）
    let s = 0;
    return { blocks: spoken.source ? blocks.map((b) => (omitted(b) ? b : { ...b, src: spoken.source[s++] })) : blocks, sel: caret(i, spoken.v) };
  }

  /** 話した所の頭から n 字目の位置を返す関数。layout は blocks の行の位置の表（docLayout）で、1 回作って何度も引く */
  function locate(blocks, layout = docLayout(blocks, null, opts)) {
    const [first] = region(blocks);
    const from = (layout.lines.find((l) => l.b >= first)?.start ?? layout.length) + prefix.length;
    return (n) => offsetToPos(blocks, from + n, layout);
  }

  /**
   * 話した所の、blocks の Markdown の中の位置 [from, to)。話す行の前後の字がそのままのときだけ。
   * 違うとき・中に添付があるとき（置き換えると添付まで消える）は null
   */
  function span(blocks) {
    const [first, after] = region(blocks);
    if (blocks.slice(first, after).some((b) => b.kind === 'att' && b.path)) return null;
    const { lines } = docLayout(blocks, null, opts);
    const a = lines.find((l) => l.b === first), z = lines.find((l) => l.b === after - 1);
    if (!a || !z || !a.raw.startsWith(prefix) || !z.raw.endsWith(suffix)) return null;
    const from = a.start + prefix.length, to = z.start + z.raw.length - suffix.length;
    return to >= from ? [from, to] : null;
  }

  return { alone, compose, locate, span };
}

/**
 * 録音中に添付を足す。字の行は割らず、空の行も置き換えない（話した文の行を動かさない）。
 * 行の頭なら手前へ、ほかはその行と続く添付の後ろへ。キャレットは動かさない
 */
export function insertAtomBeside(st, atom) {
  const blocks = st.blocks.slice();
  const { b, v } = st.sel.s;
  const blk = blocks[b];
  let at = b;
  if (!(blk.kind !== 'att' && blk.kind !== 'code' && v === 0 && runsLength(blk.runs))) {
    if (blk.kind === 'code') {
      const S = rowTree(blocks), node = S.info[b]?.node;
      at = (node?.t === 'code' ? S.idx[node.end] ?? b : b) + 1;
    } else at = b + 1;
    while (blocks[at] && (blocks[at].kind === 'att' || (blocks[at].pad && isEmptyBlock(blocks[at])))) at++;
  }
  blocks.splice(at, 0, atom);
  if (blocks[at - 1]?.kind === 'att') blocks.splice(at, 0, { ...emptyBlock(), pad: true });
  ensureShape(blocks);
  const own = blocks.indexOf(blk);
  return { blocks, sel: own >= 0 ? caret(own, v) : caret(blocks.indexOf(atom) + 1, 0) };
}

/** 編集の取り消しで、脇に取った書きかけを編集中の中身へ足す。前後の空白を除いて、段落の区切りでつなぐ */
export function mergeEditingContent(parts) {
  return { text: parts.map((part) => String(part?.text ?? '').trim()).filter(Boolean).join('\n\n') };
}

/** 位置 → Markdown の文字列の位置（v 番目の見える文字の直後）。layout は docLayout(blocks) の結果を使い回すとき */
export function posToOffset(blocks, pos, layout = docLayout(blocks)) {
  if (!layout.lines.length) return 0;
  const line = layout.lines.find(l => l.b >= pos.b) ?? layout.lines.at(-1);
  if (line.b > pos.b) return line.start;
  if (line.b < pos.b) return layout.length;
  const v = Math.min(pos.v, line.len);
  return line.start + Math.min(line.raw.length, line.base + (line.after ? line.after[v] : v));
}

/** Markdown の文字列の位置 → 位置（その手前までにある見える文字の数） */
export function offsetToPos(blocks, offset, layout = docLayout(blocks)) {
  if (!layout.lines.length) return { b: 0, v: 0 };
  let line = layout.lines[0];
  for (const l of layout.lines) {
    if (l.start <= offset) line = l;
    else if (offset > line.start + line.raw.length) return { b: l.b, v: 0 };
  }
  const r = Math.max(0, Math.min(offset - line.start, line.raw.length));
  const inner = r - line.base;
  if (inner < 0) return { b: line.b, v: 0 };
  if (!line.after) return { b: line.b, v: Math.min(inner, line.len) };
  let v = 0;
  while (v < line.len && line.after[v + 1] <= inner) v++;
  return { b: line.b, v };
}

/** ブロックの中の位置 v を、行の文字（blockRaw）の位置にする（読み直した行へ位置を移すとき） */
function rawOffsetOf(b, v) {
  if (b.kind === 'att') return 0;
  const len = runsLength(b.runs), at = Math.min(v, len);
  return b.marker.length + (b.kind === 'code' ? at : serializeRunsMapped(b.runs).after[at]);
}
/** 行の文字（blockRaw）の位置を、ブロックの中の位置にする */
function vOfRaw(b, off) {
  if (b.kind === 'att') return 0;
  const len = runsLength(b.runs), inner = off - b.marker.length;
  if (inner <= 0) return 0;
  if (b.kind === 'code') return Math.min(inner, len);
  const { after } = serializeRunsMapped(b.runs);
  let v = 0;
  while (v < len && after[v + 1] <= inner) v++;
  return v;
}

// ------------------------------------------------------------------ 行と入れ物の整合
/** コードの中でなくなった行の文字を、その位置の入れ物で読み直す（`- x` は箇条書き、`# x` は見出し） */
function rereadLine(m, text, resolve) {
  const H = m.peek(text, 'h');
  if (H.role === 'heading') {
    const end = H.end + /^[ \t]*#{1,6}(?:[ \t]+|$)/.exec(text.slice(H.end))[0].length;
    return { kind: 'h', marker: /#$/.test(text.slice(0, end)) ? `${text.slice(0, end)} ` : text.slice(0, end), runs: parseInline(text.slice(end)) };
  }
  const mark = ATTACHMENT_LINE.exec(text.trim());
  if (mark && resolve(mark[1])) return { kind: 'att', marker: '', runs: [], raw: text, path: mark[1] };
  const B = m.peek(text, 'p');
  return { kind: kindOfMatch(B), marker: text.slice(0, B.end), runs: parseInline(text.slice(B.end)) };
}

/**
 * 1 行を、その位置の入れ物に合わせる（m はその行の手前まで読んだもの）。合っていれば同じブロックを返す。
 * shift は位置の移し方（'raw': 行の文字の同じ位置へ、数: 中身の頭に足した字の数）
 */
function fitRow(m, b, resolve) {
  if (b.kind === 'att') {
    const raw = b.raw ?? '', B = m.peek(raw, 'att');
    return CODE_ROLES.has(B.role) ? { b: codeBlock(raw.slice(B.end), raw.slice(0, B.end)), shift: 'raw' } : { b };
  }
  if (b.kind === 'code') {
    const raw = blockRaw(b), B = m.peek(raw, 'code');
    if (!CODE_ROLES.has(B.role)) {
      const r = rereadLine(m, raw, resolve);
      return { b: blankRow(r) ? { ...r, kind: kindOfPath(B.path), marker: canonical(B.path) } : r, shift: 'raw' };
    }
    return B.end === b.marker.length ? { b } : { b: codeBlock(raw.slice(B.end), raw.slice(0, B.end)), shift: 'raw' };
  }
  let marker = b.marker;
  if ((b.kind === 'ul' || b.kind === 'ol' || b.kind === 'h') && b.runs.length && !/[ \t]$/.test(marker)) marker += ' ';
  const fixed = marker === b.marker ? b : { ...b, marker };
  const B = m.peek(rowLine(fixed).text, b.kind);
  if (CODE_ROLES.has(B.role)) {
    const raw = blockRaw(b), e = Math.min(B.end, b.marker.length);
    return { b: codeBlock(raw.slice(e), raw.slice(0, e)), shift: 'raw' };
  }
  // 字の無い行は空行。種類と記号は、空行が続けている入れ物から（読み込んだときと同じ）
  if (blankRow(b)) {
    const kind = kindOfPath(B.path);
    // 項目を始める行（`- > ` の空の引用）は Markdown でも空行ではない。記号はそのまま（読み込んだときと同じ）
    if (B.marks.some((x) => x.item && x.opened)) return kind === b.kind ? { b } : { b: { ...b, kind } };
    const mk = canonical(B.path);
    return kind === b.kind && mk === b.marker ? { b } : { b: { ...b, kind, marker: mk } };
  }
  if (b.kind === 'p') return { b: fixed };
  if (b.kind === 'h' && B.role === 'heading') return { b: fixed };
  let runs = b.runs, shift = 0;
  if (B.end < marker.length) {
    const left = marker.slice(B.end);
    marker = marker.slice(0, B.end);
    if (/[^ \t]/.test(left)) { runs = mergeRuns([...plainRun(left), ...runs]); shift = left.length; }
  }
  const kind = kindOfMatch(B);
  if (kind === b.kind && marker === b.marker && runs === b.runs) return { b };
  return { b: { ...b, kind, marker, runs }, shift };
}

/**
 * 行の種類と記号を、行の文字を上から読んだ入れ物（rowTree と同じ読み方）に合わせる。書き換えたら true。
 *   記号のうち入れ物として読めない部分は、空白なら捨て、字なら中身の頭に戻す（親の項目が消えた続きの行・字下げの足りない行）。
 *   コードの中に入った行は code に、コードから出た行は読み直す。段落（p）は書式にしない（元に戻すで戻した「記号のままの行」）。
 *   中身の無い引用・続きの行・段落の記号は、続けている入れ物の記号にそろえる（読み込んだときと同じ）。
 * sel を渡すと、読み直した行の中の位置を同じ字の上に移す
 */
export function normalizeRows(blocks, { resolve = () => null, plain = false, sel = null } = {}) {
  if (plain) return false;
  const m = createMatcher();
  let changed = false;
  const rows = [];
  blocks.forEach((b, i) => { if (!omitted(b)) rows.push(i); });
  let A = null;
  rows.forEach((i, j) => {
    const b = blocks[i], fit = fitRow(m, b, resolve), nb = fit.b;
    if (nb !== b) {
      if (sel) for (const k of ['s', 'e']) {
        if (sel[k].b !== i) continue;
        const v = fit.shift === 'raw' ? vOfRaw(nb, rawOffsetOf(b, sel[k].v)) : sel[k].v + (fit.shift ?? 0);
        sel[k] = { b: i, v: nb.kind === 'att' ? 0 : Math.min(v, runsLength(nb.runs)) };
      }
      blocks[i] = nb;
      changed = true;
    }
    const text = rowLine(nb).text, at = (k) => (k === j ? nb : blocks[rows[k]]);
    const sep = sepBefore(m, A, j, rows.length, (k) => rowLine(at(k)).text, (k) => at(k).kind, (k) => blankRow(at(k)));
    if (sep !== null) m.step(sep, 'sep');
    A = m.step(text, nb.kind);
  });
  return changed;
}

// ------------------------------------------------------------------ 状態と選択
export const caret = (b, v) => ({ s: { b, v }, e: { b, v } });
export const isCollapsed = (sel) => sel.s.b === sel.e.b && sel.s.v === sel.e.v;
const before = (p, q) => p.b < q.b || (p.b === q.b && p.v <= q.v);
export const orderSel = (a, f) => (before(a, f) ? { s: a, e: f } : { s: f, e: a });

// ------------------------------------------------------------------ 選択の削除
export function deleteSelection(st) {
  if (isCollapsed(st.sel)) return st;
  const next = clone(st);
  const { s, e } = next.sel;
  const bs = next.blocks[s.b], be = next.blocks[e.b];
  if (s.b === e.b) {
    if (bs.kind === 'att') { next.blocks.splice(s.b, 1); ensureShape(next.blocks); next.sel = caret(Math.min(s.b, next.blocks.length - 1), 0); return next; }
    bs.runs = mergeRuns([...sliceRuns(bs.runs, 0, s.v), ...sliceRuns(bs.runs, e.v)]);
    next.sel = caret(s.b, s.v);
    return next;
  }
  const head = bs.kind === 'att' ? null : sliceRuns(bs.runs, 0, s.v);
  const tail = be.kind === 'att' ? null : sliceRuns(be.runs, e.v);
  let merged;
  if (head && tail) {
    merged = { ...bs, runs: mergeRuns([...head, ...tail]) };
    // コードの行と本文の行をつなぐときは、つないだ側の種類に合わせて文字にそろえる
    if (bs.kind === 'code') merged.runs = plainRun(runsText(head) + (be.kind === 'code' ? runsText(tail) : (e.v === 0 ? be.marker : '') + serializeRuns(tail)));
    else if (be.kind === 'code') merged.runs = mergeRuns([...head, ...plainRun(runsText(tail))]);
  } else if (tail) merged = { ...be, runs: tail, marker: e.v === 0 ? be.marker : '' };
  else if (head) merged = { ...bs, runs: head };
  else merged = null;
  const at = s.b;
  // 行をまたいで消して何も残らなければ、見出し・箇条書きの記号も残さず、ふつうの空行にする（全部選んで消したとき）
  if (merged && merged.kind !== 'att' && !runsLength(merged.runs) && s.v === 0) { merged.kind = 'p'; merged.marker = ''; }
  next.blocks.splice(s.b, e.b - s.b + 1, ...(merged ? [merged] : []));
  ensureShape(next.blocks);
  const idx = Math.min(at, next.blocks.length - 1);
  next.sel = caret(idx, merged ? s.v : 0);
  renumber(next.blocks);
  return next;
}

// ------------------------------------------------------------------ 文字の挿入
/** キャレットの位置の印を引き継ぐ run にする（リンク・コードは引き継がない） */
function marksAt(runs, v) {
  let at = 0, marks = [];
  for (const r of runs) {
    if (at + r.text.length >= v && at < v + (v === 0 ? 1 : 0)) { marks = r.marks.filter(m => m.t !== 'link' && m.t !== 'code'); break; }
    at += r.text.length;
  }
  return marks;
}

/** 選択を消して runs を入れる */
export function insertRuns(st, ins) {
  const cur = deleteSelection(st);
  const next = clone(cur);
  const { b, v } = next.sel.s;
  const blk = next.blocks[b];
  if (blk.kind === 'att') return cur;
  const add = blk.kind === 'code' ? plainRun(runsText(ins)) : ins;
  blk.runs = mergeRuns([...sliceRuns(blk.runs, 0, v), ...add, ...sliceRuns(blk.runs, v)]);
  next.sel = caret(b, v + runsLength(add));
  return next;
}

/** 選択を消して文字を入れる（書式は引き継ぐ。改行は入れない） */
export function insertText(st, text) {
  const cur = deleteSelection(st);
  const { b, v } = cur.sel.s;
  return insertRuns(cur, plainRun(text).map(r => ({ ...r, marks: cur.blocks[b].kind === 'code' ? [] : marksAt(cur.blocks[b].runs, v) })));
}

/** 選択を消して、印の無い文字を入れる（強調・コード・リンクの直後で、その外へ打つとき） */
export function insertPlain(st, text) {
  return insertRuns(st, plainRun(text));
}

// ------------------------------------------------------------------ 次の行の記号
/** 記号の並びの先頭 n 個を、行の記号のまま（項目の記号を空白にしないで）残したときの種類 */
function kindOfMarks(marks, n, prefix) {
  if (!prefix || n <= 0) return 'p';
  const m = marks[n - 1];
  if (m.node.t === 'bq') return 'quote';
  return m.opened ? (m.node.parent.ordered ? 'ol' : 'ul') : 'cont';
}

/** 項目 item を始めた行の、その項目の記号の部分（前の記号の後ろから。番号を進める元） */
function itemSegOf(S, blocks, item) {
  const bi = S.idx[item.start], li = S.info[bi];
  const k = li?.marks.findIndex((m) => m.node === item) ?? -1;
  return k < 0 ? null : segOf(blockRaw(blocks[bi]), li.marks, k);
}

/**
 * Enter で行を割ったときの、下の行の種類と記号。項目は次の項目（番号は 1 つ進める）、引用・項目の中の続きの行・コードは同じ入れ物の中の行、
 * 見出し・段落はその入れ物の中の続きの行（入れ物の外なら段落）
 */
function nextLineOf(blocks, b, S = rowTree(blocks)) {
  const blk = blocks[b], li = S.info[b], raw = blockRaw(blk);
  const own = ownMarks(li, blk), n = own.length;
  if (blk.kind === 'cont') return { kind: 'cont', marker: blk.marker };
  if (blk.kind === 'code') { const all = li?.marks ?? []; const marker = contPrefix(raw, all); return { kind: 'code', marker }; }
  if ((blk.kind === 'ul' || blk.kind === 'ol') && own.at(-1)?.opened && own.at(-1).node.t === 'item') {
    return { kind: blk.kind, marker: contPrefix(raw, own, n - 1) + nextItemSeg(segOf(raw, own, n - 1)) };
  }
  if (blk.kind === 'ul' || blk.kind === 'ol') return { kind: blk.kind, marker: blk.marker.replace(/(\d{1,9})([.)])/, (_, x, d) => `${Number(x) + 1}${d}`) };
  const marker = contPrefix(raw, own);
  return { kind: marker ? contKind(own, n) : 'p', marker };
}

// ------------------------------------------------------------------ 番号の振り直し・字下げ
/** 行の記号の中の、文字の位置 p から続く空白の幅を、桁で delta だけ増やす（後ろに空白を足す。タブは残す）・減らす（空白にそろえる）。記号を返す */
function shiftRun(marker, p, delta) {
  const q = p + /^[ \t]*/.exec(marker.slice(p))[0].length;
  if (delta > 0) return marker.slice(0, q) + ' '.repeat(delta) + marker.slice(q);
  const width = columnOf(marker, q) - columnOf(marker, p);
  return marker.slice(0, p) + ' '.repeat(Math.max(0, width + delta)) + marker.slice(q);
}

/** 項目 item の記号を持つ編集行（空行も、記号が項目の字下げを持てば含む）。区切りの空行は行から作るので含まない。field は字下げを持つ marker */
function itemLines(S, blocks, item) {
  const out = [];
  for (let ln = item.start; ln <= item.end; ln++) {
    const i = S.idx[ln], li = S.lines[ln];
    if (i === null || !li) continue;
    const own = li.marks.filter(m => m.end <= (blocks[i]?.marker.length ?? 0));
    const k = own.findIndex((m) => m.node === item);
    if (k >= 0) out.push({ i, k, li, own, field: 'marker' });
  }
  return out;
}

/**
 * 番号の振り直し（blocks の要素を差し替える。ブロック自体は書き換えない。変えたら true）。番号のリストごとに、最初の番号から 1 つずつ数える
 * （元の番号が 3, 7 なら 3, 4）。番号の桁が変わったら、その項目の続きの行の字下げも同じだけずらす（項目の中に残す）
 */
export function renumber(blocks) {
  const S = rowTree(blocks);
  const edits = [];   // { i, field = 'marker', p, del, ins }（記号または出力境界の中の位置）
  const walk = (node) => {
    for (const c of node.children) {
      if (c.t === 'list' && c.ordered) {
        c.children.forEach((item, k) => {
          const want = String((c.startNum ?? 1) + k);
          const lines = itemLines(S, blocks, item);
          const open = lines.find((l) => l.li.marks[l.k].opened && S.idx[item.start] === l.i);
          if (!open) return;
          const m = open.own[open.k], marker = blocks[open.i].marker;
          const digits = /^\d{1,9}/.exec(marker.slice(m.at))?.[0];
          if (!digits || digits === want) return;
          edits.push({ i: open.i, p: m.at, del: digits.length, ins: want });
          const d = want.length - digits.length;
          if (!d) return;
          for (const l of lines) {
            if (l === open) continue;
            const at = l.own[l.k].at, mk = blocks[l.i][l.field];
            if (d > 0) edits.push({ i: l.i, field: l.field, p: at, del: 0, ins: ' '.repeat(d) });
            else edits.push({ i: l.i, field: l.field, p: at, del: Math.min(-d, /^ */.exec(mk.slice(at))[0].length), ins: '' });
          }
        });
      }
      walk(c);
    }
  };
  walk(S.root);
  if (!edits.length) return false;
  // 同じ行の直しは後ろから（前の直しで位置がずれない。入れ子の内側の記号は外側より後ろにある）
  const byBlock = new Map();
  for (const e of edits) (byBlock.get(e.i) ?? byBlock.set(e.i, []).get(e.i)).push(e);
  for (const [i, list] of byBlock) {
    const block = { ...blocks[i] };
    for (const e of list.sort((a, b) => b.p - a.p)) {
      const field = e.field ?? 'marker', value = block[field];
      block[field] = value.slice(0, e.p) + e.ins + value.slice(e.p + e.del);
    }
    blocks[i] = block;
  }
  return true;
}

/** 選択にかかる項目を始める行（ブロックの添字と、その行で始まった一番内側の項目） */
function selectedItems(S, blocks, s, e) {
  const out = [];
  for (let i = s; i <= e; i++) {
    const b = blocks[i];
    if (b?.kind !== 'ul' && b?.kind !== 'ol') continue;
    const m = ownMarks(S.info[i], b).at(-1);
    if (m?.opened && m.node.t === 'item') out.push(i);
  }
  return out;
}

/**
 * Tab（dir = 1）・Shift+Tab（dir = -1）で、選択にかかる項目を 1 段深く・浅くする（項目の中の行・入れ子の項目も一緒に動く）。
 * Tab は前の項目の中身の桁へ（その項目の子になる）、Shift+Tab は親の項目の記号の桁へ（親の次の項目になる）。段の数に限りは無い。
 * 選択に項目の行が無い・Shift+Tab で何も変わらないときは null（フォーカスを動かしてよい）。Tab で動かせる項目が無いときは同じ状態を返す（キーは欄の中で使う）
 */
export function indentList(st, dir) {
  const { s, e } = orderSel(st.sel.s, st.sel.e);
  const next = clone(st);
  const first = selectedItems(rowTree(next.blocks), next.blocks, s.b, e.b);
  if (!first.length) return null;
  const moved = new Set();
  let any = false;
  for (const i of first) {
    if (moved.has(i)) continue;
    // 動かすたびに読み直す（前の項目を動かすと、後ろの項目の親・兄弟が変わる）
    const S = rowTree(next.blocks);
    const m = ownMarks(S.info[i], next.blocks[i]).at(-1);
    if (!m?.opened || m.node.t !== 'item') continue;
    const item = m.node, list = item.parent, lines = itemLines(S, next.blocks, item);
    let delta = 0, holder = null;
    if (dir > 0) {
      const prev = list.children[list.children.indexOf(item) - 1];
      if (!prev) continue;
      delta = prev.markerOffset + prev.padding - item.markerOffset;
      holder = (l) => l.k - 1;
    } else {
      const parent = list.parent;
      if (parent?.t !== 'item') continue;
      const pk = S.info[i].marks.findIndex((x) => x.node === parent);
      if (pk < 0 || S.info[i].marks[pk].opened) continue;   // 親の項目と同じ行で始まった項目（`- - a`）は動かさない
      delta = -(parent.padding + item.markerOffset);
      holder = (l) => l.own.findIndex((x) => x.node === parent) - 1;
    }
    if (!delta) continue;
    for (const l of lines) {
      const h = holder(l);
      if (h < -1 || (dir < 0 && !l.own.some((x) => x.node === list.parent))) continue;
      const b = next.blocks[l.i];
      let marker = shiftRun(b[l.field], h >= 0 ? l.own[h].end : 0, delta);
      // 深くした番号の項目は、新しいリストの 1 番から（入る先に番号のリストがあれば、振り直しがそろえる）
      if (dir > 0 && l.i === i && l.field === 'marker' && list.ordered) marker = marker.replace(/\d{1,9}(?=[.)][ \t]*$)/, '1');
      next.blocks[l.i] = { ...b, [l.field]: marker };
      moved.add(l.i);
    }
    any = true;
  }
  if (!any) return dir > 0 ? next : null;
  renumber(next.blocks);
  return next;
}

/** 無くなる項目 gone の中身の行（from 行目から続く、その項目の字下げを持つ行）から、項目の字下げを外す。S は無くす前に読んだ rowTree */
function takeOut(blocks, S, from, gone) {
  for (let k = from; k < blocks.length; k++) {
    const x = blocks[k], m = S.info[k]?.marks.find((y) => y.node === gone);
    if (!m) break;
    if (m.end > m.at && m.end <= x.marker.length) blocks[k] = { ...x, marker: x.marker.slice(0, m.at) + x.marker.slice(m.end) };
  }
}

/** Enter と行頭 Backspace で現在行の構造を一段解除する（その場で）。前後の行との区切りは、送るときに行から作る */
function releaseStructure(next, b) {
  const blk = next.blocks[b], S = rowTree(next.blocks);
  const own = ownMarks(S.info[b], blk);
  const n = blk.kind === 'h' ? own.length : Math.max(0, own.length - 1);
  let marker = blk.marker.slice(0, own[n - 1]?.end ?? 0);
  let kind = kindOfMarks(own, n, marker);
  // 空の子項目は親の次の項目へ戻す。元の空項目は残さない。
  if ((blk.kind === 'ul' || blk.kind === 'ol') && !runsLength(blk.runs) && own[n - 1]?.node.t === 'item') {
    const parent = own[n - 1].node, seg = itemSegOf(S, next.blocks, parent);
    if (seg !== null) {
      marker = contPrefix(blockRaw(blk), own, n - 1) + nextItemSeg(seg);
      kind = parent.parent.ordered ? 'ol' : 'ul';
    }
  }
  // 項目をやめた行の下にあるその項目の中身（子の項目・続きの行）は、項目の字下げを外して一緒に出す。
  // Markdown は項目と子の間に段落を置けないので、残すと後でこの行に字を打ったときに外へ飛ぶ
  if (own[n]?.node.t === 'item' && !(kind === 'ul' || kind === 'ol')) takeOut(next.blocks, S, b + 1, own[n].node);
  next.blocks[b] = { ...blk, kind, marker };
  next.sel = caret(b, 0);
  renumber(next.blocks);
  return next;
}

// ------------------------------------------------------------------ Enter
/** soft: Shift+Enter（項目の中の改行）。plain: 整形しない平文の間 */
export function enter(st, { plain = false, soft = false } = {}) {
  const cur = deleteSelection(st);
  const next = clone(cur);
  const { b, v } = next.sel.s;
  const blk = next.blocks[b];
  const finish = () => { renumber(next.blocks); return next; };
  // 添付・閉じフェンスの次に足してあった pad は、そのまま本物の行にする（空行を重ねない）
  const below = (kind = 'p', marker = '') => {
    if (next.blocks[b + 1]?.pad && isEmptyBlock(next.blocks[b + 1])) next.blocks[b + 1] = { kind, marker, runs: [] };
    else next.blocks.splice(b + 1, 0, { kind, marker, runs: [] });
    next.sel = caret(b + 1, 0);
    return next;
  };
  if (blk.kind === 'att') return below();
  const S = plain ? null : rowTree(next.blocks);
  const li = S?.info[b], raw = blockRaw(blk), own = ownMarks(li, blk);
  const left = sliceRuns(blk.runs, 0, v), right = sliceRuns(blk.runs, v);
  delete blk.pad;
  const insertBelow = (kind, marker, runs, at) => {
    blk.runs = left;
    next.blocks.splice(b + 1, 0, { kind, marker, runs });
    next.sel = caret(b + 1, at);
    return finish();
  };
  // 項目の頭の行は空行を 1 つまでしか持てない（CommonMark: 項目は空行 2 つで始められない）。空の頭の後の空の続きの行に、もう 1 つ足さない
  const emptyHead = (x) => (x?.kind === 'ul' || x?.kind === 'ol') && !runsLength(x.runs);
  const blankCont = (x) => x?.kind === 'cont' && !runsLength(x.runs);
  if (!plain && soft && ((blankCont(blk) && emptyHead(next.blocks[b - 1])) || (emptyHead(blk) && blankCont(next.blocks[b + 1])))) return cur;
  // 空の頭の下に中身（子の項目）があるときも足さない。空行が項目を閉じ、下の行が外へ出てしまう
  const head = emptyHead(blk) ? li?.marks.findLast((m) => m.opened && m.node.t === 'item')?.node : null;
  if (!plain && soft && head && S.info[b + 1]?.marks.some((m) => m.node === head)) return cur;
  if (!plain && blk.kind === 'cont') {
    if (soft) return insertBelow('cont', blk.marker, right, 0);
    if (!blk.runs.length) return releaseStructure(next, b);
    // 項目の中の続きの行で Enter: 一番内側の項目の次の項目を始める
    const k = own.findLastIndex((m) => m.node.t === 'item');
    const seg = k >= 0 ? itemSegOf(S, next.blocks, own[k].node) : null;
    if (seg === null) return insertBelow('p', '', right, 0);
    return insertBelow(own[k].node.parent.ordered ? 'ol' : 'ul', contPrefix(raw, own, k) + nextItemSeg(seg), right, 0);
  }
  // Shift+Enter: 項目の中の改行（項目の中身の桁にそろえた続きの行）。引用は引用のまま続く（下の listLike）
  if (!plain && soft && (blk.kind === 'ul' || blk.kind === 'ol')) {
    return insertBelow('cont', contPrefix(raw, own), right, 0);
  }
  // ・ • ･ で始まる行は、Enter を押したときに箇条書きと見なす（同じ字で続ける。空の項目で抜ける）
  if (!plain && !soft && blk.kind === 'p') {
    const text = runsText(blk.runs);
    const bullet = RE_BULLET_CHAR.exec(text)?.[0];
    if (bullet && v >= bullet.length && !sliceRuns(blk.runs, 0, bullet.length).some(r => r.marks.length)) {
      if (text.length === bullet.length) { blk.runs = []; next.sel = caret(b, 0); return next; }
      return insertBelow('p', '', mergeRuns([...plainRun(bullet), ...right]), bullet.length);
    }
  }
  const listLike = !plain && (blk.kind === 'ul' || blk.kind === 'ol' || blk.kind === 'quote');
  if (listLike) {
    // チェック欄（- [ ] ）は、次の項目も未チェックの [ ] から始める
    const check = blk.kind === 'ul' ? RE_CHECK.exec(runsText(blk.runs))?.[0] : null;
    const carry = check && v >= check.length ? '[ ] ' : '';
    // 空の行の Enter は一段外す。空の引用の行の Shift+Enter は、ほかの引用の行と同じく次の引用の行を足す
    if (!soft && (carry ? runsText(blk.runs).length === check.length : !blk.runs.length)) {
      blk.runs = [];
      const released = releaseStructure(next, b);
      if (carry && (released.blocks[b].kind === 'ul' || released.blocks[b].kind === 'ol')) {
        released.blocks[b].runs = plainRun(carry);
        released.sel = caret(b, carry.length);
      }
      return released;
    }
    const { kind, marker } = nextLineOf(next.blocks, b, S);
    return insertBelow(kind, marker, mergeRuns([...plainRun(carry), ...right]), carry.length);
  }
  if (blk.kind === 'h' && v === 0 && blk.runs.length) {
    next.blocks.splice(b, 0, emptyBlock());
    next.sel = caret(b + 1, 0);
    return next;
  }
  if (blk.kind === 'code') {
    const marker = contPrefix(raw, li?.marks ?? []);
    if (li?.role === 'fence-close' && v >= runsLength(blk.runs)) return below(marker ? contKind(li.marks, li.marks.length) : 'p', marker);
    const indent = /^[ \t]*/.exec(runsText(left))[0];
    blk.runs = left;
    next.blocks.splice(b + 1, 0, codeBlock(indent + runsText(right), marker));
    next.sel = caret(b + 1, indent.length);
    return next;
  }
  const { kind, marker } = plain ? { kind: 'p', marker: '' } : nextLineOf(next.blocks, b, S);
  blk.runs = left;
  next.blocks.splice(b + 1, 0, { kind, marker, runs: right });
  next.sel = caret(b + 1, 0);
  return next;
}

// ------------------------------------------------------------------ Backspace / Delete（ブロックの端）
/** 行頭の Backspace。書式の行は一番内側の記号を外し（入れ子の項目・引用は 1 段ずつ）、本文の行は前の行とつなぐ（前が添付ならその添付を外す） */
export function backspaceAtStart(st) {
  const next = clone(deleteSelection(st));
  const { b } = next.sel.s;
  const blk = next.blocks[b];
  if (blk.kind === 'h' || blk.kind === 'ul' || blk.kind === 'ol' || blk.kind === 'quote' || blk.kind === 'cont') {
    return releaseStructure(next, b);
  }
  if (b === 0) return next;
  const prev = next.blocks[b - 1];
  if (prev.kind === 'att') {
    next.blocks.splice(b - 1, 1);
    ensureShape(next.blocks);
    next.sel = caret(Math.min(b - 1, next.blocks.length - 1), 0);
    return next;
  }
  const at = runsLength(prev.runs);
  const runs = prev.kind === 'code' || blk.kind === 'code'
    ? plainRun(runsText(prev.runs) + runsText(blk.runs))
    : mergeRuns([...prev.runs, ...blk.runs]);
  const kind = prev.kind === 'code' && blk.kind !== 'code' ? 'code' : prev.kind;
  next.blocks.splice(b - 1, 2, { ...prev, kind, marker: prev.marker, runs, pad: undefined });
  ensureShape(next.blocks);
  next.sel = caret(b - 1, at);
  renumber(next.blocks);
  return next;
}

/** 行末の Delete。次が添付ならその添付を外し、そうでなければ次の行をつなぐ */
export function deleteAtEnd(st) {
  const next = clone(deleteSelection(st));
  const { b } = next.sel.s;
  if (b >= next.blocks.length - 1) return next;
  const after = next.blocks[b + 1];
  const here = next.blocks[b];
  if (after.kind === 'att') {
    next.blocks.splice(b + 1, 1);
    ensureShape(next.blocks);
    next.sel = caret(b, next.sel.s.v);
    return next;
  }
  const at = runsLength(here.runs);
  const runs = here.kind === 'code' || after.kind === 'code'
    ? plainRun(runsText(here.runs) + runsText(after.runs))
    : mergeRuns([...here.runs, ...after.runs]);
  // 空の行（引用・続きの行・段落）に項目の頭の行をつなぐと、その項目は無くなる。中身の行は字下げを外して一緒に出す（内側の項目から）。
  // 残すと、空の行は項目を閉じないので前の項目の中身になり、後でこの行に字を打ったときに外へ飛ぶ
  if ((after.kind === 'ul' || after.kind === 'ol') && blankRow({ ...here, runs })) {
    const S = rowTree(next.blocks);
    for (const m of (S.info[b + 1]?.marks ?? []).filter((y) => y.opened && y.node.t === 'item').reverse()) takeOut(next.blocks, S, b + 2, m.node);
  }
  next.blocks.splice(b, 2, { ...here, kind: here.kind === 'att' ? 'p' : here.kind, runs, pad: undefined });
  ensureShape(next.blocks);
  next.sel = caret(b, at);
  renumber(next.blocks);
  return next;
}

// ------------------------------------------------------------------ 添付（原子）
/**
 * キャレットの位置に添付を入れる。空の行なら置き換え、行の途中なら前後に割る。コードブロックの中なら閉じの後ろ。
 * 入れた後のキャレットは、添付の次の行の頭（無ければ pad を足す）
 */
export function insertAtom(st, atom) {
  const cur = deleteSelection(st);
  const next = clone(cur);
  let { b, v } = next.sel.s;
  const blk = next.blocks[b];
  let at;   // 添付を置く添字
  if (blk.kind === 'code') {
    const S = rowTree(next.blocks), node = S.info[b]?.node;
    at = (node?.t === 'code' ? S.idx[node.end] ?? b : b) + 1;
    next.blocks.splice(at, 0, atom);
  } else if (blk.kind === 'att') {
    at = b + 1;
    next.blocks.splice(at, 0, atom);
  } else if (!blk.runs.length) {
    at = b;
    next.blocks.splice(b, 1, atom);
  } else if (v === 0) {
    at = b;
    next.blocks.splice(b, 0, atom);
  } else if (v >= runsLength(blk.runs)) {
    at = b + 1;
    next.blocks.splice(at, 0, atom);
  } else {
    const { kind, marker } = nextLineOf(next.blocks, b);
    const left = sliceRuns(blk.runs, 0, v), right = sliceRuns(blk.runs, v);
    blk.runs = left;
    at = b + 1;
    next.blocks.splice(at, 0, atom, { kind, marker, runs: right });
    next.sel = caret(at + 1, 0);
    ensureShape(next.blocks);
    return next;
  }
  const after = next.blocks[at + 1];
  if (!after || after.kind === 'att') next.blocks.splice(at + 1, 0, { ...emptyBlock(), pad: true });
  ensureShape(next.blocks);
  next.sel = caret(next.blocks.indexOf(atom) + 1, 0);
  return next;
}

/** 条件に合う添付を外す */
export function removeAtoms(st, pred) {
  const next = clone(st);
  const at = next.sel.s.b;
  let shift = 0;
  for (let i = next.blocks.length - 1; i >= 0; i--) {
    const b = next.blocks[i];
    if (b.kind !== 'att' || !pred(b)) continue;
    if (i < at) shift++;
    next.blocks.splice(i, 1);
  }
  ensureShape(next.blocks);
  const idx = Math.max(0, Math.min(at - shift, next.blocks.length - 1));
  next.sel = caret(idx, Math.min(next.sel.s.v, next.blocks[idx].kind === 'att' ? 0 : runsLength(next.blocks[idx].runs)));
  return next;
}

/** removeAtoms の後で、添付の隣でも閉じたコードの後ろでもなくなった余白の行（pad）も外す（取れなかった画像の札を、何も残さずに消すとき） */
export function removeAtomsTidy(st, pred) {
  const next = removeAtoms(st, pred);
  const at = next.sel.s.b;
  let shift = 0;
  const { info } = rowTree(next.blocks);
  const keep = next.blocks.filter((b, i, all) => {
    const stray = b.pad && isEmptyBlock(b) && all.length > 1 && all[i - 1]?.kind !== 'att' && all[i + 1]?.kind !== 'att'
      && !(all[i - 1]?.kind === 'code' && info[i - 1]?.role === 'fence-close');
    if (stray && i < at) shift++;
    return !stray;
  });
  next.blocks = ensureShape(keep);
  const idx = Math.max(0, Math.min(at - shift, next.blocks.length - 1));
  next.sel = caret(idx, Math.min(next.sel.s.v, next.blocks[idx].kind === 'att' ? 0 : runsLength(next.blocks[idx].runs)));
  return next;
}

export const atomKey = (b) => (b.path ? `p:${normalizeAttachmentPath(b.path)}` : b.pid ? `i:${b.pid}` : null);
export const atomKeys = (blocks) => new Set(blocks.filter(b => b.kind === 'att').map(atomKey).filter(Boolean));

export function newAtom({ path, pid, locale = 'ja' }) {
  return { kind: 'att', marker: '', runs: [], ...(path ? { path, raw: attachmentLine(locale, path) } : {}), ...(pid ? { pid } : {}) };
}
export { ATTACHMENT_MARKS };

// ------------------------------------------------------------------ 貼り付け
/** 文字を貼る。1 行なら今の行へ（記法は整える）。複数行なら行ごとにブロックへ（空の行なら置き換え） */
export function pasteText(st, text, { plain = false, resolve = () => null } = {}) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  const cur = deleteSelection(st);
  const { b } = cur.sel.s;
  const blk = cur.blocks[b];
  if (!src.includes('\n')) return insertRuns(cur, plain || blk.kind === 'code' ? plainRun(src) : parseInline(src));
  // コードブロックの中へ貼った行は、同じ入れ物の中のコードの行（リスト・引用の中のコードなら、その字下げ・`>` を付ける）
  const codeMarker = blk.kind === 'code' ? contPrefix(blockRaw(blk), rowTree(cur.blocks).info[b]?.marks ?? []) : '';
  const parsed = blk.kind === 'code' ? src.split('\n').map((line) => codeBlock(line, codeMarker)) : markdownToDoc(src, { resolve, plain }).filter(x => !x.pad);
  return spliceParsed(cur, parsed, { resolve, plain });
}

/**
 * 貼り付けの HTML（web/html-paste.mjs）を入れる。parts は { md: 1 行の Markdown } と { atom: 添付のブロック } の並び。
 * 1 行の字だけなら今の行へ（記法は整える）。ほかは行ごとにブロックへ。先頭がふつうの段落なら今の行につなぎ、見出し・リスト・引用・コード・添付なら次の行から始める
 */
export function pasteRich(st, parts, { resolve = () => null } = {}) {
  if (parts.length === 1 && parts[0].md !== undefined && classifyLine(parts[0].md).kind === 'p' && !ATTACHMENT_LINE.test(parts[0].md.trim())) return pasteText(st, parts[0].md, { resolve });
  const cur = deleteSelection(st);
  const parsed = [];
  let lines = [];
  const flushLines = () => { if (lines.length) { parsed.push(...markdownToDoc(lines.join('\n'), { resolve }).filter(x => !x.pad)); lines = []; } };
  for (const part of parts) { if (part.md !== undefined) lines.push(part.md); else { flushLines(); parsed.push(part.atom); } }
  flushLines();
  if (!parsed.length) return cur;
  return spliceParsed(cur, parsed, { resolve, rich: true });
}

/**
 * 貼った行を、キャレットのあった行の入れ物（引用・項目）の中に入れる。pre はその入れ物の記号、kind は本文の行がなる種類。
 * 本文の行は入れ物の行に、自分の記号を持つ行（引用・項目・見出し・コード）はその記号を入れ物の記号の後ろに足す。添付の行はそのまま
 */
function intoContainer(rows, pre, kind) {
  if (!pre) return rows;
  return rows.map((x) => (x.kind === 'att' ? x : x.kind === 'p' ? { ...x, kind, marker: pre } : { ...x, marker: pre + x.marker }));
}

/** 解いたブロックを、キャレットの行へ差し込む（pasteText・pasteRich の本体）。cur は選択を消した後の状態 */
function spliceParsed(cur, parsed, { plain = false, resolve = () => null, rich = false } = {}) {
  const { b, v } = cur.sel.s;
  const blk = cur.blocks[b];
  const next = clone(cur);
  const inCode = blk.kind === 'code';
  const cutAt = blk.kind === 'att' ? null : v;
  const left = blk.kind === 'att' ? null : { ...blk, runs: sliceRuns(blk.runs, 0, cutAt), pad: undefined };
  const tailOf = blk.kind === 'att' ? null : plain ? { kind: 'p', marker: '' } : blk.kind === 'h' ? { kind: 'p', marker: '' } : nextLineOf(cur.blocks, b);
  const right = blk.kind === 'att' ? null : { ...tailOf, runs: sliceRuns(blk.runs, cutAt) };
  // キャレットのあった行の入れ物（貼った行もその中に入れる）。コードの中は呼ぶ側が記号を付ける
  const own = !plain && !inCode && blk.kind !== 'att' ? ownMarks(rowTree(cur.blocks).info[b], blk) : [];
  const pre = own.length ? contPrefix(blockRaw(blk), own) : '';
  const firstKind = parsed[0]?.kind;
  const seq = [];
  // 字の無い引用・続きの行は、入れ物の記号を貼った行が持つので残さない（中身の無い項目の頭は残し、貼った先頭の本文の行をその中身にする）
  if (left && (left.runs.length || (left.marker && !(pre && blankRow(left))))) seq.push(left);
  const firstIdx = seq.length;
  // 貼った行は編集した行（読み込んだ元の文字 src は持たない）
  seq.push(...intoContainer(clone(parsed).map(({ src: _, ...x }) => x), pre, contKind(own, own.length)));
  // 空の頭の行は貼った先頭の行と一体（記号ごと置き換える）。中身のある行なら、貼った先頭の行の中身を後ろにつなぐ
  if (firstIdx === 1 && seq[1].kind !== 'att' && seq[0].kind !== 'att' && !(inCode) && (!rich || firstKind === 'p')) {
    seq[0] = { ...seq[0], runs: mergeRuns([...seq[0].runs, ...seq[1].runs]) };
    seq.splice(1, 1);
  } else if (firstIdx === 1 && inCode) {
    seq[0] = { ...seq[0], runs: plainRun(runsText(seq[0].runs) + runsText(seq[1].runs)) };
    seq.splice(1, 1);
  }
  // 中身の無い項目の頭のすぐ下の空の行は、項目を閉じて下の行（子の項目など）を外へ出すので作らない（Shift+Enter と同じ）
  if (!plain && firstIdx === 1 && (seq[0].kind === 'ul' || seq[0].kind === 'ol') && !runsLength(seq[0].runs)) {
    while (seq.length > 1 && blankRow(seq[1])) seq.splice(1, 1);
  }
  let caretAt = seq.length - 1;
  let caretV = seq.at(-1).kind === 'att' ? 0 : runsLength(seq.at(-1).runs);
  if (right && right.runs.length) {
    const last = seq.at(-1);
    if (last.kind === 'att') { seq.push(right); caretAt = seq.length - 1; caretV = 0; }
    else {
      caretV = runsLength(last.runs);
      last.runs = last.kind === 'code' ? plainRun(runsText(last.runs) + runsText(right.runs)) : mergeRuns([...last.runs, ...right.runs]);
    }
  }
  next.blocks.splice(b, 1, ...seq);
  const idx = b + caretAt;
  const sel = caret(Math.min(idx, next.blocks.length - 1), caretV);
  normalizeRows(next.blocks, { resolve, plain, sel });
  ensureShape(next.blocks);
  next.sel = caret(Math.min(sel.s.b, next.blocks.length - 1), sel.s.v);
  return next;
}

// ------------------------------------------------------------------ 打った直後の整形
const BLOCK_TRIGGER = /^(#{1,6}|[-*+]|\d{1,9}[.)]|>) $/;

/** 行の種類と記号が、行の文字を読んだ入れ物（rowTree の行の情報）と合うか（行頭の記号を確定してよいか） */
function fits(b, li) {
  if (!li) return false;
  if (b.kind === 'h') return li.role === 'heading';
  if (CODE_ROLES.has(li.role)) return false;
  const m = li.marks.at(-1);
  if (!m || m.end < b.marker.length) return false;
  const kind = m.node.t === 'bq' ? 'quote' : m.opened ? (m.node.parent.ordered ? 'ol' : 'ul') : 'cont';
  return kind === b.kind;
}

function runAt(runs, v) {
  let at = 0;
  for (let i = 0; i < runs.length; i++) {
    if (v > at && v <= at + runs[i].text.length) return { i, o: v - at, at };
    at += runs[i].text.length;
  }
  return null;
}

function inlinePattern(prefix, ch) {
  const c = prefix.length - 1;   // 打った字（prefix の末尾）
  const escaped = (k) => prefix[k - 1] === '\\';
  if (ch === '`') {
    let k = c - 1;
    while (k >= 0 && prefix[k] !== '`') k--;
    if (k < 0 || k === c - 1 || prefix[k - 1] === '`' || escaped(k)) return null;
    const content = prefix.slice(k + 1, c);
    return content.includes('`') ? null : { t: 'code', start: k, content, d: '`' };
  }
  if (ch === ')') {
    const m = /\[([^\[\]]+)\]\(([^()\s]+)\)$/.exec(prefix);
    if (!m || prefix[m.index - 1] === '!' || prefix[m.index - 1] === '\\') return null;
    return { t: 'link', start: m.index, content: m[1], url: m[2] };
  }
  if (ch !== '*' && ch !== '_') return null;
  const wordBefore = (k) => ch === '_' && k > 0 && WORD.test(prefix[k - 1]);
  const okContent = (s) => s && !/^\s|\s$/.test(s);
  if (prefix[c - 1] === ch) {
    // 太字: 直前も同じ字（** を閉じた）
    const d = ch + ch, close = c - 1;
    let k = prefix.lastIndexOf(d, close - 1);
    while (k >= 0 && (prefix[k - 1] === ch || escaped(k))) k = k > 0 ? prefix.lastIndexOf(d, k - 1) : -1;
    if (k < 0) return null;
    const content = prefix.slice(k + 2, close);
    return okContent(content) && !wordBefore(k) ? { t: 'strong', start: k, content, d } : null;
  }
  for (let k = c - 1; k >= 0; k--) {
    if (prefix[k] !== ch) continue;
    if (prefix[k - 1] === ch || prefix[k + 1] === ch || escaped(k)) continue;
    const content = prefix.slice(k + 1, c);
    return okContent(content) && !wordBefore(k) ? { t: 'em', start: k, content, d: ch } : null;
  }
  return null;
}

/**
 * 字を 1 つ打った直後に整える。ch は打った字、キャレットは打った字の直後。整えたら { state, kind }、無ければ null。
 *   行頭 `# `・`- `・`1. `・`> ` で行の種類（項目の中の行・引用の行でも。入れ子の項目・引用・項目の中の見出しになる。項目の頭の行の中身の頭では `# ` 以外）、行頭の ``` でコードブロック（閉じも足す）。
 *   行の種類は、履歴と同じ構造の読み方でその種類になるときだけ変える（段落の続きの `2. ` は項目にならないので変えない）
 *   `code`・**太字**・*斜体*・[文字](URL) は閉じた字を打った時点で
 */
export function applyTriggers(st, ch, { plain = false } = {}) {
  if (plain || !isCollapsed(st.sel)) return null;
  const { b, v } = st.sel.s;
  const blk = st.blocks[b];
  if (!blk || blk.kind === 'att' || blk.kind === 'code') return null;
  const text = runsText(blk.runs);
  const lineStart = blk.kind === 'p' || blk.kind === 'cont' || blk.kind === 'quote';
  // 項目の頭の行の中身の頭でも、`> `・`- `・`1. ` は Space で確定する（`- > a` の引用・`- - a` の入れ子の項目）
  const itemHead = blk.kind === 'ul' || blk.kind === 'ol';
  if ((lineStart || itemHead) && ch === ' ') {
    const head = text.slice(0, v);
    const m = BLOCK_TRIGGER.exec(head);
    if (m && (lineStart || head[0] !== '#') && serializeRuns(sliceRuns(blk.runs, 0, v)) === head) {
      const next = clone(st);
      const kind = head[0] === '#' ? 'h' : head[0] === '>' ? 'quote' : /\d/.test(head[0]) ? 'ol' : 'ul';
      const nb = { ...blk, kind, marker: blk.marker + head, runs: sliceRuns(blk.runs, v) };
      next.blocks[b] = nb;
      if (fits(nb, rowTree(next.blocks).info[b])) {
        next.sel = caret(b, 0);
        return { state: next, kind: 'block' };
      }
    }
  }
  if (lineStart && ch === '`' && text.slice(0, v) === '```') {
    const next = clone(st);
    const own = ownMarks(rowTree(st.blocks).info[b], blk), inner = contPrefix(blockRaw(blk), own);
    next.blocks[b] = codeBlock('```' + text.slice(v), blk.marker);
    next.blocks.splice(b + 1, 0, codeBlock('', inner), codeBlock('```', inner));
    ensureShape(next.blocks);
    next.sel = caret(b, 3);
    return { state: next, kind: 'fence' };
  }
  const at = runAt(blk.runs, v);
  if (!at) return null;
  const run = blk.runs[at.i];
  if (run.marks.length || run.text[at.o - 1] !== ch) return null;
  const pat = inlinePattern(run.text.slice(0, at.o), ch);
  if (!pat) return null;
  const next = clone(st);
  const target = next.blocks[b];
  const r = target.runs[at.i];
  const pre = r.text.slice(0, pat.start), post = r.text.slice(at.o);
  const mark = newMark(pat.t, pat.t === 'link' ? { url: pat.url } : { d: pat.d });
  const middle = pat.t === 'code' ? { text: pat.content, marks: [mark] } : { text: pat.content, marks: [mark] };
  target.runs = mergeRuns([...target.runs.slice(0, at.i), { text: pre, marks: [] }, middle, { text: post, marks: [] }, ...target.runs.slice(at.i + 1)]);
  next.sel = caret(b, at.at + pat.start + pat.content.length);
  next.sel.after = true;
  return { state: next, kind: 'inline' };
}

// ------------------------------------------------------------------ 書式バー
/** 選択の範囲に強調・コード・リンクを付ける（範囲がすべて付いていれば外す）。1 つのブロックの中だけ */
export function toggleMark(st, type, { url } = {}) {
  const { s, e } = st.sel;
  if (s.b !== e.b || s.v === e.v) return st;
  const next = clone(st);
  const blk = next.blocks[s.b];
  if (blk.kind === 'att' || blk.kind === 'code') return st;
  const left = sliceRuns(blk.runs, 0, s.v), mid = sliceRuns(blk.runs, s.v, e.v), right = sliceRuns(blk.runs, e.v);
  const all = mid.length && mid.every(r => r.marks.some(m => m.t === type));
  let midOut;
  if (all) midOut = mid.map(r => ({ text: r.text, marks: r.marks.filter(m => m.t !== type) }));
  else {
    const mark = newMark(type, type === 'link' ? { url } : type === 'strong' ? { d: '**' } : type === 'em' ? { d: '*' } : { d: '`' });
    midOut = mid.map(r => ({ text: r.text, marks: type === 'code' ? [mark] : [...r.marks.filter(m => m.t !== type), mark] }));
  }
  blk.runs = mergeRuns([...left, ...midOut, ...right]);
  next.sel = { s: { b: s.b, v: s.v }, e: { b: s.b, v: e.v } };
  return next;
}

/** 選択の範囲が今どの書式か（書式バーの押された状態） */
export function marksInRange(st) {
  const { s, e } = st.sel;
  if (s.b !== e.b || s.v === e.v) return new Set();
  const blk = st.blocks[s.b];
  if (blk.kind === 'att' || blk.kind === 'code') return new Set();
  const mid = sliceRuns(blk.runs, s.v, e.v);
  const out = new Set();
  for (const t of ['strong', 'em', 'code', 'link']) if (mid.length && mid.every(r => r.marks.some(m => m.t === t))) out.add(t);
  return out;
}

// ------------------------------------------------------------------ 選択の Markdown（コピー・切り取り）
export function selectionMarkdown(st) {
  const { s, e } = st.sel;
  if (isCollapsed(st.sel)) return '';
  const lines = [];
  const boundaries = new Map(docLayout(st.blocks).lines.map(l => [l.b, l.sep]));
  for (let i = s.b; i <= e.b; i++) {
    const b = st.blocks[i];
    if (i > s.b && boundaries.get(i) !== undefined) lines.push(boundaries.get(i));
    if (b.kind === 'att') { if (!omitted(b)) lines.push(blockRaw(b)); continue; }
    const from = i === s.b ? s.v : 0, to = i === e.b ? e.v : runsLength(b.runs);
    const whole = from === 0 && to >= runsLength(b.runs);
    if (b.kind === 'code') { lines.push((from === 0 ? b.marker : '') + runsText(sliceRuns(b.runs, from, to))); continue; }
    lines.push((whole || from === 0 ? b.marker : '') + sliceRaw(b.runs, from, to));
  }
  return lines.join('\n');
}

// ------------------------------------------------------------------ 元に戻す
// 読み込んだ元の文字（src）は比べない（行が同じなら同じ状態。src は行を変えないうちの写しで、行の正ではない）
const rowJson = (b) => JSON.stringify(b, (k, v) => (k === 'src' ? undefined : v));
const sameBlock = (a, b) => a === b || rowJson(a) === rowJson(b);
const sameBlocks = (a, b) => a.length === b.length && a.every((x, i) => sameBlock(x, b[i]));
/** 履歴の 1 件分。ブロックの並びだけ写し、ブロック自体は共有する（作った後に書き換えない約束）。選択は写す */
const keep = (state) => ({ blocks: state.blocks.slice(), sel: clone(state.sel) });

/**
 * 元に戻す・やり直しの履歴。状態（{ blocks, sel }）を並べる。ブロックは書き換えない前提で、変わらないブロックは履歴の間で共有する
 * （長い下書きで 1 打鍵ごとに文書全体を写さない）。
 * 文字を打つだけの変更は同じ行の中で続けて 1 つにまとめる（reason: 'type'）。整形・構造の変更はまとめない。
 * 整形の直前（記号のままの状態）と直後を別々に積むので、整えた直後の元に戻すで記号に戻る
 */
export function createHistory({ limit = 200, gap = 1000, now = () => Date.now() } = {}) {
  let stack = [], at = -1, lastAt = 0;
  return {
    reset(state) { stack = [{ state: keep(state), reason: 'init' }]; at = 0; lastAt = 0; },
    push(state, reason = 'edit') {
      const t = now();
      const top = stack[at];
      if (top && sameBlocks(top.state.blocks, state.blocks)) { top.state.sel = clone(state.sel); return false; }
      stack.length = at + 1;
      if (reason === 'type' && top?.reason === 'type' && state.sel.s.b === top.state.sel.s.b && t - lastAt < gap) {
        stack[at] = { state: keep(state), reason };
      } else {
        stack.push({ state: keep(state), reason });
        if (stack.length > limit) stack.shift();
        at = stack.length - 1;
      }
      lastAt = t;
      return true;
    },
    /**
     * すべての記録の状態を fn で書き換える（取れなかった画像の札を、戻す・やり直しにも出さない）。書き換えて同じになった隣の記録は 1 つにまとめる。
     * いまの位置は、同じ記録を指したまま
     */
    rewrite(fn) {
      const out = [];
      let to = 0;
      stack.forEach((entry, i) => {
        const state = fn(entry.state);
        const prev = out.at(-1);
        if (!(prev && sameBlocks(prev.state.blocks, state.blocks))) out.push({ state: keep(state), reason: entry.reason });
        if (i <= at) to = out.length - 1;
      });
      stack = out;
      at = to;
    },
    /** 選択だけを最新の記録に反映する（履歴は増やさない） */
    touch(sel) { if (stack[at]) stack[at].state.sel = clone(sel); },
    undo() { if (at <= 0) return null; at--; return keep(stack[at].state); },
    redo() { if (at >= stack.length - 1) return null; at++; return keep(stack[at].state); },
    get canUndo() { return at > 0; },
    get canRedo() { return at < stack.length - 1; },
    get size() { return stack.length; },
    get top() { return stack[at]?.state ?? null; },
  };
}
