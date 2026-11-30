import { createDetailGate, createModalWatch, followMode, followsEvent, FOLLOW_INSURANCE_MS, gapFor, selectingIn, shouldHold, SUBAGENT_MIN_MS, typingIn } from './detail-follow.mjs';
import { HOST_ROW_STALE_MS, hostRowRunning, hostViewCursor, joinHostView, mergeHostTree } from './host-view.mjs';

const childEvents = new Set([
  'userMessage', 'userMessage.delivered', 'userMessage.dropped', 'text.delta', 'text.end',
  'thinking.start', 'thinking.delta', 'thinking.end', 'tool.start', 'tool.result', 'activity',
  'turnStart', 'turnResult', 'turnEnd', 'taskNotice', 'permission', 'question', 'permissionRequest', 'questionRequest',
  'permissionResolved', 'questionResolved', 'outboxChanged', 'contextWindow', 'compaction',
  'channelEvent', 'interruptionNote', 'modelSwitch', 'present',
]);

function target(item) {
  if (item?.group === 'command') return 'command';
  if (item?.host) return 'host';
  if (item?.source === 'native') return 'native';
  return item?.childId ? 'child' : 'ledger';
}

/** One detail owner per selection. H owns history painting and replay identity. */
export function createWorkDetail({
  operations, readChild = operations.childTimeline, mountHistory, mountComposer, mountRightPanel,
  mountCommand, currentSession, hostInfo, onHostTree, onStatus, hold, reread = () => false, now = Date.now,
}) {
  let active = null;
  let closed = false;
  const watch = createModalWatch(operations.watchModal);
  const documentHold = (root, urgent) => {
    const doc = root?.ownerDocument;
    return shouldHold({ typing: typingIn(root, doc?.activeElement), selecting: selectingIn(root, doc?.getSelection()), urgent });
  };
  const isHeld = hold ?? documentHold;
  const readsOnEvent = item => reread() || item.childId === currentSession();
  async function readLedger(item) {
    const status = await operations.taskStatus(item.taskId).catch(() => null);
    const messages = status?.result?.trim() ? [{
      role: 'assistant', text: status.result, backend: status.backend ?? item.backend,
      at: Number.isFinite(status.updatedAt) ? new Date(status.updatedAt).toISOString() : null,
    }] : [];
    return { messages, ledger: true };
  }

  async function read(owner, full, generation) {
    const { item, kind, remote } = owner;
    if (kind === 'child') {
      const [data, details] = await Promise.all([readChild(item.childId), operations.instructions(item.taskId)]);
      return { ...data, instructions: details.instructions ?? [] };
    }
    if (kind === 'native') return item.messages ? { messages: item.messages }
      : operations.loadSubagent(item.parentId ?? item.parentSessionId, item.agentId);
    if (kind !== 'host') return readLedger(item);
    const info = hostInfo(item.host.hostId);
    const response = !remote.ok && info?.online && info.view !== true ? { state: 'unsupported' }
      : await operations.hostTaskView({ taskId: item.taskId, hostId: item.host.hostId }, !full && remote.ok ? hostViewCursor(remote) : null)
        .catch(error => ({ state: 'failed', error: error.message }));
    if (active !== owner || owner.generation !== generation) return null;
    if (response.state === 'ok') {
      Object.assign(remote, joinHostView(remote, response), {
        ok: true, instructions: response.instructions ?? [], lastOk: now(), userCount: response.userCount,
        descendantsOmitted: response.descendantsOmitted ?? 0,
      });
      const rows = [...(response.descendants ?? []), ...(item.hostDescendant && response.task ? [response.task] : [])];
      const root = item.rootTaskId ?? item.taskId;
      onHostTree(root, rows, { replace: !item.hostDescendant, seenAt: remote.lastOk });
      owner.hasRunningDescendants = rows.some(hostRowRunning);
    }
    const ledger = !remote.ok || response.state === 'unsupported' || response.state === 'denied';
    if (ledger) remote.ok = false;
    const offline = item.live && (item.hostOffline || response.state === 'offline');
    return {
      ...(ledger ? await readLedger(item) : remote),
      hostState: response.state, hostError: response.error,
      hostOffline: offline ? { time: response.since ?? item.hostUntil ?? remote.lastOk } : null,
      oldInstructions: info?.view === true && info.features?.instructionAnchor !== true,
    };
  }

  function schedule(owner) {
    clearTimeout(owner.timer);
    if (active !== owner) return;
    const mode = followMode(owner.item, currentSession());
    const delay = owner.holding ? 350 : owner.kind === 'host' && owner.hasRunningDescendants && !owner.item.live ? 4_000
      : owner.item.live ? mode ? FOLLOW_INSURANCE_MS : 2_500 : 0;
    if (delay) {
      owner.timer = setTimeout(() => owner.holding ? void refresh(owner, owner.heldOptions) : owner.gate.poke(), delay);
      owner.timer.unref?.();
    }
  }

  async function refresh(owner, { urgent = false, full = false } = {}) {
    if (active !== owner || owner.kind === 'command') return;
    if (owner.busy) {
      if (urgent || full) owner.next = { urgent, full: full || owner.next?.full };
      return;
    }
    if (owner.ready && isHeld(owner.slots.history, urgent)) {
      owner.holding = true;
      owner.heldOptions = { urgent, full };
      schedule(owner);
      return;
    }
    owner.holding = false;
    owner.busy = true;
    const began = now();
    owner.gate.note();
    const generation = owner.generation;
    try {
      const data = await read(owner, full, generation);
      if (active !== owner || owner.generation !== generation) return;
      const result = await owner.history.setSnapshot(data, { item: owner.item, initial: !owner.ready, full });
      if (active !== owner || owner.generation !== generation) return;
      owner.ready = true;
      owner.snapshot = data;
      if (owner.composer) owner.composer.adopt(data);
      // H reconciles events already covered by the snapshot's stream or cursor.
      for (const event of owner.buffer.splice(0)) owner.history.onEvent(event);
      if (result?.syncHistory) owner.next ??= { urgent: true };
      owner.settle(owner.history);
      onStatus({ item: owner.item, state: 'ready', shownAt: data.shownAt });
    } catch (error) {
      if (active === owner && owner.generation === generation) {
        owner.settle(owner.ready ? owner.history : null);
        if (owner.ready) for (const event of owner.buffer.splice(0)) owner.history.onEvent(event);
        onStatus({ item: owner.item, state: 'failed', error, retained: owner.ready });
      }
    } finally {
      owner.busy = false;
      owner.spent = now() - began;
      if (active === owner) {
        const queued = owner.next;
        owner.next = null;
        if (queued) void refresh(owner, queued);
        else schedule(owner);
      }
    }
  }

  function release() {
    const owner = active;
    active = null;
    if (!owner) return;
    clearTimeout(owner.timer);
    owner.gate?.cancel();
    owner.buffer.length = 0;
    owner.settle?.(null);
    owner.right?.dispose();
    owner.composer?.dispose();
    owner.history?.dispose();
    owner.command?.dispose();
  }

  function select(item, slots) {
    if (closed) return;
    const kind = target(item);
    if (item && active?.item.key === item.key && active.kind === kind && active.item.childId === item.childId
      && active.item.host?.hostId === item.host?.hostId) {
      update(item);
      return;
    }
    release();
    void watch.select(kind === 'child' ? item.childId : null);
    if (!item) return;
    const owner = active = { item, kind, slots, buffer: [], generation: 0, remote: {}, next: null };
    if (kind === 'command') {
      owner.command = mountCommand(slots.history, item);
      return;
    }
    owner.history = mountHistory(slots.history, { frame: slots.frame, item, mode: kind });
    owner.firstPaint = new Promise(resolve => { owner.settle = resolve; });
    if (kind === 'child' && item.childId !== currentSession()) {
      owner.composer = mountComposer(slots.composer, { sessionId: item.childId, item });
    }
    owner.right = mountRightPanel({ ...slots, sessionId: item.childId ?? null, item, history: owner.history });
    owner.gate = createDetailGate({
      run: options => void refresh(owner, options),
      gap: () => gapFor(owner.spent, kind === 'native' ? SUBAGENT_MIN_MS : undefined),
    });
    onStatus({ item, state: 'loading' });
    void refresh(owner);
  }

  function update(item) {
    const owner = active;
    if (!owner || item.key !== owner.item.key) return;
    const before = owner.item;
    owner.item = item;
    owner.history?.update(item);
    owner.composer?.update(item);
    owner.command?.update(item);
    if (owner.kind === 'child' && (item.childId === currentSession()) === Boolean(owner.composer)) {
      if (owner.composer) { owner.composer.dispose(); owner.composer = null; }
      else {
        owner.composer = mountComposer(owner.slots.composer, { sessionId: item.childId, item });
        if (owner.snapshot) owner.composer.adopt(owner.snapshot);
      }
      owner.gate.poke({ urgent: true });
    }
    if (owner.gate && (before.live !== item.live || before.hostOffline !== item.hostOffline || before.instructionRevision !== item.instructionRevision)) {
      owner.gate.poke({ urgent: before.live && !item.live });
    }
  }

  return {
    get item() { return active?.item ?? null; },
    get history() { return active?.history ?? null; },
    async waitForDetail(key) {
      const owner = active;
      if (!owner || owner.item.key !== key || !owner.firstPaint) return null;
      const history = owner.ready ? owner.history : await owner.firstPaint;
      return active === owner ? history : null;
    },
    select, update,
    onEvent(event) {
      const owner = active;
      if (!owner) return;
      if (owner.kind === 'child' && event.sessionId === owner.item.childId && childEvents.has(event.type)) {
        // The open main conversation owns that stream (ADR 0318).
        const urgent = event.type === 'turnEnd' || followsEvent(owner.item, currentSession(), event)?.urgent === true;
        if (event.type === 'outboxChanged' || event.type === 'contextWindow' || event.type === 'compaction') owner.composer?.onEvent(event);
        if (readsOnEvent(owner.item)) {
          owner.gate.poke({ urgent });
          return;
        }
        if (owner.busy || !owner.ready) owner.buffer.push(event);
        else owner.history.onEvent(event);
        if (event.type === 'turnEnd') owner.gate.poke({ urgent });
      } else if (owner.kind === 'native') {
        const follow = followsEvent(owner.item, currentSession(), event);
        if (follow) owner.gate.poke(follow);
      }
    },
    reconnect() {
      void watch.reconnect();
      if (!active?.gate) return;
      active.generation++;
      active.buffer.length = 0;
      return refresh(active, { urgent: true, full: true });
    },
    close() { release(); return watch.select(null); },
    dispose() { closed = true; release(); return watch.dispose(); },
  };
}

/** Remote descendant rows stay available when the detail closes. */
export function createWorkHostTree({ changed, now = Date.now }) {
  const trees = new Map(), seen = new Map();
  let timer;
  function schedule() {
    clearTimeout(timer);
    const times = [...seen.values()].flatMap(values => [...values.values()]).filter(at => at > now());
    if (times.length) {
      timer = setTimeout(() => { changed(); schedule(); }, Math.min(...times) - now() + 1);
      timer.unref?.();
    }
  }
  return {
    update(root, rows, { replace, seenAt }) {
      const before = trees.get(root) ?? [];
      const merged = mergeHostTree(before, rows, { replace });
      const deadlines = new Map(replace ? [] : seen.get(root));
      for (const row of rows) if (hostRowRunning(row)) deadlines.set(row.taskId, seenAt + HOST_ROW_STALE_MS);
      trees.set(root, merged);
      seen.set(root, deadlines);
      schedule();
      if (merged.some(hostRowRunning) || JSON.stringify(merged) !== JSON.stringify(before)) changed();
    },
    get: root => trees.get(root) ?? [],
    seenAt: (root, task) => seen.get(root)?.has(task) ? seen.get(root).get(task) - HOST_ROW_STALE_MS : null,
    dispose() { clearTimeout(timer); trees.clear(); seen.clear(); },
  };
}
