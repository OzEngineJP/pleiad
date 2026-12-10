// site/tools/lint-*.mjs が共有する道具（CSS の読み手・HTML からの style の取り出し・例外コメント・報告）。npm の依存は無い。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const rel = (file) => path.relative(process.cwd(), file).replace(/\\/g, "/") || file;

export const read = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
export const lineOf = (text, idx) => text.slice(0, idx).split("\n").length;
// コメントを、改行だけ残した空白に置く（行番号を保つ）
export const blankComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));

// 引数のファイル（無ければ null）。--名前 は旗として別に返す
export function parseArgs(argv = process.argv.slice(2)) {
  const files = [];
  const flags = new Set();
  for (const a of argv) {
    if (a.startsWith("--")) flags.add(a);
    else files.push(path.resolve(a));
  }
  return { files, flags };
}

// site/ の下の実物を集める（生成物・外の材料は除く）
const SKIP_DIRS = new Set(["node_modules", "docs", "assets", "tools", "_site", "dist", ".git"]);
export function walk(dir = SITE, exts = [".html"]) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) { if (!SKIP_DIRS.has(ent.name)) out.push(...walk(p, exts)); }
    else if (exts.includes(path.extname(ent.name))) out.push(p);
  }
  return out.sort();
}
export const siteFiles = (ext) => fs.readdirSync(SITE).filter((f) => f.endsWith(ext)).sort().map((f) => path.join(SITE, f));

// ---------- 例外コメント: `lint-<名前>: ok <理由>` を、同じ行に書く ----------
// 返り値: null（無い）| { reason: '' | '…' }
export function escapeOn(tag, srcLine) {
  const m = new RegExp(`lint-${tag}:\\s*ok\\b([^\\n]*)`).exec(srcLine || "");
  if (!m) return null;
  return { reason: m[1].replace(/\*\/.*$|-->.*$/, "").trim() };
}

// ---------- 小さな CSS の読み手 ----------
export const splitTop = (v, sep = ",") => {
  const out = [];
  let depth = 0, buf = "", quote = "";
  for (const c of v) {
    if (quote) { buf += c; if (c === quote) quote = ""; continue; }
    if (c === '"' || c === "'") { quote = c; buf += c; continue; }
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (c === sep && !depth) { out.push(buf); buf = ""; } else buf += c;
  }
  out.push(buf);
  return out.map((s) => s.trim()).filter(Boolean);
};

const CONTAINERS = /^@(media|supports|layer|container|scope|starting-style|document)\b/;
// → [{ sel, at: ['@media …', …], line, decls: [{ prop, value, line }] }]。入れ子の @media などは at に積む（本体の無い入れ子の器は出さない）
export function parseCss(text, lineOffset = 0) {
  const src = blankComments(text);
  const rules = [];
  const stack = [];
  let start = 0, quote = "", paren = 0;
  const flushDecl = (end) => {
    const raw = src.slice(start, end);
    const t = raw.trim();
    const top = stack[stack.length - 1];
    const k = t.indexOf(":");
    if (t && top && !top.container && k > 0) {
      top.rule.decls.push({ prop: t.slice(0, k).trim().toLowerCase(), value: t.slice(k + 1).trim(), line: lineOf(src, start + raw.search(/\S/)) + lineOffset });
    }
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === quote && src[i - 1] !== "\\") quote = ""; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "(") { paren++; continue; }
    if (c === ")") { paren--; continue; }
    if (paren) continue;
    if (c === "{") {
      const sel = src.slice(start, i).trim();
      const isKeyframes = /^@(-webkit-)?keyframes/.test(sel);
      const container = CONTAINERS.test(sel) || isKeyframes; // 器の中身は子の規則（keyframes なら from・50%）
      const entry = { container, at: container ? sel : null };
      if (!container) {
        entry.rule = { sel, at: stack.flatMap((s) => (s.at ? [s.at] : [])), line: lineOf(src, start + Math.max(0, src.slice(start, i).search(/\S/))) + lineOffset, decls: [] };
        rules.push(entry.rule);
      }
      stack.push(entry);
      start = i + 1;
      continue;
    }
    if (c === ";") { flushDecl(i); start = i + 1; continue; }
    if (c === "}") { flushDecl(i); stack.pop(); start = i + 1; }
  }
  return rules;
}

// HTML の <style> と style="…" を、CSS の規則として取り出す（行番号は HTML の行）
export function cssFromHtml(html) {
  const rules = [];
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const bodyStart = m.index + m[0].indexOf(">") + 1;
    rules.push(...parseCss(m[1], lineOf(html, bodyStart) - 1));
  }
  for (const m of html.matchAll(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const body = m[1] ?? m[2];
    const base = lineOf(html, m.index + m[0].indexOf(body[0] ?? '"'));
    const decls = [];
    let off = 0;
    for (const part of splitTop(body, ";")) {
      const at = body.indexOf(part, off);
      off = at + part.length;
      const k = part.indexOf(":");
      if (k > 0) decls.push({ prop: part.slice(0, k).trim().toLowerCase(), value: part.slice(k + 1).trim(), line: base + body.slice(0, at).split("\n").length - 1 });
    }
    if (decls.length) rules.push({ sel: "(style 属性)", at: [], line: base, decls });
  }
  return rules;
}

// ---------- 報告 ----------
export function report(name, hits, scanned) {
  console.log(`${name}: ${scanned} ファイルを見て、違反 ${hits.length} 件`);
  for (const h of hits) console.log(`${h.file}:${h.line}  [${h.id}] ${h.msg}${h.src ? `\n    ${h.src.trim().slice(0, 140)}` : ""}`);
  process.exit(hits.length ? 1 : 0);
}
