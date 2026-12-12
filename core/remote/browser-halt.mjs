// ブラウザーの券を確かめた後だけ読む。取得に失敗した場合は前回停止中でも通す。
import { bootEnv } from '../boot-env.mjs';

export const BROWSER_HALT_REASON = 'browser_halted';
const CACHE_MS = 30_000;
const POLL_MS = 60_000;
const TIMEOUT_MS = 3_000;

export function createBrowserHaltMonitor({
  url = bootEnv('PLEIAD_BROWSER_HALT_URL')?.trim() || 'https://status.pleiad.dev/api/browser-remote',
  fetchImpl = globalThis.fetch,
  now = Date.now, log, cancelPending, pollMs = POLL_MS,
}) {
  const channels = new Set();
  let timer, reading, lastRead = -Infinity, halted = false;

  async function fetchFlag() {
    try {
      const res = await fetchImpl(url, {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status !== 200) {
        await res.body?.cancel();
        return null;
      }
      const body = await res.json();
      if (body?.v === 1 && typeof body.halted === 'boolean') return body.halted;
    } catch { /* 読めないときは通す */ }
    return null;
  }

  async function refresh() {
    const flag = await fetchFlag();
    lastRead = now();
    if (flag === true) {
      if (!halted) log('browser remote halt: stopping browser connections');
      halted = true;
      cancelPending();
      const count = channels.size;
      for (const ch of channels) ch.goaway(BROWSER_HALT_REASON);
      if (count) log(`browser remote halt: disconnected ${count} browser connection(s)`);
    } else {
      if (halted) log(flag === false ? 'browser remote halt: cleared' : 'browser remote halt: unreadable, allowing connections');
      halted = false;
    }
    return halted;
  }

  function check(force = false) {
    if (reading) return reading;
    if (!force && now() - lastRead < CACHE_MS) return Promise.resolve(halted);
    reading = refresh().finally(() => { reading = null; });
    return reading;
  }

  return {
    check,
    halted: () => halted,
    watch(ch) {
      channels.add(ch);
      if (!timer) {
        timer = setInterval(() => { void check(true); }, pollMs);
        timer.unref?.();
      }
      ch.once('close', () => {
        channels.delete(ch);
        if (!channels.size) {
          clearInterval(timer);
          timer = null;
        }
      });
    },
  };
}
