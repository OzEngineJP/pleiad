// 一覧の行の口（contract.mjs）を node:http で受ける。置き場と、資格の確かめ方だけを受け取る。
import { ERRORS, LIMITS, parseChanges, parseCheck, parseList, parsePut, parseRead, parseRemove, RowError } from './contract.mjs';

export const ROWS_PATH = '/v1/rows/';

const MB = 1024 * 1024;
/** check は分けて送れないので、件数の上限まで並べた本文が必ず入る大きさ（100 は 1 件の欄の名前と時刻の分） */
const ALL_ROWS_BYTES = LIMITS.checkRows * (LIMITS.id + LIMITS.hash + 100);
const KEEPALIVE_MS = 25_000;
const MAX_STREAMS = 256;

/**
 * @param {object} o
 * @param {import('./contract.mjs').Place} o.place
 * @param {(req: import('node:http').IncomingMessage) => any} o.scopeOf ホストの資格から Scope。合わなければ RowError を投げる（Promise でもよい）
 * @param {(req: import('node:http').IncomingMessage) => any} o.viewerOf 端末の資格から Viewer。同上
 * @param {(req: import('node:http').IncomingMessage) => any} [o.watcherOf] events を開ける人の Viewer。省くと viewerOf
 * @param {(viewer: import('./contract.mjs').Viewer) => any} o.hostsOf その人の Host の並び
 * @param {(error: unknown) => void} o.onError 例外の文には行の中身が入りうるので、そのまま記録しない
 */
export function createRowsHttp({ place, scopeOf, viewerOf, watcherOf = viewerOf, hostsOf, onError }) {
  const streams = new Set();
  const withHosts = async (viewer, reply) => ({ ...await reply, hosts: await hostsOf(viewer) });
  const post = {
    check: { who: scopeOf, max: ALL_ROWS_BYTES, run: (scope, body) => place.check(scope, parseCheck(body)) },
    put: { who: scopeOf, max: 4 * MB, run: (scope, body) => place.put(scope, parsePut(body)) },
    remove: { who: scopeOf, max: ALL_ROWS_BYTES, run: (scope, body) => place.remove(scope, parseRemove(body)) },
    list: { who: viewerOf, max: MB, run: (viewer, body) => withHosts(viewer, place.list(viewer, parseList(body))) },
    changes: { who: viewerOf, max: MB, run: (viewer, body) => withHosts(viewer, place.changes(viewer, parseChanges(body))) },
    read: { who: viewerOf, max: MB, run: (viewer, body) => place.read(viewer, parseRead(body)) },
  };

  async function bodyOf(req, max) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > max) throw new RowError('TOO_LARGE');
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new RowError('INVALID', 'json'); }
  }

  async function openStream(req, res) {
    if (streams.size >= MAX_STREAMS) throw new RowError('LIMIT');
    const viewer = await watcherOf(req);
    const nudge = () => {
      // 前の合図がまだ出ていなければ重ねない（読まない端末に溜めない）
      if (!res.writableNeedDrain) res.write('data: {}\n\n');
    };
    const stop = await place.watch(viewer, nudge);
    if (res.destroyed) return stop();
    const stream = { req, res, viewer, nudge };
    const keepalive = setInterval(() => res.write(': \n\n'), KEEPALIVE_MS);
    streams.add(stream);
    res.on('close', () => { clearInterval(keepalive); stop(); streams.delete(stream); });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    res.write(': open\n\n');
  }

  return {
    /** ROWS_PATH で始まる要求を受ける */
    async handle(req, res) {
      try {
        const name = req.url.split('?')[0].slice(ROWS_PATH.length);
        if (name === 'events' && req.method === 'GET') return await openStream(req, res);
        const route = req.method === 'POST' && Object.hasOwn(post, name) ? post[name] : null;
        if (!route) throw new RowError('NOT_FOUND');
        const who = await route.who(req);
        sendJson(res, 200, await route.run(who, await bodyOf(req, route.max)) ?? {});
      } catch (error) {
        const code = error instanceof RowError ? error.code : 'FAILED';
        if (code === 'FAILED') onError(error);
        if (res.headersSent) res.destroy();
        else {
          // 本文を読み終える前に断ることがあるので、接続は使い回さない
          res.setHeader('connection', 'close');
          sendJson(res, ERRORS[code], { error: code });
        }
      }
    },
    /** ホストがつながった・切れた */
    async hostChanged(hostId) {
      for (const { viewer, nudge } of [...streams]) {
        if ((await hostsOf(viewer)).some(h => h.hostId === hostId)) nudge();
      }
    },
    /** 資格が変わった（端末の取り消しなど）。読める範囲が変わった events を切る */
    async recheck() {
      for (const { req, res, viewer } of [...streams]) {
        const now = await Promise.resolve().then(() => watcherOf(req)).catch(() => null);
        if (JSON.stringify(now) !== JSON.stringify(viewer)) res.destroy();
      }
    },
    close() { for (const { res } of streams) res.destroy(); },
  };
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}
