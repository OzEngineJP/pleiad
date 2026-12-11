// 文の終わりの決まり（日本語）。「文の最後に「。」を入れない」「見出しと kicker を助詞で終えない」を守る。
// 見る所: 辞書で訳すページの日本語の正本（build-site.mjs の PAGES。site/index.html・site/download/index.html・site/plus/index.html）。
//        使い方の文書（site/docs）と、辞書を使わない privacy は見ない。英語（locales/en.json）も見ない。
// 規則:
//   ja-maru     日本語の塊が「。」で終わる。塊は p・li・dd・h1 などの箱 1 つ分の字で、中の <br>・span・a・b・code などはつなげて読む。
//               文と文の間の「。」はよい（最後の「。」だけ外す）。content・alt・aria-label・title・placeholder の値も、それぞれ 1 つの塊として見る。
//   ja-particle 見出し（h1〜h3）と kicker（class が kicker か …-kicker）が、助詞（で・に・から・を・へ・と・も・は・が・の・や・まで・より）で終わる。
//               後ろの「、」も含めて見る。「こと」「もの」「もっと」のように、助詞と同じ字で終わる語は助詞と見ない（NOT_PARTICLE）。
// 見ない所:
//   aria-hidden="true" の中（画面の模型）。模型の中の文は、利用者や AI が書いたという設定の会話・コメント・通知で、
//   アプリの中で人が書く文と同じく「。」で終わるのが自然なため（例: Plus のページの、利用者が書いたコメント「手順 3 の前に、バックアップを取る。」）。
//   中の文言は読み上げにも出ない。<script>（<script type="application/json"> の文言も、模型と星図の札に流し込むだけ）・<style> の中も見ない。
// 例外: 塊の最後の字と同じ行に `<!-- lint-ending: ok 理由 -->`。理由が空なら、それも違反。
//
//     node site/tools/lint-ending.mjs [ファイル…]     （引数が無ければ PAGES の正本）
import fs from "node:fs";
import path from "node:path";
import { SITE, read, rel, parseArgs, escapeOn, report } from "./lint-lib.mjs";
import { PAGES } from "./build-site.mjs";

const JA = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
const MARU = /。[」』）)]*$/;
// 長いものから当てる（「まで」を「で」と報告しない）
const PARTICLES = ["から", "まで", "より", "で", "に", "を", "へ", "と", "も", "は", "が", "の", "や"];
// 助詞と同じ字で終わるが、助詞ではない語（名詞の「こと」「困りごと」「もの」、副詞の「もっと」「ずっと」など）
const NOT_PARTICLE = /(?:こと|ごと|もの|あと|もと|ひと|そと|っと)$/;
const TEXT_ATTRS = ["content", "alt", "aria-label", "title", "placeholder"];
// 塊の切れ目になる箱。ここに無い要素（span・a・b・code・br・img・svg など）は、親の塊の中の字としてつなげる
const BLOCK = new Set(("address article aside blockquote body button caption dd details dialog div dl dt fieldset figcaption figure footer form " +
  "h1 h2 h3 h4 h5 h6 head header hgroup html label legend li main nav ol option p pre section summary table tbody td template tfoot th thead title tr ul").split(" "));
const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
const HEADING = new Set(["h1", "h2", "h3"]);

const decode = (s) => s
  .replace(/&nbsp;/g, " ")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
const norm = (s) => decode(s).replace(/\s+/g, " ").trim();

function attrsOf(tag) {
  const out = new Map();
  const body = tag.replace(/^<\/?[a-zA-Z][\w-]*/, "").replace(/\/?>$/, "");
  for (const m of body.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    out.set(m[1].toLowerCase(), { value: m[2] ?? m[3] ?? m[4] ?? "", at: m.index });
  }
  return out;
}

function particleEnd(text) {
  const t = text.replace(/[、，,\s]+$/, "");
  if (NOT_PARTICLE.test(t)) return null;
  return PARTICLES.find((p) => t.endsWith(p)) ?? null;
}

const hits = [];

function lintFile(file) {
  const html = read(file);
  const name = rel(file);
  const rawLines = html.split("\n");
  const starts = [0];
  for (let i = 0; i < html.length; i++) if (html[i] === "\n") starts.push(i + 1);
  const lineAt = (idx) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= idx) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };

  const check = (text, line, heading) => {
    const t = norm(text);
    if (!t || !JA.test(t)) return;
    const found = [];
    if (MARU.test(t)) found.push({ id: "ja-maru", msg: "日本語の文の最後に「。」を付けない（文と文の間の「。」は残す）" });
    const p = heading ? particleEnd(t) : null;
    if (p) found.push({ id: "ja-particle", msg: `見出し・kicker を助詞「${p}」で終えない（言い切りの形にする）` });
    if (!found.length) return;
    const esc = escapeOn("ending", rawLines[line - 1]);
    if (esc) {
      if (!esc.reason) hits.push({ file: name, line, id: "escape-reason", msg: "lint-ending: ok に理由が無い", src: rawLines[line - 1] });
      return;
    }
    for (const f of found) hits.push({ file: name, line, ...f, src: t });
  };

  // 開いている要素の山。塊を持つ要素は unit = { text, line, heading }
  const stack = [{ name: "#root", hidden: false, unit: { text: "", line: 1, heading: false } }];
  const close = (entry) => { if (entry.unit && !entry.hidden) check(entry.unit.text, entry.unit.line, entry.unit.heading); };
  const innermostUnit = () => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].unit) return stack[i]; return null; };

  const TOKEN = /<!--[\s\S]*?-->|<![^>]*>|<\/?[a-zA-Z][^>]*>|[^<]+|</g;
  let m;
  while ((m = TOKEN.exec(html))) {
    const tok = m[0];
    const at = m.index;
    if (tok.startsWith("<!")) continue;
    if (tok.startsWith("</")) {
      const tag = tok.slice(2).replace(/[\s>].*$/s, "").toLowerCase();
      const k = stack.map((s) => s.name).lastIndexOf(tag);
      if (k > 0) while (stack.length > k) close(stack.pop());
      continue;
    }
    if (tok.startsWith("<") && tok.length > 1) {
      const tag = tok.slice(1).match(/^[\w-]+/)[0].toLowerCase();
      const attrs = attrsOf(tok);
      const parent = stack[stack.length - 1];
      const hidden = parent.hidden || attrs.get("aria-hidden")?.value === "true";
      if (!hidden) {
        for (const a of TEXT_ATTRS) {
          const v = attrs.get(a);
          if (v && JA.test(v.value)) check(v.value, lineAt(at + tok.indexOf(v.value)), false);
        }
      }
      if (tag === "script" || tag === "style") {
        const end = html.toLowerCase().indexOf(`</${tag}`, TOKEN.lastIndex);
        TOKEN.lastIndex = end < 0 ? html.length : end;
        continue;
      }
      if (VOID.has(tag) || tok.endsWith("/>")) continue;
      const cls = (attrs.get("class")?.value ?? "").split(/\s+/);
      const heading = HEADING.has(tag) || cls.some((c) => c === "kicker" || c.endsWith("-kicker"));
      stack.push({ name: tag, hidden, unit: BLOCK.has(tag) || heading ? { text: "", line: lineAt(at), heading } : null });
      continue;
    }
    // 字。最後の字の行を、塊の行にする（例外のコメントはその行に書く）。aria-hidden の中の字は、外の塊にも足さない
    if (stack[stack.length - 1].hidden) continue;
    const owner = innermostUnit();
    owner.unit.text += tok;
    const last = tok.search(/\S\s*$/);
    if (last >= 0) owner.unit.line = lineAt(at + last);
  }
  while (stack.length) close(stack.pop());
}

const { files: given } = parseArgs();
const files = given.length ? given : PAGES.map((p) => path.join(SITE, p.src));
for (const f of files) {
  if (!fs.existsSync(f)) { hits.push({ file: rel(f), line: 0, id: "missing", msg: "ファイルが無い" }); continue; }
  lintFile(f);
}
report("lint-ending", hits, files.length);
