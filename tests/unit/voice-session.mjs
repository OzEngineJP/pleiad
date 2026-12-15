import { createDictateSession } from '../../core/voice/dictate-session.mjs';
import { createCloudVoice } from '../../core/voice/cloud.mjs';
import { createLocalTts, createTtsClient } from '../../core/voice/tts.mjs';
// 通話 1 本の状態（core/voice/session.mjs）。偽の聞き取り・読み上げ・時計で、プロトコルの一巡と限度・ミュート・止める・遅延の内訳・キーを出さないことを確かめる。
import { BINARY_AUDIO, createVoiceSession } from '../../core/voice/session.mjs';
import { normalizeVoiceSettings } from '../../core/voice/settings.mjs';
import { toneFrame } from '../lib/fake-openrouter.mjs';

export const name = 'voice-session';
export const title = '通話 1 本: hello と限度（キー・1 日・1 回・声が無いまま）・声から確定まで・返事の読み上げ（seg と音）・ミュート・止める・遅延の内訳・キーを出さない';

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
const PHRASES = { code: 'コードは画面に出しました', table: '表は画面に出しました', log: 'ログは画面に出しました' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(5); } return fn(); }

function harness({ generate, qwen, settings = {}, today = 0, withKey = true, clients = true, idleEndMs, tickMs = 10, sttFail = null } = {}) {
  const sent = [], binary = [], logs = [], usageAdds = [];
  let closed = 0, clock = 1_000_000, n = 0;
  const usage = { add: async (d) => { usageAdds.push(d); }, flush: async () => {}, today: async () => ({ callSeconds: today, ttsChars: 0 }) };
  const stt = { model: 'cohere-transcribe-2-nano-int4', transcribe: async (pcm, kind) => (sttFail ? Promise.reject(sttFail) : { text: `聞き取った言葉${n++}`, model: 'cohere-transcribe-2-nano-int4', tookMs: 4, audioMs: 1000, kind }) };
  const tts = { sampleRate: 24000, synthesize: async (text, { onChunk, signal }) => {
    await sleep(2);
    if (signal.aborted) throw Object.assign(new Error('aborted'), { kind: 'transient' });
    onChunk(new Uint8Array(4800));
    return { audioMs: 100, bytes: 4800, chars: text.length, firstChunkMs: 3, tookMs: 5 };
  } };
  const target = [];
  const session = createVoiceSession({
    send: (o) => sent.push(o), sendBinary: (b) => binary.push(b), close: () => { closed++; },
    log: (line, fields) => logs.push([line, fields]), now: () => clock, tickMs, ...(idleEndMs ? { idleEndMs } : {}),
    clients: clients ? { stt, ...(generate ? { generate, qwen } : { tts }) } : {},
    onTarget: (x) => target.push(x),
    hello: async () => ({ settings: normalizeVoiceSettings(settings), config: withKey ? { baseUrl: 'http://x', apiKey: KEY } : null, uiLang: 'ja', phrases: PHRASES, usage, todayCallSeconds: today }),
  });
  const hello = (target = { kind: 'chat', sessionId: 's1' }) => session.onMessage(JSON.stringify({ t: 'hello', target }), false);
  const msg = (type, extra = {}) => session.onMessage(JSON.stringify({ t: type, ...extra }), false);
  const frames = (voiced, count) => { for (let i = 0; i < count; i++) session.onMessage(toneFrame(voiced), true); };
  return { session, sent, binary, logs, usageAdds, hello, msg, frames, advance: (ms) => { clock += ms; }, get closed() { return closed; }, target };
}
const types = (h) => h.sent.map((m) => m.t);

async function cloudPreparation(t) {
  const connect = createCloudVoice({ startMs: 100 });
  function start({ begin, prepare, transcribe, check, id = 'one' } = {}) {
    const frames = [], controller = new AbortController();
    const generate = Object.assign(async () => {}, { prepare: prepare ?? (async () => {}) });
    const screen = { live: () => !controller.signal.aborted, signal: controller.signal, isDraft: value => value === 'draft' };
    const session = connect({
      clients: { stt: { transcribe, begin: begin ?? (({ onStatus }) => onStatus({ status: 'ready' })) }, generate },
      send: frame => frames.push(frame), sendBinary() {}, close() {},
      hello: async () => ({ settings: normalizeVoiceSettings({}), uiLang: 'ja', phrases: PHRASES,
        todayCallSeconds: 0, usage: { add: async () => {} } }),
    }, { screen,
      check: check ?? (async () => true) });
    const done = session.onMessage(JSON.stringify({ t: 'hello', target: { kind: 'chat', sessionId: id } }), false);
    return { session, frames, controller, done, screen };
  }
  for (const [code, options] of [
    ['stt', { begin: ({ onStatus }) => onStatus({ status: 'unavailable' }) }],
    ['tts', { prepare: async () => { throw new Error('failed'); } }],
    ['timeout', { begin() {} }],
  ]) {
    const failed = start(options);
    await waitFor(() => failed.frames.length > 0);
    t.ok('準備の失敗は ready を送らず終了 ' + code, failed.frames.length === 1 &&
      failed.frames[0]?.code === code && failed.frames[0]?.fatal);
  }
  const waiting = Promise.withResolvers();
  const delayed = start({ check: () => waiting.promise });
  await sleep(5);
  delayed.controller.abort();
  waiting.resolve(true);
  await delayed.done;
  t.ok('認可の途中で画面を閉じたら購読も応答もしない', !delayed.session.target && !delayed.frames.length);
  const ready = Promise.withResolvers();
  let report;
  const after = start({ begin: ({ onStatus }) => { report = onStatus; }, prepare: () => ready.promise });
  await waitFor(() => report);
  report({ status: 'ready' });
  await sleep(5);
  t.ok('聞き取りだけ準備済みでも開始しない', !after.frames.length && !after.session.target);
  ready.resolve();
  await after.done;
  t.ok('失敗と期限切れの後も両方そろえば開始', after.frames[0]?.t === 'ready');
  after.session.close();

  let reads = 0;
  const checking = Promise.withResolvers();
  let pending = false;
  const lost = start({
    check: () => pending ? checking.promise : true,
    transcribe: async () => { reads++; return { text: '' }; },
  });
  await lost.done;
  pending = true;
  for (let i = 0; i < 8; i++) lost.session.onMessage(toneFrame(true), true);
  const muted = lost.session.onMessage(JSON.stringify({ t: 'mute', on: true }), false);
  // 確定の予約から推論開始までの間に画面だけが切れ、切断通知はまだ届いていない。
  lost.screen.live = () => false;
  await muted;
  checking.resolve(true);
  t.ok('画面が切れたら次の定期確認を待たず聞き取りを止める', lost.frames[0]?.t === 'ready' && reads === 0);
  lost.session.close();

  for (const sent of ['draft', 'other']) {
    const fresh = start({ id: null });
    await fresh.done;
    await fresh.session.onMessage(JSON.stringify({ t: 'target', target: { kind: 'chat', sessionId: 'draft' } }), false);
    t.ok('宛先が先に届いても画面の送信まで購読しない', !fresh.session.target.sessionId);
    fresh.screen.onFirstSend(sent);
    await waitFor(() => fresh.session.target?.sessionId || fresh.frames.at(-1)?.fatal);
    t.ok('画面の送信先との照合 ' + sent, sent === 'draft' ? fresh.session.target?.sessionId === sent :
      !fresh.session.target && fresh.frames.at(-1)?.code === 'voice-target');
    fresh.session.close();
  }
}

export default async function (t) {
  for (const action of ['stop', 'cancel']) {
    const events = [];
    const session = createDictateSession({
      hello: async () => ({ settings: normalizeVoiceSettings({}), uiLang: 'ja' }),
      clients: { stt: { transcribe: async () => ({ text: '下書き' }) } },
      send: msg => events.push(msg), close() {},
    });
    await session.onMessage('{"t":"hello"}');
    for (let i = 0; i < 10; i++) await session.onMessage(toneFrame(true), true);
    await session.onMessage(JSON.stringify({ t: action }));
    const final = events.filter(e => e.t === 'final');
    t.ok('音声入力の停止は最後の確定を待ち、取り消しでは捨てる ' + action, action === 'stop'
      ? final.length === 1 && final[0].text === '下書き' && events.at(-1).t === 'stopped'
      : !final.length && !session.active);
    session.close();
  }
  await cloudPreparation(t);
  {
    const read = [];
    const qwen = { warmup: async () => {}, status: () => ({ phase: 'ready' }),
      synthesize: async (text, { voice, onChunk }) => { read.push(voice); onChunk(Buffer.alloc(480)); } };
    const h = harness({ generate: async () => {}, qwen, settings: { ttsModel: 'local/qwen3-tts-1.7b-q8_0', ttsVoice: 'sohee' } });
    await h.hello();
    h.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text: '確認しました。' });
    h.session.onAgentEvent({ type: 'text.end', sessionId: 's1' });
    await waitFor(() => h.binary.length);
    t.ok('個人通話では選択した Qwen の声を送る', read.join() === 'sohee' && h.binary.length > 0);
    h.session.close();
  }
  {
    let opened = 0, spoken = 0, release;
    const generate = createLocalTts({ dir: '.', files: [], open: async () => {
      opened++;
      await new Promise(resolve => { release = resolve; });
      return { generateAsync: async () => { spoken++; return { samples: new Float32Array(4410).fill(0.2), sampleRate: 44100 }; } };
    } });
    const h = harness({ generate });
    await h.hello();
    t.ok('通話開始だけで初期化し、読み込み中でも ready を返す', opened === 1 && spoken === 0 && types(h).includes('ready'));
    const client = createTtsClient({ config: { generate } });
    const first = client.synthesize('一文目', { onChunk() {} });
    release();
    await first;
    await client.synthesize('二文目', { onChunk() {} });
    t.ok('先に用意したモデルを続く文でも共有する', opened === 1 && spoken === 2);
    h.session.close();
  }
  // ---- 開始と限度
  {
    const h = harness({ withKey: false, clients: false });
    await h.hello();
    t.ok('hello: 聞き取りの部品が無ければ start（致命）で閉じる。何も送らない', h.sent[0]?.t === 'error' && h.sent[0].code === 'start' && h.sent[0].fatal === true && h.closed === 1);
    const d = harness({ today: 120 * 60 });
    await d.hello();
    t.ok('hello: 今日の通話の上限（既定 120 分）に達していれば daily-limit で始めない', d.sent[0]?.code === 'daily-limit' && d.closed === 1);
    const ok = harness({ today: 30 });
    await ok.hello({ kind: 'chat', sessionId: 's_1' });
    const ready = ok.sent[0];
    t.ok('hello: 準備ができたら ready（モデル・再生のレート 24000・上限・今日の使用）を返す。見る先を覚える', ready?.t === 'ready' && ready.rate === 24000 && ready.sttModel === 'cohere-transcribe-2-nano-int4' && ready.ttsModel === 'supertone/supertonic-3'
      && ready.limits.callMinutes === 30 && ready.limits.dailyMinutes === 120 && ready.limits.usedTodaySeconds === 30 && ok.session.target?.kind === 'chat' && ok.session.target.sessionId === 's_1' && ok.session.active);
    const old = harness();
    await old.hello({ kind: 'thread', channelId: 'c_1', threadId: 'p_1' });
    t.ok('hello: スレッドの見る先（外した通話）は受けない。見る先は無し（スレッドへ書かない）', old.session.target === null);
    old.session.close();
    const before = ok.sent.length;
    ok.frames(true, 3);
    await sleep(20);
    t.ok('音声フレームを受けても、ready の前の音は何も返さない（ready のあとは受ける）', ok.sent.slice(before).every((m) => m.t === 'speaking' || m.t === 'busy' || m.t === 'partial'));
    ok.session.close();
    t.ok('閉じたあとのメッセージは捨てる', (() => { const n = ok.sent.length; ok.frames(true, 20); return ok.sent.length === n; })());
    t.ok('不正な JSON・知らないメッセージ・64KB 超は無視する（落ちない）', await (async () => {
      const x = harness(); await x.hello();
      await x.session.onMessage('{broken', false);
      await x.session.onMessage(JSON.stringify({ t: 'what' }), false);
      await x.session.onMessage('x'.repeat(70_000), false);
      return x.session.active;
    })());
  }

  // ---- 声から確定まで
  {
    const h = harness();
    await h.hello();
    h.frames(false, 3); h.frames(true, 8); h.frames(false, 8);
    await waitFor(() => types(h).includes('final'));
    const ty = types(h);
    t.ok('声 → speaking（声が 200ms に届いたら）→ 区切って speaking off → final（番号・文字・声の終わり→確定の遅れ）', ty.includes('speaking') && h.sent.find((m) => m.t === 'speaking')?.on === true && h.sent.find((m) => m.t === 'final')?.text.startsWith('聞き取った言葉')
      && Number.isFinite(h.sent.find((m) => m.t === 'final').speechEndToFinalMs) && h.sent.find((m) => m.t === 'final').utt === 1, JSON.stringify(ty));
    t.ok('確定は voice.final としてログに残る（文字の長さ・モデル・遅れ。本文は出さない）', h.logs.some(([l, f]) => l === 'voice.final' && f.chars > 0 && f.model === 'cohere-transcribe-2-nano-int4' && !JSON.stringify(f).includes('聞き取った言葉')));

    // ミュート: フレームは捨て、いま話している分は確定させる
    const m = harness();
    await m.hello();
    m.frames(true, 8);
    await m.msg('mute', { on: true });
    await waitFor(() => types(m).includes('final'));
    const mutedAt = m.sent.length;
    m.frames(true, 12); m.frames(false, 10);
    await sleep(40);
    t.ok('ミュート: いま話している分は確定させ、そのあとの音声フレームは捨てる（何も返らない）', types(m).includes('final') && m.sent.length === mutedAt && m.session.state.muted === true);
    await m.msg('mute', { on: false });
    m.frames(true, 8); m.frames(false, 8);
    await waitFor(() => types(m).filter((x) => x === 'final').length === 2);
    t.ok('ミュートを解除すると、また聞き取る', types(m).filter((x) => x === 'final').length === 2);
  }

  // ---- 返事の読み上げ
  {
    const h = harness();
    await h.hello({ kind: 'chat', sessionId: 's1' });
    h.frames(true, 8); h.frames(false, 8);
    await waitFor(() => types(h).includes('final'));
    h.session.onAgentEvent({ type: 'userMessage', sessionId: 's1', text: '聞き取った言葉' });
    t.ok('ユーザーの発言（userMessage）で、前のターンの読み上げを捨てる（cancel）', types(h).at(-1) === 'cancel');
    const reply = '署名の鍵は、リポジトリにあります。次の手順です。\n```\ngh secret set X\n```\n以上です。';
    for (let i = 0; i < reply.length; i += 5) h.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text: reply.slice(i, i + 5) });
    h.session.onAgentEvent({ type: 'text.end', sessionId: 's1' });
    h.session.onAgentEvent({ type: 'turnEnd', sessionId: 's1' });
    await waitFor(() => h.sent.filter((m) => m.t === 'seg.end').length === 4);
    const segs = h.sent.filter((m) => m.t === 'seg');
    t.ok('文は seg（番号・文字・first）で先に知らせる。コードは読まず、最後に言い添えの文（skip: code）', segs.map((s) => s.text).join('|') === '署名の鍵は、リポジトリにあります。|次の手順です。|以上です。|コードは画面に出しました'
      && segs[0].first === true && segs.at(-1).skip === 'code' && segs.map((s) => s.id).join() === '1,2,3,4', JSON.stringify(segs));
    const audio = h.binary.filter((b) => b[0] === BINARY_AUDIO);
    t.ok('音はバイナリ [1][文の id uint32 LE][PCM 24kHz]。どの文にも 1 つ以上届き、全部の文が seg.end で閉じる', audio.length >= 4 && audio.every((b) => b.length === 5 + 4800) && new Set(audio.map((b) => b.readUInt32LE(1))).size === 4);
    t.ok('ターンの終わりで turn.end（読んだ文があれば spoke: true）', h.sent.some((m) => m.t === 'turn.end' && m.spoke === true));
    const lat = h.sent.find((m) => m.t === 'lat');
    t.ok('遅延の内訳: 確定 → 最初の文字 → 最初の文が閉じる → 最初の音（lat とログ voice.latency）', lat && Number.isFinite(lat.finalToFirstAudioMs) && lat.speechEndToFinalMs >= 0 && lat.finalToFirstTextMs >= 0 && lat.sentenceToFirstAudioMs >= 0
      && h.logs.some(([l, f]) => l === 'voice.latency' && f.finalToFirstAudioMs === lat.finalToFirstAudioMs), JSON.stringify(lat));
    t.ok('遅延: クライアントが測った「確定 → 最初の音」を受けて voice.latency_client に残す', (await h.msg('lat', { sinceFinalMs: 612.4 }), h.logs.some(([l, f]) => l === 'voice.latency_client' && f.finalToSoundMs === 612)));
    t.ok('手元の読み上げは字数を計上しない', !h.usageAdds.some((d) => d.ttsChars > 0));

    // 読む文が無いターン
    const quiet = harness();
    await quiet.hello();
    quiet.session.onAgentEvent({ type: 'turnEnd', sessionId: 's1' });
    t.ok('読む文が無いターンは turn.end の spoke: false（画面は「考え中」を終える）', quiet.sent.at(-1)?.t === 'turn.end' && quiet.sent.at(-1).spoke === false);

    // スピーカーのミュート
    const s = harness();
    await s.hello();
    s.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text: '一つ目の文です。' });
    await s.msg('spk', { on: true });
    t.ok('スピーカーのミュート: 読み上げを止め（cancel）、ミュート中の文は合成を頼まない', types(s).includes('cancel') && s.session.state.spkMuted === true);
    const n = s.sent.filter((m) => m.t === 'seg').length;
    s.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text: 'ミュート中の文です。' });
    t.ok('ミュート中の文は seg にならない', s.sent.filter((m) => m.t === 'seg').length === n);
    await s.msg('spk', { on: false });
    s.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text: '解除後の文です。' });
    t.ok('解除すると次の文から読む', s.sent.filter((m) => m.t === 'seg').at(-1)?.text === '解除後の文です。');

    // 止める
    const x = harness();
    await x.hello();
    x.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text: '読んでいる途中の文です。' });
    await x.msg('halt');
    const k = x.sent.filter((m) => m.t === 'seg').length;
    x.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text: '止めたあとの文です。' });
    t.ok('止める（halt）: 鳴っている音を捨て（cancel）、このターンの残りは読まない', types(x).includes('cancel') && x.sent.filter((m) => m.t === 'seg').length === k && x.session.state.halted === true);
    x.session.onAgentEvent({ type: 'userMessage', sessionId: 's1' });
    x.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text: '次のターンの文です。' });
    t.ok('次の発言からは、また読む', x.sent.filter((m) => m.t === 'seg').at(-1)?.text === '次のターンの文です。' && x.session.state.halted === false);
    await x.msg('barge');
    t.ok('barge（話して割り込む 2 段目の口）も halt と同じ', x.session.state.halted === true);
  }

  // ---- まとめ待ちの材料（ready の区切り・busy）と、止めて続きを読む（承認済み 2026-10-07）
  {
    const d = harness();
    await d.hello();
    t.ok('ready: 区切りの長さ（既定 標準 1.2 秒）と、話して止めるが入っているかをクライアントへ渡す', d.sent[0].turnHoldMs === 1200 && d.sent[0].bargeIn === true);
    const c = harness({ settings: { turnHold: 'long', bargeIn: false } });
    await c.hello();
    t.ok('ready: 前の版の設定ファイルに残った区切り・割り込みの値は読み捨て、固定の動き（1.2 秒・入）になる', c.sent[0].turnHoldMs === 1200 && c.sent[0].bargeIn === true);
    d.frames(true, 8); d.frames(false, 8);
    await waitFor(() => types(d).includes('final') && d.sent.filter((m) => m.t === 'busy').length >= 2);
    const busy = d.sent.filter((m) => m.t === 'busy');
    const at = (type) => d.sent.findIndex((m) => m.t === type);
    t.ok('busy: 話し始めで on、確定を出したあとで off（まとめ待ちは、これが閉じるまで送らない）', busy[0].on === true && busy.at(-1).on === false && d.sent.indexOf(busy.at(-1)) > at('final') && at('final') > d.sent.indexOf(busy[0]), JSON.stringify(types(d)));

    const h = harness();
    await h.hello();
    const segs = () => h.sent.filter((m) => m.t === 'seg');
    for (const text of ['一つ目の文です。', '二つ目の文です。', '三つ目の文です。']) h.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text });
    await waitFor(() => h.sent.filter((m) => m.t === 'seg.end').length === 3);
    await h.msg('halt', { id: 2 });
    h.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text: '止めたあとの文です。' });
    t.ok('止める（id つき）: 鳴っている音を捨て、止めたあとの文は読まずに覚えておく', types(h).includes('cancel') && segs().length === 3 && h.session.state.halted === true);
    await h.msg('resume');
    t.ok('続きを読む（resume）: 止めた文（2 番目）から、止めている間に届いた文までを読み直す（first は元の文のまま）', segs().slice(3).map((x) => `${x.text}:${x.first}`).join('|') === '二つ目の文です。:false|三つ目の文です。:false|止めたあとの文です。:false' && h.session.state.halted === false, JSON.stringify(segs().slice(3)));
    await h.msg('halt');
    const k = segs().length;
    await h.msg('resume');
    t.ok('id が無い止め方（読み直した文がまだ耳に届く前）は、読み直した 3 文を最初から読み直す。前に聞き終えた文には戻らない', segs().slice(k).map((x) => x.text).join('|') === '二つ目の文です。|三つ目の文です。|止めたあとの文です。', JSON.stringify(segs().slice(k)));
    // 再生が始まる前に止めた（先読みの合成だけが進んでいた）: id が無い。耳に届いていない最初の文から読む（最後の文から読んで、前の文を飛ばさない）
    const early = harness();
    await early.hello();
    const earlySegs = () => early.sent.filter((m) => m.t === 'seg');
    for (const text of ['一つ目の文です。', '二つ目の文です。', '三つ目の文です。']) early.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text });
    await early.msg('halt');
    await early.msg('resume');
    t.ok('再生が始まる前に（id なしで）止めたら、1〜3 の全部を最初から読み直す。最初の文の first は元のまま', earlySegs().slice(3).map((x) => `${x.text}:${x.first}`).join('|') === '一つ目の文です。:true|二つ目の文です。:false|三つ目の文です。:false', JSON.stringify(earlySegs().slice(3)));
    await h.msg('resume');
    t.ok('止めていないときの resume は何もしない', segs().length === k + 3);
    await h.msg('barge', { id: 1 });
    h.session.onAgentEvent({ type: 'userMessage', sessionId: 's1' });
    const j = segs().length;
    await h.msg('resume');
    t.ok('新しい発言（userMessage）が来たら、止めた分は捨てる（resume しても読まない）', segs().length === j && h.session.state.halted === false);
  }

  // ---- まとめ待ちの［取り消す］（discard）: 話している最中の発話も結果を出さずに捨てる
  {
    const h = harness();
    await h.hello();
    h.frames(true, 8);
    await h.msg('discard');
    h.frames(false, 10);
    await sleep(60);
    t.ok('discard: 話している最中の発話は、無音が続いても final にならない（取り消した言葉の後半が届かない）', !types(h).includes('final') && !types(h).includes('partial'), JSON.stringify(types(h)));
    h.frames(true, 8); h.frames(false, 8);
    await waitFor(() => types(h).includes('final'));
    t.ok('discard のあとの声は、新しい発話（番号 2）として確定する', h.sent.find((m) => m.t === 'final')?.utt === 2);
  }

  // ---- 見る先
  {
    const h = harness();
    await h.hello({ kind: 'chat', sessionId: null });
    await h.msg('target', { target: { kind: 'chat', sessionId: 'new-session' } });
    t.ok('見る先の更新（新しい会話の id が決まった）: 受けて host へ知らせる', h.session.target?.sessionId === 'new-session' && h.target.at(-1)?.sessionId === 'new-session');
    await h.msg('target', { target: { kind: 'nonsense' } });
    t.ok('不正な見る先は無視する', h.session.target?.sessionId === 'new-session');
  }

  // ---- 限度（1 回・1 日・声が無いまま）
  {
    const h = harness();
    await h.hello();
    h.advance(30 * 60_000 + 1000);
    await waitFor(() => types(h).includes('limit'));
    t.ok('1 回の通話の長さの上限に達したら limit: call を送って終える', h.sent.find((m) => m.t === 'limit')?.reason === 'call' && h.closed >= 1 && !h.session.active);
    const d = harness({ today: 119 * 60 });
    await d.hello();
    d.advance(61_000);
    await waitFor(() => types(d).includes('limit'));
    t.ok('1 日の上限は、今日の使用量にこの通話の長さを足して見る（limit: daily）', d.sent.find((m) => m.t === 'limit')?.reason === 'daily');
    const idle = harness({ idleEndMs: 60_000 });
    await idle.hello();
    idle.advance(61_000);
    await waitFor(() => types(idle).includes('limit'));
    t.ok('聞き取った言葉も読み上げも無いまま放っておかれた通話は終える（limit: idle）', idle.sent.find((m) => m.t === 'limit')?.reason === 'idle');
    t.ok('通話の長さは台帳へ足す（tick ごと・終わりの端数）', h.usageAdds.some((a) => a.callSeconds > 0) && idle.usageAdds.some((a) => a.callSeconds > 0));
  }

  // ---- 聞き取りの失敗は、code と発話の番号だけを画面へ渡す（本文・キーは渡さない）。使えない理由は stt-status
  {
    const failed = harness({ sttFail: Object.assign(new Error(`load ${KEY}`), { code: 'load' }) });
    await failed.hello();
    failed.frames(true, 8); failed.frames(false, 8);
    await waitFor(() => failed.sent.some((m) => m.t === 'error' && !m.fatal));
    const e1 = failed.sent.find((m) => m.t === 'error' && !m.fatal);
    t.ok('聞き取りの失敗: code stt を utt 付きで送る', e1?.code === 'stt' && Number.isInteger(e1.utt), JSON.stringify(e1));
    t.ok('聞き取りの失敗: 渡すのは code と utt だけ（メッセージ・キーは出ない）', !JSON.stringify(failed.sent).includes(KEY) && Object.keys(e1).sort().join() === 'code,t,utt', Object.keys(e1).join());
    t.ok('聞き取りの失敗: 使えない理由は stt-status で別に伝える', failed.sent.some((m) => m.t === 'stt-status' && m.status === 'unavailable' && m.reason === 'load'), JSON.stringify(failed.sent.filter((m) => m.t === 'stt-status')));
  }

  // ---- キーを出さない
  {
    const h = harness();
    await h.hello();
    h.frames(true, 8); h.frames(false, 8);
    await waitFor(() => types(h).includes('final'));
    h.session.onAgentEvent({ type: 'text.delta', sessionId: 's1', text: '返事です。' });
    await sleep(30);
    const everything = JSON.stringify([h.sent, h.logs, h.binary.map((b) => b.length)]);
    t.ok('キーは、画面へ送るメッセージにも、ログにも出ない', !everything.includes(KEY) && !everything.includes('sk-or'));
  }
}
