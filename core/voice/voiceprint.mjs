// 声の特徴（話者の埋め込み）を、この PC の中で取る。ノートテイカーの「話者を分ける」（core/notetaker/diarize.mjs がまとめる）。
// 中身は sherpa-onnx-node（N-API・Apache-2.0）と 3D-Speaker の CAM++（campplus。192 個の数）。音は外へ出さない。
// モデルのファイル（約 28 MB）はリポジトリに入れず、初めて使うときに決まった出どころから取り、sha256 を確かめてからデータの場所に置く。
//
// 使えないとき（モデルを取れない・確かめが合わない・部品を読めない・読み込みが 10 秒を超える）は unavailable になり、
// 呼ぶ側（notes-session.mjs）は、同意があるときだけ OpenRouter で分ける（notes-cloud.mjs）。
// 部品は子プロセス（voiceprint-runner.mjs）で動かす。onnxruntime の中で落ちても、サーバーは落ちない（同じプロセスの worker_threads では、
// ネイティブの部品の abort・メモリーの読み違いでプロセスごと落ちるので、別のプロセスにした）。
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnChild } from '../process.mjs';
import { unit } from '../notetaker/diarize.mjs';

export const VOICE_MODEL = Object.freeze({
  id: 'campplus-zh-en-16k-advanced',
  file: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
  // k2-fsa/sherpa-onnx のリリースの添付（タグ名の綴りは出どころのまま）
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
  sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b',
  maxBytes: 64 * 1024 * 1024,
  dim: 192,
});
export const LOAD_LIMIT_MS = 10_000;          // 部品とモデルの読み込みがこれを超えたら使わない（遅すぎる PC）
const DOWNLOAD_LIMIT_MS = 180_000;            // 取り込みの上限（遅い回線でも 28 MB は取れる長さ）
const RETRY_AFTER_MS = 10 * 60_000;           // 使えなかったら、しばらくは試し直さない
const EMBED_LIMIT_MS = 30_000;                // 1 行の特徴取りがこれを超えたら固まったとみなす（子は止める）
const IDLE_MS = 5 * 60_000;                   // 使わない間は子を止める（モデルを読んだままメモリーを持たない）
const SHERPA_MODULE = 'sherpa-onnx-node';
const RUNNER = new URL('./voiceprint-runner.mjs', import.meta.url);

/** ファイルの sha256（16 進） */
async function fileDigest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** モデルを取り込む（もう置いてあり、確かめが合えば取らない）。置いた場所を返す */
export async function ensureModel({ dir, model = VOICE_MODEL, fetch: fetchImpl = globalThis.fetch, log = () => {} }) {
  const destination = path.join(dir, model.file);
  if (fs.existsSync(destination)) {
    if (await fileDigest(destination) === model.sha256) return destination;
    fs.rmSync(destination, { force: true });   // 壊れている・別の版。取り直す
  }
  fs.mkdirSync(dir, { recursive: true });
  const pending = path.join(dir, `.${randomUUID()}.part`);
  const started = Date.now();
  try {
    const response = await fetchImpl(model.url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_LIMIT_MS) });
    if (!response.ok || !response.body) throw Object.assign(new Error(`model download failed: ${response.status}`), { code: 'download' });
    const hash = createHash('sha256');
    const out = fs.createWriteStream(pending, { flags: 'wx' });
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > model.maxBytes) throw Object.assign(new Error('model too large'), { code: 'download' });
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise(resolve => out.once('drain', resolve));
      }
    } finally { await new Promise(resolve => out.end(resolve)); }
    if (hash.digest('hex') !== model.sha256) throw Object.assign(new Error('model checksum mismatch'), { code: 'checksum' });
    fs.renameSync(pending, destination);
    log('voiceprint.model_ready', { ms: Date.now() - started, bytes: size });
    return destination;
  } finally { fs.rmSync(pending, { force: true }); }
}

const fail = (code, message) => Object.assign(new Error(message), { code });

/** 子へ渡す環境変数（キーなどの秘密は渡さない。部品の DLL を探す道と一時フォルダーだけ） */
function runnerEnv(env = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) if (/^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LANG|LC_ALL)$/i.test(key)) out[key] = value;
  // Electron の中（開発時の utilityProcess）から起こすときは、同じ実行ファイルを Node として使う（core/holder/client.mjs と同じ）
  if (process.versions.electron) out.ELECTRON_RUN_AS_NODE = '1';
  return out;
}

/**
 * 子プロセス（voiceprint-runner.mjs）を起こし、頼みごとを 1 つずつ送る口。子が死んだら、待っている頼みはすべて code 'crash' で失敗する
 * （時間切れでこちらが止めたときは、その理由 reason（'slow' など）で失敗し、onExit にも reason を渡す。'crash' に上書きしない）。
 * @param {{ runner: URL|string, onExit: (info: { code: number|null, signal: string|null, reason?: string }) => void }} d
 */
function startRunner({ runner, onExit }) {
  // fork と同じ（同じ実行ファイルを Node として起こし、IPC の口を付ける）。生の child_process は口（core/process.mjs）からだけ使う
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
    for (const wait of pending.values()) { clearTimeout(wait.timer); wait.reject(fail(killedFor ?? 'crash', `voiceprint runner exited (${code ?? signal})`)); }
    pending.clear();
    onExit({ code, signal, ...(killedFor ? { reason: killedFor } : {}) });
  };
  child.on('exit', died);
  child.on('error', () => died(null, 'error'));
  return {
    get alive() { return alive; },
    get busy() { return pending.size > 0; },
    /** 頼む。limitMs を過ぎたら code（slow など）で失敗し、子は止める（固まった部品を残さない） */
    call(t, body, { limitMs, code = 'load' }) {
      if (!alive) return Promise.reject(fail('crash', 'voiceprint runner is not running'));
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const reason = code === 'load' ? 'slow' : code;
          pending.delete(id);
          killedFor ??= reason;
          reject(fail(reason, `voiceprint ${t} timed out`));
          child.kill();
        }, limitMs);
        timer.unref?.();
        pending.set(id, { resolve, reject, timer, code });
        child.send({ t, id, ...body });
      });
    },
    stop() { if (alive) child.kill(); },
  };
}

/**
 * 声の特徴を取る部品（PC に 1 つ。ノートテイカーの接続どうしで分け合う）。中身は子プロセス（voiceprint-runner.mjs）で動かす。
 * 順番: 部品（sherpa-onnx-node）を読めるかを先に確かめ、読めたときだけモデル（約 28 MB）を取りに行く（読めない OS では取りに行かない）。
 * 子が落ちたら unavailable（RETRY_AFTER_MS の間は試し直さない）。しばらく使わなければ子を止め、次に使うときに起こし直す（モデルは置いたまま）。
 * 1 行の特徴取りが embedLimitMs を超えたら子を止め、unavailable（理由は 'slow'。落ちた 'crash' とは分ける）。
 * @param {{ dir: string, model?: typeof VOICE_MODEL, fetch?: typeof fetch, module?: string, runner?: URL|string, idleMs?: number, embedLimitMs?: number, log?: Function, now?: () => number }} d
 *   module = 子が読む部品（テストは同じ形の偽物の道を渡す）、runner = 子のスクリプト、embedLimitMs = 試験で短くする
 */
export function createVoiceprint({ dir, model = VOICE_MODEL, fetch: fetchImpl, module = SHERPA_MODULE, runner = RUNNER, idleMs = IDLE_MS, embedLimitMs = EMBED_LIMIT_MS, log = () => {}, now = Date.now }) {
  let child = null, preparing = null, failedAt = 0, failure = null, idleTimer = null;

  const markFailed = (code, error) => { failure = code; failedAt = now(); log('voiceprint.unavailable', { code, error: String(error?.message ?? error).slice(0, 200) }); };
  function idle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (child && !child.busy) { child.stop(); child = null; log('voiceprint.idle', {}); } }, idleMs);
    idleTimer.unref?.();
  }

  async function prepare() {
    const started = now();
    const made = startRunner({ runner, onExit: ({ code, signal, reason }) => {
      if (child !== made) return;
      child = null;
      markFailed(reason ?? 'crash', `exited (${code ?? signal})`);
    } });
    try {
      await made.call('probe', { module }, { limitMs: LOAD_LIMIT_MS });
      const file = await ensureModel({ dir, model, fetch: fetchImpl, log });
      const opening = now();
      const { dim } = await made.call('open', { file }, { limitMs: LOAD_LIMIT_MS });
      const ms = now() - opening;
      if (ms > LOAD_LIMIT_MS) throw fail('slow', 'model load too slow');
      if (dim !== model.dim) throw fail('load', 'unexpected model shape');
      log('voiceprint.ready', { loadMs: ms, totalMs: now() - started });
      return made;
    } catch (error) { made.stop(); throw error; }
  }

  const voiceprint = {
    model: model.id,
    dim: model.dim,
    /** 使えるようにする（初回はモデルを取り込む）。使えれば true */
    async ready() {
      if (child?.alive) return true;
      if (failure && now() - failedAt < RETRY_AFTER_MS) return false;
      preparing ??= prepare().then(
        (made) => { child = made; failure = null; idle(); return true; },
        (error) => { markFailed(error?.code ?? 'load', error); return false; },
      ).finally(() => { preparing = null; });
      return preparing;
    },
    get state() { return child?.alive ? 'ready' : preparing ? 'loading' : failure ? 'unavailable' : 'idle'; },
    /**
     * 1 行の声の特徴（長さ 1 にそろえた 192 個の数）。短すぎて取れなければ null。使えなければ null。
     * 子が落ちた・固まったときは投げる（code 'crash' / 'slow'。呼ぶ側はこの録音では PC の中で分けるのをやめる）
     */
    async embed(pcm) {
      if (!child?.alive && !(await voiceprint.ready())) return null;
      if (!child) throw fail('crash', 'voiceprint runner is not running');
      // 写してから送る（行の音が大きな受け口の一部なら、送るときに受け口ごと写されるので）
      const { e } = await child.call('embed', { pcm: new Uint8Array(pcm) }, { limitMs: embedLimitMs, code: 'slow' });
      idle();
      return e ? unit(e) : null;
    },
    /** サーバーを閉じるとき */
    close() { clearTimeout(idleTimer); child?.stop(); child = null; },
  };
  return voiceprint;
}
