// 同じ PC の WSL のホストの会話のページ（右の欄の /_pleiad/s/<会話>/…）を、この PC のサーバーから WSL のサーバーへ中継する
// （docs/specs/desktop.md の WSL ホスト）。画面はページをいつも自分のオリジンで開く（同じオリジンの Cookie・iframe・postMessage）ので、
// 手元に無い会話のページだけを、デスクトップの main が渡した WSL のサーバー（127.0.0.1 のポートとトークン）へ回す。
// 宛先は main が渡したものだけ（画面・端末からは足せない）。認証はこのサーバーの Cookie で済ませた後に呼ぶ
import http from 'node:http';

const SESSION_PAGE = /^\/_pleiad\/s\/([^/]+)\//;
const COOKIE_NAME = 'pleiad_token';
/** 会話の持ち主を確かめる問い合わせの待ち時間 */
const PROBE_TIMEOUT_MS = 5_000;
/** 覚える持ち主の数の上限（古いものから忘れる） */
const OWNER_LIMIT = 500;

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
export function createWslPageForward({ hasSession, request = http.request, log = () => {} }) {
  /** hostId -> { port, token } */
  let targets = new Map();
  /** sessionId -> hostId（確かめた持ち主） */
  const owners = new Map();

  function remember(sessionId, hostId) {
    owners.delete(sessionId);
    owners.set(sessionId, hostId);
    if (owners.size > OWNER_LIMIT) owners.delete(owners.keys().next().value);
  }

  /** 1 本送る。応答の頭まで待つ（本文は呼び手が流す） */
  function send(target, req, path, { method = req?.method ?? 'GET', timeoutMs = 0 } = {}) {
    return new Promise((resolve, reject) => {
      const headers = {
        accept: req?.headers?.accept ?? '*/*',
        ...(req?.headers?.range ? { range: req.headers.range } : {}),
        ...(req?.headers?.['if-none-match'] ? { 'if-none-match': req.headers['if-none-match'] } : {}),
        host: `127.0.0.1:${target.port}`,
        // WSL のサーバーのページの口は、同じオリジンからの本体の Cookie だけを受ける（core/page-auth.mjs）
        cookie: `${COOKIE_NAME}=${encodeURIComponent(target.token)}`,
        'sec-fetch-site': 'same-origin',
      };
      const out = request({ host: '127.0.0.1', port: target.port, method, path, headers, agent: false });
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

  return {
    /** main が渡した今の宛先の一覧（起きている WSL のサーバー）。消えたホストの覚えも捨てる */
    setTargets(list) {
      targets = new Map((Array.isArray(list) ? list : []).map(targetOf).filter(Boolean).map(t => [t.hostId, { port: t.port, token: t.token }]));
      for (const [sessionId, hostId] of owners) if (!targets.has(hostId)) owners.delete(sessionId);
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
      const headers = {};
      for (const [key, value] of Object.entries(upstream.headers)) {
        // 中継の口に属する頭は渡さない（Cookie は WSL のサーバーのもの。この PC の Cookie を上書きしない）
        if (['connection', 'keep-alive', 'transfer-encoding', 'set-cookie'].includes(key)) continue;
        headers[key] = value;
      }
      res.writeHead(upstream.statusCode ?? 502, headers);
      upstream.pipe(res);
      res.once('close', () => upstream.destroy());
      return true;
    },
  };
}
