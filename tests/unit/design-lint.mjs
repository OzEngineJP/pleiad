// デザインの lint。「薄い地 + 同系の濃い文字」の札・枠線・片側の線を機械的に落とす。
//
// web/ の CSS と index.html を
// --strict 相当で検査し、1 件でも違反があれば落とす。web/ の .mjs（locales・vendor を除く）は、
// quiet-blue がクラスの組み合わせ（el('button', 'btn-quiet on') など）を拾うために一緒に渡す。
// lint 自身の自己診断も一緒に回す（lint が壊れて何も検出しなくなった、を見逃さないため）。
// 書体の規則（font-family）は、デスクトップ・Web・モバイルの画面に掛ける。
import path from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FONT_ROOTS, FONT_PAGES, isFontSource, lint, lintFonts, selftest, readFiles, motionCounts, motionFiles, checkMotion } from "../lint-design.mjs";

export const name = "design-lint";
export const title = "web/ の CSS がデザインの規則を守っている";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const WEB = (f) => path.join(ROOT, "web", f);

// トークンを先頭に置く。定義は渡した全ファイルから集めるので順序は判定に効かないが、
// 違反の並びが「トークン → 各 CSS → index.html」になって読みやすい
const FILES = ["tokens.css", "style.css", "tools.css", "tree.css", "context.css", "manage-panel.css", "updates.css", "usage.css", "file-preview.css", "conversation-nav.css", "notify-settings.css", "git.css", "worktree.css", "chrome-control.css", "settings-trace.css", "channels-side.css", "workspace-switch.css", "channels-feed.css", "channels-thread.css", "bot-page.css", "routines.css", "voice.css", "call.css", "key-choice.css", "agent-row.css", "message-refs.css", "message-menu.css", "compaction.css", "chrome-panel.css", "index.html"].map(WEB);

function sourceFiles(dir, matches, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!e.name.startsWith(".") && !["locales", "vendor", "node_modules", "generated"].includes(e.name)) sourceFiles(p, matches, out);
    } else if (matches(p)) out.push(p);
  }
  return out;
}

export default function (t) {
  const lines = [];
  t.ok("lint の自己診断が通る", selftest((l) => lines.push(l)) === 0, lines.filter((l) => l.startsWith("FAIL")).join(" / "));

  // 名前を変えたり分けたりしたときに、無いファイルを黙って検査済みにしない
  const missing = FILES.filter((f) => !existsSync(f));
  t.ok("検査対象のファイルが全部ある", missing.length === 0, missing.map((f) => path.relative(ROOT, f)).join(", "));
  if (missing.length) return;

  const scripts = readFiles(sourceFiles(WEB(""), p => /\.(mjs|ts|tsx)$/.test(p)));
  // 印を出す場所が増えたら work-status の表にも加える。描画部品の引数渡しも拾う。
  const sites = [];
  for (const { name, text } of scripts) {
    const source = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    for (const line of source.split('\n')) {
      if (/^\s*(import|export function)\b/.test(line)) continue;
      for (const [call] of line.matchAll(/\b(?:threadMarkNodes|groupMarkNodes|subsChip\.update|threadActivity|threadMarkState|channelWorkRows|combineMarkStates)\b/g))
        sites.push(name.split('/web/').at(-1) + ' ' + call);
    }
  }
  const covered = [
    'sidebar-rows.mjs threadActivity', 'sidebar-rows.mjs threadActivity', 'sidebar-rows.mjs channelWorkRows',
    'side.mjs channelWorkRows', 'side.mjs groupMarkNodes', 'side.mjs groupMarkNodes',
    ...Array(7).fill('side.mjs combineMarkStates'), 'sidebar-marks.mjs combineMarkStates',
    'channels/board-model.mjs combineMarkStates', 'channels/board-model.mjs threadMarkState',
    'channels/feed.mjs threadMarkState', 'channels/feed.mjs threadMarkNodes', 'channels/feed.mjs threadMarkNodes',
    'channels/feed.mjs groupMarkNodes', 'channels/thread.mjs threadMarkState', 'channels/thread.mjs threadMarkNodes',
    'channels/thread.mjs subsChip.update',
  ].sort();
  t.ok('印の表示場所を追加したら work-status の表でも確かめる', JSON.stringify(sites.sort()) === JSON.stringify(covered), sites.join(', '));
  const V = lint([...scripts, ...readFiles([...FILES,
    ...["ui", "controls"].flatMap(dir => sourceFiles(WEB(dir), p => p.endsWith('.css')))])], { strict: true });
  const byRule = {};
  for (const v of V) byRule[v.rule] = (byRule[v.rule] ?? 0) + 1;
  for (const v of V.slice(0, 30)) t.note(`${path.relative(ROOT, v.file)}:${v.line}  [${v.rule}]  ${v.message}`);
  if (V.length > 30) t.note(`…あと ${V.length - 30} 件`);
  t.ok("--strict で違反が 0 件", V.length === 0,
       V.length ? Object.entries(byRule).map(([r, n]) => `${r}: ${n}`).join(", ") : "なし");

  const ui = readFiles([...FONT_ROOTS.flatMap((dir) => sourceFiles(path.join(ROOT, dir), isFontSource)),
    ...FONT_PAGES.map((file) => path.join(ROOT, file))]);
  const { violations, unused } = lintFonts(ui);
  for (const v of violations.slice(0, 30)) t.note(`${path.relative(ROOT, v.file)}:${v.line}  [${v.rule}]  ${v.message}`);
  t.ok("UI が既定の書体を使う（例外はコード表示と機械の文字列）", violations.length === 0, `${violations.length} 件`);
  t.ok("書体の許可一覧に、使われなくなった項目が無い", unused.length === 0, unused.join(", "));

  // 動きの直書き（Issue #184 段 2）。ファイルごとの件数が基準を超えない（減ったら --update-motion-baseline で下げる）
  const counts = motionCounts(readFiles(motionFiles()));
  const motion = checkMotion(counts);
  for (const f of motion.fail) t.note(f);
  for (const r of motion.reduced) t.note(`減った ${r}（node tests/lint-design.mjs --update-motion-baseline で基準を下げる）`);
  t.ok("CSS の長さと曲線の直書きが基準より増えていない", motion.fail.length === 0, `${Object.values(counts).reduce((a, b) => a + b, 0)} 件`);
  t.ok("web/pages の CSS も動きの検査の対象にある", motionFiles().some((f) => /web[\\/]pages[\\/]content\.css$/.test(f)));
}
