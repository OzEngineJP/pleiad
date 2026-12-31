import assert from 'node:assert/strict';
import '../lib/source-read-guard.cjs';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { startPlusBrowser } from '../lib/plus-browser-fixture.mjs';
import { installFakePlusStoppedRead } from '../lib/fake-plus-stopped-read.mjs';

async function setup(t, role = 'owner') {
  let markDir = '';
  const reply = async body => {
    const last = body.messages.at(-1);
    if (last?.role === 'tool') return 'Tool completed';
    const text = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '');
    const hit = /WRITE-(\w+)/.exec(text);
    if (hit && body.tools?.length) return { tool: { name: 'write_file', args: { filePath: path.join(markDir, hit[1] + '.txt'), content: 'written' } } };
    return 'ok';
  };
  const { app, browser, cloud, plus, tenant, scratch, until } = await startPlusBrowser(t, { locale: 'ja', reply, organization: true, role });
  markDir = path.join(scratch, 'Cloud Host-data');
  let stopped = false, unreadable = false;
  const reads = installFakePlusStoppedRead(plus, { cloud: () => cloud.client, dataDir: () => scratch + '/Cloud Host-data', stopped: () => stopped });
  const page = await browser.newPage({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const base = '/session/cloud-host/' + tenant.id;
  await page.route('**/session/hosts?*', route => route.fulfill({ json: { hosts: [{
    id: cloud.id, publicKey: cloud.publicKey, origin: cloud.origin, kind: 'cloud', mine: true, workspaces: [{ tenantId: tenant.id, kind: 'organization', shared: true }],
    status: stopped ? 'offline' : 'ready',
  }] } }));
  await page.route('**' + base + '/stopped/**', async route => {
    const url = new URL(route.request().url());
    if (unreadable && url.pathname.endsWith('/settings')) return route.fulfill({ status: 503 });
    const r = await fetch(plus.url + url.pathname + url.search, { headers: { authorization: 'Bearer fixture' } });
    await route.fulfill({ status: r.status, json: await r.json() });
  });
  await page.route('**' + base, route => stopped ? route.fulfill({ json: { state: 'stopped' } }) : route.continue());
  await page.route('**' + base + '/wake', route => { stopped = false; route.fulfill({ json: { state: 'running' } }); });
  await page.addInitScript(() => {
    if (location.protocol === 'about:') return;
    localStorage.setItem('pleiad-lang', 'ja');
    localStorage.setItem('pleiad-lang-source', 'explicit');
  });
  const open = async cold => {
    stopped = cold;
    await page.goto('about:blank');
    await page.goto(app + '/?workspace=' + tenant.id);
    await page.locator('#newSession').waitFor();
    await page.waitForTimeout(2500);
    await page.locator('#newSession').click();
    await page.waitForTimeout(1800);
    await page.locator('#modelChip[data-mode]').waitFor();
  };
  const mode = () => page.locator('#modelChip').getAttribute('data-mode');
  const choose = async id => {
    await page.locator('#modelChip').click();
    await page.locator('#modelPop [data-key="nav:mode"]').click();
    await page.locator('#modelPop [data-key="mode:' + id + '"]').click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  };
  const check = async (name, expected = 'default') => {
    const file = path.join(markDir, name + '.txt');
    await until(async () => await mode() === expected, name + ' mode', 10000);
    if (!unreadable && role === 'owner') {
      const label = await page.locator('#modelChip .mk .full').first().textContent();
      assert.match(label, expected === 'bypass' ? /全部許可|Allow all/i : /毎回確認|Ask each time/i, name);
    }
    await page.locator('#prompt').fill('WRITE-' + name);
    assert.equal(await mode(), expected, name + ' at submit');
    await page.locator('#send').click();
    const asking = () => page.getByRole('button', { name: /^許可/ }).count();
    await until(async () => existsSync(file) || (!stopped && await asking() > 0), name, 45000);
    assert.equal(existsSync(file), expected === 'bypass', name);
    assert.equal(await asking() > 0, expected !== 'bypass', name);
    if (expected !== 'bypass') {
      await page.getByRole('button', { name: /^許可/ }).first().click();
      await until(() => existsSync(file), name + ' after approval', 12000);
    }
  };
  const settings = (op, args) => cloud.client.cmd('invoke', { op: 'settings.' + op, args });
  const folder = path.join(scratch, 'Cloud Host-data');
  const scope = { key: 'mode', backend: 'pleiad-agent', scope: 'folder', folder };
  return { page, cloud, until, open, mode, choose, check, settings, folder, scope, reads, isStopped: () => stopped,
    setUnreadable(value) { unreadable = value; }, setDir(dir) { markDir = dir; } };
}

test('Stopped cloud shows the saved routine list without waking', async t => {
  const { page, open, reads, isStopped } = await setup(t);
  const routines = [{ id: 'r_daily', name: 'Daily', paused: true }];
  reads.override = kind => kind === 'lists' ? { state: 'ready', sessions: [], channels: [], bots: [], routines } : undefined;
  await open(true);
  await page.locator('#faceChannels').click();
  await page.locator('#csRoutinesHead .grp-name').click();
  const row = page.locator('#csRoutinesHead + .rows [data-id="r_daily"]');
  await row.getByText('Daily', { exact: true }).waitFor();
  assert.equal(await row.getAttribute('aria-disabled'), 'true');
  assert.ok(await row.getAttribute('title'));
  const add = page.locator('#csRoutinesHead .grp-add');
  assert.ok(await add.isEnabled());
  await add.click();
  await page.locator('#rsName').waitFor();
  assert.ok(isStopped());
  routines.length = 0;
  await open(true);
  await page.locator('#faceChannels').click();
  await page.locator('#csRoutinesHead + .rows').getByText('ルーティンはまだありません', { exact: true }).waitFor();
  assert.ok(isStopped());
});

test('New chat respects folder and host approval settings on a stopped / running cloud', { timeout: 240_000 }, async t => {
  const { page, cloud, until, open, mode, choose, check, settings, folder, scope, setUnreadable } = await setup(t);
  await settings('reset', { key: 'backend', scope: 'host' });
  await open(false);
  await check('unconfigured', 'bypass');
  await open(true);
  await check('coldUnconfigured', 'bypass');
  await settings('set', { key: 'mode', scope: 'host', backend: scope.backend, value: 'bypass' });
  await settings('set', { ...scope, value: 'default' });
  const readMode = () => settings('get', { key: 'mode', scope: 'folder', folder });
  assert.equal((await readMode()).value, 'default');
  await open(false);
  await check('running');
  await settings('set', { key: 'backend', scope: 'host', value: 'pleiad-agent' });
  assert.equal((await readMode()).value, 'default');
  await open(true);
  await check('stopped');
  await settings('reset', scope);
  await open(false);
  assert.equal(await mode(), 'bypass');
  await choose('default');
  await check('picked');
  await until(async () => (await cloud.client.cmd('prefs')).backends?.['pleiad-agent']?.mode === 'default', 'saved mode', 5000);
  await open(true);
  await check('remembered');
  const model = { key: 'model', scope: 'host', backend: scope.backend };
  await settings('set', { ...model, value: 'fixture' });
  await open(true);
  assert.equal(await page.locator('#modelChip').getAttribute('data-value'), 'fixture');
  await page.locator('#modelChip').click();
  await page.locator('#modelPop [data-key="nav:model"]').click();
  await page.locator('#modelPop [data-key="model:fixture"]').click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  // 控えを読んだ後でホストの値を変える。印の付いた行を押した操作もホストに届くこと。
  await settings('reset', model);
  await check('reselectedModel');
  await until(async () => (await cloud.client.cmd('prefs')).backends?.[scope.backend]?.model === 'fixture', 'saved model');
  await open(true);
  await choose('default');
  await settings('set', { key: 'mode', scope: 'host', backend: scope.backend, value: 'bypass' });
  await check('reselected');
  await until(async () => {
    const saved = (await cloud.client.cmd('prefs')).backends?.[scope.backend];
    return saved?.mode === 'default' && saved.model === 'fixture';
  }, 'saved explicit choices', 5000);
  await open(true);
  await choose('bypass');
  await check('changed', 'bypass');
  setUnreadable(true);
  await open(true);
  assert.match(await page.locator('#modelChip').innerText(), /送信後に決定/);
  await check('unreadable');
});

test('Member leaves approval and model to the running host', async t => {
  const { open, page, check, mode, settings, scope, cloud } = await setup(t, 'member');
  await settings('set', { key: 'model', scope: 'host', backend: scope.backend, value: 'fixture' });
  await settings('set', { ...scope, value: 'default' });
  await open(false);
  assert.match(await page.locator('#modelChip').innerText(), /ホストの設定に従う/);
  assert.equal(await page.locator('#modelChip').getAttribute('data-value'), '');
  await page.locator('#modelChip').click();
  assert.match(await page.locator('#modelPop [data-key="nav:mode"]').innerText(), /ホストの設定に従う/);
  await page.keyboard.press('Escape');
  await check('member', '');
  assert.equal(await mode(), 'default');
  // prepareTurn が実際に使うモデルを会話に記録した後で確かめる。
  const sessionId = await page.locator('#groups .row[data-session]').getAttribute('data-session');
  const row = await cloud.client.cmd('invoke', { op: 'sessions.get', args: { sessionId } });
  assert.equal(row.model, 'fixture');
});

test('Member can ask for approval without changing host preferences', async t => {
  const { open, page, choose, check, settings, scope, cloud } = await setup(t, 'member');
  await settings('set', { key: 'mode', scope: 'host', backend: scope.backend, value: 'bypass' });
  await open(false);
  await choose('default');
  assert.match(await page.locator('#modelChip').innerText(), /毎回確認/);
  await check('memberPicked');
  assert.equal((await cloud.client.cmd('prefs')).backends[scope.backend].mode, 'bypass');
});

test('New chat follows repository settings in subfolders and worktrees', { timeout: 120_000 }, async t => {
  const { page, until, open, mode, check, settings, folder, scope, setDir } = await setup(t);
  await settings('set', { key: 'mode', scope: 'host', backend: scope.backend, value: 'bypass' });
  const repo = path.join(folder, 'repo');
  const sub = path.join(repo, 'sub');
  const other = path.join(folder, 'other');
  const tree = path.join(folder, 'tree');
  mkdirSync(sub, { recursive: true });
  mkdirSync(other);
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'core.hooksPath=none', ...args], { windowsHide: true });
  git('init', '-q');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-qm', 'initial');
  git('worktree', 'add', '-q', '--detach', tree);
  await settings('set', { ...scope, folder: repo, value: 'default' });
  await settings('set', { ...scope, folder: other, value: 'bypass' });
  if (process.platform === 'win32') {
    const variant = other.toUpperCase().split(path.sep).join('/') + '/';
    assert.equal((await settings('get', { key: 'mode', scope: 'folder', folder: variant })).source, 'folder');
  }
  const move = async dir => {
    await page.locator('#cwdChip').click();
    const field = page.locator('#cwdPop .cpath');
    await field.fill(dir);
    await field.press('Enter');
    await until(async () => path.resolve(await page.locator('#cwdChip').getAttribute('data-value')) === dir, 'working directory');
    const resolved = await settings('get', { key: 'mode', scope: 'folder', folder: dir });
    assert.equal(path.resolve(resolved.folderKey), dir === other ? other : repo);
    assert.equal(resolved.value, dir === other ? 'bypass' : 'default');
    setDir(dir);
  };
  await open(false);
  await move(other);
  await until(async () => await mode() === 'bypass', 'folder B');
  await move(sub);
  await check('subfolder');
  await open(false);
  await move(tree);
  await check('worktree');
  await open(false);
  await move(repo);
  await until(async () => await mode() === 'default', 'folder A');
  await move(other);
  await check('other', 'bypass');
});
