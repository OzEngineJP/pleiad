// 起動時・接続時の画面の言語（web/index.html のインライン script・web/i18n.mjs・web/ui/data/frame-presentation.mjs）。
//   - Plus のブラウザー版・リモートの窓（デスクトップ／モバイル／PC の窓）:
//       明示的に保存された写し（agent-host-lang-source === 'explicit'）があればそれ。
//       自動で書いた値（source === 'auto'）や source の無い旧版の写し（クラウドの auto で en が書かれた状態を含む）は使わず、
//       見る側の言語（Plus は ?lang → navigator.language、リモートの窓は navigator.language）で始める。
//       ホストの ready.locale が auto（explicit === false）なら、ホストが en を返しても見る側の言語のままにし、古い写しを消す。
//       ホストで明示的に選ばれていれば（explicit === true）、その言語に合わせて explicit で保存し読み直す。
//       古いホスト（explicit を送らない版）につないだときは、今までどおりホストの言語に合わせる。
//   - デスクトップ版・ホストが直接配るローカル画面は、写しが無ければ今までどおり <html lang="ja"> のまま、ホストの言語に従う。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { STORE_KEY, STORE_SOURCE_KEY, resolveClientLocale } from '../../web/i18n.mjs';
import { createClientFramePresentation } from '../../web/ui/data/frame-presentation.mjs';

export const name = 'index-language';
export const title = '起動時・接続時の言語（明示の写し・自動保存の扱い・ホスト auto での維持）';

const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).find(code => code.includes('agent-host-lang'));

/** インライン script を、偽の document・localStorage・navigator で走らせ、<html lang> を返す */
function startLang({ saved, source, plus = false, remote = false, embedded = false, language = 'en-US', search = '', storage = true }) {
  const root = { lang: 'ja', dataset: {}, classList: { add() {} } };
  const document = {
    documentElement: root,
    querySelector: selector => (plus && selector === 'meta[name="pleiad-plus-startup"]' ? {} : null),
  };
  const localStorage = {
    getItem(key) {
      if (!storage) throw new Error('storage is blocked');
      if (key === STORE_KEY) return saved ?? null;
      if (key === STORE_SOURCE_KEY) return source ?? null;
      return null;
    },
  };
  const win = {};
  win.parent = embedded ? {} : win;
  if (remote) win.plyRemote = { shell: typeof remote === 'string' ? remote : 'desktop' };
  const query = embedded && !search.includes('__pleiad_remote') ? (search ? `${search}&__pleiad_remote=1` : '?__pleiad_remote=1') : search;
  vm.runInNewContext(script, { document, localStorage, navigator: { language }, location: { search: query }, window: win, URLSearchParams, String });
  return root.lang;
}

/** createClientFramePresentation.applyLocale の振る舞いを偽の保存領域・画面言語で試す */
function runApply({ info, uiLang = 'ja', remote = true, preferred = 'ja', initial = {}, storageOk = true }) {
  const store = new Map(Object.entries(initial));
  const state = {};
  let reloaded = 0;
  const presentation = createClientFramePresentation({
    runtime: {}, updatePanelEnvironment() {}, state,
    resolveLocale: value => resolveClientLocale(value, { remote, preferred: () => preferred }),
    remember(lng, source) {
      if (!storageOk) return false;
      store.set(STORE_KEY, lng);
      store.set(STORE_SOURCE_KEY, source);
      return true;
    },
    forget() {
      if (!storageOk) return false;
      store.delete(STORE_KEY);
      store.delete(STORE_SOURCE_KEY);
      return true;
    },
    getLang: () => uiLang,
    reload() { reloaded += 1; },
  });
  const result = presentation.applyLocale(info);
  return { result, reloaded, stateLocale: state.locale, storedLang: store.get(STORE_KEY) ?? null, storedSource: store.get(STORE_SOURCE_KEY) ?? null };
}

export default async function (t) {
  assert.ok(script, 'index.html にインライン script が無い');

  // ---- index.html のインライン script
  t.ok('Plus のブラウザー版: 明示的に選ばれた写し（source=explicit）があれば、ブラウザーの言語に関わらずそれ',
    startLang({ saved: 'ja', source: 'explicit', plus: true, language: 'en-US' }) === 'ja'
    && startLang({ saved: 'en', source: 'explicit', plus: true, language: 'ja-JP' }) === 'en');
  t.ok('Plus のブラウザー版: 前に自動で書かれた en（source=auto または source 無しの旧版）は使わず、日本語ブラウザーでは日本語に戻る',
    startLang({ saved: 'en', source: 'auto', plus: true, language: 'ja-JP' }) === 'ja'
    && startLang({ saved: 'en', plus: true, language: 'ja-JP' }) === 'ja'
    && startLang({ saved: 'ja', plus: true, language: 'en-US' }) === 'en');
  t.ok('Plus のブラウザー版: 写しが無く、英語のブラウザーなら英語（ログアウトなどが日本語にならない）',
    startLang({ plus: true, language: 'en-US' }) === 'en' && startLang({ plus: true, language: 'fr-FR' }) === 'en');
  t.ok('Plus のブラウザー版: 写しが無く、日本語のブラウザーなら日本語（ja・ja-JP）',
    startLang({ plus: true, language: 'ja' }) === 'ja' && startLang({ plus: true, language: 'ja-JP' }) === 'ja');
  t.ok('Plus のブラウザー版: ?lang=ja|en はブラウザーの言語より先。ほかの値は無視する',
    startLang({ plus: true, language: 'en-US', search: '?workspace=w&lang=ja' }) === 'ja'
    && startLang({ plus: true, language: 'ja-JP', search: '?lang=en' }) === 'en'
    && startLang({ plus: true, language: 'en-US', search: '?lang=fr' }) === 'en');
  t.ok('Plus のブラウザー版: 写しが壊れている・保存が禁止されているときも、ブラウザーの言語で決める',
    startLang({ saved: 'zz', source: 'explicit', plus: true, language: 'en-US' }) === 'en'
    && startLang({ plus: true, language: 'en-US', storage: false }) === 'en');
  t.ok('リモートの窓（デスクトップ・モバイル・PC の窓 iframe）も同じ: 明示の写しが無ければ見る側の言語、明示の写しがあればそれ',
    startLang({ remote: 'desktop', language: 'ja-JP', saved: 'en' }) === 'ja'
    && startLang({ remote: 'desktop', language: 'en-US' }) === 'en'
    && startLang({ remote: 'desktop', language: 'ja-JP', saved: 'en', source: 'explicit' }) === 'en'
    && startLang({ remote: 'mobile', language: 'ja-JP', saved: 'en', source: 'auto' }) === 'ja'
    && startLang({ embedded: true, language: 'ja-JP', saved: 'en' }) === 'ja'
    && startLang({ embedded: true, language: 'en-US', saved: 'ja', source: 'explicit' }) === 'ja');
  t.ok('ローカル画面（デスクトップ本体・ホスト直接）は、写しがあれば source に関わらず使い、無ければ日本語で始まる',
    startLang({ language: 'en-US' }) === 'ja'
    && startLang({ language: 'en-US', search: '?lang=en' }) === 'ja'
    && startLang({ language: 'ja-JP', saved: 'en' }) === 'en'
    && startLang({ language: 'ja-JP', saved: 'en', source: 'auto' }) === 'en');

  // ---- applyLocale（ready / prefs イベントを受けたとき）
  {
    const r = runApply({
      info: { setting: 'auto', lang: 'en', explicit: false },
      uiLang: 'ja', remote: true, preferred: 'ja',
      initial: { [STORE_KEY]: 'en' },
    });
    t.ok('ホストが auto（explicit=false）で en を返しても、日本語ブラウザーでは日本語のまま（リロードせず古い en を消す）',
      r.result === false && r.reloaded === 0 && r.stateLocale.setting === 'auto' && r.stateLocale.lang === 'ja'
      && r.storedLang === null && r.storedSource === null, JSON.stringify(r));
  }
  {
    const r = runApply({
      info: { setting: 'en', lang: 'en', explicit: true },
      uiLang: 'ja', remote: true, preferred: 'ja',
    });
    t.ok('ホストで英語を明示的に選んでいれば（explicit=true）、explicit で保存して英語へ読み直す',
      r.result === true && r.reloaded === 1 && r.stateLocale.setting === 'en' && r.stateLocale.lang === 'en'
      && r.storedLang === 'en' && r.storedSource === 'explicit', JSON.stringify(r));
  }
  {
    const r = runApply({
      info: { setting: 'en', lang: 'en', explicit: true },
      uiLang: 'en', remote: true, preferred: 'ja',
      initial: { [STORE_KEY]: 'en', [STORE_SOURCE_KEY]: 'explicit' },
    });
    t.ok('利用者が英語を選んでいて既に英語で表示中なら、日本語へ戻さずそのまま維持する',
      r.result === false && r.reloaded === 0 && r.storedLang === 'en' && r.storedSource === 'explicit', JSON.stringify(r));
  }
  {
    const r = runApply({
      info: { setting: 'auto', lang: 'en', explicit: false },
      uiLang: 'en', remote: true, preferred: 'ja',
      initial: { [STORE_KEY]: 'en', [STORE_SOURCE_KEY]: 'explicit' },
    });
    t.ok('英語を選んで開いていた画面でホストが auto に戻ったら、写しを消して日本語ブラウザーの日本語へ戻る',
      r.result === true && r.reloaded === 1 && r.stateLocale.setting === 'auto' && r.stateLocale.lang === 'ja'
      && r.storedLang === null && r.storedSource === null, JSON.stringify(r));
  }
  {
    const r = runApply({
      info: { setting: 'auto', lang: 'en' },
      uiLang: 'ja', remote: true, preferred: 'ja',
    });
    t.ok('古いホスト（explicit を送らない版）につないだときは、今までどおりホストの言語に合わせる（読み直し後に戻らないよう保存する）',
      r.result === true && r.reloaded === 1 && r.stateLocale.lang === 'en'
      && r.storedLang === 'en' && r.storedSource === 'explicit', JSON.stringify(r));
  }
  {
    const r = runApply({
      info: { setting: 'auto', lang: 'en', explicit: false },
      uiLang: 'ja', remote: false, preferred: 'ja',
    });
    t.ok('ローカル画面（デスクトップ本体）は、ホストが auto でもホスト OS の解決言語に合わせて auto で保存する',
      r.result === true && r.reloaded === 1 && r.stateLocale.lang === 'en'
      && r.storedLang === 'en' && r.storedSource === 'auto', JSON.stringify(r));
  }
  {
    const r = runApply({
      info: { setting: 'auto', lang: 'en', explicit: false },
      uiLang: 'en', remote: true, preferred: 'ja', storageOk: false,
    });
    t.ok('保存領域を触れないときは読み直さない（繰り返しを防ぐ）',
      r.result === false && r.reloaded === 0, JSON.stringify(r));
  }
}
