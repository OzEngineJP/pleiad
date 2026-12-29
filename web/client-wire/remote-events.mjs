// 手元以外のホスト（組織のクラウド・ほかの PC）から届く出来事の種類ごとの扱い。
// ホストが画面へ送る種類（core/protocol.mjs の EVENTS と backends の BACKEND_EVENTS）は、ここに 1 つずつ載せる。
// 載せていない種類があると tests/unit/remote-event-policy.mjs が落ちる（捨てるのが既定のままだと、別のホストでだけ画面に出ない出来事が
// 気づかれずに生まれる。チャンネルの bot の返事が開き直すまで出なかった不具合の原因）。
// 使うのは web/client-wire/hosts.mjs の onRemoteHostMessage だけ（判定を別の場所で繰り返さない）。
//
//   channel … 会話の id を持たないが、そのホストのチャンネル・DM・スレッド・ルーティン・受信箱の画面を動かす。hostId を添えて渡す
//             （受ける側 web/channels/index.mjs は、見ているホストと違うものを開いている面へ渡さない）
//   special … onRemoteHostMessage が種類ごとに処理する（承認の札・稼働の一覧・委譲の設定）。手元の状態を上書きしない
//   session … 会話の出来事。sessionId があれば、出所のホストを添えて手元へ渡す。無ければ捨てる（そのホスト全体の値で手元を上書きしない）
//   host    … そのホスト全体の設定・状態・一覧。相手の値が手元の設定・承認の画面・通知を上書きするので、常に捨てる
const POLICY_GROUPS = {
  channel: [
    'todoListChanged', 'worktreesChanged',   // 送信元の欄だけが読み直す
    'channelsChanged', 'channelPost', 'channelReaction', 'channelThread', 'channelRead', 'botsChanged', 'routinesChanged',
    'botNextActionsChanged',   // 入力欄の bot の候補。bot の返事のあとに変わる
    'notificationsChanged',   // 受信箱・あなた待ちの件数が変わった印。受ける側（web/notifications.mjs inboxChanged）は届いた数ではなく、手元とつながっているホストを読み直して数える
    'loginExpired',   // 接続先のログインが切れて返事が止まった（OS の通知。web/notifications.mjs loginExpired）
  ],
  special: ['waitingCards', 'running', 'agentTaskChanged', 'todoWaits', 'schedules', 'read', 'remoteStatus'],
  session: [
    // ターンの流れ（core/backends/contract.mjs の BACKEND_EVENTS）
    'session', 'text.delta', 'text.end', 'thinking.start', 'thinking.delta', 'tool.start', 'tool.result', 'activity', 'turnResult', 'usage',
    'contextWindow', 'contextBase', 'compaction', 'background', 'phase', 'userMessage.delivered', 'userMessage.dropped', 'promptSuggestion',
    'hookRun', 'modelSwitch', 'interruptionNote', 'present', 'auth',
    // 会話のメタ情報・状態
    'taskNotice', 'taskInstruction', 'outbox', 'userMessage', 'compactionSchedule', 'conversationAutoCompaction', 'contextRefreshed', 'contextUsage',
    'contextRebuild', 'backend', 'nextSettings', 'channelEvent', 'todosChanged', 'status', 'group', 'title', 'fork', 'rewind', 'settingApproval',
    'permission', 'questionsClosed', 'computer.state', 'mode', 'model', 'cwd', 'turnEnd', 'completionReady', 'chromeProfile',
    'shell.start', 'shell.output', 'shell.done', 'shell.skip', 'shell.handed',
    // Chrome・ページ（会話ごと）
    'chromeControl', 'chromeTap', 'chromeWindow', 'tab:info', 'tab:holder', 'tab:page-request', 'tab:viewport', 'tab:downloads', 'page:changed', 'page:moved',
  ],
  host: [
    'sessionsChanged',   // 一覧は手元のものを上書きしない（会話の id があっても捨てる）
    'agentAccountsChanged', 'claudeAccountsChanged', 'claudeSdk', 'claudeLogin', 'compatEndpointsChanged', 'apiKeysChanged', 'secretsChanged',
    'delegationRoutingChanged', 'usageChanged', 'autoCompactionSettings', 'cliSelection', 'prefs', 'settingsChanged', 'mcpAuth',
    'notifyStatus', 'plusStatus', 'plusSyncStatus', 'remotePairing', 'workspaceHostsChanged', 'statusProgress', 'chromeBrowser',
    'botEnablementChanged',
    'rowsChanged',   // 一覧の行の合図は、読み元が口のフレームを直接読む（web/rows/sources.mjs）
    'placeChanged',   // ほかの PC の保存先は、読み元が口のフレームを直接読む（web/ui/data-location/peers.ts）
    'call',   // 通話の合図は通話の部品が口のフレームを直接読む（web/call/engine.mjs）
    'memoryChanged', 'brainChanged', 'statusIcon',
  ],
};

/** 種類 → 扱い。同じ種類を 2 つの扱いに載せると読み込みで落ちる（後ろが黙って勝たない） */
export const REMOTE_EVENT_POLICY = Object.freeze(Object.fromEntries(Object.entries(POLICY_GROUPS).flatMap(([policy, types]) => types.map(type => [type, policy]))));
if (Object.keys(REMOTE_EVENT_POLICY).length !== Object.values(POLICY_GROUPS).reduce((n, types) => n + types.length, 0)) {
  throw new Error('web/client-wire/remote-events.mjs: an event type is listed under two policies');
}

/** 種類の扱い。載っていない種類は会話の出来事として扱う（sessionId があれば渡す。今までの動き） */
export function remoteEventPolicy(type) {
  return REMOTE_EVENT_POLICY[type] ?? 'session';
}
