// チャンネルの通話（C2。web/call/）を、1 つの Chromium の 3 つの窓（context）で試す。偽のカメラ・マイク（--use-fake-device-for-media-stream）。
//   1. A が頭の電話で入る → 札・今の通話の行・オーロラ。B の脇の行に電話と 1 人
//   2. B・C が今の通話の行から入る → 3 人が全員とつながる（mesh。接続は 1 人 2 本）・相手の声が札で鳴る
//   3. B がカメラをオン → A・C の舞台に B の映像（高さ 360 まで）
//   4. 帯域: 3 人ともカメラ・声のまま 10 秒。A の送受の速さを測る（MEASURE を出す）
//   5. C が画面を共有（自前の画面選び → 選ぶ → 共有）→ A の舞台に共有の画面。B の共有の口は「ほかの人が共有中」で押せない
//   6. C が退出 → A・B の札が 2 人。共有も消える
//   7. 7 人目: 部屋を 6 人で埋めて、C が入ろうとすると「6 人まで」と知らせて入らない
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
const MEASURE_MS = 10_000;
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
const fillers = [];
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
  const card = (p) => p.page.locator('.chc-card');
  const cardFaces = (p) => p.page.locator('.chc-card .chc-card-face');
  const live = (p) => p.page.evaluate(() => window.__pcs.filter((pc) => pc.connectionState === 'connected').length);
  const waitLive = (p, n) => p.page.waitForFunction((want) => window.__pcs.filter((pc) => pc.connectionState === 'connected').length === want, n, { timeout: WAIT_MS });
  // 撮る前に、終わりのある動き（窓の出入り・脇の畳み）が終わるのを待つ（オーロラ・話す輪のような終わらない動きは待たない）
  const settle = (p) => p.page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => null))));
  const shot = async (p, file) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await settle(p); await p.page.screenshot({ path: path.join(SHOTS, file) }); } };

  // ---- 1. A が頭の電話で入る
  const A = await person('A');
  const B = await person('B', { hash: feedHash(other.id) });
  await A.page.locator('.ch-top').getByRole('button', { name: L.start, exact: true }).click();
  await card(A).waitFor();
  await A.page.locator('.chc-row.on').waitFor();
  check(await A.page.locator('.ch-top').getByRole('button', { name: L.leave, exact: true }).count() === 1, '1. 入ると頭の電話が「通話から出る」になる');
  check(await A.page.evaluate(() => Boolean(document.querySelector('[data-vc-glow][data-vc-call] .vc-glow, [data-vc-glow][data-vc-call] > *'))), '1. 見ている流れにオーロラが出る（data-vc-call）');
  // オーロラの強さの印（data-vc-cs）の付け外しを覚えておく（2 で、話している間だけ付いて強まるかを見る）。
  // 付いた時点の --vc-bgk（web/voice.css の強めの規則）も残す。外れたら null
  await A.page.evaluate(() => {
    window.__vcCs = [];
    new MutationObserver((list) => {
      for (const m of list) {
        const on = m.target.getAttribute('data-vc-cs');
        window.__vcCs.push(on === null ? null : { on, bgk: getComputedStyle(m.target).getPropertyValue('--vc-bgk').trim() });
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-vc-cs'] });
  });
  check((await card(A).innerText()).includes('# design'), '1. 脇の下の札にチャンネルの名前');
  // B は別のチャンネルを見ている。脇の design の行に電話と 1 人（ROOMS_MS ごとに読む）
  const mark = B.page.locator('.chc-mark');
  await mark.waitFor({ timeout: 12_000 });
  check((await mark.innerText()).trim() === '1', '1. 別のチャンネルを見ている人の脇の行に、電話と人数（1）');

  // ---- 2. B・C が今の通話の行から入る
  await B.page.goto(url + feedHash(channel.id));
  await B.page.locator('#chFeed').waitFor();
  const joinRow = B.page.locator('button.chc-row');
  await joinRow.waitFor();
  check((await joinRow.getAttribute('aria-label')).includes(L.join), '2. 入っていない人には、流れの先頭に「通話に入る」の行');
  await joinRow.click();
  await card(B).waitFor();
  const C = await person('C');
  await C.page.locator('button.chc-row').click();
  await card(C).waitFor();
  await Promise.all([waitLive(A, 2), waitLive(B, 2), waitLive(C, 2)]);
  check(true, '2. 3 人が全員とつながる（1 人 2 本の接続。mesh）');
  for (const p of [A, B, C]) await p.page.waitForFunction(() => document.querySelectorAll('.chc-card .chc-card-face').length === 3);
  check(true, '2. 3 人の札に 3 つの顔');
  await A.page.waitForFunction(() => [...document.querySelectorAll('.chc-card audio')].filter((a) => a.srcObject && a.srcObject.getAudioTracks().length).length === 2);
  check(true, '2. 相手 2 人の声が札の audio で鳴る');
  // マイクは鳴り続ける（initScript）。誰かが話している間だけ、通話モードと同じくオーロラを強める
  // （data-vc-cs=speaking → --vc-bgk .5。design-system「チャンネルの通話」）。1 で入れた見張りの記録を見る（raf の待ちは裏の窓で止まるので間隔で読む）
  await A.page.waitForFunction(() => window.__vcCs.some((r) => r?.on === 'speaking'), null, { timeout: WAIT_MS, polling: 200 });
  const spoke = await A.page.evaluate(() => window.__vcCs.find((r) => r?.on === 'speaking'));
  check(Number(spoke.bgk) === 0.5, '2. 誰かが話している間は、流れのオーロラを強める（data-vc-cs=speaking・--vc-bgk .5）', spoke);
  // 3 人ともマイクを切ると、誰も話していないので印が外れる（ふだんの薄さに戻る）。そのあとマイクを戻す
  const micBtn = (p, name) => card(p).getByRole('button', { name, exact: true });
  for (const p of [A, B, C]) { await micBtn(p, L.micOff).click(); await micBtn(p, L.micOn).waitFor(); }
  await A.page.waitForFunction(() => !document.querySelector('[data-vc-cs]'), null, { timeout: WAIT_MS, polling: 200 });
  check(await A.page.evaluate(() => Boolean(document.querySelector('[data-vc-glow][data-vc-call]')) && window.__vcCs.at(-1) === null),
    '2. 黙ると強めの印が外れ、オーロラはふだんの薄さに戻る（オーロラは出たまま）');
  for (const p of [A, B, C]) { await micBtn(p, L.micOn).click(); await micBtn(p, L.micOff).waitFor(); }

  // ---- 3. B がカメラをオン
  await card(B).getByRole('button', { name: L.cameraOn }).click();
  await card(B).getByRole('button', { name: L.cameraOff }).waitFor();
  const camOf = (p) => p.page.waitForFunction(() => [...document.querySelectorAll('.chc-stage .chc-tile.cam video')].some((v) => !v.classList.contains('self') && v.videoHeight > 0), null, { timeout: WAIT_MS });
  await Promise.all([camOf(A), camOf(C)]);
  const height = await A.page.evaluate(() => Math.max(...[...document.querySelectorAll('.chc-stage .chc-tile.cam video')].map((v) => v.videoHeight)));
  check(height > 0 && height <= 360, '3. ほかの人の舞台に B のカメラ（高さ 360 まで）', { height });
  await B.page.locator('.chc-stage .chc-tile.cam video.self').waitFor();
  check(true, '3. 自分のカメラも自分の舞台に出る（鏡）');
  await shot(A, 'channel-call-1280-camera.png');

  // ---- 4. 帯域（3 人ともカメラ・声）
  await card(A).getByRole('button', { name: L.cameraOn }).click();
  await card(C).getByRole('button', { name: L.cameraOn }).click();
  await A.page.waitForFunction(() => [...document.querySelectorAll('.chc-stage .chc-tile.cam video')].filter((v) => !v.classList.contains('self') && v.videoHeight > 0).length === 2, null, { timeout: WAIT_MS });
  const bytes = () => A.page.evaluate(async () => {
    let sent = 0, recv = 0, sentVideo = 0, recvVideo = 0;
    const heights = [];
    for (const pc of window.__pcs) {
      if (pc.connectionState !== 'connected') continue;
      const stats = await pc.getStats();
      stats.forEach((s) => {
        if (s.type === 'outbound-rtp') { sent += s.bytesSent ?? 0; if (s.kind === 'video') { sentVideo += s.bytesSent ?? 0; if (s.frameHeight) heights.push(s.frameHeight); } }
        if (s.type === 'inbound-rtp') { recv += s.bytesReceived ?? 0; if (s.kind === 'video') recvVideo += s.bytesReceived ?? 0; }
      });
    }
    return { sent, recv, sentVideo, recvVideo, heights, at: performance.now() };
  });
  const b0 = await bytes();
  await A.page.waitForTimeout(MEASURE_MS);   // 計測の窓（固定の長さを測る）
  const b1 = await bytes();
  const secs = (b1.at - b0.at) / 1000;
  const kbps = (n) => Math.round((n * 8) / secs / 1000);
  const measure = { people: 3, seconds: Math.round(secs * 10) / 10, sendKbps: kbps(b1.sent - b0.sent), recvKbps: kbps(b1.recv - b0.recv),
    sendVideoKbps: kbps(b1.sentVideo - b0.sentVideo), recvVideoKbps: kbps(b1.recvVideo - b0.recvVideo), sendHeights: b1.heights };
  console.log('MEASURE', JSON.stringify(measure));
  check(measure.sendVideoKbps <= 2 * 520, '4. 送るカメラは相手 1 人あたり 0.5 Mbps まで（A は 2 人へ送る）', measure);
  check(b1.heights.every((h) => h <= 360), '4. 送る映像の高さは 360 まで', b1.heights);
  await shot(A, 'channel-call-1280-three-cameras.png');
  await A.page.emulateMedia({ colorScheme: 'dark' });
  await shot(A, 'channel-call-1280-dark.png');
  await A.page.emulateMedia({ colorScheme: 'light' });

  // ---- 5. C が画面を共有
  await card(C).getByRole('button', { name: L.share }).click();
  const pick = C.page.locator('.chc-pick');
  await pick.waitFor();
  await pick.locator('.chc-src').first().waitFor();
  await shot(C, 'channel-call-1280-picker.png');
  check(await pick.getByRole('button', { name: L.shareGo }).isDisabled(), '5. 画面選び: 選ぶまで「共有する」は押せない');
  await pick.locator('.chc-src').first().click();
  await pick.getByRole('button', { name: L.shareGo }).click();
  await C.page.locator('.chc-sharing').waitFor();
  check(JSON.stringify(await C.page.evaluate(() => window.__armed)) === '["screen:1:0"]', '5. 選んだ画面だけを構えて共有する（arm）');
  await A.page.waitForFunction(() => { const v = document.querySelector('.chc-stage .chc-screen video'); return Boolean(v && v.videoWidth > 0); }, null, { timeout: WAIT_MS });
  check(true, '5. ほかの人の舞台に共有の画面が大きく出る');
  check(await A.page.locator('.chc-stage .chc-strip .chc-tile.small').count() === 3, '5. 共有の間、人は下の小さな枠に寄る');
  await shot(A, 'channel-call-1280-share.png');
  const busy = card(B).getByRole('button', { name: L.shareBusy });
  await busy.waitFor();
  check(await busy.isDisabled(), '5. 共有は 1 人ずつ: ほかの人の共有の口は押せない');

  // ---- 6. C が退出
  await card(C).getByRole('button', { name: L.leaveShort, exact: true }).click();
  await card(C).waitFor({ state: 'detached' });
  for (const p of [A, B]) await p.page.waitForFunction(() => document.querySelectorAll('.chc-card .chc-card-face').length === 2);
  check(true, '6. 退出すると、残った人の札は 2 人');
  await A.page.locator('.chc-stage .chc-screen').waitFor({ state: 'detached' });
  check(true, '6. 共有していた人が出ると共有の画面も消える');
  check(await live(C) === 0, '6. 出た人の接続は全部閉じる');

  // ---- 7. 7 人目
  for (let i = 0; i < 4; i++) {
    const c = await open({ port: server.port, token: server.token });
    fillers.push(c);
    await c.cmd('invoke', { op: 'call.join', args: { channelId: channel.id, media: { audio: false } } });
  }
  await C.page.locator('button.chc-row').click();
  const toast = C.page.locator('.file-toast-text');
  await C.page.waitForFunction((text) => document.querySelector('.file-toast-text')?.textContent === text, L.error.full.replace('{{max}}', '6'));
  check((await toast.innerText()).includes('6'), '7. 6 人のとき、7 人目は「6 人まで」と知らせて入らない');
  check(await card(C).count() === 0, '7. 7 人目には札が出ない');

  // 360 幅（スマホの幅）。脇は畳まれる。流れの先頭の行と舞台が収まる
  await A.page.setViewportSize({ width: 360, height: 760 });
  await A.page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
  await A.page.waitForTimeout(800);   // wait: 幅が変わった後の脇の畳み（transition）が始まって終わるまで
  await settle(A);
  check(true, '360: 横にはみ出さない');
  await shot(A, 'channel-call-360.png');

  check(pageErrors.length === 0, 'ページの例外が無い', pageErrors);
  console.log(`\n全て通過 ${results.length} 判定`);
} catch (error) {
  console.error('FAILED:', error.message);
  if (pageErrors.length) console.error('pageerrors:', pageErrors);
  process.exitCode = 1;
} finally {
  for (const c of fillers) { try { c.close(); } catch { /* 閉じ済み */ } }
  try { admin?.close(); } catch { /* 閉じ済み */ }
  try { await browser?.close(); } catch { /* 閉じ済み */ }
  try { await server?.stop(); } catch { /* 止め済み */ }
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
