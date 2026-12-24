import fs from 'node:fs/promises';
import path from 'node:path';
import { FILE_LIMIT, TEXT_LIMIT } from '../../core/file-preview.mjs';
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

    const log = path.join(f.cwd, 'events.log');
    await fs.writeFile(log, 'start\n' + 'x\n'.repeat(TEXT_LIMIT / 2) + 'end\n');
    const preview = await browser.newPage({ extraHTTPHeaders:{ 'x-test-via':'main' } });
    preview.setDefaultTimeout(8000);
    try { await checkPartialLines(t, preview, f); } finally { await preview.close(); }

    await page.goto(f.url('file', { path:'events.log:999999' }));
    await page.getByText(/999999.*表示範囲外/).waitFor();
    t.ok('範囲外の行をほかの行に置き換えず、部分表示のコピーと共有を出さない',
      await page.locator('.source-line.selected, .pv-copy, .pv-share').count() === 0);
    const draw = async key => {
      await page.keyboard.press(key);
      await page.mouse.move(400, 180);
      await page.mouse.down();
      await page.mouse.move(620, 240, { steps:10 });
      await page.mouse.up();
    };
    await draw('p');
    const stroke = page.locator('.pv-ink .it path.over');
    const shape = await stroke.getAttribute('d');
    await page.getByText('末尾を表示', { exact:true }).click();
    await page.getByText('end', { exact:true }).waitFor();
    await fs.appendFile(log, 'updated\n');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('pleiad:page-command', { detail:{ type:'changed' } })));
    await page.getByText('updated', { exact:true }).waitFor();
    t.ok('追記後も末尾を表示し、仮の行番号を付けない', await page.locator('.line-number, .source-line[id]').count() === 0);
    await draw('p');
    await draw('r');
    t.ok('末尾では先頭の書き込みを見せず、ペンと四角の操作を受けない',
      await page.locator('.pv-ink, .pv-color').count() === 0 && await page.locator('.pv-stage').getAttribute('data-tool') === 'select');
    await page.getByText('先頭を表示', { exact:true }).click();
    await page.locator('#line-1').waitFor();
    t.ok('先頭に戻ると元の線だけが残る', await stroke.getAttribute('d') === shape && await page.locator('.pv-ink .it').count() === 1);

    await fs.appendFile(log, '\0');
    await page.getByText('末尾を表示', { exact:true }).click();
    await page.locator('.pv-none').waitFor();
    await page.getByText('先頭を表示', { exact:true }).click();
    await page.locator('#line-1').waitFor();
    t.ok('末尾だけに NUL があるときも先頭に戻れる', await page.locator('#line-1 code').textContent() === 'start');

    // Shift_JIS の「あ,1」を繰り返す。
    const csv = 'legacy.csv';
    await fs.writeFile(path.join(f.cwd, csv), Buffer.alloc(FILE_LIMIT + 5, Buffer.from([0x82, 0xa0, 44, 49, 10])));
    const response = page.waitForResponse(res => res.url().includes('/api/preview?'));
    await page.goto(f.url('file', { path:csv }));
    const { reasonCode } = await (await response).json();
    const save = page.locator('.pv-none .download');
    await save.waitFor();
    t.ok('大きな Shift_JIS の CSV はサイズ超過とせず、切り替えを出さずに原本を保存できる',
      reasonCode === 'unsupported' && await page.locator('.pv-note').count() === 0
      && (await save.getAttribute('href')).includes('/api/file?'));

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

async function checkPartialLines(t, page, f) {
  await page.addInitScript(() => {
    // プレビューの窓を開いた会話から、コメントを付ける先を知らせる。
    window.pleiadPreviewView = true;
    const channel = new BroadcastChannel('pleiad.preview');
    channel.onmessage = ({ data }) => {
      if (data.type === 'session-wanted') channel.postMessage({ type:'session', sessionId:'alpha' });
    };
  });
  await page.goto(f.url('file', { path:'events.log:999999' }));
  // コメントの付け先が届くまで、道具は無効のまま。
  await page.locator('.pv-clist-btn:enabled').waitFor();
  await page.keyboard.press('c');
  const first = await page.locator('#line-1').boundingBox();
  await page.mouse.click(first.x + first.width / 2, first.y + first.height / 2);
  await page.locator('.pv-cnote').waitFor();
  await page.locator('.pv-clist-btn').click();
  t.ok('範囲外の指定で開いた先頭行へのコメントは1行目を指す',
    await page.locator('.pv-cl-go .pv-wh').innerText() === '1 行');

  await page.goto(f.url('file', { path:'events.log:1' }));
  await page.getByText('末尾を表示', { exact:true }).click();
  const last = page.getByText('end', { exact:true });
  await last.waitFor();
  // 「行へ」の遅延（SETTLE_TIME）を過ぎても末尾から動かない。
  await page.waitForTimeout(500);
  const bottom = await last.boundingBox();
  t.ok('1行目を指定して開いても末尾への切り替え後は最終行が見える',
    bottom.y >= 0 && bottom.y + bottom.height <= page.viewportSize().height);
}
