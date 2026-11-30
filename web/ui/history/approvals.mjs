import { createHistoryApprovalCards } from '../../history-approval-cards.mjs';
import { hhmm } from '../../client-format.mjs';
import { fetchToolInput } from '../../tool-input-lazy.mjs';
import { browserEmbedded } from '../../remote/browser-view.mjs';
import { t } from '../../i18n.mjs';

export function createApprovalPresentation(dependencies) {
  const {
    $, activeBackendId, activity, append, approvals, capsOf, chromeAgentName, closeTurnEl, handoffActions,
    historyActions, historyBodies, historyBrowser, isRunningHere, modalChildPermission, openConversation,
    openWork, paintDetailWaitingCards, renderBackground, renderSessions, sessionLoads, slowClient, state,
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
    openBrowserScreen: id => dependencies.panels.openBrowserScreen(id, { follow: true }),
    takeOverOnDevice: id => dependencies.panels.takeOverOnDevice(id),
    connectionGeneration: () => transport.generation,
    recordWaiting: browserEmbedded ? () => {} : entry => slowClient.recordWaiting(entry),
  });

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
    dependencies.browserSettings.receiveWaiting([...state.waitingCards.values()].filter(p => p.browserHandoff && !p.remote)
      .map(p => state.sessions.find(s => s.id === p.sessionId)?.title || t('session.untitled')));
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
