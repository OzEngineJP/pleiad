// 2 台の会話を同じ画面で開く。Chrome の代わりに各接続から別々の絵と引き継ぎ依頼を送る。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';
import { waitUntil } from '../lib/child-modal-rig.mjs';

const shots = process.argv[2];
const dir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-browser-'));
const desktop = await startDesktopHosts(dir);
let browser, fixture;
try {
  const prefs = { rowsNoticeShown: ['relay'] };
  fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep, prefs }, remoteOptions: [{ join: desktop.join, prefs }] });
  for (const host of [fixture.local, fixture.remote]) await host.client.runTurn({ sessionId: fixture.sharedId, prompt: 'echo:' + host.name });
  const id = fixture.sharedId;
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  page.setDefaultTimeout(10000); // wait: 2 台の起動と会話の読み込み
  const hosts = {}, calls = [], errors = [];
  let localChrome = true;
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/ws**', socket => {
    const key = new URL(socket.url()).searchParams.get('token') === fixture.remote.server.token ? 'B' : 'A';
    const server = socket.connectToServer();
    const send = frame => socket.send(JSON.stringify(frame));
    const event = ev => send({ kind: 'event', event: ev });
    const host = hosts[key] = { send, event };
    server.onMessage(raw => {
      const m = JSON.parse(String(raw));
      // 会話を選び直したときの一覧にも、試験用の Chrome のタブを載せる。
      const reset = host.tab && m.event?.type === 'tab:info' && m.event.reset && m.event.sessionId === id;
      if (reset) m.event.tabs = [host.tab];
      if (m.event?.type === 'waitingCards') host.waiting = m.event;
      if (m.result && typeof m.result === 'object' && 'chromeWindow' in m.result) m.result.chromeWindow = localChrome || key === 'B';
      send(m);
      if (reset && host.human) event({ type: 'tab:holder', sessionId: id, targetId: 'T', holder: 'human', by: 'pc' });
    });
    socket.onMessage(raw => {
      const { command, args, id: requestId } = JSON.parse(String(raw));
      if (!/^(browserScreencast.*|chromeTakeOver|chromeResume|chromePinWindow|chromeNavigate)$/.test(command)) return server.send(raw);
      calls.push({ key, command, args });
      const state = { tabId: 'T', agentTabId: 'T', tabs: 1, list: [{ tabId: 'T', windowId: 1, title: key }] };
      send({ kind: 'response', id: requestId, ok: true, result: command === 'browserScreencast' ? { tabId: 'T', state } : {} });
      if (command === 'chromeTakeOver' || command === 'chromeResume') {
        const human = command === 'chromeTakeOver';
        host.human = human;
        event({ type: 'tab:holder', sessionId: args.sessionId, targetId: 'T', holder: human ? 'human' : 'ai', by: 'pc' });
        event({ type: 'chromeControl', sessionId: args.sessionId, state: human ? 'paused' : 'running', by: args.by });
      }
    });
  });
  await desktop.attach(page);
  // Electron の橋だけを置き換え、窓の中は実際のプレビュー画面を使う。
  const initPreview = () => {
    if (location.pathname !== '/preview-window.html') return;
    const handlers = {};
    const tab = window.opener.videoTab;
    window.previewWindow = new Proxy({
      platform: 'win32',
      ready() {
        window.deliver = message => handlers.onChrome({ tabId: tab.id, message });
        handlers.onAddTab({ tab, activate: true });
      },
      chrome: args => window.opener.videoRequest({ ...args, sessionId: tab.sessionId, hostId: tab.hostId }),
      toPanel: () => window.opener.videoReturn(tab),
    }, { get: (obj, key) => obj[key] ?? (fn => { handlers[key] = fn; }) });
  };
  await page.addInitScript(`${multiHostInitScript(fixture)}
    window.plyDesktop.previewWindows = {
      panelStrip() {},
      onChromeRequest(fn) { window.videoRequest = fn; },
      onReceive(fn) { window.videoReturn = fn; },
      open: async ({ tabs }) => {
        window.videoTab = { ...tabs[0], id: 'video' };
        window.videoWindow = window.open('about:blank');
        return !!window.videoWindow;
      },
      chromeSend({ sessionId, hostId, message }) {
        if (sessionId === window.videoTab.sessionId && hostId === window.videoTab.hostId) window.videoWindow.deliver?.(message);
      },
    };`);
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor();
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  const entry = page.locator('#browserEntry');
  if (shots) await mkdir(shots, { recursive: true });
  for (const key of ['A', 'B', 'B']) {
    if (!localChrome) {
      await page.reload();
      await page.locator('html[data-agent-gate="off"]').waitFor();
    }
    const row = key === 'A' ? '#groups .row[data-session="' + id + '"]' : '[data-remote-session="' + id + '"]';
    await page.locator(row).first().click();
    await page.locator('#thread').getByText((key === 'A' ? 'local' : 'remote-1') + ' shared conversation').first().waitFor();
    const host = hosts[key];
    const called = command => calls.some(c => c.command === command && c.key === key && c.args.sessionId === id);
    const announce = () => {
      hosts[key].event({ type: 'chromeWindow', sessionId: id, windows: 1, operating: true });
      hosts[key].tab = { sessionId: id, targetId: 'T', windowId: 1, title: key, url: 'https://example.test/' + key };
      hosts[key].event({ type: 'tab:info', sessionId: id, reset: true, tabs: [hosts[key].tab] });
    };
    announce();
    const card = { id: 'card-' + key, sessionId: id, kind: 'tool', browserHandoff: { reason: 'login', state: 'waiting', message: '確認 ' + key } };
    host.event({ ...host.waiting, revision: host.waiting.revision + 1, cards: [card] });
    await page.getByText('確認 ' + key, { exact: true }).first().waitFor();
    await entry.locator('.entry-paused').waitFor();
    assert.equal(await entry.getAttribute('aria-label'), 'ブラウザーを開く');
    const operate = page.getByRole('button', { name: key === 'A' ? 'Chrome で操作する' : 'この端末で操作する', exact: true }).last();
    await operate.waitFor();
    if (shots) await page.screenshot({ path: shots + '/' + key + '-card.png' });
    await operate.click();
    await waitUntil(() => called('chromeTakeOver'), key + ' 引き継ぎ');
    if (key === 'A') await entry.click();
    else assert.equal(calls.find(c => c.command === 'chromeTakeOver' && c.key === key).args.by, 'device');
    await waitUntil(() => called('browserScreencast'), key + ' 配信開始');
    const data = await page.evaluate(label => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = label === 'A' ? '#245' : '#365';
      ctx.fillRect(0, 0, 640, 360);
      ctx.font = '48px sans-serif';
      ctx.fillStyle = 'white';
      ctx.fillText('Chrome ' + label, 180, 180);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    }, key);
    const frame = { kind: 'screencast', source: 'chrome', type: 'frame', sessionId: id, seq: 1, data, metadata: { deviceWidth: 640, deviceHeight: 360 } };
    host.send(frame);
    const img = page.locator('.cp-frame').first();
    await waitUntil(() => called('browserScreencastAck'), key + ' 受信確認');
    host.send({ ...frame, sessionId: 'unrelated', seq: 2 });
    hosts[key === 'A' ? 'B' : 'A'].send({ ...frame, seq: 3, data: 'invalid' });
    host.event({ type: 'tab:holder', sessionId: id, targetId: 'T', holder: 'human', by: 'pc' });
    await page.locator('.cp-screen').click();
    await waitUntil(() => called('browserScreencastInput'), key + ' 入力', 5000);
    assert.ok((await img.getAttribute('src')).endsWith(data));
    if (shots) await page.screenshot({ path: shots + '/' + key + '.png' });
    await page.locator('#filePreview').getByRole('button', { name: '再読み込み', exact: true }).first().click();
    await waitUntil(() => called('chromeNavigate'), key + ' 再読み込み');
    assert.equal(calls.find(c => c.command === 'chromeNavigate').args.action, 'reload');

    const hidden = (value, viewer = page) => viewer.evaluate(hide => {
      if (hide) Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      else delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    }, value);
    await hidden(true);
    await waitUntil(() => called('browserScreencastStop'), key + ' 非表示で停止');
    host.send({ ...frame, seq: 5 });
    const count = command => calls.filter(c => c.command === command).length;
    const starts = count('browserScreencast');
    await hidden(false);
    await waitUntil(() => count('browserScreencast') > starts, key + ' 表示で再開');
    // 別端末も同じ静止画を見ていて、配信再開後に新しい画像が来ない場合。
    assert.ok((await img.getAttribute('src'))?.endsWith(data));
    const inputs = count('browserScreencastInput');
    await page.locator('.cp-screen').click();
    await waitUntil(() => count('browserScreencastInput') > inputs, key + ' 復帰後の入力', 5000);
    assert.equal(count('chromeTakeOver'), 1);
    assert.equal(count('chromeResume'), 0);
    await page.getByRole('button', { name: 'AI に戻す', exact: true }).first().click();
    await waitUntil(() => called('chromeResume'), key + ' AI に戻す');
    if (localChrome) {
      const popup = page.waitForEvent('popup');
      const started = count('browserScreencast');
      await page.locator('.bu-open-window:visible').first().click();
      const win = await popup;
      win.on('pageerror', error => errors.push(error.message));
      win.setDefaultTimeout(10000); // wait: プレビュー画面の起動
      assert.equal(await page.evaluate(() => window.videoTab.hostId), key === 'A' ? undefined : fixture.remote.hostId);
      await win.addInitScript(initPreview);
      await win.goto(fixture.url.replace('/?', '/preview-window.html?'));
      await waitUntil(() => count('browserScreencast') > started, key + ' 別窓で開始', 4000);
      host.send(frame);
      const screen = win.locator('.pw-chrome-screen');
      await screen.locator('img[src]').waitFor();
      hosts[key === 'A' ? 'B' : 'A'].send({ ...frame, seq: 3, data: 'invalid' });
      if (key === 'B') {
        await page.locator('#groups .row[data-session="' + id + '"]').first().click();
        await page.locator('#thread').getByText('local shared conversation').first().waitFor();
        hosts.A.event({ type: 'tab:holder', sessionId: id, targetId: 'T', holder: 'human' });
        hosts.A.event({ type: 'tab:info', sessionId: id, targetId: 'T', title: 'A', url: 'https://example.test/A' });
      }
      await win.locator('.b2-control[data-mode="ai"] button:visible').first().click();
      await waitUntil(() => count('chromeTakeOver') === 2, key + ' 窓で引き継ぎ');
      await win.locator('.b2-control[data-mode="human"]').waitFor({ state: 'attached' });
      assert.ok((await screen.locator('img').first().getAttribute('src')).endsWith(data));
      if (shots) await win.screenshot({ path: shots + '/' + key + '-window.png' });
      const paused = count('browserScreencastStop'), watching = count('browserScreencast');
      await hidden(true, win);
      await waitUntil(() => count('browserScreencastStop') > paused, key + ' 窓を隠したら停止');
      await hidden(false, win);
      await waitUntil(() => count('browserScreencast') > watching, key + ' 窓の映像を再開');
      assert.ok((await screen.locator('img').first().getAttribute('src')).endsWith(data));
      const before = count('browserScreencastInput');
      await screen.click();
      await waitUntil(() => count('browserScreencastInput') > before, key + ' 窓で入力');
      if (key === 'B') {
        await page.locator(row).first().click();
        await page.locator('#thread').getByText('remote-1 shared conversation').first().waitFor();
        assert.equal(await win.locator('.pw-chrome-address').inputValue(), 'https://example.test/B');
        const watching = count('browserScreencast');
        await fixture.proxy.whileDisconnected(fixture.remote.hostId, async () => {
          await screen.locator('.pw-chrome-veil.stale').waitFor();
          assert.equal(await screen.getAttribute('data-ended'), null);
          await win.locator('.b2-control[data-mode="human"]').waitFor({ state: 'attached' });
          assert.ok((await screen.locator('img').first().getAttribute('src')).endsWith(data));
          assert.equal(await win.locator('.pw-chrome-address').inputValue(), 'https://example.test/B');
          if (shots) await win.screenshot({ path: shots + '/B-disconnected.png' });
        });
        await waitUntil(() => count('browserScreencast') > watching, 'B 再接続', 15000);
        announce();
        hosts.B.send(frame);
        await screen.locator('.pw-chrome-veil.stale').waitFor({ state: 'hidden' });
        assert.equal(await screen.getAttribute('data-ended'), null);
      }
      const moved = count('browserScreencast');
      await win.evaluate(() => window.previewWindow.toPanel('video'));
      await win.close();
      await waitUntil(() => count('browserScreencast') > moved, key + ' パネルに戻す', 5000);
      hosts[key].send(frame);
      await page.locator('.cp-screen:visible img[src]').first().waitFor();
    }
    const stops = count('browserScreencastStop');
    if (!localChrome) {
      // パネルを開いたまま、同じ番号の手元の会話へ移る。停止は移る前のホストへ送る。
      await page.locator('#groups .row[data-session="' + id + '"]').first().click();
      await page.locator('#thread').getByText('local shared conversation').first().waitFor();
    } else await page.locator('#filePreview .bu-panel-close:visible').first().click();
    await waitUntil(() => count('browserScreencastStop') > stops, key + ' 配信停止');
    hosts[key].send({ ...frame, seq: 4 });
    hosts[key].event({ ...host.waiting, revision: host.waiting.revision + 2, cards: [] });
    await page.getByText('確認 ' + key, { exact: true }).first().waitFor({ state: 'hidden' });
    if (!localChrome) await page.locator('#browserEntry[aria-label="パネルを開く"]').waitFor();
    assert.ok(calls.every(c => c.key === key && c.args.sessionId === id && (!c.args.seq || c.args.seq === 1)));
    calls.length = 0;
    console.log(key, 'OK', { localChrome });
    if (key === 'B') localChrome = false;
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
