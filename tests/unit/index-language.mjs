// 最初の描画より前に決める画面の言語（web/index.html のインライン script）。
//   - 前回の写し（localStorage の agent-host-lang）があればそれ。
//   - Plus が配るブラウザー版（<meta name="pleiad-plus-startup"> がある配信）で写しが無いときは、Plus のほかの画面と同じ決め方
//     （?lang=ja|en、無ければ navigator.language が ja で始まれば日本語、ほかは英語）。英語のブラウザーで「ログアウト」が日本語になっていた
//   - デスクトップ版・ホストが直接配る画面は、写しが無ければ今までどおり <html lang="ja"> のまま（言語はサーバーが決めて、ready で届く）
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export const name = 'index-language';
export const title = '起動時の言語（写し→Plus のブラウザー版は ?lang と navigator.language→日本語）';

const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).find(code => code.includes('agent-host-lang'));

/** インライン script を、偽の document・localStorage・navigator で走らせ、<html lang> を返す */
function startLang({ saved, plus = false, language = 'en-US', search = '', storage = true }) {
  const root = { lang: 'ja', dataset: {}, classList: { add() {} } };
  const document = {
    documentElement: root,
    querySelector: selector => (plus && selector === 'meta[name="pleiad-plus-startup"]' ? {} : null),
  };
  const localStorage = {
    getItem(key) {
      if (!storage) throw new Error('storage is blocked');
      return key === 'agent-host-lang' ? saved ?? null : null;
    },
  };
  vm.runInNewContext(script, { document, localStorage, navigator: { language }, location: { search }, window: {}, URLSearchParams, String });
  return root.lang;
}

export default async function (t) {
  assert.ok(script, 'index.html にインライン script が無い');

  t.ok('写しがあれば、ブラウザーの言語に関わらずそれ（日本語の写し・英語の写し）',
    startLang({ saved: 'ja', plus: true, language: 'en-US' }) === 'ja' && startLang({ saved: 'en', plus: true, language: 'ja-JP' }) === 'en');
  t.ok('Plus のブラウザー版: 写しが無く、英語のブラウザーなら英語（ログアウトなどが日本語にならない）',
    startLang({ plus: true, language: 'en-US' }) === 'en' && startLang({ plus: true, language: 'fr-FR' }) === 'en');
  t.ok('Plus のブラウザー版: 写しが無く、日本語のブラウザーなら日本語（ja・ja-JP）',
    startLang({ plus: true, language: 'ja' }) === 'ja' && startLang({ plus: true, language: 'ja-JP' }) === 'ja');
  t.ok('Plus のブラウザー版: ?lang=ja|en はブラウザーの言語より先。ほかの値は無視する',
    startLang({ plus: true, language: 'en-US', search: '?workspace=w&lang=ja' }) === 'ja'
    && startLang({ plus: true, language: 'ja-JP', search: '?lang=en' }) === 'en'
    && startLang({ plus: true, language: 'en-US', search: '?lang=fr' }) === 'en');
  t.ok('Plus のブラウザー版: 写しが壊れている・保存が禁止されているときも、ブラウザーの言語で決める',
    startLang({ saved: 'zz', plus: true, language: 'en-US' }) === 'en' && startLang({ plus: true, language: 'en-US', storage: false }) === 'en');
  t.ok('Plus のブラウザー版でない画面（デスクトップ版・ホストが配る画面）は、写しが無ければ今までどおり日本語で始まる（言語はサーバーが決める）',
    startLang({ language: 'en-US' }) === 'ja' && startLang({ language: 'en-US', search: '?lang=en' }) === 'ja');
}
