// 聞き取り（STT）。Cohere Transcribe 2 Nano を、伸びていく発話の音を頭から読み直して使う。
// 直近 2 回の読みで一致した頭を「確定した途中の文字」、残りを「仮の文字」にし、画面へは 2 つをつないだ途中の文字を出す。
// 無音で区切ったら、その発話全体をもう 1 回読んだ結果を確定にする。外の聞き取り（OpenRouter）へは音を出さない。
import { durationMsOfS16, rmsOfS16 } from './pcm.mjs';

export const SAMPLE_RATE = 16000;
export const MIN_VOICED_MS = 200;             // 咳・物音だけの短い音は発話にしない
export const PREROLL_MS = 300;                // 声の頭を欠かさないため、直前の無音を残す
export const TAIL_COVER_MS = 200;             // 語尾を欠かさないため、発話の行の終わりに残す無音
export const STT_STEP_MS = 400;               // 速い PC での読み直しの間
export const STT_ADAPTIVE_IDLE_MS = 160;      // 遅い PC では、1 回の読みにかかった時間 + この間だけ空ける
export const DEFAULT_CUT = Object.freeze({ endSilenceMs: 600, maxUtteranceMs: 30_000, stepMs: STT_STEP_MS });
const MAX_AUDIO_MS = 35_000;                  // Cohere Transcribe の 1 回の上限を超えない
const STALL_FINISH_MS = 1500;                 // 音の到着が止まったままなら、いまの発話を終わらせる
const VOICED_THRESHOLD = 0.012;

/** 聞き取りの文字として意味があるか（句読点・空白だけは雑音） */
export function meaningful(text) {
  return /[\p{L}\p{N}]/u.test(String(text ?? ''));
}

/** 一致を見るための正規化（大小・濁点の結合の違いは捨てる） */
function charsOf(text) {
  return Array.from(String(text ?? '').normalize('NFKC'));
}
function commonPrefix(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}
function joinParts(committed, tentative) {
  return `${committed}${tentative}`.replace(/^\s+/, '');
}

/**
 * 1 本の音の聞き取り。client.transcribe(pcm, kind, { signal, language, onStatus }) は、
 * { text, model, tookMs, queueMs, inferMs, words } を返す。kind は 'stream'（読み直し）か 'final'（区切り）。
 * 出来事: speaking / busy / partial / final / drop / error / status。既存の画面との形を保つ。
 */
export function createTranscriber({ client, emit: emitRaw, language = 'ja', cut = {}, keepPcm = false, now = Date.now, log = () => {} }) {
  const endSilenceMs = cut.endSilenceMs ?? DEFAULT_CUT.endSilenceMs;
  const maxUtteranceMs = Math.min(cut.maxUtteranceMs ?? DEFAULT_CUT.maxUtteranceMs, MAX_AUDIO_MS);
  const stepMs = cut.stepMs ?? DEFAULT_CUT.stepMs;
  const emit = (event) => { try { emitRaw?.(event); } catch (error) { log('voice.stt.emit_failed', { type: event.type, error: String(error).slice(0, 100) }); } };

  let streamMs = 0;
  let preroll = [], prerollMs = 0, prerollEnd = 0;
  let utt = null, nextId = 0, closed = false, discardedUpTo = 0;
  let speakingOn = false, busyOn = false, busyLast = 0;
  let stallTimer = null, statusShown = '';
  const finals = new Map();       // utt -> 出す出来事（話した順に出す）
  let nextFinal = 1, unfinished = 0;
  const running = new Set();      // drain が待つ読み
  const controllers = new Map();  // utt -> AbortController

  function updateSpeaking() {
    const on = !!utt && utt.voicedMs >= MIN_VOICED_MS && utt.id > discardedUpTo;
    if (on !== speakingOn) { speakingOn = on; emit({ type: 'speaking', on }); }
  }
  function updateBusy() {
    const on = (!!utt && utt.id > discardedUpTo) || unfinished > 0;
    if (on !== busyOn || (on && busyLast !== nextId)) {
      busyOn = on; busyLast = nextId;
      emit({ type: 'busy', on, last: nextId });
    }
  }
  function reportStatus(status) {
    const key = `${status.status}:${status.reason ?? ''}:${status.percent ?? ''}`;
    if (key === statusShown) return;
    statusShown = key;
    emit({ type: 'status', ...status });
  }
  // 新しい通話・録音の始まり。前に使えなかった理由で、ここから先の読みを止めない。モデルの用意も、最初の読みを待たずに裏で始める
  client.begin?.({ language, onStatus: (status) => { if (!closed) reportStatus(status); } });
  function pcmOf(u) {
    return Buffer.concat(u.chunks.map(c => Buffer.from(c.pcm.buffer, c.pcm.byteOffset, c.pcm.byteLength)));
  }
  function trimAudio(u) {
    // この Nano は語の時刻を返さないので、確定した分を音から切れない。常に発話全体を読み直す。
    return pcmOf(u);
  }

  function makeUtterance() {
    const startAbs = Math.max(0, prerollEnd - prerollMs);
    return {
      id: ++nextId, startAbs, lastVoiceAbs: startAbs, endAbs: null, reason: null,
      chunks: preroll.map(c => ({ ...c })), totalMs: prerollMs, voicedMs: 0, silenceMs: 0,
      committed: '', prevRead: null, prevNoTime: null, lastFull: null, lastReadEndAbs: 0,
      reading: false, finishing: false, timer: null, lastDurationMs: 0, lastReadAt: 0, readEndAbs: 0, partial: '', failedReads: 0, lastVoiceAt: now(),
    };
  }

  function schedule(u) {
    if (closed || u !== utt || u.finishing || u.reading || u.voicedMs < MIN_VOICED_MS) return;
    clearTimeout(u.timer);
    const base = u.lastDurationMs ? Math.max(stepMs, u.lastDurationMs + STT_ADAPTIVE_IDLE_MS) : stepMs;
    const waitMs = Math.max(0, u.lastReadAt + base - now());
    u.timer = setTimeout(() => void read(u, 'stream'), waitMs);
    u.timer.unref?.();
  }

  async function read(u, kind) {
    if (closed || (kind === 'stream' && u !== utt) || u.id <= discardedUpTo) return null;
    if (kind === 'final' && u.reading) return null;   // 終わりの読みは、走っている途中の読みの後に改めて掛ける
    u.reading = true;
    u.lastReadAt = now();
    clearTimeout(u.timer);
    const controller = new AbortController();
    controllers.set(u.id, controller);
    const pcm = trimAudio(u);
    const readEndAbs = streamMs;   // 読む音の端。推論の間に音が伸びても、伸びた分は届いていない
    const promise = Promise.resolve().then(() => client.transcribe(pcm, kind, {
      signal: controller.signal, language, onStatus: reportStatus,
    }));
    u.current = promise.then(() => {}, () => {});
    running.add(promise);
    try {
      const result = await promise;
      u.reading = false;
      controllers.delete(u.id);
      if (controller.signal.aborted || u.id <= discardedUpTo) return null;
      u.failedReads = 0;
      if (statusShown.startsWith('unavailable') || statusShown.startsWith('downloading')) reportStatus({ status: 'ready' });   // 読めなかった後に読めたら、「使えません」の一行を消す
      u.lastDurationMs = Math.max(1, result.totalMs ?? result.tookMs ?? result.inferMs ?? 0);
      u.readEndAbs = readEndAbs;
      applyRead(u, result, kind);
      return result;
    } catch (error) {
      u.reading = false;
      controllers.delete(u.id);
      if (controller.signal.aborted || u.id <= discardedUpTo) return null;
      if (kind === 'final') finishFailed(u, error);
      else {
        u.failedReads++;
        reportStatus({ status: 'unavailable', reason: error?.code ?? 'infer' });
        log('voice.stt.read_failed', { utt: u.id, error: String(error?.message ?? error).slice(0, 120) });
        schedule(u);
      }
      return null;
    } finally {
      running.delete(promise);
    }
  }

  function applyRead(u, result, kind) {
    const full = String(result.text ?? '').trim();
    const nowChars = charsOf(full);
    if (kind === 'final') {
      completeFinal(u, result, full);
      return;
    }
    // 語の時刻が無いので、直近 2 回の全文どうしの一致した頭を確定の途中の文字にする。
    let committed = u.committed, tentative = full;
    if (u.prevNoTime) {
      const n = commonPrefix(u.prevNoTime, nowChars);
      const agreed = nowChars.slice(0, n).join('');
      if (agreed.length > committed.length && agreed.startsWith(committed)) committed = agreed;
      // 文頭の表記が変わると、直近 2 回の一致が固定した頭より長くても、その分はまだ仮の文字。
      tentative = nowChars.slice(charsOf(committed).length).join('');
    }
    u.committed = committed;
    u.prevRead = full;
    u.prevNoTime = nowChars;
    u.lastFull = full;
    u.lastReadEndAbs = u.readEndAbs;
    const text = joinParts(committed, tentative);
    if (!u.finishing && text && text !== u.partial && u.id > discardedUpTo) {
      u.partial = text;
      emit({ type: 'partial', utt: u.id, text, startMs: Math.round(u.startAbs) });
    }
    schedule(u);
  }

  function finalTextOf(u) {
    // 最後の読みが発話の終わりまで届いていれば再利用する（同じ音をすぐ読み直さない）
    if (!u.lastFull) return null;
    const need = u.endAbs ?? u.lastVoiceAbs;
    return u.lastReadEndAbs + 250 >= need ? u.lastFull : null;
  }

  function endUtterance(u, reason) {
    if (!u || u.finishing) return;
    u.finishing = true;
    u.endAbs = Math.min(streamMs, u.lastVoiceAbs + TAIL_COVER_MS);
    u.reason = reason;
    if (u === utt) utt = null;
    clearTimeout(u.timer);
    updateSpeaking();
    if (u.voicedMs < MIN_VOICED_MS) {
      unfinished++;
      storeFinal(u, { type: 'drop', utt: u.id, voicedMs: Math.round(u.voicedMs) });
      return;
    }
    unfinished++;
    updateBusy();
    const reused = finalTextOf(u);
    if (reused !== null) completeFinal(u, { text: reused, model: client.model ?? 'local', tookMs: 0 }, reused);
    else void finishWhenIdle(u);
  }

  async function finishWhenIdle(u) {
    while (!closed && u.reading && u.id > discardedUpTo) await u.current;   // 走っている読みが終わるのを待つ
    if (closed || u.id <= discardedUpTo) return;
    await read(u, 'final');
  }

  function completeFinal(u, result, full) {
    const endAbs = u.endAbs ?? u.lastVoiceAbs;
    const text = String(full ?? '').trim();
    if (!meaningful(text)) {
      storeFinal(u, { type: 'drop', utt: u.id, voicedMs: Math.round(u.voicedMs) });
      return;
    }
    storeFinal(u, {
      type: 'final', utt: u.id, text,
      startMs: Math.round(u.startAbs), endMs: Math.round(endAbs), audioMs: Math.round(endAbs - u.startAbs), voicedMs: Math.round(u.voicedMs),
      reason: u.reason, speechEndToFinalMs: Math.max(0, Math.round(now() - u.lastVoiceAt)),   // 最後に声のあったフレームを受けた時刻から（無音の待ち 600ms も入る）
      model: result.model ?? client.model ?? 'local', tookMs: result.tookMs ?? null, queueMs: result.queueMs ?? null, inferMs: result.inferMs ?? null,
      degraded: false,
      ...(keepPcm ? { pcm: pcmOf(u) } : {}),
    });
  }

  function finishFailed(u, error) {
    log('voice.stt.final_failed', { utt: u.id, code: error?.code ?? 'infer', error: String(error?.message ?? error).slice(0, 120) });
    reportStatus({ status: 'unavailable', reason: error?.code ?? 'infer' });
    if (meaningful(u.committed)) {
      const endAbs = u.endAbs ?? u.lastVoiceAbs;
      storeFinal(u, {
        type: 'final', utt: u.id, text: u.committed, startMs: Math.round(u.startAbs), endMs: Math.round(endAbs),
        audioMs: Math.round(endAbs - u.startAbs), voicedMs: Math.round(u.voicedMs), reason: u.reason,
        model: client.model ?? 'local', degraded: true,
        ...(keepPcm ? { pcm: pcmOf(u) } : {}),
      });
    } else {
      storeFinal(u, { type: 'error', code: 'stt', utt: u.id, reason: error?.code ?? 'infer', status: error?.status ?? null, kind: error?.kind ?? 'local' });
    }
  }

  function storeFinal(u, event) {
    finals.set(u.id, event);
    flushFinals();
  }
  function flushFinals() {
    while (finals.has(nextFinal)) {
      const event = finals.get(nextFinal);
      finals.delete(nextFinal);
      unfinished--;
      if (nextFinal > discardedUpTo) emit(event);
      nextFinal++;
    }
    updateBusy();
  }

  function armStall() {
    clearTimeout(stallTimer);
    if (!utt) return;
    stallTimer = setTimeout(() => { if (utt) endUtterance(utt, 'stall'); }, STALL_FINISH_MS);
    stallTimer.unref?.();
  }

  return {
    get speaking() { return !!utt; },
    push(frame) {
      if (closed || !frame?.length) return;
      const ms = durationMsOfS16(frame, SAMPLE_RATE);
      const start = streamMs;
      streamMs += ms;
      const voiced = rmsOfS16(frame) >= VOICED_THRESHOLD;
      if (!utt) {
        if (!voiced) {
          preroll.push({ pcm: Uint8Array.from(frame), start, ms });
          prerollMs += ms; prerollEnd = streamMs;
          while (preroll.length && prerollMs - preroll[0].ms >= PREROLL_MS) prerollMs -= preroll.shift().ms;
          return;
        }
        utt = makeUtterance();
        if (utt.id <= discardedUpTo) { utt = null; preroll = []; prerollMs = 0; return; }
      }
      const u = utt;
      u.chunks.push({ pcm: Uint8Array.from(frame), start, ms });
      u.totalMs += ms;
      if (voiced) { u.voicedMs += ms; u.silenceMs = 0; u.lastVoiceAbs = streamMs; u.lastVoiceAt = now(); }
      else u.silenceMs += ms;
      updateSpeaking();
      updateBusy();
      if (u.voicedMs >= MIN_VOICED_MS) schedule(u);
      if (u.voicedMs >= MIN_VOICED_MS && u.silenceMs >= endSilenceMs) endUtterance(u, 'silence');
      else if (u.totalMs >= maxUtteranceMs) endUtterance(u, 'max');
      armStall();
    },
    finish() {
      if (utt) endUtterance(utt, 'finish');
    },
    discard() {
      discardedUpTo = nextId;
      if (utt) { clearTimeout(utt.timer); utt = null; }
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      finals.clear();
      unfinished = 0;
      nextFinal = Math.max(nextFinal, nextId + 1);
      updateSpeaking();
      updateBusy();
    },
    async drain() { while (running.size || unfinished) await Promise.race([Promise.allSettled([...running]), new Promise(resolve => setTimeout(resolve, 20))]); },   // wait: 確定の出来事が無いので、読みと確定が片付くまで短く見る（終了処理と試験だけが呼ぶ）
    close() {
      closed = true;
      clearTimeout(stallTimer);
      if (utt) clearTimeout(utt.timer);
      utt = null;
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      updateSpeaking();
      updateBusy();
    },
  };
}
