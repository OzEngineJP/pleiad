// 実際のパイプ越しに行の分割・後着・終了を試す。重みは開かない。
import { createInterface } from 'node:readline';
import { setImmediate } from 'node:timers/promises';
import assert from 'node:assert/strict';

const [, , mode, command, model, flag, device, warm] = process.argv;
assert.deepEqual([command, flag, warm], ['worker', '--device', '--no-warmup']);
assert.ok(model.endsWith('test.gguf'));
const send = obj => process.stdout.write(JSON.stringify(obj) + '\n');
if (mode === 'fatal') {
  send({ type: 'fatal', error: { code: 'model_file' } });
  process.exitCode = 1;
} else {
  // 標準入力を閉じても終了しない場合を再現する。
  if (mode === 'ignore-eof') setInterval(() => {}, 1000);
  const lines = createInterface({ input: process.stdin });
  send({ type: 'ready', protocol: 4, version: '0.17.0', defaults: {}, model: {
    name: 'Qwen3-TTS-12Hz-1.7B-CustomVoice', weight_type: 'Q8_0', task: 'synthesis',
    device: mode === 'cpu' ? 'CPU' : device, sample_rate: 24000,
  } });
  const ids = new Set();
  let pending;
  for await (const line of lines) {
    const { id, type, text, voice, language, seed } = JSON.parse(line);
    const chunk = { type: 'chunk', id, seq: 0, pcm: 'AAg=' };
    if (type === 'cancel') {
      assert.equal(id, pending);
      send({ ...chunk, seq: 1 });
      send({ type: 'cancelled', id });
      pending = null;
      continue;
    }
    assert.ok(type === 'synthesize' && typeof id === 'string' && !ids.has(id) && !pending);
    if (!ids.size) {
      assert.deepEqual([text, voice, language], ['準備ができました。', 'ono_anna', 'ja']);
      if (mode === 'hang') continue;
    }
    ids.add(id);
    if (text === 'never') throw Error('unexpected request');
    if (text === 'exit') process.exit(1);
    if (text === 'wait') {
      pending = id;
      send(chunk);
      continue;
    }
    if (text === 'English\n') assert.deepEqual([voice, language], ['ryan', 'en']);
    if (text === 'bad') chunk.seq++;
    if (text === 'wrong') chunk.id = 'other';
    if (text === 'odd') chunk.pcm = 'AA==';
    if (text !== 'empty') {
      const first = JSON.stringify(chunk);
      process.stdout.write(first.slice(0, 7));
      await setImmediate();
      process.stdout.write(first.slice(7) + '\n');
      send({ ...chunk, seq: 1 });
    }
    send({ type: 'end', id, seed, samples: text === 'size' ? 1 : text === 'empty' ? 0 : 2,
      stop: text === 'limit' ? 'model_limit' : 'complete' });
  }
}
