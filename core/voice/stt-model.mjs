// Cohere Transcribe 2 Nano（int4 ONNX。CPU）のモデルの決まった出どころ。
// 取り込みは model-download.mjs。リポジトリにも配布物にもモデルの重みは入れない。
//
// 差し替える所: 公開した正式の重みの URL と sha256 が届いたら、下の files の url・sha256 を全部差し替える。
// いまは公開物がまだ無いので、取得に失敗する仮の値（example.invalid・sha256 は 0）。有志の変換版の URL は製品へ入れない。
const zero = '0'.repeat(64);
const base = 'https://example.invalid/pleiad/cohere-transcribe-2-nano-int4';

export const STT_MODEL = Object.freeze({
  id: 'cohere-transcribe-2-nano-int4',
  dirName: 'cohere-transcribe-2-nano-int4',
  files: Object.freeze([
    Object.freeze({ file: 'encoder.onnx', url: `${base}/encoder.onnx`, sha256: zero, maxBytes: 4 * 1024 * 1024 }),
    Object.freeze({ file: 'encoder.onnx.data', url: `${base}/encoder.onnx.data`, sha256: zero, maxBytes: 512 * 1024 * 1024 }),
    Object.freeze({ file: 'decoder.onnx', url: `${base}/decoder.onnx`, sha256: zero, maxBytes: 4 * 1024 * 1024 }),
    Object.freeze({ file: 'decoder.onnx.data', url: `${base}/decoder.onnx.data`, sha256: zero, maxBytes: 512 * 1024 * 1024 }),
    Object.freeze({ file: 'tokens.txt', url: `${base}/tokens.txt`, sha256: zero, maxBytes: 4 * 1024 * 1024 }),
  ]),
});

export const STT_THREADS = 4;
export const STT_IDLE_MS = 10 * 60_000;
