import { createStore } from 'zustand/vanilla';

/** @typedef {{ id: number, sessionId: string | null, startedAt: number }} HistoryWait */
/** @typedef {{ id: string | null, title: string, busy: boolean, suggest: boolean, unsent: boolean }} ConversationHeader */
/** @typedef {{ current: string | null, loadingSession: string | null, historyWait: HistoryWait | null, header: ConversationHeader }} ConversationUI */

export function createUiStore() {
  return createStore(/** @returns {ConversationUI} */ () => ({
    current: null,
    loadingSession: null,
    historyWait: null,
    header: { id: null, title: '', busy: false, suggest: true, unsent: false },
  }));
}
