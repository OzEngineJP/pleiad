import { screenCount } from './history-page.mjs';
import { remoteBridge } from './shell-bridge.mjs';
import { compactNumber } from "./context-strip.mjs";
import { meterLine } from "./context-limit.mjs";
import { batchTerminalUpdates } from "./terminal.mjs";
import { captureViewState, restoreViewState } from "./view-state.mjs";
import { markFocus, restoreFocus, FOLLOW_MIN_MS } from "./detail-follow.mjs";
import { batchToolMeasurements } from "./render.mjs";
import { ACTIVITY_LABEL } from "./live-turn.mjs";
import { batchToolUpdates, bundleOf, markWaiting } from "./tool-bundle.mjs";
import { modelDisplayName } from "./composer-labels.mjs";
import { el, svgEl } from "./dom.mjs";
import { t } from "./i18n.mjs";
import { savedEvent } from "./saved-text.mjs";
import { withPresentSession } from "./present-lazy.mjs";
import { workStop } from "./work-stop.mjs";
import { streamMessages } from "./stream-messages.mjs";
import { hhmm } from "./client-format.mjs";
import { createConversationToc } from "./conversation-toc.mjs";
import { createThreadNav } from "./thread-nav.mjs";
import { createDetailGate, createModalWatch, followMode, followsEvent, FOLLOW_INSURANCE_MS, gapFor, selectingIn, shouldHold, SUBAGENT_MIN_MS, typingIn } from './detail-follow.mjs';
import { HOST_ROW_STALE_MS, hostRowRunning, hostViewCursor, joinHostView, mergeHostTree } from './host-view.mjs';
import { startHistoryOpen } from './history-open.mjs';
import { anchorSig, joinOlder, joinReply, syncRequest, WINDOW_BYTES, WINDOW_MESSAGES } from './history-sync.mjs';
import { watchPullUp } from './pull-up.mjs';
import { runMark } from './arc.mjs';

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
  operations, readChild = operations.childTimeline,
  loadHistory = /** @type {((args: any, prev: any, opts?: any) => Promise<any>) | undefined} */ (undefined),
  loadOlderHistory = /** @type {((id: string, older: any, opts?: any) => Promise<any>) | undefined} */ (undefined),
  mountHistory, mountComposer, mountRightPanel,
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
      const tail = screenCount(owner.slots.history?.clientHeight);
      const readTail = loadHistory
        ? loadHistory({ sessionId: item.childId, live: true, exact: true, tail }, null, { window: true, bulk: true })
        : readChild(item.childId, { window: true, bulk: true, tail, exact: true });
      const [data, details] = await Promise.all([readTail, operations.instructions(item.taskId)]);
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
    const loadOlder = kind === 'child' && item.childId
      ? (older, opts) => (loadOlderHistory ? loadOlderHistory(item.childId, older, opts) : readChild(item.childId, { older, ...opts }))
      : undefined;
    owner.history = mountHistory(slots.history, { frame: slots.frame, item, mode: kind, loadOlder });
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
        // The open main conversation owns that stream.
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

export function createClientWorkDetail(dependencies) {
  const taskWaiting = (task) => task.host ? [...dependencies.state.waitingCards.values()].some(p => p.remote?.taskId === task.taskId)
    : [...dependencies.state.waitingCards.values()].some(p => p.sessionId === task.sessionId && !p.relay);

  /** ホストに任せたタスクの「⇄ ホスト名」の印（リモートのバッジと同じ差しの青）。ホストがオフラインの間は中抜きの丸（色だけに頼らず title と読み上げ名にも）。docs/specs/remote-relay.md */
  function hostMark(host) {
    const info = hostInfo(host?.hostId);
    const online = info?.online !== false;
    const name = info?.name ?? host?.name ?? "";
    const mark = el("span", `host-mark${online ? "" : " off"}`, t("chat.approval.relay.host", { host: name }));
    mark.title = online ? name : `${name} (${t("chat.approval.relay.hostOffline")})`;
    if (!online) mark.setAttribute("aria-label", `${t("chat.approval.relay.host", { host: name })} (${t("chat.approval.relay.hostOffline")})`);
    return mark;
  }

  let hostTree;

  let hostSeen;

  const hostInfo = (hostId) => childActivity().work?.remoteHosts?.[hostId] ?? null;

  const hostOnlineNow = (hostId) => hostInfo(hostId)?.online !== false;

  /** オフラインの間の「ここまでの分」の時刻（ms）。線が使えなくなった時刻、無ければ最後に読めた時刻・台帳の更新 */
  const hostUntil = (hostId, taskId, updatedAt) => hostInfo(hostId)?.since ?? hostSeen.get(taskId) ?? (dependencies.timeOf(updatedAt) || null);

  const clockOf = (ms) => (ms ? hhmm(new Date(ms)) : "");

  function mountHostTree() {
    // ---- ホストに任せた子の経過（docs/specs/remote-relay.md） ----
    // 詳細を開いている間だけ、ホストの子の会話を delegation.hostView で読む（今の読み直し refreshDetail と同じ作り。購読は持たない）。
    /** 根のタスク id → 読み出しで知ったホストの子孫の要約。一覧へ字下げの行で出す（端末の台帳には保存しない。詳細を一度でも開いた後に出る） */
    hostTree = createWorkHostTree({ changed: () => setTimeout(dependencies.repaintTasks, 0) });
    /** タスク id → 最後に読み出しの答えに入った時刻（読んだタスク自身と、答えの子孫の要約の行。オフラインの「HH:MM までの分」・孫の行が古いかの目安） */
    hostSeen = new Map();
    return { hostTree };
  }

  let childContext;

  let childCompaction;

  /** モーダルの入力欄の使用量のチップ（メインの headerUsage の 2 つ目。ポップはモーダルの中に置く）。下の操作の節で作る */
  let workUsage = null;

  function syncWorkUsage() {
    if (!workUsage) return;
    const id = dependencies.workComposer?.childId;
    const s = id ? dependencies.workControls.selection(id) : null;
    // 互換の接続先で動く子はサブスクの枠を使わない（メインの syncTopbar と同じ）
    workUsage.show(s?.backend ? { backend: s.backend, account: s.endpoint ? '' : s.account, endpoint: s.endpoint, model: s.model, models: dependencies.workControls.get(id).models } : { backend: null });
  }

  function compactFromDialog(id) {
    dependencies.conversationSupport.compact(id).catch((e) => { childCompaction.set(id, { phase: 'failed', reason: String(e?.message ?? e) }); syncWorkContext(); });
  }

  function syncWorkContext() {
    if (!dependencies.workComposer) return;
    const id = dependencies.workComposer.childId;
    syncWorkUsage();
    const usage = id ? childContext.get(id) : null;
    const phase = id ? childCompaction.get(id) ?? null : null;
    const hasUsage = Boolean(usage && usage.windowTokens > 0);
    if (!id || (!hasUsage && !phase)) { dependencies.workComposer.setContext(null); return; }
    const backend = dependencies.workControls.selection(id).backend;
    const canCompact = Boolean(dependencies.capsOf(backend).compact);
    const parts = { canCompact, compacting: phase?.phase === 'start',
      why: canCompact ? '' : t('compaction.agentManaged', { agent: dependencies.labelOf(backend) }),
      phase: phase?.phase === 'start' ? 'running' : phase?.phase === 'failed' ? 'failed' : null,
      reason: phase?.reason,
      retry: canCompact && phase?.phase === 'failed' ? () => compactFromDialog(id) : undefined };
    // 狭い形では、圧縮中・失敗はメーターの位置に状態のチップを出す（メインと同じ）
    if (hasUsage && !(dependencies.workComposer.narrow && parts.phase)) {
      const line = meterLine({ limit: dependencies.workControls.selection(id).contextLimit, windowTokens: usage.windowTokens });
      const rate = Math.round(100 * usage.usedTokens / line);
      parts.amounts = { rate, used: compactNumber(usage.usedTokens), window: compactNumber(line) };
      parts.label = [t('compaction.meterLabel', parts.amounts), t('compaction.openActions')].join(t('compaction.spokenJoin'));
    }
    dependencies.workComposer.setContext(parts);
  }

  function initializeChildContext() {
    /** 子ごとの文脈の使用量（モーダルの入力欄の上の帯）。読み込み（loadSession）と contextWindow の出来事で更新する */
    childContext = new Map();
    /** 子ごとの圧縮の状態（compaction の出来事。start = 圧縮中、failed = 失敗。終われば消す）。メインの state.compactionPhase の子の版 */
    childCompaction = new Map();
  }

  function receiveChildContext(ev) {
    if (!ev.sessionId) return;
    if (ev.type === 'contextWindow') childContext.set(ev.sessionId, ev);
    else if (ev.type === 'compaction') {
      if (ev.phase === 'start' || ev.phase === 'failed') childCompaction.set(ev.sessionId, ev);
      else childCompaction.delete(ev.sessionId);
    } else return;
    if (ev.sessionId === dependencies.workComposer?.childId) syncWorkContext();
  }

  const childActivity = () => dependencies.currentActivity?.(dependencies.bg.scope?.hostId) ?? dependencies.state;
  function stopFromDialog(item) {
    const activity = childActivity();
    const plan = workStop({
      item,
      running: Boolean(item.childId) && activity.runningIds.has(item.childId),
      approval: Boolean(item.childId) && [...dependencies.state.waitingCards.values()].some((p) => (p.blocking ?? !p.detached) && p.sessionId === item.childId),
      grandchild: Boolean(item.childId) && dependencies.allTasks(undefined, dependencies.bg.scope?.hostId).some((task) => task.parentSessionId === item.childId && dependencies.TASK_LIVE.has(task.status)),
    });
    if (!plan.show) return;
    if (plan.via === 'cancelAgentTask') {
      dependencies.conversationSupport.cancelTask(item.taskId, item.childId).catch((e) => detailNote(e.message));
      return;
    }
    const id = item.childId;
    // 走っているターンの中断は、押した瞬間に受け付けた見た目にする（メインの中断ボタンと同じ）。ターンの外（順番待ち・承認待ち・孫の待ち）は止まり終える待ちが無い
    if (activity.runningIds.has(id)) { activity.stopping.add(id); dependencies.syncRunState(); }
    dependencies.conversationSupport.abort(id).catch((e) => {
      activity.stopping.delete(id);
      dependencies.syncRunState();
      detailNote(e.message);
    });
  }

  /** 詳細の下に一行（失敗の理由など）。読み直しで消える */
  function detailNote(text) {
    dependencies.$('workBody').append(el('div', 'work-head', text));
  }

  /** ネイティブのサブエージェント（親の会話の記録を読む。subagentThread で描く） */
  const subagentItem = (item) => item.source !== 'task' && item.group !== 'command' && Boolean(item.parentId) && Boolean(item.agentId);

  /**
   * 開いて最新が見えるまでの印（web/history-open.mjs）。委譲した子（実例で開く・診断の読み直し）とサブエージェント、
   * ホストの子・台帳の筋で読むタスク。コマンドと台帳だけの子は、読み方が違うので測らない。
   * ターンの終わりの描き直し（syncModalChildHistory）は phase: 'reread' で、作り直しが 1 秒以上かかった回だけ残す
   */
  function openProbe(view, press, phase = 'open') {
    const item = view.item;
    const task = item?.source === 'task' && item.group !== 'command';
    const pane = phase === 'open'
      ? liveChildEligible(item) ? 'child' : task && item.host && item.taskId ? 'host' : task && item.childId ? 'task' : subagentItem(item) ? 'subagent' : null
      : item?.childId ? 'child' : null;
    if (!pane) return null;
    return startHistoryOpen({
      record: dependencies.recordHistoryOpen, pane, phase,
      sessionId: pane === 'child' || pane === 'task' ? item.childId : pane === 'host' ? item.taskId : item.parentId,
      agentId: pane === 'subagent' ? item.agentId : null,
      ...(phase === 'open' ? { from: press?.from ?? 'other', at: press?.at } : {}),
      running: item.live, backend: item.backend, log: dependencies.$('workBody'),
      alive: () => dependencies.bg.view === view && dependencies.$('workDialog').open,
    });
  }

  /** 詳細を描く。項目の種類ごとに読み方が違うだけで、描く部品は会話と同じ */
  function openDetail(item) {
    const body = dependencies.$('workBody');
    disposeModalChild();
    dependencies.bg.view?.command?.dispose();
    clearTimeout(dependencies.bg.view?.commandTimer);
    dependencies.bg.view?.follow?.cancel();
    flushDetailSettled(dependencies.bg.view);
    dependencies.bg.view = item ? { key: item.key, item, busy: false, wasLive: item.live, at: 0, hostOffline: item.host ? item.hostOffline : undefined, settleWaiters: [] } : null;
    if (dependencies.bg.view) dependencies.bg.view.follow = followGate(dependencies.bg.view);
    body.replaceChildren();
    modalToc.reset();
    delete body.dataset.sessionId; delete body.dataset.paneKind;
    // 別の項目へ切り替えたら、前の子の欄は閉じる（映す会話が違う）
    syncModalWatch();
    subPull?.reset();   // 別の項目を開いた: 人が上へ巻くまで、サブエージェントの筋の手前を読まない
    dependencies.paintDetailHead(item);
    dependencies.workComposer?.show(item);
    dependencies.syncWorkStop();
    // 押した入口と時刻（work-side.mjs の openWork・selectBackground・openFromCard が描く前に置く）。押さずに開いた（外から・自動）は今の時刻
    const press = dependencies.bg.press ?? null;
    dependencies.bg.press = null;
    if (!item) return;
    dependencies.bg.view.probe = openProbe(dependencies.bg.view, press);
    if (item.source === 'task' && item.childId && !item.host) {
      // 再開できる可能性がある子の詳細を開いたときだけ、会話の中断状態を確認する。
      if (item.status === 'failed' || item.status === 'stopped') {
        void dependencies.ensureListRows?.([item.childId]).then(() => dependencies.syncWorkResume?.());
      }
      dependencies.refreshOutbox(item.childId).then(() => dependencies.workComposer?.paintOutbox()).catch(() => {});
    }
    // 最初の描画が終わる約束。外から開いた（openConversation）とき、描けた後に検索の発言へ送るために待つ
    if (liveChildEligible(item)) { dependencies.bg.view.liveChild = true; dependencies.bg.view.firstPaint = openLiveChild(dependencies.bg.view); return; }
    body.append(el('div', 'work-head', t('dialog.work.loading')));
    dependencies.bg.view.firstPaint = refreshDetail({ first: true });
  }

  /**
   * 詳細の「読み直しが済んだ」印（外から開いた openConversation が、検索の発言へ送る前に待つ）。
   * refreshDetail が、続けて読み直す予定が無い形で終わる・読み直しを見送る・別の項目へ替わる・ダイアログが閉じる、のどれかで待っている人を起こす。
   * 待つ側は上限（max ms）も持つ（読み直しが続く間・見送られ続けても、そこで待つのをやめる）
   */
  function flushDetailSettled(view) {
    const waiters = view?.settleWaiters;
    if (!waiters?.length) return;
    view.settleWaiters = [];
    for (const wake of waiters) wake();
  }

  function waitDetailSettled(view, max) {
    return new Promise((resolve) => {
      if (!view || dependencies.bg.view !== view || !view.settleWaiters || (!view.busy && !view.pendingRefresh)) return resolve();
      const timer = setTimeout(resolve, max);
      view.settleWaiters.push(() => { clearTimeout(timer); resolve(); });
    });
  }

  /** 読み直しの間隔。出来事が届かない詳細は、running の配信（4 秒ごと）に合わせて読み直す */
  const DETAIL_MIN_MS = 2500;

  /**
   * 出来事が届く詳細（委譲した子・開いている会話のサブエージェント）は、出来事ごとに間引いて読み直す。
   * 配信での読み直しは取りこぼしに備えた長い間隔に残す。ホストに任せた子・コマンド・親が別の会話のサブエージェントは出来事が届かないので従来どおり。
   */
  const followGate = (view) => createDetailGate({
    gap: () => gapFor(view.lastReadMs, followMode(view.item, dependencies.state.current) === 'subagent' ? SUBAGENT_MIN_MS : FOLLOW_MIN_MS),
    run: ({ urgent }) => { if (dependencies.bg.view === view && dependencies.$('workDialog').open) refreshDetail({ force: true, urgent }); },
  });

  /** 詳細の出来事（承認のカード・本文の流れ）を受けたら、読み直しを頼む。承認の出入りは一覧の行と見出しも今に合わせる */
  function followDetail(ev) {
    const view = dependencies.bg.view;
    if (!view?.follow || !dependencies.$('workDialog').open) return;
    const hit = followsEvent(view.item, dependencies.state.current, ev);
    if (!hit) return;
    if (!view.liveChild) view.follow.poke(hit);   // 実例で開いている子は、出来事が本文へ流れる。読み直さない
    if (hit.urgent) queueMicrotask(() => { if (dependencies.bg.view === view && dependencies.$('workDialog').open) dependencies.renderBackground(); });
  }

  /** 打っている途中・文字を選んでいる間に待たせた読み直しは、欄を離れた・選びを解いたときに続ける */
  function releaseHeldDetail() {
    const view = dependencies.bg.view;
    if (view?.held && dependencies.$('workDialog').open) view.follow?.poke();
  }

  /** 見出しの経過時間だけを今にする（見出しを描き直さないので、回っている印やフォーカスは動かない） */
  function tickDetailHead(item) {
    if (!item?.live) return;
    const node = dependencies.$('workHead').querySelector('.bg-elapsed');
    const text = dependencies.elapsedText(item);
    if (node && text && node.textContent !== text) node.textContent = text;
  }

  async function refreshDetail({ first = false, force = false, urgent = false } = {}) {
    const view = dependencies.bg.view;
    if (!view || !dependencies.$('workDialog').open || view.liveChild) return;
    if (view.busy) { if (force) view.pendingRefresh = true; return; }
    const driven = Boolean(followMode(view.item, dependencies.state.current));
    if (!first && !force && Date.now() - view.at < (driven ? FOLLOW_INSURANCE_MS : DETAIL_MIN_MS)) return;
    const body = dependencies.$('workBody');
    // 打っている途中・文字を選んでいる間は読み直さない（作り直すと消える）。欄を離れたら続きを読む
    if (!first && shouldHold({ typing: typingIn(body, document.activeElement), selecting: selectingIn(body, window.getSelection()), urgent })) { view.held = true; flushDetailSettled(view); return; }
    view.held = false;
    view.busy = true;
    view.at = Date.now();
    view.follow?.note();
    const nearBottom = () => body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    let stick = first || nearBottom();
    // 開いた 1 回目は openDetail の印。走っているサブエージェントの読み直しは、作り直しが 1 秒以上かかった回だけ残す
    const probe = first ? view.probe : view.item.live && subagentItem(view.item) ? openProbe(view, null, 'reread') : null;
    const marks = {};
    try {
      const item = view.item;
      if (item.group === 'command') await paintCommandDetail(view);
      else {
        const content = item.source === 'task' ? await taskThread(item, probe, marks) : await subagentThread(item, probe, marks);
        if (dependencies.bg.view !== view) { if (!first) probe?.cancel(); return; }
        // 読み込みの間に読む位置を上げていたら、底へ引き戻さない。本文の筋へ行を当てた回（paintSub）は、当てる直前に底にいたか（marks.bottom）
        stick = first || (stick && (marks.bottom ?? nearBottom()));
        // 本文にある筋へ足した・変わった行だけを当てた回（サブエージェント）は、そのまま。ほかは作り直した筋に差し替える。
        // 作り直すと開いていたツールの詳細・まとまり・畳みが閉じるので、読み込みの間に開いたものまで控えて戻す。位置も今のまま。フォーカスも同じ場所へ戻す
        if (content.parentNode !== body) {
          const keep = body.scrollTop;
          const focus = markFocus(body, document.activeElement);
          restoreViewState(content, captureViewState(body));
          body.replaceChildren(content);
          body.scrollTop = keep;
          restoreFocus(body, focus);
        }
      }
      view.lastReadMs = Date.now() - view.at;
      tickDetailHead(view.item);
      view.wasLive = view.item.live;
      view.instructionRevision = view.item.instructionRevision;
      if (stick) body.scrollTop = body.scrollHeight;
      if (probe) {
        if (marks.readAt !== undefined) probe.build(performance.now() - marks.readAt);   // 読めてから行を作って差し替えるまで
        probe.shown();
      }
      // 最初の読み込みの間は、この会話の出来事の口がまだ開いていない。開く間に流れた分を、間隔を空けて 1 回だけ追いかける
      // 終わっている子は出来事が来ないので追いかけない（読み直すと、開いたばかりの画面の DOM が無駄に作り直される）
      if (first && driven && view.item.live) view.follow?.poke();
    } catch (e) {
      probe?.cancel();
      if (dependencies.bg.view === view) body.replaceChildren(el('div', 'work-head', t('dialog.work.readFailed', { error: e.message })));
    } finally {
      view.busy = false;
      clearTimeout(view.commandTimer);
      // The running list suppresses identical broadcasts; command output still changes.
      if (dependencies.bg.view === view && view.item.group === 'command' && view.item.live && dependencies.$('workDialog').open) {
        view.commandTimer = setTimeout(() => { if (dependencies.bg.view === view) refreshDetail(); }, 4000);
      }
      if (view.pendingRefresh && dependencies.bg.view === view) {
        view.pendingRefresh = false;
        queueMicrotask(() => refreshDetail({ force: true }));   // 続けて読み直す。待っている人は、その読み直しの終わりで起こす
      } else flushDetailSettled(view);
    }
  }

  /**
   * ネイティブのサブエージェントの会話。依頼文は記録に入らないエージェントがあるので、親の委譲ツールの入力から補う。
   * 末尾の窓だけを読み、2 回目からは持っている分の続きだけを頼む（会話の欄と同じ頼み。web/history-sync.mjs）。
   * 続きが合わない（途中の発言にツールの結果が付いた など）ときはサーバーが窓を返す。keep（持っている先頭）を添えるので、上へ巻いて足した分も消えない。
   * 描くのは足した・変わった発言の行だけ（paintSub）。上へ巻いたら手前を足す（loadSubOlder）
   */
  async function subagentThread(item, probe = null, marks = {}, view = dependencies.bg.view) {
    const body = dependencies.$('workBody');
    const held = view?.sub && view.subThread?.parentNode === body ? view.sub : null;
    const ask = held ? syncRequest(held.messages, [], { base: held.base }) : null;
    const read = (sync) => dependencies.conversationSupport.loadSubagent(item.parentId, item.agentId,
      { tail: WINDOW_MESSAGES, tailBytes: WINDOW_BYTES, ...(sync ?? {}), ...(held ? { keep: held.base } : {}) });
    let data = await read(ask);
    let joined = ask ? joinReply({ messages: held.messages, presents: [], base: held.base, presentBase: 0 }, data, ask) : null;
    if (joined === false) { data = await read(null); joined = null; }   // 続きの印が頼みと食い違う: 窓を取り直す
    probe?.load(data);
    marks.readAt = performance.now();
    body.dataset.sessionId = item.parentId;
    body.dataset.paneKind = 'subagent';
    syncModalWatch();
    const origin = data.origin ?? item.origin;
    const prompt = data.prompt ?? requestOf(origin);
    const next = joined ? { messages: joined.messages, base: joined.base } : { messages: data.messages ?? [], base: Number.isInteger(data.base) ? data.base : 0 };
    if (data.missingContent) next.missingContent = true;
    // 手前を足した境目（loadSubOlder）は、窓の中に残る分だけ持ち越す（前からある行のまとまりと鍵を変えない）
    next.splits = (held?.splits ?? []).filter(at => at > next.base);
    // モデルは記録から分かることがある（一覧の配信より先に読めたとき）
    const model = next.messages.findLast(m => m.model)?.model;
    if (model && !item.model) { item.model = model; dependencies.paintDetailHead(item); }
    return paintSub(view, item, next, prompt, marks);
  }

  /**
   * サブエージェントの筋を描く。前に描いた筋が本文にあれば、それへ同じ発言の行を残したまま足した・変わった行だけを当てて返す
   * （readonlyThread の into。開いていたツールの詳細・まとまり・畳みとフォーカスは残る）。無ければ新しい筋を返す（呼ぶ側が本文に置く）
   */
  function paintSub(view, item, next, prompt, marks = {}) {
    const body = dependencies.$('workBody');
    const into = view?.subThread?.parentNode === body ? view.subThread : null;
    const focus = into ? markFocus(body, document.activeElement) : null;
    if (into) marks.bottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    const th = dependencies.readonlyThread(next.messages, { hostId: dependencies.bg.scope?.hostId, backend: item.backend, prompt: next.base ? null : prompt, live: item.live, item,
      sessionId: item.parentId, base: next.base, reuse: true, into, splits: next.splits, missingContent: Boolean(next.missingContent) });
    if (view) Object.assign(view, { sub: next, subThread: th, subPrompt: prompt });
    // 変わった行にフォーカスがあったときだけ、作り直した行の同じ場所へ戻す（残った行のフォーカスはそのまま）
    if (focus && !body.contains(document.activeElement)) restoreFocus(body, focus);
    subPull ??= watchPullUp(body, { check: maybeSubOlder, atBottom: () => body.scrollHeight - body.scrollTop - body.clientHeight < 40 });
    return th;
  }

  // サブエージェントの筋の手前は、人が上へ巻いたときだけ読む（web/pull-up.mjs。会話の欄と同じ）。本文（workBody）は閉じても残るので、見張りは 1 つ
  let subPull = null;
  /** 先頭からこの距離（px）より上にいるときに手前を読む（会話の欄の OLDER_REACH と同じ考え） */
  const SUB_OLDER_REACH = 900;

  function maybeSubOlder() {
    const view = dependencies.bg.view, body = dependencies.$('workBody');
    if (!subPull?.pulled || !view?.sub || view.sub.base <= 0 || view.busy || view.olderFail === view.sub.base) return;
    if (!dependencies.$('workDialog').open || view.subThread?.parentNode !== body || body.scrollTop > SUB_OLDER_REACH) return;
    loadSubOlder(view);
  }

  /** 窓の手前を 1 まとまり読んで筋の上に足す。見ていた行の画面上の位置は保つ。読み直し（refreshDetail）とは view.busy で重ねない */
  async function loadSubOlder(view) {
    const body = dependencies.$('workBody');
    const held = view.sub, item = view.item;
    const older = { before: held.base, presentBefore: 0, count: WINDOW_MESSAGES, bytes: WINDOW_BYTES, check: anchorSig(held.messages[0]) };
    view.busy = true;
    try {
      const data = await dependencies.conversationSupport.loadSubagent(item.parentId, item.agentId, { older });
      if (dependencies.bg.view !== view || view.sub !== held || view.subThread?.parentNode !== body) return;
      const joined = joinOlder({ messages: held.messages, presents: [], base: held.base, presentBase: 0 }, data, older);
      // 手前が書き換わった（つながらない）: 読み直す。同じ位置からは、人が巻き直しても続けて頼まない
      if (!joined) { view.olderFail = held.base; view.pendingRefresh = true; return; }
      const restore = holdRows(body, view.subThread);
      // 前の窓の先頭（held.base）から新しいまとまりにする。手前とまとめ直すと境目がずれ、前からある行が全部作り直しになる（見ていた行も消える）
      paintSub(view, item, { messages: joined.messages, base: joined.base, splits: [...(held.splits ?? []), held.base] }, view.subPrompt);
      restore();
    } catch {
      view.olderFail = held.base;
    } finally {
      view.busy = false;
      if (dependencies.bg.view === view && view.pendingRefresh) {
        view.pendingRefresh = false;
        queueMicrotask(() => refreshDetail({ force: true }));
      } else {
        flushDetailSettled(view);
        if (dependencies.bg.view === view) requestAnimationFrame(() => maybeSubOlder());
      }
    }
  }

  /**
   * 筋の上に行を足す間、見ている行（本文の上端より下に下端がある最初の行）の画面上の位置を保つ。足した後に呼ぶ関数を返す。
   * 行は印（data-key）で探し直す（手前を足すと、前の先頭の行は続きの見出しが変わって作り直されることがある）
   */
  function holdRows(body, thread) {
    const top = body.getBoundingClientRect().top;
    const row = [...thread.children].find(n => n.dataset?.key && n.getBoundingClientRect().bottom > top);
    if (!row) return () => {};
    const key = row.dataset.key, before = row.getBoundingClientRect().top;
    const anchor = body.style.overflowAnchor;
    body.style.overflowAnchor = 'none';   // ブラウザーの位置合わせと二重に動かさない
    return () => {
      const now = [...thread.children].find(n => n.dataset?.key === key);
      if (now) body.scrollTop += now.getBoundingClientRect().top - before;
      body.style.overflowAnchor = anchor;
    };
  }

  /** 親の会話のツール呼び出し（id）の入力にある依頼文 */
  function requestOf(toolId) {
    if (!toolId) return null;
    for (const m of dependencies.state.messages ?? []) {
      const call = (m.toolCalls ?? []).find(c => c.id === toolId);
      if (call) return typeof call.input?.prompt === 'string' ? call.input.prompt : null;
    }
    return null;
  }

  /**
   * Pleiad タスクの子の会話。普通の会話なので、会話を開くときと同じ読み込み（live）の結果を描く。
   * 走っている間はターン前の履歴と、ここまでの出来事（stream.events）が返る。出来事は仮の発言に畳んで後ろに足す
   * （web/stream-messages.mjs。Antigravity はターンが終わるまで履歴に何も書かない）。
   * watch は付けない（付けると、この接続がメインパネルで見ている会話が子へ書き換わる）
   */
  /** ホストの子の会話を、1 つの画面でそのホストの会話として開く */
  function openOnHost(item) {
    if (remoteBridge(window) || !item.remoteSessionId || !item.host?.hostId) return;
    if (dependencies.$('workDialog')?.open) dependencies.$('workDialog').close();
    void dependencies.openConversation?.(item.remoteSessionId, { hostId: item.host.hostId });
  }

  /**
   * ホストに任せたタスクの詳細（docs/specs/remote-relay.md）。子の会話はホストにあるので、端末のサーバーが /agent 越しに読み、
   * 手元の委譲と同じ筋（readonlyThread）で描く。読み出しは詳細を開いている間だけ（refreshDetail の読み直しに乗る）。続きは cursor から、
   * 終わったタスクは 1 回読んで止まる。読めないホスト（古い版・許可が無い）や読めなかったときも同じ筋で、端末の台帳にある分（依頼と、
   * 便りで写した結果）だけを描いて、理由やオフラインはシステムの行・活動の行で添える
   */
  async function hostTaskThread(item, probe = null, marks = {}) {
    const view = dependencies.bg.view;
    const held = view.host ??= { base: 0, messages: [], sigs: [], total: 0, userCount: null, instructions: [], descendantsOmitted: 0, ok: false, lastOk: 0 };
    // 読み出しを知らない古いホストは、ready の view で先に分かる（読み出しの往復を待たずに、台帳の分だけの筋）
    const info = hostInfo(item.host.hostId);
    if (!held.ok && info?.online && info.view !== true) return ledgerThread(item, t('dialog.work.readFailed', { error: t('dialog.work.hostViewUnsupported') }));
    const args = { taskId: item.taskId, hostId: item.host.hostId };
    const cursor = held.ok ? hostViewCursor(held) : null;
    const r = await dependencies.conversationSupport.hostTaskView(args, cursor, dependencies.bg.scope?.hostId).catch(() => ({ state: 'failed' }));
    probe?.load(held);
    marks.readAt = performance.now();
    const rootId = item.hostDescendant ? item.rootTaskId : item.taskId;
    if (r.state === 'ok') {
      Object.assign(held, joinHostView(held, r), { ok: true, instructions: r.instructions ?? [], lastOk: Date.now(),
        userCount: Number.isInteger(r.userCount) ? r.userCount : null, ...(item.hostDescendant ? {} : { descendantsOmitted: r.descendantsOmitted ?? 0 }) });
      const now = Date.now();
      hostSeen.set(item.taskId, now);
      for (const d of r.descendants ?? []) if (typeof d?.taskId === 'string') hostSeen.set(d.taskId, now);
      if (hostSeen.size > 2000) hostSeen.delete(hostSeen.keys().next().value);
      // 孫を読んだときは孫自身の状態も更新する。根を読んだときは一覧全体を置き換える。
      hostTree.update(rootId, [...(r.descendants ?? []), ...(item.hostDescendant && r.task ? [r.task] : [])],
        { replace: !item.hostDescendant, seenAt: now });
      const running = hostTree.get(rootId).some(hostRowRunning);
      // 根が終わっていても、孫が走っている間は根の詳細を読み直す（走っている根は running の配信で読み直す）
      clearTimeout(view.treeTimer);
      if (running && !item.live && !item.hostDescendant) view.treeTimer = setTimeout(() => { if (dependencies.bg.view === view && dependencies.$('workDialog').open) refreshDetail(); }, 4000);
    } else if (r.state === 'offline' && !held.ok) {
      // まだ一度も読めていないうちにオフライン（端末の再起動の後など）。台帳の分だけの筋に、走っているタスクならオフラインの活動の行（衛星の印）を付ける
      const until = r.since ?? item.hostUntil;
      return ledgerThread(item, null, { hostOffline: item.live ? { time: clockOf(until) } : null });
    } else if (r.state !== 'offline' && (!held.ok || r.state === 'unsupported' || r.state === 'denied')) {
      // 読めない（古いホスト・許可が無い・読めなかった）。台帳の分だけの筋に、読めなかった旨の 1 行
      held.ok = false;
      const why = r.state === 'unsupported' ? t('dialog.work.hostViewUnsupported') : r.state === 'denied' ? t('dialog.work.hostViewDenied') : hostViewError(r);
      return ledgerThread(item, t('dialog.work.readFailed', { error: why }));
    }
    const offline = item.live && (item.hostOffline || r.state === 'offline');
    const until = (r.state === 'offline' ? r.since : null) ?? item.hostUntil ?? held.lastOk;
    const messages = held.messages;
    const th = dependencies.readonlyThread(messages, { hostId: item.host?.hostId ?? dependencies.bg.scope?.hostId, backend: item.backend, prompt: held.base === 0 ? item.request : null, live: item.live, item, base: held.base,
      instructions: held.instructions,
      hostOffline: offline ? { time: clockOf(until) } : null, omitted: held.base > 0 ? { count: held.base, item } : null });
    // 子孫の要約は、走っているもの・新しいものから 40 件まで。省いた分は件数だけ
    if (!item.hostDescendant && held.descendantsOmitted > 0) th.querySelector('.spine').after(el('div', 'work-head omitted', t('dialog.work.hostDescendantsOmitted', { count: held.descendantsOmitted })));
    paintDetailWaitingCards(th, item, view);
    // 読み出しはできるが指示の受付位置・即時配送を名乗らない（古い）ホスト: 追加指示の見え方が旧い動きになる旨の 1 行
    if (info?.view === true && info.features?.instructionAnchor !== true) th.append(dependencies.wrap(el('div', 'm sys', t('dialog.work.hostOldInstructions'))));
    if (r.state === 'failed' && held.ok) th.append(dependencies.wrap(el('div', 'm sys', t('dialog.work.readFailed', { error: hostViewError(r) }))));
    if (item.loginExpired) th.append(dependencies.wrap(loginExpiredTaskRow(item)));
    else if (item.error) th.append(dependencies.wrap(el('div', 'm sys', item.error)));
    return th;
  }

  function paintDetailWaitingCards(th, item, view) {
    const rootId = item.rootTaskId ?? item.taskId;
    // 承認・質問は、依頼元の会話の中継のカードと同じカード・同じ答えの道で、ここでも答えられる（常に許可は出さない）。
    // 根の詳細にはホストの木の分すべて、孫の詳細にはその子の分だけ。ホストの画面でしか答えられない承認は知らせの 1 行。
    // 読み直しのたびに作り直さず、前の筋のカードを新しい筋へ移す（送っている途中の形を保つ・外れたカードを名簿に溜めない）
    const cards = view.detailCards ??= new Map();
    const shown = new Set();
    for (const pending of dependencies.state.waitingCards.values()) {
      if (item.host) {
        if (pending.remote?.taskId !== rootId) continue;
        if (item.hostDescendant && pending.remote.childSessionId !== item.remoteSessionId) continue;
      } else if (pending.sessionId !== item.childId) continue;
      shown.add(pending.id);
      if (th.querySelector(`.mw[data-key="perm:${CSS.escape(pending.id)}"]`)) continue;

      let node = cards.get(pending.id);
      if (!node) {
        const ev = pending;
        const card = dependencies.renderDetailApproval(ev, th);
        node = card?.closest('.mw') ?? null;
        if (node) cards.set(pending.id, node);
        dependencies.traceWaitingDraw(ev, node, 'detail');
      }
      if (!node) continue;
      const act = th.querySelector('.mw.activity');
      if (act) act.before(node); else th.append(node);
    }
    for (const id of [...cards.keys()]) if (!shown.has(id)) cards.delete(id);
  }

  let HOST_VIEW_ERRORS;

  const hostViewError = (r) => (HOST_VIEW_ERRORS[r?.code] ?? (() => t('dialog.work.hostViewFailed')))();

  /**
   * 経過を読めないホストの詳細: 端末の台帳にある分（依頼と、ホストの便りで写した結果）だけを、手元の委譲と同じ筋（readonlyThread）で描く。
   * 結果は 1 つの AI の発言として、note は読めなかった理由の 1 行（システムの行）、hostOffline は走っているタスクのオフラインの活動の行
   */
  async function ledgerThread(item, note, { hostOffline = null } = {}) {
    const r = await dependencies.conversationSupport.taskStatus(item.taskId).catch(() => null);
    const at = Number.isFinite(r?.updatedAt) ? new Date(r.updatedAt).toISOString() : null;
    const messages = r?.result?.trim() ? [{ role: 'assistant', text: r.result, at, backend: r.backend ?? item.backend }] : [];
    const th = dependencies.readonlyThread(messages, { hostId: item.host?.hostId ?? dependencies.bg.scope?.hostId, backend: item.backend, prompt: item.request, live: item.live, item, hostOffline });
    if (note) th.append(dependencies.wrap(el('div', 'm sys', note)));
    if (item.loginExpired) th.append(dependencies.wrap(loginExpiredTaskRow(item)));
    else if (item.error) th.append(dependencies.wrap(el('div', 'm sys', item.error)));
    return th;
  }

  // { view, id, owner（bg.view）, ready, instrStale, instrBusy, instrAgain }

  /** 子の会話のモーダルの描き方。'live'（いつもこれ）か 'reread'（従来の読み直し。診断・試験専用: URL の ?childThread=reread のときだけ。設定にも画面にも出さない） */
  function childThreadRenderer() {
    try { if (new URLSearchParams(location.search).get('childThread') === 'reread') return 'reread'; } catch {}
    return 'live';
  }

  const liveChildEligible = (item) => Boolean(item) && item.source === 'task' && item.group === 'agent' && Boolean(item.childId)
    && !item.host && !item.hostDescendant && childThreadRenderer() === 'live';

  const MODAL_CHILD_EVENTS = new Set(['userMessage', 'userMessage.delivered', 'userMessage.dropped', 'text.delta', 'text.end', 'thinking.start', 'thinking.delta', 'tool.start', 'tool.result', 'activity',
    'taskNotice', 'channelEvent', 'interruptionNote', 'modelSwitch', 'turnResult', 'present', 'turnEnd']);

  function modalChildPermission(ev) {
    const mc = dependencies.modalChild;
    if (!mc || !mc.ready) return;
    const th = mc.view.thread;
    if (th.querySelector(`.mw[data-key="perm:${CSS.escape(ev.id)}"], [data-perm-id="${CSS.escape(ev.id)}"]`)) return;
    // ツールの承認は、主と同じに、走っているツールの行の中に出す（renderPermission のツール行の分岐と同じ条件・同じ手順。持ち主は子の実例）
    const lt = mc.view.liveTurn;
    const row = ev.kind !== 'question' && !ev.lazyInput && !ev.browserSite && !ev.browserHandoff && !(ev.chromeWait && ev.remote) && !ev.computerApp && !ev.settingChange && !ev.secretRequest && ev.toolUseID
      ? lt.toolCards.get(ev.toolUseID) : null;
    if (row?.isConnected && (row.classList.contains('tc-at-end') || bundleOf(row)?.live)) {
      markWaiting(row);
      lt.activity.suspend();
      dependencies.traceWaitingDraw(ev, dependencies.rowApprovalCard(ev, row, { activity: lt.activity }), 'detail');
      return;
    }
    const card = ev.kind === 'question' ? dependencies.questionCard(ev, th) : dependencies.permissionCard(ev, th);
    if (!card) return;
    const act = th.querySelector('.mw.activity');
    if (act) act.before(card.closest('.mw')); else th.append(card.closest('.mw'));
    dependencies.traceWaitingDraw(ev, card, 'detail');
  }

  /** 追加の指示の一覧を読み直して、描いてある行の状態を替える（まとめて 1 回）。読み込みの途中なら、描き終えた後に 1 回 */
  function refreshModalInstructions() {
    const mc = dependencies.modalChild;
    if (!mc) return;
    if (!mc.ready) { mc.instrStale = true; return; }
    if (mc.instrBusy) { mc.instrAgain = true; return; }
    mc.instrBusy = true;
    readInstructions(mc.owner.item)
      .then((r) => { if (dependencies.modalChild === mc) mc.view.syncInstructions(r.instructions ?? []); })
      .catch(() => {})
      .finally(() => { mc.instrBusy = false; if (mc.instrAgain && dependencies.modalChild === mc) { mc.instrAgain = false; refreshModalInstructions(); } });
  }

  function readInstructions(item) {
    return dependencies.conversationSupport.instructions(item.taskId, dependencies.bg.scope?.hostId);
  }

  function readVisibleInstructions(item) {
    // These messages are part of the visible child timeline. A revision of zero
    // means the task has no additional instructions to place in that timeline.
    return item.instructionRevision === 0 ? { instructions: [] }
      : readInstructions(item);
  }

  /**
   * onEvent から。モーダルの子の会話の出来事なら、この実例へ流す（true で処理済み）。
   * 主が同じ会話を開いているときは主が描く（呼ぶ側が見る）。承認の覚え（state.waitingCards）は全体のまま、カードの置き場だけここで決める
   */
  function routeModalChild(ev) {
    const mc = dependencies.modalChild;
    if (!mc || ev.sessionId !== mc.id || dependencies.state.current === mc.id) return false;
    const { view } = mc;
    if (view.isInstructionEvent(ev)) { refreshModalInstructions(); return true; }
    if (!MODAL_CHILD_EVENTS.has(ev.type)) return false;
    if (view.loads.capture(ev, mc.id)) return true;
    view.apply(ev, false);
    return true;
  }

  /** ログイン切れで失敗した委譲の子の、会話の終わりの行（チャットの同じ行。［ログインし直す］→ 済んだら「✓ ログインし直しました」。送り直さない） */
  function loginExpiredTaskRow(item) {
    const le = item.loginExpired;
    const account = le.account ?? '';
    // アカウントの確認の断り（Antigravity）は、コネクターの行ではなく確認の文の行にする
    if (le.verification) return dependencies.turnFailedRow({ kind: 'auth', sessionId: item.childId, backend: le.backend,
      auth: { mode: account ? 'account' : 'cli', accountId: account, name: le.name ?? null, verification: true }, noResend: true, stored: true }, { mount: false });
    return dependencies.turnFailedRow({ kind: 'auth', sessionId: item.childId, backend: le.backend,
      auth: { mode: 'connectorsLogin', accountId: account, name: le.name ?? null },
      connectorsError: { kind: 'ownDirLogin', scope: null, code: 'connectors-ownDirLogin', accountId: account, accountName: le.name ?? '', reauth: true, params: { expired: true } },
      noResend: true, stored: true }, { mount: false });
  }

  function modalChildNotes(item) {
    const mc = dependencies.modalChild;
    if (!mc) return;
    const { view } = mc;
    const note = (key, text, build) => {
      const old = view.thread.querySelector(`:scope > .mw[data-key="${key}"]`);
      // ログイン切れで失敗した子は、生の失敗の文でなく、チャットと同じ行を置く（既にあればそのまま）
      if (build) {
        if (old) return;
        const w = view.wrap(build(), key);
        w.dataset.loginExpired = '1';
        view.place(w);
        return;
      }
      if (!text) { old?.remove(); return; }
      if (old?.textContent === text) return;
      old?.remove();
      view.place(view.wrap(el('div', 'm sys', text), key));
    };
    note('note:error', item.loginExpired ? null : item.error || '', item.loginExpired ? () => loginExpiredTaskRow(item) : null);
    note('note:notification', item.notification === 'unknown' ? t('dialog.tasks.notificationUnknown') : '');
  }

  /** 同じ項目を見ている間の一覧の更新（見出し以外）。走っているか・待っているか・指示の受付が変わったら、実例に伝える */
  function syncModalChildItem(item) {
    const mc = dependencies.modalChild;
    if (!mc || mc.owner !== dependencies.bg.view || !mc.ready) return;
    const { view } = mc;
    const was = view.childState.live;
    view.setChild({ live: item.live, waiting: item.waiting === true });
    const owner = dependencies.bg.view;
    if (!item.live && was) {
      view.liveTurn.settleStrays?.();
      view.liveTurn.activity.hide();
      view.relayoutBranches();   // 稼働表示の行が消えたので、筋の終わりを最後の節に戻す
    } else if (item.live && (!view.liveTurn.activity.el?.isConnected || (item.waiting && !view.thread.querySelector('.tc-appr') && view.liveTurn.activity.text !== t('activity.waitingApproval')))) {
      view.liveTurn.activity.show(modalChildActivityText(view, item));
    }
    if (owner.instructionRevision !== item.instructionRevision || was !== item.live) { owner.instructionRevision = item.instructionRevision; refreshModalInstructions(); }
    owner.wasLive = item.live;
    modalChildNotes(item);
    dependencies.paintDelegateStates(view.thread);
    tickDetailHead(item);
  }

  /** 実例を閉じる（項目を替える・ダイアログを閉じる・'reread' へ替えるとき）。取り置き・タイマー・描く仕事を止める。nav・toc は 1 つを使い回す */
  function disposeModalChild() {
    const mc = dependencies.modalChild;
    if (!mc) return;
    dependencies.modalChild = null;
    mc.view.dispose();
  }

  function createModalChildView(item, th) {
    const childId = item.childId;
    const account = dependencies.itemAccount(item);
    const modelName = (backend) => modelDisplayName(dependencies.cachedVocabFor(backend, account)?.models ?? {}, item.model);
    const none = () => {};
    let view;
    view = dependencies.mountHistoryView({
      sessionId: childId, role: 'child', log: dependencies.$('workBody'), thread: th, frame: dependencies.$('workBodyFrame'),
      hooks: {
        historyBodies: dependencies.historyBodies,
        hostId: dependencies.bg.scope?.hostId,
        present: (event, deferred, id) => dependencies.historyPresent(event, deferred, id, undefined, dependencies.bg.scope?.hostId),
        isRunning: () => view.childState.live,
        stopping: () => childActivity().stopping.has(childId),
        behind: () => null,
        backgroundCounts: () => ({ live: 0 }),
        turnStart: () => null,
        aiMsg: (opts) => {
          const backend = opts?.backend ?? item.backend;
          const m = dependencies.aiMsg({ ...opts, uuid: undefined, backend });
          if (item.model) m.querySelector('.who > span:not(.row-be)').textContent = modelName(backend);
          return m;
        },
        onActivity: none,
        stopComputer: none,
        spine: () => dependencies.spine(),
        placeJunctions: () => [],
        paintDelegateStates: () => dependencies.paintDelegateStates(th),
        paintCompactions: none,
        syncEdit: none,
        paintable: (p) => withPresentSession(savedEvent(p), childId),
        updateBranches: none,
        loadOlderHistory: dependencies.sessionStore.loadOlderHistory,
        // 手前の読み足しがつながらなかったとき（historyPane.loadOlder）の読み直し。主の select(reload) と同じく、窓を読み直して描き替える
        select: (_id, opts) => (opts?.reload ? syncModalChildHistory(view, { force: true }) : undefined),
        finalizing: (on) => modalNav.finalizing?.(on),
        systemHistoryNode: (m) => dependencies.systemHistoryNode(m),
        stripActions: (node) => dependencies.stripActions(node),
        userMsg: (text, opts) => dependencies.userMsg(text, opts),
        noteEndpointFailure: (card, result, sessionId) => dependencies.noteEndpointFailure(card, result, sessionId),
        linkDelegateCard: (card, input, result, ctx) => dependencies.linkDelegateCard(card, input, result, ctx),
        activeBackendId: () => item.backend ?? dependencies.activeBackendId(),
        subagentToolsOf: (id) => dependencies.subagentToolsOf(id),
        isBoundaryTool: (name, tools) => dependencies.isBoundaryTool(name, tools),
        setUuid: none,   // 子の行は data-uuid を持たない（主の発言の分岐・検索が拾わない）。検索の飛び先は data-hit-uuid
        isEditing: () => false,
        // 送った発言の吹き出しの下（送信待ち・保留・結果不明・送れなかった）。主と同じ描きで、［編集］は入力欄へ戻す
        outbox: () => dependencies.outboxes.get(childId) ?? [],
        messageAction: (messageId, action) => dependencies.conversationWrites.messageAction(childId, messageId, action),
        editQueued: (queued) => dependencies.workComposer.editQueued(queued),
        paintOutbox: () => { if (dependencies.workComposer?.childId === childId) dependencies.workComposer.paintOutbox(); },
        onEvent: (ev, replay) => {
          if (dependencies.modalChild?.view !== view) return;
          if (view.isInstructionEvent(ev)) { if (replay) dependencies.modalChild.instrStale = true; return; }
          if (MODAL_CHILD_EVENTS.has(ev.type)) view.apply(ev, replay);
        },
        batchPaint: (fn) => batchToolMeasurements(() => batchTerminalUpdates(() => batchToolUpdates(() => view.liveTurn.runningTools.batch(fn)))),
        userRaw: (m) => dependencies.userRaw(m),
        paintUser: (m, text, presents) => dependencies.paintUser(m, text, presents),
        paintUserTools: (m) => dependencies.paintUserTools(m),
        markSentBy: (m, sentBy) => dependencies.markSentBy(m, sentBy),
        markSentLate: (m, at, planned) => dependencies.markSentLate(m, at, planned),
        hhmm: (at) => hhmm(at),
        taskNoticeNode: (text, at) => dependencies.taskNoticeNode(text, at),
        paintInterruptLine: none,
        // 子の会話の失敗の行は、子の筋に置く（主の筋に付けない）
        turnFailedRow: (ev) => {
          const node = dependencies.turnFailedRow(ev, { mount: false });
          th.append(view.wrap(node));
          return node;
        },
        syncHistory: () => { void syncModalChildHistory(view); },
        currentSession: () => childId,
        isBusy: () => false,
        isLoadingSession: () => false,
        backendVocab: (backend, acct = '') => dependencies.cachedVocabFor(backend, acct || account),
      },
    });
    return view;
  }

  /** 子の実例の稼働表示の文言。ツールの行の中に承認が出ていれば、主と同じにその行が待ちを語り、稼働表示は走っているままの文言（承認の札が別の行のときだけ「承認を待っている」） */
  function modalChildActivityText(view, item) {
    if (item.waiting && !view.thread.querySelector('.tc-appr')) return t('activity.waitingApproval');
    return view.liveTurn.activity.text || ACTIVITY_LABEL.running;
  }

  /** 描き終えた子の実例の仕上げ: 承認待ち・通知・稼働表示・委譲カードの状態。開いた直後と、ターンの終わりの読み直しで同じ手順 */
  function settleModalChild(mc, data) {
    const { view, id } = mc, item = mc.owner.item, th = view.thread;
    // 子が承認を待っていれば、ここで答えられる（子の会話へ移らなくてよい）。同じ承認は依頼元の会話にも中継されている
    for (const ev of dependencies.state.waitingCards.values()) if (ev.sessionId === id) modalChildPermission(ev);
    modalChildNotes(item);
    const cur = dependencies.bg.view.item;
    view.setChild({ live: cur.live, waiting: cur.waiting === true });
    if (cur.live && !view.liveTurn.activity.el?.isConnected) view.liveTurn.activity.show(modalChildActivityText(view, cur));
    if (!th.querySelector(':scope > .mw') && !cur.live) th.append(el('div', 'work-head', t('dialog.work.noMessages')));
    dependencies.paintDelegateStates(th);
    tickDetailHead(cur);
    return cur;
  }

  /**
   * ターンの終わりに、子の実例の履歴を保存された履歴から描き直す（主の syncHistory と同じ時機。ライブで描いた行を履歴の並びに揃える）。
   * 走っている間に開いた窓・ライブで描いた行（data-key が live:）があるときだけ。静かな読み直し（今の位置を保つ）で、
   * 読み込みの間に届いた出来事は loads が取り置いて流し直す。重なって呼ばれたら 1 回だけやり直す
   */
  async function syncModalChildHistory(view, { force = false } = {}) {
    const mc = dependencies.modalChild;
    if (!mc || mc.view !== view || !mc.ready || (view.historyPane.next && !force)) return;
    if (mc.syncing) { mc.syncAgain = true; if (force) mc.syncForce = true; return; }
    const th = view.thread;
    if (!force && !view.historyPane.messages.some(m => m?.live) && !th.querySelector(':scope > .mw[data-key^="live:"]')) return;
    mc.syncing = true;
    const id = mc.id;
    const alive = () => dependencies.modalChild === mc && dependencies.bg.view === mc.owner && dependencies.$('workDialog').open;
    // ターンの終わりの描き直しの重さ（作り直しが 1 秒以上かかった回だけ slow-commands.log に残す）
    const probe = openProbe(view, null, 'reread');
    try {
      const load = view.loads.begin(id);
      view.displayLoad = load;
      // 主の静かな読み直し（loadAndPaint）と同じ読み方: 今持っている窓の続きだけを頼み（差分）、大きい返事は WS の外で受ける（bulk）。
      // 返事は出来事より後に届くが、読み込み（load）を頼む前に始めてあるので、その間の出来事は取り置かれ、streamSeq で流し直される（順序は保たれる）。
      // 今の画面と同じ先頭の行は残し、変わった行と足した行だけ描き直す（子の筋も、追加の指示・依頼の行を含めた並びで境目を決める。view.planFor）
      const pane = view.historyPane;
      const prev = pane.messages.length ? { messages: pane.messages, presents: pane.presents, base: pane.base, presentBase: pane.presentBase } : null;
      const [data, instr] = await Promise.all([
        dependencies.loadHistory({ sessionId: id, live: true,
          ...(pane.next ? { exact: true, tail: screenCount(view.log.clientHeight) } : {}),
        }, pane.next ? null : prev, { window: true, bulk: true }),
        readVisibleInstructions(mc.owner.item),
      ]);
      if (!alive() || view.displayLoad !== load) { probe?.cancel(); return; }
      probe?.load(data);
      // Delivery IDs are needed to omit the native history row for a batched instruction.
      // The separate live refresh may still be pending when history arrives.
      view.setInstructions(instr.instructions ?? []);
      const plan = view.planFor(data);   // adopt の前（今描いてある側と読み直した側を比べる）
      view.adopt(data);
      const readAt = performance.now();
      const res = await view.paint(data, { id, load, quiet: true, plan });
      if (!res || !alive()) { probe?.cancel(); return; }
      probe?.build(performance.now() - readAt);
      view.finish(res, { quiet: true });
      probe?.shown();
      dependencies.noteShown(id, data?.shownAt);
      settleModalChild(mc, data);
      if (load.syncHistory) mc.syncAgain = true;   // 流し直しの間にターンが終わった（主の loadAndPaint の後と同じ。下の finally がもう 1 回読む）
      dependencies.modalToc.refresh();   // 筋が作り直されたので、会話内検索の印を待たずに付け直す（開いていれば。debounce の間だけ印が消えるのを避ける）
    } catch { probe?.cancel(); /* 読み直しが切れただけなら今の表示を残す */ }
    finally {
      mc.syncing = false;
      const syncForce = mc.syncForce === true;
      mc.syncForce = false;
      if (mc.syncAgain && alive()) { mc.syncAgain = false; void syncModalChildHistory(view, { force: syncForce }); }
    }
  }

  /** 子の会話を実例で開く。順序は、見張り（watch）→ 末尾の窓の読み込み → 取り置いた出来事の流し直し */
  function pinModalBottomOnResize(body) {
    if (typeof ResizeObserver !== 'function' || typeof body?.addEventListener !== 'function') return () => {};
    let lastH = body.clientHeight;
    let lastScrollH = body.scrollHeight;
    const sync = () => { lastH = body.clientHeight; lastScrollH = body.scrollHeight; };
    body.addEventListener('scroll', sync, { passive: true });
    const ro = new ResizeObserver(() => {
      const h = body.clientHeight;
      const sh = body.scrollHeight;
      if (lastH > 0 && lastScrollH - body.scrollTop - lastH <= 60 && (h !== lastH || sh !== lastScrollH)) {
        body.scrollTop = sh;
      }
      lastH = h;
      lastScrollH = sh;
    });
    ro.observe(body);
    return () => { ro.disconnect(); body.removeEventListener('scroll', sync); };
  }

  async function openLiveChild(owner) {
    const item = owner.item;
    const body = dependencies.$('workBody');
    const id = item.childId;
    disposeModalChild();
    const th = el('div', 'thread bg-thread live-child');   // live-child: 画面外の行を省く（style.css の content-visibility）。実寸の確定は historyPane の担当で、読むだけの筋（readonlyThread）には付けない
    th.append(svgEl('svg', { class: 'spine', 'aria-hidden': 'true' }));   // 線は layoutBranchSpine が引く（主と同じ筋）
    const loading = el('div', 'work-head', t('dialog.work.loading'));
    body.replaceChildren(th, loading);
    modalToc.reset();
    body.dataset.sessionId = id;
    body.dataset.paneKind = 'task';
    syncModalWatch();
    const view = createModalChildView(item, th);
    const mc = dependencies.modalChild = { view, id, owner, ready: false, instrStale: false, instrBusy: false, instrAgain: false };
    owner.liveChild = true;
    dependencies.displayed.clearShown(id);
    view.setChild({ backend: item.backend, live: item.live, steer: dependencies.capsOf(item.backend)?.steer !== false, prompt: item.request, waiting: item.waiting === true });
    const load = view.loads.begin(id);
    view.displayLoad = load;
    const alive = () => dependencies.modalChild === mc && dependencies.bg.view === owner && dependencies.$('workDialog').open;
    try {
      const [data, instr] = await Promise.all([
        dependencies.loadHistory({ sessionId: id, live: true, exact: true, tail: screenCount(body.clientHeight) }, null, { window: true, bulk: true }),   // 主の openConversation と同じく大きい返事は WS の外（bulk）で受ける
        readVisibleInstructions(item),
      ]);
      if (!alive()) return;
      owner.probe?.load(data);
      view.setInstructions(instr.instructions ?? []);
      view.adopt(data);
      dependencies.workComposer?.offerDraft(id, data.draft);
      if (data.contextWindow) { childContext.set(id, data.contextWindow); syncWorkContext(); }
      loading.remove();
      const res = await view.paint(data, { id, load });
      if (!res || !alive()) { if (!res) owner.probe?.cancel(); return; }
      view.finish(res, {});
      owner.probe?.shown();   // 末尾の窓を描いて底へ送った（finish）。次のコマの後を「見えた」にする
      const stopBottomPin = pinModalBottomOnResize(body);
      const baseDispose = view.dispose;
      view.dispose = () => { stopBottomPin(); return baseDispose.call(view); };
      dependencies.noteShown(id, data?.shownAt);
      mc.ready = true;
      owner.lastReadMs = 0;
      owner.wasLive = item.live;
      owner.instructionRevision = item.instructionRevision;
      settleModalChild(mc, data);
      if (load.syncHistory) void syncModalChildHistory(view);   // 読み込みの間にターンが終わっていた（主の loadAndPaint の後と同じ）
      if (mc.instrStale) { mc.instrStale = false; refreshModalInstructions(); }
    } catch (e) {
      owner.probe?.cancel();   // 読めなかったことは失敗の行（と client-rtt）が持つ
      if (alive()) { loading.remove(); body.replaceChildren(el('div', 'work-head', t('dialog.work.readFailed', { error: e.message }))); }
    } finally {
      flushDetailSettled(owner);
    }
  }

  /**
   * 完了した Pleiad タスクの子の会話。末尾の窓だけを読み、2 回目からは持っている分の続きだけを頼む（会話の欄・サブエージェントと同じ。web/history-sync.mjs）。
   * 筋は前に描いたものへ同じ発言の行を残したまま足した・変わった行だけを当てる（paintTask）。上へ巻いたら手前を足す（loadTaskOlder）。
   * ?childThread=reread の診断のときだけ、これまでどおり全量を読んで作り直す
   */
  async function taskThread(item, probe = null, marks = {}) {
    if (item.host) return hostTaskThread(item, probe, marks);
    const view = dependencies.bg.view;
    const body = dependencies.$('workBody');
    // 出来事の見張りは読み込みより先に送る（同じ WebSocket なので順に届く）。読み込みの間に子が出した出来事を落とさず、読み込みの後に追いかけられる
    body.dataset.sessionId = item.childId;
    body.dataset.paneKind = 'task';
    syncModalWatch();
    const full = childThreadRenderer() === 'reread';
    const held = !full && view?.task?.childId === item.childId && view.taskThread?.parentNode === body ? view.task : null;
    const prev = held ? { messages: held.saved, presents: held.savedPresents, base: held.base, presentBase: held.presentBase } : null;
    const [data, instructionData] = await Promise.all([
      full ? dependencies.conversationSupport.childTimeline(item.childId)
        : dependencies.loadHistory({ sessionId: item.childId, live: true, tail: screenCount(body.clientHeight), exact: true }, prev, { window: true, bulk: true }),
      readVisibleInstructions(item),
    ]);
    probe?.load(data);
    marks.readAt = performance.now();
    dependencies.workComposer?.offerDraft(item.childId, data.draft);
    if (data.contextWindow) { childContext.set(item.childId, data.contextWindow); syncWorkContext(); }
    const live = streamMessages(data.stream?.events, { backend: item.backend, model: item.model, initialMessageId: data.initialMessageId });
    const saved = data.messages ?? [];
    const savedPresents = data.presents ?? [];
    const base = Number.isInteger(data.base) ? data.base : 0;
    const next = {
      childId: item.childId, saved, savedPresents, base, presentBase: Number.isInteger(data.presentBase) ? data.presentBase : 0,
      messages: [...saved, ...live.messages], presents: [...savedPresents, ...live.presents],
      // 手前を足した境目（loadTaskOlder）は、窓の中に残る分だけ持ち越す（前からある行のまとまりと鍵を変えない）
      splits: (held?.splits ?? []).filter(at => at > base), instructions: instructionData.instructions ?? [],
    };
    const th = paintTask(view, item, next, marks, { reuse: !full });
    // 子が承認を待っていれば、ここで答えられる（子の会話へ移らなくてよい）。同じ承認は依頼元の会話にも中継されている
    if (view === dependencies.bg.view) paintDetailWaitingCards(th, item, view);
    if (item.loginExpired) th.append(dependencies.wrap(loginExpiredTaskRow(item)));
    else if (item.error) th.append(dependencies.wrap(el('div', 'm sys', item.error)));
    if (item.notification === 'unknown') th.append(dependencies.wrap(el('div', 'm sys', t('dialog.tasks.notificationUnknown'))));
    return th;
  }

  /**
   * タスクの子の筋を描く。前に描いた筋が本文にあれば、それへ同じ発言の行を残したまま足した・変わった行だけを当てて返す
   * （readonlyThread の into）。無ければ新しい筋を返す（呼ぶ側が本文に置く）
   */
  function paintTask(view, item, next, marks = {}, { reuse = true } = {}) {
    const body = dependencies.$('workBody');
    const into = reuse && view?.taskThread?.parentNode === body ? view.taskThread : null;
    const focus = into ? markFocus(body, document.activeElement) : null;
    if (into) marks.bottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    const th = dependencies.readonlyThread(next.messages, { hostId: dependencies.bg.scope?.hostId, presents: next.presents, backend: item.backend,
      prompt: next.base ? null : item.request, live: item.live, item, sessionId: item.childId,
      instructions: next.instructions, base: next.base, reuse: true, into, splits: next.splits });
    if (view) Object.assign(view, { task: next, taskThread: th });
    // 変わった行にフォーカスがあったときだけ、作り直した行の同じ場所へ戻す（残った行のフォーカスはそのまま）
    if (focus && !body.contains(document.activeElement)) restoreFocus(body, focus);
    taskPull ??= watchPullUp(body, { check: maybeTaskOlder, atBottom: () => body.scrollHeight - body.scrollTop - body.clientHeight < 40 });
    return th;
  }

  // タスクの子の筋の手前も、人が上へ巻いたときだけ読む（web/pull-up.mjs。会話の欄・サブエージェントと同じ）。本文（workBody）は閉じても残るので、見張りは 1 つ
  let taskPull = null;
  /** 先頭からこの距離（px）より上にいるときに手前を読む（会話の欄の OLDER_REACH と同じ考え） */
  const TASK_OLDER_REACH = 900;

  function maybeTaskOlder() {
    const view = dependencies.bg.view, body = dependencies.$('workBody');
    if (!taskPull?.pulled || !view?.task || view.task.base <= 0 || view.busy || view.taskOlderFail === view.task.base) return;
    if (!dependencies.$('workDialog').open || view.taskThread?.parentNode !== body || body.scrollTop > TASK_OLDER_REACH) return;
    loadTaskOlder(view);
  }

  /** 窓の手前を 1 まとまり読んで筋の上に足す。見ていた行の画面上の位置は保つ。読み直し（refreshDetail）とは view.busy で重ねない */
  async function loadTaskOlder(view) {
    const body = dependencies.$('workBody');
    const held = view.task, item = view.item;
    const older = { before: held.base, presentBefore: held.presentBase ?? 0, count: WINDOW_MESSAGES, bytes: WINDOW_BYTES, check: anchorSig(held.saved[0]) };
    view.busy = true;
    try {
      const data = await dependencies.conversationSupport.childTimeline(item.childId, { older, bulk: true });
      if (dependencies.bg.view !== view || view.task !== held || view.taskThread?.parentNode !== body) return;
      const joined = joinOlder({ messages: held.saved, presents: held.savedPresents, base: held.base, presentBase: held.presentBase }, data, older);
      // 手前が書き換わった（つながらない）: 読み直す。同じ位置からは、人が巻き直しても続けて頼まない
      if (!joined) { view.taskOlderFail = held.base; view.pendingRefresh = true; return; }
      const restore = holdRows(body, view.taskThread);
      paintTask(view, item, { ...held, saved: joined.messages, savedPresents: joined.presents, base: joined.base, presentBase: joined.presentBase,
        messages: [...joined.messages, ...held.messages.slice(held.saved.length)],
        presents: [...joined.presents, ...held.presents.slice(held.savedPresents.length)],
        // 前の窓の先頭から新しいまとまりにする。手前とまとめ直すと境目がずれ、前からある行が全部作り直しになる（見ていた行も消える）
        splits: [...(held.splits ?? []), held.base] }, {}, { reuse: true });
      restore();
      // 筋へ当て直すと承認のカードの行が外れるので、同じカードを移し直す（paintDetailWaitingCards）
      if (view === dependencies.bg.view) paintDetailWaitingCards(view.taskThread, item, view);
    } catch {
      view.taskOlderFail = held.base;
    } finally {
      view.busy = false;
      if (dependencies.bg.view === view && view.pendingRefresh) {
        view.pendingRefresh = false;
        queueMicrotask(() => refreshDetail({ force: true }));
      } else {
        flushDetailSettled(view);
        if (dependencies.bg.view === view) requestAnimationFrame(() => maybeTaskOlder());
      }
    }
  }

  function initializeDetail() {
    document.addEventListener('selectionchange', releaseHeldDetail);
    dependencies.$('workBody').addEventListener('focusout', () => setTimeout(releaseHeldDetail, 0));
    /** 読み出しが失敗したときの理由の 1 行。ホストの英語の文やコードはそのまま出さず、よくあるものは訳した文にする */
    HOST_VIEW_ERRORS = {
      NOT_FOUND: () => t('dialog.work.hostViewNotFound'), TOO_LARGE: () => t('dialog.work.hostViewTooLarge'),
      TIMEOUT: () => t('dialog.work.hostViewTimeout'), RATE_LIMITED: () => t('dialog.work.hostViewBusy'),
    };
  }

  /** 裏のコマンドの詳細。表示中は定期的に出力を取り直す。 */
  async function paintCommandDetail(view) {
    const body = dependencies.$('workBody');
    if (!view.command) {
      const host = el('div', 'work-command-presentation');
      body.replaceChildren(host);
      view.command = dependencies.mountWorkCommand(host, view.item, {
        createRoot: dependencies.createRoot,
        read: (sessionId, taskId) => dependencies.conversationSupport.loadBackground(sessionId, taskId),
        canRead: ({ entry }) => (entry.capabilities ?? dependencies.capsOf(entry.backend)).backgroundDetails,
        changed: patch => {
          Object.assign(view.item, patch);
          dependencies.paintDetailHead(view.item);
          dependencies.syncWorkStop();
        },
        autoRefresh: false,
      });
    }
    const { task, entry } = view.item;
    const live = dependencies.backgroundHere(dependencies.bg.scope).some(x => x.entry.sessionId === entry.sessionId && x.task.id === task.id);
    view.command.update({ ...view.item, live });
    await view.command.refresh();
  }

  /**
   * 裏の作業を 1 本止める。
   * 消えたかどうかはサーバが codex に数え直させて `running` で配るので、**先回りして消さない**
   * （止めたつもりで生きている端末の印を落とす方が、消え遅れるより悪い）。
   */
  async function stopBackground(button, sessionId, task) {
    button.disabled = true;
    const stopping = runMark(t("dialog.work.stopping"));
    stopping.setAttribute('role', 'img');
    stopping.setAttribute('aria-label', t("dialog.work.stopping"));
    button.textContent = '';
    button.append(stopping);
    try {
      const result = await dependencies.conversationSupport.stopBackground(sessionId, task.id);
      if (result.stopped === false) throw new Error(t('dialog.work.stopUnconfirmed'));
      button.textContent = t('dialog.work.stopRequested');
      if (dependencies.bg.view) { dependencies.bg.view.at = 0; await refreshDetail(); }
    } catch (e) {
      button.textContent = t("dialog.work.stopAgain");
      button.disabled = false;
      detailNote(t("dialog.work.stopFailed", { error: e.message }));
    }
  }

  // 同じ対象に対する送信は、失敗しても再接続または対象の切り替えまで繰り返さない。
  const modalWatch = createModalWatch(id => dependencies.conversationSupport.watchModal(id).catch(() => {}));

  function modalPaneTarget() {
    const { paneKind, sessionId } = dependencies.$('workBody')?.dataset ?? {};
    return dependencies.$('workDialog')?.open && paneKind ? sessionId || null : null;
  }

  function modalWatchId() { return dependencies.$('workBody')?.dataset.paneKind === 'task' ? modalPaneTarget() : null; }

  function syncModalWatch({ force = false } = {}) {
    dependencies.syncDialogPanels(modalPaneTarget());
    void modalWatch.select(modalWatchId(), force);
    dependencies.modalPresence.report(force);
  }

  function reconnect() {
    dependencies.modalPresence.reset();
    syncModalWatch({ force: true });
    const view = dependencies.bg.view;
    // 見張りを先に張り直してから、切れていた間の履歴を読み直す。
    if (view?.liveChild) {
      if (dependencies.modalChild?.owner === view) void openLiveChild(view);
    } else view?.follow?.poke({ urgent: true });
  }

  // 作業のダイアログの会話内検索（2 つ目。同じ部品・同じ右の欄。見る先は選んでいる子の会話で、シートも最前面のダイアログの中に出す）
  const workThread = () => dependencies.$('workBody').querySelector(':scope > .thread.bg-thread');

  let modalNav;

  let modalToc;

  function mountChildNavigation() {
    // 最新へのボタンと Alt+↑↓・End も主と同じ（作業のダイアログが最前面で開いている間、前面の筋に効く。一覧・右の欄・シートの中では奪わない）
    // 表示の世代は映している項目（bg.view.key）。合わせ直しの途中で別の項目・子へ移ったら、前の位置へ送り続けない
    modalNav = createThreadNav({ log: dependencies.$('workBody'), thread: workThread, frame: dependencies.$('workBodyFrame'), keys: dependencies.$('workDialog'), skip: '.work-side, #filePreview, .toc, .toc-sheet', isRunning: () => dependencies.bg.view?.item?.live === true,
      generation: () => dependencies.bg.view?.key ?? null });
    modalToc = createConversationToc({ thread: workThread, log: dependencies.$('workBody'), nav: modalNav,
      preview: {
        openPanel: spec => dependencies.panels.openPanel(dependencies.dialogPanelId, spec),
        close: (...args) => dependencies.filePreview.close(...args),
        panelOpen: key => Boolean(dependencies.dialogPanelId) && dependencies.panels.panelOpen(dependencies.dialogPanelId, key),
      },
      narrow: dependencies.navNarrow, button: dependencies.$('workTocEntry'), openSheet: dependencies.openTocSheet, createRows: dependencies.createTocRowsPresentation,
    });
    return { modalNav, modalToc };
  }

  function mountChildUsage() {
    // 子の会話のモーダルには子の使用量を出す。詳細もモーダルの中に置く（body に置くと下に隠れる）
    {
      const pop = el('div', 'pop usage-pop');
      pop.id = 'wkUsagePop'; pop.setAttribute('role', 'dialog'); pop.hidden = true;
      workUsage = dependencies.setupComposerUsage({
        openSettings: () => { dependencies.$('workDialog').close(); void dependencies.settingsConnection.openSettings('connections', ['usage']); },
        onVisibility: () => dependencies.workComposer?.syncStrip(), chip: dependencies.workComposer.els.usageChip, pop, host: dependencies.$('workDialog'), column: dependencies.$('workDialog') });
      syncWorkUsage();
    }
  }

  return {
    taskWaiting, hostMark, hostOnlineNow, hostUntil, clockOf, mountHostTree, syncWorkUsage,
    compactFromDialog, syncWorkContext, initializeChildContext, receiveChildContext, stopFromDialog, openDetail,
    flushDetailSettled, waitDetailSettled, followDetail, refreshDetail, openOnHost,
    paintDetailWaitingCards, modalChildPermission, routeModalChild, syncModalChildItem,
    createModalChildView, disposeModalChild, syncModalChildHistory, taskThread, initializeDetail, stopBackground, modalPaneTarget,
    modalWatchId, syncModalWatch, reconnect, workThread, mountChildNavigation, mountChildUsage,
  };
}
