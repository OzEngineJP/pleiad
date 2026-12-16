#!/usr/bin/env node
/* ==================== 直書きの待ち時間の lint（#307 段階 3） ====================
   出来事で分かることを、時間の見込みで代用しない。新しい「裸の数の待ち」を増やさないための、減る一方のラチェット。

     node tests/lint-magic-numbers.mjs [--update-baseline] [--json] [--selftest]

   数えるもの（コメントは外す。名前付き定数を経由した待ちは数えない。名前を付けて理由を書くのが直し方）:
     timer     setTimeout / setInterval の遅延が数字だけの式（0 は次の tick で待ちではないので除く）
     deadline  Date.now() + 数字だけの式
     sleep     sleep / wait / delay / pause の最初の引数が数字から始まる
     retry     retries / attempts / tries を名前に含む設定・定数・既定引数への 1 以上の数の代入
     token     tokens を 1 語として名前に含む設定・定数・既定引数への 1 以上の数だけの式の代入（トークンの上限。NIGHTLY_INPUT_TOKENS・maxTokens など）
   台帳: エージェントの実行を縛る上限（時間・トークン）は core/execution-limits.mjs だけで定義する。台帳の名前を別のファイルで
   const・let・var・function として定義すると、基準に関係なく失敗する（import して使う。再エクスポートは可）。
   走査: core・desktop・relay・web の .mjs・.cjs・.js・.ts・.tsx。web/vendor・web/visualize-document.mjs（iframe に差し込む別ページの文字列）・web/generated（Vite の出力。ソースは web/ で数え、minify で名前付き定数が数に戻る・ファイル名にハッシュが付いて基準を張れないので外す）・型定義 .d.ts は外す。
   web は setTimeout（画面の演出・入力のまとめ待ち・トーストの消えるまで。待ちの代用ではない）を数えない。
   web の setInterval・Date.now() + 数・sleep・再試行の数は、待ちの代用なので数える。

   基準 docs/magic-number-limits.json はファイルごとの件数。
     増えた・基準に無いファイルに出た → 失敗。
     減った → 許す（ほかの作業が待ちを減らして先にマージされても落ちない）。--update-baseline で基準を下げる。
   許す印: 行末か直前のコメントだけの行の `// wait: <何を守るか>`。数えない。理由の無い印は失敗。
   基準を上げる変更は lint-decisions が `Decision: policy/magic-number-limits raise` と Why を要求する。
   npm test からは tests/unit/magic-numbers-lint.mjs が lintRepo() と selftest() を直接呼ぶ。 */
import './lib/source-read-guard.cjs';
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BASELINE_FILE = path.join(ROOT, 'docs', 'magic-number-limits.json');
const SCAN_DIRS = ['core', 'desktop', 'relay', 'web'];
const EXT = new Set(['.mjs', '.cjs', '.js', '.ts', '.tsx']);
// web/visualize-document.mjs は iframe に差し込む別ページの文字列で、中の数は Pleiad の待ちではない
const SKIP_PREFIX = ['web/vendor/', 'web/visualize-document.mjs', 'web/generated/'];
const LEDGER_FILE = 'core/execution-limits.mjs';
// fake の会話の演出に使う数（使用量・圧縮の表示）は上限ではないので、token の種類では数えない
const TOKEN_SKIP = new Set(['core/backends/fake.mjs']);
const WAIT_MARK = /\/\/\s*wait\b(?:\s*:\s*(.*?))?\s*$/;
const NUM = String.raw`\d[\d_]*(?:\.\d+)?`;
const NUM_EXPR = new RegExp(String.raw`^${NUM}(?:\s*(?:\*\*|[-+*/])\s*${NUM})*$`);
const DEADLINE = new RegExp(String.raw`\bDate\.now\(\)\s*\+\s*${NUM}`, 'g');
const SLEEP = new RegExp(String.raw`(?<![\w$.])(?:sleep|wait|delay|pause)\(\s*${NUM}`, 'g');
const RETRY = /([\w$]*(?:retries|attempts|tries))\s*[:=]\s*([1-9][\d_]*)\b/gi;
/** 名前を camel・snake で区切った 1 語が retries・attempts・tries のもの（MAX_ENTRIES の entries は含まない） */
const retryName = (name) => name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split('_').some((word) => word === 'retries' || word === 'attempts' || word === 'tries');
const TOKEN = new RegExp(String.raw`([\w$]*tokens[\w$]*)\s*[:=]\s*([1-9][\d_]*(?:\s*(?:\*\*|[-+*/])\s*${NUM})*)(?=\s*(?:[,;)}\]]|//|$))`, 'gim');
/** 名前を camel・snake で区切った 1 語が tokens のもの（tokenizer・tokenCount は含まない） */
const tokenName = (name) => name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split('_').some((word) => word === 'tokens');
const TIMER = /\b(setTimeout|setInterval)\s*\(/g;

/** コメントを空白に置き換える（行番号は保つ）。// は行頭のものだけ（行末の `// wait:` の印は別に読む） */
export function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/^(\s*)\/\/.*$/gm, '$1');
}

/** open（'(' の位置）から、最上位の引数を文字列の配列で返す。閉じなければ null */
export function callArgs(code, open) {
  const args = [];
  let depth = 0, start = open + 1, quote = null;
  for (let i = open + 1; i < code.length && i < open + 6000; i++) {
    const c = code[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) {
        if (c !== ')') return null;
        args.push(code.slice(start, i));
        return args;
      }
      depth--;
    } else if (c === ',' && depth === 0) { args.push(code.slice(start, i)); start = i + 1; }
  }
  return null;
}

/** 遅延の引数が数字だけの式で、0 でないか */
export function isBareDelay(arg) {
  const text = String(arg ?? '').trim();
  return NUM_EXPR.test(text) && !/^0+(?:\.0+)?$/.test(text.replace(/_/g, ''));
}

/** 1 つのファイルの数える所。{ line, kind, text }[]（印のある行を除く）と、理由の無い印の行 */
export function scanText(file, source, { web = false } = {}) {
  const text = String(source);
  const code = stripComments(text);
  const lineStarts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (index) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= index) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
  const rawLines = text.split('\n');
  const codeLines = code.split('\n');
  const hits = [];
  const add = (index, kind) => hits.push({ line: lineOf(index), kind, text: (codeLines[lineOf(index) - 1] ?? '').trim().slice(0, 120) });

  for (const m of code.matchAll(TIMER)) {
    if (web && m[1] === 'setTimeout') continue;
    const args = callArgs(code, m.index + m[0].length - 1);
    if (args && args.length >= 2 && isBareDelay(args[1])) add(m.index, 'timer');
  }
  for (const m of code.matchAll(DEADLINE)) add(m.index, 'deadline');
  for (const m of code.matchAll(SLEEP)) add(m.index, 'sleep');
  for (const m of code.matchAll(RETRY)) if (retryName(m[1])) add(m.index, 'retry');
  if (!TOKEN_SKIP.has(file)) for (const m of code.matchAll(TOKEN)) if (tokenName(m[1])) add(m.index, 'token');

  // 印: その行の行末、または直前の行がコメントだけ。理由が無い印は問題
  const problems = [];
  const markOf = (lineNo) => {
    const own = WAIT_MARK.exec(rawLines[lineNo - 1] ?? '');
    if (own) return { line: lineNo, reason: (own[1] ?? '').trim() };
    const prev = rawLines[lineNo - 2] ?? '';
    const before = /^\s*\/\/\s*wait\b/.test(prev) ? WAIT_MARK.exec(prev) : null;
    return before ? { line: lineNo - 1, reason: (before[1] ?? '').trim() } : null;
  };
  const counted = [];
  const seen = new Set();
  for (const hit of hits) {
    const mark = markOf(hit.line);
    if (!mark) { counted.push(hit); continue; }
    if (!mark.reason && !seen.has(mark.line)) {
      seen.add(mark.line);
      problems.push({ file, line: mark.line, message: `${file}:${mark.line}: 印に理由が無い（\`// wait: <何を守るか>\` と書く）` });
    }
  }
  return { hits: counted, problems };
}

/** 台帳（LEDGER_FILE）が定義する名前。台帳が無ければ空 */
export function ledgerNames(root = ROOT) {
  const file = path.join(root, LEDGER_FILE);
  if (!existsSync(file)) return [];
  return [...stripComments(readFileSync(file, 'utf8')).matchAll(/\blimit\(\s*'([A-Z][A-Z0-9_]*)'/g)].map((m) => m[1]);
}

/** 台帳の外で台帳の名前を定義している所（import・再エクスポートは定義でない） */
export function ledgerProblems(file, source, names) {
  if (file === LEDGER_FILE || !names.length) return [];
  const code = stripComments(String(source));
  const problems = [];
  for (const name of names) {
    const re = new RegExp(String.raw`(?<![\w$.])(?:const|let|var|function)\s+${name}(?![\w$])`, 'g');
    for (const m of code.matchAll(re)) {
      const line = code.slice(0, m.index).split('\n').length;
      problems.push({ file, line, message: `${file}:${line}: ${name} は ${LEDGER_FILE} の台帳で定義する（ここでは import して使う）` });
    }
  }
  return problems;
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

/** { counts: { file: 件数 }, items: { file: hits }, problems } */
export function scanRepo(root = ROOT) {
  const counts = {}, items = {}, problems = [];
  const names = ledgerNames(root);
  for (const file of listFiles(root)) {
    const source = readFileSync(path.join(root, file), 'utf8');
    const scan = scanText(file, source, { web: file.startsWith('web/') });
    problems.push(...scan.problems, ...ledgerProblems(file, source, names));
    if (scan.hits.length) { counts[file] = scan.hits.length; items[file] = scan.hits; }
  }
  return { counts, items, problems };
}

/** 件数を基準と比べる。増えたファイルだけ問題にする（減るのは許す）。base / counts は { file: 件数 } */
export function checkBaseline(counts, base, items = {}) {
  const problems = [];
  for (const [file, now] of Object.entries(counts)) {
    const limit = base[file] ?? 0;
    if (now <= limit) continue;
    const where = (items[file] ?? []).map((hit) => `${hit.line}: ${hit.text}`);
    problems.push({
      file, where,
      message: `${file}: 直書きの待ち時間・トークンの上限が増えた（${limit} → ${now} 件）。出来事（終わり・応答・状態の変化）を待つ形にする。` +
        '来ないかもしれない相手への期限・上限なら、名前を付けて理由を書くか、その行に `// wait: <何を守るか>` を付ける',
    });
  }
  return problems;
}

/** 基準より減ったファイル（知らせるだけ。失敗にしない） */
export function reduced(counts, base) {
  return Object.entries(base).filter(([file, limit]) => (counts[file] ?? 0) < limit).map(([file, limit]) => ({ file, from: limit, to: counts[file] ?? 0 }));
}

const readJson = (file, fallback) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;

export function lintRepo({ root = ROOT, baselineFile = BASELINE_FILE } = {}) {
  const { counts, items, problems } = scanRepo(root);
  const baseline = readJson(baselineFile, null);
  if (!baseline) problems.push({ file: path.relative(root, baselineFile), message: '基準が無い（node tests/lint-magic-numbers.mjs --update-baseline で作る）' });
  else problems.push(...checkBaseline(counts, baseline.files ?? {}, items));
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return { counts, items, total, problems, reduced: baseline ? reduced(counts, baseline.files ?? {}) : [] };
}

export function baselineText(counts) {
  const files = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
  const total = Object.values(files).reduce((sum, n) => sum + n, 0);
  return JSON.stringify({
    about: 'tests/lint-magic-numbers.mjs の基準。ファイルごとの直書きの待ち時間・トークンの上限の件数。増やせない（上げる変更は Decision: policy/magic-number-limits raise が要る）。減ったら node tests/lint-magic-numbers.mjs --update-baseline で下げる',
    total, files,
  }, null, 2) + '\n';
}

export function updateBaseline({ root = ROOT, baselineFile = BASELINE_FILE } = {}) {
  const { counts, problems } = scanRepo(root);
  writeFileSync(baselineFile, baselineText(counts));
  return { counts, problems };
}

/** 走査の自己診断。失敗の理由の配列（空なら合格） */
export function selftest() {
  const fails = [];
  const count = (src, opts) => scanText('core/a.mjs', src, opts).hits.length;
  const check = (label, actual, want) => { if (JSON.stringify(actual) !== JSON.stringify(want)) fails.push(`${label}: ${JSON.stringify(actual)} / ${JSON.stringify(want)}`); };
  check('setTimeout の数', count('setTimeout(() => { go(a, b); }, 500);'), 1);
  check('setTimeout の式', count('setTimeout(r, 2 * 60_000);'), 1);
  check('setInterval', count('setInterval(tick, 4000);'), 1);
  check('名前付きの遅延は数えない', count('setTimeout(r, DELAY_MS); setTimeout(r, ms);'), 0);
  check('遅延 0 は数えない', count('setTimeout(fn, 0);'), 0);
  check('入れ子の引数', count('setTimeout(() => foo(1, 2), 100); setTimeout(() => foo(3, 4), delay);'), 1);
  check('文字列の中の括弧とカンマ', count("setTimeout(() => say(')', 5), 250);"), 1);
  check('複数行', count('setTimeout(() => {\n  a(1, 2);\n}, 750);'), 1);
  check('Date.now() + 数', count('const until = Date.now() + 30 * 60_000;'), 1);
  check('Date.now() + 名前', count('const until = Date.now() + ms;'), 0);
  check('Date.now() - 数 は数えない', count('const age = Date.now() - 1000;'), 0);
  check('sleep(数)', count('await sleep(200);'), 1);
  check('wait(数)', count('await wait(350);'), 1);
  check('sleep(名前)', count('await sleep(ms); await sleep(STEP);'), 0);
  check('メソッド名の末尾は数えない', count('await ctx.sleep(5); await asleep(5);'), 0);
  check('retries の既定引数', count('async function f({ retries = 15 } = {}) {}'), 1);
  check('maxRetries', count('fs.rmSync(p, { maxRetries: 3 });'), 1);
  check('attempts の 0 は数えない', count('let attempts = 0; const s = { attempts: 0 };'), 0);
  check('定数 RETRIES', count('const RETRIES = 5;'), 1);
  check('entries は再試行でない', count('const MAX_ENTRIES = 32; const tries = 4;'), 1);
  check('entries は再試行でない', count('const MAX_ENTRIES = 32; const tries = 4;'), 1);
  check('NIGHTLY_INPUT_TOKENS の定数', count('export const NIGHTLY_INPUT_TOKENS = 40_000;'), 1);
  check('maxTokens の設定', count('call({ maxTokens: 1024 });'), 1);
  check('tokens の式', count('const CAP_TOKENS = 2 * 100_000;'), 1);
  check('トークンの別名・0・名前は数えない', count('const tokenizer = 5; let tokens = 0; const T_TOKENS = limit; const TOKENS_X = base + 1;'), 0);
  check('比較は数えない', count('if (tokens === 5) {} const ok = maxTokens >= 5;'), 0);
  check('台帳の外の定義は問題', ledgerProblems('core/a.mjs', 'export const INTERNAL_TIMEOUT_MS = 5;', ['INTERNAL_TIMEOUT_MS']).length, 1);
  check('台帳の外の import は問題でない', ledgerProblems('core/a.mjs', "import { INTERNAL_TIMEOUT_MS } from './execution-limits.mjs';\nexport { INTERNAL_TIMEOUT_MS };", ['INTERNAL_TIMEOUT_MS']).length, 0);
  check('台帳の中は問題でない', ledgerProblems('core/execution-limits.mjs', 'export const INTERNAL_TIMEOUT_MS = 5;', ['INTERNAL_TIMEOUT_MS']).length, 0);
  check('名前の一部は問題でない', ledgerProblems('core/a.mjs', 'const MY_INTERNAL_TIMEOUT_MS = 5; const INTERNAL_TIMEOUT_MS_X = 5;', ['INTERNAL_TIMEOUT_MS']).length, 0);
  check('コメントは数えない', count('// setTimeout(f, 500)\n/* await sleep(5); */\n'), 0);
  check('web の setTimeout は数えない', count('setTimeout(f, 500);', { web: true }), 0);
  check('web の setInterval は数える', count('setInterval(f, 4000);', { web: true }), 1);
  check('web の Date.now() + 数 は数える', count('const u = Date.now() + 1000;', { web: true }), 1);
  check('行末の印は数えない', count('await sleep(5); // wait: 相手の応答の期限'), 0);
  check('直前の行の印は数えない', count('// wait: 相手の応答の期限\nawait sleep(5);'), 0);
  check('印の後の行は数える', count('// wait: 理由\nawait sleep(5);\nawait sleep(6);'), 2 - 1);
  check('理由の無い印は問題', scanText('core/a.mjs', 'await sleep(5); // wait').problems.length, 1);
  check('理由のある印は問題でない', scanText('core/a.mjs', 'await sleep(5); // wait: x').problems.length, 0);
  check('行番号', scanText('core/a.mjs', 'a();\n\nawait sleep(5);').hits[0]?.line, 3);
  check('増えたら失敗', checkBaseline({ 'core/a.mjs': 2 }, { 'core/a.mjs': 1 }).length, 1);
  check('基準に無いファイルは失敗', checkBaseline({ 'core/b.mjs': 1 }, {}).length, 1);
  check('同じなら合格', checkBaseline({ 'core/a.mjs': 1 }, { 'core/a.mjs': 1 }).length, 0);
  check('減っても合格', checkBaseline({ 'core/a.mjs': 1 }, { 'core/a.mjs': 3, 'core/gone.mjs': 2 }).length, 0);
  check('減ったことは知らせる', reduced({ 'core/a.mjs': 1 }, { 'core/a.mjs': 3, 'core/gone.mjs': 2 }).length, 2);
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--update-baseline')) {
    const { counts } = updateBaseline();
    console.log(`基準を書いた: ${Object.keys(counts).length} ファイル、${Object.values(counts).reduce((s, n) => s + n, 0)} 件`);
  } else {
    const fails = selftest();
    const result = lintRepo();
    if (args.has('--json')) console.log(JSON.stringify({ total: result.total, problems: result.problems, reduced: result.reduced, selftest: fails }, null, 2));
    else {
      for (const problem of result.problems) {
        console.log(problem.message);
        for (const line of (problem.where ?? []).slice(0, 10)) console.log(`    ${line}`);
      }
      if (fails.length) console.log(`自己診断: ${fails.join(' / ')}`);
      if (result.reduced.length) console.log(`基準より減った: ${result.reduced.length} ファイル（node tests/lint-magic-numbers.mjs --update-baseline で基準を下げられる）`);
      console.log(`直書きの待ち時間 ${result.total} 件${result.problems.length || fails.length ? ' — 不合格' : ''}`);
    }
    process.exitCode = result.problems.length || fails.length ? 1 : 0;
  }
}
