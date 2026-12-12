import fs from 'node:fs';
import assert from 'node:assert/strict';

// 別プロセスでブラウザー側の読み込みを通し、配信物以外にはアクセスさせない。
const dictionaries = JSON.parse(fs.readFileSync(0, 'utf8'));
const requested = [];
globalThis.fetch = async url => {
  // file: URL では作業場所の途中にも `/locales/` が入り得るので、辞書そのものの最後の区切りから切る。
  const key = url.pathname.slice(url.pathname.lastIndexOf('/locales/'));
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
