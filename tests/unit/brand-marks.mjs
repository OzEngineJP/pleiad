// mark 型ロゴの文書内シンボル化（web/brand-marks.mjs・web/side.mjs の backendLogo）。
// 一覧の行を作り直すたびに ./brand/x.svg を取り直してロゴがちかちかするのを防ぐ仕組みで、
// ここでは「<use> が文書内参照になる」「ロゴのファイルは 1 度だけ読む」「シンボルが文書へ登録される」を見る。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { N } from '../lib/dom-stub.mjs';
import { setAgentBrands } from '../../web/agent-brands.mjs';
import { brandLogoUrl, ensureBrandMark, preloadBrandMarks } from '../../web/brand-marks.mjs';
import { brandMark } from '../../web/context-tabs.mjs';
import { backendLogo } from '../../web/side.mjs';

export const name = 'brand-marks';
export const title = 'mark 型ロゴ: 文書内シンボルへの参照・1 回だけの取得・シンボルの登録';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path id="mark" d="M0 0h1v1H0z"/></svg>';

// brand-marks.mjs が使うブラウザの口（fetch・DOMParser・document.body）を埋める。
// DOMParser の身代わりは「viewBox と #mark の要素を返せる形」だけを持つ
function installBrowserBits(fetches) {
  const markNode = () => { const n = new N('path'); n.setAttribute('d', 'M0 0h1v1H0z'); return n; };
  globalThis.DOMParser = class {
    parseFromString(text) {
      assert.match(text, /id="mark"/);
      return { documentElement: { getAttribute: (k) => (k === 'viewBox' ? '0 0 24 24' : null) }, getElementById: () => markNode() };
    }
  };
  globalThis.fetch = async (url) => { fetches.push(url); return { ok: true, text: async () => SVG }; };
  document.body = new N('body');
}

export default async function (t) {
  const fetches = [];
  const orig = { fetch: globalThis.fetch, parser: globalThis.DOMParser, body: globalThis.document.body };
  installBrowserBits(fetches);
  try {
    const list = [
      { id: 'antigravity', label: 'Antigravity', brand: { logo: 'antigravity.svg', mark: true } },
      { id: 'claude', label: 'Claude', brand: { logo: 'claude.svg', mark: false } },
      { id: 'fake', label: 'Fake', brand: null },
    ];
    setAgentBrands([]);
    assert.equal(setAgentBrands(list), true);
    assert.equal(setAgentBrands(structuredClone(list)), false);
    assert.equal(setAgentBrands([...list].reverse()), false, '順番だけなら表示の対応は変わらない');
    assert.equal(setAgentBrands(list.map(b => ({ ...b, available: false }))), false, '表示に使わない値は比較しない');
    for (const patch of [
      { label: 'Changed' }, { shortLabel: 'Short' }, { contextAt: 'conversation' },
      { brand: { logo: 'different.svg', mark: true } }, { brand: { logo: 'antigravity.svg', mark: false } }, { brand: null },
    ]) {
      assert.equal(setAgentBrands(list.map((b, i) => i ? b : { ...b, ...patch })), true, JSON.stringify(patch));
      assert.equal(setAgentBrands(list), true);
    }
    assert.equal(setAgentBrands(list.slice(1)), true, 'エージェントが減った');
    assert.equal(setAgentBrands(list), true, 'エージェントが増えた');
    assert.equal(setAgentBrands([...list, null, {}]), false, 'id の無い行は対応に入れない');
    t.ok('表示の対応が変わった到着だけを区別する', true);
    preloadBrandMarks([{ id: 'antigravity', brand: { logo: 'antigravity.svg', mark: true } }, { id: 'claude', brand: { logo: 'claude.svg', mark: false } }]);

    // mark 型は文書内参照。外部参照（ファイル名つき）は出さない
    const logo = backendLogo('antigravity', 'Antigravity');
    const use = logo.querySelector('use');
    assert.ok(use, 'mark 型は <use> を持つ');
    assert.equal(use.getAttribute('href'), '#brand-mark-antigravity');
    t.ok('mark 型の <use> は文書内シンボルを指す', true);

    // 作り直しても同じ取得を使い回す（取り直さない）
    backendLogo('antigravity', 'Antigravity');
    backendLogo('antigravity', 'Antigravity');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(fetches.filter((u) => u.endsWith('antigravity.svg')).length, 1);
    t.ok('同じロゴは 1 度だけ読む（preload 分を含めて）', true);

    // 読み終わると文書に <symbol> として登録される（id は <use> の参照先と一致）
    await new Promise((r) => setTimeout(r, 0));
    const symbol = document.body.querySelector('#brand-mark-antigravity');
    assert.ok(symbol, 'シンボルが文書に登録される');
    assert.equal(symbol.tagName, 'SYMBOL');
    assert.equal(symbol.getAttribute('viewBox'), '0 0 24 24');
    // CSP style-src 'self' 下で止められないよう、隠し <svg> は inline style 属性を使わずクラスと 0×0 属性で隠す
    const holder = symbol.parent;
    assert.equal(holder?.tagName, 'SVG');
    assert.equal(holder.hasAttribute('style'), false, '隠し <svg> は inline style 属性を持たない');
    assert.equal(holder.getAttribute('class'), 'brand-mark-symbols');
    assert.equal(holder.getAttribute('width'), '0');
    assert.equal(holder.getAttribute('height'), '0');
    t.ok('シンボルは文書へ live に足され、隠し <svg> は CSP style-src self に掛からない', true);

    // mark:false（画像）は今までどおり <img>。ロゴ無しは ◇
    const img = backendLogo('claude', 'Claude').querySelector('img');
    assert.ok(img, '画像のロゴは <img> のまま');
    assert.equal(img.src, brandLogoUrl('claude.svg'));
    const tabImg = brandMark('claude');
    assert.equal(tabImg.src, brandLogoUrl('claude.svg'));
    assert.equal(fetches.find((u) => u.endsWith('antigravity.svg')), brandLogoUrl('antigravity.svg'));
    assert.equal(backendLogo('fake', 'Fake').textContent, '◇');
    assert.equal(fetches.length, 1, '画像・無しはロゴの取得を増やさない');
    t.ok('画像型とロゴ無しは変わらない（URL はモジュール基準の brandLogoUrl）', true);

    // 読み込みに失敗したロゴは、次の呼び出しで取り直せる（1 回の失敗で空白のままにしない）
    globalThis.fetch = async () => { throw new Error('offline'); };
    assert.equal(ensureBrandMark('devin.svg'), 'brand-mark-devin');
    await new Promise((r) => setTimeout(r, 0));
    let retried = 0;
    globalThis.fetch = async () => { retried++; return { ok: true, text: async () => SVG }; };
    ensureBrandMark('devin.svg');
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(retried, 1);
    t.ok('失敗したロゴは次に取り直す', true);

    // 文書（/）と部品（/_app/releases/x/）の場所が違う形:
    // 束から外した brand-marks.mjs を /_app/releases/x/ に、束に入る side.mjs・context-tabs.mjs を /_app/releases/x/generated/assets/ に置いても、
    // 3 か所すべてのロゴ URL が /brand/... ではなく /_app/releases/x/brand/... になる
    const docRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-brand-release-')));
    try {
      const releaseDir = path.join(docRoot, '_app', 'releases', 'x');
      const bundleDir = path.join(releaseDir, 'generated', 'assets');
      await fs.mkdir(bundleDir, { recursive: true });
      const webDir = fileURLToPath(new URL('../../web/', import.meta.url));
      for (const file of ['brand-marks.mjs', 'agent-brands.mjs', 'dom.mjs']) {
        await fs.copyFile(path.join(webDir, file), path.join(releaseDir, file));
      }
      await fs.writeFile(path.join(releaseDir, 'i18n.mjs'), 'export const t = (k) => k; export const fmt = { relative: () => "", elapsed: () => "", time: () => "", dateTime: () => "", number: n => String(n), list: () => "" }; export const lang = "ja"; export const isMac = false;\n');
      await build({
        stdin: {
          contents: `
            export { backendLogo } from './side.mjs';
            export { brandMark } from './context-tabs.mjs';
          `,
          resolveDir: webDir,
          loader: 'js',
        },
        bundle: true,
        format: 'esm',
        platform: 'browser',
        outfile: path.join(bundleDir, 'bundled.mjs'),
        plugins: [{
          name: 'release-externals',
          setup(b) {
            b.onResolve({ filter: /(?:brand-marks|agent-brands)\.mjs$/ }, (args) => ({
              path: `../../${path.basename(args.path)}`,
              external: true,
            }));
            b.onResolve({ filter: /i18n\.mjs$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
              contents: 'export const t = (k) => k; export const fmt = { relative: () => "", elapsed: () => "", time: () => "", dateTime: () => "", number: n => String(n), list: () => "" }; export const lang = "ja"; export const isMac = false;',
            }));
          },
        }],
      });
      const releaseMarks = await import(pathToFileURL(path.join(releaseDir, 'brand-marks.mjs')).href);
      const releaseAgents = await import(pathToFileURL(path.join(releaseDir, 'agent-brands.mjs')).href);
      const bundled = await import(pathToFileURL(path.join(bundleDir, 'bundled.mjs')).href);
      const releaseFetches = [];
      globalThis.fetch = async (url) => { releaseFetches.push(url); return { ok: true, text: async () => SVG }; };
      releaseMarks.ensureBrandMark('pleiad-icon.svg');
      await new Promise((r) => setTimeout(r, 0));
      releaseAgents.setAgentBrands([
        { id: 'claude', label: 'Claude', brand: { logo: 'claude.svg', mark: false } },
        { id: 'pleiad', label: 'Pleiad Agent', brand: { logo: 'pleiad-icon.svg', mark: true } },
      ]);
      const sideSrc = bundled.backendLogo('claude', 'Claude').querySelector('img')?.src ?? '';
      const tabSrc = bundled.brandMark('claude')?.src ?? '';
      const releasePath = (u) => {
        const rootUrl = pathToFileURL(docRoot).href.replace(/\/?$/, '/');
        return u.startsWith(rootUrl) ? '/' + u.slice(rootUrl.length) : u;
      };
      assert.equal(releasePath(releaseFetches[0]), '/_app/releases/x/brand/pleiad-icon.svg');
      assert.equal(releasePath(sideSrc), '/_app/releases/x/brand/claude.svg');
      assert.equal(releasePath(tabSrc), '/_app/releases/x/brand/claude.svg');
      assert.equal(bundled.backendLogo('pleiad', 'Pleiad Agent').querySelector('use')?.getAttribute('href'), '#brand-mark-pleiad-icon');
      t.ok('文書 / と部品 /_app/releases/x/ が分かれていても、束に入る・入らない両方から /_app/releases/x/brand/... を引く', true);
    } finally {
      await fs.rm(docRoot, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    globalThis.fetch = orig.fetch;
    globalThis.DOMParser = orig.parser;
    if (orig.body === undefined) delete document.body; else document.body = orig.body;
    setAgentBrands([]);
  }
}
