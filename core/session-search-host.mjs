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

// 会話を開いたときの読み直しは、開いた直後の読み込み（窓の手前・子の一覧）が済むまで待つ。
// 同じ会話をこの間に読み直していれば頼まない（Pleiad で進んだ分はターンの終わりの refresh が写す）
const OPEN_DELAY_MS = 2000;
const OPEN_GAP_MS = 60_000;

// workspaceOf(id) … 会話のワークスペース（個人は null）。一覧の行に載せ、search(input, { workspaceId }) がそのワークスペースの会話だけを探す
// maskValues() … 伏せる秘密の値。抜粋を切るのは別のスレッドなので、値が差し替わるたびに渡す
export function createHostSessionSearch({
  file = ':memory:', listSessions, resolveBackend, onError = () => {}, workspaceOf = () => null, canSee = () => true,
  maskValues = () => undefined, responseMs = 1500, createWorker = options => new Worker(new URL('./session-search-worker.mjs', import.meta.url), options),
  openDelayMs = OPEN_DELAY_MS, openGapMs = OPEN_GAP_MS, now = Date.now,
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
  // id -> { timer, messages }: 開いた会話の、後に回した読み直し（refreshOpened）。id -> 最後に読み直しを頼んだ時刻
  const opening = new Map();
  const refreshedAt = new Map();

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
    // retain: false … 索引づくりで読んだ会話の本文はメモリに残さない（core/conversation-bodies.mjs）
    const messages = kept?.messages ?? await backend?.getMessages?.(id, { retain: false }) ?? [];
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
    const secrets = maskValues();
    if (secrets !== state.secrets) state.worker.postMessage({ method: 'secrets', args: [state.secrets = secrets] });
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
              parent: r.parent, bot: Boolean(r.bot), workspaceId: workspaceOf(r.id ?? r.sessionId) ?? null,
              origin: r.origin ?? null,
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

  function cancelOpening(id) {
    const pending = opening.get(id);
    if (!pending) return null;
    clearTimeout(pending.timer);
    opening.delete(id);
    return pending;
  }

  function refresh(id, messages) {
    if (!id || stopped || deleted.has(id)) return;
    cancelOpening(id);
    refreshedAt.set(id, now());
    const version = ++sequence;
    refreshes.set(id, version);
    if (Array.isArray(messages)) opened.set(id, { version, messages });
    else opened.delete(id);
    if (active) setImmediate(() => { if (active && refreshes.get(id) === version) sendRefresh(active, id, version); });
    else open();
  }

  // 会話を開いた（loadSession）ときの読み直し。開いた直後の読み込みと重ねないよう openDelayMs 後に回し、その間に開き直しても 1 回にまとめる（最後に読んだ履歴を渡す）。
  // openGapMs の間に読み直しを頼んでいれば頼まない。会話を開くたびに全量の写しを作り直さない
  function refreshOpened(id, messages) {
    if (!id || stopped || deleted.has(id)) return;
    const pending = opening.get(id);
    if (pending) { pending.messages = messages; return; }
    if (now() - (refreshedAt.get(id) ?? -Infinity) < openGapMs) return;
    const entry = { messages, timer: null };
    entry.timer = setTimeout(() => {
      if (opening.get(id) !== entry) return;
      opening.delete(id);
      refresh(id, entry.messages);
    }, openDelayMs);
    entry.timer.unref?.();
    opening.set(id, entry);
  }

  // 後に回した読み直しを今すぐ頼む（idle を待つ人に、頼んだ分の写しを済ませて返す）
  function flushOpening() {
    for (const id of [...opening.keys()]) {
      const pending = cancelOpening(id);
      if (pending) refresh(id, pending.messages);
    }
  }

  return {
    /** scope.workspaceId を渡すと、そのワークスペースの会話だけを探す（個人は null。省けば全部） */
    async search(input, scope = {}) {
      normalizeInput(input);
      const options = { ...(scope.workspaceId === undefined ? {} : { workspaceId: scope.workspaceId }), ...(scope.maskValues === undefined ? {} : { maskValues: scope.maskValues }) };
      const result = await read('search', Object.keys(options).length ? [input, options] : [input], emptySearch);
      const sessions = result.sessions.filter(row => !deleted.has(row.sessionId) && canSee(row.sessionId));
      return sessions.length === result.sessions.length ? result : { sessions, total: sessions.length, partial: true };
    },
    start() { open(); return Promise.resolve(); },
    status: () => status,
    async idle() {
      flushOpening();
      await new Promise(resolve => setImmediate(resolve));
      status = await read('idle', [], emptyStatus, 0);
    },
    refresh,
    refreshOpened,
    ingest(id, messages) { refresh(id, messages); return !!id && !stopped && !deleted.has(id); },
    async outline(id) {
      if (deleted.has(id)) return null;
      const result = await read('outline', [id], null);
      return deleted.has(id) ? null : result;
    },
    async sentMessages(input) {
      const result = await read('sentMessages', [input], { items: [], nextOffset: null });
      return { ...result, items: (result.items ?? []).filter(item => !deleted.has(item.sessionId)) };
    },
    remove(id) {
      if (!id || stopped) return;
      deleted.add(id);
      refreshes.delete(id);
      opened.delete(id);
      cancelOpening(id);
      refreshedAt.delete(id);
      if (active) rpc(active, 'remove', [id]).catch(error => report(id, error));
      else open();
    },
    async stop() {
      stopped = true;
      for (const id of [...opening.keys()]) cancelOpening(id);
      clearTimeout(restart);
      if (active) await active.worker.terminate();
    },
  };
}
