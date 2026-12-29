import { desktopBridge, remoteBridge } from './shell-bridge.mjs';
import { conversationMenuTitle, createSideToolOperations, createThreadPresentation, mountConversation } from './generated/react.mjs';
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
import { withPresentSession } from './present-lazy.mjs';
import { hash53 } from './hash53.mjs';
import { messageSig } from './history-sync.mjs';
import { captureViewState, restoreViewState } from './view-state.mjs';
import { ownHostIdOrNull } from './host-ref.mjs';

// 読むだけの筋の行（.mw）ごとの署名と役割（readonlyThread の reuse・into）。行が捨てられれば消える
const rowMeta = new WeakMap();

/** 前の筋の、署名の分かる行。署名 → 筋の上からの並び */
function keptRows(thread) {
  const out = new Map();
  for (const node of thread.children) {
    const meta = rowMeta.get(node);
    if (!meta) continue;
    const list = out.get(meta.sig);
    if (list) list.push(node); else out.set(meta.sig, [node]);
  }
  return out;
}

/**
 * 筋（thread。先頭は背骨の svg）の行を rows の並びにする。rows に無い行は外し、外す前に開いていた所を控えて、新しく作った行へ戻す
 * （画面に置く前に戻すので開く動きは出ない）。残す行は動かさず、足りない所にだけ差し込む
 */
function patchRows(thread, rows) {
  const lead = 1;
  const stay = new Set(rows);
  const fresh = rows.filter(node => node.parentNode !== thread);
  const state = new Map();
  for (const old of [...thread.children].slice(lead)) {
    if (stay.has(old)) continue;
    for (const [key, value] of captureViewState(old)) state.set(key, value);
    old.remove();
  }
  for (const node of fresh) restoreViewState(node, state);
  rows.forEach((node, i) => {
    const at = thread.children[i + lead] ?? null;
    if (at !== node) thread.insertBefore(node, at);
  });
}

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
  const translations = {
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
  };
  const unmount = mountConversation(title, wait, header, subtitle, store, translations, actions);
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    presentation.dispose();
    unmount();
  });

  return {
    historyBodies: presentation,
    /** 700px 以下の ⋮ のメニューの頭（題と ✦。頭の行の題と同じ部品・同じ store） */
    menuTitle: () => conversationMenuTitle(store, translations, actions),
    startForkPending() {
      store.setState({ forkPending: performance.now() });
      return () => store.setState({ forkPending: null });
    },
    setRemoteOrigin(remote, mode) {
      // The remote delegation is the child opened in the main conversation.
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
    ownHostId: () => dependencies.ownHostId?.() ?? '',
  });

  return {
    approvals,
  };
}

export function createHistoryRequests(dependencies) {
  const {
    approvals, requestHost, hostForRequest = null,
  } = dependencies;
  const historyActions = createHistoryActions(requestHost);

  const requestHandoff = (...args) => {
    let targetHost = ownHostIdOrNull();
    try {
      if (hostForRequest) targetHost = hostForRequest(...args);
    } catch (error) {
      return Promise.reject(error); // 持ち主が決まらない id は、同期の例外にせず失敗として返す
    }
    const ready = approvals.isReady ? approvals.isReady(targetHost) : approvals.ready;
    return ready ? requestHost(...args) : Promise.reject(new Error(t('app.notConnected')));
  };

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
  const { historyBodies, updateHeaderEntry, setRemoteOrigin, startForkPending, menuTitle } = startConversationPresentation(uiStore, {
    thread, title: $('conversationTitle'), wait: $('historyWait'), workDialog: $('workDialog'),
    header: document.querySelector('body > main > header.top'), subtitle: $('titleSub'),
  }, { save: (...args) => dependencies.commitTitle(...args), suggest: (...args) => dependencies.suggestTitle(...args), more: (...args) => dependencies.openMainConversationMenu(...args),
    todo: () => dependencies.sessionTodo.toggle(), toc: anchor => dependencies.toc.toggle(anchor), browser: anchor => dependencies.browserEntry.toggle(anchor) });

  return {
    historyBodies, updateHeaderEntry, setRemoteOrigin, startForkPending, menuTitle,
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
      aiMsg: (opts) => dependencies.aiMsg({ backend: activeBackendId() ?? undefined, model: state.switched?.turnLive && state.switched.sessionId === state.current ? state.switched.model : undefined, ...opts }),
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

  for (const key of ["turnEl", "bundle", "pendingUuid", "endedWithText", "turnClosed", "streamEl"]) {
    Object.defineProperty(state, key, { get: () => liveTurn[key], set: (v) => { liveTurn[key] = v; }, enumerable: true });
  }

  const { activity, closeTurnEl } = liveTurn;

  // state の同名の項目は、部品の持つ状態へつなぐ（messages・base・presents・presentBase・earlierCalls）
  for (const key of ["messages", "base", "presents", "presentBase", "earlierCalls"]) {
    Object.defineProperty(state, key, { get: () => historyPane[key], set: (v) => { historyPane[key] = v; }, enumerable: true });
  }

  const { clearThread, historyRow, paintedFloor } = historyPane;

  return {
    provisionalByMessage, mainView, sessionLoads, activity, closeTurnEl, clearThread, historyRow,
    paintedFloor,
  };
}

export function createReadonlyHistory(dependencies) {
  const {
    activeBackendId, backFromWorktree, capsOf, historyBodies, historyRow, itemAccount, labelOf, openOnHost,
    startWorktree, state, userMsg, worktreeLineMode, wrap,
  } = dependencies;
  function historyPresent(event, deferred, sessionId, projection = historyBodies, hostId) {
    switch (event?.kind) {
      case 'git':
      case 'chromeHandover':
      case 'chromeProfile':
      case 'chromeDownload':
        return projection.timeline(event, deferred);
      case 'chromeClosed':
        return projection.timeline(event, deferred, {
          agent: labelOf(dependencies.conversationRows.find(sessionId, hostId)?.backend ?? activeBackendId()),
          hostId, screenshotUrl: closedChromeShot(event.path, sessionId),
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
        // 本文・原本を取りに行く会話の id が無い提示（チャンネルの投稿・読むだけの筋）には、描く会話の id を足す
        return projection.present((event?.lazy?.sessionId ? event : withPresentSession(event, sessionId)) ?? {}, deferred);
    }
  }

  /**
   * 読むだけの筋。reuse は行ごとの署名（rowMeta）を覚え、次に into（前にこの関数が返した筋）を渡したとき、
   * 署名の同じ行をそのまま残し、足した・変わった行だけを作って差し込む（長い子を読み直すたびに全部を作り直さない）。
   * 変わった行で開いていた所（ツールの詳細など）は、外す前に控えて新しい行へ戻す。into のときは into を返す
   */
  function readonlyThread(messages, { hostId, presents = [], backend, prompt = null, live = false, item, instructions = [], sessionId = null, hostOffline = null, omitted = null, base = 0, reuse = false, into = null, splits = null, missingContent = false } = {}) {
    // 指示の行はツール呼び出しのまとまりを作る前に差し込む（まとまりの途中の受付位置にも置けるように）
    // 行を残す筋の発言の鍵は、会話の通し番号（まとめた発言は最初の発言の番号）。上へ巻いて手前を足しても同じ発言の鍵が変わらない。
    // splits（通し番号）は、そこから新しいまとまりにする位置。手前を足す前の窓の先頭を渡すと、前からある行のまとまりと鍵が変わらない
    // （まとめ方は先頭から順に決まるので、手前を足すと境目がずれ、全部の行が作り直しになる）。指示の行を差し込むと位置がずれるので、そのときは使わない
    const starts = reuse || into ? [] : null;
    const cuts = splits?.length && !instructions.length ? new Set(splits.map((at) => at - base).filter((at) => at > 0)) : null;
    messages = mergeToolTurns(injectTaskInstructions(instructions, messages), starts, cuts);
    const keyOf = (mi) => starts ? `m:${base + starts[mi]}` : `m:${mi}`;
    const th = into ?? el('div', 'thread bg-thread');
    if (!into) {
      const spine = svgEl('svg', { class: 'spine spine-static', 'aria-hidden': 'true' });
      spine.append(svgEl('line', { x1: 20, y1: 0, x2: 20, y2: '100%' }));
      th.append(spine);
    }
    // into のときは並べる行を集め、最後に今の筋と突き合わせる（patchRows）。kept は前の筋で署名の分かる行（署名 → 行の並び）
    const rows = into ? [] : null;
    const add = (node) => { if (rows) rows.push(node); else th.append(node); return node; };
    const kept = into ? keptRows(into) : null;
    const refs = presents.map(p => p.reference);
    const ctx = reuse || into ? `${hostId}|${backend}|${JSON.stringify(itemAccount(item) ?? '')}|${sessionId}|${hash53(JSON.stringify(refs))}` : null;
    // 行の署名: 中身と描き方を変えるもの（続きの見出し・最初の発言か）と、直前の行の中身（prevSig。続いた中断を 1 行にする判定が直前の行を見る）
    let prevSig = '';
    const sigOf = (kind, body, after = prevSig) => ctx === null ? null : hash53(`${ctx}|${kind}|${body}|${after}`);
    // 前の筋の同じ署名の行を残す（作り直さない）
    const again = (sig, key) => {
      const node = sig === null ? undefined : kept?.get(sig)?.shift();
      if (!node) return null;
      if (node.dataset.key !== key) node.dataset.key = key;
      return add(node);
    };
    const remember = (node, sig, role = null) => { if (sig !== null) rowMeta.set(node, { sig, role }); return node; };
    // ホストの子の長い会話は末尾だけ運ぶ。省いた分は先頭に 1 行（子の会話を開くと全文へ）
    if (omitted) {
      const note = el('div', 'work-head omitted', t('dialog.work.hostOmitted', { count: omitted.count }));
      if (!remoteBridge(window) && omitted.item?.remoteSessionId) {
        const open = el('button', 'btn btn-quiet', desktopBridge(window) ? t('timeline.delegate.openChild') : t('dialog.work.openOnHost'));
        open.type = 'button';
        open.onclick = () => openOnHost(omitted.item);
        note.append(open);
      }
      add(note);
    }
    const put = (node, key) => add(wrap(node, key));
    const parentMsg = (text, at, word) => {
      const m = userMsg(text, { at });
      m.querySelector('.who > span').textContent = word;
      return m;
    };
    const requestNode = (text, at) => parentMsg(text, at, t('dialog.work.request'));
    const followUp = (text, at) => parentMsg(text, at, t('dialog.work.instruction'));
    // 人が子の会話へ直接送った発言は「あなた」。親の AI の追加の指示と見分ける。印は送った時に記録する（履歴は sentByHuman）
    const youNode = (text, at) => parentMsg(text, at, t('chat.message.you'));
    // 人が Chrome を戻した後の「続けてください」。人の発言とも依頼元の指示とも分ける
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
    if (prompt && messages[0]?.role !== 'user') {
      const body = ctx === null ? '' : `r${hash53(`${prompt}|${messages[0]?.at ?? ''}`)}`;
      const sig = sigOf('request', body);
      last = again(sig, 'request') ?? remember(put(requestNode(prompt, messages[0]?.at), 'request'), sig, 'user');
      prevRole = 'user';
      prevSig = body;
    }
    // 追加指示の行は、受け付けた位置（出来事・錨・受付時刻）に置く。配送中・待機・届かなかった分も同じ行で状態だけ変わる
    for (const it of buildItems(messages, presents)) {
      // worktree の印の行は、押して開く先（今の会話の右パネル）が読んでいる子の会話ではないので、読むだけの筋には出さない
      // （古い保存分の kind: 'git' は buildItems が既に省く）
      if (it.kind === 'present' && (it.p.kind === 'git' || it.p.kind === 'worktree')) continue;
      if (it.kind === 'present') {
        last = put(historyPresent(savedEvent(it.p), true, sessionId, historyBodies, hostId), `p:${it.pi}`);
        if (ctx !== null) prevSig = `p${messageSig(it.p)}`;
        continue;
      }
      if (it.m?.role === 'instruction') {
        last = add(pendingNode(it.m.instruction));
        prevRole = 'user';
        if (ctx !== null) prevSig = `i${messageSig(it.m.instruction)}`;
        continue;
      }
      // 古い分を省いた筋（base > 0）の最初の発言は会話の途中。依頼ではなく追加の指示として描く
      const cont = prevRole === 'assistant', first = it.mi === 0 && !base;
      const body = ctx === null ? '' : `m${messageSig(it.m)}|${cont}|${first}`;
      const sig = sigOf('m', body);
      const same = again(sig, keyOf(it.mi));
      if (same) { last = same; prevRole = rowMeta.get(same).role; prevSig = body; continue; }
      const { node, role } = historyRow(it.m, { hostId, cont, refs, prev: last, readonly: true, backend, account: itemAccount(item), sessionId,
        user: (m) => (first ? requestNode : m.sentByHuman ? youNode : m.sentByHandoff ? handoffNode : m.sentByResume ? resumeNode : followUp)(m.text, m.at) });
      prevRole = role;
      if (node) { last = remember(put(node, keyOf(it.mi)), sig, role); prevSig = body; }
    }
    // 走っている印の行は、状態（ホストが落ちている・承認待ち）が同じなら残す（回る印を読み直しのたびに描き直さない）
    const activity = live ? sigOf('activity', `${hostOffline ? JSON.stringify(hostOffline) : ''}|${Boolean(item?.waiting)}`, '') : null;
    if (live && !again(activity, 'activity')) {
      const act = el('div', 'm activity');
      if (hostOffline) act.append(el('span', 'txt', t('dialog.work.hostOfflineThread')), el('span', 'el', hostOffline.time ? t('dialog.work.hostOfflineCatchUp', { time: hostOffline.time }) : t('dialog.work.hostOfflineCatchUpNoTime')));
      else if (item?.waiting) act.append(el('span', 'txt', t('activity.waitingApproval')));
      remember(put(act, 'activity'), activity);
      const tip = el('span', 'activity-tip');
      const mark = hostOffline ? satMark(1, t('dialog.work.hostOfflineMark')) : runMark(t('activity.turnRunning'));
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', hostOffline ? t('dialog.work.hostOfflineMark') : t('activity.turnRunning'));
      tip.append(mark);
      act.prepend(tip);
    }
    const noMessages = rows ? !rows.length : th.childElementCount === 1;
    const noteText = missingContent ? t('dialog.work.subagentContentMissing') : noMessages ? t('dialog.work.noMessages') : '';
    if (noteText) add(el('div', missingContent ? 'work-head subagent-missing-content' : 'work-head', noteText));
    if (into) patchRows(into, rows);
    historyBodies.commit();
    return th;
  }

  return {
    historyPresent, readonlyThread,
  };
}
