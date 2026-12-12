// Cohere Transcribe 2 Nano を動かす子プロセス（stt-local.mjs が起こす）。sherpa-onnx-node（onnxruntime のネイティブの部品）をここでだけ読む。
// 部品の中で落ちてもこの子が死ぬだけでサーバーは落ちず、重い読み直しでサーバーのイベントループも止めない。
// 上り: { t: 'probe', id, module } / { t: 'open', id, dir, language, threads } / { t: 'transcribe', id, pcm } / { t: 'shutdown', id }
// 下り: { t: 'ok', id, text?, inferMs?, cpuMs? } / { t: 'failed', id, error }（error は先頭 200 字だけ。音も文字も外へ出さない）
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const SAMPLE_RATE = 16000;
let sherpa = null, recognizer = null;

/** s16le のバイト列を -1〜1 の数に */
function floats(pcm) {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const out = new Float32Array(Math.floor(pcm.byteLength / 2));
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}

const reply = message => { try { process.send?.(message); } catch { /* 親が居ない */ } };
process.on('disconnect', () => process.exit(0));
process.on('message', (message) => {
  const id = message?.id;
  try {
    switch (message?.t) {
      case 'probe':
        sherpa = require(String(message.module));
        reply({ t: 'ok', id });
        break;
      case 'open': {
        const dir = String(message.dir);
        recognizer = new sherpa.OfflineRecognizer({
          featConfig: { sampleRate: SAMPLE_RATE, featureDim: 128 },
          modelConfig: {
            cohereTranscribe: {
              encoder: path.join(dir, 'encoder.onnx'), decoder: path.join(dir, 'decoder.onnx'),
              language: String(message.language ?? 'ja'), usePunct: 1, useItn: 1,
            },
            tokens: path.join(dir, 'tokens.txt'), numThreads: Math.max(1, Math.floor(message.threads ?? 4)), provider: 'cpu', debug: 0,
          },
          decodingMethod: 'greedy_search',
        });
        reply({ t: 'ok', id });
        break;
      }
      case 'transcribe': {
        if (!recognizer) throw new Error('model is not loaded');
        const started = performance.now();
        const cpu0 = process.cpuUsage();
        const stream = recognizer.createStream();
        stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: floats(message.pcm) });
        recognizer.decode(stream);
        const result = recognizer.getResult(stream);
        const inferMs = performance.now() - started;
        const cpu1 = process.cpuUsage();
        reply({ t: 'ok', id, text: result.text ?? '', inferMs, cpuMs: (cpu1.user + cpu1.system - cpu0.user - cpu0.system) / 1000 });
        break;
      }
      case 'shutdown':
        // 返事が親へ渡ってから終わる（渡る前に終わると、親は子の死を「落ちた」と読む）
        try { process.send?.({ t: 'ok', id }, () => process.exit(0)); } catch { process.exit(0); }
        break;
    }
  } catch (error) { reply({ t: 'failed', id, error: String(error?.message ?? error).slice(0, 200) }); }
});
