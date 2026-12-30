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
  // 端末の一覧と取り消し、スマホと Plus の停止中の写しを代理で置き換える。
  const marker = crypto.randomUUID().replaceAll('-', '');
  await remote.client.cmd('setApiKey', { provider: 'openrouter', key: marker, label: 'Test' });
  const value = crypto.randomUUID();
  const received = [];
  const muted = new Set();
  const removed = [];
  let devices, selectedEndpoint;
  proxy.answerWith((id, { command, args }) => {
    if (JSON.stringify(args ?? {}).includes(value)) received.push([id, args.op]);
    if (id === remote.hostId) {
      if (command === 'mcpMatrix') return { agents: [], rows: [] };
      if (command === 'listDirs') return { path: args.path || '/work', dirs: args.path ? [] : ['site'] };
      if (command === 'invoke' && args.op === 'browser.listProfiles') return {
        profiles: [{ browser: 'chrome', dir: 'Profile 1', name: '業務用', note: '', allowed: true }],
      };
      if (command === 'backends') return [
        { id: 'fake', label: 'Codex', capabilities: { compatEndpoints: true, nativeShellOff: true } },
        { id: 'copilot', label: 'GitHub Copilot', capabilities: {} },
        { id: 'opencode', label: 'OpenCode', capabilities: {} },
      ];
      if (command === 'providerUsage' || command === 'invoke' && args.op === 'delegation.usageRefresh') {
        const totals = { turns: 2, inputTokens: { value: 3500, measured: 2 }, outputTokens: { value: 780, measured: 2 }, costUsd: { value: 0.18, measured: 2 } };
        const backend = args.backend ?? args.args?.backend;
        if (backend !== 'fake') return { label: backend === 'copilot' ? 'GitHub Copilot' : 'OpenCode', quota: { reason: 'no-login' } };
        return { label: 'Codex', quota: { windows: [{ label: '5h', usedPercent: 32 }] }, local: { fiveHour: totals, sevenDay: totals } };
      }
      if (command === 'authStatus') return { supported: true, installed: args.backend !== 'opencode',
        loggedIn: args.backend === 'fake', expired: args.backend === 'copilot' };
      if (command === 'cliSelectionStatus') return {};
      if (command === 'compatEndpointDefault') {
        selectedEndpoint = args.id;
        return {};
      }
      if (command === 'compatEndpoints') return { endpoints: [{ agent: 'fake', id: 'work', name: '開発用',
        baseUrl: 'https://example.test', kind: 'openai', isDefault: selectedEndpoint === 'work', lastCheck: { ok: true, at: new Date().toISOString() }, label: '開発用' }],
        defaults: { fake: selectedEndpoint } };
    }
    if (command === 'remoteStatus' || command === 'remoteRevoke') {
      if (command === 'remoteRevoke') {
        removed.push({ id, device: args.id });
        if (args.id === 'self') return 'drop-reply';
        devices = devices.filter(d => d.id !== args.id);
      }
      return { enabled: true, selfDeviceId: 'self', devices, revoked: [] };
    }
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
    selectedEndpoint = undefined;
    devices = [
      { id: 'self', name: 'iPhone 17', connected: true, platform: 'desktop', via: 'own' },
      { id: 'phone', name: 'iPhone 17', connected: true, platform: 'ios', via: 'own', agent: { active: 1 } },
    ];
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme, locale: 'ja-JP' });
    page.setDefaultTimeout(10000); // wait: ホストの設定の描画
    page.on('console', msg => { if (msg.text().includes(value)) errors.push('console'); });
    page.on('pageerror', e => errors.push(e.name));
    page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
      if (String(payload).includes(marker) || String(payload).includes(value)) errors.push('unexpected key in reply');
    }));
    await page.addInitScript(multiHostInitScript(fixture) + `
      const bridge = window.plyDesktop.hostConnections;
      const onStatus = bridge.onStatus;
      const watchers = new Set();
      bridge.onStatus = f => { watchers.add(f); const off = onStatus(f); return () => { watchers.delete(f); off(); }; };
      window.revoke = hostId => watchers.forEach(f => f({ hostId, status: { state: 'revoked' } }));
      const openHost = bridge.open;
      window.opens = 0;
      bridge.open = (id, options) => (++window.opens, sessionStorage.testState && id === ${JSON.stringify(remote.hostId)}
        ? Promise.resolve({ ok: false, code: sessionStorage.testState }) : openHost(id, options));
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
      if (host) await button.filter({ hasText: host.name }).waitFor();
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
    // 組織と共有の同意は手元の PC に書く。別の PC（クラウドも）を選んだ状態からは操作できない。
    const consentSwitch = toggle('メンバーにこの PC を使ってもらう');
    const consented = async () => (await local.client.cmd('sharedHostPolicy')).consented;
    for (const away of [remote, cloud]) {
      await go('remote/share', away);
      const line = lane.getByText(new RegExp('メンバーに使ってもらう設定は、' + away.name + ' ?の前で変えます'));
      await line.or(consentSwitch).first().waitFor();
      const offered = await consentSwitch.count();
      if (offered) {
        await consentSwitch.click();
        await page.locator('dialog.confirm-dialog[open] button').last().click();
        await until(consented, 'local consent written');
      }
      assert.deepEqual({ offered, consented: await consented() }, { offered: 0, consented: false });
      assert.equal(await lane.locator('.settings-page-body').getByRole('switch').count(), 0);
      if (away === remote) await shot('12-組織と共有-別の PC');
    }
    await pick(local);
    await consentSwitch.waitFor();
    await shot('13-組織と共有-この PC');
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
        if (host) {
          const input = toggle('↑ キーで前のメッセージを出す');
          await change('local', 'setPref', () => input.click());
          const original = await input.elementHandle();
          await pick(local);
          await button.filter({ hasText: 'この PC' }).waitFor();
          assert.ok(await original.evaluate(node => node.isConnected));
        }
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
      await go('access/browser', host);
      const access = lane.locator('#oaBrowserAccess');
      await access.waitFor();
      if (exercise) await change(side, 'browserAccess', () => access.selectOption('ask'));
      if (host) {
        await lane.locator('.oa-profile-open').click();
        await lane.locator('.oa-name').filter({ hasText: '業務用' }).first().waitFor();
        assert.equal(await lane.locator('.oa-ent [role=switch]').count(), 0);
        await shot('06-操作の権限');
        if (exercise) {
          await access.selectOption('always');
          await page.getByText('会社の PC の操作の権限を広げますか？').waitFor();
          const old = await access.elementHandle();
          await go('access/browser');
          await button.filter({ hasText: 'この PC' }).waitFor();
          assert.ok(!await old.evaluate(el => el.isConnected));
          assert.equal(await page.getByText(/操作の権限を広げますか/).count(), 0);
          assert.equal(await access.inputValue(), 'ask');
        }
      }
      await go('connections/agents', host);
      await lane.locator('#authSec').waitFor();
      if (host) {
        await lane.getByText('インストールは、会社の PC の前で行います').first().waitFor();
        const left = await button.boundingBox();
        const right = await lane.locator('#refreshAgents').boundingBox();
        assert.ok(right.x - left.x - left.width < 25);
        await shot('05-接続先');
        await lane.locator('#authSec .connect').first().click();
        await lane.getByText('開発用', { exact: true }).first().waitFor();
        assert.equal(await lane.locator('[data-act="login"],[data-act="logout"]').count(), 0);
        await change(side, 'compatEndpointDefault', () => lane.getByRole('button', { name: '既定にする' }).first().click());
        assert.equal(selectedEndpoint, 'work');
      } else assert.equal(await lane.getByText('開発用').count(), 0);
      const usageMark = proxy.mark();
      await go('connections/usage', host);
      await lane.locator('#usageCards').waitFor();
      await lane.locator('#refreshUsage').click();
      const refreshed = call => call.args?.op === 'delegation.usageRefresh';
      await until(() => proxy.since(usageMark)[side].some(refreshed), 'usage refresh');
      assert.ok(!proxy.since(usageMark)[host ? 'local' : 'remote'].some(refreshed));
      await until(() => proxy.since(usageMark)[side].some(c => c.command === 'providerUsage'), 'providerUsage');
      if (host) {
        await lane.locator('#usageCards').getByText('Codex', { exact: false }).first().waitFor();
        await shot('05-使用量');
      }
    }
    await go('plugins/instructions', remote);
    await lane.locator('.cx-add').first().waitFor();
    if (exercise) {
      const before = proxy.mark();
      await lane.locator('.cx-add').first().click();
      const form = lane.locator('.ply-form');
      await form.locator('input').first().fill('報告の書き方');
      await form.locator('textarea').fill('結果を先に書く');
      await form.locator('button[type=submit]').click();
      await form.waitFor({ state: 'detached' });
      const writes = c => c.command === 'setPlyInstructions';
      assert.ok(proxy.since(before).remote.some(writes) && !proxy.since(before).local.some(writes));
    }
    await shot('07-プラグイン');
    await go('plugins/mcp/folder/' + encodeURIComponent('/work/site'), remote);
    await lane.getByText('追加・編集・削除は「会社の PC」でします').waitFor();
    await shot('08-フォルダー');
    if (exercise) {
      await lane.locator('.scope-btn').click();
      await page.getByRole('option', { name: /別のフォルダーを選ぶ/ }).click();
      await page.locator('.scope-header-bar-popover .tbtn').filter({ hasText: 'フォルダーを選ぶ' }).click();
      await page.locator('dialog .cbrowse').getByText('site', { exact: true }).click();
      await page.locator('dialog .cbrowse .crumb').filter({ hasText: '/work/site' }).waitFor();
      await page.locator('dialog .cbrowse .btn-primary').click();
      await button.click();
      await lane.getByText('ブラウザーでのログインは、会社の PC の前で行います').waitFor();
      await go('plugins/skills', remote);
      await lane.locator('.cx-add').first().waitFor();
      await go('plugins/hooks', remote);
      await lane.locator('.cx-add').first().waitFor();
      await go('plugins/outside', remote);
      await lane.locator('.plg-copy').first().waitFor();
    }
    await go('secrets', remote);
    const add = lane.locator('.secrets-add').first();
    await add.click();
    const dialog = page.locator('dialog.secrets-dialog, dialog .secrets-dialog').first();
    const save = page.getByRole('button', { name: remote.name + ' に保存' });
    await save.waitFor();
    await shot('09-秘密情報の追加');
    if (exercise) {
      const mark = proxy.mark();
      const password = dialog.locator('input[type=password]');
      await password.fill(value);
      await go('secrets');
      await dialog.waitFor({ state: 'detached' });
      await add.click();
      assert.ok(!(await password.inputValue()));
      await go('secrets', remote);
      await dialog.waitFor({ state: 'detached' });
      await add.click();
      await dialog.locator('input[type=text]').first().fill('EXAMPLE_TOKEN');
      await password.fill(value);
      await save.click();
      await dialog.waitFor({ state: 'detached' });
      await lane.getByText('EXAMPLE_TOKEN', { exact: true }).first().waitFor();
      await lane.locator('.secrets-head:not(.secrets-add)').first().click();
      await dialog.locator('input[type=file]').setInputFiles({ name: '.env', mimeType: 'text/plain', buffer: Buffer.from('EXAMPLE_API_KEY=' + value) });
      await dialog.getByText('EXAMPLE_API_KEY', { exact: true }).waitFor();
      await dialog.locator('.btn-primary').click();
      await dialog.waitFor({ state: 'detached' });
      assert.deepEqual(received, [[remote.hostId, 'secrets.save'], [remote.hostId, 'secrets.import']]);
      assert.ok(!JSON.stringify(proxy.since(mark)).includes(value));
      assert.ok(!JSON.stringify(await page.context().storageState({ indexedDB: true })).includes(value));
      assert.ok(!await page.evaluate(v => [document.documentElement.outerHTML, JSON.stringify(sessionStorage),
        ...Array.from(document.querySelectorAll('input,textarea'), item => item.value)].some(part => part.includes(v)), value));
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
    await go('remote/allow', remote);
    const detach = label => lane.locator('[data-setting-label="' + label + '"] button.btn').last().click();
    await detach('iPhone 17');
    const confirm = lane.locator('.settings-revoke');
    await confirm.getByText(/会社の PC から iPhone 17.*1/).waitFor();
    await shot('10-端末の取り消し');
    await confirm.locator('.btn-primary').click();
    await confirm.waitFor({ state: 'hidden' });
    assert.deepEqual(removed.at(-1), { id: remote.hostId, device: 'phone' });
    await detach('この PC');
    const opens = await page.evaluate(() => window.opens);
    await confirm.locator('.btn-primary').click();
    await until(() => removed.at(-1)?.device === 'self', 'revoke sent');
    await page.evaluate(id => window.revoke(id), remote.hostId);
    await lane.getByText(/取り消されました/).waitFor();
    assert.deepEqual(removed.at(-1), { id: remote.hostId, device: 'self' });
    await go('chat', remote);
    await lane.getByText(/取り消されました/).waitFor();
    assert.equal(await page.evaluate(() => window.opens), opens);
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
