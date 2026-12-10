// ノートテイカーの 1 接続（/voice-ws?mode=notes）。ページのノートテイカー。
// 通話（session.mjs）と同じ聞き取り（設定 › 聞き取りのモデル・予備）を、マイクと PC の音の 2 本で別々に回し、確定した行を画面へ返す。
// 読み上げ・エージェントの出来事は無い。片（途中の文字）と投機は送らない（会議は長く、聞き取りの費用が倍になるため。行は区切るたびに確定で出る）。
//
// 上り（画面 → ホスト）
//   { t: 'hello', language, transcribe }   language = 'auto' か言語の符号。transcribe: false は要約だけ使う接続（録らない）
//   バイナリ  [チャンネル(1 バイト: 0 = マイク、1 = PC の音)][16kHz s16le モノラル]
//   { t: 'stop' }                          録るのを終える。話している途中の分も確定させ、出そろったら stopped
//   { t: 'summarize', id, input }          要約を作る（core/notetaker/summary.mjs の input）
// 下り（ホスト → 画面）
//   ready { limits: { sessionMinutes, dailyMinutes, usedTodaySeconds }, transcribe }
//   speaking { source, on } / row { source, startMs, endMs, text } / stopped / limit { reason: 'session'|'daily' }
//   summary { id, summary } / summary-error { id, code: 'short'|'empty'|'plus'|'upstream'|'parse' }
//   error { code, fatal?, kind?, status? }（聞き取りの失敗は kind と HTTP の status だけ。本文は渡さない）
import { createSttClient, createTranscriber } from './stt.mjs';
import { DEFAULT_CUT } from './cutter.mjs';
import { languageOf } from './settings.mjs';
import { createSummary } from '../notetaker/summary.mjs';

/** 1 回に録れる長さ（分）と 1 日（この PC の日付）に録れる長さ（分）。費用の安全弁 */
export const NOTES_SESSION_MINUTES = 180;
export const NOTES_DAILY_MINUTES = 360;
/** 要約の回数の上限: 1 つの接続・同時・1 日（この PC の日付）。作り直しを続けても費用が青天井にならない安全弁 */
export const NOTES_SUMMARY_PER_CONNECTION = 10;
export const NOTES_SUMMARY_PARALLEL = 1;
export const NOTES_SUMMARY_PER_DAY = 60;
export const CHANNELS = Object.freeze(['mic', 'system']);
/** 会議の区切り: 息継ぎで行が割れないよう無音を長めに待ち、片と投機は使わない */
export const NOTES_CUT = Object.freeze({ ...DEFAULT_CUT, endSilenceMs: 900, speculativeSilenceMs: 0, pieces: null });
const TICK_MS = 5000;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const FATAL_UPSTREAM = new Set(['credit_exhausted', 'not_plus', 'account_disabled']);

/**
 * @param {object} d
 * @param {(o: object) => void} d.send
 * @param {() => void} d.close
 * @param {() => Promise<{ settings: object, config: object|null, uiLang: string, usage: object, todayNotesSeconds: number, startError?: object }>} d.hello
 * @param {{ stt?: object, summarize?: Function }} [d.clients]  テスト用の差し替え
 */
export function createNotesSession({ send, close, hello, log = () => {}, now = Date.now, clients = {}, tickMs = TICK_MS }) {
  let ctx = null;
  let started = false, closed = false, recording = false, stopping = null;
  const transcribers = new Map();   // 'mic' | 'system' -> transcriber
  let recordedMs = 0, lastTick = 0, timer = null;
  const summaries = new Map();      // id -> AbortController
  let summaryCount = 0;

  const onStt = (source) => (ev) => {
    if (closed) return;
    switch (ev.type) {
      case 'speaking': send({ t: 'speaking', source, on: ev.on }); break;
      case 'final':
        if (!Number.isFinite(ev.startMs) || !Number.isFinite(ev.endMs)) break;
        send({ t: 'row', source, startMs: Math.round(ev.startMs), endMs: Math.round(ev.endMs), text: ev.text });
        break;
      case 'error':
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
    const language = typeof msg.language === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(msg.language) ? msg.language.split('-')[0] : languageOf(settings, uiLang);
    if (transcribe) {
      // 2 本は別々に区切る（話し手の境目で行が割れる）。モデルの混み具合（429 の冷まし）は 1 本の送り手で分け合う
      const client = clients.stt ?? createSttClient({ config: ctx.config, model: settings.sttModel, fallbackModel: settings.sttFallbackModel, language, now, log,
        onSeconds: (sttSeconds) => { usage.add({ sttSeconds }).catch(() => {}); } });
      for (const source of CHANNELS) transcribers.set(source, createTranscriber({ client, language, cut: NOTES_CUT, now, log, emit: onStt(source) }));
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
      if (!closed) send({ t: 'stopped' });
    })();
    return stopping;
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
  const memo = (Array.isArray(input.memo) ? input.memo : []).slice(0, 500).flatMap(row => typeof row?.text === 'string' ? [{ text: text(row.text) }] : []);
  return {
    rows, names, memo,
    language: /^[a-z]{2,3}$/.test(input.language) ? input.language : 'ja',
    format: ['auto', 'team', 'standup', 'sales', 'custom'].includes(input.format) ? input.format : 'auto',
    formatNote: text(input.formatNote, 500),
    durationMs: Number.isFinite(input.durationMs) ? input.durationMs : 0,
  };
}
