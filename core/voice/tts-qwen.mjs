// speech.cpp v0.17.0 の worker をホストごとに 1 個共有する。
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { ensureModelFiles, fileDigest } from './model-download.mjs';
import { createLeadingSilenceTrimmer } from './pcm.mjs';
import { STT_IDLE_MS } from './stt-model.mjs';
import { QWEN_FILES, QWEN_MODEL } from './tts-model.mjs';

const SAMPLE_RATE = 24_000;
const PROTOCOL = 4;
const PROBE_MS = 5000; // 一覧取得はモデルを読まない。ドライバーの応答待ちで設定を止めない。
const PREPARE_MS = 120_000; // ドライバー更新などでシェーダーを作り直すと約 30 秒。読み込みと準備発話それぞれの上限。
const STALL_MS = 30_000; // 通常は最初の音まで最長約 3.4 秒。長文でも音が届く間は続ける。
const EXIT_MS = 3000; // 入力を閉じて GPU を解放する猶予。更新を無期限に待たせない。
const LOW_MEMORY = 3 * 1024 ** 3; // Windows の実測増分 2419 MiB に余裕を見た目安。選択は妨げない。
const run = promisify(execFile);

function failure(code) {
  return Object.assign(new Error('Qwen TTS: ' + code), { code });
}

function childOptions() {
  const env = {};
  // ドライバーがシェーダーのキャッシュを再利用できるようにする。認証情報は引き継がない。
  for (const key of ['SystemRoot', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { env, shell: false, windowsHide: true };
}

async function enumerate(executable) {
  const { stdout } = await run(executable, ['devices', '--json'], { ...childOptions(), timeout: PROBE_MS });
  return JSON.parse(stdout).devices;
}

async function detect(executable, platform, arch, devices) {
  const windows = platform === 'win32' && arch === 'x64';
  const mac = platform === 'darwin' && arch === 'arm64';
  if (!windows && !mac) return { supported: false, reason: 'platform' };
  try {
    const candidates = (await devices(executable)).filter(d => windows
      ? d.kind === 'gpu' && /^Vulkan\d+$/.test(d.name) && /\bNVIDIA\b/i.test(d.description)
      : ['gpu', 'igpu'].includes(d.kind) && /^MTL\d+$/.test(d.name));
    const best = candidates.sort((a, b) => (b.memory_free ?? 0) - (a.memory_free ?? 0))[0];
    if (!best) return { supported: false, reason: 'no-gpu' };
    return { supported: true, device: best.name, lowMemory: windows && best.memory_free < LOW_MEMORY };
  } catch {
    return { supported: false, reason: 'probe' };
  }
}

// 1 行ごとに検査する。Node の Base64 復元は不正な文字も読み飛ばすので往復で照合する。
function audioStream({ onChunk, text, signal }) {
  const trimmer = createLeadingSilenceTrimmer(SAMPLE_RATE);
  const start = Date.now();
  let seq = 0, samples = 0, bytes = 0, firstChunkMs = null;
  function emit(data) {
    if (!data.length || signal?.aborted) return;
    firstChunkMs ??= Date.now() - start;
    bytes += data.length;
    onChunk(data);
  }
  return {
    chunk(msg) {
      if (msg.seq !== seq++ || typeof msg.pcm !== 'string') throw failure('protocol');
      const pcm = Buffer.from(msg.pcm, 'base64');
      if (!pcm.length || pcm.length % 2 || pcm.toString('base64') !== msg.pcm) throw failure('protocol');
      samples += pcm.length / 2;
      emit(trimmer.push(pcm));
    },
    finish(msg) {
      if (msg.stop !== 'complete' || !samples || msg.samples !== samples) throw failure('incomplete');
      emit(trimmer.finish());
      return { firstChunkMs, tookMs: Date.now() - start, audioMs: Math.round(bytes / 2 / SAMPLE_RATE * 1000), bytes, chars: text.length };
    },
  };
}

function connect(child, device, { prepareMs, stallMs, exitMs }, onFailure) {
  const ready = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const queue = [];
  let current, timer, stopped = false, loading = true;
  function deadline(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => fail('timeout'), ms);
  }
  function send(message) {
    child.stdin.write(JSON.stringify(message) + '\n');
  }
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
      job.reject(error);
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
    current.audio = audioStream(current);
    deadline(current.warming ? prepareMs : stallMs);
    const { id, text, voice, language } = current;
    send({ type: 'synthesize', id, text, voice, language, seed: 1 });
  }
  function request(text, { signal, voice = 'ono_anna', language = 'ja', onChunk }, warming = false) {
    if (stopped) return Promise.reject(failure('stopped'));
    if (signal?.aborted) return Promise.reject(signal.reason);
    const job = { ...Promise.withResolvers(), id: randomUUID(), text, voice, language, signal, onChunk, warming,
      detach: () => signal?.removeEventListener('abort', abort) };
    function abort() {
      job.reject(signal.reason);
      if (current === job) {
        // 終端が来るまで次を送らない。中止後の音で期限も延ばさない。
        job.cancelled = true;
        send({ type: 'cancel', id: job.id });
        deadline(stallMs);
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
          m?.name !== QWEN_MODEL || m.weight_type !== 'Q8_0' || m.device !== device ||
          m.task !== 'synthesis' || m.sample_rate !== SAMPLE_RATE) return fail('protocol');
      loading = false;
      clearTimeout(timer);
      ready.resolve();
      return;
    }
    const job = current;
    if (!job || msg.id !== job.id) return fail('protocol');
    if (msg.type === 'progress') return;
    if (msg.type === 'chunk') {
      if (job.cancelled) return;
      if (!job.warming) deadline(stallMs);
      job.audio.chunk(msg);
      return;
    }
    if (!job.cancelled && msg.type === 'end') job.resolve(job.audio.finish(msg));
    else if (!job.cancelled || !['cancelled', 'end', 'error'].includes(msg.type)) return fail('synthesis');
    job.detach();
    clearTimeout(timer);
    current = null;
    next();
  }
  lines.on('line', line => {
    if (stopped) return;
    try { receive(JSON.parse(line)); }
    catch (e) { fail(e.code === 'incomplete' ? 'incomplete' : 'protocol'); }
  });
  deadline(prepareMs);
  return { ready: ready.promise, request, stop };
}

// install は新規取得後に一度だけ準備して終了。通話開始時の warmup は準備後も聞き取りと同じ時間だけ待機。
// 発話ごとの自動起動はしない。設定の解除・ホスト終了では stop を待つ。
export function createQwenTts({
  dataDir, executable, platform = process.platform, arch = process.arch,
  devices = enumerate, spawnWorker = spawn, files = QWEN_FILES, fetch = globalThis.fetch,
  license = new URL('../../LICENSE', import.meta.url), stallMs, downloadStallMs,
  prepareMs = PREPARE_MS, exitMs = EXIT_MS, idleMs = STT_IDLE_MS,
}) {
  if (!path.isAbsolute(dataDir) || !path.isAbsolute(executable)) throw failure('path');
  const [weight] = files;
  const dir = path.join(dataDir, 'voice-models', 'qwen3-tts-1.7b', weight.sha256);
  const model = path.join(dir, weight.file);
  let state = { phase: 'idle' }, gpu, probing, starting, warming, stopping, controller, worker;
  let release = Promise.resolve();
  let corrupt = false;
  let idleTimer, inUse = 0, forCall = false, needsWarmup = false;

  function idle() {
    clearTimeout(idleTimer);
    if (!worker || inUse || stopping) return;
    idleTimer = setTimeout(stop, idleMs);
    idleTimer.unref();
  }

  function probe({ refresh = false } = {}) {
    if (probing) return probing;
    if (gpu && !refresh) return Promise.resolve(gpu);
    probing = detect(executable, platform, arch, devices).then(value => {
      probing = null;
      gpu = value;
      return value;
    });
    return probing;
  }
  async function checkGpu(signal) {
    const result = await probe({ refresh: true });
    signal.throwIfAborted();
    if (!result.supported) throw failure(result.reason);
    return result.device;
  }
  function cached() {
    return fs.statSync(model, { throwIfNoEntry: false })?.size === weight.bytes;
  }
  async function acquire(signal) {
    fs.mkdirSync(dir, { recursive: true });
    if (!cached() || corrupt) {
      needsWarmup = true;
      const { bavail, bsize } = fs.statfsSync(dir);
      if (bavail * bsize < weight.bytes) throw failure('space');
    }
    fs.copyFileSync(license, path.join(dir, 'LICENSE'));
    if (corrupt) {
      fs.rmSync(model, { force: true });
      corrupt = false;
    }
    await ensureModelFiles({
      dir, files, stallMs: downloadStallMs,
      fetch: (url, opts) => fetch(url, { ...opts, signal: AbortSignal.any([signal, opts.signal]) }),
      onProgress: ({ percent }) => { if (!signal.aborted) state = { phase: 'downloading', percent }; },
    });
  }
  async function launch(signal) {
    try {
      await release;
      signal.throwIfAborted();
      await checkGpu(signal);
      await acquire(signal);
      signal.throwIfAborted();
      state = { phase: 'loading' };
      const device = await checkGpu(signal);
      const child = spawnWorker(executable, ['worker', model, '--device', device, '--no-warmup'],
        { ...childOptions(), stdio: ['pipe', 'pipe', 'ignore'] });
      worker = connect(child, device, { prepareMs, stallMs: stallMs ?? STALL_MS, exitMs }, reason => {
        clearTimeout(idleTimer);
        release = worker.stop();
        worker = null;
        state = { phase: 'failed', reason };
      });
      await worker.ready;
      signal.throwIfAborted();
      if (!worker) throw failure(state.reason);
      state = { phase: 'loaded' };
      if (!warming) idle();
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      let reason = error.code === 'ENOSPC' ? 'space' : error.code;
      // 読み込み失敗時だけ大きなファイルを再検査。再取得は次の明示的な起動まで待つ。
      if (state.phase === 'failed' && ['load', 'exit'].includes(reason)) {
        await release;
        corrupt = await fileDigest(model).then(hash => hash !== weight.sha256, () => false);
        if (corrupt) reason = 'checksum';
      }
      signal.throwIfAborted();
      state = { phase: 'failed', reason: reason || 'download' };
      throw failure(state.reason);
    }
  }
  function start() {
    if (stopping) return Promise.reject(failure('stopped'));
    if (starting) return starting;
    if (worker) return Promise.resolve();
    controller = new AbortController();
    state = { phase: 'checking' };
    starting = launch(controller.signal).finally(() => { starting = null; });
    return starting;
  }
  function prepare(call) {
    if (stopping) return Promise.reject(failure('stopped'));
    if (warming) {
      if (call) forCall = true;
      return warming;
    }
    if (state.phase === 'ready') {
      if (call) idle();
      return Promise.resolve();
    }
    if (!call && !starting && state.phase !== 'failed' && cached() && !corrupt && !needsWarmup) return Promise.resolve();
    forCall = call;
    clearTimeout(idleTimer);
    warming = start().then(async () => {
      controller.signal.throwIfAborted();
      state = { phase: 'warming' };
      await worker.request('準備ができました。', { onChunk() {} }, true); // i18n-ignore: 合成の準備専用で、画面に表示せず音声も再生しない
      controller.signal.throwIfAborted();
      if (!worker) throw failure(state.reason);
      needsWarmup = false;
      if (forCall) {
        state = { phase: 'ready' };
        idle();
      } else {
        // 通話と重ならなかった初回準備。終了を待つ間も「準備中」のままにする。
        release = worker.stop();
        worker = null;
        await release;
        controller.signal.throwIfAborted();
        state = { phase: 'idle' };
      }
    }).finally(() => { warming = null; });
    return warming;
  }
  function warmup() {
    // 初回準備の終了処理に入った直後の着信では、解放を待ってから改めて起こす。
    if (warming && !worker && state.phase === 'warming') return warming.then(warmup);
    return prepare(true);
  }
  function stop() {
    if (stopping) return stopping;
    clearTimeout(idleTimer);
    forCall = false;
    state = { phase: 'stopping' };
    controller?.abort(failure('stopped'));
    if (worker) release = worker.stop();
    worker = null;
    stopping = Promise.allSettled([starting, warming, release, probing]).then(() => {
      state = { phase: 'idle' };
      stopping = null;
    });
    return stopping;
  }
  return {
    probe, start, install: () => prepare(false), warmup, stop, sampleRate: SAMPLE_RATE,
    status: () => ({ ...state, preparing: ['checking', 'downloading', 'loading', 'warming'].includes(state.phase),
      gpu: gpu && { ...gpu }, downloadBytes: corrupt || !cached() ? weight.bytes : 0 }),
    async synthesize(text, options) {
      if (state.phase !== 'ready') throw failure('not-ready');
      clearTimeout(idleTimer);
      inUse++;
      try { return await worker.request(text, options); }
      finally { inUse--; idle(); }
    },
  };
}
