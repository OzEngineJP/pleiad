import { createStore } from 'zustand/vanilla';

/** @typedef {{ id: number, sessionId: string | null, startedAt: number }} HistoryWait */
/** @typedef {{ current: string | null, loadingSession: string | null, historyWait: HistoryWait | null, frame: import('../frame/types').FrameState }} AppUI */

export function createUiStore() {
  return createStore(/** @returns {AppUI} */ () => ({
    current: null,
    loadingSession: null,
    historyWait: null,
    frame: {
      route: { area: 'chats', path: [] }, areas: [], settings: [], narrow: false, listOpen: true,
      plus: { available: false, connected: false, email: '', operator: false },
    },
  }));
}

/** @template T @param {T} initial */
export function createWorkspaceUiStore(initial) {
  return createStore(() => initial);
}
