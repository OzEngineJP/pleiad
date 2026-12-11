// lint-border・lint-motion・lint-words・lint-ending が、違反を本当に拾い、正しい書き方を通すことを、fixtures/ の小さな見本で確かめる（lint-negative.sh の置き換え）。
//   bad:  終了コード 1 で、決めた規則の id が全部出ること
//   good: 終了コード 0 で、違反が 0 件のこと
// 規則を足したら、ここの CASES に bad の見本と期待する id を足す。
//
//     node site/tools/lint-negative.mjs
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS = path.dirname(fileURLToPath(import.meta.url));
const fx = (...p) => path.join(TOOLS, "fixtures", ...p);

const CASES = [
  // [lint, 見本のファイル, 期待する id（bad のとき）。空なら good（違反 0）]
  ["border", [fx("border/bad.css")], ["border", "outline", "ring-shadow", "line-shadow"]],
  ["border", [fx("border/bad.html")], ["border", "ring-shadow"]],
  ["border", [fx("border/bad.js")], ["js-border"]],
  ["border", [fx("border/bad-noreason.css")], ["escape-reason"]],
  ["border", [fx("border/good.css"), fx("border/good.html"), fx("border/good.js")], []],
  ["motion", [fx("motion/bad/styles.css"), fx("motion/bad/app.js")], ["reduced-motion", "no-transition", "display-toggle", "duration-range", "js-display", "escape-reason"]],
  ["motion", [fx("motion/good/styles.css"), fx("motion/good/app.js")], []],
  ["words", [fx("words/bad.html")], ["ja-buzz", "ja-phrase", "ja-only", "ja-waiting", "fig", "en-buzz", "en-only", "jev", "rival", "escape-reason"]],
  ["words", [fx("words/bad.json")], ["en-buzz", "en-only", "rival"]],
  ["words", [fx("words/good.html"), fx("words/good.json")], []],
  ["ending", [fx("ending/bad.html")], ["ja-maru", "ja-particle", "escape-reason"]],
  ["ending", [fx("ending/good.html")], []],
];
// 属性の中の文言（title）も拾うこと、など個別の確認
const EXTRA = [
  ["words", [fx("words/bad.html")], /words\/bad\.html:8\s+\[ja-buzz\]/, "属性（title）の中の語を拾わない"],
  ["motion", [fx("motion/bad/styles.css"), fx("motion/bad/app.js")], /bad\/styles\.css:\d+\s+\[no-transition\] \.tile\.lit/, "JS が付け外しする class（.lit）を状態として見ていない"],
  ["ending", [fx("ending/bad.html")], /ending\/bad\.html:6\s+\[ja-maru\]/, "属性（content）の中の文を見ない"],
  ["ending", [fx("ending/bad.html")], /ending\/bad\.html:10\s+\[ja-particle\] [^\n]*「まで」/, "<br> で割った見出しをつなげて読まないか、長い助詞（まで）から当てない"],
  ["ending", [fx("ending/bad.html")], /ending\/bad\.html:13\s+\[ja-maru\]/, "span の中の最後の「。」を、塊の終わりとして見ない"],
];

const run = (lint, files) => spawnSync(process.execPath, [path.join(TOOLS, `lint-${lint}.mjs`), ...files], { encoding: "utf8" });
let failed = 0;
const fail = (msg) => { failed++; console.log(`NG  ${msg}`); };

for (const [lint, files, expected] of CASES) {
  const label = `lint-${lint} ${files.map((f) => path.relative(TOOLS, f).replace(/\\/g, "/")).join(" ")}`;
  const r = run(lint, files);
  const out = r.stdout + r.stderr;
  const ids = new Set([...out.matchAll(/^\S+:\d+\s+\[([\w-]+)\]/gm)].map((m) => m[1]));
  if (!expected.length) {
    if (r.status !== 0 || ids.size) fail(`${label} は通るはずが、違反が出た\n${out}`);
    else console.log(`ok  ${label}（通る）`);
    continue;
  }
  const missing = expected.filter((id) => !ids.has(id));
  if (r.status !== 1) fail(`${label} は違反を拾うはずが、終了コード ${r.status}`);
  else if (missing.length) fail(`${label} が拾わなかった規則: ${missing.join(", ")}\n${out}`);
  else console.log(`ok  ${label}（${expected.join("・")} を拾う）`);
}
for (const [lint, files, re, msg] of EXTRA) {
  const out = run(lint, files).stdout.replace(/\\/g, "/");
  if (!re.test(out)) fail(`lint-${lint}: ${msg}\n${out}`);
}

if (failed) { console.log(`\nlint-negative: ${failed} 件が期待どおりでない`); process.exit(1); }
console.log("\nlint-negative: すべて期待どおり");
