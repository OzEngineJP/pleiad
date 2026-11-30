import { createStore } from 'zustand/vanilla';

/** @typedef {{ id: number, sessionId: string | null, startedAt: number }} HistoryWait */
/** @typedef {{ current: string | null, loadingSession: string | null, historyWait: HistoryWait | null }} ConversationUI */

export function createUiStore() {
  return createStore(/** @returns {ConversationUI} */ () => ({
    current: null,
    loadingSession: null,
    historyWait: null,
  }));
}

/** @template T @param {T} initial */
export function createWorkspaceUiStore(initial) {
  return createStore(() => initial);
}
