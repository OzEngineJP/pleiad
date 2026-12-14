#!/usr/bin/env node
/* ==================== 止まったクラウドの操作の分類の載せ忘れの lint ====================
   画面から呼べる op（registry の UI の op）は、止まったクラウドでの扱いが web/stopped-op-policy.mjs で必ず決まっている。
     読める（READ） / 送ると起こして届ける（WAKE） / 止まっている間は使えない（UNAVAILABLE。画面に出す文言の鍵つき）
   印（defineOp の risk）で決まる所は印に任せ、決まらない所だけ表に書く:
     - 書く op（write・guarded・human-only）: 表に無ければ「起こして届ける」。表に書けるのは「使えない」だけ
     - 読む op（read）: 人が開く読み取りか裏の読み取りかは印で決まらないので、全部表に書く（載せ忘れは落とす）
   web/ のソースは読まない（registry と、web/ のモジュールの export だけを突き合わせる）。

     node tests/lint-stopped-ops.mjs

   検査すること:
   1. 読む op（risk が read）で表に無いものがあれば落ちる（新しい op を足したのに分類を忘れた）
   2. 表にあるのに registry に無い op が残っていたら落ちる（表を古くしない）
   3. 印との突き合わせ: 読める（READ）に入れられるのは risk が read の op だけ。書く op に「起こす」と書くのは既定と同じで余計
   4. 停止中に読める op は、stopped-read が実際に答える op（web/stopped-cloud-read.mjs の stoppedOps）と同じ
   5. 使えない op の文言の鍵が、ja・en の web/locales の ui.json にある
   6. 裏の形（同じ書く op を引数で呼び分けるもの）は、書く op・見分ける引数が入力にある・表と二重でない。読む op の裏の読み取りは WAKE のものだけ
   7. 自己診断: 表に無い読む op は 1 で落ちる（検査が空振りしない）。数秒で終わる */
import './lib/source-read-guard.cjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry } from '../core/ops/index.mjs';
import { backgroundFormEntries, backgroundReadEntries, stoppedPolicyEntries, stoppedPolicyOf } from '../web/stopped-op-policy.mjs';
import { stoppedReaderOps } from '../web/stopped-cloud-read.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const lookup = (tree, key) => key.split('.').reduce((node, part) => node?.[part], tree);
const TABLE = 'web/stopped-op-policy.mjs';

/** 画面から呼べる op（registry）: id -> op */
export function uiOps() {
  return new Map(registry.list({ by: 'human', via: 'ui', local: true }).map((op) => [op.id, op]));
}

/** 読む op（risk が read）のうち、表に無いものの問題 */
export function unclassified(ops, policyOf = stoppedPolicyOf) {
  return [...ops.values()].filter((op) => op.risk === 'read' && !policyOf(op.id)).map((op) => ({
    rule: 'stopped-op-unclassified', file: TABLE, line: 0,
    message: `${op.id}: 読む op の止まったクラウドでの扱いが未分類。${TABLE} の READ（読める）・WAKE（起こして読む）・UNAVAILABLE（使えない。文言つき）のどれかに入れる`,
  }));
}

/** 全部の検査。problems が空なら合格 */
export function lintRepo({ root = ROOT } = {}) {
  const problems = [];
  const ops = uiOps();
  problems.push(...unclassified(ops));

  const entries = stoppedPolicyEntries();
  for (const [op, entry] of entries) {
    const risk = ops.get(op)?.risk;
    if (!ops.has(op)) problems.push({ rule: 'stopped-op-stale', file: TABLE, line: 0, message: `${op}: registry に無い op。表から外す` });
    else if (entry.kind === 'read' && risk !== 'read') {
      problems.push({ rule: 'stopped-op-read-write', file: TABLE, line: 0, message: `${op}: 印が ${risk} の op は、停止中に読めるものに入れない（既定で起こす。使えないにするなら UNAVAILABLE）` });
    } else if (entry.kind === 'wake' && risk !== 'read') {
      problems.push({ rule: 'stopped-op-redundant', file: TABLE, line: 0, message: `${op}: 印が ${risk} の op は、表に書かなくても起こす。WAKE から外す` });
    }
  }

  const declared = entries.filter(([, e]) => e.kind === 'read').map(([op]) => op).sort();
  const served = stoppedReaderOps().sort();
  for (const op of declared.filter((o) => !served.includes(o))) {
    problems.push({ rule: 'stopped-op-reader', file: TABLE, line: 0, message: `${op}: 読めると分類したが、stopped-read（stoppedOps）が答えない` });
  }
  for (const op of served.filter((o) => !declared.includes(o))) {
    problems.push({ rule: 'stopped-op-reader', file: 'web/stopped-cloud-read.mjs', line: 0, message: `${op}: stopped-read が答えるが、表で「読める」になっていない` });
  }

  // 裏の形（同じ書く op を引数で呼び分けるもの）: 書く op だけ。見分ける引数が実際の入力にある。表の分類と二重にしない
  for (const [op, form] of backgroundFormEntries()) {
    const def = ops.get(op);
    if (!def) problems.push({ rule: 'stopped-op-stale', file: TABLE, line: 0, message: `${op}: 裏の形に書いたが registry に無い op。外す` });
    else if (def.risk === 'read') problems.push({ rule: 'stopped-op-background-form', file: TABLE, line: 0, message: `${op}: 読む op は裏の形にせず、transport の options の裏の読み取りか表に書く` });
    else if (!def.input?.shape?.[form.field]) problems.push({ rule: 'stopped-op-background-form', file: TABLE, line: 0, message: `${op}: 見分ける引数 ${form.field} が入力に無い` });
    if (stoppedPolicyOf(op)) problems.push({ rule: 'stopped-op-background-form', file: TABLE, line: 0, message: `${op}: 表にも書いてある。裏の形の op は表に書かない` });
  }
  // transport の options で裏と示せる読む op: 読む op で、人が開く形が WAKE のものだけ
  for (const op of backgroundReadEntries()) {
    const def = ops.get(op);
    if (!def) problems.push({ rule: 'stopped-op-stale', file: TABLE, line: 0, message: `${op}: 裏の読み取りに書いたが registry に無い op。外す` });
    else if (def.risk !== 'read') problems.push({ rule: 'stopped-op-background-read', file: TABLE, line: 0, message: `${op}: 裏の読み取りに入れられるのは読む op だけ` });
    if (stoppedPolicyOf(op)?.kind !== 'wake') problems.push({ rule: 'stopped-op-background-read', file: TABLE, line: 0, message: `${op}: 人が開く形を WAKE に書く` });
  }

  const keys = [...new Set([...entries.filter(([, e]) => e.kind === 'unavailable').map(([, e]) => e.messageKey), ...(backgroundFormEntries().length || backgroundReadEntries().length ? ['stopped.background'] : [])])];
  for (const lang of ['ja', 'en']) {
    const file = `web/locales/${lang}/ui.json`;
    const tree = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
    for (const key of keys) {
      if (typeof lookup(tree, key) !== 'string') problems.push({ rule: 'stopped-op-message', file, line: 0, message: `${key}: 使えない op の文言の鍵が無い` });
    }
  }
  return { problems, ops, entries };
}

/* ==================== 自己診断 ==================== */
export function selftest(log = console.log) {
  const ops = uiOps();
  const fake = { id: 'planted.readOnly', risk: 'read' };
  const planted = new Map([...ops, [fake.id, fake]]);
  const found = unclassified(planted);
  const cases = [
    ['今の registry は、読む op が全部分類済み', () => unclassified(ops).length === 0],
    ['表に無い読む op を足すと、問題として落ちる', () => found.length === 1 && found[0].rule === 'stopped-op-unclassified' && found[0].message.startsWith('planted.readOnly')],
    ['表に無い書く op は落ちない（既定で起こす）', () => unclassified(new Map([['planted.write', { id: 'planted.write', risk: 'write' }]])).length === 0],
    ['分類のある読む op は落ちない', () => unclassified(new Map([['channels.list', { id: 'channels.list', risk: 'read' }]])).length === 0],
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
  const { problems, ops, entries } = lintRepo();
  for (const p of problems) console.error(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  if (!problems.length) console.log(`止まったクラウドの操作の分類: 問題はありません（画面の op ${ops.size} 個のうち、読む op は全部分類済み・表 ${entries.length} 個）`);
  process.exit(problems.length ? 1 : 0);
}
