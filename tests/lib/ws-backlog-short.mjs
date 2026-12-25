// The real watcher with limits a test can reach, plus what the test cannot see from outside the server:
// whether the send buffer was released, and how long the backlog stayed over the limit.
import { watchWsBacklog as watch } from '../../core/ws-backlog.mjs';

export const SHORT = { limit: 1024 * 1024, stallMs: 3000, checkMs: 200 };

export function watchWsBacklog(wss) {
  wss.on('connection', (ws, req) => {
    // Rows arrive late, so each one names its connection: the ?tag= of the test, or "relay" for a forwarded one.
    const tag = new URL(req.url, 'http://x').searchParams.get('tag') ?? (req.headers['x-forwarded-for'] ? 'relay' : '-');
    let since = null, longest = 0;
    const sample = setInterval(() => {
      if (ws.bufferedAmount <= SHORT.limit) since = null;
      else longest = Math.max(longest, Date.now() - (since ??= Date.now()));
    }, 50);
    ws.once('close', () => {
      clearInterval(sample);
      setTimeout(() => console.log(`[test-ws] closed tag=${tag} buffered=${req.socket.writableLength} ` +
        `destroyed=${req.socket.destroyed} over=${longest}`), 300);
    });
  });
  return watch(wss, SHORT);
}
