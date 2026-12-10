// プロフィール画像（設定・変更・削除）。実ブラウザーでログイン → アカウントのメニューから画像を選び、位置を合わせて保存 →
// 丸に出る → 設定 › Pleiad Plus の行・削除の確かめ・Google の写真、までを偽の Plus（tests/lib/fake-plus.mjs）だけと話して通す。
// 実行: node tests/browser/plus-avatar.mjs   （PLUS_SHOTS=<ディレクトリ> で場面ごとの画像を撮る。明暗 × 1280/360）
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

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-plus-avatar-'));
const captureFile = path.join(dataDir, 'external.log');
const plus = await startFakePlus();
let server, browser, failures = 0;
const ok = (name, cond, extra = '') => { console.log(`  ${cond ? 'OK' : 'NG'}  ${name}${cond ? '' : `  — ${extra}`}`); if (!cond) failures++; };

const ACCOUNT = { uid: 'user-1', email: 'user@example.com', provider: 'google.com', status: 'free', plan: null, limits: null, usage: null, sync: null,
  displayName: '山田 花子', avatarVersion: null, googlePhoto: true };

try {
  fs.writeFileSync(path.join(dataDir, 'onboarding.json'), JSON.stringify({ seen: true, setupComplete: true }));
  server = await startServer({ dataDir, entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
    env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: captureFile, PLEIAD_OS_OPEN: 'dry',
      HOME: dataDir, USERPROFILE: dataDir, CLAUDE_CONFIG_DIR: path.join(dataDir, '.claude'), CODEX_HOME: path.join(dataDir, '.codex') } });
  const client = await openWs(server);
  try { await client.cmd('authLogin', { backend: 'fake' }); } finally { client.ws.close(); }
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light', locale: 'ja-JP' });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}`, { waitUntil: 'load' });
  await page.waitForSelector('html[data-agent-gate]', { state: 'attached' });

  /** 画面の canvas で絵を作る（写真の代わり。横長・縦長の差が分かるよう、地の色と円を描く） */
  const picture = (width, height, type, hue) => page.evaluate(async ({ width, height, type, hue }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    const gradient = context.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, `hsl(${hue} 70% 62%)`); gradient.addColorStop(1, `hsl(${hue + 60} 70% 40%)`);
    context.fillStyle = gradient; context.fillRect(0, 0, width, height);
    context.fillStyle = '#fff'; context.beginPath(); context.arc(width / 2, height * 0.42, Math.min(width, height) * 0.2, 0, 7); context.fill();
    context.fillRect(width * 0.3, height * 0.66, width * 0.4, height * 0.34);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, type, 0.9));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, { width, height, type, hue });
  const photoPath = path.join(dataDir, 'photo.png');
  fs.writeFileSync(photoPath, Buffer.from(await picture(900, 600, 'image/png', 200)));
  plus.state.googlePhoto = Buffer.from(await picture(256, 256, 'image/jpeg', 20));

  // ログイン（偽のログインのページ）
  async function signIn() {
    plus.state.accounts['user-1'] = { ...ACCOUNT };
    await page.locator('#settings').click();
    await page.waitForSelector('#settingsView:not([hidden])');
    await page.locator('#settings-category-account').click();
    await page.waitForSelector('#plusPanel:not([hidden])');
    await page.locator('#plusPanel button:has-text("ログイン")').first().click();
    const deadline = Date.now() + 10_000;
    let loginUrl;
    while (!loginUrl && Date.now() < deadline) {
      loginUrl = fs.existsSync(captureFile) ? fs.readFileSync(captureFile, 'utf8').trim().split('\n').filter(Boolean).at(-1) : undefined;
      if (!loginUrl) await new Promise(r => setTimeout(r, 50));
    }
    const ext = await ctx.newPage();
    await ext.goto(loginUrl);
    await page.waitForSelector('#plusPanel button:has-text("ログアウト")', { timeout: 15_000 });
    await ext.close();
    await page.waitForSelector('#plusPanel :text("user@example.com")', { timeout: 15_000 });
  }
  const shot = async name => {
    if (!SHOTS) return;
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, `avatar-${name}.png`), animations: 'disabled' });
  };
  /** 1280/360 × 明/暗 の 4 枚（前の場面の状態のまま） */
  async function shots(name, prepare) {
    if (!SHOTS) return;
    for (const [scheme, width, height] of [['light', 1280, 900], ['dark', 1280, 900], ['light', 360, 800], ['dark', 360, 800]]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height });
      await prepare?.();
      await shot(`${name}-${scheme}-${width}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  const openMenu = async () => {
    await page.locator('#sideAvatar').click();
    const menu = page.getByRole('menu', { name: 'アカウント' });
    await menu.waitFor();
    return menu;
  };
  const closeMenu = async () => { await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' }).catch(() => {}); };
  const railImage = () => page.locator('#sideAvatar img.account-face-img:not([data-pending])').count();

  await signIn();

  // ---- 1. 画像が無い: 1 字のまま。メニューに「プロフィール画像を変える」 ----
  {
    const menu = await openMenu();
    const names = await menu.getByRole('menuitem').allTextContents();
    ok('画像なし: 丸は 1 字で、メニューに画像の行がある', (await page.locator('#sideAvatar .side-av').innerText()).startsWith('U') && names.includes('プロフィール画像を変える'), names.join('|'));
    await shots('menu-none', async () => { if (await page.getByRole('menu').count() === 0) await openMenu(); });
    await closeMenu();
  }

  // ---- 2. ファイルを選ぶ → 位置を合わせる → 保存 ----
  {
    await openMenu();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: 'プロフィール画像を変える' }).click();
    await (await chooser).setFiles(photoPath);
    const dialog = page.getByRole('dialog', { name: '画像の位置を合わせる' });
    await dialog.waitFor();
    await page.waitForFunction(() => !document.querySelector('.avatar-crop [aria-busy]') && document.querySelector('.avatar-crop-canvas'));
    await page.waitForTimeout(300);
    ok('位置を合わせる画面: 大きさのつまみと、保存が押せる', await dialog.getByRole('slider', { name: '大きさ' }).count() === 1 && await dialog.getByRole('button', { name: '保存' }).isEnabled());
    // 大きさを動かすと、保存の画像の切り抜きが変わる（つまみを最大にして、矢印キーで少しずらす）
    await dialog.getByRole('slider', { name: '大きさ' }).fill('1.6');
    await dialog.locator('canvas').focus();
    await page.keyboard.press('ArrowLeft');
    await shots('crop');
    const before = plus.state.avatars?.['user-1'];
    await dialog.getByRole('button', { name: '保存' }).click();
    await page.waitForSelector('#sideAvatar img.account-face-img:not([data-pending])', { timeout: 10_000 });
    const saved = plus.state.avatars?.['user-1'];
    ok('保存: Plus に WebP（か JPEG）が 100 KB 以下で届き、版が付く', !before && Boolean(saved) && saved.bytes.length <= 102400 && /^image\/(webp|jpeg)$/.test(saved.type) && plus.state.accounts['user-1'].avatarVersion === 1,
      JSON.stringify({ type: saved?.type, size: saved?.bytes.length }));
    const size = await page.evaluate(() => new Promise(resolve => {
      const img = document.querySelector('#sideAvatar img.account-face-img');
      resolve(img ? { w: img.naturalWidth, h: img.naturalHeight } : null);
    }));
    ok('保存した画像は 256×256', size?.w === 256 && size?.h === 256, JSON.stringify(size));
    ok('保存したら位置合わせの画面は閉じる', await page.getByRole('dialog').count() === 0);
    const menu = await openMenu();
    ok('画像あり: メニューの見出しに画像とメールが出る', await menu.locator('.account-menu-head img.account-face-img').count() === 1 && (await menu.innerText()).includes('user@example.com'));
    await shots('menu-img', async () => { if (await page.getByRole('menu').count() === 0) await openMenu(); });
    await closeMenu();
  }

  // ---- 3. 設定 › Pleiad Plus の行 ----
  {
    await page.locator('#settings').click();
    await page.waitForSelector('#settingsView:not([hidden])');
    await page.locator('#settings-category-account').click();
    await page.waitForSelector('#plusPanel:not([hidden])');
    const row = page.locator('#plusPanel');
    await row.locator('[data-fk="avatarChange"]').waitFor();
    ok('設定の行: 画像を変える・削除が並ぶ', await row.locator('[data-fk="avatarChange"]').count() === 1 && await row.locator('[data-fk="avatarDelete"]').count() === 1);
    ok('設定の行: 丸に画像が出ている', await row.locator('img.account-face-img:not([data-pending])').count() >= 1);
    await shots('settings-img');
  }

  // ---- 4. 削除: 確かめ → 削除 → 1 字に戻る ----
  {
    await page.locator('#plusPanel [data-fk="avatarDelete"]').click();
    const dialog = page.getByRole('dialog', { name: 'プロフィール画像を削除しますか？' });
    await dialog.waitFor();
    ok('削除の確かめ: 押すまで消えない', Boolean(plus.state.avatars['user-1']) && await dialog.locator('.account-face').count() === 2);
    await shots('delete');
    await dialog.getByRole('button', { name: '削除' }).click();
    await page.waitForFunction(() => document.querySelectorAll('#sideAvatar img.account-face-img').length === 0, null, { timeout: 10_000 });
    ok('削除: Plus の画像が消え、丸は 1 字に戻る', !plus.state.avatars['user-1'] && plus.state.accounts['user-1'].avatarVersion === null && await railImage() === 0);
    ok('削除: 設定の行から削除ボタンが消える', await page.locator('#plusPanel [data-fk="avatarDelete"]').count() === 0);
    await shots('settings-none');
  }

  // ---- 5. Google の写真を使う ----
  {
    await page.locator('#plusPanel [data-fk="avatarChange"]').click();
    await page.getByRole('menuitem', { name: 'Google の写真を使う' }).click();
    await page.waitForSelector('#sideAvatar img.account-face-img:not([data-pending])', { timeout: 10_000 });
    ok('Google の写真: 写した画像が丸に出る', Boolean(plus.state.avatars['user-1']) && plus.state.avatars['user-1'].type === 'image/jpeg');
  }

  // ---- 6. 失敗: 大きすぎる・使えない画像は分かる言葉で出る ----
  {
    fs.writeFileSync(path.join(dataDir, 'not-image.png'), 'this is not an image');
    await openMenu();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: 'プロフィール画像を変える' }).click();
    await (await chooser).setFiles(path.join(dataDir, 'not-image.png'));
    const dialog = page.getByRole('dialog', { name: '画像の位置を合わせる' });
    await dialog.waitFor();
    await dialog.getByText('この画像は使えません。別の画像を選んでください。').waitFor({ timeout: 10_000 });
    ok('使えない画像: 保存は押せず、理由が出る', await dialog.getByRole('button', { name: '保存' }).isDisabled());
    await shots('error');
    await page.keyboard.press('Escape');
  }
} finally {
  await browser?.close().catch(() => {});
  await server?.stop().catch(() => {});
  await plus.close().catch(() => {});
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
if (failures) { console.error(`\n失敗 ${failures} 件`); process.exit(1); }
console.log('\n全て通過');
