// Cohere Transcribe 2 Nano（int4 ONNX。CPU）のモデルの決まった出どころ。
// 取り込みは model-download.mjs。リポジトリにも配布物にもモデルの重みは入れない。
//
// このモデルは sherpa-onnx-node 2.0.4 の読み方に合わせて変換してある（上流の int8 版とはテンソルの並びが違う）。
// package.json の sherpa-onnx-node を上げるときは、モデルを作り直して出し直し、下の files と id を差し替える。
// 変換の手順は、取得元の Release の README.md。
// 5 つのファイルは同じフォルダーに置き、sherpa-onnx の Cohere Transcribe の認識器にそのフォルダーを渡す。
const base = 'https://github.com/OzEngineJP/pleiad/releases/download/stt-model-cohere-transcribe-2-nano-int4-v2';

export const STT_MODEL = Object.freeze({
  id: 'cohere-transcribe-2-nano-int4-v2',
  dirName: 'cohere-transcribe-2-nano-int4-v2',
  files: Object.freeze([
    Object.freeze({ file: 'encoder.onnx', url: `${base}/encoder.onnx`, sha256: '46feaed8918f64ff95d04b88edc57e7ee35512d8bc75ad8dda5590aec57cd80c', maxBytes: 1123372 }),
    Object.freeze({ file: 'encoder.onnx.data', url: `${base}/encoder.onnx.data`, sha256: 'c8fb413fd1d70891edb25f434fb345619e6ad7c4656636feb4140c001aaec054', maxBytes: 375134208 }),
    Object.freeze({ file: 'decoder.onnx', url: `${base}/decoder.onnx`, sha256: 'bbdef5e06d710b20cba7b0d00e291e55e05e2b2e23a564b218725ee13e12542b', maxBytes: 530330 }),
    Object.freeze({ file: 'decoder.onnx.data', url: `${base}/decoder.onnx.data`, sha256: '9c6173833bdf666578f9cd106c352632b6ebd79b48bd2de50f48c8380e481c6d', maxBytes: 228696064 }),
    Object.freeze({ file: 'tokens.txt', url: `${base}/tokens.txt`, sha256: '21ab6cd6f8e45f78021764f2e904e66434ff3a82508463a7f0a218eada320899', maxBytes: 207432 }),
  ]),
});

export const STT_THREADS = 4;
export const STT_IDLE_MS = 10 * 60_000;
