import { createCandidateQueries } from './candidate-queries.mjs';
import { ownHostId } from './host-ref.mjs';
import { createAccountRequestCache } from './account-utils.mjs';
import { createEffortsLoader, modelsRequest, vocabKey } from './composer-vocab.mjs';
import { syncRequest, joinReply, OPEN_MESSAGES, WINDOW_MESSAGES, WINDOW_BYTES } from './history-sync.mjs';
import { createUsageSource } from './usage.mjs';
import { createSessionLoads } from './session-stream.mjs';
import { noteOlderLoad } from './history-open.mjs';
import { randomId } from './dom.mjs';

// Plus のストリーム接続（STREAM_TIMEOUT）と同じ待ち時間。停止中の復元待ちは読み手で加える。
const HISTORY_TIMEOUT_MS = 30_000;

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

/**
 * まとめて読んだ木（parentSessionIds で 1 回に読んだ分）を、会話ごとの行に分ける。
 * 分けた行の順は返ってきた順（記録に入った順）のまま。子の会話が孫の行も持つので、parentSessionId → 子の会話をたどる
 */
export function groupTaskTreeRows(ids, rows) {
  const byParent = new Map();
  for (const r of rows) {
    if (r?.parentSessionId == null) continue;
    if (!byParent.has(r.parentSessionId)) byParent.set(r.parentSessionId, []);
    byParent.get(r.parentSessionId).push(r);
  }
  const out = new Map();
  for (const id of ids) {
    const keep = new Set(), sessions = new Set([id]), queue = [id];
    while (queue.length) {
      for (const r of byParent.get(queue.shift()) ?? []) {
        if (keep.has(r.taskId)) continue;
        keep.add(r.taskId);
        if (r.sessionId && !sessions.has(r.sessionId)) { sessions.add(r.sessionId); queue.push(r.sessionId); }
      }
    }
    out.set(id, rows.filter(r => keep.has(r.taskId)));
  }
  return out;
}

export function createSessionStore({ cmd: request, conversationOnly = false, queryClient }) {
  const restricted = typeof conversationOnly === 'function' ? conversationOnly : () => Boolean(conversationOnly);
  const candidates = createCandidateQueries(queryClient);
  // モードの鍵は手元ならエージェントの id のまま、ほかのホストなら [エージェント, ホスト]（そのホストへ問い合わせる）
  const modesKey = (backend, hostId) => (hostId ? JSON.stringify([backend, hostId]) : backend);
  const modes = candidates('modes', key => {
    const [backend, hostId] = key.startsWith('[') ? JSON.parse(key) : [key];
    return request('modes', hostId ? { backend, hostId } : { backend });
  });
  const models = candidates('models', key => {
    const [backend, account, cwd, hostId] = JSON.parse(key);
    return request('models', modelsRequest({ backend, account, cwd, hostId }));
  }, { accept: value => Boolean(Object.keys(value ?? {}).length) });
  const modesOfKey = key => { const [backend, , , hostId] = JSON.parse(key); return modesKey(backend, hostId); };
  const vocab = {
    peek(key) {
      const modelRows = models.peek(key);
      return modelRows && { modes: modes.peek(modesOfKey(key)) ?? {}, models: modelRows };
    },
    // 見つけるのは手元の一覧から（ほかのホストの一覧は鍵の 4 つ目にホストが付き、手元の代わりにしない）
    find(backend, account, exact) {
      const entries = models.entries().filter(([key]) => JSON.parse(key)[0] === backend && JSON.parse(key).length < 4);
      const row = entries.find(([key]) => JSON.parse(key)[1] === account) ?? (exact ? undefined : entries.at(-1));
      return row ? vocab.peek(row[0]) : null;
    },
    async get(key, opts) {
      const [modeRows, modelRows] = await Promise.all([
        modes.get(modesOfKey(key)).catch(() => null),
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
  const lineages = createAccountRequestCache({ read: id => request('lineage', { sessionId: id }), accept: result => Boolean(result) });
  let header = null;

  /**
   * 会話の子の木の読み口。extra は agentTasks に足す引数（outline: 木の骨組みだけの行）。
   * 木の全部の行（trees）と骨組み（outlines）は別の控えにする（骨組みの行は短く、全部の行の代わりにはならない）
   */
  function createTreeReader(extra = {}) {
    const cache = createAccountRequestCache({ read: id => request('agentTasks', { sessionId: id, tree: true, ...extra }), accept: Array.isArray });
    // まとめて読んでいる間の控え（id -> その会話の行の約束）。同じ会話を二重に読まない
    const loads = new Map();
    // つなぎ直した後に、つなぎ直す前の要求の答えを覚えないための世代（id ごとの版も見る）
    let generation = 0;
    const version = new Map();

    /**
     * いくつかの会話の木を、まだ持っていない分だけ 1 回の要求でまとめて読む。返すのは id -> 行の Map。
     * スレッドは会話が多く、開くたびに会話の数だけ agentTasks を出していた（Issue #466）
     */
    function read(ids, { refresh = false } = {}) {
      const unique = [...new Set(ids.filter(Boolean))];
      if (!unique.length) return Promise.resolve(new Map());
      if (restricted()) return Promise.resolve(new Map(unique.map(id => [id, null])));
      const done = new Map(), need = [], waiting = new Map();
      for (const id of unique) {
        if (!refresh && cache.cache.has(id)) done.set(id, Promise.resolve(cache.cache.get(id)));
        else if (loads.has(id)) waiting.set(id, loads.get(id));
        else need.push(id);
      }
      const startedIn = generation, versions = new Map(need.map(id => [id, version.get(id) ?? 0]));
      if (need.length) {
        // 1 回の要求で根に指定できるのは 100 会話まで（delegation.tasks の上限）。それを超えるスレッドは分けて読む
        const chunks = [];
        for (let offset = 0; offset < need.length; offset += 100) chunks.push(need.slice(offset, offset + 100));
        const request_ = Promise.all(chunks.map(chunk => request('agentTasks', { sessionIds: chunk, tree: true, ...extra }).then(rows => {
          const grouped = Array.isArray(rows) ? groupTaskTreeRows(chunk, rows) : null;
          // 読んでいる間に捨てられた会話の答えは覚えない（つなぎ直し・その会話の変更）
          if (grouped && startedIn === generation) for (const id of chunk) {
            if ((version.get(id) ?? 0) === versions.get(id)) cache.cache.set(id, grouped.get(id) ?? []);
          }
          return grouped;
        }).catch(() => null))).then(results => {
          const merged = new Map();
          for (const grouped of results) if (grouped) for (const [id, rows] of grouped) merged.set(id, rows);
          return merged;
        }).finally(() => { for (const id of need) loads.delete(id); });
        for (const id of need) loads.set(id, request_.then(grouped => grouped?.get(id) ?? null));
      }
      const all = new Map([...done, ...waiting]);
      for (const id of need) all.set(id, loads.get(id));
      return Promise.all([...all].map(async ([id, promise]) => [id, await promise])).then(entries => new Map(entries));
    }

    return {
      cache, read,
      invalidate(task) {
        if (!task) { generation++; loads.clear(); return cache.invalidate(); }
        for (const id of cache.keys()) {
          if (id === task.parentSessionId || cache.cache.get(id)?.some(row =>
            row.taskId === task.taskId || (row.sessionId && row.sessionId === task.parentSessionId))) {
            version.set(id, (version.get(id) ?? 0) + 1);
            cache.invalidate(id);
          }
        }
      },
    };
  }

  // 保存済み・読み込み中の木と無効化の世代はホストごとに持つ。
  const readers = new Map();
  function taskReaders(hostId) {
    if (!readers.has(hostId)) {
      const target = hostId ? { hostId } : {};
      readers.set(hostId, { trees: createTreeReader(target), outlines: createTreeReader({ ...target, outline: true }) });
    }
    return readers.get(hostId);
  }

  function invalidateVocab(backend) {
    models.invalidate(key => !backend || JSON.parse(key)[0] === backend);
    efforts.invalidate(selection => !backend || selection.backend === backend);
  }

  async function refreshVocab(backend, account, cwd, hostId) {
    const key = vocabKey({ backend, account, cwd, hostId });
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
  async function loadHistory(args, prev = null, { window = false, bulk = false, open = false, onRequest, current = () => true } = {}) {
    // lazySummary: 圧縮の区切りの要約の本文は運ばせない（「要約を表示」を開いたときに /compaction-summary から取る。web/compaction-summary.mjs）
    const extra = window ? { lazy: true, lazyInput: true, lazySummary: true, tail: open ? OPEN_MESSAGES : WINDOW_MESSAGES, tailBytes: WINDOW_BYTES } : {};
    const delta = prev ? syncRequest(prev.messages, prev.presents, { base: prev.base ?? 0, presentBase: prev.presentBase ?? 0 }) : null;
    const opened = data => ({ ...data, base: Number.isInteger(data?.base) ? data.base : 0, presentBase: Number.isInteger(data?.presentBase) ? data.presentBase : 0 });
    async function read(payload) {
      if (!open) return request('loadSession', payload, { bulk });
      const historyRequestId = randomId();
      onRequest?.(historyRequestId);
      try {
        const reply = await request('loadSession', { ...payload, historyRequestId }, { bulk, timeoutMs: HISTORY_TIMEOUT_MS });
        console.info('[history-request]', historyRequestId, 'received');
        return reply;
      } catch (error) {
        console.info('[history-request]', historyRequestId, error?.noReply ? 'timeout' : 'failed');
        throw error;
      }
    }
    const data = await read({ ...args, ...extra, ...delta });
    if (!delta || !current()) return opened(data);
    const joined = joinReply(prev, data, delta);
    if (joined === null) return opened(data);
    if (joined === false) return opened(await read({ ...args, ...extra }));
    const { from, total, presentFrom, presentTotal, ...rest } = data;
    return { ...rest, ...joined };
  }

  return {
    drafts: new Map(),
    loadHistory, updateHeader, vocab, efforts, usage, invalidateVocab, refreshVocab,
    // 手前の読み足しは、開いた直後の印（web/history-open.mjs）にも数える（読まずに足したかを見る）
    loadOlderHistory: (sessionId, older) => { noteOlderLoad(sessionId); return request('loadSession', { sessionId, lazy: true, lazyInput: true, lazySummary: true, older }, { bulk: true }); },
    invalidateHeader() { header = null; },
    reconnect() {
      header = null;
      modes.invalidate(); invalidateVocab(); worktrees.invalidate(); gitStatus.invalidate(); folders.invalidate(); usageReads.invalidate();
      gitRoots.clear(); readers.clear(); lineages.invalidate();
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
    taskTree: (id, { hostId } = {}) => restricted() ? Promise.resolve(null) : taskReaders(hostId).trees.cache.get(id),
    // いくつかの会話の木を 1 回に読む（id -> 行の Map）。持っている分は読み直さない
    taskTrees: (ids, options) => taskReaders(options?.hostId).trees.read(ids, options),
    // いくつかの会話の木の骨組み（taskId・親・子の会話・状態・題・時刻だけの短い行）を 1 回に読む。補助パネルを閉じている間の入口の数に使う
    taskOutlines: (ids, options) => taskReaders(options?.hostId).outlines.read(ids, options),
    invalidateTaskTrees(task, { hostId } = {}) {
      const { trees, outlines } = taskReaders(hostId);
      trees.invalidate(task);
      outlines.invalidate(task);
    },
    tasks: async (ids, { hostId } = {}) => restricted() || !ids.length ? [] : await request('agentTasks', { taskIds: ids, ...(hostId ? { hostId } : {}) }) ?? [],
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
      // 手元の通知を一覧の取得前に開く。会話 ID だけではルーターがまだ宛先を引けない。
      const row = await request('invoke', { op: 'sessions.get', args: { sessionId: id }, hostId: ownHostId() });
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
