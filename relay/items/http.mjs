// 中継側の正本の口（contract.mjs）を node:http で受ける。置き場と、資格の確かめ方だけを受け取る。
// 変化の合図は一覧の行の events（../rows/http.mjs）に載せるので、ここには読むと書くだけがある。
import { ERRORS, ItemError, LIMITS, parseRead, parseWrite } from './contract.mjs';

export const ITEMS_PATH = '/v1/items/';

const READ_BYTES = 1024 * 1024;

/**
 * @param {object} o
 * @param {import('./contract.mjs').Place} o.place
 * @param {(req: import('node:http').IncomingMessage) => any} o.whoOf 資格から { scope, viewer }。合わなければ ItemError を投げる（Promise でもよい）
 * @param {(error: unknown) => void} o.onError 例外の文には中身が入りうるので、そのまま記録しない
 */
export function createItemsHttp({ place, whoOf, onError }) {
  const routes = {
    read: { max: READ_BYTES, run: (scope, viewer, body) => place.read(scope, viewer, parseRead(body)) },
    write: { max: LIMITS.writeBytes, run: (scope, viewer, body) => place.write(scope, viewer, parseWrite(body, scope)) },
  };

  async function bodyOf(req, max) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > max) throw new ItemError('TOO_LARGE');
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ItemError('INVALID', 'json'); }
  }

  return {
    /** ITEMS_PATH で始まる要求を受ける */
    async handle(req, res) {
      try {
        const name = req.url.split('?')[0].slice(ITEMS_PATH.length);
        const route = req.method === 'POST' && Object.hasOwn(routes, name) ? routes[name] : null;
        if (!route) throw new ItemError('NOT_FOUND');
        await whoOf(req);   // 資格が無ければ大きな本文を読む前に断る
        const body = await bodyOf(req, route.max);
        // 送信の途中で端末のトークンが取り消されることがある。
        const { scope, viewer } = await whoOf(req);
        // この口が受けるのは個人の物だけ。チームの区切りを、個人の物として扱わない
        if (body?.workspaceId != null) throw new ItemError('NO_TEAM');
        sendJson(res, 200, await route.run(scope, viewer, body));
      } catch (error) {
        const code = error instanceof ItemError ? error.code : 'FAILED';
        if (code === 'FAILED') onError(error);
        // 本文を読み終える前に断ることがあるので、接続は使い回さない
        res.setHeader('connection', 'close');
        sendJson(res, ERRORS[code], { error: code });
      }
    },
  };
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}
