#!/usr/bin/env node
/* ==================== 設定の検索の一覧の lint ====================
   設定の検索は欄の名前まで探す。一覧は画面のソースから作る（scripts/generate-settings-index.mjs）ので、
   作り直し忘れ・名前の読めない欄・どのページにあるか分からない欄を、ここで落とす。

     node tests/lint-settings-index.mjs

   検査すること:
   1. web/settings-index.generated.mjs が、今の画面のソースから作ったものと同じ（古ければ node scripts/generate-settings-index.mjs）
   2. 行（SettingRow・AiChoiceRow）と節（SettingSection）の名前が t('鍵') で読める。データで決まる名前には unlisted がある
   3. 行と節が、どれかのページからたどれる
   4. 一覧の名前と、言い換えの表（web/settings-search.mjs の SEARCH_WORDS）の両側が、辞書とページの表にある。名前に差し込みが無い
   5. 自己診断: 上のそれぞれを見つけられる（検査が空振りしない） */
import './lib/source-read-guard.cjs';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSettingsIndex, readSettingsIndex, unreachedFields } from '../scripts/generate-settings-index.mjs';
import { settingsPages } from '../web/frame-settings.mjs';
import { SEARCH_WORDS } from '../web/settings-search.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCREEN_DIRS = ['web/ui/frame/settings', 'web/ui/data-location'];

function screens(root) {
  return SCREEN_DIRS.flatMap(dir => readdirSync(path.join(root, dir), { recursive: true })
    .map(name => `${dir}/${String(name).split(path.sep).join('/')}`).filter(file => file.endsWith('.tsx')));
}

const textAt = (dictionary, key) => key.split('.').reduce((node, name) => node?.[name], dictionary);

/** 一覧の名前と言い換えの表が、辞書・ページの表にあるか */
export function checkNames({ fields, words, dictionary, pages }) {
  const problems = [];
  const known = new Set(pages.flatMap(([id, , , , , tabs = []]) => [`page.${id}`, ...tabs.map(([tab]) => `page.${id}/${tab}`)]));
  for (const { at, label } of fields) {
    const text = textAt(dictionary, label);
    if (typeof text !== 'string') problems.push({ rule: 'settings-index-key', message: `${at}: ${label} が辞書（web/locales/ja/ui.json）に無い` });
    else if (text.includes('{{')) problems.push({ rule: 'settings-index-params', message: `${at}: ${label} は名前に差し込みがある。データで決まる名前なら、行に unlisted を付ける` });
  }
  for (const [key, name] of Object.entries(words)) {
    if (key.startsWith('page.') ? !known.has(key) : typeof textAt(dictionary, key) !== 'string') {
      problems.push({ rule: 'settings-search-words', message: `SEARCH_WORDS の ${key} が、ページの表にも辞書にも無い` });
    }
    if (typeof textAt(dictionary, `settings.searchWords.${name}`) !== 'string') problems.push({ rule: 'settings-search-words', message: `settings.searchWords.${name} が辞書に無い` });
  }
  const used = new Set(Object.values(words));
  for (const name of Object.keys(textAt(dictionary, 'settings.searchWords') ?? {})) {
    if (!used.has(name)) problems.push({ rule: 'settings-search-words', message: `settings.searchWords.${name} は、SEARCH_WORDS のどこからも使われていない` });
  }
  return problems;
}

/** 全部の検査。problems が空なら合格 */
export function lintRepo({ root = ROOT } = {}) {
  const index = readSettingsIndex();
  const problems = [...index.problems, ...unreachedFields(index, screens(root))];
  const dictionary = JSON.parse(readFileSync(path.join(root, 'web/locales/ja/ui.json'), 'utf8'));
  for (const problem of checkNames({ fields: index.fields, words: SEARCH_WORDS, dictionary, pages: settingsPages })) {
    problems.push({ ...problem, file: 'web/settings-search.mjs', line: 0 });
  }
  try { generateSettingsIndex({ check: true, index }); } catch (error) {
    problems.push({ rule: 'settings-index-generated', file: 'web/settings-index.generated.mjs', line: 0, message: error.message });
  }
  return { problems, fields: index.fields.length };
}

export function selftest(log = console.log) {
  const pages = [['one', '', '', '', {}, [['a', ''], ['b', '']]], ['two', '', '', '', {}]];
  /** 登録 1 つと部品 1 つの偽のソース */
  const read = (registry, body) => {
    const files = { 'web/ui/frame/desktopSettings.tsx': registry, 'web/ui/frame/settings/Body.tsx': body };
    return readSettingsIndex({ read: file => files[file] ?? null, bodies: [], pages });
  };
  const load = "const { Body } = await import('./settings/Body');";
  const plain = body => read(`page('two', async () => { ${load} return () => <Body />; });`, `export function Body() { ${body} }`);
  const at = index => index.fields.map(field => `${field.at}:${field.label}`).join();
  const rules = index => index.problems.map(problem => problem.rule);
  const cases = [
    ['行と節の名前を拾う', () => at(plain("return <SettingSection title={t('x.b')}><SettingRow label={t('x.a')} /></SettingSection>;")) === 'two:x.b,two:x.a'],
    ['定数と三項の名前を拾う', () => at(plain("const name = t(on ? 'x.a' : 'x.b'); return <SettingRow label={name} />;")) === 'two:x.a,two:x.b'],
    ['tab の条件からタブを決める', () => at(read(`page('one', async () => { ${load} return ({ tab }) => <Body tab={tab} />; });`,
      "export function Body({ tab }) { if (tab === 'a') return <SettingRow label={t('x.a')} />; return <><SettingRow label={t('x.b')} /></>; }")) === 'one/a:x.a,one/b:x.b'],
    ['全部のタブに共通の欄は、ページのものにする', () => at(read(`page('one', async () => { ${load} return () => <Body />; });`, "export function Body() { return <SettingRow label={t('x.a')} />; }")) === 'one:x.a'],
    ['読めない名前は落ちる', () => rules(plain('return <SettingRow label={name} />;')).includes('settings-index-label')],
    ['unlisted の行は載せない', () => { const index = plain('return <SettingRow unlisted label={name} />;'); return !index.fields.length && !index.problems.length; }],
    ['組み立てた鍵はコメントで書ける', () => at(plain('return <SettingRow /* settings-label: x.a, x.b */ label={name} />;')) === 'two:x.a,two:x.b'],
    ['どのページからもたどれない行は落ちる', () => unreachedFields(read(`page('two', async () => { ${load} return () => <Body />; });`,
      "export function Body() { return null; } export function Lost() { return <SettingRow label={t('x.a')} />; }"), ['web/ui/frame/settings/Body.tsx']).length === 1],
    ['辞書に無い名前・差し込みのある名前・使われない言い換えは落ちる', () => checkNames({ pages, fields: [{ at: 'two', label: 'x.none' }, { at: 'two', label: 'x.param' }],
      words: { 'page.none': 'known' }, dictionary: { x: { param: '{{name}}' }, settings: { searchWords: { known: 'a', unused: 'b' } } } })
      .map(problem => problem.rule).join() === 'settings-index-key,settings-index-params,settings-search-words,settings-search-words'],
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
  const { problems } = lintRepo();
  for (const p of problems) console.error(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  if (!problems.length) console.log('設定の検索の一覧: 問題はありません');
  process.exit(problems.length ? 1 : 0);
}
