#!/usr/bin/env node
/* ==================== 設定の項目の出し分けの lint ====================
   設定の画面の行は、必ず欄（どの画面・どのホストで出すか）のある設定か項目を指す。指していない行を足すと、
   対象の無いホストでも出続けるので落とす。欄の書き方は web/shows-rule.mjs、判定は web/setting-shows.mjs。

     node tests/lint-setting-shows.mjs

   検査すること:
   1. 設定の画面（web/ui/frame/settings・web/ui/data-location）の <SettingRow>・<AiChoiceRow> は item を持ち、その名前に欄がある
   2. shows('名前')・item="名前" の名前に欄がある（打ち間違いは、実行時に画面が落ちる）
   3. ITEM_SHOWS の項目はどこかで使われ、設定のキーと名前が重ならない。欄の形が正しい
   4. web/ が読む写し（web/setting-shows.generated.mjs）が、各設定の shows と同じ（古ければ node scripts/generate-setting-shows.mjs）
   5. 自己診断: item の無い行・欄の無い名前を見つけられる（検査が空振りしない） */
import './lib/source-read-guard.cjs';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ITEM_SHOWS, showsRule } from '../web/setting-shows.mjs';
import { SETTING_SHOWS } from '../web/setting-shows.generated.mjs';
import { validShows } from '../web/shows-rule.mjs';
import { settingsPages } from '../web/frame-settings.mjs';
import { generateSettingShows } from '../scripts/generate-setting-shows.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 設定の 1 行になる部品。item を必ず書く */
const ROWS = new Set(['SettingRow', 'AiChoiceRow']);
const SCREEN_DIRS = ['web/ui/frame/settings/', 'web/ui/data-location/'];

/** 式が取りうる文字列（三項の両側も）。読めない式は null */
function literals(node) {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return literals(node.expression);
  if (ts.isConditionalExpression(node)) {
    const both = [literals(node.whenTrue), literals(node.whenFalse)];
    return both.every(Boolean) ? both.flat() : null;
  }
  return null;
}

/** 1 つのソースの問題と、使っている名前。screen は設定の画面のソース（行に item が要る） */
export function scanSource(file, source, screen) {
  const problems = [], used = new Set();
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const at = node => tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const names = (node, values) => {
    for (const name of values) {
      used.add(name);
      if (!showsRule(name)) problems.push({ rule: 'setting-shows-name', file, line: at(node), message: `${name}: 欄が無い（web/setting-shows.mjs の ITEM_SHOWS か、設定の defineSetting の shows）` });
    }
  };
  const visit = node => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ROWS.has(node.tagName.getText())) {
      const item = node.attributes.properties.find(property => ts.isJsxAttribute(property) && property.name.getText() === 'item');
      const values = item ? literals(item.initializer) : null;
      if (values) names(node, values);
      else if (screen) problems.push({ rule: 'setting-shows-row', file, line: at(node), message: '設定の行が欄を指していない。item="設定のキーか項目の名前" を文字列で書く' });
    }
    // 節の item は任意（中の行がそれぞれ持つ）。書いてあれば名前を確かめる
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === 'SettingSection') {
      const item = node.attributes.properties.find(property => ts.isJsxAttribute(property) && property.name.getText() === 'item');
      if (item) names(node, literals(item.initializer) ?? []);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'shows') {
      const values = literals(node.arguments[0]);
      if (values) names(node, values);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { problems, used };
}

function sources(root) {
  const base = path.join(root, 'web/ui');
  return readdirSync(base, { recursive: true }).map(name => `web/ui/${name.split(path.sep).join('/')}`)
    .filter(file => file.endsWith('.tsx'));
}

/** 全部の検査。problems が空なら合格 */
export async function lintRepo({ root = ROOT } = {}) {
  const problems = [], used = new Set();
  let rows = 0;
  for (const file of sources(root)) {
    const found = scanSource(file, readFileSync(path.join(root, file), 'utf8'), SCREEN_DIRS.some(dir => file.startsWith(dir)));
    problems.push(...found.problems);
    for (const name of found.used) used.add(name);
    rows += found.used.size;
  }
  const where = 'web/setting-shows.mjs';
  for (const [name, rule] of Object.entries(ITEM_SHOWS)) {
    if (!used.has(name)) problems.push({ rule: 'setting-shows-unused', file: where, line: 0, message: `${name}: どこからも使われていない項目` });
    if (Object.hasOwn(SETTING_SHOWS, name) || name.startsWith('page.')) problems.push({ rule: 'setting-shows-collision', file: where, line: 0, message: `${name}: 設定のキー・ページの名前と重なる` });
    if (!validShows(rule)) problems.push({ rule: 'setting-shows-rule', file: where, line: 0, message: `${name}: 欄の形が正しくない` });
  }
  for (const [id, , , , rule] of settingsPages) {
    if (!validShows(rule)) problems.push({ rule: 'setting-shows-rule', file: 'web/frame-settings.mjs', line: 0, message: `${id}: ページの行に shows が無いか、形が正しくない` });
  }
  try { await generateSettingShows({ check: true }); } catch (error) {
    problems.push({ rule: 'setting-shows-generated', file: 'web/setting-shows.generated.mjs', line: 0, message: error.message });
  }
  return { problems, rows };
}

export function selftest(log = console.log) {
  const found = source => scanSource('planted.tsx', source, true).problems.map(problem => problem.rule);
  const cases = [
    ['item の無い行は落ちる', () => found('const a = <SettingRow label="x" />;').includes('setting-shows-row')],
    ['item の無い「使う AI」の行は落ちる', () => found('const a = <AiChoiceRow label="x" />;').includes('setting-shows-row')],
    ['読めない式の item は落ちる', () => found('const a = <SettingRow item={name} label="x" />;').includes('setting-shows-row')],
    ['欄の無い名前は落ちる', () => found('const a = <SettingRow item="planted.name" label="x" />;').includes('setting-shows-name')],
    ['欄の無い shows() は落ちる', () => found("const a = shows('planted.name');").includes('setting-shows-name')],
    ['正しい書き方は通る', () => found(`const a = <SettingRow item={x ? 'voice' : 'account'} label="x" />;`).length === 0],
  ];
  let failed = 0;
  for (const [name, run] of cases) {
    const ok = Boolean(run());
    log(`${ok ? 'ok' : 'FAIL'}  ${name}`);
    if (!ok) failed++;
  }
  return failed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--selftest')) process.exit(selftest() ? 1 : 0);
  const { problems } = await lintRepo();
  for (const p of problems) console.error(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  if (!problems.length) console.log('設定の項目の出し分け: 問題はありません');
  process.exit(problems.length ? 1 : 0);
}
