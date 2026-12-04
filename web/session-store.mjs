import { createCandidateQueries } from './candidate-queries.mjs';
import { createAccountRequestCache } from './agent-accounts.mjs';
import { createEffortsLoader, modelsRequest, vocabKey } from './composer-vocab.mjs';
import { syncRequest, joinReply, WINDOW_MESSAGES, WINDOW_BYTES } from './history-sync.mjs';
import { createUsageSource } from './usage.mjs';
import { createSessionLoads } from './session-stream.mjs';
import { noteOlderLoad } from './history-open.mjs';

/** The selected conversation and its pending history/replay belong to one surface. */
export function createConversationSelection({ read, drafts, history, selected, connectionGeneration }) {
  const loads = createSessionLoads();
  let selection = null;
  let currentId = null;

  function cancel() {
    if (selection) loads.cancel(selection);
    selection = null;
  }

  return {
    get currentId() { return currentId; },
    get loadingId() { return selection?.id ?? null; },
    cancel,
    clear() { cancel(); currentId = null; },
    capture: event => loads.capture(event, currentId),
    async open(id, { quiet = false, fresh = false, previous = null, restoreDraft = !quiet, ...options } = {}) {
      cancel();
      const before = currentId;
      currentId = id;
      const load = selection = loads.begin(id);
      const generation = connectionGeneration();
      const current = () => selection === load && generation === connectionGeneration();
      const atOpen = drafts.get(id);
      const replay = (data, opts) => loads.replay(load, data, { ...opts, current });
      const restore = data => current() && restoreDraft && (!fresh || data?.draft) && drafts.restore(id, data?.draft, atOpen);
      try {
        if (before && before !== id) drafts.save(before).catch(() => {});
        selected(id, { before, quiet, fresh, ...options });
        if (!current()) return false;
        const data = await read(id, { fresh, previous, current });
        if (!current() || !data) return false;
        await history.paint(id, data, { quiet, fresh, ...options, current, replay, restore: () => restore(data) });
        if (!current()) return false;
        restore(data);
        return true;
      } catch (error) {
        if (!current()) return false;
        throw error;
      } finally {
        loads.cancel(load);
        if (selection === load) selection = null;
      }
    },
  };
}

export function createSessionStore({ cmd: request, conversationOnly = false, queryClient }) {
  const restricted = typeof conversationOnly === 'function' ? conversationOnly : () => Boolean(conversationOnly);
  const candidates = createCandidateQueries(queryClient);
  const modes = candidates('modes', backend => request('modes', { backend }));
  const models = candidates('models', key => {
    const [backend, account, cwd] = JSON.parse(key);
    return request('models', modelsRequest({ backend, account, cwd }));
  }, { accept: value => Boolean(Object.keys(value ?? {}).length) });
  const vocab = {
    peek(key) {
      const modelRows = models.peek(key);
      return modelRows && { modes: modes.peek(JSON.parse(key)[0]) ?? {}, models: modelRows };
    },
    find(backend, account, exact) {
      const entries = models.entries().filter(([key]) => JSON.parse(key)[0] === backend);
      const row = entries.find(([key]) => JSON.parse(key)[1] === account) ?? (exact ? undefined : entries.at(-1));
      return row ? vocab.peek(row[0]) : null;
    },
    async get(key, opts) {
      const [backend] = JSON.parse(key);
      const [modeRows, modelRows] = await Promise.all([
        modes.get(backend).catch(() => null),
        models.get(key, opts).catch(() => models.peek(key)),
      ]);
      return { modes: modeRows ?? {}, models: modelRows ?? {} };
    },
  };
  const efforts = createEffortsLoader({ cmd: request, candidates });
  const usageReads = candidates('usage', args => request('providerUsage', args), { staleTime: 0, gcTime: 0 });
  const usage = createUsageSource((command, args) => restricted() ? Promise.resolve(null) : request(command, args), {
    readUsage: args => restricted() ? Promise.resolve(null) : usageReads.get(args),
  });
  const connections = {
    claude: createAccountRequestCache({ read: () => restricted() ? {} : request('claudeAccounts') }),
    accounts: createAccountRequestCache({ read: async backend => restricted() ? []
      : (await request('invoke', { op: 'accounts.list', args: { backend } })).accounts ?? [] }),
    endpoints: createAccountRequestCache({ read: () => restricted() ? {} : request('compatEndpoints') }),
  };
  const worktrees = candidates('worktree', key => request('worktreeCheck', JSON.parse(key)));
  const gitStatus = candidates('gitStatus', ([args]) => request('gitStatus', args), { staleTime: 2_000, gcTime: 60_000 });
  const folders = candidates('folders', path => request('listDirs', { path }), { staleTime: 0, gcTime: 0 });
  const gitRoots = new Map();
  const taskTrees = createAccountRequestCache({ read: id => request('agentTasks', { sessionId: id, tree: true }), accept: Array.isArray });
  const lineages = createAccountRequestCache({ read: id => request('lineage', { sessionId: id }), accept: result => Boolean(result) });
  let header = null;

  function invalidateVocab(backend) {
    models.invalidate(key => !backend || JSON.parse(key)[0] === backend);
    efforts.invalidate(selection => !backend || selection.backend === backend);
  }

  async function refreshVocab(backend, account, cwd) {
    const key = vocabKey({ backend, account, cwd });
    return vocab.get(key, { refresh: true });
  }

  // Compare the values read by the header, independent of when an update was requested.
  function updateHeader(key, paint) {
    if (header?.key === key) return header.reply;
    const selection = { key };
    header = selection;
    const isCurrent = () => header === selection;
    selection.reply = Promise.resolve().then(() => isCurrent() && paint(isCurrent)).catch(error => {
      if (isCurrent()) header = null;
      throw error;
    });
    return selection.reply;
  }

  // The caller owns the stream subscription and replay buffer. Each open needs its own
  // delivery position, so completed history replies are not reused for another open.
  async function loadHistory(args, prev = null, { window = false, bulk = false, current = () => true } = {}) {
    const extra = window ? { lazy: true, lazyInput: true, tail: WINDOW_MESSAGES, tailBytes: WINDOW_BYTES } : {};
    const delta = prev ? syncRequest(prev.messages, prev.presents, { base: prev.base ?? 0, presentBase: prev.presentBase ?? 0 }) : null;
    const opened = data => ({ ...data, base: Number.isInteger(data?.base) ? data.base : 0, presentBase: Number.isInteger(data?.presentBase) ? data.presentBase : 0 });
    const data = await request('loadSession', { ...args, ...extra, ...delta }, { bulk });
    if (!delta || !current()) return opened(data);
    const joined = joinReply(prev, data, delta);
    if (joined === null) return opened(data);
    if (joined === false) return opened(await request('loadSession', { ...args, ...extra }, { bulk }));
    const { from, total, presentFrom, presentTotal, ...rest } = data;
    return { ...rest, ...joined };
  }

  return {
    drafts: new Map(),
    loadHistory, updateHeader, vocab, efforts, usage, invalidateVocab, refreshVocab,
    // 手前の読み足しは、開いた直後の印（web/history-open.mjs）にも数える（読まずに足したかを見る）
    loadOlderHistory: (sessionId, older) => { noteOlderLoad(sessionId); return request('loadSession', { sessionId, lazy: true, lazyInput: true, older }, { bulk: true }); },
    invalidateHeader() { header = null; },
    reconnect() {
      header = null;
      modes.invalidate(); invalidateVocab(); worktrees.invalidate(); gitStatus.invalidate(); folders.invalidate(); usageReads.invalidate();
      gitRoots.clear(); taskTrees.invalidate(); lineages.invalidate();
    },
    connections,
    gitStatus: (args, { cwd = args.cwd, fresh = false } = {}) => gitStatus.get([{ ...args, fresh }, cwd ?? ''], { refresh: fresh }),
    listFolders: path => folders.get(path),
    worktree: args => restricted() ? Promise.resolve(null) : worktrees.get(JSON.stringify(args)),
    rememberGitRoot(cwd, root) { if (root) gitRoots.set(cwd, root); else gitRoots.delete(cwd); },
    invalidateWorktrees(affects = () => true) {
      worktrees.invalidate((key, value) => {
        const args = JSON.parse(key);
        return affects(args, value, gitRoots.get(args.cwd));
      });
    },
    taskTree: id => restricted() ? Promise.resolve(null) : taskTrees.get(id),
    invalidateTaskTrees(task) {
      if (!task) return taskTrees.invalidate();
      for (const id of taskTrees.keys()) {
        if (id === task.parentSessionId || taskTrees.cache.get(id)?.some(row =>
          row.taskId === task.taskId || (row.sessionId && row.sessionId === task.parentSessionId))) taskTrees.invalidate(id);
      }
    },
    tasks: async ids => restricted() || !ids.length ? [] : await request('agentTasks', { taskIds: ids }) ?? [],
    lineage: id => restricted() ? Promise.resolve(null) : lineages.get(id),
    invalidateLineage: () => lineages.invalidate(),
    invalidateLineageHistory(id) {
      lineages.invalidate(id);
      for (const [key, family] of lineages.cache) {
        if (family.sessions?.some(row => row.id === id)) lineages.invalidate(key);
      }
    },
    async isDelegated(id) {
      if (restricted()) return false;
      const row = await request('invoke', { op: 'sessions.get', args: { sessionId: id } });
      return row?.delegated;
    },
  };
}

/**
 * @param {ReturnType<typeof import('./ui/data/ui-store.mjs').createUiStore>} store
 * @param {Pick<ReturnType<typeof createSessionStore>, 'invalidateHeader'>} sessionStore
 */
export function createSessionAccess(store, sessionStore) {
  return {
    currentId: () => store.getState().current,
    loadingId: () => store.getState().loadingSession,
    sessions: () => store.getState().sessions,
    /** @param {string | null} id */
    select(id) {
      if (id === store.getState().current) return;
      sessionStore.invalidateHeader();
      store.setState({ current: id });
    },
  };
}
