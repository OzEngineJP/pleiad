// 設定 › 接続先 › エージェントで別の PC を選んでいる間は、アカウントのログインの操作を出さない（相手の前でだけ行う）。
// ログインの要らない操作は使え、手元では今までどおり出る。別の PC の一覧は、変わった便りで読み直す。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const shots = process.env.PLEIAD_PARITY_SHOTS;
const prefs = { rowsNoticeShown: ['relay'] };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, label) {
  const end = Date.now() + 10000; // wait: 代理を通った命令と描き直し
  while (Date.now() < end) {
    if (await test()) return;
    await delay(50);
  }
  throw new Error(label);
}

// 手元とほかの PC に同じ中身を返し、画面の違いを宛先だけにする
const seed = () => ({
  claude: [{ id: 'a1', name: '仕事', usageLogin: false }, { id: 'a2', name: '予備', usageLogin: true, usageExpired: true },
    { id: 'a3', name: '個人', usageLogin: true }],
  codex: [{ id: 'c1', name: '個人', hasCredential: false }, { id: 'c2', name: '仕事', hasCredential: true, label: 'b@example.test' }],
  copilot: [{ id: 'p1', name: '会社', hasCredential: false }],
});
const data = {};
const BACKENDS = [
  { id: 'claude', label: 'Claude Code', capabilities: { accounts: 'token', compatEndpoints: true } },
  { id: 'codex', label: 'Codex', capabilities: { accounts: 'agent', compatEndpoints: true } },
  { id: 'copilot', label: 'GitHub Copilot', capabilities: { accounts: 'agent' } },
];
const LOGIN = call => call.command === 'claudeLoginStart' || ['accounts.login', 'accounts.create'].includes(call.args?.op);

let fixture, browser;
try {
  fixture = await startMultiHostScreenFixture({ localOptions: { prefs }, remoteOptions: [{ prefs, name: '会社の PC' }] });
  const { remote, proxy } = fixture;
  proxy.answerWith((id, { command, args }) => {
    const side = id === remote.hostId ? 'remote' : 'local';
    const lists = data[side];
    if (command === 'backends') return BACKENDS;
    // Copilot は CLI の状態が確かめられていない（行は未ログインと言わないので、理由は開いた中のアカウントに付く）
    if (command === 'authStatus') return args.backend === 'copilot' ? { supported: true, installed: true, loggedIn: false, unconfirmed: true }
      : { supported: true, installed: true, loggedIn: true, account: 'a@example.test' };
    if (command === 'cliSelectionStatus') return {};
    if (command === 'compatEndpoints') return { endpoints: [], defaults: {} };
    if (command === 'compatEndpointDefault') return {};
    if (command === 'claudeAccounts') return { accounts: lists.claude };
    if (command === 'claudeLoginStart') return { loginId: 'L1' };
    if (command === 'claudeLoginCancel') return {};
    if (command === 'saveClaudeAccount') { lists.claude = lists.claude.map(a => a.id === args.id ? { ...a, name: args.name } : a); return {}; }
    if (command === 'deleteClaudeAccount') { lists.claude = lists.claude.filter(a => a.id !== args.id); return {}; }
    if (command !== 'invoke') return undefined;
    const input = args.args;
    if (args.op === 'accounts.list') return { accounts: lists[input.backend] ?? [] };
    if (args.op === 'accounts.rename') {
      for (const key of ['codex', 'copilot']) lists[key] = lists[key].map(a => a.id === input.id ? { ...a, name: input.name } : a);
      return {};
    }
    if (args.op === 'accounts.remove') { for (const key of ['codex', 'copilot']) lists[key] = lists[key].filter(a => a.id !== input.id); return {}; }
    if (args.op === 'accounts.login') return 'drop-reply';
    if (args.op === 'accounts.cancel') return {};
    return undefined;
  });

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const errors = [];
  const cases = shots ? [1280, 390].flatMap(width => ['light', 'dark'].map(theme => ({ width, theme }))) : [{ width: 1280, theme: 'light' }];
  for (const { width, theme } of cases) {
    data.local = seed();
    data.remote = seed();
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme, locale: 'ja-JP' });
    page.setDefaultTimeout(10000); // wait: ホストの設定の描画
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(multiHostInitScript(fixture));
    await page.addInitScript(theme => {
      localStorage.setItem('theme', theme);
      localStorage.setItem('pleiad-theme', theme);
    }, theme);
    await page.goto(fixture.url);
    await page.locator('html[data-agent-gate="off"]').waitFor();
    const later = page.getByRole('button', { name: 'あとで', exact: true });
    if (await later.isVisible()) await later.click();
    const lane = page.locator('.settings-lane');
    const card = id => lane.locator('.agent-card[data-agent="' + id + '"]');
    const go = async host => {
      await page.evaluate(hash => { location.hash = hash; }, '#pleiad/settings/' + (host ? 'host/' + host.hostId + '/' : '') + 'connections/agents');
      await lane.locator('[data-page="connections"]').waitFor({ state: 'attached' });
      await lane.locator('.settings-host').filter({ hasText: host ? host.name : 'この PC' }).waitFor();
      await card('claude').waitFor();
    };
    const open = async (id, ready) => {
      const toggle = card(id).locator('.connect');   // 開いたカードは複数残る
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
      await card(id).locator(ready).first().waitFor();
    };
    const shot = async (name, id) => {
      if (!shots) return;
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      await delay(400); // wait: 開く動きの終わり
      await card(id).evaluate(node => node.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: path.join(shots, name + '-' + width + '-' + theme + '.png'), animations: 'disabled' });
    };
    const claudePanel = card('claude').locator('#claudeAccountsPanel');
    const agentRow = (id, account) => card(id).locator('#agentAccountsPanel [data-account="' + account + '"]');

    // ---- 別の PC ----
    const mark = proxy.mark();
    const sent = test => proxy.since(mark).remote.some(test);
    const reasonText = 'ログインとログアウトは、会社の PC の前で行います';
    const reasonShown = async id => {
      assert.equal((await card(id).innerText()).split(reasonText).length - 1, 1, id + ': reason once');
      assert.ok(await card(id).locator('.agent-row-line').getByText(reasonText).isVisible(), id + ': reason visible');
    };
    const noLoginButtons = async id => {
      assert.equal(await card(id).locator('[data-fix], [data-act="login"]').count(), 0, id + ': login controls');
      assert.equal(await card(id).getByRole('button', { name: /ログイン/ }).count(), 0, id + ': login buttons');
    };
    await go(remote);
    await open('claude', '[data-account="a1"]');
    await noLoginButtons('claude');
    await reasonShown('claude');
    await shot('別のPC-claude', 'claude');

    // ログインの要らない操作: 名前の変更・既定の選択・削除・互換の接続先（API キー）
    await claudePanel.locator('[data-toggle="a1"]').click();
    await claudePanel.locator('[data-name="a1"]').fill('仕事 2');
    await noLoginButtons('claude');
    await claudePanel.locator('[data-toggle="a1"]').click();
    await until(() => sent(c => c.command === 'saveClaudeAccount' && c.args.name === '仕事 2'), 'rename claude');
    await claudePanel.locator('[data-mkdef="a3"]').click();
    await until(() => sent(c => c.command === 'compatEndpointDefault' && c.args.account === 'a3'), 'default claude');
    await claudePanel.locator('[data-del="a2"]').click();
    await claudePanel.locator('[data-confirm="yes"]').click();
    await until(() => sent(c => c.command === 'deleteClaudeAccount' && c.args.id === 'a2'), 'delete claude');
    await card('claude').locator('[data-add]').click();
    await card('claude').locator('.conn-kinds .mp-preset').first().waitFor();
    assert.equal(await card('claude').locator('.mp-preset[data-kind="official"]').count(), 0, 'official account add');
    await card('claude').locator('.conn-kinds .mp-preset').first().click();
    await card('claude').locator('#compatEndpointsPanel .conn-stage input[type="password"]').waitFor();
    await card('claude').locator('#compatEndpointsPanel .conn-stage').getByRole('button', { name: 'やめる' }).click();

    await open('codex', '#agentAccountsPanel [data-account="c1"]');
    await noLoginButtons('codex');
    await reasonShown('codex');
    await shot('別のPC-codex', 'codex');
    await agentRow('codex', 'c1').getByRole('button', { name: '編集' }).click();
    await card('codex').locator('#aaName').fill('個人 2');
    await card('codex').locator('#aaSubmit').click();
    await until(() => sent(c => c.args?.op === 'accounts.rename' && c.args.args.name === '個人 2'), 'rename codex');
    await agentRow('codex', 'c2').getByRole('button', { name: '削除' }).click();
    await agentRow('codex', 'c2').locator('[data-confirm="yes"]').click();
    await until(() => sent(c => c.args?.op === 'accounts.remove' && c.args.args.id === 'c2'), 'delete codex');

    // 互換を持たないエージェントは、足すこと自体がログインなので追加の口ごと出さない
    await open('copilot', '#agentAccountsPanel [data-account="p1"]');
    await noLoginButtons('copilot');
    await reasonShown('copilot');
    assert.equal(await card('copilot').locator('[data-add]').count(), 0, 'login-only add');
    assert.ok(!sent(LOGIN), 'login command to the other PC');

    // よそで足された・消されたら、開いている一覧も閉じた行の数も読み直す
    data.remote.copilot = [...data.remote.copilot, { id: 'p2', name: '追加', hasCredential: true }];
    proxy.emitEvent(remote.hostId, { type: 'agentAccountsChanged', sessionId: null, backend: 'copilot' });
    await agentRow('copilot', 'p2').waitFor();
    await open('claude', '[data-account="a1"]');
    data.remote.claude = [...data.remote.claude.filter(a => a.id !== 'a3'), { id: 'a4', name: '別の端末で追加', usageLogin: true }];
    proxy.emitEvent(remote.hostId, { type: 'claudeAccountsChanged', sessionId: null });
    await claudePanel.locator('[data-account="a4"]').waitFor();
    await claudePanel.locator('[data-account="a3"]').waitFor({ state: 'detached' });
    await open('codex', '#agentAccountsPanel [data-account="c1"]');
    await card('codex').locator('.connect').click();
    const codexLine = card('codex').locator('.agent-row-line [data-part="state"]');
    const before = await codexLine.innerText();
    data.remote.codex = [...data.remote.codex, { id: 'c3', name: '追加', hasCredential: false }];
    proxy.emitEvent(remote.hostId, { type: 'agentAccountsChanged', sessionId: null, backend: 'codex' });
    await until(async () => (await codexLine.innerText()) !== before, 'closed row count');

    // ---- 手元 ----
    const local = proxy.mark();
    await go();
    await open('claude', '[data-account="a1"]');
    assert.equal(await claudePanel.locator('.mp-head [data-fix="a1:lg"]').innerText(), 'ログイン');
    assert.equal(await claudePanel.locator('.mp-head [data-fix="a2:lg"]').innerText(), 'ログインし直す');
    assert.equal(await lane.getByText('の前で行います').count(), 0);
    await shot('手元-claude', 'claude');
    await card('claude').locator('[data-add]').click();
    await card('claude').locator('.mp-preset[data-kind="official"]').waitFor();
    await claudePanel.locator('.mp-head [data-fix="a1:lg"]').click();
    await until(() => proxy.since(local).local.some(c => c.command === 'claudeLoginStart'), 'local claude login');
    await open('codex', '#agentAccountsPanel [data-account="c1"]');
    await shot('手元-codex', 'codex');
    await agentRow('codex', 'c1').getByRole('button', { name: 'ログイン', exact: true }).click();
    await until(() => proxy.since(local).local.some(c => c.args?.op === 'accounts.login'), 'local codex login');
    await open('copilot', '#agentAccountsPanel [data-account="p1"]');
    await card('copilot').locator('[data-add]').waitFor();
    assert.ok(!proxy.since(local).remote.some(LOGIN));
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log('DONE');
} finally {
  await browser?.close();
  await fixture?.close();
}
