// リモートの画面（スマホのアプリ・デスクトップのリモートの窓）の通話: 設定 › 通話に項目が出る・上の ⋮ のメニューから通話を始める（360 幅）。
//   1. デスクトップのリモートの窓: 設定 › 通話に読み上げのモデル・言語の項目が出る（空のページにならない）
//   2. 古いスマホのアプリ（plyRemote に voice が無い = 殻のプロキシが /voice-ws を通さない）: 設定 › 通話に「アプリを更新」の案内と項目。
//      ⋮ →［通話を始める］はマイクを求めず、入力欄の上に「アプリが古いため通話できません」の一行を出す
//   3. 新しいスマホのアプリ（voice: true）: ⋮ →［通話を始める］で、リレー越しの /voice-ws につながって「聞いています」になる。⋮ →［通話を終える］で終わる
//   4. 新しいスマホのアプリ・チャンネル: スレッドに通話は無い（返信欄にも ⋮ にも）。チャンネルの通話に入ると、リレー越しに「書き起こしています」
//   入力欄に通話のボタンは無い（2026-12-09）。
// 実行: node tests/browser/remote-voice.mjs   （REMOTE_VOICE_SHOTS=<ディレクトリ> で場面ごとに撮る。PW_CORE・PW_CHROMIUM で playwright-core と Chromium を替えられる）
// 本物のサーバー（fake バックエンド・一時のデータ置き場）・リレー・端末側のプロキシ（core/remote/device.mjs）・偽の OpenRouter を立てる。実データには触れない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { startFakeOpenRouter } from '../lib/fake-openrouter.mjs';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';

const require = createRequire(import.meta.url);
const PW = process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core';
const { chromium } = require(PW);
const SHOTS = process.env.REMOTE_VOICE_SHOTS || '';
const UI_JA = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/locales/ja/ui.json'), 'utf8'));
const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
const WAIT_MS = 15_000;
const NOTE_SETTLE_MS = 400;
const MENU_RETRY_MS = 200;
const results = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`); results.push(label); };

function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return path.join(base, dirs[0], 'chrome-headless-shell-win64/chrome-headless-shell.exe');
}

// 端末の鍵の保管は試験の中だけの AES（OS の鍵の保管に触れない）
const cipherKey = crypto.randomBytes(32);
const cipher = {
  async status() { return { encrypted: true, backend: 'test' }; },
  async encrypt(text) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', cipherKey, iv);
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
  },
  async decrypt(b64) {
    const raw = Buffer.from(b64, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', cipherKey, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  },
};

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-host-remote-voice-')));
const secret = crypto.randomBytes(32).toString('base64url');
const relay = createRelay({ enrollSecret: secret, trustProxy: false, logger: () => {} });
let api = null, server = null, admin = null, device = null, browser = null;
try {
  const { port: relayPort } = await relay.listen(0, '127.0.0.1');
  api = await startFakeOpenRouter();
  server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_VOICE_API: api.url, PLEIAD_LOCALE: 'ja' }, dataDir: path.join(scratch, 'data'), timeoutMs: 60_000 });
  admin = await open({ port: server.port, token: server.token });
  await admin.cmd('authLogin', { backend: 'fake' }).catch(() => {});
  await admin.cmd('completeSetup', { backend: 'fake' });
  const { sessionId } = await admin.cmd('newSession', { backend: 'fake', cwd: scratch });
  const mark = admin.mark();
  await admin.cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${relayPort}`, enrollSecret: secret, enabled: true, hostName: 'PC' });
  await admin.waitFor((e) => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from: mark, ms: WAIT_MS });
  device = createRemoteDevice({ dir: path.join(scratch, 'device'), cipher, app: 'test', name: 'phone', proxyOptions: { connectTimeoutMs: 5000, requestWaitMs: 5000 } });
  const offer = await admin.cmd('remotePairingStart');
  const from = admin.mark();
  const pairing = device.pair(offer.payload, { onCode: () => {} });
  pairing.catch(() => {});
  const request = await admin.waitFor((e) => e.type === 'remotePairing' && e.phase === 'request', { from, ms: WAIT_MS });
  await admin.cmd('remotePairingApprove', { id: request.request.id });
  const { hostId } = await pairing;
  const proxy = await device.open(hostId);
  browser = await chromium.launch({ executablePath: chromiumPath(), args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });

  /** shell: 'desktop'（リモートの窓）か 'mobile'（スマホのアプリ）。voice はアプリの殻が /voice-ws を通すか */
  async function remotePage({ shell, voice = false, scheme = 'light', hash = '' }) {
    const context = await browser.newContext({ viewport: { width: 360, height: 760 }, hasTouch: true, locale: 'ja-JP', colorScheme: scheme, permissions: ['microphone'] });
    await context.addInitScript(({ hostId: id, shell: kind, voice: passes }) => {
      const remote = { hostId: id, hostName: 'PC', relay: 'relay', device: 'phone', shell: kind,
        gestureInsets: () => ({}), status: () => Promise.resolve({ state: 'connected' }), onStatus: () => () => {}, retry: () => Promise.resolve(), backToHosts: () => {}, closeWindow: () => {}, setTheme: () => {} };
      if (passes) remote.voice = true;
      Object.defineProperty(window, 'plyRemote', { value: Object.freeze(remote), writable: false, configurable: false, enumerable: false });
    }, { hostId, shell, voice });
    const page = await context.newPage();
    page.setDefaultTimeout(WAIT_MS);
    page.on('pageerror', (e) => { console.error('pageerror:', e.message); });
    await page.goto(proxy.url + hash);
    await page.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 3000 }).catch(() => {});
    return { page, context };
  }
  const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `remote-voice-${name}.png`) }); } };
  const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  const settingsWords = [UI_JA.voice.settings.models.tts, UI_JA.voice.settings.models.language];
  async function voiceSettings(page) {
    await page.locator('#voicePanel .nf-card').first().waitFor({ state: 'visible' });
    return page.locator('#voicePanel').innerText();
  }
  async function openChat(page) {
    await page.evaluate((id) => { location.hash = `#pleiad/chats/${id}`; }, sessionId);
    await page.locator('#sessionMore').waitFor({ state: 'visible' });
    check(await page.locator('body > main > header.top .vc-call').count() === 1, 'リモートの画面にも通話がある（頭のボタン。スマホ幅では隠れて ⋮ に写る）');
    check(await page.locator('#composer .vc-pillcall, #composer .vc-call').count() === 0, '入力欄に通話のボタンは無い');
  }
  async function startFromMenu(page) {
    await page.locator('#sessionMore').click();
    await page.getByRole('menuitem', { name: UI_JA.voice.call.start }).click();
  }

  // ===== 0. 新しいスマホのアプリ・まだ作っていない新しい会話の欄（作業場所を切り替えて戻る会話が無いとき。一覧に載っていない）:
  //          それでも ⋮ が出て、通話を始められる（会話に依る項目は出ない） =====
  for (const scheme of ['light', 'dark']) {
    const { page, context } = await remotePage({ shell: 'mobile', voice: true, scheme });
    await page.locator('#sessionMore').waitFor({ state: 'visible' });
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('pleiad:workspace-switched', { detail: {} })));
    // 欄が替わったことは URL に出ない（作っていない会話には id が無い）。⋮ を開き、会話に依る項目が消えるまで開き直す
    const items = () => page.evaluate(() => ({ hash: location.hash, items: [...document.querySelectorAll('[role=menuitem]')].map((n) => n.textContent) }));
    for (const end = Date.now() + WAIT_MS; ;) {
      await page.locator('#sessionMore').click();
      await page.getByRole('menuitem').first().waitFor({ state: 'visible' });
      if (!(await items()).items.includes(UI_JA.session.menu.copyCwd) || Date.now() > end) break;
      await page.keyboard.press('Escape');
      await page.waitForTimeout(MENU_RETRY_MS);
    }
    check(await page.getByRole('menuitem', { name: UI_JA.voice.call.start }).isVisible(), `新しい会話（${scheme}）: ⋮ に［通話を始める］が出る`, await items());
    check(await page.getByRole('menuitem', { name: UI_JA.session.menu.copyCwd }).count() === 0, '新しい会話: 会話に依る項目（作業場所のコピーなど）は出ない', await items());
    check(await noOverflow(page), '新しい会話: 360 幅で横にはみ出さない');
    await shot(page, `newchat-menu-360-${scheme}`);
    await context.close();
  }

  // ===== 1. デスクトップのリモートの窓: 設定 › 通話 =====
  for (const scheme of ['light', 'dark']) {
    const { page, context } = await remotePage({ shell: 'desktop', scheme, hash: '#pleiad/settings/voice' });
    const text = await voiceSettings(page);
    check(settingsWords.every((w) => text.includes(w)), `リモートの窓（${scheme}）: 設定 › 通話にモデル・言語の項目が出る`, text.slice(0, 200));
    check(!text.includes(UI_JA.voice.settings.appUpdate), 'リモートの窓: アプリの更新の案内は出ない');
    check(await noOverflow(page), 'リモートの窓: 360 幅で横にはみ出さない');
    await shot(page, `desktop-settings-360-${scheme}`);
    await context.close();
  }

  // ===== 2. 古いスマホのアプリ: 設定の案内と、⋮ から始めたときの一行 =====
  for (const scheme of ['light', 'dark']) {
    const { page, context } = await remotePage({ shell: 'mobile', scheme, hash: '#pleiad/settings/voice' });
    await page.locator('html.remote-mobile').waitFor({ state: 'attached' });
    const text = await voiceSettings(page);
    check(text.includes(UI_JA.voice.settings.appUpdate) && settingsWords.every((w) => text.includes(w)), `古いアプリ（${scheme}）: 設定 › 通話にアプリの更新の案内と項目が出る`, text.slice(0, 200));
    await shot(page, `oldapp-settings-360-${scheme}`);
    await openChat(page);
    await startFromMenu(page);
    const note = page.locator('#composer .vc-note');
    await note.getByText(UI_JA.voice.note.appUpdate.replace(/ ·$/, '')).waitFor({ state: 'visible' });
    check(await page.locator('main[data-vc-call]').count() === 0, '古いアプリ: 通話は始まらない（マイクを求めない）');
    check(await note.getByRole('button', { name: UI_JA.voice.openSettings }).isVisible(), '古いアプリ: 一行に［設定を開く］');
    check(await noOverflow(page), '古いアプリ: 360 幅で横にはみ出さない');
    await page.waitForTimeout(NOTE_SETTLE_MS);   // 一行が開き終わってから撮る（出る 180ms・畳む 240ms）
    await shot(page, `oldapp-call-360-${scheme}`);
    await context.close();
  }

  // ===== 3. 新しいスマホのアプリ: ⋮ から始めて、リレー越しに聞いています =====
  {
    const { page, context } = await remotePage({ shell: 'mobile', voice: true });
    await openChat(page);
    const audioPaths = [];
    page.on('websocket', socket => {
      const url = new URL(socket.url());
      if (url.pathname === '/voice-ws') audioPaths.push(url.searchParams.has('mode'));
    });
    await startFromMenu(page);
    await page.locator('#composer .vc-micwrap[data-ms="listening"]').waitFor({ state: 'visible' });
    check(audioPaths.length === 1 && !audioPaths[0], 'ペアリング済み端末ではチャット専用の接続を直接開く');
    check(await page.locator('main[data-vc-call]').count() === 1, '新しいアプリ: ⋮ から始めた通話がリレー越しの /voice-ws につながり、聞いています');
    await page.locator('#sessionMore').click();
    const end = page.getByRole('menuitem', { name: /^通話を終える · \d+:\d\d$/ });
    check(await end.isVisible(), '新しいアプリ: 通話中の ⋮ は［通話を終える · 経過時間］');
    await shot(page, 'newapp-menu-360-light');
    await end.click();
    await page.locator('main[data-vc-call]').waitFor({ state: 'detached' });
    await context.close();
  }

  // ===== 4. 新しいスマホのアプリ・チャンネル: スレッドに通話は無い（返信欄にも ⋮ にも）。チャンネルの頭の電話で入ると、リレー越しの
  //          /voice-ws?mode=call につながって「書き起こしています」 =====
  {
    const CH_JA = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/locales/ja/channels.json'), 'utf8'));
    await admin.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    const owl = await admin.cmd('invoke', { op: 'bots.create', args: { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' } });
    const ch = await admin.cmd('invoke', { op: 'channels.create', args: { name: 'release-ci', purpose: 'リリースの CI を見張る', members: [owl.id] } });
    const root = await admin.cmd('invoke', { op: 'channels.post', args: { channelId: ch.id, text: 'リリースのメモ' } });
    for (const scheme of ['light', 'dark']) {
      const { page, context } = await remotePage({ shell: 'mobile', voice: true, scheme, hash: `#pleiad/channels/channel/${encodeURIComponent(ch.id)}/${encodeURIComponent(root.id)}` });
      await page.locator('#thMore').waitFor({ state: 'visible', timeout: WAIT_MS });
      check(await page.locator('#thComposer .vc-pillcall, #thComposer .vc-call, #thComposer .vc-micwrap').count() === 0, `スレッド（${scheme}）: 返信欄に通話は無い`);
      await page.locator('#thMore').click();
      await page.getByRole('menuitem').first().waitFor({ state: 'visible' });
      check(await page.getByRole('menuitem', { name: UI_JA.voice.call.start }).count() === 0, 'スレッド: ⋮ に［通話を始める］は無い（スレッドの通話は外した。チャンネルの通話は頭の電話）');
      check(await noOverflow(page), 'スレッド: 360 幅で横にはみ出さない');
      await shot(page, `thread-menu-360-${scheme}`);
      await page.keyboard.press('Escape');
      if (scheme === 'light') {
        await page.evaluate((id) => { location.hash = `#pleiad/channels/channel/${encodeURIComponent(id)}`; }, ch.id);
        await page.locator('#chFeed').waitFor();
        await page.locator('.ch-top').getByRole('button', { name: CH_JA.call.start, exact: true }).click();
        await page.locator('.chc-card').waitFor({ state: 'attached' });   // 360 幅では札は畳まれた脇の中（見えない）
        await page.waitForFunction((text) => [...document.querySelectorAll('.file-toast-text')].some((n) => n.textContent === text), CH_JA.call.voice.transcribing, { timeout: WAIT_MS });
        check(true, 'チャンネルの通話: リレー越しの /voice-ws?mode=call につながり「書き起こしています」');
        await shot(page, 'channel-call-transcribing-360-light');
        await page.locator('.ch-top').getByRole('button', { name: CH_JA.call.leave, exact: true }).click();
        await page.locator('.chc-card').waitFor({ state: 'detached' });
      }
      await context.close();
    }
  }

  for (const r of results) console.log('ok -', r);
  console.log(`remote-voice: ${results.length} checks passed`);
} finally {
  await browser?.close().catch(() => {});
  await device?.closeAll?.().catch(() => {});
  admin?.close();
  await server?.stop().catch(() => {});
  await api?.close?.().catch(() => {});
  await relay.close().catch(() => {});
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
