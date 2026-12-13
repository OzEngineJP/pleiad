// Cohere Transcribe 2.0（2B）を、同梱の speech.cpp v0.17.0 の worker で動かす聞き取りの部品（GPU のある PC だけ）。
// worker は JSON Lines（protocol 4）。1 回の読みは chunk の行（s16le の PCM）→ transcribe の行 → end（text）。要求は 1 つずつ。
// 使えないとき（GPU 無し・取得失敗・worker の死・読み込みの時間切れ）は、呼び側（stt-router.mjs）が Nano に切り替える。ここは通話を止めない。
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { spawnChild } from '../process.mjs';
import { ensureModelFiles, removeCorruptModelFiles } from './model-download.mjs';
import { childOptions } from './speech-gpu.mjs';
import { STT_2B_MODEL, STT_IDLE_MS } from './stt-model.mjs';

const SAMPLE_RATE = 16_000;
const PROTOCOL = 4;
const LOAD_MS = 120_000;      // ドライバー更新などでシェーダーを作り直すと約 30 秒。読み込みの上限
const REQUEST_MS = 5000;      // 1 回の読みの下限。上限は max(これ, 音の長さ)（3 秒の音が GPU で 0.12 秒。実時間より遅い GPU は使えないので Nano に替える）。progress が届く間は延ばす
const EXIT_MS = 3000;         // 入力を閉じて GPU を解放する猶予
const SEND_BYTES = 64 * 1024; // chunk の 1 行あたり
// Cohere Transcribe 2.0 が読む言語（speech.cpp）。ほかは自動判定に任せる
const LANGUAGES = new Set(['ar', 'de', 'el', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'vi', 'zh']);

const failure = code => Object.assign(new Error('Cohere 2B STT: ' + code), { code });
const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError', code: 'aborted' });

function connect(child, device, { loadMs, requestMs, exitMs }, onFailure) {
  const ready = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const queue = [];
  let current, timer, stopped = false, loading = true;
  function deadline(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => fail('timeout'), ms);
  }
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  function stop(code = 'stopped') {
    if (stopped) return closed.promise;
    stopped = true;
    clearTimeout(timer);
    const error = failure(code);
    ready.reject(error);
    if (current && !current.cancelled) send({ type: 'cancel', id: current.id });
    for (const job of [current, ...queue]) {
      if (!job) continue;
      job.detach();
      job.reject(job.signal?.aborted ? aborted() : error);
    }
    queue.length = 0;
    current = null;
    child.stdin.end();
    timer = setTimeout(() => child.kill('SIGKILL'), exitMs);
    return closed.promise;
  }
  function fail(code) {
    if (stopped) return;
    stop(code);
    onFailure(code);
  }
  ready.promise.catch(() => {});
  for (const stream of [child, child.stdin, lines]) stream.on('error', () => fail('worker'));
  child.once('close', () => {
    fail('exit');
    clearTimeout(timer);
    lines.close();
    closed.resolve();
  });

  function next() {
    if (stopped || current || !queue.length) return;
    current = queue.shift();
    deadline(current.limitMs);
    const { id, pcm, language } = current;
    let seq = 0;
    for (let at = 0; at < pcm.length; at += SEND_BYTES) {
      send({ type: 'chunk', id, seq: seq++, pcm: pcm.subarray(at, at + SEND_BYTES).toString('base64') });
    }
    send({ type: 'transcribe', id, sample_rate: SAMPLE_RATE, language });
  }
  function request(pcm, { signal, language }) {
    if (stopped) return Promise.reject(failure('stopped'));
    if (signal?.aborted) return Promise.reject(aborted());
    const limitMs = Math.max(requestMs, pcm.length / 2 / SAMPLE_RATE * 1000);
    const job = { ...Promise.withResolvers(), id: randomUUID(), pcm, language, signal, limitMs, detach: () => signal?.removeEventListener('abort', abort) };
    function abort() {
      job.reject(aborted());
      if (current === job) {
        // 終端が来るまで次を送らない
        job.cancelled = true;
        send({ type: 'cancel', id: job.id });
        deadline(job.limitMs);
      } else queue.splice(queue.indexOf(job), 1);
    }
    signal?.addEventListener('abort', abort, { once: true });
    queue.push(job);
    next();
    return job.promise;
  }

  function receive(msg) {
    if (loading) {
      const m = msg.model;
      if (msg.type === 'fatal') return fail(msg.error?.code === 'out_of_memory' ? 'memory' : 'load');
      if (msg.type !== 'ready' || msg.version !== '0.17.0' || msg.protocol !== PROTOCOL ||
          m?.task !== 'recognition' || m.device !== device) return fail('protocol');
      loading = false;
      clearTimeout(timer);
      ready.resolve();
      return;
    }
    const job = current;
    if (!job || msg.id !== job.id) return fail('protocol');
    if (msg.type === 'progress') { deadline(job.limitMs); return; }
    if (!['end', 'error', 'cancelled'].includes(msg.type)) return fail('protocol');
    job.detach();
    clearTimeout(timer);
    current = null;
    if (!job.cancelled) {
      if (msg.type === 'end' && typeof msg.text === 'string') job.resolve({ text: msg.text });
      else job.reject(failure('transcribe'));
    }
    next();
  }
  lines.on('line', line => {
    if (stopped) return;
    try { receive(JSON.parse(line)); }
    catch { fail('protocol'); }
  });
  deadline(loadMs);
  return { ready: ready.promise, request, stop };
}

/**
 * 2B の worker を 1 つ持つ。起こすのは begin（通話・録音の始まり）と start（設定で選ばれたとき）だけ。読み（transcribe）は起こさない。
 * 使えなかった理由は begin / start のたびに忘れて試し直す。しばらく使わなければ worker を止めて GPU のメモリーを放す。
 * @param {{ dataDir: string, executable: string, gpu: { probe: Function }, model?: typeof STT_2B_MODEL, spawnWorker?: Function, fetch?: typeof fetch, license?: URL|string, downloadStallMs?: number, loadMs?: number, requestMs?: number, exitMs?: number, idleMs?: number, log?: Function }} d
 */
export function createSpeechStt({
  dataDir, executable, gpu, model: spec = STT_2B_MODEL, spawnWorker = spawnChild, fetch = globalThis.fetch,
  license = new URL('../../LICENSE', import.meta.url), downloadStallMs, loadMs = LOAD_MS, requestMs = REQUEST_MS,
  exitMs = EXIT_MS, idleMs = STT_IDLE_MS, log = () => {},
}) {
  if (!path.isAbsolute(dataDir) || !path.isAbsolute(executable)) throw failure('path');
  const [weight] = spec.files;
  const dir = path.join(dataDir, 'voice-models', spec.dirName, weight.sha256);
  const model = path.join(dir, weight.file);
  let state = { phase: 'idle' }, starting, stopping, controller, worker, idleTimer, inUse = 0, closed = false;
  let release = Promise.resolve();

  const cached = () => fs.statSync(model, { throwIfNoEntry: false })?.size === weight.bytes;
  function idle() {
    clearTimeout(idleTimer);
    if (!worker || inUse || stopping) return;
    idleTimer = setTimeout(() => { log('voice.stt2b.idle', {}); void stop(); }, idleMs);
    idleTimer.unref?.();
  }
  async function checkGpu(signal, refresh) {
    const result = await gpu.probe({ refresh });
    signal.throwIfAborted();
    if (!result.supported) throw failure(result.reason);
    return result.device;
  }
  async function acquire(signal) {
    fs.mkdirSync(dir, { recursive: true });
    if (!cached()) {
      const { bavail, bsize } = fs.statfsSync(dir);
      if (bavail * bsize < weight.bytes) throw failure('space');
    }
    try { fs.copyFileSync(license, path.join(dir, 'LICENSE')); } catch { /* 開発の配置など、同梱の LICENSE が無いときは付けない */ }
    await ensureModelFiles({
      dir, files: spec.files, stallMs: downloadStallMs,
      fetch: (url, opts) => fetch(url, { ...opts, signal: AbortSignal.any([signal, opts.signal]) }),
      onProgress: ({ percent }) => { if (!signal.aborted) state = { phase: 'downloading', percent }; },
    });
  }
  async function launch(signal, refresh) {
    const started = Date.now();
    try {
      await release;
      signal.throwIfAborted();
      let device = await checkGpu(signal, refresh);
      const download = !cached();
      await acquire(signal);
      signal.throwIfAborted();
      state = { phase: 'loading' };
      if (download) device = await checkGpu(signal, true);   // 取り込みの間にドライバーや GPU が変わっていないか
      const child = spawnWorker(executable, ['worker', model, '--device', device, '--no-warmup'],
        { ...childOptions(), stdio: ['pipe', 'pipe', 'ignore'] });
      worker = connect(child, device, { loadMs, requestMs, exitMs }, reason => {
        clearTimeout(idleTimer);
        release = worker.stop();
        worker = null;
        state = { phase: 'failed', reason };
        log('voice.stt2b.unavailable', { code: reason });
      });
      await worker.ready;
      signal.throwIfAborted();
      if (!worker) throw failure(state.reason);
      state = { phase: 'ready' };
      log('voice.stt2b.ready', { loadMs: Date.now() - started, device });
      idle();
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      let reason = error.code === 'ENOSPC' ? 'space' : error.code;
      // 読み込み失敗時だけ大きなファイルを再検査（壊れていたら消す。取り直しは次の begin）
      if (state.phase === 'failed' && ['load', 'exit'].includes(reason)) {
        await release;
        if (await removeCorruptModelFiles(dir, spec.files)) reason = 'checksum';
      }
      signal.throwIfAborted();
      state = { phase: 'failed', reason: reason || 'download' };
      log('voice.stt2b.unavailable', { code: state.reason });
      throw failure(state.reason);
    }
  }
  /** 取得と読み込みを始める（もう始まっていれば同じものを返す）。refresh は GPU を見直す（設定の保存・再試行） */
  function start({ refresh = false } = {}) {
    if (closed) return Promise.reject(failure('stopped'));
    if (stopping) return stopping.then(() => start({ refresh }));
    if (starting) return starting;
    if (worker) { idle(); return Promise.resolve(); }
    clearTimeout(idleTimer);
    controller = new AbortController();
    state = { phase: 'checking' };
    starting = launch(controller.signal, refresh).finally(() => { starting = null; });
    return starting;
  }
  function stop() {
    if (stopping) return stopping;
    clearTimeout(idleTimer);
    state = { phase: 'stopping' };
    controller?.abort(failure('stopped'));
    if (worker) release = worker.stop();
    worker = null;
    stopping = Promise.allSettled([starting, release]).then(() => {
      state = { phase: 'idle' };
      stopping = null;
    });
    return stopping;
  }

  return {
    id: spec.id,
    probe: options => gpu.probe(options),
    get ready() { return state.phase === 'ready' && !!worker; },
    get failure() { return state.phase === 'failed' ? state.reason : null; },
    status: () => ({ ...state, preparing: ['checking', 'downloading', 'loading'].includes(state.phase), downloadBytes: cached() ? 0 : weight.bytes }),
    start,
    /** 新しい通話・録音の始まり。前の失敗を忘れて、裏で用意する。通話は待たない */
    begin() {
      if (closed) return;
      if (state.phase === 'failed') state = { phase: 'idle' };
      void start().catch(() => {});
    },
    stop,
    async close() { closed = true; await stop(); },
    /** pcm は 16 kHz・16 bit・mono。用意ができていなければ not-ready で投げる（起こさない） */
    async transcribe(pcm, { signal, language = 'ja' } = {}) {
      if (state.phase !== 'ready' || !worker) throw failure('not-ready');
      const started = Date.now();
      const bytes = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength - (pcm.byteLength % 2));
      const lang = LANGUAGES.has(language) ? language : 'auto';
      clearTimeout(idleTimer);
      inUse++;
      try {
        const { text } = bytes.length ? await worker.request(bytes, { signal, language: lang }) : { text: '' };
        return { text, model: spec.id, tookMs: Date.now() - started, audioMs: Math.floor(bytes.length / 32) };
      } finally { inUse--; idle(); }
    },
  };
}
