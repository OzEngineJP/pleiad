#!/usr/bin/env node
/* ==================== 切り替えの動きの lint（Issue #184 段 1） ====================
   画面の切り替え（見せる・隠す・開閉）には、共通の口（web/motion.mjs）を通して動きを付ける。
   口の外で 1 コマで出入りする書き方・動きの値の直書きを、ファイル × 種類ごとに数え、基準（tests/motion-baseline.json）より
   増やさない、下げる一方のラチェット。

     node tests/lint-motion.mjs [--update-baseline] [--json] [--selftest]

   数えるもの（コメントは外す。1 行 1 種類につき 1 件）:
     hidden    .hidden = … ・ setAttribute / removeAttribute / toggleAttribute('hidden') ・ JSX の hidden={…}
     display   .style.display = … ・ .style.visibility = … ・ style.setProperty('display' | 'visibility', …)
     dialog    showModal() ・ showPopover() / hidePopover() ・ <dialog> らしい名前（dialog・dlg・modal・sheet・popover）の .show() / .close()
     animate   .animate(…)（Web Animations の直の呼び出し）
     reduced   matchMedia('(prefers-reduced-motion: …)') の判定（口の reducedMotion() に寄せる）
     literal   cubic-bezier(…) ・ duration: 数 ・ transition / animation に書いた長さ（240ms・.2s）
   走査: web・mobile/www の .mjs・.cjs・.js・.ts・.tsx。web/vendor・ビルドの出力 web/generated・型定義 .d.ts・口（MOUTH）は外す。
   （web/generated は名前にハッシュが付き、元の web/ui の手書きのソースを数え直すだけになる。CI はビルドしてから流すので、数えると毎回「基準に無いファイル」で落ちる）
   CSS の長さ・曲線の直書きは tests/lint-design.mjs の担当（この lint は JS に埋めた CSS の文字列と Web Animations の値だけ）。

   基準 tests/motion-baseline.json はファイル × 種類の件数。
     増えた・基準に無いファイルや種類に出た → 失敗。
     減った → 許す（ほかの作業が先に置き換えても落ちない）。--update-baseline で基準を下げる。
   固定の例外（FIXED_EXCEPTIONS）は移行中の基準ではなく、決めた事項。ファイル・種類・理由を 1 行ずつここに書く。数えない。
   静的には見分けられないもの（replaceChildren・remove()・innerHTML・クラスで替える開閉）は、動的な確かめ
   （tests/browser/motion-transitions.mjs。手元で流す）が守る。
   npm test からは tests/unit/motion-lint.mjs が lintRepo() と selftest() を直接呼ぶ。 */
import './lib/source-read-guard.cjs';
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BASELINE_FILE = path.join(ROOT, 'tests', 'motion-baseline.json');
const SCAN_DIRS = ['web', 'mobile/www'];
const EXT = new Set(['.mjs', '.cjs', '.js', '.ts', '.tsx']);
// web/generated は npm run build:web の出力（git に入れない）。実ブラウザーの確かめ（tests/browser/motion-switch.mjs）の前にビルドしても数えない
const SKIP_PREFIX = ['web/vendor/', 'web/generated/'];
export const KINDS = Object.freeze(['hidden', 'display', 'dialog', 'animate', 'reduced', 'literal']);

/** 動きの口。ここだけは、切り替えと値の書き方を自分で持つので数えない（mobile/www/motion.js はスマホの殻の口。殻は mobile/www だけを持つ素の script で web/motion.mjs を読めない） */
export const MOUTH = Object.freeze(['web/motion.mjs', 'mobile/www/motion.js']);
/** 固定の例外。ファイル → { 種類: 理由 }。基準ではなく、決めた事項（理由は 1 行で書く） */
export const FIXED_EXCEPTIONS = Object.freeze({
  'web/person-storage.mjs': { display: '持ち主が替わった瞬間に古い文書全体を隠す。前の人の内容をフェード中にも見せない' },
  'web/ui/components/useShownMotion.ts': { hidden: '初めて描くときは、動かす前の状態（hidden）をその場で置くだけで、出入りの動きは付けない' },
  'web/ui/side-tools/filePresentation.tsx': { hidden: '作った直後（まだ文書に付いていない）の面を、閉じた状態で置くだけ。見えていないので出入りではない' },
  'web/ui/side-tools/FileTreeRow.tsx': { hidden: 'aria-hidden={…}（支援技術から外す属性）を数えているだけで、hidden 属性の切り替えではない' },
});

const DIALOG_NAME = String.raw`[\w$.?]*(?:[dD]ialog|dlg|[mM]odal|[sS]heet|[pP]opover)\w*`;
const PATTERNS = Object.freeze({
  hidden: [
    /\.hidden\s*(?:[|&?]{2})?=(?!=)/,
    /\b(?:setAttribute|removeAttribute|toggleAttribute)\(\s*['"]hidden['"]/,
    /\bhidden=\{/,
  ],
  display: [
    /\.style\.(?:display|visibility)\s*=(?!=)/,
    /\.style\.setProperty\(\s*['"](?:display|visibility)['"]/,
  ],
  dialog: [
    /\.showModal\(/,
    /\.(?:showPopover|hidePopover)\(/,
    new RegExp(String.raw`${DIALOG_NAME}\??\.(?:show|close)\(\s*\)`),
  ],
  animate: [/\.animate\(/],
  reduced: [/matchMedia\([^)]*prefers-reduced-motion/],
  literal: [
    /cubic-bezier\(/,
    /\bduration\s*:\s*\d/,
    /\b(?:transition|animation)(?:-(?:duration|delay))?['"]?\s*[:=]\s*['"`]?[^;\n]*?(?<![\w.#-])(?:\d+(?:\.\d+)?|\.\d+)m?s\b/,
  ],
});

/** コメントを空白に置き換える（行番号は保つ）。// は行頭のものだけ（文字列の中の // は消さない） */
export function stripComments(text) {
  return String(text)
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/^(\s*)\/\/.*$/gm, '$1');
}

/** 1 つのファイルの数える所。{ line, kind, text }[]（1 行 1 種類 1 件）。固定の例外の種類は除く */
export function scanText(file, source) {
  if (MOUTH.includes(file)) return [];
  const skip = new Set(Object.keys(FIXED_EXCEPTIONS[file] ?? {}));
  const hits = [];
  stripComments(source).split('\n').forEach((text, index) => {
    for (const kind of KINDS) {
      if (skip.has(kind)) continue;
      if (PATTERNS[kind].some((pattern) => pattern.test(text))) hits.push({ line: index + 1, kind, text: text.trim().slice(0, 120) });
    }
  });
  return hits;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (EXT.has(path.extname(name)) && !name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

export function listFiles(root = ROOT) {
  return SCAN_DIRS.filter((dir) => existsSync(path.join(root, dir))).flatMap((dir) => walk(path.join(root, dir)))
    .map((file) => path.relative(root, file).replace(/\\/g, '/'))
    .filter((file) => !SKIP_PREFIX.some((prefix) => file.startsWith(prefix))).sort();
}

/** { counts: { file: { 種類: 件数 } }, items: { file: hits } } */
export function scanRepo(root = ROOT) {
  const counts = {}, items = {};
  for (const file of listFiles(root)) {
    const hits = scanText(file, readFileSync(path.join(root, file), 'utf8'));
    if (!hits.length) continue;
    items[file] = hits;
    counts[file] = {};
    for (const hit of hits) counts[file][hit.kind] = (counts[file][hit.kind] ?? 0) + 1;
  }
  return { counts, items };
}

const KIND_LABEL = Object.freeze({
  hidden: 'hidden の付け外し', display: 'style.display / visibility の書き換え', dialog: 'ダイアログ・ポップオーバーの開閉',
  animate: '.animate() の直の呼び出し', reduced: '動きを減らす設定の判定', literal: '動きの長さ・曲線の直書き',
});

/** 件数を基準と比べる。増えた（ファイル × 種類）だけ問題にする。base / counts は { file: { 種類: 件数 } } */
export function checkBaseline(counts, base, items = {}) {
  const problems = [];
  for (const [file, kinds] of Object.entries(counts)) {
    for (const [kind, now] of Object.entries(kinds)) {
      const limit = base[file]?.[kind] ?? 0;
      if (now <= limit) continue;
      const where = (items[file] ?? []).filter((hit) => hit.kind === kind).map((hit) => `${hit.line}: ${hit.text}`);
      problems.push({
        file, kind, where,
        message: `${file}: ${KIND_LABEL[kind] ?? kind}が増えた（${limit} → ${now} 件）。切り替えは web/motion.mjs の口を通す` +
          '（動きの値は web/tokens.css のトークンから読む）。切り替えでない（作るときの初期状態・入力・スクロール追従など）なら、' +
          '固定の例外（tests/lint-motion.mjs の FIXED_EXCEPTIONS）に理由を書く',
      });
    }
  }
  return problems;
}

/** 基準より減った（ファイル × 種類）。知らせるだけで、失敗にしない */
export function reduced(counts, base) {
  const out = [];
  for (const [file, kinds] of Object.entries(base)) {
    for (const [kind, limit] of Object.entries(kinds)) {
      const now = counts[file]?.[kind] ?? 0;
      if (now < limit) out.push({ file, kind, from: limit, to: now });
    }
  }
  return out;
}

const readJson = (file, fallback) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
export const totalOf = (counts) => Object.values(counts).reduce((sum, kinds) => sum + Object.values(kinds).reduce((s, n) => s + n, 0), 0);
export const totalByKind = (counts) => {
  const out = Object.fromEntries(KINDS.map((kind) => [kind, 0]));
  for (const kinds of Object.values(counts)) for (const [kind, n] of Object.entries(kinds)) out[kind] = (out[kind] ?? 0) + n;
  return out;
};

export function lintRepo({ root = ROOT, baselineFile = BASELINE_FILE } = {}) {
  const { counts, items } = scanRepo(root);
  const problems = [];
  const baseline = readJson(baselineFile, null);
  if (!baseline) problems.push({ file: path.relative(root, baselineFile), message: '基準が無い（node tests/lint-motion.mjs --update-baseline で作る）' });
  else problems.push(...checkBaseline(counts, baseline.files ?? {}, items));
  return { counts, items, total: totalOf(counts), problems, reduced: baseline ? reduced(counts, baseline.files ?? {}) : [] };
}

export function baselineText(counts) {
  const files = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([file, kinds]) => [file, Object.fromEntries(Object.entries(kinds).sort(([a], [b]) => KINDS.indexOf(a) - KINDS.indexOf(b)))]));
  return JSON.stringify({
    about: 'tests/lint-motion.mjs の基準。ファイル × 種類の、口（web/motion.mjs）の外の切り替え・動きの値の直書きの件数。増やせない。置き換えて減ったら node tests/lint-motion.mjs --update-baseline で下げる（Issue #184）',
    files,
  }, null, 2) + '\n';
}

export function updateBaseline({ root = ROOT, baselineFile = BASELINE_FILE } = {}) {
  const { counts } = scanRepo(root);
  writeFileSync(baselineFile, baselineText(counts));
  return { counts };
}

/** 走査の自己診断。失敗の理由の配列（空なら合格） */
export function selftest() {
  const fails = [];
  const kinds = (src, file = 'web/a.mjs') => scanText(file, src).map((hit) => hit.kind);
  const check = (label, actual, want) => { if (JSON.stringify(actual) !== JSON.stringify(want)) fails.push(`${label}: ${JSON.stringify(actual)} / ${JSON.stringify(want)}`); };
  check('hidden = true', kinds('panel.hidden = true;'), ['hidden']);
  check('hidden の式', kinds('el.hidden = !open;'), ['hidden']);
  check('hidden の比較は数えない', kinds('if (el.hidden === true) go();'), []);
  check('hidden の読み取りは数えない', kinds('const h = el.hidden;'), []);
  check('hidden 属性', kinds("el.setAttribute('hidden', '');\nel.removeAttribute('hidden');\nel.toggleAttribute('hidden', x);"), ['hidden', 'hidden', 'hidden']);
  check('JSX の hidden', kinds('const a = <div hidden={!open} />;', 'web/ui/a.tsx'), ['hidden']);
  check('style.display', kinds("el.style.display = 'none';"), ['display']);
  check('style.visibility', kinds("el.style.visibility = 'hidden';"), ['display']);
  check('style.setProperty', kinds("el.style.setProperty('display', 'none');"), ['display']);
  check('style.setProperty の別の値は数えない', kinds("el.style.setProperty('--x', '1');"), []);
  check('showModal', kinds('dialog.showModal();'), ['dialog']);
  check('dialog.close', kinds('dialog.close();'), ['dialog']);
  check('sheet.dialog.close', kinds('sheet.dialog?.close();'), ['dialog']);
  check('port.close は数えない', kinds('port.close(); socket.close();'), []);
  check('showPopover', kinds('menu.showPopover();'), ['dialog']);
  check('animate', kinds('el.animate([{ opacity: 0 }, { opacity: 1 }], { fill: "both" });'), ['animate']);
  check('prefers-reduced-motion の判定', kinds("const r = matchMedia('(prefers-reduced-motion: reduce)').matches;"), ['reduced']);
  check('window.matchMedia の判定', kinds("window.matchMedia('(prefers-reduced-motion: reduce)')"), ['reduced']);
  check('別の matchMedia は数えない', kinds("matchMedia('(max-width: 600px)')"), []);
  check('cubic-bezier', kinds("easing: 'cubic-bezier(.2,.7,.2,1)'"), ['literal']);
  check('duration の数', kinds('{ duration: 240, fill: "both" }'), ['literal']);
  check('duration の名前は数えない', kinds('{ duration: ms }'), []);
  check('埋め込み CSS の transition', kinds('const css = `.a{transition: opacity 240ms ease}`;'), ['literal']);
  check('style.transition', kinds("el.style.transition = 'transform .2s';"), ['literal']);
  check('var() の transition は数えない', kinds('const css = `.a{transition: opacity var(--dur) var(--ease-out)}`;'), []);
  check('同じ行の複数は 1 件', kinds("el.animate(a, { duration: 240, easing: 'cubic-bezier(.2,.7,.2,1)' });"), ['animate', 'literal']);
  check('コメントは数えない', kinds('// el.hidden = true;\n/* el.animate(a) */\n'), []);
  check('口は数えない', kinds('el.hidden = true; el.animate(a);', 'web/motion.mjs'), []);
  check('行番号', scanText('web/a.mjs', 'a();\n\nel.hidden = true;')[0]?.line, 3);
  check('増えたら失敗', checkBaseline({ 'web/a.mjs': { hidden: 2 } }, { 'web/a.mjs': { hidden: 1 } }).length, 1);
  check('基準に無い種類は失敗', checkBaseline({ 'web/a.mjs': { hidden: 1, animate: 1 } }, { 'web/a.mjs': { hidden: 1 } }).length, 1);
  check('基準に無いファイルは失敗', checkBaseline({ 'web/b.mjs': { hidden: 1 } }, {}).length, 1);
  check('同じなら合格', checkBaseline({ 'web/a.mjs': { hidden: 1 } }, { 'web/a.mjs': { hidden: 1 } }).length, 0);
  check('減っても合格', checkBaseline({ 'web/a.mjs': { hidden: 1 } }, { 'web/a.mjs': { hidden: 3 }, 'web/gone.mjs': { animate: 2 } }).length, 0);
  check('減ったことは知らせる', reduced({ 'web/a.mjs': { hidden: 1 } }, { 'web/a.mjs': { hidden: 3 }, 'web/gone.mjs': { animate: 2 } }).length, 2);
  check('種類の入れ替えは相殺されない', checkBaseline({ 'web/a.mjs': { animate: 1 } }, { 'web/a.mjs': { hidden: 1 } }).length, 1);
  for (const [file, byKind] of Object.entries(FIXED_EXCEPTIONS)) {
    for (const [kind, reason] of Object.entries(byKind)) {
      if (!KINDS.includes(kind)) fails.push(`固定の例外 ${file}: 知らない種類 ${kind}`);
      if (!String(reason ?? '').trim()) fails.push(`固定の例外 ${file}: ${kind} に理由が無い`);
    }
    if (!existsSync(path.join(ROOT, file))) fails.push(`固定の例外 ${file}: ファイルが無い（消えた例外は外す）`);
  }
  for (const file of MOUTH) if (!existsSync(path.join(ROOT, file))) fails.push(`口 ${file}: ファイルが無い`);
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--update-baseline')) {
    const { counts } = updateBaseline();
    console.log(`基準を書いた: ${Object.keys(counts).length} ファイル、${totalOf(counts)} 件`);
  } else {
    const fails = selftest();
    const result = lintRepo();
    if (args.has('--json')) console.log(JSON.stringify({ total: result.total, byKind: totalByKind(result.counts), problems: result.problems, reduced: result.reduced, selftest: fails }, null, 2));
    else {
      for (const problem of result.problems) {
        console.log(problem.message);
        for (const line of (problem.where ?? []).slice(0, 10)) console.log(`    ${line}`);
      }
      if (fails.length) console.log(`自己診断: ${fails.join(' / ')}`);
      if (result.reduced.length) console.log(`基準より減った: ${result.reduced.length} 件（node tests/lint-motion.mjs --update-baseline で基準を下げられる）`);
      console.log(`口の外の切り替え・動きの値の直書き ${result.total} 件 ${JSON.stringify(totalByKind(result.counts))}${result.problems.length || fails.length ? ' — 不合格' : ''}`);
    }
    process.exitCode = result.problems.length || fails.length ? 1 : 0;
  }
}
