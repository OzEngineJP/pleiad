// 設定 › 委譲 › 詳細「使う AI」の打鍵（実ブラウザー）:
//   1 つの選択に Pleiad Plus・登録したキー・「キーを登録…」が並び、選べるのは 1 つだけ。Plus の状態（メール・上限・未契約）は
//   メニューの項目の 2 行目に、選んだ Plus が使えない理由と直す操作は行の説明に出る。
//   未ログインの「Pleiad Plus にログイン…」は Plus のログイン（外に開く URL を記録）を始める。state: off / PLEIAD_PLUS=0 では Plus を出さない。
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

const aiRow = page => page.locator('#delegationPanel .setting-row', { has: page.locator('.ai-choice-btn:not(.rt-judge)') });
const aiButton = page => page.locator('#delegationPanel .ai-choice-btn:not(.rt-judge)');
const chosen = async page => (await aiButton(page).innerText()).trim();
const menuItems = page => page.getByRole('menu', { name: '使う AI' }).locator(':is([role=menuitem],[role=menuitemradio])');
/** 選択を開いて項目を読む。keep でなければ Esc で閉じる */
async function choices(page, { keep = false } = {}) {
  if (!(await menuItems(page).count())) await aiButton(page).click();
  await menuItems(page).first().waitFor();
  const list = await menuItems(page).evaluateAll(rows => rows.map(row => ({ name: row.querySelector('.lbl').textContent,
    note: row.querySelector('.note')?.textContent ?? '', checked: row.getAttribute('aria-checked') === 'true',
    selectable: !row.disabled && row.getAttribute('aria-disabled') !== 'true' })));
  if (!keep) { await page.keyboard.press('Escape'); await menuItems(page).first().waitFor({ state: 'detached' }); }
  return list;
}
const plusOf = list => list.find(one => one.name === 'Pleiad Plus') ?? null;
async function pick(page, name) {
  await choices(page, { keep: true });
  await menuItems(page).filter({ hasText: name }).first().click();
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
  await page.locator('#settingsNav #delegationTab').click();
  const detail = page.locator('#settingsView').getByRole('tab', { name: '詳細', exact: true });
  if (await detail.count()) await detail.click();
  await aiButton(page).waitFor();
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
    await until(async () => plusOf(await choices(page))?.note.includes('user@example.com'), '入り直したメール');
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

  // ---- 1. ログインしていない: Plus は選べず、「Pleiad Plus にログイン…」が並ぶ ----
  {
    const list = await choices(page);
    ok('未ログイン: 先頭は「Pleiad Plus にログイン…」', list[0]?.name === 'Pleiad Plus にログイン…', JSON.stringify(list));
    ok('未ログイン: Pleiad Plus は選べる項目に無い', !plusOf(list), JSON.stringify(list));
    ok('未ログイン: キーが無ければ「使わない」のままで、「キーを登録…」がある', (await chosen(page)) === '使わない' && list.at(-1).name === 'キーを登録…', JSON.stringify(list));
    ok('選ぶ前から、何をどこへ送るかを出す', (await aiRow(page).innerText()).includes('依頼文と作業の種類を OpenRouter に送ります'), await aiRow(page).innerText());
    await shot(page, 'signed-out');
  }

  // ---- 2. 「Pleiad Plus にログイン…」→ Plus のログインが始まる ----
  {
    await pick(page, 'Pleiad Plus にログイン…');
    const loginUrl = await nextExternal();
    ok('「Pleiad Plus にログイン…」は Plus のログインを始める（外へ開く）', loginUrl.startsWith(`${plus.url}/login`), loginUrl);
    const ext = await ctx.newPage();
    plus.state.accounts['user-1'] = PLUS_ACCOUNT;
    for (let i = 0; i < 3 && !(await ext.goto(loginUrl, { waitUntil: 'commit', timeout: 10_000 }).then(() => true).catch(() => false)); i++);
    await ext.waitForURL('**/callback*', { timeout: 15_000 }).catch(() => {});
    await until(async () => plusOf(await choices(page))?.note.includes('user@example.com'), 'メールが見える');
    await ext.close();
  }

  // ---- 3. plus（自動で両方に plus が選ばれる）----
  {
    const one = plusOf(await choices(page));
    ok('plus: メールが出る・選べる・印がつく', one.note.includes('user@example.com') && one.selectable && one.checked, JSON.stringify(one));
    ok('plus: 選択の名前は Pleiad Plus で、Plus 経由で送ることを出す', (await chosen(page)) === 'Pleiad Plus' && (await aiRow(page).innerText()).includes('Pleiad Plus 経由で OpenRouter に送ります'), await aiRow(page).innerText());
    await shot(page, 'plus');
  }

  // ---- 4. OpenRouter のキーを登録して選ぶ → plus の印が消える ----
  {
    await admin.cmd('setApiKey', { provider: 'openrouter', key: KEY });
    // apiKeysChanged → refresh → 描き直しが済むと、選択肢に登録したキーが入る
    const keyRow = list => list.find(one => one.note.startsWith('OpenRouter · '));
    await until(async () => keyRow(await choices(page)), '選択肢に登録したキー', 60000);
    const name = keyRow(await choices(page)).name;
    await pick(page, name);
    await until(async () => (await chosen(page)) === name, 'キーを選ぶ', 60000);
    const list = await choices(page);
    ok('キーを選ぶと plus の印が消える', keyRow(list).checked && !plusOf(list).checked, JSON.stringify(list));
    ok('キーを選ぶと、送り先と「キーを管理」を出す', (await aiRow(page).innerText()).includes('OpenRouter に送ります') && (await aiRow(page).innerText()).includes('キーを管理'), await aiRow(page).innerText());
    // もう一度 Plus を選ぶ → キーの印が消える（打鍵で: Enter で開き、Pleiad Plus を Enter で選ぶ）
    await aiButton(page).focus();
    await page.keyboard.press('Enter');
    await menuItems(page).filter({ hasText: 'Pleiad Plus' }).first().focus();
    await page.keyboard.press('Enter');
    await until(async () => (await chosen(page)) === 'Pleiad Plus', 'plus を選ぶ', 60000);
    ok('plus を選ぶとキーの印が消える', !keyRow(await choices(page)).checked);
    await shot(page, 'plus-chosen');
  }

  // ---- 5. 上限に達した → メール＋「今月の上限に達しました（… に戻ります）」・選べる ----
  await signOut();
  await signInViaEntrance({ ...PLUS_ACCOUNT, usage: { credits: 500, resetAt: '2026-12-01T00:00:00+09:00' } });
  {
    const one = plusOf(await choices(page));
    ok('上限: メールと「今月の上限に達しました（… に戻ります）」', one.note.includes('user@example.com') && one.note.includes('今月の上限に達しました') && one.note.includes('に戻ります'), JSON.stringify(one));
    ok('上限: 選べる（選んだままにできる）', one.selectable);
    ok('上限: 行の説明にも理由と「アカウントを管理」', /今月の上限に達しました[^]*アカウントを管理/.test(await aiRow(page).innerText()), await aiRow(page).innerText());
    await shot(page, 'limit');
  }

  // ---- 6. plus を選んだままログアウト → 選択は残る・効き目は「キーが無い」 ----
  {
    if ((await chosen(page)) !== 'Pleiad Plus') await pick(page, 'Pleiad Plus');
    await signOut();
    // 保存先が Plus のログアウトは、ログインの入口へ戻る（states.md「ログアウト（保存先が Plus）」）。
    // ［この PC に保存して始める］で画面が開き直るので、同じ設定を開き直して確かめる
    await page.waitForSelector('.plus-entrance-panel :text("Pleiad Plus にログイン")');
    const reopened = page.waitForEvent('load', { timeout: 15_000 });
    await page.locator('.plus-entrance-panel button:has-text("この PC に保存して始める")').click();
    await reopened;
    await openDelegation(page);
    await until(async () => (await aiRow(page).innerText()).includes('ログインしていません'), 'ログインしていません');
    const one = plusOf(await choices(page));
    ok('ログアウト: plus の選択は残る・選び直せない', one.checked && !one.selectable && (await chosen(page)) === 'Pleiad Plus', JSON.stringify(one));
    ok('ログアウト: 効き目は「キーが無い」と同じ（難しさを「中」と扱う）', (await page.locator('#settingsView').innerText()).includes('難しさをいつも「中」として選びます'), await page.locator('#settingsView').innerText());
    await shot(page, 'plus-checked-signedout');
  }

  // ---- 7. free ----
  // PC に保存して始めた後の入り直しは、人が替わって画面が開き直る。待って同じ設定を開き直す
  const reopenedByLogin = page.waitForEvent('load', { timeout: 15_000 });
  await plusLogin({ ...BASE_ACCOUNT, status: 'free', plan: null, limits: null, usage: null, sync: null });
  await reopenedByLogin;
  await openDelegation(page);
  await until(async () => plusOf(await choices(page))?.note.includes('Pleiad Plus を使っていません'), 'free の文言');
  {
    ok('free: 「Pleiad Plus を使っていません」・選べない', !plusOf(await choices(page)).selectable);
    await shot(page, 'free');
  }

  // ---- 8. disabled ----
  await signOut();
  await plusLogin({ ...BASE_ACCOUNT, status: 'disabled', plan: null, limits: null, usage: null, sync: null });
  // 保存先が Plus の停止は入口で開かせない（states.md「停止」）。この PC に保存して始めると、下の設定に戻る
  await page.waitForSelector('.plus-entrance-panel :text("アカウントが停止されています")', { timeout: 15_000 });
  await page.locator('.plus-entrance-panel button:has-text("この PC に保存して始める")').click();
  await page.waitForSelector('.plus-entrance-panel', { state: 'detached' });
  await until(async () => plusOf(await choices(page))?.note.includes('Pleiad Plus を使っていません'), 'disabled の文言');
  ok('disabled: 「Pleiad Plus を使っていません」・選べない', !plusOf(await choices(page)).selectable);
  await shot(page, 'disabled');
  await signOut();

  // ---- 9. state: off → 選択肢に Plus を出さない ----
  {
    plus.state.state = 'off';
    await admin.cmd('plusLogin').catch(() => {});   // config を取り直させる（off で断られる）
    await until(async () => (await choices(page)).every(one => !one.name.includes('Pleiad Plus')), 'off で消える');
    ok('state:off → 選択肢に Pleiad Plus もログインも出さない', (await choices(page)).some(one => one.name === 'キーを登録…'), '選択が開いていない');
    await shot(page, 'state-off');
    plus.state.state = 'on';
  }
  await ctx.close();

  // ---- 10. PLEIAD_PLUS=0 → 選択肢に Plus を出さない ----
  {
    const dataDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-deleg-plus-off-'));
    const capture2 = path.join(dataDir2, 'external.log');
    const server2 = await startServer({ dataDir: dataDir2, entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
      env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PLUS_API: plus.url, PLEIAD_PLUS: '0', PLUS_EXTERNAL_CAPTURE: capture2 } });
    try {
      await prepareHost(server2);
      const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 1000 }, locale: 'ja-JP' });
      const page2 = await newPage(ctx2, `http://127.0.0.1:${server2.port}/?token=${server2.token}`);
      const list = await choices(page2);
      ok('PLEIAD_PLUS=0 → 選択肢に Pleiad Plus もログインも出さない', list.length > 0 && list.every(one => !one.name.includes('Pleiad Plus')), JSON.stringify(list));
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
