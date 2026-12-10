// 枠線の決まり（人の指示）: 区切りは枠線でなく、面の階調・影・余白で作る。片側の線も使わない。
// 見る所: site/*.css（tokens.css は生成物なので除く。legal.css は規約ページも同じサイトなので除かない）と、
//        site/**/*.html の <style>・style 属性、site/*.js の style.border*・style.outline*。
// 落とすもの:
//   border          border・border-top/right/bottom/left・border-block/inline(-start/-end) と、その -width/-style/-color・border-image
//   outline         フォーカス（:focus・:focus-visible・:focus-within）の外の outline
//   ring-shadow     box-shadow（--shadow* の変数も）の「0 0 0 Npx」の輪（inset も）
//   line-shadow     box-shadow の「0 1px 0」「inset 0 -1px 0」のような片側だけのぼかし 0 の線
//   js-border       JS から style の border・outline に見える線を入れる
// 通すもの: border: 0・none・hidden、幅 0、transparent、border-radius、border-collapse、outline: none・0、フォーカスの outline、やわらかい影
// 例外: 同じ行に `/* lint-border: ok 理由 */`（HTML は <!-- lint-border: ok 理由 -->、JS は // lint-border: ok 理由）。理由が空なら、それも違反。
//
//     node site/tools/lint-border.mjs [ファイル…]     （引数が無ければ site の実物）
import fs from "node:fs";
import path from "node:path";
import { SITE, read, rel, parseArgs, siteFiles, walk, parseCss, cssFromHtml, splitTop, escapeOn, report } from "./lint-lib.mjs";

const BORDER_PROP = /^border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-(width|style|color))?$|^border-image(-\w+)?$/;
const INVISIBLE = /^(none|hidden|0|0px|0em|0rem|initial|inherit|unset|transparent|currentcolor\s+none)$/i;
const FOCUS_SEL = /:focus(-visible|-within)?(?![\w-])/;

// 見える線を引く border の値か
function borderVisible(prop, value) {
  const v = value.trim();
  if (!v || INVISIBLE.test(v)) return false;
  if (/\btransparent\b/i.test(v)) return false;           // 場所を取るだけの透明な枠
  if (/(^|-)style$/.test(prop)) return !/^(none|hidden)$/i.test(v);
  if (/(^|-)width$/.test(prop)) return splitTop(v, " ").some((t) => parseFloat(t) > 0 || /^(thin|medium|thick)$/.test(t) || /^var\(/.test(t));
  if (/(^|-)color$/.test(prop) || /^border-image/.test(prop)) return true;
  // 短縮形: none・hidden か、幅が 0 だけなら見えない
  const toks = splitTop(v, " ");
  if (toks.some((t) => /^(none|hidden)$/i.test(t))) return false;
  const widths = toks.filter((t) => /^-?\d*\.?\d+(px|em|rem)?$/.test(t) || /^(thin|medium|thick)$/.test(t));
  if (widths.length && widths.every((t) => parseFloat(t) === 0)) return false;
  return true;
}

// ぼかし 0 の影の層を、輪か片側の線として返す（やわらかい影・大きな段の影は通す）
function hardShadowKind(value) {
  if (/^\s*none\s*$/i.test(value)) return null;
  for (const layer of splitTop(value)) {
    const bare = layer.replace(/[a-z-]+\((?:[^()]|\([^()]*\))*\)/gi, " ").replace(/\binset\b/i, " ");
    const nums = bare.split(/\s+/).filter((t) => /^-?\d*\.?\d+(px|em|rem)?$/.test(t)).map(parseFloat);
    if (nums.length < 2) continue;
    const [x, y, blur = 0, spread = 0] = nums;
    if (blur !== 0) continue;
    if (x === 0 && y === 0 && spread > 0 && spread <= 4) return { id: "ring-shadow", layer };
    if (spread === 0 && (x === 0) !== (y === 0) && Math.abs(x || y) <= 3) return { id: "line-shadow", layer };
  }
  return null;
}

const hits = [];
function checkRules(file, rules, lines) {
  for (const rule of rules) {
    for (const d of rule.decls) {
      const src = lines[d.line - 1] || "";
      let found = null;
      if (BORDER_PROP.test(d.prop) && borderVisible(d.prop, d.value)) found = { id: "border", msg: `${rule.sel} の ${d.prop}: ${d.value} ／ 枠線を引かない。面の階調・影・余白で区切る` };
      else if (/^outline(-width|-style|-color)?$/.test(d.prop)) {
        if (!INVISIBLE.test(d.value.trim()) && !FOCUS_SEL.test(rule.sel)) found = { id: "outline", msg: `${rule.sel} の ${d.prop}: ${d.value} ／ outline はフォーカスの輪（:focus-visible など）にだけ使う` };
      } else if (d.prop === "box-shadow" || (d.prop.startsWith("--") && /shadow/.test(d.prop))) {
        const k = hardShadowKind(d.value);
        if (k && !FOCUS_SEL.test(rule.sel)) found = { id: k.id, msg: `${rule.sel} の ${d.prop}: ${k.layer} ／ 影で線（輪・片側の線）を描かない。やわらかい影か面の階調で` };
      }
      if (!found) continue;
      // 例外は、宣言の行か、規則の先頭の行に書く
      const esc = escapeOn("border", src) || escapeOn("border", lines[rule.line - 1]);
      if (esc) {
        if (!esc.reason) hits.push({ file, line: d.line, id: "escape-reason", msg: "lint-border: ok に理由が無い（`lint-border: ok 理由` と書く）", src });
        continue;
      }
      hits.push({ file, line: d.line, ...found, src });
    }
  }
}

function checkJs(file, text) {
  text.split("\n").forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    const found = [];
    for (const m of line.matchAll(/\.style\.(border(?!Radius|Collapse|Spacing)\w*|outline\w*)\s*=\s*(['"`])(.*?)\2/g)) if (!INVISIBLE.test(m[3].trim()) && !/transparent/.test(m[3])) found.push(`style.${m[1]} に「${m[3]}」`);
    for (const m of line.matchAll(/setProperty\(\s*(['"])(border(?!-radius)[\w-]*|outline[\w-]*)\1\s*,\s*(['"`])(.*?)\3/g)) if (!INVISIBLE.test(m[4].trim())) found.push(`${m[2]} に「${m[4]}」`);
    for (const m of line.matchAll(/(?:\.style\.boxShadow\s*=|setProperty\(\s*['"]box-shadow['"]\s*,)\s*(['"`])(.*?)\1/g)) if (hardShadowKind(m[2])) found.push(`box-shadow に「${m[2]}」`);
    if (!found.length) return;
    const esc = escapeOn("border", line);
    if (esc) { if (!esc.reason) hits.push({ file, line: i + 1, id: "escape-reason", msg: "lint-border: ok に理由が無い", src: line }); return; }
    hits.push({ file, line: i + 1, id: "js-border", msg: `${found.join("・")} ／ JS から枠線を入れない`, src: line });
  });
}

const { files: given } = parseArgs();
const files = given.length ? given : [...siteFiles(".css").filter((f) => path.basename(f) !== "tokens.css"), ...walk(SITE, [".html"]), ...siteFiles(".js")];
for (const file of files) {
  if (!fs.existsSync(file)) { hits.push({ file: rel(file), line: 0, id: "missing", msg: "ファイルが無い" }); continue; }
  const text = read(file);
  const lines = text.split("\n");
  const ext = path.extname(file);
  if (ext === ".css") checkRules(rel(file), parseCss(text), lines);
  else if (ext === ".html") checkRules(rel(file), cssFromHtml(text), lines);
  else if (ext === ".js") checkJs(rel(file), text);
}
report("lint-border", hits, files.length);
