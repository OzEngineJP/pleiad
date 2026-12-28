// 音声入力と添付（実ブラウザー）: 貼る・送り終わる・話す・送る。話した文は添付の行とつながらず、添付は残って送った発言に付く。
// 止め方と貼る順の組み合わせは tests/browser/md-editor-dictation.test.mjs（jsdom）。ここは、偽のマイク・貼り付け・読み出し・IME・送信を通る場面だけ。
// 実行: node tests/browser/voice-dictation-attachments.mjs（playwright-core は playwright-cli 同梱。PW_CORE・PW_CHROMIUM で替えられる）
// 本物のサーバー（fake バックエンド・一時のデータ置き場・別ポート）と OpenRouter の代役・偽の聞き取りを使う。実データと本物のマイクには触れない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { open as openSocket } from '../lib/ws-client.mjs';
import { setupCallReply, startFakeOpenRouter } from '../lib/fake-openrouter.mjs';

const require = createRequire(import.meta.url);
const PW = process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core';
const { chromium } = require(PW);
const results = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`); results.push(label); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, ms = 20000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(60); }
  throw new Error(`timeout: ${label}`);
}

function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return path.join(base, dirs[0], 'chrome-headless-shell-win64/chrome-headless-shell.exe');
}

/** 声のような音（4Hz で揺れる倍音）の区間 [開始秒, 終了秒, 高さ] を並べた WAV */
function writeSpeechWav(file, bursts, secs = 20) {
  const rate = 16000, n = rate * secs, data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const burst = bursts.find(([start, end]) => t >= start && t < end);
    if (!burst) continue;
    const phase = 2 * Math.PI * burst[2] * t;
    const v = 0.35 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t)) * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase)) / 1.8;
    data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, data]));
}

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-host-voice-att-')));
const wav = path.join(scratch, 'speech.wav');
// 2 つの発言（声の高さで見分ける）。1 つ目を聞いた後に添付が届く・貼る、2 つ目で録音が続いていることを見る
const said = [[180, '一つ目です'], [260, '二つ目です']];
writeSpeechWav(wav, said.map(([hz], i) => [1.2 + i * 3, 2.4 + i * 3, hz]));
const sttFile = path.join(scratch, 'stt-reply.txt');
fs.writeFileSync(sttFile, JSON.stringify({ byFreq: said }));
const api = await startFakeOpenRouter({ chat: (body) => body.messages[1].content.match(/<transcript>\n([\s\S]*)\n<\/transcript>$/)?.[1].replace(/です/g, 'です。') ?? '' });
const server = await startServer({
  env: { PLEIAD_BACKENDS: 'fake', PLEIAD_VOICE_API: api.url, PLEIAD_OPENROUTER_API: api.url, PLEIAD_STT_REPLY_FILE: sttFile, PLEIAD_LOCALE: 'ja' },
  dataDir: path.join(scratch, 'data'), timeoutMs: 60_000,
});
const URL_ = `http://127.0.0.1:${server.port}/?token=${server.token}`;
const admin = await openSocket({ port: server.port, token: server.token });
const browser = await chromium.launch({
  executablePath: chromiumPath(),
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`, '--autoplay-policy=no-user-gesture-required'],
});

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** 新しい会話（chat）か、チャンネルの新しいスレッド（thread）を開き、下書き「下書き。」の末尾にキャレットを置く */
async function openField(where, channelId) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, permissions: ['microphone'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto(URL_);
  await page.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => document.getElementById('send') && document.querySelector('.vc-call'));
  const thread = where === 'thread';
  if (thread) {
    const memo = await admin.cmd('invoke', { op: 'channels.post', args: { channelId, text: '添付と音声入力の場所' } });
    await page.evaluate(([id, threadId]) => { location.hash = `#pleiad/channels/channel/${id}/${threadId}`; }, [channelId, memo.id]);
    await page.locator('#chThread .th-top').waitFor({ timeout: 15000 });
  } else await page.evaluate(() => document.getElementById('newSession').click());
  // ファイルの読み出しを止めて、添付を送っている途中のままにできる
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL;
    window.__reads = [];
    FileReader.prototype.readAsDataURL = function (blob) {
      if (window.__hold) window.__reads.push(() => read.call(this, blob));
      else read.call(this, blob);
    };
  });
  const field = page.locator(thread ? '#thPrompt' : '#prompt');
  const composer = thread ? '#thComposer' : '#composer';
  const mic = page.locator(`${composer} .dic`);
  const rec = page.locator(`${composer} .dic-rec[aria-pressed=true]`);
  const value = () => field.evaluate((n) => n.value);
  const chips = () => field.evaluate((n) => [...n.querySelectorAll('.md-att')].map((d) => d.dataset.state));
  const state = async () => JSON.stringify({ chips: await chips(), value: await value() });
  const wait = (fn, label) => until(fn, label).catch(async (e) => { throw new Error(`${e.message} ${await state()}`); });
  await field.click();
  await mic.waitFor({ timeout: 10000 });
  await field.fill('下書き。');
  await field.evaluate((n) => n.setSelectionRange(n.value.length, n.value.length));
  return {
    page, context, field, value, chips,
    hold: (on) => page.evaluate((h) => { window.__hold = h; }, on),
    release: () => page.evaluate(() => { window.__hold = false; for (const go of window.__reads.splice(0)) go(); }),
    paste: (name) => field.evaluate((n, [name, png]) => {
      const image = name.endsWith('.png');
      const data = new DataTransfer();
      data.items.add(new File([image ? Uint8Array.from(atob(png), (c) => c.charCodeAt(0)) : new Uint8Array(64)], name, { type: image ? 'image/png' : 'text/plain' }));
      n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [name, PNG]),
    arrived: (label) => wait(async () => (await chips()).join() === 'ok', label),
    heard: (text, label) => wait(async () => (await value()).includes(text), label),
    async start() { await mic.click(); await rec.waitFor({ timeout: 10000 }); },
    async stop() { await rec.click(); await mic.waitFor({ timeout: 10000 }); },
    stopped: () => mic.waitFor({ timeout: 10000 }),
    recording: async () => await rec.count() === 1,
    /** 送って、送った発言に添付の部品が出て、その名前に話した文がつながっていないのを見る */
    async send(name, label) {
      // #chThread は入力欄も含むので、送った後に増えた発言の行だけを見る（送れずに下書きが戻っても通らないように）
      const rows = page.locator(thread ? '#chThread .th-log .post[data-post-id]' : '#thread .m.user');
      const sent = rows.nth(await rows.count());
      await page.locator(thread ? '#thSend' : '#send').click();
      await sent.filter({ hasText: '一つ目です' }).waitFor({ timeout: 15000 });
      await until(() => sent.evaluate((n, name) => [...n.querySelectorAll('.msg-att-img, .msg-att-file')].some((e) => e.outerHTML.includes(name) && !e.outerHTML.includes('目です')), name), `${label} sent attachment`);
      check(true, `${label}: 送った発言に添付が付く`);
    },
  };
}

async function scenario(where, channelId, run) {
  const d = await openField(where, channelId);
  try { await run(d); } finally { await d.context.close(); }
}

const line = (name) => `\\[添付\\] [^\\n]*${name.replace('.', '\\.')}`;
const whole = (...parts) => new RegExp(`^${parts.join('\\n+')}$`);
const SPEECH = '一つ目です。?(?:二つ目です。?)?';

try {
  await admin.cmd('authLogin', { backend: 'fake' }).catch(() => {});
  await admin.cmd('completeSetup', { backend: 'fake' });
  await setupCallReply(admin);
  await admin.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
  const channel = await admin.cmd('invoke', { op: 'channels.create', args: { name: 'dictation-attach', purpose: '添付と音声入力', members: [] } });

  await scenario('chat', channel.id, async (d) => {
    await d.hold(true);
    await d.paste('memo.txt');
    await d.start();
    await d.heard('一つ目です', 'first heard');
    check((await d.chips()).join() === 'sending', '録音を始めても送っている途中の札は残る', await d.chips());
    await d.release();
    await d.arrived('upload done while recording');
    await d.heard('二つ目です', 'keeps recording after upload');
    check(await d.recording(), '録音中に送り終えても録音は切れない');
    await d.stop();
    check(whole('下書き。', line('memo.txt'), SPEECH).test(await d.value()), '話した文は添付の次の行に入る', await d.value());
    await d.send('memo.txt', 'チャット・送り終わる前に話す');
  });

  await scenario('thread', channel.id, async (d) => {
    await d.paste('shot.png');
    await d.arrived('upload done');
    await d.start();
    await d.heard('一つ目です', 'first heard');
    await d.stop();
    check(whole('下書き。', line('shot.png'), SPEECH).test(await d.value()) && (await d.chips()).join() === 'ok', 'スレッド: 画像の次の行に話した文が入る', await d.value());
    await d.send('shot.png', 'スレッド・送り終わってから話す');
  });

  await scenario('chat', channel.id, async (d) => {
    await d.start();
    await d.heard('一つ目です', 'first heard');
    await d.paste('photo.png');
    await d.arrived('upload done while recording');
    await d.heard('二つ目です', 'keeps recording after paste');
    check(await d.recording(), '録音中に貼って送り終えても録音は切れない');
    await d.page.keyboard.press('x');
    await d.stopped();
    check(whole(`下書き。${SPEECH}x`, line('photo.png')).test(await d.value()), '打って止めても、録音中に貼った画像は話した文の後ろに残る', await d.value());
    await d.send('photo.png', 'チャット・話してから貼る');
  });

  await scenario('chat', channel.id, async (d) => {
    await d.paste('ime.txt');
    await d.arrived('upload done');
    await d.start();
    await d.heard('一つ目です', 'first heard');
    const cdp = await d.context.newCDPSession(d.page);
    await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.insertText', { text: 'に' });
    await d.stopped();
    check(whole('下書き。', line('ime.txt'), `${SPEECH}に`).test(await d.value()) && (await d.chips()).join() === 'ok', '変換を始めて止めても、添付は残る', await d.value());
  });

  await scenario('chat', channel.id, async (d) => {
    await d.field.fill('');
    await d.paste('head.txt');
    await d.arrived('upload done');
    await d.page.keyboard.press('Control+Home');
    await d.start();
    await d.heard('一つ目です', 'first heard');
    await d.stop();
    check(whole(SPEECH, line('head.txt')).test(await d.value()) && (await d.chips()).join() === 'ok', '添付の前で話し始めた文は、添付の前の行に入る', await d.value());
  });

  console.log(`通過 ${results.length} 件`);
  for (const r of results) console.log('  OK ', r);
} catch (e) {
  console.error('失敗:', e.message);
  console.error(server.tail(40));
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  admin.close();
  await server.stop();
  await api.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
