// ノートテイカーの 1 接続（/voice-ws?mode=notes）。ページのノートテイカー。
// 通話（session.mjs）と同じ聞き取り（設定 › 聞き取りのモデル・予備）を、マイクと PC の音の 2 本で別々に回し、確定した行を画面へ返す。
// 読み上げ・エージェントの出来事は無い。投機は使わない。片（途中の文字）は通話より短い 0.7〜1.2 秒（頭に直前 1 秒を付ける）で送り、話している間の文字を partial で出す
// （確定の行が出るまでの遅れを縮めるため。片の分だけ聞き取りの秒数が増える。片が 429 などで失敗しても、確定は別に 1 回送るので行は落ちない）。
// 頭の重なりが字に出ない片があっても、partial をそこで止めない（確定の行は全文の認識で置き換わる）。
//
// 上り（画面 → ホスト）
//   { t: 'hello', language, transcribe, split? }   language = 'auto' か言語の符号。transcribe: false は要約だけ使う接続（録らない）。
//                                          split = ブロックの「話者を分ける」（'them' なら、送るための音をマイクの分は持たない）
//   バイナリ  [チャンネル(1 バイト: 0 = マイク、1 = PC の音)][16kHz s16le モノラル]
//   { t: 'stop' }                          録るのを終える。話している途中の分も確定させ、出そろったら stopped
//   { t: 'summarize', id, input }          要約を作る（core/notetaker/summary.mjs の input）
//   { t: 'diarize', id, split, rows, mic, pc, voices?, cloud?, consent?, owner? }  話者を分ける（下の「話者を分ける」）
//   { t: 'cloud-decline' }                 OpenRouter へ送らないと人が答えた。送るための音をすぐ捨てる
// 下り（ホスト → 画面）
//   ready { limits: { sessionMinutes, dailyMinutes, usedTodaySeconds }, transcribe }
//   speaking { source, on } / row { source, utt, startMs, endMs, text, vid? } / stopped { voice } / limit { reason: 'session'|'daily' }
//   partial { source, utt, startMs, text }（話している途中の文字。同じ source・utt の row か drop が来たら置き換わる／消える。保存しない）/ drop { source, utt }
//   summary { id, summary } / summary-error { id, code: 'short'|'empty'|'plus'|'upstream'|'parse' }
//   diarized { id, plan: { assign, me, resetMic }, voices: { v, model, dim, ref } | null }
//   diarize-error { id, code: 'busy'|'cloud'|'empty'|'credit_exhausted'|'elsewhere'|'failed' }（elsewhere = 特徴は録った PC にだけある）
//   error { code, fatal?, kind?, status? }（聞き取りの失敗は kind と HTTP の status だけ。本文は渡さない）
//
// 話者を分ける（ページのノートテイカー ⑧・⑩〜⑫。core/notetaker/diarize.mjs）
//   録っている間、確定した行の音から声の特徴（192 個の数）を PC の中で取り（voiceprint.mjs。子プロセス）、行には印 vid だけを付けて返す。画面へ数は渡さない。
//   音はメモリーにだけ置き、ファイルには書かない。持つのは OpenRouter へ送るかもしれない間だけ（createVoiceTrack）。
//   stopped の voice: 'ok' = PC の中で分けられる / 'cloud' = PC で動かせない・追いつかなかった。同意があれば OpenRouter で分けられる / 'none' = 分けられない。
//   'cloud' の後は、diarize（cloud: true）・cloud-decline・CLOUD_HOLD_MS の過ぎ・接続の終わりのどれかで音を捨てる。
//   diarize の rows = 文字起こしの全部の行 { id, source, speaker, vid?, old? }（old = この録音より前の行）。mic: 'keep' | 'fresh'（マイクの行を分け直す）、
//   pc: false = PC の音の行は変えない、voices = ブロックの置き場所（前に録った分の特徴）、cloud: true = OpenRouter で分ける
//   （consent: true の印と、止めたときの voice が 'cloud' で cloud-decline が来ていないことをサーバーでも確かめ、欠ければ送らずに diarize-error cloud）、
//   owner = ブロックの場所 { place, page, block, tenant? }（特徴のファイルの整理が、消してよいかを決める手がかり）。
//   新しく取った特徴があれば、行の id ごとにこの PC の notetaker-voices/<新しい ref>.json に置き（notes-voices.mjs）、置き場所を voices で返す（画面がブロックに書く）
import { createSttClient, createTranscriber } from './stt.mjs';
import { DEFAULT_CUT } from './cutter.mjs';
import { rmsOfS16 } from './pcm.mjs';
import { languageOf } from './settings.mjs';
import { createSummary } from '../notetaker/summary.mjs';
import { planSpeakers } from '../notetaker/diarize.mjs';
import { SPLITS } from '../notetaker/record.mjs';
import { VOICE_MODEL } from './voiceprint.mjs';
import { CLOUD_DIM, CLOUD_KEEP_MS, CLOUD_VOICE_MODEL, cloudVoices } from './notes-cloud.mjs';
import { isVoicesRef, voicesOwner } from './notes-voices.mjs';

/** 1 回に録れる長さ（分）と 1 日（この PC の日付）に録れる長さ（分）。費用の安全弁 */
export const NOTES_SESSION_MINUTES = 180;
export const NOTES_DAILY_MINUTES = 360;
/** 要約の回数の上限: 1 つの接続・同時・1 日（この PC の日付）。作り直しを続けても費用が青天井にならない安全弁 */
export const NOTES_SUMMARY_PER_CONNECTION = 10;
export const NOTES_SUMMARY_PARALLEL = 1;
export const NOTES_SUMMARY_PER_DAY = 60;
export const CHANNELS = Object.freeze(['mic', 'system']);
/**
 * 会議の区切り: 息継ぎで行が割れないよう無音を長めに待ち、投機は使わない。
 * 片は通話より短い（0.7〜1.2 秒・頭の重ね 1 秒）。話している間の途中の文字（partial）を出し、確定の行が来るまでの遅れを縮める（確定の区切り・話者の分け・要約は変えない）。
 * 頭の重なりが字に出ない片があっても途中表示を止めない（pieceOverlap: 'best-effort'。確定の行は全文の認識で置き換わる）
 */
export const NOTES_CUT = Object.freeze({ ...DEFAULT_CUT, endSilenceMs: 900, speculativeSilenceMs: 0,
  // 通話より短い片。ノートテイカーは応答の音声を待たず画面へ字を出すだけなので、最初の partial が話し始めから数秒を越えないことを優先する
  pieces: Object.freeze({ minMs: 700, silenceMs: 120, maxMs: 1200, contextMs: 1000 }) });
const TICK_MS = 5000;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const FATAL_UPSTREAM = new Set(['credit_exhausted', 'not_plus', 'account_disabled']);
/** PC の中で分けるのが追いつかないとみなす境（1 行の特徴取りの p95・溜まった行の数・止めた後に掛かる時間。越えたら OpenRouter へ送るかを聞く） */
export const VOICE_SLOW_P95_MS = 5000;
export const VOICE_SLOW_PENDING = 3;
export const VOICE_DRAIN_MS = 10_000;
/**
 * 特徴を取るのを待つ行の音の合計の上限（約 19 MB）。越えたら、この録音では PC の中で分けるのをやめて待ちを捨てる
 * （初めてのモデルの取り込み・遅い PC で、メモリーが増え続けないように。音を持っていれば OpenRouter へ送る提案に回る）
 */
export const VOICE_QUEUE_MAX_MS = 10 * 60_000;
/** これだけの行を境の内で取れたら、PC の中で間に合っているとみなし、送るための音を捨てる */
export const VOICE_PROVEN_ROWS = 8;
/** OpenRouter へ送るかを聞いてから、答えを待って音を持つ上限（過ぎたら捨てる。送るときの答えは diarize-error empty になる） */
export const CLOUD_HOLD_MS = 10 * 60_000;
const ROW_ID = /^[a-z0-9-]{1,40}$/i;
const VID = /^v[0-9a-z]{1,10}$/;
const sleep = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

const p95Of = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0;
};

/**
 * 録っている間の声の特徴と音（メモリーだけ）。行が確定するたびに take し、順に特徴を取る（取るのは子プロセス。voiceprint.mjs）。
 * 音を持つのは、切り替え先（OpenRouter）へ送るかもしれない間だけ:
 *   - 送れない（キーが無い）・送る出どころでない（相手だけのときのマイク）なら初めから持たない
 *   - PC の中で間に合うと分かったら（VOICE_PROVEN_ROWS 行を境の内で取れた）、持っていた音を捨て、以後も持たない
 *   - 合計が CLOUD_KEEP_MS を越えたら持つのをやめる（送る提案は出さない）
 * @param {{ voiceprint: object|null, now: () => number, log: Function, keep: Set<string> }} d  keep = 送るかもしれない出どころ
 * 書き出しは試験のため（上限の CLOUD_KEEP_MS・VOICE_QUEUE_MAX_MS を、録音の接続を通さずに確かめる）
 */
export function createVoiceTrack({ voiceprint, now, log, keep }) {
  let seq = 0;
  const vectors = new Map();   // vid -> { e, l, d }
  const audio = new Map();     // vid -> { source, pcm, l, d }（切り替え先へ送るときだけ使う。送るかが決まったら捨てる）
  let audioMs = 0, overflow = false, proven = false, dropped = keep.size === 0;
  const queue = [];
  const latencies = [];
  let available = Boolean(voiceprint), readyAt = 0, maxPending = 0, running = null, queuedMs = 0;
  const clearQueue = () => { queue.length = 0; queuedMs = 0; };
  const ready = voiceprint ? voiceprint.ready().then(ok => { if (ok) readyAt = now(); else { available = false; clearQueue(); } return ok; }, () => { available = false; clearQueue(); return false; })
    : Promise.resolve(false);

  const slowNow = () => p95Of(latencies) > VOICE_SLOW_P95_MS || maxPending >= VOICE_SLOW_PENDING;
  function drop(reason) {
    if (!audio.size && dropped) return;
    audio.clear(); audioMs = 0; dropped = true;
    log('notes.voice_audio_dropped', { reason });
  }

  function pump() {
    running ??= (async () => {
      try {
        if (!(await ready)) return;
        while (queue.length && available) {
          const item = queue.shift();
          if (!item) break;
          queuedMs = Math.max(0, queuedMs - item.pcm.length / 32);
          let e = null;
          try { e = await voiceprint.embed(item.pcm); }
          catch (error) {
            // 子が落ちた・固まった。サーバーは動いたまま、この録音では PC の中で分けるのをやめる（音を持っていれば OpenRouter へ送る提案に回る）
            log('notes.voice_failed', { code: error?.code ?? 'failed', error: String(error?.message ?? error).slice(0, 200) });
            available = false; clearQueue(); break;
          }
          latencies.push(now() - Math.max(item.at, readyAt));
          if (e) vectors.set(item.vid, { e, l: item.l, d: item.d });
          if (!proven && latencies.length >= VOICE_PROVEN_ROWS && !slowNow()) { proven = true; drop('proven'); }
        }
      } finally { running = null; }
    })();
  }

  return {
    vectors, audio,
    get count() { return seq; },
    /** 確定した行の音を受け、印を返す */
    take(source, ev) {
      const vid = 'v' + (++seq).toString(36);
      const pcm = ev.pcm;
      const l = rmsOfS16(pcm);
      const d = Number.isFinite(ev.voicedMs) ? ev.voicedMs : Math.max(0, ev.endMs - ev.startMs);
      const ms = pcm.length / 32;
      if (!dropped && !overflow && keep.has(source)) {
        if (audioMs + ms <= CLOUD_KEEP_MS) { audio.set(vid, { source, pcm, l, d }); audioMs += ms; }
        else { overflow = true; drop('cap'); }
      }
      if (available) {
        queue.push({ vid, pcm, l, d, at: now() });
        queuedMs += ms;
        if (readyAt) maxPending = Math.max(maxPending, queue.length);
        if (queuedMs > VOICE_QUEUE_MAX_MS) {
          log('notes.voice_failed', { code: 'backlog', pending: queue.length });
          available = false; clearQueue();
        } else pump();
      }
      return vid;
    },
    /** 録り終えた。出そろうのを待ち（上限 VOICE_DRAIN_MS）、分け方を決める */
    async settle() {
      if (!seq || !voiceprint) { drop('none'); return 'none'; }   // 分ける部品が無い（PLEIAD_VOICE_MODEL=off）なら分けない
      const drained = await Promise.race([(async () => { if (!(await ready)) return false; while (running) await running; return true; })(), sleep(VOICE_DRAIN_MS).then(() => false)]);
      if (!drained) clearQueue();
      const slow = slowNow();
      const local = available && drained && !slow;
      log('notes.voice_settled', { rows: seq, vectors: vectors.size, p95: p95Of(latencies), maxPending, drained, available, proven, kept: audio.size });
      if (local) { drop('local'); return 'ok'; }
      if (audio.size && !dropped) return 'cloud';
      drop('none');
      return drained && vectors.size ? 'ok' : 'none';
    },
    /** 送らないと決まった（人が断った・答えが来ない・分け終えた） */
    drop,
    close() { available = false; clearQueue(); drop('closed'); },
  };
}

/** 画面から来た分ける材料の行を、決まった形に整える */
function diarizeRows(rows) {
  return (Array.isArray(rows) ? rows : []).slice(0, 8000).flatMap(row =>
    row && typeof row.id === 'string' && ROW_ID.test(row.id) && ['mic', 'system', 'file', 'call'].includes(row.source) && typeof row.speaker === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(row.speaker)
      ? [{ id: row.id, source: row.source, speaker: row.speaker, old: row.old === true, ...(typeof row.vid === 'string' && VID.test(row.vid) ? { vid: row.vid } : {}) }] : []);
}

/**
 * @param {object} d
 * @param {(o: object) => void} d.send
 * @param {() => void} d.close
 * @param {() => Promise<{ settings: object, config: object|null, uiLang: string, usage: object, todayNotesSeconds: number, startError?: object }>} d.hello
 * @param {{ ready: () => Promise<boolean>, embed: (pcm: Uint8Array) => Promise<Float32Array|null>, model: string, dim: number }|null} [d.voiceprint]  声の特徴を取る部品（voiceprint.mjs）。null は分けない
 * @param {{ has: Function, read: Function, write: Function }|null} [d.voices]  声の特徴の置き場所（notes-voices.mjs）
 * @param {{ stt?: object, summarize?: Function, cloud?: Function }} [d.clients]  テスト用の差し替え
 */
export function createNotesSession({ send, close, hello, log = () => {}, now = Date.now, clients = {}, tickMs = TICK_MS, voiceprint = null, voices = null }) {
  let ctx = null;
  let started = false, closed = false, recording = false, stopping = null;
  const transcribers = new Map();   // 'mic' | 'system' -> transcriber
  let recordedMs = 0, lastTick = 0, timer = null;
  const summaries = new Map();      // id -> AbortController
  let summaryCount = 0;
  let track = null;                 // 録っている間の声の特徴（createVoiceTrack）
  let language = '';
  let diarizing = null;             // 分けている途中の AbortController（同時に 1 つ）
  let holdTimer = null;             // OpenRouter へ送るかの答えを待つ間の上限
  // 止めたときの分け方（track.settle の答え）。OpenRouter へ送るのは、これが 'cloud' で、人が断っておらず、画面が同意の印を付けたときだけ
  let settled = null, declined = false;

  const onStt = (source) => (ev) => {
    if (closed) return;
    switch (ev.type) {
      case 'speaking': send({ t: 'speaking', source, on: ev.on }); break;
      case 'final': {
        if (!Number.isFinite(ev.startMs) || !Number.isFinite(ev.endMs)) break;
        const vid = track && ev.pcm?.length ? track.take(source, ev) : null;
        send({ t: 'row', source, utt: ev.utt, startMs: Math.round(ev.startMs), endMs: Math.round(ev.endMs), text: ev.text, ...(vid ? { vid } : {}) });
        break;
      }
      // 話している間の途中の文字。確定の行（同じ source・utt）が来たら画面が置き換える。ページには保存しない
      case 'partial':
        if (Number.isFinite(ev.startMs) && typeof ev.text === 'string') send({ t: 'partial', source, utt: ev.utt, startMs: Math.round(ev.startMs), text: ev.text });
        break;
      // 声が短い・文字が空（雑音）で確定が無い発話。出していた途中の文字を消す
      case 'drop': send({ t: 'drop', source, utt: ev.utt }); break;
      case 'error':
        if (ev.utt !== undefined) send({ t: 'drop', source, utt: ev.utt });   // 確定せずに失敗した発話の途中の文字も消す
        if (ev.upstream && FATAL_UPSTREAM.has(ev.upstream)) { send({ t: 'error', code: ev.upstream, ...(ev.resetAt ? { resetAt: ev.resetAt } : {}), fatal: true }); end(); close(); }
        else send({ t: 'error', code: ev.rateLimited ? 'stt-busy' : 'stt', kind: ev.kind ?? null, status: Number.isInteger(ev.status) ? ev.status : null });
        break;
    }
  };

  const setup = async (msg) => {
    ctx = await hello();
    if (closed) return;
    if (ctx.startError) { send({ t: 'error', fatal: true, ...ctx.startError }); close(); return; }
    if (!ctx.config && !clients.stt) { send({ t: 'error', code: 'no-key', fatal: true }); close(); return; }
    const transcribe = msg.transcribe !== false;
    if (transcribe && ctx.todayNotesSeconds >= NOTES_DAILY_MINUTES * 60) { send({ t: 'error', code: 'daily-limit', fatal: true }); close(); return; }
    const { settings, uiLang, usage } = ctx;
    language = typeof msg.language === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(msg.language) ? msg.language.split('-')[0] : languageOf(settings, uiLang);
    if (transcribe) {
      // 話者を分ける部品は録り始めに温める（初めての PC ではモデルを取り込む。行はその間も並べておく）
      // 送るための音は、送れる（キーがある）ときの、送るかもしれない出どころだけ持つ（相手だけ = PC の音、全員 = 両方。分からなければ両方）
      const canCloud = Boolean(ctx.config) || Boolean(clients.cloud);
      const keep = new Set(!canCloud ? [] : msg.split === 'them' ? ['system'] : ['system', 'mic']);
      track = voiceprint ? createVoiceTrack({ voiceprint, now, log, keep }) : null;
      // 2 本は別々に区切る（話し手の境目で行が割れる）。モデルの混み具合（429 の冷まし）は 1 本の送り手で分け合う
      const client = clients.stt ?? createSttClient({ config: ctx.config, model: settings.sttModel, fallbackModel: settings.sttFallbackModel, language, now, log,
        onSeconds: (sttSeconds) => { usage.add({ sttSeconds }).catch(() => {}); } });
      for (const source of CHANNELS) transcribers.set(source, createTranscriber({ client, language, cut: NOTES_CUT, keepPcm: Boolean(track), pieceOverlap: 'best-effort', now, log, emit: onStt(source) }));
      recording = true;
      lastTick = now();
      timer = setInterval(() => { tick().catch(() => {}); }, tickMs);
      timer.unref?.();
    }
    started = true;
    send({ t: 'ready', transcribe, language,
      limits: { sessionMinutes: NOTES_SESSION_MINUTES, dailyMinutes: NOTES_DAILY_MINUTES, usedTodaySeconds: Math.round(ctx.todayNotesSeconds) } });
    log('notes.start', { transcribe, sttModel: settings.sttModel });
  };

  async function tick() {
    if (!recording) return;
    const t = now();
    const delta = t - lastTick;
    lastTick = t;
    recordedMs += delta;
    // 1 日の上限は、台帳に足した今日の合計（同時に録っているほかの接続の分も入る）で見る。録り始めの値だけで見ると、2 本を同時に録るとそれぞれが上限まで録れてしまう
    let usedToday = 0;
    try { await ctx.usage.add({ notesSeconds: delta / 1000 }); usedToday = (await ctx.usage.today()).notesSeconds; } catch { usedToday = ctx.todayNotesSeconds + recordedMs / 1000; }
    if (!recording) return;
    const reason = recordedMs >= NOTES_SESSION_MINUTES * 60_000 ? 'session'
      : usedToday >= NOTES_DAILY_MINUTES * 60 ? 'daily' : null;
    if (reason) { send({ t: 'limit', reason }); log('notes.limit', { reason }); void stop(); }
  }

  /** 録るのを終える。話している途中の分を確定させ、出そろうのを待ってから stopped（接続は要約のために残す） */
  function stop() {
    if (stopping) return stopping;
    stopping = (async () => {
      if (recording) {
        recording = false;
        clearInterval(timer);
        ctx.usage.add({ notesSeconds: Math.max(0, (now() - lastTick) / 1000) }).catch(() => {});
        ctx.usage.flush?.().catch(() => {});
        for (const stt of transcribers.values()) stt.finish();
        await Promise.all([...transcribers.values()].map(stt => stt.drain()));
      }
      const voice = track ? await track.settle() : 'none';
      settled = voice;
      // 送るかの答えを待つ間だけ音を持つ（答えが来なければ捨てる）
      if (voice === 'cloud') { holdTimer = setTimeout(() => track?.drop('timeout'), CLOUD_HOLD_MS); holdTimer.unref?.(); }
      if (!closed) send({ t: 'stopped', voice });
    })();
    return stopping;
  }

  /** 話者を分ける（上の「話者を分ける」）。分けた案と、特徴の置き場所を返す */
  async function diarize(msg) {
    const id = msg.id;
    if (typeof id !== 'string' || id.length > 64) return;
    if (diarizing) { send({ t: 'diarize-error', id, code: 'busy' }); return; }
    const split = SPLITS.includes(msg.split) ? msg.split : 'them';
    const rows = diarizeRows(msg.rows);
    const mic = msg.mic === 'fresh' ? 'fresh' : 'keep';
    const pc = msg.pc !== false;
    const cloud = msg.cloud === true;
    const given = msg.voices && typeof msg.voices === 'object' ? msg.voices : null;
    const ref = isVoicesRef(given?.ref) ? given.ref : null;
    const owner = voicesOwner(msg.owner);
    const abort = new AbortController();
    diarizing = abort;
    try {
      let info, fresh = new Map();
      if (cloud) {
        clearTimeout(holdTimer);
        // 送ってよいかをサーバーでも確かめる: 止めた答えが 'cloud'（送る提案を出した）・人が断っていない・同意の印がある。どれかが欠ければ送らない
        if (settled !== 'cloud' || declined || msg.consent !== true) throw Object.assign(new Error('cloud not agreed'), { code: 'cloud' });
        if (!track || (!ctx.config && !clients.cloud)) throw Object.assign(new Error('cloud unavailable'), { code: 'cloud' });
        const material = rows.flatMap(row => row.vid && track.audio.has(row.vid) ? [{ id: row.id, ...track.audio.get(row.vid) }] : []);
        if (!material.length) throw Object.assign(new Error('no audio'), { code: 'empty' });
        // 送るのは、PC の音（相手どうしを分ける）と、全員のときだけマイク
        fresh = await (clients.cloud ?? cloudVoices)(ctx.config, material, { sources: split === 'all' ? ['system', 'mic'] : ['system'], language, signal: abort.signal, log });
        info = { model: CLOUD_VOICE_MODEL, dim: CLOUD_DIM };
      } else {
        // 前に録った分の特徴と同じモデルで読む（置き場所が無ければ、この PC の中のモデル）
        info = given?.model === CLOUD_VOICE_MODEL && given.dim === CLOUD_DIM ? { model: CLOUD_VOICE_MODEL, dim: CLOUD_DIM }
          : { model: voiceprint?.model ?? VOICE_MODEL.id, dim: voiceprint?.dim ?? VOICE_MODEL.dim };
        for (const row of rows) { const voice = row.vid && track?.vectors.get(row.vid); if (voice) fresh.set(row.id, voice); }
      }
      // 特徴のファイルは録った PC にだけある。ほかの PC で分け直そうとしたら、ブロックの置き場所は変えずに断る（元の PC のファイルを孤児にしない）
      if (ref && voices && !fresh.size && !voices.has(ref)) throw Object.assign(new Error('voices are on another PC'), { code: 'elsewhere' });
      const known = ref && voices ? voices.read(ref, info) : new Map();
      for (const [rowId, voice] of fresh) known.set(rowId, voice);
      const plan = planSpeakers({ rows, voices: known, split, mic, pc });
      // 新しく取った特徴があるときだけ、新しい置き場所に書く（前のファイルは書き換えない。指されなくなれば整理で消える）。無ければ置き場所はそのまま
      let placed = ref && typeof given.model === 'string' && Number.isInteger(given.dim) ? { v: 1, model: given.model.slice(0, 80), dim: given.dim, ref } : null;
      if (voices && fresh.size && known.size) placed = { v: 1, ...info, ref: voices.write(info, known, new Set(rows.map(row => row.id)), owner) };
      track?.drop('diarized');   // 送るかが決まったので、音は捨てる
      if (cloud) settled = null; // 送るのは 1 回だけ
      log('notes.diarized', { rows: rows.length, voices: known.size, fresh: fresh.size, split, mic, cloud });
      if (!closed) send({ t: 'diarized', id, plan, voices: placed });
    } catch (error) {
      log('notes.diarize_failed', { code: error?.code ?? 'failed', status: error?.status ?? null });
      if (cloud) { track?.drop('failed'); settled = null; }   // 送り直す道は無いので、音は持ち続けない
      if (!closed) send({ t: 'diarize-error', id, code: ['cloud', 'empty', 'credit_exhausted', 'elsewhere'].includes(error?.code) ? error.code : 'failed' });
    } finally { diarizing = null; }
  }

  async function summarize(id, input) {
    if (typeof id !== 'string' || id.length > 64 || !input || typeof input !== 'object') return;
    // 要約だけの接続（transcribe:false）も費用がかかるので、1 つの接続の回数・同時の数・1 日の回数に上限を付ける
    if (summaries.size >= NOTES_SUMMARY_PARALLEL || summaryCount >= NOTES_SUMMARY_PER_CONNECTION
      || (await ctx.usage.today()).summaries >= NOTES_SUMMARY_PER_DAY) {
      log('notes.summary_limit', { count: summaryCount });
      if (!closed) send({ t: 'summary-error', id, code: 'limit' });
      return;
    }
    summaryCount++;
    ctx.usage.add({ summaries: 1 }).catch(() => {});
    const abort = new AbortController();
    summaries.set(id, abort);
    try {
      const make = clients.summarize ?? createSummary;
      const summary = await make(ctx.config, sanitize(input), { signal: abort.signal, log, now });
      if (!closed) send({ t: 'summary', id, summary });
    } catch (error) {
      log('notes.summary_failed', { code: error?.code ?? 'upstream' });
      if (!closed) send({ t: 'summary-error', id, code: ['short', 'empty', 'plus', 'parse'].includes(error?.code) ? error.code : 'upstream' });
    } finally { summaries.delete(id); }
  }

  function end() {
    if (closed) return;
    if (recording) {
      clearInterval(timer);
      ctx.usage.add({ notesSeconds: Math.max(0, (now() - lastTick) / 1000) }).catch(() => {});
      ctx.usage.flush?.().catch(() => {});
      recording = false;
    }
    closed = true;
    for (const stt of transcribers.values()) stt.close();
    for (const abort of summaries.values()) abort.abort();
    diarizing?.abort();
    clearTimeout(holdTimer);
    track?.close();
  }

  return {
    get active() { return started && !closed; },
    get recording() { return recording; },
    async onMessage(data, isBinary) {
      if (closed) return;
      if (isBinary) {
        if (!recording) return;
        const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.length);
        const source = CHANNELS[bytes[0]];
        if (!source || bytes.length < 3) return;
        transcribers.get(source)?.push(bytes.subarray(1));
        return;
      }
      if (data.length > MAX_JSON_BYTES) return;
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      switch (msg?.t) {
        case 'hello': if (!started && !ctx) await setup(msg).catch((e) => { log('notes.start_failed', { error: String(e?.message ?? e).slice(0, 200) }); if (!closed) { send({ t: 'error', code: 'start', fatal: true }); close(); } }); break;
        case 'stop': if (started) await stop(); break;
        case 'summarize': if (started) await summarize(msg.id, msg.input); break;
        case 'diarize': if (started) await diarize(msg); break;
        // 人が「送らない」と答えた。送るための音をすぐ捨てる
        case 'cloud-decline': clearTimeout(holdTimer); declined = true; track?.drop('declined'); break;
      }
    },
    close() { end(); },
    /** テスト・診断用 */
    get state() { return { recording, recordedMs }; },
  };
}

/** 画面から来た要約の材料を、決まった形・大きさに整える（知らない項目は捨てる） */
function sanitize(input) {
  const text = (value, max = 4000) => typeof value === 'string' ? value.slice(0, max) : '';
  const rows = (Array.isArray(input.rows) ? input.rows : []).slice(0, 8000).flatMap(row =>
    row && typeof row.id === 'string' && typeof row.text === 'string' && Number.isFinite(row.at)
      ? [{ id: row.id.slice(0, 40), at: Math.max(0, row.at), speaker: text(row.speaker, 32), text: text(row.text) }] : []);
  const names = Object.fromEntries(Object.entries(input.names && typeof input.names === 'object' ? input.names : {}).slice(0, 32)
    .map(([key, name]) => [key.slice(0, 32), text(name, 60)]));
  const memo = (Array.isArray(input.memo) ? input.memo : []).slice(0, 500).flatMap(row => typeof row?.text === 'string' ? [{ text: text(row.text),
    ...(typeof row.id === 'string' ? { id: row.id.slice(0, 40) } : {}), ...(Number.isFinite(row.at) ? { at: Math.max(0, row.at) } : {}) }] : []);
  return {
    rows, names, memo,
    language: /^[a-z]{2,3}$/.test(input.language) ? input.language : 'ja',
    format: ['auto', 'team', 'standup', 'sales', 'custom'].includes(input.format) ? input.format : 'auto',
    formatNote: text(input.formatNote, 500),
    durationMs: Number.isFinite(input.durationMs) ? input.durationMs : 0,
  };
}
