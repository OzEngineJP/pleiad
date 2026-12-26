import { createStore } from 'zustand/vanilla';
export { createSaveOperation } from './save-operation.mjs';
export { createSessionSettings, nextSettingsFields } from './session-settings.mjs';

/** @typedef {{ id: number, sessionId: string | null, startedAt: number }} HistoryWait */
/** @typedef {{ id: string | null, title: string, titleStatus: 'saving' | 'unknown' | null, busy: boolean, suggest: boolean, unsent: boolean, locked?: boolean }} ConversationHeader */
/** @typedef {{ hidden: boolean, label: string, title: string, expanded: boolean, count: number, mark: string, shortcut: string }} BrowserEntry */
/** @typedef {{ hidden: boolean, expanded: boolean, label: string, unread: boolean, mark: boolean }} TodoEntry mark: 人の返事を待っている項目があり、会話が走っていない（◆） */
/** @typedef {{ visible: boolean, text: string, failed: boolean, canResume: boolean, busy: boolean }} ResumeStrip */
/** @typedef {{ sidebarSearch: import('../conversation-support/SearchResults').SearchResultsView, todoItems: ReturnType<ReturnType<typeof import('../../../core/todos.mjs').createTodos>['list']>['items'] }} ConversationSupport */
/** @typedef {{ current: string | null, loadingSession: string | null, historyWait: HistoryWait | null, header: ConversationHeader, origin: string, sessions: Array<object>, more: { hidden: boolean, changed: boolean }, toc: { hidden: boolean, expanded: boolean }, todo: TodoEntry, browser: BrowserEntry, forkPending: number | null, notificationInbox: import('./notification-inbox.mjs').InboxState, openWaits: import('./open-waits.mjs').OpenWaitsState, resumeStrip: ResumeStrip, connectionNotice: import('../conversation-support/ConnectionNotice').ConnectionView, connectionAnnouncement: string }} ConversationUI */

export function createUiStore() {
  return createStore(/** @returns {ConversationUI & ConversationSupport & { frame: import('../frame/types').FrameState }} */ () => ({
    sessions: [],
    current: null,
    loadingSession: null,
    historyWait: null,
    header: { id: null, title: '', titleStatus: null, busy: false, suggest: true, unsent: false },
    origin: '',
    forkPending: null,
    notificationInbox: {
      unread: 0, waiting: 0, items: [], hasMore: false, filter: 'all', unreadOnly: false, query: '',
      loaded: false, loading: false, loadingMore: false, failed: false, active: false,
    },
    openWaits: { items: [], waiting: 0, loaded: false },
    resumeStrip: { visible: false, text: '', failed: false, canResume: false, busy: false },
    connectionNotice: { kind: 'hidden' },
    connectionAnnouncement: '',
    more: { hidden: true, changed: false },
    toc: { hidden: true, expanded: false },
    todo: { hidden: true, expanded: false, label: '', unread: false, mark: false },
    todoItems: [],
    sidebarSearch: { rows: [], footer: '' },
    browser: { hidden: true, label: '', title: '', expanded: false, count: 0, mark: '', shortcut: '' },
    frame: {
      route: { area: 'chats', path: [] }, areas: [], settings: [], narrow: false, listOpen: true,
      plus: { available: false, connected: false, email: '', operator: false }, pagesReady: false,
    },
  }));
}

/** @template T @param {T} initial */
export function createWorkspaceUiStore(initial) {
  return createStore(() => initial);
}
