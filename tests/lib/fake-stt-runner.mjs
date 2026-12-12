// 聞き取りの子（core/voice/stt-worker.mjs）の代わり。モデルを使わず、同じ頼みごと（probe・open・transcribe・shutdown）に決まった文字で答える。
// 試験のサーバーは PLEIAD_STT_RUNNER にこのファイルを渡す（core/voice/host.mjs）。
// 返す文字は、環境変数 PLEIAD_STT_REPLY_FILE（子へ渡る）の指すファイルがあればその中身。読むたびに見るので、試験の途中で替えられる
import { readFileSync } from 'node:fs';
const DEFAULT_REPLY = '署名の鍵はどこにありますか';
const reply = () => { try { return (process.env.PLEIAD_STT_REPLY_FILE ? readFileSync(process.env.PLEIAD_STT_REPLY_FILE, 'utf8') : '') || DEFAULT_REPLY; } catch { return DEFAULT_REPLY; } };
const send = message => process.send?.(message);
process.on('disconnect', () => process.exit(0));
process.on('message', (message) => {
  const id = message?.id;
  switch (message?.t) {
    case 'probe': case 'open': send({ t: 'ok', id }); break;
    case 'transcribe': send({ t: 'ok', id, text: reply(), inferMs: 1, cpuMs: 1 }); break;
    case 'shutdown': send({ t: 'ok', id }); setTimeout(() => process.exit(0), 10).unref?.(); break;
  }
});
