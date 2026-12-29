// 設定 › 委譲 › 詳細「使う AI」の打鍵（実ブラウザー）:
//   Pleiad Plus・登録した OpenRouter のキー・使わない・キーを登録… が 1 つの一覧に並び、1 つだけ選べる。Pleiad Plus が上。
//   状態ごとの文（メール・上限の文言・ログインの案内・「Pleiad Plus を使っていません」）と選べるか。選んだものが使えない理由は、行の下にも出る。
//   未ログインの「ログイン」は Plus のログイン（外に開く URL を記録）を始める。state: off / PLEIAD_PLUS=0 では Plus を出さない。
// 偽の Plus（tests/lib/fake-plus.mjs）だけと話す。実行: node tests/browser/delegation-plus.mjs
//   DELEG_PLUS_SHOTS=<ディレクトリ> で場面ごとの画像を撮る。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installPlusPlace } from '../lib/plus-place.mjs';
import { openSettingsPage } from '../lib/settings-page.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core');
const SHOTS = process.env.DELEG_PLUS_SHOTS || '';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEY = 'sk-or-v1-' + 'a'.repeat(24);

function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  const dirs = fs.readdirSync(base).filter(n => n.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return path.join(base, dirs[0], 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-deleg-plus-ui-'));
const captureFile = path.join(dataDir, 'external.log');
const plus = await startFakePlus();
const place = installPlusPlace(plus, dataDir);
let server, browser, failures = 0;
const ok = (name, cond, extra = '') => { console.log(`  ${cond ? 'OK' : 'NG'}  ${name}${cond ? '' : `  — ${extra}`}`); if (!cond) failures++; };
const BASE_ACCOUNT = { uid: 'user-1', email: 'user@example.com', provider: 'google.com' };
const PLUS_ACCOUNT = { ...BASE_ACCOUNT, status: 'plus', plan: { name: 'Pleiad Plus' },
  limits: { hosts: 3, creditsPerMonth: 500, syncBytes: 100 }, usage: { credits: 120, resetAt: '2026-11-01T00:00:00+09:00' }, sync: { enabled: false } };

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `delegation-plus-${name}.png`) }); } };
/** 外に開かれた URL を順に取る */
let externalSeen = 0;
async function nextExternal() {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const lines = fs.existsSync(captureFile) ? fs.readFileSync(captureFile, 'utf8').trim().split('\n').filter(Boolean) : [];
    if (lines.length > externalSeen) { externalSeen = lines.length; return lines.at(-1); }
    if (Date.now() > deadline) throw new Error('open-external が来ない');
    await new Promise(r => setTimeout(r, 50));
  }
}

const choice = page => page.locator('#delegationPanel').getByRole('button', { name: /^使う AI: / });
const chosen = async page => (await choice(page).innerText()).trim();
const row = page => page.locator('#delegationPanel .setting-row').filter({ has: page.getByRole('button', { name: /^使う AI: / }) });
/** 行の名前の下の文（送り先・使えない理由・直す操作） */
const line = async page => (await row(page).locator('.setting-row-desc').innerText()).trim();
const menuOf = page => page.getByRole('menu', { name: '使う AI' });
async function openChoices(page) {
  if (!await menuOf(page).count()) await choice(page).click();
  await menuOf(page).waitFor();
  return menuOf(page);
}
async function closeChoices(page) {
  if (await menuOf(page).count()) await page.keyboard.press('Escape');
  await menuOf(page).waitFor({ state: 'detached' });
}
/** 一覧を開いて、並び・印・選べるかを読んで閉じる */
async function choices(page) {
  const menu = await openChoices(page);
  const items = await menu.locator('[role^="menuitem"]').evaluateAll(nodes => nodes.map(node => ({
    text: node.innerText.replace(/\s+/g, ' ').trim(), checked: node.getAttribute('aria-checked') === 'true',
    disabled: node.getAttribute('aria-disabled') === 'true' || node.disabled === true,
  })));
  await closeChoices(page);
  return items;
}
const plusItem = items => items.find(item => item.text.startsWith('Pleiad Plus') && !item.text.includes('にログイン'));
async function choose(page, name) {
  const menu = await openChoices(page);
  await menu.getByRole('menuitemradio', { name }).click();
}

async function prepareHost({ port, token }) {
  const client = await open({ port, token });
  try {
    await client.cmd('authLogin', { backend: 'fake' });
    await client.cmd('completeSetup', { backend: 'fake' });
  } finally {
    client.ws.close();
  }
}

async function newPage(ctx, url) {
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'load' });
  await openDelegation(page);
  return page;
}

async function openDelegation(page) {
  await page.locator('#settings').click();
  await openSettingsPage(page, 'delegation', 'detail');
  await choice(page).waitFor();
}

try {
  server = await startServer({ dataDir, entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
    env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: captureFile } });
  const url = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  await prepareHost(server);
  const admin = await open({ port: server.port, token: server.token });
  browser = await chromium.launch({ executablePath: chromiumPath() });
  const [VW, VH] = (process.env.SHOT_VIEWPORT || '1280x820').split('x').map(Number);
  const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, colorScheme: process.env.SHOT_COLOR || 'light', locale: process.env.SHOT_LOCALE || 'ja-JP' });
  const page = await newPage(ctx, url);
  page.on('console', m => { if (m.type() === 'error') console.log('DBG console:', m.text()); });
  page.on('pageerror', e => console.log('DBG pageerror:', e.message));

  /** ログアウト後の入口の「ログイン」→ 偽のログインのページを辿って入り直す（保存先が Plus なので、行は入口の下にある） */
  async function signInViaEntrance(account) {
    plus.state.accounts['user-1'] = account;
    await page.locator('.plus-entrance-panel button:has-text("ログイン")').first().click();
    const loginUrl = await nextExternal();
    const ext = await ctx.newPage();
    for (let i = 0; i < 3 && !(await ext.goto(loginUrl, { waitUntil: 'commit', timeout: 10_000 }).then(() => true).catch(() => false)); i++);
    await ext.waitForURL('**/callback*', { timeout: 15_000 }).catch(() => {});
    let signedIn = false;
    for (let i = 0; i < 150; i++) { if ((await admin.cmd('plusStatus')).signedIn) { signedIn = true; break; } await new Promise(r => setTimeout(r, 100)); }
    if (!signedIn) throw new Error('plusStatus.signedIn にならない ' + JSON.stringify(await admin.cmd('plusStatus')));
    await until(async () => plusItem(await choices(page))?.text.includes('user@example.com'), 'メールが見える');
    await ext.close();
  }
  /** 設定 › Pleiad Plus のログイン・ログアウトで入れ替える（行の無い状態を作るとき） */
  async function plusLogin(account) {
    plus.state.accounts['user-1'] = account;
    await admin.cmd('plusLogin');
    const loginUrl = await nextExternal();
    const ext = await ctx.newPage();
    for (let i = 0; i < 3 && !(await ext.goto(loginUrl, { waitUntil: 'commit', timeout: 10_000 }).then(() => true).catch(() => false)); i++);
    await ext.waitForURL('**/callback*', { timeout: 15_000 }).catch(() => {});
    await ext.close();
    for (let i = 0; i < 100; i++) {
      if ((await admin.cmd('plusStatus')).signedIn) return;
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error('ログインが終わらない');
  }
  const signOut = () => admin.cmd('plusLogout');
  const until = async (fn, label, ms = 15_000) => {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) { last = await fn(); if (last) return last; await new Promise(r => setTimeout(r, 80)); }
    throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)}`);
  };

  // ---- 1. ログインしていない: 一覧の一番上に「Pleiad Plus にログイン…」。Plus は選べない ----
  {
    const items = await choices(page);
    ok('未ログイン: 一覧の一番上が「Pleiad Plus にログイン…」', items[0]?.text === 'Pleiad Plus にログイン…', JSON.stringify(items));
    ok('未ログイン: Plus そのものは選べない', !plusItem(items), JSON.stringify(items));
    ok('未ログイン: キーを登録する口がある', items.some(item => item.text === 'キーを登録…'), JSON.stringify(items));
    ok('未ログイン: 選ぶ前から、何をどこへ送るかが出る', (await line(page)).includes('依頼文と作業の種類を OpenRouter に送ります'), await line(page));
    ok('未ログイン: 「使わない」を選んだ状態', items.find(item => item.text.startsWith('使わない'))?.checked === true && await chosen(page) === '使わない', await chosen(page));
    await shot(page, 'signed-out');
  }

  // ---- 2. 一覧の「ログイン」→ Plus のログインが始まる ----
  {
    await (await openChoices(page)).getByRole('menuitem', { name: 'Pleiad Plus にログイン…' }).click();
    const loginUrl = await nextExternal();
    ok('一覧の「ログイン」は Plus のログインを始める（外へ開く）', loginUrl.startsWith(`${plus.url}/login`), loginUrl);
    const ext = await ctx.newPage();
    plus.state.accounts['user-1'] = PLUS_ACCOUNT;
    for (let i = 0; i < 3 && !(await ext.goto(loginUrl, { waitUntil: 'commit', timeout: 10_000 }).then(() => true).catch(() => false)); i++);
    await ext.waitForURL('**/callback*', { timeout: 15_000 }).catch(() => {});
    await until(async () => plusItem(await choices(page))?.text.includes('user@example.com'), 'メールが見える');
    await ext.close();
  }

  // ---- 3. plus（自動で plus が選ばれる）----
  {
    const items = await choices(page), item = plusItem(items);
    ok('plus: メールが出る・選べる・印がつく', item.text.includes('user@example.com') && !item.disabled && item.checked, JSON.stringify(items));
    ok('plus: 印は 1 つだけ', items.filter(entry => entry.checked).length === 1, JSON.stringify(items));
    ok('plus: 行に、送る先が出る', await chosen(page) === 'Pleiad Plus' && (await line(page)).includes('Pleiad Plus'), await line(page));
    await shot(page, 'plus');
  }

  // ---- 4. OpenRouter のキーを登録して選ぶ → plus の印が消える ----
  {
    await admin.cmd('setApiKey', { provider: 'openrouter', key: KEY });
    // apiKeysChanged → refresh → 描き直しが済むまで（一覧に登録したキーが入るまで）
    const keyItem = items => items.find(item => item.text.includes('OpenRouter ·'));
    await until(async () => keyItem(await choices(page)), '一覧に登録したキー', 60_000);
    await choose(page, /OpenRouter ·/);
    await until(async () => keyItem(await choices(page))?.checked, 'OpenRouter に印', 60_000);
    ok('OpenRouter を選ぶと plus の印が消える', !plusItem(await choices(page)).checked);
    const part = await line(page);
    ok('行に選んだキーの名前と、送る先と「キーを管理」が出る', await chosen(page) !== 'Pleiad Plus' && ['OpenRouter に送', 'キーを管理'].every(text => part.includes(text)), `${await chosen(page)} / ${await line(page)}`);
    // 「キーを管理」は、キーを置いてあるページを開く
    await page.locator('#delegationPanel').getByRole('button', { name: 'キーを管理' }).click();
    await until(async () => await page.locator('#settingsTitle').innerText() === '秘密情報と変数', '秘密情報と変数のページ', 15_000);
    ok('「キーを管理」で、秘密情報と変数のページが開く', true);
    await openDelegation(page);
    // もう一度 Plus を選ぶ → OpenRouter の印が消える
    await choose(page, /^Pleiad Plus/);
    await until(async () => plusItem(await choices(page))?.checked, 'plus に印', 60_000);
    ok('plus を選ぶと OpenRouter の印が消える', !keyItem(await choices(page)).checked);
    await shot(page, 'plus-chosen');
  }

  // ---- 5. 上限に達した → メール＋「今月の上限に達しました（… に戻ります）」・選べる ----
  await signOut();
  await signInViaEntrance({ ...PLUS_ACCOUNT, usage: { credits: 500, resetAt: '2026-12-01T00:00:00+09:00' } });
  {
    const item = plusItem(await choices(page));
    ok('上限: メールと「今月の上限に達しました（… に戻ります）」', ['user@example.com', '今月の上限に達しました', 'に戻ります'].every(text => item.text.includes(text)), item.text);
    ok('上限: 選べる（選んだままにできる）', !item.disabled);
    await shot(page, 'limit');
  }

  // ---- 6. plus を選んだままログアウト → 印は残る・効き目は「キーが無い」 ----
  {
    if (await chosen(page) !== 'Pleiad Plus') await choose(page, /^Pleiad Plus/);
    await until(async () => await chosen(page) === 'Pleiad Plus', 'plus を選ぶ');
    ok('上限: 選んでいる間は、行の下にも理由と「アカウントを管理」が出る', /今月の上限に達しました[^]*アカウントを管理/.test(await line(page)), await line(page));
    await signOut();
    // 保存先が Plus のログアウトは、ログインの入口へ戻る（states.md「ログアウト（保存先が Plus）」）。
    // ［この PC に保存して始める］で画面が開き直るので、同じ設定を開き直して確かめる
    await page.waitForSelector('.plus-entrance-panel :text("Pleiad Plus にログイン")');
    const reopened = page.waitForEvent('load', { timeout: 15_000 });
    await page.locator('.plus-entrance-panel button:has-text("この PC に保存して始める")').click();
    await reopened;
    await openDelegation(page);
    await until(async () => (await line(page)).includes('ログインしていません'), 'ログインしていません');
    const item = plusItem(await choices(page));
    ok('ログアウト: plus の印は残る・選び直せない', item?.checked && item.disabled && await chosen(page) === 'Pleiad Plus', JSON.stringify(item));
    ok('ログアウト: 行の下から、そのままログインできる', await row(page).getByRole('button', { name: 'ログイン', exact: true }).isVisible(), await line(page));
    ok('ログアウト: 効き目の文は「キーが無い」と同じ（難しさを「中」と扱う）', (await page.locator('.settings-content .settings-page-head').innerText()).includes('難しさをいつも「中」として選びます'));
    await shot(page, 'plus-checked-signedout');
  }

  // ---- 7. free ----
  // PC に保存して始めた後の入り直しは、人が替わって画面が開き直る。待って同じ設定を開き直す
  const reopenedByLogin = page.waitForEvent('load', { timeout: 15_000 });
  await plusLogin({ ...BASE_ACCOUNT, status: 'free', plan: null, limits: null, usage: null, sync: null });
  await reopenedByLogin;
  await openDelegation(page);
  await until(async () => plusItem(await choices(page))?.text.includes('Pleiad Plus を使っていません'), 'free の文言');
  {
    ok('free: 「Pleiad Plus を使っていません」・選べない', plusItem(await choices(page)).disabled);
    await shot(page, 'free');
  }

  // ---- 8. disabled ----
  await signOut();
  await plusLogin({ ...BASE_ACCOUNT, status: 'disabled', plan: null, limits: null, usage: null, sync: null });
  // 保存先が Plus の停止は入口で開かせない（states.md「停止」）。この PC に保存して始めると、下の設定に戻る
  await page.waitForSelector('.plus-entrance-panel :text("アカウントが停止されています")', { timeout: 15_000 });
  await page.locator('.plus-entrance-panel button:has-text("この PC に保存して始める")').click();
  await page.waitForSelector('.plus-entrance-panel', { state: 'detached' });
  await until(async () => plusItem(await choices(page))?.text.includes('Pleiad Plus を使っていません'), 'disabled の文言');
  ok('disabled: 「Pleiad Plus を使っていません」・選べない', plusItem(await choices(page)).disabled);
  await shot(page, 'disabled');
  await signOut();

  // ---- 9. state: off → 一覧に Plus を出さない ----
  {
    plus.state.state = 'off';
    await admin.cmd('plusLogin').catch(() => {});   // config を取り直させる（off で断られる）
    await until(async () => !(await choices(page)).some(item => item.text.includes('Pleiad Plus')), 'off で Plus が消える');
    ok('state:off → Pleiad Plus を一覧にも行にも出さない', !`${await chosen(page)} ${await line(page)}`.includes('Pleiad Plus') && (await choices(page)).some(item => item.text === 'キーを登録…'),
      `${await chosen(page)} / ${await line(page)}`);
    await shot(page, 'state-off');
    plus.state.state = 'on';
  }
  await ctx.close();

  // ---- 10. PLEIAD_PLUS=0 → 一覧に Plus を出さない ----
  {
    const dataDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-deleg-plus-off-'));
    const capture2 = path.join(dataDir2, 'external.log');
    const server2 = await startServer({ dataDir: dataDir2, entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
      env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PLUS_API: plus.url, PLEIAD_PLUS: '0', PLUS_EXTERNAL_CAPTURE: capture2 } });
    try {
      await prepareHost(server2);
      const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 1000 }, locale: 'ja-JP' });
      const page2 = await newPage(ctx2, `http://127.0.0.1:${server2.port}/?token=${server2.token}`);
      const items = await choices(page2);
      ok('PLEIAD_PLUS=0 → Pleiad Plus を出さない。キーは登録できる', !items.some(item => item.text.includes('Pleiad Plus')) && items.some(item => item.text === 'キーを登録…'), JSON.stringify(items));
      await ctx2.close();
    } finally {
      await server2.stop().catch(() => {});
      try { fs.rmSync(dataDir2, { recursive: true, force: true }); } catch {}
    }
  }
} finally {
  await browser?.close().catch(() => {});
  await server?.stop().catch(() => {});
  await plus.close().catch(() => {});
  place.close();
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
if (failures) { console.error(`\n失敗 ${failures} 件`); process.exit(1); }
console.log('\n全て通過');
