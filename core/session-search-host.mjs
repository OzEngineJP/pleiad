// The host resolves access and backend connections. The worker owns the index.
import { Worker } from 'node:worker_threads';
import * as conversations from './conversations.mjs';
import * as store from './store.mjs';
import { normalizeInput, toolInputText } from './session-search.mjs';
import { isInternalConversationMeta } from './channels/types.mjs';

const PAGE_SIZE = 32;
const emptySearch = { total: 0, partial: true, sessions: [] };
const emptyStatus = { indexed: 0, pending: 0, updatedAt: null };
const RETRY_MS = 1000;
const STALL_MS = 60_000;

export function createHostSessionSearch({
  file = ':memory:', listSessions, resolveBackend, onError = () => {},
  responseMs = 1500, createWorker = options => new Worker(new URL('./session-search-worker.mjs', import.meta.url), options),
}) {
  let active = null;
  let restart = null;
  let stopped = false;
  let sequence = 0;
  let status = emptyStatus;
  const refreshes = new Map();
  const deleted = new Set();
  // id -> { version, messages } read by loadSession, until the worker uses them.
  const opened = new Map();

  // Adapters that need a host connection can supply bounded pages. Omit tool
  // results, attachments, and other data the index will never use.
  async function source(state, id, full) {
    if (deleted.has(id)) throw new Error('Conversation deleted');
    const ref = await conversations.searchHistoryReference(id);
    const { taskNotices, relayed, rewind } = await store.get(id);
    const side = { taskNotices, relayed };
    if (ref && (!full || !ref.nativeId)) return { ref, side };
    if (!full) return null;
    const backend = await resolveBackend(id);
    if (backend?.searchTranscript) return { ref, side, rewind, backend: backend.searchTranscript };
    // Opening a conversation already read its history. Reading it again in
    // parallel doubles the load on the backend (Codex pages shrink to 1 row).
    const kept = opened.get(id);
    if (kept) opened.delete(id);
    const messages = kept?.messages ?? await backend?.getMessages?.(id) ?? [];
    const token = ++sequence;
    if (active === state) state.pages.set(token, messages);
    return { token, side };
  }

  function page(state, token, offset) {
    const messages = state.pages.get(token);
    if (!messages) throw new Error('History page expired');
    const next = Math.min(offset + PAGE_SIZE, messages.length);
    const done = next === messages.length;
    if (done) state.pages.delete(token);
    const rows = messages.slice(offset, next).map(m => m && ({
      role: m.role, kind: m.kind, uuid: m.uuid, at: m.at, text: m.text,
      command: m.command, internalTaskNotice: m.internalTaskNotice,
      searchToolInput: toolInputText(m.toolCalls),
    }));
    return { rows, next, done };
  }

  function rpc(state, method, args = [], timeout = 0, fallback) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = timeout && setTimeout(() => {
        state.pending.delete(id);
        resolve(fallback);
      }, timeout);
      state.pending.set(id, { resolve, reject, timer });
      try { state.worker.postMessage({ id, method, args, deadline: timeout ? Date.now() + timeout : null }); }
      catch (error) {
        clearTimeout(timer);
        state.pending.delete(id);
        reject(error);
      }
    });
  }

  function disconnect(state) {
    clearInterval(state.watchdog);
    for (const p of state.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Search worker stopped'));
    }
    state.pending.clear();
    state.pages.clear();
    if (active !== state) return;
    active = null;
    status = emptyStatus;
    scheduleRestart();
  }

  function scheduleRestart() {
    if (stopped || restart) return;
    restart = setTimeout(() => { restart = null; open(); }, RETRY_MS);
    restart.unref();
  }

  function report(id, error) { if (!stopped) onError(id, error); }

  function sendRefresh(state, id, version) {
    if (state.refreshes.get(id) === version) return;
    state.refreshes.set(id, version);
    rpc(state, 'refresh', [id]).then(() => {
      if (refreshes.get(id) === version) refreshes.delete(id);
    }, error => report(id, error)).finally(() => {
      if (state.refreshes.get(id) === version) state.refreshes.delete(id);
      if (opened.get(id)?.version === version) opened.delete(id);
    });
  }

  function open() {
    if (stopped || restart || active) return active;
    let worker;
    try { worker = createWorker({ workerData: { file }, execArgv: [] }); }
    catch (error) { report(null, error); scheduleRestart(); return null; }
    const state = active = { worker, pending: new Map(), pages: new Map(), refreshes: new Map(), lastMessage: Date.now() };
    worker.on('message', async message => {
      state.lastMessage = Date.now();
      if (message.type === 'heartbeat') {
        status = message.status;
      } else if (message.type === 'error') {
        report(message.conv, new Error(message.error));
      } else if (message.type === 'host') {
        let value, error;
        try {
          if (message.method === 'list') {
            value = (await listSessions()).filter(r => !isInternalConversationMeta(r)).map(r => ({
              id: r.id ?? r.sessionId, title: r.title, status: r.status, cwd: r.cwd,
              backend: r.backend, lastModified: r.lastModified, delegation: r.delegation
                ? { parentSessionId: r.delegation.parentSessionId } : null,
              parent: r.parent, bot: Boolean(r.bot),
            }));
          } else if (message.method === 'source') value = await source(state, ...message.args);
          else if (message.method === 'page') value = page(state, ...message.args);
          else throw new Error('Unknown search worker request');
        } catch (e) { error = String(e?.message ?? e); }
        if (active === state) {
          try { worker.postMessage({ hostReply: message.id, value, error }); }
          catch (e) { report(null, e); }
        }
      } else {
        const pending = state.pending.get(message.id);
        if (!pending) return;
        state.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error));
        else pending.resolve(message.value);
      }
    });
    worker.on('error', error => report(null, error));
    worker.once('exit', () => disconnect(state));
    state.watchdog = setInterval(() => {
      if (Date.now() - state.lastMessage > STALL_MS) worker.terminate().catch(error => report(null, error));
    }, 5000).unref();
    for (const id of deleted) rpc(state, 'remove', [id]).catch(error => report(id, error));
    rpc(state, 'start').catch(error => {
      report(null, error);
      if (active === state) worker.terminate().catch(e => report(null, e));
    });
    for (const [id, version] of refreshes) sendRefresh(state, id, version);
    return state;
  }

  async function read(method, args, fallback, timeout = responseMs) {
    const state = open();
    if (!state) return fallback;
    try { return await rpc(state, method, args, timeout, fallback); }
    catch (error) { report(null, error); return fallback; }
  }

  function refresh(id, messages) {
    if (!id || stopped || deleted.has(id)) return;
    const version = ++sequence;
    refreshes.set(id, version);
    if (Array.isArray(messages)) opened.set(id, { version, messages });
    else opened.delete(id);
    if (active) setImmediate(() => { if (active && refreshes.get(id) === version) sendRefresh(active, id, version); });
    else open();
  }

  return {
    async search(input) {
      normalizeInput(input);
      const result = await read('search', [input], emptySearch);
      const sessions = result.sessions.filter(row => !deleted.has(row.sessionId));
      return sessions.length === result.sessions.length ? result : { ...result, sessions, partial: true };
    },
    start() { open(); return Promise.resolve(); },
    status: () => status,
    async idle() {
      await new Promise(resolve => setImmediate(resolve));
      status = await read('idle', [], emptyStatus, 0);
    },
    refresh,
    ingest(id, messages) { refresh(id, messages); return !!id && !stopped && !deleted.has(id); },
    async outline(id) {
      if (deleted.has(id)) return null;
      const result = await read('outline', [id], null);
      return deleted.has(id) ? null : result;
    },
    async sentMessages(input) {
      const items = await read('sentMessages', [input], []);
      return items.filter(item => !deleted.has(item.sessionId));
    },
    remove(id) {
      if (!id || stopped) return;
      deleted.add(id);
      refreshes.delete(id);
      opened.delete(id);
      if (active) rpc(active, 'remove', [id]).catch(error => report(id, error));
      else open();
    },
    async stop() {
      stopped = true;
      clearTimeout(restart);
      if (active) await active.worker.terminate();
    },
  };
}
