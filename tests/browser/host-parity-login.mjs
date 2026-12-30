// 設定 › 接続先 › エージェントで別の PC を選んでいる間のアカウントのログイン。
// 手元のブラウザーで終えられる方式（accountLoginAway: コードを貼る・端末コード）だけを出し、相手には open: false を送って URL は手元で開く。
// 知らせとコードは選んだホストの中だけで通る。相手が切れた・宛先を替えたときは取り消しを送る。ほかの方式は出さずに理由を出す。
// ログインの要らない操作は使え、手元では今までどおり出る。別の PC の一覧は、変わった便りで読み直す。本物の CLI は使わない。
// クラウドは Pleiad Agent だけを動かすので、ログインのボタンも案内も出ない。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';
import { STOPPED_CLOUD_AGENTS } from '../../web/stopped-agents.generated.mjs';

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
  { id: 'claude', label: 'Claude Code', capabilities: { accounts: 'token', compatEndpoints: true }, accountLoginAway: 'code' },
  { id: 'codex', label: 'Codex', capabilities: { accounts: 'agent', compatEndpoints: true }, accountLoginAway: null },
  { id: 'copilot', label: 'GitHub Copilot', capabilities: { accounts: 'agent' }, accountLoginAway: 'device' },
];
const LOGIN = call => call.command === 'claudeLoginStart' || ['accounts.login', 'accounts.create'].includes(call.args?.op);
// 記録に残ってはいけない値（貼るコードと、URL の中の値）
const CODE = 'pasted-code-7Qx';
const URL_STATE = 'state-value-9Zk';
const CLAUDE_URL = 'https://claude.example.test/oauth?state=' + URL_STATE;
const DEVICE_URL = 'https://github.example.test/login/device';

let fixture, browser;
try {
  fixture = await startMultiHostScreenFixture({ remoteCount: 2, localOptions: { prefs },
    remoteOptions: [{ prefs, name: '会社の PC' }, { prefs, name: 'クラウド', cloud: { tenantId: 'test' } }] });
  const { remote, proxy } = fixture;
  const cloud = fixture.remotes[1];
  const received = [];   // { side: 'local' | 'remote' | 'cloud', command, args }
  const sideOf = id => id === remote.hostId ? 'remote' : id === cloud.hostId ? 'cloud' : 'local';
  proxy.answerWith((id, { command, args }) => {
    const side = sideOf(id);
    const lists = data[side];
    received.push({ side, command, args });
    // クラウドは実物と同じ一覧（Pleiad Agent だけ。認証の口を持たない）
    if (side === 'cloud' && command === 'backends') return STOPPED_CLOUD_AGENTS;
    if (side === 'cloud' && command === 'authStatus') return { supported: false };
    if (command === 'backends') return BACKENDS;
    // Copilot は CLI の状態が確かめられていない（行は未ログインと言わないので、理由は開いた中のアカウントに付く）
    if (command === 'authStatus') return args.backend === 'copilot' ? { supported: true, installed: true, loggedIn: false, unconfirmed: true }
      : { supported: true, installed: true, loggedIn: true, account: 'a@example.test' };
    if (command === 'cliSelectionStatus') return {};
    if (command === 'compatEndpoints') return { endpoints: [], defaults: {} };
    if (command === 'compatEndpointDefault') return {};
    if (command === 'claudeAccounts') return { accounts: lists.claude };
    if (command === 'claudeLoginStart') return { loginId: 'L1' };
    if (command === 'claudeLoginCancel' || command === 'claudeLoginCode') return {};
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
    const consoleText = [];
    page.on('console', m => consoleText.push(m.text()));
    await page.addInitScript(multiHostInitScript(fixture));
    // PC 版の「既定のブラウザーで開く」を控える
    await page.addInitScript(() => { window.__opened = []; window.plyDesktop.openExternal = async url => { window.__opened.push(url); return true; }; });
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
    const go = async (host, first = 'claude') => {
      await page.evaluate(hash => { location.hash = hash; }, '#pleiad/settings/' + (host ? 'host/' + host.hostId + '/' : '') + 'connections/agents');
      await lane.locator('[data-page="connections"]').waitFor({ state: 'attached' });
      await lane.locator('.settings-host').filter({ hasText: host ? host.name : 'この PC' }).waitFor();
      await card(first).locator('.connect').waitFor();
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
    const hostReason = 'ログインとログアウトは、会社の PC の前で行います';
    const cliReason = 'CLI のログインとログアウトは、会社の PC の前で行います';
    const reasonShown = async (id, reasonText) => {
      assert.equal((await card(id).innerText()).split(reasonText).length - 1, 1, id + ': reason once');
      assert.ok(await card(id).locator('.agent-row-line').getByText(reasonText).isVisible(), id + ': reason visible');
    };
    const noCliLogin = async id => assert.equal(await card(id).locator('[data-conn="cli"] [data-act="login"], .agent-row [data-act="login"]').count(), 0, id + ': CLI login');
    const noLoginButtons = async id => {
      assert.equal(await card(id).locator('[data-fix], [data-act="login"]').count(), 0, id + ': login controls');
      assert.equal(await card(id).getByRole('button', { name: /ログイン/ }).count(), 0, id + ': login buttons');
    };
    await go(remote);
    await open('claude', '[data-account="a1"]');
    assert.equal(await claudePanel.locator('.mp-head [data-fix="a1:lg"]').innerText(), 'ログイン');
    assert.equal(await claudePanel.locator('.mp-head [data-fix="a2:lg"]').innerText(), 'ログインし直す');
    await noCliLogin('claude');
    await reasonShown('claude', cliReason);
    await shot('別のPC-claude', 'claude');

    // ログインの要らない操作: 名前の変更・既定の選択・削除・互換の接続先（API キー）
    await claudePanel.locator('[data-toggle="a1"]').click();
    await claudePanel.locator('[data-name="a1"]').fill('仕事 2');
    await claudePanel.locator('[data-toggle="a1"]').click();
    await until(() => sent(c => c.command === 'saveClaudeAccount' && c.args.name === '仕事 2'), 'rename claude');
    await claudePanel.locator('[data-mkdef="a3"]').click();
    await until(() => sent(c => c.command === 'compatEndpointDefault' && c.args.account === 'a3'), 'default claude');
    await claudePanel.locator('[data-del="a2"]').click();
    await claudePanel.locator('[data-confirm="yes"]').click();
    await until(() => sent(c => c.command === 'deleteClaudeAccount' && c.args.id === 'a2'), 'delete claude');
    await card('claude').locator('[data-add]').click();
    await card('claude').locator('.conn-kinds .mp-preset').first().waitFor();
    assert.equal(await card('claude').locator('.mp-preset[data-kind="official"]').count(), 1, 'official account add');
    await card('claude').locator('.conn-kinds .mp-preset:not([data-kind="official"])').first().click();
    await card('claude').locator('#compatEndpointsPanel .conn-stage input[type="password"]').waitFor();
    await card('claude').locator('#compatEndpointsPanel .conn-stage').getByRole('button', { name: 'やめる' }).click();

    await open('codex', '#agentAccountsPanel [data-account="c1"]');
    await noLoginButtons('codex');
    await reasonShown('codex', hostReason);
    await shot('別のPC-codex', 'codex');
    await agentRow('codex', 'c1').getByRole('button', { name: '編集' }).click();
    await card('codex').locator('#aaName').fill('個人 2');
    await card('codex').locator('#aaSubmit').click();
    await until(() => sent(c => c.args?.op === 'accounts.rename' && c.args.args.name === '個人 2'), 'rename codex');
    await agentRow('codex', 'c2').getByRole('button', { name: '削除' }).click();
    await agentRow('codex', 'c2').locator('[data-confirm="yes"]').click();
    await until(() => sent(c => c.args?.op === 'accounts.remove' && c.args.args.id === 'c2'), 'delete codex');

    await open('copilot', '#agentAccountsPanel [data-account="p1"]');
    await noCliLogin('copilot');
    await reasonShown('copilot', cliReason);
    assert.equal(await card('copilot').locator('[data-add]').count(), 1, 'device-code account add');
    assert.ok(!sent(LOGIN), 'no login before the button');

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

    // ---- 別の PC でのログイン ----
    const of = (side, from, command, op) => received.slice(from).filter(c => c.side === side && c.command === command && (!op || c.args.op === op));
    const emitLogin = (host, loginId, extra) => proxy.emitEvent(host, { type: 'claudeLogin', sessionId: null, loginId, kind: 'usage-login', accountId: 'a1', ...extra });
    const codeInput = claudePanel.locator('[data-code]');
    const startClaude = async side => {
      const from = received.length;
      await claudePanel.locator('.mp-head [data-fix="a1:lg"], [data-account="a1"] [data-flow="retry"]').first().click();
      await until(() => of(side, from, 'claudeLoginStart').length === 1, side + ': claude login start');
      return of(side, from, 'claudeLoginStart')[0];
    };
    const askCode = async host => {
      emitLogin(host, 'L1', { phase: 'url', url: CLAUDE_URL });
      emitLogin(host, 'L1', { phase: 'code' });
      await codeInput.waitFor();
    };

    await go(remote);
    await open('claude', '[data-account="a1"]');
    let from = received.length;
    let started = await startClaude('remote');
    assert.equal(started.args.open, false, 'the other PC opens nothing');
    await askCode(remote.hostId);
    assert.deepEqual(await page.evaluate(() => window.__opened), [CLAUDE_URL], 'URL opens here, once');
    // 手元から同じ loginId の知らせが来ても、この宛先の画面は動かない
    emitLogin('local', 'L1', { phase: 'error', message: 'noise-from-local' });
    await delay(300); // wait: 届いた知らせの描き直し
    assert.equal(await card('claude').getByText(/noise-from/).count(), 0, 'events of other hosts');
    await shot('別のPC-claude-コード', 'claude');
    await codeInput.fill(CODE);
    await claudePanel.locator('[data-flowform] button[type="submit"]').click();
    await until(() => of('remote', from, 'claudeLoginCode').length === 1, 'code to the other PC');
    assert.equal(of('remote', from, 'claudeLoginCode')[0].args.code, CODE);
    assert.equal(of('local', from, 'claudeLoginCode').length, 0, 'code only to the chosen host');
    emitLogin(remote.hostId, 'L1', { phase: 'done' });
    await codeInput.waitFor({ state: 'detached' });
    await claudePanel.locator('[data-toggle="a1"]').click();   // 流れで開いたカードを閉じる（完了）

    // 端末コード（Copilot）。URL とコードが画面に出る。手元と同じく、自分では開かない
    await open('copilot', '#agentAccountsPanel [data-account="p1"]');
    from = received.length;
    const startCopilot = async side => {
      const at = received.length;
      await agentRow('copilot', 'p1').getByRole('button', { name: 'ログイン', exact: true }).click();
      await until(() => of(side, at, 'invoke', 'accounts.login').length === 1, side + ': copilot login');
      return of(side, at, 'invoke', 'accounts.login')[0].args.args;
    };
    let login = await startCopilot('remote');
    assert.equal(login.open, false);
    const emitAuth = (host, attempt, extra) => proxy.emitEvent(host, { type: 'auth', sessionId: null, backend: 'copilot', accountId: 'p1', loginId: attempt, ...extra });
    emitAuth(remote.hostId, 'another-attempt', { phase: 'error', message: 'noise-other-attempt' });
    emitAuth(remote.hostId, login.attempt, { phase: 'url', url: DEVICE_URL, message: DEVICE_URL + ' を開いて、コード ABCD-1234 を入力してください' });
    await card('copilot').locator('#aaFlowBody').getByText(/ABCD-1234/).waitFor();
    assert.equal(await card('copilot').getByText(/noise-other-attempt/).count(), 0);
    assert.equal(await page.evaluate(() => window.__opened.length), 1);
    await shot('別のPC-copilot-端末コード', 'copilot');

    // 途中で宛先を替える: 前の宛先へ取り消しを送る。新しい宛先の画面には前の知らせが出ない
    await open('claude', '[data-account="a1"]');
    started = await startClaude('remote');
    await askCode(remote.hostId);
    await codeInput.fill(CODE);
    from = received.length;
    await go(cloud, 'pleiad-agent');
    await until(() => of('remote', from, 'claudeLoginCancel').some(c => c.args.loginId === 'L1'), 'cancel claude on switch');
    await until(() => of('remote', from, 'invoke', 'accounts.cancel').some(c => c.args.args.attempt === login.attempt), 'cancel copilot on switch');
    assert.equal(of('cloud', from, 'claudeLoginCancel').length + of('local', from, 'claudeLoginCancel').length, 0);

    // ---- クラウド: Pleiad Agent だけの一覧で、ログインも追加も「〜の前で」の案内も出ない ----
    await open('pleiad-agent', '[data-conn="cli"]');
    assert.deepEqual(await lane.locator('.agent-card').evaluateAll(nodes => nodes.map(n => n.dataset.agent)), ['pleiad-agent']);
    await noLoginButtons('pleiad-agent');
    assert.equal(await card('pleiad-agent').locator('[data-add]').count(), 0, 'no account add on a cloud');
    assert.equal(await lane.getByText(/の前で|ホストの PC|ログインできません/).count(), 0, 'no guidance on a cloud');
    await shot('クラウド-一覧', 'pleiad-agent');

    // 宛先を戻しても、前のログインと貼ったコードは残らない
    await go(remote);
    await open('claude', '[data-account="a1"]');
    assert.equal(await codeInput.count(), 0, 'no flow carried over');
    from = received.length;
    await startClaude('remote');
    await askCode(remote.hostId);
    assert.equal(await codeInput.inputValue(), '', 'pasted code is not carried over');
    await claudePanel.locator('[data-flow="cancel"]').click();
    await until(() => of('remote', from, 'claudeLoginCancel').length === 1, 'cancel claude by button');

    // 途中で相手が切れる: つなぎ直した後に取り消しが届き、始め直せる
    await open('copilot', '#agentAccountsPanel [data-account="p1"]');
    login = await startCopilot('remote');
    from = received.length;
    await proxy.whileDisconnected(remote.hostId, () => delay(500)); // wait: 画面が切断を受け取る
    await until(() => of('remote', from, 'invoke', 'accounts.cancel').some(c => c.args.args.attempt === login.attempt), 'cancel after reconnect');
    await open('copilot', '#agentAccountsPanel [data-account="p1"]');
    assert.equal(await card('copilot').locator('#aaFlow #aaFlowBody').getByText(/ABCD-1234/).count(), 0);
    const again = await startCopilot('remote');
    assert.notEqual(again.attempt, login.attempt);
    await card('copilot').locator('#aaFlowBody').getByRole('button', { name: 'やめる' }).click();
    await until(() => of('remote', from, 'invoke', 'accounts.cancel').some(c => c.args.args.attempt === again.attempt), 'cancel by button');

    // コードと URL の中の値は、画面の記録（console・保存領域）に残らない
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    for (const secret of [CODE, URL_STATE]) assert.ok(!consoleText.join('\n').includes(secret) && !stored.includes(secret), 'secret stays out of logs');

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
    assert.equal(await card('claude').getByText(/noise-from/).count(), 0);
    await claudePanel.locator('.mp-head [data-fix="a1:lg"]').click();
    await until(() => proxy.since(local).local.some(c => c.command === 'claudeLoginStart'), 'local claude login');
    // 手元は今までどおり: サーバーが開く（open: true）
    assert.equal(proxy.since(local).local.find(c => c.command === 'claudeLoginStart').args.open, true);
    await open('codex', '#agentAccountsPanel [data-account="c1"]');
    await shot('手元-codex', 'codex');
    await agentRow('codex', 'c1').getByRole('button', { name: 'ログイン', exact: true }).click();
    await until(() => proxy.since(local).local.some(c => c.args?.op === 'accounts.login'), 'local codex login');
    await open('copilot', '#agentAccountsPanel [data-account="p1"]');
    await card('copilot').locator('[data-add]').waitFor();
    assert.ok(!proxy.since(local).remote.some(LOGIN));
    await page.close();
  }
  // 古い版の相手は方式（accountLoginAway）を返さない。ボタンを出さず、理由を出す
  BACKENDS.forEach(b => delete b.accountLoginAway);
  data.local = seed();
  data.remote = seed();
  const old = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'ja-JP' });
  old.setDefaultTimeout(10000); // wait: ホストの設定の描画
  old.on('pageerror', e => errors.push(e.message));
  await old.addInitScript(multiHostInitScript(fixture));
  await old.goto(fixture.url);
  await old.locator('html[data-agent-gate="off"]').waitFor();
  await old.evaluate(hash => { location.hash = hash; }, '#pleiad/settings/host/' + remote.hostId + '/connections/agents');
  const oldCard = old.locator('.settings-lane .agent-card[data-agent="claude"]');
  await oldCard.locator('.connect').click();
  await oldCard.locator('[data-account="a1"]').waitFor();
  assert.equal(await oldCard.locator('[data-fix], [data-act="login"]').count(), 0, 'old host');
  assert.equal(await oldCard.getByText('ログインとログアウトは、会社の PC の前で行います').count(), 1);
  await old.close();
  assert.deepEqual(errors, []);
  console.log('DONE');
} finally {
  await browser?.close();
  await fixture?.close();
}
