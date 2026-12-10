// 声の特徴（話者の埋め込み）を、この PC の中で取る。ノートテイカーの「話者を分ける」（core/notetaker/diarize.mjs がまとめる）。
// 中身は sherpa-onnx-node（N-API・Apache-2.0）と 3D-Speaker の CAM++（campplus。192 個の数）。音は外へ出さない。
// モデルのファイル（約 28 MB）はリポジトリに入れず、初めて使うときに決まった出どころから取り、sha256 を確かめてからデータの場所に置く。
//
// 使えないとき（モデルを取れない・確かめが合わない・部品を読めない・読み込みが 10 秒を超える）は unavailable になり、
// 呼ぶ側（notes-session.mjs）は、同意があるときだけ OpenRouter で分ける（notes-cloud.mjs）。
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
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
const SAMPLE_RATE = 16000;

const require = createRequire(import.meta.url);
const loadSherpa = () => require('sherpa-onnx-node');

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

/** s16le のバイト列を -1〜1 の数に */
function floats(pcm) {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const out = new Float32Array(Math.floor(pcm.byteLength / 2));
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}

/**
 * 声の特徴を取る部品（PC に 1 つ。ノートテイカーの接続どうしで分け合う）。
 * @param {{ dir: string, model?: typeof VOICE_MODEL, fetch?: typeof fetch, load?: () => any, log?: Function, now?: () => number }} d
 *   load はテスト用の差し替え（sherpa-onnx-node と同じ形の SpeakerEmbeddingExtractor を返す）
 */
export function createVoiceprint({ dir, model = VOICE_MODEL, fetch: fetchImpl, load = loadSherpa, log = () => {}, now = Date.now }) {
  let extractor = null, preparing = null, failedAt = 0, failure = null;

  async function prepare() {
    const file = await ensureModel({ dir, model, fetch: fetchImpl, log });
    const started = now();
    const sherpa = load();
    const made = new sherpa.SpeakerEmbeddingExtractor({ model: file, numThreads: 1, debug: 0, provider: 'cpu' });
    const ms = now() - started;
    if (ms > LOAD_LIMIT_MS) throw Object.assign(new Error('model load too slow'), { code: 'slow' });
    if (made.dim !== model.dim) throw Object.assign(new Error('unexpected model shape'), { code: 'load' });
    log('voiceprint.ready', { loadMs: ms });
    return made;
  }

  return {
    model: model.id,
    dim: model.dim,
    /** 使えるようにする（初回はモデルを取り込む）。使えれば true */
    async ready() {
      if (extractor) return true;
      if (failure && now() - failedAt < RETRY_AFTER_MS) return false;
      preparing ??= prepare().then(
        (made) => { extractor = made; failure = null; return true; },
        (error) => { failure = error?.code ?? 'load'; failedAt = now(); log('voiceprint.unavailable', { code: failure, error: String(error?.message ?? error).slice(0, 200) }); return false; },
      ).finally(() => { preparing = null; });
      return preparing;
    },
    get state() { return extractor ? 'ready' : preparing ? 'loading' : failure ? 'unavailable' : 'idle'; },
    /** 1 行の声の特徴（長さ 1 にそろえた 192 個の数）。短すぎて取れなければ null。ready の後に呼ぶ */
    embed(pcm) {
      if (!extractor) return null;
      const stream = extractor.createStream();
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: floats(pcm) });
      stream.inputFinished();
      if (!extractor.isReady(stream)) return null;
      return unit(extractor.compute(stream, false));
    },
  };
}
