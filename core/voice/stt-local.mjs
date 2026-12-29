// Cohere Transcribe 2 Nano を、この PC の中で動かす聞き取りの部品。OpenRouter へは音を出さない。
// モデル（約 460 MB・メモリー約 1.1 GB）は子プロセス 1 つに読み、通話・チャンネルの通話・ノートテイカーの 2 本を 1 列で順に処理する。
// 読み直しが重なっても列の外では並ばない。しばらく使わなければ子を止め、モデルをメモリーから放す。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnChild } from '../process.mjs';
import { ensureModelFiles, removeCorruptModelFiles } from './model-download.mjs';
import { STT_IDLE_MS, STT_MODEL, STT_THREADS } from './stt-model.mjs';

const LOAD_LIMIT_MS = 15_000;                 // int4 Nano の読み込みの目安。遅すぎる PC では重ねない
const RETRY_AFTER_MS = 10 * 60_000;           // 使えなかったら、同じ通話・録音の中ではしばらく試し直さない（新しく始めたときは begin で試し直す）
const SHERPA_MODULE = 'sherpa-onnx-node';
const RUNNER = new URL('./stt-worker.mjs', import.meta.url);
const fail = (code, message) => Object.assign(new Error(message), { code });

function runnerEnv(env = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) if (/^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LANG|LC_ALL|PLEIAD_STT_REPLY_FILE|PLEIAD_STT_CALL_LOG|PLEIAD_STT_OPEN_DELAY_MS)$/i.test(key)) out[key] = value;
  if (process.versions.electron) out.ELECTRON_RUN_AS_NODE = '1';
  return out;
}

/** 子へ頼みごとを 1 つずつ送る口（voiceprint.mjs と同じ形） */
function startRunner({ runner, onExit }) {
  const child = spawnChild(process.execPath, [runner instanceof URL ? fileURLToPath(runner) : runner], {
    env: runnerEnv(), serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
  });
  const pending = new Map();
  let seq = 0, alive = true, killedFor = null;
  child.on('message', (message) => {
    const wait = pending.get(message?.id);
    if (!wait) return;
    pending.delete(message.id);
    clearTimeout(wait.timer);
    if (message.t === 'ok') wait.resolve(message);
    else wait.reject(fail(wait.code, String(message.error ?? 'failed')));
  });
  const died = (code, signal) => {
    if (!alive) return;
    alive = false;
    for (const wait of pending.values()) { clearTimeout(wait.timer); wait.reject(fail(killedFor ?? 'crash', `stt runner exited (${code ?? signal})`)); }
    pending.clear();
    onExit({ code, signal, ...(killedFor ? { reason: killedFor } : {}) });
  };
  child.on('exit', died);
  child.on('error', () => died(null, 'error'));
  return {
    language: null,
    get alive() { return alive; },
    get busy() { return pending.size > 0; },
    call(t, body, { limitMs, code = 'load' } = {}) {
      if (!alive) return Promise.reject(fail('crash', 'stt runner is not running'));
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = limitMs ? setTimeout(() => {
          pending.delete(id);
          killedFor ??= code;
          reject(fail(code, `stt ${t} timed out`));
          child.kill();
        }, limitMs) : null;
        timer?.unref?.();
        pending.set(id, { resolve, reject, timer, code });
        child.send({ t, id, ...body });
      });
    },
    async stop() {
      if (!alive) return;
      try { child.send({ t: 'shutdown', id: ++seq }); } catch { /* すでに居ない */ }
      child.kill();
    },
  };
}

/**
 * 共有の聞き取り。transcribe の順番は部品の中で直列にし、別々の接続が同時に頼んでも推論を重ねない。
 * 言語が変わったときは子を起こし直す（Cohere Transcribe は言語を読み込み時に決める。'auto' は無い）。
 * @param {{ dir: string, download?: boolean, model?: typeof STT_MODEL, threads?: number, idleMs?: number, fetch?: typeof fetch, module?: string, runner?: URL|string, log?: Function, now?: () => number }} d
 */
export function createLocalStt({ dir, download = true, model = STT_MODEL, threads = STT_THREADS, idleMs = STT_IDLE_MS, fetch: fetchImpl, module = SHERPA_MODULE, runner = RUNNER, log = () => {}, now = Date.now }) {
  const modelDir = path.join(dir, model.dirName ?? model.id);
  let downloading = null;
  let child = null, preparing = null, failedAt = 0, failure = null, idleTimer = null, tail = Promise.resolve(), closed = false;

  const markFailed = (code, error) => { failure = code; failedAt = now(); log('voice.stt.unavailable', { code, error: String(error?.message ?? error).slice(0, 200) }); };
  function idle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (child && !child.busy) { void child.stop(); child = null; log('voice.stt.idle', {}); } }, idleMs);
    idleTimer.unref?.();
  }

  async function prepare(language, report) {
    if (child?.alive && child.language === language) return child;
    if (child) { await child.stop(); child = null; }
    if (failure && now() - failedAt < RETRY_AFTER_MS) throw fail(failure, 'stt is unavailable');
    // ディスクからの読み込み（約 2 秒）では何も知らせない。待っている間の声は捨てず、読めるようになってから読む。
    // 取り込み（ダウンロード）が要るときだけ downloading と進み具合（%）を知らせる
    preparing ??= (async () => {
      const started = now();
      const made = startRunner({ runner, onExit: ({ code, signal, reason }) => {
        if (child !== made) return;
        child = null;
        markFailed(reason ?? 'crash', `exited (${code ?? signal})`);
      } });
      let loading = false;
      try {
        await made.call('probe', { module }, { limitMs: LOAD_LIMIT_MS });
        const files = await ensureModelFiles({ dir: modelDir, download, files: model.files, fetch: fetchImpl, log, onProgress: ({ percent }) => {
          downloading = { status: 'downloading', percent };
          report?.(downloading);
        } });
        const opening = now();
        loading = true;
        await made.call('open', { dir: files, language, threads }, { limitMs: LOAD_LIMIT_MS });
        loading = false;
        made.language = language;
        log('voice.stt.ready', { loadMs: now() - opening, totalMs: now() - started, threads });
        return made;
      } catch (error) {
        await made.stop();
        if (loading) await removeCorruptModelFiles(modelDir, model.files);
        markFailed(error?.code ?? 'load', error);
        throw error;
      }
    })().finally(() => { preparing = null; downloading = null; });
    child = await preparing;
    failure = null;
    report?.({ status: 'ready' });
    return child;
  }

  /** 列で待つ間に止められた読み（discard・通話の終了）は、推論にも読み込みにも進まず捨てる */
  const dropIfAborted = (job) => { if (job.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError', code: 'aborted' }); };

  async function run(job) {
    dropIfAborted(job);
    const started = now();
    const use = await prepare(job.language, job.report);
    dropIfAborted(job);
    const queuedMs = started - job.enqueuedAt;
    const inferStarted = now();
    const copy = new Uint8Array(job.pcm.buffer, job.pcm.byteOffset, job.pcm.byteLength).slice();
    const result = await use.call('transcribe', { pcm: copy }, {});
    dropIfAborted(job);
    idle();
    return {
      text: result.text ?? '', model: model.id, tookMs: now() - started, queueMs: queuedMs, inferMs: result.inferMs ?? now() - inferStarted,
      cpuMs: result.cpuMs ?? null, audioMs: Math.floor(copy.byteLength / 32), words: [],
    };
  }

  const api = {
    model: model.id,
    get state() { return child?.alive ? 'ready' : preparing ? 'loading' : failure ? 'unavailable' : 'idle'; },
    get failure() { return failure; },
    /**
     * 新しい通話・録音の始まり。前に使えなかった理由を忘れて、準備からやり直せるようにする（同じ通話の中の読みのたびには試し直さない）。
     * language を渡されたら、最初の読みを待たずに裏でモデルの用意（取り込み・読み込み）を始める。読みと同じ列に並べるので、
     * 同時に読みが来ても用意は 1 回で済む（用意ができていれば、列の中で何もせずに通る）。
     * 取り込みを知らせたあとは、open まで終われば ready を、取れなければ unavailable を onStatus で知らせる。
     */
    begin({ language, onStatus } = {}) {
      failure = null; failedAt = 0;
      if (closed || !language) return;
      // 取り込みに途中から加わる録音は、先に並んだ推論を待たず、同じ準備の完了・失敗を受け取る。
      const unavailable = (error) => {
        if (!closed && error?.code !== 'closed') onStatus?.({ status: 'unavailable', reason: error?.code ?? 'load' });
      };
      if (downloading) {
        const pending = preparing;
        onStatus?.(downloading);
        pending.then(() => { if (!closed) onStatus?.({ status: 'ready' }); }, unavailable);
        return;
      }
      const lang = language === 'auto' ? 'ja' : language;
      const warmed = tail.then(async () => {
        if (closed) return;
        try {
          if (child?.alive && child.language === lang) onStatus?.({ status: 'ready' });
          else await prepare(lang, onStatus);
          idle();   // 話さないまま終わる通話でも、子とモデルは使わなくなって一定時間で放す
        } catch (error) {
          unavailable(error);
        }
      });
      tail = warmed.catch(() => {});
    },
    /** 1 回の読み。kind は今の呼び側との形を合わせるためだけ（'stream' と 'final' で同じ Nano） */
    transcribe(pcm, kind = 'stream', { signal, language = 'ja', onStatus } = {}) {
      if (closed) return Promise.reject(fail('closed', 'stt is closed'));
      if (signal?.aborted) return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError', code: 'aborted' }));
      const job = { pcm, kind, signal, language: language === 'auto' ? 'ja' : language, report: onStatus, enqueuedAt: now() };
      const out = tail.then(() => run(job));
      tail = out.catch(() => {});
      return out;
    },
    async close() {
      closed = true;
      clearTimeout(idleTimer);
      await tail.catch(() => {});
      await child?.stop();
      child = null;
    },
  };
  return api;
}
