// speech.cpp の聞き取り worker（protocol 4）の偽物。chunk の行 → transcribe の行 → progress → end を、実際のパイプ越しに返す。重みは開かない。
// argv: mode worker MODEL --device DEVICE --no-warmup。読んだ音声の長さ（byte）を text に入れて、受け取りの正しさを確かめる。
import { createInterface } from 'node:readline';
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
  if (mode !== 'silent') {
    send({ type: 'ready', protocol: 4, version: '0.17.0', defaults: {}, model: {
      name: 'cohere-transcribe-2.0', weight_type: 'Q4_K', task: mode === 'synthesis' ? 'synthesis' : 'recognition',
      device: mode === 'cpu' ? 'CPU' : device,
    } });
  }
  const chunks = new Map();
  for await (const line of lines) {
    const msg = JSON.parse(line);
    if (msg.type === 'cancel') {
      send({ type: 'cancelled', id: msg.id });
      continue;
    }
    if (msg.type === 'chunk') {
      const list = chunks.get(msg.id) ?? [];
      assert.equal(msg.seq, list.length);
      list.push(Buffer.from(msg.pcm, 'base64'));
      chunks.set(msg.id, list);
      continue;
    }
    assert.equal(msg.type, 'transcribe');
    assert.equal(msg.sample_rate, 16000);
    const bytes = Buffer.concat(chunks.get(msg.id) ?? []);
    chunks.delete(msg.id);
    const id = msg.id;
    // 先頭の 1 バイトで振る舞いを分ける（試験が音声の中身で指定する）
    const tag = bytes[0];
    if (tag === 1) process.exit(1);                        // 読みの途中で死ぬ
    if (tag === 2) { send({ type: 'error', id, error: { code: 'bad' } }); continue; }
    if (tag === 3) continue;                               // 返事をしない（取り消しを待つ）
    send({ type: 'progress', id });
    send({ type: 'end', id, text: `${msg.language}:${bytes.length}`, stop: 'complete' });
  }
}
