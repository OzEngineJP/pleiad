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
    Object.freeze({ file: 'encoder.onnx', url: `${base}/encoder.onnx`, sha256: '46feaed8918f64ff95d04b88edc57e7ee35512d8bc75ad8dda5590aec57cd80c', bytes: 1123372 }),
    Object.freeze({ file: 'encoder.onnx.data', url: `${base}/encoder.onnx.data`, sha256: 'c8fb413fd1d70891edb25f434fb345619e6ad7c4656636feb4140c001aaec054', bytes: 375134208 }),
    Object.freeze({ file: 'decoder.onnx', url: `${base}/decoder.onnx`, sha256: 'bbdef5e06d710b20cba7b0d00e291e55e05e2b2e23a564b218725ee13e12542b', bytes: 530330 }),
    Object.freeze({ file: 'decoder.onnx.data', url: `${base}/decoder.onnx.data`, sha256: '9c6173833bdf666578f9cd106c352632b6ebd79b48bd2de50f48c8380e481c6d', bytes: 228696064 }),
    Object.freeze({ file: 'tokens.txt', url: `${base}/tokens.txt`, sha256: '21ab6cd6f8e45f78021764f2e904e66434ff3a82508463a7f0a218eada320899', bytes: 207432 }),
  ]),
});

// Cohere Transcribe 2.0（2B。Apache-2.0）。sakasegawa が GGUF に変換・量子化したものを、GPU のある PC だけ speech.cpp の worker で動かす。
// 量子化を替えるときは、この 1 か所（下の STT_2B_QUANT・bytes・sha256）だけ差し替える。設定の値（STT_2B_SETTING）は量子化を含めない。
// 重みはリポジトリにも配布物にも入れず、通話の設定で選ばれたときに model-download.mjs が取る。
const STT_2B_REPO = 'sakasegawa/cohere-transcribe-2.0-GGUF';
const STT_2B_COMMIT = '2216e3e003943341daeebb0bdcd82cf9f749c188';
const STT_2B_QUANT = Object.freeze({
  Q4_K: { file: 'cohere-transcribe-2.1B-v2.0-Q4_K.gguf', bytes: 1_223_161_888, sha256: 'f211ccfaa8babe6765906848b49d4e348d40f7132cae4634ba68664f440615c2' },
  Q8_0: { file: 'cohere-transcribe-2.1B-v2.0-Q8_0.gguf', bytes: 2_294_619_296, sha256: '1c4cd29d85424305b0f9b0b16b730a153e36fd0dd80f1e66a0f2f120c31caf7a' },
});
const STT_2B_USE = 'Q4_K';
export const STT_2B_MODEL = Object.freeze({
  id: 'cohere-transcribe-2.0',
  dirName: 'cohere-transcribe-2.0',
  quant: STT_2B_USE,
  files: Object.freeze([Object.freeze({
    ...STT_2B_QUANT[STT_2B_USE],
    url: `https://huggingface.co/${STT_2B_REPO}/resolve/${STT_2B_COMMIT}/${STT_2B_QUANT[STT_2B_USE].file}`,
  })]),
});

export const STT_THREADS = 4;
export const STT_IDLE_MS = 10 * 60_000;
