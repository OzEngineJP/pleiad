// 共通のプレビューの HTML を 1 枚の紙として描く（web/ui/preview/html-paper.ts）を、本物のブラウザーと隔離の origin で確かめる。
//   - 可視化（束・embed=preview）の枠は中身の高さまで伸び、中でスクロールしない（スクロールはプレビューの面が持つ）
//   - 書いた四角は、面を動かしても（四角の道具のホイール・選択の道具で枠の上のホイール）中身と一緒に動く
//   - 選択の道具で枠の上の Ctrl+ホイールは、紙ごと拡大する
//   - 書き込みのある紙は、面が狭くなっても書いたときの幅で組み、縮めて全体を表示する
//   - 窓に合わせて伸びる作り（100vh）は、伸ばし続けず面の大きさの紙に落とす
//   - HTML の紙は面の幅いっぱい（上限 900px をかけない）: 幅 1,200px の図が横スクロールなしで見え、窓の幅に追従する
//   - 狭い面でも紙は面に収まり、書き込みのある紙は書いたときの幅のまま
//   - 窓の幅を変えても、折り返す文章の HTML が測り直しで振動せず data-paper="content" のまま
// 実行: node tests/browser/html-paper.mjs（先に npm run build:web）。SHOTS=<フォルダー> を付けると画面を撮る
import '../lib/source-read-guard.cjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { createIsolatedRoutes } from '../../core/isolated-routes.mjs';
import { startIsolatedServer } from '../../core/isolated-server.mjs';
import { createHtmlKeys } from '../../core/html-keys.mjs';
import { collectBundle } from '../../core/viz-bundle.mjs';
import { storeOriginal } from '../../core/present-file.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const SHOTS = process.env.SHOTS || '';

let failures = 0;
const ok = (name, cond, extra = '') => { console.log(`  ${cond ? 'OK' : 'NG'}  ${name}${cond ? '' : `  — ${extra}`}`); if (!cond) failures++; };
/** CDP の touch で 1 本指のなぞりを送る（Playwright の tap だけでは動かせないため） */
const swipe = async (page, x, y, dy, dx = 0) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[{ x, y, id:1 }] });
  for (let step = 1; step <= 8; step++)
    await cdp.send('Input.dispatchTouchEvent', { type:'touchMove', touchPoints:[{ x:x + dx * step / 8, y:y + dy * step / 8, id:1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
};
/** 2 本指を横に開く（CDP の touch。pinch zoom の代わり） */
const pinchOpen = async (page, x, y) => {
  const cdp = await page.context().newCDPSession(page);
  const at = (half, step = 8) => [{ x:x - half - step * 5, y, id:1 }, { x:x + half + step * 5, y, id:2 }];
  await cdp.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[{ x:x - 40, y, id:1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[{ x:x + 40, y, id:2 }] });
  for (let step = 1; step <= 8; step++)
    await cdp.send('Input.dispatchTouchEvent', { type:'touchMove', touchPoints:at(40, step) });
  await cdp.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
};

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-html-paper-'));
const dataDir = path.join(scratch, 'data');
const work = path.join(scratch, 'work');
await fs.mkdir(work, { recursive: true });
await fs.mkdir(dataDir);

const section = (color, label) => `<section style="height:800px;background:${color};margin:0;padding:24px;box-sizing:border-box"><h2>${label}</h2></section>`;
const tallHtml = `<!doctype html><html><head><meta charset="utf-8"><title>売上</title></head><body style="margin:0">${section('#dde4ff', '1. 概要')}${section('#ffe7d6', '2. 地域別')}${section('#dff5e3', '3. 来期')}</body></html>`;
const screenHtml = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}section{min-height:100vh;box-sizing:border-box;padding:24px}</style></head><body><section style="background:#eef">一</section><section style="background:#fee">二</section></body></html>`;
const innerHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div id="scroller" style="height:180px;overflow-y:auto;background:#eef"><div style="height:700px;padding:24px;box-sizing:border-box">中でスクロールする所</div></div><section style="height:900px;background:#ffe7d6;padding:24px;box-sizing:border-box">紙の続き</section></body></html>`;
const hugeHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">${Array.from({ length:27 }, (_, index) => section(index % 2 ? '#dde4ff' : '#ffe7d6', `長いページ ${index + 1}`)).join('')}</body></html>`;
const rtlHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div id="rtl" dir="rtl" style="width:340px;height:170px;overflow-x:auto;background:#eef"><div style="width:1000px;height:100%;padding:24px;box-sizing:border-box">右から左に並ぶ中身</div></div><section style="height:900px;background:#ffe7d6;padding:24px;box-sizing:border-box">紙の続き</section></body></html>`;
const wideHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div id="scroller" style="overflow-x:auto;background:#eef;padding:24px;box-sizing:border-box"><div id="figure" style="width:1200px;height:600px;background:#dde4ff;box-sizing:border-box;padding:24px"><h2>幅 1,200px の図</h2></div></div><section style="height:400px;background:#ffe7d6;padding:24px;box-sizing:border-box">紙の続き</section></body></html>`;
const flowHtml = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:24px;box-sizing:border-box;font-size:15px;line-height:1.75}</style></head><body>${Array.from({ length:80 }, (_, index) => `<p>段落 ${index + 1}: 幅に合わせて折り返す日本語の文章を並べる。${'あいうえおかきくけこまみむめもやゆよらりるれろ'.repeat(3)}</p>`).join('')}</body></html>`;

let main, isolated, browser;
try {
  const bundles = {};
  for (const [name, html] of [['report.html', tallHtml], ['screen.html', screenHtml], ['inner.html', innerHtml], ['huge.html', hugeHtml], ['rtl.html', rtlHtml], ['wide.html', wideHtml], ['flow.html', flowHtml]]) {
    const entry = path.join(work, name);
    await fs.writeFile(entry, html);
    bundles[name] = await collectBundle(entry, { dataDir }, { dataDir, stored: await storeOriginal(dataDir, entry, { utf8: true }) });
  }
  const routes = createIsolatedRoutes({ dataDir, store: { getPrefs: async () => ({}) }, htmlKeys: createHtmlKeys(), fileAccessFor: () => ({ dataDir }), sweepDelayMs: null });
  isolated = await startIsolatedServer({ routes });
  // 束ねた React の CSS（preview.css など）は、メインの画面と同じ web/generated/styles.links が指す
  const styles = await fs.readFile(new URL('../../web/generated/styles.links', import.meta.url), 'utf8');
  const fixture = theme => `<!doctype html><html lang="ja" data-theme="${theme}"><meta charset="utf-8">
<script type="importmap">{"imports":{"i18next":"/vendor/i18next.mjs","@tanstack/query-core":"/generated/query.mjs"}}</script>
<link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/controls/base.css"><link rel="stylesheet" href="/style.css">${styles}
<body style="margin:0;background:var(--surface-paper)">
<script type="module">
import { createImageLightbox } from '/generated/react.mjs';
import { configureIsolatedOrigin } from '/visualize-frame.mjs';
configureIsolatedOrigin({ port: ${isolated.port} });
const show = createImageLightbox();
window.open1 = name => show({ caption: name, scope: 'paper', id: 'chat:' + name, item: { kind: 'visual', content: '<p>x</p>', bundle: { hash: ${JSON.stringify(bundles['report.html'].hash)}, entry: 'report.html' } },
  openPreview() {}, defaultAppAllowed: async () => false });
window.open2 = name => show({ caption: name, scope: 'paper', id: 'chat:' + name, item: { kind: 'visual', content: '<p>x</p>', bundle: { hash: ${JSON.stringify(bundles['screen.html'].hash)}, entry: 'screen.html' } },
  openPreview() {}, defaultAppAllowed: async () => false });
window.open3 = name => show({ caption: name, scope: 'paper', id: 'chat:' + name, item: { kind: 'visual', content: '<p>x</p>', bundle: { hash: ${JSON.stringify(bundles['inner.html'].hash)}, entry: 'inner.html' } },
  openPreview() {}, defaultAppAllowed: async () => false });
window.open4 = name => show({ caption: name, scope: 'paper', id: 'chat:' + name, item: { kind: 'visual', content: '<p>x</p>', bundle: { hash: ${JSON.stringify(bundles['huge.html'].hash)}, entry: 'huge.html' } },
  openPreview() {}, defaultAppAllowed: async () => false });
window.open5 = name => show({ caption: name, scope: 'paper', id: 'chat:' + name, item: { kind: 'visual', content: '<p>x</p>', bundle: { hash: ${JSON.stringify(bundles['rtl.html'].hash)}, entry: 'rtl.html' } },
  openPreview() {}, defaultAppAllowed: async () => false });
window.open6 = name => show({ caption: name, scope: 'paper', id: 'chat:' + name, item: { kind: 'visual', content: '<p>x</p>', bundle: { hash: ${JSON.stringify(bundles['wide.html'].hash)}, entry: 'wide.html' } },
  openPreview() {}, defaultAppAllowed: async () => false });
window.open7 = name => show({ caption: name, scope: 'paper', id: 'chat:' + name, item: { kind: 'visual', content: '<p>x</p>', bundle: { hash: ${JSON.stringify(bundles['flow.html'].hash)}, entry: 'flow.html' } },
  openPreview() {}, defaultAppAllowed: async () => false });
window.openText = name => show({ caption: name, scope: 'paper', id: 'chat:' + name, item: { kind: 'md', text: '# 見出し\\n\\nselection target text for mouse dragging' },
  openPreview() {}, defaultAppAllowed: async () => false });
window.ready = true;
</script>`;
  main = await startServer({ dataDir: path.join(scratch, 'main') });
  browser = await chromium.launch({ headless: true, args: ['--disable-features=LocalNetworkAccessChecks'], ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const origin = `http://127.0.0.1:${main.port}`;
  await page.request.get(`${origin}/?token=${main.token}`);
  const load = async theme => {
    await page.goto(`${origin}/tokens.css`);
    await page.setContent(fixture(theme));
    await page.waitForFunction(() => window.ready, null, { timeout: 15000 });
  };
  await load('light');

  // ---- 1. 中身の高さの紙
  await page.evaluate(() => window.open1('report-a'));
  const frame = page.locator('.pv-modal iframe.visualize-frame');
  await page.waitForFunction(() => document.querySelector('.pv-modal iframe.visualize-frame')?.dataset.paper === 'content', null, { timeout: 15000 })
    .catch(async error => {
      const shown = await page.evaluate(() => { const node = document.querySelector('.pv-modal iframe'); return node ? { src: node.getAttribute('src'), srcdoc: !!node.getAttribute('srcdoc'), style: node.getAttribute('style'), cls: node.className } : document.body.innerHTML.slice(0, 600); });
      throw new Error(`${error.message} ${JSON.stringify(shown)} ${errors.join(' / ')}`);
    });
  await page.waitForTimeout(300);
  const inner = await (await (await frame.elementHandle()).contentFrame()).evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight, clientHeight: document.documentElement.clientHeight }));
  const outer = await page.evaluate(() => {
    const node = document.querySelector('.pv-modal iframe.visualize-frame');
    return { height: node.offsetHeight, stage: document.querySelector('.pv-modal .pv-stage').clientHeight };
  });
  ok('可視化の枠は中身の高さ（2,400px）まで伸びる（面より高い・上限 900 をかけない）', outer.height >= 2400 && outer.height > outer.stage, JSON.stringify(outer));
  ok('枠の中はスクロールしない（中身が枠に収まる）', inner.scrollHeight <= inner.clientHeight + 1, JSON.stringify(inner));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'html-paper-1280-light.png') });

  // ---- 2. 四角を書いて、面を動かしても中身と一緒に動く
  const stage = page.locator('.pv-modal .pv-stage');
  await stage.evaluate(node => node.focus());
  await page.keyboard.press('r');
  const box = await stage.boundingBox();
  const from = { x: box.x + box.width / 2 - 80, y: box.y + 140 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 160, from.y + 70, { steps: 6 });
  await page.mouse.up();
  await page.waitForSelector('.pv-modal .pv-ink rect.over');
  // 四角の道具のときは、1 本指はいまどおり書き込みになる（iframe の上でも移動に取られない）
  const rectsBefore = await page.locator('.pv-modal .pv-ink rect.over').count();
  await swipe(page, box.x + box.width / 2 + 80, box.y + box.height / 2 + 60, 70, 110);
  await page.waitForTimeout(300);
  ok('四角の道具の 1 本指は四角を書く', await page.locator('.pv-modal .pv-ink rect.over').count() === rectsBefore + 1,
    `${rectsBefore} → ${await page.locator('.pv-modal .pv-ink rect.over').count()}`);
  const where = () => page.evaluate(() => {
    const rect = document.querySelector('.pv-modal .pv-ink rect.over').getBoundingClientRect();
    const paper = document.querySelector('.pv-modal iframe.visualize-frame').getBoundingClientRect();
    return { rectTop: rect.top, rectLeft: rect.left, paperTop: paper.top, paperLeft: paper.left, width: paper.width };
  });
  const before = await where();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(300);
  const wheeled = await where();
  ok('四角の道具でホイールすると、紙が上へ動く', wheeled.paperTop < before.paperTop - 300, JSON.stringify({ before, wheeled }));
  ok('書いた四角は紙と一緒に動く（紙からの位置が変わらない）',
    Math.abs((wheeled.rectTop - wheeled.paperTop) - (before.rectTop - before.paperTop)) < 1.5, JSON.stringify({ before, wheeled }));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'html-paper-1280-scrolled.png') });

  // 選択の道具: 枠の上のホイールは橋が面へ渡す（枠の中でスクロールしない）
  await stage.evaluate(node => node.focus());
  await page.keyboard.press('v');
  const paperBox = await frame.boundingBox();
  await page.mouse.move(paperBox.x + paperBox.width / 2, Math.max(box.y + 40, paperBox.y + 40));
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(400);
  const selected = await where();
  ok('選択の道具で枠の上をホイールしても、紙ごと動く（橋がホイールを面へ渡す）', selected.paperTop < wheeled.paperTop - 200, JSON.stringify({ wheeled, selected }));
  ok('紙ごと動いても四角は中身に付いたまま', Math.abs((selected.rectTop - selected.paperTop) - (before.rectTop - before.paperTop)) < 1.5, JSON.stringify({ before, selected }));
  const scrolledInside = await (await (await frame.elementHandle()).contentFrame()).evaluate(() => scrollY);
  ok('枠の中はスクロールしていない', scrolledInside === 0, String(scrolledInside));

  // 選択の道具: 枠の上の 1 本指のなぞりも橋が面へ渡し、紙ごと動く（スマホではホイールがない）
  const touchBefore = await where();
  await swipe(page, box.x + box.width / 2, box.y + box.height / 2, -260);
  await page.waitForTimeout(400);
  const touched = await where();
  ok('選択の道具で枠の上を 1 本指でなぞると、紙ごと動く（橋が touch を面へ渡す）',
    touched.paperTop < touchBefore.paperTop - 150, JSON.stringify({ touchBefore, touched }));
  const touchedInside = await (await (await frame.elementHandle()).contentFrame()).evaluate(() => scrollY);
  ok('1 本指で動かしたときも枠の中はスクロールしていない', touchedInside === 0, String(touchedInside));

  // 二本指は橋がそろえて面へ渡し、紙ごと拡大する（中のページの pinch zoom にしない）
  const zOf = () => page.evaluate(() => Number(getComputedStyle(document.querySelector('.pv-modal .pv-world')).getPropertyValue('--z')));
  const pinchBefore = await zOf();
  await pinchOpen(page, box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(400);
  const pinched = await zOf();
  ok('枠の上の二本指を開くと、紙ごと拡大する', pinched > pinchBefore * 1.3, `${pinchBefore} → ${pinched}`);

  // 拡大して紙が面より広いときは、1 本指の横なぞりでも紙が動く
  const horizontalBefore = await where();
  await swipe(page, box.x + box.width / 2, box.y + box.height / 2, 0, -180);
  await page.waitForTimeout(400);
  const horizontal = await where();
  ok('1 本指の横なぞりでも紙ごと動く', horizontal.paperLeft < horizontalBefore.paperLeft - 100, JSON.stringify({ horizontalBefore, horizontal }));

  // Ctrl+ホイールは紙ごと拡大（枠の中のページの拡大にしない）
  const zoomBefore = await page.evaluate(() => getComputedStyle(document.querySelector('.pv-modal .pv-world')).getPropertyValue('--z'));
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await page.waitForTimeout(300);
  const zoomAfter = await page.evaluate(() => getComputedStyle(document.querySelector('.pv-modal .pv-world')).getPropertyValue('--z'));
  ok('選択の道具で枠の上の Ctrl+ホイールは、紙ごと拡大する', Number(zoomAfter) > Number(zoomBefore), `${zoomBefore} → ${zoomAfter}`);

  // ---- 3. 書き込みのある紙は、面が狭くなっても書いたときの幅で組み、縮めて全体を表示する
  const wide = await page.evaluate(() => document.querySelector('.pv-modal iframe.visualize-frame').offsetWidth);
  await page.setViewportSize({ width: 760, height: 800 });
  await page.waitForTimeout(200);
  await page.keyboard.press('Shift+Digit1');
  await page.waitForTimeout(600);
  const narrow = await page.evaluate(() => {
    const node = document.querySelector('.pv-modal iframe.visualize-frame');
    const world = document.querySelector('.pv-modal .pv-world');
    return { width: node.offsetWidth, z: Number(getComputedStyle(world).getPropertyValue('--z')), stage: document.querySelector('.pv-modal .pv-stage').clientWidth };
  });
  ok('狭い面でも、書いたときの幅で組む', Math.abs(narrow.width - wide) <= 1, JSON.stringify({ wide, narrow }));
  ok('全体を表示は、書いたときの幅を面に合わせて縮める', narrow.z < 1 && narrow.width * narrow.z <= narrow.stage, JSON.stringify(narrow));
  if (SHOTS) {
    await page.screenshot({ path: path.join(SHOTS, 'html-paper-760-kept-width.png') });
    await page.setViewportSize({ width: 360, height: 760 });
    await page.waitForTimeout(200);
    await page.keyboard.press('Shift+Digit1');
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(SHOTS, 'html-paper-360-kept-width.png') });
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 800 });

  // ---- 4. 窓に合わせて伸びる作り（100vh）は面の大きさの紙
  await load('dark');
  await page.evaluate(() => window.open2('screen-a'));
  await page.waitForFunction(() => document.querySelector('.pv-modal iframe.visualize-frame')?.dataset.paper === 'screen', null, { timeout: 15000 });
  await page.waitForTimeout(300);
  const screen = await page.evaluate(() => {
    const node = document.querySelector('.pv-modal iframe.visualize-frame');
    return { height: node.offsetHeight, stage: document.querySelector('.pv-modal .pv-stage').clientHeight, inline: node.style.height };
  });
  ok('100vh の作りは伸ばし続けず、面の大きさの紙になる', screen.inline === '' && screen.height <= screen.stage && screen.height > 100, JSON.stringify(screen));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'html-paper-1280-dark-screen.png') });

  // ---- 5. 中にスクロールできる所があるページ: 指はまずその中を動かし、紙は動かさない
  await load('light');
  await page.evaluate(() => window.open3('inner-a'));
  const innerFrame = page.locator('.pv-modal iframe.visualize-frame');
  await page.waitForFunction(() => document.querySelector('.pv-modal iframe.visualize-frame')?.dataset.paper === 'content', null, { timeout: 15000 });
  await page.waitForTimeout(300);
  const innerContent = await (await innerFrame.elementHandle()).contentFrame();
  const innerBox = await innerFrame.boundingBox();
  const scrollerAt = await innerContent.evaluate(() => {
    const rect = document.querySelector('#scroller').getBoundingClientRect();
    return { x:rect.x, y:rect.y, w:rect.width, h:rect.height };
  });
  const beforeInner = innerBox.y;
  await swipe(page, innerBox.x + scrollerAt.x + scrollerAt.w / 2, innerBox.y + scrollerAt.y + scrollerAt.h / 2, -140);
  await page.waitForTimeout(400);
  const innerResult = {
    scroll: await innerContent.evaluate(() => document.querySelector('#scroller').scrollTop),
    paper: (await innerFrame.boundingBox()).y,
  };
  ok('中でスクロールできる所の上の 1 本指は、まずその中を動かす', innerResult.scroll > 80, JSON.stringify(innerResult));
  ok('中でスクロールできる間は紙を動かさない', Math.abs(innerResult.paper - beforeInner) < 2, JSON.stringify({ beforeInner, ...innerResult }));

  // ---- 6. direction:rtl の横スクロール: 右端から左へ読む分を、ホイールと指の両方でまず中が使う
  await load('light');
  await page.evaluate(() => window.open5('rtl-a'));
  const rtlFrame = page.locator('.pv-modal iframe.visualize-frame');
  await page.waitForFunction(() => document.querySelector('.pv-modal iframe.visualize-frame')?.dataset.paper === 'content', null, { timeout: 15000 });
  await page.waitForTimeout(300);
  const rtlContent = await (await rtlFrame.elementHandle()).contentFrame();
  const rtlBox = await rtlFrame.boundingBox();
  const rtlAt = await rtlContent.evaluate(() => {
    const rect = document.querySelector('#rtl').getBoundingClientRect();
    return { x:rect.x, y:rect.y, w:rect.width, h:rect.height };
  });
  const rtlPoint = { x:rtlBox.x + rtlAt.x + rtlAt.w / 2, y:rtlBox.y + rtlAt.y + rtlAt.h / 2 };
  await page.evaluate(() => {
    window.forwardedWheels = [];
    document.querySelector('.pv-modal .pv-stage').addEventListener('wheel', event => forwardedWheels.push({ dx:event.deltaX, dy:event.deltaY, x:event.clientX, y:event.clientY }));
  });
  await page.mouse.move(rtlPoint.x, rtlPoint.y);
  await page.mouse.wheel(-160, 0);
  await page.waitForTimeout(300);
  const rtlWheelResult = {
    scroll:await rtlContent.evaluate(() => document.querySelector('#rtl').scrollLeft),
    room:await rtlContent.evaluate(() => document.querySelector('#rtl').scrollWidth - document.querySelector('#rtl').clientWidth),
    forwarded:(await page.evaluate(() => window.forwardedWheels)).length,
  };
  ok('rtl の横スクロールの上のホイールは枠の中を動かし、紙へ逃がさない', rtlWheelResult.room > 600 && rtlWheelResult.scroll < -80 && rtlWheelResult.forwarded === 0, JSON.stringify(rtlWheelResult));
  await rtlContent.evaluate(() => { document.querySelector('#rtl').scrollLeft = 0; });
  await swipe(page, rtlPoint.x, rtlPoint.y, 0, 140);
  await page.waitForTimeout(400);
  const rtlTouched = await rtlContent.evaluate(() => document.querySelector('#rtl').scrollLeft);
  ok('rtl の横スクロールの上の 1 本指は、まずその中を動かす', rtlTouched < -80, String(rtlTouched));

  // ---- 7. 高さ 10,000px を超える紙の下の方: 指の座標を量の上限で切らない
  await load('light');
  await page.evaluate(() => window.open4('huge-a'));
  const hugeFrame = page.locator('.pv-modal iframe.visualize-frame');
  await page.waitForFunction(() => document.querySelector('.pv-modal iframe.visualize-frame')?.dataset.paper === 'content', null, { timeout: 15000 });
  await page.waitForTimeout(300);
  const hugeHeight = await page.evaluate(() => document.querySelector('.pv-modal iframe.visualize-frame').offsetHeight);
  ok('高い紙は 10,000px を超えて組まれる', hugeHeight >= 20_000, String(hugeHeight));
  const centerInFrame = () => page.evaluate(() => {
    const frame = document.querySelector('.pv-modal iframe.visualize-frame').getBoundingClientRect();
    const stage = document.querySelector('.pv-modal .pv-stage').getBoundingClientRect();
    const x = stage.x + stage.width / 2, y = stage.y + stage.height / 2;
    return { x, y, docY:y - frame.y, frameTop:frame.y };
  });
  const centerDocY = () => page.evaluate(() => {
    const world = document.querySelector('.pv-modal .pv-world');
    const stage = document.querySelector('.pv-modal .pv-stage').getBoundingClientRect();
    const z = Number(getComputedStyle(world).getPropertyValue('--z'));
    return (stage.y + stage.height / 2 - world.getBoundingClientRect().y) / z;
  });
  const zoomFactor = () => page.evaluate(() => Number(getComputedStyle(document.querySelector('.pv-modal .pv-world')).getPropertyValue('--z')));
  let deep = await centerInFrame();
  for (let round = 0; round < 24 && deep.docY < 10_500; round++) {
    await page.mouse.move(deep.x, deep.y);
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(80);
    deep = await centerInFrame();
  }
  ok('高い紙の 10,000px より下まで移動できる', deep.docY > 10_000, JSON.stringify(deep));
  const deepBefore = await centerInFrame();
  await swipe(page, deepBefore.x, deepBefore.y, -180);
  await page.waitForTimeout(400);
  const deepAfter = await centerInFrame();
  ok('高い紙の 10,000px より下でも 1 本指で動く', deepAfter.frameTop < deepBefore.frameTop - 80,
    JSON.stringify({ deepBefore, deepAfter }));
  const zoomCenterBefore = await centerDocY();
  const deepZoomBefore = await zoomFactor();
  await pinchOpen(page, deepAfter.x, deepAfter.y);
  await page.waitForTimeout(500);
  const zoomCenterAfter = await centerDocY();
  const deepZoomAfter = await zoomFactor();
  ok('高い紙の下の方での二本指は拡大する', deepZoomAfter / deepZoomBefore > 1.3, `${deepZoomBefore} → ${deepZoomAfter}`);
  ok('高い紙の下の方での二本指の中心はずれない', Math.abs(zoomCenterAfter - zoomCenterBefore) < 12,
    `${zoomCenterBefore} → ${zoomCenterAfter}`);

  // ---- 8. マウスの選択の道具: 文書の文字はドラッグで選べる（jsdom では実際の選択を作れないので実ブラウザーで見る）
  await load('light');
  await page.evaluate(() => window.openText('text-a'));
  await page.waitForSelector('.pv-modal .doc-md .file-preview-document');
  const selectionRect = await page.evaluate(() => {
    const doc = document.querySelector('.pv-modal .doc-md');
    const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) if (node.nodeValue.includes('selection target')) break;
    if (!node) return null;
    const at = node.nodeValue.indexOf('selection target');
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 'selection target'.length);
    const rect = range.getBoundingClientRect();
    return { x:rect.x, y:rect.y, w:rect.width, h:rect.height };
  });
  if (selectionRect) {
    const y = selectionRect.y + selectionRect.h / 2;
    await page.mouse.move(selectionRect.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(selectionRect.x + selectionRect.w - 1, y, { steps:8 });
    await page.mouse.up();
  }
  const selectedText = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  ok('マウスのドラッグは文書の文字を選ぶ', selectedText.includes('selection'), JSON.stringify({ selectionRect, selectedText }));

  // ---- 9. HTML の紙は面の幅いっぱい（上限 900px をかけない）: 幅 1,200px の図が横スクロールなしで見える
  await page.setViewportSize({ width: 2560, height: 1200 });
  await load('light');
  await page.evaluate(() => window.open6('wide-a'));
  const wideFrame = page.locator('.pv-modal iframe.visualize-frame');
  await page.waitForFunction(() => document.querySelector('.pv-modal iframe.visualize-frame')?.dataset.paper === 'content', null, { timeout: 15000 });
  // 最大化は頭（名前の所）のダブルクリック
  const toggleMax = async () => {
    await page.locator('.pv-modal .pv-head .pv-id').dblclick();
    await page.waitForTimeout(700);
  };
  const paperState = () => page.evaluate(() => {
    const stage = document.querySelector('.pv-modal .pv-stage');
    const node = document.querySelector('.pv-modal iframe.visualize-frame');
    const world = document.querySelector('.pv-modal .pv-world');
    return { stage: stage.clientWidth, stageHeight: stage.clientHeight, width: node.offsetWidth, height: node.offsetHeight,
      avail: parseFloat(getComputedStyle(world).getPropertyValue('--pv-avail')), paper: node.dataset.paper, inline: node.style.height };
  });
  const figureState = async () => {
    const handle = await wideFrame.elementHandle();
    return (await handle.contentFrame()).evaluate(() => {
      const scroller = document.querySelector('#scroller');
      const figure = document.querySelector('#figure');
      const sr = scroller.getBoundingClientRect();
      const fr = figure.getBoundingClientRect();
      return { scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, overflowX: getComputedStyle(scroller).overflowX,
        figureWidth: fr.width, figureRight: fr.right, scrollerRight: sr.right };
    });
  };
  await toggleMax();
  const wide2560 = await paperState();
  ok('広い面（2560px）で HTML の紙は面の幅いっぱい（上限 900px をかけない）',
    Math.abs(wide2560.width - wide2560.avail) <= 1 && wide2560.width > 900,
    JSON.stringify(wide2560));
  const fig2560 = await figureState();
  ok('広い面で幅 1,200px の図は横スクロールなしで全部見える',
    fig2560.figureWidth >= 1200 && fig2560.scrollWidth <= fig2560.clientWidth + 1 && fig2560.figureRight <= fig2560.scrollerRight + 1,
    JSON.stringify(fig2560));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'html-paper-2560-wide.png') });

  // 窓の幅を変えると紙も付いてくる（1920px）
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForTimeout(700);
  const wide1920 = await paperState();
  const fig1920 = await figureState();
  ok('窓の幅を 1920px に変えると紙の幅も追従する（面の幅いっぱい）',
    Math.abs(wide1920.width - wide1920.avail) <= 1 && wide1920.width < wide2560.width,
    JSON.stringify({ wide1920, wide2560 }));
  ok('1920px でも幅 1,200px の図は横スクロールなしで全部見える',
    fig1920.scrollWidth <= fig1920.clientWidth + 1 && fig1920.figureRight <= fig1920.scrollerRight + 1,
    JSON.stringify(fig1920));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'html-paper-1920-wide.png') });

  // 狭い面: 右パネル相当（最大化を外した窓）とスマホ（360px）でも面の幅に収まる
  await page.setViewportSize({ width: 760, height: 800 });
  await page.waitForTimeout(400);
  await toggleMax();
  const narrow760 = await paperState();
  ok('狭い面（760px・最大化を外した窓）でも紙は面の幅に収まる',
    narrow760.width <= narrow760.stage && Math.abs(narrow760.width - narrow760.avail) <= 1 && narrow760.width < 760,
    JSON.stringify(narrow760));
  await page.setViewportSize({ width: 360, height: 760 });
  await page.waitForTimeout(700);
  const narrow360 = await paperState();
  ok('スマホの幅（360px）でも紙は面の幅に収まる',
    narrow360.width <= narrow360.stage && Math.abs(narrow360.width - narrow360.avail) <= 1 && narrow360.width <= 360,
    JSON.stringify(narrow360));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'html-paper-360-wide.png') });

  // 書き込みをした後に窓の幅を変えても、紙は書いたときの幅のまま（書き込みは中身からずれない）
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForTimeout(500);
  await toggleMax();
  const wideStage = page.locator('.pv-modal .pv-stage');
  await wideStage.evaluate(node => node.focus());
  await page.keyboard.press('r');
  const wideBox = await wideStage.boundingBox();
  await page.mouse.move(wideBox.x + 200, wideBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(wideBox.x + 420, wideBox.y + 230, { steps: 6 });
  await page.mouse.up();
  await page.waitForSelector('.pv-modal .pv-ink rect.over');
  await page.waitForTimeout(700);
  const written = await paperState();
  const inkAlign = () => page.evaluate(() => {
    const frame = document.querySelector('.pv-modal iframe.visualize-frame').getBoundingClientRect();
    const rect = document.querySelector('.pv-modal .pv-ink rect.over').getBoundingClientRect();
    return { x: (rect.left - frame.left) / frame.width, y: (rect.top - frame.top) / frame.width };
  });
  const inkBefore = await inkAlign();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(700);
  const afterNarrow = await paperState();
  const inkAfter = await inkAlign();
  ok('書き込みの後に窓を狭めても、紙は書いたときの幅のまま（書いたときの幅で組む）',
    Math.abs(afterNarrow.width - written.width) <= 1 && afterNarrow.width > afterNarrow.avail,
    JSON.stringify({ written, afterNarrow }));
  ok('窓を狭めても、書き込みは中身からずれない',
    Math.abs(inkAfter.x - inkBefore.x) < 0.005 && Math.abs(inkAfter.y - inkBefore.y) < 0.005,
    JSON.stringify({ inkBefore, inkAfter }));

  // 100vh の作りは、広い面でも伸ばし続けず面の大きさの紙に落ちる
  await page.setViewportSize({ width: 2560, height: 1200 });
  await load('light');
  await page.evaluate(() => window.open2('screen-wide'));
  await page.waitForFunction(() => document.querySelector('.pv-modal iframe.visualize-frame')?.dataset.paper === 'screen', null, { timeout: 15000 });
  await toggleMax();
  const screenWide = await paperState();
  await page.waitForTimeout(800);
  const screenWideLater = await paperState();
  ok('広い面でも 100vh の作りは伸ばし続けず、面の大きさの紙になる',
    screenWide.paper === 'screen' && screenWide.height <= screenWide.stageHeight && screenWide.height > 100
      && Math.abs(screenWide.height - screenWideLater.height) <= 1 && screenWide.inline === '',
    JSON.stringify({ screenWide, screenWideLater }));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'html-paper-2560-screen.png') });

  // 折り返す文章の HTML: 窓の幅を何度変えても、高さの測り直しが往復せず data-paper="content" のまま
  const flowInner = async () => {
    const handle = await wideFrame.elementHandle();
    return (await handle.contentFrame()).evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      clientHeight: document.documentElement.clientHeight,
    }));
  };
  await load('light');
  await page.evaluate(() => window.open7('flow-a'));
  await page.waitForFunction(() => document.querySelector('.pv-modal iframe.visualize-frame')?.dataset.paper === 'content', null, { timeout: 15000 });
  await toggleMax();
  await page.waitForTimeout(700);
  const flowWide = await paperState();
  await page.waitForTimeout(800);
  const flowWideLater = await paperState();
  const flowWideInner = await flowInner();
  ok('折り返す文章の HTML は、広い面で高さが揺れず data-paper="content" のまま',
    flowWide.paper === 'content' && flowWideLater.paper === 'content'
      && Math.abs(flowWide.height - flowWideLater.height) <= 1 && flowWide.height > 500
      && flowWideInner.scrollHeight <= flowWideInner.clientHeight + 1,
    JSON.stringify({ flowWide, flowWideLater, flowWideInner }));
  const flowSteps = [];
  for (const [width, height] of [[1920, 1080], [2560, 1200], [1280, 800], [760, 800], [2560, 1200]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(700);
    const state = await paperState();
    await page.waitForTimeout(600);
    const later = await paperState();
    const inner = await flowInner();
    flowSteps.push({ viewport: width, ...state, laterHeight: later.height, laterPaper: later.paper,
      scrollHeight: inner.scrollHeight, clientHeight: inner.clientHeight });
  }
  const flowBack = flowSteps[flowSteps.length - 1];
  ok('窓の幅を何度変えても、折り返す文章の HTML は画面の紙に落ちず、本文が隠れず、広げ直すと元の高さに戻る',
    flowSteps.every(step => step.paper === 'content' && step.laterPaper === 'content'
      && Math.abs(step.width - step.avail) <= 1 && Math.abs(step.height - step.laterHeight) <= 1 && step.height > 500
      && step.scrollHeight <= step.clientHeight + 1)
      && Math.abs(flowBack.height - flowWide.height) <= 1,
    JSON.stringify({ flowWideHeight: flowWide.height, flowSteps }));

  ok('ページのエラーが出ない', errors.length === 0, errors.join(' / '));
} catch (error) {
  failures++;
  console.error(error);
} finally {
  await browser?.close();
  await isolated?.close?.();
  await main?.stop();
  await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
}
console.log(failures ? `NG ${failures}` : 'OK');
process.exit(failures ? 1 : 0);
