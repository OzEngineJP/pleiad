// 保存先の正本の口（relay/items/contract.mjs）の read と write を HTTP で呼ぶ。DOM にも Node にも触らない。
// web/rows/client.mjs と同じく資格を付けて送る send だけを受け取り、デスクトップの main とブラウザー版が同じ物を使う。
// 変化の合図は一覧の行と同じ線に載るので、watch はここに持たない（web/items/sources.mjs が行の client の物を使う）。
import { ERRORS, ItemError } from '../../relay/items/contract.mjs';

const PATH = '/v1/items/';
const CALL_TIMEOUT_MS = 30_000;

/** 断りの返事 → ItemError。古い中継（口が無い）は NOT_FOUND で、保存先が無いのと同じ */
async function refuse(response) {
  const body = await response.json().catch(() => null);
  if (Object.hasOwn(ERRORS, body?.error)) return new ItemError(body.error);
  const code = { 401: 'UNAUTHORIZED', 403: 'UNAUTHORIZED', 404: 'NOT_FOUND', 501: 'NO_STORAGE' }[response.status] ?? 'FAILED';
  return new ItemError(code);
}

/**
 * @param {(path: string, init: { method: string, body: string, headers: Record<string, string>, signal: AbortSignal }) => Promise<Response>} send
 *   保存先へ、資格を付けて送る
 */
export function createItemsClient(send) {
  async function call(name, body) {
    const response = await send(PATH + name, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    if (!response.ok) throw await refuse(response);
    return response.json();
  }
  return {
    read: query => call('read', query),
    write: items => call('write', { items }),
  };
}
