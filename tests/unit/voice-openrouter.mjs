// OpenRouter の呼び出し（core/voice/openrouter.mjs・tts.mjs・speaker.mjs）を、偽の HTTP で確かめる。本物へは送らない。聞き取りは PC の中のモデルなので、ここには無い。
import { createTtsClient } from '../../core/voice/tts.mjs';
import { createSpeaker } from '../../core/voice/speaker.mjs';
import { postOpenRouter, redactKey, VoiceHttpError, voiceBaseUrl } from '../../core/voice/openrouter.mjs';
import { startFakeOpenRouter } from '../lib/fake-openrouter.mjs';

export const name = 'voice-openrouter';
export const title = '通話の OpenRouter（読み上げ）: やり直しの規則・TTS の検査（mp3・違うレートは 1 バイトも流さない）・中断・順番・失敗の扱い・キーを出さない';

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const res = (status, body = '{}', headers = {}) => new Response(body, { status, headers });

async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(10); } return fn(); }

export default async function (t) {
  // ---- POST の規則（偽の fetch）
  {
    const calls = [];
    const make = (...answers) => (url, init) => { calls.push({ url, init }); const a = answers.shift(); return typeof a === 'function' ? a(init) : Promise.resolve(a); };
    const config = (fetch) => ({ baseUrl: 'https://example.test/api/v1/', apiKey: KEY, fetch });
    const opts = { headersTimeoutMs: 200 };

    let got = await postOpenRouter(config(make(res(200))), '/audio/speech', { a: 1 }, opts);
    t.ok('POST: 成功の応答を返す。キーはヘッダにだけ載り、本文に載らない', got.response.ok && got.retried === false && calls[0].url === 'https://example.test/api/v1/audio/speech'
      && calls[0].init.headers.Authorization === `Bearer ${KEY}` && !String(calls[0].init.body).includes(KEY));

    calls.length = 0;
    got = await postOpenRouter(config(make(res(429, '{}', { 'retry-after': '0' }), res(200))), '/x', {}, opts);
    t.ok('POST: 429 は 1 回だけやり直す', got.response.ok && got.retried && calls.length === 2);

    calls.length = 0;
    const err500 = await postOpenRouter(config(make(res(500), res(502))), '/x', {}, opts).catch((e) => e);
    t.ok('POST: 5xx は 1 回やり直し、それでも駄目なら transient', err500.kind === 'transient' && calls.length === 2);

    calls.length = 0;
    const err400 = await postOpenRouter(config(make(res(400, `{"error":"bad key ${KEY}"}`))), '/x', {}, opts).catch((e) => e);
    t.ok('POST: 400 系はやり直さない（permanent）。エラーの文にキーが入っていても伏せる', err400.kind === 'permanent' && err400.status === 400 && calls.length === 1 && !err400.message.includes(KEY) && err400.message.includes('[redacted]'), err400.message);

    calls.length = 0;
    const slow = await postOpenRouter(config(make((init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))))), '/x', {}, { headersTimeoutMs: 40 }).catch((e) => e);
    t.ok('POST: ヘッダが期限までに来なければ timeout（やり直さない）', slow.kind === 'timeout' && calls.length === 1);

    const abort = new AbortController();
    const pending = postOpenRouter(config(make((init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))))), '/x', {}, { headersTimeoutMs: 5000, signal: abort.signal }).catch((e) => e);
    abort.abort();
    t.ok('POST: こちらから中断したら transient（やり直さない）', (await pending).kind === 'transient');

    calls.length = 0;
    const down = await postOpenRouter(config(make(() => Promise.reject(new Error('ECONNREFUSED')), () => Promise.reject(new Error('ECONNREFUSED')))), '/x', {}, opts).catch((e) => e);
    t.ok('POST: つながらないときも 1 回だけやり直し、transient で終える（キーも詳細も文に出ない）', down.kind === 'transient' && calls.length === 2 && !down.message.includes(KEY));

    t.ok('伏せ字: キー・Bearer・sk-or- の形を伏せる', redactKey(`x ${KEY} Bearer abcdefghij12 sk-or-v1-abcdef123`, KEY) === 'x [redacted] Bearer [redacted] sk-or-[redacted]');
    t.ok('送り先: 環境変数で替えられる（末尾の / は落とす）。既定は OpenRouter', voiceBaseUrl({}) === 'https://openrouter.ai/api/v1' && voiceBaseUrl({ PLEIAD_VOICE_API: 'http://127.0.0.1:1/' }) === 'http://127.0.0.1:1');
  }

  // ---- TTS
  {
    const api = await startFakeOpenRouter({ ttsMsPerChar: 60 });
    const tts = (overrides = {}) => createTtsClient({ config: { baseUrl: api.url, apiKey: KEY }, model: 'qwen/qwen3-tts-1.7b', voice: 'ono_anna', ...overrides });
    try {
      const chunks = [];
      const r = await tts().synthesize('こんにちは、元気ですか。', { onChunk: (c) => chunks.push(c) });
      const total = chunks.reduce((n, c) => n + c.length, 0);
      t.ok('TTS: PCM を逐次で受け、チャンクは常に偶数バイト（奇数の境で割れても持ち越す）。PCM・声・モデルを指定して頼む', chunks.length > 1 && chunks.every((c) => c.length % 2 === 0) && total === r.bytes
        && api.records.tts[0].format === 'pcm' && api.records.tts[0].voice === 'ono_anna' && api.records.tts[0].model === 'qwen/qwen3-tts-1.7b' && api.records.tts[0].auth === `Bearer ${KEY}`);
      t.ok('TTS: 最初のバイトまでの時間と音の長さを返す（遅延の計測）', Number.isFinite(r.firstChunkMs) && r.audioMs > 500 && r.chars === 12, JSON.stringify(r));
    } finally { await api.close(); }

    const mp3 = await startFakeOpenRouter({ speechContentType: 'audio/mpeg' });
    try {
      const chunks = [];
      const e = await createTtsClient({ config: { baseUrl: mp3.url, apiKey: KEY }, model: 'm/x', voice: 'v' }).synthesize('テスト', { onChunk: (c) => chunks.push(c) }).catch((x) => x);
      t.ok('TTS: PCM でない形式（mp3）は 1 バイトも流さずに失敗させる', e instanceof VoiceHttpError && e.kind === 'permanent' && chunks.length === 0);
    } finally { await mp3.close(); }
    const rate = await startFakeOpenRouter({ speechContentType: 'audio/pcm;rate=16000' });
    try {
      const chunks = [];
      const e = await createTtsClient({ config: { baseUrl: rate.url, apiKey: KEY }, model: 'm/x', voice: 'v' }).synthesize('テスト', { onChunk: (c) => chunks.push(c) }).catch((x) => x);
      t.ok('TTS: 違うレートは 1 バイトも流さずに失敗させる（声の高さと速さが変わるため）', e.kind === 'permanent' && /rate/.test(e.message) && chunks.length === 0);
    } finally { await rate.close(); }
    const down = await startFakeOpenRouter({ speechStatus: 429 });
    try {
      const e = await createTtsClient({ config: { baseUrl: down.url, apiKey: KEY }, model: 'm/x', voice: 'v' }).synthesize('テスト', { onChunk() {} }).catch((x) => x);
      t.ok('TTS: 上流の失敗は kind 付きで投げる（1 バイトも流す前は、画面の文字だけで見せる）', e.kind === 'transient' && !e.partial && !e.message.includes(KEY));
    } finally { await down.close(); }

    // 中断
    const slow = await startFakeOpenRouter({ ttsMsPerChar: 400, ttsChunkMs: 80 });
    try {
      const abort = new AbortController();
      let got = 0;
      const run = tts2(slow, KEY).synthesize('とても長い文章を読み上げます。', { signal: abort.signal, onChunk: () => { got++; if (got === 2) abort.abort(); } }).catch((x) => x);
      const e = await run;
      t.ok('TTS: 中断すると流れが止まり、途中で切れた印（partial）つきで投げる', e instanceof VoiceHttpError && e.partial === true && got >= 2 && got < 20, `${got} ${e?.message}`);
    } finally { await slow.close(); }
  }

  // ---- Speaker（順番待ち・並行・中断・失敗）
  {
    const sent = [];
    const make = (synth) => createSpeaker({
      tts: { synthesize: synth },
      send: { seg: (id, text, meta) => sent.push(['seg', id, text, meta]), chunk: (id, b) => sent.push(['chunk', id, b.length]), end: (id, info) => sent.push(['end', id, info]), fail: (id, why) => sent.push(['fail', id, why]) },
      concurrency: 2,
    });
    let inflight = 0, peak = 0;
    const synth = async (text, { onChunk, signal }) => {
      inflight++; peak = Math.max(peak, inflight);
      try {
        await sleep(text.length * 5);
        if (signal.aborted) throw new VoiceHttpError('aborted', 'transient');
        onChunk(new Uint8Array(480));
        return { audioMs: 10, bytes: 480, chars: text.length, firstChunkMs: 1, tookMs: 5 };
      } finally { inflight--; }
    };
    const speaker = make(synth);
    const ids = ['一つ目です。', '二つ目です。', '三つ目です。'].map((s, i) => speaker.speak(s, { first: i === 0 }));
    t.ok('読み上げ: 文は先に（音より前に）seg で知らせる。id は順番', JSON.stringify(sent.map((x) => x[0]).slice(0, 3)) === '["seg","seg","seg"]' && ids.join() === '1,2,3' && sent[0][3].first === true);
    await waitFor(() => sent.filter((x) => x[0] === 'end').length === 3);
    t.ok('読み上げ: 合成は文ごとに並行（同時に 2 本まで）して、全部の文が end で閉じる', peak === 2 && sent.filter((x) => x[0] === 'end').length === 3, `peak=${peak}`);
    sent.length = 0;
    const s2 = make(synth);
    s2.speak('止める文です。'); s2.speak('これも止まります。');
    s2.cancel();
    await sleep(200);
    t.ok('読み上げ: cancel で進行中・順番待ちの合成を止め、音も end も流れない', sent.filter((x) => x[0] === 'chunk' || x[0] === 'end').length === 0);
    sent.length = 0;
    const s3 = make(async () => { throw new VoiceHttpError('upstream', 'transient', { status: 500 }); });
    s3.speak('失敗する文です。');
    await waitFor(() => sent.some((x) => x[0] === 'fail'));
    t.ok('読み上げ: 1 バイトも流す前の失敗は fail（画面の文字だけで見せる）', sent.some((x) => x[0] === 'fail' && x[1] === 1 && x[2] === 'transient'));
    s3.close();
    t.ok('読み上げ: 閉じたあとは何も頼まない', s3.speak('もう読めない') === null);
  }
}

function tts2(api, key) { return createTtsClient({ config: { baseUrl: api.url, apiKey: key }, model: 'qwen/qwen3-tts-1.7b', voice: 'ono_anna' }); }
