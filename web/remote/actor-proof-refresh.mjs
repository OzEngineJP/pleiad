// Keeps a shared-host member's usage proof (aud pleiad-actor) fresh on a long-lived connection.
// At about half of the proof's lifetime the browser asks Plus for new tickets and hands the new proof
// to the host over the same channel (POST /_remote/actor-proof, core/remote/actor-proof-link.mjs).
// No reconnect is needed. The proof is never logged.
import { decode, unbase64 } from './browser-wire.mjs';

export const ACTOR_PROOF_PATH = '/_remote/actor-proof';
const MIN_DELAY_MS = 60_000;
const RETRY_MS = 5 * 60_000;

export function proofExpiry(token) {
  try {
    const exp = JSON.parse(decode.decode(unbase64(token.split('.')[1]))).exp;
    return Number.isFinite(exp) ? exp * 1000 : null;
  } catch { return null; }
}

export function refreshDelay(token, now = Date.now()) {
  const exp = typeof token === 'string' && token ? proofExpiry(token) : null;
  return exp === null ? null : Math.max(MIN_DELAY_MS, Math.floor((exp - now) / 2));
}

export function sendActorProof(channel, token) {
  return new Promise(resolve => {
    let stream, status = 0;
    try {
      stream = channel.openHttp({ method: 'POST', path: ACTOR_PROOF_PATH, headers: {}, actorProof: token });
    } catch { return resolve(false); }
    stream.on('response', head => { status = head?.status; });
    stream.on('data', (_bytes, release) => release?.());
    stream.on('end', () => resolve(status === 204));
    stream.on('reset', () => resolve(false));
    stream.end().catch(() => resolve(false));
  });
}

/**
 * Start refreshing. Returns a stop function. Does nothing when the admission carried no proof.
 * @param {{ channel: object, token?: string, requestTickets: () => Promise<object>, now?: () => number,
 *   setTimer?: Function, clearTimer?: Function }} options
 */
export function keepActorProofFresh({ channel, token, requestTickets, now = Date.now,
  setTimer = setTimeout, clearTimer = clearTimeout }) {
  const first = refreshDelay(token, now());
  if (first === null) return () => {};
  let timer = null, stopped = false;
  const schedule = ms => { if (!stopped && !channel.closed) timer = setTimer(run, ms); };
  async function run() {
    timer = null;
    if (stopped || channel.closed) return;
    let next = null;
    try {
      const tickets = await requestTickets();
      const fresh = typeof tickets?.actorProof === 'string' && tickets.actorProof ? tickets.actorProof : null;
      if (fresh && !stopped && !channel.closed && await sendActorProof(channel, fresh)) next = refreshDelay(fresh, now());
    } catch { /* retry below */ }
    schedule(next ?? RETRY_MS);
  }
  schedule(first);
  return () => {
    stopped = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
}
