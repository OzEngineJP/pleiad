// sherpa-onnx-node の偽物（core/voice/voiceprint-runner.mjs が子プロセスで読む）。SpeakerEmbeddingExtractor だけ、同じ形で持つ。
// 特徴はいつも [3, 4, 0, 0]（長さ 1 にそろえると [0.6, 0.8, 0, 0]）。最初の音が -1（s16 の -32768）なら、ネイティブの部品が落ちたのと同じく
// プロセスごと終わる（onnxruntime の abort の代わり）。最初の音が 0.5（s16 の 16384）なら、固まったのと同じく返らない。
'use strict';

class SpeakerEmbeddingExtractor {
  constructor({ model }) {
    if (typeof model !== 'string' || !model) throw new Error('model is required');
    this.dim = 4;
  }
  createStream() {
    const stream = { samples: null, acceptWaveform({ samples }) { stream.samples = samples; }, inputFinished() {} };
    return stream;
  }
  isReady(stream) { return Boolean(stream.samples && stream.samples.length >= 1600); }
  compute(stream) {
    if (stream.samples[0] === -1) process.exit(134);
    if (stream.samples[0] === 0.5) for (;;) { /* 固まる（親が時間切れで止める） */ }
    return Float32Array.from([3, 4, 0, 0]);
  }
}

module.exports = { SpeakerEmbeddingExtractor };
