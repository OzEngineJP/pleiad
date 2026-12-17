// 会話内の可視化カードの操作列を、実マウスで確かめる（指摘 4・P2）。
//   - カードの iframe は隔離の origin（cross-origin）: その上では親の :hover が付かないので、
//     枠の中の橋が送る「触れている」（pleiad-preview-point → .point）で操作列を出す
//   - 実座標のクリックで「広げる」（その場で広げる）と「ページで開く」（プレビューの窓へ。開けなければプレビューのモーダル）を別々に確かめる
//   - キーボード（フォーカス + Enter）も変わらず動く
// 実行: node tests/browser/visualize-card-mouse.mjs
import '../lib/source-read-guard.cjs';
import fs from 'node:fs/promises';
import { startServer } from '../lib/server.mjs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createIsolatedRoutes } from '../../core/isolated-routes.mjs';
import { startIsolatedServer } from '../../core/isolated-server.mjs';
import { createHtmlKeys } from '../../core/html-keys.mjs';
import { collectBundle } from '../../core/viz-bundle.mjs';
import { storeOriginal } from '../../core/present-file.mjs';

const require = createRequire(import.meta.url);
const playwright = process.env.VISUALIZE_CARD_MOUSE_PLAYWRIGHT_PACKAGE
  ? createRequire(process.env.VISUALIZE_CARD_MOUSE_PLAYWRIGHT_PACKAGE)('playwright-core')
  : require('playwright-core');
const { chromium } = playwright;

let failures = 0;
const ok = (name, cond, extra = '') => { console.log(`  ${cond ? 'OK' : 'NG'}  ${name}${cond ? '' : `  — ${extra}`}`); if (!cond) failures++; };

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-viz-mouse-'));
const dataDir = path.join(scratch, 'data');
const work = path.join(scratch, 'work');
await fs.mkdir(work, { recursive: true });
await fs.mkdir(dataDir);

let main, isolated, browser;
try {
  const entryHtml = `<!doctype html><html><body style="margin:0"><h1 id="title">chart</h1><a href="#part">Part</a><div id="part" style="height:300px;background:#3c4a9e"></div></body></html>`;
  const entry = path.join(work, 'chart.html');
  await fs.writeFile(entry, entryHtml);
  const bundle = await collectBundle(entry, { dataDir }, { dataDir, stored: await storeOriginal(dataDir, entry, { utf8: true }) });
  const routes = createIsolatedRoutes({
    dataDir, store: { getPrefs: async () => ({}) }, htmlKeys: createHtmlKeys(), fileAccessFor: () => ({ dataDir }), sweepDelayMs: null,
  });
  isolated = await startIsolatedServer({ routes });

  // 会話の列に見立てた親のページ（127.0.0.1）。React の提示カード・style.css・橋を使う
  const fixture = `<!doctype html><html lang="ja"><meta charset="utf-8">
<script type="importmap">{"imports":{"i18next":"/vendor/i18next.mjs","@tanstack/query-core":"/generated/query.mjs"}}</script>
<link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/controls/base.css"><link rel="stylesheet" href="/style.css">
<style>body{margin:0;background:var(--surface-paper)}main{margin:0}#thread{--col:760px;--gut:72px;width:760px;margin:0 auto}#thread .mw .mw-body{position:relative;padding:0 40px 80px}</style>
<main><div id="thread"><div class="mw"><div class="mw-gutter"></div><div class="mw-body" id="body"></div></div></div></main>
<script type="module">
import { createThreadPresentation } from '/generated/react.mjs';
import { configureIsolatedOrigin, configureVisualizationTabs } from '/visualize-frame.mjs';
window.opened = [];
configureIsolatedOrigin({ port: ${isolated.port} });
configureVisualizationTabs({ sessionId: () => 'one', connected: () => true, openTab: args => window.opened.push(args) });
window.locationReports = [];
addEventListener('message', event => { if (event.data?.type === 'pleiad-preview-location') window.locationReports.push(event.data); });
// 「ページで開く」の受け手（画面では web/file-preview.mjs と web/ui/side-tools/conversation-panels.mjs）。windowAnswer が null なら窓を開けない環境
window.windowAsked = []; window.previewAsked = []; window.windowAnswer = true;
document.addEventListener('pleiad-present-window', event => {
  window.windowAsked.push(event.detail.path);
  if (window.windowAnswer !== null) event.detail.handled = Promise.resolve(window.windowAnswer);
});
document.addEventListener('pleiad-chat-preview', event => window.previewAsked.push({ what: event.detail.what, hash: event.detail.bundle?.hash }));
const card = createThreadPresentation(document.querySelector('#thread')).present({ kind:'visualization', caption:'chart', content:'<p>chart</p>', bundle:${JSON.stringify({ hash: bundle.hash, entry: 'chart.html' })}, path:${JSON.stringify(entry)} }, false);
document.querySelector('#body').append(card);
window.card = card;
window.ready = true;
</script>`;
  main = await startServer({ dataDir: path.join(scratch, 'main') });
  browser = await chromium.launch({ headless: true,
    ...(process.env.VISUALIZE_CARD_MOUSE_CHROME ? { executablePath: process.env.VISUALIZE_CARD_MOUSE_CHROME } : {}) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // 親も実際にループバックから読み込む。合成した応答では Chromium が隔離先をローカルネットワークとして遮断する。
  const origin = `http://127.0.0.1:${main.port}`;
  await page.request.get(`${origin}/?token=${main.token}`);
  await page.goto(`${origin}/tokens.css`);
  await page.setContent(fixture);
  await page.waitForFunction(() => window.ready, null, { timeout: 15000 }).catch(error => {
    throw errors.length ? new AggregateError([error, ...errors], errors.join('\n')) : error;
  });
  const frame = page.locator('.visualize-seamless iframe.visualize-frame[src]');
  await frame.waitFor();
  ok('カードの iframe は隔離の origin（cross-origin）', (await frame.getAttribute('src')).includes(`:${isolated.port}/viz/${bundle.hash}/`));
  await page.frameLocator('.visualize-seamless iframe.visualize-frame').locator('h1').waitFor();
  await page.waitForTimeout(300);
  // 会話の中の可視化の iframe は、包む枠の幅いっぱい・枠線なし・高さが中身に合う（提示カードの .present-media を挟んでも効くこと）
  const fit = await (async () => {
    const outer = await page.evaluate(() => {
      const card = document.querySelector('.visualize-seamless');
      const body = card.querySelector('.present-body');
      const frame = card.querySelector('iframe.visualize-frame');
      const cs = getComputedStyle(frame);
      const rect = frame.getBoundingClientRect();
      return { cardWidth: card.getBoundingClientRect().width, bodyWidth: body.getBoundingClientRect().width,
        frameWidth: rect.width, frameHeight: rect.height, borderTop: cs.borderTopWidth, borderLeft: cs.borderLeftWidth, display: cs.display };
    });
    const handle = await page.locator('.visualize-seamless iframe.visualize-frame').elementHandle();
    const inner = await (await handle.contentFrame()).evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight, clientHeight: document.documentElement.clientHeight,
      scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
    }));
    return { ...outer, ...inner };
  })();
  ok('iframe は包む枠の幅いっぱい（既定の 300px に縮まない）',
    Math.abs(fit.frameWidth - fit.bodyWidth) <= 1 && fit.frameWidth >= fit.cardWidth - 1, JSON.stringify(fit));
  ok('iframe に既定の枠線が無い（border 0・display block）',
    parseFloat(fit.borderTop) === 0 && parseFloat(fit.borderLeft) === 0 && fit.display === 'block', JSON.stringify(fit));
  ok('iframe の高さが中身に合う（縦横にスクロールバーが出ない）',
    Math.abs(fit.frameHeight - fit.scrollHeight) <= 1 && fit.scrollHeight <= fit.clientHeight + 1 && fit.scrollWidth <= fit.clientWidth + 1, JSON.stringify(fit));
  let reportCount = await page.evaluate(() => window.locationReports.length);
  ok('初回読み込みは場所を 1 度だけ報告する', reportCount === 1, String(reportCount));
  await page.frameLocator('.visualize-seamless iframe.visualize-frame').locator('a[href="#part"]').click();
  await page.waitForFunction(() => window.locationReports.length >= 2);
  const fragmentReport = await page.evaluate(() => window.locationReports.at(-1));
  ok('ページ内 # リンクは戻る対象として報告する', fragmentReport.replace === false && fragmentReport.href.endsWith('#part'), JSON.stringify(fragmentReport));
  await page.frameLocator('.visualize-seamless iframe.visualize-frame').locator('body').evaluate(() => history.replaceState({}, '', '#replaced'));
  await page.waitForFunction(() => window.locationReports.length >= 3);
  const replaceReport = await page.evaluate(() => window.locationReports.at(-1));
  ok('replaceState だけは現在の場所を置き換える', replaceReport.replace === true && replaceReport.href.endsWith('#replaced'), JSON.stringify(replaceReport));

  const geo = () => page.evaluate(() => {
    const card = document.querySelector('.visualize-seamless');
    const tools = card.querySelector('.present-hover-tools');
    const btn = card.querySelector('.visualize-open');
    const box = btn.getBoundingClientRect();
    return { point: card.classList.contains('point'), opacity: getComputedStyle(tools).opacity,
      pe: getComputedStyle(tools).pointerEvents, x: box.x + box.width / 2, y: box.y + box.height / 2,
      widened: card.classList.contains('visualize-widened'), width: card.getBoundingClientRect().width };
  });

  // マウスを枠の上へ（実座標）→ 橋の報告で .point が付き、操作列が出る
  const box = await frame.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => document.querySelector('.visualize-seamless')?.classList.contains('point'), null, { timeout: 5000 });
  await page.waitForTimeout(400); // 不透明度の動き（--dur-fast）
  let g = await geo();
  ok('枠の上の実マウスで .point が付き、操作列が出る（opacity 1・pointer-events auto）', g.point && g.opacity === '1' && g.pe === 'auto', JSON.stringify(g));

  const cardBox = await page.locator('.visualize-seamless').boundingBox();
  const toolbarBox = await page.locator('.visualize-open').boundingBox();
  await page.mouse.move(toolbarBox.x + toolbarBox.width / 2, toolbarBox.y + toolbarBox.height / 2);
  await page.waitForTimeout(120); // Let the iframe's pointer-out debounce finish while the toolbar remains hovered.
  await page.mouse.move(cardBox.x + cardBox.width + 24, toolbarBox.y + toolbarBox.height / 2);
  await page.waitForFunction(() => !document.querySelector('.visualize-seamless')?.classList.contains('point'), null, { timeout: 5000 });
  await page.waitForTimeout(300);
  g = await geo();
  ok('操作列から 1 歩でカードの外へ出ると .point が外れ、操作列が隠れる', !g.point && g.opacity === '0', JSON.stringify(g));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => document.querySelector('.visualize-seamless')?.classList.contains('point'), null, { timeout: 5000 });
  await page.waitForTimeout(400);
  g = await geo();

  // 「広げる」は無くなった: 道具列に出ないことを確かめる
  ok('「広げる」のボタンは出ない', (await page.locator('.visualize-widen').count()) === 0);

  // 「ページで開く」を実クリック → PC 版はプレビューの窓（元の HTML のパス）。右の欄のタブ・モーダルは開かない
  const openBtn = await page.locator('.visualize-open').boundingBox();
  const clickOpen = () => page.mouse.click(openBtn.x + openBtn.width / 2, openBtn.y + openBtn.height / 2);
  await clickOpen();
  await page.waitForFunction(() => window.windowAsked.length === 1, null, { timeout: 5000 });
  await page.waitForTimeout(100);
  let asked = await page.evaluate(() => ({ window: window.windowAsked, preview: window.previewAsked, tabs: window.opened.length }));
  ok('「ページで開く」は元の HTML をプレビューの窓で開く（右の欄のタブ・モーダルへは行かない）',
    asked.window[0] === entry && asked.preview.length === 0 && asked.tabs === 0, JSON.stringify(asked));
  // 窓が断った（元のファイルが消えた など）・窓を開けない環境は、記録した版を同じプレビューのモーダルで開く
  await page.evaluate(() => { window.windowAnswer = false; });
  await clickOpen();
  await page.waitForFunction(() => window.previewAsked.length === 1, null, { timeout: 5000 });
  await page.evaluate(() => { window.windowAnswer = null; });
  await clickOpen();
  await page.waitForFunction(() => window.previewAsked.length === 2, null, { timeout: 5000 });
  asked = await page.evaluate(() => ({ window: window.windowAsked, preview: window.previewAsked, tabs: window.opened.length }));
  ok('窓が断ったとき・窓を開けないときは、記録した版（束）をプレビューのモーダルで開く',
    asked.preview.every(item => item.what === 'visual' && item.hash === bundle.hash) && asked.tabs === 0, JSON.stringify(asked));

  // マウスをカードの外へ → .point が外れ、操作列が引っ込む
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.move(40, 40);
  await page.waitForFunction(() => !document.querySelector('.visualize-seamless')?.classList.contains('point'), null, { timeout: 5000 });
  await page.waitForTimeout(300);
  g = await geo();
  ok('カードの外へ出ると .point が外れ、操作列が引っ込む', !g.point && g.opacity === '0', JSON.stringify(g));
  ok('枠の中でスクリプトのエラーが出ない', errors.length === 0, errors.join(' / '));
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
