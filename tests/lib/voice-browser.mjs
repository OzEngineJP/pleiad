// 通話モード（tests/browser/voice-call.mjs）と入力欄の音声入力（tests/browser/voice-dictation.mjs）の打鍵が共通で使う準備。
// 本物のサーバー（fake バックエンド・一時のデータ置き場・別ポート）と読み上げの代役（tests/lib/fake-openrouter.mjs）を立て、聞き取りは
// モデルを使わない偽の子（tests/lib/fake-stt-runner.mjs。返す字は PLEIAD_STT_REPLY_FILE のファイルで場面ごとに替える）に任せ、Chromium の
// --use-fake-device-for-media-stream・--use-file-for-fake-audio-capture（声のような音の WAV）・--use-fake-ui-for-media-stream で動かす。実データには触れず、本物の OpenRouter へは送らない。
// playwright-core は playwright-cli 同梱のものを使う（環境変数 PW_CORE・PW_CHROMIUM で替えられる）。
//   VOICE_SHOTS=<ディレクトリ> を渡すと、場面ごとに撮る（temporary/screenshots/voice-call-<場面>.png）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, ROOT } from './server.mjs';
import { open } from './ws-client.mjs';
import { setupCallReply, startFakeOpenRouter } from './fake-openrouter.mjs';

const require = createRequire(import.meta.url);
const PW = process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core';
const { chromium } = require(PW);
export const SHOTS = process.env.VOICE_SHOTS || '';
export const CHAT_CALL = 'body > main > header.top .vc-call';
export const UI_JA = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/locales/ja/ui.json'), 'utf8'));
const results = [];
export const check = (ok, label, detail) => { if (!ok) throw new Error(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`); results.push(label); };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const QUESTION = '署名の鍵はどこで更新するの？';
export const REPLY = '署名の鍵は、リポジトリの Secrets にある SIGNING_KEY です。新しい鍵に差し替えて、release ジョブをもう一度実行してください。\n\n```\ngh secret set SIGNING_KEY < key.pem\n```\n';

function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return path.join(base, dirs[0], 'chrome-headless-shell-win64/chrome-headless-shell.exe');
}

/** 声のような音: 4Hz で揺れる倍音。雑音抑制に消されないよう揺らす。既定は 無音 0.3 秒 → 声 1.4 秒 → 息継ぎ 0.25 秒 → 声 1.4 秒 → 無音。bursts で声の区間（秒）を替えられる */
export function writeSpeechWav(file, bursts = [[0.3, 1.7], [1.95, 3.35]], secs = 24) {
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

// 700px 以下は頭の通話ボタンが隠れ、入力欄にも無い（2026-12-09）。上の ⋮ のメニューの［通話を始める］から始める（一覧に載る前の新しい会話でも ⋮ は出る）
export async function startCallFromMenu(page) {
  await page.locator('#sessionMore').click();
  await page.getByRole('menuitem', { name: '通話を始める' }).click();
}
export async function until(fn, label, ms = 30000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(60); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)}`);
}

/**
 * サーバー・偽の OpenRouter・偽の聞き取り・偽のマイクのブラウザーを立てる。場面は run() に渡し、終わったら結果を出して全部片づける。
 * speechStatus・chat は偽の OpenRouter へそのまま渡す（場面ごとに返りを替えるときに使う）。
 */
export async function startVoiceBrowser({ speechStatus, chat } = {}) {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-host-voice-ui-')));
  const wav = path.join(scratch, 'speech.wav');
  writeSpeechWav(wav);
  // 3 つの発言（間が 2.6 秒ずつ空いて、まとめ待ちの 1.2 秒を越える。1 つずつ別の通になる）。作業中に重なる送信の確認用
  const wavThree = path.join(scratch, 'speech-three.wav');
  const threeUtterances = [[180, QUESTION], [260, 'それと lint も'], [340, 'ブランチは main から切って']];
  // 録音の開始直後に Chromium が音声処理を用意する時間を空ける。
  writeSpeechWav(wavThree, threeUtterances.map(([frequency], index) => [1.6 + index * 4, 3 + index * 4, frequency]), 20);
  const replyFile = path.join(scratch, 'reply.json');
  fs.writeFileSync(replyFile, JSON.stringify({ when: QUESTION, steps: [{ text: REPLY }] }));

  // 聞き取り: 偽の子は、読むたびにこのファイルの中身を返す（同じ発話への読み直しには全文が返る）。場面ごとに替える。
  //   中身が文字ならその文字 / { fail: true } なら読みが失敗 / { byFreq: [[Hz, 文字], ...] } なら、音の一番強い高さの文字（偽のマイクの声の高さで発話を見分ける）
  const sttFile = path.join(scratch, 'stt-reply.txt');
  const setStt = (said) => fs.writeFileSync(sttFile, typeof said === 'string' ? said : JSON.stringify(said));
  const resetTranscript = () => setStt(QUESTION);
  resetTranscript();
  const api = await startFakeOpenRouter({ speechStatus, ttsMsPerChar: 110, ttsFirstByteDelayMs: 150, chat });
  const server = await startServer({
    env: { PLEIAD_BACKENDS: 'fake', PLEIAD_VOICE_API: api.url, PLEIAD_OPENROUTER_API: api.url, PLEIAD_STT_REPLY_FILE: sttFile, PLEIAD_STT_CALL_LOG: path.join(scratch, 'stt-calls.log'), PLEIAD_FAKE_VOICE_REPLY: replyFile, PLEIAD_LOCALE: 'ja', PLEIAD_FAKE_STEER_CONFIRM_MS: '1500' },
    dataDir: path.join(scratch, 'data'), timeoutMs: 60_000,
  });
  const URL_ = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  const admin = await open({ port: server.port, token: server.token });
  const launched = [];
  const launch = async (file) => {
    const started = await chromium.launch({
      executablePath: chromiumPath(),
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${file}%noloop`, '--autoplay-policy=no-user-gesture-required'],
    });
    launched.push(started);
    return started;
  };
  const browser = await launch(wav);

  /** 足された語の溶け込み（180ms）が終わってから撮る */
  const settled = (page) => page.waitForFunction(() => [...document.querySelectorAll('.vc-words .lw')].every((w) => w.getAnimations().length === 0), null, { timeout: 3000 }).catch(() => {});
  const shot = async (page, name) => {
    if (/hearing/.test(name)) await settled(page); if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `voice-call-${name}.png`) }); } };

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
    voice.lastPage = page;
    page.on('pageerror', (e) => { throw e; });
    if (process.env.VOICE_DEBUG_DOM) page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.error('console:', m.text()); });
    await page.addInitScript(() => {
      try { localStorage.setItem('pleiad-voice-debug', '1'); } catch {}
      const probe = window.__voiceCaptureProbe = { gum: [], audio: [], sockets: [] };
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (constraints) => {
        const row = { startAt: performance.now() };
        probe.gum.push(row);
        const audio = constraints?.audio;
        const unprocessed = audio && typeof audio === 'object'
          ? { ...constraints, audio: { ...audio, echoCancellation: false, noiseSuppression: false, autoGainControl: false } }
          : constraints;
        return getUserMedia(unprocessed).then((stream) => {
          row.resolvedAt = performance.now();
          const track = stream.getAudioTracks()[0];
          if (track) row.track = { muted: track.muted, readyState: track.readyState, settings: track.getSettings() };
          return stream;
        }, (error) => {
          row.errorAt = performance.now();
          row.error = String(error && `${error.name}: ${error.message}` || error);
          throw error;
        });
      };
      const NativeAudioContext = window.AudioContext;
      if (NativeAudioContext) {
        window.AudioContext = function AudioContext() {
          const context = new NativeAudioContext();
          const row = { createdAt: performance.now(), state: context.state, sampleRate: context.sampleRate };
          probe.audio.push(row);
          const resume = context.resume.bind(context);
          context.resume = () => {
            row.resumeStartAt = performance.now();
            return resume().then((value) => { row.resumedAt = performance.now(); row.resumedState = context.state; return value; }, (error) => { row.resumeError = String(error); throw error; });
          };
          if (context.audioWorklet) {
            const addModule = context.audioWorklet.addModule.bind(context.audioWorklet);
            context.audioWorklet.addModule = (...args) => {
              row.moduleStartAt = performance.now();
              return addModule(...args).then((value) => { row.moduleAt = performance.now(); return value; }, (error) => { row.moduleError = String(error); throw error; });
            };
          }
          return context;
        };
        window.AudioContext.prototype = NativeAudioContext.prototype;
      }
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        try {
          if (typeof data === 'string' && data.startsWith('{"t":"hello"') && data.includes('"polish"')) {
            const row = { helloAt: performance.now(), frames: 0, bytes: 0, voiced: 0, firstFrameAt: null, firstVoiceAt: null, lastVoiceAt: null, maxRms: 0 };
            probe.sockets.push(row);
            this.__voiceCaptureProbe = row;
          } else if (this.__voiceCaptureProbe && typeof data !== 'string') {
            const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            let sum = 0;
            for (let at = 0; at + 1 < bytes.byteLength; at += 2) {
              const v = view.getInt16(at, true) / 32768;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / Math.max(1, Math.floor(bytes.byteLength / 2)));
            const row = this.__voiceCaptureProbe, at = performance.now();
            row.frames++;
            row.bytes += bytes.byteLength;
            row.maxRms = Math.max(row.maxRms, rms);
            if (row.firstFrameAt === null) row.firstFrameAt = at - row.helloAt;
            if (rms >= 0.012) {
              row.voiced++;
              if (row.firstVoiceAt === null) row.firstVoiceAt = at - row.helloAt;
              row.lastVoiceAt = at - row.helloAt;
            }
          }
        } catch {}
        return send.call(this, data);
      };
    });
    await page.goto(URL_);
    await page.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 5000 }).catch(() => {});
    await page.waitForFunction(() => document.getElementById('send') && document.querySelector('.vc-call'));
    return { page, context };
  }

  async function run(scenarios) {
    try {
      // ---- 準備: fake のログイン・設定
      await admin.cmd('authLogin', { backend: 'fake' }).catch(() => {});
      await admin.cmd('completeSetup', { backend: 'fake' });
      await setupCallReply(admin);
      await scenarios();
      console.log(`通過 ${results.length} 件`);
      for (const r of results) console.log('  OK ', r);
    } catch (e) {
      console.error('失敗:', e.message);
      if (voice.lastPage && process.env.VOICE_DEBUG_DOM) console.error(await voice.lastPage.evaluate(() => [...document.querySelector('#thread')?.children ?? []].map((n) => `${n.tagName}.${n.className}`).join('\n')).catch(() => ''));
      if (voice.lastPage) console.error('capture probe:', JSON.stringify(await voice.lastPage.evaluate(() => window.__voiceCaptureProbe ?? null).catch(() => null)));
      const sttLog = path.join(scratch, 'stt-calls.log');
      if (fs.existsSync(sttLog)) {
        const lines = fs.readFileSync(sttLog, 'utf8').trim().split('\n').filter(Boolean);
        const counts = {};
        for (const line of lines) counts[line] = (counts[line] ?? 0) + 1;
        console.error('stt calls:', JSON.stringify({ counts, last: lines.slice(-20) }));
      }
      console.error(server.tail(40));
      process.exitCode = 1;
    } finally {
      for (const started of launched) await started.close().catch(() => {});
      admin.close();
      await server.stop();
      await api.close();
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  const voice = {
    scratch, wav, wavThree, threeUtterances, replyFile, setStt, resetTranscript, api, URL_, admin, launch, browser, shot, newPage, run,
    lastPage: null,   // 失敗したときに画面の中身を出すページ
  };
  return voice;
}
