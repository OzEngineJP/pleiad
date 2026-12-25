// ホストの接続口の防火壁（docs/specs/remote-relay.md）。復号したストリームを、ホストの既存サーバーへの HTTP / WebSocket に組み立て直す。
//
// - `/hooks`（webhook は利用者のトンネルで公開する）・`/mcp` で始まるパス（エージェント CLI 用の内部口）と、`/api/ops`（CLI 用の操作の一覧の口）は通さない
// - HTTP は GET・HEAD と、ペアリング済み端末からのページ API の POST。WebSocket は /ws と /voice-ws（通話の音声）だけ
// - 端末から来たヘッダーは決まったものだけを通す（Cookie・Authorization・Host・Origin・hop-by-hop などは落ちる）。
//   `?token=` も落とし、ホストの UI トークンは接続口が付ける（HTTP は Cookie、/ws は ?token=）
// - 応答の Set-Cookie と hop-by-hop を落とす。ホストの UI トークンは端末に届かない
// 通さないものは RESET 3（防火壁が通さない）で返す。
// 端末の /workspace-data/* が失敗したとき（断った・4xx・5xx・転送の失敗）だけ、ホストのログに 1 行残す（createWorkspaceDataLog。成功・本文・トークンは残さない）
import http from 'node:http';
import WebSocket from 'ws';
import { RESET_CODE } from './frames.mjs';
import { AGENT_PATH } from './agent-protocol.mjs';
import { LOCALHOST_MARK } from '../isolated-origins.mjs';
import { BROWSER_SCOPE_HEADER, forwardBrowserScope } from './browser-workspace.mjs';
import { BUNDLE_PATH, STATIC_FILES_HEADER, isStaticDocument } from './static-bundle.mjs';
import { fetchSiteOk } from '../page-auth.mjs';
import { VOICE_PATH } from '../voice/path.mjs';
import { PRESENT_MAX_BYTES } from '../present-file.mjs';
import { ISOLATED_FRAME_OVERHEAD_BYTES } from '../../web/visualize-document.mjs';

const COOKIE_NAME = 'pleiad_token';
/** 端末から通す要求のヘッダー（小文字）。これ以外は捨てる。 */
const PASS_REQUEST = new Set([
  'accept', 'accept-language', 'accept-encoding', 'cache-control', 'pragma',
  'if-none-match', 'if-modified-since', 'if-range', 'range', 'user-agent',
]);
/** 応答から捨てるヘッダー。 */
const DROP_RESPONSE = new Set([
  'set-cookie', 'set-cookie2', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade',
  'proxy-authenticate', 'proxy-connection', 'te', 'trailer',
]);
const WS_RELEASE_BELOW = 64 * 1024;
const WS_PAUSE_ABOVE = 256 * 1024;
// 読み出しを止めている間に ping を送る間隔（ホストのサーバーが切ったことは、止めた読み出しでは分からない）
const WS_PROBE_MS = 10_000;
/** 中継越しの接続の印（ホストのサーバーへの X-Forwarded-For） */
export const RELAY_FORWARDED_FOR = 'pleiad-remote';
const MAX_PAGE_REQUESTS = 256;

export const isWorkspaceDataPath = path => /^\/workspace-data\/[a-z][a-zA-Z]+$/.test(path);
export const isJsonContentType = value => typeof value === 'string' &&
  value.split(';')[0].trim().toLowerCase() === 'application/json';

/** 同じ失敗の行を、この間隔（ミリ秒）より早くは重ねて残さない（数えて、次の行に suppressed= で付ける） */
const WORKSPACE_LOG_GAP_MS = 10_000;
const WORKSPACE_LOG_KEYS = 200;

/**
 * 端末からの /workspace-data/* が失敗したときだけ、ホストのログに 1 行残す口を作る。
 * 残すのは 時刻・メソッド・パス（クエリ無し）・status・失敗の種類・端末 id の先頭 6 字だけ。本文・ヘッダー・トークンは残さない。成功は残さない。
 * 同じ失敗が続くときは、WORKSPACE_LOG_GAP_MS に 1 行まで（飛ばした数は次の行の suppressed=）。
 * 画面の切り替えの一覧が出ないとき、要求が届いたか・何を返したかを後から追うための記録。
 */
export function createWorkspaceDataLog(log = () => {}, now = () => Date.now()) {
  const last = new Map();
  return function note({ method, pathname, status, kind, device }) {
    if (typeof log !== 'function') return;
    const dev = typeof device === 'string' ? device.slice(0, 6) : '';
    const key = `${method} ${pathname} ${status} ${kind} ${dev}`;
    const at = now();
    const before = last.get(key);
    if (before && at - before.at < WORKSPACE_LOG_GAP_MS) { before.skipped += 1; return; }
    if (last.size >= WORKSPACE_LOG_KEYS) last.clear();
    last.set(key, { at, skipped: 0 });
    const skipped = before?.skipped ? ` suppressed=${before.skipped}` : '';
    try {
      log(`remote workspace-data: ${new Date(at).toISOString()} ${method} ${pathname} status=${status} kind=${kind}${dev ? ` dev=${dev}` : ''}${skipped}`);
    } catch { /* 記録が失敗しても転送は続ける */ }
  };
}

/** 同じ log 関数を使う転送どうしで、間引きの数えを共有する（ストリームごとに作ると間引けない） */
const workspaceNotes = new WeakMap();
function workspaceNoteFor(log) {
  let note = workspaceNotes.get(log);
  if (!note) workspaceNotes.set(log, note = createWorkspaceDataLog(log));
  return note;
}

/** 端末の /workspace-data/* の要求を断った理由（記録の kind）。通すなら null */
function workspaceRefusal({ method, scope, isolated, device, head }) {
  if (scope) return 'scope';
  if (isolated) return 'isolated';
  if (method !== 'POST' && method !== 'GET' && method !== 'HEAD') return 'method';
  if (method !== 'POST') return null;
  if (!device?.id) return 'no-device';
  if (!fetchSiteOk(fetchSiteOf(head.headers) ?? undefined)) return 'fetch-site';
  if (!isJsonContentType(head.headers?.['content-type'])) return 'content-type';
  return null;
}

/** 圧縮された本体で上限を逃れないよう、ページの転送は identity にする。 */
export function pageResponseLimit(path, isolated = false) {
  let p;
  try { p = decodeURIComponent(new URL(path, 'http://host.invalid').pathname); } catch { return 0; }
  // 隔離の origin は大きい HTML の原本を stream で返す。原本の上限に、サーバーが頭へ足す橋の分だけを足して通す
  if (isolated) return p.startsWith('/f/') && /(?:\/|\.html?)$/i.test(p)
    ? PRESENT_MAX_BYTES + ISOLATED_FRAME_OVERHEAD_BYTES : PRESENT_MAX_BYTES;
  if (!p.startsWith('/_pleiad/')) return 0;
  // 動画などの原本は範囲（Range）で配る。部分応答の長さではなく、全体の長さを原本の上限（10 進の 500 MB）まで通す
  if (/\/api\/file$/.test(p)) return PRESENT_MAX_BYTES;
  return /\/api\/raw$/.test(p) ? 32 * 1024 * 1024 : 8 * 1024 * 1024;
}

export function isIsolatedPagePath(path) {
  const checked = checkPath(path);
  if (!checked) return false;
  let p;
  try { p = decodeURIComponent(checked.pathname); } catch { return false; }
  if (p.split('/').some(part => part === '.' || part === '..') || p.includes('\\')) return false;
  return p.startsWith('/viz/') || p.startsWith('/f/');
}

function validPort(port) { return Number.isInteger(port) && port > 0 && port <= 65535; }

function devicePagePorts(ports) {
  return ports && validPort(ports.main) && validPort(ports.isolated)
    ? { main: ports.main, pages: ports.main, isolated: ports.isolated } : null;
}

/**
 * 端末の言うパスを検める。通すなら { path }（組み立て直したもの。token は落とす）、通さないなら null。
 * WHATWG の URL で読み直してから判定し、判定したものをそのまま送る（`/x/../mcp` や `\mcp` の抜け道を作らない）。
 */
export function checkPath(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || raw.length > 8192) return null;
  let u;
  try { u = new URL(raw, 'http://host.invalid'); } catch { return null; }
  if (u.host !== 'host.invalid') return null;
  const lower = u.pathname.toLowerCase();
  let decoded = lower;
  try { decoded = decodeURIComponent(lower); } catch { return null; }
  for (const p of [lower, decoded]) if (p === '/mcp' || p.startsWith('/mcp/') || p === '/api/ops' || p.startsWith('/api/ops/') || p === '/hooks' || p.startsWith('/hooks/')) return null;
  u.searchParams.delete('token');
  return { path: u.pathname + u.search, pathname: u.pathname };
}

/** 端末から来た Sec-Fetch-Site。知らない値は cross-site として渡す（ホストで断られる） */
function fetchSiteOf(from) {
  if (!from || typeof from !== 'object' || Array.isArray(from)) return null;
  const entry = Object.entries(from).find(([k]) => String(k).toLowerCase() === 'sec-fetch-site');
  if (!entry) return null;
  const value = String(entry[1] ?? '');
  return ['same-origin', 'same-site', 'cross-site', 'none'].includes(value) ? value : 'cross-site';
}

function requestHeaders(from) {
  const out = {};
  if (from && typeof from === 'object' && !Array.isArray(from)) {
    for (const [k, v] of Object.entries(from)) {
      const key = String(k).toLowerCase();
      if (!PASS_REQUEST.has(key)) continue;
      const value = Array.isArray(v) ? v.map(String).join(', ') : String(v ?? '');
      if (/[\r\n\0]/.test(value) || value.length > 4096) continue;
      out[key] = value;
    }
  }
  return out;
}

function responseHeaders(from) {
  const out = {};
  for (const [k, v] of Object.entries(from ?? {})) {
    const key = k.toLowerCase();
    if (DROP_RESPONSE.has(key) || key.startsWith('proxy-')) continue;
    out[key] = v;
  }
  return out;
}

/** 端末の WebSocket の close code を、ws が送れるものに揃える。 */
function sendableCode(code) {
  return code === 1000 || (code >= 1001 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999) ? code : 1000;
}

/**
 * チャネルのストリーム 1 本を扱う。target() は { host, port }（ホストの既存サーバー）、token はホストの UI トークン。
 * device は { id, platform }（この線の端末。ハンドシェイクで確かめた端末）。/ws には x-pleiad-device で渡し、
 * サーバーが「どの端末の画面か」（スマホへの通知の見ている印・通知鍵の登録）を知る。端末が自分で名乗ったヘッダーは通さない（requestHeaders）。
 */
export function forwardStream(stream, { target, token, device = null, pagePorts = null, scope = null, log = null, probeMs = WS_PROBE_MS }) {
  const head = stream.request ?? {};
  const checked = checkPath(head.path);
  const isolated = head.destination === 'isolated';
  // 端末の /workspace-data/* の失敗だけを、ホストのログに 1 行残す（createWorkspaceDataLog）。log が無ければ何も残さない
  const watched = stream.kind === 'http' && isWorkspaceDataPath(checked?.pathname) && typeof log === 'function';
  const noteFailure = watched ? (() => {
    const note = workspaceNoteFor(log);
    const method = String(head.method ?? '').toUpperCase() || 'GET';
    return (status, kind) => note({ method, pathname: checked.pathname, status, kind, device: device?.id });
  })() : null;
  if (scope && (isolated || isIsolatedPagePath(head.path))) return stream.reset(RESET_CODE.FORBIDDEN);
  if (head.destination != null && head.destination !== 'main' && !isolated) {
    noteFailure?.('reset', 'destination');
    return stream.reset(RESET_CODE.FORBIDDEN);
  }
  const ports = scope ? null : devicePagePorts(head.pagePorts);
  // /agent は接続口が自分で受ける（connector.mjs → agent-port.mjs）。ローカルのサーバーへは通さない（docs/specs/remote-relay.md）
  if (checked?.pathname === AGENT_PATH) return stream.reset(RESET_CODE.FORBIDDEN);
  if (stream.kind === 'http') {
    const method = String(head.method ?? '').toUpperCase();
    const workspacePost = method === 'POST' && !scope && !isolated && device?.id &&
      isWorkspaceDataPath(checked?.pathname) && fetchSiteOk(fetchSiteOf(head.headers) ?? undefined) &&
      isJsonContentType(head.headers?.['content-type']);
    if (!checked || (method !== 'GET' && method !== 'HEAD' && !workspacePost)) {
      // 防火壁が断った（HTTP の応答は作られず、端末へは RESET 3 が返る）。理由だけ残す
      noteFailure?.('reset', workspaceRefusal({ method, scope, isolated, device, head }) ?? 'refused');
      return stream.reset(RESET_CODE.FORBIDDEN);
    }
    const limit = pageResponseLimit(checked.path, isolated);
    if ((isolated || limit) && !validPort(pagePorts?.isolated)) return stream.reset(RESET_CODE.FORBIDDEN);
    if (isolated && !isIsolatedPagePath(checked.path)) return stream.reset(RESET_CODE.FORBIDDEN);
    const headers = requestHeaders(head.headers);
    if (!scope && !isolated && isStaticDocument(checked.pathname) && head.headers?.[STATIC_FILES_HEADER] === '1') {
      headers[STATIC_FILES_HEADER] = '1';
    }
    if (scope && checked.pathname !== BUNDLE_PATH) delete headers['accept-encoding'];
    if (limit) headers['accept-encoding'] = 'identity';
    // このヘッダーは端末の HTTP 要求からは通さず、認証済みチャネルの頭からだけ作る。
    // ファイルページの api/env と CSP を端末の origin にするための情報。
    if (!isolated && limit && ports) headers['x-pleiad-page-ports'] = JSON.stringify(ports);
    // ファイルのページの出どころ（Sec-Fetch-Site）は、ページの道だけ通す。ホストの入口が same-origin・none のほかを断る（core/page-auth.mjs）
    if (!isolated && (limit || workspacePost)) { const site = fetchSiteOf(head.headers); if (site) headers['sec-fetch-site'] = site; }
    if (workspacePost) headers['content-type'] = 'application/json';
    const dest = isolated ? { host: '127.0.0.1', port: pagePorts.isolated } : target();
    return forwardHttp(stream, method, checked.path, headers, dest, isolated ? null : token, limit, pagePorts, ports, scope, noteFailure);
  }
  // 画面の /ws と通話の音声の /voice-ws。通話を受けるかはホストのサーバーが決める（core/server.mjs の upgrade。ブラウザー範囲が conversation の接続は断る）
  if (isolated || !checked || (checked.pathname !== '/ws' && checked.pathname !== VOICE_PATH)) return stream.reset(RESET_CODE.FORBIDDEN);
  return forwardWs(stream, checked.path, head.protocols, target(), token, device, ports, pagePorts, scope, probeMs);
}

function forwardHttp(stream, method, path, headers, { host, port }, token, limit, pagePorts, ports, scope, noteFailure = null) {
  let responded = false;
  const admission = scope && forwardBrowserScope(scope);
  if (admission) headers[BROWSER_SCOPE_HEADER] = admission.handle;
  const req = http.request({
    host, port, method, path, agent: false,
    headers: token == null ? { ...headers, host: `localhost:${port}` }
      : { ...headers, cookie: `${COOKIE_NAME}=${encodeURIComponent(token)}` },
  });
  if (admission) req.once('close', admission.release);
  stream.on('reset', () => req.destroy());
  req.on('error', error => {
    if (stream.destroyed) return;
    // ホストのサーバーへ届かなかった（接続できない・途中で切れた）。応答が始まっていれば途中の失敗
    noteFailure?.(responded ? 'reset' : 502, responded ? 'transfer-cut' : `transfer-${error?.code === 'ECONNREFUSED' ? 'refused' : 'failed'}`);
    if (responded) return stream.reset(RESET_CODE.INTERNAL);
    responded = true;
    stream.respond({ status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } }).catch(() => {});
    stream.end('bad gateway').catch(() => {});
  });
  req.on('response', res => {
    if (stream.destroyed) { res.destroy(); return; }
    const tooLarge = () => { stream.reset(RESET_CODE.FORBIDDEN); res.destroy(); req.destroy(); };
    if (limit && method !== 'HEAD' && (Number(res.headers['content-length']) > limit ||
      (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity'))) return tooLarge();
    responded = true;
    // ホストが 4xx・5xx を返した（成功は残さない）。本文は残さない
    if (noteFailure && (res.statusCode ?? 502) >= 400) noteFailure(res.statusCode ?? 502, 'response');
    const out = responseHeaders(res.headers);
    if (scope) {
      out['cache-control'] = 'no-store';
      out['referrer-policy'] = 'no-referrer';
      if (path === '/' || path === '/index.html' || /^\/(?:index\.html)?\?/.test(path)) {
        const policy = String(out['content-security-policy'] ?? '').split(';').map(part => part.trim()).filter(Boolean);
        out['content-security-policy'] = [
          ...policy.filter(part => !/^frame-ancestors(?:\s|$)/i.test(part)),
          `frame-ancestors 'self' ${scope.origin}`,
        ].join('; ');
      }
    }
    if (limit && ports && typeof out['content-security-policy'] === 'string') {
      out['content-security-policy'] = out['content-security-policy'].split(/(\s+|;)/).map(source =>
        source === `http://localhost:${pagePorts.isolated}` ? `http://localhost:${ports.isolated}`
          : source === `http://*.localhost:${pagePorts.isolated}` ? `http://*.localhost:${ports.isolated}` : source).join('');
    }
    stream.respond({ status: res.statusCode ?? 502, headers: out }).catch(() => {});
    let received = 0;
    res.on('data', chunk => {
      received += chunk.length;
      if (limit && received > limit) return tooLarge();
      res.pause();
      stream.write(chunk).then(() => res.resume(), () => res.destroy());
    });
    res.on('end', () => { stream.end().catch(() => {}); });
    res.on('error', () => { if (!stream.destroyed) { noteFailure?.('reset', 'transfer-cut'); stream.reset(RESET_CODE.INTERNAL); } });
  });
  if (method === 'POST') {
    stream.on('data', (chunk, release) => req.write(chunk, () => release()));
    stream.on('end', () => req.end());
  } else req.end();
}

function forwardWs(stream, path, protocols, { host, port }, token, device, ports, hostPagePorts, scope, probeMs) {
  const pagesEnabled = validPort(hostPagePorts?.isolated);
  const pageRequests = new Set();
  const sep = path.includes('?') ? '&' : '?';
  const url = `ws://${host.includes(':') ? `[${host}]` : host}:${port}${path}${sep}token=${encodeURIComponent(token)}`;
  const list = Array.isArray(protocols) ? protocols.filter(p => typeof p === 'string' && /^[\x21-\x7e]{1,64}$/.test(p)).slice(0, 8) : [];
  // ホストのサーバーから見るとループバックの接続なので、印を付けて「サーバーのある PC の画面」と区別させる
  // （core/os-open.mjs の isLocalRequest。エクスプローラーで表示・ブラウザーで開くをリモートの端末から動かさない）
  const admission = scope && forwardBrowserScope(scope, path.split('?')[0]);
  const headers = { 'x-forwarded-for': RELAY_FORWARDED_FOR };
  if (device?.id) headers['x-pleiad-device'] = String(device.id);
  if (admission) headers[BROWSER_SCOPE_HEADER] = admission.handle;
  const local = new WebSocket(url, list, { perMessageDeflate: false, followRedirects: false, handshakeTimeout: 10_000, headers });
  if (admission) local.once('close', admission.release);
  let opened = false;
  let inflight = 0;
  let probe = null;
  const stopProbe = () => { clearInterval(probe); probe = null; };
  local.once('close', stopProbe);

  stream.on('reset', () => local.terminate());
  local.on('unexpected-response', (req, res) => {
    const status = res.statusCode ?? 502;
    res.resume();
    req.destroy();
    if (!stream.destroyed) stream.reject(status >= 400 && status <= 599 ? status : 502).catch(() => {});
  });
  local.on('error', () => {
    if (stream.destroyed) return;
    if (!opened) stream.reject(502).catch(() => {});
    else stream.reset(RESET_CODE.INTERNAL);
  });
  local.on('open', () => {
    if (stream.destroyed) { local.terminate(); return; }
    opened = true;
    stream.accept().catch(() => {});
  });
  // ホスト → 端末。窓が詰まったらローカルの読み出しを止める
  local.on('message', (data, isBinary) => {
    let buf = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
    if (pagesEnabled && !isBinary) {
      try {
        const msg = JSON.parse(buf.toString('utf8'));
        if (msg.kind === 'response' && msg.result?.browserUnify) {
          // 端末に隔離の待ち受けが無い（古いアプリ）ときも、右の欄の Chrome は案内する。ファイルのページの port だけを空にし、
          // 画面は前のファイルの描き方と srcdoc の可視化に戻る（web/file-preview.mjs・web/page-frame.mjs）
          msg.result.browserUnify = { ...msg.result.browserUnify, pages: ports?.pages ?? null, isolated: ports?.isolated ?? null };
          buf = Buffer.from(JSON.stringify(msg));
        }
        if (msg.kind === 'response' && pageRequests.delete(msg.id) && ['html', 'viz'].includes(msg.result?.kind)) {
          const next = deviceIsolatedUrl(msg.result.url, hostPagePorts.isolated, ports?.isolated);
          if (next !== msg.result.url) {
            msg.result.url = next;
            buf = Buffer.from(JSON.stringify(msg));
          }
        }
      } catch { /* JSON 以外のメッセージはそのまま通す */ }
    }
    inflight += buf.length;
    if (inflight > WS_PAUSE_ABOVE && !local.isPaused) {
      local.pause();
      // 止めている間は相手が切っても 'close' が出ない。書き込みの失敗で気付く
      if (local.isPaused) probe ??= setInterval(() => { if (local.readyState === WebSocket.OPEN) local.ping(); }, probeMs);
    }
    stream.send(buf, { text: !isBinary }).then(() => {
      inflight -= buf.length;
      if (inflight <= WS_PAUSE_ABOVE && local.isPaused && local.readyState === WebSocket.OPEN) { stopProbe(); local.resume(); }
    }, () => local.terminate());
  });
  local.on('close', (code, reason) => {
    if (stream.destroyed || !opened) return;
    // 受け取りが追い付かないままホストが切った（1006）。WS_CLOSE は積んだ分の後ろで届かないことがあるので、捨てて切る
    if (code === 1006 && inflight > WS_PAUSE_ABOVE) return stream.reset(RESET_CODE.INTERNAL);
    stream.close(sendableCode(code), reason?.toString('utf8') ?? '').catch(() => {});
  });
  // 端末 → ホスト。ローカルへの送りが溜まっていないときに窓を返す（§4.3）
  stream.on('message', (data, text, release) => {
    if (local.readyState !== WebSocket.OPEN) { release(); return; }
    if (scope || (pagesEnabled && text)) {
      try {
        const msg = JSON.parse(data.toString('utf8'));
        if (msg.kind === 'command' && msg.command === 'pageOpen' &&
          (typeof msg.id === 'string' && msg.id.length <= 200 || Number.isSafeInteger(msg.id))) {
          if (scope && ['html', 'viz'].includes(msg.args?.kind)) {
            release();
            stream.send(JSON.stringify({ kind: 'response', id: msg.id, ok: false,
              code: 'BROWSER_PREVIEW_UNAVAILABLE', error: 'Executable HTML previews are unavailable over browser remote connections.' }),
              { text: true }).catch(() => {});
            return;
          }
          if (pageRequests.size >= MAX_PAGE_REQUESTS) pageRequests.delete(pageRequests.values().next().value);
          pageRequests.add(msg.id);
        }
      } catch { /* JSON 以外はそのまま通す */ }
    }
    local.send(text ? data.toString('utf8') : data, { binary: !text });
    const tryRelease = () => {
      if (local.readyState !== WebSocket.OPEN || local.bufferedAmount < WS_RELEASE_BELOW) release();
      else setTimeout(tryRelease, 10);
    };
    tryRelease();
  });
  stream.on('close', (code, reason) => {
    if (local.readyState === WebSocket.OPEN || local.readyState === WebSocket.CONNECTING) {
      try { local.close(sendableCode(code), reason); } catch { local.terminate(); }
    }
    stream.close(sendableCode(code), reason).catch(() => {});
  });
}

/** 許可済みの隔離ページだけを端末内の入口に直す。外部 URL と本体の URL は変えない。 */
function deviceIsolatedUrl(value, hostPort, devicePort) {
  if (typeof value !== 'string' || !validPort(devicePort)) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' || url.username || url.password || Number(url.port || 80) !== hostPort ||
      !(url.hostname === 'localhost' || LOCALHOST_MARK.test(url.hostname)) || !isIsolatedPagePath(url.pathname)) return value;
    url.hostname = 'localhost';
    url.port = String(devicePort);
    return url.href;
  } catch { return value; }
}
