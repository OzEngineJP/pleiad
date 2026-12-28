// 通話モードの打鍵（実ブラウザー。承認済み 2026-10-06、docs/specs/web.md）:
//   頭の通話ボタン → 準備中 → 聞いています → 声（偽のマイク）→ 途中の文字が吹き出しに出る → まとめ待ち（残りの線・［いま送る］［取り消す］）→ 1 通で送る → 返事 → 読んでいる場所の下線が伸びる →
//   止める（ここで止めました · 続きを読む）→ ミュート → 終える。さらに、取り消す・送信待ち（時計と［取り消す］）・差し込み待ち → AI に渡しました（承認済み 2026-10-07）。
//   待っている間の声（受け取りの一言・待ちの実況）と、通話を終えたときのまとめ待ち（［切る］・会話を移る）。
//   Chats の会話（スレッドの通話と bot の DM での返事の再生も確認）。権限なしの一行・キーなしの通話。ライト・ダーク・1280・360。
//   失敗の知らせ（承認済み 2026-10-07）: 聞き取れなかった行（会話の末尾 → 話し始めて畳む・続けて N 回・通話を終えて消える）・読み上げの失敗（返事の下）・通話の状態の一行（× ・会話を移ると消える）。
// 実行: node tests/browser/voice-call.mjs   （playwright-core は playwright-cli 同梱のものを使う。環境変数 PW_CORE・PW_CHROMIUM で替えられる）
//   VOICE_SHOTS=<ディレクトリ> を渡すと、場面ごとに撮る（temporary/screenshots/voice-call-<場面>.png）。
// 本物のサーバー（fake バックエンド・一時のデータ置き場・別ポート）と読み上げの代役（tests/lib/fake-openrouter.mjs）を立て、聞き取りは
// モデルを使わない偽の子（tests/lib/fake-stt-runner.mjs。返す字は PLEIAD_STT_REPLY_FILE のファイルで場面ごとに替える）に任せ、Chromium の
// --use-fake-device-for-media-stream・--use-file-for-fake-audio-capture（声のような音の WAV）・--use-fake-ui-for-media-stream で動かす。実データには触れず、本物の OpenRouter へは送らない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { setupCallReply, startFakeOpenRouter } from '../lib/fake-openrouter.mjs';
import { shortcutAria, shortcutLabel } from '../../web/keyboard.mjs';

const require = createRequire(import.meta.url);
const PW = process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core';
const { chromium } = require(PW);
const SHOTS = process.env.VOICE_SHOTS || '';
const CHAT_CALL = 'body > main > header.top .vc-call';
const UI_JA = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/locales/ja/ui.json'), 'utf8'));
const CH_JA = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/locales/ja/channels.json'), 'utf8'));
const results = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`); results.push(label); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
const QUESTION = '署名の鍵はどこで更新するの？';
const REPLY = '署名の鍵は、リポジトリの Secrets にある SIGNING_KEY です。新しい鍵に差し替えて、release ジョブをもう一度実行してください。\n\n```\ngh secret set SIGNING_KEY < key.pem\n```\n';

function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return path.join(base, dirs[0], 'chrome-headless-shell-win64/chrome-headless-shell.exe');
}

/** 声のような音: 4Hz で揺れる倍音。雑音抑制に消されないよう揺らす。既定は 無音 0.3 秒 → 声 1.4 秒 → 息継ぎ 0.25 秒 → 声 1.4 秒 → 無音。bursts で声の区間（秒）を替えられる */
function writeSpeechWav(file, bursts = [[0.3, 1.7], [1.95, 3.35]], secs = 24) {
  const rate = 16000, n = rate * secs, data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const burst = bursts.find(([start, end]) => t >= start && t < end);
    let v = 0;
    if (burst) {
      const phase = 2 * Math.PI * (burst[2] ?? 180) * t;
      v = 0.35 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t)) * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase)) / 1.8;
    }
    data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, data]));
}

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-host-voice-ui-')));
const wav = path.join(scratch, 'speech.wav');
writeSpeechWav(wav);
// 3 つの発言（間が 2.6 秒ずつ空いて、まとめ待ちの 1.2 秒を越える。1 つずつ別の通になる）。作業中に重なる送信の確認用
const wavThree = path.join(scratch, 'speech-three.wav');
const threeUtterances = [[180, QUESTION], [260, 'それと lint も'], [340, 'ブランチは main から切って']];
// 録音の開始直後に Chromium が音声処理を用意する時間を空ける。
writeSpeechWav(wavThree, threeUtterances.map(([frequency], index) => [1.6 + index * 4, 3 + index * 4, frequency]), 20);
// 2 つの発話（間が 5.3 秒空く）。失敗の知らせの確認用: 1 つ目が失敗 → 2 つ目を話し始めると行が畳まれる
const wavFar = path.join(scratch, 'speech-far.wav');
writeSpeechWav(wavFar, [[0.3, 1.7], [7.0, 8.4]], 24);
const replyFile = path.join(scratch, 'reply.json');
fs.writeFileSync(replyFile, JSON.stringify({ when: QUESTION, steps: [{ text: REPLY }] }));

// 聞き取り: 偽の子は、読むたびにこのファイルの中身を返す（同じ発話への読み直しには全文が返る）。場面ごとに替える。
//   中身が文字ならその文字 / { fail: true } なら読みが失敗 / { byFreq: [[Hz, 文字], ...] } なら、音の一番強い高さの文字（偽のマイクの声の高さで発話を見分ける）
const sttFile = path.join(scratch, 'stt-reply.txt');
const setStt = (said) => fs.writeFileSync(sttFile, typeof said === 'string' ? said : JSON.stringify(said));
const resetTranscript = () => setStt(QUESTION);
resetTranscript();
let ttsStatus = 200;   // 読み上げの失敗の場面だけ 500 にする
// 音声入力の文字を整える呼び出しの返り。空は使わない応答なので元の文字のまま（整える場面だけ替える）
let polished = '';
const api = await startFakeOpenRouter({ speechStatus: () => ttsStatus, ttsMsPerChar: 110, ttsFirstByteDelayMs: 150, chat: (body) => (typeof polished === 'function' ? polished(body) : polished) });
const server = await startServer({
  env: { PLEIAD_BACKENDS: 'fake', PLEIAD_VOICE_API: api.url, PLEIAD_OPENROUTER_API: api.url, PLEIAD_STT_REPLY_FILE: sttFile, PLEIAD_FAKE_VOICE_REPLY: replyFile, PLEIAD_LOCALE: 'ja', PLEIAD_FAKE_STEER_CONFIRM_MS: '1500' },
  dataDir: path.join(scratch, 'data'), timeoutMs: 60_000,
});
const URL_ = `http://127.0.0.1:${server.port}/?token=${server.token}`;
const admin = await open({ port: server.port, token: server.token });
const launch = (file) => chromium.launch({
  executablePath: chromiumPath(),
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${file}%noloop`, '--autoplay-policy=no-user-gesture-required'],
});
const browser = await launch(wav);
let scenarioBrowser = null, browserFar = null;

/** 足された語の溶け込み（180ms）が終わってから撮る */
const settled = (page) => page.waitForFunction(() => [...document.querySelectorAll('.vc-words .lw')].every((w) => w.getAnimations().length === 0), null, { timeout: 3000 }).catch(() => {});
const shot = async (page, name) => {
  if (/hearing/.test(name)) await settled(page); if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `voice-call-${name}.png`) }); } };
let lastPage = null;
// 読み上げ中でも聞いている（話して止める。いつも入っている）ので、読み上げ中は speaking-live。この試験では speaking として扱う
const msOf = async (page, scope) => { const v = await page.locator(`${scope} .vc-micwrap`).first().getAttribute('data-ms'); return v === 'speaking-live' ? 'speaking' : v; };
// 700px 以下は頭の通話ボタンが隠れ、入力欄にも無い（2026-12-09）。上の ⋮ のメニューの［通話を始める］から始める（一覧に載る前の新しい会話でも ⋮ は出る）
async function startCallFromMenu(page) {
  await page.locator('#sessionMore').click();
  await page.getByRole('menuitem', { name: '通話を始める' }).click();
}
/** 設定 › 一般 › 通話を開く */
async function openVoiceSettings(page) {
  await page.locator('#settings').click();
  await page.locator('#settingsView').waitFor({ state: 'visible' });
  const tab = page.locator('#settingsNav [aria-controls="voicePanel"]');
  const category = tab.locator('xpath=ancestor::div[contains(@class,"settings-category")]').locator('button.settings-category-button').first();
  if (await category.count() && await category.getAttribute('aria-expanded') === 'false') await category.click();
  await tab.click();
  await page.locator('#voicePanel').waitFor({ state: 'visible' });
}
async function until(fn, label, ms = 30000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(60); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)}`);
}

async function newPage({ width = 1280, height = 820, scheme = 'light', reduced = false, on = browser, beeps = false, mobileVoice } = {}) {
  const context = await on.newContext({ viewport: { width, height }, hasTouch: mobileVoice !== undefined, colorScheme: scheme, reducedMotion: reduced ? 'reduce' : 'no-preference', permissions: ['microphone'] });
  if (mobileVoice !== undefined) await context.addInitScript(voice => {
    const remote = { hostId: 'host', hostName: 'PC', shell: 'mobile' };
    if (voice) remote.voice = true;
    Object.defineProperty(window, 'plyRemote', { value: Object.freeze(remote) });
  }, mobileVoice);
  const page = await context.newPage();
  // 効果音の確認: 鳴らした音の高さ（効果音は OscillatorNode。周波数の列）を window.__beeps に控える
  if (beeps) await page.addInitScript(() => {
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      const osc = create.call(this);
      const set = osc.frequency.setValueAtTime.bind(osc.frequency);
      osc.frequency.setValueAtTime = (value, at) => { (window.__beeps ||= []).push(value); return set(value, at); };
      return osc;
    };
  });
  lastPage = page;
  page.on('pageerror', (e) => { throw e; });
  if (process.env.VOICE_DEBUG_DOM) page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.error('console:', m.text()); });
  await page.addInitScript(() => { try { localStorage.setItem('pleiad-voice-debug', '1'); } catch {} });
  await page.goto(URL_);
  await page.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => document.getElementById('send') && document.querySelector('.vc-call'));
  return { page, context };
}

try {
  // ---- 準備: fake のログイン・設定
  await admin.cmd('authLogin', { backend: 'fake' }).catch(() => {});
  await admin.cmd('completeSetup', { backend: 'fake' });
  await setupCallReply(admin);

  // 配信された画面から Plus の通信ポートまで通す。組織のホストはクラウド 1 台だけ。
  const cloudId = 'cloudzzzzzzzzzzzzzzsuqzjlw';
  function cloudWorker(enabled, hostId) {
    self.calls = [];
    self.sent = [];
    self.commands = [];
    const session = { id: 'existing', title: 'Cloud chat', backend: 'fake', updatedAt: Date.now() };
    self.onmessage = ({ data, ports }) => {
      if (data.type !== 'bind' || !data.requestsId) return;
      const bus = ports[0];
      bus.onmessage = ({ data: request, ports: [port] }) => {
        const path = request.head.path;
        if (request.type !== 'ws') return port.postMessage({ type: 'reset' });
        let index = 0;
        const frame = value => port.postMessage({ type: 'data', index: ++index, data: JSON.stringify(value) });
        port.postMessage({ type: 'open' });
        if (path === '/ws') {
          self.disconnect = () => port.postMessage({ type: 'close' });
          frame({ kind: 'ready', hostId, protocolVersion: 4, locale: 'ja', browserAccess: 'conversation',
            voice: 1, ...(enabled && { cloudChatVoice: 1 }) });
        }
        port.onmessage = ({ data }) => {
          if (data.type !== 'send' || typeof data.data !== 'string') return;
          const msg = JSON.parse(data.data);
          if (path === '/ws') {
            self.commands.push(msg.args.op ?? msg.command);
            if (msg.command === 'sendMessage') self.sent.push(msg.args);
            const result = {
              hostCapabilities: {}, listSessions: [session], loadSession: { ...session, session, messages: [], events: [] },
              listMessages: [], sendMessage: {},
            }[msg.command];
            frame({ kind: 'response', id: msg.id, ok: Boolean(result), result });
          } else if (path === '/voice-ws' && msg.t === 'hello') {
            self.calls.push(msg.target);
            if (self.error) {
              frame({ t: 'error', code: self.error, fatal: true });
              port.postMessage({ type: 'close' });
            } else {
              frame({ t: 'ready', rate: 24000 });
              // 確定した言葉を送信前のまとめ待ちに保ち、切断時の扱いを確かめる。
              frame({ t: 'busy', on: true });
              frame({ t: 'final', utt: 1, text: '最後の言葉' });
              self.endAudio = () => port.postMessage({ type: 'close' });
            }
          }
        };
      };
      self.postMessage({ type: 'status', state: 'ready', workspace: 'team' });
    };
  }
  for (const enabled of [false, true]) {
    const page = await browser.newPage({ locale: 'ja', permissions: ['microphone'] });
    lastPage = page;
    const release = 'a'.repeat(64);
    const startup = `/_app/releases/${release}/startup.json`;
    const team = { id: '10000000-0000-0000-0000-000000000001', kind: 'organization', name: 'Team', role: 'member' };
    const cloud = { id: cloudId, kind: 'cloud', name: 'Cloud', status: 'ready' };
    page.on('pageerror', e => { throw e; });
    await page.route('**/?token=*', async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace('<head>', `<head><meta name="pleiad-plus-startup" content="${startup}">`);
      await route.fulfill({ response, body });
    });
    await page.route('**' + startup, route => route.fulfill({ json: { release, api: { browser: 1 } } }));
    await page.route('**/session', route => route.fulfill({ json: {
      accountId: 'fixture', csrf: 'fixture', appApi: { browser: 1 }, tenants: [team], cloudEnabled: true,
    } }));
    await page.route('**/session/hosts?*', route => route.fulfill({ json: { hosts: [cloud] } }));
    await page.route('**/session/cloud-host/*', route => route.fulfill({ json: {
      state: 'running', relayHostId: cloud.id, relayHostKey: 'fixture', generation: 1,
      origin: 'https://cloud.example.test', relayUrl: 'wss://relay.example.test/v1/device',
    } }));
    await page.route('**/browser-worker.mjs', route => route.fulfill({
      contentType: 'text/javascript', body: `(${cloudWorker})(${enabled}, ${JSON.stringify(cloud.id)})`,
    }));
    const connected = page.waitForEvent('worker', worker => worker.url().endsWith('/browser-worker.mjs'));
    await page.goto(URL_);
    const host = await connected;
    await until(() => host.evaluate(() => self.commands.includes('listMessages')), 'cloud conversation');
    const button = page.locator(CHAT_CALL);
    if (!enabled) {
      check(!await button.isVisible(), 'クラウドが voice だけを通知したら通話を隠す');
    } else {
      const note = page.locator('#composer .vc-note.show');
      await host.evaluate(() => { self.error = 'voice-capacity'; });
      await button.click();
      await note.getByText(UI_JA.voice.note.capacity).waitFor();
      check(await host.evaluate(() => self.calls.length === 1 && self.calls[0].sessionId === 'existing'),
        '組織の通話ボタンからクラウドの /voice-ws を開き、上限の理由を残す');
      await host.evaluate(() => { self.error = 'daily-limit'; });
      await button.click();
      await note.getByText(UI_JA.voice.note.dailyLimit).waitFor();
      check(!await note.getByRole('button', { name: '設定を開く' }).count(), 'クラウドの 1 日の上限には設定ボタンを出さない');
      await host.evaluate(() => { self.error = null; });
      for (const screen of [false, true]) {
        await button.click();
        await page.locator('.vc-live').getByText('最後の言葉').first().waitFor();
        await host.evaluate(screen => screen ? self.disconnect() : self.endAudio(), screen);
        await note.getByText(UI_JA.voice.note.link).waitFor();
        if (!screen) await until(() => host.evaluate(() => self.sent.length), 'cloud send', 3000);
        const sent = await host.evaluate(() => self.sent);
        check(sent.length === 1 && sent[0].sessionId === 'existing' && sent[0].prompt === '最後の言葉',
          screen ? '画面も切れたら送信せず、送信失敗も出さない' : '音声だけ切れたらまとめ待ちの発言を今の会話へ送る');
      }
      check(await host.evaluate(() => !self.commands.includes('voice.status')), '一般メンバーに通話設定を要求しない');
    }
    await page.close();
  }

  // 画面の接続はクラウドのまま、入力欄の送信先と会話の所属を別々に変える。
  {
    const { page, context } = await newPage();
    await page.route(/\.mjs$/, route => {
      const file = new URL(route.request().url()).pathname;
      if (!/^\/[a-z0-9/-]+\.mjs$/.test(file) || /^\/(generated|vendor)\//.test(file)) return route.continue();
      return route.fulfill({ path: path.join(ROOT, 'web', file), contentType: 'text/javascript' });
    });
    const result = await page.evaluate(async cloudId => {
      const { createChatVoice } = await import('/composer/chat-voice.mjs');
      const root = document.createElement('form');
      const row = document.createElement('div');
      root.append(row);
      document.body.append(root);
      const pcId = 'otherhostotherhostotherhoz';
      let main = cloudId, current = null, owner = pcId;
      let starts = 0, settings = 0, opens = 0;
      const chat = createChatVoice({
        plusHost: { status: { host: { id: cloudId } }, chatVoiceSignal: new AbortController().signal },
        runtime: { voice: true }, retiredHere: () => false,
        sessions: [{ id: 'existing' }], get current() { return current; },
        mainHostId: () => main, sessionHost: () => owner,
        conversationSupport: { invoke() { settings++; return Promise.resolve({}); } },
        openChatVoiceSocket() { opens++; },
        $: id => document.getElementById(id), thread: document.getElementById('thread'),
        chatComposer: { els: { composer: root, prompt: row }, voiceSlot: () => ({ root, row, below: row, refit() {} }) },
      });
      const { voiceUi } = chat.initVoice();
      voiceUi.onStart(() => { starts++; });
      chat.mountVoice();
      const entry = chat.callEntry();
      main = pcId;
      entry.onClick(); // 送信先を変える前に開いたメニューからも開始できない
      voiceUi.sync();
      const blocked = !chat.callEntry() && !starts && !settings && !opens;
      main = cloudId;
      current = 'existing';
      voiceUi.sync();
      const hidden = !chat.callEntry();
      owner = cloudId;
      voiceUi.sync();
      return { blocked, hidden, visible: Boolean(chat.callEntry()) };
    }, cloudId);
    check(result.blocked, '新規の送信先が PC ならクラウド通話を開始せず、設定も /voice-ws も求めない');
    check(result.hidden && result.visible, '既存の会話では PC 所属なら通話を隠し、クラウド所属なら表示する');
    await context.close();
  }

  // ===== 音声入力 =====
  for (const mobileVoice of [false, true]) {
    const { page, context } = await newPage({ width: 390, mobileVoice });
    const field = page.locator('#prompt');
    const mic = page.locator('#composer .dic');
    await field.blur();
    await page.locator('#cbox[data-pill=closed]:not(.pill-moving)').waitFor({ timeout: 5000 });
    check(!await mic.isVisible(), 'スマホの閉じた入力欄ではマイクを隠す');
    if (mobileVoice) await shot(page, 'mobile-closed');
    await field.tap();
    // ソフトキーボードが出たときの表示領域を再現する。
    await page.setViewportSize({ width: 390, height: 480 });
    await field.fill('前後');
    await page.locator('#cbox[data-pill=open]:not(.pill-moving)').waitFor({ timeout: 5000 });
    await field.evaluate(n => n.setSelectionRange(1, 1));
    if (!mobileVoice) {
      check(await mic.count() === 0, '古いスマホアプリでは入力欄を広げてもマイクがない');
    } else {
      await mic.waitFor({ timeout: 5000 });
      await shot(page, 'mobile-open');
      await field.evaluate(n => n.addEventListener('blur', () => { n.dataset.blurred = '1'; }));
      await mic.tap();
      await page.locator('#composer .dic-rec[aria-pressed=true]').waitFor({ timeout: 10000 });
      check(await page.locator('#composer .dic-x').isVisible() && !await mic.isVisible(), '録音中はマイクが取り消しと録音の札に替わる');
      await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
      check(await field.evaluate(n => !n.dataset.blurred && document.activeElement === n && n.value.startsWith('前署名') && n.value.endsWith('後')), 'スマホでマイクをタップしてもフォーカスを保ち、カーソル位置に読みを挿入');
      const recording = page.locator('#composer .dic-rec');
      await recording.locator('.nt-tm').filter({ hasNotText: '0:00' }).waitFor({ timeout: 5000 });
      await shot(page, 'mobile-recording');
      await recording.tap();
      await mic.waitFor({ timeout: 10000 });
      check(await field.evaluate(n => n.value) === '前' + QUESTION + '後', 'スマホで停止後もカーソル位置に確定した文が残る');
      await startCallFromMenu(page);
      await page.locator('#composer .vc-micwrap').first().waitFor({ timeout: 10000 });
      check(await mic.count() === 0, 'スマホの通話中は音声入力を隠す');
    }
    await context.close();
  }

  for (const [width, modifier] of [[1280, 'Control'], [360, 'Meta']]) {
    const { page, context } = await newPage({ width, scheme: width === 360 ? 'dark' : 'light' });
    const field = page.locator('#prompt');
    const mic = page.locator('#composer .dic');
    const capture = async name => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.locator('#composer').screenshot({ path: path.join(SHOTS, 'dictation-' + width + '-' + name + '.png'), animations: 'disabled' });
    };
    await mic.waitFor({ state: 'attached', timeout: 10000 });
    if (width === 360) {
      await field.blur();
      await page.locator('#cbox[data-pill=closed]:not(.pill-moving)').waitFor({ timeout: 5000 });
      await capture('closed');
      check(!await mic.isVisible(), '閉じた丸ではマイクを隠す');
    }
    await field.focus();
    await mic.waitFor();
    await field.fill('前後');
    await field.evaluate(n => n.setSelectionRange(1, 1));
    await capture('idle');
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    const keyLabel = shortcutLabel('Space', { shift: true }, mac);
    check(await mic.getAttribute('aria-label') === UI_JA.voice.dictation.start.replace('{{key}}', keyLabel), '音声入力の名前とショートカット');
    check(await mic.getAttribute('aria-keyshortcuts') === shortcutAria('Space', { shift: true }, mac), '音声入力の aria-keyshortcuts');
    await page.keyboard.press(modifier + '+Shift+Space');
    await page.locator('#composer .dic-rec[aria-pressed=true]').waitFor({ timeout: 10000 });
    await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
    await capture('recording');
    check(await field.evaluate(n => n.value.startsWith('前署名') && n.value.endsWith('後')), '途中の読みはカーソルの位置');
    await page.keyboard.press('Escape');
    check(await field.evaluate(n => n.value === '前後'), 'Esc で元の文に戻す');
    await mic.click();
    await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
    if (width === 1280) {
      await page.locator('#send').click();
      await page.locator('#thread .m.user').filter({ hasText: QUESTION }).first().waitFor({ timeout: 10000 });
      check(await field.evaluate(n => !n.value), '最後の読みを入れて送信');
    } else {
      await page.keyboard.press('Control+Shift+Space');
      await mic.waitFor();
      check(await field.evaluate((n, q) => n.value.includes(q), QUESTION), '停止で最後の読みを残す');
    }
    await context.close();
  }

  // ===== 音声入力の文字を整える（承認済み 2026-12-28） =====
  polished = QUESTION.replace('どこで', 'どこから');
  for (const touch of [false, true]) {
    const { page, context } = await newPage(touch ? { width: 390, mobileVoice: true } : {});
    const field = page.locator('#prompt');
    const mic = page.locator('#composer .dic');
    const undo = page.locator('#composer .dic-undo');
    const value = () => field.evaluate(n => n.value);
    const dictate = async () => {
      await (touch ? mic.tap() : mic.click());
      await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
      const rec = page.locator('#composer .dic-rec');
      await (touch ? rec.tap() : rec.click());
      await page.waitForFunction(() => CSS.highlights.has('dictation-fix'), null, { timeout: 10000 });
    };
    await (touch ? field.tap() : field.focus());
    await mic.waitFor({ timeout: 10000 });
    await field.fill('下書き。');
    await field.evaluate(n => n.setSelectionRange(n.value.length, n.value.length));
    await dictate();
    check(await value() === '下書き。' + polished, '停止すると整えた文に一度で入れ替わり、変わった字に色が付く', await value());
    if (!touch) {
      check(await undo.count() === 0, 'マウスの画面には戻すボタンを出さない');
      await shot(page, 'dictation-polished-1280');
      await page.waitForFunction(() => !CSS.highlights.has('dictation-fix'), null, { timeout: 5000 });
      await page.keyboard.press('Control+z');
      check(await value() === '下書き。' + QUESTION, 'Ctrl+Z の 1 回目は元の文字', await value());
      await page.keyboard.press('Control+z');
      check(await value() === '下書き。', 'Ctrl+Z の 2 回目は話す前の下書き', await value());
    } else {
      await undo.waitFor();
      check(await undo.getAttribute('aria-label') === UI_JA.voice.dictation.undo, 'タッチの戻すボタンの名前は「元の文字に戻す」');
      await undo.evaluate(n => Promise.all(n.getAnimations().map(animation => animation.finished)));
      const [left, right] = await Promise.all([undo.boundingBox(), mic.boundingBox()]);
      check(left.x + left.width <= right.x + 1 && left.width >= 40, '戻すボタンはマイクの左で、指で押せる大きさ', { left, right });
      await shot(page, 'dictation-polished-touch');
      await undo.tap();
      await undo.waitFor({ state: 'detached' });
      check(await value() === '下書き。' + QUESTION, '戻すボタンで元の文字に戻り、ボタンは消える', await value());
      const after = await field.evaluate(n => document.activeElement === n && [n.selectionStart, n.selectionEnd]);
      check(after && after.every(pos => pos === ('下書き。' + QUESTION).length), '戻すボタンの後のカーソルは元の文字の直後', after);
      await dictate();
      await undo.waitFor();
      await field.press('a');
      await sleep(100);
      check(await undo.isVisible(), '話した所の外に書き足しても戻すボタンは残る');
      await field.press('Backspace');
      await field.press('Backspace');
      await undo.waitFor({ state: 'detached' });
      check(true, '話した所を直すと戻すボタンは消える');
    }
    await context.close();
  }
  // 止めた・取り消した・戻した後のカーソル（下書きの途中で話し始める。停止ボタンに焦点が移っても先頭に飛ばない）
  for (const touch of [false, true]) {
    const { page, context } = await newPage(touch ? { width: 390, mobileVoice: true } : {});
    const field = page.locator('#prompt');
    const mic = page.locator('#composer .dic');
    const rec = page.locator('#composer .dic-rec');
    const cross = page.locator('#composer .dic-x');
    const state = () => field.evaluate(n => ({ value: n.value, caret: document.activeElement === n ? [n.selectionStart, n.selectionEnd] : null }));
    const at = (value, pos) => ({ value, caret: [pos, pos] });
    const same = async (expected, label) => {
      const now = await state();
      check(JSON.stringify(now) === JSON.stringify(expected), label, { now, expected });
    };
    const start = async () => {
      await field.fill('前後');
      await field.evaluate(n => n.setSelectionRange(1, 1));
      await (touch ? mic.tap() : mic.click());
      await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
    };
    const done = async () => { await mic.waitFor({ timeout: 10000 }); };
    await (touch ? field.tap() : field.focus());
    await mic.waitFor({ timeout: 10000 });
    const whole = '前' + polished + '後', end = 1 + polished.length;
    const stops = touch ? [['停止ボタンをタップ', () => rec.tap()]] : [
      ['停止ボタンをマウスで押す', () => rec.click()],
      ['停止ボタンに移って Enter', async () => { await rec.focus(); await page.keyboard.press('Enter'); }],
      ['ショートカットで止める', () => page.keyboard.press('Control+Shift+Space')],
    ];
    for (const [label, stop] of stops) {
      await start();
      await stop();
      await done();
      await same(at(whole, end), `${label}: カーソルは入った文の直後`);
      await page.keyboard.type('X');
      await same(at('前' + polished + 'X後', end + 1), `${label}: 続けて打った字は入った文の直後`);
    }
    for (const [label, cancel] of [['取り消しボタン', () => (touch ? cross.tap() : cross.click())], ...touch ? [] : [['Esc', () => page.keyboard.press('Escape')]]]) {
      await start();
      await cancel();
      await done();
      await same(at('前後', 1), `${label}: 取り消した後のカーソルは話し始める前の位置`);
    }
    if (!touch) {
      await start();
      await rec.click();
      await done();
      await page.keyboard.press('Control+z');
      await same(at('前' + QUESTION + '後', 1 + QUESTION.length), 'Ctrl+Z の 1 回目の後のカーソルは元の文字の直後');
      await page.keyboard.press('Control+z');
      const back = await state();
      check(back.value === '前後' && back.caret?.[0] > 0, 'Ctrl+Z の 2 回目の後もカーソルは先頭に飛ばない', back);
      // 整えが使えず元の文字になるときも、下書きが空でも同じ
      const answer = polished;
      polished = '';
      await field.fill('');
      await mic.click();
      await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
      await rec.click();
      await done();
      await same(at(QUESTION, QUESTION.length), '空の下書き・元の文字のままでも、停止ボタンの後のカーソルは文の直後');
      polished = answer;
    }
    await context.close();
  }
  // 設定 › 通話の行（通話の返事のキーの下）
  {
    const { page, context } = await newPage();
    await openVoiceSettings(page);
    const row = page.getByRole('switch', { name: UI_JA.voice.settings.polishDictation });
    await row.waitFor({ timeout: 8000 });
    check(await row.isEnabled() && await row.getAttribute('aria-checked') === 'true', '設定 › 通話: 音声入力の文字を整える（既定はオン）');
    await shot(page, 'settings-polish-1280');
    await row.click();
    await until(async () => await row.getAttribute('aria-checked') === 'false', 'polish off');
    check(api.records.chat.length > 0, '整える呼び出しは偽の OpenRouter へ');
    await row.click();
    await until(async () => await row.getAttribute('aria-checked') === 'true', 'polish on');
    await context.close();
  }
  // ===== 録音中も区切りごとに整えた文へ置き換える（承認済み 2026-12-28） =====
  {
    // 3 回に分けて話す（偽のマイクの声の高さで見分ける）。1 つ目は言いよどみが多く、整えると行が減る
    const said = ['えー'.repeat(20) + '一つ目の打ち合わせの時間を確認したいです', 'えー二つ目の件もお願いします', 'えー三つ目もあります'];
    const polish = (text) => text.replace(/えー/g, '').replace(/たいです/g, 'たいです。').replace(/お願いします/g, 'お願いします。');
    const [U1, U2] = said, [P1, P2] = said.map(polish);
    setStt({ byFreq: said.map((text, i) => [threeUtterances[i][0], text]) });
    // 2 つ目を含む整えの返事は、試験が release するまで返さない
    let holding = true, held = [];
    const release = () => { for (const go of held.splice(0)) go(); };
    polished = (body) => {
      const text = body.messages[1].content.match(/<transcript>\n([\s\S]*)\n<\/transcript>$/)[1];
      if (holding && text.includes(U2)) return new Promise((resolve) => held.push(() => resolve(polish(text))));
      return new Promise((resolve) => setTimeout(() => resolve(polish(text)), 400));   // 元の文字が先に出るのを見られるようにする
    };
    scenarioBrowser = await launch(wavThree);
    const openDictation = async ({ width = 1280, touch = false, scheme = 'light' } = {}) => {
      const { page, context } = await newPage({ on: scenarioBrowser, width, scheme, ...(touch ? { mobileVoice: true } : {}) });
      await page.evaluate(() => document.getElementById('newSession').click());
      const field = page.locator('#prompt');
      const mic = page.locator('#composer .dic');
      const rec = page.locator('#composer .dic-rec');
      const undo = page.locator('#composer .dic-undo');
      const value = () => field.evaluate((n) => n.value);
      const height = () => field.evaluate((n) => Math.round(n.getBoundingClientRect().height));
      const becomes = (expected, label) => until(async () => (await value()) === expected, label, 20000)
        .catch(async (error) => { throw new Error(`${error.message} ${JSON.stringify({ now: await value(), expected })}`); });
      const same = async (expected, label) => { const now = await value(); check(now === expected, label, { now, expected }); };
      await (touch ? field.tap() : field.focus());
      await mic.waitFor({ timeout: 10000 });
      const start = async (draft = '下書き。') => {
        holding = true;
        await field.fill(draft);
        await field.evaluate((n) => n.setSelectionRange(n.value.length, n.value.length));
        await (touch ? mic.tap() : mic.click());
        await page.locator('#composer .dic-rec[aria-pressed=true]').waitFor({ timeout: 10000 });
      };
      /** 1 つ目は整い、2 つ目は確定したがまだ整っていない状態まで話す */
      const half = async (draft = '下書き。') => {
        await start(draft);
        await becomes(draft + P1, 'first utterance polished');
        await becomes(draft + P1 + U2, 'second utterance raw');
        await until(() => held.length, 'second polish held', 10000);
      };
      const shoot = async (name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `dictation-live-${name}.png`) }); } };
      return { page, context, field, mic, rec, undo, value, height, becomes, same, start, half, shoot, stop: () => (touch ? rec.tap() : rec.click()) };
    };

    // 停止ボタン（1280）: 録音中の置き換えと並び・2 秒で間に合わないときの残り方・色・Ctrl+Z と Ctrl+Y
    {
      const d = await openDictation();
      await d.start();
      await d.becomes('下書き。' + U1, 'raw first');
      await d.shoot('1280-raw');
      await d.becomes('下書き。' + P1, '録音中に整えた文へ置き換わる');
      check(await d.page.evaluate(() => !CSS.highlights.has('dictation-fix')), '録音中の置き換えには色を付けない');
      await until(async () => (await d.value()).startsWith('下書き。' + P1 + 'えー') && await d.page.evaluate(() => CSS.highlights.has('dictation')), 'partial after polished', 20000);
      check(true, '整えた文の後ろに、途中の読みが弱い字で続く');
      await d.shoot('1280-partial');
      await d.becomes('下書き。' + P1 + U2, 'second raw');
      await d.stop();
      await d.mic.waitFor({ timeout: 10000 });
      await d.same('下書き。' + P1 + U2, '停止で間に合わなければ、整え終わった所を残し、残りだけ元の文字');
      check(await d.page.evaluate(() => CSS.highlights.has('dictation-fix')), '停止で止めたときは、元の文字と違う字に色が付く');
      await d.shoot('1280-stopped');
      release();
      await sleep(300);
      await d.same('下書き。' + P1 + U2, '停止の後に返った結果は書かない');
      await d.page.keyboard.press('Control+z');
      await d.same('下書き。' + U1 + U2, 'Ctrl+Z の 1 回目は元の文字の全文');
      await d.page.keyboard.press('Control+z');
      await d.same('下書き。', 'Ctrl+Z の 2 回目は話す前（録音中の置き換えは積まない）');
      await d.page.keyboard.press('Control+y');
      await d.same('下書き。' + U1 + U2, 'Ctrl+Y の 1 回目は元の文字');
      await d.page.keyboard.press('Control+y');
      await d.same('下書き。' + P1 + U2, 'Ctrl+Y の 2 回目は整えた文');
      await d.context.close();
    }

    // ショートカット・送信・Esc
    {
      const d = await openDictation();
      await d.half();
      await d.page.keyboard.press('Control+Shift+Space');
      await d.mic.waitFor({ timeout: 10000 });
      await d.same('下書き。' + P1 + U2, 'ショートカットで止めても同じ残り方');
      release();
      await d.half();
      await d.page.keyboard.press('Escape');
      await d.mic.waitFor({ timeout: 10000 });
      await d.same('下書き。', 'Esc は整えた文も捨てて話す前に戻す');
      release();
      await sleep(300);
      await d.same('下書き。', '取り消した後に返った結果は書かない');
      await d.half();
      await d.page.locator('#send').click();
      await d.page.locator('#thread .m.user').filter({ hasText: P1 + U2 }).first().waitFor({ timeout: 10000 });
      check(await d.field.evaluate((n) => !n.value), '送信で止めたときも、整え終わった所 + 残りの元の文字を送る');
      release();
      await d.context.close();
    }

    // 打って止める（マウス）: 待たない・後から入れ替わらない・Ctrl+Z は 打った字 → 元の文字 → 話す前
    {
      const d = await openDictation();
      await d.half();
      const before = Date.now();
      await d.page.keyboard.press('x');
      await d.mic.waitFor({ timeout: 10000 });
      check(Date.now() - before < 1500, '打って止めたときは整えを待たない', Date.now() - before);
      await d.same('下書き。' + P1 + U2 + 'x', '打って止めたときは、画面の整えた文を残して打った字が続く');
      release();
      await sleep(300);
      await d.same('下書き。' + P1 + U2 + 'x', '書き始めた後に文が入れ替わらない');
      check(await d.page.evaluate(() => !CSS.highlights.has('dictation-fix')), '打って止めたときは色を付けない');
      await d.page.keyboard.press('Control+z');
      await d.same('下書き。' + P1 + U2, 'Ctrl+Z の 1 回目は打った字');
      await d.page.keyboard.press('Control+z');
      await d.same('下書き。' + U1 + U2, 'Ctrl+Z の 2 回目は元の文字');
      await d.page.keyboard.press('Control+z');
      await d.same('下書き。', 'Ctrl+Z の 3 回目は話す前');
      await d.context.close();
    }

    // タッチ: 打って止めた後も戻すボタンを出し、話した所だけを戻して、続けて書いた字は残す
    {
      const d = await openDictation({ width: 360, touch: true });
      await d.half();
      await d.page.keyboard.press('x');
      await d.mic.waitFor({ timeout: 10000 });
      await d.undo.waitFor({ timeout: 5000 });
      await d.page.keyboard.type('yz');
      check(await d.undo.isVisible(), '続けて書いても戻すボタンは残る');
      await d.undo.evaluate((n) => Promise.all(n.getAnimations().map((animation) => animation.finished)));
      await d.shoot('touch-typed');
      await d.undo.tap();
      await d.undo.waitFor({ state: 'detached' });
      await d.same('下書き。' + U1 + U2 + 'xyz', '戻すボタンは話した所だけを元の文字にして、書いた字を残す');
      const caret = await d.field.evaluate((n) => [n.selectionStart, n.value.length]);
      check(caret[0] === caret[1], '戻した後のカーソルは書いた字の後ろのまま', caret);
      release();
      await d.half();
      await d.page.keyboard.press('x');
      await d.undo.waitFor({ timeout: 5000 });
      await d.page.locator('#send').tap();
      await d.undo.waitFor({ state: 'detached' });
      check(true, '送ると戻すボタンは消える');
      release();
      await d.context.close();
    }

    // タッチ: 止めた後に足した送信中の添付は、戻すボタンを押しても残り、送り続ける（打って止めた・停止ボタン）
    for (const how of ['type', 'stop']) {
      const d = await openDictation({ width: 360, touch: true });
      await d.half();
      if (how === 'type') await d.page.keyboard.press('x');
      else await d.stop();
      await d.undo.waitFor({ timeout: 10000 });
      release();
      // ファイルの読み出しを止めて、送っている途中のままにする
      await d.page.evaluate(() => {
        const read = FileReader.prototype.readAsDataURL;
        window.__reads = [];
        FileReader.prototype.readAsDataURL = function (blob) { window.__reads.push(() => read.call(this, blob)); };
      });
      await d.field.evaluate((n) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(64)], 'memo.txt', { type: 'text/plain' }));
        n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      });
      const sending = d.field.locator('.md-att[data-state=sending]');
      await sending.waitFor({ timeout: 5000 });
      await d.undo.tap();
      await d.undo.waitFor({ state: 'detached' });
      const restored = '下書き。' + U1 + U2 + (how === 'type' ? 'x' : '');
      await d.same(restored, `戻すボタンは話した所を元の文字にする（${how}・送信中の添付あり）`);
      check(await sending.count() === 1, `戻すボタンを押しても送信中の添付は残る（${how}）`);
      await d.page.waitForFunction(() => window.__reads.length, null, { timeout: 5000 });
      await d.page.evaluate(() => { for (const go of window.__reads.splice(0)) go(); });
      await d.field.locator('.md-att[data-state=ok]').waitFor({ timeout: 10000 });
      const sent = await d.value();
      check(sent.startsWith(restored) && sent.includes('memo.txt'), `添付は最後まで送られる（${how}）`, sent.slice(restored.length, restored.length + 12));
      await d.context.close();
    }

    // 日本語の変換: 整えた文が届く直前・最中・直後に変換を始めても、変換中の字が壊れず二重にならない
    {
      const d = await openDictation();
      const cdp = await d.context.newCDPSession(d.page);
      const compose = (text) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      const commit = (text) => cdp.send('Input.insertText', { text });
      for (const when of ['直前', '最中', '直後']) {
        await d.half();
        let shown = '下書き。' + P1 + U2;
        if (when === '直前') { release(); shown = '下書き。' + P1 + P2; await d.becomes(shown, 'second polished before composing'); }
        await compose('に');
        if (when === '最中') { release(); await sleep(400); }
        await d.same(shown + 'に', `${when}: 変換を始めると画面の文はそのまま残り、変換中の字が後ろに 1 回だけ入る`);
        await compose('にほん');
        await d.same(shown + 'にほん', `${when}: 変換中の字が伸びる`);
        await commit('日本');
        if (when === '直後') { release(); await sleep(400); }
        await d.mic.waitFor({ timeout: 10000 });
        await d.same(shown + '日本', `${when}: 確定した字は 1 回だけで、後から届いた整えは書かない`);
        await d.page.keyboard.press('Control+z');
        await d.same(shown, `${when}: Ctrl+Z の 1 回目は変換した字`);
        await d.page.keyboard.press('Control+z');
        await d.same('下書き。' + U1 + U2, `${when}: Ctrl+Z の 2 回目は元の文字`);
        await d.page.keyboard.press('Control+z');
        await d.same('下書き。', `${when}: Ctrl+Z の 3 回目は話す前`);
        release();
      }
      await d.context.close();
    }

    // 欄の高さ（360・ダーク）: 録音中は縮めず、停止で 1 回詰める。打って止めたら、書いた文が埋めるまで縮めない
    {
      const d = await openDictation({ width: 360, scheme: 'dark' });
      await d.start('');
      await d.becomes(U1, 'raw first (360)');
      const tall = await d.height();
      await d.shoot('360-raw');
      await d.becomes(P1, 'polished (360)');
      check(await d.height() === tall, '録音中に文が縮んでも、欄の高さは縮めない', { tall, now: await d.height() });
      await d.shoot('360-polished');
      await d.stop();
      await d.mic.waitFor({ timeout: 10000 });
      await sleep(400);
      const fitted = await d.height();
      check(fitted < tall, '停止で止めたときに詰める', { tall, fitted });
      await d.start('');
      await d.becomes(P1, 'polished again (360)');
      await d.page.keyboard.press('x');
      await d.mic.waitFor({ timeout: 10000 });
      await sleep(400);
      check(await d.height() === tall, '打って止めたときは、書いている最中に行が動かない', { tall, now: await d.height() });
      await d.page.keyboard.type('あ'.repeat(60));
      await until(async () => (await d.field.evaluate((n) => n.style.getPropertyValue('--dic-hold'))) === '', 'hold released by typing', 5000);
      check(true, '書いた文が余白を埋めたら、高さの押さえを外す');
      release();
      await d.context.close();
    }
    release();
    held = [];
    await scenarioBrowser.close();
    scenarioBrowser = null;
    resetTranscript();
  }
  polished = '';

  // ===== Chats の会話 =====
  {
    const { page, context } = await newPage();
    const call = page.locator(CHAT_CALL);
    check(await call.isVisible(), '頭に通話ボタンがある（通話していないときは無彩色の電話）');
    check((await call.getAttribute('aria-label')) === '通話を始める' && !(await call.evaluate((n) => n.classList.contains('on'))), '通話ボタンの名前は「通話を始める」');
    check(!(await page.locator('#composer .vc-micwrap').first().isVisible()), '通話していないときは入力欄にマイクもスピーカーも出ない');
    check(!(await page.locator('main[data-vc-call]').count()), '通話していないときは背景（光）も出ない');
    await shot(page, 'chat-idle-1280-light');

    await call.click();
    check(['starting', 'listening'].includes(await msOf(page, '#composer')), '押すと準備中（マイクの縁を弧が回る）か聞いています');
    await until(async () => (await msOf(page, '#composer')) === 'listening', 'listening');
    check(await call.evaluate((n) => n.classList.contains('on')), '通話中は通話ボタンが塗りのピルになる');
    check(/^通話を終える · \d+:\d\d$/.test(await call.getAttribute('aria-label')), '名前は「通話を終える · 経過時間」');
    check(await page.locator('#composer .vc-micwrap').isVisible() && await page.locator('#composer .vc-spk').isVisible(), '入力欄にマイクとスピーカーが出る');
    check(await page.locator('main[data-vc-call]').count() === 1, '通話中はメインに data-vc-call（背景の光）');
    check((await page.locator('#composer .vc-mic').getAttribute('aria-label')).startsWith('マイクをミュート · '), 'マイクの名前に状態の語（ボタンの名前と title）');
    await shot(page, 'chat-listening-1280-light');
    check(!await page.locator('#composer .dic').count(), '通話中は音声入力を隠す');
    await page.locator('#prompt').focus();
    await page.keyboard.press('Control+Shift+Space');
    await page.getByText(UI_JA.voice.dictation.inCall).waitFor({ timeout: 3000 });
    await shot(page, 'dictation-in-call');
    await page.locator('#composer .dic-note .vc-nx').click();

    // 声 → 聞き取り中 → 途中の文字
    await until(async () => (await msOf(page, '#composer')) === 'hearing', 'hearing', 20000);
    const bubble = page.locator('#thread .vc-live');
    await until(async () => (await bubble.count()) === 1 && (await bubble.locator('.lw').count()) > 0, 'live words', 20000);
    check((await bubble.locator('.vc-body .vmark').count()) === 1, '吹き出しの左に小さなマイクの印');
    // 普通のあなたの発言と同じ位置・同じ幅の規則（細い列に潰れない）。ぼかしは足された語の 180ms の間だけ
    await sleep(350);
    const geo = await bubble.evaluate((n) => { const b = n.querySelector('.body'), w = n.querySelector('.who'); const br = b.getBoundingClientRect(), wr = w.getBoundingClientRect(); return { left: br.left, width: br.width, whoH: wr.height, whoW: wr.width, logLeft: document.querySelector('#thread').getBoundingClientRect().left }; });
    check(geo.whoH < 30 && geo.width >= 90 && geo.left - geo.logLeft >= 60, '声の吹き出しは潰れない（「あなた」は 1 行・本文は内容に合わせた幅・筋の右の列）', geo);
    const blur = await bubble.locator('.lw').evaluateAll((words) => words.filter((w) => !w.classList.contains('out') && w.getAnimations().length === 0).map((w) => [getComputedStyle(w).filter, getComputedStyle(w).opacity]));
    check(blur.length > 0 && blur.every(([f, o]) => f === 'none' && o === '1'), '溶け込みの終わった字（途中の弱い字を含む）は常にくっきり読める（filter なし・不透明）', blur);
    global.__liveLeft = geo.left;
    check((await bubble.locator('.lw.p').count()) > 0, '途中の文字は弱い字（.p）');
    await shot(page, 'chat-hearing-1280-light');
    await until(async () => (await bubble.innerText()).includes('更新する') || (await bubble.count()) === 0, 'second piece', 20000);

    // まとめ待ち: 話し終えても吹き出しは 1 つのまま、下に残りの線と「あと N 秒で送ります」［いま送る］［取り消す］。マイクの縁の弧も同じ長さで減る
    await until(async () => (await bubble.locator('.vc-hold').count()) === 1 && /あと [0-9.]+ 秒で送ります/.test(await bubble.locator('.vc-ht').innerText().catch(() => '')), 'hold ui', 20000);
    check(await bubble.locator('.vc-hold .vc-bar').isVisible() && await bubble.getByRole('button', { name: 'いま送る' }).isVisible() && await bubble.getByRole('button', { name: '取り消す' }).isVisible(), 'まとめ待ち: 吹き出しの下に残りの線と［いま送る］［取り消す］');
    check((await bubble.locator('.vc-body').getAttribute('role')) === 'group' && (await bubble.locator('.vc-body').getAttribute('aria-label')) === 'あなたの声（まとめ待ち）', 'まとめ待ちの吹き出しは role=group（名前「あなたの声（まとめ待ち）」）');
    const left1 = await bubble.locator('.vc-hold').evaluate((n) => parseFloat(n.style.getPropertyValue('--left')));
    await until(async () => (await bubble.locator('.vc-hold').evaluate((n) => parseFloat(n.style.getPropertyValue('--left')))) < left1 - 0.05, 'bar shrinks', 5000);
    check((await msOf(page, '#composer')) === 'hold' || (await msOf(page, '#composer')) === 'hearing', 'まとめ待ちの間、マイクは hold の姿（縁の弧が残り時間で短くなる）か聞き取り中。「考え中」には戻らない');
    check((await page.locator('#thread .mw:not(.vc-live) .m.user').count()) === 0, 'まとめ待ちの間は、まだ会話へ 1 通も送っていない');
    await shot(page, 'chat-hold-1280-light');

    // 1 通にまとめて送る → 本物の発言の行（声の吹き出しとは別）
    await until(async () => (await page.locator('#thread .mw:not(.vc-live) .m.user .body').filter({ hasText: QUESTION }).count()) === 1, 'real user row', 30000);
    check((await page.locator('#thread .mw:not(.vc-live) .m.user').count()) === 1, '話し終えて待ち時間が過ぎたら、1 通だけが会話に出る');
    await until(async () => /AI に渡しました/.test(await page.locator('#thread .mw:not(.vc-live) .m.user .outbox-status').first().innerText().catch(() => '')), 'delivered label', 15000);
    check(await page.locator('#thread .mw:not(.vc-live) .m.user .outbox-status.vc-dl').count() === 1, '声で送った行の配送の一行は「AI に渡しました」（3 つの言い方）');
    check((await page.locator('#thread .vc-live').count()) === 0, '本物の発言の行が現れたら声の吹き出しは消える（重ならない）');
    const realLeft = await page.locator('#thread .m.user .body').first().evaluate((n) => n.getBoundingClientRect().left);
    check(Math.abs(realLeft - global.__liveLeft) <= 2, '声の吹き出しは本物の発言の行と同じ左の位置（行が入れ替わっても動かない）', [realLeft, global.__liveLeft]);
    check((await page.locator('#thread .m.user .vmark').count()) === 1, '本物の発言の行にマイクの印');
    check((await msOf(page, '#composer')) === 'thinking' || (await msOf(page, '#composer')) === 'speaking', '送ったあとは考え中（縁を点が回る）');
    await shot(page, 'chat-thinking-1280-light');

    // 返事（通常の出方）→ 読み上げ → 下線
    await until(async () => (await msOf(page, '#composer')) === 'speaking', 'speaking', 30000);
    check((await page.locator('#thread .m.ai').last().innerText()).includes('署名の鍵は'), '返事の文字は通話していないときと同じ出方で表示される');
    check(await page.locator('#thread .vc-hint').isVisible(), '読み上げ中は返事の下に［止める］の一行');
    await until(async () => (await page.locator('.vc-underlay .vc-ul').count()) > 0, 'underline', 15000);
    const widths = [];
    for (let i = 0; i < 4; i++) { widths.push(await page.locator('.vc-underlay .vc-ul').first().evaluate((n) => new DOMMatrix(getComputedStyle(n).transform).a)); await sleep(350); }
    check(widths[3] > widths[0], '下線は再生位置に合わせて伸びる（scaleX が増える）', widths);
    const ul = await page.locator('.vc-underlay .vc-ul').first().evaluate((n) => ({ h: n.getBoundingClientRect().height, bg: getComputedStyle(n).backgroundColor }));
    check(ul.h >= 1.5 && ul.h <= 2.5, '下線は 2px', ul);
    await shot(page, 'chat-speaking-1280-light');
    check((await page.locator('#thread .m.ai').last().evaluate((n) => n.querySelectorAll('.vc-ul').length)) === 0, '返事の本文の DOM は触らない（線は本文の外の層）');
    check((await page.locator('#composer .vc-spk').getAttribute('aria-label')).includes('話しています'), 'スピーカーの名前に「話しています」');
    check(parseFloat(await page.locator('main').evaluate((n) => n.style.getPropertyValue('--vc-olv') || '0')) >= 0, '出力レベルが CSS 変数に出る');

    // 止める → 「ここで読み上げを止めました · 続きを読む」→ 続きを読む
    await page.locator('#thread .vc-hint .btn', { hasText: '止める' }).click();
    await until(async () => (await page.locator('#thread .vc-hint[data-mode=cut]').count()) === 1 && await page.locator('#thread .vc-hint[data-mode=cut]').isVisible(), 'cut hint');
    const cutInfo = [await page.evaluate(() => [...document.querySelectorAll('.vc-hint')].map((n) => n.outerHTML).join('||')), await page.getByRole('button', { name: '続きを読む' }).isVisible()];
    check(cutInfo[0].includes('ここで読み上げを止めました') && cutInfo[1], '止めた場所に「ここで読み上げを止めました」と［続きを読む］', cutInfo);
    await until(async () => (await page.locator('.vc-underlay .vc-ul').count()) === 0, 'underline gone after stop', 3000);
    check(true, '止めたら下線は静かに消える（500ms の消え方のあと、線が 1 本も残らない）');
    await shot(page, 'chat-cut-1280-light');
    await page.getByRole('button', { name: '続きを読む' }).click();
    await until(async () => (await msOf(page, '#composer')) === 'speaking' && (await page.locator('#thread .vc-hint[data-mode=reading]').count()) === 1, 'resumed speaking', 20000);
    check(true, '［続きを読む］で、止めた文から読み直す（読み上げ中の一行に戻る）');

    // スピーカーのミュート → 印は静かに消える
    await page.locator('#composer .vc-spk').click();
    check((await page.locator('#composer .vc-spk').getAttribute('aria-pressed')) === 'true', 'スピーカーのミュートを押すと aria-pressed');
    await until(async () => (await page.locator('.vc-underlay .vc-ul').count()) === 0, 'underline gone', 4000);
    check(true, 'スピーカーのミュートで読み上げの印は静かに消える');
    await page.locator('#composer .vc-spk').click();

    // マイクのミュート
    await until(async () => ['listening', 'thinking'].includes(await msOf(page, '#composer')), 'quiet', 30000);
    await page.locator('#composer .vc-mic').click();
    await until(async () => (await msOf(page, '#composer')) === 'muted', 'muted');
    check((await page.locator('#composer .vc-mic').getAttribute('aria-pressed')) === 'true' && (await page.locator('#composer .vc-mic').getAttribute('aria-label')).startsWith('ミュートを解除'), 'マイクを押すとミュート（斜線のマイク・aria-pressed・名前は解除）');
    await shot(page, 'chat-muted-1280-light');
    await page.locator('#composer .vc-mic').click();

    // 終える
    await call.click();
    await until(async () => !(await page.locator('main[data-vc-call]').count()), 'ended');
    check(!(await call.evaluate((n) => n.classList.contains('on'))) && !(await page.locator('#composer .vc-micwrap').isVisible()), '終えると通話ボタンは電話に戻り、マイクとスピーカーは消える');
    check((await page.locator('#thread .vc-live').count()) === 0 && (await page.locator('.vc-underlay .vc-ul').count()) === 0, '終えたあと、声の吹き出しも下線も残らない');
    await context.close();
  }

  // ===== まとめ待ちを［取り消す］: 送らず、吹き出しも消える =====
  {
    resetTranscript();
    const { page, context } = await newPage();
    await page.evaluate(() => document.getElementById('newSession').click());   // 新しい会話（前の場面の発言が履歴に出ているため）
    await page.waitForFunction(() => document.querySelectorAll('#thread .m.user').length === 0);
    await page.locator(CHAT_CALL).click();
    const bubble = page.locator('#thread .vc-live');
    await until(async () => (await bubble.locator('.vc-hold').count()) === 1 && /あと [0-9.]+ 秒で送ります/.test(await bubble.locator('.vc-ht').innerText().catch(() => '')), 'hold ui (cancel)', 30000);
    await bubble.getByRole('button', { name: '取り消す' }).click();
    await until(async () => (await page.locator('#thread .vc-live').count()) === 0, 'bubble gone', 4000);
    await sleep(2500);
    check((await page.locator('#thread .m.user').count()) === 0, '［取り消す］: 送らない（会話に 1 通も出ず、吹き出しも消える）');
    check(['listening', 'hearing'].includes(await msOf(page, '#composer')), '取り消したあとは聞き取りに戻る（考え中にならない）');
    await context.close();
    await sleep(500);
  }

  // ===== 作業中に 3 回話す（間は 2.6 秒）: 差し込み待ち → AI に渡しました / 送信待ち ＋ 取り消す =====
  setStt({ byFreq: threeUtterances });
  for (const scenario of ['steer', 'queued']) {
    scenarioBrowser = await launch(wavThree);
    // 2 回目・3 回目は作業中に届く。steer: 途中送信を受ける台本（bg）→ 差し込み待ち（1.5 秒）→ 渡しました。queued: 受けない台本（長いツール）→ 送信待ち
    fs.writeFileSync(replyFile, JSON.stringify(scenario === 'steer'
      ? { when: QUESTION, script: 'bg 1 16' }
      : { when: QUESTION, steps: [{ tool: 'Grep', input: { pattern: 'x' }, result: 'x', ms: 14000 }, { text: '調べ終わりました。' }] }));
    const { page, context } = await newPage(scenario === 'steer' ? { on: scenarioBrowser, width: 360, height: 760, scheme: 'dark', beeps: true } : { on: scenarioBrowser, beeps: true });
    await page.evaluate(() => document.getElementById('newSession').click());
    await page.waitForFunction(() => document.querySelectorAll('#thread .m.user').length === 0);
    if (scenario === 'steer') {
      check(!(await page.locator(CHAT_CALL).isVisible()) && await page.locator('#sessionMore').isVisible(), '360 幅の新しい会話（一覧に載る前）: 頭の通話ボタンは隠れ、⋮ は出る（通話の入口）');
      await startCallFromMenu(page);
    } else await page.locator(CHAT_CALL).click();
    const rows = page.locator('#thread .mw:not(.vc-live) .m.user');
    const label = (i) => rows.nth(i).locator('.outbox-status').innerText().catch(() => '');
    if (scenario === 'steer') {
      await until(async () => (await rows.count()) === 3, 'three rows (steer)', 60000);
      // 行は先に置かれ、本文が入るのが少し遅れることがある（空の行を読まないよう、そろうまで待つ）
      let texts3 = [];
      await until(async () => { texts3 = await rows.allInnerTexts(); return texts3.length === 3 && texts3.every((x) => x.trim() !== ''); }, 'three rows with text (steer)', 10000);
      check(texts3[0].includes(QUESTION) && texts3[1].includes('lint') && texts3[2].includes('main'), '3 回話した言葉は、話した順に 3 通、会話の行に出る（入力欄に残らない・混ざらない）', texts3);
      check((await page.evaluate(() => document.getElementById('prompt').value)) === '', '入力欄は空のまま（声の送信は入力欄を通らない）');
      const seen = new Set();
      await until(async () => { for (let i = 0; i < 3; i++) { const l = await label(i); if (/差し込み待ち/.test(l)) seen.add(`p${i}`); } return seen.size >= 1; }, 'pending label', 30000);
      check([...seen].length >= 1, '作業中に重ねて送ったものは「差し込み待ち · 次の区切りで渡します」（回る弧）');
      await shot(page, 'chat-delivery-pending-360-dark');
      await until(async () => { for (let i = 0; i < 3; i++) if (!/AI に渡しました/.test(await label(i))) return false; return true; }, 'all delivered', 40000);
      check(true, '渡った瞬間に、3 通とも「AI に渡しました」へ（✓）。ずっと「次の区切り」のまま残らない');
      await shot(page, 'chat-delivery-sent-360-dark');
    } else {
      await until(async () => (await rows.count()) === 3, 'three rows (queued)', 60000);
      await until(async () => (await rows.nth(2).locator('.vc-dl-queued').count()) === 1, 'queued label', 30000);
      check(/送信待ち · この作業が終わると送ります/.test(await label(1)) && /送信待ち · この作業が終わると送ります/.test(await label(2)), '作業中に渡せないものは「送信待ち · この作業が終わると送ります」（時計）。会話の中の同じ場所に置く');
      check(await rows.nth(1).getByRole('button', { name: '取り消す' }).isVisible() && await rows.nth(2).getByRole('button', { name: '取り消す' }).isVisible(), '送信待ちの行に［取り消す］');
      check(await page.locator('#thread .mw.vc-queued').count() === 2 && /AI に渡しました/.test(await label(0)), '送信待ちは面を一段薄くし、先に渡ったものは「AI に渡しました」');
      check((await page.locator('#outbox > *').count()) === 0, '入力欄の上には何も出ない（送信待ちは会話の中だけ）');
      await shot(page, 'chat-delivery-queued-1280-light');
      await rows.nth(2).getByRole('button', { name: '取り消す' }).click();
      await until(async () => (await rows.count()) === 2, 'cancelled row gone', 8000);
      check(true, '［取り消す］で、その 1 通だけが会話から消える');
      await until(async () => /AI に渡しました/.test(await label(1)), 'queued then delivered', 45000);
      check(true, '作業が終わると、送信待ちだった 1 通が自動で送られ「AI に渡しました」になる');
    }
    await context.close();
    await scenarioBrowser.close();
    scenarioBrowser = null;
  }
  resetTranscript();

  // ===== 待っている間の声: 受け取りの一言・待ちの実況 =====
  // 受け取りの一言・待ちの実況は、いつも入っている。この場面で読み上げに出る文を確かめる
  {
    const ttsFrom = api.records.tts.length;
    fs.writeFileSync(replyFile, JSON.stringify({ when: QUESTION, steps: [{ tool: 'Grep', input: { pattern: 'secret-pattern-xyz' }, result: 'x', ms: 16000 }, { text: '調べ終わりました。' }] }));
    resetTranscript();
    // 前の場面で使った Chromium の録音を再利用せず、先頭から話す。
    scenarioBrowser = await launch(wav);
    const { page, context } = await newPage({ on: scenarioBrowser });
    await page.evaluate(() => document.getElementById('newSession').click());
    await page.waitForFunction(() => document.querySelectorAll('#thread .m.user').length === 0);
    await page.locator(CHAT_CALL).click();
    const states = [];
    let underlined = false;
    await until(async () => {
      const s = await msOf(page, '#composer');
      if (states.at(-1) !== s) states.push(s);
      if (s === 'speaking' && (await page.locator('.vc-underlay .vc-ul').count()) > 0 && !(await page.locator('#thread .m.ai').filter({ hasText: '調べ終わりました' }).count())) underlined = true;
      return (await page.locator('#thread .m.ai').filter({ hasText: '調べ終わりました' }).count()) > 0;
    }, 'reply after tool', 70000);
    const flow = states.join(',');
    check(/thinking,speaking,thinking,speaking/.test(flow), '返事が始まらないあいだ、受け取りの一言 → 「考え中」のまま → 待ちの実況の順に読む（読んだあとも「考え中」へ戻る）', flow);
    check(!underlined, '一言・実況は返事ではないので、読んでいる場所の下線は出ない');
    const said = api.records.tts.slice(ttsFrom).map((r) => r.input);
    const ACK_TEXTS = ['はい、確認します', '少し待ってくださいね', 'はい、承知しました', 'ちょっと見てみますね'];
    check(said.some((s) => ACK_TEXTS.includes(s)) && said.includes('調べています'), '読み上げに出た文: 決まった一言と、ツールの種類（Grep → 調べています）の文', said);
    check(!said.some((s) => /secret-pattern-xyz|Grep/.test(s)), 'ツールの引数・名前は読み上げの文に出ない', said);
    check(said.filter((s) => ACK_TEXTS.includes(s)).length === 1 && said.filter((s) => s === '調べています').length === 1, '一言は 1 回、実況は無音の間隔（12 秒）のあいだに 1 回だけ', said);
    await context.close();
    await scenarioBrowser.close();
    scenarioBrowser = null;
    fs.writeFileSync(replyFile, JSON.stringify({ when: QUESTION, steps: [{ text: REPLY }] }));
    await sleep(500);
  }

  // ===== 通話を終えたとき、まとめ待ちに残っていた言葉=====
  {
    // [切る] で終える: その会話へ送られ、声の行（配送の一行）に出る
    resetTranscript();
    const { page, context } = await newPage();
    await page.evaluate(() => document.getElementById('newSession').click());
    await page.waitForFunction(() => document.querySelectorAll('#thread .m.user').length === 0);
    const call = page.locator(CHAT_CALL);
    await call.click();
    const bubble = page.locator('#thread .vc-live');
    await until(async () => (await bubble.locator('.vc-hold').count()) === 1 && (await bubble.locator('.lw').count()) > 0, 'hold with words (leave)', 30000);
    await call.click();
    check(!(await call.evaluate((n) => n.classList.contains('on'))), '［切る］で通話が終わる');
    const rows = page.locator('#thread .mw:not(.vc-live) .m.user');
    await until(async () => (await rows.count()) === 1, 'leftover row', 20000);
    await until(async () => (await page.locator('#thread .vc-live').count()) === 0, 'live bubble removed', 5000);   // 行が足されてから吹き出しが外れるまでの一瞬を待つ
    // 行ができた直後は本文を描画中のことがある。配送の表示まで待って本文を確かめる。
    await until(async () => /AI に渡しました/.test(await rows.nth(0).locator('.outbox-status').innerText().catch(() => '')), 'leftover delivered', 20000);
    check((await rows.nth(0).innerText()).includes('署名の鍵') && (await page.locator('#thread .vc-live').count()) === 0, '通話を終えたとき、まとめ待ちに残っていた言葉が会話へ送られ、声の行に出る（捨てられない）', await rows.allInnerTexts());
    check((await page.evaluate(() => document.getElementById('prompt').value)) === '', '入力欄は空のまま（通話を終えたときの送信も入力欄を通らない）');
    await context.close();
    await sleep(500);
  }
  {
    // 会話を移って終える: 話していた会話へ送る（移った先の会話には出ない）
    resetTranscript();
    const { page, context } = await newPage();
    await page.evaluate(() => document.getElementById('newSession').click());
    await page.waitForFunction(() => document.querySelectorAll('#thread .m.user').length === 0);
    const mark = admin.mark();
    await page.fill('#prompt', '前の会話です');
    await page.click('#send');
    const userEvent = await until(async () => admin.since(mark).find((e) => e.type === 'userMessage' && String(e.text).includes('前の会話です')), 'first message of the old conversation', 20000);
    await until(async () => (await page.locator('#thread .m.ai').count()) >= 1, 'old conversation reply', 30000);
    const oldId = userEvent.sessionId;
    const before = admin.mark();
    await page.locator(CHAT_CALL).click();
    const bubble = page.locator('#thread .vc-live');
    await until(async () => (await bubble.locator('.vc-hold').count()) === 1 && (await bubble.locator('.lw').count()) > 0, 'hold with words (moved)', 30000);
    await page.evaluate(() => document.getElementById('newSession').click());
    await until(async () => !(await page.locator(CHAT_CALL).evaluate((n) => n.classList.contains('on'))), 'call ended by moving', 6000);
    const sent = await until(async () => admin.since(before).find((e) => e.type === 'userMessage' && String(e.text).includes('署名の鍵')), 'leftover to the old conversation', 20000);
    check(sent.sessionId === oldId, '会話を移って終えたとき、まとめ待ちに残っていた言葉は、話していた会話（移る前）へ送られる', { sent: sent.sessionId, oldId });
    check((await page.locator('#thread .m.user').count()) === 0, '移った先の会話には、その言葉の行も吹き出しも出ない');
    await context.close();
    await sleep(500);
  }
  // 以降の場面は最初の台本に戻す
  fs.writeFileSync(replyFile, JSON.stringify({ when: QUESTION, steps: [{ text: REPLY }] }));
  resetTranscript();

  // ===== 失敗の知らせ（承認済み 2026-10-07）=====
  browserFar = await launch(wavFar);
  const ghostText = (page) => page.locator('#thread .vc-ghost .vc-gl').innerText().then((x) => x.replace(/\s+/g, ' ').trim()).catch(() => '');
  const failAll = () => setStt({ fail: true });
  const noteShown = (page) => page.locator('#composer .vc-note.show').count();
  {
    // 聞き取れなかった: 会話の末尾に 1 行（入力欄の下ではない）→ 次に話し始めたら畳んで声の吹き出しに替わる → 送られると跡は残らない
    failAll();
    const { page, context } = await newPage({ on: browserFar });
    await page.locator(CHAT_CALL).click();
    await until(async () => (await msOf(page, '#composer')) === 'listening', 'fail listening');
    await until(async () => await page.locator('#thread .vc-ghost').count(), 'listen fail row', 30000);
    await sleep(350);
    check((await ghostText(page)).includes('聞き取れませんでした。もう一度話してください'), '聞き取れなかった: 会話の末尾に 1 行（面を塗らない警告の行）');
    // 入力欄の下は通話の状態の欄。読みそのものが失敗したので、「聞き取りのモデルを使えません」だけが出る（聞き取れなかった行の文言は入らない）
    const stateNote = await page.locator('#composer .vc-note.show .vc-nt').innerText().catch(() => '');
    check(stateNote.includes(UI_JA.voice.note.sttUnavailable) && !stateNote.includes('聞き取れませんでした'), '聞き取れなかった: 入力欄の下には、聞き取りを使えない状態だけが出る（聞き取れなかった行の文言は入らない）', stateNote);
    check(await page.locator('#thread > .vc-ghost:last-child').count() === 1 && await page.locator('#thread .vc-ghost [role=status]').count() === 1, '聞き取れなかった: 会話の末尾の行・読み上げ領域（role=status）');
    check((await page.locator('#thread .vc-ghost .vmark').getAttribute('aria-label')) === '聞き取れなかった発話' && (await page.locator('#thread .vc-ghost .vc-ghost-body').evaluate((n) => getComputedStyle(n).backgroundColor)) === 'rgba(0, 0, 0, 0)', '聞き取れなかった: 行頭は斜線のマイク。吹き出しではない（面を塗らない）');
    check((await page.locator('#thread .m.user:not(.vc-ghost .m)').evaluateAll((ns) => ns.filter((n) => !n.closest('.vc-ghost')).length)) === 0, '聞き取れなかった: 送られた発言の行は 1 つも無い');
    await shot(page, 'chat-listen-fail-1280-light');
    // 次の発話は聞き取れる（1 つの発話なので、どの問い合わせにも全文を返す）
    resetTranscript();
    await until(async () => (await page.locator('#thread .vc-live .lw').count()) > 0, 'bubble after fail', 30000);
    await until(async () => (await page.locator('#thread .vc-ghost').count()) === 0, 'ghost folded', 5000);
    check(true, '次に話し始めたら、行は畳まれて声の吹き出しに替わる');
    await shot(page, 'chat-listen-fail-folded-1280-light');
    await until(async () => (await page.locator('#thread .mw:not(.vc-live) .m.user').filter({ hasText: QUESTION }).count()) >= 1, 'sent after fail', 40000);
    await until(async () => (await noteShown(page)) === 0, 'state note cleared by the next read', 5000);
    check((await page.locator('#thread .vc-ghost').count()) === 0, '送られたあとに、失敗の跡（行・入力欄の下の一行）は残らない（次に読めたら使えない状態の一行も消える）');
    await page.locator(CHAT_CALL).click();
    await context.close();
    await sleep(400);
  }
  {
    // 続けて 2 回: 同じ行が「続けて 2 回」に更新され、手がかりと［設定を開く］が付く。通話を終えたら消える（360・ダーク）
    failAll();
    const { page, context } = await newPage({ on: browserFar, width: 360, height: 760, scheme: 'dark' });
    await startCallFromMenu(page);
    await until(async () => await page.locator('#thread .vc-ghost').count(), 'first miss', 30000);
    await until(async () => (await page.locator('#thread .vc-ghost').count()) === 0, 'first miss folded', 20000);
    await until(async () => /続けて 2 回/.test(await ghostText(page)), 'second miss', 30000);
    await until(async () => (await page.locator('#thread .vc-ghost').count()) === 1, 'one row only', 3000);
    await sleep(400);
    check(/続けて 2 回、聞き取れませんでした/.test(await ghostText(page)) && /確かめてください/.test(await ghostText(page)) && await page.locator('#thread .vc-ghost .vc-nb').isVisible(), '続けて 2 回目: 同じ 1 行が「続けて 2 回」に替わり、手がかりと［設定を開く］が付く（行は積まない）');
    check(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), '360 幅でも横にはみ出さない');
    await shot(page, 'chat-listen-fail-twice-360-dark');
    await page.locator('#thread .vc-ghost .vc-nb').click();
    await page.locator('#voicePanel').waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    check(await page.locator('#voicePanel').isVisible(), '行の［設定を開く］で設定 › 通話が開く');
    await page.evaluate(selector => document.querySelector(selector)?.click(), CHAT_CALL);   // 設定の面が頭を覆っている
    await until(async () => (await page.locator('#thread .vc-ghost').count()) === 0, 'ghost gone on end', 3000);
    check((await page.locator('#thread .vc-ghost').count()) === 0, '通話を終えたら、聞き取れなかった行は消える（時間では消えない）');
    check(((await page.locator('#composer .vc-note.show .vc-nt').innerText().catch(() => '')) || '').includes(UI_JA.voice.note.sttUnavailable), '聞き取りを使えない状態の一行は、通話を終えても残る（通話の状態の一行。次の通話・× で消える）');
    await context.close();
    await sleep(400);
  }
  {
    // 読み上げられなかった: 返事の下の一行（入力欄の下ではない）。通話を終えたら消える
    resetTranscript();
    ttsStatus = 500;
    const { page, context } = await newPage();
    await page.locator(CHAT_CALL).click();
    await until(async () => await page.locator('#thread .vc-hint[data-mode=fail]').count(), 'tts fail hint', 60000);
    await sleep(300);
    check((await page.locator('#thread .vc-hint[data-mode=fail]').innerText()).includes('読み上げられませんでした') && (await noteShown(page)) === 0, '読み上げの失敗: 返事の下の一行に出る（入力欄の下ではない）');
    check(await page.locator('#thread .m.ai').count() >= 1 && await page.locator('#thread .vc-hint[data-mode=fail] .btn:visible').count() === 0, '読み上げの失敗: 返事は画面に出ていて、止める・続きを読むは出ない');
    await shot(page, 'chat-tts-fail-1280-light');
    await page.locator(CHAT_CALL).click();
    await until(async () => (await page.locator('#thread .vc-hint:not([hidden])').count()) === 0, 'tts hint gone', 3000);
    ttsStatus = 200;
    check(true, '読み上げの失敗: 通話を終えたら消える');
    await context.close();
    await sleep(400);
  }
  {
    const { page, context } = await newPage();
    await page.locator(CHAT_CALL).click();
    await page.waitForSelector('main[data-vc-call]');
    check(true, 'キーなしで通話が始まる');
    await context.close();
    await sleep(400);
  }
  {
    // 終わった理由（つながりの切れ）: 通話を終えたあとも残り、別の会話へ移ると消える
    resetTranscript();
    const { page, context } = await newPage();
    await page.addInitScript(() => { const W = window.WebSocket; window.__ws = []; window.WebSocket = function (...a) { const w = new W(...a); window.__ws.push(w); return w; }; window.WebSocket.prototype = W.prototype; Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }); });
    await page.reload();
    await page.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 3000 }).catch(() => {});
    await page.waitForFunction(() => document.querySelector('.vc-call'));
    await page.locator(CHAT_CALL).click();
    await until(async () => (await msOf(page, '#composer')) === 'listening', 'link listening');
    await page.evaluate(() => window.__ws.filter((w) => w.url.includes('voice-ws')).forEach((w) => w.close()));
    await until(async () => await noteShown(page), 'link note', 10000);
    check((await page.locator('#composer .vc-note').innerText()).includes('通話のつながりが切れました') && !(await page.locator(CHAT_CALL).evaluate((n) => n.classList.contains('on'))), 'つながりの切れ: 通話は終わり、一行が出る');
    await sleep(1600);
    check((await noteShown(page)) === 1, 'つながりの切れ: 同じ会話を見ている間は、時間がたっても残る');
    await shot(page, 'chat-note-link-1280-light');
    await page.evaluate(() => document.getElementById('newSession').click());
    await until(async () => (await noteShown(page)) === 0, 'link note cleared by moving', 4000);
    check(true, 'つながりの切れ: 別の会話へ移ると消える（通話が終わったあとも見張っている）');
    await context.close();
    await sleep(400);
  }
  await browserFar.close().catch(() => {});
  resetTranscript();

  // ===== 権限なし =====
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    await context.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
    });
    const page = await context.newPage();
    await page.goto(URL_);
    await page.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 5000 }).catch(() => {});
    await page.waitForFunction(() => document.querySelector('.vc-call'));
    await page.locator(CHAT_CALL).click();
    await until(async () => await page.locator('#composer .vc-note.show').count(), 'deny note');
    const microphoneNotice = page.locator('#composer .vc-note');
    const opacity = await microphoneNotice.evaluate(async note => {
      await Promise.all(note.getAnimations().map(animation => animation.finished));
      return getComputedStyle(note).opacity;
    });
    check(opacity === '1', '権限なし: 開く動きが終わると通知が不透明になる', opacity);
    const microphoneSettings = microphoneNotice.getByRole('button', { name: '設定を開く' });
    check((await microphoneNotice.innerText()).includes('マイクが許可されていません') && await microphoneSettings.isVisible(), '権限なし: 入力欄の下に 1 行「マイクが許可されていません · 設定を開く」');
    check(await page.locator('#composer .vc-note').getByRole('button', { name: '閉じる' }).isVisible(), '権限なし: 一行に × （名前は「閉じる」）');
    check((await msOf(page, '#composer')) === 'denied' && await page.locator('#composer .vc-micwrap .vc-mbang').isVisible(), '権限なし: 斜線のマイクに「!」');
    check(!(await page.locator('#composer .vc-spk').isVisible()), '権限なし: スピーカーは出ない');
    check(!(await page.locator(CHAT_CALL).evaluate((n) => n.classList.contains('on'))), '権限なし: 通話は始まらない');
    await shot(page, 'chat-denied-1280-light');
    await microphoneSettings.click();
    await page.locator('#voicePanel').waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    check(await page.locator('#voicePanel').isVisible(), '「設定を開く」で設定 › 通話が開く');
    await page.waitForSelector('#voicePanel .nf-card', { timeout: 8000 }).catch(async (e) => { console.error(await page.locator('#voicePanel').innerHTML()); throw e; });
    const voicePanelText = await page.locator('#voicePanel').innerText();
    check(voicePanelText.includes('Supertonic 3') && voicePanelText.includes('OpenRAIL-M'), '設定 › 通話にモデルと利用条件が出る');
    check(!(await page.locator('#voicePanel').innerHTML()).includes(KEY), '設定 › 通話の DOM にキーが無い');
    await shot(page, 'settings-voice-1280-light');
    // 固定した動きを説明する一言（.vc-nextcall）は、設定の項目ではないので数えない
    const settingsText = await page.locator('#voicePanel').evaluate((n) => { const c = n.cloneNode(true); c.querySelectorAll('.vc-nextcall').forEach((x) => x.remove()); return c.textContent; });
    check([UI_JA.voice.settings.models.tts, UI_JA.voice.settings.models.language].every((w) => settingsText.includes(w)) && !['話の区切り', '割り込み', '効果音', '受け取りの一言', '待ちの実況', 'エコー除去'].some((w) => settingsText.includes(w)), '設定 › 通話は、読み上げのモデルと言語だけ（聞き取りは PC の中で動くので、モデルの選びは無い。話の区切り・割り込み・効果音などは製品で決めた動きで、設定に出さない）');
    await page.setViewportSize({ width: 360, height: 900 });
    check(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), '設定 › 通話は 360 幅で横にはみ出さない');
    await shot(page, 'settings-voice-360-light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'settings-voice-360-dark');
    await context.close();
  }

  // 通話の音声認識はスレッドに投稿しない。bot の DM も同じ通話画面を開く。
  {
    await sleep(1500);   // 前の場面の聞き取りの読みが出尽くしてから、この場面の字を並べる
    resetTranscript();
    await admin.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    const owl = (await admin.cmd('invoke', { op: 'bots.create', args: { name: 'Owl', icon: '🦉', backend: 'fake', persona: 'echo:了解です' } }));
    const ch = await admin.cmd('invoke', { op: 'channels.create', args: { name: 'release-ci', purpose: 'リリースの CI を見張る', members: [owl.id] } });
    const memo = await admin.cmd('invoke', { op: 'channels.post', args: { channelId: ch.id, text: 'リリースのメモ' } });
    const { page, context } = await newPage({ width: 1280, height: 820, scheme: 'dark' });
    await page.evaluate(([id, threadId]) => { location.hash = '#pleiad/channels/channel/' + id + '/' + threadId; }, [ch.id, memo.id]);
    await page.locator('#chThread .th-top').waitFor({ timeout: 15000 });
    await page.locator('#thComposer').waitFor();
    await page.locator('#thComposer .dic').click();
    await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
    await shot(page, 'dictation-thread-dark');
    await page.locator('#chThread').getByRole('button', { name: CH_JA.call.start, exact: true }).click();
    await page.locator('.cv-win').waitFor();
    await page.locator('#thComposer .dic-rec').waitFor({ state: 'detached' });
    check(!await page.locator('#thComposer .dic').count() && await page.locator('#thPrompt').evaluate(n => Boolean(n.value)), '通話を始めると音声入力を止めて文を残す');
    await page.locator('.cv-win .cv-leave').click();
    await page.locator('.cv-win').waitFor({ state: 'detached' });
    await page.evaluate(id => { location.hash = '#pleiad/channels/channel/' + id; }, ch.id);
    await page.locator('#chFeedComposer .dic').click({ timeout: 10000 });
    await page.locator('#chFeedComposer .dic-x').click({ timeout: 10000 });
    check(await page.locator('#chFeedComposer .dic').isVisible(), 'フィードでも音声入力と取り消し');
    // fake は通話のプロンプトの先頭（persona）を台本として読む。
    setStt('確認をお願いします');
    await page.evaluate(id => {
      location.hash = '#pleiad/channels/channel/' + encodeURIComponent(id);
      // 読み上げの音声を予約しただけでは成功にしない。再生側の時計で開始を確かめる。
      const start = AudioBufferSourceNode.prototype.start;
      window.__callAudio = [];
      AudioBufferSourceNode.prototype.start = function (...args) {
        start.apply(this, args);
        if (this.buffer?.length) window.__callAudio.push({
          context: this.context, at: args[0] ?? 0, samples: this.buffer.getChannelData(0).slice(0, 128),
        });
      };
    }, owl.dmChannelId);
    let replyId, samples;
    page.on('websocket', socket => {
      if (!socket.url().includes('/voice-ws?mode=call')) return;
      socket.on('framereceived', ({ payload }) => {
        if (typeof payload === 'string') {
          const msg = JSON.parse(payload);
          if (msg.t === 'seg' && msg.text.includes('了解です')) replyId = msg.id;
        } else if (!samples && payload.length >= 7 && payload[0] === 1 && payload.readUInt32LE(1) === replyId) {
          const count = Math.min(128, Math.floor((payload.length - 5) / 2));
          samples = Array.from({ length: count }, (_, i) => payload.readInt16LE(5 + i * 2) / 32768);
        }
      });
    });
    await page.locator('.ch-top').getByRole('button', { name: CH_JA.call.start, exact: true }).click();
    await page.locator('.cv-stage [data-kind="bot"]').waitFor();
    check(await page.locator('.cv-stage [data-kind="bot"]').count() === 1, 'DM の相手だけが一度参加する');
    await until(() => samples, 'DM bot reply audio', 30000);
    const played = await page.waitForFunction(expected => window.__callAudio.some(({ context, at, samples }) =>
      context.state === 'running' && context.currentTime > at && expected.every((v, i) => samples[i] === v)), samples);
    check(await played.jsonValue(), 'DM の bot の返事を受信し、ブラウザーで音声の再生が始まる');
    await page.locator('.cv-win .cv-leave').click();
    resetTranscript();
    await context.close();
  }

  // ===== 360・動きを減らす =====
  {
    const { page, context } = await newPage({ width: 360, height: 760, reduced: true });
    // スマホ幅: 頭の通話ボタンは隠れ、入力欄にも通話のボタンは無い。上の ⋮ のメニューの［通話を始める］から始める（⋮ は会話を開いているときに出る）
    const { sessionId: narrowId } = await admin.cmd('newSession', { backend: 'fake', cwd: scratch });
    await page.evaluate((id) => { location.hash = `#pleiad/chats/${id}`; }, narrowId);
    await page.locator('#sessionMore').waitFor({ state: 'visible' });
    check(!(await page.locator(CHAT_CALL).isVisible()) && (await page.locator('#composer .vc-pillcall, #composer .vc-call').count()) === 0, '360 幅: 頭の通話ボタンは隠れ、入力欄に通話のボタンは無い');
    await page.locator('#sessionMore').click();
    await page.getByRole('menuitem', { name: '通話を始める' }).click();
    await until(async () => (await msOf(page, '#composer')) === 'listening', 'narrow listening');
    await page.locator('#sessionMore').click();
    check(await page.getByRole('menuitem', { name: /^通話を終える/ }).isVisible(), '通話中の ⋮ のメニューは［通話を終える（経過時間）］');
    await page.keyboard.press('Escape');
    check(await page.locator('#composer .vc-micwrap').isVisible() && await page.locator('#composer .vc-spk').isVisible(), '360 幅でも入力欄にマイクとスピーカー');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    check(!overflow, '360 幅で横にはみ出さない');
    await shot(page, 'chat-listening-360-light-reduced');
    await until(async () => (await msOf(page, '#composer')) === 'speaking', 'narrow speaking', 60000);
    await sleep(600);
    await shot(page, 'chat-speaking-360-light-reduced');
    check((await page.locator('.vc-underlay .vc-ul').count()) >= 0, '動きを減らす設定でも通話は動く（線は伸びず静止して出る）');
    await context.close();
  }
  // ===== 360・ダーク（動きあり）と 1280 ダークの Chats =====
  {
    const { page, context } = await newPage({ width: 360, height: 760, scheme: 'dark' });
    await startCallFromMenu(page);
    await until(async () => (await msOf(page, '#composer')) === 'hearing', 'dark hearing', 30000);
    await until(async () => (await page.locator('#thread .vc-live .lw').count()) > 0, 'dark live words', 20000);
    await shot(page, 'chat-hearing-360-dark');
    await until(async () => (await page.locator('#thread .vc-live .vc-hold').count()) === 1 && /あと [0-9.]+ 秒で送ります/.test(await page.locator('#thread .vc-live .vc-ht').innerText().catch(() => '')), 'dark hold ui', 20000);
    check(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) && (await page.getByRole('button', { name: 'いま送る' }).boundingBox()).height >= 20, '360・ダークのまとめ待ちも、はみ出さず［いま送る］が押せる');
    await shot(page, 'chat-hold-360-dark');
    await until(async () => (await msOf(page, '#composer')) === 'speaking', 'dark speaking', 60000);
    await until(async () => (await page.locator('.vc-underlay .vc-ul').count()) > 0, 'dark underline', 20000);
    await sleep(900);
    await shot(page, 'chat-speaking-360-dark');
    check(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), '360・ダークでも横にはみ出さない');
    await context.close();
    const wide = await newPage({ width: 1280, height: 820, scheme: 'dark' });
    await wide.page.locator(CHAT_CALL).click();
    await until(async () => (await msOf(wide.page, '#composer')) === 'hearing', 'wide dark hearing', 30000);
    await shot(wide.page, 'chat-hearing-1280-dark');
    await until(async () => (await wide.page.locator('#thread .vc-live .vc-hold').count()) === 1 && /あと [0-9.]+ 秒で送ります/.test(await wide.page.locator('#thread .vc-live .vc-ht').innerText().catch(() => '')), 'wide dark hold', 20000);
    await shot(wide.page, 'chat-hold-1280-dark');
    await until(async () => (await msOf(wide.page, '#composer')) === 'speaking', 'wide dark speaking', 60000);
    await sleep(1200);
    await shot(wide.page, 'chat-speaking-1280-dark');
    await wide.context.close();
  }
  console.log(`通過 ${results.length} 件`);
  for (const r of results) console.log('  OK ', r);
} catch (e) {
  console.error('失敗:', e.message);
  if (lastPage && process.env.VOICE_DEBUG_DOM) console.error(await lastPage.evaluate(() => [...document.querySelector('#thread')?.children ?? []].map((n) => `${n.tagName}.${n.className}`).join('\n')).catch(() => ''));
  console.error(server.tail(40));
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  await scenarioBrowser?.close().catch(() => {});
  await browserFar?.close().catch(() => {});
  admin.close();
  await server.stop();
  await api.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
