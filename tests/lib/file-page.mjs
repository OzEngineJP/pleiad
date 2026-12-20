import { randomBytes } from 'node:crypto';
import { createHtmlKeys } from '../../core/html-keys.mjs';
import { createIsolatedRoutes } from '../../core/isolated-routes.mjs';
import { startIsolatedServer } from '../../core/isolated-server.mjs';
import { TAB_PARAM } from '../../web/remote/browser-wire.mjs';

export async function checkFilePage(t, browser, createFixture) {
  const build = '0123456789ab';
  const assets = '/_pleiad/assets/' + build + '/';
  const secret = randomBytes(32);
  const htmlKeys = createHtmlKeys({ secret });
  const routes = createIsolatedRoutes({
    htmlKeys, secret, fileAccessFor:() => ({ dataDir:f.dataDir, uploadDir:f.uploadDir }),
  });
  const listener = await startIsolatedServer({ routes });
  const f = await createFixture(build, { port:listener.port, htmlKeys, secret });
  const page = await browser.newPage({ extraHTTPHeaders:{ 'x-test-via':'main' } });
  page.setDefaultTimeout(8000);
  try {
    const markdown = f.url('file', { path:'README.md' });
    await page.goto(markdown);
    await page.locator('#content[aria-busy="false"] article h1').waitFor();
    const scripts = await page.evaluate(() => performance.getEntriesByType('resource')
      .map(entry => new URL(entry.name).pathname).filter(path => path.endsWith('.mjs')));
    t.ok('配布版の初回は専用の入口から Markdown を表示し、JavaScript は一桁に収まる',
      scripts.includes(assets + 'generated/assets/file-page.mjs') && scripts.includes(assets + 'i18n.mjs')
      && scripts.length < 10 && scripts.every(path => path.includes('/' + build + '/')), scripts.join(', '));

    await page.goto(f.url('file', { path:'index.html' }));
    await page.frameLocator('iframe.html-preview').getByRole('heading', { name:'isolated HTML' }).waitFor();
    t.ok('HTML は隔離した配信元から枠の中に表示する', await page.evaluate(() => !globalThis.untrusted));

    // Plus の版を固定した画面と同じ深さで配る。HTML の入口だけを付け替え、相対 import はブラウザーに任せる。
    const release = '/_app/releases/' + 'a'.repeat(64) + '/';
    const loaded = new Set();
    await page.route(f.origin + release + '**', async route => {
      const url = route.request().url();
      const response = await route.fetch({ url:url.replace(release, assets) });
      if (response.ok()) loaded.add(new URL(url).pathname.slice(release.length));
      await route.fulfill({ response });
    });
    await page.route(f.origin + '/_pleiad/s/alpha/file*', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body:(await response.text()).replaceAll(assets, release) });
    });
    await page.route(f.origin + '/outer', route => route.fulfill({
      contentType:'text/html', body:`<iframe src="${markdown}&${TAB_PARAM}=test"></iframe>`,
    }));
    await page.goto(f.origin + '/outer');
    await page.frameLocator('iframe').locator('article h1').waitFor();
    t.ok('Plus の版の中からページ・翻訳・辞書を読み、枠に Markdown が出る',
      ['pages/app.mjs', 'generated/assets/file-page.mjs', 'generated/assets/file-page.css',
        'i18n.mjs', 'locales/ja/pages.json'].every(file => loaded.has(file)));
  } finally {
    await page.close();
    await f.close();
    await listener.close();
    routes.close();
    htmlKeys.close();
  }
}
