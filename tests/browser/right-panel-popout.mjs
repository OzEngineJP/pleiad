// 右パネルを別ウィンドウへ切り出す・戻す（docs/specs/web.md「右パネルの別ウィンドウ」）を、本物の画面（身代わりのバックエンドのサーバー）で確かめる。
// tests/unit/right-panel-popout.mjs から B1_BROWSER_TEST=1 のときだけ呼ぶ。利用者のデータ置き場・本物の Chrome は使わない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';

// ブラウザーのパネルでは、ボタンはタブの列の右端（✖ の左）に出る（web/tab-strip.mjs）
const POPOUT = '#filePreview .bu-window[data-file-control="popout"]';
const DOCK = '#filePreview .bu-window[data-file-control="dock"]';
const CLOSE = '#filePreview .bu-panel-close';

/** 会話を 1 つ作る（tests/browser/right-panel-tabs.mjs と同じ手順） */
async function prepare(page, base, ws) {
  await page.addInitScript(() => {
    for (const key of ['showModal', 'show']) { const original = HTMLDialogElement.prototype[key]; HTMLDialogElement.prototype[key] = function(...args) { if (this.id === 'onboardingDialog') return undefined; return original.apply(this, args); }; }
  });
  await page.goto(base);
  await page.locator('#prompt').waitFor({ timeout: 30000 });
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('#cwdChip').click();
  await page.locator('#cwdPop .cpath').fill(ws);
  await page.locator('#cwdPop .cpath').press('Enter');
  await page.locator('#prompt').fill('echo:右パネルの別ウィンドウ');
  await page.locator('#send').click();
  await page.locator('.mw .m[data-uuid]').first().waitFor({ state: 'attached', timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('#send').disabled);
}

/** パネルが開いて動きが止まったか（メインの画面） */
const panelOpen = page => page.waitForFunction(() => document.body.classList.contains('file-preview-open')
  && !document.querySelector('#filePreview')?.classList.contains('fp-leaving') && !document.body.classList.contains('file-preview-leaving'), null, { timeout: 10000 });
const panelClosed = page => page.waitForFunction(() => !document.body.classList.contains('file-preview-open')
  && !document.body.classList.contains('file-preview-leaving'), null, { timeout: 10000 });

const shown = (page, selector) => page.evaluate(sel => {
  const node = document.querySelector(sel);
  if (!node || node.hidden) return false;
  const style = getComputedStyle(node), box = node.getBoundingClientRect();
  return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0;
}, selector);
const left = (page, selector) => page.evaluate(sel => document.querySelector(sel)?.getBoundingClientRect().left ?? null, selector);

export default async function rightPanelPopout({ browser, check }) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-panel-popout-'));
  const dataDir = path.join(scratch, 'data'), ws = path.join(scratch, 'popout-ws');
  await fs.mkdir(ws, { recursive: true });
  await fs.writeFile(path.join(ws, 'notes.md'), '# notes\n');
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir });
  const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  const errors = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: 'ja-JP' });
    ctx.on('page', page => page.on('pageerror', e => errors.push(`${page.url().includes('panelWindow') ? 'panel' : 'main'}: ${e.message}`)));
    const page = await ctx.newPage();
    await prepare(page, base, ws);

    // ---- ボタンの位置
    await page.locator('#browserEntry').click();
    await panelOpen(page);
    await page.locator(CLOSE).waitFor({ state: 'visible', timeout: 10000 });
    const popoutLeft = await left(page, POPOUT), closeLeft = await left(page, CLOSE);
    check('the popout button sits just left of the close button in the tab row', await shown(page, POPOUT) && await shown(page, CLOSE) && popoutLeft < closeLeft,
      JSON.stringify({ popoutLeft, closeLeft }));
    check('the main window shows no dock button', !(await shown(page, DOCK)));

    // ---- 切り出す
    const [popup] = await Promise.all([ctx.waitForEvent('page'), page.locator(POPOUT).click()]);
    await popup.waitForLoadState();
    await popup.locator(DOCK).waitFor({ state: 'visible', timeout: 15000 });
    await panelClosed(page);
    check('popping out closes the main panel', true);
    const inside = await popup.evaluate(() => {
      const visible = n => !!n && getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().width > 0;
      const panel = document.querySelector('#filePreview').getBoundingClientRect();
      return { prompt: visible(document.querySelector('#prompt')), sidebar: visible(document.querySelector('#sidebar')),
        popout: visible(document.querySelector('#filePreview .bu-window[data-file-control="popout"]')),
        close: visible(document.querySelector('#filePreview .bu-panel-close')),
        fill: Math.round(panel.width) >= innerWidth - 2 && Math.round(panel.height) >= innerHeight - 2, tabs: document.querySelectorAll('#filePreview .bu-tab').length };
    });
    check('the separate window shows only the right panel, full size', !inside.prompt && !inside.sidebar && inside.fill, JSON.stringify(inside));
    check('the separate window shows "return to the original window" in place of close', !inside.popout && !inside.close, JSON.stringify(inside));
    check('the separate window opens the browser tabs it was handed', inside.tabs >= 1, JSON.stringify(inside));

    await page.locator('#browserEntry').click();
    await page.waitForTimeout(300);
    check('the head icon does not reopen the panel in the main window while popped out', !(await page.evaluate(() => document.body.classList.contains('file-preview-open'))));

    // ---- メインを読み直してもつながる
    await page.reload();
    await page.locator('#prompt').waitFor({ timeout: 30000 });
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
    await page.waitForFunction(() => document.querySelector('.mw .m[data-uuid]'), null, { timeout: 20000 });

    // ---- 元のウィンドウに戻す
    const closed = popup.waitForEvent('close');
    await popup.locator(DOCK).click();
    await closed;
    await panelOpen(page);
    await page.locator(CLOSE).waitFor({ state: 'visible', timeout: 10000 });
    check('docking closes the separate window and reopens the panel in the main window (also after the main window reloaded)', true);
    check('the docked panel shows the popout button again', await shown(page, POPOUT));

    // ---- OS の ✕ で閉じる
    const [second] = await Promise.all([ctx.waitForEvent('page'), page.locator(POPOUT).click()]);
    await second.locator(DOCK).waitFor({ state: 'visible', timeout: 15000 });
    await panelClosed(page);
    await second.close({ runBeforeUnload: true });
    await panelOpen(page);
    check('closing the separate window from the OS reopens the panel in the main window', true);

    // ---- 狭い画面には出さない
    await page.setViewportSize({ width: 700, height: 800 });
    await page.waitForTimeout(300);
    check('a narrow window shows no popout button', !(await shown(page, POPOUT)));
    await ctx.close();

    check('no page errors', errors.length === 0, errors.join('\n'));
  } finally {
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
