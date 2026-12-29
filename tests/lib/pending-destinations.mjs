// 直に宛先を書いていない既存の呼び手。web/ からのパスと操作名を呼び出しの数だけ置く。
// 引数を渡すようにしたら、その分を消す。別の担当の修正が先に入っても通るよう、上限だけを検査する。
// 宛先を外で決める設定画面なども含む。markRead はルーターを使わない場合だけで、本番の拒否は緩めない。
export const direct = {
  'api-key-ui.mjs': 'apiKeys.list',
  'bot-enablement.mjs': 'bots.enabled settings.get settings.set',
  'channels/thread-menu.mjs': 'channels.setThreadTitle',
  'client-wire/hosts.mjs': 'watchSession',
  'history-actions.mjs': 'authCancel chromeConnect chromeRaiseDialog',
  'hooks-unify-ui.mjs': 'plyHookPreview removePlyHook readPlyHook scanHooks plyHookPreview savePlyHook',
  'notifications.mjs': 'channels.get',
  'plus-settings-source.mjs': 'setPref',
  'session-store.mjs': 'claudeAccounts accounts.list compatEndpoints',
  'session-todo-tabs.mjs': 'todoBoards.create todoLists.create todoLists.catalog todoBoards.catalog todoBoards.targets todoBoards.catalog',
  'settings-operations.mjs': 'setPref authCancel',
  'sharing-settings-source.mjs': 'secrets.list',
  'transport.mjs': 'hostCapabilities',
  'ui/data/browser-settings.mjs': 'chromeStatus browser.listProfiles settings.set settings.reset',
  'ui/data/channel-actions.mjs': 'compatEndpointRecheck channels.threads',
  'ui/data/client-settings.mjs': 'efforts',
  'ui/data/connections/claude-accounts-store.mjs': 'claudeAccounts',
  'ui/data/connections/compat-endpoints-store.mjs': 'compatEndpointRecheck',
  'ui/data/conversation-support.mjs': 'delegation.status markRead',
  'ui/data/conversation-writes.mjs': 'backends sessions.schedules sessions.sendScheduledNow sessions.cancelSchedule',
  'ui/data/delegation-page-settings.mjs': 'apiKeys.check',
  'ui/data/device-settings.mjs': 'apiKeys.check voice.status settings.set',
  'ui/data/memory-page-settings.mjs': 'setPref memory.learnStatus memory.learnNow memory.lastChanges memory.sortUndo bots.list memory.list',
  'ui/data/side-tools.mjs': 'vizOnce',
  'ui/data/sidebar-actions.mjs': 'prefs backends running sessions.search',
  'ui/frame/settings-scope.tsx': 'settings.get',
  'ui/frame/settings/SecretsSettings.tsx': 'secrets.list apiKeys.list compatEndpoints.recheck apiKeys.check apiKeys.check secrets.import secrets.delete secrets.delete apiKeys.check',
  'ui/frame/settings/plugins/DocList.tsx': 'repairDocAgents revertDocRows',
  'ui/frame/settings/plugins/HooksSettings.tsx': 'plyHooks scanHooks repairPlyHooks setHookPlace revertHookRow saveHooks',
  'ui/frame/settings/plugins/InstructionsSettings.tsx': 'plyInstructions setPlyInstructions',
  'ui/frame/settings/plugins/McpSettings.tsx': 'listPlyMcp contextSettings setContextSettings mcpAuthStart mcpAuthLogout deletePlyMcp renamePlyMcp readPlyMcp savePlyMcp',
  'ui/frame/settings/plugins/PinnedSources.tsx': 'contextSettings setContextSettings',
  'ui/frame/settings/plugins/PlaceStatus.tsx': 'contextScopes removeContextPlace',
  'ui/frame/settings/plugins/ServicesSettings.tsx': 'listPlyMcp setPlyMcpSettings',
  'usage-source.mjs': 'delegation.usageRefresh',
  'voice/index.mjs': 'voice.status',
};

// 引数を組み立てる関数などを通り、送信時に宛先が空になる呼び手。2 台の画面試験では操作名で除外する。
const indirect = {
  'session-store.mjs': 'providerUsage modes models agentTasks',
  'settings-operations.mjs': 'authStatus',
  'ui/data/sidebar-actions.mjs': 'listSessions listStatuses',
  'ui/data/side-tools.mjs': 'pageEnv chromeStatus watchSession browser.listProfiles browser.useProfile browser.cancelDownload',
  'ui/data/workspace-live-host.mjs': 'presence',
  'ui/data/conversation-support.mjs': 'sessions.subagentPage',
  'ui/data/notification-inbox.mjs': 'notifications.count notifications.list notifications.markRead notifications.dismiss',
  'client-wire/hosts.mjs': 'notifications.waits sessions.schedules',
  'channels/sidebar.mjs': 'channels.search',
  'channels/routine-store.mjs': 'routines.list',
};

export const pendingNames = [...new Set([...Object.values(direct), ...Object.values(indirect)].flatMap(s => s.split(' ')))];
