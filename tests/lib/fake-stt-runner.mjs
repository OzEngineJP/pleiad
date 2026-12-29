// 聞き取りの子（core/voice/stt-worker.mjs）の代わり。モデルを使わず、同じ頼みごと（probe・open・transcribe・shutdown）に決まった文字で答える。
// 試験のサーバーは PLEIAD_STT_RUNNER にこのファイルを渡す（core/voice/host.mjs）。
// 返す文字は、環境変数 PLEIAD_STT_REPLY_FILE（子へ渡る）の指すファイルがあればその中身。読むたびに見るので、試験の途中で替えられる。
// 中身が JSON のときだけ特別: { "fail": true } は読みを失敗にする（聞き取れなかった場面）。{ "byFreq": [[Hz, 文字], ...] } は、渡された音で一番強い高さの文字を返す
// （偽のマイクの声の高さで発話を見分ける試験用）。{ "delayMs": ミリ秒 } を添えると、読みの返事をその分だけ遅らせる（確定の読みに時間がかかる PC の代わり）。
// PLEIAD_STT_OPEN_DELAY_MS があれば、open（モデルの読み込み）の返事をその分だけ遅らせる。
import { appendFileSync, readFileSync } from 'node:fs';
const DEFAULT_REPLY = '署名の鍵はどこにありますか';
const raw = () => { try { return (process.env.PLEIAD_STT_REPLY_FILE ? readFileSync(process.env.PLEIAD_STT_REPLY_FILE, 'utf8') : '') || DEFAULT_REPLY; } catch { return DEFAULT_REPLY; } };
/** s16le の音に含まれる frequency（Hz）の強さ（間引いて数える。16kHz） */
function energy(pcm, frequency) {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let cosine = 0, sine = 0;
  for (let at = 0; at + 1 < pcm.byteLength; at += 8) {
    const phase = 2 * Math.PI * frequency * (at / 2) / 16000;
    const sample = view.getInt16(at, true);
    cosine += sample * Math.cos(phase);
    sine += sample * Math.sin(phase);
  }
  return cosine ** 2 + sine ** 2;
}
/** 返す文字。null は失敗 */
function reply(pcm) {
  const text = raw();
  if (!text.startsWith('{')) return text;
  let plan; try { plan = JSON.parse(text); } catch { return text; }
  if (plan.fail) return null;
  if (Array.isArray(plan.byFreq) && pcm) return plan.byFreq.map(([hz, said]) => ({ said, power: energy(pcm, hz) })).sort((a, b) => b.power - a.power)[0].said;
  return DEFAULT_REPLY;
}
const delay = () => { try { return Number(JSON.parse(raw()).delayMs) || 0; } catch { return 0; } };
const send = message => process.send?.(message);
process.on('disconnect', () => process.exit(0));
// PLEIAD_STT_CALL_LOG の指すファイルへ、受けた頼みごとの種類を 1 行ずつ足す（推論まで進んだかを試験が数える）
const note = type => { try { if (process.env.PLEIAD_STT_CALL_LOG) appendFileSync(process.env.PLEIAD_STT_CALL_LOG, `${type}\n`); } catch { /* 数えられなくても動く */ } };
process.on('message', (message) => {
  const id = message?.id;
  note(message?.t);
  switch (message?.t) {
    case 'probe': send({ t: 'ok', id }); break;
    case 'open':
      if (message.language === 'fail-open') send({ t: 'failed', id, error: 'fake load failure' });
      else setTimeout(() => send({ t: 'ok', id }), Number(process.env.PLEIAD_STT_OPEN_DELAY_MS) || 0);   // wait: 読み込みに時間がかかる PC の代わり（環境変数で遅らせる）
      break;
    case 'transcribe': {
      const text = reply(message.pcm), wait = delay();
      const answer = () => send(text === null ? { t: 'failed', id, error: 'fake stt failure' } : { t: 'ok', id, text, inferMs: 1, cpuMs: 1 });
      if (wait) setTimeout(answer, wait); else answer();
      break;
    }
    case 'shutdown': send({ t: 'ok', id }); setTimeout(() => process.exit(0), 10).unref?.(); break;
  }
});
