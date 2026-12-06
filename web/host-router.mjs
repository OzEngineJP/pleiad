// 会話の鍵 (hostId, sessionId) に応じてコマンド・承認・HTTP を各ホストの口へ振り分けるルーター（U-1-0）。
// 画面を配ったホストのサーバーへ、ほかのホストの会話や操作を中継しない（docs/decisions/single-screen-multi-host.md）。
import { failureOf, HOST_READY } from './host-connection.mjs';
import { hostStatusText } from './workspace-hosts.mjs';

function makeResponse(reply) {
  const headerMap = new Map();
  for (const [k, v] of Object.entries(reply.headers ?? {})) headerMap.set(k.toLowerCase(), String(v));
  const bytes = reply.bytes instanceof Uint8Array ? reply.bytes : new Uint8Array(0);
  return {
    ok: reply.status >= 200 && reply.status < 300,
    status: reply.status,
    headers: {
      get: name => headerMap.get(String(name).toLowerCase()) ?? null,
      entries: () => headerMap.entries(),
    },
    async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); },
    async text() { return reply.text ? reply.text() : new TextDecoder().decode(bytes); },
    async json() { return reply.json ? reply.json() : JSON.parse(await this.text()); },
    async blob() { return new Blob([bytes], { type: headerMap.get('content-type') ?? 'application/octet-stream' }); },
  };
}

/**
 * @param {object} o
 * @param {() => string} [o.localHostId]
 * @param {(command: string, args: object, options?: object) => Promise<any>} o.localRequestHost
 * @param {ReturnType<typeof import('./host-connection.mjs').createHostConnections>} o.hostConnections
 * @param {() => number} [o.localGeneration]
 * @param {typeof fetch} [o.fetch]
 * @param {(state: string) => string} [o.statusMessage]
 */
export function createHostRouter({
  localHostId = () => '',
  localRequestHost,
  hostConnections,
  localGeneration = () => 0,
  fetch: send = globalThis.fetch?.bind(globalThis),
  statusMessage = (state) => hostStatusText(state),
}) {
  let currentHostId = 'local';
  let currentSessionId = null;
  const sessionHosts = new Map();      // sessionId -> hostId（最新の紐付け）
  const approvalHosts = new Map();     // approval/permission id -> hostId
  const secretRequestHosts = new Map(); // secrets.answerRequest の requestId -> hostId
  const shellRunHosts = new Map();     // shell runId -> hostId

  const normalizeHost = (hostId) => {
    if (!hostId || hostId === 'local') return 'local';
    const localId = localHostId?.() ?? '';
    return localId && hostId === localId ? 'local' : hostId;
  };

  function noteSessionHost(sessionId, hostId) {
    if (typeof sessionId !== 'string' || !sessionId) return;
    const normalized = normalizeHost(hostId);
    // いま開いている会話と同じ sessionId が別ホストの通知で届いたとき、開いている側のホストを上書きしない
    if (currentSessionId === sessionId && currentHostId !== normalized) return;
    sessionHosts.set(sessionId, normalized);
  }

  function setCurrent(hostId, sessionId = null) {
    currentHostId = normalizeHost(hostId);
    currentSessionId = sessionId || null;
    if (currentSessionId) sessionHosts.set(currentSessionId, currentHostId);
  }

  function hostOfSession(sessionId) {
    if (sessionId && sessionId === currentSessionId) return currentHostId;
    if (sessionId && sessionHosts.has(sessionId)) return sessionHosts.get(sessionId);
    return 'local';
  }

  /** 会話のホスト。ルーターがまだ知らない会話は null（hostOfSession は知らない会話を 'local' とみなす） */
  function knownHostOfSession(sessionId) {
    if (sessionId && sessionId === currentSessionId) return currentHostId;
    return sessionId && sessionHosts.has(sessionId) ? sessionHosts.get(sessionId) : null;
  }

  function hostForRequest(command, args = {}) {
    if (typeof args?.hostId === 'string' && args.hostId) return normalizeHost(args.hostId);
    if (command === 'resolvePermission') {
      if (args?.id && approvalHosts.has(args.id)) return approvalHosts.get(args.id);
      return currentHostId;
    }
    if (command === 'invoke' && args?.op === 'secrets.answerRequest') {
      const reqId = args?.args?.requestId;
      if (reqId && secretRequestHosts.has(reqId)) return secretRequestHosts.get(reqId);
      return currentHostId;
    }
    if (command === 'stopShell') {
      if (args?.runId && shellRunHosts.has(args.runId)) return shellRunHosts.get(args.runId);
      return currentHostId;
    }
    const inner = command === 'invoke' ? args?.args : null;
    const sid = args?.sessionId ?? inner?.sessionId;
    if (typeof sid === 'string' && sid) return hostOfSession(sid);
    return 'local';
  }

  async function requestHost(command, args = {}, options) {
    const targetHost = hostForRequest(command, args);
    const hasHostField = args && Object.hasOwn(args, 'hostId');
    const clean = hasHostField ? (() => { const copy = { ...args }; delete copy.hostId; return copy; })() : args;
    if (targetHost === 'local') return localRequestHost(command, clean, options);
    const connection = hostConnections.hostConnection(targetHost);
    if (command === 'newSession' && connection.state === 'cloud-stopped') {
      await connection.wake().catch(() => {});
    }
    if (connection.state !== HOST_READY) {
      const message = statusMessage(connection.state);
      throw failureOf(targetHost, connection.state, {
        ...(connection.kind === 'none' ? { code: 'no-transport' } : {}),
        message,
      });
    }
    // 別のホストで作る新しい会話には、元ホストの sourceSessionId を引き継ぎ元として渡さない
    const payload = command === 'newSession' && clean?.sourceSessionId && hostOfSession(clean.sourceSessionId) !== targetHost
      ? { ...clean, sourceSessionId: null }
      : clean;
    const result = await connection.command(command, payload, options);
    if (command === 'newSession' && result?.sessionId) {
      sessionHosts.set(result.sessionId, targetHost);
    }
    return result;
  }

  /** ホストから届いたイベントの帰属を、届いた口の hostId だけで記録する（本文のホスト ID は使わない） */
  function recordEvent(hostId, event) {
    if (!event || typeof event !== 'object') return;
    const source = normalizeHost(hostId);
    if (event.type === 'waitingCards' && Array.isArray(event.cards)) {
      for (const card of event.cards) {
        if (card?.id) approvalHosts.set(card.id, source);
        if (card?.secretRequest?.requestId) secretRequestHosts.set(card.secretRequest.requestId, source);
        if (card?.sessionId) noteSessionHost(card.sessionId, source);
      }
      return;
    }
    if (event.type === 'permission') {
      if (event.id) approvalHosts.set(event.id, source);
      if (event.secretRequest?.requestId) secretRequestHosts.set(event.secretRequest.requestId, source);
    }
    if (typeof event.type === 'string' && event.type.startsWith('shell.') && event.runId) {
      shellRunHosts.set(event.runId, source);
    }
    if (typeof event.sessionId === 'string' && event.sessionId) noteSessionHost(event.sessionId, source);
  }

  /** イベントが、今開いている会話 (currentHostId, currentSessionId) のものか */
  function matchesCurrent(hostId, sessionId) {
    if (!sessionId || sessionId !== currentSessionId) return false;
    return normalizeHost(hostId) === currentHostId;
  }

  /** 会話のホストの口から HTTP を取得する（ファイルプレビュー・ページ・可視化等） */
  async function fetchForSession(sessionId, path, init = {}) {
    const targetHost = hostOfSession(sessionId);
    if (targetHost === 'local') {
      return send(path, { credentials: 'same-origin', ...init });
    }
    const connection = hostConnections.hostConnection(targetHost);
    if (connection.state !== HOST_READY) {
      throw failureOf(targetHost, connection.state, { message: statusMessage(connection.state) });
    }
    const reply = await connection.http(path, {
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      body: init.body ?? null,
      signal: init.signal,
    });
    return makeResponse(reply);
  }

  function generationFor(hostId = currentHostId) {
    const normalized = normalizeHost(hostId);
    if (normalized === 'local') return localGeneration();
    return hostConnections.hostConnection(normalized).generation;
  }

  return {
    normalizeHost,
    noteSessionHost,
    setCurrent,
    hostOfSession,
    knownHostOfSession,
    hostForRequest,
    requestHost,
    recordEvent,
    matchesCurrent,
    fetchForSession,
    generationFor,
    get currentHostId() { return currentHostId; },
    get currentSessionId() { return currentSessionId; },
  };
}
