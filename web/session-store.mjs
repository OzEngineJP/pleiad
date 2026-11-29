import { createAccountRequestCache } from './agent-accounts.mjs';
import { createEffortsLoader, modelsRequest, vocabKey } from './composer-vocab.mjs';
import { syncRequest, joinReply, WINDOW_MESSAGES, WINDOW_BYTES } from './history-sync.mjs';
import { createUsageSource } from './usage.mjs';

function localSelection() {
  let value = { current: null, loadingSession: null };
  return { getState: () => value, setState: patch => { value = { ...value, ...patch }; } };
}

export function createSessionStore({ cmd, browserEmbedded = false, selection = localSelection() }) {
  const modes = createAccountRequestCache({ read: backend => cmd('modes', { backend }) });
  const models = createAccountRequestCache({
    read: key => {
      const [backend, account, cwd] = JSON.parse(key);
      return cmd('models', modelsRequest({ backend, account, cwd }));
    },
    accept: value => Boolean(Object.keys(value ?? {}).length),
  });
  const vocab = createAccountRequestCache({
    async read(key) {
      const [backend] = JSON.parse(key);
      const [modeRows, modelRows] = await Promise.all([
        modes.get(backend).catch(() => null),
        models.get(key).catch(() => null),
      ]);
      return { modes: modeRows ?? {}, models: modelRows ?? {} };
    },
    accept: value => Boolean(Object.keys(value.modes).length && Object.keys(value.models).length),
  });
  const efforts = createEffortsLoader({ cmd });
  const usage = createUsageSource((command, args) => browserEmbedded ? Promise.resolve(null) : cmd(command, args));
  const connections = {
    claude: createAccountRequestCache({ read: () => browserEmbedded ? {} : cmd('claudeAccounts') }),
    accounts: createAccountRequestCache({ read: async backend => browserEmbedded ? []
      : (await cmd('invoke', { op: 'accounts.list', args: { backend } })).accounts ?? [] }),
    endpoints: createAccountRequestCache({ read: () => browserEmbedded ? {} : cmd('compatEndpoints') }),
  };
  const worktrees = createAccountRequestCache({ read: key => cmd('worktreeCheck', JSON.parse(key)) });
  const gitRoots = new Map();
  const taskTrees = createAccountRequestCache({ read: id => cmd('agentTasks', { sessionId: id, tree: true }), accept: Array.isArray });
  const lineages = createAccountRequestCache({ read: id => cmd('lineage', { sessionId: id }), accept: result => Boolean(result) });
  let header = null;

  function invalidateVocab(backend) {
    for (const requests of [models, vocab]) {
      for (const key of requests.keys()) if (!backend || JSON.parse(key)[0] === backend) requests.invalidate(key);
    }
    efforts.invalidate(selection => !backend || selection.backend === backend);
  }

  async function refreshVocab(backend, account, cwd) {
    const key = vocabKey({ backend, account, cwd });
    await models.get(key, { refresh: true }).catch(() => {});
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
    const request = prev ? syncRequest(prev.messages, prev.presents, { base: prev.base ?? 0, presentBase: prev.presentBase ?? 0 }) : null;
    const opened = data => ({ ...data, base: Number.isInteger(data?.base) ? data.base : 0, presentBase: Number.isInteger(data?.presentBase) ? data.presentBase : 0 });
    const data = await cmd('loadSession', { ...args, ...extra, ...request }, { bulk });
    if (!request || !current()) return opened(data);
    const joined = joinReply(prev, data, request);
    if (joined === null) return opened(data);
    if (joined === false) return opened(await cmd('loadSession', { ...args, ...extra }, { bulk }));
    const { from, total, presentFrom, presentTotal, ...rest } = data;
    return { ...rest, ...joined };
  }

  return {
    get current() { return selection.getState().current; },
    set current(value) { if (selection.getState().current !== value) { selection.setState({ current: value }); header = null; } },
    get loadingSession() { return selection.getState().loadingSession; },
    set loadingSession(value) { selection.setState({ loadingSession: value }); },
    drafts: new Map(),
    loadHistory, updateHeader, vocab, efforts, usage, invalidateVocab, refreshVocab,
    invalidateHeader() { header = null; },
    reconnect() { header = null; modes.invalidate(); invalidateVocab(); worktrees.invalidate(); gitRoots.clear(); taskTrees.invalidate(); lineages.invalidate(); },
    connections,
    worktree: args => browserEmbedded ? Promise.resolve(null) : worktrees.get(JSON.stringify(args)),
    rememberGitRoot(cwd, root) { if (root) gitRoots.set(cwd, root); else gitRoots.delete(cwd); },
    invalidateWorktrees(affects = () => true) {
      for (const key of worktrees.keys()) {
        const args = JSON.parse(key);
        if (affects(args, worktrees.cache.get(key), gitRoots.get(args.cwd))) worktrees.invalidate(key);
      }
    },
    taskTree: id => browserEmbedded ? Promise.resolve(null) : taskTrees.get(id),
    invalidateTaskTrees(task) {
      if (!task) return taskTrees.invalidate();
      for (const id of taskTrees.keys()) {
        if (id === task.parentSessionId || taskTrees.cache.get(id)?.some(row =>
          row.taskId === task.taskId || (row.sessionId && row.sessionId === task.parentSessionId))) taskTrees.invalidate(id);
      }
    },
    tasks: async ids => browserEmbedded || !ids.length ? [] : await cmd('agentTasks', { taskIds: ids }) ?? [],
    lineage: id => browserEmbedded ? Promise.resolve(null) : lineages.get(id),
    invalidateLineage: () => lineages.invalidate(),
    invalidateLineageHistory(id) {
      lineages.invalidate(id);
      for (const [key, family] of lineages.cache) {
        if (family.sessions?.some(row => row.id === id)) lineages.invalidate(key);
      }
    },
    async isDelegated(id) {
      if (browserEmbedded) return false;
      const row = await cmd('invoke', { op: 'sessions.get', args: { sessionId: id } });
      return row?.delegated;
    },
  };
}
