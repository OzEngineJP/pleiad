import { createSideToolOperations, createThreadPresentation, mountConversation } from './generated/react.mjs';
import { createConversationView } from './conversation-view.mjs';
import { t, onLanguageChange } from './i18n.mjs';
import { shortcutLabel } from './keyboard.mjs';
import { setupMessagePeek } from './message-peek.mjs';
import { createHistoryApprovals } from './history-approvals.mjs';
import { createHistoryActions } from './history-actions.mjs';
import { batchToolMeasurements } from './render.mjs';
import { batchTerminalUpdates } from './terminal.mjs';
import { batchToolUpdates } from './tool-bundle.mjs';
import { hhmm } from './client-format.mjs';
import { closedChromeShot } from './chrome-control.mjs';
import { backendLogo } from './side.mjs';
import { settingsTraceParts, settingsTraceHandoff } from './settings-trace.mjs';
import { mergeToolTurns } from './tool-turns.mjs';
import { injectTaskInstructions, waitsForNextTurn } from './task-instructions.mjs';
import { el, svgEl } from './dom.mjs';
import { runMark, satMark } from './arc.mjs';
import { buildItems } from './timeline.mjs';
import { savedEvent } from './saved-text.mjs';

/** A main or child conversation owns its presentation and its event subscription. */
export function mountHistoryView({ subscribe, hooks, ...options }) {
  const mountHistoryBodies = hooks.historyBodies ? undefined : createThreadPresentation;
  const view = createConversationView({ ...options, hooks: { ...hooks, mountHistoryBodies } });
  const currentSession = () => options.sessionId ?? hooks.currentSession();
  let unsubscribe;
  const dispose = view.dispose;
  view.dispose = () => {
    const release = unsubscribe;
    unsubscribe = undefined;
    try { release?.(); } finally { dispose(); }
  };
  try {
    unsubscribe = subscribe?.(event => {
      if (event && (!event.sessionId || event.sessionId === currentSession())) view.apply(event);
    });
  } catch (error) {
    view.dispose();
    throw error;
  }
  return view;
}

/** One Channels tool surface. Its owner releases it with dispose(). */
export const mountChannelHistory = container => createThreadPresentation(container);

/** @param {ReturnType<typeof import('./ui/data/ui-store.mjs').createUiStore>} store */
export function startConversationPresentation(store, { thread, title, wait, header, subtitle, workDialog }, actions) {
  const presentation = createThreadPresentation(thread, workDialog);
  const unmount = mountConversation(title, wait, header, subtitle, store, {
    subscribe: onLanguageChange,
    historyLoading: () => t('pending.historyLoading'),
    placeholder: () => t('session.untitled'),
    titleLabel: () => t('session.titleLabel'),
    suggestLabel: () => t('session.titleWand'),
    todoLabel: () => t('todo.entry'),
    tocLabel: () => t('nav.toc.entry', { key: shortcutLabel('F') }),
    moreLabel: () => t('session.more'),
    changedLabel: () => t('session.context.changed'),
    forkLabel: () => t('pending.creatingBranch'),
  }, actions);
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    presentation.dispose();
    unmount();
  });

  return {
    historyBodies: presentation,
    startForkPending() {
      store.setState({ forkPending: performance.now() });
      return () => store.setState({ forkPending: null });
    },
    setRemoteOrigin(remote, mode) {
      // The remote delegation is the child opened in the main conversation (ADR 0318).
      const origin = remote ? [
        t('session.remoteOrigin.badge', { device: remote.deviceName || '' }),
        ...(remote.title ? [t('session.remoteOrigin.request', { title: remote.title })] : []),
        mode ? t('session.remoteOrigin.modeIs', { mode }) : t('session.remoteOrigin.mode'),
      ].join(' · ') : '';
      if (store.getState().origin !== origin) store.setState({ origin });
    },
    updateHeaderEntry(key, patch) {
      const before = store.getState()[key];
      if (Object.keys(patch).some(property => before[property] !== patch[property])) {
        store.setState({ [key]: { ...before, ...patch } });
      }
    },
  };
}

export function createHistoryElements(dependencies) {
  const { $ } = dependencies;
  const log = $("log");
  const thread = $("thread");
  setupMessagePeek(thread);   // タッチ: 発言を押すと時刻を 4 秒出す
  return { log, thread };
}

export function createMountedApprovals(dependencies) {
  const approvals = createHistoryApprovals({
    canPrune: () => !dependencies.sessionLoads.isPending(dependencies.state.displayLoad),
    onChange: (...args) => dependencies.paintWaitingCards(...args),
  });

  return {
    approvals,
  };
}

export function createHistoryRequests(dependencies) {
  const {
    approvals, requestHost,
  } = dependencies;
  const historyActions = createHistoryActions(requestHost);

  const requestHandoff = (...args) =>
    approvals.ready ? requestHost(...args) : Promise.reject(new Error(t('app.notConnected')));

  const handoffActions = createHistoryActions(requestHandoff);

  const historyBrowser = createSideToolOperations({ request: requestHandoff }).browser;

  return {
    historyActions, handoffActions, historyBrowser,
  };
}

export function createHistoryHeader(dependencies) {
  const {
    $, thread, uiStore,
  } = dependencies;
  const { historyBodies, updateHeaderEntry, setRemoteOrigin, startForkPending } = startConversationPresentation(uiStore, {
    thread, title: $('conversationTitle'), wait: $('historyWait'), workDialog: $('workDialog'),
    header: document.querySelector('body > main > header.top'), subtitle: $('titleSub'),
  }, { save: (...args) => dependencies.commitTitle(...args), suggest: (...args) => dependencies.suggestTitle(...args), more: (...args) => dependencies.openMainConversationMenu(...args),
    todo: () => dependencies.sessionTodo.toggle(), toc: anchor => dependencies.toc.toggle(anchor), browser: anchor => dependencies.browserEntry.toggle(anchor) });

  return {
    historyBodies, updateHeaderEntry, setRemoteOrigin, startForkPending,
  };
}

export function createMainHistory(dependencies) {
  const {
    $, activeBackendId, backgroundCounts, behindHere, cachedVocabFor, chatEdit, conversationWrites,
    historyBodies, isRunningHere, log, markFailedMessage, noteEndpointFailure, onEvent, outboxes,
    paintInterruptLine, paintOutbox, select, sessionStore, setUuid, state, stoppingHere, subagentToolsOf,
    syncEdit, syncHistory, syncWorkEntry, thread, voiceDelivery,
  } = dependencies;
  const provisionalByMessage = new Map();

  const mainView = mountHistoryView({
    role: 'main',
    log, thread, frame: $("logFrame"),
    hooks: {
      // 進行中のターン
      isRunning: () => isRunningHere(),
      stopping: () => stoppingHere(),
      behind: () => behindHere(),
      backgroundCounts: () => backgroundCounts(),
      turnStart: () => dependencies.turnStartHere(),
      aiMsg: (opts) => dependencies.aiMsg({ model: state.switched?.turnLive && state.switched.sessionId === state.current ? state.switched.model : undefined, ...opts }),
      onActivity: () => syncWorkEntry(),
      stopComputer: (bundle) => dependencies.stopComputer(bundle),
      // 履歴の面
      spine: () => dependencies.spine(),
      placeJunctions: (opts) => dependencies.placeJunctions(opts),
      paintDelegateStates: () => dependencies.paintDelegateStates(),
      paintCompactions: () => dependencies.paintCompactions(),
      syncEdit: () => syncEdit(),
      paintable: (p) => dependencies.paintable(p),
      updateBranches: (id, messages, opts) => dependencies.branches.update(id, messages, opts),
      loadOlderHistory: sessionStore.loadOlderHistory,
      select: (id, opts) => select(id, opts),
      finalizing: (on) => dependencies.nav.finalizing(on),
      systemHistoryNode: (m, history) => dependencies.systemHistoryNode(m, history),
      stripActions: (node) => dependencies.stripActions(node),
      userMsg: (text, opts) => dependencies.userMsg(text, opts),
      historyBodies,
      present: (...args) => dependencies.historyPresent(...args),
      noteEndpointFailure: (card, result, sessionId) => noteEndpointFailure(card, result, sessionId),
      linkDelegateCard: (card, input, result, ctx) => dependencies.linkDelegateCard(card, input, result, ctx),
      activeBackendId: () => activeBackendId(),
      subagentToolsOf: (id) => subagentToolsOf(id),
      isBoundaryTool: (name, tools) => dependencies.isBoundaryTool(name, tools),
      // 会話を開く（mainView.paint）
      setUuid: (m, uuid) => setUuid(m, uuid),
      isEditing: () => chatEdit.active,
      outbox: (id) => outboxes.get(id) ?? [],
      onEvent: (ev, replay) => onEvent(ev, replay),
      batchPaint: (fn) => batchToolMeasurements(() => batchTerminalUpdates(() => batchToolUpdates(() => liveTurn.runningTools.batch(fn)))),
      // 出来事を描く（mainView.apply）
      userRaw: (m) => dependencies.userRaw(m),
      paintUser: (m, text, presents) => dependencies.paintUser(m, text, presents),
      paintUserTools: (m) => dependencies.paintUserTools(m),
      markSentBy: (m, sentBy) => dependencies.markSentBy(m, sentBy),
      markSentLate: (m, at, planned) => dependencies.markSentLate(m, at, planned),
      hhmm: (at) => hhmm(at),
      taskNoticeNode: (text, at) => dependencies.taskNoticeNode(text, at),
      paintInterruptLine: (live) => paintInterruptLine(live),
      turnFailedRow: (ev) => dependencies.turnFailedRow(ev),
      syncHistory: () => syncHistory(),
      // 主だけの仕事（画面全体の送信待ちの一覧・声の配送・走っている印・既読）
      paintOutbox: () => paintOutbox(),
      // 送信待ちの吹き出しの［再送する］［取り消す］（サーバーの送信待ちへの操作。開いている会話の分）
      messageAction: (messageId, action) => conversationWrites.messageAction(state.current, messageId, action),
      markFailedMessage: (row, item) => markFailedMessage(row, item),
      voiceDelivery,
      provisionalByMessage,
      onStopping: (ev) => dependencies.onStopping(ev),
      onTurnOk: () => dependencies.onTurnOk(),
      onReplyArrived: (ev, replay) => dependencies.onReplyArrived(ev, replay),
      onTurnSettled: (ev) => dependencies.onTurnSettled(ev),
      // 主の会話の値
      currentSession: () => state.current,
      isBusy: () => state.busy,
      isLoadingSession: () => state.loadingSession,
      // 発言者のモデル名の引き先。一覧はアカウントごとに違いうる（Mythos など）ので、会話のアカウントがあればその一覧を引く
      backendVocab: (backend, account = '') => cachedVocabFor(backend, account),
    },
  });

  const { liveTurn, historyPane } = mainView;

  const sessionLoads = mainView.loads;

  // state の同名の項目は、本文の面の持つ状態へつなぐ（会話を開いている最中の読み込み・開いた直後に送った発言の id）
  for (const key of ["displayLoad", "initialMessageId"]) {
    Object.defineProperty(state, key, { get: () => mainView[key], set: (v) => { mainView[key] = v; }, enumerable: true });
  }

  // state の同名の項目は、部品の持つ状態へつなぐ（読む側は書き換えない）
  Object.defineProperty(state, "toolCards", { get: () => liveTurn.toolCards, enumerable: true });

  for (const key of ["turnEl", "bundle", "pendingUuid", "endedWithText", "turnClosed", "streamEl", "thinkEl"]) {
    Object.defineProperty(state, key, { get: () => liveTurn[key], set: (v) => { liveTurn[key] = v; }, enumerable: true });
  }

  const { activity, closeTurnEl } = liveTurn;

  // state の同名の項目は、部品の持つ状態へつなぐ（messages・base・presents・presentBase・earlierCalls）
  for (const key of ["messages", "base", "presents", "presentBase", "earlierCalls"]) {
    Object.defineProperty(state, key, { get: () => historyPane[key], set: (v) => { historyPane[key] = v; }, enumerable: true });
  }

  const { clearThread, historyRow, paintedFloor, loadAllOlder } = historyPane;

  return {
    provisionalByMessage, mainView, sessionLoads, activity, closeTurnEl, clearThread, historyRow,
    paintedFloor, loadAllOlder,
  };
}

export function createReadonlyHistory(dependencies) {
  const {
    activeBackendId, backFromWorktree, capsOf, historyBodies, historyRow, itemAccount, labelOf, openOnHost,
    startWorktree, state, userMsg, worktreeLineMode, wrap,
  } = dependencies;
  function historyPresent(event, deferred, sessionId, projection = historyBodies) {
    switch (event?.kind) {
      case 'git':
      case 'chromeHandover':
      case 'chromeProfile':
      case 'chromeDownload':
        return projection.timeline(event, deferred);
      case 'chromeClosed':
        return projection.timeline(event, deferred, {
          agent: labelOf(state.sessions.find(s => s.id === sessionId)?.backend ?? activeBackendId()),
          screenshotUrl: closedChromeShot(event.path, sessionId),
        });
      case 'settingsChange': {
        const change = event.settingsChange ?? {};
        const agent = change.changes?.find(item => item?.field === 'backend');
        return projection.timeline(event, deferred, {
          makeLogo: id => backendLogo(id, ''),
          presentation: { parts: settingsTraceParts(change), handoff: agent ? settingsTraceHandoff(agent) : undefined },
        });
      }
      case 'worktree':
        return projection.timeline(event, deferred, {
          worktreeMode: event.worktree ? worktreeLineMode(event.worktree) : 'here',
          changeWorktree: (action, note) => action === 'back' ? backFromWorktree(note.origin) : startWorktree(),
        });
      default:
        return projection.present(event ?? {}, deferred);
    }
  }

  function readonlyThread(messages, { presents = [], backend, prompt = null, live = false, item, instructions = [], sessionId = null, hostOffline = null, omitted = null, base = 0 } = {}) {
    // 指示の行はツール呼び出しのまとまりを作る前に差し込む（まとまりの途中の受付位置にも置けるように）
    messages = mergeToolTurns(injectTaskInstructions(instructions, messages));
    const th = el('div', 'thread bg-thread');
    const spine = svgEl('svg', { class: 'spine spine-static', 'aria-hidden': 'true' });
    spine.append(svgEl('line', { x1: 20, y1: 0, x2: 20, y2: '100%' }));
    th.append(spine);
    // ホストの子の長い会話は末尾だけ運ぶ。省いた分は先頭に 1 行（デスクトップ版は「ホストで開く」で全文へ）
    if (omitted) {
      const note = el('div', 'work-head omitted', t('dialog.work.hostOmitted', { count: omitted.count }));
      if (window.plyDesktop?.openRemoteSession && !window.plyRemote && omitted.item?.remoteSessionId) {
        const open = el('button', 'btn btn-quiet', t('dialog.work.openOnHost'));
        open.type = 'button';
        open.onclick = () => openOnHost(omitted.item);
        note.append(open);
      }
      th.append(note);
    }
    const put = (node, key) => { const w = wrap(node, key); th.append(w); return w; };
    const parentMsg = (text, at, word) => {
      const m = userMsg(text, { at });
      m.querySelector('.who > span').textContent = word;
      return m;
    };
    const requestNode = (text, at) => parentMsg(text, at, t('dialog.work.request'));
    const followUp = (text, at) => parentMsg(text, at, t('dialog.work.instruction'));
    // 人が子の会話へ直接送った発言は「あなた」（ADR 0317）。親の AI の追加の指示と見分ける。印は送った時に記録する（履歴は sentByHuman）
    const youNode = (text, at) => parentMsg(text, at, t('chat.message.you'));
    // 人が Chrome を戻した後の「続けてください」（ADR 0355）。人の発言とも依頼元の指示とも分ける
    const handoffNode = (text, at) => parentMsg(text, at, t('dialog.work.handoffContinue'));
    const resumeNode = (text, at) => parentMsg(text, at, t('dialog.work.resumeContinue'));
    const pendingNode = (instruction) => {
      const m = followUp(instruction.text, instruction.at);
      m.dataset.instructionId = instruction.id;
      if (instruction.state === 'sending') {
        const status = el('div', 'outbox-status outbox-status-mark');
        status.append(runMark(t('chat.delivery.notYet')), t('chat.delivery.pending'));
        m.append(status);
      } else if (instruction.state === 'dropped') {
        m.append(el('div', 'outbox-status', t('dialog.work.instructionDropped')));
      } else if (instruction.state === 'delivered') {
        // 届いた分は何も付けない（発言そのものが配送の記録。待機の印は付けない）
      } else {
        // 待機中。字の代わりに、発言者の行の静止した時計の印（title・読み上げ名）
        m.classList.add('queued');
        const clock = el('span', 'who-queued');
        clock.setAttribute('role', 'img');
        clock.title = t('dialog.work.instructionQueued');
        clock.setAttribute('aria-label', t('dialog.work.instructionQueued'));
        clock.append(dependencies.clockIcon());
        m.querySelector('.who > span').after(clock);
        // 途中で渡せない子（antigravity など）・設定の変更と一緒に積んだ指示は、今の作業が終わるまで届かない。印だけでなく字で書き添える
        if (waitsForNextTurn(instruction, { live, steer: capsOf(backend)?.steer !== false })) m.append(el('div', 'outbox-status', t('dialog.work.instructionNextTurn')));
      }
      const w = wrap(m, `instruction:${instruction.id}`);
      if (instruction.state !== 'sending') w.classList.remove('node');
      return w;
    };
    let last = null, prevRole = null;
    if (prompt && messages[0]?.role !== 'user') { last = put(requestNode(prompt, messages[0]?.at), 'request'); prevRole = 'user'; }
    const refs = presents.map(p => p.reference);
    // 追加指示の行は、受け付けた位置（出来事・錨・受付時刻）に置く。配送中・待機・届かなかった分も同じ行で状態だけ変わる
    for (const it of buildItems(messages, presents)) {
      // worktree の印の行は、押して開く先（今の会話の右パネル）が読んでいる子の会話ではないので、読むだけの筋には出さない
      // （古い保存分の kind: 'git' は buildItems が既に省く。ADR 0354）
      if (it.kind === 'present' && (it.p.kind === 'git' || it.p.kind === 'worktree')) continue;
      if (it.kind === 'present') { last = put(historyPresent(savedEvent(it.p), true, sessionId), `p:${it.pi}`); continue; }
      if (it.m?.role === 'instruction') {
        last = pendingNode(it.m.instruction);
        th.append(last);
        prevRole = 'user';
        continue;
      }
      const { node, role } = historyRow(it.m, { cont: prevRole === 'assistant', refs, prev: last, readonly: true, backend, account: itemAccount(item), sessionId,
        // 古い分を省いた筋（base > 0）の最初の発言は会話の途中。依頼ではなく追加の指示として描く
        user: (m) => (it.mi === 0 && !base ? requestNode : m.sentByHuman ? youNode : m.sentByHandoff ? handoffNode : m.sentByResume ? resumeNode : followUp)(m.text, m.at) });
      prevRole = role;
      if (node) last = put(node, `m:${it.mi}`);
    }
    if (live) {
      const act = el('div', 'm activity');
      if (hostOffline) act.append(el('span', 'txt', t('dialog.work.hostOfflineThread')), el('span', 'el', hostOffline.time ? t('dialog.work.hostOfflineCatchUp', { time: hostOffline.time }) : t('dialog.work.hostOfflineCatchUpNoTime')));
      else if (item?.waiting) act.append(el('span', 'txt', t('activity.waitingApproval')));
      put(act, 'activity');
      const tip = el('span', 'activity-tip');
      const mark = hostOffline ? satMark(1, t('dialog.work.hostOfflineMark')) : runMark(t('activity.turnRunning'));
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', hostOffline ? t('dialog.work.hostOfflineMark') : t('activity.turnRunning'));
      tip.append(mark);
      act.prepend(tip);
    }
    if (th.childElementCount === 1) th.append(el('div', 'work-head', t('dialog.work.noMessages')));
    historyBodies.commit();
    return th;
  }

  return {
    historyPresent, readonlyThread,
  };
}
