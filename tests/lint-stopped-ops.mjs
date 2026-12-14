#!/usr/bin/env node
/* ==================== 止まったクラウドの操作の分類の載せ忘れの lint ====================
   web/ が呼ぶ op（UI の registry の id と同じ文字列）は、web/stopped-op-policy.mjs の 3 つのどれか 1 つに必ず入れる。
     読める（READ） / 送ると起こして届ける（WAKE） / 止まっている間は使えない（UNAVAILABLE。画面に出す文言の鍵つき）
   新しい op を web/ から呼ぶのに分類を忘れると、止まったクラウドで黙って失敗する。それを PR の CI で止める。

     node tests/lint-stopped-ops.mjs

   検査すること:
   1. web/ の中の引用符で囲んだ文字列のうち、registry にある op の id を全部拾い、分類の無いものがあれば落ちる
   2. 分類にあるのに registry に無い op・web/ から呼ばれなくなった op が表に残っていたら落ちる（表を古くしない）
   3. 印との突き合わせ: 読める（READ）に入れられるのは risk が read の op だけ。書く op は読み取りにしない
   4. 停止中に読める op は、stopped-read が実際に答える op（web/stopped-cloud-read.mjs の stoppedOps）と同じ
   5. 使えない op の文言の鍵が、ja・en の web/locales の ui.json にある
   6. 自己診断: 分類の無い op を呼ぶソースは 1 を落とす（検査が空振りしない）。数秒で終わる */
import './lib/source-read-guard.cjs';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry } from '../core/ops/index.mjs';
import { stoppedPolicyEntries, stoppedPolicyOf } from '../web/stopped-op-policy.mjs';
import { stoppedReaderOps } from '../web/stopped-cloud-read.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 生成物・外部のもの・文言は、web/ が書いた呼び出しではない
const SKIP_DIRS = new Set(['vendor', 'locales', 'node_modules', 'generated']);
const SOURCE = /\.(mjs|ts|tsx|js)$/;
const LITERAL = /['"`]([a-zA-Z]+(?:\.[a-zA-Z]+)+)['"`]/g;

function sourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) sourceFiles(file, out); }
    else if (SOURCE.test(entry.name) && !/\.min\./.test(entry.name)) out.push(file);
  }
  return out;
}

/** 文字列の中の、registry にある op の id（引用符で囲んだもの） */
export function opsIn(text, ids) {
  const found = new Set();
  for (const m of text.matchAll(LITERAL)) if (ids.has(m[1])) found.add(m[1]);
  return found;
}

/** web/ が呼ぶ op: op -> 最初に見つかったファイル */
export function scanWebOps(ids, root = ROOT) {
  const webRoot = path.join(root, 'web');
  const called = new Map();
  for (const file of sourceFiles(webRoot)) {
    for (const op of opsIn(readFileSync(file, 'utf8'), ids)) {
      if (!called.has(op)) called.set(op, path.relative(root, file).replace(/\\/g, '/'));
    }
  }
  return called;
}

const lookup = (tree, key) => key.split('.').reduce((node, part) => node?.[part], tree);

/** 分類の無い op（called のうち policyOf が undefined を返すもの）の問題 */
export function unclassified(called, policyOf = stoppedPolicyOf) {
  return [...called].filter(([op]) => !policyOf(op)).map(([op, file]) => ({
    rule: 'stopped-op-unclassified', file, line: 0,
    message: `${op}: 止まったクラウドでの扱いが未分類。web/stopped-op-policy.mjs の READ（読める）・WAKE（起こして届ける）・UNAVAILABLE（使えない。文言つき）のどれかに入れる`,
  }));
}

/** 全部の検査。problems が空なら合格 */
export function lintRepo({ root = ROOT } = {}) {
  const problems = [];
  const all = registry.list({ by: 'human', via: 'ui', local: true });
  const ids = new Map(all.map((op) => [op.id, op]));
  const called = scanWebOps(ids, root);
  problems.push(...unclassified(called));

  const entries = stoppedPolicyEntries();
  const table = 'web/stopped-op-policy.mjs';
  for (const [op, entry] of entries) {
    if (!ids.has(op)) problems.push({ rule: 'stopped-op-stale', file: table, line: 0, message: `${op}: registry に無い op。表から外す` });
    else if (!called.has(op)) problems.push({ rule: 'stopped-op-stale', file: table, line: 0, message: `${op}: web/ から呼ばれていない。表から外す` });
    if (entry.kind === 'read' && ids.get(op)?.risk !== 'read') {
      problems.push({ rule: 'stopped-op-read-write', file: table, line: 0, message: `${op}: 印が ${ids.get(op)?.risk} の op は、停止中に読めるものに入れない（起こす・使えないにする）` });
    }
  }

  const declared = entries.filter(([, e]) => e.kind === 'read').map(([op]) => op).sort();
  const served = stoppedReaderOps().sort();
  for (const op of declared.filter((o) => !served.includes(o))) {
    problems.push({ rule: 'stopped-op-reader', file: table, line: 0, message: `${op}: 読めると分類したが、stopped-read（stoppedOps）が答えない` });
  }
  for (const op of served.filter((o) => !declared.includes(o))) {
    problems.push({ rule: 'stopped-op-reader', file: 'web/stopped-cloud-read.mjs', line: 0, message: `${op}: stopped-read が答えるが、表で「読める」になっていない` });
  }

  const keys = [...new Set(entries.filter(([, e]) => e.kind === 'unavailable').map(([, e]) => e.messageKey))];
  for (const lang of ['ja', 'en']) {
    const file = `web/locales/${lang}/ui.json`;
    const tree = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
    for (const key of keys) {
      if (typeof lookup(tree, key) !== 'string') problems.push({ rule: 'stopped-op-message', file, line: 0, message: `${key}: 使えない op の文言の鍵が無い` });
    }
  }
  return { problems, called, entries };
}

/* ==================== 自己診断 ==================== */
export function selftest(log = console.log) {
  const all = registry.list({ by: 'human', via: 'ui', local: true });
  const ids = new Map(all.map((op) => [op.id, op]));
  // 分類に無い registry の op を 1 つ選び、それを呼ぶソースを書いたことにする
  const fresh = [...ids.keys()].find((id) => !stoppedPolicyOf(id));
  const planted = opsIn(`app.request('invoke', { op: '${fresh}' });`, ids);
  const found = unclassified(new Map([...planted].map((op) => [op, 'web/planted.mjs'])));
  const cases = [
    ['分類の無い op が registry にある（この自己診断の前提）', () => Boolean(fresh)],
    ['分類の無い op を呼ぶソースは、op の名前を拾う', () => planted.has(fresh)],
    ['拾った分類の無い op は、問題として落ちる', () => found.length === 1 && found[0].rule === 'stopped-op-unclassified'],
    ['分類のある op は落ちない', () => unclassified(new Map([['channels.react', 'web/x.mjs']])).length === 0],
    ['op の名前でない文字列は拾わない', () => opsIn(`"not.an.op" 'a.b'`, ids).size === 0],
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) process.exit(selftest() ? 1 : 0);
  const { problems, called } = lintRepo();
  for (const p of problems) console.error(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  if (!problems.length) console.log(`止まったクラウドの操作の分類: 問題はありません（web/ が呼ぶ op ${called.size} 個を全部分類済み）`);
  process.exit(problems.length ? 1 : 0);
}
