// ホストの一覧の行を、置き場へ送り続ける（relay/rows/contract.mjs の「使い方」のホストの側）。
// PC の中の置き場（place.mjs）を読んで、行き先へ写す。行き先が違っても作りは同じで、違うのは post（宛先と資格）だけ。
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fitRow, LIMITS } from '../../relay/rows/contract.mjs';
import { OWNER } from './place.mjs';

const VIEWER = { uid: OWNER };
const RETRY_MS = { min: 2000, max: 60_000 };

/** 送り直せば通りうる失敗か（つながらない・混んでいる・相手の一時の不調）。ほかは、次につながるまで送らない */
const passing = status => !status || status === 429 || (status >= 500 && status !== 501);

/** 置き場の行 → 送る行 */
function sendable({ hostId: _, ...row }) {
  const { readAt: _read, ...shown } = row;
  return fitRow({ ...row, hash: createHash('sha256').update(JSON.stringify(shown)).digest('base64url') });
}

/**
 * @param {object} o
 * @param {import('../../relay/rows/contract.mjs').Place} o.place PC の中の置き場
 * @param {(name: 'check'|'put'|'remove', body: object, signal: AbortSignal) => Promise<any>} o.post
 *   行き先の口を呼ぶ。断られたら status（HTTP の状態）の付いた例外を投げる
 * @param {(line: string) => void} o.log
 */
export function createRowSender({ place, post, log }) {
  async function put(rows, signal) {
    for (let at = 0; at < rows.length; at += LIMITS.putRows) await post('put', { rows: rows.slice(at, at + LIMITS.putRows) }, signal);
  }

  /** 全部を照合してから、変わった行を送り続ける。読み直しになったら返る */
  async function follow(signal, caughtUp) {
    let wake = Promise.withResolvers();
    const nudge = () => wake.resolve();
    signal.addEventListener('abort', nudge, { once: true });
    const stop = await place.watch(VIEWER, nudge);
    try {
      let mark = null, cursor = null;
      const rows = new Map();
      do {
        const page = await place.list(VIEWER, { cursor, limit: LIMITS.listMax });
        mark ??= page;
        for (const row of page.rows) rows.set(row.id, sendable(row));
        cursor = page.next;
      } while (cursor);
      const hostId = mark.rows[0]?.hostId;
      // 読む間に動いた行は、読み終えた所へ移ってページから漏れうる。漏れたまま照合すると行き先の行と既読が消えるので、読み始めの後の変化を先に重ねる
      mark = await place.changes(VIEWER, { epoch: mark.epoch, since: mark.seq });
      if (mark.reset) return;
      for (const row of mark.rows) rows.set(row.id, sendable(row));
      for (const { id } of mark.removed) rows.delete(id);
      const { need, reads } = await post('check', { rows: [...rows.values()].map(({ id, hash, state, activityAt, readAt }) => ({ id, hash, state, activityAt, readAt })) }, signal);
      await place.read(VIEWER, reads.map(read => ({ hostId, ...read })));
      await put(need.map(id => rows.get(id)), signal);
      rows.clear();
      caughtUp();
      while (!signal.aborted) {
        const change = await place.changes(VIEWER, { epoch: mark.epoch, since: mark.seq });
        if (change.reset) return;
        await put(change.rows.map(sendable), signal);
        if (change.removed.length) await post('remove', { ids: change.removed.map(r => r.id) }, signal);
        mark = change;
        await wake.promise;
        wake = Promise.withResolvers();
      }
    } finally {
      signal.removeEventListener('abort', nudge);
      await stop();
    }
  }

  return createRowConnection(async (signal, caughtUp, clear) => {
    if (!clear) return follow(signal, caughtUp);
    await post('check', { rows: [] }, signal);
    return true;
  }, log);
}

/** 一覧の送信と、送ってよいかの確認で、接続中の再試行を共用する。処理が true を返したら完了。 */
export function createRowConnection(follow, log) {
  let connection = null, abort = null;

  async function run(signal, clear) {
    let wait = RETRY_MS.min;
    while (!signal.aborted) {
      try {
        if (await follow(signal, () => { wait = RETRY_MS.min; }, clear)) return;
      } catch (error) {
        if (signal.aborted) return;
        // 例外の文には行の中身が入りうるので、状態だけを残す
        if (!passing(error?.status)) {
          if (error.status !== 404 && error.status !== 501) log(`rows: ${error.status}`);
          return;
        }
        if (wait === RETRY_MS.min) log(`rows: ${error.status ?? error.cause?.code ?? error.name}`);
        await delay(wait, null, { signal, ref: false }).catch(() => {});
        wait = Math.min(wait * 2, RETRY_MS.max);
      }
    }
  }

  return {
    /** 行き先とのつながり。つながり直すたびに違う値を渡す（同じ値なら何もしない）。null なら送るのをやめる（送った写しは残る） */
    connect(next, { clear = false } = {}) {
      if (next === connection) return;
      connection = next;
      abort?.abort();
      abort = next === null ? null : new AbortController();
      if (abort) void run(abort.signal, clear);
    },
  };
}
