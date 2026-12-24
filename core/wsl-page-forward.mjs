// 同じ PC の WSL のホストの会話のページ（右の欄の /_pleiad/s/<会話>/…）を、この PC のサーバーから WSL のサーバーへ中継する
// （docs/specs/desktop.md の WSL ホスト）。画面はページをいつも自分のオリジンで開く（同じオリジンの Cookie・iframe・postMessage）ので、
// 手元に無い会話のページだけを、デスクトップの main が渡した WSL のサーバー（127.0.0.1 のポートとトークン）へ回す。
// 宛先は main が渡したものだけ（画面・端末からは足せない）。認証はこのサーバーの Cookie で済ませた後に呼ぶ。
// 可視化の束（隔離の origin の /viz/<束のハッシュ>/…）も、手元に無い束だけを WSL のサーバーの隔離のリスナーへ回す
// （WSL の会話の可視化は WSL のデータ置き場に入る。画面はいつもこの PC の隔離の port で開く）
import http from 'node:http';
import { COMMAND, READY, RESPONSE } from './protocol.mjs';

const SESSION_PAGE = /^\/_pleiad\/s\/([^/]+)\//;
const COOKIE_NAME = 'pleiad_token';
/** 会話の持ち主を確かめる問い合わせの待ち時間 */
const PROBE_TIMEOUT_MS = 5_000;
/** 覚える持ち主の数の上限（古いものから忘れる） */
const OWNER_LIMIT = 500;
/** 束の中継で頭から渡す見出し（隔離の口の包み方は sec-fetch-dest で決まる） */
const VIZ_HEADERS = ['accept', 'range', 'if-none-match', 'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site'];

/** main が渡した宛先の 1 件。127.0.0.1 の http とトークンだけを受ける */
function targetOf(row) {
  if (!row || typeof row.hostId !== 'string' || typeof row.token !== 'string' || !row.token) return null;
  let url;
  try { url = new URL(String(row.origin)); } catch { return null; }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/' || url.search || url.username) return null;
  return { hostId: row.hostId, port: Number(url.port), token: row.token };
}

/**
 * @param {{ hasSession: (id: string) => Promise<boolean> | boolean, request?: typeof http.request, log?: (line: string) => void }} deps
 */
export function createWslPageForward({ hasSession, request = http.request, WebSocketImpl = globalThis.WebSocket, log = () => {} }) {
  /** hostId -> { port, token } */
  let targets = new Map();
  /** hostId -> 隔離のリスナーの port の約束（WS の hostCapabilities で聞く） */
  const isolatedPorts = new Map();
  /** sessionId -> hostId（確かめた持ち主） */
  const owners = new Map();

  function remember(sessionId, hostId) {
    owners.delete(sessionId);
    owners.set(sessionId, hostId);
    if (owners.size > OWNER_LIMIT) owners.delete(owners.keys().next().value);
  }

  /** 1 本送る。応答の頭まで待つ（本文は呼び手が流す） */
  function send(target, req, path, { method = req?.method ?? 'GET', timeoutMs = 0, port = target.port, headers: given = null } = {}) {
    return new Promise((resolve, reject) => {
      const headers = given ?? {
        accept: req?.headers?.accept ?? '*/*',
        ...(req?.headers?.range ? { range: req.headers.range } : {}),
        ...(req?.headers?.['if-none-match'] ? { 'if-none-match': req.headers['if-none-match'] } : {}),
        host: `127.0.0.1:${target.port}`,
        // WSL のサーバーのページの口は、同じオリジンからの本体の Cookie だけを受ける（core/page-auth.mjs）
        cookie: `${COOKIE_NAME}=${encodeURIComponent(target.token)}`,
        'sec-fetch-site': 'same-origin',
      };
      const out = request({ host: '127.0.0.1', port, method, path, headers, agent: false });
      let timer = null;
      if (timeoutMs) timer = setTimeout(() => out.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), timeoutMs);
      out.on('response', res => { clearTimeout(timer); resolve(res); });
      out.on('error', error => { clearTimeout(timer); reject(error); });
      out.end();
    });
  }

  /** その会話を持つ WSL のホスト。覚えていなければ、各ホストに会話の環境（api/env）を聞いて決める */
  async function ownerOf(sessionId) {
    const known = owners.get(sessionId);
    if (known && targets.has(known)) return known;
    for (const [hostId, target] of targets) {
      try {
        const res = await send(target, null, `/_pleiad/s/${encodeURIComponent(sessionId)}/api/env`, { method: 'GET', timeoutMs: PROBE_TIMEOUT_MS });
        res.resume();
        if (res.statusCode === 200) { remember(sessionId, hostId); return hostId; }
      } catch (error) { log(`wsl page probe ${hostId.slice(0, 6)}: ${error?.code ?? error?.message ?? error}`); }
    }
    return null;
  }

  /** WSL のサーバーの隔離のリスナーの port。画面と同じ WS で hostCapabilities を聞く（browserUnify.isolated）。読めなければ null */
  function askIsolatedPort(target) {
    if (typeof WebSocketImpl !== 'function') return Promise.resolve(null);
    return new Promise(resolve => {
      let socket = null, done = false;
      const finish = value => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { socket?.close(); } catch { /* 閉じ済み */ }
        resolve(value);
      };
      // wait: 答えないサーバー（起動の途中）を待ち続けない
      const timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
      try { socket = new WebSocketImpl(`ws://127.0.0.1:${target.port}/ws?token=${encodeURIComponent(target.token)}`); }
      catch { finish(null); return; }
      socket.addEventListener('message', event => {
        let frame = null;
        try { frame = JSON.parse(String(event.data)); } catch { return; }
        if (frame?.kind === READY) socket.send(JSON.stringify({ kind: COMMAND, id: 'wsl-isolated-port', command: 'hostCapabilities', args: {} }));
        else if (frame?.kind === RESPONSE && frame.id === 'wsl-isolated-port') {
          const port = frame.ok ? Number(frame.result?.browserUnify?.isolated) : NaN;
          finish(Number.isInteger(port) && port > 0 && port < 65536 ? port : null);
        }
      });
      socket.addEventListener('error', () => finish(null));
      socket.addEventListener('close', () => finish(null));
    });
  }

  /** 覚えた port（無ければ聞く）。聞けなければ覚えない（次の要求で聞き直す） */
  function isolatedPortOf(hostId, target, { fresh = false } = {}) {
    if (fresh) isolatedPorts.delete(hostId);
    if (!isolatedPorts.has(hostId)) {
      const asking = askIsolatedPort(target).then(port => { if (port === null && isolatedPorts.get(hostId) === asking) isolatedPorts.delete(hostId); return port; });
      isolatedPorts.set(hostId, asking);
    }
    return isolatedPorts.get(hostId);
  }

  /** 束の要求を 1 つの WSL のサーバーの隔離のリスナーへ送る。port が替わっていれば（つながらなければ）1 回だけ聞き直す */
  async function sendViz(hostId, target, req, path) {
    for (const fresh of [false, true]) {
      const port = await isolatedPortOf(hostId, target, { fresh });
      if (!port) return null;
      const headers = { host: `localhost:${port}` };
      for (const key of VIZ_HEADERS) if (typeof req.headers[key] === 'string') headers[key] = req.headers[key];
      try { return await send(target, req, path, { port, headers }); }
      catch (error) {
        log(`wsl viz forward ${hostId.slice(0, 6)}: ${error?.code ?? error?.message ?? error}`);
        if (fresh) return null;
      }
    }
    return null;
  }

  function pipe(upstream, res) {
    const headers = {};
    for (const [key, value] of Object.entries(upstream.headers)) {
      // 中継の口に属する頭は渡さない（Cookie は WSL のサーバーのもの。この PC の Cookie を上書きしない）
      if (['connection', 'keep-alive', 'transfer-encoding', 'set-cookie'].includes(key)) continue;
      headers[key] = value;
    }
    res.writeHead(upstream.statusCode ?? 502, headers);
    upstream.pipe(res);
    res.once('close', () => upstream.destroy());
  }

  return {
    /** main が渡した今の宛先の一覧（起きている WSL のサーバー）。消えたホストの覚えも捨てる */
    setTargets(list) {
      targets = new Map((Array.isArray(list) ? list : []).map(targetOf).filter(Boolean).map(t => [t.hostId, { port: t.port, token: t.token }]));
      for (const [sessionId, hostId] of owners) if (!targets.has(hostId)) owners.delete(sessionId);
      // 起こし直した WSL のサーバーは隔離の port が替わりうる。宛先が変わるたびに聞き直す
      isolatedPorts.clear();
    },
    get size() { return targets.size; },
    /**
     * 手元に無い会話のページなら WSL のサーバーへ中継して true。手元の会話・宛先が無い・持ち主が見つからなければ false（呼び手が手元で答える）
     * @param {import('node:http').IncomingMessage} req
     * @param {import('node:http').ServerResponse} res
     * @param {URL} url
     */
    async handle(req, res, url) {
      if (!targets.size) return false;
      const match = SESSION_PAGE.exec(url.pathname);
      if (!match) return false;
      let sessionId;
      try { sessionId = decodeURIComponent(match[1]); } catch { return false; }
      if (!sessionId || await hasSession(sessionId)) return false;
      const hostId = await ownerOf(sessionId);
      const target = hostId ? targets.get(hostId) : null;
      if (!target) return false;
      let upstream;
      try { upstream = await send(target, req, url.pathname + url.search); }
      catch (error) {
        log(`wsl page forward ${hostId.slice(0, 6)}: ${error?.code ?? error?.message ?? error}`);
        if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end('bad gateway'); }
        return true;
      }
      pipe(upstream, res);
      return true;
    },
    /**
     * 手元に無い可視化の束（隔離の origin の /viz/<束のハッシュ>/…）を、それを持つ WSL のサーバーの隔離のリスナーへ回して true。
     * どの WSL も持たない（404）・宛先が無ければ false（呼び手が手元の「見つからない」で答える）。束のハッシュが鍵なので、持ち主は覚えない
     * @param {import('node:http').IncomingMessage} req
     * @param {import('node:http').ServerResponse} res
     * @param {URL} url
     */
    async handleViz(req, res, url) {
      if (!targets.size || !url.pathname.startsWith('/viz/')) return false;
      for (const [hostId, target] of targets) {
        const upstream = await sendViz(hostId, target, req, url.pathname + url.search);
        if (!upstream) continue;
        if (upstream.statusCode === 404) { upstream.resume(); continue; }
        pipe(upstream, res);
        return true;
      }
      return false;
    },
  };
}
