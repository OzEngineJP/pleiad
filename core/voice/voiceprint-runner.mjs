// 声の特徴を取る部品の子プロセス（voiceprint.mjs が起こす）。sherpa-onnx-node（中は onnxruntime のネイティブの部品）をここでだけ読む。
// 部品の中で落ちても（例外・abort・メモリーの読み違い）この子が死ぬだけで、サーバーは落ちない。重い計算でサーバーのイベントループも止めない。
// 上り: { t: 'probe', id, module } 部品を読む / { t: 'open', id, file } モデルを読む / { t: 'embed', id, pcm } 1 行の音（16kHz s16le）の特徴
// 下り: { t: 'ok', id, dim?, e? } / { t: 'failed', id, error }（error は先頭 200 字だけ。音も特徴も外へは出さない）
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SAMPLE_RATE = 16000;
let sherpa = null, extractor = null;

/** s16le のバイト列を -1〜1 の数に */
function floats(pcm) {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const out = new Float32Array(Math.floor(pcm.byteLength / 2));
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}

const reply = message => { try { process.send?.(message); } catch { /* 親が居ない */ } };
// 親が居なくなったら（サーバーが終わった・落ちた）続けない
process.on('disconnect', () => process.exit(0));
process.on('message', (message) => {
  const id = message?.id;
  try {
    switch (message?.t) {
      case 'probe':
        sherpa = require(String(message.module));
        reply({ t: 'ok', id });
        break;
      case 'open':
        extractor = new sherpa.SpeakerEmbeddingExtractor({ model: String(message.file), numThreads: 1, debug: 0, provider: 'cpu' });
        reply({ t: 'ok', id, dim: extractor.dim });
        break;
      case 'embed': {
        const stream = extractor.createStream();
        stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: floats(message.pcm) });
        stream.inputFinished();
        reply({ t: 'ok', id, e: extractor.isReady(stream) ? Float32Array.from(extractor.compute(stream, false)) : null });
        break;
      }
    }
  } catch (error) { reply({ t: 'failed', id, error: String(error?.message ?? error).slice(0, 200) }); }
});
