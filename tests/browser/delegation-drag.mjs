// 設定 › 委譲「レベルごとの候補」の行を、取っ手で 2 つ以上先へ一度に引いて動かせることを実ブラウザーで確かめる。
// 同じ画面の「作業の種類」の表は、表が置かれた所が狭いとき（窓の幅が広くても）に狭い表示になり、種類の名前が縦に折れないことを確かめる。
// 実行: node tests/browser/delegation-drag.mjs（PW_CORE・PW_CHROMIUMでブラウザーを指定できる）
import '../lib/source-read-guard.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const executablePath = process.env.PW_CHROMIUM;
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
      return Boolean(document.querySelector('#delegationPanel .rt-cand-row'));
    });
    if (shown) break;
    await wait(100);
  }
  await page.locator('#delegationPanel .rt-cand-row').first().waitFor();
  await page.waitForTimeout(800);

  const order = () => page.evaluate(() => [...document.querySelectorAll('.rt-page .rt-cand-list')].map(l => [...l.children].map(r => r.dataset.candidate ?? r.className)));
  const stored = async () => (await admin.cmd('delegationRouting', {}).catch(() => null)) ?? null;
  const before = (await order()).find(l => l.includes('fake:a'));
  check(before?.join() === cands.join(), '準備: 5 つの候補が並んでいる', before);
  const handle = c => page.locator(`.rt-page .rt-cand-row[data-candidate="${c}"] .rt-grip`);
  const row = c => page.locator(`.rt-page .rt-cand-row[data-candidate="${c}"]`);
  const probe = () => page.evaluate(() => ({ ghost: document.querySelectorAll('.rt-order-ghost').length, gap: document.querySelectorAll('.rt-order-gap').length,
    rows: [...document.querySelectorAll('.rt-page [data-tier="t1"] .rt-cand-list > *')].map(r => r.dataset.candidate ?? (r.classList.contains('rt-order-gap') ? '_gap' : '?')) }));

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

  // 「作業の種類」の表。一番長い「クリエイティブ（…）」は折り返してよく、行数は字形（OS）で変わるので、
  // 1 行あたりの平均の文字数が 4 未満（1 文字ずつに近い縦折れ）でないことを見る。ほかの名前は 1 行
  await page.locator('#delegationPanel-tab-kinds').click();
  await page.locator('#delegationPanel .rt-kinds').waitFor();
  const kindsAt = async width => {
    await page.setViewportSize({ width, height: 900 });
    // 左の列の幅は resize の後で決まり直す（web/sidebar-width.mjs）ので、2 フレーム待ってから測る
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity));
    return page.evaluate(() => {
      const area = document.querySelector('#delegationPanel .rt-kinds-area');
      const lines = el => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size; };
      const names = [...area.querySelectorAll('.rt-kind .t')].map(t => ({ name: t.textContent, lines: lines(t) }));
      const shown = selector => area.querySelector(selector).getClientRects().length > 0;
      return {
        width: area.getBoundingClientRect().width, names,
        folded: names.filter(n => n.name.startsWith('クリエイティブ') ? [...n.name].length / n.lines < 4 : n.lines > 1),
        level: shown('.rt-cell-name'), number: shown('.rt-cell-no'),
        overflow: Math.max(area.scrollWidth - area.clientWidth, area.querySelector('.rt-kinds').getBoundingClientRect().right - innerWidth),
      };
    });
  };
  const wide = await kindsAt(1280);
  check(wide.level && !wide.number && wide.folded.length === 0, '広い窓では、レベルの名前を出し、種類の名前は折れない', wide);
  const phone = await kindsAt(390);
  check(phone.number && !phone.level && phone.folded.length === 0 && phone.overflow <= 0, '窓の幅 390px は狭い表示で、名前が縦に折れず、横にはみ出さない', phone);
  const narrow = await kindsAt(801);
  check(narrow.width < 420, '準備: 窓の幅 801px で左の列を開いていると、表の置かれた所は狭い', narrow.width);
  check(['単純作業', '機械的な作業'].every(name => narrow.names.some(n => n.name === name && n.lines === 1)) && narrow.folded.length === 0 && narrow.overflow <= 0,
    '窓の幅 801px でも、種類の名前が縦に折れない', narrow);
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
