// sherpa-onnx の int8 版。重みの利用条件は Supertone の配布元から先に取り込む。
const base = 'https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4';
const original = 'https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323';
export const TTS_FILES = [
  { file: 'LICENSE', bytes: 15007, sha256: '0d944a9110fed9a9602d60e0423a272903e7bd21ab060490774efc77c2275e9f' },
  { file: 'duration_predictor.int8.onnx', bytes: 3700147, sha256: 'c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db' },
  { file: 'text_encoder.int8.onnx', bytes: 36416150, sha256: 'c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff' },
  { file: 'tts.json', bytes: 8253, sha256: '42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09' },
  { file: 'unicode_indexer.bin', bytes: 262144, sha256: '8402ca48e5189a8950138580b0fff64db6f072f24ac07cd54ba8b2fbb9883b30' },
  { file: 'vector_estimator.int8.onnx', bytes: 78400833, sha256: '20cd86fa5c6effedfda0e7cffe5b0569ca401c440a0c3a1d72bf39286c0db3fd' },
  { file: 'vocoder.int8.onnx', bytes: 25991073, sha256: 'e923d60f53f95eb1ce235f1dc33ec56d9c057823c96fa6f8acf98f32b0da6152' },
  { file: 'voice.bin', bytes: 517168, sha256: '67d5209b0ee8ce6c74105ffbe12fe6a7628aea3b4ba2fcb308a4a67938a93ce8' },
].map(entry => ({ ...entry, url: (entry.file === 'LICENSE' ? original : base) + '/' + entry.file }));

// Qwen の原版を sakasegawa が GGUF に変換・量子化したもの。利用条件は同梱の Apache-2.0。
export const QWEN_MODEL = 'Qwen3-TTS-12Hz-1.7B-CustomVoice';
const qwenFile = QWEN_MODEL + '-Q8_0.gguf';
export const QWEN_FILES = [{
  file: qwenFile,
  bytes: 2_287_780_352,
  sha256: '1bc0ef69547c003507b6536639a6080c8856382f4d0963b15d4475528330592d',
  url: 'https://huggingface.co/sakasegawa/' + QWEN_MODEL + '-GGUF/resolve/a72e6c6575d67652488cdffc1c863215a9899978/' + qwenFile,
}];
