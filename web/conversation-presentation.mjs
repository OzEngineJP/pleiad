import { createThreadPresentation, mountConversation } from './generated/react.mjs';
import { createConversationView } from './conversation-view.mjs';
import { t, onLanguageChange } from './i18n.mjs';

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
    tocLabel: () => t('nav.toc.entry'),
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
