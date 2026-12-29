// 主の窓で、手元のホストの会話と別のホストの会話に同じ操作をして、同じ結果（別窓で開く）になるかを確かめる。
// 本物のサーバー 2 台・本物の中継と、1 つの画面（tests/lib/multi-host-screen.mjs）。別窓の橋（previewWindows.open）だけを、頼みを記録する偽物にする。
// 頼まれたページが本当に別窓へ読み込まれるかは tests/desktop/host-page-window.mjs（本物の Electron）が見る。
//
//   node tests/browser/host-parity-window.mjs [画像を置くフォルダー]
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { seedPageHost } from '../lib/host-page-fixture.mjs';
import { startMultiHostScreenFixture } from '../lib/multi-host-screen.mjs';
import { waitUntil } from '../lib/child-modal-rig.mjs';

const WAIT = { timeout: 20_000 }; // wait: 2 台のサーバーと画面の起動をまたぐ上限
const REVEAL = 'エクスプローラーで表示', COPY = 'パスをコピー', EXTERNAL = '既定のブラウザーで開く', SAVED = '会話に保存した版を開く';
const shots = process.argv[2] ? path.resolve(process.argv[2]) : '';

/** スレッドの bot の返信に、同じ HTML へのリンクを出す */
async function seedThread(host, seed) {
  const invoke = (op, args) => host.client.cmd('invoke', { op, args });
  const bot = await invoke('bots.create', { name: `Owl${seed.label}`, backend: 'fake', persona: 'fixture' });
  const channel = await invoke('channels.create', { name: `room-${seed.label}`, purpose: 'fixture', members: [bot.id] });
  const root = await invoke('channels.post', { channelId: channel.id, text: `@Owl${seed.label} steps:${JSON.stringify({ steps: [{ text: `[スレッドの資料 ${seed.label}](${seed.html})` }] })}` });
  await waitUntil(async () => (await invoke('channels.read', { channelId: channel.id, threadId: root.id })).posts.some(post => post.turn && post.state === 'done'), `${seed.label}: thread reply`);
  return { channelId: channel.id, threadId: root.id };
}

const dir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-host-parity-window-'));
const desktop = await startDesktopHosts(dir);
let fixture, browser;
const results = {}, failures = [];
try {
  const prefs = { rowsNoticeShown: ['relay'] };
  fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep, prefs }, remoteOptions: [{ join: desktop.join, prefs }] });
  const hosts = [];
  for (const [label, host] of [['near', fixture.local], ['far', fixture.remote]]) {
    const seed = await seedPageHost(host, label);
    hosts.push({ ...seed, ...await seedThread(host, seed), hostId: host === fixture.remote ? host.hostId : null });
  }

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  page.setDefaultTimeout(WAIT.timeout);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await desktop.attach(page);
  await page.addInitScript(`try { localStorage.setItem('pleiad-side', JSON.stringify({ filter: { host: null } })); } catch {}
    window.__opened = [];
    window.plyDesktop.previewWindows = { open: async request => { window.__opened.push(...request.tabs); return true; }, panelStrip() {} };`);
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor();
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();

  for (const host of hosts) {
    const { label } = host;
    const seen = results[label] = {};
    const row = id => page.locator(host.hostId ? `[data-remote-session="${id}"][data-host="${host.hostId}"]` : `#groups .row[data-session="${id}"]`).first();
    const dialogOpen = () => page.locator('dialog[open]').count();
    /** 操作して、別窓へ頼まれた 1 件を返す（頼まれなければ null）。どのホストの・どの会話の・何かだけを残す */
    async function opened(act) {
      await page.evaluate(() => { window.__opened.length = 0; });
      await act();
      const tab = await page.waitForFunction(() => window.__opened[0], null, { timeout: 6_000 }).then(handle => handle.jsonValue(), () => null); // wait: 別窓へ頼むまで
      if (!tab) return null;
      const url = new URL(tab.url, 'http://main.invalid');
      const file = url.searchParams.get('path') ?? decodeURIComponent(url.pathname.split('/').at(-1));
      return { host: (tab.hostId ?? null) === host.hostId ? 'その会話のホスト' : `別のホスト ${tab.hostId}`,
        page: url.pathname.startsWith('/_pleiad/s/') ? 'ファイルのページ' : /^\/viz\/[0-9a-f]{64}\//.test(url.pathname) ? '保存した版' : url.pathname, file: path.basename(file.replaceAll('\\', '/')).replace(label, 'X'),
        session: tab.sessionId === host.sessionId ? '会話' : tab.sessionId === host.parentId ? '親' : 'ほか' };
    }
    async function step(name, run) {
      try { seen[name] = await run(); }
      catch (error) { seen[name] = { error: String(error.message).split('\n')[0] }; }
      if (shots) await page.screenshot({ path: path.join(shots, `${name.split(' ')[0]}-${label}.png`) });
      while (await dialogOpen()) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
    }
    const menuLabels = async () => {
      const items = page.locator('[role=menuitem]:visible');
      await items.filter({ hasText: COPY }).first().waitFor();
      const labels = await items.allTextContents();
      await page.keyboard.press('Escape');
      return labels.map(text => text.trim());
    };
    if (shots) await mkdir(shots, { recursive: true });

    await page.locator('#faceChats').click();
    await row(host.sessionId).click();
    const log = page.locator('#log'), link = log.locator(`a[data-file-path$="${label}-report.html"]`).first();
    await link.waitFor();
    await log.locator('.visualize-open').first().waitFor({ state: 'attached' });

    await step('15 HTML のパスを押す', () => opened(() => link.click()));
    await step('16a 画像を押す', async () => {
      const tab = await opened(() => log.locator(`img[data-file-path$="${label}-photo.png"]`).first().click());
      return { tab, inPageViewer: await dialogOpen() > 0 };
    });
    await step('16b 提示カードを開く', async () => {
      const tab = await opened(() => log.locator('.present .present-hover-tools:not(.visualize-tools) button').first().evaluate(button => button.click()));
      return { tab, inPageViewer: await dialogOpen() > 0 };
    });
    await step('19 会話の中の可視化', async () => {
      const frame = page.frameLocator('#log iframe.visualize-frame').first();
      await frame.locator('h1').waitFor();
      // 束の中の画像まで読めるか（会話に残った本文だけで描くと、画像は欠ける）
      await waitUntil(() => frame.locator('img').evaluate(image => image.naturalWidth > 0), 'visualization image', 6_000);
      return (await frame.locator('h1').textContent()).replace(label, 'X');
    });
    await step('19a 可視化を開く', () => opened(() => log.locator('.visualize-open').first().evaluate(button => button.click())));
    await step('19b 可視化の保存した版に切り替える', () => opened(async () => {
      await log.locator('.visualize-menu').first().evaluate(button => button.click());
      await page.locator('[role=menuitem]:visible').filter({ hasText: SAVED }).click();
    }));
    await step('21a ファイルの右クリック', async () => { await link.click({ button: 'right' }); return menuLabels(); });
    await step('21b 可視化のメニュー', async () => { await log.locator('.visualize-menu').first().evaluate(button => button.click()); return menuLabels(); });
    await step('20 作業のダイアログの中のファイルを押す', async () => {
      await row(host.parentId).click();
      await page.locator('#workEntryButton').click();
      const task = page.locator(`#workDialog[open] #workList [data-key="t:${host.taskId}"]`);
      await task.waitFor();
      if (await task.getAttribute('aria-current') !== 'true') await task.click();
      const tab = await opened(() => page.locator(`#workBody a[data-file-path$="${label}-report.html"]`).last().click());
      return { tab: tab && { ...tab, session: undefined }, dialogKept: await page.locator('#workDialog[open]').count() === 1 };
    });
    await step('15b スレッドの HTML のパスを押す', async () => {
      await page.locator('#faceChannels').click();
      await page.locator(`[data-key="c:${host.channelId}"]`).click();
      await page.locator(`#chFeed [data-post-id="${host.threadId}"] .thread-summary`).click();
      const tab = await opened(() => page.locator(`#chThread a[data-file-path$="${label}-report.html"]`).last().click());
      return tab && { ...tab, session: undefined };
    });
  }

  const check = (name, fn) => { try { fn(); console.log(`PASS  ${name}`); } catch (error) { failures.push(name); console.log(`FAIL  ${name}\n      near ${JSON.stringify(results.near[name])}\n      far  ${JSON.stringify(results.far[name])}\n      ${error.message.split('\n')[0]}`); } };
  const tabIn = result => (result && 'tab' in result ? result.tab : result);
  for (const name of Object.keys(results.near).filter(key => !/^(21|19 )/.test(key))) check(name, () => {
    // 2 台とも開かないまま「同じ」で通らないように、手元が別窓で開いたことを先に見る
    assert.equal(tabIn(results.near[name])?.host, 'その会話のホスト', '手元の会話で別窓が開かない');
    assert.deepEqual(results.far[name], results.near[name], '別のホストの会話で結果が違う');
  });
  check('19 会話の中の可視化', () => { assert.equal(results.near['19 会話の中の可視化'], 'CHART X'); assert.equal(results.far['19 会話の中の可視化'], 'CHART X'); });
  check('20 作業のダイアログの中のファイルを押す', () => assert.equal(results.far['20 作業のダイアログの中のファイルを押す'].dialogKept, true, 'ダイアログが閉じた'));
  // 別のホストの PC の画面は動かせないので、その項目だけを出さない。ほかの項目は同じ
  for (const name of ['21a ファイルの右クリック', '21b 可視化のメニュー']) check(name, () => {
    assert.ok(results.near[name].includes(REVEAL), '手元の会話で項目が出ない');
    const osItems = [REVEAL, EXTERNAL, '既定のアプリで開く'];
    assert.deepEqual(results.far[name].filter(text => osItems.includes(text)), [], '押しても断られる項目が出る');
    assert.deepEqual(results.far[name], results.near[name].filter(text => !osItems.includes(text)), 'ほかの項目が違う');
  });
  if (pageErrors.length) { failures.push('page errors'); console.log(`FAIL  画面の例外 ${pageErrors.slice(0, 3).join(' / ')}`); }
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
console.log(failures.length ? `失敗 ${failures.length}: ${failures.join('、')}` : '全て通過');
process.exit(failures.length ? 1 : 0);
