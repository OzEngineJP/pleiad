// 保存先の一覧の行の口（relay/rows/contract.mjs の、端末が読む側）を HTTP で呼ぶ。DOM にも Node にも触らない。
// 資格を付けて送る send だけを受け取るので、デスクトップの main（desktop/row-stores.cjs）とブラウザー版（web/plus-host-transport.mjs）が同じ物を使う。

const PATH = '/v1/rows/';
const CALL_TIMEOUT_MS = 30_000;
/** 置き場は 25 秒ごとに空の行を送る。これだけ何も来なければ、線が切れたとみなしてつなぎ直す */
const SILENT_MS = 60_000;
const RETRY_MS = { min: 1000, max: 60_000 };

/** 断りの状態 → contract.mjs の code。古い中継と、口の無い置き場は、保存先が無いのと同じ */
const CODES = { 400: 'INVALID', 401: 'UNAUTHORIZED', 403: 'UNAUTHORIZED', 404: 'NO_STORAGE', 429: 'LIMIT', 501: 'NO_STORAGE' };

async function refuse(response) {
  await response.body?.cancel();
  const code = CODES[response.status] ?? 'FAILED';
  return Object.assign(new Error(`rows: ${code}`), { code });
}

// 中止の合図は AbortController と setTimeout だけで作る。AbortSignal.any は iOS 17.4 から、AbortSignal.timeout は
// Chromium 103 からで、アプリの下限（iOS 16・Android 13 の初めの WebView）には無い。

/**
 * @param {(path: string, init: { method: string, body?: string, headers: Record<string, string>, signal: AbortSignal }) => Promise<Response>} send
 *   保存先へ、資格を付けて送る
 */
export function createRowsClient(send) {
  async function call(name, body) {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), CALL_TIMEOUT_MS);
    try {
      const response = await send(PATH + name, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, signal: limit.signal });
      if (!response.ok) throw await refuse(response);
      return await response.json();   // 期限は本文を読み終えるまで
    } finally {
      clearTimeout(timer);
    }
  }

  /** 合図の線を 1 本読む。切れたら返るか投げる */
  async function follow(signal, onChange, opened) {
    const cut = new AbortController();   // やめる指示と、黙った線の期限のどちらでも切る
    const quit = () => cut.abort();
    signal.addEventListener('abort', quit);
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(quit, SILENT_MS); };
    alive();
    try {
      const response = await send(PATH + 'events', { method: 'GET', headers: { accept: 'text/event-stream' }, signal: cut.signal });
      if (!response.ok) throw await refuse(response);
      opened();
      onChange();   // 切れていた間の変化を聞いてもらう
      const text = new TextDecoder();
      let rest = '';
      for (const reader = response.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done || signal.aborted) return;
        alive();
        const events = (rest + text.decode(value, { stream: true })).split('\n\n');
        rest = events.pop();
        if (events.some(event => event.startsWith('data:'))) onChange();
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', quit);
    }
  }

  return {
    list: ({ cursor = null, limit } = {}) => call('list', { cursor, ...(limit ? { limit } : {}) }),
    changes: ({ epoch, since }) => call('changes', { epoch, since }),
    read: async reads => { await call('read', { reads }); },
    /**
     * 変わったら onChange を呼ぶ（つながった時・つなぎ直した時にも 1 回）。切れたら自分でつなぎ直す。
     * 保存先が無ければやめる（無いことは list の例外で分かる）
     * @returns {() => void} やめる
     */
    watch(onChange) {
      const stop = new AbortController();
      void (async () => {
        for (let wait = RETRY_MS.min; !stop.signal.aborted; wait = Math.min(wait * 2, RETRY_MS.max)) {
          try { await follow(stop.signal, onChange, () => { wait = RETRY_MS.min; }); }
          catch (error) { if (error?.code === 'NO_STORAGE') return; }
          if (!stop.signal.aborted) await new Promise(resolve => {
            const timer = setTimeout(done, wait);
            function done() { clearTimeout(timer); stop.signal.removeEventListener('abort', done); resolve(); }
            stop.signal.addEventListener('abort', done);
          });
        }
      })();
      return () => stop.abort();
    },
  };
}
