#!/usr/bin/env node
/* ==================== 待ちの文言の lint ====================
   画面に出る「読み込み中…」「〜しています」などの待ちの文言を新しく増やさないための検査。
   辞書（web/locales・mobile/www/i18n.js）と、コードに直書きした Loading… / Connecting… を見る。

     node tests/lint-wait-text.mjs [--update-baseline] [--json] [--selftest]

   当たったキーは tests/wait-text-baseline.json に区分（debt / aria / state / human / refusal）と理由があるときだけ通す。
   debt は既存の債務。置き換えたら基準から外す（増やす方向は失敗）。 */

import './lib/source-read-guard.cjs';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT as I18N_ROOT, flatten, readDicts, listFiles, scanJs, scanHtml, scanCss } from './lint-i18n.mjs';

export const ROOT = I18N_ROOT;
export const BASELINE_FILE = path.join(ROOT, 'tests', 'wait-text-baseline.json');
const KINDS = new Set(['debt', 'aria', 'state', 'human', 'refusal']);

const JA_PROGRESS = /(?:しています|している|つないでいます|読み込んでいます|読み込んでいる|読み込み直し中|確かめています|探しています|送っています|起動しています|接続しています|開いています|止めています|準備しています|取得しています|確認しています|処理しています|再確認中)…?$/;
const JA_MID = /中…?$/;
const JA_WAIT = /お待ちください|待っています/;
const EN_PROGRESS = /^[A-Z][\w-]*ing\b[\s\S]*…$/;
const EN_WAIT = /please wait\b/i;
const HARD_CODED = /^(?:Loading|Connecting)…$/;

/** 待ちの文言らしさ。誤って状態・断りの文まで拾わないよう、報告で絞った形だけを見る */
export function waitLike(value) {
  if (typeof value !== 'string') return false;
  const s = value.trim();
  if (!s) return false;
  const compact = s.replace(/\s/g, '').length <= 40 && !/[。！？]/.test(s);
  if (compact && (JA_WAIT.test(s) || JA_PROGRESS.test(s) || JA_MID.test(s))) return true;
  if (EN_WAIT.test(s) || EN_PROGRESS.test(s)) return true;
  return false;
}

function flatWebDicts(root) {
  const out = new Map();   // id -> { values: Map(lng, value) }
  const dicts = readDicts(path.join(root, 'web', 'locales'));
  for (const [lng, namespaces] of Object.entries(dicts)) {
    for (const [ns, tree] of Object.entries(namespaces)) {
      if (ns === 'agent') continue;
      for (const [key, value] of Object.entries(flatten(tree))) {
        const id = `${ns}:${key.replace(/_(zero|one|two|few|many|other)$/, '')}`;
        const item = out.get(id) ?? { values: new Map() };
        item.values.set(lng, value);
        out.set(id, item);
      }
    }
  }
  return out;
}

function mobileEntries(file) {
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n');
  const entries = [];
  let lng = '';
  for (let i = 0; i < lines.length; i++) {
    const lang = /^ {4}(en|ja): \{\s*$/.exec(lines[i]);
    if (lang) { lng = lang[1]; continue; }
    const item = /^\s*["']([^"']+)["']\s*:\s*["']((?:[^"\\]|\\.)*)["']\s*,?\s*$/.exec(lines[i]);
    if (lng && item) entries.push({ key: `mobile:${item[1]}`, lng, value: item[2], line: i + 1 });
  }
  return entries;
}

/** 辞書の中の待ちの文言。web は ns:key、mobile は mobile:key。重複する複数形は 1 件に寄せる */
export function dictionaryHits(root = ROOT) {
  const hits = new Map();
  const add = (id, where, value) => {
    if (!waitLike(value)) return;
    const cur = hits.get(id) ?? { id, where: [], samples: [] };
    cur.where.push(where);
    if (cur.samples.length < 3 && !cur.samples.includes(value)) cur.samples.push(value);
    hits.set(id, cur);
  };
  for (const [id, item] of flatWebDicts(root)) {
    for (const [lng, value] of item.values) add(id, `web/locales/${lng}/${id.slice(0, id.indexOf(':'))}.json`, value);
  }
  for (const e of mobileEntries(path.join(root, 'mobile', 'www', 'i18n.js'))) add(e.key, `mobile/www/i18n.js:${e.line}`, e.value);
  return [...hits.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** コードに直書きした Loading… / Connecting…。辞書に置くべきものなので、待ちの文言の増え方の先頭で止める */
export function hardcodedHits(root = ROOT) {
  const hits = [];
  const files = [...listFiles(root), 'mobile/www/app.js', 'mobile/www/index.html'];
  for (const name of [...new Set(files)]) {
    if (name.startsWith('web/locales/') || name.startsWith('web/generated/')) continue;
    const file = path.join(root, name);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    const ext = path.extname(name);
    const r = ext === '.html' ? scanHtml(text) : ext === '.css' ? scanCss(text) : scanJs(text, 0, { jsx: ext === '.tsx' || ext === '.jsx' });
    const lines = text.split('\n');
    for (const lit of r.literals) {
      if (!HARD_CODED.test(lit.text.trim())) continue;
      const lineText = lines[lit.line - 1] ?? '';
      const before = lines[lit.line - 2] ?? '';
      const ok = /wait-text-ok\s*:\s*\S/.test(lineText) || /wait-text-ok\s*:\s*\S/.test(before);
      if (ok) continue;
      hits.push({ id: `${name}:${lit.line}`, file: name, line: lit.line, text: lit.text.trim() });
    }
  }
  return hits.sort((a, b) => a.id.localeCompare(b.id));
}

const readJson = (file, fallback) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;

function validateBaseline(doc) {
  const problems = [];
  const keys = doc?.keys ?? {};
  for (const [id, item] of Object.entries(keys)) {
    if (!KINDS.has(item?.kind)) problems.push({ rule: 'baseline-kind', file: 'tests/wait-text-baseline.json', line: 0, message: `${id}: 区分（kind）が debt / aria / state / human / refusal のどれでもない` });
    if (!String(item?.reason ?? '').trim()) problems.push({ rule: 'baseline-reason', file: 'tests/wait-text-baseline.json', line: 0, message: `${id}: 理由（reason）が空` });
  }
  return problems;
}

/** 全部の検査。problems が空なら合格 */
export function lintRepo({ root = ROOT, baselineFile = BASELINE_FILE } = {}) {
  const problems = [];
  const hits = dictionaryHits(root);
  const hardcoded = hardcodedHits(root);
  const baseline = readJson(baselineFile, null);
  if (!baseline) {
    problems.push({ rule: 'baseline-missing', file: path.relative(root, baselineFile), line: 0, message: '待ちの文言の基準が無い（node tests/lint-wait-text.mjs --update-baseline で作る）' });
  } else problems.push(...validateBaseline(baseline));

  const entries = baseline?.keys ?? {};
  const hitIds = new Set(hits.map((h) => h.id));
  for (const hit of hits) {
    if (!entries[hit.id]) {
      problems.push({ rule: 'wait-text-unclassified', file: hit.where[0] ?? 'web/locales', line: 0,
        message: `${hit.id}: 新しい待ちの文言らしい値（${hit.samples.join(' / ')}）。画面に出さない形にする。残す必要があるなら tests/wait-text-baseline.json に区分と理由を書く` });
    }
  }
  for (const id of Object.keys(entries)) {
    if (!hitIds.has(id)) problems.push({ rule: 'baseline-stale', file: 'tests/wait-text-baseline.json', line: 0,
      message: `${id}: 待ちの文言の検出から外れた。基準から外してください（node tests/lint-wait-text.mjs --update-baseline）` });
  }
  const hardBaseline = new Set(baseline?.hardcoded ?? []);
  const hardIds = new Set(hardcoded.map((h) => h.id));
  for (const hit of hardcoded) {
    if (!hardBaseline.has(hit.id)) problems.push({ rule: 'hardcoded-wait-text', file: hit.file, line: hit.line,
      message: `直書きの待ちの文言「${hit.text}」。辞書へ置くか、画面に出さない形にする（どうしても残すなら行末に // wait-text-ok: 理由）` });
  }
  for (const id of hardBaseline) {
    if (!hardIds.has(id)) problems.push({ rule: 'baseline-stale', file: 'tests/wait-text-baseline.json', line: 0,
      message: `${id}: 直書きの待ちの文言が無くなった。hardcoded から外してください` });
  }
  return { problems, hits, hardcoded };
}

/** 検出に残っているものだけで基準を書き直す。既存の区分と理由は保ち、新しいものは debt にする（人がすぐ見直す） */
export function updateBaseline({ root = ROOT, baselineFile = BASELINE_FILE } = {}) {
  const { hits, hardcoded } = lintRepo({ root, baselineFile: path.join(root, 'tests', '.wait-text-missing.json') });
  const old = readJson(baselineFile, {});
  const keys = {};
  for (const hit of hits) keys[hit.id] = old.keys?.[hit.id] ?? { kind: 'debt', reason: '既存の待ちの文言。置き換えるまで残す' };
  const doc = {
    about: 'tests/lint-wait-text.mjs の基準。検出された待ちの文言ごとに kind（debt/aria/state/human/refusal）と理由を書く。debt は減らすだけ。新しい待ちの文言を足すときは、まず画面に出さない形を検討する',
    keys: Object.fromEntries(Object.entries(keys).sort(([a], [b]) => a.localeCompare(b))),
    hardcoded: hardcoded.map((h) => h.id).sort(),
  };
  writeFileSync(baselineFile, JSON.stringify(doc, null, 2) + '\n');
  return { ok: true, message: `基準を書いた（辞書 ${hits.length} 件・直書き ${hardcoded.length} 件）` };
}

/* ==================== 自己診断 ==================== */
export function selftest(log = console.log) {
  const cases = [
    ['日本語の進行形・中・待っていますを拾う', () => waitLike('読み込み中…') && waitLike('保存しています') && waitLike('お待ちください')],
    ['状態や指示の普通の文は拾わない', () => !waitLike('接続しました') && !waitLike('ブラウザーでログインしてください')],
    ['英語は先頭が -ing で … で終わる形と please wait を拾う', () => waitLike('Loading…') && waitLike('Please wait while saving') && !waitLike('Connected')],
    ['直書きの検出は Loading… / Connecting… に絞る', () => HARD_CODED.test('Loading…') && HARD_CODED.test('Connecting…') && !HARD_CODED.test('Saving…')],
  ];
  let failed = 0;
  for (const [name, run] of cases) {
    let ok = false;
    try { ok = Boolean(run()); } catch { ok = false; }
    log(`${ok ? 'ok' : 'FAIL'}  ${name}`);
    if (!ok) failed++;
  }
  return failed;
}

function printProblems(problems, json = false) {
  if (json) { console.log(JSON.stringify({ problems }, null, 2)); return; }
  for (const p of problems) console.error(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  if (!problems.length) console.log('待ちの文言の lint: 問題はありません');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) process.exit(selftest() ? 1 : 0);
  if (args.includes('--update-baseline')) {
    const r = updateBaseline();
    console.log(r.message);
    process.exit(r.ok ? 0 : 1);
  }
  const { problems } = lintRepo();
  printProblems(problems, args.includes('--json'));
  process.exit(problems.length ? 1 : 0);
}
