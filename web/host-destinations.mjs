// 画面が送る命令と op の、宛先（ホスト）の要否の表。web/host-router.mjs が引く。
// core/protocol.mjs の命令と、画面から呼べる op（core/ops の surfaces.ui）は、どれか 1 つの組に必ず載せる
// （載っていない・もう無い名前があると tests/unit/host-destinations.mjs が落ちる）。
//
// - host:   ホストで答えが変わる。宛先（hostId か sessionId）を付けて呼ぶ。自分のホストのものも hostId を付ける
// - screen: 画面を配ったホスト自身のもの（登録・中継・端末・この PC の設定）。宛先が無ければそこへ送る
// - id:     持ち主のホストを id から引く（承認・秘密の回答・シェルの止め・送りかけの添付の続き）
//
// 新しい名前は、ほかのホストの会話・チャンネル・画面から呼ぶことがあるなら host に入れる。迷えば host。

const names = (list) => list.trim().split(/\s+/);

const COMMANDS = {
  // invoke は中の op の欄で決める
  host: names(`
    agentTasks agentTaskInstructions cancelAgentTask retryAgentTask providerUsage claudeAccounts compatEndpoints compatEndpointRecheck
    contextSettings slashSkills sessionContext plyInstructions setPlyInstructions refreshContext contextDiff
    gitStatus gitPanel gitDiff gitHistory gitCommit gitWorktrees gitPrs gitWorktree
    worktreeCheck worktreeSplit worktreeDiscard worktreeKeep worktreeArchive worktreeRestore
    setSessionMcp agentMcp nativeInstructions contextFindings listMcpConfig readMcpServer saveMcpServer
    listPlyMcp readPlyMcp savePlyMcp deletePlyMcp mcpAuthStart mcpAuthStatus mcpAuthLogout mcpReconnect renamePlyMcp importPlyMcp setPlyMcpSettings
    mcpMatrix setMcpAgent setMcpRow docMatrix setDocAgent setDocRow revertDocRows contextScopes removeContextPlace repairDocAgents setContextSettings
    scanContext scanHooks readHook hookTargets saveHooks copyHooks sessionHooks plyHooks readPlyHook savePlyHook removePlyHook togglePlyHook
    plyHookPreview hooksUnifyPreview setHooksOwner repairPlyHooks hooksMatrix setHookAgent setHookRow setHookGroup setHookPlace revertHookRow
    removeHookPlace resetHooksAgents runTurn sendMessage messageAction listMessages compactConversation cancelCompaction setAutoCompaction
    setConversationAutoCompaction runShell skipShell switchBackend abort resume listSessions loadSession watchSession newSession saveDraft
    deleteUnsentSession deleteSession setTurnSettings applyTurnSettingsNow setStatus markRead setGrouped setTitle fork listStatuses setMode
    efforts modes setModel models listDirs hostCapabilities resolvePath revealPath openPath openDefault backends authStatus authLogin authLogout
    authSubmit authCancel running loadSubagent findSubagent loadBackground stopBackground renameStatus prefs setPref attachFile attachStart
    attachImport uploadCheck uploadStart suggestTitle sessionChanges setStatusIcon createStatus lineage
    browserScreencast browserScreencastStop browserScreencastAck browserScreencastInput computerStop chromeStatus chromeConnect chromeDisconnect
    chromeRaiseDialog chromeConsent chromeEnable chromeTakeOver chromeResume chromeStop chromeCloseWindow chromeNavigate chromeAddress chromePinWindow
    vizOnce pageResult pageEnv pageOpen pageResolve pageWatch presence
  `),
  screen: names(`
    invoke delegationRouting setDelegationRouting setApiKey deleteApiKey setApiKeyUse resolveApiKeyGuide
    cliSelectionStatus cliSelectionProbe cliSelectionSelect cliSelectionSwitchNow cliUpdate claudeSdkInstall
    saveClaudeAccount deleteClaudeAccount claudeLoginStart claudeLoginCode claudeLoginCancel
    compatEndpointCheck compatEndpointSave compatEndpointDelete compatEndpointDefault
    plusStatus plusBillingRefresh plusSettingsLink plusLogin plusLoginCancel plusLogout plusAvatarSet plusAvatarGoogle plusAvatarDelete plusProfileSet
    remotePcWorkspaces workspaceHosts sharedHostPolicy sharedHostPolicySet notifyStatus setNotifyPc setNotifyDevice notifyRegister
    remoteStatus setRemoteSettings remotePairingStart remotePairingCancel remotePairingApprove remotePairingDeny remoteRevoke remoteRevokedHide
    remotePlusRequestsResume plusCloudStoppedRead plusHostRebind setRemoteResident onboardingStatus onboardingSeen completeSetup
  `),
  id: names(`resolvePermission stopShell attachChunk attachFinish attachCancel attachImportCancel uploadChunk uploadFinish uploadCancel`),
};

const OPS = {
  host: names(`
    accounts.list agents.authStatus agents.efforts agents.list agents.models agents.modes agents.updateCli apiKeys.check apiKeys.list
    app.running app.status attachments.cancelImport attachments.importImage
    bots.create bots.delete bots.enabled bots.get bots.list bots.routing bots.setAccount bots.setHost bots.setMode bots.setRouting bots.update
    brain.beat brain.clear brain.loopAdd brain.loopResolve brain.pause brain.view brain.wakeAdd brain.wakeCancel brain.wakeList
    browser.cancelDownload browser.chromeCloseWindow browser.chromeConnect browser.chromeConsent browser.chromeDisconnect browser.chromeEnable
    browser.chromeNavigate browser.chromePinWindow browser.chromeRaiseDialog browser.chromeResume browser.chromeStatus browser.chromeStop
    browser.chromeTakeOver browser.chromeWindows browser.listDownloads browser.listProfiles browser.useProfile
    call.bot.add call.bot.list call.bot.remove call.cancel call.candidates call.decline call.ended call.invite call.join call.leave call.pagesPolicy
    call.pending call.rooms call.setPagesPolicy call.signal call.snapshot call.state call.transcript callPages.info callPages.save
    channels.archive channels.branchThread channels.create channels.delete channels.deleteChannel channels.deliveries channels.direct channels.edit
    channels.get channels.list channels.markRead channels.nextActions channels.organizeThreads channels.pending channels.people channels.post
    channels.react channels.read channels.resend channels.retry channels.schedulePost channels.search channels.setThreadPlace channels.setThreadStatus
    channels.setThreadTitle channels.stopThread channels.threads channels.update channels.wake channels.wakePreview channels.withdrawPending
    compatEndpoints.delete compatEndpoints.recheck computer.stop
    context.agentMcp context.deletePleiadSkill context.diff context.docMatrix context.findings context.mcpMatrix context.nativeInstructions
    context.pleiadSkills context.plyInstructions context.refresh context.removePlace context.repairDocAgents context.revertDocRows
    context.savePleiadSkill context.scan context.scopes context.session context.setDocAgent context.setDocRow context.setMcpAgent context.setMcpRow
    context.setPleiadSkill context.setPlyInstructions context.setSessionMcp context.setSettings context.settings context.skills
    delegation.hostView delegation.instructions delegation.retry delegation.routing delegation.stats delegation.status delegation.taskCancel delegation.tasks
    delegation.usage delegation.usageRefresh drafts.load drafts.save endpoints.list files.listDirs
    git.changes git.commit git.diff git.history git.prs git.status git.worktree git.worktrees
    hooks.copy hooks.list hooks.matrix hooks.read hooks.readPly hooks.remove hooks.removePlace hooks.repair hooks.resetAgents hooks.revertRow
    hooks.save hooks.saveNative hooks.scan hooks.session hooks.setAgent hooks.setGroup hooks.setOwner hooks.setPlace hooks.setRow hooks.toggle
    hooks.unifyPreview
    mcp.authStatus mcp.delete mcp.import mcp.list mcp.nativeList mcp.nativeRead mcp.nativeSave mcp.read mcp.reconnect mcp.rename mcp.save mcp.setSettings
    memory.coreFit memory.edit memory.forget memory.lastChanges memory.learnNow memory.learnStatus memory.list memory.search memory.sortStatus
    memory.sortUndo memory.unforget memory.write
    notifications.count notifications.dismiss notifications.list notifications.markRead notifications.waits
    routines.create routines.delete routines.get routines.list routines.pause routines.resume routines.rotateSecret routines.run routines.update
    rows.changes rows.list rows.read rows.watch
    secrets.create secrets.delete secrets.import secrets.list secrets.save secrets.setUses secrets.setVariable
    sessions.abort sessions.applyTurnSettings sessions.background sessions.cancelCompaction sessions.cancelSchedule sessions.carry sessions.changes
    sessions.childHosts sessions.compact sessions.delete sessions.deleteUnsent sessions.fork sessions.get sessions.lineage sessions.list
    sessions.listMessages sessions.markRead sessions.messageAction sessions.messageBody sessions.new sessions.read sessions.readSubagent
    sessions.resume sessions.roots sessions.scheduleSend sessions.schedules sessions.search sessions.sendScheduledNow sessions.sentMessages
    sessions.setAutoCompaction sessions.setChildHosts sessions.setGrouped sessions.setModel sessions.setStatus sessions.setTitle
    sessions.setTurnSettings sessions.stopBackground sessions.subagentPage sessions.subagents sessions.suggestTitle sessions.switchBackend
    settings.get settings.list settings.reset settings.schema settings.set shell.run shell.skip shell.stop
    statuses.create statuses.list statuses.rename statuses.setIcon
    todoBoards.catalog todoBoards.create todoBoards.read todoBoards.targets
    todoLists.add todoLists.catalog todoLists.checkLinks todoLists.create todoLists.list todoLists.remove todoLists.update
    todos.add todos.checkLinks todos.list todos.remove todos.update voice.status
    workspace.createTask workspace.edit workspace.get workspace.listWorkspaces workspace.queryDatabase workspace.readPage workspace.search
    workspace.writePage worktrees.archive worktrees.check worktrees.discard worktrees.keep worktrees.restore worktrees.split
  `),
  screen: names(`
    accounts.cancel accounts.create accounts.login accounts.refreshConnectors accounts.remove accounts.rename accounts.setConnectors
    app.cliSetup app.reportSlow app.userActive notify.setDevice notify.setPc notify.status
    place.cancelMove place.closeMove place.decline place.deletePrevious place.removeLeft place.retry place.start place.startHere place.status
    plus.cloudStoppedRead plus.hostReregister plus.status plus.syncAcceptRestart plus.syncApprove plus.syncDeny plus.syncNow plus.syncRecoveryStop
    plus.syncSetEnabled plus.syncStatus remote.setResident remote.status
  `),
  id: names(`secrets.answerRequest`),
};

// 宛先が無ければ、本番でも失敗にするもの（今どの呼び手も宛先を付けている）。ホストのものを書く操作と、PC を使える相手・端末を広げる操作。
// 後ろのものは screen の組でも、宛先が無いときに画面のホストへ倒さない（別の PC を見ている間に手元の PC が共有される）
const REQUIRED = {
  command: new Set(names(`worktreeKeep worktreeArchive worktreeDiscard worktreeRestore worktreeSplit cancelAgentTask retryAgentTask markRead attachStart uploadStart attachImport
    sharedHostPolicySet setRemoteSettings remotePairingStart remotePairingApprove remotePcWorkspaces remotePlusRequestsResume plusHostRebind`)),
  op: new Set(names(`brain.wakeCancel plus.syncSetEnabled plus.syncApprove plus.syncAcceptRestart plus.syncRecoveryStop plus.hostReregister`)),
};

const TABLE = { command: COMMANDS, op: OPS };

// 止める・取り消す操作。宛先が無くても送るが、付いていれば受けた PC が自分あてかを確かめる
const NARROWING = {
  command: new Set(names(`remoteRevoke remotePairingCancel remotePairingDeny`)),
  op: new Set(names(`plus.syncDeny`)),
};

/**
 * @param {'command'|'op'} type
 * @param {string} name
 * @returns {{ kind: 'host'|'screen'|'id'|null, required: boolean, addressed: boolean }} kind が null は表に無い名前（新しいホストの操作など）。
 *   addressed は hostId を付けたまま送るもの（受けた PC が自分あてかを確かめる。core/ops/policy.mjs の HOST_TARGET と同じ中身）
 */
export function destinationOf(type, name) {
  const table = TABLE[type];
  const kind = /** @type {const} */ (['host', 'screen', 'id']).find((k) => table[k].includes(name)) ?? null;
  const required = REQUIRED[type].has(name);
  return { kind, required, addressed: (kind === 'screen' && required) || NARROWING[type].has(name) };
}

/** 表の中身（試験が命令・op の全体と突き合わせる） */
export function destinationNames(type) {
  return TABLE[type];
}
