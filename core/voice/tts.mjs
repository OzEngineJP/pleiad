// ホストごとにモデルを 1 つ共有する。初期化・推論ともに sherpa-onnx の非同期 API を使う。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { VoiceHttpError } from './openrouter.mjs';
import { createLeadingSilenceTrimmer } from './pcm.mjs';
import { ensureModelFiles, removeCorruptModelFiles } from './model-download.mjs';
import { TTS_FILES } from './tts-model.mjs';
import { reading, speechParts } from './reading.mjs';
import { DEFAULTS, LOCAL_QWEN, TTS_VOICES } from './settings.mjs';

export const TTS_SAMPLE_RATE = 24000;
const SYNTHESIS_TIMEOUT_MS = 30_000; // 合成が応答しないときに、通話がその文を待ち続けるのを防ぐ

export function createLocalTts({ dir, fetch, log, open, files = TTS_FILES }) {
  const root = path.join(dir, 'supertonic-3-int8');
  const file = name => path.join(root, name);
  const listeners = new Set();
  let ready = false, loading, progress, queue = Promise.resolve();

  async function load() {
    let opening = false;
    try {
      const OfflineTts = open ? null : createRequire(import.meta.url)('sherpa-onnx-node').OfflineTts;
      await ensureModelFiles({ dir: root, files, fetch, log, onProgress: ({ percent }) => {
        progress = { status: 'downloading', percent };
        for (const notify of listeners) notify(progress);
      } });
      opening = true;
      if (open) return await open();
      return await OfflineTts.createAsync({ model: {
        numThreads: 2, provider: 'cpu',
        supertonic: {
          durationPredictor: file('duration_predictor.int8.onnx'), textEncoder: file('text_encoder.int8.onnx'),
          vectorEstimator: file('vector_estimator.int8.onnx'), vocoder: file('vocoder.int8.onnx'),
          ttsJson: file('tts.json'), unicodeIndexer: file('unicode_indexer.bin'), voiceStyle: file('voice.bin'),
        },
      } });
    } catch (error) {
      if (opening) await removeCorruptModelFiles(root, files);
      throw error;
    } finally {
      if (progress) for (const notify of listeners) notify({ status: 'idle' });
      progress = null;
    }
  }

  async function prepare(notify) {
    const listener = event => notify(event);
    listeners.add(listener);
    try {
      if (progress) notify(progress);
      loading ??= Promise.resolve().then(load).catch(error => { loading = null; throw error; });
      const engine = await loading;
      ready = true;
      return engine;
    } finally { listeners.delete(listener); }
  }

  async function generate(request, signal, notify) {
    const engine = await prepare(notify);
    // 同じモデルへの同時実行を避ける。割り込まれた文は順番が来ても合成しない。
    const job = queue.then(() => {
      signal.throwIfAborted();
      return engine.generateAsync({ ...request, onProgress: () => !signal.aborted });
    });
    queue = job.catch(() => {});
    return job;
  }
  generate.downloadBytes = () => TTS_FILES.reduce((sum, entry) =>
    sum + (fs.statSync(file(entry.file), { throwIfNoEntry: false })?.size === entry.bytes ? 0 : entry.bytes), 0);
  generate.prepare = prepare;
  generate.ready = () => ready;
  return generate;
}

// 44.1 kHz の各サンプルを出力区間に重なる長さで加重平均し、24 kHz モノラルの s16le にする。
function pcmOf({ samples, sampleRate }, rate) {
  if (sampleRate !== 44100 || !samples?.length) throw new VoiceHttpError('invalid audio', 'permanent');
  const step = sampleRate / rate;
  const pcm = Buffer.alloc(Math.floor(samples.length / step) * 2);
  for (let i = 0; i < pcm.length / 2; i++) {
    const end = (i + 1) * step;
    let sum = 0;
    for (let j = Math.floor(i * step); j < end; j++) {
      sum += samples[j] * (Math.min(j + 1, end) - Math.max(j, i * step));
    }
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sum / step * 32768))), i * 2);
  }
  return pcm;
}

export function createTtsClient({ config, model = DEFAULTS.ttsModel, voice = DEFAULTS.ttsVoice, language = 'ja',
  onStatus = () => {}, sampleRate = TTS_SAMPLE_RATE, now = Date.now, log = () => {} }) {
  const selected = model === LOCAL_QWEN;
  const sid = TTS_VOICES.indexOf(selected ? config?.supertonicVoice ?? DEFAULTS.ttsVoice : voice);
  const wake = qwen => { void qwen.warmup().catch(() => {}); };
  return {
    sampleRate,
    async warmup() {
      const qwen = selected && config?.qwen;
      const state = qwen && qwen.status();
      // GPU を確かめられなかっただけの失敗は、次の通話で起こし直す（ほかの失敗は設定の再試行まで待つ）
      if (qwen && (state.phase !== 'failed' || state.reason === 'probe')) wake(qwen);
      try {
        await config?.generate?.prepare?.(onStatus);
      } catch {
        log('voice.tts.prepare_failed', { model: DEFAULTS.ttsModel });
        return false;
      }
      return true;
    },
    async synthesize(text, { signal, onChunk }) {
      const startedAt = now();
      let bytes = 0, firstChunkMs = null, timer, abort;
      const controller = new AbortController();
      const joined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      try {
        joined.throwIfAborted();
        let stopped;
        // 初回のダウンロードは model-download の停滞時間で判定する。
        const arm = () => { timer = setTimeout(() => controller.abort(), SYNTHESIS_TIMEOUT_MS); timer.unref?.(); };
        const emit = chunk => {
          if (!chunk.length) return;
          firstChunkMs ??= now() - startedAt;
          bytes += chunk.length;
          onChunk(chunk);
        };
        let trimmedLeadMs = 0, generateRetried = false;
        const qwen = selected && config?.qwen;
        const phase = qwen && qwen.status().phase;
        const parts = language === 'ja' ? speechParts(text).map(reading) : [text];
        let useQwen = phase === 'ready';
        if (phase === 'idle') wake(qwen);
        for (const part of parts) {
          joined.throwIfAborted();
          if (useQwen) {
            try {
              const before = bytes;
              await qwen.synthesize(part, { voice, language, signal: joined, onChunk: emit });
              if (bytes === before) throw new VoiceHttpError('no audio returned', 'transient');
              joined.throwIfAborted();
              continue;
            } catch (error) {
              if (bytes || joined.aborted || error?.name === 'AbortError') throw error;
              useQwen = false;
            }
          }
          if (sid < 0 || !config?.generate) throw new VoiceHttpError('invalid local TTS configuration', 'permanent');
          stopped ??= new Promise((_, reject) => {
            abort = () => reject(joined.reason);
            joined.addEventListener('abort', abort, { once: true });
          });
          arm();
          const trimmer = createLeadingSilenceTrimmer(sampleRate);
          const request = { text: part, generationConfig: { sid, numSteps: 8, extra: { lang: language } } };
          const audio = await Promise.race([stopped, config.generate(request, joined, event => {
            if (event.pcm) {
              emit(trimmer.push(event.pcm));
              return joined.throwIfAborted();
            }
            clearTimeout(timer);
            if (!joined.aborted) {
              if (event.status !== 'downloading') arm();
              onStatus(event);
            } else if (event.status === 'idle') onStatus(event);
          })]);
          joined.throwIfAborted();
          generateRetried ||= audio?.retried === true;
          if (!audio?.streamed) emit(trimmer.push(pcmOf(audio, sampleRate)));
          joined.throwIfAborted();
          emit(trimmer.finish());
          joined.throwIfAborted();
          trimmedLeadMs += trimmer.trimmedMs();
          clearTimeout(timer);
        }
        if (!bytes) throw new VoiceHttpError('no audio returned', 'permanent');
        const result = { firstChunkMs, tookMs: now() - startedAt, audioMs: Math.round(bytes * 500 / sampleRate), bytes, chars: text.length };
        log('voice.tts.request', { model: selected && !useQwen ? DEFAULTS.ttsModel : model, chars: text.length, firstChunkMs, tookMs: result.tookMs, audioMs: result.audioMs, trimmedLeadMs, retried: generateRetried || (phase === 'ready' && !useQwen) });
        return result;
      } catch (cause) {
        const error = cause instanceof VoiceHttpError ? cause : new VoiceHttpError(signal?.aborted ? 'aborted' : 'synthesis interrupted',
          controller.signal.aborted ? 'timeout' : 'transient', { cause });
        if (bytes) error.partial = true;
        throw error;
      } finally {
        clearTimeout(timer);
        if (abort) joined.removeEventListener('abort', abort);
      }
    },
  };
}
