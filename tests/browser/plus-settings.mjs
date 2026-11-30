// 設定 › Pleiad Plus の画面（web/plus-settings.mjs）。実ブラウザーでログイン → 状態ごとの中身を見る。
// 偽の Plus（tests/lib/fake-plus.mjs）だけと話す。外のブラウザーで開く URL は tests/lib/plus-main-port.mjs が
// PLUS_EXTERNAL_CAPTURE のファイルに記録する（OS のブラウザーは開かない）。
// 実行: node tests/browser/plus-settings.mjs   （PLUS_SHOTS=<ディレクトリ> で場面ごとの画像を撮る。明暗 × 1280/360）
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../lib/server.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { open as openWs } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const SHOTS = process.env.PLUS_SHOTS || '';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-plus-ui-'));
const captureFile = path.join(dataDir, 'external.log');
const plus = await startFakePlus();
let server, browser, failures = 0;
const ok = (name, cond, extra = '') => { console.log(`  ${cond ? 'OK' : 'NG'}  ${name}${cond ? '' : `  — ${extra}`}`); if (!cond) failures++; };

const BASE_ACCOUNT = { uid: 'user-1', email: 'user@example.com', provider: 'google.com' };
const PLUS_ACCOUNT = { ...BASE_ACCOUNT, status: 'plus', plan: { name: 'Pleiad Plus' },
  limits: { hosts: 3, creditsPerMonth: 500, syncBytes: 100 }, usage: { credits: 120, resetAt: '2026-11-01T00:00:00+09:00' }, sync: { enabled: false } };

async function startPlusServer(dataDir, capture, env = {}) {
  fs.writeFileSync(path.join(dataDir, 'onboarding.json'), JSON.stringify({ seen: true, setupComplete: true }));
  const host = await startServer({ dataDir, entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
    env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: capture, AGENT_HOST_OS_OPEN: 'dry',
      HOME: dataDir, USERPROFILE: dataDir, CLAUDE_CONFIG_DIR: path.join(dataDir, '.claude'), CODEX_HOME: path.join(dataDir, '.codex'), ...env } });
  try {
    const client = await openWs(host);
    try { await client.cmd('authLogin', { backend: 'fake' }); } finally { client.ws.close(); }
    return host;
  } catch (err) {
    await host.stop();
    throw err;
  }
}

async function openSettings(page) {
  await page.waitForSelector('html[data-agent-gate]', { state: 'attached' });
  await page.locator('#settings').click();
  await page.waitForSelector('#settingsView:not([hidden])');
}

try {
  server = await startPlusServer(dataDir, captureFile);
  const url = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });

  const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `plus-${name}.png`) }); };
  const panelText = page => page.locator('#plusPanel').innerText();
  /** 外に開かれた URL を順に取る（ログインのページなど） */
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
  /** 1280/360 × 明/暗 の 4 枚を撮り、360 で横にあふれないことを確かめる */
  async function shots(page, name) {
    if (!SHOTS) return;
    await shot(page, `${name}-light-1280`);
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, `${name}-dark-1280`);
    await page.setViewportSize({ width: 360, height: 1000 });
    await shot(page, `${name}-light-360`);
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, `${name}-dark-360`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    ok(`${name}: 幅 360 で横にあふれない`, !overflow);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 1000 });
  }

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, colorScheme: 'light', locale: 'ja-JP' });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'load' });
  await openSettings(page);
  const openPlus = async () => { await page.locator('#plusTab').click(); await page.waitForSelector('#plusPanel:not([hidden])'); };
  await openPlus();
  /** アイコンの列のいちばん下の丸（アカウントの入口）を押して、メニューを開く。メニューは開いたままにする */
  const openAccountMenu = async () => {
    await page.locator('#sideAvatar').click();
    const menu = page.getByRole('menu', { name: 'アカウント' });
    await menu.waitFor();
    return { menu, names: await menu.getByRole('menuitem').allTextContents() };
  };

  // 「ログイン」→ 偽のログインのページ（別タブ）→ 戻って中身が出る、までを通す
  async function signIn() {
    await page.locator('#plusPanel button:has-text("ログイン")').first().click();
    const loginUrl = await nextExternal();
    const ext = await ctx.newPage();
    await ext.goto(loginUrl); // /login → ループバックへ 302 → セッションが completed
    await page.waitForSelector('#plusPanel button:has-text("ログアウト")', { timeout: 15_000 });
    await ext.close();
    // account はログインの直後に読まれる。メールが見えるまで待つ
    await page.waitForSelector('#plusPanel :text("user@example.com")', { timeout: 15_000 });
  }
  async function signOut() {
    await page.locator('#plusPanel button:has-text("ログアウト")').click();
    await page.waitForSelector('#plusPanel :text("ログインしていません")');
  }
  /** アカウントを差し替えて入り直す（config と account はログインのたびに読み直される） */
  async function signInAs(account) {
    plus.state.accounts['user-1'] = account;
    await signIn();
  }

  // ---- 1. ログインしていない ----
  {
    await page.waitForSelector('#plusPanel :text("ログインしていません")');
    const tx = await panelText(page);
    ok('未ログイン: 「ログインしていません」と「ログイン」', tx.includes('ログインしていません') && tx.includes('ログイン'), tx);
    await shots(page, 'signed-out');
    // アカウントの置き場は、設定の「Pleiad Plus」と、列のいちばん下の丸のメニューだけ（別の「アカウント」「プロフィール」は無い）
    const { names } = await openAccountMenu();
    ok('未ログイン: 丸は人のアイコンで、メニューは「Pleiad Plus にログイン」と「設定」', names.join('|') === 'Pleiad Plus にログイン|設定'
      && await page.locator('#sideAvatar .side-av').count() === 0, names.join('|'));
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'detached' });
    const duplicates = await page.locator('#settingsNav button').filter({ hasText: /^(アカウント|プロフィール)$/ }).count()
      + await page.locator('#sidePlus, .side-foot, .side-me, #localAccountPanel').count();
    ok('設定にも画面にも、別の「アカウント」「プロフィール」「リストの下の行」は無い', duplicates === 0, `duplicates=${duplicates}`);
    ok('設定の Pleiad Plus は 1 つだけ', await page.locator('#settingsNav button', { hasText: 'Pleiad Plus' }).count() === 1);
  }

  // ---- 2. ログインの途中 ----
  {
    // 列の丸のメニューの「Pleiad Plus にログイン」から始める（設定のボタンと同じ動き）
    await openAccountMenu();
    await page.getByRole('menuitem', { name: 'Pleiad Plus にログイン' }).click();
    await page.waitForSelector('#plusPanel :text("ブラウザーでログインしています")');
    ok('ログインの途中: 「やめる」が出る', (await panelText(page)).includes('やめる'));
    await shots(page, 'login-waiting');
    await nextExternal(); // 開こうとした URL を消費（次の場面と取り違えない）
    // やめる → 戻る
    await page.locator('#plusPanel button:has-text("やめる")').click();
    await page.waitForSelector('#plusPanel :text("ログインしていません")');
  }

  // ---- 3. free ----
  await signInAs({ ...BASE_ACCOUNT, status: 'free', plan: null, limits: null, usage: null, sync: null });
  ok('free: 課金設定が無い場合は「無料」のみ', (await panelText(page)).includes('無料') && !(await panelText(page)).includes('Pleiad Plus にする'));
  await shots(page, 'free');
  // 丸のメニュー: メール・設定・ログアウト。「設定」は Pleiad Plus のページを開き、「ログアウト」は設定のボタンと同じ
  {
    await page.locator('#generalTab').click();
    await page.waitForURL(/#pleiad\/settings\/general$/);
    const { menu, names } = await openAccountMenu();
    ok('ログイン中: 丸は頭文字で、メニューは「設定」と「ログアウト」',
      names.join('|') === '設定|ログアウト' && (await page.locator('#sideAvatar .side-av').innerText()) === 'U', names.join('|'));
    ok('ログイン中: メニューの上にメールが出る', (await menu.innerText()).includes('user@example.com'));
    await menu.getByRole('menuitem', { name: '設定' }).click();
    await page.waitForURL(/#pleiad\/settings\/plus$/);
    await page.waitForSelector('#plusPanel:not([hidden])');
    ok('「設定」で Pleiad Plus のページが開き、メニューは閉じる', await page.getByRole('menu').count() === 0);
    await openAccountMenu();
    await page.getByRole('menuitem', { name: 'ログアウト' }).click();
    await page.waitForSelector('#plusPanel :text("ログインしていません")');
    ok('メニューの「ログアウト」で、ログインしていない状態に戻る', await page.locator('#sideAvatar .side-av').count() === 0);
    await signInAs({ ...BASE_ACCOUNT, status: 'free', plan: null, limits: null, usage: null, sync: null });
  }

  // ---- 4. ログアウト → もとに戻る ----
  await signOut();
  ok('ログアウトで「ログインしていません」に戻る', true);

  // ---- 5. plus（今月の利用） ----
  await signInAs(PLUS_ACCOUNT);
  await page.waitForSelector('#plusPanel :text("今月の利用")');
  ok('plus: 今月の利用と Google の入り方', (await panelText(page)).includes('Google でログイン'), await panelText(page));
  await shots(page, 'plus');
  {
    // 1 つのページの中の並び: アカウント → 使用状況と請求・組織 → この PC の接続
    const tops = await page.evaluate(() => ['plusAccount', 'plusEntries', 'plusThisPc'].map(id => document.getElementById(id)?.getBoundingClientRect().top ?? null));
    const seen = tops.filter(top => top !== null);
    ok('Pleiad Plus のページは、アカウント → 使用状況と請求・組織 → この PC の順', tops[0] !== null && tops[2] !== null
      && seen.every((top, index) => index === 0 || top > seen[index - 1]), JSON.stringify(tops));
  }

  // ---- 6. 上限に達した ----
  await signOut();
  await signInAs({ ...PLUS_ACCOUNT, usage: { ...PLUS_ACCOUNT.usage, credits: 500 } });
  await page.waitForSelector('#plusPanel :text("上限に達しました")');
  await shots(page, 'plus-limit');

  // ---- 7. disabled ----
  await signOut();
  await signInAs({ ...BASE_ACCOUNT, status: 'disabled', plan: null, limits: null, usage: null, sync: null });
  await page.waitForSelector('#plusPanel :text("このアカウントは使えなくなっています")');
  await shots(page, 'disabled');

  // ---- 8. reachable: false（account の読み直しは 30 秒に 1 回まで。取り直しが効くまで札を押し直して待つ） ----
  await signOut();
  await signInAs(PLUS_ACCOUNT);
  plus.state.down = true;
  {
    const deadline = Date.now() + 60_000;
    for (;;) {
      if ((await panelText(page)).includes('サーバーへの接続に失敗しました')) break;
      if (Date.now() > deadline) { ok('reachable: false の行が出る', false); break; }
      await openPlus().catch(() => {});
      await page.waitForTimeout(1000);
    }
    ok('reachable: false の行が出る', (await panelText(page)).includes('サーバーへの接続に失敗しました'));
  }
  await shots(page, 'unreachable');
  plus.state.down = false;

  // ---- 8b. プランは読めるまで「無料」と言わない: 読み込み中は場所取り、読めなければ「再試行」、招待の名前はそのまま（承認 2026-10-21） ----
  let accountMode = 'ok';
  plus.route('GET', '/v1/account', async (req, res) => {
    if (accountMode === 'slow') await new Promise(r => setTimeout(r, 5000));
    const failed = accountMode === 'fail';
    res.writeHead(failed ? 503 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(failed ? { error: { code: 'unavailable', message: 'unavailable' } } : plus.state.accounts['user-1']));
  });
  await signOut();
  accountMode = 'slow';
  plus.state.accounts['user-1'] = { ...PLUS_ACCOUNT, plan: { name: 'Pleiad Plus（招待）' } };
  // signIn() は account のメールが出るまで待つので、読み込み中・読めなかったときを見るためにここでは入るだけにする
  async function signInNoWait() {
    await page.locator('#plusPanel button:has-text("ログイン")').first().click();
    const ext = await ctx.newPage();
    await ext.goto(await nextExternal());
    await page.waitForSelector('#plusPanel button:has-text("ログアウト")', { timeout: 15_000 });
    await ext.close();
  }
  await signInNoWait();
  await page.waitForSelector('#plusPanel .rm-skel', { timeout: 3000 });
  ok('読み込み中: プランは場所取りで「無料」と出さない、メールは出る', !(await panelText(page)).includes('無料') && (await panelText(page)).includes('@example.com'), await panelText(page));
  await shots(page, 'plan-loading');
  await page.waitForSelector('#plusPanel :text("Pleiad Plus（招待）")', { timeout: 15_000 });
  ok('招待: サーバーのプラン名をそのまま出す', (await panelText(page)).includes('Pleiad Plus（招待）'));
  await shots(page, 'plan-invited');
  await signOut();
  accountMode = 'fail';
  await signInNoWait();
  await page.waitForSelector('#plusPanel :text("読み込めませんでした")', { timeout: 15_000 });
  ok('読めなかった: 「読み込めませんでした」と「再試行」で、「無料」は出さない', (await panelText(page)).includes('再試行') && !(await panelText(page)).includes('無料'), await panelText(page));
  await shots(page, 'plan-failed');
  // キーボード: 「再試行」の手前の要素から Tab で移り、Enter で読み直す
  await page.locator('#plusPanel [data-fk="planRetry"]').evaluate(b => { const all = [...document.querySelectorAll('#plusPanel button, #plusPanel a[href]')]; all[all.indexOf(b) - 1]?.focus(); });
  await page.keyboard.press('Tab');
  ok('キーボード: 「再試行」にフォーカスが乗る', await page.evaluate(() => document.activeElement?.dataset.fk) === 'planRetry');
  if (SHOTS) { await page.waitForTimeout(600); await shot(page, 'plan-failed-focus-light-1280'); } // 明暗を戻した後の色の移りを待つ
  accountMode = 'ok';
  await page.keyboard.press('Enter');
  await page.waitForSelector('#plusPanel :text("Pleiad Plus（招待）")', { timeout: 15_000 });
  ok('「再試行」で読み直してプラン名が出る', !(await panelText(page)).includes('読み込めませんでした'));

  // ---- 9. maintenance（ログインのたびに config を取り直すので、入り直して出す） ----
  await signOut();
  plus.state.state = 'maintenance';
  await page.locator('#plusPanel button:has-text("ログイン")').first().click().catch(() => {});
  await openPlus();
  await page.waitForSelector('#plusPanel :text("Pleiad Plus はメンテナンス中です")', { timeout: 15_000 });
  await shots(page, 'maintenance');
  plus.state.state = 'on';

  // ---- 10. この PC の行（host）→ 確かめの窓 ----
  // host は B4 がサーバー側の session.setHost で入れる（この issue では WS から変えられない）。
  // 実物の renderPlus をページの中で走らせてこの PC の行と確かめの窓を撮る（行とコマンドの出し方は単体試験で確かめる）
  const renderHost = confirming => page.evaluate(async (confirming) => {
    const { renderPlus } = await import('/plus-settings.mjs');
    const status = { available: true, state: 'on', needsUpdate: false, signedIn: true, login: { phase: 'idle' }, reachable: true, error: null,
      account: { uid: 'user-1', email: 'user@example.com', provider: 'google.com', status: 'plus', plan: { name: 'Pleiad Plus' },
        limits: { creditsPerMonth: 500 }, usage: { credits: 120, resetAt: '2026-11-01T00:00:00+09:00' } },
      urls: { account: 'http://127.0.0.1:9/account', profile: null }, host: { state: 'taken' } };
    document.getElementById('plusPanel').replaceChildren(...renderPlus(status, { send: () => {}, openExternal: () => {}, askRebind: () => {}, cancelRebind: () => {}, confirming }));
  }, confirming);
  await renderHost(false);
  await page.waitForSelector('#plusPanel :text("つなぎ直す")');
  await shots(page, 'host-taken');
  await renderHost(true);
  await page.waitForSelector('#plusPanel :text("作り直す")');
  ok('確かめの窓が出る', (await panelText(page)).includes('この PC の鍵を作り直します'));
  await shots(page, 'host-confirm');
  await ctx.close();

  // ---- 11. available === false → メニューの項目ごと出さない（AGENT_HOST_PLUS=0 の別のサーバーで確かめる） ----
  {
    const dataDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-plus-off-'));
    const capture2 = path.join(dataDir2, 'external.log');
    const server2 = await startPlusServer(dataDir2, capture2, { AGENT_HOST_PLUS: '0' });
    try {
      const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 1000 }, locale: 'ja-JP' });
      const page2 = await ctx2.newPage();
      await page2.goto(`http://127.0.0.1:${server2.port}/?token=${server2.token}`, { waitUntil: 'load' });
      await openSettings(page2);
      const hidden = await page2.evaluate(() => document.getElementById('plusTab').hidden);
      ok('available === false → メニューに Pleiad Plus は出ない', hidden === true, `hidden=${hidden}`);
      ok('available === false → 列のいちばん下の丸（アカウントの入口）も出ない', await page2.locator('#sideAvatar').count() === 0);
      await ctx2.close();
    } finally {
      await server2.stop().catch(() => {});
      try { fs.rmSync(dataDir2, { recursive: true, force: true }); } catch {}
    }
  }

  // ---- 12. visibility: optin で端末の印が無い → 同じく項目ごと出さない ----
  {
    plus.state.visibility = 'optin';
    const dataDir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-plus-optin-'));
    const capture3 = path.join(dataDir3, 'external.log');
    const server3 = await startPlusServer(dataDir3, capture3);
    try {
      const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 1000 }, locale: 'ja-JP' });
      const page3 = await ctx3.newPage();
      await page3.goto(`http://127.0.0.1:${server3.port}/?token=${server3.token}`, { waitUntil: 'load' });
      await openSettings(page3);
      const hidden = await page3.evaluate(() => document.getElementById('plusTab').hidden);
      ok('visibility: optin・印無し → メニューに Pleiad Plus は出ない', hidden === true, `hidden=${hidden}`);
      await ctx3.close();
    } finally {
      await server3.stop().catch(() => {});
      try { fs.rmSync(dataDir3, { recursive: true, force: true }); } catch {}
      plus.state.visibility = 'public';
    }
  }
} finally {
  await browser?.close().catch(() => {});
  await server?.stop().catch(() => {});
  await plus.close().catch(() => {});
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
if (failures) { console.error(`\n失敗 ${failures} 件`); process.exit(1); }
console.log('\n全て通過');
