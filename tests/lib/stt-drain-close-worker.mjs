// drain の待ちの間に close されたときの再現を、親の試験とは別のプロセスで確かめる。
// 直す前の版では drain がイベントループを塞ぐので、親は時間切れかヒープ不足の失敗として受け取る。
import { createDictateSession } from '../../core/voice/dictate-session.mjs';
import { createNotesSession } from '../../core/voice/notes-session.mjs';
import { normalizeVoiceSettings } from '../../core/voice/settings.mjs';
import { createTranscriber } from '../../core/voice/stt.mjs';
import { toneFrame } from './fake-openrouter.mjs';

import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const started = Promise.withResolvers();
let aborted = false;
const client = {
  transcribe(_pcm, _kind, { signal }) {
    started.resolve();
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(signal.reason);
      }, { once: true });
    });
  },
};

const mode = process.argv[2];
if (mode === 'core') {
  const stt = createTranscriber({ client, emit() {}, cut: { stepMs: 20 } });
  for (let i = 0; i < 8; i++) stt.push(toneFrame(true));
  stt.finish();
  const draining = stt.drain();
  await started.promise;
  stt.close();
  await draining;
  await stt.drain();
} else {
  const notes = mode === 'notes';
  const sent = [];
  let usageAdds = 0;
  const usage = {
    add: async () => { usageAdds++; },
    flush: async () => {},
    today: async () => ({ notesSeconds: 0 }),
  };
  const createSession = notes ? createNotesSession : createDictateSession;
  const session = createSession({
    hello: async () => ({ settings: normalizeVoiceSettings({}), uiLang: 'ja', usage, todayNotesSeconds: 0 }),
    clients: { stt: client },
    send: (msg) => sent.push(msg.t),
    close() {},
  });
  await session.onMessage(JSON.stringify({ t: 'hello', transcribe: true }), false);
  for (let i = 0; i < 10; i++) {
    const frame = toneFrame(true);
    await session.onMessage(notes ? Buffer.concat([Buffer.from([0]), frame]) : frame, true);
  }
  const stopping = session.onMessage(JSON.stringify({ t: 'stop' }), false);
  await started.promise;
  const addsBeforeClose = usageAdds;
  const sentBeforeClose = sent.length;
  session.close();
  await stopping;
  await delay(10);
  assert.deepEqual(sent.slice(sentBeforeClose), []);
  assert.equal(usageAdds, addsBeforeClose);
}
assert.ok(aborted, '接続を閉じると読みが中断される');
// 空回りしていればタイマーに実行が戻らず、親が時間切れでこの子を止める。
await delay(10);
