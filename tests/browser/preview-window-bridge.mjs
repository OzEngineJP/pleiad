// Electron の橋（window.previewWindow）を偽物で差し込み、窓の画面（React）が main の言うとおりに描き、押したことを main へ返すかを確かめる。
// Electron 本体は動かさない（橋の契約だけを見る）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';

export default async function previewWindowBridge({ browser, check }) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-pw-bridge-'));
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir: path.join(scratch, 'data') });
  const origin = `http://127.0.0.1:${server.port}`;
  const errors = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 600 }, locale: 'ja-JP' });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      const calls = [], handlers = {};
      const rec = name => (...args) => { calls.push([name, ...args]); };
      const on = name => fn => { handlers[name] = fn; };
      globalThis.__calls = calls; globalThis.__handlers = handlers;
      globalThis.previewWindow = {
        titleBar: rec('titleBar'), rendered: rec('rendered'), strip: rec('strip'), pane: rec('pane'), active: rec('active'),
        tabClosed: rec('tabClosed'), toPanel: rec('toPanel'), tabInfo: rec('tabInfo'), page: rec('page'), drag: rec('drag'),
        pin: rec('pin'), close: rec('close'), captured: rec('captured'), ready: rec('ready'),
        onAddTab: on('addTab'), onRemoveTab: on('removeTab'), onActivate: on('activate'), onReorder: on('reorder'),
        onPage: on('page'), onPinned: on('pinned'), onHot: on('hot'), onCapture: on('capture'),
      };
    });
    await page.goto(`${origin}/preview-window.html?token=${server.token}`);
    await page.waitForFunction(() => globalThis.__calls?.some(c => c[0] === 'ready'), null, { timeout: 8000 });
    check('the window tells main it is ready and starts empty', await page.locator('.pw-tab').count() === 0);
    const add = (id, p) => page.evaluate(([i, u]) => globalThis.__handlers.addTab({ tab: { id: i, kind: 'frame', url: u, title: i }, state: null, index: null, activate: true }), [id, `${origin}${p}`]);
    await add('a', '/preview-window.html'); await add('b', '/preview-window.html'); await add('c', '/preview-window.html');
    await page.waitForFunction(() => document.querySelectorAll('.pw-tab').length === 3);
    check('tabs sent by main are drawn with one iframe each', await page.locator('.pw-pane iframe').count() === 3);
    check('the last added tab is the current one', await page.locator('.pw-tab[aria-selected="true"]').count() === 1);
    await page.locator('.pw-tab').first().click();
    check('clicking a tab tells main which one is active', await page.evaluate(() => globalThis.__calls.some(c => c[0] === 'active' && c[1] === 'a')));
    await page.evaluate(() => globalThis.__handlers.reorder({ id: 'a', index: 3 }));
    check('main can reorder tabs', (await page.locator('.pw-tab').evaluateAll(els => els.map(e => e.dataset.id))).join() === 'b,c,a');
    await page.evaluate(() => globalThis.__handlers.activate('c'));
    check('main can switch the current tab without echo', await page.evaluate(() => document.querySelector('.pw-tab[aria-selected="true"]')?.dataset.id) === 'c');
    await page.locator('.pw-tools .pw-btn').first().click();
    check('the pin button reports to main', await page.evaluate(() => globalThis.__calls.some(c => c[0] === 'pin' && c[1] === true)));
    await page.evaluate(() => globalThis.__handlers.pinned(false));
    const got = await page.evaluate(() => new Promise(res => { globalThis.__handlers.capture({ reqId: 'r1', ids: ['a', 'c'] }); setTimeout(() => res(globalThis.__calls.find(c => c[0] === 'captured')), 300); }));
    check('capture answers with the asked tab ids', Boolean(got) && got[1].reqId === 'r1');
    await page.evaluate(() => globalThis.__handlers.removeTab('b'));
    check('main can remove a tab', await page.locator('.pw-tab').count() === 2);
    await page.locator('.pw-tab[data-id="c"] .pw-x').click();
    check('closing a tab reports to main and removes it', await page.evaluate(() => globalThis.__calls.some(c => c[0] === 'tabClosed' && c[1] === 'c')) && await page.locator('.pw-tab').count() === 1);
    check('no page errors', errors.length === 0, errors.join('\n'));
    await ctx.close();
  } finally {
    await server.stop?.();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
