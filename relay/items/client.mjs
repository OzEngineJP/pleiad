// 中継側の正本の口（contract.mjs）を HTTP で呼び、向こうの置き場を Place に見せる。DOM にも Node にも触らない。
// 資格を付けて送る send だけを受け取るので、ホスト・デスクトップの main・ブラウザー版が、行き先と資格を差し替えて同じ物を使う。
import { ERRORS, ItemError, LIMITS } from './contract.mjs';

const PATH = '/v1/items/';
/** 変化の合図は、一覧の行と同じ線に載る */
const EVENTS_PATH = '/v1/rows/events';
const CALL_TIMEOUT_MS = 30_000;
/** write の本文（移行で大きくなる）と read の返事が、この速さ（字 / ミリ秒）で通る分だけ期限を延ばす */
const SLOW_LINE = 100;
/** 置き場は 25 秒ごとに空の行を送る。これだけ何も来なければ、線が切れたとみなしてつなぎ直す */
const SILENT_MS = 60_000;
const RETRY_MS = { min: 1000, max: 60_000 };

/** 状態だけで分かる断り（本文は、途中の中継やプロキシが返した物かもしれない） */
const CODES = { 400: 'INVALID', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NO_STORAGE', 413: 'TOO_LARGE', 429: 'LIMIT', 501: 'NO_STORAGE', 507: 'FULL' };

async function refusal(response) {
  let code;
  try { code = (await response.json()).error; } catch { /* 状態で決める */ }
  if (!Object.hasOwn(ERRORS, code)) code = CODES[response.status] ?? 'FAILED';
  // 口の無い古い置き場は、保存先が無いのと同じ
  return new ItemError(code === 'NOT_FOUND' ? 'NO_STORAGE' : code);
}

/**
 * 返り値は Place（read・write・watch）。区切りと人は、send が付ける資格から向こうが決めるので、viewer は送らない。
 * チームの区切り（scope.workspaceId が null でない）は本文の workspaceId で知らせる（個人の置き場は NO_TEAM で断る）。
 * 断られたら ItemError（code は contract.mjs の ERRORS の鍵。口の無い置き場は NO_STORAGE）。
 * 通信できないときは send の例外をそのまま投げる（ItemError ではない。同じ物を後で送り直してよい）。
 * @param {(path: string, init: { method: string, body?: string, headers: Record<string, string>, signal: AbortSignal }) => Promise<Response>} send
 *   置き場へ、資格を付けて送る
 * @returns {import('./contract.mjs').Place & { cancelReads: () => void }}
 */
export function createItemsClient(send) {
  const reads = new Set();
  async function call(name, { workspaceId }, value) {
    const body = JSON.stringify(workspaceId === null ? value : { ...value, workspaceId });
    const limit = new AbortController();
    if (name === 'read') reads.add(limit);
    const size = body.length + (name === 'read' ? LIMITS.readBytes : 0);
    const timer = setTimeout(() => limit.abort(), CALL_TIMEOUT_MS + Math.ceil(size / SLOW_LINE));
    try {
      const response = await send(PATH + name, {
        method: 'POST', body, headers: { 'content-type': 'application/json' }, signal: limit.signal,
      });
      if (!response.ok) throw await refusal(response);
      return await response.json();
    } finally {
      reads.delete(limit);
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
      const response = await send(EVENTS_PATH, { method: 'GET', headers: { accept: 'text/event-stream' }, signal: cut.signal });
      if (!response.ok) throw await refusal(response);
      opened();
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
    // 人が替わった時、返事を待っている読み取りだけをやめる。書き込みと監視はそのまま。
    cancelReads() { for (const limit of reads) limit.abort(); },
    read: (scope, _viewer, query) => call('read', scope, query),
    write: (scope, _viewer, items) => call('write', scope, { items }),
    /**
     * つながる（か、つなげないと分かる）と返り値が解ける。以後、変わるたびに onChange を呼ぶ。切れたら自分でつなぎ直し、
     * つなぎ直した時（最初につながらなかった場合は、つながった時）にも 1 回呼ぶ。保存先が無ければやめる（無いことは read の例外で分かる）
     * @returns {Promise<() => void>} やめる
     */
    watch(_scope, _viewer, onChange) {
      const stop = new AbortController();
      return new Promise((ready) => {
        const started = () => ready(() => stop.abort());
        let missed = false;
        void (async () => {
          for (let wait = RETRY_MS.min; !stop.signal.aborted; wait = Math.min(wait * 2, RETRY_MS.max)) {
            try {
              await follow(stop.signal, onChange, () => {
                wait = RETRY_MS.min;
                if (missed) onChange();
                missed = true;
                started();
              });
            } catch (error) {
              if (error?.code === 'NO_STORAGE') return started();
            }
            missed = true;
            started();
            if (!stop.signal.aborted) await new Promise(resolve => {
              const timer = setTimeout(done, wait);
              function done() { clearTimeout(timer); stop.signal.removeEventListener('abort', done); resolve(); }
              stop.signal.addEventListener('abort', done);
            });
          }
        })();
      });
    },
  };
}
