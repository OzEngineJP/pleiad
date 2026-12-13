import { CLOUD_TTS_MODEL, createCloudTts } from '../../core/voice/cloud-tts.mjs';
import { createPlusModelConnection } from '../../core/plus/model-connection.mjs';
import { createSpeaker } from '../../core/voice/speaker.mjs';
import { reading, speechParts } from '../../core/voice/reading.mjs';
import { createTtsClient } from '../../core/voice/tts.mjs';
import { VoiceHttpError } from '../../core/voice/openrouter.mjs';
import { LOCAL_QWEN, TTS_VOICES } from '../../core/voice/settings.mjs';

export const name = 'voice-tts';
export const title = 'Supertonic 3 の話者・標本化レート・中断・失敗・記録';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(10); } return fn(); }

async function cloudSpeech(t) {
  const tenantId = '12345678-1234-4123-8123-123456789012';
  const runtime = { tenantId, cloudHostId: tenantId, generation: 2, token: 'x'.repeat(43) };
  const tickets = [], requests = [], log = [], chunks = [];
  const client = { async request(method, path, options) {
    tickets.push({ method, path, ...options });
    return { ticket: 'fixture-' + tickets.length, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  } };
  const plus = createPlusModelConnection({ apiBase: 'https://plus.invalid', cloud: true, runtime, client });
  const pcm = (body, type = 'audio/pcm; rate=24000') => new Response(body, { headers: { 'content-type': type } });
  const rejected = (status, code) => Response.json({ error: { code } }, { status });
  const run = (fetch, signal, limits) => {
    const generate = createCloudTts({ connection: () => plus, actor: { actorUid: 'member' }, fetch, ...limits });
    return createTtsClient({ model: CLOUD_TTS_MODEL, config: { generate }, log: (...args) => log.push(args) })
      .synthesize('非公開本文', { signal, onChunk: chunk => chunks.push(chunk) }).catch(e => e);
  };
  const audio = await run(async (url, options) => {
    requests.push({ url, ...options });
    if (requests.length === 1) return rejected(401, 'ticket_expired');
    return pcm(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(4801));
      controller.enqueue(Uint8Array.of(20, 0, 30));
      controller.close();
    } }));
  });
  t.ok('クラウドの券にはホスト・組織・利用者・用途を載せる', tickets.length === 2 && tickets.every(({ method, path, headers, body }) =>
    method === 'POST' && path === '/v1/cloud-runtime/model-tickets' && headers.authorization === 'Bearer ' + runtime.token &&
    body.tenantId === tenantId && body.actorUid === 'member' && body.generation === 2 && body.cloudHostId === runtime.cloudHostId &&
    body.purpose === 'voice' && body.model === 'qwen/qwen3-tts-1.7b'));
  t.ok('期限切れだけ一度券を取り直して同じ文を送る', requests.length === 2 && requests.every(({ url, method, headers, body }, i) =>
    url.href === 'https://plus.invalid/v2/proxy/voice/audio/speech' && method === 'POST' &&
    headers.authorization === 'Bearer fixture-' + (i + 1) && headers['x-pleiad-tenant'] === tenantId &&
    body === JSON.stringify({ model: 'qwen/qwen3-tts-1.7b', input: '非公開本文', voice: 'ono_anna', response_format: 'pcm' })));
  t.ok('奇数バイトを持ち越し、先頭の無音を80ミリ秒残す', audio.bytes === 3844 && Buffer.concat(chunks).at(-1) === 30 &&
    log.some(([, data]) => data.model === CLOUD_TTS_MODEL) && !/fixture-|非公開本文/.test(JSON.stringify(log)));
  for (const type of ['audio/wav', 'audio/pcm;rate=16000', 'audio/pcm; channels=2', 'application/json']) {
    const error = await run(() => pcm(Uint8Array.of(0, 20), type));
    t.ok('再生前に拒否 ' + type, error.kind === 'permanent' && !error.partial);
  }
  let attempts = 0;
  const expired = await run(() => { attempts++; return rejected(401, 'ticket_expired'); });
  t.ok('期限切れの再試行は一度', expired.status === 401 && attempts === 2);
  const rate = await run(() => rejected(429, 'rate_limited'));
  const credit = await run(() => rejected(429, 'credit_exhausted'));
  t.ok('混雑と残高不足を分ける', rate.rateLimited && !rate.code && credit.code === 'credit_exhausted');
  for (const mode of ['first', 'idle', 'interrupt']) {
    const controller = new AbortController();
    let cancelled = false;
    const error = await run(() => pcm(new ReadableStream({
      start(stream) {
        if (mode !== 'first') stream.enqueue(Uint8Array.of(0, 20));
        if (mode === 'interrupt') setImmediate(() => controller.abort());
      },
      cancel() { cancelled = true; },
    })), controller.signal, { firstMs: 100, idleMs: 100 });
    t.ok('停滞・割り込みで通信を中断 ' + mode, cancelled && error.kind === (mode === 'interrupt' ? 'transient' : 'timeout') &&
      Boolean(error.partial) === (mode !== 'first'));
  }
}

export default async function (t) {
  await cloudSpeech(t);
  for (const [source, expected] of [
    ['Plus ToDo Bluetooth', 'プラス トゥードゥー ブルートゥース'],
    ['CI PR PC GB DNS', 'シーアイ ピーアール ピーシー ギガバイト ディーエヌエス'],
    ['Garden WebSocket LONGWORD', 'Garden WebSocket LONGWORD'],
    ['2 つ、3つ、1 回、1 本', 'フタツ、ミッツ、イッカイ、イッポン'],
    ['3 本、6件、10回、11本、2人', 'サンボン、ロッケン、ジュッカイ、ジュウイッポン、フタリ'],
    ['2026年 4月 1日 9:01', 'ニセンニジュウロクネンシガツツイタチ クジイップン'],
    ['¥8,442、3.5%', 'ハッセンヨンヒャクヨンジュウニエン、サンテンゴパーセント'],
    ['v0.9.2、PR #123、port 8080', 'ゼロテンキュウテンニ、ピーアールバンゴウイチニサン、ポートハチゼロハチゼロ'],
  ]) t.ok('日本語で読む ' + source, reading(source) === expected);

  const samples = new Float32Array(44100).fill(0.25);
  {
    const head = 'Plus の準備ができたので、';
    const tail = 'これから設定画面を開いて、通話の音量を確認してから結果をお知らせします。';
    const text = head + tail;
    const parts = speechParts(text);
    t.ok('長文の読点と句点で区切り文字を残す', parts.length === 3 && parts[0] === head && parts.join('') === text
      && speechParts(text.replaceAll('、', '。')).length === 3);
    t.ok('40 字以下や前後が短い場合は切らない', speechParts(text.slice(0, 40)).length === 1
      && speechParts('まず、' + 'あ'.repeat(40) + '、以上。').length === 1);
    const order = [];
    const config = { generate: async ({ text }) => {
      order.push(text);
      return { samples, sampleRate: 44100 };
    } };
    const onChunk = () => order.push('音');
    const result = await createTtsClient({ config }).synthesize(text, { onChunk });
    t.ok('次の合成前に音を送り、原文の文字数と全体の長さを返す', order[0] === 'プラス の準備ができたので、'
      && order[1] === '音' && result.chars === text.length && result.audioMs === 3000);
    order.length = 0;
    await createTtsClient({ config, language: 'en' }).synthesize(text, { onChunk });
    t.ok('日本語以外の通話は変換しない', order[0] === text);
    order.length = 0;
    const qwen = {
      status: () => ({ phase: 'ready' }),
      synthesize: async (part, { onChunk }) => { order.push(part); onChunk(Buffer.alloc(10)); },
    };
    const client = createTtsClient({ config: { ...config, qwen }, model: LOCAL_QWEN, voice: 'ono_anna' });
    await client.synthesize(text, { onChunk });
    t.ok('Qwen にも同じ読みと区切りを一度だけ渡す', order.join('') === parts.map(reading).join('音') + '音');
    order.length = 0;
    qwen.synthesize = async part => { order.push(part); throw Error('offline'); };
    await client.synthesize(text, { onChunk });
    t.ok('先頭で失敗したら変換済みの文全体を標準の声で一度だけ読む', order.join('') === reading(head) + parts.map(reading).join('音') + '音');
    order.length = 0;
    const stop = new AbortController();
    const err = await createTtsClient({ config }).synthesize(text, {
      signal: stop.signal, onChunk: () => stop.abort(),
    }).catch(e => e);
    t.ok('先頭の音で中断したら後続を合成しない', err.partial && order.length === 1);
  }
  const log = [], calls = [], chunks = [];
  const generate = async request => {
    calls.push(request);
    return { samples, sampleRate: 44100 };
  };
  for (const voice of TTS_VOICES) {
    const client = createTtsClient({ config: { generate }, voice, log: (...args) => log.push(args) });
    const result = await client.synthesize('こんにちは', { onChunk: c => chunks.push(c) });
    t.ok('1 秒の 44.1 kHz を 24 kHz に変換する ' + voice, result.audioMs === 1000 && result.bytes === 48000
      && Buffer.from(chunks.at(-1)).readInt16LE(0) === 8192 && result.firstChunkMs >= 0);
  }
  t.ok('10 人の声は voice.bin の順で指定する', calls.length === 10 && calls.every(({ generationConfig: c }, i) => c.sid === i && c.extra.lang === 'ja'));
  t.ok('記録は本文を含まず、長さと最初の音までの時間を残す', log.length === 10 && log.every(([event, m]) =>
    event === 'voice.tts.request' && m.chars === 5 && m.firstChunkMs >= 0 && m.audioMs === 1000) && !JSON.stringify(log).includes('こんにちは'));

  const run = (generate, signal, onChunk) => createTtsClient({ config: { generate } }).synthesize('声', { signal, onChunk }).catch(e => e);
  const wrong = await run(async () => ({ samples, sampleRate: 16000 }));
  t.ok('違うレートで鳴らさない', wrong instanceof VoiceHttpError && wrong.kind === 'permanent' && !wrong.partial);
  const stop = new AbortController();
  const pending = run(() => new Promise(() => {}), stop.signal);
  stop.abort();
  const aborted = await pending;
  t.ok('合成の完了を待たず中断できる', aborted instanceof VoiceHttpError && aborted.kind === 'transient' && !aborted.partial);
  const mid = new AbortController();
  const partial = await run(generate, mid.signal, () => mid.abort());
  t.ok('出力中に切れたときは partial', partial.kind === 'transient' && partial.partial);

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
