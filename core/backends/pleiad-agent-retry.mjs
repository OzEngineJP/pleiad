// Plus（managed）のモデルの口の一時的な失敗をやり直す判断。中継（pleiad-agent.mjs の relayModel）だけが使う。
//   やり直すのはここ 1 か所。Pleiad Agent は中継を通す呼び出しを maxRetries: 0 で送り（adapters/stdio/model.mjs の hostProvider）、
//   中継が返した状態をそのまま失敗にする。中継は応答の本文の code を読めるので、Plus 自身の断り（残高・席・権限）と
//   上流の混雑を見分けられる。Agent には本文を渡さない（鍵が混ざりうる）ので、Agent の側ではこの区別ができない。
//   ヘッダを Agent へ書く前（ストリームを受け始める前）の失敗だけをやり直す。受け始めた後はやり直さない（二重の出力を避ける）。

import { setTimeout as delay } from 'node:timers/promises';

/** 最初の 1 回の後に送り直す回数の上限 */
export const MANAGED_MODEL_RETRIES = 2; // wait: 上流の混雑が続くときに、ターンを長く止めず失敗を返す上限
/** Retry-After が無いときの待ち（回ごとに倍） */
const BASE_WAIT_MS = 1000;
/** Retry-After が長くても、ターンを止めて待つのはここまで。超える指示はやり直さずに失敗を返す */
const MAX_WAIT_MS = 10_000;
/** 失敗の本文を読む上限（code を読むだけ。大きな本文を抱えない） */
const MAX_ERROR_BODY = 16 * 1024;

const RETRY_STATUSES = new Set([429, 502, 503]);
/** 429 のうちやり直すもの。Plus が上流の 429 を返す code と、code の無い 429（Plus の手前で断られたもの） */
const RETRY_429_CODES = new Set(['upstream_rate_limited', null]);
/** 502/503 でもやり直さないもの（Plus 自身の断りと、モデル・パラメータを受ける提供元が無い） */
const NO_RETRY_CODES = new Set(['credit_exhausted', 'insufficient_balance', 'monthly_limit', 'rate_limited',
  'not_plus', 'account_disabled', 'forbidden', 'model_unavailable']);
const CODE = /^[a-z][a-z0-9_]{0,63}$/;
const CONTEXT_OVERFLOW = 'context_length_exceeded';
const OVERFLOW_MESSAGE = /prompt is too long|context_length_exceeded|request_too_large|maximum context length|input is too long|input token count[^\n]{0,60}exceeds|context[ _](?:window|length|limit)[^\n]{0,60}exceed|exceed[^\n]{0,60}context[ _](?:window|length|limit)/i;

/** Retry-After（秒の数か HTTP の日付）をミリ秒に。読めなければ null */
function retryAfterMs(value) {
  if (value == null || value === '') return null;
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

async function errorText(response) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0, done = false;
  try {
    while (bytes < MAX_ERROR_BODY) {
      const next = await reader.read();
      if (next.done) { done = true; break; }
      const remaining = MAX_ERROR_BODY - bytes;
      const piece = next.value?.byteLength > remaining ? next.value.subarray(0, remaining) : next.value;
      chunks.push(piece);
      bytes += piece?.byteLength ?? 0;
    }
  } finally {
    if (!done) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks.filter(Boolean).map(chunk => Buffer.from(chunk))).subarray(0, MAX_ERROR_BODY).toString('utf8');
}

/**
 * 失敗の応答から、判断と記録に使ってよい欄だけを取る（本文そのものは返さない）。
 * @returns {Promise<{ status: number, code: string|null, retryAfterMs: number|null, upstreamStatus: number|null }>}
 */
export async function managedFailure(response) {
  let code = null, upstreamStatus = null;
  try {
    const body = JSON.parse(await errorText(response));
    const error = body?.error && typeof body.error === 'object' ? body.error : body;
    if (typeof error?.code === 'string' && CODE.test(error.code)) code = error.code;
    if (Number.isInteger(error?.upstreamStatus)) upstreamStatus = error.upstreamStatus;
  } catch {}
  if (response.status === 413) code = CONTEXT_OVERFLOW;
  return { status: response.status, code, retryAfterMs: retryAfterMs(response.headers.get('retry-after')), upstreamStatus };
}

export async function unmanagedOverflowFailure(response) {
  if (![400, 413].includes(response.status)) return null;
  let text = '';
  try { text = await errorText(response); } catch {}
  if (response.status !== 413 && !OVERFLOW_MESSAGE.test(text)) return null;
  return { status: response.status, code: CONTEXT_OVERFLOW, retryAfterMs: null, upstreamStatus: null };
}

/** やり直すなら待つミリ秒、やり直さないなら null。attempt は 0 から（0 = 最初の失敗の後） */
export function managedRetryWait(failure, attempt) {
  if (attempt >= MANAGED_MODEL_RETRIES || !RETRY_STATUSES.has(failure.status)) return null;
  if (failure.code && NO_RETRY_CODES.has(failure.code)) return null;
  if (failure.status === 429 && !RETRY_429_CODES.has(failure.code)) return null;
  const wait = failure.retryAfterMs ?? BASE_WAIT_MS * 2 ** attempt;
  return wait > MAX_WAIT_MS ? null : wait;
}

/** Agent へ渡す失敗の本文（安全な欄だけ。Agent の記録の turn.failed に残る） */
export function managedFailureBody(failure) {
  const error = { status: failure.status };
  if (failure.code) error.code = failure.code;
  if (failure.upstreamStatus != null) error.upstreamStatus = failure.upstreamStatus;
  if (failure.retryAfterMs != null) error.retryAfterSeconds = Math.ceil(failure.retryAfterMs / 1000);
  return JSON.stringify({ error });
}

/** 待つ。止められたら投げる */
export function waitForRetry(ms, signal) {
  return delay(ms, undefined, { signal });
}
