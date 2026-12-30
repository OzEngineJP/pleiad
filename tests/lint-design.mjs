#!/usr/bin/env node
/* ==================== CSS デザイン lint ====================
   「薄い背景色 + 同系の濃い文字色」の札を機械的に落とす。依存なし・Node 20+。

     node tests/lint-design.mjs <file...> [--strict] [--json] [--selftest]

   .css と .html（<style> ブロックと style 属性）を受け取る。.mjs / .cjs / .js は、--strict の quiet-blue が
   クラスの組み合わせ（el('button', 'btn-quiet on') など）を拾うためだけに読む。トークンの定義は渡された全ファイルから
   集めるので、tokens.css を一緒に渡さないと var(--ink) が unknown-token になる。
   これは意図した動作。「解決できない色は判定できない」を黙って見逃さないため。
   書体（font-family）の規則は常に掛かる。lintFonts() はトークン無しでこの規則だけを回す。

   npm test からは tests/unit/design-lint.mjs が lint() と selftest() を直接呼ぶ。 */

import './lib/source-read-guard.cjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
// 機械の文字列として許可する既存の書体指定を宣言単位で固定する。
const MACHINE_STRING_FONTS = JSON.parse(readFileSync(new URL('./design-font-baseline.json', import.meta.url), 'utf8'));
const DEFAULT_UI_FONT = readFileSync(new URL('../packages/design-tokens/tokens.css', import.meta.url), 'utf8')
  .match(/^\s*--font:\s*([^;]+);/m)[1].trim();

/* -------------------- しきい値。ここを動かすと判定が変わるので理由を残す -------------------- */
/* 面の彩度。旧 style.css の札の面は C≈0.026–0.029、新デザインの面は C≈0.005–0.014。
   0.015 がこの二つを分ける谷。ここより上の面は「色が付いている」と見なす。 */
const SURFACE_CHROMA = 0.015;
/* 文字の彩度。旧 style.css の札の文字は C≈0.10–0.15。無彩色の文字を巻き込まないよう高めに取る。 */
const TEXT_CHROMA = 0.06;
/* 面と文字の色相差。45°より近ければ「同系色」。補色（180°）や青地に赤文字は対象外。 */
const HUE_NEAR = 45;
/* OKLCH の色相が意味を持たなくなる彩度と、色として数えなくなる不透明度。 */
const HUE_UNDEFINED_CHROMA = 0.004;
const ALPHA_MIN = 0.05;

/* -------------------- 色の族。族の名前が用途を縛る（tokens.css のヘッダと同じ約束） -------------------- */
const FAM = {
  surface: n => n.startsWith('--surface-'),
  fill:    n => n.startsWith('--fill-'),
  ink:     n => n === '--ink' || n.startsWith('--ink-'),
  line:    n => n === '--line' || n.startsWith('--line-'),
  onfill:  n => n === '--on-fill',
  shadow:  n => n === '--shadow',
  ring:     n => n.startsWith('--ring-'),
  diff:    n => n.startsWith('--diff-'),   /* git の差分と状態の文字だけ。使える場所は DIFF_FILE */
  glow:    n => n.startsWith('--glow-'),   /* 通話中のメインの背景（radial-gradient）だけ。使える場所は GLOW_FILE */
  bot:     n => /^--bc\d$/.test(n) || n === '--bot-color',   /* bot の色（--bc1〜8）と、それを受けて要素に置く --bot-color。bot の顔と @ の宛先の塊だけ。面にだけ使える（ALLOW） */
  tag:     n => n.startsWith('--tag-'),    /* データベースの選択肢の色（Notion の 10 色）。札の中の小さな点（svg の fill）にだけ使える（ALLOW）。札の面・文字には使わない */
};
/* プロパティごとに許す族。ここに無い族のトークンを色のプロパティに書いたら落とす。 */
const ALLOW = {
  background: ['surface', 'fill', 'diff', 'bot'],
  color:      ['ink', 'onfill', 'diff'],
  border:     ['line', 'surface', 'shadow', 'fill', 'ring'],   /* 主要ボタンの枠だけ fill を許す */
  svg:        ['line', 'ink', 'fill', 'surface', 'tag'],
  decoration: ['line', 'ink'],                          /* リンクの下線 */
};
/* --diff-* を使ってよいファイル。差分の色は面が彩度を持つので、他の画面に流用させない（design-system §2.1 の例外） */
const DIFF_FILE = /(^|[\/])git\.css$/;
/* --glow-* を使ってよいファイル。通話中の背景の光は、面は無彩色という規則の例外なので、色と濃さを radial-gradient に渡すだけに絞る（design-system「通話モード」） */
const GLOW_FILE = /(^|[\/])voice\.css$/;
/* 片側だけの線。border-left のような単独指定と、inset の影で片側に置いた線。意味を持たせても
   持たせなくても使わない（選択・待ち・失敗は面の階調・記号・文字で表す）。
   border-top-left-radius のような角丸は線ではないので除く。 */
const ONE_SIDED = /^border-(top|right|bottom|left|inline-start|inline-end|block-start|block-end|inline|block)(-(width|style|color))?$/;
/* 枠線そのもの（--strict: border-use）。区切りは余白・面の階調・配置で作るのが原則。
   どうしても要る箇所は、その宣言と同じ行に `allow-border:` と理由をコメントで書く。
   outline はフォーカスの輪なので枠線に数えない。角丸（border-*-radius）も線ではないので数えない。 */
const BORDER_PROP = /^border(?!.*-radius$)(-(width|style|color|top|right|bottom|left|inline|block)(-\w+)*)?$/;
const ALLOW_BORDER_MARK = /allow-border\s*:/;
/* 無彩色の面（--surface-*）に青い字（--ink-blue）が載る要素（--strict: quiet-blue）。.btn-quiet の灰色の面に
   青い字を重ねると「押せる主要操作」とも「リンク」とも読めて、どちらでもない。同じ規則に書いていなくても、
   JS が組み合わせるクラス（'btn btn-quiet on' など）で重なるので、.mjs の文字列と html の class 属性からクラスの組を集める。
   青の役割（リンク・今のブランチ・効いている絞り込み・選んでいる印）として残す行は、同じ行に `allow-blue:` と役割を書く。 */
const ALLOW_BLUE_MARK = /allow-blue\s*:/;
/* Focus and selection rings are drawn inside elements. Exceptions need allow-outer-ring on the declaration line. */
const ALLOW_OUTER_RING_MARK = /allow-outer-ring\s*:/;
const SCRIPT_FILE = /\.(mjs|cjs|js)$/;
/* トークンを定義してよいスコープ（--strict）。ここ以外に色リテラルを置くとテーマが片肺になる。 */
const THEME_SCOPES = [':root', ':root:not([data-theme="light"])', ':root[data-theme="dark"]'];

/* 色を運ぶプロパティ。ここに載っていないプロパティのリテラルは見ない。 */
const COLOR_PROP_SET = new Set(['color', 'box-shadow', 'text-shadow', 'fill', 'stroke',
  'caret-color', 'accent-color', 'scrollbar-color', 'filter']);
const COLOR_PROP_PREFIX = ['background', 'border', 'outline', 'text-decoration', 'column-rule'];
const isColorProp = p => COLOR_PROP_SET.has(p) || COLOR_PROP_PREFIX.some(x => p === x || p.startsWith(x + '-'));

/* 色ではないキーワード。リテラル判定から除く。 */
const EXEMPT_WORDS = new Set(['transparent', 'currentcolor', 'inherit', 'initial', 'unset', 'none', 'revert', 'revert-layer']);

/* CSS 名前付き色 148 個。値まで持つのは、名前付き色が実際に使われたとき OKLCH を出すため。 */
const NAMED = Object.fromEntries(('aliceblue f0f8ff,antiquewhite faebd7,aqua 00ffff,aquamarine 7fffd4,azure f0ffff,beige f5f5dc,'
+ 'bisque ffe4c4,black 000000,blanchedalmond ffebcd,blue 0000ff,blueviolet 8a2be2,brown a52a2a,burlywood deb887,cadetblue 5f9ea0,'
+ 'chartreuse 7fff00,chocolate d2691e,coral ff7f50,cornflowerblue 6495ed,cornsilk fff8dc,crimson dc143c,cyan 00ffff,darkblue 00008b,'
+ 'darkcyan 008b8b,darkgoldenrod b8860b,darkgray a9a9a9,darkgreen 006400,darkgrey a9a9a9,darkkhaki bdb76b,darkmagenta 8b008b,'
+ 'darkolivegreen 556b2f,darkorange ff8c00,darkorchid 9932cc,darkred 8b0000,darksalmon e9967a,darkseagreen 8fbc8f,darkslateblue 483d8b,'
+ 'darkslategray 2f4f4f,darkslategrey 2f4f4f,darkturquoise 00ced1,darkviolet 9400d3,deeppink ff1493,deepskyblue 00bfff,dimgray 696969,'
+ 'dimgrey 696969,dodgerblue 1e90ff,firebrick b22222,floralwhite fffaf0,forestgreen 228b22,fuchsia ff00ff,gainsboro dcdcdc,'
+ 'ghostwhite f8f8ff,gold ffd700,goldenrod daa520,gray 808080,green 008000,greenyellow adff2f,grey 808080,honeydew f0fff0,hotpink ff69b4,'
+ 'indianred cd5c5c,indigo 4b0082,ivory fffff0,khaki f0e68c,lavender e6e6fa,lavenderblush fff0f5,lawngreen 7cfc00,lemonchiffon fffacd,'
+ 'lightblue add8e6,lightcoral f08080,lightcyan e0ffff,lightgoldenrodyellow fafad2,lightgray d3d3d3,lightgreen 90ee90,lightgrey d3d3d3,'
+ 'lightpink ffb6c1,lightsalmon ffa07a,lightseagreen 20b2aa,lightskyblue 87cefa,lightslategray 778899,lightslategrey 778899,'
+ 'lightsteelblue b0c4de,lightyellow ffffe0,lime 00ff00,limegreen 32cd32,linen faf0e6,magenta ff00ff,maroon 800000,'
+ 'mediumaquamarine 66cdaa,mediumblue 0000cd,mediumorchid ba55d3,mediumpurple 9370db,mediumseagreen 3cb371,mediumslateblue 7b68ee,'
+ 'mediumspringgreen 00fa9a,mediumturquoise 48d1cc,mediumvioletred c71585,midnightblue 191970,mintcream f5fffa,mistyrose ffe4e1,'
+ 'moccasin ffe4b5,navajowhite ffdead,navy 000080,oldlace fdf5e6,olive 808000,olivedrab 6b8e23,orange ffa500,orangered ff4500,'
+ 'orchid da70d6,palegoldenrod eee8aa,palegreen 98fb98,paleturquoise afeeee,palevioletred db7093,papayawhip ffefd5,peachpuff ffdab9,'
+ 'peru cd853f,pink ffc0cb,plum dda0dd,powderblue b0e0e6,purple 800080,rebeccapurple 663399,red ff0000,rosybrown bc8f8f,royalblue 4169e1,'
+ 'saddlebrown 8b4513,salmon fa8072,sandybrown f4a460,seagreen 2e8b57,seashell fff5ee,sienna a0522d,silver c0c0c0,skyblue 87ceeb,'
+ 'slateblue 6a5acd,slategray 708090,slategrey 708090,snow fffafa,springgreen 00ff7f,steelblue 4682b4,tan d2b48c,teal 008080,'
+ 'thistle d8bfd8,tomato ff6347,turquoise 40e0d0,violet ee82ee,wheat f5deb3,white ffffff,whitesmoke f5f5f5,yellow ffff00,'
+ 'yellowgreen 9acd32').split(',').map(s => { const [n, h] = s.trim().split(' '); return [n, h]; }));

/* ==================== 色の計算 ==================== */
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const toLin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const toSrgb = c => 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

/* Björn Ottosson の sRGB→OKLab。M1 → 立方根 → M2。 */
function oklch(col) {
  const R = toLin(col.r), G = toLin(col.g), B = toLin(col.b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const C = Math.hypot(a, b);
  /* 彩度が無いとき色相は数字としては出るが意味が無い。null にして比較から外す。 */
  const H = C < HUE_UNDEFINED_CHROMA ? null : (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
  return { L, C, H, a: col.a };
}
/* 色相の円周距離。0–180。 */
const hueDist = (h1, h2) => { const d = Math.abs(h1 - h2) % 360; return d > 180 ? 360 - d : d; };
/* 「色が付いている」か。透けているものは地の色に負けるので数えない。 */
const chromatic = (c, th) => c.a >= ALPHA_MIN && c.C >= th;

const hex = c => '#' + [c.r, c.g, c.b].map(v => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')
  + (c.a < 1 ? ' α' + c.a.toFixed(2).replace(/^0/, '') : '');
const fL = x => x.toFixed(2).replace(/^0/, '');
const fC = x => x.toFixed(3).replace(/^0/, '');

/* 括弧の深さを見ながら割る。mode='ws' は空白で、mode='comma' はカンマで。
   gradient や rgb() の中身を巻き込まないために深さを数える。 */
function splitTop(v, mode = 'ws') {
  const out = []; let d = 0, buf = '', q = null;
  for (const ch of v) {
    if (q) { buf += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; buf += ch; continue; }
    if (ch === '(') d++; if (ch === ')') d--;
    if (d === 0 && (mode === 'ws' ? /\s/.test(ch) : ch === ',')) { if (buf.trim()) out.push(buf.trim()); buf = ''; continue; }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}
const inner = s => s.slice(s.indexOf('(') + 1, s.lastIndexOf(')'));
const fnArgs = s => splitTop(inner(s), 'comma');
/* rgb()/hsl() はカンマ記法とスペース記法（+ `/ alpha`）の両方があるので、区切りを均してから割る。 */
const numArgs = s => inner(s).replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean);
const num = (s, base = 1) => s.trim().endsWith('%') ? parseFloat(s) / 100 * base : parseFloat(s);

function parseColor(raw) {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (s === 'currentcolor') return null;           /* 何色かは呼び出し側で決まる。判定しない */
  if (s[0] === '#') {
    const h = s.slice(1);
    if (!/^[0-9a-f]+$/.test(h)) return null;
    const x = (i, n) => parseInt(n === 1 ? h[i] + h[i] : h.slice(i * 2, i * 2 + 2), 16);
    if (h.length === 3 || h.length === 4)
      return { r: x(0, 1), g: x(1, 1), b: x(2, 1), a: h.length === 4 ? x(3, 1) / 255 : 1 };
    if (h.length === 6 || h.length === 8)
      return { r: x(0), g: x(1), b: x(2), a: h.length === 8 ? x(3) / 255 : 1 };
    return null;
  }
  if (NAMED[s]) return parseColor('#' + NAMED[s]);
  const fn = s.match(/^([a-z-]+)\s*\(/); if (!fn) return null;
  const name = fn[1];
  if (name === 'rgb' || name === 'rgba') {
    const p = numArgs(s);
    if (p.length < 3) return null;
    return { r: num(p[0], 255), g: num(p[1], 255), b: num(p[2], 255), a: p[3] === undefined ? 1 : num(p[3]) };
  }
  if (name === 'hsl' || name === 'hsla') {
    const p = numArgs(s);
    if (p.length < 3) return null;
    const h = ((parseFloat(p[0]) % 360) + 360) % 360, sa = num(p[1]), l = num(p[2]);
    const f = n => { const k = (n + h / 30) % 12, A = sa * Math.min(l, 1 - l); return 255 * (l - A * Math.max(-1, Math.min(k - 3, 9 - k, 1))); };
    return { r: f(0), g: f(8), b: f(4), a: p[3] === undefined ? 1 : num(p[3]) };
  }
  if (name === 'color-mix') {
    /* 近似。どの色空間指定でも線形 sRGB で混ぜる。transparent は「不透明度だけの相手」として
       扱い、混色後も相手の色相・彩度を保つ（CSS の premultiplied な挙動に合わせる）。 */
    const p = fnArgs(s); if (p.length < 3) return null;
    const one = t => { const m = t.match(/^(.*?)\s*(\d*\.?\d+)%$/); return m ? { c: parseColor(m[1]), w: parseFloat(m[2]) / 100 } : { c: parseColor(t), w: null }; };
    const A = one(p[1]), B = one(p[2]);
    if (!A.c || !B.c) return null;
    let wa = A.w, wb = B.w;
    if (wa == null && wb == null) { wa = wb = 0.5; } else if (wa == null) { wa = 1 - wb; } else if (wb == null) { wb = 1 - wa; }
    const t = wa + wb || 1; wa /= t; wb /= t;
    const mix = (x, y) => toSrgb(toLin(x) * wa + toLin(y) * wb);
    const a = A.c.a * wa + B.c.a * wb;
    if (A.c.a === 0) return { r: B.c.r, g: B.c.g, b: B.c.b, a };
    if (B.c.a === 0) return { r: A.c.r, g: A.c.g, b: A.c.b, a };
    return { r: mix(A.c.r, B.c.r), g: mix(A.c.g, B.c.g), b: mix(A.c.b, B.c.b), a };
  }
  return null;   /* oklch()/lab() などは解決しない。リテラル規則 A では検出されるので取りこぼさない */
}

/* ==================== CSS の切り出し ==================== */
/* コメントは中身だけ消し、改行は残す。行番号がずれると指摘の意味が無くなる。 */
function stripComments(src) {
  let out = '', i = 0;
  while (i < src.length) {
    if (src[i] === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2), stop = e < 0 ? src.length : e + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' '); i = stop;
    } else { out += src[i++]; }
  }
  return out;
}
/* html は <style> の中身と style="…" 属性だけ残して他を空白で潰す。行番号が html のそれと一致する。
   style 属性は同じ位置に [style]{…} の規則として置く（直書きの色も見えるように。幅が同じなので行はずれない）。 */
function htmlToCss(text) {
  const mask = text.replace(/[^\n]/g, ' ').split('');
  const put = (at, s) => { for (let i = 0; i < s.length; i++) mask[at + i] = s[i]; };
  for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) put(m.index + m[0].indexOf('>') + 1, m[1]);
  for (const m of text.matchAll(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) put(m.index, `[style]{${m[1] ?? m[2]}}`.padEnd(m[0].length).slice(0, m[0].length));
  return mask.join('');
}

const GROUP_AT = new Set(['media', 'supports', 'container', 'layer', 'scope', 'keyframes', '-webkit-keyframes', 'document']);

/* 中括弧を数えながら規則を集める。@media{...{...}} の入れ子と @keyframes の段を区別する。 */
function parseCss(src, file) {
  const rules = [], stack = [];
  let buf = '', line = 1, bufLine = 1, depth = 0, quote = null;
  const flushDecl = () => {
    const t = buf.trim(); buf = '';
    const top = stack[stack.length - 1];
    if (!t || !top || top.group) return;
    const i = t.indexOf(':'); if (i < 0) return;
    top.decls.push({ prop: t.slice(0, i).trim(), value: t.slice(i + 1).trim(), line: bufLine });
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\n') { line++; if (buf) buf += ch; continue; }
    if (quote) { buf += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '(') depth++; else if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === '{' || ch === '}' || ch === ';')) {
      if (ch === ';') { flushDecl(); continue; }
      if (ch === '{') {
        const prelude = buf.trim(); const at = prelude.startsWith('@') ? prelude.slice(1).split(/[\s({]/)[0].toLowerCase() : null;
        const parent = stack[stack.length - 1];
        stack.push({
          prelude, at, group: !!(at && GROUP_AT.has(at)), decls: [], line: bufLine,
          step: !!(parent && parent.at && parent.at.includes('keyframes')),
        });
        buf = ''; continue;
      }
      flushDecl();
      const blk = stack.pop();
      if (blk && !blk.group) rules.push({ ...blk, file, selector: blk.prelude, theme: themeOf(stack, blk.prelude) });
      continue;
    }
    if (!buf) {
      if (!/\S/.test(ch)) continue;
      bufLine = line;
    }
    buf += ch;
  }
  return rules;
}
/* テーマの判定。:root:not([data-theme="light"]) は「light」を含むが、これはダーク側の記述なので
   [data-theme="dark"] と prefers-color-scheme:dark だけを見る。 */
function themeOf(stack, selector) {
  if (stack.some(s => s.group && /prefers-color-scheme\s*:\s*dark/.test(s.prelude))) return 'dark';
  if (/\[data-theme\s*=\s*["']?dark["']?\]/.test(selector)) return 'dark';
  return 'light';
}

/* ==================== トークン表と解決 ==================== */
function collectTokens(rules) {
  const map = new Map();
  for (const r of rules) for (const d of r.decls) {
    if (!d.prop.startsWith('--')) continue;
    if (!map.has(d.prop)) map.set(d.prop, { light: [], dark: [] });
    map.get(d.prop)[r.theme].push({ ...d, file: r.file, selector: r.selector });
  }
  return map;
}
/* ライトは素の :root の最初の定義、ダークは上書きの最後。片方しか無ければもう片方で代用する。 */
function pickDef(defs, theme) {
  if (!defs) return null;
  if (theme === 'dark') return defs.dark[defs.dark.length - 1] || defs.light[0] || null;
  return defs.light[0] || defs.dark[defs.dark.length - 1] || null;
}
/* var() を再帰展開。fallback 対応。循環したらそこで打ち切る（無限ループで落とさない）。 */
// 筋の節（7px の擬似要素）。面ではないので線色で塗れる
const NODE_SELECTORS = new Set(['.thread.branched .mw.node:not(.card) .mw-gutter::before', '.thread.branched .mw.activity .mw-gutter::before', '.mw.handoff .mw-gutter::before']);

function expand(value, theme, tokens, seen = new Set(), miss = null) {
  let out = '', i = 0;
  while (i < value.length) {
    const at = value.indexOf('var(', i);
    if (at < 0) { out += value.slice(i); break; }
    out += value.slice(i, at);
    let d = 0, j = at + 3, end = -1;
    for (; j < value.length; j++) { if (value[j] === '(') d++; else if (value[j] === ')') { d--; if (!d) { end = j; break; } } }
    if (end < 0) { out += value.slice(at); break; }
    const args = value.slice(at + 4, end);
    const comma = splitIndex(args);
    const name = (comma < 0 ? args : args.slice(0, comma)).trim();
    const fb = comma < 0 ? null : args.slice(comma + 1).trim();
    const def = pickDef(tokens.get(name), theme);
    if (seen.has(name)) out += '';                                   /* 循環。空にして止める */
    else if (def) out += expand(def.value, theme, tokens, new Set([...seen, name]), miss);
    else if (fb !== null) out += expand(fb, theme, tokens, seen, miss);
    else { if (miss) miss.add(name); out += ''; }
    i = end + 1;
  }
  return out;
}
const splitIndex = s => { let d = 0; for (let i = 0; i < s.length; i++) { if (s[i] === '(') d++; else if (s[i] === ')') d--; else if (s[i] === ',' && !d) return i; } return -1; };
const varNames = v => [...v.matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1]);
const resolveColor = (value, theme, tokens) => {
  const v = expand(value, theme, tokens);
  for (const part of splitTop(v)) { const c = parseColor(part); if (c) return c; }
  return null;
};

/* ==================== 規則 ==================== */
export function lint(files, opts) {
  const allFiles = files;
  const scripts = files.filter(f => SCRIPT_FILE.test(f.name));
  files = files.filter(f => !SCRIPT_FILE.test(f.name));
  const rules = files.flatMap(f => parseCss(stripComments(f.name.endsWith('.html') ? htmlToCss(f.text) : f.text), f.name));
  const tokens = collectTokens(rules);
  /* コメントは剥がしてから解析するので、allow-border の印だけ先に行番号で控えておく */
  const allowLines = new Map(files.map(f => [f.name, new Set(f.text.split('\n').map((l, i) => ALLOW_BORDER_MARK.test(l) ? i + 1 : 0).filter(Boolean))]));
  const blueLines = new Map(files.map(f => [f.name, new Set(f.text.split('\n').map((l, i) => ALLOW_BLUE_MARK.test(l) ? i + 1 : 0).filter(Boolean))]));
  const outerRingLines = new Map(allFiles.map(f => [f.name, new Set(f.text.split('\n').map((l, i) => ALLOW_OUTER_RING_MARK.test(l) ? i + 1 : 0).filter(Boolean))]));
  const V = [];
  const add = (file, line, rule, message) => V.push({ file, line, rule, message });

  // 同じ式・続く数行で、委譲の親やスレッドの会話を直接、実行の印に変えていないか。
  for (const { name, text } of allFiles) {
    if (!/\.(?:mjs|js|tsx?)$/.test(name) || /(?:^|[\\/])work-status\.mjs$/.test(name)) continue;
    if (!/parentSessionId|\b(?:th|thread)\??\.sessions\b/.test(text)) continue;
    const lines = text.replace(/\/\*[\s\S]*?\*\//g, s => s.replace(/[^\n]/g, '')).replace(/\/\/[^\n]*/g, '').split('\n');
    const raw = /\bparentSessionId\b|\b(?:th|thread)\??\.sessions\b/;
    const marks = /\b(?:runningIds|waitingIds|bgWaiting|answerWaitIds|behind|satMark|runMark|threadMarkNodes|channelWork|runningProjection|threadActivity)\b/;
    for (const [index, line] of lines.entries()) {
      // 会話一覧での親子の折り畳み（delegation.parentSessionId）や、中断の可否は対象外。
      if (!raw.test(line.replace(/\.delegation\.parentSessionId/g, '')) || /^\s*grandchild:/.test(line)) continue;
      if (marks.test(lines.slice(index, index + 4).join('\n')))
        add(name, index + 1, 'work-owner', '実行の印は work-status.mjs の workOwner・threadActivity で集計する');
    }
  }

  /* --- A: color-literal / token-outside-root --- */
  for (const r of rules) for (const d of r.decls) {
    const isToken = d.prop.startsWith('--');
    if (isToken) {
      if (!opts.strict) continue;
      /* トークンはリテラルの出所なのでリテラル自体は許す。ただしテーマのスコープ外に置かれると
         もう片方のテーマで上書きされず片肺になる。--strict でだけ落とす。 */
      const sel = r.selector.replace(/\s+/g, '');
      if (!THEME_SCOPES.includes(sel) && findLiterals(d.value).length)
        add(r.file, d.line, 'token-outside-root', `${d.prop} の色リテラルが ${r.selector} にある：テーマのスコープ（:root など）で定義すること`);
      continue;
    }
    if (!isColorProp(d.prop)) continue;
    const lits = findLiterals(d.value);
    if (lits.length) add(r.file, d.line, 'color-literal', `${d.prop} に色リテラル ${lits.join(' / ')}：トークン（var(--…)）を使うこと`);
  }

  /* --- F: one-sided-line（常に） / border-use（--strict） --- */
  for (const r of rules) for (const d of r.decls) {
    if (d.prop.startsWith('--')) continue;
    if (ONE_SIDED.test(d.prop) && !invisibleLine(d.value))
      add(r.file, d.line, 'one-sided-line', `${d.prop}: ${d.value.slice(0, 40)}：片側だけの線は使わない。面の階調・記号・文字・位置で表す`);
    if (d.prop === 'box-shadow') { const s = insetLine(d.value); if (s) add(r.file, d.line, 'one-sided-line', `box-shadow の ${s.slice(0, 40)}：inset の影で片側に線を置かない`); }
    if (opts.strict && BORDER_PROP.test(d.prop) && !invisibleLine(d.value) && !(allowLines.get(r.file) || new Set()).has(d.line))
      add(r.file, d.line, 'border-use', `${d.prop}: ${d.value.slice(0, 40)}：枠線は使わない。区切りは余白・面の階調・配置で。要るなら同じ行に /* allow-border: 理由 */`);
  }

  /* --- F2: outer-ring (focus and selection rings stay inside elements) --- */
  for (const v of ringViolations(rules, tokens, outerRingLines)) add(v.file, v.line, v.rule, v.message);
  for (const v of ringViolations(cssRules(scripts), tokens, outerRingLines)) add(v.file, v.line, v.rule, v.message);
  for (const v of ringSourceViolations([...files, ...scripts], outerRingLines)) add(v.file, v.line, v.rule, v.message);

  /* --- B: same-hue-pair（面と文字が同系色） --- */
  for (const r of rules) {
    if (r.step) continue;                       /* @keyframes の段は面と文字の組にならない */
    const bgD = last(r.decls, d => d.prop === 'background' || d.prop === 'background-color');
    const fgD = last(r.decls, d => d.prop === 'color');
    if (!bgD || !fgD) continue;
    if (/gradient\(/.test(expand(bgD.value, 'light', tokens))) continue;
    const hits = [];
    for (const theme of ['light', 'dark']) {
      const bg = resolveColor(bgD.value, theme, tokens), fg = resolveColor(fgD.value, theme, tokens);
      if (!bg || !fg) continue;
      const B = oklch(bg), F = oklch(fg);
      if (!chromatic(B, SURFACE_CHROMA) || !chromatic(F, TEXT_CHROMA)) continue;
      if (B.H == null || F.H == null || hueDist(B.H, F.H) >= HUE_NEAR) continue;
      hits.push({ theme, B, F, bg, fg });
    }
    if (!hits.length) continue;
    const h = hits[0], tag = hits.length === 2 ? '' : h.theme === 'dark' ? '（ダークのみ）' : '（ライトのみ）';
    add(r.file, bgD.line, 'same-hue-pair',
      `background ${label(bgD.value)}→ ${hex(h.bg)} (L${fL(h.B.L)} C${fC(h.B.C)} H${Math.round(h.B.H)}) と `
      + `color ${label(fgD.value)}→ ${hex(h.fg)} (L${fL(h.F.L)} C${fC(h.F.C)} H${Math.round(h.F.H)})：同系色相の面と文字${tag}`);
  }

  /* --- B family: tinted-surface（--surface-* は無彩色でなければならない） --- */
  for (const [name, defs] of tokens) {
    if (!name.startsWith('--surface-')) continue;
    const bad = [];
    for (const theme of ['light', 'dark']) {
      const def = pickDef(defs, theme); if (!def) continue;
      const c = resolveColor(def.value, theme, tokens); if (!c || c.a < ALPHA_MIN) continue;
      const o = oklch(c);
      if (o.C >= SURFACE_CHROMA) bad.push({ theme, def, c, o });
    }
    if (!bad.length) continue;
    const b = bad[0];
    add(b.def.file, b.def.line, 'tinted-surface',
      `${name} → ${hex(b.c)} は C${fC(b.o.C)}（${bad.map(x => x.theme === 'dark' ? 'ダーク' : 'ライト').join('・')}）：`
      + `面は C<${SURFACE_CHROMA} の無彩色に留めること`);
  }

  /* --- C: paired-token（同じ語幹の面/文字ペア） --- */
  const BG_SUF = ['-bg', '-background', '-surface', '-fill'];
  const FG_SUF = ['-fg', '-text', '-color', '-ink', '-line', '-border'];
  const seenStem = new Set();
  for (const [name, defs] of tokens) {
    const suf = BG_SUF.find(s => name.endsWith(s)); if (!suf) continue;
    const stem = name.slice(0, -suf.length); if (stem.length <= 2 || seenStem.has(stem)) continue;
    const partners = FG_SUF.map(s => stem + s).filter(n => tokens.has(n));
    /* 語幹そのものが有彩色なら、それが文字色として使われる想定のペア。--warn/--warn-line のように
       -bg が無い組は対象外（面が無いので「薄い面 + 濃い文字」にならない）。 */
    if (tokens.has(stem)) {
      const c = ['light', 'dark'].map(t => { const d = pickDef(tokens.get(stem), t); return d && resolveColor(d.value, t, tokens); })
        .filter(Boolean).map(oklch).find(o => chromatic(o, TEXT_CHROMA));
      if (c) partners.unshift(stem);
    }
    if (!partners.length) continue;
    seenStem.add(stem);
    const def = pickDef(defs, 'light') || pickDef(defs, 'dark');
    add(def.file, def.line, 'paired-token',
      `${name} と ${partners.join(' / ')}：同じ語幹の面/文字ペアは「薄い面 + 同系の濃い文字」の札を作る`);
  }

  /* --- D: family / fill-without-on-fill（--strict のときだけ） --- */
  /* --- E: unknown-token（常に） --- */
  for (const r of rules) {
    let usesFill = false, hasOnFill = false;
    for (const d of r.decls) {
      const names = varNames(d.value);
      if (!names.length) continue;
      const colorProp = isColorProp(d.prop);
      for (const n of names) {
        if (!tokens.has(n)) {
          if (colorProp || d.prop.startsWith('--'))
            add(r.file, d.line, 'unknown-token', `var(${n}) がどのファイルにも定義されていない：tokens.css を渡し忘れたか綴り違い`);
          continue;
        }
        if (!opts.strict || !colorProp) continue;
        /* 色以外のトークン（--sp-1 や --hair など）は box-shadow の長さとして正当。
           色に解決できるものだけを族の検査にかける。 */
        const def = pickDef(tokens.get(n), 'light'); if (!def) continue;
        if (!resolveColor(def.value, 'light', tokens) && !resolveColor(def.value, 'dark', tokens)) continue;
        const group = famGroup(d.prop); if (!group) continue;
        const fam = Object.keys(FAM).find(k => FAM[k](n));
        if (group === 'background' && FAM.line(n) && /gradient\(/.test(d.value)) continue;  /* 線から作る階調は許す */
        // These 7px pseudo-elements are graph nodes (a message and the activity row at the end of the thread), not UI surfaces.
        if (group === 'background' && n === '--line-blue' && NODE_SELECTORS.has(r.selector)) continue;
        if (fam === 'glow') {
          if (!(GLOW_FILE.test(r.file) && group === 'background' && /gradient\(/.test(d.value)))
            add(r.file, d.line, 'family', `${d.prop} に var(${n})：--glow-* は web/voice.css の通話中の背景（radial-gradient の background）だけで使える`);
        } else if (fam === 'diff' && !DIFF_FILE.test(r.file))
          add(r.file, d.line, 'family', `${d.prop} に var(${n})：--diff-* は web/git.css（git の差分・変更の一覧）だけで使える`);
        else if (!fam || !ALLOW[group].includes(fam))
          add(r.file, d.line, 'family', `${d.prop} に var(${n})：${group} が使えるのは ${ALLOW[group].map(x => '--' + x + '-*').join(' / ')} だけ`);
        if (group === 'background' && FAM.fill(n)) usesFill = true;
      }
      if (d.prop === 'color' && names.includes('--on-fill')) hasOnFill = true;
    }
    /* :hover などの状態違いは元の規則で文字色が決まっているので問わない。 */
    if (opts.strict && usesFill && !hasOnFill && !/[:.]?(hover|focus|active|disabled|focus-visible)/.test(r.selector))
      add(r.file, r.line, 'fill-without-on-fill', `${r.selector}：background に --fill-* を使うなら color:var(--on-fill) も同じ規則に書くこと`);
  }

  /* --- G: quiet-blue（--strict。無彩色の面のボタンに青い字） --- */
  if (opts.strict) for (const v of quietBlue(rules, files, scripts, blueLines)) add(v.file, v.line, 'quiet-blue', v.message);

  /* --- I: windows-text-cursor（Windows だけ OS の反転カーソルを避ける） --- */
  for (const v of windowsTextCursorViolations(allFiles, rules)) add(v.file, v.line, v.rule, v.message);

  /* --- H: font-family（常に。アプリが書く字は UI の書体） --- */
  V.push(...fontViolations(rules), ...fontViolations(cssRules(scripts)), ...fontSourceViolations([...files, ...scripts]));

  const order = new Map(files.map((f, i) => [f.name, i]));
  V.sort((a, b) => (order.get(a.file) - order.get(b.file)) || a.line - b.line || a.rule.localeCompare(b.rule));
  return V;
}

/* Windows の Chromium では OS の I-beam カーソルの反転が壊れることがあるので、
   文字を入力・選択する場所では実色の SVG に替える。macOS・Linux の OS 標準カーソル（大きさ・色の設定）を残すため、
   カスタムカーソルの値は :root[data-os="windows"] にだけ置き、ほかの OS では var() の fallback の text に落ちる。 */
function windowsTextCursorViolations(files, rules) {
  const style = files.find(f => /(^|\/)web\/style\.css$/.test(f.name));
  const index = files.find(f => /(^|\/)web\/index\.html$/.test(f.name));
  if (!style || !index) return [];
  const out = [];
  const add = (file, line, message) => out.push({ file, line, rule: 'windows-text-cursor', message });
  const styleRules = rules.filter(r => r.file === style.name);
  const definitions = [];
  for (const r of styleRules) for (const d of r.decls) if (d.prop === '--text-cursor') definitions.push({ rule: r, declaration: d });
  if (!definitions.length) {
    add(style.name, 1, '--text-cursor がありません：Windows の入力欄では OS の反転カーソルに頼らない実色カーソルを定義すること');
  } else {
    const { rule, declaration } = definitions[0];
    if (definitions.length > 1) add(rule.file, declaration.line, '--text-cursor の定義が複数あります');
    if (rule.selector.replace(/\s+/g, '') !== ':root[data-os="windows"]')
      add(rule.file, declaration.line, `--text-cursor は ${rule.selector} にあります：:root[data-os="windows"] にだけ定義し、macOS・Linux では OS の text カーソルのままにすること`);
    const value = declaration.value.replace(/\s+/g, ' ');
    if (!value.includes("stroke='%23ffffff'") || !value.includes("stroke-width='5'") || !value.includes("stroke='%23000000'") || !value.includes("stroke-width='2'"))
      add(rule.file, declaration.line, '--text-cursor の SVG は白い縁取りと濃い芯を持つこと（明暗どちらの面でも見えるように）');
    if (!/\)\s+12\s+12,text$/.test(value))
      add(rule.file, declaration.line, '--text-cursor は hotspot 12 12 と fallback の text を持つこと');
  }

  const editableInner = ':is(input:not([type=checkbox],[type=radio],[type=range],[type=file],[type=button],[type=submit],[type=reset],[type=image],[type=color]),textarea,[contenteditable]:not([contenteditable="false"])):not(:disabled):not([aria-disabled="true"])';
  const editable = `:where(${editableInner})`;
  const editableRule = styleRules.find(r => r.selector === editable);
  if (!editableRule) {
    add(style.name, 1, `入力できる input・textarea・contenteditable の全体規則は ${editable} にすること（詳細度を 0 にし、個別のカーソル指定を残す）`);
  } else if (!editableRule.decls.some(d => d.prop === 'cursor' && d.value === 'var(--text-cursor,text)')) {
    add(style.name, editableRule.line, '入力欄のカーソルは cursor:var(--text-cursor,text) にすること（Windows だけ SVG、ほかの OS は fallback の text）');
  }

  const scriptRules = cssRules(files.filter(f => SCRIPT_FILE.test(f.name)));
  for (const rule of [...rules, ...scriptRules]) {
    const name = rule.file.replace(/\\/g, '/');
    if (!/(^|\/)web\//.test(name) || /(^|\/)web\/(?:generated|vendor)\//.test(name)) continue;
    for (const declaration of rule.decls) {
      if (declaration.prop.toLowerCase() === 'cursor' && /^text(?:\s*!important)?$/i.test(declaration.value.trim()))
        add(rule.file, declaration.line, '裸の cursor:text を残さず、cursor:var(--text-cursor,text) にすること');
    }
  }

  const headEnd = index.text.indexOf('</head>');
  const head = index.text.slice(0, headEnd < 0 ? index.text.length : headEnd);
  const marker = /dataset\.os\s*=\s*['"]windows['"]/.test(head);
  const platform = /userAgentData\?\.platform/.test(head) && /navigator\.platform/.test(head) && /navigator\.userAgent/.test(head);
  if (!marker || !platform)
    add(index.name, 1, '最初の描画より前に OS を判定して documentElement.dataset.os = \'windows\' を付けること（userAgentData.platform・navigator.platform・userAgent の順に見る）');
  return out;
}

function lengthPx(value, tokens) {
  const raw = value.trim();
  if (/^[-+]?\d*\.?\d+px$/.test(raw)) return parseFloat(raw);
  if (raw === '0') return 0;
  const v = expand(raw, 'light', tokens).trim();
  if (/^[-+]?\d*\.?\d+px$/.test(v)) return parseFloat(v);
  if (v === '0') return 0;
  let m = v.match(/^calc\(\s*(-?\d*\.?\d+)\s*\*\s*(-?\d*\.?\d+)px\s*\)$/);
  if (m) return parseFloat(m[1]) * parseFloat(m[2]);
  m = v.match(/^calc\(\s*(-?\d*\.?\d+)px\s*\*\s*(-?\d*\.?\d+)\s*\)$/);
  if (m) return parseFloat(m[1]) * parseFloat(m[2]);
  return null;
}
function outlineWidthPx(value, tokens) {
  if (/^(none|0|0px)\b/.test(value.trim())) return 0;
  for (const part of splitTop(value)) {
    const n = lengthPx(part, tokens);
    if (n != null) return n;
  }
  return null;
}
function outerShadowRing(value, tokens) {
  for (const part of splitTop(value, 'comma')) {
    if (/\binset\b/.test(part)) continue;
    const lengths = [];
    for (const token of splitTop(part)) {
      const n = lengthPx(token, tokens);
      if (n != null) lengths.push(n);
    }
    if (lengths.length >= 4 && lengths[0] === 0 && lengths[1] === 0 && lengths[2] === 0 && lengths[3] >= 2) return part.trim();
  }
  return null;
}
/* outer-ring が見るのは選択・フォーカスを示す太い輪。浮いた窓の 1px の縁、surface 色の
   アバターの切り抜き・未読点の切り抜き、話している人の color-mix の光は対象外。
   状態はセレクターから、色は宣言の色の位置に直接置いた var(--line-blue / --line-focus /
   --fill-primary) から見る（color-mix の光を輪と混ぜない）。 */
const RING_STATE = /:(?:focus|focus-visible|focus-within)\b|\.(?:kbd|active|is-active|sel|on|focus)\b|\[(?:aria-selected|aria-pressed|data-selected|data-active)(?:[\]=]|=)/;
const RING_COLOR_TOKEN = /^var\(\s*--(?:line-blue|line-focus|fill-primary)\s*\)$/;
const SURFACE_TOKEN = /^var\(\s*--surface-/;
function shadowTokens(value) {
  return splitTop(value, 'comma').flatMap(part => splitTop(part)).map(part => part.replace(/!important$/, ''));
}
function hasRingColor(value) {
  return shadowTokens(value).some(part => RING_COLOR_TOKEN.test(part));
}
function ringTarget(selector, value) {
  if (!hasRingColor(value) && shadowTokens(value).some(part => SURFACE_TOKEN.test(part))) return false;
  return RING_STATE.test(selector) || hasRingColor(value);
}
function ringViolations(rules, tokens, outerRingLines) {
  const out = [];
  const allowed = (r, line) => (outerRingLines.get(r.file) || new Set()).has(line);
  for (const r of rules) {
    const outline = last(r.decls, d => d.prop === 'outline');
    const widthD = last(r.decls, d => d.prop === 'outline-width');
    if (outline && ringTarget(r.selector, outline.value)) {
      const width = widthD ? lengthPx(widthD.value, tokens) : outlineWidthPx(outline.value, tokens);
      if (width != null && width >= 2) {
        const offsetD = last(r.decls, d => d.prop === 'outline-offset');
        const offset = offsetD ? lengthPx(offsetD.value, tokens) : 0;
        if (offset != null && offset > -width && !allowed(r, outline.line))
          out.push({ file: r.file, line: outline.line, rule: 'outer-ring',
            message: `${r.selector}: outline is drawn outside (width ${width}px, offset ${offset}px). Use outline-offset at most -width, or /* allow-outer-ring: reason */ on the same line` });
      }
    }
    for (const d of r.decls.filter(d => d.prop === 'box-shadow' && ringTarget(r.selector, d.value))) {
      const part = outerShadowRing(d.value, tokens);
      if (part && !allowed(r, d.line))
        out.push({ file: r.file, line: d.line, rule: 'outer-ring',
          message: `${r.selector}: spread-only box-shadow ring is outside (${part.slice(0, 60)}). Use inset, or /* allow-outer-ring: reason */ on the same line` });
    }
  }
  return out;
}
function ringSourceViolations(files, outerRingLines) {
  const out = [];
  const noTokens = new Map();
  for (const f of files) {
    if (!/\.(mjs|cjs|js|ts|tsx)$/.test(f.name)) continue;
    const allow = outerRingLines.get(f.name) || new Set();
    for (const m of f.text.matchAll(/\boutline\s*:\s*(['"])(.*?)\1/g)) {
      if (!hasRingColor(m[2])) continue;
      const width = outlineWidthPx(m[2], noTokens);
      if (width == null || width < 2) continue;
      const after = f.text.slice(m.index, m.index + 260);
      const om = after.match(/\boutlineOffset\s*:\s*(['"])(.*?)\1/) || after.match(/\boutlineOffset\s*:\s*(-?\d*\.?\d+)/);
      const offset = om ? outlineWidthPx(om[2] ?? om[1], noTokens) : 0;
      const line = f.text.slice(0, m.index).split('\n').length;
      if (offset != null && offset > -width && !allow.has(line))
        out.push({ file: f.name, line, rule: 'outer-ring', message: 'inline style outline is drawn outside. Use outlineOffset at most -width' });
    }
    for (const m of f.text.matchAll(/\b(?:boxShadow|['"]box-shadow['"])\s*:\s*(['"])(.*?)\1/g)) {
      if (!hasRingColor(m[2])) continue;
      const part = outerShadowRing(m[2], noTokens);
      const line = f.text.slice(0, m.index).split('\n').length;
      if (part && !allow.has(line))
        out.push({ file: f.name, line, rule: 'outer-ring', message: 'inline style box-shadow ring is drawn outside. Use inset' });
    }
  }
  return out;
}

/* 規則の主語（セレクターの最後の複合）のクラスと属性。:hover・::before などの状態違い・別の要素は問わないので null。
   :not() :is() :where() :has() は中身ごと落とす（主語のクラスを足さない側に倒す）。 */
function subjects(selector) {
  const out = [];
  for (const sel of splitTop(selector, 'comma')) {
    const flat = sel.replace(/:(not|is|where|has)\((?:[^()]|\([^()]*\))*\)/g, '').trim();
    const parts = flat.split(/\s*[\s>+~]\s*/).filter(Boolean), subject = parts.pop() ?? '';
    if (subject.includes(':')) continue;
    const classes = [...subject.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map(m => m[1]);
    if (!classes.length) continue;
    const attrs = subject.match(/\[[^\]]*\]/g) ?? [];
    const spec = (flat.match(/#[\w-]+/g)?.length ?? 0) * 100 + (flat.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g)?.length ?? 0);
    /* 祖先の側のクラス（.gp .wbadge.here の gp）。別の場所の規則どうしを重ねないために使う */
    const context = parts.flatMap(p => [...p.matchAll(/[.#](-?[_a-zA-Z][\w-]*)/g)].map(m => m[1]));
    out.push({ classes, attrs, spec, context });
  }
  return out;
}
/* クラスの組を集める。CSS の主語・html の class 属性・.mjs の文字列（クラスの名前だけが空白で並ぶもの。${…} は外す）。
   知らないクラスは捨て、知っているクラスが 1 つ以上あれば組にする（1 つだけの組は、そのクラスの規則どうしの重なり） */
function compositions(rules, files, scripts, known) {
  const sets = new Map();
  const put = (names, where) => {
    const c = [...new Set(names.filter(n => known.has(n)))].sort();
    if (c.length && !sets.has(c.join(' '))) sets.set(c.join(' '), { classes: new Set(c), where });
  };
  for (const r of rules) for (const s of subjects(r.selector)) put(s.classes, `${r.file}:${r.line}`);
  for (const f of files) if (f.name.endsWith('.html'))
    for (const m of f.text.matchAll(/\sclass\s*=\s*"([^"]*)"/g)) put(m[1].split(/\s+/), `${f.name}:${f.text.slice(0, m.index).split('\n').length}`);
  for (const f of scripts)
    for (const m of f.text.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
      const s = m[2].replace(/\$\{[^}]*\}/g, ' ').trim();
      if (!/^-?[a-z][\w-]*(\s+-?[a-z][\w-]*)*$/.test(s)) continue;
      put(s.split(/\s+/), `${f.name}:${f.text.slice(0, m.index).split('\n').length}`);
    }
  return [...sets.values()];
}
function quietBlue(rules, files, scripts, blueLines) {
  /* 色の宣言を主語ごとに並べる。順序は渡したファイルの順と行（後ろが勝つ） */
  const decls = [];
  let order = 0;
  for (const r of rules) {
    if (r.step) continue;
    for (const d of r.decls) {
      const kind = d.prop === 'color' ? 'color' : (d.prop === 'background' || d.prop === 'background-color') ? 'bg' : null;
      if (!kind) continue;
      order++;
      for (const s of subjects(r.selector)) decls.push({ ...s, kind, value: d.value, file: r.file, line: d.line, order });
    }
  }
  const known = new Set(decls.flatMap(d => d.classes));
  const win = (list) => list.reduce((a, b) => (!a || b.spec > a.spec || (b.spec === a.spec && b.order > a.order)) ? b : a, null);
  const found = new Map();
  for (const c of compositions(rules, files, scripts, known)) {
    const on = decls.filter(d => d.classes.every(n => c.classes.has(n)));
    /* 面はいつもの状態（属性の付かない主語）で決まるものだけを見る */
    const bg = win(on.filter(d => d.kind === 'bg' && !d.attrs.length));
    if (!bg || !/^var\(\s*--surface-/.test(bg.value.trim())) continue;
    /* 祖先の条件は、片方がもう片方を含むときだけ同じ場所と見なす（.a .btn の面と .b .btn の青は重ねない） */
    const near = (x, y) => x.context.every(n => y.context.includes(n)) || y.context.every(n => x.context.includes(n));
    for (const blue of on.filter(d => d.kind === 'color' && /var\(\s*--ink-blue\s*\)/.test(d.value) && near(d, bg))) {
      /* その青の規則が効く状態で、ほかの color が勝っていないか */
      const rival = win(on.filter(d => d.kind === 'color' && d.attrs.every(a => blue.attrs.includes(a))));
      if (rival !== blue) continue;
      const key = `${blue.file}:${blue.line}`;
      if (found.has(key) || (blueLines.get(blue.file) ?? new Set()).has(blue.line)) continue;
      found.set(key, { file: blue.file, line: blue.line,
        message: `.${[...c.classes].join('.')}（${c.where}）は ${bg.file}:${bg.line} の無彩色の面 ${bg.value} に青い字：`
          + `ボタンは --ink / --ink-strong の字にする。青の役割（リンク・今のブランチ・効いている絞り込み・選んでいる印）なら同じ行に /* allow-blue: 役割 */` });
    }
  }
  return [...found.values()];
}
const last = (arr, f) => { let r = null; for (const x of arr) if (f(x)) r = x; return r; };
const label = v => { const n = varNames(v); return n.length ? n[0] + ' ' : ''; };
function famGroup(p) {
  if (p === 'background' || p.startsWith('background')) return 'background';
  if (p === 'color') return 'color';
  if (p.startsWith('border') || p.startsWith('outline') || p === 'box-shadow') return 'border';
  if (p === 'fill' || p === 'stroke') return 'svg';
  if (p.startsWith('text-decoration')) return 'decoration';
  return null;
}
/* 線として見えない値（0 / none / transparent だけ）は枠線に数えない。 */
const invisibleLine = v => /^(0|none|0px|transparent|initial|inherit|unset)$/.test(v.trim()) || /^0(px)?\s+(solid|dashed|dotted)/.test(v.trim())
  || (/\btransparent\b/.test(v) && !/var\(|#|rgb|hsl/.test(v));   /* 1px solid transparent は場所取りで、線ではない */
/* inset の影で片側に線を置いたもの: inset x 0 0 color / inset 0 y 0 color の形（ぼかし 0、片方の offset だけ非 0）。 */
function insetLine(v) {
  for (const part of splitTop(v, 'comma')) {
    const t = part.trim(); if (!/\binset\b/.test(t)) continue;
    const nums = t.replace(/\binset\b/, '').match(/-?\d*\.?\d+(px)?/g) || [];
    if (nums.length < 2) continue;
    const [x, y, blur = '0'] = nums.map(parseFloat);
    if (blur === 0 && ((x !== 0) !== (y !== 0))) return t;
  }
  return null;
}
/* 値の中の色リテラルを拾う。url() と var() の中身は落とす（url は色ではなく、var の中は
   トークン側の責任）。名前付き色は単語境界で見る（predicate の red を拾わないため）。 */
function findLiterals(value) {
  let v = value.replace(/url\((?:[^()]|\([^()]*\))*\)/gi, ' ');
  let prev; do { prev = v; v = v.replace(/var\((?:[^()]|\([^()]*\))*\)/gi, ' '); } while (v !== prev);
  const out = [];
  for (const m of v.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) out.push(m[0]);
  for (const m of v.matchAll(/\b(rgba?|hsla?|hwb|oklch|oklab|lab|lch)\s*\(/gi)) out.push(m[1].toLowerCase() + '()');
  for (const m of v.toLowerCase().matchAll(/[a-z][a-z-]*/g))
    if (NAMED[m[0]] && !EXEMPT_WORDS.has(m[0])) out.push(m[0]);
  return [...new Set(out)];
}

/* ==================== 書体（font-family） ====================
   既定以外の書体はコード表示と、機械の文字列として許可した既存の宣言に限る。 */
const FONT_CODE = {
  'web/style.css': ['code', '.src-body', '.m.user.cmd .cmd-text', '.m.user.cmd .cmd-fold>summary .first', '.m.user.cmd .cmd-out', '.md-b.md-code',
    ':is(#prompt,#thPrompt,#chFeedPrompt,#wkPrompt) code', '.cbox.shell :is(#prompt,#thPrompt,#chFeedPrompt,#wkPrompt)'],
  'web/tools.css': ['.tc-term', '.tc-diff', '.tc-appr .ln .tc-main', '.cu-ap .ap-chg code'],
  'web/git.css': ['.gp .code', '.gp .dx'],
  'web/file-preview.css': ['.file-preview-source'],
  'web/agent-row.css': ['.ar2-cmd code'],
  'web/context.css': ['.hk-cmd', '.hk-input.mono', '.mcp-field textarea'],
  'web/pages/pages.css': ['.file-preview-document code', '.source'],
  'web/ui/preview/preview.css': ['.doc-code .source', '.doc-json .jtree', '.doc-diff'],
};
const normSel = s => s.replace(/\s+/g, ' ').replace(/\s*([,>+~])\s*/g, '$1').trim();
const relativeFile = file => (path.isAbsolute(file) ? path.relative(ROOT, file) : file).replace(/\\/g, '/');
/* UI の書体のままか。font-family は var(--font) か継承の語だけ。font の一括指定は最後の語（書体の部分）が var(--font)。 */
function uiFont(prop, value) {
  const v = value.replace(/!important\s*$/i, '').trim();
  if (v === 'var(--font)' || /^(inherit|unset)$/i.test(v)) return true;
  if (prop === 'font-family') return false;
  const parts = splitTop(v);
  return parts.length > 1 && parts[parts.length - 1] === 'var(--font)';
}
function fontViolations(rules, observed = new Set()) {
  const machineStrings = new Set(MACHINE_STRING_FONTS);
  const out = [];
  for (const rule of rules) for (const declaration of rule.decls) {
    const { line, value } = declaration;
    const prop = declaration.prop.toLowerCase();
    if (declaration.prop === '--font') {
      const file = relativeFile(rule.file);
      const standalone = FONT_PAGES.includes(file) || file === 'web/visualize-document.mjs';
      const matchesSharedFont = standalone && rule.selector === ':root' && value === DEFAULT_UI_FONT;
      if (!matchesSharedFont && !['web/tokens.css', 'mobile/www/tokens.css'].includes(file)) {
        out.push(fontIssue(rule.file, line, `${rule.selector} { --font: ${value} }`));
      }
      continue;
    }
    if (prop !== 'font-family' && prop !== 'font') continue;
    if (uiFont(prop, value)) continue;
    const file = relativeFile(rule.file);
    const selector = normSel(rule.selector);
    const target = `${file} | ${selector}`;
    if (FONT_CODE[file]?.includes(selector)) {
      observed.add(target);
      continue;
    }
    const key = `${target} | ${prop}: ${value}`;
    if (machineStrings.delete(key)) {
      observed.add(key);
      continue;
    }
    out.push(fontIssue(rule.file, line, `${selector} { ${prop}: ${value} }`));
  }
  return out;
}
function fontIssue(file, line, assignment) {
  return { file, line, rule: 'font-family', message: `${assignment}：アプリが書く字は UI の書体（var(--font)）。数字の幅は font-variant-numeric:tabular-nums でそろえる` };
}
function cssRules(files) {
  const rules = [];
  for (const { name, text } of files) {
    if (name.endsWith('.css')) {
      rules.push(...parseCss(stripComments(text), name));
      continue;
    }
    if (/<style\b|\sstyle\s*=/i.test(text)) rules.push(...parseCss(stripComments(htmlToCss(text)), name));
    if (!SCRIPT_FILE.test(name)) continue;
    // 可視化のように CSS を定数に置いて、後から <style> へ埋め込む箇所。
    for (const match of text.matchAll(/^\s*(?:const\s+\w+|[\w.]+\.textContent)\s*=\s*`(\s*(?::root|[.#]?[\w-]+)\s*\{[^`]+)`/gm)) {
      const start = match.index + match[0].indexOf('`') + 1;
      const padding = text.slice(0, start).replace(/[^\n]/g, '');
      rules.push(...parseCss(padding + stripComments(match[1]), name));
    }
  }
  return rules;
}
function fontSourceViolations(files) {
  const out = [];
  for (const { name, text } of files) {
    if (!/\.(?:html|mjs|cjs|js)$/.test(name)) continue;
    const lines = text.split('\n');
    for (const [index, line] of lines.entries()) {
      if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue;
      const utility = line.match(/(?:^|[\s"'\x60:])font-(?:mono|serif|sans|\[(?:family-name:[^\]]+|[a-zA-Z_'"][^\]]*)\])(?=[\s"'\x60]|$)/);
      const assignment = line.match(/(?:\.style\s*\.\s*(fontFamily|font)\s*=|\b(fontFamily)\s*:|\.style\s*\.\s*setProperty\(\s*['"](font-family|font)['"]\s*,)\s*(?:['"](.*?)['"])?/);
      if (utility) out.push(fontIssue(name, index + 1, utility[0].trim()));
      if (assignment) {
        const prop = (assignment[1] ?? assignment[2] ?? assignment[3]) === 'font' ? 'font' : 'font-family';
        if (!uiFont(prop, assignment[4] ?? '')) out.push(fontIssue(name, index + 1, assignment[0].trim()));
      }
    }
  }
  return out;
}
/* 書体の規則だけを回す（トークンを読まない別の窓にも掛ける）。 */
export function lintFonts(files) {
  const observed = new Set();
  const violations = [...fontViolations(cssRules(files), observed), ...fontSourceViolations(files)];
  const allowed = Object.entries(FONT_CODE).flatMap(([file, selectors]) => selectors.map(s => `${file} | ${s}`));
  const unused = [...allowed, ...MACHINE_STRING_FONTS].filter(key => !observed.has(key));
  return { violations, unused };
}

export const FONT_ROOTS = ['web', 'desktop', 'mobile/www'];
export const FONT_PAGES = [
  'core/auth/oauth-page.mjs',
  'core/remote/device-proxy.mjs',
  'mobile/android/remote-core/src/main/kotlin/dev/pleiad/app/remote/DeviceProxy.kt',
  'mobile/ios/remote-core/Sources/PleiadRemote/DeviceProxy.swift',
];
export function isFontSource(file) {
  const name = relativeFile(file);
  if (FONT_PAGES.includes(name)) return true;
  return FONT_ROOTS.some(root => name.startsWith(root + '/')) && /\.(css|html|mjs|cjs|js)$/.test(name)
    && !name.split('/').some(dir => dir.startsWith('.') || ['vendor', 'locales', 'node_modules'].includes(dir));
}

function stagedFontFiles() {
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return git('diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z', '--').split('\0')
    .filter(isFontSource).map(name => ({ name, text: git('show', `:${name}`) }));
}

/* ==================== 動きの直書き（Issue #184 段 2） ====================
   transition / animation の宣言に直書きした「0 でない長さ」と「曲線の関数」を数える。数え方は
   tests/lint-motion.mjs と同じラチェット（ファイルごとの件数が基準を超えたら落ち、減ったら基準を下げてよい）。
   長さは var(--dur…) や --dur-* に、曲線は var(--ease-…) にまとめる。var() の中身（既定値）は数えない。
   0s と keyword（ease・linear・step-end）は数えない。定義の場所の tokens.css は対象外。
   対象は FONT_ROOTS 以下の .css / .html と、CSS を定数に置いた .mjs（web/pages・web/ui・mobile/www を含む）。 */
const MOTION_BASELINE_FILE = new URL('./design-motion-baseline.json', import.meta.url);
const MOTION_PROP = /^(?:-webkit-)?(?:transition|animation)(?:-(?:duration|delay|timing-function))?$/i;
const MOTION_TOKEN_FILES = new Set(['web/tokens.css', 'mobile/www/tokens.css', 'packages/design-tokens/tokens.css']);
export function motionLiterals(value) {
  let v = value;
  let prev; do { prev = v; v = v.replace(/var\((?:[^()]|\([^()]*\))*\)/gi, ' '); } while (v !== prev);
  const out = [];
  for (const m of v.matchAll(/(?<![\w.-])(\d*\.?\d+)(ms|s)\b/gi)) if (Number(m[1]) !== 0) out.push(m[0]);
  for (const m of v.matchAll(/\b(cubic-bezier|linear)\s*\(/gi)) out.push(m[1].toLowerCase() + '()');
  return out;
}
/* ファイル名 → 件数。 */
export function motionCounts(files) {
  const counts = {};
  for (const rule of cssRules(files)) {
    const file = relativeFile(rule.file);
    if (MOTION_TOKEN_FILES.has(file)) continue;
    for (const d of rule.decls) {
      if (!MOTION_PROP.test(d.prop)) continue;
      const n = motionLiterals(d.value).length;
      if (n) counts[file] = (counts[file] ?? 0) + n;
    }
  }
  return counts;
}
export function motionBaseline() {
  return JSON.parse(readFileSync(MOTION_BASELINE_FILE, 'utf8')).files;
}
/* 基準と比べる。増えた・基準に無いファイルに出た → fail。減った → 基準を下げる合図（reduced）。 */
export function checkMotion(counts, baseline = motionBaseline()) {
  const fail = [], reduced = [];
  for (const file of [...new Set([...Object.keys(baseline), ...Object.keys(counts)])].sort()) {
    const now = counts[file] ?? 0, was = baseline[file] ?? 0;
    if (now > was) fail.push(`${file}: ${now} 件（基準 ${was}）。長さは var(--dur…)、曲線は var(--ease-…) にする`);
    else if (now < was) reduced.push(`${file}: ${was} → ${now}`);
  }
  return { fail, reduced };
}
export function motionBaselineText(counts) {
  const files = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return JSON.stringify({
    about: 'transition / animation の宣言に直書きした長さと曲線の件数（tests/lint-design.mjs の motionCounts）。増やさない。減らしたら node tests/lint-design.mjs --update-motion-baseline で下げる。',
    files,
  }, null, 2) + '\n';
}
export function motionFiles(root = ROOT) {
  const out = [];
  const walk = dir => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith('.') && !['vendor', 'locales', 'node_modules', 'generated'].includes(e.name)) walk(p); }
      else if (isFontSource(p)) out.push(p);
    }
  };
  for (const r of FONT_ROOTS) if (existsSync(path.join(root, r))) walk(path.join(root, r));
  return out;
}

/* ==================== 出力 ==================== */
export function report(V, files, opts) {
  if (opts.json) { console.log(JSON.stringify(V, null, 2)); return V.length ? 1 : 0; }
  for (const v of V) console.log(`${v.file}:${v.line}  [${v.rule}]  ${v.message}`);
  const counts = files.map(f => [f.name, V.filter(v => v.file === f.name).length]).filter(x => x[1]);
  console.log(`${V.length} 件の違反 (${counts.map(([n, c]) => `${n}: ${c}`).join(', ') || 'なし'})`);
  return V.length ? 1 : 0;
}

/* ==================== 自己診断 ==================== */
export function selftest(log = console.log) {
  const chip = ':root{--danger-bg:#fbe3da;--danger-fg:#9c3312}\n.chip{background:var(--danger-bg);color:var(--danger-fg)}';
  const cursorSvg = 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'24\' height=\'24\' viewBox=\'0 0 24 24\'%3E%3Cpath d=\'M8 4h8M8 20h8M12 4v16\' fill=\'none\' stroke=\'%23ffffff\' stroke-width=\'5\' stroke-linecap=\'round\'/%3E%3Cpath d=\'M8 4h8M8 20h8M12 4v16\' fill=\'none\' stroke=\'%23000000\' stroke-width=\'2\' stroke-linecap=\'round\'/%3E%3C/svg%3E") 12 12,text';
  const cursorEditableInner = ':is(input:not([type=checkbox],[type=radio],[type=range],[type=file],[type=button],[type=submit],[type=reset],[type=image],[type=color]),textarea,[contenteditable]:not([contenteditable="false"])):not(:disabled):not([aria-disabled="true"])';
  const cursorEditable = `:where(${cursorEditableInner})`;
  const cursorCss = `:root[data-os="windows"]{--text-cursor:${cursorSvg}}\n${cursorEditable}{cursor:var(--text-cursor,text)}\n:is(#prompt,#thPrompt,#chFeedPrompt,#wkPrompt){cursor:var(--text-cursor,text)}`;
  const cursorCssWithoutWhere = cursorCss.replace(cursorEditable, cursorEditableInner);
  const cursorHtml = '<head><script>navigator.userAgentData?.platform;navigator.platform;navigator.userAgent;document.documentElement.dataset.os="windows"</script></head>';
  const cases = [
    ['印を生の親で数えると落ちる', [{ name: 'web/list.mjs', text: 'behind.set(task.parentSessionId, 1)' }], {}, V => V.some(v => v.rule === 'work-owner')],
    ['会話の一覧から印を作ると落ちる', [{ name: 'web/list.ts', text: 'const ids = Object.values(thread.sessions);\nreturn ids.some(id => runningIds.has(id))' }], {}, V => V.some(v => v.rule === 'work-owner')],
    ['印に関係のない会話の参照は通る', [{ name: 'web/list.mjs', text: 'const parent = task.parentSessionId' }], {}, V => !V.some(v => v.rule === 'work-owner')],
    ['薄赤の面 + 濃赤の文字は落ちる', [{ name: 'a.css', text: chip }], {}, V => V.some(v => v.rule === 'same-hue-pair')],
    ['Windows のテキストカーソル: OS の印の下の SVG と fallback は通る',
      [{ name: 'web/style.css', text: cursorCss }, { name: 'web/index.html', text: cursorHtml }], {},
      V => !V.some(v => v.rule === 'windows-text-cursor')],
    ['Windows のテキストカーソルを OS なしで定義すると落ちる',
      [{ name: 'web/style.css', text: cursorCss.replace(':root[data-os="windows"]', ':root') }, { name: 'web/index.html', text: cursorHtml }], {},
      V => V.some(v => v.rule === 'windows-text-cursor' && /data-os/.test(v.message))],
    ['Windows の判定の印が無ければ落ちる',
      [{ name: 'web/style.css', text: cursorCss }, { name: 'web/index.html', text: '<head></head>' }], {},
      V => V.some(v => v.rule === 'windows-text-cursor' && v.file.endsWith('index.html'))],
    ['裸の cursor:text は CSS を文字で持つスクリプトでも落ちる',
      [{ name: 'web/style.css', text: cursorCss }, { name: 'web/index.html', text: cursorHtml }, { name: 'web/extra.mjs', text: 'const css=`.x{cursor:text}.y{cursor:text!important}`;' }], {},
      V => V.filter(v => v.rule === 'windows-text-cursor' && v.file.endsWith('extra.mjs') && /裸の cursor:text/.test(v.message)).length === 2],
    [':where でない入力欄全体の規則は落ちる',
      [{ name: 'web/style.css', text: cursorCssWithoutWhere }, { name: 'web/index.html', text: cursorHtml }], {},
      V => V.some(v => v.rule === 'windows-text-cursor' && /:where/.test(v.message))],
    ['無彩色の面 + 青い文字は同系色の規則では通る', [{ name: 'b.css', text: ':root{--surface-1:#f7f8fb;--ink-blue:#3a499e}\n.a{background:var(--surface-1);color:var(--ink-blue)}' }], { strict: true },
      V => !V.some(v => v.rule === 'same-hue-pair' || v.rule === 'family')],
    ['-bg/-fg の語幹ペアを検出', [{ name: 'a.css', text: chip }], {}, V => V.some(v => v.rule === 'paired-token' && /--danger-bg/.test(v.message))],
    ['会話軸の節だけ線色で塗れる（一般の面は拒否）', [{ name: 'node.css', text: ':root{--line-blue:#5665cd}\n.thread.branched .mw.node:not(.card) .mw-gutter::before{background:var(--line-blue)}\n.button{background:var(--line-blue)}' }], { strict: true },
      V => V.filter(v => v.rule === 'family').length === 1 && V.find(v => v.rule === 'family').line === 3],
    ['--fill-* の面に --on-fill が無い', [{ name: 'c.css', text: ':root{--fill-primary:#3a499e;--on-fill:#f4f5ff;--ink:#1c2247}\n.b{background:var(--fill-primary);color:var(--ink)}' }], { strict: true },
      V => V.some(v => v.rule === 'fill-without-on-fill')],
    ['--glow-* は voice.css の gradient の背景だけ（ほかの場所・ほかのプロパティは拒否）',
      [{ name: 'voice.css', text: ':root{--glow-1:#4b63e8}\n.a{background:radial-gradient(closest-side,var(--glow-1) 0%,transparent 100%)}\n.b{background:var(--glow-1)}' }, { name: 'other.css', text: '.c{background:radial-gradient(var(--glow-1),transparent)}' }], { strict: true },
      V => V.filter(v => v.rule === 'family').map(v => `${v.file}:${v.line}`).join() === 'voice.css:3,other.css:1'],
    ['color-mix が解決される', [{ name: 'd.css', text: ':root{--surface-x:color-mix(in srgb,#ff0000 30%,#ffffff)}' }], {},
      V => V.some(v => v.rule === 'tinted-surface' && /--surface-x/.test(v.message))],
    ['片側の線（border-left / inset 影）を検出、角丸は拾わない',
      [{ name: 'e.css', text: ':root{--line:#c9cee0}\n.a{border-left:2px solid var(--line);border-top-left-radius:8px}\n.b{box-shadow:inset 3px 0 0 var(--line)}\n.c{box-shadow:0 8px 24px var(--line)}' }], {},
      V => V.filter(v => v.rule === 'one-sided-line').length === 2],
    ['枠線は --strict で落ち、allow-border の行は通る',
      [{ name: 'f.css', text: ':root{--line:#c9cee0}\n.a{border:1px solid var(--line)}\n.b{border:1px solid var(--line)} /* allow-border: 提示 HTML が溶けないため */\n.c{border:0;border-top-left-radius:8px;border-end-start-radius:4px}' }], { strict: true },
      V => V.filter(v => v.rule === 'border-use').length === 1 && V.find(v => v.rule === 'border-use').line === 2],
    ['outer ring: inset offsets pass, positive offsets fail, allow-outer-ring passes',
      [{ name: 'ring.css', text: `:root{--ring-width:2px;--ring-inset:calc(-1 * var(--ring-width))}
.ok:focus-visible{outline:var(--ring-width) solid blue;outline-offset:var(--ring-inset)}
.bad:focus-visible{outline:2px solid blue;outline-offset:1px}
.small:focus-visible{outline:2px solid blue;outline-offset:2px} /* allow-outer-ring: 16px box inside a 36px hit area with 10px padding */
.hair:focus-visible{outline:1px solid var(--line);outline-offset:0}` }], {},
      V => V.filter(v => v.rule === 'outer-ring').map(v => v.line).join(',') === '3'],
    ['outer ring: spread-only blue rings fail; inset, blurred, surface cutouts, halos, and 1px edges pass',
      [{ name: 'ring-shadow.css', text: `:root{--line-blue:#00f;--surface-paper:#fff}
.ok{box-shadow:inset 0 0 0 2px var(--line-blue)}
.bad{box-shadow:0 0 0 2px var(--line-blue)}
.soft{box-shadow:0 0 4px 2px var(--line-blue)}
.cut{box-shadow:0 0 0 2px var(--surface-paper)}
.halo{box-shadow:0 0 0 10px color-mix(in srgb,var(--line-blue) 22%,transparent)}
.pop:focus-within{box-shadow:0 0 0 1px var(--line)}` }], {},
      V => V.filter(v => v.rule === 'outer-ring').map(v => v.line).join(',') === '3'],
    ['outer ring: TSX inline styles are checked',
      [{ name: 'ring.tsx', text: `const bad={outline:'2px solid var(--line-blue)',outlineOffset:'0'};
const ok={outline:'2px solid var(--line-blue)',outlineOffset:'-2px'};
const shadow={boxShadow:'0 0 0 2px var(--line-blue)'};
const dot={boxShadow:'0 0 0 2px var(--surface-paper)'};` }], {},
      V => V.filter(v => v.rule === 'outer-ring').map(v => v.line).join(',') === '1,3'],
    ['html の <style> と style 属性の直書きの色が、その行番号で落ちる',
      [{ name: 'g.html', text: '<html>\n<style>\n.a{color:#9c3312}\n</style>\n<div style="background:#fbe3da;width:10px">x</div>\n</html>' }], {},
      V => V.filter(v => v.rule === 'color-literal').map(v => v.line).join(',') === '3,5'],
    ['JS が組み合わせるクラス（無彩色の面のボタン + 青い字）を落とし、allow-blue と面の無い組み合わせは通す',
      [{ name: 'h.css', text: ':root{--surface-2:#eef0f6;--ink:#1c2247;--ink-blue:#3a499e}\n.btn-quiet{background:var(--surface-2);color:var(--ink)}\n.on{color:var(--ink-blue)}\n.link{background:var(--surface-2);color:var(--ink-blue)} /* allow-blue: リンク */' },
       { name: 'h.mjs', text: "el('button', 'btn-quiet on');\nel('span', 'on');\nel('a', 'link');" }], { strict: true },
      V => V.filter(v => v.rule === 'quiet-blue').map(v => `${v.file}:${v.line}`).join() === 'h.css:3'],
    ['UI の書体以外（等幅・独自の書体）を落とし、var(--font)・継承・コード表示の一覧は通す',
      [{ name: 'web/git.css', text: '.a{font-family:var(--font-mono)}\n.b{font:600 12px/1.5 var(--font-mono)}\n.c{font-family:"Segoe UI",sans-serif}\n.d{font:12px/1.5 var(--font);font-variant-numeric:tabular-nums}\n.e{font-family:inherit}\n.gp .code{font-family:var(--font-mono)}' }], {},
      V => V.filter(v => v.rule === 'font-family').map(v => v.line).join(',') === '1,2,3'],
    ['画面の HTML と JavaScript に書いた別の書体も落とす',
      [{ name: 'web/sample.html', text: '<div class="font-mono"></div>\n<div style=\'font-family: serif\'></div>' },
       { name: 'web/sample.mjs', text: 'node.style.fontFamily = "Arial";\nnode.style.fontFamily = "var(--font)";\nconst css = `body{font:14px serif}`;' }], {},
      V => V.filter(v => v.rule === 'font-family').map(v => `${v.file}:${v.line}`).sort().join(',') === 'web/sample.html:1,web/sample.html:2,web/sample.mjs:1,web/sample.mjs:3'],
    ['独立ページに埋め込む --font は共通トークンと同じ値だけを許す',
      [{ name: 'web/visualize-document.mjs', text: '<style>:root{--font:' + DEFAULT_UI_FONT + '}\nbody{font:14px/1.5 var(--font)}\n:root{--font:serif}</style>' }], {},
      V => V.filter(v => v.rule === 'font-family').map(v => v.line).join(',') === '3'],
    ['機械の文字列として許可した宣言でも、同じ宣言の重複や別の書体を落とす',
      [{ name: 'web/style.css', text: '.cw-host{font-family:var(--font-mono)}\n.cw-host{font-family:var(--font-mono)}\n.cw-host{font-family:serif}' }], {},
      V => V.filter(v => v.rule === 'font-family').map(v => v.line).join(',') === '2,3'],
  ];
  let ok = true;
  for (const [name, files, opt, check] of cases) {
    const V = lint(files, { strict: false, ...opt });
    const pass = check(V); ok = ok && pass;
    log(`${pass ? 'PASS' : 'FAIL'}  ${name}`);
    if (!pass) V.forEach(v => log(`        ${v.rule}: ${v.message}`));
  }
  const motionCases = [
    ['動きの直書き: 長さと曲線を数え、var()・0s・keyword・tokens.css は数えない',
      () => motionCounts([
        { name: 'web/m1.css', text: '.a{transition:opacity 120ms cubic-bezier(.2,.7,.2,1),transform var(--dur) var(--ease-out)}\n.b{animation:x var(--dur-flash,1.2s) ease infinite;transition:visibility 0s linear var(--dur)}\n.c{animation:spin 1s linear infinite}' },
        { name: 'web/tokens.css', text: ':root{--dur:240ms}\n.z{transition:opacity 300ms}' },
      ]), c => JSON.stringify(c) === '{"web/m1.css":3}'],
    ['動きの直書き: web/pages・html の <style>・JS に置いた CSS も数える',
      () => motionCounts([
        { name: 'web/pages/p.css', text: '.a{animation-duration:2s}' },
        { name: 'web/p.html', text: '<style>\n.a{transition:all .3s}\n</style>' },
        { name: 'web/p.mjs', text: 'const CSS = `.a{transition:opacity 250ms ease}\n.b{color:red}`;\nnode.style.x = 1;' },
      ]), c => c['web/pages/p.css'] === 1 && c['web/p.html'] === 1 && c['web/p.mjs'] === 1],
    ['動きの直書き: 増えたら落ち、減ったら合図、基準に無いファイルの追加も落ちる',
      () => checkMotion({ 'a.css': 3, 'b.css': 1, 'c.css': 1 }, { 'a.css': 2, 'b.css': 2 }),
      r => r.fail.length === 2 && r.reduced.length === 1 && /^a\.css/.test(r.fail[0]) && /^c\.css/.test(r.fail[1])],
  ];
  for (const [name, run, check] of motionCases) {
    const pass = check(run()); ok = ok && pass;
    log(`${pass ? 'PASS' : 'FAIL'}  ${name}`);
  }
  return ok ? 0 : 1;
}

/* ==================== CLI ==================== */
/* 無いファイルは例外にする（プロセスは落とさない。テストから呼ばれたとき runner ごと止めないため）。 */
export function readFiles(paths) {
  return paths.map(p => {
    if (!existsSync(p)) throw new Error(`ファイルが無い: ${p}`);
    return { name: p.replace(/\\/g, '/'), text: readFileSync(p, 'utf8') };
  });
}

/* import されたときは何もしない。直接実行されたときだけ引数を読む。 */
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const argv = process.argv.slice(2);
  const opts = { strict: argv.includes('--strict'), json: argv.includes('--json') };
  const paths = argv.filter(a => !a.startsWith('--'));
  if (argv.includes('--selftest')) process.exit(selftest());
  else if (argv.includes('--motion') || argv.includes('--update-motion-baseline')) {
    const counts = motionCounts(readFiles(motionFiles()));
    if (argv.includes('--update-motion-baseline')) {
      writeFileSync(MOTION_BASELINE_FILE, motionBaselineText(counts));
      console.log(`基準を書いた: ${Object.values(counts).reduce((a, b) => a + b, 0)} 件`);
      process.exit(0);
    }
    const { fail, reduced } = checkMotion(counts);
    for (const f of fail) console.log(`FAIL  ${f}`);
    for (const r of reduced) console.log(`減った  ${r}（--update-motion-baseline で基準を下げる）`);
    console.log(fail.length ? `${fail.length} ファイルで増えた` : `動きの直書きは基準以内（${Object.values(counts).reduce((a, b) => a + b, 0)} 件）`);
    process.exit(fail.length ? 1 : 0);
  }
  else if (argv.includes('--staged-fonts')) {
    const files = stagedFontFiles();
    process.exit(report(lintFonts(files).violations, files, opts));
  }
  else if (!paths.length) {
    console.log(`使い方: node tests/lint-design.mjs <file...> [--strict] [--json] [--selftest]

  .css と .html（<style> ブロックと style 属性）を検査する。.mjs などはクラスの組み合わせを拾うために読む。
  トークン定義は渡された全ファイルから集めるので、
  var(--…) を解決するには tokens.css も一緒に渡すこと。

    --strict    族の検査（family / fill-without-on-fill / token-outside-root / border-use / quiet-blue）も行う
    --json      {file,line,rule,message} の配列で出す
    --selftest  内蔵のテストを走らせる
    --staged-fonts  コミットに含まれる UI ファイルの書体を検査する

  規則: color-literal / same-hue-pair / tinted-surface / paired-token / one-sided-line / family
        fill-without-on-fill / token-outside-root / border-use / quiet-blue / unknown-token / font-family`);
    process.exit(0);
  } else {
    let files;
    try { files = readFiles(paths); } catch (e) { console.error(e.message); process.exit(2); }
    process.exit(report(lint(files, opts), files, opts));
  }
}
