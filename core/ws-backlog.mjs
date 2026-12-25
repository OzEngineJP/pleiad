// 受け取りの止まった画面の接続（/ws）を切る。送る側（ws.send）は多数あるので、接続の一覧をここ 1 か所で見回る。
// 切られた画面は自動でつなぎ直し、ready を受けて読み直す（core/server.mjs の wss "connection"）。
import { isLocalRequest } from './os-open.mjs';
import { RELAY_FORWARDED_FOR } from './remote/forward.mjs';

// 大きい会話の応答は 1 件で数十 MB になる。それを超える量がたまったまま、5 分間ひとまとまりの書き込みも終わらなければ止まっている
// （Windows は書き込みのまとまりを送り切るまで残量が減らないので、遅い回線の大きい応答を切らないように長く待つ）
export const BACKLOG_LIMIT_BYTES = 64 * 1024 * 1024;
export const BACKLOG_STALL_MS = 5 * 60_000;
const CHECK_MS = 10_000;

export function watchWsBacklog(wss, { limit = BACKLOG_LIMIT_BYTES, stallMs = BACKLOG_STALL_MS, checkMs = CHECK_MS,
  log = console.log, now = Date.now } = {}) {
  const states = new WeakMap();
  wss.on('connection', (ws, req) => states.set(ws, {
    socket: req.socket, since: now(), stalledAt: null, sent: 0,
    via: req.headers['x-forwarded-for'] === RELAY_FORWARDED_FOR ? 'relay' : isLocalRequest(req) ? 'local' : 'remote',
  }));
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      const state = states.get(ws);
      const buffered = ws.bufferedAmount;
      if (!state || ws.readyState !== ws.OPEN) continue;
      if (buffered <= limit) { state.stalledAt = null; continue; }
      // カーネルへ渡し終えた量。積み足しが続いて残量が減らなくても、受け取っていれば進む
      const sent = state.socket.bytesWritten - state.socket.writableLength;
      if (state.stalledAt === null || sent !== state.sent) { state.sent = sent; state.stalledAt = now(); continue; }
      if (now() - state.stalledAt < stallMs) continue;
      log(`  [ws] closed a stalled connection: buffered=${Math.round(buffered / 1024 / 1024)}MB ` +
        `connected=${Math.round((now() - state.since) / 1000)}s via=${state.via}`);
      ws.terminate();
    }
  }, checkMs);
  timer.unref();
  return () => clearInterval(timer);
}
