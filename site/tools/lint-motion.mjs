// 動きの決まり（人の指示）: サイトの UI の変化には、すべて自然なアニメーションを付ける。状態が一瞬で切り替わらない。
// 見る所: site/*.css（tokens.css は除く）と site/*.js。引数でファイルを渡せば、それだけを見る（css と js を混ぜてよい）。
// 落とすもの:
//   no-transition      状態（:hover・:focus・:active・:checked・.is-*・.has-*・.show-*・.in・.open など・JS が classList で付け外しする class・
//                      [open]・[hidden]・[aria-*]・[data-step|state|theme|s|active|open]）で見た目（色・影・opacity・transform・寸法・余白など）が変わるのに、
//                      その要素（セレクターの最後の組）に、変わる性質を覆う transition（all を含む）も animation も無い
//   display-toggle     状態の規則が display を切り替える（動かせない）。grid-template-rows の 0fr/1fr・@starting-style・transition-behavior: allow-discrete のどれかで作る
//   duration-range     transition の長さが範囲の外（60ms 未満・1200ms 超。トークン・var() は見ない）／ 有限の animation が 2500ms 超
//   reduced-motion     styles.css に @media (prefers-reduced-motion: reduce) が無い
//   js-display         JS の style.display =・style.visibility =・.hidden =・setAttribute('hidden') の直の切り替え
// 例外: 同じ行（CSS は規則の先頭の行か宣言の行）に `/* lint-motion: ok 理由 */`（JS は // lint-motion: ok 理由）。理由が空なら、それも違反。
//
//     node site/tools/lint-motion.mjs [ファイル…]     （引数が無ければ site の実物）
import fs from "node:fs";
import path from "node:path";
import { read, rel, parseArgs, siteFiles, parseCss, splitTop, escapeOn, report } from "./lint-lib.mjs";

const MIN_MS = 60, MAX_TRANSITION_MS = 1200, MAX_ANIMATION_MS = 2500;
const STATE = new RegExp([
  String.raw`:(?:hover|focus-visible|focus-within|focus|active|checked|target)(?![\w-])`,
  String.raw`\.(?:is-[\w-]+|has-[\w-]+|show-[\w-]+|in|on|open|active|selected|current|ready|scrolled|done|visible)(?![\w-])`,
  String.raw`\[(?:aria-[\w-]+|open|hidden|data-step|data-state|data-theme|data-s|data-active|data-open)(?:[~|^$*]?=[^\]]*)?\]`,
].join("|"), "g");
const VISUAL = /^(color|background(-[\w]+)?|opacity|transform|translate|scale|rotate|box-shadow|text-shadow|filter|backdrop-filter|fill|stroke(-[\w]+)?|border(-[\w]+)*-(color|width)|border-color|outline-color|width|height|(min|max)-(width|height)|margin(-[\w]+)?|padding(-[\w]+)?|top|left|right|bottom|inset|gap|row-gap|column-gap|grid-template-(rows|columns)|clip-path|mask(-[\w]+)?|visibility|letter-spacing|font-size|font-weight|text-decoration-color|flex(-basis|-grow)?|border-radius)$/;
const EASING = new Set(["ease", "linear", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end", "normal", "allow-discrete", "infinite", "alternate", "reverse", "both", "forwards", "backwards", "paused", "running"]);
const TIME = /^(\d*\.?\d+)(ms|s)$/;
const ms = (t) => { const m = TIME.exec(t); return m ? parseFloat(m[1]) * (m[2] === "s" ? 1000 : 1) : null; };

const hits = [];
const hit = (file, line, id, msg, src) => hits.push({ file, line, id, msg, src });
const isReduce = (rule) => rule.at.some((a) => /prefers-reduced-motion\s*:\s*reduce/.test(a));
const inKeyframes = (rule) => rule.at.some((a) => /keyframes/.test(a));

// セレクターの最後の組（要素そのもの）から状態を除いた印。擬似要素は残す
function keysOf(part) {
  const compounds = splitTop(part.replace(/\s*([>+~])\s*/g, " $1 "), " ").filter((c) => !/^[>+~]$/.test(c));
  const last = compounds[compounds.length - 1] || "";
  const m = /^:(?:is|where)\((.*)\)$/.exec(last); // 最後の組が :is(a, b) なら、a と b それぞれが要素
  return (m ? splitTop(m[1]) : [last]).map(cleanKey).filter(Boolean);
}
function cleanKey(last) {
  last = last.replace(/:(?:not|is|where)\(([^()]*)\)/g, (m, inner) => (hasState(inner) ? "" : m));
  return last.replace(STATE, "").replace(/:(?:not|is|where)\(\s*\)/g, "").trim();
}
const hasState = (part) => { STATE.lastIndex = 0; const r = STATE.test(part); STATE.lastIndex = 0; return r; };

// transition・animation の宣言から、(性質, 長さ) の列を作る。var() だけの項は「全部」を覆う印（長さ不明）
function transitionEntries(decls) {
  const out = [];
  let anim = false;
  let props = null, durs = null;
  for (const d of decls) {
    if (d.prop === "transition") {
      if (/^none$/i.test(d.value.trim())) continue;
      for (const item of splitTop(d.value)) {
        const toks = splitTop(item, " ");
        const prop = toks.find((t) => !TIME.test(t) && !EASING.has(t) && !/^(var|cubic-bezier|steps|linear)\(/.test(t));
        const time = toks.find((t) => TIME.test(t));
        const unknownTime = toks.some((t) => /^var\(/.test(t)) && !time;
        out.push({ q: prop || "all", dur: time ? ms(time) : unknownTime ? null : 0, line: d.line });
      }
    } else if (d.prop === "transition-property") props = splitTop(d.value);
    else if (d.prop === "transition-duration") durs = splitTop(d.value);
    else if (d.prop === "animation" || d.prop === "animation-name") { if (!/^(none|0s?)$/i.test(d.value.trim())) anim = true; }
  }
  if (props) props.forEach((q, i) => { const t = durs ? durs[i % durs.length] : "0s"; out.push({ q, dur: TIME.test(t) ? ms(t) : null, line: 0 }); });
  return { out, anim };
}
const covers = (q, p) => q === "all" || q === p || (p === "background" && q.startsWith("background")) || p.startsWith(q + "-") || (q === "border-color" && /^border-.*-color$/.test(p)) || (q === "inset" && /^(top|left|right|bottom)$/.test(p)) || (q === "gap" && /-gap$/.test(p));

// ---------- 読み込み ----------
const { files: given } = parseArgs();
const defaults = [...siteFiles(".css").filter((f) => path.basename(f) !== "tokens.css"), ...siteFiles(".js")];
const files = given.length ? given : defaults;
const cssFiles = files.filter((f) => f.endsWith(".css"));
const jsFiles = files.filter((f) => f.endsWith(".js"));
for (const f of files) if (!fs.existsSync(f)) hit(rel(f), 0, "missing", "ファイルが無い");

// JS が付け外しする class（状態として扱う）
const dynamic = new Set();
const jsText = new Map();
for (const f of jsFiles.filter((f) => fs.existsSync(f))) {
  const text = read(f);
  jsText.set(f, text);
  for (const m of text.matchAll(/classList\.(?:add|remove|toggle)\(([^)]*)\)/g)) for (const s of m[1].matchAll(/['"]([\w-]+)['"]/g)) dynamic.add(s[1]);
}
const dynRe = dynamic.size ? new RegExp(String.raw`\.(?:${[...dynamic].join("|")})(?![\w-])`, "g") : null;
const stateIn = (part) => hasState(part) || (dynRe ? (dynRe.lastIndex = 0, dynRe.test(part)) : false);
const stripDyn = (key) => (dynRe ? key.replace(dynRe, "") : key);

// ---------- CSS ----------
const parsed = cssFiles.filter((f) => fs.existsSync(f)).map((f) => ({ file: f, text: read(f), rules: parseCss(read(f)) }));
// 要素の印（key）ごとの transition・animation を、全ファイルから集める
const motion = new Map(); // key → { entries, anim, discrete }
const bucket = (k) => { if (!motion.has(k)) motion.set(k, { entries: [], anim: false, discrete: false }); return motion.get(k); };
for (const { rules } of parsed) {
  for (const rule of rules) {
    if (inKeyframes(rule) || isReduce(rule)) continue;
    const { out, anim } = transitionEntries(rule.decls);
    const discrete = rule.at.some((a) => /@starting-style/.test(a)) || rule.decls.some((d) => /allow-discrete/.test(d.value) && /transition/.test(d.prop));
    for (const part of splitTop(rule.sel)) {
      for (const k of keysOf(part).map(stripDyn).filter(Boolean)) {
        const b = bucket(k);
        b.entries.push(...out);
        b.anim ||= anim;
        b.discrete ||= discrete;
      }
    }
  }
}

for (const { file, text, rules } of parsed) {
  const name = rel(file);
  const lines = text.split("\n");
  if (path.basename(file) === "styles.css" && !rules.some((r) => isReduce(r)) && !/prefers-reduced-motion\s*:\s*reduce/.test(text.replace(/\/\*[\s\S]*?\*\//g, "")))
    hit(name, 1, "reduced-motion", "@media (prefers-reduced-motion: reduce) が無い。動きを止める規則を足す");
  const okOn = (rule, d) => {
    const esc = escapeOn("motion", lines[d.line - 1]) || escapeOn("motion", lines[rule.line - 1]);
    if (esc && !esc.reason) hit(name, d.line, "escape-reason", "lint-motion: ok に理由が無い（`lint-motion: ok 理由` と書く）", lines[d.line - 1]);
    return !!esc;
  };
  for (const rule of rules) {
    if (inKeyframes(rule) || isReduce(rule)) continue;
    // 長さの範囲
    for (const d of rule.decls) {
      if (!/^(transition|transition-duration|animation|animation-duration)$/.test(d.prop)) continue;
      const isTr = d.prop.startsWith("transition");
      for (const item of splitTop(d.value)) {
        const toks = splitTop(item, " ");
        const t = toks.find((x) => TIME.test(x));
        if (t === undefined) continue;
        const v = ms(t);
        if (v === 0 || /^none$/i.test(item)) continue;
        const bad = isTr ? (v < MIN_MS ? `${t} は短すぎる（${MIN_MS}ms 以上）` : v > MAX_TRANSITION_MS ? `${t} は長すぎる（${MAX_TRANSITION_MS}ms 以下）` : "")
          : toks.includes("infinite") ? "" : v > MAX_ANIMATION_MS ? `${t} は長すぎる（${MAX_ANIMATION_MS}ms 以下）` : "";
        if (bad && !okOn(rule, d)) hit(name, d.line, "duration-range", `${rule.sel} の ${d.prop}: ${bad}`, lines[d.line - 1]);
      }
    }
    // 状態の規則
    const visual = rule.decls.filter((d) => VISUAL.test(d.prop) && !/^var\(--/.test(d.value));
    const display = rule.decls.find((d) => d.prop === "display");
    if (!visual.length && !display) continue;
    for (const part of splitTop(rule.sel)) {
      if (!stateIn(part)) continue;
      const own = transitionEntries(rule.decls);
      const empty = { entries: [], anim: false, discrete: false };
      const keys = keysOf(part).map(stripDyn).filter(Boolean);
      if (display && keys.length && !keys.every((k) => (motion.get(k) || empty).discrete) && !okOn(rule, display)) {
        hit(name, display.line, "display-toggle", `${part} の display: ${display.value} ／ 状態で出し入れすると一瞬で変わる。grid-template-rows の 0fr/1fr・@starting-style・transition-behavior: allow-discrete のどれかで動かす`, lines[display.line - 1]);
      }
      for (const k of keys) {
        const m = motion.get(k) || empty;
        if (m.anim || own.anim) continue;
        const entries = [...m.entries, ...own.out];
        const lack = visual.filter((d) => {
          const moving = (p) => entries.some((e) => (e.dur === null || e.dur > 0) && covers(e.q, p));
          return !(d.prop === "visibility" ? entries.some((e) => e.q === "visibility" || e.q === "all") || moving("opacity") : moving(d.prop));
        });
        if (lack.length && !lack.some((d) => okOn(rule, d))) {
          hit(name, lack[0].line, "no-transition", `${part} が ${[...new Set(lack.map((d) => d.prop))].join("・")} を変えるのに、${k} に transition（か animation）が無い`, lines[lack[0].line - 1]);
        }
      }
    }
  }
}

// ---------- JS ----------
const JS_TOGGLES = [
  [/\.style\.display\s*=(?!=)/, "style.display の直の切り替え"],
  [/\.style\.visibility\s*=(?!=)/, "style.visibility の直の切り替え"],
  [/\.hidden\s*=(?!=)/, ".hidden の直の切り替え"],
  [/(?:set|remove)Attribute\(\s*['"]hidden['"]/, "hidden 属性の直の切り替え"],
];
for (const [file, text] of jsText) {
  text.split("\n").forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    const code = line.replace(/\s\/\/.*$/, "");
    for (const [re, why] of JS_TOGGLES) {
      if (!re.test(code)) continue;
      const esc = escapeOn("motion", line);
      if (esc) { if (!esc.reason) hit(rel(file), i + 1, "escape-reason", "lint-motion: ok に理由が無い", line); continue; }
      hit(rel(file), i + 1, "js-display", `${why} ／ 一瞬で変わる。class を付け外しして CSS の transition で動かす`, line);
    }
  });
}

report("lint-motion", hits, files.length);
