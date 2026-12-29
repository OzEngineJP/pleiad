import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { stoppedSettingKey } from '../../web/stopped-settings-key.mjs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const shots = process.env.PLEIAD_PARITY_SHOTS;
const prefs = { rowsNoticeShown: ['relay'] };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, label) {
  const end = Date.now() + 12000; // wait: 代理を通った保存の反映
  while (Date.now() < end) {
    if (await test()) return;
    await delay(80);
  }
  throw new Error(label);
}

let fixture, browser;
try {
  fixture = await startMultiHostScreenFixture({ localOptions: { prefs }, remoteCount: 2, remoteOptions: [
    { prefs, name: '会社の PC' }, { prefs, name: 'クラウド', cloud: { tenantId: 'test', startAs: 'stopped' } },
  ] });
  const { local, remote, proxy, remotes: [, cloud] } = fixture;
  // 実機のスマホと Plus の停止中の写しだけを代理で置き換える。
  const marker = crypto.randomUUID().replaceAll('-', '');
  await remote.client.cmd('setApiKey', { provider: 'openrouter', key: marker, label: 'Test' });
  const muted = new Set();
  proxy.answerWith((id, { command, args }) => {
    if (command === 'notifyStatus' || command === 'setNotifyDevice') {
      if (command === 'setNotifyDevice') args.muted ? muted.add(id) : muted.delete(id);
      return { pc: { done: true }, relayConnected: true, devices: [{ id: 'phone', name: 'iPhone 17',
        notify: { registered: true, enabled: true, muted: muted.has(id) } }] };
    }
    if (command === 'plusCloudStoppedRead' && args.kind === 'settings') return { state: 'ready', entries: {
       [stoppedSettingKey('settings.get', { key: 'botEnabled' })]: { result: { value: false } },
    } };
  });
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const errors = [];
  const cases = shots ? [1280, 390].flatMap(width => ['light','dark'].map(theme => ({ width, theme }))) : [{ width: 1280, theme: 'light' }];
  for (const { width, theme } of cases) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme, locale: 'ja-JP' });
    page.setDefaultTimeout(10000); // wait: ホストの設定の描画
    page.on('pageerror', e => errors.push(e.name));
    page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
      if (String(payload).includes(marker)) errors.push('unexpected key in reply');
    }));
    await page.addInitScript(multiHostInitScript(fixture) + `
      const bridge = window.plyDesktop.hostConnections;
      const openHost = bridge.open;
      bridge.open = (id, options) => sessionStorage.testState && id === ${JSON.stringify(remote.hostId)}
        ? Promise.resolve({ ok: false, code: sessionStorage.testState }) : openHost(id, options);
    `);
    await page.addInitScript(theme => {
      localStorage.setItem('theme', theme);
      localStorage.setItem('pleiad-theme', theme);
    }, theme);
    await page.goto(fixture.url);
    await page.locator('html[data-agent-gate="off"]').waitFor();
    const later = page.getByRole('button', { name: 'あとで', exact: true });
    if (await later.isVisible()) await later.click();
    const lane = page.locator('.settings-lane');
    const button = lane.locator('.settings-host');
    const toggle = name => lane.getByRole('switch', { name, exact: true });
    const bot = toggle('bot を使う');
    const go = async (name, host) => {
      await page.evaluate(hash => { location.hash = hash; }, '#pleiad/settings/' + (host ? 'host/' + host.hostId + '/' : '') + name);
      await lane.locator('[data-page="' + name.split('/')[0] + '"]').waitFor({ state: 'attached' });
      if (host && !name.startsWith('access')) await button.filter({ hasText: host.name }).waitFor();
    };
    async function shot(name) {
      assert.ok(!(await lane.innerHTML()).includes(marker));
      if (!shots) return;
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      await delay(350); // wait: 切り替え後の描画
      await page.screenshot({ path: path.join(shots, name + '-' + width + '-' + theme + '.png'), animations: 'disabled' });
    }
    const pick = async host => {
      await button.click();
      await page.locator('.settings-host-menu input[value="' + host.hostId + '"]').click();
    };
    muted.clear();
    const exercise = width === 1280 && theme === 'light';
    await go('chat');
    await button.click();
    await page.locator('.settings-host-menu input').nth(1).waitFor();
    const menu = page.locator('.settings-host-menu');
    await menu.getByText('オンライン', { exact: true }).first().waitFor();
    assert.equal(await page.evaluate(id => window.__cloudHosts.wakes(id), cloud.hostId), 0);
    await shot('01-選ぶ');
    await page.locator('.settings-host-menu input[value="' + remote.hostId + '"]').click();
    await button.filter({ hasText: remote.name }).waitFor();
    assert.ok(page.url().endsWith('#pleiad/settings/host/' + remote.hostId + '/chat'));
    if (exercise) {
      await page.evaluate(hash => { location.hash = hash; }, '#pleiad/chats/' + remote.hostId + '/' + fixture.sharedId);
      await page.getByText('remote-1 shared conversation', { exact: false }).last().waitFor();
      await page.locator('#settings').click();
      await page.locator('#generalTab').click();
      await button.filter({ hasText: remote.name }).waitFor();
      await pick(local);
      await page.locator('#backToChat').click();

      await page.locator('#settings').click();
      await page.locator('#generalTab').click();
      await button.filter({ hasText: remote.name }).waitFor();
      await page.locator('#voiceTab').click();
      await button.filter({ hasText: remote.name }).waitFor();
      await page.reload();
      await button.filter({ hasText: remote.name }).waitFor();
    }
    const change = async (side, command, act) => {
      const key = ['voice', 'botEnabled', 'compaction.auto', 'delegationRouting', 'browserAccess'].includes(command) ? command : null;
      const read = async host => {
        if (command === 'setNotifyDevice') return muted.has(host === local ? 'local' : host.hostId);
        if (!key) return undefined;
        const reply = await host.client.cmd('invoke', { op: 'settings.get', args: { key, scope: 'host' } });
        return JSON.stringify(reply.value);
      };
      const [selected, other] = side === 'local' ? [local, remote] : [remote, local];
      const before = await read(selected);
      const untouched = await read(other);
      const mark = proxy.mark();
      await act();
      const writes = call => (call.args?.op === 'settings.set' ? call.args.args.key : call.command) === command;
      await until(() => proxy.since(mark)[side].some(writes), command);
      if (before !== undefined) await until(async () => (await read(selected)) !== before, command + ' saved');
      assert.ok(await read(other) === untouched, command + ' isolated');
      assert.ok(!proxy.since(mark)[side === 'local' ? 'remote' : 'local'].some(writes));
    };
    for (const host of exercise ? [undefined, remote] : [remote]) {
      const side = host ? 'remote' : 'local';
      await go('general', host);
      await bot.waitFor();
      if (host) await shot('03-一般');
      if (exercise) {
        await change(side, 'botEnabled', () => bot.click());
        if (host) await change('local', 'setPref', () => toggle('↑ キーで前のメッセージを出す').click());
      }
      await go('notify', host);
      const phone = lane.locator('[data-setting-label="iPhone 17"] [role=switch]');
      await phone.waitFor();
      if (host) {
        await lane.getByText('スマホの追加は、会社の PC で行います').waitFor();
        const right = el => el.evaluate(node => node.getBoundingClientRect().right);
        assert.ok(Math.abs(await right(button) - await right(phone)) < 1);
        await shot('04-通知');
      }
      if (exercise) {
        await change(side, 'setNotifyDevice', () => phone.click());
        if (host) await change('local', 'setNotifyPc', () => lane.locator('[role=switch]').first().click());
      }
      await go('voice', host);
      const language = lane.locator('.vc-models select').first();
      await language.waitFor();
      if (host) {
        await lane.getByText('Pleiad Plus へのログインは、会社の PC で行います').waitFor();
        await shot('音声');
      }
      if (exercise) await change(side, 'voice', () => language.selectOption('en'));
      await go('chat', host);
      const compact = toggle('自動で圧縮する');
      await compact.waitFor();
      if (host) await shot('02-チャット');
      if (exercise) await change(side, 'compaction.auto', () => compact.click());
      await go('delegation/detail', host);
      const delegate = toggle('委譲先を自動で選ぶ');
      await delegate.waitFor();
      if (host) await shot('委譲');
      if (exercise) await change(side, 'delegationRouting', () => delegate.click());
    }
    if (exercise) {
      await go('access/browser', remote);
      assert.equal(await button.count(), 0);
      await change('local', 'browserAccess', () => lane.locator('#oaBrowserAccess').selectOption('ask'));
      await go('general', remote);
      await bot.waitFor();
      await proxy.whileDisconnected(remote.hostId, async () => {
        await lane.getByText('つなぎ直しています').waitFor();
        assert.equal(await lane.locator('[inert] [role=switch]').count(), 1);
      });
      await go('chat', remote);
      await toggle('自動で圧縮する').waitFor();
      await pick(local);
      await button.filter({ hasText: 'この PC' }).waitFor();
      await page.goBack();
      await button.filter({ hasText: remote.name }).waitFor();
      await page.goForward();
      await button.filter({ hasText: 'この PC' }).waitFor();
    }
    await cloud.client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: false } });
    await go('general', cloud);
    await until(async () => (await bot.getAttribute('aria-checked')) === 'false' && await bot.isEnabled(), 'cloud read');
    assert.equal(await page.evaluate(id => window.__cloudHosts.wakes(id), cloud.hostId), 0);
    await shot('12-停止中');
    await bot.click();
    await lane.getByText('クラウドを起動しています').waitFor();
    await shot('13-保存待ち');
    await pick(local);
    await lane.getByText('見る', { exact: true }).waitFor();
    {
      await button.click();
      const saving = menu.getByText('起動しています · 変更 1 件を保存しています');
      await saving.waitFor();
      assert.equal(await saving.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length;
      }), 1);
      await shot('14-別のホスト');
      await page.keyboard.press('Escape');
    }
    await lane.getByText('見る', { exact: true }).click();
    await button.filter({ hasText: cloud.name }).waitFor();
    await page.evaluate(id => window.__cloudHosts.ready(id), cloud.hostId);
    await until(async () => (await cloud.client.cmd('invoke', { op: 'settings.get', args: { key: 'botEnabled' } })).value, 'cloud save');
    await go('chat', remote);
    for (const [code, text] of [['offline', '会社の PC はオフラインです'], ['update', '会社の PC の Pleiad を更新すると使えます']]) {
      await page.evaluate(code => { sessionStorage.testState = code; }, code);
      await page.reload();
      await lane.getByText(text).waitFor();
      assert.equal(await lane.locator('.settings-page-body .setting-row').count(), 0);
      if (code === 'offline') await shot('11-オフライン');
    }
    await page.close();
  }
  assert.equal(errors.length, 0);
  console.log('DONE');
} finally {
  await browser?.close();
  await fixture?.close();
}
