#!/usr/bin/env node
/* ==================== 止まったクラウドの操作の扱いの lint ====================
   画面から呼べる op（registry の UI の op）は、止まったクラウドでの扱いを defineOp の whenStopped で必ず決めている
   （欄の書き方は web/stopped-when.mjs。決まっていない op は起動の検査で registry が読み込めない）。この lint は、その先を確かめる。

     node tests/lint-stopped-ops.mjs

   検査すること:
   1. 全部の画面の op について、どの呼び方（人が押す形・裏の形・transport の裏の読み取り）でも、扱いがちょうど 1 つに決まる
   2. 停止中に読める op（扱いが read）は、stopped-read が実際に答える op（web/stopped-cloud-read.mjs の stoppedOps）と同じ
   3. 使えない扱いの文言の鍵が、ja・en の web/locales の ui.json にある
   4. web/ が読む写し（web/stopped-ops.generated.mjs）が、各 op の whenStopped と同じ（古ければ node scripts/generate-stopped-ops.mjs）
   5. 自己診断: whenStopped の無い・壊れた画面の op は、定義の時点で落ちる（検査が空振りしない）。数秒で終わる */
import './lib/source-read-guard.cjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { defineOp } from '../core/ops/registry.mjs';
import { registry } from '../core/ops/index.mjs';
import { STOPPED_MESSAGE_KEYS, STOPPED_TREATMENTS, treatmentOf, treatmentsIn } from '../web/stopped-when.mjs';
import { stoppedReaderOps } from '../web/stopped-cloud-read.mjs';
import { generateStoppedOps } from '../scripts/generate-stopped-ops.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const lookup = (tree, key) => key.split('.').reduce((node, part) => node?.[part], tree);

/** 画面から呼べる op（registry）: id -> op */
export function uiOps() {
  return new Map(registry.list({ by: 'human', via: 'ui', local: true }).map((op) => [op.id, op]));
}

/** 呼び方の例。裏の形に当たる引数・options を、whenStopped が指す引数の名前から作る */
export function callShapes(whenStopped) {
  if (typeof whenStopped === 'string') return [{ args: {}, options: undefined }];
  const rule = whenStopped.backgroundWhen;
  const human = rule.option ? { args: {}, options: undefined }
    : rule.absent ? { args: { [rule.absent]: 'x' }, options: undefined } : { args: { [rule.is[0]]: !rule.is[1] }, options: undefined };
  const background = rule.option ? { args: {}, options: { background: true } }
    : rule.absent ? { args: {}, options: undefined } : { args: { [rule.is[0]]: rule.is[1] }, options: undefined };
  return [human, background];
}

/** 全部の検査。problems が空なら合格 */
export async function lintRepo({ root = ROOT } = {}) {
  const problems = [];
  const ops = uiOps();
  const where = 'core/ops';

  // 1. どの呼び方でも、扱いがちょうど 1 つ
  for (const [id, op] of ops) {
    for (const { args, options } of callShapes(op.whenStopped)) {
      const treatment = treatmentOf(op.whenStopped, args, options);
      if (!STOPPED_TREATMENTS.includes(treatment)) problems.push({ rule: 'stopped-op-treatment', file: where, line: 0, message: `${id}: 扱いが 1 つに決まらない（${String(treatment)}）` });
    }
  }

  // 2. 停止中に読める op と、stopped-read が答える op は同じ
  const declared = [...ops.values()].filter((op) => treatmentsIn(op.whenStopped).includes('read')).map((op) => op.id).sort();
  const served = stoppedReaderOps().sort();
  for (const op of declared.filter((o) => !served.includes(o))) {
    problems.push({ rule: 'stopped-op-reader', file: where, line: 0, message: `${op}: whenStopped が read だが、stopped-read（stoppedOps）が答えない` });
  }
  for (const op of served.filter((o) => !declared.includes(o))) {
    problems.push({ rule: 'stopped-op-reader', file: 'web/stopped-cloud-read.mjs', line: 0, message: `${op}: stopped-read が答えるが、whenStopped が read になっていない` });
  }

  // 3. 使えない扱いの文言の鍵
  const used = new Set([...ops.values()].flatMap((op) => treatmentsIn(op.whenStopped)));
  for (const lang of ['ja', 'en']) {
    const file = `web/locales/${lang}/ui.json`;
    const tree = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
    for (const [treatment, key] of Object.entries(STOPPED_MESSAGE_KEYS)) {
      if (used.has(treatment) && typeof lookup(tree, key) !== 'string') problems.push({ rule: 'stopped-op-message', file, line: 0, message: `${key}: 使えない扱いの文言の鍵が無い` });
    }
  }

  // 4. web/ の写しが古くない
  try { await generateStoppedOps({ check: true }); } catch (error) {
    problems.push({ rule: 'stopped-op-generated', file: 'web/stopped-ops.generated.mjs', line: 0, message: error.message });
  }
  return { problems, ops };
}

/* ==================== 自己診断 ==================== */
const planted = (extra) => () => defineOp({
  id: 'planted.op', summary: 'agent:ops.planted.op.summary', risk: 'read', input: z.object({ uid: z.string().optional() }), output: z.unknown(),
  surfaces: { ui: true, mcp: false, cli: false }, handler: () => ({}), ...extra,
});
const rejects = (make) => { try { make(); return false; } catch (error) { return /whenStopped/.test(error.message); } };

export function selftest(log = console.log) {
  const ops = uiOps();
  const cases = [
    ['今の registry は、画面の op が全部 whenStopped を持つ', () => [...ops.values()].every((op) => op.whenStopped !== undefined)],
    ['whenStopped の無い画面の op は、定義の時点で落ちる', () => rejects(planted({}))],
    ['知らない扱いは落ちる', () => rejects(planted({ whenStopped: 'sleep' }))],
    ['入力に無い引数で見分ける裏の形は落ちる', () => rejects(planted({ whenStopped: { human: 'wake', background: 'background', backgroundWhen: { absent: 'nothing' } } }))],
    ['人の形と裏の形が同じ扱いなら落ちる', () => rejects(planted({ whenStopped: { human: 'wake', background: 'wake', backgroundWhen: { absent: 'uid' } } }))],
    ['書く op に read は付けられない', () => rejects(() => defineOp({
      id: 'planted.write', summary: 'agent:ops.planted.write.summary', risk: 'write', riskReason: 'planted', input: z.object({}),
      surfaces: { ui: true, mcp: false, cli: false }, whenStopped: 'read', handler: () => ({}),
    }))],
    ['画面から呼ばない op に whenStopped は付けられない', () => rejects(planted({ surfaces: { ui: false, mcp: false, cli: false }, whenStopped: 'wake' }))],
    ['正しい書き方は通る', () => { planted({ whenStopped: { human: 'wake', background: 'background', backgroundWhen: { absent: 'uid' } } })(); return true; }],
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
  const { problems, ops } = await lintRepo();
  for (const p of problems) console.error(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  if (!problems.length) console.log(`止まったクラウドの操作の扱い: 問題はありません（画面の op ${ops.size} 個は全部、呼び方ごとに扱いが 1 つに決まる）`);
  process.exit(problems.length ? 1 : 0);
}
