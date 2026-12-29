import { createHistoryApprovalCards } from '../history-approval-cards.mjs';
import { hhmm } from '../client-format.mjs';
import { fetchToolInput } from '../tool-input-lazy.mjs';
import { t } from '../i18n.mjs';

export function createApprovalPresentation(dependencies) {
  const {
    $, activeBackendId, activity, append, approvals, capsOf, chromeAgentName, closeTurnEl, handoffActions,
    historyActions, historyBodies, historyBrowser, isRunningHere, modalChildPermission, openConversation,
    openWork, paintDetailWaitingCards, renderBackground, renderSessions, runtime, sessionLoads, slowClient, state,
    syncStopAndResume, syncWaitingStatus, syncWorkEntry, thread, transport, wrap,
  } = dependencies;
  const {
    applyWaitingCards, clearSettingCards, enableWaitingTrace, onComputerState, paintComputerWait,
    paintPendingPerms, permissionCard, pruneSettingCards, questionCard, renameHandoffCards,
    renderDetailApproval, rowApprovalCard, settleSettingCards, stopComputer, traceWaitingDraw,
  } = createHistoryApprovalCards({
    approvals, historyBodies, historyActions, handoffActions, historyBrowser, activity, closeTurnEl,
    thread, wrap, append, hhmm, fetchToolInput, chromeAgentName, reportPanelError: error => dependencies.reportPanelError(error),
    currentSession: () => state.current,
    findToolCard: id => state.toolCards.get(id),
    lastComputerCard: () => state.bundle?.kind === 'computer' ? state.bundle.cards.at(-1) : null,
    allowPersistentApproval: () => capsOf(activeBackendId()).alwaysAllow !== false,
    isRunningHere,
    openConversation,
    openTask: id => openWork('t:' + id),
    openBrowserScreen: (id, tabId, hostId) => dependencies.panels.openBrowserScreen(id, { follow: true, tabId, hostId }),
    takeOverOnDevice: (id, tabId, hostId) => dependencies.panels.takeOverOnDevice(id, { tabId, hostId }),
    connectionGeneration: () => transport.generation,
    recordWaiting: entry => { if (!runtime?.conversationOnly) slowClient.recordWaiting(entry); },
  });

  /**
   * 設定 › ブラウザーの「ブラウザーを待っている会話」の名前。一覧を閉じて一部だけ読んでいる間は行が無いことがあるので、
   * 足してもらい、届いたら名前を送り直す（web/session-list-sync.mjs の createListRowsEnsure。1 つの会話につき 1 回だけ頼む）
   */
  function sendBrowserWaiting() {
    const waiting = [...state.waitingCards.values()].filter(p => p.browserHandoff && !p.remote);
    dependencies.browserSettings.receiveWaiting(waiting
      .map(p => dependencies.conversationRows.find(p.sessionId)?.title || t('session.untitled')));
    const ids = waiting.map(p => p.sessionId);
    if (ids.length) void dependencies.ensureListRows?.(ids)?.then(added => { if (added) sendBrowserWaiting(); });
  }

  function paintWaitingCards(ev) {
    if (!sessionLoads.isPending(state.displayLoad)) pruneSettingCards();
    for (const card of state.waitingCards.values()) {
      if (dependencies.modalChild?.id === card.sessionId && state.current !== card.sessionId) modalChildPermission(card);
    }
    const detail = dependencies.bg.view;
    const detailThread = detail?.item && !detail.liveChild && $('workBody').querySelector(':scope > .bg-thread');
    if (detailThread) paintDetailWaitingCards(detailThread, detail.item, detail);
    if (state.current && !state.loadingSession && !sessionLoads.isPending(state.displayLoad)) paintPendingPerms(state.current);
    dependencies.channelsUi.onEvent(ev);
    dependencies.browserEntry?.paint();
    sendBrowserWaiting();
    paintComputerWait();
    if (syncWaitingStatus()) renderSessions();
    syncStopAndResume();
    dependencies.controls.fit();
    syncWorkEntry();
    if ($('workDialog').open) renderBackground({ skipDetailRead: true });
    dependencies.paintDelegateCards();
  }

  return {
    applyWaitingCards, clearSettingCards, enableWaitingTrace, onComputerState, paintComputerWait,
    paintPendingPerms, permissionCard, questionCard, renameHandoffCards, renderDetailApproval,
    rowApprovalCard, settleSettingCards, stopComputer, traceWaitingDraw, paintWaitingCards,
  };
}
