// ノートテイカー 1 つぶんの動き: 録り始める → 行が届くたびに記録へ足す → 止める → 要約を作る。画面（Notetaker.tsx）は状態を見て出すだけ。
// 録っている間の記録（transcript）はここが持つ（行が続けて届いても、書き込みの戻りを待たずに足せる）。ページの本文へは write で attrs の差分を渡す。
// 部品（接続・録音）は差し替えられる（試験用。ふだんは web/voice/notes-link.mjs・recorder.mjs）。
import { addRow, defaultSpeaker, emptyTranscript, MIN_SUMMARY_MS, SPLITS, speakerKeys } from '../../../../core/notetaker/record.mjs';
import { applyPlan, planSpeakers } from '../../../../core/notetaker/diarize.mjs';
import { createNotesLink, CHANNELS } from '../../../voice/notes-link.mjs';
import { createRecorder, systemAudioAvailable } from './recorder.mjs';

const STOP_WAIT_MS = 20_000;      // 「止めた」の返事を待つ上限（出そろわなくても、届いた分で終える）
const SUMMARY_WAIT_MS = 120_000;  // 要約の返事を待つ上限
const SPLIT_WAIT_MS = 180_000;    // 話者を分ける返事を待つ上限（OpenRouter へ送るときは数十秒かかる）
const FORGET_WAIT_MS = 5_000;     // 声の特徴を消す返事を待つ上限
const SPLIT_KEY = 'pleiad.notetaker.split';

/** 最後に選んだ「話者を分ける」（新しいブロックの既定。⑩）。この PC のこのブラウザーにだけ覚える */
export function lastSplit(storage = globalThis.localStorage) {
  try { const value = storage?.getItem(SPLIT_KEY); return SPLITS.includes(value) ? value : 'them'; } catch { return 'them'; }
}
/** ブロックの今の「話者を分ける」。決めていなければ、録った後なら 相手だけ（この機能より前の記録）、まだ録っていなければ最後に選んだもの */
export const splitOf = (attrs, storage) => attrs?.split ?? (attrs?.transcript?.rows?.length ? 'them' : lastSplit(storage));
export function rememberSplit(split, storage = globalThis.localStorage) {
  try { if (SPLITS.includes(split)) storage?.setItem(SPLIT_KEY, split); } catch { /* 覚えられなくても動く */ }
}

/**
 * ノートテイカーのブロックを消すとき、その声の特徴も消す。複製したブロックは同じ置き場所を指すので、ほかに指すブロックが残るなら消さない
 * @param {{ blocks: { type?: string, attrs?: Record<string, any> }[], blockId: string, token: string }} d
 */
export function forgetBlockVoices({ blocks, blockId, token, ...rest }) {
  const block = blocks.find(item => item.attrs?.blockId === blockId);
  const ref = block?.type === 'notetaker' ? block.attrs?.voices?.ref : undefined;
  if (typeof ref !== 'string' || blocks.some(item => item !== block && item.type === 'notetaker' && item.attrs?.voices?.ref === ref)) return undefined;
  return forgetVoices({ ref, token, ...rest });
}

/**
 * 声の特徴の置き場所を消す（文字起こしを消した・ブロックを消した。⑫）。消せなくても投げない
 * @param {{ ref: string, token: string, makeLink?: typeof createNotesLink, setTimer?: typeof setTimeout }} d
 */
export async function forgetVoices({ ref, token, makeLink = createNotesLink, setTimer = setTimeout }) {
  if (typeof ref !== 'string' || !ref) return;
  let done = () => {};
  const finished = new Promise(resolve => { done = resolve; setTimer(resolve, FORGET_WAIT_MS); });
  const link = makeLink({ token, onJson: msg => { if (msg?.t === 'voices-deleted') done(undefined); }, onClose: () => done(undefined) });
  try { await link.connect(); link.send({ t: 'voices-delete', ref }); await finished; }
  catch { /* 繋がらなければ消せない（次に消す機会は無い。特徴は数だけで、音ではない） */ }
  finally { link.close(); }
}
const FLUSH_MS = 15_000;         // 届いた行をページの本文へまとめて書く間隔
const FLUSH_ROWS = 20;            // これだけ行がたまったら間隔を待たずに書く
const QUEUE_FRAMES = 60;         // 接続の準備が整うまでに溜める音の枠（約 5 秒）

/**
 * @typedef {{ phase: 'idle' | 'starting' | 'recording' | 'stopping', summary: 'idle' | 'working' | 'error', summaryError: string | null,
 *   error: { code: string, kind?: string | null, status?: number | null } | null, system: 'on' | 'lost' | 'off', level: number,
 *   speaking: { mic: boolean, system: boolean }, limit: 'session' | 'daily' | null, startedAt: number | null,
 *   splitting: 'all' | 'mic' | null, consent: boolean, splitError: string | null }} NotetakerState
 *   splitting = 話者を分けている途中（all = 止めた後に全部の行、mic = ⋯ で選び直してマイクの行だけ）。consent = OpenRouter へ送って分けるかを聞いている
 */

/**
 * @param {object} d
 * @param {() => any} d.attrs  今のブロックの attrs
 * @param {(patch: Record<string, unknown>, key?: string) => void} d.write  attrs の差分を書く（null はその項目を消す）
 * @param {string} d.token
 * @param {(transcript: object, key: string) => string} d.nameOf  話し手の鍵 → 表示の名前（要約へ渡す）
 * @param {() => string} d.uiLanguage  言語が auto のときに使う画面の言語
 * @param {(state: NotetakerState) => void} d.onState
 */
export function createNotetaker({ attrs, write, token, nameOf, uiLanguage, onState, now = Date.now,
  makeLink = createNotesLink, makeRecorder = createRecorder, systemAvailable = systemAudioAvailable, setTimer = setTimeout, clearTimer = clearTimeout }) {
  /** @type {NotetakerState} */
  let state = { phase: 'idle', summary: 'idle', summaryError: null, error: null, system: 'off', level: 0, speaking: { mic: false, system: false }, limit: null, startedAt: null,
    splitting: null, consent: false, splitError: null };
  let link = null, recorder = null, transcript = null, baseMs = 0, startedClock = 0, language = 'ja', rowSeq = 0;
  let justRecorded = null;   // 止めた直後に書いた記録と長さ（画面の attrs が追いつくまでの間、要約はこれから作る）
  let ready = null, readyReject = null, stopped = null, summaryWait = null, queue = [], disposed = false, sessionId = 0;
  let vids = new Map();      // 行の id → ホストの声の印（この録音の行だけ。数はホストが持つ）
  let oldRows = new Set();   // この録音より前からある行の id
  let consentAnswer = null;  // OpenRouter へ送るかの答えを待つ
  const pending = new Map(); // 話者を分ける返事を待つ id → { resolve, reject }

  const publish = (patch) => { state = { ...state, ...patch }; if (!disposed) onState(state); };
  // 記録（transcript）は 1 つの属性なので、書くたびに全体が書き直される。行ごとに書くと、長い会議で更新の合計が行数の 2 乗で増える
  // （2,000 行で約 334 MB）。15 秒ごと・20 行たまるごとにまとめて書き、止めたとき・離れるときは finish の最後の書き込みが残りを書き切る
  let unwritten = 0, flushTimer = null;
  const clearFlush = () => { if (flushTimer !== null) { clearTimer(flushTimer); flushTimer = null; } };
  const flushRows = () => { clearFlush(); if (!unwritten || !transcript) return; unwritten = 0; write({ transcript }, 'notetaker:transcript'); };
  const patchRecording = () => {
    unwritten++;
    if (unwritten >= FLUSH_ROWS) { flushRows(); return; }
    flushTimer ??= setTimer(flushRows, FLUSH_MS);
  };

  function onJson(msg) {
    switch (msg?.t) {
      case 'ready': language = msg.language ?? language; ready?.(msg); break;
      case 'speaking': if (msg.source === 'mic' || msg.source === 'system') publish({ speaking: { ...state.speaking, [msg.source]: Boolean(msg.on) } }); break;
      case 'row': addTextRow(msg); break;
      case 'stopped': stopped?.(msg.voice); break;
      case 'limit': publish({ limit: msg.reason === 'daily' ? 'daily' : 'session' }); void stop(); break;
      case 'summary': summaryWait?.resolve(msg); break;
      case 'summary-error': summaryWait?.reject(msg.code); break;
      case 'diarized': pending.get(msg.id)?.resolve(msg); break;
      case 'diarize-error': pending.get(msg.id)?.reject(String(msg.code ?? 'failed')); break;
      case 'error': onError(msg); break;
    }
  }

  function addTextRow({ source, startMs, endMs, text, vid }) {
    if (!transcript || typeof text !== 'string' || !text.trim() || !['mic', 'system'].includes(source)) return;
    const at = baseMs + Math.max(0, startMs), end = baseMs + Math.max(startMs, endMs);
    const id = `r${now().toString(36)}-${(rowSeq++).toString(36)}`;
    transcript = addRow(transcript, { id, at, end, source, speaker: defaultSpeaker(source), text: text.trim() });
    if (typeof vid === 'string') vids.set(id, vid);
    patchRecording();
  }

  function onError(msg) {
    // 致命でない聞き取りの失敗は、録るのを続けたまま知らせる。致命的なもの（鍵なし・上限・残高なし）は終える
    publish({ error: { code: String(msg.code ?? 'start'), kind: msg.kind ?? null, status: msg.status ?? null } });
    if (msg.fatal) { readyReject?.(new Error(msg.code)); if (state.phase === 'recording') void finish(false); }
  }

  function onClose() {
    link = null;
    readyReject?.(new Error('closed'));
    summaryWait?.reject('upstream');
    for (const wait of pending.values()) wait.reject('upstream');
    consentAnswer?.(false);
    if (state.phase === 'recording') { publish({ error: { code: 'lost' } }); void finish(false); }
    else if (state.phase === 'stopping') stopped?.();
  }

  const waitFor = (ms) => new Promise((resolve) => { const timer = setTimer(resolve, ms); stopped = (voice) => { clearTimer(timer); resolve(voice); }; });

  function connect(transcribe) {
    return new Promise((resolve, reject) => {
      ready = resolve; readyReject = reject;
      link = makeLink({ token, onJson, onClose });
      link.connect().then(() => link?.send({ t: 'hello', language: attrs().language ?? 'auto', transcribe })).catch(reject);
    }).finally(() => { ready = null; readyReject = null; });
  }

  /** 録り始める（押した操作の中で呼ぶ。マイクの許可・音の取り込みはここで始まる） */
  async function start() {
    if (state.phase !== 'idle' || state.summary === 'working') return;
    const session = ++sessionId;
    const current = attrs();
    transcript = current.transcript ?? emptyTranscript();
    baseMs = current.durationMs ?? 0;
    queue = []; rowSeq = 0; unwritten = 0; clearFlush();
    vids = new Map(); oldRows = new Set(transcript.rows.map(row => row.id));
    publish({ phase: 'starting', error: null, summaryError: null, splitError: null, limit: null, level: 0, speaking: { mic: false, system: false }, system: 'off' });
    let connected = false;
    recorder = makeRecorder({
      onFrame: (channel, pcm) => { if (connected) link?.sendAudio(CHANNELS[channel], pcm); else if (queue.length < QUEUE_FRAMES) queue.push([channel, pcm]); },
      onLevel: (level) => { if (state.phase === 'recording') publish({ level: Math.min(1, level * 4) }); },
      onSystemLost: () => publish({ system: 'lost' }),
    });
    try {
      // 録音（許可の窓）と接続を同時に始める。接続できるまでの音は溜めて、出そろったら送る
      const [started] = await Promise.all([recorder.start({ system: systemAvailable() }), connect(true)]);
      if (session !== sessionId || disposed) return;
      connected = true;
      for (const [channel, pcm] of queue) link?.sendAudio(CHANNELS[channel], pcm);
      queue = [];
      startedClock = now();
      write({ transcript, startedAt: current.startedAt ?? new Date(startedClock).toISOString(), endedAt: null }, 'notetaker:start');
      publish({ phase: 'recording', system: started.system, startedAt: startedClock });
    } catch (error) {
      await recorder?.stop();
      recorder = null;
      link?.close(); link = null;
      if (session !== sessionId) return;
      // 許可が無い・機器が無いは録音の理由（CaptureError.reason）、それ以外は接続・サーバー側の理由（onError が入れた code を残す）
      const reason = error?.reason;
      publish({ phase: 'idle', error: state.error ?? { code: reason ?? 'start' } });
    }
  }

  /** 録るのを止めて、要約を作る */
  async function stop() {
    if (state.phase !== 'recording') return;
    const voice = await finish(true);
    await splitAfterStop(voice);
    await summarize();
  }

  /** 録るのを終えて、届いた分を記録に残す。keepLink = このあと同じ接続で要約を作る。返すのはホストの声の特徴の様子（stopped の voice） */
  async function finish(keepLink) {
    if (state.phase !== 'recording') return undefined;
    const wasRecording = true;
    let voice;
    publish({ phase: 'stopping', level: 0, speaking: { mic: false, system: false } });
    await recorder?.stop();
    recorder = null;
    if (link && wasRecording) {
      const wait = waitFor(STOP_WAIT_MS);
      link.send({ t: 'stop' });
      voice = await wait;   // 話している途中の分が確定して、届き終わるまで
    }
    if (wasRecording) {
      clearFlush(); unwritten = 0;   // 残りはこの書き込みに全部入る
      const duration = baseMs + Math.max(0, now() - startedClock);
      write({ transcript, endedAt: new Date(now()).toISOString(), durationMs: Math.round(duration) }, 'notetaker:stop');
      // 画面の attrs は書いた直後にはまだ古い。止めた直後の要約は、いま書いた分から作る（summarize の終わりで捨てる）
      justRecorded = { transcript, durationMs: Math.round(duration) };
    }
    publish({ phase: 'idle', startedAt: null });
    if (!keepLink) { justRecorded = null; link?.close(); link = null; }
    return voice;
  }

  /** ホストに話者を分けてもらう（返事は当てる案と置き場所） */
  function askSplit(body) {
    const id = `d${now().toString(36)}-${(rowSeq++).toString(36)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimer(() => { pending.delete(id); reject('failed'); }, SPLIT_WAIT_MS);
      pending.set(id, {
        resolve: (msg) => { clearTimer(timer); pending.delete(id); resolve(msg); },
        reject: (code) => { clearTimer(timer); pending.delete(id); reject(code); },
      });
      link.send({ t: 'diarize', id, ...body });
    });
  }

  const splitRows = (record, ids = vids) => record.rows.map(row => ({ id: row.id, source: row.source, speaker: row.speaker, ...(oldRows.has(row.id) ? { old: true } : {}), ...(ids.has(row.id) ? { vid: ids.get(row.id) } : {}) }));

  /**
   * 止めた直後に話者を分ける（⑧・⑩・⑪）。voice = ホストの様子: ok = PC の中で分けられる、cloud = 追いつかなかったので OpenRouter へ送るかを聞く、
   * none・無し = 分けない（行は既定の 自分・相手 のまま）
   */
  async function splitAfterStop(voice) {
    if (!link || !justRecorded || !vids.size || (voice !== 'ok' && voice !== 'cloud')) return;
    const current = attrs();
    const split = current.split ?? (oldRows.size ? 'them' : lastSplit());   // 録り始めたときの splitOf（いまの記録にはもう行がある）
    let cloud = false;
    if (voice === 'cloud') {
      publish({ consent: true });
      cloud = await new Promise(resolve => { consentAnswer = resolve; });
      consentAnswer = null;
      publish({ consent: false });
      if (!cloud || !link || disposed) return;
    }
    publish({ splitting: 'all', splitError: null });
    try {
      const reply = await askSplit({ split, rows: splitRows(justRecorded.transcript), mic: 'keep', pc: true, voices: current.voices ?? null, cloud });
      if (disposed) return;
      const next = applyPlan(justRecorded.transcript, reply.plan);
      transcript = next;
      justRecorded = { ...justRecorded, transcript: next };
      write({ transcript: next, voices: reply.voices ?? null, ...(current.split ? {} : { split }) }, 'notetaker:split');
      publish({ splitting: null });
    } catch (code) {
      // 分けられなくても、記録は既定の 自分・相手 のまま残っている
      publish({ splitting: null, splitError: typeof code === 'string' ? code : 'failed' });
    }
  }

  /** OpenRouter へ送って分けるかの答え（同意のカード） */
  function answerConsent(yes) { consentAnswer?.(Boolean(yes)); }

  /**
   * ⋯ の「話者を分ける」を変える（⑩・⑫）。相手だけ = マイクの行を全部「自分」に戻す（その場で当てる）。
   * 全員 = 残しておいた声の特徴でマイクの行を分け直す（音は残していないので、特徴が無ければ次に録る分から）
   */
  async function resplit(split) {
    if (!SPLITS.includes(split) || state.phase !== 'idle' || state.splitting || state.summary === 'working') return;
    rememberSplit(split);
    const current = attrs();
    const record = current.transcript;
    if (splitOf(current) === split) { if (!current.split) write({ split }, 'notetaker:split'); return; }
    if (!record?.rows?.length) { write({ split }, 'notetaker:split'); return; }
    if (split === 'them' || !current.voices) {
      const plan = split === 'them' ? planSpeakers({ rows: splitRows(record, new Map()), voices: new Map(), split, mic: 'fresh', pc: false }) : null;
      write({ split, ...(plan ? { transcript: applyPlan(record, plan) } : {}) }, 'notetaker:split');
      return;
    }
    publish({ splitting: 'mic', splitError: null });
    oldRows = new Set(record.rows.map(row => row.id));
    try {
      if (!link) await connect(false);
      const reply = await askSplit({ split, rows: splitRows(record, new Map()), mic: 'fresh', pc: false, voices: current.voices });
      if (disposed) return;
      // 待っている間に人が名前を変えたかもしれないので、今の記録に当てる
      const latest = attrs().transcript ?? record;
      write({ split, transcript: applyPlan(latest, reply.plan), voices: reply.voices ?? null }, 'notetaker:split');
      publish({ splitting: null });
    } catch (code) {
      publish({ splitting: null, splitError: typeof code === 'string' ? code : 'failed' });
    } finally {
      if (state.summary !== 'working') { link?.close(); link = null; }
    }
  }

  /** 要約の材料（行・名前・メモ・長さ）。短すぎる・空なら null */
  function summaryInput() {
    const current = attrs();
    const record = justRecorded?.transcript ?? (transcript && state.phase !== 'idle' ? transcript : current.transcript);
    const rows = record?.rows ?? [];
    const durationMs = justRecorded?.durationMs ?? current.durationMs ?? 0;
    if (!rows.length) return { error: 'empty' };
    if (durationMs < MIN_SUMMARY_MS) return { error: 'short' };
    const lang = current.language && current.language !== 'auto' ? current.language : uiLanguage();
    return { input: {
      rows: rows.map(({ id, at, speaker, text }) => ({ id, at, speaker, text })),
      names: Object.fromEntries(speakerKeys(record).map((key) => [key, nameOf(record, key)])),
      memo: (current.memo ?? []).map(({ text }) => ({ text })),
      language: lang.split('-')[0], format: current.format ?? 'auto', formatNote: current.formatNote ?? '', durationMs,
    } };
  }

  /** 要約を（作り直しも）作る。止めた直後・⋯ の「作り直す」から。行が無い・短すぎるときは作らず、理由を状態に残す */
  async function summarize() {
    if (state.summary === 'working' || state.phase !== 'idle') return;
    const { input, error } = summaryInput();
    if (!input) { justRecorded = null; publish({ summary: 'error', summaryError: error }); return; }
    publish({ summary: 'working', summaryError: null });
    try {
      if (!link) await connect(false);
      const id = `s${now().toString(36)}`;
      const reply = await new Promise((resolve, reject) => {
        const timer = setTimer(() => reject('upstream'), SUMMARY_WAIT_MS);
        summaryWait = { resolve: (msg) => { clearTimer(timer); resolve(msg); }, reject: (code) => { clearTimer(timer); reject(code); } };
        link.send({ t: 'summarize', id, input });
      });
      write({ summary: reply.summary }, 'notetaker:summary');
      publish({ summary: 'idle', summaryError: null });
    } catch (code) {
      publish({ summary: 'error', summaryError: typeof code === 'string' ? code : 'upstream' });
    } finally {
      justRecorded = null;
      summaryWait = null;
      link?.close(); link = null;
    }
  }

  /** ブロックを外す・ページを離れるとき。録っていれば止めて、届いた分までを残す（要約は作らない） */
  async function dispose() {
    consentAnswer?.(false);
    if (state.phase === 'recording') await finish(false);
    flushRows();   // 止めている途中でも、書いていない分があれば残す
    disposed = true; sessionId++;
    await recorder?.stop();
    link?.close(); link = null;
  }

  return { start, stop, summarize, resplit, answerConsent, dispose, get state() { return state; }, MIN_SUMMARY_MS };
}
