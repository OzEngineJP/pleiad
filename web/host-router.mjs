// 会話の鍵 (hostId, sessionId) に応じてコマンド・承認・HTTP を各ホストの口へ振り分けるルーター（U-1-0）。
// 画面を配ったホストのサーバーへ、ほかのホストの会話や操作を中継しない（docs/decisions/single-screen-multi-host.md）。
import { canReadStoppedCommand } from './stopped-cloud-read.mjs';
import { isWakingQuery, stoppedMessageKey, stoppedTreatment } from './stopped-treatment.mjs';
import { STOPPED_MESSAGE_KEYS } from './stopped-when.mjs';
import { failureOf, HOST_READY } from './host-connection.mjs';
import { t } from './i18n.mjs';
import { hostStatusText, keepsSourceSession } from './workspace-hosts.mjs';
import { hostIdOf, isHostId, noHost } from './host-ref.mjs';
import { destinationOf } from './host-destinations.mjs';

export function makeResponse(reply) {
  // 生の Response（デスクトップの端末内プロキシへの直接取得）はそのまま返す。stream を捨てて作り直さない
  if (typeof Response !== 'undefined' && reply instanceof Response) return reply;
  const headerMap = new Map();
  for (const [k, v] of Object.entries(reply.headers ?? {})) headerMap.set(k.toLowerCase(), String(v));
  const bytes = reply.bytes instanceof Uint8Array ? reply.bytes : null;
  const stream = reply.body ?? null;
  const readBytes = async () => {
    if (bytes) return bytes;
    if (!stream) return new Uint8Array(0);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };
  return {
    ok: reply.status >= 200 && reply.status < 300,
    status: reply.status,
    headers: {
      get: name => headerMap.get(String(name).toLowerCase()) ?? null,
      entries: () => headerMap.entries(),
    },
    body: stream,
    async arrayBuffer() {
      const body = await readBytes();
      return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
    },
    async text() {
      if (reply.text && bytes) return reply.text();
      return new TextDecoder().decode(await readBytes());
    },
    async json() { return JSON.parse(await this.text()); },
    async blob() {
      const body = await readBytes();
      return new Blob([body], { type: headerMap.get('content-type') ?? 'application/octet-stream' });
    },
  };
}

// 送りが止まったクラウドの起動を待つ上限（起こす・起動の終わり・端末の接続までの合計）。これを過ぎたら、その時点の状態で
// 失敗にする（待ち続けて画面を固めない）。デスクトップ main が受付から 180 秒まで待つ（desktop/remote-hosts.cjs の
// CLOUD_OPEN_LIMIT_MS）ので、端末が中継へつなぐ 30 秒を足す。wake() の待ちもこの中に数える（足し算にしない）
export const WAKE_READY_LIMIT_MS = 210_000;
const TIMED_OUT = Symbol('timed-out');
// 同じ口を待っている送りの数え始め。あとから来た送り・つなぎ直し・画面の切り替えで、上限を足し直さない
const settleFlights = new WeakMap();
// 起動の途中とみなす状態（cloud-starting は cloud-stopped に畳まれて見える）。これ以外は待たずに結果が出たとみなす
const STARTING_STATES = new Set(['connecting', 'cloud-stopped']);
// 送る命令（会話を始める・続きを送る・添付を始める）。止まったクラウドを起こして待ってから届ける。
// op（invoke）のうち何を起こすかは、各 op の whenStopped（web/stopped-treatment.mjs）が決める。ここに op の名前の表は持たない
const SENDING = new Set(['newSession', 'sendMessage', 'attachStart', 'uploadStart', 'attachImport']);
// 一覧から従来の命令で送る書き込みもクラウドを起こす。PC への接続待ちは変えないので SENDING とは分ける。
const SIDEBAR_WRITES = new Set([
  'deleteSession', 'deleteUnsentSession', 'setTitle', 'setStatus', 'setGrouped',
  'createStatus', 'renameStatus', 'setStatusIcon',
  'compactConversation', 'setConversationAutoCompaction', 'setTurnSettings', 'setMode',
]);
// connecting の間に待つのはクラウドの口だけ（PC の口は今までどおり、待たずに失敗させる）
const CONNECTING_WAIT = new Set(['connecting']);
/** 口が ready になる（または起動の途中をやめる）まで、上限つきで待つ。先に今の状態を見る */
function awaitReady(connection, limitMs, { setTimer = setTimeout, clearTimer = clearTimeout, waiting = STARTING_STATES } = {}) {
  const settled = () => connection.state === HOST_READY || !waiting.has(connection.state);
  if (settled() || typeof connection.onState !== 'function') return Promise.resolve();
  return new Promise((resolve) => {
    let off = () => {};
    let timer = null;
    const done = () => { clearTimer(timer); off(); resolve(); };
    timer = setTimer(done, limitMs);
    off = connection.onState(() => { if (settled()) done(); }) ?? off;
    if (settled()) done();
  });
}

/** 読み直しでは PC への接続だけを急ぐ。再試行中に offline が再通知されても上限まで待つ。 */
export function retryBeforeRead(connection, limitMs = 10_000) {
  if (connection?.kind !== 'desktop' || connection.cloud || !['connecting', 'offline'].includes(connection.state)) return null;
  void connection.retry();
  return awaitReady(connection, limitMs, { waiting: new Set(['connecting', 'offline']) });
}

/** promise を ms まで待つ。先に過ぎたら TIMED_OUT（promise はそのまま続く） */
function withinLimit(promise, ms, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer = null;
  const limit = new Promise((resolve) => { timer = setTimer(() => resolve(TIMED_OUT), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimer(timer));
}

/**
 * 送信と作成で共通の起動待ち。待たなくてよい場合は同期で返す。
 * 上限は wake() を呼ぶ前から数え、wake() の待ちも ready の待ちも残りの時間で切る。
 * 同じ口を待つ送りは、最初の送りの数え始めを共有する（上限を足し直さない）。
 * mayWake が false なら、つなぎ直しを待つだけで起こさない。cause は起こした時の記録に残る名前（op の名前など）
 */
export function settleForSend(connection, { wakeReadyLimitMs = WAKE_READY_LIMIT_MS, setTimer, clearTimer, now = Date.now, mayWake = true, cause } = {}) {
  if (!((connection.state === 'cloud-stopped' && mayWake) || (connection.state === 'connecting' && connection.cloud))) return null;
  let flight = settleFlights.get(connection);
  if (!flight) settleFlights.set(connection, flight = { startedAt: now(), refs: 0 });
  flight.refs += 1;
  const timers = { setTimer, clearTimer };
  const left = () => Math.max(0, wakeReadyLimitMs - (now() - flight.startedAt));
  const settle = async () => {
    if (connection.state === 'cloud-stopped') {
      if (!mayWake) return;
      // 上限を過ぎた口を、もう一度起こして待ち直さない（その状態の失敗にする）
      if (left() === 0) return;
      // 1 回の送りで起こすのは 1 回まで
      const woke = await withinLimit(connection.wake(cause).catch(() => false), left(), timers);
      // wake() が返った時点では、口はまだ ready でないことがある。残りの時間で ready を待ってから判定する。
      // 起こせなかった（false）・上限に着いたときは、待っても来ないので待たずに判定へ進む
      if (woke !== false && woke !== TIMED_OUT) await awaitReady(connection, left(), timers);
      return;
    }
    if (connection.state === 'connecting' && connection.cloud) {
      // connecting が終わるまで待つ（cloud-stopped に落ちたら待ちをやめ、その状態の失敗にする）
      await awaitReady(connection, left(), { ...timers, waiting: CONNECTING_WAIT });
      if ((connection.kind === 'desktop' || connection.kind === 'peer') && connection.state === 'cloud-stopped') return settle();
    }
  };
  return settle().finally(() => { flight.refs -= 1; if (flight.refs === 0) settleFlights.delete(connection); });
}

/** (hostId, id) の組で持つ。同じ id を別のホストが名乗っても、先の持ち主を上書きしない */
function createHolders() {
  const byId = new Map(); // id -> Set<hostId>
  return {
    add(id, hostId) {
      let holders = byId.get(id);
      if (!holders) byId.set(id, holders = new Set());
      holders.add(hostId);
    },
    of(id) { return byId.has(id) ? [...byId.get(id)] : []; },
    /** 持ち主を 1 つに置き換える（画面が始めた送りの id。最後に始めたホストが持ち主） */
    replace(id, hostId) { byId.set(id, new Set([hostId])); },
    remove(id, hostId) {
      const holders = byId.get(id);
      if (!holders) return;
      holders.delete(hostId);
      if (holders.size === 0) byId.delete(id);
    },
  };
}

// 始めの命令だけが会話（sessionId）か送り先（hostId）を持ち、続きは id だけを持つ送り。続きは始めを受けたホストへ送る
// （web/attach-upload.mjs・web/folder-upload.mjs・web/paste-images.mjs）。id はホストが返す（uploadId）か、画面が付ける（importId）
const UPLOAD_FOLLOW_UPS = {
  attachChunk: 'attach', attachFinish: 'attach', attachCancel: 'attach',
  uploadChunk: 'folder', uploadFinish: 'folder', uploadCancel: 'folder',
};

/** 止まっている間は使えない操作の失敗。画面に出す文言の鍵（messageKey）を付ける（黙って握りつぶさない） */
function stoppedUnavailable(hostId, key) {
  // message も同じ文言にする: 失敗の message をそのまま画面に出す既存の場所（読み込み失敗・反応の失敗など）が、握りつぶさずに案内を出す
  return Object.assign(failureOf(hostId, 'cloud-stopped', { code: 'stopped-unavailable', message: t(key) }), { messageKey: key });
}

function ambiguousId(kind, hosts) {
  return Object.assign(new Error(`${kind} id is held by more than one host`), { code: 'ambiguous-id', hosts });
}

function unknownId(kind) {
  return Object.assign(new Error(`${kind} id has no known host`), { code: 'unknown-id' });
}

/**
 * @param {object} o
 * @param {() => string} [o.localHostId] 自分のホストの ID（hello の hostId）。分からない間は空
 * @param {(command: string, args: object, options?: object) => Promise<any>} o.localRequestHost
 * @param {ReturnType<typeof import('./host-connection.mjs').createHostConnections>} o.hostConnections
 * @param {() => number} [o.localGeneration]
 * @param {(sessionId: string) => boolean} [o.ownHasSession] 自分のホストの会話の一覧（state.sessions）にその id があるか。自分の会話は登録せずここで持ち主が分かる
 * @param {typeof fetch} [o.fetch]
 * @param {(state: string, connection?: object) => string} [o.statusMessage]
 * @param {number} [o.wakeReadyLimitMs]
 * @param {typeof setTimeout} [o.setTimer]
 * @param {typeof clearTimeout} [o.clearTimer]
 * @param {Set<string>} [o.pendingDestinations] 画面試験でだけ、宛先なしをまだ許す操作名を渡す
 * @param {(name: string) => void} [o.reportMissingDestination]
 * @param {() => number} [o.now] 起動待ちの上限の数え始めに使う時計（試験で差し替える）
 */
export function createHostRouter({
  localHostId = () => '',
  ownHasSession = () => false,
  localRequestHost,
  hostConnections,
  localGeneration = () => 0,
  fetch: send = globalThis.fetch?.bind(globalThis),
  statusMessage = (state, connection) => hostStatusText(state, connection),
  wakeReadyLimitMs = WAKE_READY_LIMIT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = Date.now,
  pendingDestinations = /** @type {any} */ (globalThis).__pleiadPendingDestinations,
  reportMissingDestination = (name) => console.warn(`[host-router] destination missing: ${name}`),
  // 直前に人がこの画面を押した・打ったか（分からない環境では押したとみなす）
  userActive = () => globalThis.navigator?.userActivation?.isActive !== false,
}) {
  /** @type {string | null} 今開いている会話のホスト。開くまでは自分のホスト */
  let openHostId = null;
  let currentSessionId = null;
  const reported = new Set();               // 宛先の無い名前の記録は 1 回ずつ
  const sessionHosts = createHolders();      // sessionId -> (hostId)
  const approvalHosts = createHolders();      // approval/permission id -> (hostId)
  const secretRequestHosts = createHolders(); // secrets.answerRequest の requestId -> (hostId)
  const shellRunHosts = createHolders();      // shell runId -> (hostId)
  // 送りかけの添付・フォルダー（uploadId）と、取りに行っている貼り付けた画像（importId）-> (hostId)。終わり・取り消しで消す
  const uploadHosts = { attach: createHolders(), folder: createHolders() };
  const imageImportHosts = createHolders();

  // localHostId は関数でも文字列でも受ける（host-connection.mjs と同じ形）
  const localIdNow = () => (typeof localHostId === 'function' ? localHostId() : localHostId) || '';
  /** 今開いているホスト。何も開いていなければ自分のホスト。どちらも分からなければ null（クラウド未起動の仮の ID もホストではない） */
  const currentNow = () => openHostId ?? (isHostId(localIdNow()) ? localIdNow() : null);
  const isOwn = (hostId) => hostId !== null && hostId === localIdNow();

  function noteSessionHost(sessionId, hostId) {
    if (typeof sessionId !== 'string' || !sessionId) return;
    sessionHosts.add(sessionId, hostIdOf(hostId, 'noteSessionHost'));
  }

  function setCurrent(hostId, sessionId = null) {
    openHostId = hostIdOf(hostId, 'setCurrent');
    currentSessionId = sessionId || null;
    if (currentSessionId) sessionHosts.add(currentSessionId, openHostId);
  }

  /** その会話を持つホスト。登録されたものに、自分のホストの一覧にあるものを足す */
  function holdersOfSession(sessionId) {
    const holders = sessionId ? [...sessionHosts.of(sessionId)] : [];
    const own = localIdNow();
    if (sessionId && own && !holders.includes(own) && ownHasSession(sessionId)) holders.push(own);
    return holders;
  }

  /** 会話のホスト。ホストが覚えていない会話は推測せず NO_HOST で失敗する（宛先は呼んだ側が持つ） */
  function hostOfSession(sessionId) {
    if (sessionId && sessionId === currentSessionId) return hostIdOf(currentNow(), 'session');
    const holders = holdersOfSession(sessionId);
    if (holders.length === 0) throw noHost('session');
    if (holders.length === 1) return holders[0];
    throw ambiguousId('session', holders);
  }

  /** 会話のホスト。ルーターがまだ知らない・複数のホストが持つ会話は null */
  function knownHostOfSession(sessionId) {
    if (sessionId && sessionId === currentSessionId) return currentNow();
    const holders = holdersOfSession(sessionId);
    return holders.length === 1 ? holders[0] : null;
  }

  /**
   * id の持ち主のホスト。記録の無い id は、自分のホストを開いているときは自分のホストへ送り、ほかのホストを開いているときは送らず失敗にする
   * （allowUnknownRemote が真の shell 停止だけ今のホスト）。複数のホストが同じ id を持つときは、どちらかへ黙って送らない
   * （承認・秘密の回答を別のホストへ渡さない）。明示の hostId があっても、持ち主ではないホストへは渡さない。
   * shell の止めだけは、今のホストが持っていればそれを選ぶ
   */
  function hostOfId(table, id, kind, { preferCurrent = false, explicitHost = null, allowUnknownRemote = false } = {}) {
    const holders = id ? table.of(id) : [];
    if (holders.length === 0) {
      const current = hostIdOf(currentNow(), kind);
      if (!allowUnknownRemote && !isOwn(current)) throw unknownId(kind);
      return current;
    }
    if (holders.length === 1) return holders[0];
    if (explicitHost && holders.includes(explicitHost)) return explicitHost;
    if (preferCurrent && holders.includes(currentNow())) return currentNow();
    throw ambiguousId(kind, holders);
  }

  function hostForRequest(command, args = {}) {
    const explicitHost = args?.hostId ? hostIdOf(args.hostId, command) : null;
    // 承認・秘密の回答・シェルの止めは、明示の hostId があっても持ち主のホストにだけ送る（ほかのホストへ渡さない）
    if (command === 'resolvePermission') return hostOfId(approvalHosts, args?.id, 'approval', { explicitHost });
    if (command === 'invoke' && args?.op === 'secrets.answerRequest') {
      return hostOfId(secretRequestHosts, args?.args?.requestId, 'secret request', { explicitHost });
    }
    if (command === 'stopShell') return hostOfId(shellRunHosts, args?.runId, 'shell run', { preferCurrent: true, explicitHost, allowUnknownRemote: true });
    // 添付・フォルダーの断片・終わり・取り消しと、画像の取り込みの取り消しは、始めを受けたホストへ（id しか持たないので、会話からは引けない）
    if (Object.hasOwn(UPLOAD_FOLLOW_UPS, command)) {
      return hostOfId(uploadHosts[UPLOAD_FOLLOW_UPS[command]], args?.uploadId, 'upload', { explicitHost });
    }
    if (command === 'attachImportCancel') return hostOfId(imageImportHosts, args?.importId, 'image import', { explicitHost });
    if (explicitHost) return explicitHost;
    const inner = command === 'invoke' ? args?.args : null;
    const sid = args?.sessionId ?? inner?.sessionId;
    if (typeof sid === 'string' && sid) return hostOfSession(sid);
    checkDestination(command === 'invoke' && typeof args?.op === 'string' ? args.op : null, command);
    // 宛先の無い残りは、この画面を配ったホスト自身の操作。hello が届く前は NO_HOST
    return hostIdOf(localIdNow(), command);
  }

  /**
   * 宛先の無い要求を、名前ごとの要否（web/host-destinations.mjs）で確かめる。ホストのものを書く操作は失敗にする（今開いているホストへ倒さない）。
   * ほかにホストで答えが変わる名前は、試験では失敗にし、ふだんは記録して自分のホストへ送る
   */
  function checkDestination(op, command) {
    const name = op ?? command;
    const rule = destinationOf(op ? 'op' : 'command', name);
    if (rule.required) throw noHost(name);
    if (rule.kind !== 'host') return;
    if (pendingDestinations) {
      if (!pendingDestinations.has(name)) throw noHost(name);
      return;
    }
    if (reported.has(name)) return;
    reported.add(name);
    reportMissingDestination(name);
  }

  /**
   * 送りの始めを受けたホストを覚え、終わり・取り消しで忘れる。フォルダーの uploadId は中身から決まる（core/folder-uploads.mjs の uploadKey）ので、
   * 同じフォルダーを別のホストへ送り直したら、最後に始めたホストを持ち主にする
   */
  function noteUpload(command, targetHost, result) {
    if (command === 'attachStart' || command === 'uploadStart') {
      const id = result?.uploadId;
      if (typeof id === 'string' && id) uploadHosts[command === 'attachStart' ? 'attach' : 'folder'].replace(id, targetHost);
    }
  }

  function forgetUpload(command, args, targetHost, result) {
    const kind = UPLOAD_FOLLOW_UPS[command];
    if (!kind || command.endsWith('Chunk')) return;
    // 終わりが失敗した・確認待ち（needsConfirm）のものは、続く取り消し・やり直しのために覚えておく
    if (command.endsWith('Finish') && (!result || result.needsConfirm)) return;
    uploadHosts[kind].remove(args?.uploadId, targetHost);
  }

  async function requestHost(command, args = {}, options = {}) {
    const targetHost = hostForRequest(command, args);
    // 取り込みの取り消しは取り込みの返事より先に来る（取りに行っている途中で札を外す）ので、送る前に覚える
    const importId = command === 'attachImport' && typeof args?.importId === 'string' && args.importId ? args.importId : null;
    if (importId) imageImportHosts.replace(importId, targetHost);
    // 取り込みがまだ送られていない（起動待ち）うちの取り消しは、ホストへ届かなくても覚えておき、起動後に取り込みを送らない
    if (command === 'attachImportCancel') imageImportHosts.remove(args.importId, targetHost);
    let result = null;
    try {
      result = await dispatch(command, args, targetHost, options);
      noteUpload(command, targetHost, result);
      return result;
    } finally {
      if (importId) imageImportHosts.remove(importId, targetHost);
      forgetUpload(command, args, targetHost, result);
    }
  }

  async function dispatch(command, args, targetHost, { prepareSend, ...options } = {}) {
    // 共有・許可の操作は宛先を付けたまま送る（受けた PC が自分あてかを確かめて断れるように）
    const { addressed } = command === 'invoke' ? destinationOf('op', args?.op) : destinationOf('command', command);
    const hasHostField = !addressed && args && Object.hasOwn(args, 'hostId');
    const clean = hasHostField ? (() => { const copy = { ...args }; delete copy.hostId; return copy; })() : args;
    // 別のホストで作る新しい会話には、元ホストの sourceSessionId を引き継ぎ元として渡さない
    const payload = command === 'newSession' && clean?.sourceSessionId
      && !keepsSourceSession(clean.sourceSessionId, targetHost, { sessionHost: knownHostOfSession })
      ? { ...clean, sourceSessionId: null }
      : clean;
    // 止まったクラウドへ送るときは、起こして起動の終わりまで待ってから届ける（送った文は失わない）。
    // 起動の途中なら、クラウドの口だけは待つ（起こしはしない）
    const treatment = command === 'invoke' ? stoppedTreatment(payload?.op, payload?.args, options) : null;
    const sending = SENDING.has(command) || SIDEBAR_WRITES.has(command) || treatment === 'wake';
    // 読むだけの op は、止まっていると分かっている口を人が操作して読む時だけ起こす。つなぎ直し中の読み直しと、画面の描き直しは起こさない
    const query = treatment === 'wake' && isWakingQuery(payload.op);
    const settling = (connection) => ({ wakeReadyLimitMs, setTimer, clearTimer, now, cause: payload?.op ?? command,
      mayWake: !query || (connection.state === 'cloud-stopped' && userActive()) });
    // 止まっている間は使えない操作（起こさない）。読めない・起こさない操作は、文言の鍵つきの失敗にする
    const unavailableKey = stoppedMessageKey(treatment);
    async function sendPrepared(connection, send, waited) {
      if (command === 'attachImport' && payload?.importId && !imageImportHosts.of(payload.importId).includes(targetHost)) {
        throw Object.assign(new Error('image import cancelled'), { code: 'cancelled' });
      }
      if (command !== 'sendMessage' || !prepareSend) return send(command, payload, options);
      const generation = connection.generation;
      const prepared = await prepareSend(payload, (name, args) => send(name, args, options), waited);
      if (connection.generation !== generation || connection.state !== HOST_READY) {
        const state = connection.state === HOST_READY ? 'connecting' : connection.state;
        throw Object.assign(failureOf(targetHost, state, { message: statusMessage(state, connection) }), { commandRejected: true });
      }
      return send(command, prepared, options);
    }
    if (isOwn(targetHost)) {
      if (sending) {
        // ブラウザーの土台が止まったクラウドでも、送るなら起こして待ってから届ける
        const local = hostConnections.hostConnection(targetHost);
        const wait = settling(local);
        const waiting = settleForSend(local, wait);
        if (waiting) await waiting;
        if (!wait.mayWake && local.state === 'cloud-stopped') throw stoppedUnavailable(targetHost, STOPPED_MESSAGE_KEYS.background);
        if (waiting) {
          if (local.cloud && local.state !== HOST_READY) {
            const { state } = local;
            throw failureOf(targetHost, state, { message: statusMessage(state) });
          }
        }
        return sendPrepared(local, localRequestHost, Boolean(waiting));
      }
      if (canReadStoppedCommand(command, payload)) {
        const local = hostConnections.hostConnection(targetHost);
        if (local.canReadStopped) return local.command(command, payload, options);
      }
      if (unavailableKey) {
        const local = hostConnections.hostConnection(targetHost);
        if (local.state === 'cloud-stopped') throw stoppedUnavailable(targetHost, unavailableKey);
      }
      return localRequestHost(command, payload, options);
    }
    const connection = hostConnections.hostConnection(targetHost);
    const wait = sending ? settling(connection) : null;
    const waiting = wait && settleForSend(connection, wait);
    if (waiting) await waiting;
    // 起動を待っていない口の op だけ、デスクトップの connecting を待つ（クラウドへの送りは上で待った。PC への会話の送りは今までどおり待たずに失敗させる）
    if (!waiting && !SENDING.has(command) && connection.kind === 'desktop' && connection.state === 'connecting') {
      await awaitReady(connection, wakeReadyLimitMs, { setTimer, clearTimer, waiting: CONNECTING_WAIT });
    }
    const refusedKey = unavailableKey ?? (wait?.mayWake === false ? STOPPED_MESSAGE_KEYS.background : null);
    if (refusedKey && connection.state === 'cloud-stopped') {
      throw stoppedUnavailable(targetHost, refusedKey);
    }
    // 止まったクラウドでも、読み取りは stopped-read が答える（起こさない）。送りは上で起こしてから届く
    if (connection.state !== HOST_READY && !(connection.canReadStopped && !sending)) {
      const message = statusMessage(connection.state, connection);
      throw failureOf(targetHost, connection.state, {
        ...(connection.kind === 'none' ? { code: 'no-transport' } : {}),
        message,
      });
    }
    const result = await sendPrepared(connection, connection.command.bind(connection), Boolean(waiting));
    if (command === 'newSession' && result?.sessionId) {
      sessionHosts.add(result.sessionId, targetHost);
    }
    return result;
  }

  /** ホストから届いたイベントの帰属を、届いた口の hostId だけで記録する（本文のホスト ID は使わない） */
  function recordEvent(hostId, event) {
    if (!event || typeof event !== 'object') return;
    const source = hostIdOf(hostId, 'recordEvent');
    if (event.type === 'waitingCards' && Array.isArray(event.cards)) {
      for (const card of event.cards) {
        if (card?.id) approvalHosts.add(card.id, source);
        if (card?.secretRequest?.requestId) secretRequestHosts.add(card.secretRequest.requestId, source);
        if (card?.sessionId) noteSessionHost(card.sessionId, source);
      }
      return;
    }
    if (event.type === 'permission') {
      if (event.id) approvalHosts.add(event.id, source);
      if (event.secretRequest?.requestId) secretRequestHosts.add(event.secretRequest.requestId, source);
    }
    if (typeof event.type === 'string' && event.type.startsWith('shell.') && event.runId) {
      shellRunHosts.add(event.runId, source);
    }
    if (typeof event.sessionId === 'string' && event.sessionId) noteSessionHost(event.sessionId, source);
  }

  /** イベントが、今開いている会話 (currentHostId, currentSessionId) のものか */
  function matchesCurrent(hostId, sessionId) {
    if (!sessionId || sessionId !== currentSessionId) return false;
    return hostId === currentNow();
  }

  /** 会話のホストの口から HTTP を取得する（ファイルプレビュー・ページ・可視化等） */
  async function fetchForSession(sessionId, path, init = {}, options = {}) {
    return fetchForHost(hostOfSession(sessionId), path, init, options);
  }

  /** ホストの口から HTTP を取得する（会話を持たない面: ほかのホストのチャンネルの投稿の添付など） */
  async function fetchForHost(hostId, path, init = {}, { wake = false } = {}) {
    const targetHost = hostIdOf(hostId, 'fetch');
    if (isOwn(targetHost)) {
      return send(path, { credentials: 'same-origin', ...init });
    }
    const connection = hostConnections.hostConnection(targetHost);
    // 人が押した保存・プレビュー（wake）は、止まったクラウドを起こしてから取る。画像のインライン表示などの自動の取得は起こさない
    const waiting = wake && settleForSend(connection, { wakeReadyLimitMs, setTimer, clearTimer, now, cause: 'file' });
    if (waiting) await waiting;
    if (connection.state !== HOST_READY) {
      throw failureOf(targetHost, connection.state, { message: statusMessage(connection.state, connection) });
    }
    const reply = await connection.http(path, {
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      body: init.body ?? null,
      signal: init.signal,
    });
    return makeResponse(reply);
  }

  /** ほかのホストの原本を <img>/<a> が stream のまま読める URL（デスクトップの端末内プロキシ）。無ければ null */
  function mediaUrlForHost(hostId, path) {
    const targetHost = hostIdOf(hostId, 'mediaUrl');
    if (isOwn(targetHost)) return path;
    const connection = hostConnections.hostConnection(targetHost);
    return connection.state === HOST_READY ? connection.mediaUrl?.(path) ?? null : null;
  }

  function generationFor(hostId = currentNow()) {
    const target = hostIdOf(hostId, 'generation');
    if (isOwn(target)) return localGeneration();
    return hostConnections.hostConnection(target).generation;
  }

  return {
    noteSessionHost,
    setCurrent,
    hostOfSession,
    knownHostOfSession,
    hostForRequest,
    requestHost,
    recordEvent,
    matchesCurrent,
    fetchForSession,
    fetchForHost,
    mediaUrlForHost,
    generationFor,
    get currentHostId() { return currentNow(); },
    get currentSessionId() { return currentSessionId; },
  };
}
