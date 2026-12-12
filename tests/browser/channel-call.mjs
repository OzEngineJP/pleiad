// 同じ本人の 2 窓で、通話する窓と別のチャンネルにいる窓を試す。本人は同時に 1 席だけ持てる。
// 共有は、デスクトップの口（plyDesktop.callShare）と getDisplayMedia を試験の中で差し替える（キャンバスの映像）。
// 実行: node tests/browser/channel-call.mjs   （CHANNEL_CALL_SHOTS=<ディレクトリ> で 1280・ダーク・360 を撮る。PW_CORE・PW_CHROMIUM で替えられる）
// 本物のサーバー（fake バックエンド・一時のデータ置き場・空きポート）だけと話す。実データには触れない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const PW = process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core';
const { chromium } = require(PW);
const SHOTS = process.env.CHANNEL_CALL_SHOTS || '';
const L = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/locales/ja/channels.json'), 'utf8')).call;
const WAIT_MS = 20_000;
const results = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`); results.push(label); console.log(`  OK  ${label}`); };

function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return path.join(base, dirs[0], 'chrome-headless-shell-win64/chrome-headless-shell.exe');
}

/** どの窓にも入れる差し込み: RTCPeerConnection を数える・デスクトップの共有の口とキャンバスの画面 */
function initScript() {
  const pcs = [];
  const Orig = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Orig { constructor(...a) { super(...a); pcs.push(this); } };
  window.__pcs = pcs;
  window.__armed = [];
  window.plyDesktop = Object.freeze({
    callShare: Object.freeze({
      sources: async () => [
        { id: 'screen:1:0', name: '画面 1', kind: 'screen', thumbnail: '' },
        { id: 'window:42:0', name: '設計メモ', kind: 'window', thumbnail: '' },
      ],
      arm: async (id) => { window.__armed.push(id); return true; },
    }),
  });
  const md = navigator.mediaDevices;
  md.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280; canvas.height = 720;
    const g = canvas.getContext('2d');
    let n = 0;
    const draw = () => { g.fillStyle = `hsl(${(n++ * 7) % 360} 60% 50%)`; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#fff'; g.font = '64px sans-serif'; g.fillText(`share ${n}`, 80, 160); };
    draw();
    setInterval(draw, 200);
    return canvas.captureStream(5);
  };
  // マイクは、ページの中で作る鳴り続ける音にする。偽のマイク（--use-fake-device-for-media-stream）の短いビープは
  // 声の大きさの見張り（LEVEL_MS ごと）でほとんど拾えず、同じ音を流し合う 3 人ではエコー消しに削られて話す印に届かない
  const gum = md.getUserMedia.bind(md);
  md.getUserMedia = async (c = {}) => {
    if (!c.audio) return gum(c);
    const stream = c.video ? await gum({ video: c.video }) : new MediaStream();
    const ac = new AudioContext();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    const out = ac.createMediaStreamDestination();
    osc.frequency.value = 330;
    gain.gain.value = 0.5;
    osc.connect(gain).connect(out);
    osc.start();
    stream.addTrack(out.stream.getAudioTracks()[0]);
    return stream;
  };
}

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-channel-call-')));
let server = null, admin = null, browser = null;
const pageErrors = [];
try {
  server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' }, dataDir: path.join(scratch, 'data'), timeoutMs: 60_000 });
  admin = await open({ port: server.port, token: server.token });
  await admin.cmd('authLogin', { backend: 'fake' }).catch(() => {});
  await admin.cmd('completeSetup', { backend: 'fake' });
  const invoke = (op, args) => admin.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'design' });
  const other = await invoke('channels.create', { name: 'random' });
  await invoke('channels.post', { channelId: channel.id, text: '今日の設計の話はここで' });
  const url = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  const feedHash = (id) => `#pleiad/channels/channel/${encodeURIComponent(id)}`;

  browser = await chromium.launch({ executablePath: chromiumPath(), args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  async function person(name, { hash = feedHash(channel.id) } = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'ja-JP', permissions: ['microphone', 'camera'] });
    await context.addInitScript(initScript);
    const page = await context.newPage();
    page.setDefaultTimeout(WAIT_MS);
    page.on('pageerror', (e) => pageErrors.push(`${name}: ${e.message}`));    await page.goto(url + hash);
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
    await page.locator('#chFeed').waitFor();
    return { name, page, context };
  }
  const live = (p) => p.page.evaluate(() => window.__pcs.filter((pc) => pc.connectionState === 'connected').length);
  // 撮る前に、終わりのある動き（窓の出入り・脇の畳み）が終わるのを待つ（オーロラ・話す輪のような終わらない動きは待たない）
  const settle = (p) => p.page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => null))));
  const shot = async (p, file) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await settle(p); await p.page.screenshot({ path: path.join(SHOTS, file) }); } };

  // ---- 1. A が頭の電話で入る
  const card = p => p.page.locator('.cv-win');
  const A = await person('A');
  const B = await person('B', { hash: feedHash(other.id) });
  await A.page.locator('.ch-top').getByRole('button', { name: L.start, exact: true }).click();
  await card(A).waitFor();
  await card(A).getByRole('button', { name: L.v2.control.minimize }).click();
  await A.page.locator('.cv-mini-h button').click();
  await card(A).getByRole('button', { name: L.v2.control.close }).click();
  await A.page.locator('.cv-ccard').waitFor();
  check(await live(A) === 0 && await card(A).count() === 0, '閉じても通話のカードが残る');
  await A.page.locator('.cv-ccard').getByRole('button', { name: L.v2.control.restore }).click();
  await card(A).waitFor();
  // B は別のチャンネルを見ている。脇の design の行に電話と 1 人（ROOMS_MS ごとに読む）
  const mark = B.page.locator('.chc-mark');
  await mark.waitFor({ timeout: 12_000 });
  check((await mark.innerText()).trim() === '1', '1. 別のチャンネルを見ている人の脇の行に、電話と人数（1）');
  await card(A).getByRole('button', { name: L.cameraOn }).click();
  await card(A).getByRole('button', { name: L.cameraOff }).waitFor();
  await A.page.locator('.cv-tile[data-self] video').waitFor();
  check(true, '自分のカメラを表示する');
  await shot(A, 'channel-call-1280-camera.png');
  await card(A).getByRole('button', { name: L.share, exact: true }).click();
  const pick = A.page.locator('.chc-pick');
  await pick.waitFor();
  await pick.locator('.chc-src').first().waitFor();
  await shot(A, 'channel-call-1280-picker.png');
  check(await pick.getByRole('button', { name: L.shareGo }).isDisabled(), '5. 画面選び: 選ぶまで「共有する」は押せない');
  await pick.locator('.chc-src').first().click();
  await pick.getByRole('button', { name: L.shareGo }).click();
  check(JSON.stringify(await A.page.evaluate(() => window.__armed)) === '["screen:1:0"]', '5. 選んだ画面だけを構えて共有する（arm）');
  await A.page.waitForFunction(() => { const v = document.querySelector('.cv-stage .cv-shr video'); return Boolean(v && v.videoWidth > 0); }, null, { timeout: WAIT_MS });

  await shot(A, 'channel-call-1280-share.png');
  // 360 幅（スマホの幅）。脇は畳まれる。流れの先頭の行と舞台が収まる
  await A.page.setViewportSize({ width: 360, height: 760 });
  await A.page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
  await A.page.waitForTimeout(800);   // wait: 幅が変わった後の脇の畳み（transition）が始まって終わるまで
  await settle(A);
  check(true, '360: 横にはみ出さない');
  await shot(A, 'channel-call-360.png');

  await card(A).locator('.cv-leave').focus();
  await A.page.keyboard.press('Enter');
  await card(A).waitFor({ state: 'detached' });
  await A.page.locator('.conversation-call:not([data-live])').waitFor();
  check(await A.page.locator('.cv-ccard').count() === 0, '退出すると継続のカードが消え、履歴が残る');
  check(pageErrors.length === 0, 'ページの例外が無い', pageErrors);
  console.log(`\n全て通過 ${results.length} 判定`);
} catch (error) {
  console.error('FAILED:', error.message);
  if (pageErrors.length) console.error('pageerrors:', pageErrors);
  process.exitCode = 1;
} finally {
  try { admin?.close(); } catch { /* 閉じ済み */ }
  try { await browser?.close(); } catch { /* 閉じ済み */ }
  try { await server?.stop(); } catch { /* 止め済み */ }
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
