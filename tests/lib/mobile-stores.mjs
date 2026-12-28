/**
 * アプリの殻の橋（mobile/ の RowsBridge）の代わり。資格はここだけが持ち、画面には鍵・状態・本文・知らせだけが返る。
 * @param {(path: string, init: object) => Promise<Response>} send
 */
export function shellBridge(send) {
  const passed = [], lines = [];
  return {
    passed, lines,
    rows: {
      stores: async () => [{ key: 'k' }],
      post: async (key, route, body) => {
        const response = await send(route, { method: 'POST', body }).catch(() => null);
        const reply = response ? { status: response.status, body: await response.text() } : { status: 0, body: '' };
        passed.push(reply);
        return reply;
      },
      events: (key, route, onEvent) => {
        const stop = new AbortController(), line = { closed: false, say: null };
        let done = false;
        line.say = message => { if (!done && !stop.signal.aborted) { passed.push(message); onEvent(message); } };
        lines.push(line);
        void (async () => {
          try {
            const response = await send(route, { method: 'GET', signal: stop.signal });
            line.say({ event: 'open', status: response.status });
            let rest = '';
            for await (const chunk of response.ok ? response.body : []) {
              const events = (rest + Buffer.from(chunk).toString()).split('\n\n');
              rest = events.pop();
              for (const event of events) line.say({ event: event.startsWith('data:') ? 'data' : 'alive' });
            }
            line.say({ event: 'end' });
          } catch { line.say({ event: 'error' }); }
        })();
        return { close: () => { done = true; line.closed = true; stop.abort(); } };
      },
    },
  };
}

/** アプリの下限（iOS 16・Android 13 の初めの WebView）に無い関数を消した環境で fn を走らせる */
export async function withoutNewerSignals(fn) {
  const kept = Object.getOwnPropertyDescriptors(AbortSignal);
  delete AbortSignal.any;
  delete AbortSignal.timeout;
  try {
    await fn();
  } finally {
    Object.defineProperties(AbortSignal, { any: kept.any, timeout: kept.timeout });
  }
}
