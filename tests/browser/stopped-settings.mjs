import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startPlusBrowser } from '../lib/plus-browser-fixture.mjs';
import { installFakePlusStoppedRead } from '../lib/fake-plus-stopped-read.mjs';

test('settings on a stopped personal cloud', { timeout: 150_000 }, async t => {
  const { app, browser, cloud, plus, tenant, scratch, until } = await startPlusBrowser(t, { locale: 'ja' });
  let stopped = true;
  const reads = installFakePlusStoppedRead(plus, { cloud: () => cloud.client, dataDir: () => scratch + '/Cloud Host-data', stopped: () => stopped });
  await cloud.client.cmd('notifyStatus');
  await cloud.client.cmd('invoke', { op: 'agents.authStatus', args: { backend: 'pleiad-agent' } });
  await cloud.client.cmd('invoke', { op: 'voice.status', args: {} });
  const page = await browser.newPage({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(8000);
  const wakes = [];
  const path = '/session/cloud-host/' + tenant.id;
  // Plus の停止・起動の返答だけを制御する。起動後は実際の中継とクラウドに接続する。
  await page.route('**/session/hosts?*', route => route.fulfill({ json: { hosts: [{
    id: cloud.id, publicKey: cloud.publicKey, origin: cloud.origin, kind: 'cloud', mine: true,
    status: stopped ? 'offline' : 'ready',
  }] } }));
  await page.route('**' + path + '/stopped/**', async route => {
    const url = new URL(route.request().url());
    const r = await fetch(plus.url + url.pathname + url.search, { headers: { authorization: 'Bearer fixture' } });
    const json = await r.json();
    await route.fulfill({ status: r.status, json });
  });
  await page.route('**' + path, route => stopped ? route.fulfill({ json: { state: 'stopped' } }) : route.continue());
  await page.route('**' + path + '/wake', route => { wakes.push(route); });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    if (location.protocol === 'about:') return;
    localStorage.setItem('pleiad-lang', 'ja');
    localStorage.setItem('pleiad-lang-source', 'explicit');
    window.toasts = [];
    new MutationObserver(() => {
      const text = document.querySelector('.file-toast-text')?.textContent;
      if (text && !window.toasts.includes(text)) window.toasts.push(text);
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  // id は設定のページか「ページ/タブ」（web/frame-settings.mjs）
  const section = id => {
    const [name, tab] = id.split('/');
    return page.locator('.settings-page-body[data-page="' + name + '"]' + (tab ? '[data-tab="' + tab + '"]' : ''));
  };
  const textWithoutReleaseNotes = locator => locator.evaluate(node => {
    const notes = [...node.querySelectorAll('.rn-group')];
    const displays = notes.map(x => x.style.display);
    try {
      for (const x of notes) x.style.display = 'none';
      return node.innerText;
    } finally {
      notes.forEach((x, index) => { x.style.display = displays[index]; });
    }
  });
  const go = async id => {
    await page.evaluate(id => location.hash = '#pleiad/settings/' + id, id);
    await section(id).waitFor();
    await page.waitForTimeout(350);
  };
  const start = async (saved = true) => {
    stopped = true;
    await page.goto('about:blank');
    await page.goto(app + '/?workspace=' + tenant.id + '#pleiad/settings/connections/usage');
    await section('connections/usage').waitFor();
    await page.locator('.pc-handoff-title').waitFor({ state: 'hidden' });
    await (saved ? page.locator('.usage-refresh').getByText(/に取得/) : page.locator('#usageCards').getByText('取り直す')).waitFor();
  };
  const wake = async (n, ok) => {
    const route = await until(() => wakes[n], 'wake ' + n, 6000);
    stopped = !ok;
    await route.fulfill({ json: ok ? { state: 'running' } : { state: 'unavailable', reason: 'capacity' } });
  };
  await start(false);
  assert.deepEqual(await page.evaluate(() => window.toasts), []);
  await cloud.client.cmd('providerUsage', { backend: 'pleiad-agent' });
  await start();
  await go('connections/agents');
  await section('connections/agents').getByText(/最後に確認した日時/).waitFor();
  assert.equal(await section('connections/agents').locator('[role=alert]:visible, .auth-note:visible').count(), 0);
  for (const id of ['general', 'voice', 'connections/agents', 'connections/usage', 'chat',
    'delegation/candidates', 'delegation/kinds', 'delegation/detail', 'access/browser',
    'plugins/instructions', 'plugins/skills', 'plugins/mcp', 'plugins/hooks',
    'secrets', 'profile', 'workspace', 'data', 'about', 'notify']) {
    await go(id);
    const text = await textWithoutReleaseNotes(section(id));
    if (id === 'notify' || id === 'voice') assert.doesNotMatch(text, /最後に確認した日時/);
    assert.doesNotMatch(text, /NO_HOST|できませんでした|取得に失敗|返事がありません/);
    assert.equal(await section(id).locator('table:visible:not(:has(tbody tr))').count(), 0);
  }
  assert.equal(wakes.length, 0);
  assert.deepEqual(await page.evaluate(() => window.toasts), []);
  assert.ok(reads.calls.some(x => x.kind === 'settings'));

  const switches = page.locator('[data-page=notify] .setting-section:first-child [role=switch]');
  const rows = page.locator('[data-page=notify] .setting-section:first-child .setting-row');
  const rects = () => rows.evaluateAll(items => items.map(x => x.getBoundingClientRect().toJSON()));
  const before = await rects();
  assert.equal(before.length, 3);
  const from = cloud.client.events.length;
  for (let i = 0; i < 3; i++) {
    await switches.nth(i).click();
    assert.equal(await switches.nth(i).getAttribute('aria-checked'), 'false');
    assert.equal(await switches.nth(i).getAttribute('aria-busy'), 'true');
  }
  assert.deepEqual(await rects(), before);
  await wake(0, true);
  await page.locator('[data-page=notify] .setting-section:first-child [role=switch][aria-checked=false]:not([aria-busy=true])').nth(2).waitFor();
  assert.deepEqual(await rects(), before);
  const events = cloud.client.events.slice(from).filter(e => e.type === 'notifyStatus').map(e => e.status.pc);
  const values = events.map(p => [p.done, p.reply, p.failed].map(Number).join(''));
  assert.deepEqual(values.filter((v, i) => v !== values[i - 1] && (i || v !== '111')), ['011', '001', '000']);
  assert.equal(wakes.length, 1);
  assert.equal((await cloud.client.cmd('notifyStatus')).pc.failed, false);
  // 別の画面での変更も、再接続した画面に届く。
  await cloud.client.cmd('setNotifyPc', { reply: true });
  await page.locator('[data-page=notify] .setting-section:first-child [role=switch][aria-checked=true]').waitFor();

  await start();
  await go('notify');
  await switches.first().click();
  await wake(1, false);
  const retry = page.locator('[data-page=notify] .setting-section:first-child small[role=alert] button');
  await retry.waitFor();
  assert.match(await retry.locator('..').innerText(), /保存できませんでした：いまクラウドのホストを起動できません\s*もう一度/);
  assert.equal(await switches.first().getAttribute('aria-checked'), 'false');
  assert.equal(await page.getByText(/いまクラウドのホストを起動できません/).count(), 1);
  await retry.click();
  await wake(2, true);
  await until(async () => (await cloud.client.cmd('notifyStatus')).pc.done, 'retry saved');

  await start();
  await go('plugins/instructions');
  await section('plugins/instructions').locator('.cx-add').first().click();
  await page.locator('.ply-form input').first().fill('Fixture instruction');
  await page.locator('.ply-form textarea').fill('Keep this draft');
  await page.locator('.ply-form button[type=submit]').click();
  await go('secrets');
  await page.locator('.settings-lane .secrets-add').first().click();
  const dialog = page.locator('.secrets-dialog');
  await dialog.locator('input[type=text]').first().fill('TEST_DRAFT');
  await dialog.locator('input[type=password]').fill('dummy draft');
  await dialog.locator('select').nth(1).selectOption('host');
  await dialog.getByRole('button', { name: '追加', exact: true }).click();
  const failedWake = await until(() => wakes[3], 'wake for additions');
  await failedWake.abort('failed');
  const again = id => section(id).locator('small[role=alert] button').first();
  await again('secrets').click();
  await go('plugins/instructions');
  await again('plugins/instructions').click();
  await wake(4, true);
  await until(async () => JSON.stringify(await cloud.client.cmd('plyInstructions')).includes('Keep this draft'), 'saved instruction');
  await until(async () => JSON.stringify(await cloud.client.cmd('invoke', { op: 'secrets.list', args: {} })).includes('TEST_DRAFT'), 'saved secret');
  assert.equal(wakes.length, 5);

  // 停止中もクラウドの列だけを出し、行全体の入切とは別に保存する。
  await start();
  await go('plugins/instructions');
  const row = section('plugins/instructions').locator('.cx-row').filter({ hasText: 'Fixture instruction' });
  const chip = row.locator('.cx-ags [data-agent]');
  await chip.waitFor();
  assert.equal(await chip.getAttribute('data-agent'), 'pleiad-agent');
  assert.equal(await chip.getAttribute('aria-pressed'), 'true');
  const instruction = async () => (await cloud.client.cmd('plyInstructions')).items.find(i => i.name === 'Fixture instruction');
  await chip.click();
  assert.equal(await chip.getAttribute('aria-busy'), 'true');
  assert.equal(await chip.getAttribute('aria-pressed'), 'false');
  assert.deepEqual((await instruction()).agents, ['pleiad-agent']);
  await wake(5, true);
  await until(async () => (await instruction()).agents.length === 0, 'saved Pleiad Agent switch');
  assert.equal((await instruction()).on, true);
  await row.locator('[data-agent="pleiad-agent"][aria-pressed=false]:not([aria-busy=true])').waitFor();
  assert.equal(wakes.length, 6);

  // bot の電源も、止まっている間に保存値が出て、失敗の理由と「もう一度」を行に出す。
  const botOn = async () => (await cloud.client.cmd('invoke', { op: 'settings.get', args: { key: 'botEnabled' } })).value;
  await cloud.client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
  await start();
  await go('general');
  const bot = section('general').getByRole('switch', { name: 'bot を使う' });
  await until(async () => await bot.isEnabled() && await bot.getAttribute('aria-checked') === 'true', 'saved bot power on a stopped cloud');
  await bot.click();
  assert.equal(await bot.getAttribute('aria-busy'), 'true');
  assert.equal(await bot.getAttribute('aria-checked'), 'false');
  await wake(6, false);
  await again('general').waitFor();
  assert.equal(await section('general').locator('[role=alert]').count(), 1);
  assert.equal(await bot.getAttribute('aria-checked'), 'true');
  await again('general').click();
  await wake(7, true);
  await until(async () => await botOn() === false, 'saved bot power');
  await until(async () => await bot.getAttribute('aria-busy') !== 'true' && await bot.getAttribute('aria-checked') === 'false', 'bot power shown after the wake');
  assert.deepEqual(errors, []);
});
