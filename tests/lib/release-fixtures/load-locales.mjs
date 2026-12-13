import fs from 'node:fs';
import assert from 'node:assert/strict';

// 別プロセスでブラウザー側の読み込みを通し、配信物以外にはアクセスさせない。
const dictionaries = JSON.parse(fs.readFileSync(0, 'utf8'));
const keys = new Map(Object.keys(dictionaries).map(key => [new URL('../../../web' + key, import.meta.url).href, key]));
const requested = [];
globalThis.fetch = async url => {
  const key = keys.get(url.href);
  requested.push(key);
  return { ok: Object.hasOwn(dictionaries, key), json: async () => dictionaries[key] };
};
delete globalThis.process;
const { LOCALES, setLanguage, t } = await import('../../../web/i18n.mjs');
for (const lang of LOCALES) {
  await setLanguage(lang);
  const ui = dictionaries['/locales/' + lang + '/ui.json'];
  assert.equal(t('pattern.settingRow.default'), ui.pattern.settingRow.default);
}
console.log(JSON.stringify(requested));
