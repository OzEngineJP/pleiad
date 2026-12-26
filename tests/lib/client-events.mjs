// client.mjs と起動時の購読を実行する。無関係な画面の組み立てと接続先だけを置き換える。
import { registerHooks } from 'node:module';

const noop = () => {};
export const app = {};
export {
  noop as wireComposer, noop as wireRuntime, noop as subscribeRuntimeHost, noop as wireHosts,
  noop as handleOtherHostSessionEvent,
  noop as wireFrame, noop as openPlusFrame, noop as socketUrl, noop as wireConversation,
  noop as wireHistory, noop as wireSession, noop as wireWork, noop as wirePanels, noop as wireLists,
  noop as wireSettings, noop as setupHostBar, noop as setupLongPress, noop as createMobileNotifyBand,
  noop as watchShellBack, noop as restoreConversationAtStartup, noop as notify, noop as browserEmbedded,
  noop as createHostSocket, noop as createPlusHostLink, noop as t,
  noop as savedEvent, noop as escText, noop as html,
};
export const startForPerson = start => start({ changed: () => false });
export const wireWorkspaceConnection = () => ({ query: '', disconnected: noop, receive: () => false, resume: () => true });
export const createClientTransport = () => ({ transport: { attach: noop } });
export const createUserActivityReporter = () => ({ start: noop });
export const mountConversationPresence = () => ({});

export async function clientEvents({ state = {}, sessionLoads, sessionRouting, completion, cards, remote, connStatus,
  mainView, applyHistoryEvent, isMine = () => false } = {}) {
  Object.assign(app, {
    state, sessionLoads, sessionRouting: sessionRouting ?? { turnEnd: noop }, mainView, isMine, applyHistoryEvent,
    cards: cards ?? { receiveTaskSettings: noop }, connStatus: connStatus ?? { setRemoteState: noop },
    conversationPanels: { browserEvent: noop, worktreeEvent: noop, chromeConnectionEvent: noop },
    sessionSidebar: { onChannelEvent: noop }, notificationEvents: { inboxChanged: noop, completion: completion ?? noop, permission: noop },
    followDetail: noop, receiveHistorySettings: noop, receiveHistoryLineage: noop, displayed: { onEvent: noop },
    clientSettings: { startDesktopSources: () => ({}), registerSettings: noop, preferencesEvent: noop,
      settingsChangeEvent: noop, accountSettingsEvent: noop, usageEvent: noop },
    detail: { receiveChildContext: noop }, clientSessionList: { receiveNewSession: noop, receiveOtherSessionEvent: noop },
    repository: { invalidateGit: noop }, refreshGit: async () => {}, panels: { isGitOpen: noop, gitChanged: noop, isContextOpen: noop },
    refresh: noop, paintSideFoot: noop, $: () => ({}), clearThread: noop, initTheme: noop, sidebarDrawer: { start: noop },
    uiStore: { setState: noop }, frame: { startLocal: noop }, promptPlaceholder: noop, watchTitleBar: noop,
    watchShellTheme: noop, wireDropZone: noop, fitPrompt: noop, composerWait: { busy: noop, watchConnect: noop },
    inMobileShell: noop, side: { skeleton: noop },
  });
  const client = new URL('../../web/client.mjs', import.meta.url).href + '?' + crypto.randomUUID();
  const startup = new URL('./client-wire/startup.mjs', client).href + '?' + crypto.randomUUID();
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL !== client && context.parentURL !== startup) return next(specifier, context);
      if (specifier.endsWith('/connection-status.mjs') || specifier.endsWith('/shell-bridge.mjs')) return next(specifier, context);
      return { url: specifier === './client-wire/startup.mjs' ? startup : import.meta.url, shortCircuit: true };
    },
  });
  const saved = new Map();
  try {
    for (const [key, value] of Object.entries({ window: { plyRemote: remote }, location: {}, addEventListener: noop })) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    await import(client);
    return app.onEvent;
  } finally {
    hooks.deregister();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}
