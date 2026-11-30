import { createStore } from 'zustand/vanilla';
export { createSaveOperation } from './save-operation.mjs';
export { createSessionSettings, nextSettingsFields } from './session-settings.mjs';

/** @typedef {{ id: number, sessionId: string | null, startedAt: number }} HistoryWait */
/** @typedef {{ id: string | null, title: string, titleStatus: 'saving' | 'unknown' | null, busy: boolean, suggest: boolean, unsent: boolean }} ConversationHeader */
/** @typedef {{ hidden: boolean, label: string, title: string, expanded: boolean, count: number, mark: string, shortcut: string }} BrowserEntry */
/** @typedef {{ hidden: boolean, expanded: boolean, label: string, unread: boolean }} TodoEntry */
/** @typedef {{ current: string | null, loadingSession: string | null, historyWait: HistoryWait | null, header: ConversationHeader, origin: string, more: { hidden: boolean, changed: boolean }, toc: { hidden: boolean, expanded: boolean }, todo: TodoEntry, browser: BrowserEntry, forkPending: number | null }} ConversationUI */
/** @typedef {ConversationUI & { frame: import('../frame/types').FrameState }} AppUI */

export function createUiStore() {
  return createStore(/** @returns {AppUI} */ () => ({
    current: null,
    loadingSession: null,
    historyWait: null,
    header: { id: null, title: '', titleStatus: null, busy: false, suggest: true, unsent: false },
    origin: '',
    forkPending: null,
    more: { hidden: true, changed: false },
    toc: { hidden: true, expanded: false },
    todo: { hidden: true, expanded: false, label: '', unread: false },
    browser: { hidden: true, label: '', title: '', expanded: false, count: 0, mark: '', shortcut: '' },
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
