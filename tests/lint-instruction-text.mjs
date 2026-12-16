#!/usr/bin/env node
/* ==================== 指示文の書き方の lint（#583） ====================
   モデルに届く指示と道具の説明に、強調語・考え方の指定・見直しの儀式・もう無い名前を増やさない。減る一方のラチェット。

     node tests/lint-instruction-text.mjs [--update-baseline] [--json] [--selftest]

   規則は web/instruction-lint.mjs（設定 › 指示 の知らせと同じもの）:
     emphasis  IMPORTANT・MUST・CRITICAL・NEVER・ALWAYS・大文字の ONE / ALL・「必ず」「決して」「絶対」（「絶対パス」は除く）
     scaffold  think step by step・<thinking>・「理由を先に書いて」
     ritual    double-check・「見直してから」（全エージェントに同じ文で届く共通の文だけ。エージェントごとの文には当てない）
     retired   もう無い名前（旧 MCP の ply_*・旧の保存名。core/legacy-names.mjs の旧名）
   見る文は tests/lib/instruction-snapshot.mjs が組み立てる、モデルに届く文と道具の説明（重複なし）。
   基準 tests/instruction-text-baseline.json は「言語/範囲/種類:語」ごとの件数（範囲は shared・common・エージェント名）。
     増えた・基準に無い鍵が出た → 失敗。減った → 許す（--update-baseline で基準を下げる）。
   npm test からは tests/unit/instruction-text-lint.mjs が lintRepo() と selftest() を直接呼ぶ。 */
import './lib/source-read-guard.cjs';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, textUnits } from './lib/instruction-snapshot.mjs';
import { lintInstruction, noticeWords } from '../web/instruction-lint.mjs';
import { LEGACY_SERVER_NAMES, LEGACY_TOOL_NAMES, LEGACY_STORAGE_KEYS } from '../core/legacy-names.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BASELINE_FILE = path.join(ROOT, 'tests', 'instruction-text-baseline.json');
export const UPDATE_COMMAND = 'node tests/lint-instruction-text.mjs --update-baseline';

/** 旧名（core/legacy-names.mjs の、もう使わない名前） */
export const RETIRED_NAMES = [...Object.keys(LEGACY_SERVER_NAMES), ...Object.keys(LEGACY_TOOL_NAMES), ...Object.keys(LEGACY_STORAGE_KEYS)];

/** 文の単位ごとに数えて、「言語/範囲/種類:語」ごとの件数と、どの文にあるかを返す */
export function scanUnits(units, retired = RETIRED_NAMES) {
  const counts = {}, where = {};
  for (const unit of units) {
    const { counts: found } = lintInstruction(unit.text, { shared: unit.shared, retired });
    for (const [rule, n] of Object.entries(found)) {
      const key = `${unit.locale}/${unit.scope}/${rule}`;
      counts[key] = (counts[key] ?? 0) + n;
      (where[key] ??= []).push(unit.id);
    }
  }
  return { counts, where };
}

export async function scanRepo() {
  return scanUnits(textUnits(await collect()));
}

/** 件数を基準と比べる。増えた鍵だけ問題にする（減るのは許す） */
export function checkBaseline(counts, base, where = {}) {
  const problems = [];
  for (const [key, now] of Object.entries(counts)) {
    const limit = base[key] ?? 0;
    if (now <= limit) continue;
    problems.push({
      key, where: where[key] ?? [],
      message: `${key}: 指示文の強調語・考え方の指定・見直しの儀式・旧名が増えた（${limit} → ${now} 件。ある文: ${[...new Set(where[key] ?? [])].join(', ')}）。` +
        `普通の文で書く・旧名を新名にする。意図して残すなら、基準を同じ PR で上げる（${UPDATE_COMMAND} は増えた分も書くので、差分で見える）`,
    });
  }
  return problems;
}

export function reduced(counts, base) {
  return Object.entries(base).filter(([key, limit]) => (counts[key] ?? 0) < limit).map(([key, limit]) => ({ key, from: limit, to: counts[key] ?? 0 }));
}

const readJson = (file, fallback) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;

export async function lintRepo({ baselineFile = BASELINE_FILE } = {}) {
  const { counts, where } = await scanRepo();
  const baseline = readJson(baselineFile, null);
  const problems = [];
  if (!baseline) problems.push({ key: path.basename(baselineFile), message: `基準が無い（${UPDATE_COMMAND} で作る）` });
  else problems.push(...checkBaseline(counts, baseline.counts ?? {}, where));
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return { counts, where, total, problems, reduced: baseline ? reduced(counts, baseline.counts ?? {}) : [] };
}

export function baselineText(counts) {
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
  const total = Object.values(sorted).reduce((sum, n) => sum + n, 0);
  return JSON.stringify({
    about: `tests/lint-instruction-text.mjs の基準。「言語/範囲/種類:語」ごとの件数。増やせない（増やすなら同じ PR でこの表を直して差分に出す）。減ったら ${UPDATE_COMMAND} で下げる`,
    total, counts: sorted,
  }, null, 2) + '\n';
}

export async function updateBaseline({ baselineFile = BASELINE_FILE } = {}) {
  const { counts } = await scanRepo();
  writeFileSync(baselineFile, baselineText(counts));
  return { counts };
}

/** 規則の自己診断（web/instruction-lint.mjs）。失敗の理由の配列（空なら合格） */
export function ruleSelftest() {
  const fails = [];
  const count = (text, opts) => lintInstruction(text, opts).hits.length;
  const check = (label, actual, want) => { if (JSON.stringify(actual) !== JSON.stringify(want)) fails.push(`${label}: ${JSON.stringify(actual)} / ${JSON.stringify(want)}`); };
  check('強調語', count('IMPORTANT: you MUST do it. NEVER skip. ALWAYS ask. This is CRITICAL.'), 5);
  check('大文字の ONE・ALL', count('Run ONE command for ALL files.'), 2);
  check('小文字の普通の文は数えない', count('you must do it. never skip. all of one.'), 0);
  check('名前の一部は数えない', count('ALL_CAPS MUST_NOT ONEOF'), 0);
  check('必ず・決して', count('必ず確認する。決して消さない。'), 2);
  check('絶対パスは数えない', count('絶対パスで書く。絶対に消さない。'), 1);
  check('考え方の指定', count('Think step by step. <thinking>x</thinking> 理由を先に書いて。'), 4);
  check('見直しは共通の文だけ', [count('double-check it. 見直してから出す。'), count('double-check it. 見直してから出す。', { shared: true })], [0, 2]);
  check('旧 MCP 名', count('mcp__ply_shell__run と ply_delegate と ply_agents'), 3);
  check('新しい名前は数えない', count('mcp__pleiad_shell__run と pleiad_delegate'), 0);
  check('足した旧名', count('use legacyThing and legacyThing', { retired: ['legacyThing'] }), 2);
  check('件数の鍵', lintInstruction('MUST MUST 必ず').counts, { 'emphasis:MUST': 2, 'emphasis:必ず': 1 });
  check('知らせの語は重複しない', noticeWords('MUST MUST 必ず'), ['MUST', '必ず']);
  check('空', lintInstruction('').hits.length, 0);
  return fails;
}

/** 自己診断。失敗の理由の配列（空なら合格） */
export function selftest() {
  const fails = [...ruleSelftest().map((f) => `規則: ${f}`)];
  const check = (label, actual, want) => { if (JSON.stringify(actual) !== JSON.stringify(want)) fails.push(`${label}: ${JSON.stringify(actual)} / ${JSON.stringify(want)}`); };
  const units = [
    { locale: 'ja', scope: 'shared', id: 'a', text: '必ず MUST double-check', shared: true },
    { locale: 'ja', scope: 'claude', id: 'b', text: '必ず double-check', shared: false },
    { locale: 'en', scope: 'shared', id: 'c', text: 'use ply_delegate', shared: true },
  ];
  const { counts, where } = scanUnits(units);
  check('範囲ごとの件数', counts, { 'ja/shared/emphasis:必ず': 1, 'ja/shared/emphasis:MUST': 1, 'ja/shared/ritual:double-check': 1, 'ja/claude/emphasis:必ず': 1, 'en/shared/retired:ply_delegate': 1 });
  check('エージェントごとの文に儀式の規則を当てない', counts['ja/claude/ritual:double-check'], undefined);
  check('どの文にあるか', where['ja/shared/emphasis:必ず'], ['a']);
  check('増えたら失敗', checkBaseline({ k: 2 }, { k: 1 }).length, 1);
  check('基準に無い鍵は失敗', checkBaseline({ k: 1 }, {}).length, 1);
  check('同じなら合格', checkBaseline({ k: 1 }, { k: 1 }).length, 0);
  check('減っても合格', checkBaseline({ k: 1 }, { k: 3, gone: 2 }).length, 0);
  check('減ったことは知らせる', reduced({ k: 1 }, { k: 3, gone: 2 }).length, 2);
  check('旧名の表に ply_ の MCP 名がある', RETIRED_NAMES.includes('ply_delegate') && RETIRED_NAMES.includes('ply_shell'), true);
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--update-baseline')) {
    const { counts } = await updateBaseline();
    console.log(`基準を書いた: ${Object.keys(counts).length} 鍵、${Object.values(counts).reduce((s, n) => s + n, 0)} 件`);
  } else {
    const fails = selftest();
    if (args.has('--selftest')) {
      console.log(fails.length ? `自己診断: ${fails.join(' / ')}` : '自己診断: 合格');
      process.exitCode = fails.length ? 1 : 0;
    } else {
      const result = await lintRepo();
      if (args.has('--json')) console.log(JSON.stringify({ total: result.total, problems: result.problems, reduced: result.reduced, selftest: fails }, null, 2));
      else {
        for (const problem of result.problems) console.log(problem.message);
        if (fails.length) console.log(`自己診断: ${fails.join(' / ')}`);
        if (result.reduced.length) console.log(`基準より減った: ${result.reduced.length} 鍵（${UPDATE_COMMAND} で基準を下げられる）`);
        console.log(`指示文の強調語など ${result.total} 件${result.problems.length || fails.length ? ' — 不合格' : ''}`);
      }
      process.exitCode = result.problems.length || fails.length ? 1 : 0;
    }
  }
}
