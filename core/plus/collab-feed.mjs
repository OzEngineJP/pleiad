// Plus の collab（Hocuspocus）から、1 つのページの「保存された変更の知らせ」を受け取る口。
// 本文の送受は HTTP のページ同期（workspace-page-sync）のまま。ここは知らせを聞くだけで、Yjs の同期の手順は話さない。
// node の機能は使わない（ブラウザーでも読める）。WebSocket は呼んだ側が渡す（ブラウザーは globalThis.WebSocket、ホストは ws）。
//
// 手順（Plus の @hocuspocus/server 4.9.0 で確かめた値。Plus の services/collab の試験が同じ手順を守る）:
//   1 フレーム = varString(文書名) + varUint(種類) + 中身
//   送る: Auth(2) Token(0) varString(認証券) だけ
//   届く: Auth(2) Authenticated(2) varString('readonly'|'read-write') / Auth(2) PermissionDenied(1) varString(理由)
//         Stateless(5) varString(JSON)  … {version, scope, update} か {version, scope, structure}
// 在席とカーソル（Yjs の awareness）も同じ接続で運ぶ。本文は載らない。
//   送る: Awareness(1) varUint8Array(varUint(1) varUint(clientID) varUint(clock) varString(JSON の状態))
//         状態は {} か {cursor: {anchor, head}}（Yjs の相対位置）。誰かと色と名前は collab が決めて書き換える（送った user は捨てられる）
//   届く: 同じ形で、いま居る人の {user: {uid, name, color, kind}, cursor?} が clientID ごとに届く。null の状態は退席
// - 新しい awareness は clock 0 から始まり、受け手は clock 0 の状態を捨てる。最初の状態は clock 1 で送る
// - collab は 30 秒なにも届かない clientID を退席にする。10 秒ごとに clock を進めて同じ状態を送り直す
// - 接続は 45 秒ごとに作り直すので、clientID は接続ごとに変える（collab は 1 接続に 1 つの clientID しか認めない）
// 認証券は 60 秒で切れる。collab は、届いたフレームごとに券を確かめ、切れていれば 4403 TICKET_EXPIRED で閉じる。
// また 60 秒なにも届かない接続を閉じる（サーバーからは ping を送らない）。45 秒で新しい券の接続を先に開いてから古い方を閉じるので、
// 1 本の接続は 60 秒に届かない。Ping(9) は送らない（4.9.0 のサーバーに受け手が無く、届くたびにサーバーの記録に誤りが出る）。

const MESSAGE = { awareness: 1, auth: 2, stateless: 5 };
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
    bytes() {
      const length = reader.uint();
      if (at + length > bytes.length) throw new Error('Truncated collab frame');
      const part = bytes.subarray(at, at + length);
      at += length;
      return part;
    },
    done: () => at >= bytes.length,
  };
  return reader;
}

/** 送る awareness のフレーム（clientID 1 つ分） */
export function encodeAwarenessFrame(name, client, clock, state) {
  const update = [];
  writeVarUint(update, 1);
  writeVarUint(update, client);
  writeVarUint(update, clock);
  writeVarString(update, JSON.stringify(state));
  const out = [];
  writeVarString(out, name);
  writeVarUint(out, MESSAGE.awareness);
  writeVarUint(out, update.length);
  for (const byte of update) out.push(byte);
  return Uint8Array.from(out);
}
/** 届いた awareness の中身（Awareness(1) の種類を読んだあと）を [{ client, clock, state }] にする。退席の状態は null */
export function readAwareness(read) {
  const update = frameReader(read.bytes());
  const count = update.uint();
  if (count > 1_000) throw new Error('Invalid awareness update');
  const states = [];
  for (let index = 0; index < count; index += 1) {
    const client = update.uint();
    const clock = update.uint();
    let state;
    try { state = JSON.parse(update.string()); } catch { state = null; }
    states.push({ client, clock, state: state && typeof state === 'object' && !Array.isArray(state) ? state : null });
  }
  return states;
}

const bytesOf = data => data instanceof ArrayBuffer ? new Uint8Array(data)
  : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : undefined;
const randomClient = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
const COLOR = /^#[0-9a-fA-F]{6}$/;

/** 届いた状態から、画面に出す 1 人（本人は uid ごとに 1 人にまとめる）。人でないもの・形の崩れたものは null */
function personOf(state) {
  const user = state?.user;
  if (!user || typeof user !== 'object' || user.kind !== 'person') return null;
  if (typeof user.uid !== 'string' || !user.uid || user.uid.length > 128) return null;
  if (typeof user.name !== 'string' || !user.name || user.name.length > 64) return null;
  if (typeof user.color !== 'string' || !COLOR.test(user.color)) return null;
  return { uid: user.uid, name: user.name, color: user.color };
}

/** Plus の文書名（services/api/src/page-ticket.mjs と同じ形） */
export const collabDocumentName = ({ tenantId, workspaceId, pageId, generation }) =>
  `t/${tenantId}/w/${workspaceId}/p/${pageId}/g/${generation}`;
/** データベースの変更の知らせの文書名（Plus の docs/ops/workspace-databases.md の connection-ticket の document と同じ） */
export const databaseDocumentName = ({ tenantId, workspaceId, databaseId }) => `t/${tenantId}/w/${workspaceId}/db/${databaseId}`;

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
 * @param {(peers: Array<{ uid: string, name: string, color: string, cursor?: object }>) => void} [o.onPresence]
 *   このページを開いている「自分以外の人」。同じ人の 2 台は 1 人。変わったときだけ呼ぶ（初めの 1 回は自分の状態が戻るまで待つ）
 */
export function collabFeed({ name, authorize, connect, onOpen = () => {}, onMessage = () => {}, onStop = () => {}, onState = () => {}, onPresence = () => {},
  renewAfter = 45_000, maxDelay = 30_000, heartbeat = 10_000, presenceTimeout = 30_000, timers = globalThis }) {
  let closed = false;
  let live; // 認証の通った接続
  let next; // 開いている途中の接続
  let failures = 0;
  let lastOpen;
  let retry;
  let state;
  const report = value => { if (state !== value) { state = value; onState(value); } };

  // 在席。remote = 届いた clientID ごとの状態、mine = 自分の clientID（作り直した接続の分も。遅れて戻る自分の分を他人に数えない）
  const clock = () => timers.now?.() ?? Date.now();
  const remote = new Map();
  const mine = new Set();
  let local = {};
  let selfUid;
  let peers = [];
  let peersJson = '[]';
  let sweep;

  function compute() {
    if (selfUid === undefined) return []; // 自分の uid が戻るまで、自分の別の端末を他人として出さない
    const byUid = new Map();
    for (const entry of remote.values()) {
      const person = personOf(entry.state);
      if (!person || person.uid === selfUid) continue;
      let found = byUid.get(person.uid);
      if (!found) byUid.set(person.uid, found = { ...person, since: entry.since, cursorAt: -Infinity });
      found.since = Math.min(found.since, entry.since);
      // 同じ人が 2 台なら、最後に動かした方のカーソルを出す
      if (entry.state.cursor && typeof entry.state.cursor === 'object' && entry.changed >= found.cursorAt) {
        found.cursor = entry.state.cursor;
        found.cursorAt = entry.changed;
      }
    }
    return [...byUid.values()]
      .sort((a, b) => a.since - b.since || (a.uid < b.uid ? -1 : 1))
      .map(({ uid, name: shown, color, cursor }) => ({ uid, name: shown, color, ...(cursor && { cursor }) }));
  }
  function publish() {
    peers = compute();
    const json = JSON.stringify(peers);
    if (json === peersJson) return;
    peersJson = json;
    onPresence(peers);
  }
  function reset(quiet) {
    remote.clear();
    timers.clearTimeout(sweep);
    sweep = undefined;
    if (quiet) { peers = []; peersJson = '[]'; } else publish();
  }
  function armSweep() {
    if (sweep || closed || !remote.size) return;
    sweep = timers.setTimeout(() => {
      sweep = undefined;
      const limit = clock() - presenceTimeout;
      let gone = false;
      for (const [id, entry] of remote) if (entry.seen < limit) { remote.delete(id); gone = true; }
      if (gone) publish();
      armSweep();
    }, Math.max(1_000, presenceTimeout / 3));
  }
  function receive(updates) {
    const at = clock();
    let changed = false;
    for (const { client, clock: version, state: sent } of updates) {
      const known = remote.get(client);
      if (mine.has(client)) {
        // 自分の状態が collab から戻った。collab が決めた uid がここで分かる
        if (sent && typeof sent.user?.uid === 'string' && selfUid !== sent.user.uid) { selfUid = sent.user.uid; changed = true; }
        continue;
      }
      if (known ? version < known.clock : version === 0) continue; // 古い・clock 0 は捨てる（y-protocols と同じ）
      if (!sent) {
        if (remote.delete(client)) changed = true;
        continue;
      }
      const json = JSON.stringify(sent);
      const same = known?.json === json;
      remote.set(client, { clock: version, state: sent, json, seen: at, since: known?.since ?? at, changed: same ? known.changed : at });
      if (!same) changed = true;
    }
    if (changed) publish();
    armSweep();
  }
  function announce(conn) {
    if (conn.done || !conn.authenticated) return;
    conn.clock += 1;
    try { conn.ws.send(encodeAwarenessFrame(name, conn.client, conn.clock, local)); } catch { /* 閉じている。close が続いて届く */ }
  }

  function finish(conn) {
    conn.done = true;
    timers.clearTimeout(conn.renew);
    timers.clearTimeout(conn.beat);
    try { conn.ws?.close(1000); } catch { /* もう閉じている */ }
  }
  function stop(reason) {
    if (closed) return;
    closed = true;
    timers.clearTimeout(retry);
    for (const conn of [live, next]) if (conn) finish(conn);
    live = next = undefined;
    reset(false);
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
    if (conn === live) { live = undefined; reset(false); } // つながっていない間の在席は分からない。つなぎ直した接続が、いまの全員を返す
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
        } else if (type === MESSAGE.awareness && conn.authenticated) {
          receive(readAwareness(read));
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
    // この接続だけの clientID で、いまの状態を送る（clock 1 から）。以後は同じ状態を送り直して、30 秒の退席にならないようにする
    conn.client = randomClient();
    conn.clock = 0;
    mine.add(conn.client);
    if (mine.size > 4) mine.delete(mine.values().next().value); // 古い接続の分は、uid が分かってからは他人として数えない（uid で外す）
    announce(conn);
    const beat = () => { conn.beat = timers.setTimeout(() => { announce(conn); beat(); }, heartbeat); };
    beat();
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
      reset(true);
      report('closed');
    },
    state: () => state,
    /** 自分のカーソル（Yjs の相対位置 {anchor, head}。無ければ null）を知らせる。つなぎ直した接続にも引き継ぐ。読むだけの人の分は collab が捨てる */
    setLocal(cursor) {
      const sent = cursor && typeof cursor === 'object' ? { cursor } : {};
      if (JSON.stringify(sent) === JSON.stringify(local)) return;
      local = sent;
      if (live) announce(live);
    },
    /** いま出す、自分以外の人 */
    peers: () => peers,
  };
}
