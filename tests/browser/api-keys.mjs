// 設定 › 秘密情報と変数の打鍵（実ブラウザー）:
//   範囲の帯（この PC・アカウント）→ 追加のダイアログ → 上書きをやめる（確認）→ アカウントからこの PC へ移す（確認）→ .env の取り込み
//   → API キーの移行の案内（まとめる）→ 差し替えの確かめ直し → 削除の確認 → 委譲の「使うキー」→ 接続先のフォームの「登録済みのキー」。
//   ライト・ダーク・1280・360 で横にはみ出さない。値が DOM に出ない。コンソールのエラーが 0。
// 実行: node tests/browser/api-keys.mjs   （PW_CORE・PW_CHROMIUM で替えられる。API_KEYS_SHOTS=<ディレクトリ> で場面ごとに撮る）
// 本物のサーバー（fake と codex の身代わり・一時のデータ置き場・別ポート）、偽の OpenRouter・偽の互換 API だけと話す。実データには触れない。値はすべて偽物。
import '../lib/source-read-guard.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { startFakeOpenRouter } from '../lib/fake-openrouter.mjs';
import { startFakeCompatApi } from '../lib/fake-compat-api.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const SHOTS = process.env.API_KEYS_SHOTS || '';
const results = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`); results.push(label); };

const A = 'sk-or-v1-' + 'a'.repeat(24), B = 'sk-or-v1-' + 'b'.repeat(24), C = 'csk-' + 'c'.repeat(24), L = 'sk-lite-' + 'l'.repeat(24);
const SECRET_VALUES = ['fake-account-secret-0001', 'fake-host-secret-0002', 'fake-imported-secret-0003', 'fake-login-password-0004', 'fake-new-api-key-0005',
  'fake-memo-secret-0006', 'fake-shown-secret-0007'];


const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-secrets-ui-'));
const fakeOr = await startFakeOpenRouter();
const compatApi = await startFakeCompatApi({ keys: [A, B, L] });
let server, browser;
try {
  // 古い置き場を仕込む。偽の互換 API は 127.0.0.1 なので、接続先は URL のホストが openrouter.ai ではなく、プロバイダーは custom（ホストごとに別の件）。
  // OpenRouter のキーは自動選択（A）と通話（B）の 2 件で値が違う → 案内。接続先は custom の A（OpenRouter 互換）と L（社内 LiteLLM）。
  // Cerebras の自動選択のキー C は取り込まず、古い置き場に残す
  const ep = (id, agent, name, preset) => ({ id, agent, name, preset, baseUrl: compatApi.url + (agent === 'codex' ? '/v1' : ''), authMode: 'bearer', auth: 'bearer',
    roles: agent === 'codex' ? { main: 'fake-large' } : { main: 'fake-large', opus: 'fake-large', sonnet: 'fake-large', haiku: 'fake-large' }, options: {}, models: ['fake-large'] });
  fs.writeFileSync(path.join(dataDir, 'compat-endpoints.json'), JSON.stringify({ version: 1, defaults: { claude: '', codex: '' }, endpoints: [
    ep('ep-111111111111', 'codex', 'OpenRouter 互換', 'custom'), ep('ep-333333333333', 'codex', '社内 LiteLLM', 'custom')] }));
  const compat = createSecretStore({ file: path.join(dataDir, 'compat-endpoint-secrets.json'), cipher: plainCipher });
  await compat.set('compat-endpoint:ep-111111111111', { key: A });
  await compat.set('compat-endpoint:ep-333333333333', { key: L });
  await compat.set('delegation-routing:openrouter', { key: A });
  await compat.set('delegation-routing:cerebras', { key: C });
  await createSecretStore({ file: path.join(dataDir, 'voice-secrets.json'), cipher: plainCipher }).set('openrouter', { key: B });

  const boot = () => startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake,codex', PLEIAD_OPENROUTER_API: fakeOr.url,
    PLEIAD_CODEX_BIN: `node "${path.join(ROOT, 'tests/lib/fake-codex.mjs')}"`, FAKE_CODEX_LOG: path.join(dataDir, 'fake-codex.log') } });
  server = await boot();
  const admin = await open({ port: server.port, token: server.token });
  const invoke = (op, args = {}) => admin.cmd('invoke', { op, args });
  try {
    await admin.cmd('authLogin', { backend: 'fake' });
    await admin.cmd('completeSetup', { backend: 'fake' });
    // 層をまたぐ項目（偽の値）: アカウントの NODE_ENV を この PC が上書きし、アカウントだけの秘密・この PC だけの秘密（ドライブの直下を渡す場所）
    await invoke('secrets.save', { kind: 'var', label: 'NODE_ENV', note: '実行の種別', env: { name: 'NODE_ENV', scope: 'all' }, value: 'fake-account-value', layer: 'account' });
    await invoke('secrets.save', { kind: 'var', label: 'NODE_ENV', note: '', env: { name: 'NODE_ENV', scope: 'all' }, value: 'fake-host-value', layer: 'host' });
    await invoke('secrets.save', { kind: 'secret', label: 'API_TOKEN', note: '共通の検証用トークン', env: { name: 'API_TOKEN', scope: 'all' }, value: SECRET_VALUES[0], layer: 'account' });
    await invoke('secrets.save', { kind: 'secret', label: 'LOCAL_TOKEN', note: 'この PC だけ', env: { name: 'LOCAL_TOKEN', scope: { folders: [process.platform === 'win32' ? 'D:\\' : '/'] } }, value: SECRET_VALUES[1], layer: 'host' });
    // 渡さない秘密の値・表示名と環境変数の名前が違う値・サイトが 3 つのログイン情報（最後の入力の記録つき）
    await invoke('secrets.save', { kind: 'secret', label: 'MEMO_ONLY', note: '渡さない控え', env: null, value: SECRET_VALUES[5], layer: 'host' });
    await invoke('secrets.save', { kind: 'secret', label: 'Shown name', note: '', env: { name: 'NAME_X', scope: 'all' }, value: SECRET_VALUES[6], layer: 'host' });
    await invoke('secrets.save', { kind: 'login', label: 'example.test', note: '検証用', username: 'fake-user', password: SECRET_VALUES[3], env: null,
      sites: ['a.example.test', 'b.example.test', 'c.example.test'], layer: 'host' });
  } finally {
    admin.ws.close();
  }
  // 最後の入力は画面からは記録できないので、止めた状態で台帳に書き込み、起こし直す
  await server.stop();
  const ledgerFile = path.join(dataDir, 'secrets.json');
  const ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
  const seeded = ledger.items.find(item => item.kind === 'login');
  seeded.lastUse = { at: new Date(Date.now() - 3600_000).toISOString(), sessionId: null, site: 'a.example.test' };
  fs.writeFileSync(ledgerFile, JSON.stringify(ledger));
  server = await boot();
  const url = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });

  const consoleErrors = [];
  async function session({ width = 1280, scheme = 'light' } = {}) {
    const ctx = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: scheme, locale: 'ja-JP' });
    const page = await ctx.newPage();
    // ログイン前のワークスペース一覧だけは 401 でこの PC に戻る（session-open と同じ）。
    const workspaces = '/workspace-data/workspaces';
    page.on('console', message => {
      if (message.type() !== 'error') return;
      const url = message.location().url;
      if (url && new URL(url).pathname === workspaces && message.text().includes('status of 401')) return;
      consoleErrors.push(message.text());
    });
    const signedOut = page.waitForResponse(response => new URL(response.url()).pathname === workspaces);
    page.on('pageerror', error => consoleErrors.push(String(error)));
    await page.goto(url, { waitUntil: 'load' });
    check((await signedOut).status() === 401, '未ログインのワークスペース一覧は 401 を返す');
    await openSettings(page);
    return { ctx, page };
  }
  async function openSettings(page) {
    await page.waitForSelector('html[data-agent-gate]', { state: 'attached' });
    const settings = page.locator('#settings');
    if (await page.locator('#openSidebar').isVisible()) await page.locator('#openSidebar').click();
    await settings.click();
    await page.locator('#settingsView').waitFor({ state: 'visible' });
  }
  const tab = async (page, id) => {
    const target = page.locator('#settingsNav #' + id);
    const opener = page.locator('#settingsOpener');
    if (await opener.isVisible() && await opener.getAttribute('aria-expanded') === 'false') await opener.click();
    const panel = await target.getAttribute('aria-controls');
    const category = target.locator('xpath=ancestor::div[contains(@class,"settings-category")]').locator('button.settings-category-button').first();
    if (await category.count() && await category.getAttribute('aria-expanded') === 'false') await category.click();
    await target.click();
    await page.locator('#' + panel).waitFor({ state: 'visible' });
  };
  const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}${process.env.API_KEYS_SHOTS_SUFFIX || ''}.png`) }); };
  const text = (page, sel) => page.locator(sel).innerText();
  const panel = '#apiKeysPanel';
  const dialog = page => page.locator('dialog[open]');
  const band = (page, name) => page.locator('#settingsView .scope-header-bar-seg').getByRole('button', { name, exact: true });
  // 節の見出しの右の操作（追加は節ごとにある）
  const head = (page, name) => page.locator(panel).getByRole('button', { name, exact: true });
  const rowOf = (page, name) => page.locator(`${panel} .secrets-row`).filter({ has: page.locator('.secrets-name', { hasText: new RegExp(`^${name}$`) }) });
  const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  const noSecretInDom = async page => {
    const dom = await page.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll('input,textarea')].map(el => el.value).join('\n'));
    return ![A, B, C, L, ...SECRET_VALUES].some(value => dom.includes(value));
  };

  const { ctx, page } = await session();
  await tab(page, 'apiKeysTab');
  await page.waitForFunction(selector => document.querySelectorAll(selector).length >= 6, `${panel} .secrets-row`);

  // ---- この PC の範囲（最初）
  check(await band(page, 'この PC').getAttribute('aria-pressed') === 'true', '範囲の帯: 最初は「この PC」');
  const hostRows = await page.locator(`${panel} .secrets-row .secrets-name`).allInnerTexts();
  check(hostRows.includes('NODE_ENV') && hostRows.includes('LOCAL_TOKEN') && hostRows.includes('API_TOKEN'), 'この PC: この PC の項目とアカウントから継いだ項目が並ぶ', hostRows);
  const sections = await page.locator(`${panel} .setting-section-head h4`).allInnerTexts();
  check(JSON.stringify(sections) === JSON.stringify(['秘密情報と変数', 'API キー', 'サイトのログイン']), '一覧: 種類ごとの 3 つの節', sections);
  check(hostRows.filter(name => name === 'NODE_ENV').length === 1, '上書き: 上書きされたアカウントの NODE_ENV は、上書きした行にまとめる', hostRows);
  check((await rowOf(page, 'NODE_ENV').first().innerText()).includes('この PC で上書き（アカウント: fake-account-value）'), '上書き: 行に「この PC で上書き（アカウント: 値）」');
  const localText = await rowOf(page, 'LOCAL_TOKEN').innerText();
  const root = process.platform === 'win32' ? 'D:' : '/';
  check(localText.includes(`秘密 · ${root}`), '渡す場所: ルートを空にせずパスのまま出す', localText);
  check(await rowOf(page, 'API_TOKEN').getByRole('button', { name: /^編集/ }).count() === 0 && await rowOf(page, 'API_TOKEN').getByRole('button', { name: /^アカウントで編集/ }).count() === 1, '継承: アカウントの項目はこの PC では編集できず、アカウントへ移るボタンがある');
  check((await text(page, panel)).includes('OpenRouter のキーが 2 つあります'), 'API キー: 移行の案内が 1 回出る');
  check(await noSecretInDom(page), 'DOM にキー・秘密の値が無い');
  const storageWarn = page.locator(`${panel} .secrets-storage`);
  check((await storageWarn.count()) === 1 && (await storageWarn.innerText()).includes('暗号化せずに保存しています'), '未暗号: ページの先頭に警告が 1 つ出る（この試験は Electron ではない）');
  check((await page.locator('#settingsNav #apiKeysTab').getAttribute('aria-label')) === '秘密情報と変数（暗号化せずに保存しています）', '未暗号: 設定の一覧の名前にも状態が入る');
  check(await noOverflow(page), '1280・ライト: 横にはみ出さない');
  await shot(page, 'secrets-1280-light-host');

  // ---- 戻した機能: 表示名・渡さない・最後の入力・ログイン情報の渡す場所と自動入力
  const namedRow = await rowOf(page, 'NAME_X').innerText();
  check(namedRow.includes('表示名: Shown name'), '一覧: 表示名が環境変数の名前と違うときは両方出る', namedRow);
  const memoRow = await rowOf(page, 'MEMO_ONLY').innerText();
  check(memoRow.includes('渡さない'), '一覧: 渡さない値は「渡さない」と出る', memoRow);
  const loginRow = await rowOf(page, 'example.test').innerText();
  check(loginRow.includes('最後に使ったのは') && loginRow.includes('a.example.test'), '一覧: ログイン情報に最後に使った日時とサイトが出る', loginRow);
  check(await rowOf(page, 'NODE_ENV').first().getByRole('button', { name: 'アカウントの値に戻す' }).count() === 1, '↺: 名前は「アカウントの値に戻す」');
  await shot(page, 'secrets-1280-light-restored');

  await rowOf(page, 'MEMO_ONLY').getByRole('button', { name: /^編集/ }).click();
  const memoEdit = dialog(page);
  await memoEdit.waitFor({ state: 'visible' });
  const memoPlace = memoEdit.getByLabel(/^渡す場所/);
  check(await memoPlace.isDisabled() && (await memoPlace.inputValue()) !== 'all', '編集: 渡していない値は「渡さない」のまま（渡す範囲を広げない）');
  await shot(page, 'secrets-1280-light-edit-none');
  await memoEdit.getByLabel('メモ', { exact: true }).fill('メモだけ直した');
  await memoEdit.getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  await page.waitForFunction(selector => [...document.querySelectorAll(selector + ' .secrets-row')].some(row => row.textContent.includes('メモだけ直した')), panel);
  check((await rowOf(page, 'MEMO_ONLY').innerText()).includes('渡さない'), '編集: メモだけ直しても、渡さないのまま');

  await rowOf(page, 'example.test').getByRole('button', { name: /^編集/ }).click();
  const loginEdit = dialog(page);
  await loginEdit.waitFor({ state: 'visible' });
  check(await loginEdit.getByRole('checkbox', { name: /サイトで自動入力に使う/ }).isChecked(), '編集: ログイン情報は「サイトで自動入力に使う」が入っている');
  check(await loginEdit.getByLabel(/^渡す場所/).isDisabled(), '編集: ログイン情報も名前が空なら渡さない');
  await shot(page, 'secrets-1280-light-edit-login');
  await loginEdit.getByLabel('メモ', { exact: true }).fill('検証用 · 直した');
  await loginEdit.getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  await page.waitForFunction(selector => [...document.querySelectorAll(selector + ' .secrets-row')].some(row => row.textContent.includes('検証用 · 直した')), panel);
  check((await rowOf(page, 'example.test').innerText()).includes('a.example.test, b.example.test, c.example.test'), '編集: メモだけ直しても、サイトは 3 つのまま残る');

  // ---- 追加のダイアログ: 枠なしの入力・✕・主ボタン 1 つ（やめるは置かない）
  await head(page, '秘密情報と変数を追加').click();
  const add = dialog(page);
  await add.waitFor({ state: 'visible' });
  const addHeight = (await add.boundingBox()).height;
  check(await add.getByLabel(/^渡す場所/).isDisabled(), '追加ダイアログ: 名前が空の間、渡す場所は「渡さない」だけ');
  check((await add.getByRole('button', { name: '追加', exact: true }).count()) === 1 && (await add.getByRole('button', { name: /やめる|キャンセル/ }).count()) === 0, '追加ダイアログ: 主ボタンは［追加］ 1 つで、やめるボタンは無い');
  check((await add.getByLabel('保存先').inputValue()) === 'host', '追加ダイアログ: 保存先の初期値は帯の範囲（この PC）');
  await shot(page, 'secrets-1280-light-add');
  await add.getByLabel('種類').selectOption('apiKey');
  check(await add.getByLabel(/提供元/).count() >= 1, '追加ダイアログ: API キーのときだけ提供元が出る');
  check(await add.getByLabel(/保存先/).isDisabled(), '追加ダイアログ: API キーの保存先はこの PC に固定');
  await shot(page, 'secrets-1280-light-add-apikey');
  await add.getByLabel('種類').selectOption('var');
  check(await add.getByLabel(/提供元/).count() === 0, '追加ダイアログ: 変数には提供元が出ない');
  await add.getByLabel('名前', { exact: true }).fill('FAKE_VAR');
  check(!(await add.getByLabel(/^渡す場所/).isDisabled()) && Math.abs((await add.boundingBox()).height - addHeight) < 2, '追加ダイアログ: 名前を入れても欄の数と高さは変わらず、渡す場所が選べる');
  await shot(page, 'secrets-1280-light-add-named');
  await add.getByLabel('値', { exact: true }).fill('fake-var-value');
  await add.getByRole('button', { name: '追加', exact: true }).click();
  await page.waitForFunction(selector => !document.querySelector(selector), 'dialog[open]');
  await rowOf(page, 'FAKE_VAR').waitFor();
  check((await rowOf(page, 'FAKE_VAR').innerText()).includes('fake-var-value'), '追加: 変数は一覧に値つきで並ぶ');

  // ---- 上書きをやめる: 確認 → この PC の項目だけが消える
  const release = rowOf(page, 'NODE_ENV').first().getByRole('button', { name: 'アカウントの値に戻す' });
  await release.click();
  await dialog(page).waitFor({ state: 'visible' });
  check((await dialog(page).innerText()).includes('アカウントの値に戻します'), '上書きをやめる: まず確認が出る');
  await shot(page, 'secrets-1280-light-release');
  await dialog(page).getByRole('button', { name: '戻す', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.secrets-row .secrets-name').length > 0 && ![...document.querySelectorAll('.secrets-row')].some(row => row.textContent.includes('この PC で上書き（')));
  const afterRelease = await page.locator(`${panel} .secrets-row .secrets-name`).allInnerTexts();
  check(afterRelease.filter(name => name === 'NODE_ENV').length === 1 && (await rowOf(page, 'NODE_ENV').innerText()).includes('fake-account-value'), '上書きをやめる: この PC の NODE_ENV だけ消え、アカウントの値が見える');

  // ---- アカウントの範囲
  await band(page, 'アカウント').click();
  await page.waitForFunction(selector => ![...document.querySelectorAll(selector + ' .secrets-row .secrets-name')].some(el => el.textContent === 'LOCAL_TOKEN'), panel);
  const accountRows = await page.locator(`${panel} .secrets-row .secrets-name`).allInnerTexts();
  check(accountRows.includes('NODE_ENV') && accountRows.includes('API_TOKEN') && !accountRows.includes('LOCAL_TOKEN') && !accountRows.includes('FAKE_VAR'), 'アカウント: アカウントの項目だけが並ぶ', accountRows);
  check((await text(page, panel)).includes('API キーは「この PC」にだけ保存します'), 'アカウント: API キーは出さず、この PC にだけ置くと添える');
  check(await noSecretInDom(page), 'アカウント: DOM に値が無い');
  await shot(page, 'secrets-1280-light-account');

  // アカウントの追加は、保存先の初期値がアカウント
  await head(page, '秘密情報と変数を追加').click();
  await dialog(page).waitFor({ state: 'visible' });
  check((await dialog(page).getByLabel('保存先').inputValue()) === 'account', 'アカウントの範囲の追加: 保存先の初期値はアカウント');
  await dialog(page).getByRole('button', { name: '閉じる' }).click().catch(() => page.keyboard.press('Escape'));
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));

  // ---- アカウント → この PC へ移す: 確認 → 送り直し
  await rowOf(page, 'API_TOKEN').getByRole('button', { name: /^編集/ }).click();
  const edit = dialog(page);
  await edit.waitFor({ state: 'visible' });
  check((await edit.getByLabel('値', { exact: true }).inputValue()) === '', '編集: 値の欄は空で始まる（今の値を戻さない）');
  await edit.getByLabel('保存先').selectOption('host');
  await edit.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('ほかの PC から消えます', { exact: true }).waitFor();
  check((await dialog(page).last().innerText()).includes('ほかの PC では使えなくなります'), 'アカウント → この PC: ほかの PC から消えることを先に確かめる');
  await shot(page, 'secrets-1280-light-leave');
  await dialog(page).last().getByRole('button', { name: 'この PC だけにする', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  const moved = await page.evaluate(async () => (await new Promise(resolve => resolve(document.querySelector('.secrets-row') !== null))));
  check(moved, '移動: 確認のあと保存が通る');
  await band(page, 'この PC').click();
  await rowOf(page, 'API_TOKEN').waitFor();
  check(await rowOf(page, 'API_TOKEN').getByRole('button', { name: /^編集/ }).count() === 1, '移動: API_TOKEN はこの PC の項目になった');
  await band(page, 'アカウント').click();
  await page.waitForFunction(selector => ![...document.querySelectorAll(selector + ' .secrets-row .secrets-name')].some(el => el.textContent === 'API_TOKEN'), panel);
  check(!(await page.locator(`${panel} .secrets-row .secrets-name`).allInnerTexts()).includes('API_TOKEN'), '移動: アカウントの範囲からは消える');

  // ---- .env の取り込み（アカウントの範囲 → アカウントへ）
  await head(page, '.env を取り込む').click();
  await dialog(page).waitFor({ state: 'visible' });
  await dialog(page).getByLabel('内容').fill(`FAKE_IMPORT_TOKEN=${SECRET_VALUES[2]}\nFAKE_PLAIN=fake-plain\n`);
  await dialog(page).getByRole('table').waitFor();
  check(!(await dialog(page).innerText()).includes(SECRET_VALUES[2]), '取り込み: プレビューに値を出さない');
  await shot(page, 'secrets-1280-light-import');
  await dialog(page).getByRole('button', { name: /件を取り込む/ }).click();
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  await rowOf(page, 'FAKE_IMPORT_TOKEN').waitFor();
  check((await rowOf(page, 'FAKE_IMPORT_TOKEN').innerText()).includes('••••••') && await noSecretInDom(page), '取り込み: 名前に TOKEN を含む行は秘密として入り、値は出ない');

  // ---- API キー（この PC）: まとめる・差し替え・削除
  await band(page, 'この PC').click();
  await page.waitForFunction(selector => document.querySelectorAll(selector + ' .secrets-row').length >= 6, panel);
  const guide = page.getByRole('group', { name: /OpenRouter のキーが 2 つあります/ });
  check(await guide.count() === 1, 'この PC: API キーの移行の案内がある');
  await guide.getByRole('button', { name: 'まとめる', exact: true }).click();
  await dialog(page).waitFor({ state: 'visible' });
  await shot(page, 'secrets-1280-light-merge');
  await dialog(page).locator('input[type=radio]').first().check();
  await dialog(page).getByRole('button', { name: /^まとめる$/ }).click();
  await page.waitForSelector(`${panel} .secrets-result button[aria-label]`, { timeout: 20000 });
  check((await text(page, `${panel} .secrets-result`)).includes('すべてつながりました'), 'まとめる: 使っている所を確かめ直して、結果を並べる');
  check(await guide.count() === 0, 'まとめる: 案内は消える');
  await shot(page, 'secrets-1280-light-merged');
  await page.reload({ waitUntil: 'load' });
  await openSettings(page);
  await tab(page, 'apiKeysTab');
  await page.waitForFunction(selector => document.querySelectorAll(selector + ' .secrets-row').length >= 6, panel);
  check(!(await text(page, panel)).includes('キーが 2 つあります'), '案内は二度と出ない（再読み込みしても）');

  // 差し替え: ダイアログで貼ると使っている所を確かめ直す
  const orRow = page.locator(`${panel} .secrets-row`, { hasText: 'OpenRouter 互換' }).first();
  await orRow.getByRole('button', { name: /^編集/ }).click();
  await dialog(page).waitFor({ state: 'visible' });
  check((await dialog(page).innerText()).includes('わずかに料金がかかることがあります'), '差し替え: 接続先が使っているキーには、確かめ直しで料金がかかることがある旨が出る');
  await shot(page, 'secrets-1280-light-edit-cost');
  await dialog(page).getByLabel(/^キー/).fill(A);
  await dialog(page).getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForSelector(`${panel} .secrets-result button[aria-label]`, { timeout: 20000 });
  check((await text(page, `${panel} .secrets-result`)).includes('つながりました'), '差し替え: 使っている接続先を確かめ直して ✓ を並べる');
  check(fakeOr.records.key >= 1, '差し替え: キーそのものの確認（GET /key）も走る');

  // 確かめる: 行のボタンからキーを確かめ、結果が行に出る
  const checkable = page.locator(`${panel} .secrets-row`).filter({ has: page.getByRole('button', { name: /^確かめる/ }) }).first();
  const asked = fakeOr.records.key;
  await checkable.getByRole('button', { name: /^確かめる/ }).click();
  await checkable.getByText('確認済み').waitFor({ timeout: 20000 });
  check(fakeOr.records.key > asked, '確かめる: 行のボタンで GET /key を呼び、「確認済み」と出る');

  // 削除の確認: 使っている所と削除後に起きることを並べて聞く
  await page.locator(`${panel} .secrets-row`, { hasText: '社内 LiteLLM' }).first().getByRole('button', { name: /^編集/ }).click();
  await dialog(page).waitFor({ state: 'visible' });
  await dialog(page).getByRole('button', { name: '削除', exact: true }).click();
  await page.getByText('選び直しが必要').waitFor({ timeout: 5000 });
  check((await dialog(page).last().innerText()).includes('選び直しが必要'), '削除: 使っている所と削除後に起きることを並べて聞く');
  await shot(page, 'secrets-1280-light-delete');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));

  // ---- 委譲・接続先（使うキーの選択）
  await tab(page, 'delegationTab');
  await page.locator('#delegationPanel .rt-keys .ai-choice-btn').click();
  const keyChoices = page.locator('[role="menuitemradio"]');
  await keyChoices.first().waitFor();
  check((await keyChoices.filter({ hasText: 'OpenRouter' }).count()) === 1 && !(await keyChoices.allInnerTexts()).join().includes('Cerebras') && !(await text(page, '#delegationPanel')).includes('Cerebras'),
    '委譲: 自動選択の「使うキー」は OpenRouter の 1 つだけで、Cerebras は出ない', await keyChoices.allInnerTexts());
  await page.keyboard.press('Escape');
  await tab(page, 'setupTab');
  const codex = page.locator('#setupPanel .agent-card[data-agent="codex"]');
  await codex.locator('.connect').click();
  await codex.locator('[data-add]').click();
  await codex.locator('[data-kind="openrouter"]').click();
  await page.locator('#compatEndpointsPanel input[type=radio]').first().waitFor();
  check((await text(page, '#compatEndpointsPanel')).includes('登録済み') && await page.locator('#compatEndpointsPanel input[type=radio]').count() === 2, '接続先: 「登録済みのキー／別のキーを入れる」');
  check(await noSecretInDom(page), '接続先: DOM にキーの値が無い');
  await ctx.close();

  // ---- 360・ダーク・1280: 横にはみ出さない・撮る
  for (const [width, scheme] of [[360, 'light'], [360, 'dark'], [1280, 'dark']]) {
    const s = await session({ width, scheme });
    await tab(s.page, 'apiKeysTab');
    // 狭い幅では、項目を選んだあとも一覧の面が開いたまま。閉じて本文を出す
    const closer = s.page.locator('#closeSidebar');
    if (await closer.isVisible()) await closer.dispatchEvent('click');
    await s.page.waitForTimeout(600);
    await s.page.waitForFunction(selector => document.querySelectorAll(selector + ' .secrets-row').length >= 3, panel);
    check(await noOverflow(s.page), `${width}px・${scheme}・この PC: 横にはみ出さない`);
    await shot(s.page, `secrets-${width}-${scheme}-host`);
    await head(s.page, '秘密情報と変数を追加').click();
    await dialog(s.page).waitFor({ state: 'visible' });
    check(await noOverflow(s.page), `${width}px・${scheme}・追加のダイアログ: 横にはみ出さない`);
    await shot(s.page, `secrets-${width}-${scheme}-add`);
    await s.page.keyboard.press('Escape');
    await s.page.waitForFunction(() => !document.querySelector('dialog[open]'));
    await rowOf(s.page, 'example.test').getByRole('button', { name: /^編集/ }).click();
    await dialog(s.page).waitFor({ state: 'visible' });
    check(await noOverflow(s.page), `${width}px・${scheme}・ログイン情報の編集: 横にはみ出さない`);
    await shot(s.page, `secrets-${width}-${scheme}-edit-login`);
    await s.page.keyboard.press('Escape');
    await s.page.waitForFunction(() => !document.querySelector('dialog[open]'));
    await band(s.page, 'アカウント').click();
    await s.page.waitForTimeout(300);
    check(await noOverflow(s.page), `${width}px・${scheme}・アカウント: 横にはみ出さない`);
    await shot(s.page, `secrets-${width}-${scheme}-account`);
    await s.ctx.close();
  }
  check(consoleErrors.length === 0, 'コンソールのエラーが 0', consoleErrors);
  console.log(results.map(r => `  OK  ${r}`).join('\n'));
  console.log(`\n全て通過 ${results.length} 判定`);
} catch (e) {
  console.log(results.map(r => `  OK  ${r}`).join('\n'));
  console.log(`  NG  ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await server?.stop();
  await fakeOr.close();
  await compatApi.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
