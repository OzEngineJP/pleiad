// Plus の collab（Hocuspocus）から、1 つのページの「保存された変更の知らせ」を受け取る口。
// 本文の送受は HTTP のページ同期（workspace-page-sync）のまま。ここは知らせを聞くだけで、Yjs の同期の手順は話さない。
// node の機能は使わない（ブラウザーでも読める）。WebSocket は呼んだ側が渡す（ブラウザーは globalThis.WebSocket、ホストは ws）。
//
// 手順（Plus の @hocuspocus/server 4.9.0 で確かめた値。Plus の services/collab の試験が同じ手順を守る）:
//   1 フレーム = varString(文書名) + varUint(種類) + 中身
//   送る: Auth(2) Token(0) varString(認証券) だけ
//   届く: Auth(2) Authenticated(2) varString('readonly'|'read-write') / Auth(2) PermissionDenied(1) varString(理由)
//         Stateless(5) varString(JSON)  … {version, scope, update} か {version, scope, structure}
// 認証券は 60 秒で切れる。collab は、届いたフレームごとに券を確かめ、切れていれば 4403 TICKET_EXPIRED で閉じる。
// また 60 秒なにも届かない接続を閉じる（サーバーからは ping を送らない）。45 秒で新しい券の接続を先に開いてから古い方を閉じるので、
// 1 本の接続は 60 秒に届かない。Ping(9) は送らない（4.9.0 のサーバーに受け手が無く、届くたびにサーバーの記録に誤りが出る）。

const MESSAGE = { auth: 2, stateless: 5 };
const AUTH = { token: 0, denied: 1, authenticated: 2 };
/** これが来たら、つなぎ直しても同じ答えになる（権限が変わった・ページが作り直された・Plus でなくなった） */
export const FEED_STOP_REASONS = new Set(['FORBIDDEN', 'NOT_FOUND', 'GENERATION', 'SCOPE', 'permission_changed', 'page_generation', 'plus_required']);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function writeVarUint(out, value) {
  let rest = value;
  while (rest > 0x7f) {
    out.push(0x80 | (rest & 0x7f));
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
}
function writeVarString(out, text) {
  const bytes = encoder.encode(text);
  writeVarUint(out, bytes.length);
  for (const byte of bytes) out.push(byte);
}
/** 送るフレームを作る（parts は数 = varUint、文字列 = varString） */
export function encodeFrame(name, ...parts) {
  const out = [];
  writeVarString(out, name);
  for (const part of parts) {
    if (typeof part === 'number') writeVarUint(out, part);
    else writeVarString(out, part);
  }
  return Uint8Array.from(out);
}
/** 届いたフレームを読む道具 */
export function frameReader(bytes) {
  let at = 0;
  const reader = {
    uint() {
      let value = 0;
      let scale = 1;
      for (;;) {
        if (at >= bytes.length) throw new Error('Truncated collab frame');
        const byte = bytes[at++];
        value += (byte & 0x7f) * scale;
        if (byte < 0x80) return value;
        scale *= 128;
        if (scale > 2 ** 53) throw new Error('Invalid collab frame');
      }
    },
    string() {
      const length = reader.uint();
      if (at + length > bytes.length) throw new Error('Truncated collab frame');
      const text = decoder.decode(bytes.subarray(at, at + length));
      at += length;
      return text;
    },
    done: () => at >= bytes.length,
  };
  return reader;
}
const bytesOf = data => data instanceof ArrayBuffer ? new Uint8Array(data)
  : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : undefined;

/** Plus の文書名（services/api/src/page-ticket.mjs と同じ形） */
export const collabDocumentName = ({ tenantId, workspaceId, pageId, generation }) =>
  `t/${tenantId}/w/${workspaceId}/p/${pageId}/g/${generation}`;

/**
 * 1 つのページの知らせを聞き続ける。つながるたびに onOpen（呼んだ側は、途切れていた間の変更を取りに行く）。
 * @param {object} o
 * @param {string} o.name 文書名（collabDocumentName）
 * @param {() => Promise<{ ticket: string }>} o.authorize ページ同期の認証券を取る（同期の券と同じもの）
 * @param {(url?: string) => WebSocket} o.connect WebSocket を開く（binaryType は ここで arraybuffer にする）
 * @param {() => void} [o.onOpen] 認証が通った（新しい券の接続に替わったときも呼ぶ）
 * @param {(message: object) => void} [o.onMessage] stateless の JSON
 * @param {(reason: string) => void} [o.onStop] 止まった（FEED_STOP_REASONS の理由）。close() では呼ばない
 * @param {(state: 'connecting' | 'open' | 'waiting' | 'stopped' | 'closed') => void} [o.onState]
 */
export function collabFeed({ name, authorize, connect, onOpen = () => {}, onMessage = () => {}, onStop = () => {}, onState = () => {},
  renewAfter = 45_000, maxDelay = 30_000, timers = globalThis }) {
  let closed = false;
  let live; // 認証の通った接続
  let next; // 開いている途中の接続
  let failures = 0;
  let lastOpen;
  let retry;
  let state;
  const report = value => { if (state !== value) { state = value; onState(value); } };

  function finish(conn) {
    conn.done = true;
    timers.clearTimeout(conn.renew);
    try { conn.ws?.close(1000); } catch { /* もう閉じている */ }
  }
  function stop(reason) {
    if (closed) return;
    closed = true;
    timers.clearTimeout(retry);
    for (const conn of [live, next]) if (conn) finish(conn);
    live = next = undefined;
    report('stopped');
    onStop(reason);
  }
  function schedule() {
    if (closed || retry || next) return;
    // 1 度目は待たない（券の期限で閉じたときなど）。続けて失敗したら、0.5 秒から倍にして 30 秒まで延ばす
    const delay = failures === 0 ? 0 : Math.min(maxDelay, 500 * 2 ** (failures - 1)) * (0.75 + Math.random() * 0.5);
    report(live ? 'open' : 'waiting');
    retry = timers.setTimeout(() => { retry = undefined; void open(); }, delay);
  }
  function lost(conn) {
    if (conn.done) return;
    finish(conn);
    if (conn === next) next = undefined;
    if (conn === live) live = undefined;
    if (closed) return;
    if (FEED_STOP_REASONS.has(conn.reason)) return stop(conn.reason);
    // 認証の前に落ちた・通ってすぐ落ちたのは失敗に数える（すぐ閉じられる接続を休まず開き続けない）
    if (!conn.authenticated || Date.now() - conn.since < 5_000) failures += 1;
    // 新しい券の接続だけが落ちたなら、今の接続が生きている間はそのまま（今の接続が閉じたら、つなぎ直す）
    if (!live) schedule();
  }

  async function open() {
    if (closed || next) return;
    const conn = {};
    next = conn;
    if (!live) report('connecting');
    let ticket;
    try {
      ({ ticket } = await authorize());
    } catch (error) {
      if (conn.done) return;
      conn.reason = error?.code;
      return lost(conn);
    }
    if (conn.done || closed) return;
    try {
      conn.ws = connect();
      conn.ws.binaryType = 'arraybuffer';
    } catch {
      return lost(conn);
    }
    const { ws } = conn;
    ws.addEventListener('open', () => {
      if (!conn.done) ws.send(encodeFrame(name, MESSAGE.auth, AUTH.token, ticket));
    });
    ws.addEventListener('message', event => {
      if (conn.done) return;
      const bytes = bytesOf(event.data);
      if (!bytes) return;
      try {
        const read = frameReader(bytes);
        if (read.string() !== name) return;
        const type = read.uint();
        if (type === MESSAGE.auth) {
          const kind = read.uint();
          if (kind === AUTH.denied) {
            conn.reason = read.string();
            return lost(conn);
          }
          if (kind === AUTH.authenticated) return authenticated(conn);
        } else if (type === MESSAGE.stateless && conn.authenticated) {
          let message;
          try { message = JSON.parse(read.string()); } catch { return; }
          if (message && typeof message === 'object') onMessage(message);
        }
      } catch { /* 読めないフレームは捨てる */ }
    });
    ws.addEventListener('close', event => {
      if (!conn.reason && typeof event?.reason === 'string' && event.reason) conn.reason = event.reason;
      lost(conn);
    });
    ws.addEventListener('error', () => { /* close が続いて届く */ });
  }

  function authenticated(conn) {
    if (conn.authenticated) return;
    conn.authenticated = true;
    conn.since = Date.now();
    if (Date.now() - (lastOpen ?? 0) > 5_000) failures = 0;
    lastOpen = Date.now();
    const previous = live;
    live = conn;
    if (next === conn) next = undefined;
    if (previous) finish(previous);
    conn.renew = timers.setTimeout(() => { if (live === conn) void open(); }, renewAfter);
    report('open');
    onOpen();
  }

  void open();
  return {
    close() {
      if (closed) return;
      closed = true;
      timers.clearTimeout(retry);
      for (const conn of [live, next]) if (conn) finish(conn);
      live = next = undefined;
      report('closed');
    },
    state: () => state,
  };
}
