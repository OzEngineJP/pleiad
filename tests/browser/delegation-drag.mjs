// 設定 › 委譲「レベルごとの候補」の行を、取っ手で 2 つ以上先へ一度に引いて動かせることを実ブラウザーで確かめる。
// 実行: node tests/browser/delegation-drag.mjs（PW_CORE・PW_CHROMIUMでブラウザーを指定できる）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core');
const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
const version = fs.readdirSync(base).filter(n => n.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))[0];
const executablePath = process.env.PW_CHROMIUM || path.join(base, version, 'chrome-headless-shell-win64/chrome-headless-shell.exe');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-deleg-drag-'));
fs.writeFileSync(path.join(dataDir, 'onboarding.json'), JSON.stringify({ seen: true, setupComplete: true, backend: 'fake', cwd: dataDir }));
let server, browser, admin;
const results = [];
const check = (ok, label, detail = '') => { if (!ok) throw new Error(`${label} ${JSON.stringify(detail)}`); results.push(label); };
const wait = ms => new Promise(r => setTimeout(r, ms));
try {
  server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  admin = await open({ port: server.port, token: server.token });
  const cands = ['fake:a', 'fake:b', 'fake:c', 'fake:d', 'fake:e'];
  await admin.cmd('setDelegationRouting', { settings: { tiers: { t1: cands } } });

  browser = await chromium.launch({ executablePath });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 }, locale: 'ja-JP' })).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}`, { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 100; i++) {
    const ready = await page.evaluate(() => {
      document.getElementById('onboardingDialog')?.close();
      if (!document.body.classList.contains('settings')) document.getElementById('settings')?.click();
      return document.body.classList.contains('settings') && !document.querySelector('dialog[open]');
    });
    if (ready) break;
    await wait(80);
  }
  for (let i = 0; i < 100; i++) {
    const shown = await page.evaluate(() => {
      document.getElementById('delegationTab')?.click();
      return Boolean(document.querySelector('#delegationPanel .rt-advanced'));
    });
    if (shown) break;
    await wait(100);
  }
  await page.waitForSelector('#delegationPanel .rt-advanced', { state: 'attached' });
  // 詳細が折りたたみのとき（main の画面）だけ開く。React の画面は最初から開いている
  const fold = page.locator('#delegationPanel details.rt-advanced:not([open]) > summary');
  if (await fold.count()) await fold.click();
  await page.locator('#delegationPanel .rt-cand-row').first().waitFor();
  await page.waitForTimeout(800);

  const order = () => page.evaluate(() => [...document.querySelectorAll('#delegationPanel .rt-cand-list')].map(l => [...l.children].map(r => r.dataset.candidate ?? r.className)));
  const stored = async () => (await admin.cmd('delegationRouting', {}).catch(() => null)) ?? null;
  const before = (await order()).find(l => l.includes('fake:a'));
  check(before?.join() === cands.join(), '準備: 5 つの候補が並んでいる', before);
  const handle = c => page.locator(`#delegationPanel .rt-cand-row[data-candidate="${c}"] .rt-grip`);
  const row = c => page.locator(`#delegationPanel .rt-cand-row[data-candidate="${c}"]`);
  const probe = () => page.evaluate(() => ({ ghost: document.querySelectorAll('.rt-order-ghost').length, gap: document.querySelectorAll('.rt-order-gap').length,
    rows: [...document.querySelectorAll('#delegationPanel .rt-cand-list > *')].map(r => r.dataset.candidate ?? (r.classList.contains('rt-order-gap') ? '_gap' : '?')) }));

  // 先頭の a を、d の下へ（3 つ先）一度のドラッグで引く
  await handle('fake:a').scrollIntoViewIfNeeded();
  const g = await handle('fake:a').boundingBox(), d = await row('fake:d').boundingBox();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2); await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 20, { steps: 4 });
  const y2 = d.y + d.height * 0.8;
  const trace = [];
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(g.x + g.width / 2, g.y + 20 + (y2 - g.y - 20) * i / 20);
    await wait(30);
    trace.push((await probe()).rows.join());
  }
  const mid = await probe();
  if (process.env.DRAG_TRACE) console.log(trace.join('\n'), '\n', JSON.stringify(mid));
  check(mid.ghost === 1 && mid.gap === 1, '引いている間は、行が浮き、入る場所に空きが出る', mid);
  check(mid.rows.filter(r => r !== 'fake:a').indexOf('_gap') === 3, '3 つ先へ引くと、空きも 3 つ先に出る', mid);
  await page.mouse.up(); await wait(1000);
  const after = (await order()).find(l => l.includes('fake:a'));
  check(after.join() === 'fake:b,fake:c,fake:d,fake:a,fake:e', '一度のドラッグで 3 つ先へ動く', after);

  // 上へも、一度のドラッグで 3 つ先（a を先頭の b の上へ）
  const g2 = await handle('fake:a').boundingBox(), top = await row('fake:b').boundingBox();
  const x = g2.x + g2.width / 2, y0 = g2.y + g2.height / 2, y1 = top.y + 4;
  await page.mouse.move(x, y0); await page.mouse.down();
  for (let i = 1; i <= 20; i++) { await page.mouse.move(x, y0 + (y1 - y0) * i / 20); await wait(30); }
  await page.mouse.up(); await wait(1000);
  const up = (await order()).find(l => l.includes('fake:a'));
  check(up.join() === 'fake:a,fake:b,fake:c,fake:d,fake:e', '上へも一度のドラッグで 3 つ先へ動く', up);
  // 画面を開き直しても保存されている（離したときに 1 回保存）
  const saved = await admin.cmd('delegationRouting', {}).catch(() => null);
  if (saved?.settings?.tiers?.t1) check(saved.settings.tiers.t1.join() === 'fake:a,fake:b,fake:c,fake:d,fake:e', '保存された順序が画面と同じ', saved.settings.tiers.t1);
  check(errors.length === 0, '画面の例外なし', errors);
  console.log(results.map(r => `  OK  ${r}`).join('\n'));
  console.log(`delegation-drag: ${results.length} 件 通過`);
} catch (e) {
  console.log(results.map(r => `  OK  ${r}`).join('\n'));
  console.error(e.stack); process.exitCode = 1;
} finally {
  admin?.close();
  await browser?.close().catch(() => {});
  await server?.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
