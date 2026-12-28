// 通話モード（core/voice/）の確認用の偽の OpenRouter。本物へは送らない（PLEIAD_VOICE_API にこの URL を渡す）。
//   POST /audio/transcriptions  WAV（JSON の input_audio）を受け、台本の文字を返す。受けた長さ・モデル・キーを records に残す
//   POST /local-tts  試験用の合成器に 44.1 kHz の正弦波を返す
//   GET  /key                   キーの確認（既定は 200。keyStatus で 401 などにできる）
//   POST /alpha/decisions       wait_until の決定モデル（core/computer-use/decider.mjs。PLEIAD_OPENROUTER_API にこの URL を渡す）。
//                               decisions(rec, index) が はい の確率（数）か { status } か { body }（そのまま返す JSON）か { delayMs, p } を返す。既定は 0.9
//                               受けたモデル・キー・問い・画像の種類と大きさを records.decisions に残す
// 台本: transcripts は (request, index, wav) => text | { status, retryAfter } を返す関数か、順に返す文字の配列（尽きたら最後を繰り返す）。
import http from 'node:http';
import { listenLocal } from './listen-local.mjs';

const wavInfo = (bytes) => {
  const rate = bytes.length >= 28 ? bytes.readUInt32LE(24) : 16000;
  return { bytes: bytes.length, durationMs: Math.round(((bytes.length - 44) / 2 / rate) * 1000) };
};

export async function startFakeOpenRouter({ transcripts = ['こんにちは'], sttDelay = null, ttsMsPerChar = 90, ttsFirstByteDelayMs = 0, keyStatus = 200, speechStatus = 200, decisions = () => 0.9, chat = () => '' } = {}) {
  const records = { stt: [], tts: [], key: 0, decisions: [], chat: [] };
  const script = typeof transcripts === 'function' ? transcripts : (_req, i) => transcripts[Math.min(i, transcripts.length - 1)];
  let sttCount = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const url = new URL(req.url, 'http://x');
      const auth = req.headers.authorization ?? '';
      let body = null;
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null; } catch { /* 空 */ }
      if (url.pathname === '/v1/chat/completions' && !body.stream) {
        // まとめて受け取る呼び出し（音声入力の文字を整える）。chat(body) が返す文を返し、受けた本文を records.chat に残す
        records.chat.push({ auth, body });
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ choices: [{ message: { content: await chat(body) }, finish_reason: 'stop' }] }));
      }
      if (url.pathname === '/v1/chat/completions') {
        const content = body.messages[0].content.startsWith('Write a brief call recap') ? '通話のまとめです。' : '了解です。';
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        return res.end(callStream(content));
      }
      if (url.pathname === '/alpha/decisions' && req.method === 'POST') {
        const image = body?.state?.find?.(s => s?.type === 'image_url')?.image_url?.url ?? '';
        const m = /^data:([^;]+);base64,(.*)$/.exec(image);
        const rec = { model: body?.model, auth, until: body?.questions?.done?.instructions, type: body?.questions?.done?.type, criteria: body?.questions?.done?.criteria,
          text: body?.state?.[0]?.text, imageType: m?.[1] ?? null, imageBytes: m ? Buffer.from(m[2], 'base64').length : 0, at: Date.now() };
        const index = records.decisions.length;
        records.decisions.push(rec);
        let out = decisions(rec, index);
        if (out && typeof out === 'object' && out.delayMs) { await new Promise((r) => setTimeout(r, out.delayMs)); out = out.p ?? out; }
        if (out && typeof out === 'object' && out.status) { res.writeHead(out.status, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"scripted failure"}}'); }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(out && typeof out === 'object' && out.body !== undefined ? out.body : { answers: { done: { type: 'noul', noul: out } } }));
      }
      if (url.pathname === '/key') { records.key++; res.writeHead(keyStatus, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: { label: 'fake' } })); }
      if (url.pathname === '/audio/transcriptions') {
        const wav = Buffer.from(body?.input_audio?.data ?? '', 'base64');
        const info = wavInfo(wav);
        const rec = { model: body?.model, language: body?.language, format: body?.input_audio?.format, auth, ...info, at: Date.now() };
        records.stt.push(rec);
        const index = sttCount++;
        const out = script(rec, index, wav);
        const wait = sttDelay ? sttDelay(rec, index) : 0;
        if (wait) await new Promise((r) => setTimeout(r, wait));
        if (out && typeof out === 'object') {
          res.writeHead(out.status ?? 500, { 'content-type': 'application/json', ...(out.retryAfter ? { 'retry-after': String(out.retryAfter) } : {}) });
          return res.end(JSON.stringify({ error: { message: 'scripted failure' } }));
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ text: out ?? '', usage: { seconds: info.durationMs / 1000, cost: 0.00003 } }));
      }
      if (url.pathname === '/local-tts') {
        const rec = { model: body?.model, voice: body?.voice, format: body?.response_format, input: body?.input, auth, at: Date.now() };
        records.tts.push(rec);
        const failStatus = typeof speechStatus === 'function' ? speechStatus() : speechStatus;
        if (failStatus !== 200) { res.writeHead(failStatus, { 'content-type': 'application/json' }); return res.end('{"error":"scripted"}'); }
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        if (ttsFirstByteDelayMs) await new Promise((r) => setTimeout(r, ttsFirstByteDelayMs));
        const ms = Math.max(200, String(body?.input ?? '').length * ttsMsPerChar);
        const samples = new Float32Array(Math.floor(44100 * ms / 1000));
        for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(2 * Math.PI * 440 * i / 44100) * 0.2;
        return res.end(Buffer.from(samples.buffer));
      }
      res.writeHead(404).end();
    });
  });
  const port = await listenLocal(server);
  return { url: `http://127.0.0.1:${port}`, port, records, close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }) };
}

/** 声の代わりの音声フレーム（16kHz s16le）。voiced なら正弦波（RMS ≈ 0.14）、そうでなければ無音。ms は 85.3ms に近い 1365 サンプルの倍数 */
export function toneFrame(voiced, samples = 1365) {
  const out = Buffer.alloc(samples * 2);
  if (voiced) for (let i = 0; i < samples; i++) out.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / 16000) * 0.2 * 32767), i * 2);
  return out;
}

export async function setupCallReply(admin) {
  const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
  const key = await admin.cmd('setApiKey', { provider: 'openrouter', key: KEY });
  await admin.cmd('setApiKeyUse', { use: 'call:reply', id: key.id });
  return KEY;
}

function callStream(content) {
  return 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\ndata: [DONE]\n';
}

export function fakeCallRoute(reply) {
  return {
    endpoint: { kind: 'openrouter', authorization: async () => '', baseUrl: 'https://example.invalid' },
    fetchImpl: async (_, { body, signal }) => {
      const content = await reply(JSON.parse(body).messages[0].content, signal);
      return new Response(callStream(content));
    },
  };
}
