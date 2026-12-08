// 文言の決まり（日本語・英語）。見えるコピーに出してはいけない語を拾う。語は下の RULES の 1 か所で足し引きする。
// 見る所: site/index.html・site/plus/index.html・site/download/index.html の見える文字（タグ・コメント・script・style は除く。
//        aria-label・alt・title・placeholder・content 属性と、<script type="application/json"> の文言は含む）と、site/locales/en.json の値。
// 例外: 同じ行に `<!-- lint-words: ok 理由 -->`（HTML）。理由が空なら、それも違反。en.json は JSON なので例外を書けない（語を直す）。
//
//     node site/tools/lint-words.mjs [ファイル…]     （引数が無ければ site の実物。.html・.json・その他は行ごとに見る）
import fs from "node:fs";
import path from "node:path";
import { SITE, read, rel, parseArgs, escapeOn, report } from "./lint-lib.mjs";

// ===== 語の一覧（ここを編集する）。id は報告に出る名前、re は g 付きの正規表現、why は直し方 =====
const RULES = [
  { id: "ja-buzz", re: /シームレス|革新的|次世代|圧倒的|最適化|様々な/g, why: "決まり文句は使わない。何ができるかを具体的に書く" },
  { id: "ja-phrase", re: /を実現します|することができます|まさに/g, why: "「〜できます」「〜します」と短く言い切る" },
  { id: "ja-only", re: /唯一|他には無い|他にはない|ほかには無い|ほかにはない|他に無い|他にない|ここにしか無い|ここにしかない/g, why: "「唯一」「他には無い」は書かない" },
  { id: "ja-waiting", re: /確認中|読み込み中|処理中/g, why: "待たせる文言を出さない（待たせない作りにするか、動きで見せる）" },
  { id: "fig", re: /\bFig(?:ure)?\.?\s*\d|\bFig\.|図\s*[0-9０-９]/g, why: "図の番号は出さない" },
  { id: "en-buzz", re: /\bseamless(?:ly)?\b|\bunleash(?:es|ed|ing)?\b|\bempower(?:s|ed|ing|ment)?\b|\bsupercharg(?:e|es|ed|ing)\b|\brevolutionary\b|\bgame[- ]changer\b/gi, why: "Marketing buzzwords are banned. Say what it does" },
  { id: "en-only", re: /\bthe only\b|\bonly (?:app|tool|one)\b|\bno other\b|\bunlike any\b|\bone of a kind\b/gi, why: "\"the only\" claims are banned" },
  { id: "jev", re: /\bJev\b/g, why: "Jev の名前は出さない" },
  { id: "rival", re: /T3\s*(?:Code|Connect|Chat)|\bOrca\b/g, why: "比べた相手の製品名は出さない" },
];
// ================================================================================================

const DEFAULTS = ["index.html", "plus/index.html", "download/index.html", "locales/en.json"].map((f) => path.join(SITE, f));

// HTML → 見える文字。行番号を保つため、取り除いた所は改行だけ残す
function visibleHtml(html) {
  const keepNl = (m) => m.replace(/[^\n]/g, "");
  return html
    .replace(/<!--[\s\S]*?-->/g, (m) => (/lint-words:/.test(m) ? m : keepNl(m)))
    .replace(/<style\b[\s\S]*?<\/style>/gi, keepNl)
    .replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (m, attrs, body) => (/application\/json/.test(attrs) ? body : keepNl(m)))
    .replace(/<[a-zA-Z/!][^>]*>/g, (tag) => {
      const attrs = [...tag.matchAll(/\s(?:aria-label|alt|title|placeholder|content)\s*=\s*"([^"]*)"/g)].map((m) => m[1]).join(" ");
      return ` ${attrs} ` + keepNl(tag);
    });
}

function jsonLines(text) {
  const lines = text.split("\n");
  const out = [];
  const walk = (node, key) => {
    if (typeof node === "string") {
      const at = lines.findIndex((l) => l.includes(`"${key}"`));
      out.push({ line: at < 0 ? 1 : at + 1, text: node.replace(/<[^>]*>/g, " "), key });
    } else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) walk(v, k);
  };
  walk(JSON.parse(text), "");
  return out;
}

const hits = [];
function scan(file, line, text, rawLine, label = "") {
  for (const r of RULES) {
    for (const m of text.matchAll(r.re)) {
      const esc = escapeOn("words", rawLine);
      if (esc) { if (!esc.reason) hits.push({ file, line, id: "escape-reason", msg: "lint-words: ok に理由が無い", src: rawLine }); continue; }
      hits.push({ file, line, id: r.id, msg: `「${m[0]}」${label} ／ ${r.why}`, src: text.trim() });
    }
  }
}

const { files: given } = parseArgs();
const files = given.length ? given : DEFAULTS;
for (const f of files) {
  if (!fs.existsSync(f)) { hits.push({ file: rel(f), line: 0, id: "missing", msg: "ファイルが無い" }); continue; }
  const raw = read(f);
  const name = rel(f);
  const rawLines = raw.split("\n");
  if (f.endsWith(".json")) {
    for (const j of jsonLines(raw)) scan(name, j.line, j.text, "", `（${j.key}）`);
  } else {
    const lines = (f.endsWith(".html") ? visibleHtml(raw) : raw).split("\n");
    lines.forEach((l, i) => scan(name, i + 1, l, rawLines[i]));
  }
}
report("lint-words", hits, files.length);
