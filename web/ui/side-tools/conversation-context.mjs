import { createContextStrip } from '../../context-strip.mjs';
import { html } from '../../client-format.mjs';

export function createConversationCompaction(dependencies) {
  const {
    state, capsOf, selectedBackend, retiredHere, paintMoreEntry, historyActions, select,
    sys, currentRow
  } = dependencies;

  function canCompactHere() { return Boolean(state.current && capsOf(selectedBackend()).compact && !retiredHere()); }
  const { closeMeterPop, paintContextStrip, syncStripVisible, phoneView, bindContextMenu } = createContextStrip({
    state, isNarrow: () => dependencies.narrowView.matches, canCompactHere, requestCompaction,
    cancelScheduledCompaction, openAutoCompactionSettings, paintMoreEntry, currentRow,
  });
  function cancelScheduledCompaction() { closeMeterPop(); historyActions.cancelCompaction(state.current).catch(showCompactionError); }
  function showCompactionError(error) { state.compactionPhase = { phase: 'failed', reason: String(error?.message ?? error) }; paintContextStrip(); }
  async function showRowCompactionError(session, error, setting = false) {
    // i18n-dynamic: compaction.settingFailed
    // i18n-dynamic: compaction.otherConversationFailed
    if (state.current !== session.id) {
      try { await select(session.id); } catch { /* Keep the error visible even if this conversation cannot be opened. */ }
    }
    if (state.current === session.id) {
      if (setting) sys(html.t('compaction.settingFailed', { error: String(error?.message ?? error) }));
      else showCompactionError(error);
    } else {
      sys(html.t('compaction.otherConversationFailed', { title: session.title || session.id, error: String(error?.message ?? error) }));
    }
  }
  function requestCompaction() {
    if (!canCompactHere()) return;
    closeMeterPop();
    historyActions.compact(state.current).catch(showCompactionError);
  }

  function openAutoCompactionSettings() { closeMeterPop(); dependencies.onboarding.open('autoCompaction'); }

  function bindCompactionMenu() {
    bindContextMenu();
  }

  return {
    paintContextStrip, syncStripVisible, phoneView, canCompactHere, cancelScheduledCompaction,
    showRowCompactionError, requestCompaction, openAutoCompactionSettings,
    bindCompactionMenu
  };
}
