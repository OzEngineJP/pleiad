// 設定の検索が探す欄の一覧の作り方（scripts/generate-settings-index.mjs）。偽のソースで、名前の拾い方と、読めない名前・たどれない欄の見つけ方を確かめる。
// 置いてある一覧が今の画面と同じかは、画面のソースを読む react-ui-lint が確かめる。
import { checkNames, readSettingsIndex, unreachedFields } from '../../scripts/generate-settings-index.mjs';

export const name = 'settings-index';
// 生成物の作り方の試験なので、PR でも shard の分け方にかかわらず流す（tests/lib/runner-plan.mjs の TRAITS）
export const traits = ['snapshot'];
export const title = '設定の検索の一覧: 画面の行・節の名前を拾い、読めない名前・たどれない欄・辞書に無い名前を見つける';

export default function (t) {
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
  for (const [label, run] of cases) t.ok(label, run());
}
