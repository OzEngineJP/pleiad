/**
 * Workspace data uses the host's authenticated HTTP channel.
 * @param {{ fetch?: typeof fetch, generation?: () => unknown }} options
 */
export function createWorkspaceHttpTransport({ fetch: send = globalThis.fetch.bind(globalThis), generation = () => 0 } = {}) {
  return {
    /**
     * @param {string} operation
     * @param {Record<string, unknown>} input
     * @param {{ signal?: AbortSignal }} options
     */
    async requestWorkspace(operation, input, { signal } = {}) {
      if (!/^[a-z][a-zA-Z]+$/.test(operation)) throw new TypeError('Invalid workspace operation');
      const started = generation();
      const response = await send('/workspace-data/' + operation, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      });
      const result = await response.json();
      signal?.throwIfAborted();
      if (started !== generation()) throw new DOMException('Workspace connection changed', 'AbortError');
      if (!response.ok) {
        throw Object.assign(new Error(result.message ?? 'Workspace request failed'), {
          code: result.code, status: response.status, quota: result.quota,
        });
      }
      return result;
    },
  };
}

/**
 * Owns one connection generation, including replies fetched outside the socket.
 * @param {{
 *   message: (key: string) => string,
 *   canSend: (command: string, args: Record<string, unknown>) => boolean,
 *   fetchBulk: (url: string) => Promise<unknown>
 * }} options
 */
export function createTransport({ message, canSend, fetchBulk }) {
  let connection = null;
  let sequence = 0;
  let generation = 0;
  const pending = new Map();
  const listeners = new Set();

  function settle(id, entry, complete, value) {
    if (pending.get(id) !== entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    complete(value);
  }

  function disconnect() {
    if (!connection) return;
    connection = null;
    const error = Object.assign(new Error(message('disconnected')), { disconnected: true });
    for (const [id, entry] of pending) settle(id, entry, entry.reject, error);
  }

  function receive(data, opened) {
    if (connection !== opened) return;
    const frame = JSON.parse(data);
    if (frame.kind !== 'response') {
      for (const listener of listeners) listener(frame, opened.generation);
      return;
    }
    const entry = pending.get(frame.id);
    if (!entry || entry.fetching) return;
    if (!frame.ok) {
      const error = Object.assign(new Error(String(frame.error)), { commandRejected: true, code: frame.code });
      settle(frame.id, entry, entry.reject, error);
    } else if (typeof frame.bulk === 'string') {
      entry.fetching = true;
      fetchBulk(frame.bulk).then(
        value => settle(frame.id, entry, entry.resolve, value),
        error => settle(frame.id, entry, entry.reject, error),
      );
    } else {
      settle(frame.id, entry, entry.resolve, frame.result);
    }
  }

  return {
    /** @param {WebSocket} socket @param {{ open: () => void, close: () => void }} lifecycle */
    attach(socket, lifecycle) {
      disconnect();
      const opened = connection = { socket, generation: ++generation };
      socket.onopen = () => { if (connection === opened) lifecycle.open(); };
      socket.onmessage = event => receive(event.data, opened);
      socket.onclose = () => {
        if (connection !== opened) return;
        disconnect();
        lifecycle.close();
      };
      socket.onerror = () => socket.close();
    },
    get generation() { return generation; },
    get connected() { return connection?.socket.readyState === WebSocket.OPEN; },
    close() { connection?.socket.close(); },
    /** @param {(frame: any, generation: number) => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** @param {string} command @param {Record<string, any>} args */
    request(command, args = {}, { timeoutMs = 0, bulk = false } = {}) {
      const socket = connection?.socket;
      return new Promise((resolve, reject) => {
        if (socket?.readyState !== WebSocket.OPEN || !canSend(command, args)) {
          reject(Object.assign(new Error(message('notConnected')), { commandRejected: true }));
          return;
        }
        const id = String(++sequence);
        const entry = { resolve, reject, timer: null, fetching: false };
        pending.set(id, entry);
        if (timeoutMs) entry.timer = setTimeout(() => {
          settle(id, entry, reject, Object.assign(new Error(message('noReply')), { noReply: true }));
        }, timeoutMs);
        try {
          socket.send(JSON.stringify({ kind: 'command', command, id, args, ...(bulk ? { bulk: true } : {}) }));
        } catch (error) {
          settle(id, entry, reject, error);
        }
      });
    },
  };
}
