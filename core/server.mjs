// 最先頭に置く: 環境変数を読み替え、データ置き場の移動を済ませてから store・設定などを読む
import './legacy-env-boot.mjs';
// 先頭に置く: PLEIAD_SERVER_LOG があれば、他のモジュールの読み込みの失敗も含めて出力をファイルへ向ける（stdio の無い起動）
import './server-log-boot.mjs';
import { loadSession } from './load-session.mjs';
import { createSlowLog } from './slow-log.mjs';
import { STALE_SETTINGS, createRoutingHistory, createRoutingWrites, routingAttempt, routingChanges, routingOwn, routingVersion } from './routing-history.mjs';
import { effortOptions, validateEffort, effortCapability } from './effort.mjs';
import { listDirs } from './list-dirs.mjs';
import { createQuotaStore, createUsageStore, agentUsage, readProviderUsage, maskEmail, LOGIN_ACCOUNT } from './usage.mjs';
import { removeRetiredDefaultInstructionsOnce, migrateSettingScopesOnce, moveRoutingAccountToHostOnce, pluginSourcesOnce, PLUGIN_SOURCES, PLUGIN_SOURCES_PINNED, startModePins } from './prefs-migrations.mjs';
import { FIELD_KEYS, HOST as HOST_SCOPE, folderChoice, importTop, layerFields, layersOf, viewAt } from './settings-scope.mjs';
// HTTP（web/ の配信）+ WebSocket（/ws）。token gate は constant-time 比較、既定は localhost bind。
//
// ここは**エージェント非依存**。エージェントの実行もセッション管理も core/backends/<id>.mjs が持ち、
// server は「どのエージェントに聞くか」を決めて、正規化イベントを web へ配るだけ。
// 承認の保留・猶予・中断（設計メモ §8.5）だけはここに残す。エージェントに散らすと
// 「host が居ないあいだ deny し続ける」壊れ方がエージェントの数だけ再発する。
import { createAgentTasks, delegateReply, finalReply, workspaceLine } from './agent-tasks.mjs';
import { agentTaskReply } from './agent-task-replies.mjs';
import { historyGaveUp, readWithRetry, transientStorageError } from './history-retry.mjs';
import { createCompletionNotices, hasPendingChild, canSteerNotice } from './completion-notices.mjs';
import { channelNoticeId } from '../web/view-address.mjs';
import { createSettingApprovals } from './setting-approvals.mjs';
import { createWaitingCards } from './waiting-cards.mjs';
import { createAgentBridge, AGENTS_MCP_PATH, DELEGATING_TOOLS, kindList, kindDescription } from './agent-bridge.mjs';
import { createComputerBridge, COMPUTER_MCP_PATH } from './computer-bridge.mjs';
import { createComputerLock } from './computer-use/lock.mjs';
import { createShots as createComputerShots } from './computer-use/shots.mjs';
import { parentPortComputer, fakeComputerDriver } from './computer-use/driver.mjs';
import { normalizeComputerUse } from './computer-use/policy.mjs';
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { gzip as gzipCallback } from 'node:zlib';
import { inspect, isDeepStrictEqual, promisify } from 'node:util';
import { DIFFICULTIES, SIGNALS, kindOrder, levelOrder, kindAt, normalizeSettings, layerRouting, routingAtFolder, decideEffort, effortTierFor, contextLimitFor, RoutingSettingsError, pinnedRouting, manualRouting, route, routeFromLevel, candidateStates, settingsWarnings, checkCandidate, parseCandidate, candidateId, tierAccounts, tierEndpoints, targetCandidate, endpointSlot, pickAccount, sameIdentity, formatSkippedCandidates } from './delegation-routing.mjs';
import { botCandidates, botRoutingDefaults, botRoutingPlaceholder, botRoutingSettings, resolveBotRoutingMode } from './bots/routing.mjs';
import { channelThreadScopes } from './bots/todo-scope.mjs';
import { judgeDifficulty, JUDGE_USE, JUDGE_TIMEOUT_MS } from './delegation-judges.mjs';
import { createUsageMonitor, createUsageWarm } from './delegation-usage.mjs';
import { canDelegate, resolveDelegatedMode, carryMode, modePosition, scopeRank, autonomyRank, SCOPES, AUTONOMIES, knownMode, startingMode } from './modes.mjs';
import { createGitActivity } from './git-activity.mjs';
import * as gitInfo from './git-info.mjs';
import { createRepoRootMemo } from './repo-root-memo.mjs';
import * as gitHistory from './git-history.mjs';
import { worktreeList } from './git-worktree.mjs';
import { createWorktreeHost, writesScope } from './worktree-host.mjs';
import { createWorktreeSweeper, FULL_SWEEP_MIN_MS } from './worktree-sweeper.mjs';
import { insideDir, sameDir } from './worktrees.mjs';
import { killUnder, killHeldUnder } from './proc-track.mjs';
import { processTreeHasShell } from './process-tree.mjs';
import { createCallTracker, timelineOf } from './git-timeline.mjs';
import { recentFilesOf, visualizationLinksOf } from './session-files.mjs';
import { isHash, blobPath, BUNDLE_LIMITS } from './viz-bundle.mjs';
import { createPrReader, basicPr, PR_READ_MAX } from './git-prs.mjs';
import { mergePrs, unionPrs } from './session-prs.mjs';
import { createUpdateGate } from './update-gate.mjs';
import { UPDATE_BLOCKER_REASONS, waitingCardKind, assertWaitingCardKind, waitBlocksUpdate, waitCountsAsWork, waitAttachesToTurn } from './update-blockers.mjs';
import { ensureDataSchema, usedBeforeOf } from './data-schema.mjs';
import { acquireDataLockWait, retryTransient, LOCK_WAIT_MS } from './data-lock.mjs';
import { localeInfo, setLocale, t, i18n, LOCALE_SETTINGS, agentT, agentLocaleOf, currentLocale } from './i18n.mjs';
import { buildCompletionNotice } from './task-notice-events.mjs';
import http from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { writeAtomic } from './atomic-file.mjs';
import os from "node:os";
import { serveLocalFile, contentDisposition } from "./local-files.mjs";
import { serveRanged } from './ranged-file.mjs';
import { PRESENT_MAX_BYTES, describeFile, hashFile } from './present-file.mjs';
import { createStaticBundle, staticFilePath, versionStaticDocument, writeStaticFile } from './static-bundle.mjs';
import { omitFromBundle } from './static-bundle-omit.mjs';
import { publishedWebFile } from './published-web.mjs';
import { BUNDLE_PATH, STATIC_FILES_HEADER, STATIC_FILES_PREFIX, isStaticDocument } from './remote/static-bundle.mjs';
import { BROWSER_SCOPE_HEADER, takeBrowserScope, browserWorkspaceKey, browserPartition,
  createVoiceScreens, browserChatVisible, browserCommandTarget, browserHttpResource, browserAccess, avatarUid, avatarVisible,
  STATUS_WORKSPACE_OPS, claimedWorkspace, resolveStatusWorkspace } from './remote/browser-workspace.mjs';
import { isLocalRequest, defaultOpener, createRateLimit, OPENABLE, defaultAppAllowed } from './os-open.mjs';
import { readPreview, listTreeFolder, resolveReference, cwdAt, inspectFile, previewFailure, PreviewError } from './file-preview.mjs';
import { windowShotGuard } from './chrome/window-shots.mjs';
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import * as P from "./protocol.mjs";
import { registry as opsRegistry } from './ops/index.mjs';
import { OpError, approvalWords, targetText as settingTarget } from './ops/registry.mjs';
import { FAILED } from './ops/host.mjs';
import { HOST_ONLY_COMMANDS } from './ops/policy.mjs';
import { createControlBridge, CONTROL_MCP_PATH, controlInstructions } from './ops/surfaces/control.mjs';
import { createOpsHttp, OPS_PATH } from './ops/surfaces/http.mjs';
import { writeControlFile, removeControlFile } from './control-file.mjs';
import { addCliToPath, mcpSetup } from './cli-launcher.mjs';
import { sidebarPage, parentIdOf, ROOTS_DEFAULT, ROOTS_MAX, ROOT_TEXT_MAX, SENT_DEFAULT, SENT_MAX, SENT_TEXT_MAX } from './ops/sessions.mjs';
import * as store from "./store.mjs";
import * as history from "./history.mjs";
import { createSuggestionJobs, suggestionGist, suggestionPrompt, suggestionSchema } from './prompt-suggestions.mjs';
import { blocksNotice, createMessageQueue } from "./message-queue.mjs";
import { createSchedule } from './schedule.mjs';
import { limitResetsAt, limitScope, clockText } from './limit-resume.mjs';
import { createSlotLimits, slotKey, slotAccount } from './slot-limits.mjs';
import { createModelRejects } from './model-rejects.mjs';
import { buildSendRow, buildPostRow, decideFire, sendArgs, addRecord, MAX_PER_SESSION, MAX_TOTAL } from './send-schedule.mjs';
import { createCompactionScheduler, idleCompactionGuards } from './compaction-scheduler.mjs';
import { normalizeCompactionSettings, compactionForSave, delegatedCompactPlan, validContextBase,
  validContextLimit, effectiveContextLimit, widenedContextLimit, turnCompactLimit, usesTokenThreshold, botRebuildTokens, botContextLimit, BOT_CONTEXT_LIMIT_DEFAULT,
  DEFAULT_CONTEXT_BASE, CONTEXT_LIMIT_MIN, CONTEXT_LIMIT_MAX, COMPACT_IDLE_INTERVAL_MS } from './compaction-settings.mjs';
import { PLUS_BACKEND_ID, agentOf, agentShortName, idleCompactionKey, rebuildIdleMinutes } from './backends/agents.mjs';
import { createContextBases } from './context-bases.mjs';
import { mergeCompactionHistory, attachCompactSummaries, summaryOf } from './compaction-history.mjs';
import { sessionListPresentation, createListDeltas } from './session-list-delta.mjs';
import { windowRows } from './session-list-window.mjs';
import { channelOwnerForEvent, workspaceEvents } from './workspace-events.mjs';
import { createSessionList, eventForDesktop, searchWithExternal, SESSION_LIST_RECONCILE_MS } from './session-list.mjs';
import { createBulkReplies } from './bulk-replies.mjs';
import { createContextSettings } from './context-settings.mjs';
import { CONNECTOR_TTL_MS, connectorList, createConnectorReader, readClaudePlugins } from './context-claude-extras.mjs';
import { createClaudeConnectorsCache } from './claude-connectors.mjs';
import { startStorageSweeps } from './storage-sweep.mjs';
import { claudeLoginPresent,logoutClaudeOwnDir, macKeychainAuthFailure, sweepClaudeOwnDirArchives } from './claude-own-dir.mjs';
import { connectorListProbe, createClaudeConnectorsWiring } from './claude-connectors-auth.mjs';
import { shouldMarkUsageExpired } from './backends/claude-usage.mjs';
import { claudeSdkVersion } from './claude-sdk.mjs';
import { scanContext, skillList } from './context-scan.mjs';
import { createSkillRuns } from './skills-progressive.mjs';
import { acceptsPleiadContext, attachDocPolicy, followSettings, managed, nativeContextReport, nativeEquivalentTurn, pinChanges, pinnedChanges, resolveRuntime, unstoppedMcp } from './context-runtime.mjs';
import { AGENTS as INSTRUCTION_AGENTS, changeAccountInstructions, changeHostInstructions, layerInstructions, moveInstruction, normalizeAccountInstructions, normalizePleiadInstructions, migrateRetiredDefaultInstructionsFile, screenState, turnInstructions, widenLegacyAgents, withAdded } from './pleiad-instructions.mjs';
import { createLayerFiles } from './pleiad-account.mjs';
import { createPleiadSkills, skillsItem } from './pleiad-skills.mjs';
import { DEFAULT_OWNERS, ROOT_KINDS, containsPath, normalizeKind, pathKey, pruneInherited, resolveConfig, scanDirectory, setKindValue } from './context-settings.mjs';
import { DOC_KINDS, WORKSPACE_SUMMARY_KEY, createContextAgents, pathIsGone, resolveEffectiveDocSource } from './context-agents.mjs';
import { createMcpWas } from './context-mcp-was.mjs';
import { DocTouchError, applyDocTouch, buildDocMatrix, docScanPlan } from './context-doc-matrix.mjs';
import { DOC_AGENT_IDS } from './backends/context-capabilities.mjs';
import { createContextBridge, CONTEXT_MCP_PATH, connectServer } from './context-bridge.mjs';
import { createBootGate } from './boot-gate.mjs';
import { isContextGenericCall } from './context-mcp-tools.mjs';
import { createMcpLedger } from './mcp-ledger.mjs';
import { noteMcpContact, watchMcpContacts } from './mcp-contact.mjs';
import { createContextSession } from './context-session.mjs';
import { createSecretStore, defaultCipher } from './secret-store.mjs';
import { createApiKeys, ApiKeyError, USES as API_KEY_USES } from './api-keys.mjs';
import { createSecrets, SecretsError, ENV_NAME as SECRET_ENV_NAME, reservedEnvName, normalizeSite, normalizeFolder, normalizeScope } from './secrets.mjs';
import { createSecretMasker, createStreamMasker } from './secret-mask.mjs';
import { secretsPrompt } from './secrets-prompt.mjs';
import { sweepClaudeEnvFiles } from './claude-env-file.mjs';
import { sweepClaudeMcpFiles } from './claude-mcp-file.mjs';
import { createSecretFill } from './secret-fill.mjs';
import { createPlusModelConnection, PLUS_FALLBACK_MODEL_IDS } from './plus/model-connection.mjs';
import { createActorProofStore, ACTOR_PROOF_STOP_CODES } from './plus/actor-proofs.mjs';
import { conversationBilling, requesterTurnBilling } from './plus/turn-billing.mjs';
import { createCompatEndpoints, sweepClaudeFlagSettings, isModelId, redactSecret, CheckError, delegatedEndpoint } from './compat-endpoints.mjs';
import { createClaudeAccounts, newAccountId } from './claude-accounts.mjs';
import { createAgentAccounts } from './agent-accounts.mjs';
import { createAgentAccountManager } from './agent-account-manager.mjs';
import { createPleiadMcp } from './pleiad-mcp.mjs';
import { contractEmit, gateRunArgs } from './backends/contract.mjs';
import { opencodeRelay, OPENCODE_RELAY_PATH } from './opencode-relay.mjs';
import { redactForPeer } from './redact.mjs';
import { createMcpOAuth } from './mcp-oauth.mjs';
import { createPlusConfig } from './plus/config.mjs';
import { createWorkspaceOperations } from './plus/workspace.mjs';
import { createPlusWorkspacePages } from './plus/workspace-pages.mjs';
import { WebSocket as CollabSocket } from 'ws';
import { createWorkspaceSelection, createLastConversations } from './plus/workspace-selection.mjs';
import { createOpsNarrow, createFixedScopeNarrow, firstOutsideSession } from './ops/workspace-scope.mjs';
import { createSharedTurnLedger, createSharedRecheck, SHARED_RECHECK_MS, stopRemovedSharedTurns, SHARED_HOST_CAPABILITIES_ON, isNonOwnerScope, eventForScope, plusDeviceBelongsTo, HOST_REMOVED_REASON, actorOf, actorFromArgs, actorArgs, sameActor, sharedWakeActor, createJobActors } from './remote/shared-host.mjs';
import { createSharedHostPolicy, folderAllowedViaWorktree, SharedHostPolicyError } from './remote/shared-host-policy.mjs';
import { createMemberChannelFeed } from './remote/member-channel-events.mjs';
import { createDefaultPlace } from './plus/default-place.mjs';
import { canAnswerCard, cardRequesterUid, createCardRoster } from './approval-answerers.mjs';
import { createPlusSession } from './plus/session.mjs';
import { createPlusReachWatch } from './plus/reach-watch.mjs';
import { createPlusAvatar, serveAvatar } from './plus/avatar.mjs';
import { createPlusProfile } from './plus/profile.mjs';
import { createOrgRoles, orgRosterReader } from './plus/org-roles.mjs';
import { createTurnCredentials, turnRequester } from './plus/turn.mjs';
import { plusSettingsLink, plusSettingsNavigation } from './plus/settings-link.mjs';
import { createIdTokenVerifier } from './plus/verify.mjs';
import { createTicketIssuer, createTicketVerifier } from './plus/tickets.mjs';
import { createPlusHost } from './plus/hosts.mjs';
import { cloudFromApi, personalTenantId } from './plus/cloud-desktop.mjs';
import { isPersonalKind, recordWorkspace, storedWorkspace } from '../web/workspace-key.mjs';
import { createPlusSync } from './plus/sync/index.mjs';
import { createSyncSettings } from './plus/sync/settings.mjs';
import { createPlusLink } from './remote/plus-link.mjs';
import { importNativeMcp } from './mcp-import.mjs';
import { createMcpConfig } from './mcp-config.mjs';
import { createHooksConfig, HOOK_AGENTS, HOOK_EMULATED, HOOK_VIA, UNIFY_TARGETS, applyCodexHooks, trimHookRuns, findNodeOnPath } from './hooks-config.mjs';
import { CODEX_LABEL_KIND, hasHeldCodexThread, stopHeldAppServer } from './backends/codex-held.mjs';
import { preserveHeldProcessesForRestart as preserveClaudeProcessesForRestart, cliVersion } from './backends/claude-held.mjs';
import { stopHeldOpencode, sweepOpencodeEnvFiles } from './backends/opencode-held.mjs';
import { stopHeldAgy, sweepIdleAtStart } from './backends/antigravity.mjs';
import { summaryModels, summaryResetAt } from './notetaker/summary.mjs';
import { cloudVoiceReady } from './voice/cloud-models.mjs';
import { createVoiceHost, VOICE_PATH } from './voice/host.mjs';
import { voicesReferenceCheckOf } from './voice/notes-voices.mjs';
import { cloudChatAllowed, voiceAllowed as voiceAccess, notesAllowed as notesAccess } from './voice/access.mjs';
import { createCallRoutes } from './bots/call-reply.mjs';
import { createCallHost } from './call/host.mjs';
import { createCallRecords } from './call/records.mjs';
import { createCallPages } from './call/pages.mjs';
import { normalizeVoiceSettings } from './voice/settings.mjs';
import { createPleiadHooks } from './pleiad-hooks.mjs';
import { createHooksAgents } from './hooks-agents.mjs';
import { prepareHooksTurn, unifyPreview, importCandidate } from './hooks-unify.mjs';
import { deliverable, classifyNativeRun } from './hooks-plan.mjs';
import { createRemoteHost } from './remote/connector.mjs';
import { cloudTaskLinkAccess, createTaskLinkHandler } from './remote/task-links.mjs';
import { createAgentPort } from './remote/agent-port.mjs';
import { viewAnswer, viewInstructions, pickDescendants } from './remote/agent-view.mjs';
import { streamMessages } from '../web/stream-messages.mjs';
import { liveSnapshot } from './live-snapshot.mjs';
import { parentPortRemoteAgent, createRemoteDelegation } from './remote-delegation.mjs';
import { AgentError, remoteOwnerId, isRemoteOwner, parseRemoteOwner, RESULT_PAGE, normalizeChildHosts, effectiveChildHosts, readEffectiveChildHosts, inheritChildHosts as inheritSessionChildHosts } from './remote/agent-protocol.mjs';
import { createResidentPrefs, createResidentPublisher } from './remote/resident.mjs';
import { createPushNotifier } from './notify/notifier.mjs';
import { createPresence } from './notify/presence.mjs';
import { createNotifications, inboxForRecipient } from './notifications.mjs';
import { normalizeEditingState } from '../web/md-editing-state.mjs';
import { createDrafts } from './drafts.mjs';
import { createTodos } from './todos.mjs';
import { createTodoBoards } from './plus/todo-boards.mjs';
import { todoContext } from './brain/inner.mjs';
import { createNotificationSources } from './notification-sources.mjs';
import { createNotifySettings, readLegacyPc, NOTIFY_PREF } from './notify/settings.mjs';
import { relayReachable } from './notify/policy.mjs';
import { createFolderUploads } from './folder-uploads.mjs';
import { createImageImporter, testImportOrigin } from './image-import.mjs';
import { createUrlGuard } from './mcp-url-guard.mjs';
import { pinnedFetch } from './pinned-fetch.mjs';
import { createVisualizationCollector, visualizeInstructions } from './visualize.mjs';
import { pleiadInstructionParts } from './instruction-amount.mjs';
import { freezeParts, freezeNotice } from './prompt-freeze.mjs';
import { computerPrompt } from './backends/computer-delivery.mjs';
import { agentLevel, canPick } from '../web/agent-usable.mjs';
import { browserEnvironment, browserInstruction, forgetBrowserEnvironment, discardBrowserEnvironment, settleBrowserEnvironment, sweepBrowserEnvironments, chromeRelayBrowser, locateAgentBrowser } from './agent-browser.mjs';
import { createChromeWindowCloser, resolveChromeIdleMs } from './chrome/close-window.mjs';
import { chromeWindowGroup, resolveChromeWindowBackground, resolveChromeWindowReuse } from './chrome/window-reuse.mjs';
import { delegatedChromeTarget as resolveDelegatedChromeTarget, delegatedChromeWindows } from './chrome/delegation.mjs';
import { createChromeLoginGroups } from './chrome/login-groups.mjs';
import { resumeFromPill } from './chrome/pill-resume.mjs';
import { getMainPort, setMainPortSource } from './main-port.mjs';
import { createDesktopLifecycleClient } from './desktop-lifecycle.mjs';
import { createLoginItemClient } from './login-item.mjs';
import { createMainLink, handoverEnabled } from './main-link.mjs';
import { createOrphanGuard } from './orphan-guard.mjs';
import { createMainAway, createExternalOpener } from './main-away.mjs';
import { readBuildInfo } from './compat-check.mjs';
import { markRuntimeInUse } from './runtime-use.mjs';
import { cardOf, restoreFields, promptHash, CARD_MAX_BYTES } from './turn-card.mjs';
import { readHolderSources, ADOPT_TURN_MARK } from './adopt.mjs';
import { holderLink } from './holder/link.mjs';
import { acquire as acquireDb, closeAll as closeDataDb } from './db.mjs';
import { createApprovalIds, approvalCardId } from './approval-id.mjs';
import { createScreencastHub, screencastCommand } from './browser-screencast.mjs';
import { createChromeConnection, autoAllowOf } from './chrome/connection.mjs';
import { chromeLinkEnabled, openChromeLink, shutdownHolderIfIdle } from './chrome/link.mjs';
import { chromeHomes, readLastUsedProfile } from './chrome/locate.mjs';
import { parentPortChromeOs } from './chrome/os.mjs';
import { createChromeRelay } from './chrome/relay.mjs';
import { createChromeHandoffs, handoffTitleLine } from './chrome/handoff.mjs';
import { createProfileChoice } from './chrome/profile-choice.mjs';
import { listBrowserProfiles } from './chrome/profiles.mjs';
import { createChromeControl } from './chrome/control.mjs';
import { createChromeScreencast } from './chrome/screencast.mjs';
import { createBrowserSiteApprovals } from './browser-confirm.mjs';
import { createBrowserBridge, BROWSER_MCP_PATH } from './browser-bridge.mjs';
import { browserAccessOf } from '../web/operation-access.mjs';
import { computerUsePrefs, validComputerUse } from '../web/computer-prefs.mjs';
import { computerUseCapability } from './computer-use-capability.mjs';
import { streamEvents } from "../web/session-stream.mjs";
import { serveHistory, stubPresent, LAZY_MIN, INPUT_HEAD } from "../web/history-sync.mjs";
import { presentsOfMessage } from "../web/timeline.mjs";
import { hash53 } from "../web/hash53.mjs";
import { switchBackend, createConversation, conversationForCreation, deleteUnsentConversation, deleteHiddenConversation, deleteConversation, pendingHandoff, conversation, subscribeConversationIndex } from "./conversations.mjs";
import { rebuildEnabled, rebuildTrigger, rebuildReplacesIdleCompaction, REBUILD_LIMITS } from "./context-rebuild.mjs";
import { familyOf } from "./lineage.mjs";
import {
  getBackend, sessionBackend, listBackends, defaultBackend, describeBackends, resolveBackendForSession as rawBackendForSession, backendForAccount, accountUnavailableBackend,
  sessionBackends,
} from "./backends/index.mjs";
import { backend as pleiadAgentBackend } from './backends/pleiad-agent.mjs';
import { chatGptEndpoint } from './backends/pleiad-agent-chatgpt.mjs';
import { assertBackendAllowed, backendAllowed, managedBackendIds } from './backends/host-policy.mjs';
import { takeBootEnv } from './boot-env.mjs';
import { MAIN_COOKIE_NAME, LEGACY_MAIN_COOKIE_NAME } from './legacy-names.mjs';
import { isReviewMode, prepareReviewHost, reviewWorkDir, commandAllowed } from './review-mode.mjs';
import { startReviewPlusLogin } from './review-plus-login.mjs';
import { onExit, holderRootFor } from './process.mjs';

/** 中継・プロフィールの選択が持つ操作の権限の元になる設定（savePref・resetPrefs が applyOperationAccess で伝える） */
const OPERATION_ACCESS_PREFS = new Set(['browserAccess', 'confirmAgentSites', 'confirmExternalLoads', 'chromeProfiles', 'chromeNewProfile']);

// main が起動の時にだけ渡す変数（PLEIAD_HANDOVER・PORT・RUNTIME_KEY・SERVER_LOG など。core/boot-env.mjs）を写して process.env から外す。
// 子（エージェントの CLI・`!` の行・MCP）は process.env を継ぐので、どれを起こすより前に外す。以後の読み出しはこの写しから。
// 読み込みの間に読むもの（core/server-log-boot.mjs の出力の向け先・core/i18n.mjs の最初の言語）は、ここより前なので今のまま
const BOOT_ENV = takeBootEnv(process.env);
// 画面・リモートへ送る前に、秘密情報の値と一致する部分を伏せる（core/secret-mask.mjs）。emitGlobal・sendTo が使うので、どの出来事より先に作る
const secretMasker = createSecretMasker();
let waitingInputs = new WeakMap();
// 持ち越した切れ端を先に出すのは、画面の流れに並ぶ出来事（streamEvents）と `!` の行の出来事の前だけ。
// ターンの途中に別の仕組みが出す状態の知らせ（圧縮の予約など）で出すと、値の書き出しが伏せられずに画面へ出る
const secretStream = createStreamMasker(secretMasker, { ordered: ev => streamEvents.has(ev.type) || String(ev.type).startsWith('shell.') });

// 保存（DB への書き込み）の失敗は例外として返る。待たずに呼んで受けていない箇所が残っていると、Node の既定
// （処理されない Promise の拒否でプロセスが落ちる）では、1 件の保存の失敗でサーバーごと落ち、走っている他の会話のターンまで止まる。
// 呼び出し側で受けるのが先で（洗い出しは ）、これは念のための受け止め: ログに出して、サーバーは落とさない。
// 拒否した処理の結果は誰も待っていないので、続けても状態は食い違わない
process.on('unhandledRejection', (reason) => {
  console.error('  [unhandledRejection]', String(reason?.stack ?? reason));
});
const updateGate = createUpdateGate();
let lifecycleLeaseId = null;
// 使用枠の正本（core/usage.mjs）。取れた値は購読へ流し、usageChanged で画面へ届ける
// 読めなくなった・読めるようになった行は server.log に 1 行（core/usage.mjs の createQuotaStore）
const quotaStore = createQuotaStore({ dir: store.dataDir, log: line => console.log(`  [usage] ${line}`) });
quotaStore.subscribe(backend => emitGlobal({ type: 'usageChanged', backend, sessionId: null }));
// ログインの期限切れ（バックエンド id → 気づいた時刻）。会話のターンが 401（kind: 'auth'）で失敗したときに付け、
// ログインし直す・CLI のログインのターンが通る・ログアウトで消す。メモリだけ（再起動で消える。次の 401 でまた付く）
const authExpired = new Map();
// 最後に読めたログイン中のアカウント（バックエンド id → メールアドレス）。失敗の行に「どのアカウントでログインし直すか」を出す
const authAccounts = new Map();
/** ホームの下のパスを ~ で短くする（設定の行に出す CLI の在り処） */
const homeShort = (p) => { const home = os.homedir(); return home && String(p).startsWith(home + path.sep) ? `~${String(p).slice(home.length)}` : String(p); };
/** ログインの状態を受けたあと: アカウントを覚え、ログインしていなければ期限切れの印を消す */
function noteAuth(id, status) {
  if (status?.loggedIn && status.account) authAccounts.set(id, String(status.account));
  // unconfirmed（受動で未確認）は「未ログインが確定」ではないので期限切れの印を消さない
  if (status && status.loggedIn === false && !status.pending && !status.unconfirmed) authExpired.delete(id);
  return status;
}

// 書き込みを始める前に、データ置き場をこのプロセスだけが持つようにする（別のプロセスが持っていれば、理由を出して起動を止める。
// 終了まで持つ。core/data-lock.mjs）。そのうえで形式を確かめ、古ければここで移行する（core/schema-migration.mjs。失敗すれば起動を止める）。
// 更新・落ちた後の起こし直しで main が起こしたサーバーは、旧サーバーがデータ置き場を放すのを待って取る（数十 ms 刻み）。
// 手で起こした 2 台目（npm start）は、待たずに理由を出して止める（どちらが持ち主か分からないまま 2 台を走らせない）
const STARTED_BY_MAIN = Boolean(handoverEnabled(BOOT_ENV) || process.parentPort);
// 版ごとの実行場所で走っているなら、その版を使っている印を付ける（desktop/runtime.cjs の掃除がこの版を消さない。core/runtime-use.mjs）。
// 外す関数は捨てる: プロセスの exit で外れる（落ちたときは OS が外す）
if (BOOT_ENV.PLEIAD_RUNTIME_ROOT && BOOT_ENV.PLEIAD_RUNTIME_KEY) markRuntimeInUse({ root: BOOT_ENV.PLEIAD_RUNTIME_ROOT, key: BOOT_ENV.PLEIAD_RUNTIME_KEY });
// 審査モード（PLEIAD_REVIEW=1）: fake だけ・審査用の置き場でなければ、データ置き場に触れる前に起動を止める（core/review-mode.mjs）
if (isReviewMode()) prepareReviewHost({ dataDir: store.dataDir, backendIds: listBackends().map((b) => b.id) });
// 起動の段ごとの時刻（プロセスの始まりからの ms）。announce で 1 行にして server.log に残す。
// 起動が遅いとき（main は 60 秒で「まだ起動中」を出す。desktop/boot-wait.cjs）、どの段に掛かったかを後から読めるように
const bootStages = [];
const bootStage = name => { bootStages.push(`${name}=${Math.round(performance.now())}`); };

// ---- 早い待ち受け ------------------------------------------------------------
// 待ち受けは、重い起動の段（会話・タスク・worktree の読み込み。実データでは 1 分近くかかる）より前に始める。
// 更新でサーバーが入れ替わる間、保持役の CLI は同じ URL を叩き続ける。待ち受けがないと、その間は ECONNREFUSED になり、
// CLI の MCP クライアントは一度つなぎ損ねた HTTP の MCP をその run の間は再接続しない（動いていた子が pleiad_shell を使えなくなる。#386）。
// 起動の途中で届いた要求の扱い:
//   - 会話ごとの MCP・CLI の口（付け直したターンの CLI が叩き続ける URL）は、付け直したターンの口を戻し終えるまで断らずに保留する
//     （core/boot-gate.mjs。上限は保留の時間 MCP_HOLD_MS と同時の数 MCP_HOLD_MAX。超えたら 503）
//   - ほかは serving になる（準備が終わって通常の待ち受けに入る）まで 503・WebSocket は切る。まだ作っていない状態を読ませない
// どちらも、ここで返すだけでデータには触れない（読むのも書くのも、保留が終わって handleRequest に渡ってから）。
// main が起こしたサーバー（STARTED_BY_MAIN）は、データ置き場の鍵を待つより前から待ち受ける: 旧サーバーは終了の最初にポートを閉じ、
// 鍵は終了の最後に放すので、鍵の後に待ち受けると、旧サーバーの後始末の間じゅうポートが閉じたままになる。
// 旧サーバーがポートを手放した直後に取り、鍵が取れるまで（最長 LOCK_WAIT_MS）MCP の呼び出しを保留する。
// 鍵が取れなければ、取ったポートをすぐ手放して終わる（下の鍵の待ちの失敗）。それ以外は、鍵とスキーマの後に待ち受ける
const PORT = Number(BOOT_ENV.PLEIAD_PORT ?? 7420);
const HOST = BOOT_ENV.PLEIAD_BIND ?? "127.0.0.1";
// 試験用のつまみ（本番では未設定。PLEIAD_TEST_ で始まる）: 保留の時間の上限・同時の数の上限・鍵を待つ上限を小さくして、
// 上限の動きを本物のサーバーで確かめる（tests/unit/mcp-boot-hold.mjs）
const testGateKnob = name => Number(process.env[name]) > 0 ? Number(process.env[name]) : undefined;
const mcpGate = createBootGate({ holdMs: testGateKnob('PLEIAD_TEST_BOOT_HOLD_LIMIT_MS'), maxHeld: testGateKnob('PLEIAD_TEST_BOOT_HOLD_MAX') });
let serving = false;
const mcpReplies = new AsyncLocalStorage();
let handleRequest = null;   // 要求の本体（下の「要求の本体」で定める）。門を通った要求だけが渡る
const MCP_HELD_PATHS = [AGENTS_MCP_PATH, CONTEXT_MCP_PATH, COMPUTER_MCP_PATH, BROWSER_MCP_PATH, CONTROL_MCP_PATH, SHELL_MCP_PATH, OPENCODE_RELAY_PATH, OPS_PATH];
const isHeldPath = (target = '') => { const pathname = target.split('?')[0]; return MCP_HELD_PATHS.some(p => pathname === p || pathname.startsWith(`${p}/`)); };
const startingReply = res => {
  res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': '5' });
  res.end(JSON.stringify({ error: 'Pleiad is starting' }));
};
const server = http.createServer(async (req, res) => {
  if (!serving || !mcpGate.isOpen) {
    if (!isHeldPath(req.url)) { if (!serving) return startingReply(res); }
    else {
      const outcome = await mcpGate.hold(res);
      if (outcome === 'gone') return;
      if (outcome === 'full' && mcpGate.stats().full === 1) console.log(`  [start] MCP calls held while starting reached the limit; refusing further ones with 503 until ready`);
      if (outcome !== 'open') return startingReply(res);   // timeout（上限を過ぎた）・full（同時の数の上限）
    }
  }
  if (!handleRequest) return startingReply(res);
  // 道具の呼び出し（MCP）の応答の口を、承認の待ちから引けるようにする（更新が承認を取り下げた後、結果が CLI へ出てから止まるため。askPermission の withdrawable）
  return isHeldPath(req.url) ? mcpReplies.run(res, () => handleRequest(req, res)) : handleRequest(req, res);
});
// Windows は Hyper-V / WSL が TCP ポート範囲を予約するため、固定ポートが EACCES で落ちることがある。
// `netsh interface ipv4 show excludedportrange protocol=tcp` で確認できる。範囲は再起動で動く。
// 落ちるくらいなら空きポートへ逃がし、実際の URL を出す。
// 付け直すターンがあるとき・main が起こしたサーバーは、固定のポートが塞がっていても空きポートへ移らず取れるまで待つ（上限 PORT_WAIT_MS。旧サーバーがポートを手放すのを待つ）:
// 付け直したターンの MCP の口の URL はポートを含み、CLI が持っている URL は変えられない（docs/specs/host.md の 9）。上限を過ぎたら付け直しをあきらめ
// （そのターンは restart の中断。adoptTurn の abandon）、これまでどおり空きポートへ移る
const PORT_WAIT_MS = 10_000;
const PORT_RETRY_MS = 40;
let adoptingCount = 0;   // 付け直すターンの数（restoreAdoptedTurns の後に決まる）
let adoptionKnown = false;   // 待ち受けは重い段より前に始めるので、付け直すターンの有無が決まる（adoptionKnown）まではあるかもしれないとして待つ
let portDeadline = 0, portWaiting = false, portWaitNoted = false, adoptAbandoned = null, portTaken = false;
const waitsForPort = () => !adoptionKnown || adoptingCount > 0 || (STARTED_BY_MAIN && PORT > 0);
const onListenError = (err) => {
  if (err.code !== "EACCES" && err.code !== "EADDRINUSE") throw err;
  if (waitsForPort() && Date.now() < portDeadline) {
    if (!portWaiting) console.log(`  port ${PORT} は使えない (${err.code})。${!adoptionKnown ? '付け直すターンの有無が決まるまで' : adoptingCount ? '付け直すターンがある' : 'main が起こした起動'}ので空くまで待つ（${PORT_WAIT_MS / 1000} 秒まで）。`);
    else if (adoptionKnown && adoptingCount > 0 && !portWaitNoted) { portWaitNoted = true; console.log(`  port ${PORT} は付け直すターンがあるので空くまで待つ（${PORT_WAIT_MS / 1000} 秒まで）。`); }
    portWaiting = true;
    setTimeout(() => { server.once("error", onListenError); server.listen(PORT, HOST); }, PORT_RETRY_MS);
    return;
  }
  // 付け直すターンがあれば（待ち受けを始めた時点ではまだ分からない）、adoptTurn が abandon として読む
  adoptAbandoned = `port ${PORT} is not available (${err.code})`;
  console.log(`  port ${PORT} は使えない (${err.code})。空きポートに切り替える。${adoptingCount ? '付け直すターンは中断として残す。' : ''}`);
  server.listen(0, HOST);
};
server.once("error", onListenError);
const listening = new Promise(resolve => server.once('listening', () => { portTaken = true; resolve(); }));
/** 待ち受けを始める。waitMs: 固定のポートが塞がっているあいだ、空きポートへ移らずに待つ上限 */
const beginListen = (waitMs) => {
  portDeadline = Date.now() + waitMs;
  bootStage('listen');
  server.listen(PORT, HOST);
};
const EARLY_LISTEN = STARTED_BY_MAIN && PORT > 0;
const lockWaitMs = testGateKnob('PLEIAD_TEST_LOCK_WAIT_MS') ?? LOCK_WAIT_MS;   // 試験用に短くできる（本番では未設定）
if (EARLY_LISTEN) beginListen(lockWaitMs);   // 鍵が取れるまでの間に旧サーバーがポートを手放すのを待つ（鍵が取れなければ、この待ちごと終わる）

const lockFrom = Date.now();
let releaseDataLock;
try {
  releaseDataLock = await acquireDataLockWait(store.dataDir, { timeoutMs: STARTED_BY_MAIN ? lockWaitMs : 0 });
} catch (error) {
  if (EARLY_LISTEN) {
    // 取ったポート（取れていなければ待ち）をすぐ手放して終わる。保留していた呼び出しはここで切れる（main は旧サーバーへ戻す）
    console.error(`  [start] could not get the data lock; releasing port ${PORT}: ${String(error?.message ?? error)}`);
    server.close();
    server.closeAllConnections?.();
    process.exit(1);
  }
  throw error;
}
const lockWaitedMs = Date.now() - lockFrom;
if (STARTED_BY_MAIN && lockWaitedMs > 0) console.log(`  [start] got the data lock after ${lockWaitedMs} ms at=${Date.now()}`);
bootStage('lock');
// 鍵を待つ間の長い待ちは終わり。まだポートが取れていなければ、旧サーバーは鍵を手放す前にポートを閉じているはずなので、これまでどおり PORT_WAIT_MS だけ待つ
if (EARLY_LISTEN && !portTaken) portDeadline = Date.now() + PORT_WAIT_MS;
// 今までの利用者か: データ置き場に前の版が使った跡（設定・会話の記録の DB・形式番号・形式 1 の JSON）があるか（core/data-schema.mjs）。
// 新しい置き場でも、すぐ下の ensureDataSchema が DB と形式番号を作り、Devin の移行が prefs.json を作るので、その前に見て、
// 新しい置き場には印を書く（最初の起動が途中で落ちても、次の起動がこの版の作ったものを前の版の跡と取り違えない）
const usedBefore = usedBeforeOf(store.dataDir);
const migrated = await retryTransient(() => ensureDataSchema(store.dataDir));
bootStage('schema');
if (!EARLY_LISTEN) beginListen(PORT_WAIT_MS);   // main が起こしたのでなければ、鍵とスキーマの後に待ち受ける（上の「早い待ち受け」）
if (migrated) console.log(`  ${t('data.migrated', { backup: migrated.backup })}`);
// 設定の範囲（アカウント・この PC・フォルダー）の層を 1 回だけ作り（印で 1 回きり）、起動のたびに前の版が頂だけを書いた差分を
// この PC の層へ取り込む（core/settings-scope.mjs の importTop）。効く値（頂）は変えない。失敗しても起動は止めない（頂はそのまま効き、次の起動でやり直す）
// 今までの利用者は、承認モードを保存していないエージェントの始まりのモードを前の版のまま書き残す（新しく入れた人は Bypass から始まる）。
// prefs.json が壊れていれば、移行が控え（prefs.broken-<時刻>.json）へ移して空から書き直す（store.migratePrefs）。prefs.json は前の版の跡なので、書き残す側になる。
// I/O で読めなければ書かないので、読めない間は同じモードをメモリでだけ効かせる（store.holdPrefsWhileUnreadable）
try {
  const syncedKeys = opsRegistry.settings.filter((s) => s.sync).flatMap((s) => s.prefKeys);
  const notifyPc = await readLegacyPc(store.dataDir);
  const modesOf = (b) => { try { return b.modes(); } catch { return {}; } };
  const agentModes = usedBefore ? Object.fromEntries(listBackends().map((b) => [b.id, modesOf(b)])) : null;
  if (agentModes) store.holdPrefsWhileUnreadable({ backends: Object.fromEntries(Object.entries(startModePins({}, agentModes)).map(([id, mode]) => [id, { mode }])) });
  const scopes = await store.migratePrefs((prefs) => migrateSettingScopesOnce(prefs, { syncedKeys, notifyPc, agentModes }));
  if (scopes) console.log(`  ${t('data.settingScopesMigrated', { account: scopes.account.length, host: scopes.host.length, folders: scopes.folders })}`);
  // 委譲の設定はアカウントの層を持たない（この PC → フォルダー）。アカウントの層にあった項目を、読まなくなる前にこの PC の層へ移す（1 回きり）。
  // importTop の前に済ませる: importTop は委譲の設定の層を頂に揃えるので、先に走るとこの PC の層の「外した」印（null の項目）が消え、アカウントの値が戻ってしまう
  await store.migratePrefs(moveRoutingAccountToHostOnce);
  if (await store.migratePrefs((prefs) => importTop(prefs))) console.log(`  ${t('data.settingScopesImported')}`);
} catch (e) { console.error(`  ${t('data.settingScopesFailed')}`, String(e?.message ?? e)); }
// 廃止した既定の指示（child・codexPolicy・ask）を、この PC の層から 1 回だけ外す（編集していても外す。2026-12-08 の決定）
try {
  const retired = await store.migratePrefs(removeRetiredDefaultInstructionsOnce);
  if (retired?.count) console.log(`  retired default instructions removed: ${retired.count}`);
} catch (e) { console.error('  failed to remove retired default instructions', String(e?.message ?? e)); }
const slowLog = createSlowLog({ dataDir: store.dataDir });
// 委譲の設定の保存の履歴（routing-history.jsonl）と、保存の列（読む → 版を比べる → 書く を 1 件ずつにする）
const routingHistory = createRoutingHistory({ dataDir: store.dataDir });
const routingWrites = createRoutingWrites();
let wsInFlight = 0;
const usageStore = createUsageStore(store.dataDir);
// 内部 AI 呼出し（Issue #180。host.internalCall → core/internal-call.mjs）。会話も接続先の履歴も作らない 1 回きりの呼び出し。
// journal は memory_state（'internal.calls'）、使用量は usageStore（internalTask 欄）。起動時の sweep は起動前に残った running だけ中断にする
const internalCalls = createInternalCalls({
  dataDir: store.dataDir, usageStore,
  accountResolve: (backend, id) => accountResolve(backend, id),
  backendForAccount: (backend, account) => accountKind(backend) ? backendForAccount(backend, account) : backend,
});
void internalCalls.sweep().catch(e => console.error(`  ${t('internal.sweepFailed')}:`, String(e?.message ?? e)));
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_VERSION = JSON.parse(await fs.readFile(path.join(HERE, '..', 'package.json'), 'utf8')).version;
// 版を見分けるビルドの短いハッシュ（実行場所の木・配布物なら有る。開発のリポジトリは null）。ready に載せ、版が変わった画面を読み直させる（docs/specs/desktop.md）
const BUILD = readBuildInfo(path.join(HERE, '..')).build;
// main への口（core/main-port.mjs）。main の下でない起動（npm start）では、口を受け取る機能は null で無効になる。
// PLEIAD_HANDOVER=on で utilityProcess の下でない起動は、名前付きパイプの口（core/main-link.mjs）を main への口にする
const mainLink = handoverEnabled(BOOT_ENV) && !process.parentPort ? createMainLink({ dataDir: store.dataDir, appVersion: APP_VERSION,
  log: line => console.log(`  [main-link] ${line}`) }) : null;
if (mainLink) setMainPortSource(mainLink.port);
const mainPort = getMainPort();
const hostedPort = mainPort.hosted ? mainPort : null;
// main が居ない間（更新）の出来事と、OAuth の同意画面などを開く口（core/main-away.mjs）。機能ごとの扱いは頼む側のモジュールが持つ
const mainAway = createMainAway({ mainPort });
const loginItem = createLoginItemClient({ port: mainPort });
const openExternal = createExternalOpener({ mainPort, log: line => console.log(`  [main-away] ${line}`) });
const screencastClients = new WeakMap();   // ws -> 映像の hub（core/browser-screencast.mjs）に渡す端末
// エージェントのブラウザー（PC の Chrome）への接続 1 本（core/chrome/connection.mjs）。デスクトップ版だけ。OS ごとの層は main（desktop/chrome-os）
const chromeLocate = chromeHomes()[0] ?? null;
const chromeOs = hostedPort ? parentPortChromeOs(hostedPort) : null;
// Chrome への ws を持つ接続の子（保持役の子。更新のサーバー・main の入れ替わりを越えて接続を保つ）。PLEIAD_CHROME_LINK=off・実行場所の置き場が無い・つなげないときは、このプロセスの中の ws
let chromeHolder = null;   // 保持役への口（接続の子を起こしたとき。終わるときに保持役ごと終わらせる）
const chromeLink = chromeOs && chromeLinkEnabled({ runtimeRoot: BOOT_ENV.PLEIAD_RUNTIME_ROOT, handover: handoverEnabled(BOOT_ENV), bootValue: BOOT_ENV.PLEIAD_CHROME_LINK })
  ? await holderLink({ dataDir: store.dataDir, root: BOOT_ENV.PLEIAD_RUNTIME_ROOT, key: BOOT_ENV.PLEIAD_RUNTIME_KEY ?? '', appVersion: APP_VERSION })
    .then(holder => { chromeHolder = holder; return holder; })
    .then(holder => openChromeLink({ holder, runtimeRoot: BOOT_ENV.PLEIAD_RUNTIME_ROOT, runtimeKey: BOOT_ENV.PLEIAD_RUNTIME_KEY ?? '', log: line => console.log(`  ${line}`),
      onGone: () => console.log('  chrome-link: the connection child went away; Chrome is reached from this process') }))
    .catch(error => { console.error('  chrome-link: not available:', String(error?.code ?? error?.message ?? error)); return null; })
  : null;
const chromeConnection = chromeOs
  ? createChromeConnection({ locate: chromeLocate, os: chromeOs, link: chromeLink, log: line => console.log(`  ${line}`),
    // Chrome の確認に自動で答える（設定には出さない。答えるのは人が許可した接続と確認なしの会話だけ）。前の版で明示して切っていた人（chromeAutoAllow が false）は今までどおり確認する
    autoAllow: async () => autoAllowOf(await store.getPrefs()) })
  : null;
// 人を待つ場面の台帳（接続の許可の案内・ログインなどの依頼。core/chrome/handoff.mjs）。待ちは askPermission の outlivesTurn で出す。
// control は第 6 段の core/chrome/control.mjs（{ state, onChange }）。中継の後に作られるので、下の chromeControl を作った所で useControl で差し込む
const chromeHandoffs = chromeConnection ? createChromeHandoffs({
  askPermission: request => askPermission(request),
  connection: chromeConnection,
  sessionBusy: id => sessionBusy(id),
  turnLive: id => liveTurn(id),
  // 人の「止める」・子の取り消しで待ちを片付ける合図。ターンが普通に終わっても abort されない（ターンの AbortController は中断のときだけ引く）
  turnSignal: id => runtime.turns.get(id)?.ac.signal,
  continueTurn: (sessionId, { kind, messageId }) => continueAfterHandoff(sessionId, kind, messageId),
  // 接続の案内の題は「{エージェント} が Chrome への接続の許可を待っています」（通知・一覧で、何を待っているかが分かるように）
  titleFor: ({ reason, message, sessionId }) => reason === 'connect' ? t('permission.browserHandoffConnect', { agent: runtime.turns.get(sessionId)?.backend.label ?? t('permission.agentFallback') }) : t('permission.browserHandoff', { message: handoffTitleLine(message) }),
  // 確認なし・制限なしのモード（範囲 full・自律 never。web/composer-controls.mjs の isDanger と同じ）の会話は、Pleiad の中の許可を飛ばす
  agentLabel: id => runtime.turns.get(id)?.backend.label ?? null,
  // 依頼を出した時点の AI のタブ（カードの tabId）と、決着でそのタブの固定を外す口。どちらも中継・映像の見張りが出来た後に呼ばれる
  agentTab: id => chromeRelay?.view.current(id) ?? null,
  settled: (id, { tabId }) => chromeScreencast?.releasePin(id, tabId).catch(() => {}),
  autoConsent: id => { const live = runtime.turns.get(id); if (!live) return false; const m = modePosition(live.backend.modes()?.[live.info.mode]); return m.scope === 'full' && m.autonomy === 'never'; },
  log: line => console.log(`  ${line}`),
}) : null;
// 会話の Chrome のプロフィール（core/chrome/profile-choice.mjs、第 10 段）。一覧は Local State の名前とフォルダー名だけ。Edge は接続ができるまで出さない。
// control は下で作る chromeControl（作る前には呼ばれない）。切り替えの行は recordChromeProfile
const chromeProfiles = chromeConnection ? createProfileChoice({
  list: () => listBrowserProfiles({ homes: chromeHomes(), connected: browser => browser === 'chrome' }),
  peek: id => store.peek(id),
  save: async (id, profile) => { await store.setSessionData(id, 'chromeProfile', profile); emitGlobal({ type: 'chromeProfile', sessionId: id, profile }); },
  getPrefs: () => store.getPrefs(),
  control: { state: id => chromeControl?.state(id) ?? null },
  handoffs: chromeHandoffs,
  operating: id => chromeRelay?.view.summary(id).operating === true,
  record: ({ sessionId, profile }) => recordChromeProfile(sessionId, profile),
  changed: () => chromeRelay?.touch(),
  log: line => console.log(`  ${line}`),
}) : null;
// 委譲の子のログイン待ちの束ね（askPermission）。束ねの鍵の材料は更新を越えて持ち越す（下の carryExtra）
const chromeLoginGroups = createChromeLoginGroups({ changed: () => chromeRelay?.touch() });
// 会話の Chrome の窓の使い回しと開き方（設定の chromeWindowReuse・chromeWindowBackground。core/chrome/window-reuse.mjs）
const CHROME_WINDOW_PREFS = new Set(['chromeWindowReuse', 'chromeWindowBackground']);
let chromeWindowReuse = resolveChromeWindowReuse((await store.getPrefs()).chromeWindowReuse);
let chromeWindowBackground = resolveChromeWindowBackground((await store.getPrefs()).chromeWindowBackground);
// エージェントのブラウザーは PC の Chrome の絞り込みの中継（core/chrome/relay.mjs）だけ。Electron の main がいるデスクトップ版だけで、確認は下の browserSiteApprovals
const chromeRelay = chromeConnection
  ? createChromeRelay({ connection: chromeConnection, os: chromeOs, locate: chromeLocate, authorize: (request, signal) => browserSiteApprovals(request, signal), deniedMessage: () => t('permission.browserSiteDenied'), log: line => console.log(`  ${line}`),
    profileFor: id => chromeProfiles?.profileFor(id) ?? null, profileUsed: (id, profile) => chromeProfiles?.used(id, profile),
    profileAllowed: key => chromeProfiles?.allows(key) ?? true,
    windowGroup: id => chromeWindowGroup(store.peek(id)?.bot, chromeWindowReuse), background: () => chromeWindowBackground,
    carryExtra: {
      snapshot: () => ({ profiles: chromeProfiles?.pending() ?? [], logins: chromeLoginGroups.snapshot() }),
      restore: extra => { chromeProfiles?.restorePending(extra.profiles); chromeLoginGroups.restore(extra.logins); },
    },
    handoff: chromeHandoffs, turnLive: id => liveTurn(id), turnSignal: id => runtime.turns.get(id)?.ac.signal, connectWaitText: id => agentT(runtime.turns.get(id)?.agentLocale ?? currentLocale(), 'browserBridge.connectWait'),
    downloadDeniedText: id => agentT(runtime.turns.get(id)?.agentLocale ?? currentLocale(), 'browserBridge.downloadDenied') })
  : null;
// 接続の子が預かっていた状態を受ける（端点・鍵・ポート・隠した窓の印）。前のサーバーの接続（確認待ちも）を引き継ぎ、以後の変化を預け直す
if (chromeLink && chromeRelay) {
  await chromeRelay.restore(chromeLink.welcome.carry, { staleSessions: chromeLink.welcome.sessions, invalid: chromeLink.welcome.carryInvalid === true }).catch(error => console.error('  chrome-link: restore failed:', String(error?.message ?? error)));
  await chromeConnection.adopt().catch(error => console.error('  chrome-link: adopt failed:', String(error?.message ?? error)));
  chromeRelay.onCarry((carry, options) => chromeLink.setCarry(carry, options));
  // 持ち越した窓のタブを、エージェントがつながる前に会話の範囲へ戻す（Chrome は発見中の接続へ既存のタブを送り直さない）
  await chromeRelay.rejoin().catch(error => console.error('  chrome-relay: rejoin failed:', String(error?.message ?? error)));
}
// 隠した窓は main の層（desktop/chrome-os）が引き継ぐ。層が戻ったら（main の入れ替わり後を含む）記録を作り直す。引き継げなかった窓は CDP で閉じる
if (chromeRelay && chromeOs) {
  const readoptChromeWindows = () => { void chromeRelay.readopt().catch(error => console.error('  chrome-windows: readopt failed:', String(error?.message ?? error))); };
  chromeOs.onReady(readoptChromeWindows);
  if (chromeOs.capabilities().supported) readoptChromeWindows();
}
// 会話の Chrome の窓の映像（右パネルの「Chrome の窓」。ホストの画面もリモートの端末も見られる。見るだけ。core/chrome/screencast.mjs）。
// WS のコマンドは args.source === 'chrome' のものだけを受ける（core/browser-screencast.mjs の screencastCommand）
const chromeScreencast = chromeRelay ? createChromeScreencast({ host: chromeRelay.view, relay: chromeRelay, log: line => console.log(`  ${line}`) }) : null;
const chromeScreencastHub = chromeScreencast ? createScreencastHub({ bridge: chromeScreencast, source: 'chrome' }) : null;
// エージェントの Chrome の窓の止める・引き継ぐ・戻す（core/chrome/control.mjs）。戻したときの会話の行は recordChromeHandover
const chromeControl = chromeRelay ? createChromeControl({ relay: chromeRelay, os: chromeOs, capture: chromeScreencast, log: line => console.log(`  ${line}`), record: ({ sessionId, seconds }) => recordChromeHandover(sessionId, seconds) }) : null;
let chromeIdleMs = resolveChromeIdleMs((await store.getPrefs()).chromeIdleCloseMinutes);
const chromeWindowCloser = chromeRelay ? createChromeWindowCloser({ relay: chromeRelay, screencast: chromeScreencast, handoffs: chromeHandoffs,
  dataDir: store.dataDir, record: recordChromeWindowClose, log: line => console.log(`  ${line}`), idleMs: () => chromeIdleMs }) : null;
// 人への依頼のカードは、この引き継ぐ・戻すの変化で「あなたが操作中」になり、戻したときに決着する
chromeHandoffs?.useControl(chromeControl);
// 端末・映像から人が持ったタブも、hand_to_user の「あなたが操作中」と「Claude に戻す」の決着に使う
if (chromeRelay) chromeHandoffs?.useHolders({
  held: sessionId => chromeRelay.unify.tabHolder.held(sessionId),
  onChange: fn => chromeRelay.onTabEvent((type, payload) => { if (type === 'tab:holder') fn(payload?.sessionId); }),
});
// 操作の前の門（core/chrome/tab-holder.mjs）が、hand_to_user の頼みの最中かを読めるように渡す（既定の門は使わない）
chromeRelay?.unify.tabHolder.attach?.({ handoffs: chromeHandoffs });
// 会話の端点を出す口（ターンの開始・新しい会話の id の付け替え・ターンの終わり・会話の削除）。Chrome の中継があるホスト（デスクトップ版）だけ。Windows 以外（unsupported）では渡さない（下の browserEnv）
const agentBrowserEndpoints = chromeRelay ? chromeRelayBrowser(chromeRelay, { dataDir: store.dataDir }) : null;
// その会話の agent-browser の置き場を今は触れないか: ターンが走っている（ID 確定前の id も）・中継でターンの印が付いている・人が引き継いでいる
const agentBrowserBusy = id => [...runtime.turns.values()].some(turn => turn.key === id || turn.browserRelayId === id || turn.info?.sessionId === id)
  || Boolean(chromeRelay?.state?.(id)?.turn || chromeRelay?.state?.(id)?.paused);
// 長く使われていない会話の Chrome の窓を閉じる（設定の chromeIdleCloseMinutes。既定 24 時間、0 で無効）。閉じた行と静止画は close_browser_window と同じ道。
// 1 分ごとに見る。ターンの実行・人の引き継ぎ・人への依頼の待ち（close-window.mjs が見る）と、更新の途中（OS の層が pending）は触らない。
// タイマーはプロセスを生かさない（unref）。無停止の更新で手を離すときは release で止める
const sweepChromeIdleWindows = () => chromeWindowCloser?.sweepIdle({
  isLive: id => agentBrowserBusy(id) || chromeOs?.capabilities?.().reason === 'pending',
}).catch(error => console.error('  chrome-close: idle sweep failed:', String(error?.message ?? error)));
const chromeIdleTimer = chromeWindowCloser ? setInterval(() => { void sweepChromeIdleWindows(); }, 60_000) : null;
chromeIdleTimer?.unref?.();
// A nested server may inherit another conversation's shell environment; only this process's bridge can issue browser access.
delete process.env.AGENT_BROWSER_CONFIG;
delete process.env.AGENT_BROWSER_SESSION;
// 会話のシェルで pleiad CLI を使えるよう、起動口（bin/）を PATH の先頭に足す。エージェントのプロセスと `!` の行はこの env を継ぐ
addCliToPath(process.env);
// このサーバーが起動した時刻。ready で配る。画面は、これより前の更新による中断だけを「更新の後」とみなす（web/interrupt.mjs の updateInterrupted）
const SERVER_STARTED_AT = Date.now();
/** 画面から届いた、人の最後の操作の時刻（app.userActive）。一度も届いていなければ null。保存しない（再起動の間の時計はランナーが持つ） */
let lastUserActiveAt = null;
const WEB = process.env.PLEIAD_WEB_DIR
  ? path.resolve(process.env.PLEIAD_WEB_DIR) : path.join(HERE, "..", "web");
// 画面の言語（設定値と解決後）。起動時と設定を変えたときに決め直す。ready と prefs イベントで配る。
// main が渡した OS の言語（PLEIAD_SYSTEM_LOCALE）は process.env から外したので、写しを重ねて見る
const localeEnv = () => ({ ...process.env, ...BOOT_ENV });
let locale = localeInfo(await store.getPrefs(), localeEnv());
setLocale(locale.lang);
let compactionSettings;
try {
  compactionSettings = normalizeCompactionSettings((await store.getPrefs()).autoCompaction ?? {});
} catch (err) {
  console.error('  自動圧縮の保存済み設定が不正です。既定値に戻します:', String(err?.message ?? err));
  compactionSettings = normalizeCompactionSettings();
  // 直すのは入切だけ。前の版が書いた数・知らない欄は残す（前の版へ戻したときに効くように）
  await store.setPref('autoCompaction', compactionForSave((await store.getPrefs()).autoCompaction, compactionSettings)).catch(saveError => {   // ops-allow-setpref: 起動時に壊れた保存値を既定へ戻す（設定の一覧が読む前）
    console.error('  自動圧縮の既定値を保存できませんでした:', String(saveError?.message ?? saveError));
  });
}
// 委譲の子の固定の部分（最初のリクエストの文脈）の直近の値。子の最初のターンの自動圧縮の閾値を見積もる
const contextBases = createContextBases({ file: path.join(store.dataDir, 'context-bases.json') });
await contextBases.load();

import { installation, cliCommand, claudeExecutable, inspectCodexCli, probeCodexExecutable, sameExecutablePath } from "./cli-installation.mjs";
import { createClaudeLogin } from './claude-login.mjs';
import { createShellRuns, shellMode } from './shell-runs.mjs';
import { createSessionCommands } from './session-commands.mjs';
import { createShellBridge, SHELL_MCP_PATH } from './shell-bridge.mjs';
import { createShellHolder } from './shell-held.mjs';
import { createPleiadShellHolder } from './pleiad-shell-held.mjs';
import { createHostSessionSearch } from './session-search-host.mjs';
import { INDEX_FILE as SEARCH_INDEX_FILE } from './session-search-index.mjs';
import { taskStop, toolStop, backgroundStop, approvalStop, waitStop, interruptionNote, heldNoticeNote, settingsResumePrompt } from './interrupt-stops.mjs';
import { splitLeadingNotes, stripMetaLeadingNotes } from './system-messages.mjs';
import { stoppedDescendants as stoppedDescendantsOf, hasLiveChildren as hasLiveChildrenOf, taskRowsUnder, LIVE_TASK } from './task-stop-scope.mjs';
import { createBotHost } from './bots-host.mjs';
import { THREAD_STREAM_EVENTS, threadStreamSnapshot } from './bots/thread-stream.mjs';
import { channelEventRows, HIDDEN_BOT_KINDS, POSTING_BOT_KINDS, innerEnvelope, turnContextEnvelope, isInternalConversationMeta, isChannelThreadConversation, channelMuted } from './channels/types.mjs';
import { executionBudget, budgetLine, elapsedLine } from './execution-budget.mjs';
import { textForTitleModel } from './prompt-title.mjs';
import { TITLE_SCHEMA, parseTitleReply } from './title-pick.mjs';
import { createInternalCalls, INTERNAL_UNAVAILABLE } from './internal-call.mjs';
import { internalConversationOwner, isInternalSessionId } from './internal-conversation.mjs';
import { conversationBackend, nativeOwnerIndex, conversationWorkspaceAccess, conversationWorkspaceId, conversationWorkspaceLookup } from './conversations.mjs';
import { capabilityValue } from './backends/capability-marks.mjs';
import { startBrowserUnifyListeners } from './browser-unify-listeners.mjs';
import { createBrowserUnifyWs, isBrowserUnifyCommand } from './browser-unify-ws.mjs';
import { createPagesRoutes } from './pages-routes.mjs';
import { createPageRequests } from './page-requests.mjs';
import { createPageTickets } from './page-tickets.mjs';
import { createIsolatedRoutes } from './isolated-routes.mjs';
import { createHtmlKeys } from './html-keys.mjs';
import { loadPageSecrets, movedPageUrl } from './isolated-origins.mjs';
import { createPageWatch } from './page-watch.mjs';
import { PAGES_PATH, mainCookieOk, pageRequestOk, pagesCookie } from './page-auth.mjs';
import { makeWorkspaceDataHttp, WORKSPACE_DATA_PATH } from './workspace-data/http.mjs';
import { openWorkspaceStore } from './workspace-data/index.mjs';
import { createPageMoves } from './plus/page-moves.mjs';
import { COMMON_HEADERS, sendStatus } from './page-listener.mjs';

// /tool-input の返事（数 MiB の入力）を縮める
const gzipAsync = promisify(gzipCallback);
const TOKEN = BOOT_ENV.PLEIAD_TOKEN ?? crypto.randomBytes(16).toString("hex");

const NL = String.fromCharCode(10);
const switching = new Set();
const switchingReasons = new Map();
function markSwitching(sessionId, reason = 'switching') {
  if (!sessionId) return;
  switching.add(sessionId);
  switchingReasons.set(sessionId, reason);
}
function unmarkSwitching(sessionId) {
  switching.delete(sessionId);
  switchingReasons.delete(sessionId);
}
// 会話ごとの最後の自動圧縮の区切り（効果の分からない連続した自動圧縮を 1 つに畳む。2026-10-24）
const lastAutoCompaction = new Map();
const forking = new Set(); // Separate ownership: a running turn retains its own lock.
const settingsWrites = new Map();
const COOKIE_NAME = MAIN_COOKIE_NAME;
// ページからの頼みの検査と、テーマ・言語のページへの知らせ。下で作る（savePref が先に呼ばれても困らないよう let で置く）
let pageRequests = null;
// 既定のブラウザーでフォルダーのページを開くときの 1 回だけの入場券（core/page-tickets.mjs）
const pageTickets = createPageTickets();
// 可視化の束（相対の資源を含めて隔離の origin で配る）を置くデータの置き場
const VIZ_BUNDLE_DIR = store.dataDir;
// 人間が渡したファイルの置き場。作業ディレクトリを汚さないよう外に出す
const UPLOAD_DIR = path.join(store.dataDir, "uploads");
// 閉じた Chrome の窓の静止画は持ち主の会話を見ている要求にだけ見せる（guard。要求の sessionId が持ち主）。ここは持ち主を名乗らない口の分で、断る
const windowShotDenied = () => new PreviewError('protected-data', t('filePreview.windowShot'));
// 審査モードは作業フォルダーの中だけ読める（confine。core/file-preview.mjs）
const fileAccessFor = sessionId => ({ dataDir: store.dataDir, uploadDir: UPLOAD_DIR, guard: windowShotGuard({ uploadDir: UPLOAD_DIR, sessionId, deny: windowShotDenied }), ...(isReviewMode() ? { confine: reviewWorkDir() } : {}) });
const fileAccess = fileAccessFor(null);
// 1 件の添付の上限。提示の原本と同じ 500,000,000 バイト（ちょうどは通す。core/present-file.mjs）。
// 中身は断片（512 KiB の base64）で送る（attachStart / attachChunk / attachFinish）。
// 1 通の WS で丸ごと送ると ws の既定の maxPayload（100 MiB）・リモートの 64 MiB の上限を超え、
// 端末内プロキシ・中継・このサーバーのどこでも丸ごと抱えることになるため
const ATTACH_MAX_BYTES = PRESENT_MAX_BYTES;
// 中身を 1 通で送る古い口（attachFile）の上限。今の画面は使わない（古い画面・テストのため残す）
const ATTACH_INLINE_MAX = 8 * 1024 * 1024;
// 会話に載せる文字のファイルの先頭（字数）。読むのはその分のバイトだけ（大きなファイルを丸ごと読まない）
const PRESENT_TEXT_CHARS = 20000;
// 断片で送る添付の置き場の途中のもの（<UPLOAD_DIR>/.partial）。手元のフォルダーを送る口と同じ仕組みを、1 ファイル・添付の置き場で使う
const attachUploads = createFolderUploads({ root: UPLOAD_DIR, limits: { files: 1, fileBytes: ATTACH_MAX_BYTES, totalBytes: ATTACH_MAX_BYTES } });
const attachPending = new Map();   // uploadId -> { file: 置き場の中の最終のパス, mime }
// 手元のフォルダーを送る口（upload* コマンド、docs/specs/remote-relay.md）。置き場の既定は ~/Pleiad/uploads（作業フォルダーになるので見える場所）。
// 7 日触られていない途中のものは起動時と 1 日ごとに捨てる
const folderUploads = createFolderUploads({ root: process.env.PLEIAD_FOLDER_UPLOADS || undefined });
folderUploads.sweep().catch(() => {});
attachUploads.sweep().catch(() => {});
setInterval(() => { folderUploads.sweep().catch(() => {}); attachUploads.sweep().catch(() => {}); }, 24 * 60 * 60_000).unref();

/**
 * 下書きに載せる「編集中」の状態（入力欄の「編集して再送信」。web/composer/edit-mode.mjs の snapshot）。
 * 形だけ確かめて残す: 元の発言の id・時刻・引用、編集を始めたときの本文と添付のパス、脇に取った書きかけ。壊れていたら捨てる
 */
function sanitizeDraftEdit(edit) {
  if (!edit || typeof edit !== "object" || typeof edit.id !== "string" || !edit.id || edit.id.length > 256) return null;
  const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
  const files = (list) => (Array.isArray(list) ? list : []).slice(0, 1000).map(a => ({ name: str(a?.name, 4096), path: str(a?.path, 8192), kind: str(a?.kind, 32) || "file", mime: str(a?.mime, 256),
    ...(a?.from === "host" || a?.from === "device" ? { from: a.from } : {}), ...(Number.isFinite(a?.size) && a.size >= 0 ? { size: a.size } : {}) }));
  const editing = normalizeEditingState(edit.stash?.text, edit.stash?.editing);
  return {
    v: 1, id: edit.id, time: str(edit.time, 64), quote: str(edit.quote, 400),
    base: { text: str(edit.base?.text, 2_000_000), paths: (Array.isArray(edit.base?.paths) ? edit.base.paths : []).slice(0, 1000).map(x => str(x, 8192)) },
    stash: { text: str(edit.stash?.text, 2_000_000), attached: files(edit.stash?.attached), ...(editing ? { editing } : {}) },
  };
}

/** 添付を置く場所。名前は信用せず区切り文字を落とす。id の形はエージェントごとに違うので、形で弾かずパスに使えない字を潰す */
function attachTarget(sessionId, name) {
  const safe = String(name ?? "file").replace(/[^\p{L}\p{N}._-]/gu, "_").slice(-80).replace(/[. ]+$/, "_") || "file";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const bucket = sessionId ? String(sessionId).replace(/[^A-Za-z0-9._-]/g, "_").replace(/[. ]+$/, "_").slice(0, 200) : "_new";
  return { bucket, dir: path.join(UPLOAD_DIR, bucket), rel: `${stamp}_${safe}` };
}
// 貼り付けた HTML の画像を取りに行く口（core/image-import.mjs）。置き場と名前の決め方は添付と同じ。
// 本番では公開アドレスの https だけ。テスト専用の緩め: バックエンドが fake だけのときに限り、PLEIAD_TEST_IMAGE_IMPORT_ORIGIN=<http://127.0.0.1:ポート>
// （ホストがループバックのものだけ有効）を渡すと、検査をやめ、どの https の URL も、パスと問い合わせだけを残してそのテスト用サーバーへ向ける
// （本物の外へは出ない。ブラウザーでの確認用。testImportOrigin）
const imageImportTestOrigin = testImportOrigin();
const imageImporter = createImageImporter({
  target: (sessionId, name) => attachTarget(sessionId, name),
  ...(imageImportTestOrigin ? {
    guard: createUrlGuard({ serverUrl: "http://127.0.0.1" }),
    fetchFn: (url, init) => { const u = new URL(url); return pinnedFetch(new URL(`${u.pathname}${u.search}`, imageImportTestOrigin), init); },
  } : {}),
});
const IMAGE_MIME = /^image\//;
// Native sessions opened outside this host may not have sidecar metadata yet.
const workspaceRoots = new Set([process.cwd()]);
const contextSettings = createContextSettings(store.dataDir);
// 外部の設定ファイル（~/.claude・~/.codex など）の自動の検出は、新しく入れた人では行わない。今までの利用者は、探していた読み込み元を
// 設定ファイルに書き残して同じに動かす（黙って外れない。設定で外せる）。1 回きり（prefs.json の印）。書けなければ印を立てず、次の起動でやり直す
try {
  if (!((await store.getPrefs()).migrations ?? []).includes(PLUGIN_SOURCES)) {
    const pinned = usedBefore ? await contextSettings.pinDetection() : false;
    await store.migratePrefs((prefs) => pluginSourcesOnce(prefs, { pinned }));
    if (pinned) console.log(`  ${t('data.pluginSourcesPinned')}`);
  }
} catch (e) { console.error(`  ${t('data.pluginSourcesFailed')}`, String(e?.message ?? e)); }
const contextAgents = createContextAgents(store.dataDir);
// 外部 MCP の行のスイッチでオフにする前の組（context-mcp-was.json。覚えだけで、設定ではない）
const mcpWas = createMcpWas(store.dataDir);
// 担当が Pleiad の外部 MCP。登録は Pleiad 自身の設定（エージェントの設定ファイルは書き換えない）、秘密は safeStorage で暗号化して置く
// 暗号器は 1 つを使い回す（main の口の応答は id で引くので、2 つ作ると同じ id を取り合う）
const secretCipher = defaultCipher();
const mcpSecrets = createSecretStore({ file: path.join(store.dataDir, 'mcp-secrets.json'), cipher: secretCipher });
const plyMcp = createPleiadMcp({ dataDir: store.dataDir, secrets: mcpSecrets });
// 暗号化できる起動（Pleiad デスクトップ）になったら、平文で残っている秘密を暗号化し直す（ロックの中で。npm start では何もしない）
mcpSecrets.migrate().catch(() => {});
// Claude のアカウント（会話ごとに選ぶ。アカウントごとの専用フォルダの claude.ai のログイン。core/claude-accounts.mjs）
// 子の claude CLI の起動の形（ログインとアカウントの削除の logout で同じものを使う）
const claudeBackendId = 'claude'; // 既存のアカウント・ログイン API は Claude 専用
const claudeCliCommand = () => backendAllowed(claudeBackendId) ? cliCommand(claudeBackendId) : null;
const claudeAccounts = createClaudeAccounts({ dataDir: store.dataDir,
  // macOS だけ、アカウントを消す前に同じ CLAUDE_CONFIG_DIR で claude auth logout を呼ぶ（ほかの OS は何もしない）
  logout: dir => logoutClaudeOwnDir(dir, { command: claudeCliCommand }) });
// 登録アカウントの会話を専用フォルダで起動する入口。コネクターのオン・オフに関係なく認証側を通り、オフは claude.ai のコネクターを出さない。
// 認証側のファクトリーは I/O もタイマーも持たない。トークンは持ち出さず、更新は CLI が自分で行う
const claudeAccountConnectors = createClaudeConnectorsWiring({
  dataDir: store.dataDir,
  accounts: claudeAccounts,
  versions: async () => {
    let exe = null;
    try { exe = claudeExecutable(); } catch { /* 入っていない。版は null になり、オンは止まる */ }
    return { cli: exe ? await cliVersion(exe) : null, sdk: claudeSdkVersion() };
  },
  // 試験用: PLEIAD_FAKE_OWN_DIR_LOGIN=file は、macOS でもキーチェーンを見ず、専用フォルダの .credentials.json の有無でログインを見る
  // （CI の Mac には本物のログインが無い。キーチェーンの扱いそのものは claude-own-dir・claude-connectors-auth の偽の security で確かめる）
  ...(process.env.PLEIAD_FAKE_OWN_DIR_LOGIN === 'file' ? { loginPresent: dir => claudeLoginPresent(dir, { platform: 'linux' }) } : {}),
});
const claudeConnectorsCache = createClaudeConnectorsCache({ dataDir: store.dataDir });
async function markConnectorsLoginExpired(accountId, reason) {
  // macOS で項目が有るのに断られたのは、鍵束を開けなかった（ロック中など）だけ。期限切れの印は付けない
  if (await macKeychainAuthFailure(claudeAccounts.usageDir(accountId)).catch(() => null) === 'keychain') return;
  const result = await claudeAccounts.markUsageExpired(accountId, reason).catch(() => null);
  if (result?.changed) emitGlobal({ type: 'claudeAccountsChanged', sessionId: null });
}
// そのアカウントのログインで会話が通った = ログインは生きている。期限切れの印（pleiad-usage-expired.json と前の版の ply-usage-expired.json）を外す
async function clearConnectorsLoginExpired(accountId) {
  const result = await claudeAccounts.clearUsageExpired(accountId).catch(() => null);
  if (result?.changed) emitGlobal({ type: 'claudeAccountsChanged', sessionId: null });
}
const tokenAccountBackend = () => listBackends().find(b => accountKind(b) === 'token') ?? null;

// アカウントの認可を Pleiad から行う（疑似端末で claude auth login を、そのアカウントの専用フォルダで回す。core/claude-login.mjs）。
// 新しいアカウントは id を先に決め、ログインが済んだときだけ登録する（取り消し・失敗では専用フォルダごと消す）
const claudeLogin = createClaudeLogin({
  command: claudeCliCommand,
  emit: event => emitGlobal({ ...event, sessionId: null }),
  usageDir: id => claudeAccounts.usageDir(id),
  newAccountId,
  markUsageLogin: async (id, created) => {
    if (created) await claudeAccounts.add({ id, name: created.name });
    else await claudeAccounts.markUsageLogin(id);
    await claudeConnectorsCache.remove(id).catch(() => {});
    tokenAccountBackend()?.invalidateModels?.(id);
    refreshClaudeAccountCatalog(id, { warm: true });
    quotaStore.invalidate();
    emitGlobal({ type: 'claudeAccountsChanged', sessionId: null });
  },
  discardNew: id => claudeAccounts.discard(id),
  // デスクトップ版は main に頼んで既定のブラウザーで開く（main が居ない間は OS に直に頼む。npm start では画面のリンクから開く）
  openExternal,
});
onExit(() => claudeLogin.cancelAll());
// Claude 以外のエージェントのアカウント（capabilities.accounts が 'agent'。、core/agent-accounts.mjs）。資格情報はエージェントが決めた形で暗号化してしまう
const agentAccountSecrets = createSecretStore({ file: path.join(store.dataDir, 'agent-account-secrets.json'), cipher: secretCipher });
agentAccountSecrets.migrate().catch(() => {});
const agentAccounts = createAgentAccounts({ dataDir: store.dataDir, secrets: agentAccountSecrets });
const accountManager = createAgentAccountManager({ accounts: agentAccounts, getBackend, emit: emitGlobal,
  invalidate: () => { quotaStore.invalidate(); routingUsage?.refresh().catch(() => {}); }, openExternal,
  removed: id => dropAccountCandidates(id) });
onExit(() => accountManager.cancelAll());
/** アカウントの持ち方（capabilities.accounts）。false・'token'（Claude の台帳。core/claude-accounts.mjs）・'agent'（core/agent-accounts.mjs） */
const accountKind = backend => backend?.capabilities?.accounts || false;
/**
 * エージェントのアカウントの一覧（画面・委譲・使用量の共通の形）。ready はその会話で走らせられるか
 * （Claude は専用フォルダのログインが済んだ、ほかはログインして資格情報をしまった）
 */
async function accountRows(backend) {
  const kind = accountKind(backend);
  if (kind === 'token') {
    const { accounts } = await claudeAccounts.list();
    return Promise.all(accounts.map(async a => ({
      id: a.id, name: a.name, ready: Boolean(a.usageLogin),
    })));
  }
  if (kind === 'agent') return (await agentAccounts.list(backend.id)).map(a => ({ id: a.id, name: a.name, ready: a.hasCredential }));
  return [];
}
/** そのエージェントに登録したアカウントか */
async function accountHas(backend, id) {
  const kind = accountKind(backend);
  if (kind === 'token') return claudeAccounts.has(id);
  if (kind === 'agent') return agentAccounts.has(backend.id, id);
  return false;
}
/**
 * 会話で使うアカウントを引く（runTurn が渡す）。'' はログイン中のアカウント（null）。会話の欄（claudeAccount。名前は歴史的）には
 * ほかのエージェントのアカウントの id も入りうる（会話のエージェントを替えた）。そのときはこのエージェントのログイン中のアカウントで走らせる。
 * 消したアカウントの id は投げる（黙ってログイン中のアカウントへ落とさない）
 */
/** 新しい会話の既定のアカウント（人が最後に選んだもの。エージェントごと。Claude は前からの prefs の claudeAccount も読む） */
async function defaultAccount(backendId) {
  const prefs = await store.getPrefs();
  return prefs.backends?.[backendId]?.account ?? (accountKind(getBackend(backendId)) === 'token' ? prefs.claudeAccount : null) ?? '';
}
/** 人が選んだアカウントを、そのエージェントの新しい会話の既定にする */
async function rememberAccount(backendId, id) {
  await savePref('account', id || null, backendId);
  if (accountKind(getBackend(backendId)) === 'token') await savePref('claudeAccount', id || null);
}
async function accountResolve(backend, id) {
  const kind = accountKind(backend);
  if (!id || !kind) return null;
  if (kind === 'token') {
    if (await agentAccounts.get(id)) return null;
    // 登録したアカウントの専用フォルダの認証。コネクターのオン・オフは認証の中で分ける
    return claudeAccountConnectors.resolve(id);
  }
  return agentAccounts.resolve(backend.id, id, { known: other => claudeAccounts.has(other) });
}
/**
 * そのアカウントで束縛したバックエンド。ログイン中（''）・アカウントを持たないエージェントはそのまま。
 * アカウントを引けない（消した・トークンが無い）ときは、ログイン中や別のアカウントの一覧へ落とさず、使えないバックエンドを返す
 * （accountUnavailableBackend。保存済みの会話は読め、一覧・ターンは引けなかった理由で断る）。会話・bot・心拍・委譲の設定が同じ道を通る
 */
async function scopedOrUnavailable(backend, accountId) {
  if (!accountId || !accountKind(backend)) return backend;
  try {
    const account = await accountResolve(backend, accountId);
    return account ? await backendForAccount(backend, account) : backend;
  } catch (error) {
    return accountUnavailableBackend(backend, error);
  }
}
async function resolveBackendForSession(sessionId) {
  const b = await rawBackendForSession(sessionId);
  if (!accountKind(b)) return b;
  const meta = await store.get(sessionId);
  if (meta.compatEndpoint) return b;
  return scopedOrUnavailable(b, meta.claudeAccount ?? '');
}
/** 起動時・SDK 取得後のモデル一覧の先読み。トークン別のエージェントはログイン中＋登録済みの使えるアカウントを順に引く */
function warmBackendModels(b, cwd = os.homedir()) {
  if (!b?.warmModels || !installation(b.id).installed) return Promise.resolve();
  return (async () => {
    await b.warmModels(cwd).catch(() => {});
    if (accountKind(b) !== 'token') return;
    const rows = await accountRows(b).catch(() => []);
    for (const row of rows) {
      if (!row.ready) continue;
      try {
        const account = await accountResolve(b, row.id);
        if (!account) continue;
        const scoped = await backendForAccount(b, account);
        await scoped.warmModels?.(cwd);
      } catch { /* 取れないアカウントは次へ */ }
    }
  })();
}
/**
 * 起動時・SDK 取得後の先読みのあとで、使用量の取り置き（設定の「一覧に見当たらない」の判定）を取り直す。
 * アカウントごとに一覧を持つエージェントは、判定が手元の一覧だけで答える（一覧の CLI を起こさない）ので、一覧が揃ってから見直す
 */
function warmCatalogs(b) {
  return warmBackendModels(b, os.homedir())
    .then(() => { if (accountKind(b) === 'token' && routingSettingsCache.enabled && ROUTING_USAGE_AUTO) return routingUsage.refresh(); })
    .catch(() => {});
}
/**
 * トークン別のアカウント（capabilities.accounts が 'token'）の一覧の記憶を、そのアカウントの分だけ捨てる（追加・トークンの差し替え・削除）。
 * warm なら引き直して使用量の判定も更新する（削除では引き直さない）。対象はエージェントの印から選ぶ（id は書かない）
 */
function refreshClaudeAccountCatalog(accountId, { warm = false } = {}) {
  for (const b of listBackends()) {
    if (accountKind(b) !== 'token') continue;
    b.invalidateModels?.(accountId);
    if (!warm || !ROUTING_USAGE_AUTO || !b.warmModels || !installation(b.id).installed) continue;
    accountResolve(b, accountId)
      .then(acct => acct && backendForAccount(b, acct))
      .then(scoped => scoped?.warmModels?.(os.homedir()))
      .then(() => { if (routingSettingsCache.enabled) return routingUsage.refresh(); })
      .catch(() => {});
  }
}
// 一覧が手元に入った・変わったとき（画面の要求が先に着いて固定の一覧を答えたあと、本物の一覧が取れたとき）に画面へ知らせる。
// 画面は固定の一覧を持ち続けず、同じ取り直し（claudeAccountsChanged）で引き直す。知らせる口を持つのはトークン別のエージェント
for (const b of listBackends()) {
  if (accountKind(b) === 'token') b.onModelsChanged?.(() => emitGlobal({ type: 'claudeAccountsChanged', sessionId: null }));
}
// 互換の接続先（Claude Code の Anthropic 互換 / Codex の Responses 互換。会話ごとに選ぶ。core/compat-endpoints.mjs）。
// キーは Claude のアカウント・MCP と同じ暗号化の置き場。前の起動で消し損ねたフラグ設定のファイル（キーを含む）は起動時に片付ける
const compatSecrets = createSecretStore({ file: path.join(store.dataDir, 'compat-endpoint-secrets.json'), cipher: secretCipher });
compatSecrets.migrate().catch(() => {});
// API キーの置き場（設定 › API キー。core/api-keys.mjs）。接続先・委譲先の自動選択に使うキーはここに 1 回だけ登録し、使う側は選ぶだけにする。
// 古い置き場からも登録済みのキーを引き継ぐ。
const voiceSecrets = createSecretStore({ file: path.join(store.dataDir, 'voice-secrets.json'), cipher: secretCipher });
voiceSecrets.migrate().catch(() => {});
const apiKeySecrets = createSecretStore({ file: path.join(store.dataDir, 'api-key-secrets.json'), cipher: secretCipher });
apiKeySecrets.migrate().catch(() => {});
// Plus のモデルの券の口はターンの配線の所で作る。API キーの口からは遅れて参照する（起動中は null）
let pleiadAgentPlus = null;
const apiKeys = createApiKeys({
  dataDir: store.dataDir, secrets: apiKeySecrets, legacy: { compat: compatSecrets, voice: voiceSecrets }, endpoints: () => compatEndpoints,
  // 仮想のキー「Pleiad Plus」。plusConfig・plusSession は下で作るので遅れて結ぶ
  plus: { apiBase: () => plusConfig.apiBase, session: () => plusSession, model: () => pleiadAgentPlus, version: () => APP_VERSION },
  log: (line, fields) => console.log(`  ${line}${fields ? ` ${JSON.stringify(fields)}` : ''}`),
  onChange: change => apiKeysChanged(change),
});
const compatEndpoints = createCompatEndpoints({ dataDir: store.dataDir, secrets: compatSecrets, apiKeys, managed: Boolean(managedBackendIds) });
// 秘密情報と変数（設定 › 秘密情報と変数。core/secrets.mjs）。登録しただけでは渡さず、使い道（環境変数・サイトでの入力）を選んだものだけを使う。
// 値は secret-values.json（API キー・MCP と同じ暗号化）。API キーの使い道（環境変数）も台帳の keyUses に id で持つ
const secretValueStore = createSecretStore({ file: path.join(store.dataDir, 'secret-values.json'), cipher: secretCipher });
secretValueStore.migrate().catch(() => {});
// secretsGen は秘密情報・変数・API キーの使い道が変わるたびに増える世代（readSecretsEnvIfChanged）
let secretsRefresh = Promise.resolve(), secretsTurnsReady = false, secretsGen = 0;
// 渡す場所の判定（envFor）はターン・シェルのコマンドのたびに走る。cwd のリポジトリは短い間だけ覚え、そのたびに git を起こさない（core/repo-root-memo.mjs）
const repoRootMemo = createRepoRootMemo({ lookup: cwd => gitInfo.repoInfo(cwd) });
const secrets = createSecrets({
  dataDir: store.dataDir, values: secretValueStore, apiKeys: () => apiKeys,
  // worktree（<リポジトリ>.pleiad/… など）の会話も、元のリポジトリのフォルダーの使い道を引く
  repoRoot: cwd => repoRootMemo.root(cwd),
  // アカウントの層の台帳を結ぶ Plus のアカウント（plusSession は後で作る。呼ぶのは起動の後）
  accountUid: () => plusSession.snapshot?.()?.account?.uid ?? null,
  log: (line, fields) => console.log(`  ${line}${fields ? ` ${JSON.stringify(fields)}` : ''}`),
  onChange: change => secretsChanged(change),
});
// アカウントの層を人が変えた知らせ（Plus の同期が 5 秒まとめて上げる）。同期で受けた変更・使った記録は知らせない
const accountSecretsListeners = new Set();
// 伏せる値の一覧は変わるたびに読み直す（送る口は待てない）。伏せる口（secretMasker・secretStream）はファイルの頭で作る
let maskRefresh = Promise.resolve();
function refreshSecretMask() {
  maskRefresh = maskRefresh.then(() => secrets.maskValues()).then(values => {
    secretMasker.set(values);
    waitingInputs = new WeakMap();
  }).catch(e => console.error('  secrets: 伏せる値を読めなかった:', String(e?.code ?? e?.message ?? e)));
  return maskRefresh;
}
secrets.init().then(refreshSecretMask).catch(() => {});
// 古い置き場から API キーへの移行（冪等。暗号化された古いキーを読めない起動では保留して、古い置き場を読み続ける）。
// 起動は待たない（暗号器は main がつながるまで答えないことがある。使う側は apiKeys の中で移行の終わりを待つ）
apiKeys.init().catch(() => {});
// 通話の聞き取りと読み上げはホスト PC で行う。
// 音声は /voice-ws（バイナリ）で受け渡し、読み上げは emitGlobal の text.delta から作る
// チャンネルの通話（C1。core/call/、docs/specs/host.md）の部屋。合図は /ws の invoke（call.*）で受け、宛先の接続だけへ書く。
// 接続ごとの ID（/ws の接続 1 本に 1 つ）→ その接続。今のスレッドの通話・チャットの通話（/voice-ws）とは別のもの
const callSockets = new Map();
const callScreens = new Map();
let calls;
const callRoutes = createCallRoutes({ apiKeys, plusKeyInfo, changed() {
  void calls?.refreshReplies();
  emitGlobal({ type: 'apiKeysChanged', sessionId: null });
} });
function callActor(scope, connId, workspaceId, connected) {
  const owner = !isNonOwnerScope(scope);
  const uid = owner ? hostOwnerUid() : actorOf(scope)?.actorUid;
  return { authenticated: owner || !!uid, uid, owner, workspaceId, connId, connected, actorProofRef: owner ? undefined : actorOf(scope)?.actorProofRef };
}
const callRecords = createCallRecords({
  file: path.join(store.dataDir, 'call-records.json'),
});
const sharedHostCloud = BOOT_ENV.PLEIAD_KIND === 'cloud';
const voiceHost = createVoiceHost({
  cloud: sharedHostCloud ? () => pleiadAgentPlus : null,
  callTranscript: { open: (...args) => calls.transcript.open(...args) },
  summaryHost: {
    get botSlots() { return botSlots; },
    internalCall: args => internalCalls.call(args),
    label: id => getBackend(id)?.label ?? id,
    candidates: summaryCandidates,
    resolve: resolveSummaryTarget,
  },
  dataDir: store.dataDir,
  getPrefs: () => store.getPrefs(), uiLang: () => currentLocale(), t,
  // bot の会話が属するスレッド（チャンネルの通話の書き起こしのスレッドで、読み上げる bot の会話を決める）
  resolveThread: async (sessionId) => {
    const bot = (await store.get(sessionId).catch(() => null))?.bot;
    return isChannelThreadConversation(bot) ? { channelId: bot.channelId, threadId: bot.threadId } : null;
  },
  // チャンネルの通話で、話した文の bot の名前に @ を付けるための bot の一覧。オーナーの権限で読む
  // （話した人の身分では読まない。メンバーの身分は bots.list を呼べない）
  listBots: async () => (await botHost?.opsDeps().bots.list()) ?? [],
  log: (line, fields) => console.log(`  ${line}${fields ? ` ${JSON.stringify(fields)}` : ''}`),
  // ノートテイカーの声の特徴のファイルが、まだどこかのブロックに指されているか（core/voice/notes-voices.mjs の整理）。
  // この PC のページ（ゴミ箱の中も）を一度に全部読み、1 つでも読めなければこの回は何も消さない。
  // 消してよい（false）のは、この PC で書いたファイルが、この PC のどこにも指されていないときだけ（voicesReferenceCheck）。
  // Plus で書いたファイル・owner の無いファイルは消さない（Plus のゴミ箱は読めない。Plus へ出ていく ref は pinVoicesForPlus が pin する）
  voicesReferenced: async () => {
    if (!localPages) return null;
    const local = localPages();
    try { return voicesReferenceCheckOf(local, (line, fields) => console.log(`  ${line} ${JSON.stringify(fields)}`)); }
    finally { local.close(); }
  },
});
const mcpOAuth = createMcpOAuth({ secrets: mcpSecrets, lockDir: path.join(store.dataDir, 'mcp-locks'),
  // Client ID Metadata Document の URL（設定値。既定は無し。公開する文書のひな形は docs/mcp-oauth-client-metadata.json）
  clientMetadataUrl: async () => (await plyMcp.settings().catch(() => ({}))).clientMetadataUrl ?? undefined,
  // utilityProcess からはブラウザを開けないので main に頼む（desktop/main.cjs。main が居ない間は OS に直に頼む）。npm start では画面に出る URL から開く
  openExternal,
  emit: event => emitGlobal({ ...event, sessionId: null }) });
// Pleiad Plus のセッション（core/plus/）。ログインの基盤の値は起動時に api の /v1/auth/config から読む（焼き込まない）。
// 更新トークンだけを plus-secrets.json（ほかと同じ secretCipher）に置く。状態が変わるたびに全接続へ plusStatus を送る
const plusSecrets = createSecretStore({ file: path.join(store.dataDir, 'plus-secrets.json'), cipher: secretCipher });
plusSecrets.migrate().catch(() => {});
// この PC の「入口を出す」印（prefs.plus.entrance。visibility: optin の間だけ効く。リンク pleiad://plus/enable が立てる。同期しない）
let plusEntrance = false;
const plusConfig = createPlusConfig({ env: process.env, dataDir: store.dataDir, appVersion: APP_VERSION, log: line => console.log(`  ${line}`),
  optIn: () => plusEntrance });
const plusSession = createPlusSession({ config: plusConfig, secrets: plusSecrets, openExternal, appVersion: APP_VERSION, lang: () => currentLocale() });
/** ホストのオーナーの Plus の uid（ログインしていなければ null）。人の投稿・作ったチャンネル・承認の答えに「誰が」を残す（第 2 段 A3） */
function hostOwnerUid() {
  const snap = plusSession.snapshot?.();
  return snap?.signedIn ? snap.account?.uid ?? null : null;
}
// 組織のクラウドのホストの身元（起動時に main・クラウドの起動から受け取る。PC では空）
const cloudRuntime = {
  uid: BOOT_ENV.PLEIAD_CLOUD_UID,
  tenantId: BOOT_ENV.PLEIAD_CLOUD_TENANT_ID,
  cloudHostId: BOOT_ENV.PLEIAD_CLOUD_HOST_ID,
  generation: Number(BOOT_ENV.PLEIAD_CLOUD_GENERATION || NaN),
  token: BOOT_ENV.PLEIAD_CLOUD_RUNTIME_TOKEN,
};
// 組織の名簿の読み手。組織のクラウドのホストはホストの資格情報で、PC はオーナーのサインインで読む（core/plus/org-roles.mjs の orgRosterReader）。
// 承認のカードに答えられる人（cardRoster）と bot の管理の関所（orgRoles）が使う
const readOrgRoster = orgRosterReader(cloudRuntime, (...args) => plusSession.client.request(...args));
// 承認のカードに答えられる人の役割と名前（第 2 段 A6。core/approval-answerers.mjs）。サインイン・サインアウトで捨てる
const cardRoster = createCardRoster({ readRoster: readOrgRoster });
plusSession.onChange(({ type }) => { if (type === 'signedIn' || type === 'signedOut') cardRoster.clear(); });
/** 組織のチャンネルの人の名前（第 2 段 A5。bot に渡す @ の解決用）。名前の無い人は載せない。読めなければ空 */
async function channelDirectoryNames(workspaceId) {
  if (!workspaceId) return [];
  const people = await cardRoster.list(workspaceId).catch(() => null);
  return (people ?? []).filter(p => p.name).map(p => ({ uid: p.uid, name: p.name }));
}
// アカウントのプロフィール画像（設定・変更・削除は人だけの WS コマンド、読むのは HTTP の /plus-avatar/<uid>）
const plusAvatar = createPlusAvatar({ session: plusSession });
const plusProfile = createPlusProfile({ session: plusSession });

/** pleiad://plus/enable|disable からの印を、この PC だけの prefs.plus.entrance に書き、状態を送り直す */
async function setPlusEntrance(on) {
  if (plusEntrance === on) return;
  plusEntrance = on;
  const prefs = await store.getPrefs();
  await savePref('plus', { ...(prefs.plus ?? {}), entrance: on });
  plusSession.refresh();
}

let plusHostsCache = null;
let plusHostsCacheAt = 0;
const PLUS_HOSTS_CACHE_TTL_MS = 30_000;
// デスクトップの「ほかの PC」が開くクラウドのホスト。見るだけ（inspect）は 30 秒覚え、起こす（wake）は毎回取り直す。
// 中継の URL とホストの鍵は worker の返事に残り、画面へは remote-windows が cloudForScreen で落としてから渡す。
const cloudCache = new Map();
const workspaceCatalogs = new Map();
let cloudTenant = null; // { uid, id }: ログインした人ごとの、自分の個人のワークスペース

function clearCloudCache() {
  cloudCache.clear();
  workspaceCatalogs.clear();
  cloudTenant = null;
}

async function checkDesktopWorkspace({ uid, tenantId }) {
  const current = (await desktopWorkspaceId({ wait: true })) ?? await cloudPersonalTenant();
  if (uid !== plusSession.snapshot().uid || tenantId !== current) throw new Error('workspace changed');
}

async function desktopCatalog(tenantId, fresh = false) {
  const uid = plusSession.snapshot().uid;
  const cached = workspaceCatalogs.get(tenantId);
  if (!fresh && cached && cached.uid === uid && Date.now() - cached.at < PLUS_HOSTS_CACHE_TTL_MS) return cached.hosts;
  const path = '/v1/tenants/' + tenantId;
  const result = await plusSession.client.request('GET', path + '/host-catalog');
  if (!Array.isArray(result?.hosts) || plusSession.snapshot().uid !== uid) throw new Error('workspace hosts unavailable');
  workspaceCatalogs.set(tenantId, { uid, hosts: result.hosts, at: Date.now() });
  return result.hosts;
}

/** 自分の個人のワークスペース（Plus の own）。取れなければ null（隠す。名簿の外とは別）。覚えるのはログインした人ごと */
async function cloudPersonalTenant() {
  const uid = plusSession.snapshot().uid;
  if (cloudTenant && cloudTenant.uid === uid) return cloudTenant.id;
  const res = await plusSession.client.request('GET', '/v1/tenants');
  const id = personalTenantId(res);
  if (id && uid) cloudTenant = { uid, id };
  return id;
}

/**
 * デスクトップがクラウドのホストを見る・起こす。画面には出さない欄（中継）も含む。
 * wake は POST …/wake（202 の起動中も成功）。名簿の外は pending を覚えて、次の inspect でも隠す。
 */
async function getCloudDesktop({ tenant = null, sharedHost = null, fresh = false, wake = false } = {}) {
  const snap = plusSession.snapshot();
  const accountStatus = snap.account?.status ?? null;
  const base = { signedIn: Boolean(snap.signedIn), accountStatus };
  if (!base.signedIn || accountStatus !== 'plus') return cloudFromApi(base);
  let tenantId = null;
  try { tenantId = tenant ?? await cloudPersonalTenant(); }
  catch (e) {
    return cloudFromApi({ ...base, status: e?.status ?? null, code: e?.code ?? 'unavailable', body: e?.body ?? null });
  }
  if (!tenantId) return cloudFromApi(base);
  const key = snap.uid + '/' + tenantId + '/' + (sharedHost ?? '');
  const cached = cloudCache.get(key);
  if (cached?.cloud.pending || (!wake && !fresh && cached && Date.now() - cached.at < PLUS_HOSTS_CACHE_TTL_MS)) return cached.cloud;
  const basePath = '/v1/tenants/' + tenantId + '/cloud-host' + (sharedHost ? '/shared/' + encodeURIComponent(sharedHost) : '');
  const path = `${basePath}${wake ? '/wake' : ''}`;
  try {
    const body = await plusSession.client.request(wake ? 'POST' : 'GET', path, wake ? { body: {} } : {});
    const cloud = cloudFromApi({ ...base, status: 200, body });
    cloudCache.set(key, { cloud, at: Date.now() });
    return cloud;
  } catch (e) {
    const cloud = cloudFromApi({ ...base, status: e?.status ?? null, code: e?.code ?? 'unavailable', body: e?.body ?? null });
    if (!wake || cloud.pending) cloudCache.set(key, { cloud, at: Date.now() });
    return cloud;
  }
}

async function getPlusHosts({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && plusHostsCache && (now - plusHostsCacheAt < PLUS_HOSTS_CACHE_TTL_MS)) {
    return plusHostsCache;
  }
  const snap = plusSession.snapshot();
  const authCfg = await plusConfig.get().catch(() => null);
  const relayUrl = authCfg?.urls?.relay ?? null;
  const urls = authCfg?.urls ?? null;
  const state = authCfg?.state ?? null;
  const derived = plusConfig.derive(authCfg);
  const email = snap.account?.email ?? null;
  const status = snap.account?.status ?? null;
  const uid = snap.uid ?? null;
  const ownHostId = remote.hostInfo()?.hostId ?? null;

  if (!snap.signedIn || status !== 'plus') {
    plusHostsCache = { hosts: [], relayUrl, urls, uid, state, status, email, ownHostId, available: derived.available, needsUpdate: derived.needsUpdate };
    plusHostsCacheAt = now;
    return plusHostsCache;
  }
  try {
    const res = await plusSession.client.request('GET', '/v1/hosts');
    let hosts = Array.isArray(res?.hosts) ? res.hosts : [];
    if (ownHostId) {
      hosts = hosts.filter(h => h.hostId !== ownHostId);
    }
    hosts.sort((a, b) => (Date.parse(a.createdAt || 0) || 0) - (Date.parse(b.createdAt || 0) || 0));
    plusHostsCache = { hosts, relayUrl, urls, uid, state, status, email, ownHostId, available: derived.available, needsUpdate: derived.needsUpdate };
    plusHostsCacheAt = now;
    return plusHostsCache;
  } catch (e) {
    const errObj = { hosts: [], relayUrl, urls, uid, state, status, email, ownHostId, available: derived.available, needsUpdate: derived.needsUpdate, error: e?.message ?? String(e) };
    if (plusHostsCache) return { ...plusHostsCache, error: e?.message ?? String(e) };
    return errObj;
  }
}

const reviewPlusLogin = startReviewPlusLogin({ session: plusSession, log: line => console.log(`  ${line}`) });
plusSession.onChange(({ type, status }) => {
  plusHostsCache = null;
  clearCloudCache();
  emitGlobal({ type: 'plusStatus', status, change: type, sessionId: null });
  // まだ自動選択にキーが無ければ Plus を選ぶ。
  if (type === 'signedIn') apiKeys.plusSignedIn().catch(() => {});
  // セッションの出入り・アカウントの読み直しで送り先（useEndpoint）が変わりうるので、画面の状態を更新する
  if (type === 'signedIn' || type === 'signedOut' || type === 'account' || type === 'config') {
    if (type === 'signedOut') callRoutes.clear();
    void calls?.refreshReplies();
    emitGlobal({ type: 'delegationRoutingChanged', change: 'settings', sessionId: null });
  }
});
// 印（prefs.plus.entrance）を読んでからセッションを始める。最初の状態から入口の出し入れに反映させるため。
// 済んだら、選んでいるワークスペースの種類を覚え直す（下の relearnWorkspaceKind）
const plusBoot = (async () => {
  try { plusEntrance = (await store.getPrefs())?.plus?.entrance === true; } catch { /* 読めなければ印無し */ }
  const plusInitial = await plusSession.init();
  // 起動時に既にログインしている人にも、通話の Plus の既定を当てる（ログインの出来事を待たない）
  if (plusInitial?.signedIn) apiKeys.plusSignedIn().catch(() => {});
  void reviewPlusLogin?.ensure();
})().catch(e => console.error('  plus: 起動の読み込みに失敗:', String(e?.code ?? e?.message ?? e)));
// 外部 MCP の台帳と一覧の写し（pleiad.db の行。遅延起動・孤児の掃除。core/mcp-ledger.mjs）
const mcpLedger = createMcpLedger({ dataDir: store.dataDir, log: line => console.log(`  ${line}`) });
const contextBridge = createContextBridge({ plyMcp, oauth: mcpOAuth, ledger: mcpLedger, dataDir: store.dataDir, appVersion: APP_VERSION,
  log: line => console.log(`  ${line}`) });
// 前のサーバーが残した外部 MCP の孤児を木ごと片付ける（記録はログと台帳だけ。画面には出さない）
try { await mcpLedger.sweep(); } catch (e) { console.error('  MCP の孤児の掃除に失敗:', String(e?.message ?? e)); }
// リモートの接続口（docs/specs/remote-relay.md）。既定は無効で、有効にするまで中継へはつながない。
// 端末からのストリームはこのサーバー自身（localOrigin）へ組み立て直し、UI トークンは接続口が差し込む
// 端末の AI 用の口 /agent（docs/specs/remote-relay.md）。委譲の本体は remoteAgentInvoke（下の「端末の AI からの委譲」）
const remoteAgentPort = createAgentPort({
  allowed: deviceId => remote.agentAllowed(deviceId),
  hostName: () => remote.hostInfo()?.hostName ?? os.hostname(),
  invoke: call => remoteAgentInvoke(call),
  view: call => remoteAgentView(call),
  activeTasks: deviceId => remoteAgentStats(deviceId).active,
  // send が、終わったタスクを起こし直す（動いている数を増やす）か
  wakes: (device, requester, args) => {
    const row = agentTasks?.get(String(args?.taskId ?? ''));
    return Boolean(row) && row.parentSessionId === remoteOwnerId(device.id, requester.sessionId) && !REMOTE_ACTIVE.has(row.status);
  },
  tasksFor: (deviceId, ids) => { const want = new Set(ids); return remoteRowsOf(deviceId).filter(r => want.has(r.taskId)).map(remoteTaskEvent); },
  // 端末の AI の操作の記録（by: agent・via: remote・端末）。send・cancel は子の会話の変更の記録へ。断った依頼・捨てた答えはログへ（中身は書かない）
  audit: entry => {
    if (entry.dropped) return console.log(`  端末 ${entry.deviceId} の承認の答えを捨てた: ${entry.dropped}`);
    if (entry.refused) return console.log(`  端末 ${entry.deviceId} の依頼を断った: ${entry.op} ${entry.refused}`);
    // 経過の読み出し（人の操作。4 秒ごとに来る）は、端末ごと・タスクごとに最初の 1 回だけ変更の記録へ「読んだ」を残す（中身も件数も残さない）
    if (entry.op === 'view') return remoteViewRecorded(entry);
    const to = entry.op === 'send' ? 'delegation.taskSend' : entry.op === 'cancel' ? 'delegation.taskCancel' : null;
    const sessionId = to ? agentTasks?.get(String(entry.args?.taskId ?? ''))?.sessionId : null;
    if (sessionId) store.recordChange(sessionId, { by: 'agent', via: 'remote', byDevice: entry.deviceId, field: 'op', to, reason: null }).catch(() => {});
  },
  log: line => console.log(`  ${line}`),
});
// remote の状態の便りは、emitGlobal が使う定義を初期化し終えた announce() から送る。
let remoteEmitReady = false;
const taskLinks = createTaskLinkHandler({
  create: (args, scope) => createSession(args, browserWorkspaceKey(scope)), lookup: conversationForCreation,
  read: store.get, list: store.getAll,
  save: (id, status) => store.setSessionData(id, 'taskLinkStatus', status, { durable: true }),
  request: (...args) => plusSession.client.request(...args),
  // 管理下ホストは接続券の利用者・ワークスペースとホストを照合する。
  ...managedBackendIds
    ? { access: cloudTaskLinkAccess(cloudRuntime, () => remote.hostInfo()?.hostId) }
    : { identity: ({ uid, hostId }) => plusSession.snapshot().uid === uid && plusHost.host()?.hostId === hostId },
});
const remote = createRemoteHost({ dataDir: store.dataDir, cipher: secretCipher, token: TOKEN, appVersion: APP_VERSION,
  taskLink: taskLinks.handle,
  // つないだままのメンバーのブラウザーが取り直した証（plusLink は下で作る。呼ばれるのは受け入れた後）
  actorProof: (scope, token) => plusLink.refreshActorProof(scope, token),
  reviewPlusUid: () => reviewPlusLogin?.uid() ?? null,
  agent: {
    attach: (stream, device) => remoteAgentPort.attach(stream, device),
    closeDevice: (deviceId, reason) => remoteAgentPort.closeDevice(deviceId, reason),
    refresh: deviceId => remoteAgentPort.refresh(deviceId),
    stats: deviceId => remoteAgentStats(deviceId),
    stopTasks: deviceId => remoteAgentStopAll(deviceId),
  },
  target: () => { const u = new URL(localOrigin()); return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) }; },
  emit: event => {
    if (!remoteEmitReady) return;
    if (event.type === 'remotePairing') devicePairingNotice(event);
    if (event.type !== 'remoteStatus') return emitGlobal({ ...event, sessionId: null });
    const status = withResident(event.status);
    emitGlobal({ ...event, status, sessionId: null });
    postResident({ status });
    syncPlusFromRemote(status);
    // スマホの一覧（つながり・最後に送った時刻）も同じ変化で変わる
    notifyStatus().then(next => emitGlobal({ type: 'notifyStatus', status: next, sessionId: null })).catch(() => {});
  },
  onIdentity: identity => {
    if (!identity?.hostId || identity.hostId === notifiedPlusIdentity) return;
    notifiedPlusIdentity = identity.hostId;
    void plusHost?.maybeRegister();
  },
  log: line => console.log(`  ${line}`) });
// このホスト自身の ID。画面は ready（hello）でこれを受け取り、宛先に使う（web/host-ref.mjs）。
// リモートを有効にしたホストは中継の ID（ほかの画面もこれで指す）。有効にしていないホストは、データの置き場に 1 度だけ作る安定した ID
// （鍵は作らない。リモートの「無効のうちは鍵もファイルも作らない」を守る）。読み書きできないときだけ hello に載せない
const OWN_HOST_ID_FILE = path.join(store.dataDir, 'own-host-id');
const ownStableHostId = (() => {
  try {
    const saved = readFileSync(OWN_HOST_ID_FILE, 'utf8').trim();
    if (/^[a-z2-7]{26}$/.test(saved)) return saved;
  } catch { /* まだ無い */ }
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  const made = Array.from(crypto.randomBytes(26), (byte) => alphabet[byte % 32]).join('');
  try { writeFileSync(OWN_HOST_ID_FILE, `${made}\n`, { mode: 0o600 }); return made; } catch { return null; }
})();
const ownHostIdNow = () => remote.hostInfo()?.hostId ?? ownStableHostId;
/**
 * 新しい端末が PC の画面の承認を待っている。通知の一覧の「あなた待ち」と承認済みのスマホへ知らせ、決着したら消す。
 * OS の通知は画面（web/notifications.mjs）が出す。許可は PC の画面だけ
 */
function devicePairingNotice({ phase, request }) {
  if (!request?.id) return;
  const dedupeKey = `wait:device:${request.id}`;
  try {
    if (phase === 'request') {
      inbox.add({ kind: 'wait', dedupeKey, data: { ask: 'device', title: request.name, settings: 'remote' } });
      pushNotifier.deviceRequest({ id: request.id, name: request.name });
      return;
    }
    inbox.settle(dedupeKey, phase === 'approved' ? 'allowed' : phase === 'denied' ? 'denied' : 'cancelled');
    pushNotifier.deviceResolved({ id: request.id });
  } catch (e) { console.error(`  device pairing notice: ${e.message}`); }
}
// Pleiad Plus: この PC の登録（core/plus/hosts.mjs）と公式の中継へのつながりの provider（core/remote/plus-link.mjs）
let plusConfigLast = null;
let notifiedPlusIdentity = null;
let plusHostRegistrationInputs = null;
let plusSync = null;
const plusVerifier = createIdTokenVerifier({ jwksUrl: plusConfig.jwksUrl, projectId: () => plusConfigLast?.token?.projectId ?? '' });
// 券（core/plus/tickets.mjs）: 中継・同期の券を取る手（1 つ）と、端末の受け入れの券を確かめる手。
// admission は /v1/auth/config の値（券を出す api なら数）。登録と券はこの 1 つの読み方で見る
const plusAdmission = () => plusConfig.get().then(c => c?.admission ?? null, () => null);
const plusTicketRequest = (method, p, body) => plusSession.client.request(method, p, { body });
const plusTickets = createTicketIssuer({ request: plusTicketRequest, admission: plusAdmission });
const plusTicketVerifier = createTicketVerifier({ keysUrl: () => `${plusConfig.apiBase}/.well-known/pleiad-keys` });
// 共有ホスト（core/remote/shared-host.mjs）: 非オーナーが始めた会話の記録と、ホストが組織から外されたときの停止
const sharedTurns = createSharedTurnLedger();
const queuedSharedSessions = new Set();
const sharedWsConnections = new Set();
// 会話ごとの「最後にターンを始めた人」（G3: 内部の知らせのターン・圧縮・引き継ぎ・再起動後の戻しが actorUid を落とさないよう引き継ぐ）
const lastTurnActors = new Map();
function recordSessionActor(sessionId, actor) {
  if (!sessionId) return;
  // 証の札も引き継ぐ（札は乱数で証の中身を含まない。再起動後は台帳が空なので、記録に残った札では券が取れず止まる）
  const norm = actorFromArgs(actorArgs(actor));
  lastTurnActors.set(sessionId, norm);
  void store.setSessionData(sessionId, 'lastActor', norm).catch(() => {});
}
async function sessionLastActor(sessionId) {
  if (!sessionId) return null;
  const live = sharedTurns.get(sessionId);
  if (live) return live;
  if (lastTurnActors.has(sessionId)) return lastTurnActors.get(sessionId);
  const saved = (await store.get(sessionId).catch(() => null))?.lastActor ?? null;
  const norm = actorFromArgs(actorArgs(saved));
  lastTurnActors.set(sessionId, norm);
  return norm;
}
const sharedRecheckEnv = Number(process.env.PLEIAD_SHARED_RECHECK_MS);
// 共有先の見直しの間隔。組織の会話の送信は、この間隔より新しく確かめた共有先ならそのまま使う（requireWorkspaceHost）
const sharedRecheckMs = Number.isFinite(sharedRecheckEnv) && sharedRecheckEnv > 0 ? sharedRecheckEnv : SHARED_RECHECK_MS;
const sharedRecheck = createSharedRecheck({
  ledger: sharedTurns,
  hasPending: () => queuedSharedSessions.size > 0 || sharedWsConnections.size > 0,
  recheck: () => plusHost.recheck(),
  intervalMs: sharedRecheckMs,
});
const closeRemovedSharedConnections = gone => {
  remote.closeSharedWorkspaces(gone);
  for (const ws of [...sharedWsConnections]) {
    const scope = browserConnections.get(ws);
    if (!isNonOwnerScope(scope)) continue;
    const key = browserWorkspaceKey(scope);
    if (key && gone.has(key.toLowerCase())) {
      sharedWsConnections.delete(ws);
      try { ws.close(4401, 'account'); } catch {}
    }
  }
};
const stopSharedTurns = removed => stopRemovedSharedTurns({
  ledger: sharedTurns, removed,
  running: id => runtime.turns.has(id),
  abort: o => abortSessions({ ...o, internal: true }),
  pauseQueued: gone => outbox.pauseMatching(item => { const a = actorFromArgs(item.args); return Boolean(a && gone.has(a.workspace)); }),
  closeConnections: closeRemovedSharedConnections,
}).catch(err => console.warn(`  shared host stop failed: ${String(err?.message ?? err)}`));
// PC の同意と、組織ワークスペースごとに使ってよい秘密情報・作業フォルダー（B1-8。core/remote/shared-host-policy.mjs・設定 › 共有）
const sharedHostPolicy = createSharedHostPolicy({ dataDir: store.dataDir, log: (ev, d) => console.warn(`  ${ev} ${JSON.stringify(d ?? {})}`) });
/**
 * 共有ホストが効いているか（メンバーを受け入れ、Plus へ capabilities.sharedHost を載せるか）: PC なら 設定 › 共有 で同意しているとき。
 * 組織のクラウドのホストはその組織だけのものなので同意を取らない（絞りも掛けない）。呼ぶたびに読む（同意は動いている間に変わる）
 */
const sharedHostOn = () => sharedHostCloud || sharedHostPolicy.consented();
/**
 * この会話のターンが使ってよい秘密情報の id の集まり（絞らないなら null）。同意した PC の、組織ワークスペースの会話だけを絞る。
 * 誰が始めたターンかでは変えない（決めごと H1: bot のできることはホストとワークスペースで決まる）
 */
async function sharedSecretsOnly(sessionId) {
  if (!sessionId || sharedHostCloud || !sharedHostOn()) return null;
  const workspaceId = await conversationWorkspaceId(sessionId).catch(() => null);
  return workspaceId ? new Set(sharedHostPolicy.workspace(workspaceId).secrets) : null;
}
/** 組織ワークスペースの会話のターンの作業フォルダーが、そのワークスペースに登録したフォルダーの中か。外なら断る */
async function requireSharedFolder(sessionId, cwd) {
  if (!sessionId || sharedHostCloud || !sharedHostOn()) return;
  const workspaceId = await conversationWorkspaceId(sessionId).catch(() => null);
  if (!workspaceId) return;
  // 登録したフォルダーの中、または、そこから Pleiad が作った worktree（委譲の子の作業場所。台帳で確かめる）
  if (await folderAllowedViaWorktree(cwd, sharedHostPolicy.workspace(workspaceId).folders, worktreeHost.worktrees)) return;
  throw Object.assign(new Error(t('remote.workspaceFolderNotAllowed')), { code: 'WORKSPACE_FOLDER_NOT_ALLOWED' });
}
/**
 * 設定 › 共有 の中身: クラウドか・同意・この PC を共有している組織ワークスペースと、それぞれに登録した秘密情報・作業フォルダー。
 * ワークスペースの一覧は Plus に聞く（取れなければ、登録済みの分だけを名前なしで返す）
 */
async function sharedHostPolicyView() {
  const snap = sharedHostPolicy.snapshot();
  const rows = new Map();
  let workspacesError = null;
  const hostId = plusHost.host()?.hostId ?? remote.hostInfo()?.hostId ?? null;
  if (!sharedHostCloud && plusSession.snapshot().signedIn && hostId) {
    try {
      const out = await plusSession.client.request('GET', `/v1/hosts/${hostId}/workspaces`);
      for (const w of Array.isArray(out?.workspaces) ? out.workspaces : []) {
        if (!w || typeof w.id !== 'string' || isPersonalKind(w.kind) || w.enabled === false) continue;
        rows.set(w.id.toLowerCase(), { id: w.id.toLowerCase(), name: typeof w.name === 'string' ? w.name : '' });
      }
    } catch (e) { workspacesError = e?.code ?? 'error'; }
  }
  for (const id of Object.keys(snap.workspaces)) if (!rows.has(id)) rows.set(id, { id, name: '' });
  return {
    cloud: sharedHostCloud,
    consented: snap.consent != null,
    consentAt: snap.consent?.at ?? null,
    workspacesError,
    workspaces: [...rows.values()].map(r => ({ ...r, ...sharedHostPolicy.workspace(r.id) })),
  };
}
/**
 * メンバーのターンを始めてよいか: そのワークスペースが今も共有先と確かめられること。
 * 「外された」の記憶（台帳）は再起動で消える（外されたのが停止中でも、台帳に残っていない）ので、共有先として覚えていないときは
 * 台帳を読み直して確かめ、確かめられなければ始めない（外された扱い）
 */
async function memberWorkspaceShared(workspace) {
  if (sharedTurns.isRemoved(workspace)) return false;
  // 組織のクラウドのホストはその組織だけのもの（GET /v1/hosts の共有先は無い）。外された人は Plus が受け入れの券を出さないことで止まる
  if (cloudRuntime.tenantId) return cloudRuntime.tenantId.toLowerCase() === String(workspace ?? '').toLowerCase();
  if (sharedTurns.isShared(workspace)) return true;
  await plusHost.confirmWorkspaces();
  return sharedTurns.isShared(workspace) && !sharedTurns.isRemoved(workspace);
}
/**
 * 組織の会話を動かしてよいホストか。クラウドのホストはその組織のものか。PC のホストは、共有中と見直しの間隔より新しく
 * 確かめてあればそのまま通し（Plus を待たない）、確かめていない・古いときだけ読み直す。読み直せなければ断る
 */
async function requireWorkspaceHost(workspaceId) {
  if (!workspaceId) return;
  const wanted = workspaceId.toLowerCase();
  if (cloudRuntime.tenantId) {
    if (cloudRuntime.tenantId.toLowerCase() === wanted) return;
  } else {
    if (!sharedTurns.isSharedFresh(wanted, sharedRecheckMs)) await plusHost.confirmWorkspaces();
    if (sharedTurns.isSharedFresh(wanted, sharedRecheckMs)) return;
  }
  throw Object.assign(new Error(t('remote.workspaceHostRequired')), { code: 'HOST_NOT_IN_WORKSPACE' });
}
const plusHost = createPlusHost({
  session: plusSession, store: remote.store, appVersion: APP_VERSION,
  hostName: () => remote.hostInfo()?.hostName ?? os.hostname(),
  plusDevices: () => plusDevicesNow,
  onWorkspacesRemoved: removed => { void stopSharedTurns(removed); },
  onWorkspacesChanged: current => sharedTurns.syncShared(current),
  capabilities: () => (sharedHostOn() ? SHARED_HOST_CAPABILITIES_ON : {}),
  // 登録中・登録済みの状態変化は中継リンクの条件へ反映する。ここから再登録を始めると onHostState と循環する。
  onHostState: s => { remote.setPlusHostState(s); syncPlusLink({ registerHost: false }); },
  syncPublicKey: () => plusSync ? plusSync.publicKey() : Promise.resolve(null),
  // api の受け入れの版（/v1/auth/config の admission）。v2 なら同期の公開鍵を台帳の登録に載せない
  apiAdmission: plusAdmission,
  log: line => console.log(`  ${line}`),
});
// Pleiad Plus の同期（core/plus/sync/）。設定は画面からの変更（アカウントの範囲）と同じ検査（normalize・write）を通して書く
const settingsListeners = new Set();
plusSync = createPlusSync({
  session: plusSession, host: () => plusHost.host(), secrets: plusSecrets, dataDir: store.dataDir,
  settings: createSyncSettings({
    settings: opsRegistry.settings,
    ctx: () => ({ ...opsDeps(currentLocale()), registry: opsRegistry, principal: { by: 'human' }, actor: { by: 'human' } }),
    onWritten: keys => settingsChanged(keys),
    log: line => console.log(`  ${line}`),
  }),
  settingsEvents: { subscribe: fn => { settingsListeners.add(fn); return () => settingsListeners.delete(fn); } },
  // 秘密情報のアカウントの層（PC の鍵で包んで運ぶ。サーバーは中身を読めない）
  accountSecrets: secrets.accountSync,
  accountSecretsEvents: { subscribe: fn => { accountSecretsListeners.add(fn); return () => accountSecretsListeners.delete(fn); } },
  // api の 403 host（この PC の登録が外れた）→ 台帳を見直し、外れていれば登録し直す
  onHostLost: () => plusHost.recheck(),
  // 同期の券（v2 の api）はホストの鍵で取る。鍵がまだ無ければ作らずに待つ
  identity: () => remote.store.peekIdentity(),
  issuer: plusTickets,
  log: line => console.log(`  ${line}`),
});
// 同期の状態が変わるたびに全画面へ
plusSync.onChange(status => emitGlobal({ type: 'plusSyncStatus', status, sessionId: null }));
let plusDevicesNow = 0;
// 共有ホストのメンバーの「使った人の証」。証はメモリだけに置き、札（ref）を接続とターンが持つ（core/plus/actor-proofs.mjs）。
// 投稿・送信の時点の札がターンの使った人に結び付き、続きへ引き継ぐ。ホストを起こし直すと空になり、札の残る続きは止まる
const actorProofs = createActorProofStore();
plusSession.onChange(({ type }) => { if (type === 'signedIn' || type === 'signedOut') actorProofs.clear(); });
const plusLink = createPlusLink({
  onActorProof: proof => actorProofs.put(proof),
  session: plusSession, verifier: plusVerifier, issuer: plusTickets, ticketVerifier: plusTicketVerifier, remote,
  browserOrigin: BOOT_ENV.PLEIAD_REMOTE_BROWSER_ORIGIN,
  ...(BOOT_ENV.PLEIAD_KIND === 'cloud' ? { cloud: { tenantId: cloudRuntime.tenantId ?? null, generation: cloudRuntime.generation } } : {}),
  sharedHost: sharedHostOn,
  checkSharedWorkspace: async tenantId => {
    if (!sharedTurns.isRemoved(tenantId)) return true;
    await plusHost.recheck();
    return !sharedTurns.isRemoved(tenantId);
  },
  onAdmitted: () => { void plusHost.syncDeviceCount(); },
  // 中継の 4401 host（この PC の登録が外れた）→ 同期の 403 host と同じく台帳を見直す
  onHostLost: () => { void plusHost.recheck(); },
  log: line => console.log(`  ${line}`),
});
remote.setPlusProvider(plusLink.provider);
let lastPlusUid = null, sawSignedIn = false;
/** ログイン・アカウント・設定が変わったときに、登録とつながりの条件を見直す。 */
async function syncPlusLink({ registerHost = true, signedInAgain = false } = {}) {
  const snap = plusSession.snapshot();
  if (snap.signedIn) sawSignedIn = true;
  const registrationInputs = JSON.stringify([snap.signedIn === true, snap.account?.uid ?? null, snap.account?.status ?? null]);
  const shouldRegisterHost = registerHost && registrationInputs !== plusHostRegistrationInputs;
  if (registerHost) plusHostRegistrationInputs = registrationInputs;
  const cfg = await plusConfig.known().catch(() => null);
  plusConfigLast = cfg ?? plusConfigLast;
  const uid = snap.signedIn ? snap.account?.uid ?? null : null;
  // ログアウト（またはアカウントの切り替え）→ 前の uid の via:'plus' の端末を全部取り消す。
  // 起動直後でまだ一度もログインを見ていないときは消さない
  if ((sawSignedIn && !snap.signedIn) || (uid && uid !== lastPlusUid)) {
    const raw = await remote.store.devices().catch(() => []);
    // 端末の鍵を疑う理由は無いので、取り消した鍵には書かない（同じアカウントで入り直せば、もう一度の許可で戻れる）
    for (const d of raw.filter(d => d.via === 'plus' && !plusDeviceBelongsTo(d, uid))) await remote.revoke(d.id, { record: false }).catch(() => {});
  }
  if (snap.signedIn) lastPlusUid = uid ?? lastPlusUid; else lastPlusUid = null;
  const st = await remote.status().catch(() => null);
  plusDevicesNow = st?.plus?.devices ?? 0;
  plusLink.update({
    enabled: st?.enabled === true, signedIn: snap.signedIn === true, uid,
    accountStatus: snap.account?.status ?? null,
    accountReadAt: snap.accountReadAt ?? 0,
    connect: st?.plus?.connect === true,
    hostState: plusHost.host()?.state ?? null,
    limits: snap.account?.limits ?? null,
    relayUrl: cfg?.urls?.relay ?? null,
    admission: cfg?.admission ?? null,
  });
  if (shouldRegisterHost) await plusHost.maybeRegister();
  void plusSync.update().then(() => {
    if (signedInAgain && plusSync.getSyncStatus()?.wait?.relogin) return plusSync.engine.run();
  }).catch(() => {});
  plusInputsLast = plusInputs(st);
  remote.refreshPlus();
}
/** plus の link の張る条件に効く入力が、前回の見直しから変わったか（変わらなければ何もしない。状態の丸ごと配信のたびに張り直しを試みて、知らせの嵐にならないように） */
let plusInputsLast = '';
function plusInputs(status) {
  return JSON.stringify([status.enabled === true, status.plus?.connect === true, plusHost.host()?.state ?? 'none', plusSession.snapshot().account?.uid ?? null, plusSession.snapshot().account?.status ?? null, plusSession.snapshot().signedIn === true]);
}
/** リモートの状態（enabled・plus.connect・ホスト名・端末数）が変わった側からの見直し（全件は syncPlusLink で）。 */
function syncPlusFromRemote(status) {
  plusLink.update({ enabled: status.enabled === true, connect: status.plus?.connect === true });
  plusDevicesNow = status.plus?.devices ?? 0;
  void plusHost.syncDeviceCount();
  void plusHost.syncName();
  const key = plusInputs(status);
  if (key !== plusInputsLast) { plusInputsLast = key; remote.refreshPlus(); }
}
plusSession.onChange(({ type }) => { void syncPlusLink({ signedInAgain: type === 'signedIn' }); });
// 暗号化の口（main の safeStorage）が答えを返せないまま待ちの上限を過ぎた後に答えた（macOS でキーチェーンの確認に答えた）。
// 秘密を読めずに止まったリモートの接続・Plus のログインを読み直し、起動時に回せなかった平文の暗号化し直しを回す。再起動は要らない
secretCipher.onAvailable?.(() => {
  console.log('  secrets: 暗号化の口が答えたので、読めなかった秘密を読み直す');
  for (const s of [mcpSecrets, agentAccountSecrets, compatSecrets, voiceSecrets, apiKeySecrets, secretValueStore, plusSecrets]) s.migrate().catch(() => {});
  remote.retryLocked().catch(() => {});
  plusSession.retryLocked().catch(() => {});
  void plusHost.maybeRegister();
});
// スマホ（離れた端末）への通知。判定は core/notify/policy.mjs、暗号は crypto.mjs、送り先は中継の通知の線。
// 各画面が送る presence（見ている会話）で「見ている間は送らない」を決める。PC の通知の設定は設定の notifyEvents（アカウントの範囲）
const notifyPresence = createPresence();
const notifySettings = createNotifySettings({ dataDir: store.dataDir, prefs: () => store.getPrefs(), save: (key, value) => savePref(key, value) });
const connectionDevices = new WeakMap();   // ws -> 中継越しの端末（x-pleiad-device。ホストの PC の画面は無い）
const hostScreens = new WeakSet();   // ホストの PC の画面からの接続（isLocalRequest）。Chrome への接続の状態はここだけに流す
const pushNotifier = createPushNotifier({
  devices: () => remote.notifyTargets(hostOwnerUid),
  presence: notifyPresence,
  send: (deviceId, blob, ttlMs) => remote.sendNotify(deviceId, blob, ttlMs),
  host: () => remote.hostInfo(),
  onSent: (deviceId, at) => remote.markNotified(deviceId, at),
  log: line => console.log(`  ${line}`),
  // 試験で待たずに済むよう、短いターンの下限だけ環境変数で変えられる（既定 30 秒）
  shortTurnMs: Number.isFinite(Number(process.env.PLEIAD_NOTIFY_MIN_TURN_MS)) && process.env.PLEIAD_NOTIFY_MIN_TURN_MS !== undefined
    ? Number(process.env.PLEIAD_NOTIFY_MIN_TURN_MS) : undefined,
});
// 通知の一覧（ベルのボタン）。DB の notifications 表。書く側は core/notification-sources.mjs（ターンの完了・承認・チャンネルの出来事から行を作る）。
// 件数が変わったら notificationsChanged を全画面へ（リモートの端末にも届く）
const inbox = createNotifications({ dataDir: store.dataDir, emit: event => emitGlobal({ ...event, sessionId: null }) });
// スレッドの入力欄の書きかけのサーバーの写し（drafts.*）
const threadDrafts = createDrafts({ dataDir: store.dataDir });
// 会話の ToDo。書いたら全部の画面へ配る（開いている会話の ToDo のパネル・入口の未読の点）
const todoBoards = createTodoBoards(plusSession);
const sessionTodos = createTodos({ dataDir: store.dataDir, taskOf: id => agentTasks?.todoState(id),
  onChange: ({ scope, rev, items, changed, by }) => {
    if (scope.kind === 'session') emitGlobal({ type: 'todosChanged', sessionId: scope.id, scopeKind: 'session', scopeId: scope.id, rev, items, changed, by });
    // スレッドの持ち主の変更は、同じ bot・スレッドの会話すべてへ配る（画面は開いている会話の sessionId で照合する）
    if (scope.kind === 'thread') {
      for (const sessionId of scope.members ?? []) emitGlobal({ type: 'todosChanged', sessionId, scopeKind: 'thread', scopeId: scope.id, rev, items, changed, by });
    }
    if (scope.kind === 'bot') emitGlobal({ type: 'todosChanged', botId: scope.id, scopeKind: 'bot', scopeId: scope.id, rev, items, changed, by });
    if (scope.kind === 'list') emitGlobal({ type: 'todoListChanged', listId: scope.id, rev });
    if (scope.kind !== 'list') scheduleTodoWaits();
    // 後の項目（after に返事待ちの項目を持つもの）が始まったら、その文字の質問は取り消し（◇ 取り消し）。書き込みの中から書かないよう、次の回に回す
    const started = new Set((changed ?? []).filter(c => c.action === 'started').map(c => c.id));
    const stale = started.size ? (items ?? []).filter(t => t.humanWaiting && t.status !== 'done' && (items ?? []).some(s => started.has(s.id) && (s.after ?? []).includes(t.id))) : [];
    if (stale.length) setImmediate(() => void inboxSources.releaseTodos(stale.map(t => ({ scope: { kind: scope.kind, id: scope.id }, id: t.id })), 'cancelled'));
  } });
/** ToDo の項目の返事待ちを外す（文字の質問に人が答えた・外した・取り消した。core/notification-sources.mjs の clearTodoWaits） */
function clearTodoHumanWaiting(refs, by) {
  for (const { scope, id } of refs) {
    try { sessionTodos.update({ kind: scope.kind, id: scope.id }, { changes: [{ id, humanWaiting: false }], by: by ?? undefined }); }
    catch (e) { console.error(`  todo waits: ${e.message}`); }
  }
}
// 会話ごとの、止まったターンの最後の AI の発言（文字の質問の askedIn。core/notification-sources.mjs）。メモリだけ（再起動の後は場所で答えを待つ）
const lastTurnUuid = new Map();
// 操作（notifications.*）に渡す受信箱。「答えずに外す」だけは ToDo の返事待ちも外すので、行を書く側（inboxSources.dismiss）を通す
const inboxForOps = { ...inbox, dismiss: id => inboxSources.dismiss(id) };
const inboxSources = createNotificationSources({
  // 最初から既読で載せるのは、その会話を描き終えて見ている画面があるときだけ（読み込みに失敗した画面には映っていない）
  inbox, store, viewing: sessionId => notifyPresence.showing(sessionId), titleOf: sessionId => conversationTitleOf(sessionId),
  channels: () => botHost?.opsDeps().channels ?? null, bots: () => botHost?.opsDeps().bots ?? null,
  hiddenKinds: HIDDEN_BOT_KINDS, log: line => console.error(`  ${line}`), ownerUid: hostOwnerUid,
  // 起動の途中（会話の走りの表ができる前）の最初の集め直しでは、どの会話も走っていない
  isBusy: id => { try { return sessionBusy(id); } catch { return false; } }, lastUuid: id => lastTurnUuid.get(id) ?? null, clearTodoWaits: async (refs, by) => clearTodoHumanWaiting(refs, by),
  // チャンネルの通知を切ったら @あなた も載せない。切っていなければルーティンの notify に従う
  mentionQuiet: async (channelId, threadId) => {
    if (channelMuted(await botHost?.opsDeps().channels.get({ channelId }).catch(() => null))) return true;
    return await botHost?.routineNoticeQuiet({ channelId, threadId, kind: 'mention' }) ?? false;
  },
});
// ToDo の人の返事待ち（external.humanWaiting。委譲の承認待ちは含まない）。脇の「◆ 回答待ち」・会話の頭の ◆・ベルの「あなた待ち」の材料。
// ToDo を書くたびに少し待って集め直し、通知の一覧の行をそろえ、画面へは全部の項目を 1 つの写し（todoWaits）で配る。
// 項目の題・本文は載せない（画面は sessionIds と botId で印を決める。題は開いている会話の ToDo のパネルが持つ）
let todoWaitItems = [];
let todoWaitTimer = null;
// 続けて書かれた ToDo（1 回の todos.add・update で何件も変わる）を 1 回の集め直しにまとめる間
const TODO_WAITS_COALESCE_MS = 120;
let todoWaitsAdopted = false;
function refreshTodoWaits() {
  // 最初の集め直しの前に 1 回: 前の版（0.49.1-alpha.7・8）が起動時に古い返事待ちへ載せた行を消し、変更から載った行の時刻を項目へ写す
  if (!todoWaitsAdopted) {
    todoWaitsAdopted = true;
    try {
      const removed = inboxSources.adoptTodoWaits(ref => sessionTodos.adoptWait(ref));
      if (removed) console.log(`  前の版が古い ToDo の返事待ちへ載せた通知 ${removed} 件を消した`);
    } catch (e) { console.error(`  todo waits: ${e.message}`); }
  }
  let waits;
  try { waits = sessionTodos.humanWaits(); } catch (e) { console.error(`  todo waits: ${e.message}`); return; }
  void inboxSources.todoWaits(waits);
  const next = waits.map(w => ({ itemId: w.id, scopeKind: w.scope.kind, scopeId: w.scope.id, sessionIds: w.sessionIds, ...(w.scope.kind === 'bot' ? { botId: w.scope.id } : {}) }));
  if (JSON.stringify(next) === JSON.stringify(todoWaitItems)) return;
  todoWaitItems = next;
  for (const ws of runtime.sockets) void sendTodoWaits(ws).catch(() => {});
}
function scheduleTodoWaits() {
  clearTimeout(todoWaitTimer);
  todoWaitTimer = setTimeout(refreshTodoWaits, TODO_WAITS_COALESCE_MS);
  todoWaitTimer.unref?.();
}
/** 1 つの接続へ今の写しを送る。会話だけの範囲（'conversation'）のブラウザー版の窓には、見てよい会話の分だけ（bot の持ち主は外す） */
async function sendTodoWaits(ws) {
  if (ws.readyState !== ws.OPEN) return;
  const scope = browserConnections.get(ws);
  let items = todoWaitItems;
  if (scope && browserLevel(scope) !== 'remote') {
    items = (await Promise.all(items.map(async ({ botId, ...it }) => {
      const visible = await Promise.all(it.sessionIds.map(id => browserCanUseSession(scope, id).catch(() => false)));
      const sessionIds = it.sessionIds.filter((_, i) => visible[i]);
      return sessionIds.length ? { ...it, sessionIds } : null;
    }))).filter(Boolean);
  }
  if (ws.readyState !== ws.OPEN || browserConnections.get(ws) !== scope) return;
  ws.send(secretMasker.json(JSON.stringify({ kind: P.EVENT, event: { type: 'todoWaits', items } })));
}
// 新しい PC が同期の鍵を待っている（v2）: 承認を待つ申し込みがあれば、あなた待ちの行を 1 つ置く（PC の組が版）
plusSync.onChange(({ approvals }) => {
  try {
    const list = Array.isArray(approvals) ? approvals : [];
    inbox.standing('syncApproval', list.length
      ? { version: list.map(a => `${a.hostId}:${a.code}`).join(','), at: Date.now(), data: { ask: 'syncApproval', count: list.length, title: list[0].name ?? '', settings: 'sync' } }
      : null);
  } catch (e) { console.error(`  notifications: ${e.message}`); }
});
// ほかの PC が同期の始め直しを頼んでいる（この PC は今の鍵を持っていて止められる）: 必ず知らせる。頼んだ時刻が版
plusSync.onChange(({ recoveryAlert }) => {
  try {
    const at = recoveryAlert?.requestedAt ?? null;
    inbox.standing('syncRecovery', recoveryAlert
      ? { version: String(at ?? recoveryAlert.readyAt ?? 'recovery'), at: Number.isFinite(Date.parse(at)) ? Date.parse(at) : Date.now(),
        data: { ask: 'syncRecovery', title: recoveryAlert.requestedByName ?? '', settings: 'sync' } }
      : null);
  } catch (e) { console.error(`  notifications: ${e.message}`); }
});
// ほかの PC が、前の鍵では確かめられない新しい鍵で始め直した: この PC は自動で移らず、人が「{name} と同期する」を押すのを待つ。
// 新しい keyId が版。通信の誤りの間は置いたまま（消して置き直すと、また未読になる）
plusSync.onChange(({ state, wait }) => {
  if (state === 'error') return;
  try {
    const r = state === 'waiting_key' && wait?.kind === 'restarted' ? wait : null;
    inbox.standing('syncRestarted', r
      ? { version: String(r.keyId), at: Date.now(),
        data: { ask: 'syncRestarted', title: r.byName ?? '', settings: 'sync' } }
      : null);
  } catch (e) { console.error(`  notifications: ${e.message}`); }
});
// ホストとして常駐する設定（docs/specs/remote-relay.md。core/remote/resident.mjs）。使うのはデスクトップ版のホストだけ（available）。
// トレイとスリープの抑止は main（desktop/resident.cjs）が持つ。リモート・実行中の作業・ルーティンの変更時に送る
const residentPrefs = createResidentPrefs({ dataDir: store.dataDir });
// keepRunning は設定ではなくなった（いつも常駐）。前の版の画面・端末が読むので、いつも true で載せる
const withResident = status => ({ ...status, resident: { available: mainPort.hosted, keepRunning: true, ...residentPrefs.get() } });
const remoteStatus = async () => withResident(await remote.status());
/** 設定 › 通知の材料: この PC の設定と、スマホ（デスクトップ版の端末以外）の一覧。鍵は含まない */
const notifyStatus = async () => ({
  pc: await notifySettings.pc(),
  devices: (await remote.devices()).filter(d => d.platform !== 'desktop'),
  relayConnected: relayReachable(await remote.status()),
});
const residentPublisher = createResidentPublisher({ mainPort, residentPrefs, getBotHost: () => botHost, getLocale: () => locale.lang });
const { postResident } = residentPublisher;
// 固定した指示・Skills の開始時の本文（「差分を見る」用。内容のハッシュを名前にして 1 つずつ）
const CONTEXT_SNAPSHOTS = path.join(store.dataDir, 'context-snapshots');
// コンテキスト探索の置き場（home など）。試験が PLEIAD_SCAN_HOME で差し替えられる（無ければ本物の home を読む）。
// 会話の探索（contextSession）とバックエンドが探す分（agy の注入。runArgs.scanOptions）に同じものを渡す
const SCAN_OPTIONS = process.env.PLEIAD_SCAN_HOME ? { home: process.env.PLEIAD_SCAN_HOME } : {};
const contextSession = createContextSession({ store, snapshots: CONTEXT_SNAPSHOTS, plyServers: () => plyMcp.scanInput(),
  liveRecord: id => runtime.turns.get(id)?.contextRecord ?? null, isRunning: id => runtime.turns.has(id), scanOptions: SCAN_OPTIONS,
  devinImportsStopped: (cwd, agent) => hooksAgents.importsStoppedFor(agent, cwd) });
const mcpConfig = createMcpConfig();
// Hooks（各エージェントの元の設定ファイル。core/hooks-config.mjs）。読むのと、利用者が明示した編集だけ
const hooksConfig = createHooksConfig();
// Pleiad 自身の Hooks の登録と、Hooks の担当（<data>/hooks.json。core/pleiad-hooks.mjs）
const plyHooks = createPleiadHooks(store.dataDir);
// Hooks × エージェント（<data>/hooks-agents.json。core/hooks-agents.mjs）。在れば担当の 2 択の代わりにこれでターンの Hooks を決める
// Codex の信頼は一覧のときだけ app-server で重ねる（ターンの直前には確かめない）
const hookTargetIds = UNIFY_TARGETS.filter(backendAllowed);
const hooksAgents = createHooksAgents({ dataDir: store.dataDir, hooksConfig, plyHooks, targets: hookTargetIds, findNode: findNodeOnPath,
  codexTrust: (report, cwd, trust) => withCodexTrust(report, cwd ?? os.homedir(), { trust: trust !== false }),
  // 設定 › 探す場所の Hooks の追加ルート（ユーザーの範囲・作業場所の範囲）。各ルートの .claude/settings.json・.codex/hooks.json を行にする（無ければ []）
  scanRoots: async (cwd) => {
    const s = await contextSettings.get(cwd ?? os.homedir(), cwd ? {} : { level: 'default' }).catch(() => null);
    const list = v => (Array.isArray(v) ? v.filter(p => typeof p === 'string') : []);
    return { user: list(s?.plan?.user?.roots?.hooks), directory: cwd ? list(s?.plan?.directory?.roots?.hooks) : [] };
  } });
const HOOK_LEAKS_MAX = 20;
/**
 * 切り替えの確認の材料。cwd があればその場所（ユーザーと Git のルートから cwd まで）、無ければユーザーの範囲だけ。
 * Codex の行には hooks/list のプラグイン・管理者の定義を重ねる（止めない出どころとして並べる）
 */
async function hooksUnifyPreview({ cwd = null, direction = 'ply' } = {}) {
  const dir = cwd ? await scanDirectory(cwd) : null;
  const { report, raws } = await nativeRaws(dir);
  const all = await plyHooks.read();
  const view = await plyHooks.view(dir);
  const owner = dir ? view.place?.value : view.defaults.value;
  // agy はコンテキストの Skills も Pleiad 担当だと、カスタムエージェントが hooks まで止める。その場所ではそろえた agy の会話を始めない
  const context = await contextSettings.get(dir ?? os.homedir(), dir ? {} : { level: 'default' }).catch(() => null);
  return { ...unifyPreview({ report, raws, hooks: all.hooks, owner, direction }), cwd: dir, owner, scope: dir ? 'place' : 'user',
    // 確認票: 登録と担当の版。保存（setHooksOwner）の直前に照合する
    revision: view.revision, agySkillsConflict: context?.owners?.skill === 'ply' };
}
/**
 * 取り込みの材料。見つかった行（Codex の信頼状態を重ねたもの）と、その元の定義（伏せ字でない）。
 * 元の設定で動いていないか（Codex の信頼状態・agy の enabled）は行の側にあるので、元の定義の行へ写す
 */
async function nativeRaws(dir, ids = null) {
  const report = await hooksConfig.scan({ cwd: dir, scopes: dir ? ['user', 'directory'] : ['user'] });
  await withCodexTrust(report, dir ?? os.homedir(), { trust: true });
  const raws = await hooksConfig.raw({ cwd: dir, ids: ids ?? report.entries.map(e => e.id) });
  const byId = new Map(report.entries.map(e => [e.id, e]));
  for (const r of raws) { const e = byId.get(r.row.id); if (e?.trust) r.row = { ...r.row, trust: e.trust }; }
  return { report, raws };
}/**
 * Codex の hooks の信頼状態を app-server の hooks/list で重ねる（Codex の会話と同じ接続を使う）。
 * Codex の行も Codex のファイルも無ければ呼ばない。trust が偽なら呼ばずに「確かめています」の印（trustPending）だけ付けて返す
 * （一覧を先に返し、画面が trust: true でもう一度頼む。app-server の起動を一覧の表示で待たせない）。
 * Codex を使わない構成・取れないときは「取得できません」（trust: null）。8 秒で諦める
 */
async function withCodexTrust(report, cwd, { trust = true } = {}) {
  if (!report.entries.some(e => e.agent === 'codex') && !report.files.some(f => f.agent === 'codex' && f.exists)) return report;
  if (!trust) {
    report.trustPending = true;
    for (const e of report.entries) if (e.agent === 'codex') e.trustPending = true;
    return report;
  }
  const codex = getBackend('codex');
  if (!codex?.hooksList) return applyCodexHooks(report, null, 'unavailable');
  try {
    const data = await Promise.race([codex.hooksList([cwd]), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 8_000).unref?.())]);
    return applyCodexHooks(report, data);
  } catch (e) { return applyCodexHooks(report, null, String(e?.message ?? e).slice(0, 200)); }
}
let agentTasks;
// 普通の会話の長いコマンドの見張り。委譲の台帳の後に作る
let sessionCommands;
// bot・Channels・ルーティン（core/bots-host.mjs）。つなぎ目は botHost?.xxx() で呼ぶ（生成前・失敗時は何もしない）
let botHost;
// 設定の変更の承認の台帳と、結果を会話へ届ける待ち行列（core/setting-approvals.mjs）
let settingApprovals;
const agentConnections = new Map();
const taskExecutions = new Map();
// ターンから ctx を引く（札を作るとき。無停止の更新 2b-4）
const turnContexts = new WeakMap();
// 実行前に拒否されたコマンド（Codex の core/backends/codex-rejections.mjs・Antigravity の組織の管理ポリシー）を依頼元へ返す形（docs/specs/host.md）。
// 依頼元は別のエージェント・別の提供元のモデルのこともあるので、command・reason・raw は形で秘密を伏せて切る
const REJECTION_TEXT_MAX = 300;
const pick = (v, max = 100) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const peerRejection = r => ({
  tool: pick(r.tool), via: pick(r.via), command: redactForPeer(r.command ?? null, REJECTION_TEXT_MAX), shell: pick(r.shell),
  kind: ['policy', 'spawn', 'other'].includes(r.kind) ? r.kind : 'other', reason: redactForPeer(r.reason ?? null, REJECTION_TEXT_MAX),
  raw: redactForPeer(r.raw ?? null, REJECTION_TEXT_MAX), approvalRequested: r.approvalRequested === true, callId: pick(r.callId, 200), turnId: pick(r.turnId, 200),
});
// 子の worktree の 1 行（ブランチの差とファイル数もここに入る）。分けていない子には何も足さない
// （同じ作業場所の別の会話のコミットまで混ざるため、「変更: … N ファイル」の行は出さない）
const workspaceNotice = (lng, task) => (task.worktree ? workspaceLine(lng, task.worktree, task.workspace) + '\n' : '');
// 完了通知に載せる拒否の件数（先頭から）。全件は pleiad_task_status の rejections で読む
const NOTICE_REJECTIONS = 3;
function rejectionNotice(lng, list) {
  if (!Array.isArray(list) || !list.length) return '';
  const items = list.slice(0, NOTICE_REJECTIONS).map(r => agentT(lng, 'delegation.noticeRejection', {
    command: r.command ?? r.raw ?? '', reason: r.reason ?? r.kind ?? '' })).join('\n');
  return agentT(lng, 'delegation.noticeRejections', { count: list.length, items }) + '\n';
}
// 子が返答を終えた後も走っている裏の作業を依頼元へ知らせる形。見出しはコマンドのことがあるので、拒否と同じく秘密を伏せて切る
const peerBackground = x => ({ kind: pick(x.kind, 20) ?? 'other', label: redactForPeer(String(x.label ?? ''), REJECTION_TEXT_MAX) ?? '' });
// 裏のシェルの出力ファイル（Claude の tracker が拾う outputFile）の大きさと、最後に伸びてからの分（mtime から）。読めなければ null。
// 出力が長く伸びない裏の作業は、終わらないか、出力の口を握られて戻れない（Windows の agent-browser のデーモン。#156）。
// 止めるかは依頼元が決める。ここは見せるだけ
function backgroundOutput(file, at = Date.now()) {
  if (typeof file !== 'string' || !file) return null;
  try {
    const s = statSync(file);
    return { bytes: s.size, quietMinutes: Math.max(0, Math.floor((at - s.mtimeMs) / 60000)) };
  } catch { return null; }
}
// backgroundWaiting と、リモートの依頼元への telemetry に載せる形。出力ファイルのパスは載せず、派生値（output）だけ
const waitingBackground = x => { const output = backgroundOutput(x.outputFile); return { ...peerBackground(x), ...(output ? { output } : {}) }; };
// 裏待ちの最初の知らせに載せる子の返答の上限（全文は完了通知と pleiad_task_status で渡る）
const BACKGROUND_REPLY_MAX = 4000;
const delegatedNoticeTitle = task => task.host ? `${task.title || task.taskId} ⇄ ${task.host.name}` : task.title;
// 出力の様子は、リモートのホストから来た分（hostBackground）も同じ形で読む。数でなければ載せない
function backgroundItemOutput(lng, output) {
  const bytes = Number(output?.bytes), quiet = Number(output?.quietMinutes);
  if (!Number.isFinite(bytes) || !Number.isFinite(quiet)) return '';
  return bytes > 0 ? agentT(lng, 'delegation.backgroundOutputQuiet', { bytes, minutes: quiet }) : agentT(lng, 'delegation.backgroundOutputEmpty', { minutes: quiet });
}
function backgroundNotice(lng, task, { count, minutes, interval, tasks }, reply) {
  const items = tasks.slice(0, NOTICE_REJECTIONS).map(x => agentT(lng, 'delegation.backgroundItem', { label: x.label || x.kind }) + backgroundItemOutput(lng, x.output)).join('\n');
  const vars = { taskId: task.taskId, title: task.title, minutes, interval, items };
  if (count > 1) return agentT(lng, 'delegation.backgroundStillNotice', vars);
  const text = String(reply ?? '').trim();
  const cut = text.length > BACKGROUND_REPLY_MAX ? `${text.slice(0, BACKGROUND_REPLY_MAX)}…` : text;
  return agentT(lng, 'delegation.backgroundNotice', { ...vars, reply: cut ? agentT(lng, 'delegation.backgroundReply', { reply: cut }) + '\n' : '' });
}
// エラー・結果の文はツールの結果としてエージェントが読むので、会話の言語で引く（agent 名前空間。橋は会話ごとに開き、locale はその会話の言語）
async function callAgentOp(owner, name, args, { locale } = {}) {
  const turn = runtime.turns.get(owner);
  const lng = turn?.agentLocale ?? locale;
  if (!turn || turn.ac.signal.aborted) throw new Error(agentT(lng, 'delegation.notRunning'));
  if (!(name === 'pleiad_delegate' && args.host !== undefined)) assertBackendAllowed(args.backend);
  // 使用枠は読むだけなので、読み取り・計画モードでも答える。providerUsage と同じキャッシュを通す。
  // host を書いたら、その PC の接続先・使用枠を読む（ホストが usage の依頼で答える。この PC の枠は返さない）
  if (name === 'pleiad_usage' && args.host !== undefined) {
    return callRemoteUsage(owner, turn, args, lng);
  }
  if (name === 'pleiad_usage') return readAgentUsage(args.backend, lng);
  const mutation = DELEGATING_TOOLS.includes(name);
  if (mutation && !canDelegate(turn.backend.modes()[turn.info.mode])) throw new Error(agentT(lng, 'delegation.readOnly'));
  // リモートのホストへ任せる（pleiad_delegate の host と、写しの行があるタスクへの pleiad_task_*。docs/specs/host.md）
  // account はホストの Claude のアカウント（pleiad_usage の host の名前）で、ホストが手元の account と同じ規則で確かめる（この PC では確かめない）
  if (name === 'pleiad_delegate' && args.host !== undefined) {
    // 互換の接続先はこの PC に登録したもの（ホストの接続先は別）
    if (args.endpoint !== undefined) throw new Error(agentT(lng, 'delegation.remote.endpointUnsupported'));
    // 期限と速さはホストへ渡さない（ホストの子の予算の行に載らないので、黙って落とさず断る）
    if (args.deadline !== undefined || args.pace !== undefined) throw new Error(agentT(lng, 'delegation.remote.paceUnsupported'));
    // 自動圧縮の線も同じ（ホストの子の台帳に載らないので、黙って落とさず断る）
    if (args.contextLimit !== undefined) throw new Error(agentT(lng, 'delegation.remote.contextLimitUnsupported'));
    return agentTaskReply(name, await callRemoteDelegate(owner, turn, args, lng));
  }
  if (name.startsWith('pleiad_task_') && name !== 'pleiad_task_list' && agentTasks.get(String(args.taskId ?? ''))?.host) {
    if (args.contextLimit !== undefined) throw new Error(agentT(lng, 'delegation.remote.contextLimitUnsupported'));
    return agentTaskReply(name, await remoteDelegation.taskCall({ owner, turn, name, args, signal: turn.ac.signal, lng }));
  }
  // 一覧のホストのタスクの行は、pleiad_task_status と同じ形（host は名前）にする。この PC の子には、自動圧縮の今の線を添える
  if (name === 'pleiad_task_list') {
    const listed = remoteDelegation.presentList(await agentTasks.call(owner, name, args, turn.ac.signal, lng));
    return agentTaskReply(name, { ...listed, tasks: await Promise.all((listed.tasks ?? []).map(async row => withChildLine(row))) });
  }
  // 委譲先の自動選択（docs/specs/host.md）。backend を省けばここで選ぶ。
  // 選んだ後は、書いた backend と同じく下の承認の強さの判定・承認カードを通る
  if (name === 'pleiad_delegate') args = await routeDelegation(args, lng, path.resolve(turn.info.cwd ?? process.cwd(), typeof args.cwd === 'string' ? args.cwd : '.'), owner);
  // pleiad_task_send の contextLimit（子の自動圧縮の線）。自分が委譲した子だけ。何も変えないうちに確かめる
  const line = name === 'pleiad_task_send' && args.contextLimit !== undefined ? await taskLinePlan(owner, args, lng) : null;
  // pleiad_task_send の backend・model・effortと account。何も変えないうちに確かめ、エージェントを替えるなら下の承認の強さの判定を通す
  let settings = name === 'pleiad_task_send' && TASK_SETTINGS.some(k => args[k] !== undefined) ? await taskSettingsPlan(owner, args, lng, turn) : null;
  // 子の承認モードは「親の強さまで継ぐ、それを超えない」（core/modes.mjs）。
  // 決めるのはここだけ。prepare は決まった結果をそのまま使う（同じ判定を二度しない）。
  const child = name === 'pleiad_delegate' ? getBackend(args.backend) : settings?.switching ? settings.target : null;
  // 子の設定を替えるときは、子の今の強さも上限にした判定（taskSettingsPlan の decided）
  const decided = settings ? settings.decided : child ? resolveDelegatedMode({ parentMode: turn.info.mode, parentModes: turn.backend.modes(), childModes: child.modes() }) : null;
  // MCP のツール呼び出しを自前の承認に通さないエージェント（Codex）の親では、確認なしの承認モードのほかは、
  // これが無いと委譲が起きたこと自体に人間が気づけないので、強さが収まっていても聞く。
  const unseen = mcpApprovalByHost(turn.backend, turn.info.mode);
  if (mutation && (decided?.escalation || unseen)) {
    // 何をどの強さで動かすことになるのかをカードに出す。委譲のたびではなく、この1回だけ聞く
    const title = decided ? t('permission.delegateEscalation', { agent: child.label, mode: child.modes()[decided.mode]?.label ?? decided.mode, modeId: decided.mode }) : undefined;
    const answer = await askPermission({ toolName: name, input: args, title, sessionId: owner, signal: turn.ac.signal, kind: 'tool', canAlways: false, locale: lng, withdrawable: true });
    if (!answer.allow) throw new Error(answer.withdrawn ? answer.message : agentT(lng, 'delegation.denied'));
    // 承認を待つ間に、タスクが止められた・子の設定が人や別の呼び出しで変わったなら、古い計画で書かずに断る
    if (settings) {
      const again = await taskSettingsPlan(owner, args, lng, turn);
      if (again.key !== settings.key) throw new Error(agentT(lng, 'tasks.settingsMoved'));
      settings = again;
    }
  }
  // ユーザーが worktree を指示した isolate: true の場合だけ、子の worktree を作る。
  if (name === 'pleiad_delegate') {
    if (args.isolate !== undefined && typeof args.isolate !== 'boolean') throw new Error(agentT(lng, 'tasks.isolateInvalid'));
    const childCwd = path.resolve(turn.info.cwd ?? process.cwd(), typeof args.cwd === 'string' ? args.cwd : '.');
    const verdict = await worktreeHost.decideIsolation({ cwd: childCwd, isolate: args.isolate });
    args = { ...args, isolate: verdict.isolate };
  }
  // 線は、一緒に積む指示・設定より先に書く（それらが始めるターンが、新しい線で走るように）。
  // 先に書くので、一緒に送る指示は書く前に既存の規則で確かめる（不正な指示で断るのに、線だけ替えて子を止めない）
  if (line && args.message !== undefined) agentTasks.checkInstruction(args.message, lng);
  const applied = line ? await applyTaskLine(line, lng) : null;
  if (line && args.message === undefined && !settings) return agentTaskReply(name, { ...agentTasks.get(line.task.taskId), ...applied });
  if (settings) return agentTaskReply(name, { ...(await applyTaskSettings(owner, settings, lng, { message: args.message, signal: turn.ac.signal })), ...applied });
  const result = await agentTasks.call(owner, name, decided?.mode ? { ...args, mode: decided.mode } : args, turn.ac.signal, lng);
  // 子が使い始めるので、振り分けに使う使用量を取り直しておく（待たない）
  if (name === 'pleiad_delegate' && routingSettingsCache.enabled && ROUTING_USAGE_AUTO) routingUsage.refresh().catch(() => {});
  if (name === 'pleiad_task_status' || name === 'pleiad_task_wait') return agentTaskReply(name, await withChildLine(result));
  return agentTaskReply(name, name === 'pleiad_delegate' ? delegateReply(result) : { ...result, ...applied });
}

/** pleiad_task_send の contextLimit（子の自動圧縮の線）を確かめる。自分が委譲した子だけ。線を受け取れないエージェントの子は断る */
async function taskLinePlan(owner, args, lng) {
  const task = agentTasks.get(String(args.taskId ?? ''));
  if (!task || task.parentSessionId !== owner) throw new Error(agentT(lng, 'tasks.notOwned'));
  if (task.status === 'cancelling') throw new Error(agentT(lng, 'tasks.stopping'));
  if (!validContextLimit(args.contextLimit)) throw new Error(agentT(lng, 'tasks.contextLimitInvalid', { min: CONTEXT_LIMIT_MIN, max: CONTEXT_LIMIT_MAX }));
  if (childStarting(task.sessionId)) throw new Error(agentT(lng, 'tasks.childStarting'));
  const backend = await resolveBackendForSession(task.sessionId);
  if (!backend?.capabilities?.autoCompactWindow) throw new Error(agentT(lng, 'delegation.contextLimitUnsupported', { backend: backend?.label ?? task.backend }));
  return { task, limit: args.contextLimit };
}

/** 線を書き、走っている子のターンへ効かせる（setChildLine）。依頼元への戻りに載せる { contextLimit, contextLimitAppliesTo } */
async function applyTaskLine({ task, limit }) {
  // 依頼元が決めた線として残す（再振り分けで持ち越す。reroute）。空回りの自動の広げ（widenIdleLine）はここを通らない
  const meta = await store.get(task.sessionId);
  if (meta?.delegation && meta.delegation.parentContextLimit !== limit)
    await store.setSessionData(task.sessionId, 'delegation', { ...meta.delegation, parentContextLimit: limit }, { durable: true });
  const appliesTo = await setChildLine(task.sessionId, limit);
  await agentTasks.lineSet(task.sessionId);
  emitGlobal({ type: 'agentTaskChanged', sessionId: null, taskId: task.taskId });
  return { contextLimit: limit, contextLimitAppliesTo: appliesTo };
}

/** この PC の子の行に、自動圧縮の今の線（contextLimit）を添える。ホストの子・会話の無い行はそのまま */
async function withChildLine(row) {
  if (!row?.sessionId || row.host) return row;
  const line = await childLineOf(row.sessionId, row);
  return line == null ? row : { ...row, contextLimit: line };
}

/**
 * pleiad_delegate { host }（端末のデスクトップ版の AI からホストの Pleiad へ。core/remote-delegation.mjs）。手元の委譲と同じ関門を通る:
 * 読み取り・計画モードの会話は断る（上）・MCP の承認を聞かないエージェント（Codex）の親は確認なしの承認モードのほかでは呼び出し自体を確かめる・承認モードの引き上げが要るときは、ホストが計画を返し、
 * 依頼元の会話で 1 回だけ確かめる。ホストに任された会話（とその子孫）からも、さらにホストへ任せられる（2026-10-09 に禁止を外した）
 */
/**
 * MCP のツールの呼び出しを Pleiad が聞くか。エージェント自身が聞かない（capabilities.mcpApproval: 'host'。Codex）とき、
 * 確認なし（モードの autonomy が never）の承認モードのほかは聞く
 */
function mcpApprovalByHost(backend, modeId) {
  if (backend?.capabilities?.mcpApproval !== 'host') return false;
  return backend.modes?.()?.[modeId]?.autonomy !== 'never';
}

/**
 * pleiad_usage / usage の依頼の本体: 使える接続先の使用枠と、選べるアカウント（account の名前・runnable・使用枠）。読むだけ。
 * 端末へ返す（remote）ときは、互換の接続先（endpoint）を含めない（別の PC からは endpoint を選べない）
 */
function readAgentUsage(backend, lng, { remote = false } = {}) {
  return agentUsage({ backend, list: listBackends, get: getBackend, read: providerQuota, locale: lng,
    latest: b => quotaStore.get(b.id),
    accounts: async b => accountRows(b), held: b => heldSlots(b.id), inTiers: b => tierAccounts(routingSettingsCache, b.id), ...(remote ? {} : { endpoints: usageEndpoints }) });
}

/** pleiad_usage { host }: 別の PC の接続先・使用枠を読む。読むだけなので承認は要らない（取得はホストの許可が通ったときだけ） */
async function callRemoteUsage(owner, turn, args, lng) {
  if (!remoteDelegation.enabled) {
    const error = new Error(agentT(lng, 'delegation.remote.unavailable'));
    if (managedBackendIds) error.code = 'HOST_UNAVAILABLE';
    throw error;
  }
  return remoteDelegation.usage({ owner, turn, args, lng, signal: turn.ac.signal });
}

async function callRemoteDelegate(owner, turn, args, lng) {
  if (!remoteDelegation.enabled) {
    const error = new Error(agentT(lng, 'delegation.remote.unavailable'));
    if (managedBackendIds) error.code = 'HOST_UNAVAILABLE';
    throw error;
  }
  if (mcpApprovalByHost(turn.backend, turn.info.mode)) {
    const answer = await askPermission({ toolName: 'pleiad_delegate', input: args, sessionId: owner, signal: turn.ac.signal, kind: 'tool', canAlways: false, locale: lng, withdrawable: true });
    if (!answer.allow) throw new Error(answer.withdrawn ? answer.message : agentT(lng, 'delegation.denied'));
  }
  return remoteDelegation.delegate({
    owner, turn, args, lng, signal: turn.ac.signal,
    askPermission: ({ plan, host }) => askPermission({ toolName: 'pleiad_delegate', input: args, sessionId: owner, signal: turn.ac.signal, kind: 'tool', canAlways: false, locale: lng, withdrawable: true,
      title: t('permission.delegateEscalationHost', { host, agent: plan.agent, mode: plan.mode, modeId: plan.modeId }) }),
  });
}

// ---- 委譲した子の設定を親が替える（pleiad_task_send の backend・model・effort・account。docs/specs/host.md）
const TASK_SETTINGS = ['backend', 'model', 'effort', 'account'];

/**
 * 依頼元の AI が書いた Claude のアカウント（pleiad_delegate・pleiad_task_send の account）を内部の値に直して確かめる。
 * 書ける名前は pleiad_usage の account: 'login'（ログイン中のアカウント。内部は ''）か、登録したアカウントの id。
 * 断るのは、登録に無い・ログインが無い（子を走らせられない）ときだけ。使用枠が満杯と分かっていても先回りして断らない（
 * 実際に断られたら、その枠が止まったと記録して引き継ぐ）。黙ってほかのアカウントに落とさない。
 * 返すのは { account（内部の値）, label（伏せた見出し） }
 */
async function requestedAccount(name, lng, backend = getBackend('claude')) {
  const accounts = await accountRows(backend);
  const names = () => [LOGIN_ACCOUNT, ...accounts.filter(a => a.ready).map(a => a.id)].join(', ');
  if (typeof name !== 'string' || name.length > 200) throw new Error(agentT(lng, 'delegation.accountUnknown', { account: String(name ?? ''), accounts: names() }));
  const id = name === LOGIN_ACCOUNT ? '' : name;
  const row = id ? accounts.find(a => a.id === id) : null;
  if (id && !row) throw new Error(agentT(lng, 'delegation.accountUnknown', { account: name, accounts: names() }));
  if (row && !row.ready) throw new Error(agentT(lng, 'delegation.accountNoToken', { account: name, accounts: names() }));
  return { account: id, label: await accountLabelOf(id, accounts) };
}
/**
 * 依頼元の AI が書いた互換の接続先（pleiad_delegate の endpoint。接続先の id か名前）を確かめる。
 * backendId（書いた backend）があれば、そのエージェントの接続先から先に引く。断るのは、登録に無い・名前が 2 つ以上に当たる・
 * 別のエージェントの接続先・確認に失敗している・キーを読めないとき。黙って公式に落とさない。
 * 返すのは { endpoint（id）, label（名前）, agent }
 */
async function requestedEndpoint(ref, lng, backendId) {
  const name = typeof ref === 'string' ? ref.trim() : '';
  if (!name || name.length > 200) throw new Error(agentT(lng, 'delegation.endpointUnknown', { name: String(ref ?? '').slice(0, 200) }));
  const hits = await compatEndpoints.lookup(name);
  const own = backendId ? hits.filter(h => h.agent === backendId) : hits;
  const pool = own.length ? own : hits;
  if (!pool.length) throw new Error(agentT(lng, 'delegation.endpointUnknown', { name }));
  if (pool.length > 1) throw new Error(agentT(lng, 'delegation.endpointAmbiguous', { name, n: pool.length }));
  const hit = pool[0];
  const agentLabel = getBackend(hit.agent)?.label ?? hit.agent;
  if (backendId && hit.agent !== backendId) throw new Error(agentT(lng, 'delegation.endpointOtherAgent', { name: hit.name, agent: agentLabel, backend: hit.agent }));
  if (!hit.ready) throw new Error(agentT(lng, 'delegation.endpointCheckFailed', { name: hit.name }));
  // キーを読めるか（値はここで捨てる。文は依頼元の言語で返す）
  try { await compatEndpoints.resolve(hit.id, hit.agent); }
  catch (e) {
    if (e?.code === 'failed') throw new Error(agentT(lng, 'delegation.endpointCheckFailed', { name: hit.name }));
    if (e?.code === 'deleted') throw new Error(agentT(lng, 'delegation.endpointUnknown', { name }));
    throw new Error(agentT(lng, 'delegation.endpointKeyUnreadable', { name: hit.name }));
  }
  return { endpoint: hit.id, label: hit.name, agent: hit.agent };
}
/** 段に入っている互換の接続先の状態（振り分けの checkCandidate の endpoints）。extra はほかに確かめる id */
async function routingEndpoints(extra = [], settings = routingSettingsCache) {
  return compatEndpoints.routingStates([...tierEndpoints(settings), ...extra]).catch(() => []);
}
/** pleiad_usage の endpoints の上限（OpenRouter のように数百のモデルを持つ接続先で、返り値を膨らませない） */
const USAGE_ENDPOINT_MODELS = 20;
/** pleiad_usage のエージェントの互換の接続先。キーの値は持たない。models はメインのモデルを先頭に USAGE_ENDPOINT_MODELS 件まで */
async function usageEndpoints(b) {
  if (!endpointCapable(b)) return [];
  const { endpoints = [] } = await compatEndpoints.list(b.id);
  const placed = tierEndpoints(routingSettingsCache, b.id);
  return endpoints.map(e => {
    const main = e.roles?.main ?? '';
    const models = [...new Set([main, ...(e.models ?? [])].filter(Boolean))];
    const held = endpointHeld(b.id, e.id);
    return { id: e.id, name: e.name, kind: e.kind, ...(main ? { mainModel: main } : {}), models: models.slice(0, USAGE_ENDPOINT_MODELS),
      ...(models.length > USAGE_ENDPOINT_MODELS ? { modelCount: models.length } : {}), ready: e.ready !== false, inTiers: placed.has(e.id),
      ...(held.length ? { held } : {}) };
  });
}
/** 委譲カードに出すアカウントの見出し（人が付けた名前。メールアドレスは伏せる）。'' はログイン中のアカウント */
async function accountLabelOf(id, accounts) {
  if (!id) return maskEmail(t('claude.usage.loginAccount'));
  const row = (accounts ?? await allAccountRows()).find(a => a.id === id);
  return row ? maskEmail(row.name) : null;
}
/**
 * アカウントを書かない固定の委譲（と pleiad_task_send でエージェントを替えるとき）のアカウント。
 * アカウントを登録したエージェントでは、段ごとの候補に入っているアカウントだけを使う: 継ぐアカウント（wanted）が入っていればそれ、
 * 入っていなければ入っているものの中から使用量で選ぶ。1 つも入っていなければ断る（自動の選択で頼むように返す。
 * 自動の選択が無効なら頼めないので、ほかの backend で頼み直すかユーザーに確かめるように返す）。
 * 登録の無いエージェントは wanted のまま（候補にアカウントは無い）
 */
async function tierAccountFor(backend, wanted, model, lng, cwd) {
  if (!accountKind(backend)) return wanted;
  const rows = await accountRows(backend);
  if (!rows.length) return wanted;
  const settings = await routingSettingsFor(cwd);
  const allowed = [...tierAccounts(settings, backend.id)].filter(a => a === '' || rows.some(r => r.id === a));
  if (allowed.includes(wanted)) return wanted;
  if (!allowed.length) throw new Error(settings.enabled ? agentT(lng, 'delegation.accountNotInTiers', { agent: backend.label }) : agentT(lng, 'delegation.accountNotInTiersRoutingOff', { agent: backend.label }));
  return pickAccount({ backend: backend.id, model, accounts: allowed, usage: routingUsage.snapshot(), settings, now: Date.now(), blocked: slotBlocked });
}
/** 子のターンが始まるところ（引き継ぎの最中を含む）・分岐の最中。この間は子の設定を書かない（reserveTurnSettings も断る） */
const childStarting = sessionId => forking.has(sessionId) || (switching.has(sessionId) && !runtime.turns.has(sessionId));
/**
 * 替える内容を確かめて決める（まだ何も変えない）。断る理由はすべてここで見る: 自分が委譲した子か・止めている途中か・
 * 子のターンが始まるところか・message の形・モデルが子の作業場所の一覧にあるか・使用枠が満杯か・思考の強さを選べるか。
 * エージェントを替えるときの子の承認モードもここで決める（親の強さと、子の今の強さの弱い方まで。decided）。
 * 接続先は pleiad_delegate と同じ規則（自動・人が選んだ委譲先なら公式、固定なら親の会話から継ぐ）。アカウントは account を書いたときだけ替え
 * （登録した中から。requestedAccount で確かめる）、そのときは公式で走らせる（互換の接続先は Claude のアカウントを使わない）。
 * key は計画の元にした状態（承認カードを待つ間に変わったかを見る）
 */
async function taskSettingsPlan(owner, args, lng, turn) {
  const task = agentTasks.get(String(args.taskId ?? ''));
  if (!task || task.parentSessionId !== owner) throw new Error(agentT(lng, 'tasks.notOwned'));
  if (task.status === 'cancelling') throw new Error(agentT(lng, 'tasks.stopping'));
  for (const k of TASK_SETTINGS) {
    if (args[k] !== undefined && (typeof args[k] !== 'string' || (['backend', 'account'].includes(k) && !args[k]) || args[k].length > 200)) throw new Error(agentT(lng, 'tasks.textLength', { name: k, max: 200 }));
  }
  // 一緒に積む指示は、設定を書く前に agentTasks と同じ規則で確かめる（空白だけ・60,000 字を超える）
  if (args.message !== undefined && (typeof args.message !== 'string' || !args.message.trim() || args.message.length > 60000))
    throw new Error(agentT(lng, 'tasks.textLength', { name: 'message', max: 60000 }));
  const sessionId = task.sessionId;
  if (childStarting(sessionId)) throw new Error(agentT(lng, 'tasks.childStarting'));
  const meta = await store.get(sessionId);
  const source = refuseRetired(await resolveBackendForSession(sessionId));
  if (!source) throw new Error(agentT(lng, 'tasks.notOwned'));
  // 次のターンが走る先（予約があればそれ。予約はいつも backend を持つ）。替えるのはそこからの差分
  const reserved = meta.nextSettings?.backend ? getBackend(meta.nextSettings.backend) : null;
  const current = reserved ?? source;
  let target = args.backend !== undefined ? getBackend(args.backend) : current;
  if (!target) throw new Error(agentT(lng, 'delegation.backendDisabled'));
  // アカウントはアカウントを持てるエージェントの子だけ（同じ呼び出しでそのエージェントへ替えるときも含む）
  const accountGiven = args.account !== undefined;
  if (accountGiven && !accountKind(target)) throw new Error(agentT(lng, 'tasks.accountClaudeOnly', { backend: target.id }));
  const cwd = meta.nextSettings?.cwd ?? meta.cwd ?? task.cwd;
  const before = { backend: current.id, model: (reserved ? meta.nextSettings.model : meta.model) ?? '',
    effort: (reserved ? meta.nextSettings.effort : meta.effort) ?? '', mode: (reserved ? meta.nextSettings.mode : undefined) ?? meta.mode ?? '' };
  // 予約したエージェントを今の会話のエージェントへ戻すときは、子の会話の接続先・モデルに戻す
  let endpoint;
  if (accountGiven) endpoint = '';
  else if (target.id === current.id) endpoint = meta.nextSettings?.endpoint ?? meta.compatEndpoint ?? '';
  else if (target.id === source.id) endpoint = meta.compatEndpoint ?? '';
  else {
    const auto = ['auto', 'manual'].includes(task.routing?.mode);
    const parentBackend = await resolveBackendForSession(owner);
    endpoint = endpointCapable(target) && !auto ? delegatedEndpoint(parentBackend?.id, target.id, (await store.get(owner)).compatEndpoint ?? '') : '';
    if (endpoint && !(await compatEndpoints.has(endpoint, target.id))) throw new Error(agentT(lng, 'delegation.endpointDeleted'));
  }
  if (!endpointCapable(target)) endpoint = '';
  const beforeAccount = meta.nextSettings?.account ?? meta.claudeAccount ?? '';
  const preselected = accountGiven ? await requestedAccount(args.account, lng, target) : null;
  const carried = preselected ? preselected.account : target.id === current.id ? beforeAccount : beforeAccount && await accountHas(target, beforeAccount) ? beforeAccount : '';
  // 別のエージェントへ替えるときに継ぐアカウントは、固定の委譲と同じく段に入っているものだけ
  const account = preselected || target.id === current.id || endpoint ? carried : await tierAccountFor(target, carried, args.model ?? null, lng, cwd);
  if (!endpoint) target = await backendForAccount(getBackend(target.id), await accountResolve(target, account));
  const asked = await canonicalModel(target, args.model, cwd, endpoint);
  // 互換の接続先から公式へ移るとき（account を書いた）は、接続先のモデル名を公式へ送らず既定に戻す
  const leftEndpoint = accountGiven && (target.id === current.id ? meta.nextSettings?.endpoint ?? meta.compatEndpoint ?? '' : target.id === source.id ? meta.compatEndpoint ?? '' : '') !== '';
  const model = asked ?? (leftEndpoint ? await resolveModel(null, undefined, target, cwd, endpoint)
    : target.id === current.id ? before.model : target.id === source.id ? meta.model ?? ''
    : await resolveModel(null, undefined, target, cwd, endpoint));
  if (args.model !== undefined && !(model === '' || isModelId(model))) {
    throw new Error(agentT(lng, 'tasks.modelUnknown', { model, backend: target.id, models: await knownModelNames(target, cwd, endpoint) }));
  }
  if (args.effort !== undefined) {
    await validateEffort(target, args.effort, model, cwd, await endpointRow(endpoint), { allowUnlistedModel: true });
  }
  const switching = target.id !== source.id;
  // 子の承認モード（エージェントを替えるとき）。上限は親の強さと、子の今の強さ（人が下げていればそれ）の弱い方
  let decided = null;
  if (switching) {
    const parent = modePosition(turn.backend.modes()[turn.info.mode]);
    const own = modePosition(source.modes()[meta.mode]);
    const cap = { scope: SCOPES[Math.min(scopeRank(parent.scope), scopeRank(own.scope))], autonomy: AUTONOMIES[Math.min(autonomyRank(parent.autonomy), autonomyRank(own.autonomy))],
      enforced: parent.enforced && own.enforced };
    decided = resolveDelegatedMode({ parentMode: 'cap', parentModes: { cap }, childModes: target.modes() });
  }
  const key = JSON.stringify([task.status === 'cancelling', meta.nextSettings ?? null, meta.model ?? '', meta.effort ?? '', meta.mode ?? '', meta.claudeAccount ?? '', meta.compatEndpoint ?? '', source.id, target.id, model, args.effort ?? null, endpoint, account, decided?.mode ?? null, decided?.escalation ?? null]);
  return { task, sessionId, source, target, before: { ...before, account: beforeAccount }, model, effort: args.effort, endpoint, account, accountGiven, cwd, switching, decided, key, modelGiven: args.model !== undefined };
}

/**
 * 決めた内容を子の会話とタスクの記録に入れ、message があれば積む。書くのはここだけで、順に
 * 子の会話の予約（nextSettings）→ タスクの記録（retarget）→ 指示（pleiad_task_send）。途中で失敗したら、書いた分を前に戻して断る。
 * 予約は子の次のターンから効き、走っているターンは止めない（エージェントの切り替えは引き継ぎ〈docs/specs/host.md〉で履歴を渡す）。
 * 予約がある間は子の走っているターンへ指示を途中送信しない（canSteerNotice）ので、一緒に積んだ指示は替えた後のターンで読まれる。
 * 全部書けたら、変更の記録を残し、同じエージェントのモデルは走っているターンにも即時に伝える（sessions.setModel と同じ。できるエージェントだけ）
 */
async function applyTaskSettings(owner, plan, lng, { message, signal } = {}) {
  const { sessionId, target, before } = plan;
  const mode = plan.decided?.mode;
  if (childStarting(sessionId)) throw new Error(agentT(lng, 'tasks.childStarting'));
  const prior = await store.get(sessionId);
  const priorNext = prior.nextSettings ?? null;
  const undoReserve = async () => {
    await store.setSessionData(sessionId, 'nextSettings', priorNext, { durable: true }).catch(() => {});
    emitGlobal({ type: 'nextSettings', sessionId, nextSettings: priorNext });
  };
  let next;
  try {
    next = await reserveTurnSettings({ sessionId, backend: target.id, model: plan.model,
      ...(plan.effort !== undefined ? { effort: plan.effort } : {}), ...(plan.switching && mode ? { mode } : {}),
      ...(target.id !== before.backend || plan.accountGiven ? { endpoint: plan.endpoint } : {}), ...(plan.accountGiven ? { account: plan.account } : {}), keepPrefs: true }, { delegated: true });
  } catch (e) {
    await undoReserve();
    throw new Error(agentT(lng, 'tasks.settingsFailed', { error: String(e?.message ?? e) }));
  }
  const now = await store.get(sessionId);
  // 子が次に走る値。承認モードは予約が無ければ子の会話の今のもの（元のエージェントへ戻したときも、タスクの mode をこれに合わせる）
  const after = next ? { backend: next.backend, model: next.model ?? '', effort: next.effort ?? '', mode: next.mode ?? now.mode ?? '' }
    : { backend: plan.source.id, model: now.model ?? '', effort: now.effort ?? '', mode: now.mode ?? '' };
  // 子が次に走るアカウント（予約があればそれ、無ければ子の会話の今のもの）。Claude でなければ記録しない
  const nextAccount = next?.account ?? now.claudeAccount ?? '';
  const accountLabels = await accountLabelMap();
  let retargeted = null, result;
  try {
    retargeted = await agentTasks.retarget(owner, plan.task.taskId, { ...after, account: accountKind(getBackend(after.backend)) ? nextAccount : null, accountLabels, pinTarget: true }, lng);
    result = message === undefined ? retargeted.task : await agentTasks.call(owner, 'pleiad_task_send', { taskId: plan.task.taskId, message, nextTurn: true }, signal, lng);
  } catch (e) {
    if (retargeted?.changed) await agentTasks.untarget(plan.task.taskId, retargeted.previous).catch(() => {});
    await undoReserve();
    throw e;
  }
  // ここから先は断らない（起きたことの記録と、即時のモデル）
  const actor = { by: 'agent', via: 'mcp', sessionId: owner };
  const reason = savedReason('parentChanged');
  const who = changeBy(actor);
  for (const field of ['backend', 'model', 'effort']) {
    if (before[field] === after[field]) continue;
    await store.recordChange(sessionId, { ...who, field, from: before[field], to: after[field], ...reason, backend: plan.source }).catch(() => {});
  }
  // アカウント。変更の記録の画面で見分けられるよう、内部の id ではなく見出し（メールアドレスは伏せる）で残す
  if (plan.accountGiven && before.account !== nextAccount) {
    const label = id => accountLabels[id] ?? id;
    await store.recordChange(sessionId, { ...who, field: 'account', from: label(before.account), to: label(nextAccount), ...reason, backend: plan.source }).catch(() => {});
  }
  let live = false;
  const liveTurn = runtime.turns.get(sessionId);
  if (!plan.switching && plan.modelGiven && after.model && after.model !== (prior.model ?? '') && liveTurn?.control.handle && target.setModelLive) {
    live = await target.setModelLive(liveTurn.control.handle, after.model).catch(() => false);
    if (live) { await store.setModel(sessionId, after.model).catch(() => {}); emitGlobal({ type: 'model', sessionId, model: after.model, by: who.by, live }); }
  }
  if (retargeted.changed) {
    if (retargeted.task.routing) await store.setSessionData(sessionId, 'routing', retargeted.task.routing).catch(() => {});
    emitGlobal({ type: 'agentTaskChanged', sessionId: null, taskId: plan.task.taskId });
  }
  // 即時に伝わったのはモデルだけ。ほかは子の次のターンから（走っていなければ、次に走るとき）
  return { ...result, settings: { ...after, ...(accountKind(getBackend(after.backend)) ? { account: nextAccount || LOGIN_ACCOUNT } : {}), appliesTo: 'nextTurn', ...(live ? { modelLive: true } : {}) } };
}
/** 全部のエージェントのアカウント（id はエージェントをまたいで一意） */
async function allAccountRows() {
  const rows = await Promise.all(listBackends().filter(b => accountKind(b)).map(b => accountRows(b).catch(() => [])));
  return rows.flat();
}
/** アカウントの内部の値 → 委譲カードの見出し（'' はログイン中のアカウント）。タスクの記録の routing に残す */
async function accountLabelMap() {
  const accounts = await allAccountRows().catch(() => []);
  return { '': maskEmail(t('claude.usage.loginAccount')), ...Object.fromEntries(accounts.map(a => [a.id, maskEmail(a.name)])) };
}

// ---- 端末の AI からの委譲（ホストの側。docs/specs/remote-relay.md、docs/specs/host.md）------------
// 端末（リモートでつないだデスクトップ版）の会話の AI が、pleiad_delegate の host と pleiad_task_* でこのホストの Pleiad に仕事を任せる。
// 口は接続口の /agent（core/remote/agent-port.mjs。端末ごとの許可・上限はそこ）。ここは口から呼ばれる委譲の本体で、手元の callAgentOp と同じ規則を使う:
// 子の承認モードは依頼元（端末の会話）の位置までを継ぎ（resolveDelegatedMode）、引き上げが要るときは子を作らずに計画を返して端末で確かめさせる。
// 依頼元の会話はホストに無いので、タスクの親は仮の ID（remote:<deviceId>:<端末の会話>。agent-protocol.mjs）。
const REMOTE_DELEGATE_KEYS = ['kind', 'task', 'title', 'backend', 'account', 'context', 'cwd', 'model', 'effort', 'difficulty', 'isolate'];
const REMOTE_TASK_TOOLS = { status: 'pleiad_task_status', wait: 'pleiad_task_wait', send: 'pleiad_task_send', cancel: 'pleiad_task_cancel', list: 'pleiad_task_list' };
const REMOTE_ACTIVE = new Set(['queued', 'running', 'cancelling']);
const remoteRowsOf = deviceId => agentTasks?.rowsWhere(r => parseRemoteOwner(r.parentSessionId)?.deviceId === deviceId) ?? [];
/** 端末から任された子と、その子がホストの中で作った孫・ひ孫（止める・数えるのはこの全部） */
const remoteTreeOf = deviceId => {
  const roots = remoteRowsOf(deviceId);
  return [...roots, ...(agentTasks?.descendants(roots.map(r => r.sessionId)) ?? [])];
};
const remoteWaiting = row => REMOTE_ACTIVE.has(row.status) && Boolean(row.sessionId) && blockingWaits().some(w => w.payload.sessionId === row.sessionId);

/** 端末へ便りで知らせるタスクの形（task の便り。agent_tasks の行から、依頼文・振り分けの内訳を除いたもの） */
function remoteTaskEvent(row) {
  const parsed = parseRemoteOwner(row.parentSessionId);
  const waiting = remoteWaiting(row);
  const telemetry = row.status === 'running' ? agentTasks?.remoteTelemetry(row.taskId) : null;
  const execution = taskExecutions.get(row.sessionId);
  const turn = runtime.turns.get(row.sessionId);
  const background = execution?.waitingSince && turn?.info.phase === 'waiting'
    ? (turn.info.background ?? []).map(waitingBackground) : [];
  const attempts = row.routing?.attempts ?? [];
  const limitSwitches = row.routing?.limitSwitches ?? attempts.flatMap(attempt => attempt.continuedTo
    ? [{ backend: attempt.continuedTo.backend, model: attempt.continuedTo.model }] : []);
  return {
    taskId: row.taskId, requesterSessionId: parsed?.sessionId ?? null, title: row.title ?? null,
    status: waiting ? 'waiting' : row.status, rawStatus: row.status, notification: row.notification ?? null,
    backend: row.backend ?? null, model: row.model ?? null, effort: row.effort ?? null, mode: row.mode ?? null, cwd: row.cwd ?? null,
    sessionId: row.sessionId ?? null, createdAt: row.createdAt ?? null, updatedAt: row.updatedAt ?? null,
    error: row.error ? String(row.error).slice(0, 500) : null, instructionRevision: row.instructionRevision ?? 0,
    limit: row.limit ? { resetsAt: row.limit.resetsAt ?? null, window: row.limit.window ?? null, backend: row.limit.backend ?? null, model: row.limit.model ?? null } : null,
    // 完了通知（deliver）には記録の行そのもの（結果の全文・instructions）が来て、一覧（agentTasks.list）には view（結果の最初のページ・pendingMessages）が来る。どちらも同じ形にする。
    // 中継点の写しの行は件数を hostPendingMessages に持つので、入れ子（A→B→C）でも末端の待機件数が届く
    pendingMessages: row.pendingMessages ?? row.hostPendingMessages ?? (row.instructions ?? []).filter(x => x.state === 'queued').length,
    // 結果は終わったときだけ最初のページを載せる。続きは端末が status の offset で読む
    result: REMOTE_ACTIVE.has(row.status) ? '' : String(row.result ?? '').slice(0, RESULT_PAGE), resultLength: row.resultLength ?? String(row.result ?? '').length,
    worktree: row.worktree ? { id: row.worktree.id, branch: row.worktree.branch, path: row.worktree.path, origin: row.worktree.origin } : null,
    // 子を任されたときの、依頼元の会話の「子にも許可」のホスト（無ければ null = 一覧の制限なし）
    childHosts: Array.isArray(row.requester?.childHosts) ? row.requester.childHosts : null,
    routing: row.routing ? { kind: row.routing.kind ?? null, mode: row.routing.mode ?? null, backend: row.routing.target?.backend ?? null, model: row.routing.target?.model ?? null,
      ...(limitSwitches.length ? { limitSwitches } : {}) } : null,
    ...(telemetry ? { telemetry: { version: 1, ...telemetry, lockWaiting: computerLock.snapshot().some(s => s.sessionId === row.sessionId && s.state === 'waiting'),
      background: background.length ? { since: execution.waitingSince, tasks: background.slice(0, 8),
        reply: String(execution.streamed ?? '').slice(0, BACKGROUND_REPLY_MAX) } : null } } : {}),
  };
}

const remotePushed = new Map();   // taskId → 最後に端末へ知らせたときの署名（変わったときだけ知らせる）
let remotePushTimer = null, remotePushAll = false, remoteStatsSignature = '[]';
/** 任された作業の状態が変わった。つながっている端末へ、変わった行だけ知らせる（まとめて 1 回） */
function remoteTasksChanged(activeOnly = false) {
  if (!activeOnly) remotePushAll = true;
  if (remotePushTimer || !agentTasks) return;
  remotePushTimer = setTimeout(() => {
    remotePushTimer = null;
    const onlyActive = !remotePushAll;
    remotePushAll = false;
    try {
      const counts = new Map();
      for (const row of agentTasks.rowsWhere(r => isRemoteOwner(r.parentSessionId) && (!onlyActive || REMOTE_ACTIVE.has(r.status)))) {
        const parsed = parseRemoteOwner(row.parentSessionId);
        if (!parsed) continue;
        const event = remoteTaskEvent(row);
        if (REMOTE_ACTIVE.has(row.status)) { const n = counts.get(parsed.deviceId) ?? [0, 0]; n[0]++; if (event.status === 'waiting') n[1]++; counts.set(parsed.deviceId, n); }
        const signature = JSON.stringify([event.status, event.updatedAt, event.instructionRevision, event.resultLength, event.error, event.pendingMessages, event.telemetry]);
        if (remotePushed.get(row.taskId) !== signature && remoteAgentPort.pushTask(parsed.deviceId, event)) remotePushed.set(row.taskId, signature);
      }
      // 設定 › リモートの端末の行の「任された作業 N・承認待ち M」。数が変わったときだけ配り直す
      const sig = JSON.stringify([...counts].sort());
      if (sig !== remoteStatsSignature) { remoteStatsSignature = sig; remote.touchStatus(); }
    } catch (e) { console.error('  任された作業の状態を端末へ知らせられなかった:', String(e?.message ?? e)); }
  }, 30);
  remotePushTimer.unref?.();
}

/** 完了通知の代わり。依頼元（端末）へ最後の状態を便りで届ける。端末がつながっていなければ requeue（つながり直したとき届ける） */
async function remoteDeliver(tasks) {
  const deviceId = parseRemoteOwner(tasks[0].parentSessionId)?.deviceId;
  if (!deviceId || !remoteAgentPort.online(deviceId)) return 'requeue';
  for (const task of tasks) remoteAgentPort.pushTask(deviceId, remoteTaskEvent(task));
  return 'ok';
}

/** 口の委譲の本体。device は { id, name, platform }、requester は端末の会話（normalizeRequester の形）。AgentError か Error を投げる */
async function remoteAgentInvoke({ device, requester, op, args, signal, valid = () => true }) {
  const lng = agentLocaleOf(requester.locale) ?? currentLocale();
  const owner = remoteOwnerId(device.id, requester.sessionId);
  if (op === 'delegate') return remoteDelegate({ device, requester, args, signal, lng, owner, valid });
  // このホストの接続先・使用枠の読み出し（読むだけ。手元の pleiad_usage と同じ答え。backend を省けば使えるものすべて）
  if (op === 'usage') return readAgentUsage(args.backend, lng, { remote: true });
  if (op === 'send') {
    if (!canDelegate(requester.mode)) throw new AgentError('READ_ONLY_MODE', agentT(lng, 'delegation.readOnly'));
    // 子の設定を替える（backend・model・effort・account）は、ホストのタスクに使えない
    if (TASK_SETTINGS.some(k => args[k] !== undefined)) throw new AgentError('UNSUPPORTED', agentT(lng, 'delegation.remote.settingsUnsupported'));
  }
  // 依頼元が「子にも許可」の一覧を送ってきたときだけ（古い端末は送らない = 従来どおり）。走り出した子へも、依頼元の今の一覧を届かせる:
  // 子の会話の一覧は共通部分へ狭めるだけで広げない。終わった子を起こし直す send は、このホストが今の一覧に無ければ断る（走っている間の send・status・wait・cancel は通す）
  if (Array.isArray(requester.childHosts)) {
    const task = agentTasks.get(String(args.taskId ?? ''));
    if (task && task.parentSessionId === owner) {
      if (task.sessionId) await narrowRemoteChildHosts(task.sessionId, requester.childHosts);
      if (op === 'send' && !REMOTE_ACTIVE.has(task.status)) {
        const own = remote.hostInfo()?.hostId ?? null;
        if (!own || !requester.childHosts.includes(own)) throw new AgentError('NOT_ALLOWED', agentT(lng, 'delegation.remote.childHostNotAllowedHere'));
      }
    }
  }
  const clean = {};
  for (const k of ['taskId', 'offset', 'seconds', 'message']) if (args[k] !== undefined) clean[k] = args[k];
  const out = await agentTasks.call(owner, REMOTE_TASK_TOOLS[op], clean, signal, lng);
  // 許可を切る・取り消す・すべて止めるが、確かめた後に入っていたら、起こした子を止める
  if (op === 'send' && !valid()) { await agentTasks.cancel(String(clean.taskId)).catch(() => {}); throw new AgentError('NOT_ALLOWED', agentT(lng, 'delegation.remote.cutOff')); }
  // 端末が写している行を更新できるよう、タスクの今の状態を添える（pleiad_task_list は行の配列なので添えない）
  if (op !== 'list' && out?.taskId) {
    const row = agentTasks.get(out.taskId);
    const result = row ? { ...out, task: remoteTaskEvent(row) } : out;
    // send は、この呼び出しが受け付けた指示の記録（表示契約の形）も添える。端末は次の読み出しを待たずに受付位置へ指示の行を出せる（古い端末はこの項目を無視する）
    if (op === 'send' && out.instruction) result.instruction = viewInstructions([out.instruction])[0];
    return result;
  }
  return out;
}

/** 会話の「子にも許可」のホストの記録（sessions.setChildHosts が書く）。無ければ null */
async function childHostsRecord(sessionId) {
  const rec = (await store.get(sessionId)).childHosts;
  return rec && Array.isArray(rec.hosts) ? rec : null;
}


async function remoteDelegate({ device, requester, args, signal, lng, owner, valid = () => true }) {
  if (!canDelegate(requester.mode)) throw new AgentError('READ_ONLY_MODE', agentT(lng, 'delegation.readOnly'));
  if (!valid()) throw new AgentError('NOT_ALLOWED', agentT(lng, 'delegation.remote.cutOff'));
  // 払い先（requester.billing）を載せない古い端末の新しい委譲は、個人への誤請求を避けるため子を作る前に断る。端末の更新が要ると分かる文を返す。
  // クラウドのホストは端末の値を使わずホストの組織に付けるので断らない（個人・組織・unavailable は載っているので通る。status・send などの既存の子の操作は対象外）
  if (BOOT_ENV.PLEIAD_KIND !== 'cloud' && !requester.billing) throw new AgentError('UPDATE_REQUIRED', agentT(lng, 'delegation.remote.requesterUpdateRequired'));
  // 依頼元の会話に「子にも許可」の一覧があれば、このホストがそこに入っているか確かめる（送る側の確認とは別に、受ける側でも守る。
  // 一覧の無い依頼は古い端末のもの = 一覧の制限なし）。孫の委譲（A→B→C）は、根の会話の一覧が requester に載って届く
  if (Array.isArray(requester.childHosts)) {
    const own = remote.hostInfo()?.hostId ?? null;
    if (!own || !requester.childHosts.includes(own)) throw new AgentError('NOT_ALLOWED', agentT(lng, 'delegation.remote.childHostNotAllowedHere'));
  }
  // account はこのホストの接続先（usage の依頼で端末が読んだ名前）。routeDelegation が手元の account と同じ規則で確かめる
  // （登録に無い・ログインが無い・backend なし・アカウントを選べない backend は、選べる名前を添えて断る。ほかのアカウントへ黙って切り替えない）
  // 端末が余計な項目（remote など）を足しても通さない
  const clean = {};
  for (const k of REMOTE_DELEGATE_KEYS) if (args[k] !== undefined) clean[k] = args[k];
  if (clean.isolate !== undefined && typeof clean.isolate !== 'boolean') throw new Error(agentT(lng, 'tasks.isolateInvalid'));
  // 作業場所はホストのパスとホストの規則で解釈する（省けばホストのホーム）。端末の cwd は使わない
  const cwd = path.resolve(os.homedir(), typeof clean.cwd === 'string' && clean.cwd.trim() ? clean.cwd : '.');
  // 料金の払い先は依頼元の会話のもの（端末が送る。載っていない依頼は上で断る。クラウドのホストはホストの組織で null）。難しさの判定と、この後ホストに作る子の会話の作業場所に使う
  const billing = remoteRequesterBilling(requester);
  const routed = await routeDelegation(clean, lng, cwd, owner, billing).catch(err => {
    if (err.code === 'MANAGED_BACKEND_DENIED') throw new AgentError(err.code, err.message);
    throw err;
  });
  const child = getBackend(routed.backend);
  if (!child) throw new Error(agentT(lng, 'delegation.backendDisabled'));
  // 子の承認モードは依頼元（端末の会話）の位置まで継ぐ。手元の委譲と同じ resolveDelegatedMode（上限はホスト側に持たない）
  const decided = resolveDelegatedMode({ parentMode: 'cap', parentModes: { cap: requester.mode }, childModes: child.modes() });
  if (decided.escalation) {
    // 引き上げが要る（収まる委譲先が無い・範囲を強制できないエンジンに確認なしを渡す）。子は作らず、端末の依頼元の会話で 1 回だけ確かめさせる
    const key = crypto.createHash('sha256').update(JSON.stringify([child.id, decided.mode, requester.mode.scope, requester.mode.autonomy, requester.mode.enforced])).digest('hex').slice(0, 24);
    if (args.confirm !== key) return { plan: { key, backend: child.id, agent: child.label, mode: child.modes()[decided.mode]?.label ?? decided.mode, modeId: decided.mode } };
  }
  const verdict = await worktreeHost.decideIsolation({ cwd, isolate: clean.isolate });
  const row = await agentTasks.call(owner, 'pleiad_delegate', {
    ...routed, cwd, isolate: verdict.isolate, ...(decided.mode ? { mode: decided.mode } : {}),
    remote: { deviceId: device.id, deviceName: device.name, sessionId: requester.sessionId, title: requester.title, locale: lng, mode: requester.mode,
      supportsPleiadTaskIds: requester.supportsPleiadTaskIds,
      ...(Array.isArray(requester.childHosts) ? { childHosts: requester.childHosts } : {}),
      ...(typeof billing?.workspaceId === 'string' ? { workspaceId: billing.workspaceId } : {}) },
  }, signal, lng);
  // 子を作っている間に、許可を切る・取り消す・すべて止めるが入っていたら、できた子を止めて断る（端末は子の ID を知らないまま、誰も追わない子を走らせない）
  if (!valid()) { await agentTasks.cancel(row.taskId).catch(() => {}); throw new AgentError('NOT_ALLOWED', agentT(lng, 'delegation.remote.cutOff')); }
  if (row.sessionId) store.recordChange(row.sessionId, { by: 'agent', via: 'remote', byDevice: device.id, field: 'op', to: 'delegation.delegate', reason: null }).catch(() => {});
  if (routingSettingsCache.enabled && ROUTING_USAGE_AUTO) routingUsage.refresh().catch(() => {});
  const stored = agentTasks.get(row.taskId);
  return { task: remoteTaskEvent(stored ?? row) };
}

// 経過の読み出し（口の view。人の操作）。この端末が任せた子とその子孫だけを読む。残すのは最初の 1 回の「読んだ」だけ（会話の中身は残さない）
const remoteViewSeen = new Set();   // `${deviceId}:${taskId}`。最初の 1 回だけ子の会話の変更の記録へ残す
function remoteViewRecorded(entry) {
  const key = `${entry.deviceId}:${entry.taskId}`;
  if (remoteViewSeen.has(key)) return;
  remoteViewSeen.add(key);
  if (remoteViewSeen.size > 2000) remoteViewSeen.delete(remoteViewSeen.values().next().value);
  const sessionId = agentTasks?.get(String(entry.taskId))?.sessionId;
  if (sessionId) store.recordChange(sessionId, { by: 'human', via: 'remote-device', byDevice: entry.deviceId, field: 'op', to: 'delegation.view', reason: null }).catch(() => {});
}
/**
 * 子孫の要約（端末の一覧へ字下げの行で出す分）と、読み出しの答えの task。題・状態・親だけで、結果・作業場所は載せない。
 * 依頼文も載せないが、題の無い子は依頼文の最初の行（80 字）を題にする（一覧の行の名前。docs/specs/remote-relay.md）
 */
function remoteDescendantEvent(row, parentTaskId) {
  const ev = remoteTaskEvent(row);
  const first = String(row.task ?? '').split('\n').find(line => line.trim())?.trim().replace(/\s+/g, ' ') ?? '';
  return { taskId: ev.taskId, parentTaskId, sessionId: ev.sessionId, title: ev.title ? String(ev.title).slice(0, 200) : (first.slice(0, 80) || null), status: ev.status, rawStatus: ev.rawStatus,
    backend: ev.backend, model: ev.model, effort: ev.effort, createdAt: ev.createdAt, updatedAt: ev.updatedAt, error: ev.error };
}
/**
 * 端末の画面の経過の読み出し（口の view。docs/specs/remote-relay.md）。見せる範囲は、この端末が任せた子（remoteRowsOf）とその子孫だけ。
 * 読むだけ。末尾 40 発言・ツールの出力 1 つ 2 KB・考えた内容 4 KB・画像と添付は枠だけ・発言 1 件 48 KB・答え全体を口の上限の内側に絞って返す
 * （core/remote/agent-view.mjs）。task は子孫の要約と同じ形（結果・作業場所は運ばない。端末は一覧の行の状態を替えるだけに使う）。
 * 走っているターンは、手元の委譲の詳細と同じく履歴＋出来事の畳み込み（streamMessages）を 1 つの発言の並びにして返す。cursor は続きの位置（発言の位置と先頭の署名）
 */
async function remoteAgentView({ device, taskId, cursor }) {
  const tree = remoteTreeOf(device.id);
  const row = tree.find(r => r.taskId === taskId);
  if (!row) throw new AgentError('NOT_FOUND', 'no such task');
  let all = [];
  const sessionId = row.sessionId;
  if (sessionId) {
    const turn = runtime.turns.get(sessionId);
    if (turn) {
      const live = turn.stream;
      all = [...live.messages, ...(live.user ? [live.user] : []), ...streamMessages(live.events, { backend: row.backend, model: row.model, initialMessageId: live.initialMessageId }).messages];
    } else {
      all = (await history.loadTranscript(sessionId, await resolveBackendForSession(sessionId))).messages;
    }
  }
  const subs = sessionId ? (agentTasks.descendants([sessionId]) ?? []) : [];
  const taskBySession = new Map([...tree.filter(r => r.sessionId).map(r => [r.sessionId, r.taskId]), ...subs.map(r => [r.sessionId, r.taskId])]);
  // 子孫の要約は、走っているもの・新しいものを優先して 40 件まで。省いた件数も返す
  const picked = pickDescendants(subs, { isLive: r => REMOTE_ACTIVE.has(r.status) });
  return viewAnswer(all, cursor, {
    // 根の親は仮の親（remote:<deviceId>:…）なので null になる
    task: remoteDescendantEvent(row, taskBySession.get(row.parentSessionId) ?? null),
    sessionId: sessionId ?? null,
    instructions: viewInstructions(agentTasks.instructions(row.taskId)?.instructions),
    descendants: picked.rows.map(r => remoteDescendantEvent(r, taskBySession.get(r.parentSessionId) ?? null)),
    descendantsOmitted: picked.omitted,
    waiting: remoteWaiting(row),
  });
}

/** 端末ごとの、任された作業の数（設定 › リモートの端末の行）。active は動いているもの（任された子の子孫も数える）、waiting はそのうち承認待ち */
function remoteAgentStats(deviceId) {
  const rows = remoteTreeOf(deviceId).filter(r => REMOTE_ACTIVE.has(r.status));
  return { active: rows.length, waiting: rows.filter(remoteWaiting).length };
}
/**
 * この端末から任された作業をすべて止める（「すべて止める」・端末の取り消し）。任された子とその子孫のすべて（終わった子の下で動いている孫も）を止め、
 * 子の会話は「止めた」印を付ける（あとから届く孫の完了通知で新しいターンを始めない）。作りかけの依頼は打ち切る（子を作らせない）
 */
async function remoteAgentStopAll(deviceId) {
  remoteAgentPort.cutOff(deviceId);
  const roots = remoteRowsOf(deviceId).filter(r => r.sessionId);
  const now = new Date().toISOString();
  for (const row of roots) {
    const delegation = (await store.get(row.sessionId).catch(() => ({}))).delegation;
    if (delegation?.remote && !delegation.remote.stoppedAt) await store.setSessionData(row.sessionId, 'delegation', { ...delegation, remote: { ...delegation.remote, stoppedAt: now } }, { durable: true }).catch(() => {});
  }
  // 状態によらず、任された子ごとに cancel を呼ぶ（cancel は子孫へ連鎖する。終わった子の孫も止まる）。子の会話の今のターンも止める
  for (const row of remoteRowsOf(deviceId)) {
    if (row.sessionId) runtime.turns.get(row.sessionId)?.ac.abort();
    await agentTasks.cancel(row.taskId).catch(() => {});
  }
}

const agentOpIds = {
  pleiad_delegate: 'delegation.delegate', pleiad_task_status: 'delegation.taskStatus', pleiad_task_wait: 'delegation.taskWait',
  pleiad_task_send: 'delegation.taskSend', pleiad_task_cancel: 'delegation.taskCancel', pleiad_task_list: 'delegation.taskList', pleiad_usage: 'delegation.usage',
};
const agentBridge = createAgentBridge({ call: async (owner, name, args, { locale } = {}) => {
  const recordDelegate = name === 'pleiad_delegate' ? runtime.turns.get(owner)?.control.recordDelegate : null;
  const result = await opsRegistry.invoke({ by: 'agent', via: 'mcp', sessionId: owner }, agentOpIds[name], args, opsDeps(locale));
  if (!result.ok) throw new Error(result.error);
  recordDelegate?.(args, result.result);
  return result.result;
},
// pleiad_delegate の host に書けるホスト（端末側・ホスト側の両方がオンのもの。オフラインの印つき）。無ければ host の引数自体を出さない
hosts: () => remoteDelegation?.describe() ?? [],
// backend に書けるエージェントは、有効なもの（PLEIAD_BACKENDS）
backends: () => listBackends().map(b => b.id),
managed: managedBackendIds !== null,
// pleiad_delegate の kind に書ける作業の種類（設定 › 委譲で利用者が直せるので、都度設定から引く）
kinds: () => routingSettingsCache.kinds,
// 委譲先の自動選択が有効か。無効なら instructions とツールの説明を「backend を必ず書く」文にする（都度設定から引く）
routing: () => routingSettingsCache.enabled });

// ---- 委譲先の自動選択 ------------------------------------------------------
// 設定は prefs.json の delegationRouting（未設定の項目は既定値）。自動選択に使うキーは設定 › API キー（core/api-keys.mjs）で選んだもの
// （uses の judge:routing。判定のモデルは OpenRouter でキーは 1 つ）で、画面へは hasKey と選んだキーの id（keyRef）だけ返す。選ぶまでは何も送らない
// 前の版の判定の項目（judgeByKind・escalateToQwen・escalateToCerebras）とクリエイティブの段（tv）は読むときに今の形へ直し、次に保存するときに書き直す
const managedDefaultCandidates = PLUS_FALLBACK_MODEL_IDS.map(model => `pleiad-agent:${model}`);
function managedRoutingSettings(settings) {
  if (!managedBackendIds) return settings;
  return { ...settings, tiers: Object.fromEntries(Object.entries(settings.tiers).map(([tier, candidates]) => {
    const allowed = candidates.filter(candidate => backendAllowed(parseCandidate(candidate, { allowDefault: true })?.backend));
    // 管理下のクラウドで選べるのは Pleiad Agent だけ。既定の段（他社の候補）が全部落ちたときは、
    // Plus のモデルを低い段から順に試せるようにしておく（強さは段の既定が付ける）
    return [tier, allowed.length ? allowed : managedDefaultCandidates];
  })) };
}
let routingSettingsCache = managedRoutingSettings(normalizeSettings((await store.getPrefs()).delegationRouting));
// Pleiad の指示（core/pleiad-instructions.mjs）。prefs.json の plyInstructions。まだ無ければ既定の組
// これは「この PC の層」（札・場所・pin を含む）。アカウントの層は <data>/skills/.account/instructions.json（Plus の同期が運ぶ。変えた項目だけ）。
// 今の指示は 2 つの層を項目ごと・欄ごとに重ねたもの（layerInstructions）。アカウントの層が空なら、この PC の層そのまま
let hostInstructionsCache = await (async () => { const prefs = await store.getPrefs(); return normalizePleiadInstructions(prefs.plyInstructions, currentLocale(), { keepStubs: true }); })();
const pleiadLayerFiles = createLayerFiles(store.dataDir);
const pleiadSkills = createPleiadSkills(store.dataDir, { files: pleiadLayerFiles });
// アカウントの層も同じ移行で外す。済んだ印は instructions.json の migrations に残し、Plus の同期でほかの PC へも届く
try {
  await pleiadLayerFiles.account.update('instructions', (cur) => migrateRetiredDefaultInstructionsFile(cur)?.value);
} catch (e) { console.error('  failed to remove retired default account instructions', String(e?.message ?? e)); }
let accountInstructionsCache = [];
/** アカウントの層の指示を読み直す（同期で届いた変更も、読むたびに入る）。読めなければ空の層 */
async function loadAccountInstructions() {
  accountInstructionsCache = normalizeAccountInstructions(await pleiadLayerFiles.account.read('instructions').catch(() => null));
  return accountInstructionsCache;
}
await loadAccountInstructions();
const effectiveInstructions = () => layerInstructions(hostInstructionsCache, accountInstructionsCache);
/** 設定 › コンテキストの「Pleiad の指示」。文は画面の言語。委譲と連動の項目は今の委譲先の自動選択の有無を反映する */
const instructionsState = () => screenState(effectiveInstructions(), currentLocale(), { routing: routingSettingsCache.enabled });
/** 1 つの変更を、どちらの層へ入れるか決める（action.scope: account / host（既定））。保存はしない。重ねた後の並びも返す */
function planInstructions(action) {
  if (action?.action === 'move') {
    const moved = moveInstruction(hostInstructionsCache, accountInstructionsCache, { id: action.id, to: action.to, leaveAccount: action.leaveAccount });
    return { scope: 'move', ...moved, effective: layerInstructions(moved.host, moved.account) };
  }
  const { scope = 'host', ...rest } = action ?? {};
  if (scope === 'account') {
    const account = changeAccountInstructions(accountInstructionsCache, rest, currentLocale());
    return { scope, account, effective: layerInstructions(hostInstructionsCache, account) };
  }
  const host = changeHostInstructions(hostInstructionsCache, accountInstructionsCache, rest, currentLocale());
  return { scope, host, effective: layerInstructions(host, accountInstructionsCache) };
}
const routingEndpoint = (billing = null) => apiKeys.useEndpoint(JUDGE_USE, billing);
/** API キー・割り当てが変わったとき（core/api-keys.mjs の onChange）。使う側の画面を更新する */
async function apiKeysChanged(change = {}) {
  if (change.uses?.includes('call:reply')) void calls?.refreshReplies();
  emitGlobal({ type: 'apiKeysChanged', autoPlus: change.autoPlus === true, sessionId: null });
  // API キーの値・一覧が変わった。伏せる値を読み直し、消したキーの使い道（環境変数）を外す
  secrets.invalidate();
  if (change.keys) await secrets.pruneKeyUses().catch(() => {});
  await refreshSecretMask();
  await refreshRunningSecrets();
  const uses = change.uses ?? [];
  if (uses.some(u => u.startsWith('judge:'))) emitGlobal({ type: 'delegationRoutingChanged', change: 'settings', sessionId: null });
  if (change.endpoints) emitGlobal({ type: 'compatEndpointsChanged', sessionId: null });
}
/** 秘密情報と変数が変わったとき（core/secrets.mjs の onChange）。画面へ知らせ、伏せる値を読み直す（値は載せない） */
async function secretsChanged(change = {}) {
  // 値を使う次のコマンド・通知が先に出ないよう、マスクと既存の注入先の更新まで待つ。
  await refreshSecretMask();
  if (!change.use) await refreshRunningSecrets();
  emitGlobal({ type: 'secretsChanged', sessionId: null });
  if ((change.layers ?? []).includes('account') && !change.synced && !change.use) {
    for (const fn of accountSecretsListeners) { try { fn(); } catch {} }
  }
}
const routingUsage = createUsageMonitor({
  backends: listBackends,
  installed: id => installation(id).installed,
  read: providerQuota,
  candidates: async () => [...new Set([
    ...[routingSettingsCache, ...await folderRoutingSettings()].flatMap(settings => levelOrder(settings).flatMap(level => settings.tiers[level] ?? [])),
    ...(await botHost?.opsDeps().bots.list() ?? []).filter(bot => !bot.plain).flatMap(bot => botCandidates(botRoutingSettings(bot))),
  ])],
  // 候補に書かれたアカウントの一覧で確かめる。アカウントごとに一覧を持つエージェント（'token'）だけ（ほかのエージェントはこれまでどおりバックエンドの一覧）
  scopeForAccount: async (b, acct) => {
    if (!acct || accountKind(b) !== 'token') return b;
    try {
      const account = await accountResolve(b, acct);
      return account ? await backendForAccount(b, account) : null;
    } catch { return null; }
  },
  // 設定画面の「一覧に見当たらない」の注意だけに使う（振り分けは一覧で飛ばさない）。一覧の id のほか、行の resolvedModel に一致する名前も「ある」。
  // passive（アカウントごとに一覧を持つエージェントを、監視が頼むとき）は、手元の一覧だけで答える（一覧の CLI を起こさない・待たない・取り直しの確かめをしない。
  // 起こすのは先読み（warm）だけで、アカウントを 1 つずつ順に。先読みと同じ作業場所の一覧を読む）
  modelKnown: async (b, model, _account, { passive = false } = {}) => {
    const cwd = passive ? os.homedir() : process.cwd();
    return await validModel(b, model, cwd, '', { passive }) || Boolean(await b.matchModel?.(model, cwd, ...(passive ? [{ passive: true }] : [])).catch(() => null));
  },
  // 一覧を引き直す（warmModels）のは、アカウントごとに一覧を持つエージェント（'token'）だけ。起動時の先読みと同じ作業場所（ホーム）で、
  // ログイン中＋登録済みのアカウントを順に引き、30 分に 1 回まで（成否・ログイン中の状態によらない。未ログインや失敗が続いても繰り返さない）。
  // ほかのエージェントはこれまでどおり、ログインの確認（agy はこれで一覧を覚える）だけ。方針は createUsageWarm（core/delegation-usage.mjs）
  warm: createUsageWarm({ warmModels: b => warmBackendModels(b, os.homedir()) }),
  claudeIdentities: () => claudeAccounts.identities(),
  onChange: () => {
    emitGlobal({ type: 'delegationRoutingChanged', change: 'usage', sessionId: null });
    // 使用量を読み直したら、休憩中の bot の候補も見直す（1 つでも使えれば休みを解く）
    void botHost?.recheckResting?.({});
  },
});
// 取り始めるのは待ち受けてから（announce）。onChange が画面へ配るので、runtime ができる前に呼ばない。
// PLEIAD_ROUTING_USAGE=off なら定期的には取らない（テストの既定。agy などの子プロセスを勝手に起こさない）
const ROUTING_USAGE_AUTO = process.env.PLEIAD_ROUTING_USAGE !== 'off';

/**
 * kind を確かめ、backend が無ければ委譲先を選ぶ。返すのは agentTasks.call に渡す引数（routing・account を足したもの）。
 * cwd は委譲先の作業場所（モデルの一覧は場所の設定で変わりうるので、選んだモデルをそこで確かめ直す）。
 * remoteBilling はほかの端末から任された分の払い先（remoteRequesterBilling。null は個人）
 */
async function routeDelegation(args, lng, cwd, ownerSession = null, remoteBilling = null) {
  assertBackendAllowed(args.backend);
  const settings = await routingSettingsFor(cwd);
  if (!kindOrder(settings).includes(args.kind)) throw new Error(agentT(lng, 'routing.kindRequired', { kinds: kindList(lng, settings.kinds) }));
  // 依頼元が渡す難しさは、自動で選ばせるときだけ（委譲先を固定したなら選ぶ段が無い）
  if (args.difficulty !== undefined) {
    if (!['low', 'mid', 'high'].includes(args.difficulty)) throw new Error(agentT(lng, 'routing.difficultyInvalid'));
    if (args.backend !== undefined || args.endpoint !== undefined) throw new Error(agentT(lng, 'routing.difficultyAutoOnly'));
  }
  // 依頼元が名指しした互換の接続先。account とは一緒に書けない。backend を省けば接続先のエージェント。
  // 段に無い接続先も通す（明示したものは通す。と同じ）。自動の選択が無効でも頼める
  if (args.endpoint !== undefined) {
    if (args.account !== undefined) throw new Error(agentT(lng, 'delegation.endpointWithAccount'));
    if (args.backend !== undefined && typeof args.backend !== 'string') throw new Error(agentT(lng, 'delegation.backendDisabled'));
    const chosen = await requestedEndpoint(args.endpoint, lng, args.backend);
    assertBackendAllowed(chosen.agent);
    if (!getBackend(chosen.agent)) throw new Error(agentT(lng, 'delegation.backendDisabled'));
    return { ...args, backend: chosen.agent, endpoint: chosen.endpoint,
      routing: pinnedRouting({ kind: args.kind, backend: chosen.agent, model: args.model, endpoint: chosen.endpoint, endpointLabel: chosen.label }) };
  }
  if (args.backend !== undefined) {
    if (args.account === undefined) return { ...args, routing: pinnedRouting({ kind: args.kind, backend: args.backend, model: args.model }) };
    // 依頼元が選んだアカウント。使用枠が満杯でも先回りして断らない
    const backend = getBackend(args.backend);
    if (backend && !accountKind(backend)) throw new Error(agentT(lng, 'routing.accountClaudeOnly', { backend: String(args.backend) }));
    if (!backend) throw new Error(agentT(lng, 'delegation.backendDisabled'));
    const chosen = await requestedAccount(args.account, lng, backend);
    return { ...args, account: chosen.account, routing: pinnedRouting({ kind: args.kind, backend: args.backend, model: args.model, account: chosen.account, accountLabel: chosen.label }) };
  }
  // 自動選択が無効なら、ほかの引数より先に backend を求める（account だけ書いた依頼に「自動で選ばせるなら account を省いて」と返さない）
  if (!settings.enabled) throw new Error(agentT(lng, 'routing.backendRequired', { backends: listBackends().map(b => b.id).join(', ') }));
  // account は委譲先を固定したときだけ（自動の振り分けはアカウントも使用量で選ぶ）
  if (args.account !== undefined) throw new Error(agentT(lng, 'routing.accountPinOnly'));
  if (args.model !== undefined || args.effort !== undefined) throw new Error(agentT(lng, 'routing.pinOnly'));
  // 依頼文は判定のモデルへ送る前に確かめる（agentTasks と同じ上限）
  if (typeof args.task !== 'string' || !args.task.trim() || args.task.length > 60000) throw new Error(agentT(lng, 'tasks.textLength', { name: 'task', max: 60000 }));
  const kindEntry = kindAt(settings, args.kind);
  const row = settings.table[args.kind];
  const sameLevel = row.length === 3 && row.every(level => level === row[0]);
  // 依頼元が難しさを渡したときは判定役を呼ばない（使用量の取り直しだけ待つ）
  const parentDifficulty = args.difficulty;
  // ほかの端末から任された分（ownerSession はこのホストの会話ではなく記録が無い）は、端末が送った依頼元の会話の払い先に付ける
  // （この後ホストに作る子の会話と同じ所）。古い端末は送らないので個人。端末が読めなかった（unavailable）ときは判定を止める
  const judgeBilling = !ownerSession || parentDifficulty !== undefined ? null
    : isRemoteOwner(ownerSession) ? requesterTurnBilling(remoteBilling, { purpose: 'judge' })
    : await proxyBilling(ownerSession, 'judge');
  const [judged] = await Promise.all([
    sameLevel || parentDifficulty !== undefined ? { judge: 'none', signals: null, probabilities: null, fallback: 'same_level' }
      : judgeDifficulty({ kind: kindEntry?.name || args.kind, task: args.task, judge: settings.judge, endpointOf: () => routingEndpoint(judgeBilling) }),
    // 起動直後でまだ一度も取れていない、または古ければ取り直し、判定と同じだけ待つ
    routingUsage.ensureFresh(JUDGE_TIMEOUT_MS),
  ]);
  // 選んだ候補を確かめ直す。一覧では裁かず、有効なエージェントとモデル名の形だけを見る。
  const rejected = {};
  const endpoints = await routingEndpoints([], settings);
  let ok, routing;
  for (;;) {
    ({ ok, routing } = route({ kind: args.kind, judged, difficulty: parentDifficulty, settings, usage: routingUsage.snapshot(), now: Date.now(), rejected, blocked: slotBlocked, endpoints }));
    if (!ok) break;
    const picked = routingBackend(routing.target);
    // モデルが一覧にあるかは見ない（使えるかは CLI/API が決め、断られたら次の候補で作り直す）。
    // 見るのは、エージェントが有効か・モデル名の形だけ（互換の接続先の候補は、接続先を持てるエージェントか）
    if (picked) break;
    rejected[targetCandidate(routing.target)] = getBackend(routing.target.backend) ? 'model_unknown' : 'unavailable';
  }
  if (!ok) {
    // 候補の行は言語によらない形（画面の委譲カードがこの行を読んで理由ごとにまとめる。web/delegation-routing-view.mjs の parseRoutingFailure）
    const skipped = formatSkippedCandidates(routing.skipped);
    throw new Error(agentT(lng, 'routing.exhausted', { kind: args.kind, difficulty: routing.difficulty, avoidPercent: settings.avoidPercent, skipped }));
  }
  const { backend, model, account, endpoint } = routing.target;
  return { ...args, backend, model, account: account ?? '', ...(endpoint ? { endpoint } : {}), routing };
}

/**
 * 画面が「Pleiad Plus」の行を描くための、キーを含まない状態（設定 › 委譲）。
 * state は /v1/auth/config、status は GET /v1/account。limitReached は今月の上限に達した（使い切った、または中継が credit_exhausted を返した月）。
 */
async function plusKeyInfo() {
  const snap = plusSession.snapshot?.() ?? {};
  const account = snap.account ?? null;
  const credit = await apiKeys.plusCredit().catch(() => null);
  const credits = Number(account?.usage?.credits), limit = Number(account?.limits?.creditsPerMonth);
  return {
    available: snap.available !== false,
    state: snap.state ?? null,
    signedIn: snap.signedIn === true,
    status: account?.status ?? null,
    email: account?.email ?? null,
    reachable: snap.reachable !== false,
    limitReached: Boolean(credit) || (Number.isFinite(credits) && Number.isFinite(limit) && credits >= limit),
    resetAt: credit?.resetAt ?? account?.usage?.resetAt ?? null,
    profileUrl: snap.urls?.profile ?? null,
  };
}
/** 自動選択に使うキーの画面向けの形。via はどちらを選んでいるか（値は返さない）。plus は plusKeyInfo */
async function keyChoiceInfo(use) {
  const refs = await apiKeys.usesState();
  const ref = refs[use] ?? null;
  const via = ref === 'plus' ? 'plus' : ref ? 'key' : null;
  return { via, hasKey: await apiKeys.hasUse(use).catch(() => false), keyRef: via === 'key' ? ref : null, plus: await plusKeyInfo() };
}
/** 設定 › 委譲（段 B の画面）が読む今の状態。キーは hasKey だけ */
function routingBackend(target) {
  const backend = getBackend(target.backend);
  if (!backend || (target.endpoint && !endpointCapable(backend))) return null;
  return target.model == null || target.model === '' || isModelId(target.model) ? backend : null;
}

async function confirmRoutingTarget(target, cwd, { usePreferences = false } = {}) {
  const raw = routingBackend(target);
  if (!raw) return null;
  const endpoint = target.endpoint ?? '';
  const account = endpoint ? '' : target.account ?? '';
  if (account && !accountKind(raw)) return null;
  if (endpoint) await compatEndpoints.resolve(endpoint, raw.id);
  const credentials = account ? await accountResolve(raw, account) : null;
  if (account && !credentials) return null;
  const backend = endpoint ? raw : await backendForAccount(raw, credentials);
  const model = usePreferences ? await resolveModel(null, target.model ?? undefined, backend, cwd, endpoint) : target.model ?? '';
  if (target.model && !model) return null;
  return { backend, model, account, endpoint };
}

async function routedEffort({ settings, tier, candidate, backend, model, cwd, endpoint }) {
  const row = await endpointRow(endpoint);
  const decided = decideEffort({ settings, tier, candidate, capability: await effortCapability(backend, model, cwd, row) });
  return { decided, effort: await resolveEffort(null, decided.send, backend, model, cwd, row) };
}

function botSlotBlocked(backend, model, account) {
  const held = slotBlocked(backend, model, account);
  return held?.reason === 'recently_limited' || held?.reason === 'retry_waiting' ? held : null;
}

async function routeBotSession(bot, meta, { limited = false, channel, cwd, sessionId } = {}) {
  const settings = botRoutingSettings(bot);
  const candidates = botCandidates(settings);
  if (bot.plain || candidates.length < 2) return undefined;
  const primary = candidates[0];
  const parse = candidate => parseCandidate(candidate, { allowDefault: true });
  const pinned = candidates.includes(meta?.bot?.routingCandidate) ? meta.bot.routingCandidate : primary;
  const endpointStates = await routingEndpoints(candidates.map(c => parse(c)?.endpoint).filter(Boolean));
  const usage = routingUsage.snapshot();
  const original = parse(pinned);
  const checked = original && original.model == null && meta?.backend === original.backend && meta.model
    && (meta.claudeAccount ?? '') === (original.account ?? '') && (meta.compatEndpoint ?? '') === (original.endpoint ?? '')
    ? candidateId(original.backend, meta.model, original.account, original.endpoint) : pinned;
  const blocked = (b, m, a) => botSlotBlocked(b, m, a ?? limitAccount(b, ''));
  const state = checkCandidate(checked, { usage, settings, now: Date.now(), blocked, endpoints: endpointStates, limitsOnly: true });
  const hitLimit = !getBackend(original?.backend) || limited || ['recently_limited', 'retry_waiting', 'quota_high'].includes(state.reason);
  if (!hitLimit) {
    const keep = !!original && meta?.backend === original.backend;
    if (keep && pinned !== primary) {
      const mode = resolveBotRoutingMode(bot.mode, sessionBackend(bot.backend), getBackend(meta.backend));
      if (!mode) throw new Error('The selected bot candidate no longer supports the approval mode');
      if (meta.mode !== mode) await store.setMode(sessionId, mode);
    }
    return { candidate: pinned, keep, target: null };
  }

  const parent = sessionBackend(bot.backend);
  if (!parent?.modes()) return null;
  const rejected = Object.assign(Object.create(null), { [pinned]: 'recently_limited' });
  const location = cwd ?? meta?.cwd ?? channel?.cwd ?? bot.folders?.[0]?.path ?? os.homedir();
  const { picked } = await pickBotCandidate(settings, { rejected, blocked, endpointStates, usage, cwd: location, accept: async ({ candidate, tier, backend, model, account, endpoint }) => {
    const mode = resolveBotRoutingMode(bot.mode, parent, backend);
    if (!mode) throw new Error('Approval mode unavailable');
    const { effort } = await routedEffort({ settings, tier, candidate, backend, model, cwd: location, endpoint });
    const retarget = meta?.backend === backend.id && (meta.compatEndpoint ?? '') === endpoint
      && (endpoint || (meta.claudeAccount ?? '') === account);
    return { candidate, keep: false, retarget, target: { backend, mode, model, effort, account, endpoint } };
  } });
  return picked;
}

/**
 * bot の候補（段の順）から、上限で止まった枠・使えない候補を飛ばして先頭の使える候補を選ぶ（会話のターンと心拍の安い判断で共通）。
 * accept は選んだ候補（確かめ済み）を受けて結果を返す。投げれば、その候補を使えないものとして次へ進む。
 * 返りは { picked, skipped }。選べなければ picked は null で、skipped は飛ばした候補の行（blocked の枠は until を持つ）
 */
async function pickBotCandidate(settings, { rejected, blocked, endpointStates, usage, cwd, accept }) {
  const base = settings.levels[0].id;
  while (true) {
    const { ok, routing } = routeFromLevel({ settings, base, usage, rejected, blocked, endpoints: endpointStates, limitsOnly: true });
    if (!ok) return { picked: null, skipped: routing.skipped };
    const { target, tier } = routing;
    const candidate = targetCandidate(target);
    try {
      const confirmed = await confirmRoutingTarget(target, cwd, { usePreferences: true });
      if (!confirmed) throw new Error('Candidate unavailable');
      const { backend, model, account, endpoint } = confirmed;
      const state = checkCandidate(candidateId(backend.id, model || null, account, endpoint),
        { usage, settings, now: Date.now(), blocked, endpoints: endpointStates, limitsOnly: true });
      if (!state.ok) throw new Error('Candidate unavailable');
      return { picked: await accept({ candidate, tier, backend, model, account, endpoint }), skipped: [] };
    } catch {
      rejected[candidate] = 'unavailable';
    }
  }
}

/**
 * チャットの「エージェントとモデルを自動で選ぶ」。会話には仕事の種類が無いので、委譲の表の「実装」の行（無ければ先頭の種類）を使い、
 * 難しさは判定せず mid のままにする。選ぶのはエージェント・接続先・アカウント・モデル・エフォートで、承認モードは含めない。
 * 返りは routeBotSession と同じ形 { candidate, keep, target }。keep は前に選んだ候補をそのまま使うとき（再開も同じ。候補が今も使えるあいだ）。
 * 選べなければ null（人が選んだ値のまま送る。上限で止まっていれば、送った結果がそのまま会話に出る）。
 * 上限で止まった枠は slotBlocked が持つので、次のターンの選び直しで飛ばされる
 */
const AUTO_PICK_KIND = 'implement';
async function routeChatTurn(meta, { cwd }) {
  const settings = await routingSettingsFor(cwd);
  if (!settings.enabled) return null;
  const kind = kindOrder(settings).includes(AUTO_PICK_KIND) ? AUTO_PICK_KIND : kindOrder(settings)[0];
  if (!kind) return null;
  const usage = routingUsage.snapshot();
  const endpoints = await routingEndpoints([], settings);
  const now = Date.now();
  const previous = meta?.autoPick?.result;
  if (previous?.candidate && previous.target && Object.values(settings.tiers).some(list => list.includes(previous.candidate))) {
    const state = checkCandidate(previous.candidate, { usage, settings, now, blocked: slotBlocked, endpoints });
    // 前に選んだ接続先・アカウントが消えていたら、そのまま使わず選び直す（そのターンが失敗しないように）
    if (state.ok && !state.deferred && await confirmRoutingTarget(previous.target, cwd).catch(() => null)) return { candidate: previous.candidate, keep: true, target: previous.target };
  }
  const judged = { judge: 'none', signals: null, probabilities: null, fallback: null };
  const rejected = Object.create(null);
  for (;;) {
    const { ok, routing } = route({ kind, judged, settings, usage, now, rejected, blocked: slotBlocked, endpoints });
    if (!ok) return null;
    const candidate = targetCandidate(routing.target);
    try {
      const confirmed = await confirmRoutingTarget(routing.target, cwd);
      if (!confirmed) throw new Error('Candidate unavailable');
      const { backend, model, account, endpoint } = confirmed;
      const { effort } = await routedEffort({ settings, tier: routing.tier, candidate, backend, model, cwd, endpoint });
      return { candidate, keep: false, target: { backend: backend.id, model: model ?? '', effort: effort ?? '', account, endpoint } };
    } catch {
      rejected[candidate] = getBackend(routing.target.backend) ? 'model_unknown' : 'unavailable';
    }
  }
}

/** 枠の鍵（limitedSlots・slotBlocked と同じ規則）。互換の接続先は接続先の枠、それ以外は枠のアカウント */
const botSlotOf = ({ backend, model = null, account = '', endpoint = '' }) =>
  ({ backend, model: model || null, account: endpoint ? endpointSlot(endpoint) : limitAccount(backend, account) });

/**
 * 心拍の安い判断（内部呼出し）が使う bot の枠。会話のターンと同じ候補の順・同じ上限の記録で選ぶ（core/brain/pulse.mjs の askBackend）。
 * next は、上限で止まった枠を飛ばした先頭の候補 { target } か、全部止まっているときの { target: null, until }（解除の一番早い時刻 ms。分からなければ null）。
 * held・limited・passed は、実際に呼ぶ枠（安いモデル）の確かめ・記録・解除
 */
const botSlots = {
  async next(bot, { rejected = Object.create(null), onSkipped } = {}) {
    const settings = botRoutingSettings(bot);
    const candidates = botCandidates(settings);
    const endpointStates = await routingEndpoints(candidates.map(c => parseCandidate(c, { allowDefault: true })?.endpoint).filter(Boolean));
    const blocked = (b, m, a) => botSlotBlocked(b, m, a ?? limitAccount(b, ''));
    const usage = routingUsage.snapshot();
    const { picked, skipped } = await pickBotCandidate(settings, { rejected, blocked, endpointStates, usage, cwd: os.homedir(),
      accept: async ({ candidate, backend, model, account, endpoint }) => ({ candidate, backend: backend.id, model: model || null, account, endpoint }) });
    if (picked) return { target: picked };
    onSkipped?.(skipped, usage);
    const untils = skipped.map(row => Date.parse(row.until)).filter(Number.isFinite);
    // 使用量を読めない候補（互換の接続先など）が残っていれば、［再開］で 1 回だけ試せる
    const unknown = skipped.some(row => !row.until && (row.reason === 'usage_unknown' || row.reason === 'usage_stale' || row.endpoint));
    return { target: null, until: untils.length ? Math.min(...untils) : null, ...(unknown ? { unknown: true } : {}) };
  },
  held: slot => {
    const { backend, model, account } = botSlotOf(slot);
    const held = botSlotBlocked(backend, model, account);
    return held ? { until: held.until ?? null } : null;
  },
  limited: ({ resetsAt, window, ...slot }) => limitedSlots.record({ ...botSlotOf(slot), resetsAt, window })?.until ?? null,
  passed: slot => { const { backend, model, account } = botSlotOf(slot); limitedSlots.clear(backend, model, account); },
};

// ノートには bot がいないので、会話の既定から始め、振り分けの候補と残るエージェントを同じ順で試す。
async function summaryCandidates(choice) {
  const prefs = await store.getPrefs();
  const backend = getBackend(prefs.backend)?.id ?? defaultBackend()?.id;
  const first = [];
  if (choice && typeof choice.backend === 'string' && getBackend(choice.backend)) {
    const field = key => typeof choice[key] === 'string' ? choice[key].slice(0, 200) : '';
    first.push({ backend: choice.backend, model: field('model'), effort: field('effort'), account: field('account'), endpoint: field('endpoint') });
  }
  if (backend) first.push({ backend, account: await defaultAccount(backend), light: true });
  const rest = listBackends().filter(b => b.id !== backend);
  const defaults = await Promise.all(rest.map(async b => candidateId(b.id, null, await defaultAccount(b.id))));
  const configured = routingSettingsCache.enabled ? botCandidates(routingSettingsCache) : [];
  const candidates = [...new Set([...configured, ...defaults])];
  return { first, routing: { levels: [{ id: 'level_1', name: '' }], tiers: { level_1: candidates } } };
}

async function resolveSummaryTarget(target) {
  const backend = getBackend(target.backend);
  if (!backend || (target.endpoint && !endpointCapable(backend))) return null;
  const installed = installation(backend.id);
  if (!installed.installed) return null;
  const endpoint = target.endpoint ? await compatEndpoints.resolve(target.endpoint, backend.id) : null;
  if (target.endpoint && !endpoint) return null;
  const accountId = endpoint ? '' : target.account || '';
  if (accountId && !accountKind(backend)) return null;
  const scoped = accountId ? await scopedOrUnavailable(backend, accountId) : backend;
  const cwd = os.homedir();
  if (!endpoint && !accountId && backend.id !== PLUS_BACKEND_ID && installed.installUrl && scoped.auth?.status) {
    const status = await scoped.auth.status({ probe: false }).catch(() => null);
    if (status?.loggedIn === false && !status.unconfirmed && !status.pending) return null;
  }
  const models = endpoint ? {} : await scoped.models(cwd);
  const automatic = target.light || (target.candidate && !target.model && !endpoint);
  const light = automatic ? await scoped.summaryDefaults?.(models) : null;
  const defaultModel = endpoint?.roles?.main || models['']?.resolvesTo || Object.keys(models)[0] || '';
  const selection = summaryModels(light, target.model || defaultModel);
  const model = selection.slotModel;
  if (target.model && !await validModel(scoped, target.model, cwd, target.endpoint)) return null;
  const effort = light?.effort ?? (automatic ? undefined : await resolveEffort(null, target.effort, scoped, model, cwd, await endpointRow(target.endpoint)));
  const display = model || defaultModel;
  const modelLabel = light?.modelLabel || models[display]?.resolvedLabel || models[display]?.label || display;
  if (!modelLabel) return null;
  if (!endpoint && !target.candidate && backend.id !== PLUS_BACKEND_ID) {
    const usage = routingUsage.snapshot();
    const candidate = candidateId(backend.id, model || null, accountId);
    const state = checkCandidate(candidate, { usage, now: Date.now(), limitsOnly: true });
    if (state.reason === 'unavailable') return null;
    if (state.reason === 'quota_high') return { backend, accountId, model, held: { until: summaryResetAt(candidate, usage) } };
  }
  return { backend, accountId, endpoint, ...selection,
    modelLabel, effort, cwd, locale: currentLocale() };
}

async function delegationRoutingState(bot = null) {
  const settings = bot ? { ...botRoutingSettings(bot), table: {}, kinds: [], avoidPercent: 100 } : routingSettingsCache;
  const usage = routingUsage.snapshot();
  const storage = await apiKeySecrets.status().catch(() => null);
  // 候補ごとの強さの持ち方（選択肢の元。モデルの一覧から引く）と、会話の既定（エージェント設定の強さ。「会話の既定に従う（今は X）」）。
  // 同じエージェントの一覧を候補ごとに取りに行かないよう、この 1 回の組み立てでは backend.models() の取りかけを分け合う
  const modelLists = new Map();
  const sharedBackend = (backend, accountId = '') => {
    if (typeof backend?.models !== 'function') return backend;
    const key = `${backend.id}|${accountId || ''}`;
    if (!modelLists.has(key)) {
      // アカウントを引けない候補（消した・トークンが無い）は、ログイン中の一覧へ落とさず、一覧を引けないものとして扱う（強さの持ち方は空。effortCapability が失敗を握る）
      modelLists.set(key, (async () => (await scopedOrUnavailable(backend, accountId)).models(process.cwd()))());
    }
    const list = modelLists.get(key);
    return { ...backend, models: () => list };
  };
  const endpointStates = await routingEndpoints(bot ? botCandidates(settings).map(c => parseCandidate(c, { allowDefault: true })?.endpoint).filter(Boolean) : []);
  const candidates = await Promise.all(candidateStates({ settings, usage, now: Date.now(), blocked: bot ? botSlotBlocked : slotBlocked,
    endpoints: endpointStates, limitsOnly: Boolean(bot) }).map(async c => {
    const raw = c.backend ? getBackend(c.backend) : null;
    // 互換の接続先の候補は接続先の段（消えた接続先は段を持たない）
    if (raw && c.endpoint) {
      const row = await endpointRow(c.endpoint).catch(() => null);
      return { ...c, effort: row ? await effortCapability(raw, c.model, process.cwd(), row) : { levels: [], fixed: null } };
    }
    const backend = raw ? sharedBackend(raw, c.account ?? '') : null;
    return backend ? { ...c, effort: await effortCapability(backend, c.model ?? '', process.cwd()) } : c;
  }));
  const prefs = await store.getPrefs();
  const conversationEfforts = Object.fromEntries(listBackends().map(b => [b.id, prefs.backends?.[b.id]?.effort ?? '']));
  // usageRead: 使用量・入れてあるか・アカウントの最初の読み取りが済んだか。済むまでは候補の「使えない」が分からない
  // （画面は「使えない」「使える候補がありません」を出さず、場所取りの表示にする）
  const usageRead = Object.keys(usage).length > 0;
  if (bot) {
    const defaults = { ...botRoutingDefaults(bot), tiers: {}, efforts: {}, contexts: {}, table: {} };
    // placeholder: 作ったときの仮の候補（人が選んでいない）。画面の「＋ 候補を追加」は、これだけのうちは末尾に足さず置き換える
    return { settings, version: String(bot.updatedAt ?? 0), defaults, placeholder: botRoutingPlaceholder(bot), conversationEfforts, candidates, usageRead, accounts: await routingAccounts(usage), endpoints: await routingEndpointRows(endpointStates) };
  }
  const credit = await apiKeys.plusCredit().catch(() => null);
  // version: この PC の層の項目の版。画面は読んだ版を保存に付け、古い版からの保存はサーバーが断る（setDelegationRouting）
  return { settings, version: routingVersion(prefs, { scope: HOST_SCOPE }), usageRead, defaults: normalizeSettings({}), difficulties: DIFFICULTIES, signals: SIGNALS, conversationEfforts,
    kindDescriptions: Object.fromEntries(settings.kinds.map(k => [k.id, kindDescription(currentLocale(), k)])),
    key: await keyChoiceInfo(JUDGE_USE),
    // 中継が credit_exhausted を返した月の状態（{ resetAt } か null。仮想のキー plus の判定を止めている間だけ値がある）
    limit: credit,
    storage: storage ? { encrypted: storage.encrypted, backend: storage.backend, ...(storage.reason ? { reason: storage.reason } : {}), ...(storage.cause ? { cause: storage.cause } : {}) } : null,
    warnings: settingsWarnings({ settings, usage }), candidates, accounts: await routingAccounts(usage), endpoints: await routingEndpointRows(endpointStates) };
}
/**
 * 互換の接続先（設定 › 委譲の候補の面の接続先の 2 段目）。{ [agent]: [行] }。行は入力欄と同じ一覧の行（キーの値は持たない）に、
 * 振り分けの状態（state: ready・check_failed・key_unreadable）を足したもの
 */
async function routingEndpointRows(states) {
  const { endpoints = [] } = await availableEndpoints().catch(() => ({}));
  const stateOf = new Map(states.map(s => [s.id, s.state]));
  const out = {};
  for (const e of endpoints) {
    const { keyRef: _ref, ...row } = e;
    (out[e.agent] ??= []).push({ ...row, state: stateOf.get(e.id) ?? (e.ready ? 'ready' : 'check_failed') });
  }
  return out;
}
/**
 * アカウントを登録したエージェントのアカウント（設定 › 委譲の追加メニューの 3 段目と、段の上の「使う / 使わない」）。
 * { [backend]: [{ account（ログイン中は ''）, name, ready, sameAs? }] }。登録の無いエージェントは入れない（画面はアカウントを出さない）。
 * sameAs はログイン中のアカウントの中身が同じ人と分かる登録の名前（「ログイン中のアカウント（personal）」）
 */
async function routingAccounts(usage) {
  const out = {};
  for (const backend of listBackends().filter(b => accountKind(b))) {
    const rows = await accountRows(backend).catch(() => []);
    if (!rows.length) continue;
    const seen = usage?.[backend.id]?.accounts ?? [];
    const identity = id => seen.find(a => a.account === id)?.identity ?? null;
    const same = rows.find(r => sameIdentity(identity(''), identity(r.id)));
    out[backend.id] = [{ account: '', name: null, ready: seen.find(a => a.account === '')?.runnable !== false, ...(same ? { sameAs: same.name } : {}) },
      ...rows.map(r => ({ account: r.id, name: r.name, ready: r.ready }))];
  }
  return out;
}
// i18n-dynamic: server:routing.settings.
const routingSettingsError = e => e instanceof RoutingSettingsError ? new Error(t(`routing.settings.${e.code}`, e.detail)) : e;

/**
 * 委譲カードの「別の候補でやり直す」（docs/specs/host.md）。人が選んだ候補で、同じ依頼を
 * 新しいタスクとして作る。元のタスクと「人が委譲先を変えた」ことは新しいタスクの routing.retry に残す（mode: manual）。
 * - 候補は今使えるものだけ（使用量の取り置きで確かめる）。元と同じ委譲先は断る
 * - 元のタスクが動いていれば、止めるかどうか（stop）を画面で確かめてから来る。stop が無ければ断る
 * - 子の承認モードは pleiad_delegate と同じく依頼元の会話の強さまで。それを超えるなら { confirm } を返し、approved で来たら作る
 */
async function retryAgentTask({ taskId, candidate, account, stop, approved } = {}) {
  const original = agentTasks.get(taskId);
  if (!original) throw new Error(t('delegation.taskNotFound'));
  // ホストに任せたタスクは、手元でやり直さない（作業場所はホストのパスで、子はホストにある）
  if (original.host) throw new Error(t('delegation.retryRemote'));
  let parsed = parseCandidate(candidate, { allowDefault: true });
  if (!parsed) throw new Error(t('routing.retry.badCandidate'));
  assertBackendAllowed(parsed.backend);
  // 候補はアカウントまで含む。account を別に書いた呼び出し（前の版の画面）は候補に畳む
  if (parsed.account == null && typeof account === 'string' && account) {
    candidate = candidateId(parsed.backend, parsed.model, account);
    parsed = parseCandidate(candidate, { allowDefault: true });
    if (!parsed) throw new Error(t('routing.retry.badCandidate'));
  }
  const from = original.routing?.target ?? { backend: original.backend, model: original.model, account: null };
  // 互換の接続先の候補は、接続先の状態（確認に失敗・キーを読めない・消した）を見て確かめる
  // やり直す先の作業場所のフォルダーの層を重ねた設定で確かめる
  const settings = await routingSettingsFor(original.worktree?.origin ?? original.cwd);
  const endpoints = parsed.endpoint ? await routingEndpoints([parsed.endpoint], settings) : [];
  const check = checkCandidate(candidate, { usage: routingUsage.snapshot(), settings, now: Date.now(), blocked: slotBlocked, endpoints });
  if (parsed.backend === from.backend && (parsed.model ?? '') === (from.model ?? '') && (check.account ?? null) === (from.account ?? null) && (check.endpoint ?? null) === (from.endpoint ?? null))
    throw new Error(t('routing.retry.same'));
  const child = getBackend(parsed.backend);
  if (!check.ok || !child || (parsed.endpoint && !endpointCapable(child))) throw new Error(t('routing.retry.unusable', { candidate, reason: check.ok ? 'unavailable' : check.reason }));
  const owner = original.parentSessionId;
  const parentBackend = await resolveBackendForSession(owner);
  const parentMode = await resolveMode(owner, undefined, parentBackend);
  if (!canDelegate(parentBackend.modes()[parentMode])) throw new Error(t('routing.retry.readOnly'));
  const decided = resolveDelegatedMode({ parentMode, parentModes: parentBackend.modes(), childModes: child.modes() });
  if (decided.escalation && approved !== true) return { confirm: { agent: child.label, mode: child.modes()[decided.mode]?.label ?? decided.mode } };
  if (['queued', 'running', 'cancelling'].includes(original.status)) {
    if (typeof stop !== 'boolean') throw new Error(t('routing.retry.stopChoice'));
    if (stop) await agentTasks.cancel(original.taskId, { by: 'human' });
  }
  const request = agentTasks.request(original.taskId);
  const routing = manualRouting({ kind: original.routing?.kind ?? null, candidate, check, of: original.taskId, from,
    // 子の思考の強さは、その候補が属する段の値（元の段にあればそれ）
    effortTier: effortTierFor({ settings, candidate, preferred: original.routing?.tier ?? original.routing?.baseTier ?? null }) });
  const task = await agentTasks.call(owner, 'pleiad_delegate', { kind: routing.kind, task: request.task, ...(request.title ? { title: request.title } : {}), ...(request.context ? { context: request.context } : {}),
    cwd: original.worktree?.origin ?? original.cwd, isolate: Boolean(original.worktree), backend: parsed.backend, model: parsed.model, account: check.account ?? '', routing, mode: decided.mode }, undefined, await agentLocaleFor(owner));
  // 子が使い始めるので、振り分けに使う使用量を取り直しておく（待たない）
  if (routingSettingsCache.enabled && ROUTING_USAGE_AUTO) routingUsage.refresh().catch(() => {});
  return { task };
}
/**
 * このターンに渡す pleiad_agents の口（url・headers・instructions・delegateGuide）。instructions は呼んだ時の設定の文（委譲先の自動選択の ON / OFF）で、
 * 返した後は変わらない。ターンの中で 1 度だけ呼び、同じ文を使う
 */
function agentConnection(turn) {
  const { url, headers, instructions, delegateGuide, liveTargets } = conversationConnection(turn).runtime;
  return { url, headers, instructions, delegateGuide, liveTargets };
}

/**
 * 会話ごとの橋（pleiad_agents）。
 * contextToken は、会話のあいだ同じ値で pleiad_context を開くバックエンド（antigravity）に使う
 */
function conversationConnection(turn) {
  const existing = agentConnections.get(turn.key);
  if (existing) return existing;
  // 橋は会話ごとに使い回すので、ターンそのものを閉じ込めない（終わったターンが丸ごと残ってしまう）。
  // 持つのは鍵だけにして、呼ばれた時に今走っているターンを引く。
  // 会話の言語は会話を始めたときに決まり、以後は変わらない（runTurn）。橋の instructions・ツールの説明もその言語で開く
  const entry = { key: turn.key, locale: turn.agentLocale, sessionId: turn.info.sessionId ?? null };
  attachAgentsPort(entry);
  entry.contextToken = crypto.randomBytes(32).toString('hex');
  agentConnections.set(entry.key, entry);
  return entry;
}

/**
 * 会話の口が、道具の結果の末尾に添える経過の 1 行（実行の予算。core/execution-budget.mjs）。
 * 口は会話のあいだ開いたままなので、呼ばれた時に今走っているターンから引く（ターンが無い・圧縮のターンなら null で何も添えない）
 */
function elapsedOf(entry) {
  return () => {
    if (process.env.PLEIAD_TEST_NO_BUDGET_NOTE === '1') return null; // 試験だけ（毎ターンの行と同じ。tests/lib/test-env.mjs）
    const live = runtime.turns.get(entry.key);
    return live?.executionBudget ? elapsedLine(live.executionBudget, entry.locale) : null;
  };
}

/** 会話の橋（pleiad_agents）を開いて entry に付ける。token があれば、その値で開き直す（restoreConnection） */
function attachAgentsPort(entry, token) {
  const binding = agentBridge.open({ origin: localOrigin(), locale: entry.locale, token, elapsed: elapsedOf(entry),
    owner: async () => {
      const live = runtime.turns.get(entry.key);
      if (!live) throw new Error(agentT(entry.locale, 'delegation.notRunning'));
      await live.setup;
      if (!live.info.sessionId) throw new Error(agentT(entry.locale, 'delegation.idPending'));
      return live.info.sessionId;
    } });
  // 橋は会話のあいだ開いたままなので、instructions は写さず読むたびに橋から引く。ただし渡す側（beginTurn）が会話の最初の文を固定して使うので、
  // 委譲先の自動選択やホストの接続が会話の途中で変わっても、渡す文・ツールの定義はそのまま（変わったことは次の発言の末尾の知らせ。core/prompt-freeze.mjs）
  entry.runtime = { url: binding.url, headers: binding.headers, get instructions() { return binding.instructions; }, get delegateGuide() { return binding.delegateGuide; }, get liveTargets() { return binding.liveTargets; } };
  entry.close = binding.close;
}

/** 札へ入れる、会話の口のトークン（開いていない口は null）。restoreConnection に渡す形 */
function connectionTokens(entry) {
  const bearer = (port) => /^Bearer ([a-f0-9]{64})$/.exec(port?.headers?.Authorization ?? '')?.[1] ?? null;
  return { agents: bearer(entry.runtime), computer: bearer(entry.computer), browser: bearer(entry.browser), control: entry.control?.token ?? null, context: entry.contextToken ?? null,
    shell: entry.shell?.token ?? null };
}

/**
 * 札の項目から会話の口を戻す（無停止の更新。新しいサーバーが、CLI の持つ URL・ヘッダーをそのまま通す）。
 * entry は { key, sessionId, locale, tokens: connectionTokens の形, computerBackend }。開いていなかった口は開かない。
 * 今ある口は上書きしない（登録済みの key は投げる）。トークンの形が違う・他の会話が使っている値なら、開いた分を閉じて投げる
 */
function restoreConnection(entry) {
  const { key, sessionId = null, locale, tokens = {}, computerBackend } = entry ?? {};
  if (typeof key !== 'string' || !key) throw new Error('Invalid connection key');
  if (agentConnections.has(key)) throw new Error('Connection already restored');
  // pleiad_context の口は会話のあいだ同じ値で開くので、口の側には衝突の検査が無い。ここで形と他の会話との重なりを見る
  if (typeof tokens.context !== 'string' || !/^[a-f0-9]{64}$/.test(tokens.context)) throw new Error('Invalid token');
  for (const other of agentConnections.values()) if (other.contextToken === tokens.context) throw new Error('Token already in use');
  const restored = { key, locale, sessionId };
  try {
    attachAgentsPort(restored, tokens.agents);
    restored.contextToken = tokens.context;
    if (tokens.browser) restored.browser = browserBridge.open({ origin: localOrigin(), locale, owner: browserOwner(restored), token: tokens.browser, elapsed: elapsedOf(restored) });
    if (tokens.control) restored.control = openControlPort(restored, tokens.control);
    if (tokens.shell) restored.shell = openShellPort(restored, tokens.shell);
    if (tokens.computer) {
      const backend = getBackend(computerBackend);
      if (!computerBridge || !backend) throw new Error('Computer use is not available');
      restored.computerBackend = backend.id;
      restored.computer = openComputerPort(restored, backend, tokens.computer);
    }
  } catch (e) {
    try { restored.close?.(); } catch {}
    try { restored.browser?.close(); } catch {}
    try { restored.control?.close(); } catch {}
    try { restored.shell?.close(); } catch {}
    try { restored.computer?.close(); } catch {}
    throw e;
  }
  agentConnections.set(key, restored);
  return restored;
}

/** Pleiad 自身の HTTP の口（子プロセスや中継から呼ばせる先） */
function localOrigin() {
  return `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST === '::' ? '[::1]' : HOST.includes(':') ? `[${HOST}]` : HOST}:${server.address().port}`;
}

/**
 * 会話の言語（エージェントに渡す文の言語）。記録（agentLocale）にあればそれを使い、
 * 無ければ今の画面の言語で決めて保存する。途中で画面の言語を変えても、決めた会話の言語は変えない
 * （応答の一貫性とプロンプトのキャッシュのため）。この値を持たない既存の会話は、次にエージェントを動かすときに決まる
 */
async function ensureAgentLocale(sessionId) {
  const saved = agentLocaleOf((await store.get(sessionId)).agentLocale);
  if (saved) return saved;
  const lang = currentLocale();
  await store.setSessionData(sessionId, 'agentLocale', lang);
  return lang;
}

/** 会話の言語を読むだけ（保存しない）。走っているターンがあればその言語、決まっていなければ今の画面の言語 */
async function agentLocaleFor(sessionId) {
  const live = sessionId ? runtime.turns.get(sessionId)?.agentLocale : null;
  if (live) return live;
  return (sessionId ? agentLocaleOf((await store.get(sessionId)).agentLocale) : null) ?? currentLocale();
}

/** 会話が消えたら橋も閉じる。開けっ放しにするとトークンと束縛が貯まる。 */
function releaseAgentConnection(key) {
  const entry = agentConnections.get(key);
  if (!entry) return;
  agentConnections.delete(key);
  try { entry.close(); } catch {}
  try { entry.computer?.close(); } catch {}
  try { entry.browser?.close(); } catch {}
  try { entry.control?.close(); } catch {}
  try { entry.shell?.close(); } catch {}
  // 会話を消したら、その会話の pleiad_shell のジョブも止める
  void shellBridge.stopSession(key);
  // 会話を消したら、その会話で撮ったスクリーンショットも消す
  computerShots.removeSession(key).catch(() => {});
}

/**
 * 会話ごとの pleiad_computer の口（docs/specs/desktop.md）。会話の橋（conversationConnection）と同じ入れ物に持つので、
 * 会話の id が決まったときの付け替えも片付けも同じ。会話の途中でエージェントを替えたら、渡し方（delivery）が変わるので開き直す
 */
function computerConnection(turn) {
  const entry = conversationConnection(turn);
  if (entry.computer && entry.computerBackend === turn.backend.id) return entry.computer;
  try { entry.computer?.close(); } catch {}
  entry.computerBackend = turn.backend.id;
  entry.computer = openComputerPort(entry, turn.backend);
  return entry.computer;
}
/** pleiad_computer の口を開く。token があれば、その値で開き直す（restoreConnection） */
function openComputerPort(entry, backend, token) {
  return computerBridge.open({ origin: localOrigin(), locale: entry.locale, delivery: backend.capabilities?.computerUse || undefined, token, elapsed: elapsedOf(entry),
    agent: () => { const live = runtime.turns.get(entry.key); const b = live?.backend ?? backend; return { id: b.id, label: b.label }; },
    owner: async () => {
      const live = runtime.turns.get(entry.key);
      if (!live) throw new Error(agentT(entry.locale, 'delegation.notRunning'));
      await live.setup;
      const sessionId = live.info.sessionId;
      if (!sessionId) throw new Error(agentT(entry.locale, 'delegation.idPending'));
      return { turnId: live.presentKey, sessionId, title: (await store.get(sessionId).catch(() => null))?.title ?? '',
        mode: modePosition(live.backend.modes()[live.info.mode]), signal: live.ac.signal, ancestors: await delegationAncestors(sessionId),
        // approvals: 対話の承認を持たないエージェント（'none'）にはアプリの承認を聞かない（core/computer-use/policy.mjs）
        agent: { id: live.backend.id, label: live.backend.label, approvals: live.backend.capabilities?.approvals ?? 'interactive' } };
    } });
}

// ---- pleiad_browser（エージェントのブラウザー操作の口。core/browser-bridge.mjs） ----------------------------
const browserBridge = createBrowserBridge({ handoffs: chromeHandoffs, closeWindow: async (sessionId, taskId) => chromeWindowCloser?.close(taskId ? await delegatedChromeTarget(sessionId, taskId) : sessionId),
  // 登録したログイン情報をサイトの入力欄に入れる（fill_secret。core/secret-fill.mjs）。Chrome の中継があるホストだけ
  fillSecret: chromeRelay ? createSecretFill({ relay: () => chromeRelay, secrets,
    // 同意した PC の組織ワークスペースの会話は、そのワークスペースに登録した項目だけ（core/remote/shared-host-policy.mjs）
    allowed: async (sessionId, item) => { const only = await sharedSecretsOnly(sessionId); return !only || only.has(item); },
    log: (line, fields) => console.log(`  ${line}${fields ? ` ${JSON.stringify(fields)}` : ''}`) }) : null,
  // ブラウザーの操作が「使用しない」なら、窓を閉じるほかのツールを断る（ターンの途中で切り替えた会話にも効く）
  blocked: browserOff });
const delegatedChromeTarget = (sessionId, taskId) => resolveDelegatedChromeTarget(sessionId, taskId, { task: id => agentTasks?.get(id), meta: id => store.get(id) });
// プロフィールのツールは ops（browser.listProfiles・useProfile）を通す（画面・CLI と同じ断り・同じ監査）
if (chromeProfiles) browserBridge.useProfiles({
  list: (sessionId, locale) => browserProfileOp(sessionId, 'browser.listProfiles', {}, locale),
  use: (sessionId, args, locale) => browserProfileOp(sessionId, 'browser.useProfile', args, locale),
});
// ダウンロードの一覧（list_downloads）も ops（browser.listDownloads）を通す。待ちは、ターンの中断の合図で外す
if (chromeRelay) browserBridge.useDownloads({ list: (sessionId, args, locale, signal) => browserProfileOp(sessionId, 'browser.listDownloads', args, locale, { signal }) });
async function browserProfileOp(sessionId, op, args, locale, extra = null) {
  const result = await opsRegistry.invoke({ by: 'agent', via: 'mcp', sessionId }, op, args, extra ? { ...opsDeps(locale), ...extra } : opsDeps(locale));
  if (!result.ok) throw new Error(result.error);
  return result.result;
}
/**
 * hand_to_user の呼び出しの時点の会話（pleiad_computer の owner と同じ形）。ターンの中断の合図と、そのエージェントの待つ長さの区切り
 * （agy は MCP の呼び出しを 3 分で切るので 150 秒、Claude・Codex は 600 秒。core/browser-bridge.mjs の BROWSER_WAIT_SLICE_MS）を返す
 */
function browserOwner(entry) {
  return async () => {
    const live = runtime.turns.get(entry.key);
    if (!live) throw new Error(agentT(entry.locale, 'delegation.notRunning'));
    await live.setup;
    const sessionId = live.info.sessionId;
    if (!sessionId) throw new Error(agentT(entry.locale, 'delegation.idPending'));
    return { sessionId, signal: live.ac.signal, waitSliceMs: live.backend.capabilities?.computerUse?.waitSliceMs ?? null };
  };
}
/** このターンに渡す pleiad_browser（url・headers）。会話のあいだ同じ口を使う（agy は起動時にしか渡せない） */
function browserRuntimeFor(turn) {
  const entry = conversationConnection(turn);
  entry.browser ??= browserBridge.open({ origin: localOrigin(), locale: entry.locale, owner: browserOwner(entry), elapsed: elapsedOf(entry) });
  return { url: entry.browser.url, headers: entry.browser.headers };
}

// pleiad_control: 操作の一覧（core/ops/）を会話に渡す HTTP の MCP。会話に束縛し、その会話の承認モードで権限が決まる
const controlBridge = createControlBridge({ registry: opsRegistry, depsFor: opsDeps });
// CLI 用トークン（control.json に書く。画面のトークンとは別で、効くのは /api/ops だけ）
const CLI_TOKEN = crypto.randomBytes(32).toString('hex');
const cliTokenOk = (given) => { const a = Buffer.from(String(given)), b = Buffer.from(CLI_TOKEN); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const opsHttp = createOpsHttp({
  registry: opsRegistry, depsFor: opsDeps, serverLocale: currentLocale,
  // 会話に束縛した接続のトークン（会話のシェルの環境変数）は、同じ会話に束縛された CLI になる
  authenticate: (token) => { if (cliTokenOk(token)) return {}; const bound = controlBridge.lookup(token); return bound ? { owner: bound.owner, locale: bound.locale } : null; },
});
/** pleiad_control の口を開く。token があれば、その値で開き直す（restoreConnection） */
function openControlPort(entry, token) {
  return controlBridge.open({ origin: localOrigin(), locale: entry.locale, token, elapsed: elapsedOf(entry),
    // 会話の id が決まるまでは束縛を決められない。束縛なしの主体として通すと、読み取りの会話からの書き込みを断れなくなるので投げる
    owner: async () => {
      const live = runtime.turns.get(entry.key);
      if (live) { await live.setup; if (live.info.sessionId) return live.info.sessionId; }
      else if (entry.sessionId) return entry.sessionId;
      throw new Error(agentT(entry.locale, 'delegation.idPending'));
    } });
}
/** このターンに渡す pleiad_control（url・headers・instructions）と、会話のシェルへ渡す環境変数（CLI を同じ会話に束縛する）。全会話・3 つのエージェントに渡す */
function controlRuntimeFor(turn) {
  const entry = conversationConnection(turn);
  entry.control ??= openControlPort(entry);
  return { url: entry.control.url, headers: entry.control.headers, instructions: controlInstructions(entry.locale),
    env: { PLEIAD_CONTROL_URL: localOrigin(), PLEIAD_CONTROL_TOKEN: entry.control.token } };
}

// pleiad_shell: Pleiad がホストでシェルのコマンドを走らせる口（core/shell-bridge.mjs）。承認は会話の承認モードで Pleiad が決める。
// ジョブは長いコマンドの見張り（sessionCommands）と会話の裏の一覧に載せ、start のジョブ（待ちを過ぎて裏へ移った run を含む）が終わったら会話へ知らせる（エージェントが自分で止めたものを除く）。
// 少し待っている run も、裏の一覧に出して人が 1 本だけ止められる（止めた結果は、待っているエージェントへ run の戻りとして返る。ターンは続く）。
// 保持役があればジョブは保持役の子に載り、サーバーを入れ替えても続く（core/pleiad-shell-held.mjs）
const shellJobHolder = createPleiadShellHolder({ dataDir: store.dataDir, root: BOOT_ENV.PLEIAD_RUNTIME_ROOT, key: BOOT_ENV.PLEIAD_RUNTIME_KEY ?? '', appVersion: APP_VERSION });
// ジョブを始めたターンの払い手（B1-3）。終わりの知らせのターンはこの人で動かす。起動で引き取ったジョブ（shellJobsRestoring の間）は控えず、会話の最後の払い手に戻す
const shellJobActors = createJobActors();
let shellJobsRestoring = false;
const shellBridge = createShellBridge({
  withSessionWrite: withWritableSession,
  askPermission: request => askPermission(request),
  isAlwaysAllowed: async sessionId => Boolean((await store.get(sessionId)).shellAlwaysAllow),
  rememberAlwaysAllow: async sessionId => store.setSessionData(sessionId, 'shellAlwaysAllow', true),
  holder: shellJobHolder,
  onJobStart: (sessionId, job) => {
    void agentTasks?.shellJob(sessionId, job.jobId, { unheld: true }).catch(() => {});
    sessionCommands?.track(sessionId, { id: job.jobId, command: job.command, cwd: job.cwd, startedAt: job.startedAt });
    // ジョブはエージェントの道具の呼び出しの中で始まる: その会話の走っているターンの払い手を控える（台帳の値が正。無ければ turn.actor）
    const live = shellJobsRestoring ? null : runtime.turns.get(sessionId);
    if (live) shellJobActors.remember(sessionId, job.jobId, sharedTurns.get(sessionId) ?? live.actor ?? null);
    shellJobsChanged(sessionId);
  },
  // 待っている run が裏の一覧に出始めた・run が待ちを過ぎて裏へ移った
  onJobChange: (sessionId) => shellJobsChanged(sessionId),
  // 保持役に載ったジョブは、始まった時点の保守的な印を外す。載らなかったものは印を残し、クラッシュ後の復元で誤って完了にしない
  onJobPlacement: (sessionId, job, held) => { if (held) void agentTasks?.shellJob(sessionId, job.jobId, { unheld: false }).catch(() => {}); },
  onJobEnd: (sessionId, job, tail) => {
    sessionCommands?.untrack(sessionId, job.jobId);
    shellJobsChanged(sessionId);
    const starter = shellJobActors.take(sessionId, job.jobId);   // 知らせを出さない終わりでも控えは消す
    if (job.kind !== 'start' || ['agent', 'session', 'turn'].includes(job.stoppedBy)) return;
    // output(waitMs) を待っている呼び出しは、ジョブの終わりで先に戻る。1 回分のイベントループを置いて、
    // 終了コードを受け取った呼び出しに「終わりの知らせ」を重ねない（受け取り済みなら deliverJobEnd もすぐ返る）
    addShellEndPending(sessionId, job.jobId);
    const timer = setTimeout(() => {
      if (shellBridge.job(sessionId, job.jobId)?.endReceived) { dropShellEndPending(sessionId, job.jobId); return; }
      void deliverJobEnd(sessionId, job, tail, starter).finally(() => dropShellEndPending(sessionId, job.jobId));
    }, 25);
    timer.unref?.();
  },
});
/** pleiad_shell の口を開く。token があれば、その値で開き直す（restoreConnection） */
function openShellPort(entry, token) {
  return shellBridge.open({ origin: localOrigin(), locale: entry.locale, token, elapsed: elapsedOf(entry),
    owner: async () => {
      const live = runtime.turns.get(entry.key);
      if (!live) throw new Error(agentT(entry.locale, 'delegation.notRunning'));
      await live.setup;
      const sessionId = live.info.sessionId;
      if (!sessionId) throw new Error(agentT(entry.locale, 'delegation.idPending'));
      return { sessionId, cwd: live.info.cwd, mode: modePosition(live.backend.modes()[live.info.mode]), signal: live.ac.signal, env: { ...(entry.shellEnv ?? {}), ...await turnSecretsEnv(live) } };
    } });
}
/** エージェントのシェルのツール（設定 shellTool）: 'native'（エージェントのもの）か 'ply'（pleiad_shell だけ） */
async function shellToolChoice(backend) {
  const chosen = (await store.getPrefs()).shellTool?.[backend.id];
  return chosen === 'ply' || chosen === 'native' ? chosen : (agentOf(backend.id)?.shellDefault ?? 'native');
}
/**
 * このターンに渡す pleiad_shell（url・headers・nativeOff・instructions）。受け取れないエージェントなら null。
 * nativeOff: エージェントのシェルのツールを切る（切れるエージェントで、設定が 'ply' のとき）。切るときだけ、使い方の指示を足す
 */
async function shellRuntimeFor(turn) {
  if (!turn.backend.capabilities?.plyShell) return null;
  const entry = conversationConnection(turn);
  entry.shell ??= openShellPort(entry);
  const nativeOff = Boolean(turn.backend.capabilities?.nativeShellOff) && (await shellToolChoice(turn.backend)) === 'ply';
  return { url: entry.shell.url, headers: entry.shell.headers, nativeOff, instructions: nativeOff ? agentT(entry.locale, 'shell.instructions') : null };
}
/** pleiad_shell をこの会話に渡しているか（知らせの文に使い方を添えるか） */
function pleiadShellOffered(sessionId) {
  return [...agentConnections.values()].some(e => e.sessionId === sessionId && e.shell);
}
/** pleiad_shell のジョブの裏の一覧（会話の裏の処理。kind: shell。終わりは deliverJobEnd が会話へ届けるので waitable）。保持役の子は held。listed: start・裏へ移った run・少し待っている run */
const shellBackground = sessionId => shellBridge.jobs(sessionId).filter(j => j.running && j.listed)
  .map(j => ({ id: j.jobId, kind: 'shell', label: String(j.command).slice(0, 200), source: 'pleiad_shell', waitable: true, ...(j.held ? { held: true } : {}) }));
/** 終わりの知らせを子（または会話）へ届けている最中のジョブ。委譲の結果を、届け終わる前に確定しないための印 */
// held: 人の送信待ち（保留・失敗・結果不明）が残っていて、人が決めるまで渡せない知らせ。委譲の子の完了は、これを待たない（待つと、人が触れるまで子が完了しない）
const shellEndPending = new Map();   // sessionId -> Map<jobId, { held: boolean }>
const shellEndWaiting = sessionId => [...(shellEndPending.get(sessionId)?.values() ?? [])].some(entry => !entry.held);
function addShellEndPending(sessionId, jobId) {
  if (!shellEndPending.has(sessionId)) shellEndPending.set(sessionId, new Map());
  shellEndPending.get(sessionId).set(jobId, { held: false });
}
function dropShellEndPending(sessionId, jobId) {
  const map = shellEndPending.get(sessionId);
  if (!map) return;
  map.delete(jobId);
  if (!map.size) shellEndPending.delete(sessionId);
}
/** 知らせが人の送信待ちを待っているかを控える。変わったときだけ、子の完了の待ち（finishChild）を起こす */
function setShellEndHeld(sessionId, jobId, held) {
  const entry = shellEndPending.get(sessionId)?.get(jobId);
  if (!entry || entry.held === held) return;
  entry.held = held;
  notifyFree(sessionId);
}
/** 会話に、人が決めるまで動かない送信待ち（保留・失敗・結果不明）があり、ほかに塞ぐものが無い */
async function heldByHuman(sessionId) {
  if (sessionBusy(sessionId) || awaitedBackground(sessionId)) return false;
  return (await outbox.list(sessionId)).some(m => ['paused', 'failed', 'unknown'].includes(m.status));
}
/** 裏の一覧の止める・読む口（findBackgroundTask が返す backend の形） */
const SHELL_JOBS_HOST = {
  id: 'pleiad_shell',
  stopBackground: async (sessionId, taskId) => ({ stopped: await shellBridge.stop(sessionId, taskId) }),
  getBackgroundTask: async (sessionId, taskId) => {
    const job = shellBridge.job(sessionId, taskId);
    return job?.listed ? { id: job.jobId, kind: 'shell', label: job.command, status: job.running ? 'running' : 'completed', output: job.output, command: job.command, cwd: job.cwd, startedAtMs: job.startedAt, exitCode: job.exitCode, stopped: Boolean(job.stopped), endedAt: job.endedAt } : null;
  },
};
function shellJobsChanged(sessionId) {
  syncRunningPoll();
  broadcastRunning();
  completionNotices.changed(sessionId);
  notifyFree(sessionId);   // 別のジョブが終わった（awaitedBackground が変わる）のを、渡せずに待っている知らせへ
}
/**
 * start のジョブの終わりを会話へ知らせる。走っているターンへは途中送信、空いていれば新しいターン。
 * 渡せないときは、会話が空いた出来事（ターンの片付け・送信待ちの変化・裏の作業の変化。notifyFree）まで持ち、そのたびに渡し直す。
 * 時間では諦めない（以前は 15 秒ごとに見て 30 分で捨てた。長いターン・承認待ちで会話が塞がっていると、知らせが黙って消えた）。
 * bot の会話が使用量の上限で休んでいる間も noticeBlocked が塞ぐので、ターンを始めず待ち、休みが明けたとき（restingChanged → wakeFreeWaiters）に渡し直す（Issue #329）。
 * 諦めるのは、受け取り済み（output・stop の戻りで終わりを渡した）か、会話が消えたときだけ。
 * starter = ジョブを始めたターンの払い手（B1-3。shellJobActors の控え。null はオーナー）。知らせはこの人のターンにだけ途中送信し、新しいターンもこの人で始める
 * （始めてから終わるまでに別の人のターンがあっても付け替えない）。控えが無い（undefined。起動で引き取ったジョブ）ときは会話の最後の払い手
 */
async function deliverJobEnd(sessionId, job, tail, starter = undefined) {
  const lng = await ensureAgentLocale(sessionId).catch(() => currentLocale());
  // キーは i18n の lint が見つけられるよう、リテラルで書く（三項で選ばない）
  const status = job.timedOut ? agentT(lng, 'shell.statusTimedOut')
    : job.stopped && job.stoppedBy === 'human' ? agentT(lng, 'shell.statusStoppedByHuman')
    : job.stopped ? agentT(lng, 'shell.statusStopped')
    : agentT(lng, 'shell.statusExit', { code: job.exitCode ?? '?' });
  const prompt = agentT(lng, 'shell.jobDone', { jobId: job.jobId, command: redactForPeer(job.command, 200), status, tail: redactForPeer(String(tail ?? '').slice(-2000), 2000) || agentT(lng, 'shell.noOutput') });
  for (;;) {
    // 見る前に待ち受けを置く。見ている間に空いた出来事を取りこぼさない
    const watch = watchFree(sessionId);
    try {
      // 会話が消えた（shellEndPending から外れた）・output / stop の戻りで終わりを受け取ったジョブには、届けない
      if (!shellEndPending.get(sessionId)?.has(job.jobId) || shellBridge.job(sessionId, job.jobId)?.endReceived) return;
      const actor = starter !== undefined ? starter : await sessionLastActor(sessionId).catch(() => null);
      const live = await noticeTarget(sessionId, actor).catch(() => null);
      if (live && (await steerNotice(live, sessionId, prompt, [])) === 'ok') return;
      if (!live && !(await noticeBlocked(sessionId).catch(() => true))) {
        await recordTaskNotice(sessionId, prompt).catch(() => {});
        // 同じ会話で待っていた知らせが同時に起きると、先に始めた 1 本がターンを取り、残りは 'requeue'（受け取れていない）で戻る。
        // 渡せていないので捨てず、待ち受けに戻る。始まったターンが途中送信を受けられるようになった出来事（control.onReady）か、その片付けで渡し直す
        if ((await runTurn({ sessionId, prompt, ...actorArgs(actor) }, () => {}, { internal: true }).catch(() => 'error')) !== 'requeue') return;
      }
      setShellEndHeld(sessionId, job.jobId, await heldByHuman(sessionId).catch(() => false));
      await watch.woken;
    } finally { watch.close(); }
  }
}

/**
 * このターンに渡す秘密情報と変数。{ env: 会話のシェルへ渡す環境変数, instructions: 名前だけの一覧の文 }。どちらも無ければ null。
 * ログイン情報は、pleiad_browser を渡すターンだけ一覧に書く（fill_secret はそのターンでしか使えない）。読めないときは渡さず、ターンは止めない
 */
async function secretsRuntimeFor(cwd, lng, { browser = false, envFile = false, sessionId = null } = {}) {
  let timer;
  try {
    // 同意した PC の組織ワークスペースの会話は、そのワークスペースに登録した項目だけ（core/remote/shared-host-policy.mjs）
    const only = await sharedSecretsOnly(sessionId);
    // 値の復号は main に頼む（デスクトップ版）。main が居ない間（更新の途中など）はターンを長く止めず、上限を過ぎたら渡さずに始める
    const read = Promise.all([secrets.envFor(cwd, { only }), secrets.agentList({ only })]);
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'SECRETS_TIMEOUT' })), SECRETS_TURN_WAIT_MS); timer.unref?.(); });
    const [{ vars, entries, unreadable }, { items }] = await Promise.race([read, late]);
    const instructions = secretsPrompt({ entries, logins: items.filter(i => i.kind === 'login'), unreadable, browser, envFile, agentT, locale: lng });
    if (!Object.keys(vars).length && !instructions) return null;
    return { env: vars, instructions };
  } catch (e) {
    console.error('  secrets: このターンに渡せなかった:', String(e?.code ?? e?.message ?? e));
    return null;
  } finally { clearTimeout(timer); }
}
/** pleiad_shell はコマンドを始めるたびに読む。失敗・時間切れなら空にして、取り消した値を使い続けない。 */
async function turnSecretsEnv(turn, { requireReadable = false } = {}) {
  if (!turn.secretsEnabled) return {};
  let timer;
  try {
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), SECRETS_TURN_WAIT_MS); timer.unref?.(); });
    const only = await sharedSecretsOnly(turn.info.sessionId);
    const current = await Promise.race([secrets.envFor(turn.info.cwd, { only }), late]);
    if (requireReadable && current.unreadable.length) throw new Error('unreadable');
    return current.vars;
  } catch (error) { if (requireReadable) throw error; return {}; }
  finally { clearTimeout(timer); }
}

/**
 * エージェントが起動の前に呼ぶ（core/backends の control.readSecretsEnv）。ターンの始めに読んだ後で変わっていなければ null（読み直さない）。
 * 毎ターン読み直すと、値の復号（main に頼む）の分だけターンの始まりが遅れるため
 */
async function readSecretsEnvIfChanged(turn) {
  if (turn.secretsGen === secretsGen) return null;
  turn.secretsGen = secretsGen;
  return turnSecretsEnv(turn);
}

/** 保存・使い道の変更・削除を、既存のシェルへの道へ入れ直す。並行した保存でも古い更新を最後に書かない。 */
function refreshRunningSecrets() {
  secretsGen++;
  if (!secretsTurnsReady) return Promise.resolve();
  secretsRefresh = secretsRefresh.catch(() => {}).then(async () => {
    for (const turn of runtime.turns.values()) {
      if (!turn.secretsEnabled || turn.ended) continue;
      let readable = true;
      const env = await turnSecretsEnv(turn, { requireReadable: true }).catch(() => { readable = false; return {}; });
      if (turn.backend.traits?.liveSecrets && turn.control.updateSecrets) {
        // 失敗の例外は値を含みうるので出さない。通知も「入れ直せた」とは伝えない。
        turn.secretsLive = await turn.control.updateSecrets(env).catch(() => false) === true && readable;
      } else turn.secretsLive = false;
    }
  });
  return secretsRefresh;
}

/** ターンを始めるときに秘密情報と変数を読む上限（ms） */
const SECRETS_TURN_WAIT_MS = 10_000;

/** このターンに渡す pleiad_computer（url・headers・instructions）。使えない・オフ・対応しないエージェントなら null（docs/specs/desktop.md） */
async function computerRuntimeFor(turn) {
  if (!computerBridge || computerDriver.state()?.supported !== true) return null;
  if (!turn.backend.capabilities?.computerUse) return null;
  if (normalizeComputerUse((await store.getPrefs()).computerUse).enabled === false) return null;
  const { url, headers, instructions } = computerConnection(turn);
  return { url, headers, instructions };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  // 辞書（web/locales）。fetch().json() で読む
  ".json": "application/json; charset=utf-8",
};

// 配布物のビルドは固定。開発中はプロセスごとの URL とし、編集したファイルを次の GET で読み直す。
const staticBuild = BUILD && !process.env.PLEIAD_WEB_DIR ? BUILD : null;
const staticRevision = staticBuild ?? crypto.randomBytes(12).toString('hex');
const staticCacheControl = staticBuild ? 'private, max-age=31536000, immutable' : 'no-store';

/** 配る index.html に版を書き込む。web/client.mjs が ready の版と比べ、違えば 1 回だけ読み直す（docs/specs/desktop.md） */
async function stampBuild(body, withPreloads = false) {
  const styles = await fs.readFile(path.join(WEB, 'generated', 'styles.links'), 'utf8');
  const preloads = withPreloads ? await fs.readFile(path.join(WEB, 'generated', 'startup.links'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }) : '';
  return Buffer.from(String(body)
    .replace('<meta name="pleiad-build" content="">', `<meta name="pleiad-build" content="${APP_VERSION}+${BUILD ?? ''}">`)
    .replace('<!-- pleiad-react-styles -->', () => styles)
    .replace('</head>', () => preloads ? preloads + '\n</head>' : '</head>'));
}
const staticBundle = createStaticBundle({
  webDir: WEB, mime: MIME, include: publishedWebFile,
  extra: () => [{ path: '/vendor/i18next.mjs', file: fileURLToPath(import.meta.resolve('i18next')), type: MIME['.mjs'] }],
  transform: (p, body) => (p === '/index.html' ? stampBuild(body) : body),
  // Vite が束ねた元ファイルのうち画面が読まないもの・画面が読まない辞書は束に入れない（静的ファイルの口は publishedWebFile のまま）
  omit: omitFromBundle,
});

function tokenOk(given) {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Cookie からトークンを取り出す（S1/S2: 新名 pleiad_token を優先し、旧名 agent_host_token も受ける。legacy-name-ok）。 */
function tokenFromCookie(header) {
  let legacy = null;
  for (const part of String(header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE_NAME) return decodeURIComponent(v.join("="));
    if (legacy === null && k === LEGACY_MAIN_COOKIE_NAME) legacy = decodeURIComponent(v.join("="));
  }
  return legacy;
}

/**
 * プレビューのツリー表示の基準。読み取りの許可には使わない。
 * 作業ディレクトリ・添付の置き場・Codex の生成画像・全会話の cwd とその変更履歴
 */
function fileRoots(sessions) {
  return [...workspaceRoots, UPLOAD_DIR, ...worktreeHost.worktrees.paths(),
    path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"), "generated_images"),
    ...Object.values(sessions).flatMap(s => [s.cwd, ...(s.history ?? []).filter(h => h.field === 'cwd').flatMap(h => [h.from, h.to])])];
}

/** 今の cwd が会話の予約・どれかの会話が使った場所・worktree のどれかか（画面が言ってきた場所で git を走らせてよいか） */
async function knownCwd(cwd, sessionId = null) {
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  if (await worktreeHost.worktrees.byPath(cwd).catch(() => null)) return true;
  if (sessionId) { const reserved = (await store.get(sessionId).catch(() => null))?.nextSettings?.cwd; if (reserved && same(reserved, cwd)) return true; }
  const known = Object.values(await store.getAll().catch(() => ({}))).flatMap(s => [s.cwd, ...(s.history ?? []).filter(h => h.field === 'cwd').map(h => h.to)]).filter(Boolean);
  return known.some(k => same(k, cwd));
}
/** worktree の問い合わせの cwd。明示があれば（知っている場所なら）それ、無ければ会話の cwd */
async function worktreeCwd(args) {
  const asked = typeof args?.cwd === 'string' && args.cwd ? args.cwd : null;
  const id = typeof args?.sessionId === 'string' && args.sessionId ? args.sessionId : null;
  if (asked && await knownCwd(asked, id)) return asked;
  return gitCwd(args);
}
/**
 * git の問い合わせの作業場所。会話があればその会話の cwd（sidecar か、無ければエージェントの記録）。
 * 会話の無い下書きは、cwd を言ってきても、どれかの会話が使ったことのある場所だけ通す（任意のフォルダーで git を走らせない）。
 */
async function gitCwd(args) {
  const id = typeof args?.sessionId === 'string' && args.sessionId ? args.sessionId : null;
  if (id) {
    const meta = await store.get(id).catch(() => null);
    if (meta?.cwd) return meta.cwd;
    const backend = await resolveBackendForSession(id).catch(() => null);
    return (await backend?.getSession?.(id).catch(() => null))?.cwd ?? null;
  }
  const cwd = typeof args?.cwd === 'string' && args.cwd ? args.cwd : null;
  if (!cwd) return null;
  return await knownCwd(cwd) ? cwd : null;
}

/** git の問い合わせの作業場所。worktree が言われたら、この会話のリポジトリの git worktree の一覧にあるものだけ（任意の場所は通さない） */
async function gitWorktreeCwd(args) {
  const cwd = await gitCwd(args);
  const asked = typeof args?.worktree === 'string' && args.worktree ? args.worktree : null;
  if (!cwd || !asked) return cwd;
  const info = await gitInfo.repoInfo(cwd);
  const list = info ? await worktreeList(info.root) : null;
  return list?.find(w => sameDir(w.path, asked))?.path ?? null;
}

/**
 * 会話の中のファイル参照を絶対パスにする（/file-preview とファイルの操作で共通）。roots には会話の今の cwd を足す。
 * 相対パスは発言の時刻（at）の cwd か、プレビュー中の文書（base）のフォルダーで解く。
 * @returns {{ path, line, cwd }} cwd は解決の基準（相対パスの表示に使う）
 */
async function resolveSessionFile({ path: requested, sessionId, at, base }, sessions, roots) {
  const meta = sessions[sessionId] ?? {};
  const backend = sessionId ? await resolveBackendForSession(sessionId) : null;
  const info = !meta.cwd && backend ? await backend.getSession(sessionId).catch(() => null) : null;
  const currentCwd = meta.cwd || info?.cwd;
  if (currentCwd) roots.push(currentCwd);
  let cwd = currentCwd;
  // Only relative references need a historical cwd. An explicit path
  // stays useful even when a native transcript has no timestamps.
  if (base != null) {
    const baseFile = await inspectFile(base, fileAccess);
    cwd = path.dirname(baseFile.file);
  } else if (!/^(?:[a-z]:[\\/]|\/|file:)/i.test(requested ?? '')) cwd = cwdAt({ ...meta, cwd:currentCwd }, at);
  return { ...resolveReference(requested, cwd), cwd };
}

// サーバーのある PC で開く（エクスプローラー・既定のブラウザー）。デスクトップ版は本体に頼む。連打は断る
const openOnHost = defaultOpener();
// ループバックの URL を既定のブラウザーで開く（main が居れば main の shell。npm start のように main の下でなければ OS に直に頼む）
const openUrlDirect = createExternalOpener({ mainPort: { postMessage: () => false, hosted: true }, log: line => console.log(`  [open-url] ${line}`) });
const openUrlOnHost = url => openExternal(url) || openUrlDirect(url);
const osActionAllowed = createRateLimit({ limit: 5, windowMs: 10_000 });

// Pleiad のページの中身（core/pages-routes.mjs）・隔離の中身（core/isolated-routes.mjs）・WS の口（core/browser-unify-ws.mjs）。
// port はリスナーが立ってから入る（startPageListeners）
let pagePorts = null, pageListeners = null;
const pagesLog = line => console.log(`  [pages] ${line}`);
// アプリの出どころの印と HTML の鍵を閉じる秘密（page-secrets.json。無ければ作る）
const pageSecrets = await loadPageSecrets(store.dataDir, { log: pagesLog });
const htmlKeys = createHtmlKeys({ secret: pageSecrets.key, log: pagesLog });   // HTML のファイルの鍵。ファイルのページが出し、隔離が引く
// 開かれているファイル・フォルダーの変化を、その会話を見ている画面へ知らせる（page:changed）
const pageWatch = createPageWatch({ emit: (sessionId, file) => browserUnifyWs.pageChanged(sessionId, file) });
// 会話の記録（発言・ツールの呼び出し・present の行）。ファイルのページの最近のファイル・可視化・git のグラフから発言への移動に使う
// 新しいタブは最近のファイルと可視化を 1 回の api/recent で読むので、同じ会話の読み込みを 2 秒だけ使い回す
const pageTranscripts = new Map();
const vizSourceIndex = new Map();
function pageTranscript(sessionId) {
  const held = pageTranscripts.get(sessionId);
  if (held && Date.now() - held.at < 2_000) return held.promise;
  const promise = (async () => {
    const backend = await resolveBackendForSession(sessionId).catch(() => null);
    const got = await history.loadTranscript(sessionId, backend).catch(() => ({ messages: [], presents: [] }));
    let index = vizSourceIndex.get(sessionId);
    if (!index) { index = new Map(); vizSourceIndex.set(sessionId, index); }
    for (const present of got.presents ?? []) {
      const hash = present?.kind === 'visualization' && !present.error ? present.bundle?.hash : null;
      if (typeof hash === 'string' && hash && present.bundle?.entry) index.set(`${hash}/${present.bundle.entry}`, { path:present.path ?? null, caption:present.caption ?? null });
    }
    while (index.size > 500) index.delete(index.keys().next().value);
    while (vizSourceIndex.size > 20) vizSourceIndex.delete(vizSourceIndex.keys().next().value);
    return { ...got, toolHints: backend?.toolHints ?? {}, actor: backend?.label ?? backend?.id };
  })();
  pageTranscripts.set(sessionId, { at: Date.now(), promise });
  while (pageTranscripts.size > 20) pageTranscripts.delete(pageTranscripts.keys().next().value);
  return promise;
}
async function savedVizSource(sessionId, hash, entry) {
  const key = `${hash}/${entry}`;
  const indexed = vizSourceIndex.get(sessionId)?.get(key);
  if (indexed) return indexed;
  // A newly saved visualization may be newer than the short-lived transcript cache.
  pageTranscripts.delete(sessionId);
  await pageTranscript(sessionId);
  return vizSourceIndex.get(sessionId)?.get(key) ?? null;
}
pageRequests = createPageRequests({ relay: chromeRelay ?? null, store, fileAccessFor, fileRoots, resolveSessionFile, log: pagesLog });
void pageRequests.env({ lang: locale.lang });
const pagesRoutes = createPagesRoutes({ ops: (caller, id, input) => opsRegistry.invoke(caller, id, input, opsDeps()),
  store, fileRoots, fileAccessFor, resolveSessionFile, htmlKeys, secret: pageSecrets.key, watch: pageWatch, ports: () => pagePorts, log: pagesLog, env: () => pageRequests.envOf(),
  recentFiles: async sessionId => recentFilesOf(await pageTranscript(sessionId)),
  visualizations: async sessionId => visualizationLinksOf((await pageTranscript(sessionId)).presents, pagePorts?.isolated),
  // 会話に保存した可視化の束の中身（「HTML を保存」が取る）。この会話の記録にある束・HTML の入口だけ。中身は目録が持つ実体
  vizEntry: async (sessionId, hash, entry) => {
    if (!isHash(hash) || typeof entry !== 'string' || !entry || !/\.html?$/i.test(entry)) return null;
    const source = await savedVizSource(sessionId, hash, entry);
    if (!source) return null;
    const sha = (await isolatedRoutes.manifest(hash))?.[entry];
    const file = isHash(sha) && blobPath(store.dataDir, sha);
    if (!file) return null;
    const body = await fs.readFile(file).catch(() => null);
    return body && body.length <= BUNDLE_LIMITS.file ? body : null;
  },
  gitTimeline: async sessionId => timelineOf((await pageTranscript(sessionId)).messages) });
const isolatedRoutes = createIsolatedRoutes({ dataDir: store.dataDir, store, htmlKeys, secret: pageSecrets.key, fileAccessFor, ports: () => pagePorts, log: pagesLog });
const browserUnifyWs = createBrowserUnifyWs({ relay: chromeRelay ?? null, ports: () => pagePorts, isolatedRoutes, pageRequests, log: pagesLog,
  htmlKeys, secret: pageSecrets.key, pageWatch,
  // 可視化の束を開いた元のファイルは、クライアントの送った値でなく会話の記録の行から決める（pageOpen の応答の path）
  vizSource: savedVizSource,
  // 残ったタブの URL の張り直し。Pleiad だったことの分かる port（このプロセスで替わる前・前回の起動のもの）だけを触る
  movedUrl: url => movedPageUrl(url, { from: earlierPagePorts, to: pagePorts, secret: pageSecrets.key, htmlKeys }),
  mask: message => secretMasker.json(message),
  clients: () => new Set([...runtime.sockets].filter(client => !isBrowserConversation(client))),
  watching: client => watching.get(client), watchingModal: client => watchingModal.get(client),
  watchingThread: client => {
    const slot = watchingThread.get(client);
    return slot ? (botHost?.threadSessions?.(slot.channelId, slot.threadId) ?? []) : [];
  },
  access: fileAccessFor,
  // タブ情報の届け先を「見ている会話とその直接の子」へ広げる（docs/specs/web.md。子の確かめ方は delegatedChromeTarget と同じ）
  descendants: id => (agentTasks?.rowsWhere(row => row.parentSessionId === id && row.sessionId && !row.host
    && store.peek(row.sessionId)?.delegation?.taskId === row.taskId
    && store.peek(row.sessionId)?.delegation?.parentSessionId === id) ?? []).map(row => row.sessionId),
  cwd: async id => {
    const cached = store.peek(id)?.cwd;
    if (cached) return cached;
    const backend = await resolveBackendForSession(id);
    return (await backend?.getSession(id).catch(() => null))?.cwd;
  },
  profileDir: async id => {
    const chosen = chromeProfiles?.profileFor(id);
    const home = chromeHomes().find(item => item.browser === (chosen?.browser ?? 'chrome'));
    if (!home) return null;
    const dir = chosen?.dir ?? await readLastUsedProfile(home.userDataDir);
    return dir ? path.join(home.userDataDir, dir) : null;
  } });

/** かつて Pleiad のリスナーだった port（このプロセスで替わる前・前回の起動のもの。残ったタブの張り直しにだけ使う） */
let earlierPagePorts = { pages: [], isolated: [] };

/** ファイルのページと隔離のリスナーを立て、port を中継へ渡す（待ち受けの後に呼ぶ） */
async function startPageListeners() {
  try {
    const listeners = await startBrowserUnifyListeners({ dataDir: store.dataDir, env: process.env, token: TOKEN, waitMs: waitsForPort() ? PORT_WAIT_MS : 0,
      pagesRoutes, isolatedRoutes, tickets: pageTickets, log: pagesLog });
    if (shuttingDown) return void listeners.close();
    const before = pagePorts;
    pageListeners = listeners;
    pagePorts = Object.freeze({ main: server.address().port, ...listeners.ports });
    earlierPagePorts = {
      pages: [...new Set([before?.pages, listeners.previous?.pages, ...earlierPagePorts.pages].filter(v => Number.isInteger(v) && v !== pagePorts.pages))],
      isolated: [...new Set([before?.isolated, listeners.previous?.isolated, ...earlierPagePorts.isolated].filter(v => Number.isInteger(v) && v !== pagePorts.isolated))],
    };
    chromeRelay?.setPagePorts(pagePorts);
    chromeRelay?.setPageCookie(pagesCookie(TOKEN));
    remote.setPagePorts(pagePorts);   // スマホの道（端末のプロキシの 2 つ目・隔離の行き先）
    // 残ったタブを新しい URL へ移し、開いている画面へ今の port を知らせる（Chrome がまだ無ければ中身は何もしない）
    await browserUnifyWs.portsChanged({ previous: earlierPagePorts });
    pagesLog(`pages http://localhost:${pagePorts.pages}/ isolated http://localhost:${pagePorts.isolated}/`);
  } catch (error) {
    console.error('  [pages] could not start the page listeners:', String(error?.message ?? error));
  }
}

const AGY_RELAY_PATHS = [AGENTS_MCP_PATH, CONTEXT_MCP_PATH, COMPUTER_MCP_PATH, BROWSER_MCP_PATH, CONTROL_MCP_PATH];
watchMcpContacts();
const REVIEW_CLOSED_PATHS = [AGENTS_MCP_PATH, CONTEXT_MCP_PATH, COMPUTER_MCP_PATH, BROWSER_MCP_PATH, CONTROL_MCP_PATH, SHELL_MCP_PATH, OPENCODE_RELAY_PATH, OPS_PATH, WORKSPACE_DATA_PATH];
// ページ・データベースの画面の呼び出しは、このホストの Plus ログインで Plus へ中継する（core/plus/workspace-pages.mjs）。
// place: 'pc' を付けた呼び出しは、この PC に置くページ（個人のワークスペースのこの PC の分）へ。クラウドのホストには PC が無い
const localPages = BOOT_ENV.PLEIAD_KIND === 'cloud' ? null : () => openWorkspaceStore(store.dataDir);
// Plus へ送る操作の入力に、この PC のノートテイカーの声の特徴の ref があれば、送る前に pin する（整理が消さない。core/voice/notes-voices.mjs）。
// ページを Plus へ移す・Plus のページへブロックを書く（画面・AI）のどれも、この 3 つの中継を通る
const pinVoicesForPlus = (_operation, input) => { voiceHost.pinVoicesIn(input); };
const pageMoves = localPages ? createPageMoves({ session: plusSession, openLocal: localPages, onPlusWrite: pinVoicesForPlus }) : undefined;
// 終わった通話を「この PC › 通話の記録」のページに残す（docs/specs/host.md）。この PC のページなのでクラウドには無い
const callPagesEnabled = async () => normalizeVoiceSettings((await store.getPrefs())?.voice).callPages !== false;
const callPages = localPages ? createCallPages({
  file: path.join(store.dataDir, 'call-pages.json'), openLocal: localPages,
  enabled: callPagesEnabled,
  t: (key, params) => agentT(currentLocale(), key, params),
  log: (line, fields) => console.log(`  ${line}${fields ? ` ${JSON.stringify(fields)}` : ''}`),
}) : null;
// デスクトップで選んでいるワークスペース（plus-workspace.json）と、ワークスペースごとの前に開いていた会話（workspace-last.json）。
// 選びはページだけでなく、この PC で作る会話・bot と、一覧・検索の範囲にも効く
const workspaceSelection = createWorkspaceSelection({ file: path.join(store.dataDir, 'plus-workspace.json') });
const lastConversations = createLastConversations({ file: path.join(store.dataDir, 'workspace-last.json') });
let latestWorkspaceSwitch = null;
let switchOwner;
const workspaceFeeds = new WeakMap();
const bufferedSelection = new WeakMap();
const workspacePagesBackend = createPlusWorkspacePages({ session: plusSession, onWrite: pinVoicesForPlus,
  selection: workspaceSelection, lastConversation: workspaceId => lastConversations.get(workspaceId),
  // ワークスペースを切り替えたら、画面の一覧（会話・bot・チャンネル）に取り直しの知らせを出す。既存の受け口
  // （web/session-list-sync.mjs・web/channels/sidebar.mjs・web/ui/channels/BotPage.tsx）がそのまま読み直す。
  // 古い版が種類を落としていれば、覚え直しも走らせる（種類が分かっていれば何もしない）
  onSwitch: ({ tenantId, lastSessionId, switchId }) => {
    // どの窓が切り替えたかは分からないので、全員へ「ワークスペースの切り替えによるもの」の印付きで送る。受け取った窓も
    // 切り替えた窓と同じ開き直しの道へ流れ、同じ切り替えを 2 回動かさないように switchId で重複を捨てる
    switchOwner = plusSession.snapshot().uid;
    latestWorkspaceSwitch = { workspaceId: tenantId, lastSessionId, switchId };
    emitGlobal({ type: 'sessionsChanged', sessionId: null, workspaceSwitch: latestWorkspaceSwitch });
    emitGlobal({ type: 'botsChanged' });
    emitGlobal({ type: 'channelsChanged' });
    // ルーティンの一覧も所で絞る（routines.list）。欄の無い知らせは、受け口（web/channels/routine-store.mjs）が一覧を読み直すだけ
    emitGlobal({ type: 'routinesChanged' });
    relearnWorkspaceKind();
  },
  // 共同編集の知らせ: ホストが Plus の collab を聞き、画面へ SSE で流す。接続先はブラウザー版と同じ collab.pleiad.dev
  // （app.pleiad.dev は WebSocket を受けない）。Origin もブラウザー版と同じ（collab が許す所）
  connectCollab: () => new CollabSocket(process.env.PLEIAD_PLUS_COLLAB_URL || 'wss://collab.pleiad.dev/collab',
    { headers: { origin: BOOT_ENV.PLEIAD_REMOTE_BROWSER_ORIGIN || 'https://app.pleiad.dev' }, perMessageDeflate: false }) });
/**
 * この PC の画面（とその画面から作る会話・bot）が今いるワークスペース。会話・bot の workspaceId の値（個人は null）。
 * クラウドのホスト・Plus に入っていない・個人を選んでいる・種類がまだ分からないときは null。
 * 手元の状態の写しだけを見て、通信を待たない（status() は Plus の設定を 5 分ごとに読み直す）
 */
function desktopWorkspaceNow() {
  if (BOOT_ENV.PLEIAD_KIND === 'cloud') return null;
  const status = plusSession.snapshot();
  const uid = status.signedIn ? status.uid : null;
  return uid ? workspaceSelection.conversationWorkspace(uid) : null;
}
/**
 * 古い版が plus-workspace.json を書き直して種類が落ちていれば、Plus の一覧を裏で 1 回読んで覚え直す。
 * 選んだ所が一覧に無ければ、一覧を読む側（workspace-pages の currentTenant）が選びを消して個人に戻す。
 * 始めるのは起動の直後と、Plus のサインイン・アカウントの読み直し・設定の読み直しのときだけ（届かない間に時計で読み直さない。
 * 届くようになればアカウントの読み直しが来る）。覚え直して所が変われば、画面へ一覧の取り直しを 1 回送る
 */
let kindRelearn = null;
function relearnWorkspaceKind() {
  if (BOOT_ENV.PLEIAD_KIND === 'cloud') return null;
  if (kindRelearn) return kindRelearn;
  const status = plusSession.snapshot();
  const uid = status.signedIn ? status.uid : null;
  if (!uid || !workspaceSelection.unknownKind(uid)) return null;
  const before = desktopWorkspaceNow();
  kindRelearn = workspacePagesBackend.run('workspaces', {}).catch(() => null)
    .then(() => {
      if (desktopWorkspaceNow() === before) return;
      emitGlobal({ type: 'sessionsChanged', sessionId: null });
      // 起動の直後の workspaceHosts は、種類が分からないまま個人として答えている。組織と分かった今、ホストの一覧も取り直させる
      emitGlobal({ type: 'workspaceHostsChanged', sessionId: null });
    })
    .catch(error => console.error('  plus: could not announce the workspace kind:', String(error?.message ?? error)))
    .finally(() => { kindRelearn = null; });
  return kindRelearn;
}
plusSession.onChange(({ type }) => {
  if (type === 'signedIn' || type === 'account' || type === 'config') relearnWorkspaceKind();
});
// 起動の直後に読んだ workspaceHosts は、サインイン前・Plus に届く前だと Plus のホストの無い答え（空・失敗）になる。
// 画面は個人のワークスペースでは読み直さないので、Plus に届くようになった（サインイン・アカウントを読めた・届かなかった後に届いた）
// そのときに 1 回、一覧の取り直しを送る（relearnWorkspaceKind の組織の種類の覚え直しとは別。個人のままでも要る）
const plusReached = createPlusReachWatch();
plusSession.onChange(({ status }) => {
  if (plusReached(status)) emitGlobal({ type: 'workspaceHostsChanged', sessionId: null });
});
// 起動の直後の覚え直し。会話を作るときだけ、これが済むのを待つ（最長 WORKSPACE_KIND_WAIT_MS・この起動で 1 回だけ）
const WORKSPACE_KIND_WAIT_MS = 3000;
let kindBootSettled = false;
const kindBoot = plusBoot.then(() => relearnWorkspaceKind()).finally(() => { kindBootSettled = true; });
let kindBootWait = null;
/**
 * desktopWorkspaceNow の値。wait: true（会話を作るとき）は、起動の直後の覚え直しが走っている間だけ、それを待つ。
 * 過ぎたら個人で作る（会話を作るのを止めない）。待つのはこの起動で 1 回分だけで、失敗の後や 2 回目の覚え直しは待たない
 */
async function desktopWorkspaceId({ wait = false } = {}) {
  if (BOOT_ENV.PLEIAD_KIND === 'cloud') return null;
  if (wait && !kindBootSettled) {
    if (!kindBootWait) {
      let timer;
      kindBootWait = Promise.race([kindBoot, new Promise(resolve => { timer = setTimeout(resolve, WORKSPACE_KIND_WAIT_MS); })])
        .finally(() => { clearTimeout(timer); kindBootSettled = true; });
    }
    await kindBootWait;
  }
  return desktopWorkspaceNow();
}
// 新しいページ（親の無いもの）を置く場所の既定。画面の選びと AI の既定は、ホストのこの 1 つを見る
const pageDefaultPlace = localPages ? createDefaultPlace({ file: path.join(store.dataDir, 'page-default-place.json') }) : undefined;
const workspaceDataHttp = makeWorkspaceDataHttp(store.dataDir, {
  authorize: req => mainCookieOk(req.headers.cookie, TOKEN),
  log: message => console.warn('[workspace-data] ' + message),
  local: Boolean(localPages), moves: pageMoves, defaultPlace: pageDefaultPlace,
  backend: workspacePagesBackend,
});
const browserConnections = new WeakMap();

// 'remote' or 'conversation' (core/remote/browser-workspace.mjs). The organization of a cloud host is the one the runner started it for
const browserLevel = scope => browserAccess(scope, {
  cloudTenantId: BOOT_ENV.PLEIAD_KIND === 'cloud' ? cloudRuntime.tenantId ?? null : null,
});
const isBrowserRemote = ws => browserConnections.has(ws) && browserLevel(browserConnections.get(ws)) === 'remote';
const isBrowserConversation = ws => browserConnections.has(ws) && browserLevel(browserConnections.get(ws)) !== 'remote';

function sendBrowserSessionFrame(ws, sessionId, text) {
  const scope = browserConnections.get(ws);
  if (!scope || !sessionId) return;
  void browserCanUseSession(scope, sessionId).then(visible => {
    if (visible && ws.readyState === ws.OPEN && browserConnections.get(ws) === scope) ws.send(text);
  }).catch(() => {});
}

async function browserCanUseSession(scope, id) {
  return (await conversationWorkspaceAccess(browserWorkspaceKey(scope)))(id) && !(await isInternalSessionId(id));
}

const voiceScreens = createVoiceScreens();
// イメージは読み取り専用。音声の各断片を送るたびにファイルを調べない。
const voiceImageReady = sharedHostCloud && cloudVoiceReady();
const cloudVoiceAvailable = scope => cloudChatAllowed(scope, cloudRuntime, isReviewMode(), () => voiceImageReady);
// 通話の声は AI チャットと違い、ホストの持ち主以外のメンバーも使う（課金はそれぞれの人）。部屋への権限は通話の席で見る。
const cloudCallAvailable = scope => cloudChatAllowed(scope, cloudRuntime, isReviewMode(), () => voiceImageReady, true);
const roleCurrent = async scope => await orgRoles.roleOf(scope.tenantId, scope.uid) === scope.workspaceRole;
const checkVoiceCall = async scope => cloudCallAvailable(scope) && await roleCurrent(scope);

async function checkVoiceChat(scope, id, ownerUid = hostOwnerUid()) {
  if (!cloudVoiceAvailable(scope) || !await roleCurrent(scope)) return false;
  if (id === null) return true;
  for (const command of ['watchSession', 'sendMessage']) {
    if (browserCommandTarget(command, { sessionId: id }, browserLevel(scope)) !== id) return false;
  }
  if (!await conversationBackend(id) || !await browserCanUseSession(scope, id) || !await resolveBackendForSession(id)) return false;
  if (!await browserChatVisible(scope, await store.get(id), botHost?.opsDeps().channels, ownerUid)) return false;
  return withWritableSession(id, async () => {
    await requireWorkspaceHost(scope.tenantId);
    if (await botSession(id)) await botHost.enablement.requireEnabled();
    return true;
  });
}

async function browserAttachment(sessionId, file) {
  if (typeof file !== 'string' || !file || !path.isAbsolute(file)) return null;
  if (!await resolveBackendForSession(sessionId)) return null;
  const { dir } = attachTarget(sessionId);
  if (path.dirname(path.resolve(file)) !== dir) return null;
  return fs.realpath(file).then(async real => {
    const root = await fs.realpath(UPLOAD_DIR);
    return path.dirname(real) === path.join(root, path.basename(dir)) ? real : null;
  }).catch(() => null);
}

// 原本をそのままの種類で返すもの（画面の <img>・<video>・<audio>・PDF.js が直に読む）。ほかは文字か octet-stream で返す（実行される形にしない）
const PRESENT_ORIGINAL_TYPES = /^(?:image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml)|video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+|application\/pdf)$/;
const PRESENT_TEXT_TYPES = new Set(['html', 'markdown', 'code', 'text', 'table']);

/**
 * 記録の file が指す原本の実体。blob はデータ置き場の viz-blobs（中身の名前なので変わらない）、upload は添付の置き場のファイル
 * （大きさと更新時刻が記録と合うときだけ。変わっていたら配らない）。path（ホストのファイル）はここでは配らない（画面は /local-file で読む）
 */
async function presentOriginal(record) {
  const file = record.file;
  if (file.store === 'blob') {
    const real = blobPath(store.dataDir, file.sha256);
    const stat = real ? await fs.stat(real).catch(() => null) : null;
    return stat?.isFile() && stat.size === file.size ? { real, size: stat.size } : null;
  }
  if (file.store !== 'upload' || typeof record.path !== 'string' || !inUploadDir(path.resolve(record.path))) return null;
  const real = await fs.realpath(record.path).catch(() => null);
  const root = await fs.realpath(UPLOAD_DIR).catch(() => null);
  if (!real || !root || !real.startsWith(root + path.sep)) return null;
  const stat = await fs.stat(real).catch(() => null);
  if (!stat?.isFile() || stat.size !== file.size || Math.floor(stat.mtimeMs) !== Math.floor(file.mtimeMs ?? NaN)) return null;
  return { real, size: stat.size };
}

/**
 * /present-body?sessionId&id[&download=1]。会話の記録にその id がある提示の原本を、GET・HEAD と範囲（Range・If-Range・If-Match）で返す。
 * 版の印（ETag）は中身の SHA-256。会話を見てよいか（ブラウザーの接続の会話の範囲）は handleRequest の前段で確かめている
 */
async function servePresentOriginal(req, res, url) {
  const sessionId = url.searchParams.get('sessionId'), id = url.searchParams.get('id');
  const valid = Boolean(sessionId) && /^[0-9a-f-]{36}$/i.test(id ?? '');
  const record = valid ? await history.findPresentFile(sessionId, await resolveBackendForSession(sessionId).catch(() => null), id).catch(() => null) : null;
  const original = record ? await presentOriginal(record).catch(() => null) : null;
  if (!original) {
    res.writeHead(valid ? 404 : 400, { 'content-type':'text/plain; charset=utf-8', 'cache-control':'private, no-store', 'x-content-type-options':'nosniff' });
    return res.end('not found');
  }
  const { file } = record;
  const type = PRESENT_ORIGINAL_TYPES.test(file.mime) ? file.mime : PRESENT_TEXT_TYPES.has(file.type) ? 'text/plain; charset=utf-8' : 'application/octet-stream';
  serveRanged(req, res, {
    file: original.real, size: original.size, validator: `"${file.sha256}"`,
    headers: {
      'content-type': type,
      'content-disposition': contentDisposition(url.searchParams.get('download') !== '1', file.name || 'file'),
      // 記録の id ごとに中身は変わらない（blob は中身の名前、upload は変わったら配らない）
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
    },
  });
}

// 要求の本体（待ち受けは起動の早い段から始まる。上の「早い待ち受け」の server が、門を通した後にここへ渡す）
handleRequest = async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const browserHandle = req.headers[BROWSER_SCOPE_HEADER];
  const browserScope = browserHandle === undefined ? null : takeBrowserScope(browserHandle);
  if (isNonOwnerScope(browserScope) && sharedTurns.isRemoved(browserWorkspaceKey(browserScope))) {
    return sendStatus(req, res, 404, 'not found');
  }
  const browserRemote = browserLevel(browserScope) === 'remote';
  const browserResource = browserScope && browserHttpResource(url.pathname, browserRemote ? 'remote' : 'conversation');
  if (browserHandle !== undefined && !browserResource) return sendStatus(req, res, 404, 'not found');
  // 審査モード: エージェントの MCP・CLI の口・webhook は閉じる（fake の台本は ply_* のツールを使えないが、口そのものも無い）
  if (isReviewMode() && REVIEW_CLOSED_PATHS.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`))) { res.writeHead(404); return res.end(); }
  // agy が中継を起こしたか（組織の管理ポリシーで MCP が止められたことに気づく。core/mcp-contact.mjs）
  if (AGY_RELAY_PATHS.includes(url.pathname)) noteMcpContact(req.headers.authorization);
  if (url.pathname === AGENTS_MCP_PATH) return agentBridge.handle(req, res);
  if (url.pathname === CONTEXT_MCP_PATH) return contextBridge.handle(req, res);
  if (url.pathname === COMPUTER_MCP_PATH && computerBridge) return computerBridge.handle(req, res);
  if (url.pathname === BROWSER_MCP_PATH) return browserBridge.handle(req, res);
  if (url.pathname === CONTROL_MCP_PATH) return controlBridge.handle(req, res);
  if (url.pathname === SHELL_MCP_PATH) return shellBridge.handle(req, res);
  // OpenCode の共有のサーバーから来る Pleiad のツールの呼び出しと、会話のシェルの環境変数（core/opencode-relay.mjs。合言葉は起動ごと）
  if (url.pathname.startsWith(`${OPENCODE_RELAY_PATH}/`)) return opencodeRelay.handle(req, res, url);
  // CLI の口。画面のトークンは受けず、CLI 用トークンか会話の接続のトークンだけを受ける（core/ops/surfaces/http.mjs）
  if (url.pathname === OPS_PATH || url.pathname.startsWith(`${OPS_PATH}/`)) return opsHttp(req, res, url);
  if (url.pathname.startsWith(WORKSPACE_DATA_PATH + '/')) return workspaceDataHttp(req, res, url.pathname);
  // webhook の受け口（P3。/hooks/<id>。画面のトークンの前）。自分の要求でなければ false
  if (!browserScope && !isReviewMode() && await botHost?.handleHttp(req, res)) return;
  // Pleiad のページの本体の入口（画面の iframe）。本体の Cookie だけで認証し、?token= は受けない
  if (url.pathname.startsWith(PAGES_PATH)) {
    for (const [key, value] of Object.entries(COMMON_HEADERS)) res.setHeader(key, value);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('allow', 'GET, HEAD'); return sendStatus(req, res, 405, 'method not allowed'); }
    if (!pageRequestOk({ via: 'main', cookie: req.headers.cookie, token: TOKEN, site: req.headers['sec-fetch-site'] })) return sendStatus(req, res, 401, 'unauthorized');
    try { return await pagesRoutes.handle(req, res, { url, via: 'main' }); }
    catch (error) { pagesLog(`request failed: ${String(error?.message ?? error)}`); return sendStatus(req, res, 500, 'internal error'); }
  }

  // 静的ファイルもトークンで守る。守られているのが WebSocket だけだと、
  // リモートに出したときに UI 一式が誰でも取れてしまう。
  // 最初に ?token= で来たらクッキーに入れ、以降の css/js はそれで通す。
  const viaQuery = url.searchParams.get("token");
  const ok = tokenOk(viaQuery) || tokenOk(tokenFromCookie(req.headers.cookie));
  if (!ok) {
    res.writeHead(401, { "content-type": "text/plain; charset=utf-8" });
    return res.end(t('auth.tokenRequired'));
  }
  if (browserResource === 'conversation' &&
      !(await browserCanUseSession(browserScope, url.searchParams.get('sessionId')).catch(() => false))) {
    return sendStatus(req, res, 404, 'not found');
  }
  // 画面が「このページのトークンがまだ通るか」を確かめる口（web/connection-status.mjs）。通れば 204、通らなければ上の 401。本文は返さない
  if (url.pathname === "/auth-check") {
    res.writeHead(204, { "cache-control": "no-store" });
    return res.end();
  }
  // 画面の殻の束（古い端末とブラウザーの中継が版ごとに保存して自分で配る。新しい端末は /_static/ で 1 本ずつ取る。docs/specs/remote-relay.md）
  if (url.pathname === BUNDLE_PATH) return staticBundle.handle(req, res, url);
  // WS の外で渡す大きい返事（core/bulk-replies.mjs）。トークンの認証は上で済んでいる
  if (await bulkReplies.handle(req, res, url, browserPartition(browserScope))) return;

  // コンピューターの操作のスクリーンショット（core/computer-use/shots.mjs）。id は 32 桁の hex だけ。トークンの認証は上で済んでいる（/local-file は使わない）
  const computerShot = /^\/computer-shot\/([0-9a-f]{32})\.jpg$/.exec(url.pathname)?.[1];
  if (computerShot && (!browserScope || browserRemote)) {
    const body = await computerShots.read(computerShot);
    if (!body) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-length': body.length });
    return res.end(req.method === 'HEAD' ? undefined : body);
  }
  // Plus のアカウントのプロフィール画像（core/plus/avatar.mjs）。画面の <img> が、見えている顔の分だけ読む
  // 会話の範囲の窓（共有ホストのメンバー・組織の窓）は、その組織の名簿に居る人の顔だけ（第 2 段 B1-5。ほかの組織の人の顔は無いものと同じ 404）
  if (browserResource === 'avatar' && !(await avatarVisible(browserScope, avatarUid(url.pathname), (ws, uid) => orgRoles.roleOf(ws, uid)))) {
    return sendStatus(req, res, 404, 'not found');
  }
  if (url.pathname.startsWith('/plus-avatar/') && (!browserScope || browserRemote || browserResource === 'avatar') && await serveAvatar(plusAvatar, req, res, url)) return;

  const versionedStatic = !browserScope && url.pathname.startsWith(STATIC_FILES_PREFIX);
  const documentWithVersion = !browserScope && isStaticDocument(url.pathname) && req.headers[STATIC_FILES_HEADER] === '1';
  const name = versionedStatic ? staticFilePath(url.pathname, staticRevision) : url.pathname === "/" ? "/index.html" : url.pathname;
  if (versionedStatic && (!name || name.endsWith('.html'))) {
    return sendStatus(req, res, 404, 'not found');
  }
  try {
    if (url.pathname === "/local-file" || url.pathname === '/file-preview') {
      const sessions = await store.getAll();
      const roots = fileRoots(sessions);
      const access = fileAccessFor(url.searchParams.get('sessionId'));
      if (url.pathname === '/file-preview') {
        let resolved;
        try {
          resolved = await resolveSessionFile({ path:url.searchParams.get('path'), sessionId:url.searchParams.get('sessionId'),
            at:url.searchParams.get('at'), base:url.searchParams.get('base') }, sessions, roots);
          // list=1 はプレビューの横のツリーの 1 フォルダー（開いたとき・「さらに表示」。web/file-preview.mjs）
          const preview = url.searchParams.get('list') === '1'
            ? await listTreeFolder(resolved.path, { access, offset:Number(url.searchParams.get('offset')) || 0 })
            : await readPreview(resolved.path, roots, { access, resource:url.searchParams.get('resource') === '1', originals:true });
          res.writeHead(200, { 'content-type':'application/json; charset=utf-8', 'cache-control':'private, no-store', 'x-content-type-options':'nosniff' });
          return res.end(JSON.stringify({ ...preview, line:resolved.line, cwd:resolved.cwd }));
        } catch (error) {
          const failure = previewFailure(error);
          res.writeHead(failure.code === 'not-found' ? 404 : 400, { 'content-type':'application/json; charset=utf-8', 'cache-control':'private, no-store' });
          return res.end(JSON.stringify({ error:failure, path:resolved?.path ?? url.searchParams.get('path') }));
        }
      }
      const requested = url.searchParams.get('path');
      // 会話だけの接続は会話の添付だけ。リモートと同じ接続は、端末と同じく会話のフォルダーのファイルを開ける（会話がワークスペースの中か、は上で確かめた）
      const file = browserScope && !browserRemote ? await browserAttachment(url.searchParams.get('sessionId'), requested) : requested;
      if (!file && browserScope) return sendStatus(req, res, 404, 'not found');
      // 流して返す（範囲・HEAD を受ける。大きさの上限は無い。core/local-files.mjs）
      return await serveLocalFile(req, res, file, access, { download: Boolean(browserScope) || url.searchParams.get('download') === '1' });
    }
    // 提示・添付の原本（記録の file）を範囲で返す（/present-body?sessionId&id[&download=1]）。会話の記録にその id がある提示だけ（ハッシュだけでは読めない）
    if (url.pathname === '/present-body' && url.searchParams.has('id')) {
      return await servePresentOriginal(req, res, url);
    }
    // 会話の提示（Visualize の HTML・画像）の本文を 1 件ずつ返す。loadSession は大きい本文を運ばず、画面が見える近くに来た提示だけをここから取る。
    // 本文は記録に追記されるだけで変わらないので、(sessionId, i, at) ごとに長く覚えさせてよい。画像は画像のまま（<img src> が直に読む）、HTML は文字で返す。
    // どちらも画面の外では実行されない形（nosniff・sandbox）にして、直に開かれても同じオリジンのスクリプトにならないようにする
    if (url.pathname === '/present-body') {
      const sessionId = url.searchParams.get('sessionId'), field = url.searchParams.get('field'), at = url.searchParams.get('at');
      const iRaw = url.searchParams.get('i'), i = iRaw !== null && /^\d{1,9}$/.test(iRaw) ? Number(iRaw) : null;
      const found = sessionId && (field === 'content' || field === 'dataUri')
        ? await history.findPresentBody(sessionId, await resolveBackendForSession(sessionId).catch(() => null), { i, at, field }).catch(() => null)
        : null;
      const plain = { 'content-type':'text/plain; charset=utf-8', 'cache-control':'private, no-store', 'x-content-type-options':'nosniff' };
      if (found === null) { res.writeHead(sessionId && (field === 'content' || field === 'dataUri') ? 404 : 400, plain); return res.end('not found'); }
      // 時刻（at）で指した本文だけ長く覚えさせる。通し番号だけで指した本文は、巻き戻しの後に同じ番号へ別の提示が来ると変わる
      const safe = { 'cache-control': at ? 'private, max-age=31536000, immutable' : 'private, no-store', 'x-content-type-options':'nosniff', 'content-security-policy':"sandbox; default-src 'none'" };
      if (field === 'dataUri') {
        const m = /^data:(image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml));base64,/i.exec(found);
        if (!m) { res.writeHead(415, plain); return res.end('unsupported'); }
        const buf = Buffer.from(found.slice(m[0].length), 'base64');
        res.writeHead(200, { ...safe, 'content-type':m[1].toLowerCase(), 'content-length':buf.length });
        return res.end(req.method === 'HEAD' ? undefined : buf);
      }
      const buf = Buffer.from(found, 'utf8');
      res.writeHead(200, { ...safe, 'content-type':'text/plain; charset=utf-8', 'content-length':buf.length });
      return res.end(req.method === 'HEAD' ? undefined : buf);
    }
    // ツール呼び出しの入力（input）の全文を 1 件ずつ返す。loadSession は入力の大きい文字列を頭だけにして運び（lazyInput の印）、
    // 画面は行を開いたときだけここから全文を取る。呼び出しの id と、入力の署名（inputSig）の両方が合うものだけを返す。
    // 入力は記録に追記されるだけで変わらず、署名が URL に入っているので、(sessionId, id, sig) ごとに長く覚えさせてよい。JSON で返し、画面の外では実行されない形（nosniff・sandbox）にする
    if (url.pathname === '/tool-input') {
      const sessionId = url.searchParams.get('sessionId'), id = url.searchParams.get('id'), sigRaw = url.searchParams.get('sig');
      const sig = sigRaw !== null && /^\d{1,16}$/.test(sigRaw) ? Number(sigRaw) : null;
      const valid = Boolean(sessionId) && Boolean(id) && id.length <= 512 && sig !== null;
      const waiting = url.searchParams.get('waiting') === '1';
      let found = null;
      if (valid && waiting) {
        const w = runtime.waiting.get(id);
        const payload = w?.payload;
        const target = payload?.targetSessionId, handoff = payload?.browserHandoff;
        if (payload?.sessionId === sessionId &&
            (!browserScope || await browserCanSeeCard(browserScope, { ...payload, remote: w.remote })) &&
            runtime.waiting.get(id) === w && w.payload === payload &&
            payload.targetSessionId === target && payload.browserHandoff === handoff &&
            waitingInput(w)?.lazyInput.sig === sig) {
          found = secretMasker.json(JSON.stringify(payload.input));
        }
      } else if (valid) {
        const turn = runtime.turns.get(sessionId);
        // 走っているターンの、まだ記録に載っていない呼び出し（畳んだ発言。loadSession の窓の発言と同じ並び）
        const extra = turn ? [...turn.stream.messages, ...liveSnapshot(turn.stream, { backend: turn.backend?.id ?? null, model: turn.info?.model || null }).messages] : [];
        found = await history.findToolInput(sessionId, await resolveBackendForSession(sessionId).catch(() => null), { id, sig, extra }).catch(() => null);
      }
      if (found === null) {
        res.writeHead(valid ? 404 : 400, { 'content-type':'text/plain; charset=utf-8', 'cache-control':'private, no-store', 'x-content-type-options':'nosniff' });
        return res.end('not found');
      }
      let buf = Buffer.from(waiting ? found : JSON.stringify(found), 'utf8');
      const headers = { 'content-type':'application/json; charset=utf-8', 'cache-control': waiting ? 'private, no-store' : 'private, max-age=31536000, immutable', 'x-content-type-options':'nosniff',
        'content-security-policy':"sandbox; default-src 'none'", vary:'Accept-Encoding' };
      // 数 MiB の文字列は縮むので、受け手が gzip を受けるなら縮めて返す（中継越しの画面に効く。core/bulk-replies.mjs と同じ）
      if (/\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''))) { buf = await gzipAsync(buf, { level: 6 }); headers['content-encoding'] = 'gzip'; }
      res.writeHead(200, { ...headers, 'content-length':buf.length });
      return res.end(req.method === 'HEAD' ? undefined : buf);
    }
    // 圧縮の区切りの要約の本文を 1 件ずつ返す。loadSession は（lazySummary の頼みには）本文を運ばず（hasSummary の印だけ）、
    // 画面は「要約を表示」を開いたときだけここから取る。区切りの id は loadSession の compactions[].id。
    // 要約は記録に書かれた後に変わらないので、見つかった本文は長く覚えさせてよい（見つからない 404 は覚えさせない）。画面の外では実行されない形（nosniff・sandbox）で、文字のまま返す
    if (url.pathname === '/compaction-summary') {
      const sessionId = url.searchParams.get('sessionId'), id = url.searchParams.get('id');
      const valid = Boolean(sessionId) && Boolean(id) && id.length <= 512;
      let found = null;
      if (valid) {
        try {
          const backend = await resolveBackendForSession(sessionId).catch(() => null);
          if (backend && !(await isInternalSessionId(sessionId))) {
            const { compactSummaries } = await history.loadTranscript(sessionId, backend);
            const nativeCompactions = backend.getCompactions ? await backend.getCompactions(sessionId).catch(() => []) : [];
            const savedCompactions = await store.getCompactions(sessionId);
            found = summaryOf(attachCompactSummaries(compactSummaries, mergeCompactionHistory(nativeCompactions, savedCompactions)), id);
          }
        } catch { found = null; }
      }
      if (found === null) {
        res.writeHead(valid ? 404 : 400, { 'content-type':'text/plain; charset=utf-8', 'cache-control':'private, no-store', 'x-content-type-options':'nosniff' });
        return res.end('not found');
      }
      let buf = Buffer.from(found, 'utf8');
      const headers = { 'content-type':'text/plain; charset=utf-8', 'cache-control':'private, max-age=31536000, immutable', 'x-content-type-options':'nosniff',
        'content-security-policy':"sandbox; default-src 'none'", vary:'Accept-Encoding' };
      if (/\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''))) { buf = await gzipAsync(buf, { level: 6 }); headers['content-encoding'] = 'gzip'; }
      res.writeHead(200, { ...headers, 'content-length':buf.length });
      return res.end(req.method === 'HEAD' ? undefined : buf);
    }
    // PDF.js is loaded only when a PDF is opened. Expose its browser assets,
    // not arbitrary files from node_modules. Cookies protect these too.
    const pdfAsset = /^\/vendor\/pdfjs\/(build\/(?:pdf|pdf.worker)\.mjs|(?:cmaps|standard_fonts|wasm)\/[a-zA-Z0-9_.-]+)$/.exec(name);
    if (pdfAsset) {
      const packageRoot = path.dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
      const body = await fs.readFile(path.join(packageRoot, pdfAsset[1]));
      const type = pdfAsset[1].endsWith('.mjs') ? MIME['.mjs'] : pdfAsset[1].endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
      if (versionedStatic) return await writeStaticFile(req, res, body, type, staticCacheControl);
      res.writeHead(200, { 'content-type': type, 'x-content-type-options':'nosniff' });
      return res.end(body);
    }
    // i18next は依存の無い 1 ファイルの ESM。画面は import map の "i18next" でここを読む（web/index.html）
    if (name === '/vendor/i18next.mjs') {
      const body = await fs.readFile(fileURLToPath(import.meta.resolve('i18next')));
      if (versionedStatic) return await writeStaticFile(req, res, body, MIME['.mjs'], staticCacheControl);
      res.writeHead(200, { 'content-type':'text/javascript; charset=utf-8', 'x-content-type-options':'nosniff' });
      return res.end(body);
    }
    const rel = path.normalize(name).split(path.sep).filter(Boolean).join(path.sep);
    const file = path.join(WEB, rel);
    if (!file.startsWith(WEB + path.sep) || !publishedWebFile(rel.split(path.sep).join('/'))) throw new Error("outside published web/");
    const type = MIME[path.extname(file)];
    if (versionedStatic && !type) return sendStatus(req, res, 404, 'not found');
    let body = await fs.readFile(file);
    // 画面を配った版（stampBuild）
    if (rel === 'index.html') body = await stampBuild(body, documentWithVersion);
    if (tokenOk(viaQuery)) {
      // HttpOnly なので JS からは読めない。SameSite=Strict で他サイトからは送られない
      res.setHeader("set-cookie", `${COOKIE_NAME}=${encodeURIComponent(viaQuery)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800`);
    }
    if (documentWithVersion) return await writeStaticFile(req, res, versionStaticDocument(body, staticRevision), type, 'no-store');
    if (versionedStatic) return await writeStaticFile(req, res, body, type, staticCacheControl);
    res.writeHead(200, { "content-type": type ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
};

const wss = new WebSocketServer({ noServer: true });

/** 通話を受ける接続か（判定は core/voice/access.mjs）。browserScope はブラウザーの接続の札（無ければ undefined） */
const voiceAllowed = ({ local, via, browserScope }) => voiceAccess({ local, via, browserLevel: browserScope ? browserLevel(browserScope) : undefined });

server.on("upgrade", (req, socket, head) => {
  if (!serving) return socket.destroy();   // 起動の途中は画面の WebSocket を受けない（会話・設定がまだ読み終わっていない）
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname !== "/ws" && url.pathname !== VOICE_PATH) return socket.destroy();
  if (!tokenOk(url.searchParams.get("token"))) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return socket.destroy();
  }
  if (url.pathname === VOICE_PATH && isReviewMode()) return socket.destroy();
  if (url.pathname === VOICE_PATH) {
    // 組織クラウドのチャットは ready.cloudChatVoice と同じ条件。管理者の ready.voice では許可しない。
    // ブラウザー範囲の札は 1 本の接続に 1 回しか使えない（takeBrowserScope）ので、通話の接続は画面の接続とは別に札を持ってくる
    const handle = req.headers[BROWSER_SCOPE_HEADER];
    const browserScope = takeBrowserScope(handle, VOICE_PATH);
    const local = handle === undefined && isLocalRequest(req);
    const via = local || handle !== undefined ? null : remote.deviceInfo(req.headers['x-pleiad-device']);
    const modes = url.searchParams.getAll('mode');
    const dictate = modes.length === 1 && modes[0] === 'dictate';
    const cloudChat = (!modes.length || dictate) && sharedHostCloud && (cloudRuntime.tenantId || browserScope?.workspaceKind === 'organization');
    const screen = cloudChat ? voiceScreens.get(browserScope) : null;
    if (screen?.live() && cloudVoiceAvailable(browserScope)) {
      if (dictate) return voiceHost.upgrade(req, socket, head, { dictate, screen });
      return voiceHost.upgrade(req, socket, head, {
        screen, check: id => checkVoiceChat(browserScope, id),
        actor: actorOf(browserScope) ?? { actorUid: browserScope.uid },
      });
    }
    // 組織クラウドの通話は画面の署名と世代を照合し、管理者も通常の音声許可へ戻さない。
    if (sharedHostCloud && (cloudRuntime.tenantId || browserScope?.workspaceKind === 'organization') &&
        modes.length === 1 && modes[0] === 'call') {
      const caller = voiceScreens.get(browserScope);
      if (!caller?.live() || !cloudCallAvailable(browserScope)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); return socket.destroy();
      }
      return voiceHost.upgrade(req, socket, head, {
        call: true, ...callActor(browserScope, caller.connId, browserWorkspaceKey(browserScope), caller.live),
        screen: caller, check: () => checkVoiceCall(browserScope),
        actor: actorOf(browserScope) ?? { actorUid: browserScope.uid },
      });
    }
    const allowed = !cloudChat && modes.length <= 1 && (!modes.length || ['call', 'notes', 'dictate'].includes(modes[0])) &&
      (handle === undefined || browserScope) && voiceAllowed({ local, via, browserScope });
    if (!allowed) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); return socket.destroy(); }
    // ノートテイカー（?mode=notes）は この PC のページだけで使うので、払い先はいつも個人（core/voice/notes-session.mjs）。
    // ブラウザーの接続（クラウドの PC に入った owner・admin を含む）は、払い先があいまいになるので断る（core/voice/access.mjs）
    if (url.searchParams.get("mode") === "notes") {
      if (!notesAccess({ local, via, browserLevel: browserScope ? browserLevel(browserScope) : undefined })) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); return socket.destroy(); }
      return voiceHost.upgrade(req, socket, head, { notes: true });
    }
    // 音声入力（?mode=dictate。core/voice/dictate-session.mjs）。声は入力欄へ入れるだけ。通話と同じ許可（voiceAllowed）
    if (url.searchParams.get("mode") === "dictate") {
      return voiceHost.upgrade(req, socket, head, { dictate: true });
    }
    // チャンネルの通話の声（?mode=call。core/voice/call-voice.mjs）。話した人の身分で書き起こしをスレッドへ書く
    // （画面の操作と同じ人: メンバーは札の actorUid、オーナーはホストのオーナー。部屋の席の uid と比べる）
    if (url.searchParams.get("mode") === "call") {
      const identity = callActor(browserScope, crypto.randomUUID(), browserScope ? browserWorkspaceKey(browserScope) : desktopWorkspaceNow(), () => !socket.destroyed);
      return voiceHost.upgrade(req, socket, head, { call: true, ...identity });
    }
    return voiceHost.upgrade(req, socket, head);
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

// 待ち受けは起動の早い段（データ置き場の鍵の前。上の「早い待ち受け」）から始まっている。通常の待ち受けの完了は下の「待ち受けの完了」

// ---- セッション一覧 ---------------------------------------------------------

const toMs = (v) => (Number.isFinite(v) ? v : (v ? Date.parse(v) || null : null));

// ---- 中断と再開 ----------------------------
// 中断の理由。user = 中断ボタン、update = 更新のため、quit = 終了のため、hostAway = ホスト不在の猶予切れ、
// restart = Pleiad が落ちた・強制終了で終わりが記録されていないターン（起動時に store.recoverInterruptedTurns が付ける）、
// timeout = ルーティンの承認待ちが期限（approvalTimeoutMin）を過ぎて止めた、
// auth = ログインが切れて（401・トークンの失効）ターンが止まった（Issue #232。どのアカウントかを auth に添える）
// hostRemoved = 共有ホストが組織から外されて、その組織のメンバーが始めた会話が止まった（core/remote/shared-host.mjs。内部だけの理由）
const INTERRUPT_REASONS = new Set(["user", "update", "quit", "hostAway", "restart", "limit", "timeout", "settings", "auth", HOST_REMOVED_REASON]);
/** ログイン切れの中断に添える、何が切れたか（turnResult の auth と同じ形。mode: cli | account | connectorsLogin。token は より前に保存された中断だけ） */
const authOfInterrupt = (auth) => auth && typeof auth === "object" ? { mode: String(auth.mode ?? ""), accountId: auth.accountId ?? null,
  name: auth.name ?? null, email: auth.email ?? null } : null;
// abort で画面・デスクトップ・ルーティンが渡せる理由。ほかの値（不正・省略）は user として扱う
const ABORT_REASONS = new Set(["user", "update", "quit", "timeout"]);
const abortReason = (value) => (ABORT_REASONS.has(value) ? value : "user");
/** 保存された中断の印を、画面へ渡す形 { at, reason } に揃える。形が崩れていれば null */
function interruptedOf(value) {
  if (!value || typeof value !== "object" || !Number.isFinite(value.at)) return null;
  const scope = value.reason === 'limit' ? limitScope(value) : undefined;
  return { at: value.at, reason: INTERRUPT_REASONS.has(value.reason) ? value.reason : "user",
    ...(value.reason === 'limit' ? { resetsAt: Number.isFinite(value.resetsAt) ? value.resetsAt : null,
      window: value.window ?? null, account: value.account ?? null, backend: value.backend ?? null,
      model: value.model ?? null, endpoint: value.endpoint ?? '',
      ...(scope ? { scope } : {}) } : {}),
    ...(value.reason === 'auth' ? { backend: value.backend ?? null, auth: authOfInterrupt(value.auth) } : {}) };
}

/**
 * エージェントのネイティブな行（無ければ null）と sidecar の行を、一覧の 1 行に合わせる。
 *
 * タイトルと状態は「ネイティブに持てるならそれが正本」（§2.4）。持てないエージェントが
 * ネイティブ一覧に何か（先頭プロンプト等）を返しても、人が付けた sidecar のタイトルを隠さない。
 * 正本が空なら片方へ落ちる。parent は host が分けたもの（sidecar）と向こうで分けたもの
 * （codex の forkedFromId）の両方から読む。一覧と系譜（lineage）が同じ行を見るよう、合成はここだけ。
 */
/**
 * worktree の中で動いている会話の行に、元の場所と枝分かれの印を足す。行の場所は元の場所の名前で出し、
 * 最近の場所の候補（place）にも worktree のパスを並べない。sessionRow は台帳を知らない純粋な組み立てのまま
 */
function withWorktree(row) {
  const entry = row?.cwd ? worktreeHost.worktrees.lookup(row.cwd) : null;
  if (!entry) return row;
  row.worktree = { id: entry.id, branch: entry.branch, origin: entry.origin };
  if (row.place) row.place = entry.origin;
  return row;
}
function sessionRow(b, s, extra = {}, compactionAt = null) {
  const nativeTitle = b.capabilities?.title;
  const nativeModified = toMs(s?.lastModified);
  const savedModified = toMs(extra.lastModified);
  return {
    id: s?.sessionId ?? extra.id,
    backend: b.id,
    title: (nativeTitle ? s?.title ?? extra.title : extra.title ?? s?.title) ?? "(no title)",
    // 事前定義なし。使われた時点で存在する
    status: (b.capabilities?.tag && s ? s.tag : extra.status ?? s?.tag) ?? null,
    statusChangedAt: extra.statusChangedAt ?? null,
    completedAt: extra.completedAt ?? null,
    contextWindow: extra.contextWindow ?? null,
    compactionAt,
    compacted: Boolean(extra.compacted),
    autoCompactionOff: Boolean(extra.autoCompactionOff),
    // 中断したまま次のターンが始まっていない印 { at, reason }。無ければ null
    interrupted: interruptedOf(extra.interrupted),
    // 確認済みの完了時刻。ホストに 1 つで、どの端末から見ても同じ（store.markRead）
    readAt: Number.isFinite(extra.readAt) ? extra.readAt : null,
    parent: extra.parent ?? s?.parent ?? null,
    // 人が外した／解除したグループ。まとまり自体は親子と状態から決まる（web/family.mjs）
    ungrouped: Boolean(extra.ungrouped),
    delegation: extra.delegation ?? null,
    // 委譲の子の会話がどう選ばれたか（自動の振り分け・固定。core/delegation-routing.mjs）
    routing: extra.routing ?? null,
    mode: extra.mode ?? "default",
    model: extra.model ?? "",
    effort: extra.effort ?? "",
    // 選んだ自動圧縮の線（トークン。1 トークン刻みの整数）。選んでいなければ null（今までの値）
    contextLimit: validContextLimit(extra.contextLimit) ? extra.contextLimit : null,
    nextSettings: extra.nextSettings ?? null,
    // エージェントとモデルを自動で選ぶ会話の設定（{ on, manual, result }）。選んでいなければ null
    autoPick: extra.autoPick ?? null,
    worktreePending: Boolean(extra.worktreePending && extra.unsent),
    // Claude のアカウント（'' = ログイン中のアカウント）。id だけでトークンは載せない
    claudeAccount: extra.claudeAccount ?? "",
    // 互換の接続先（'' = 公式）。id だけでキーは載せない
    compatEndpoint: extra.compatEndpoint ?? "",
    // 会話の言語（エージェントに渡す文の言語。null = まだ決めていない）。画面は添付の印をこの言語で付ける
    agentLocale: agentLocaleOf(extra.agentLocale),
    // 対応を終えたエージェントの会話（core/backends/index.mjs の RETIRED）。読めるが続けられない理由
    ...(b.retired ? { retired: b.retired } : {}),
    unsent: extra.unsent ?? false,
    // bot の会話（Chats の一覧には出さない。あなた待ちの間だけ出る）。bot でなければ null
    bot: extra.bot ? { botId: extra.bot.botId, kind: extra.bot.kind, channelId: extra.bot.channelId ?? null, threadId: extra.bot.threadId ?? null } : null,
    deletedBot: extra.deletedBot ?? null,
    hasDraft: Boolean(extra.draft?.text || extra.draft?.attached?.length),
    historyCount: (extra.history ?? []).length,
    // 人が host で作業ディレクトリを変えたなら sidecar が正本（ネイティブは古い cwd を返しうる）。
    // 変えていなければネイティブ優先（公式 CLI で移した分も拾える）
    cwd: ((extra.history ?? []).some((h) => h?.field === "cwd") ? extra.cwd ?? s?.cwd : s?.cwd ?? extra.cwd) ?? null,
    // 最近の場所の候補（ユーザーが Pleiad で使った場所。委譲の子会話やネイティブのみの会話は除外）
    // 隠れた bot の会話（夜の整理・心拍。cwd はホーム）は利用者が選んだ場所ではないので、候補に入れない
    place: (extra.delegation || HIDDEN_BOT_KINDS.has(extra.bot?.kind) || typeof extra.cwd !== 'string' || !extra.cwd.trim()) ? null : extra.cwd.trim(),
    // Pleiad で保存したターンは次のネイティブ照合を待たずに並び順へ反映する。
    lastModified: nativeModified === null || (savedModified !== null && savedModified > nativeModified) ? savedModified : nativeModified,
    // A conversation already listed from saved metadata keeps its creation time when first seen in native history.
    createdAt: extra.createdAt ?? s?.createdAt ?? null,
    // Pleiad の外で作った会話の印（{ by: 'external' | 'automated', place }。docs/specs/host.md）。Pleiad で作った会話には付けない
    ...(s?.origin ? { origin: s.origin } : {}),
    // 読むだけの会話（Pleiad から続けられないエージェントの外の会話）と、その規模（やりとりの回数。本文を持たない会話の見出し）
    ...(s?.viewOnly ? { viewOnly: true } : {}),
    ...(Number.isFinite(s?.stepCount) ? { stepCount: s.stepCount } : {}),
  };
}

/**
 * 最近の場所のフォルダー実在確認。
 * G:\ などの仮想ドライブ・ネットワーク共有で stat がハングしても一覧の応答を止めないよう、
 * 最長 PLACE_CHECK_TIMEOUT_MS で打ち切る（その回は「無い」扱い）。stat の結果は届いた時点で
 * PLACE_CHECK_TTL_MS だけ覚える（打ち切った回の「無い」は覚えない。遅いドライブが次の一覧で戻るように）。
 * 同じ場所の stat は 1 本にまとめる。
 */
const PLACE_CHECK_TTL_MS = 30_000;
const PLACE_CHECK_TIMEOUT_MS = 1_000;
const placeCheckCache = new Map();    // path -> { at: number, isDir: boolean }
const placeCheckInflight = new Map(); // path -> Promise<boolean>

async function isExistingDirectory(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) return false;
  const hit = placeCheckCache.get(dirPath);
  if (hit && Date.now() - hit.at < PLACE_CHECK_TTL_MS) return hit.isDir;

  let stat = placeCheckInflight.get(dirPath);
  if (!stat) {
    stat = fs.stat(dirPath).then(st => st.isDirectory(), () => false).then((isDir) => {
      placeCheckCache.set(dirPath, { at: Date.now(), isDir });
      placeCheckInflight.delete(dirPath);
      return isDir;
    });
    placeCheckInflight.set(dirPath, stat);
  }
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(false), PLACE_CHECK_TIMEOUT_MS); timer.unref?.(); });
  try { return await Promise.race([stat, timeout]); } finally { clearTimeout(timer); }
}

// 一覧の行に載せる自動圧縮の予約時刻（中身は下の saveCompactionSchedule・restoreCompactionSchedule が入れる）。
// 一覧の組み立て（compose）が読むので、sessionView より前に宣言する。起動の途中（後ろの top-level await の間）に
// 通知などから一覧が作られると、後ろで宣言していたときは一時的な死角（TDZ）で例外になっていた（tests/unit/server-boot-order.mjs）
let savedCompactionTimes = new Map();
const sessionView = createSessionList({
  backends: sessionBackends(),
  backendOf: sessionBackend,
  compose: (backend, native, meta, id) => withWorktree(sessionRow(backend, native, { ...meta, id }, savedCompactionTimes.get(id))),
  isInternal: isInternalConversationMeta,
  checkPlace: isExistingDirectory,
  onExternalChange: () => emitGlobal({ type: 'sessionsChanged', sessionId: null }),
  onPlaceChange: (places) => emitGlobal({ type: 'sessionsChanged', sessionId: null, places }),
});

const LIST_FIELDS = new Set([
  'backend', 'title', 'status', 'statusChangedAt', 'completedAt', 'contextWindow', 'compacted', 'autoCompactionOff',
  'interrupted', 'readAt', 'parent', 'ungrouped', 'delegation', 'routing', 'mode', 'model', 'effort', 'contextLimit', 'nextSettings', 'autoPick',
  'worktreePending', 'claudeAccount', 'compatEndpoint', 'agentLocale', 'unsent', 'bot', 'deletedBot', 'draft',
  'history', 'cwd', 'lastModified', 'createdAt',
]);
store.onSessionSaved((id, meta, patch) => {
  if (!patch || Object.keys(patch).some(key => LIST_FIELDS.has(key))) sessionView.saved(id, meta);
});

let sessionViewReady;
function startSessionView() {
  sessionViewReady ??= store.getAll().then(all => sessionView.initialize(all, subscribeConversationIndex));
  return sessionViewReady;
}

async function refreshSessionView() {
  await startSessionView();
  await sessionView.reconcile();
}

/** 通知の見出しも同じ一覧行を使う。一覧の範囲外の会話だけ元の記録を引く。 */
async function conversationTitleOf(sessionId) {
  try {
    await startSessionView();
    const cached = sessionView.get(sessionId);
    if (cached) return cached.title === '(no title)' ? '' : cached.title;
    const side = await store.get(sessionId);
    const backend = await resolveBackendForSession(sessionId);
    if (!backend) return side.title ?? '';
    const row = sessionRow(backend, await backend.getSession(sessionId).catch(() => null), { ...side, id: sessionId });
    return row.title === '(no title)' ? '' : row.title;
  } catch { return ''; }
}

// workspaceId: そのワークスペースの会話だけ（個人は null。省けば全部）。browserScope があればブラウザー版の範囲が先
// externalLimit・automated: 外で作った会話を何件まで出すか・自動で走った会話も出すか（画面の一覧。core/session-list.mjs の list）。
// 画面の一覧は、足りなければ古い方を読み足してから返す（EXTERNAL_LOAD_WAIT_MS まで待ち、間に合わなければ今ある分を返して、読み足しは続ける）。
// 検索の索引の一覧（sessionSearch の listSessions）は、読み込み済みの分だけを返す。外の会話を古い方まで読み足すのは、
// 人が最初に外の会話を探したとき（searchSessionsIn）だけにして、起動の 3 秒後の裏の索引づくりでは読み足さない
const EXTERNAL_LOAD_WAIT_MS = 4000;
const EXTERNAL_LIMIT_MAX = 100_000;
// externalWait: 読み足しを待つか。画面の最初の一覧（差分の印 since を持たない頼み）は待たずに今ある分を返し、読み足した分は sessionsChanged で届ける
// （外の会話が多い PC の起動直後に、一覧の初描きを最大 EXTERNAL_LOAD_WAIT_MS 遅らせない）。一覧の終わりで続きを頼む読み足しは待つ
async function sessionList({ limit = 100, track = true, includeInternal = false, everyTag = false, browserScope = null, workspaceId, externalLimit = 0, automated = false, externalWait = true } = {}) {
  await startSessionView();
  const scoped = browserScope ? browserWorkspaceKey(browserScope) : workspaceId;
  if (externalLimit > 0) {
    const loading = sessionView.ensureExternal(externalLimit, { automated, workspaceId: scoped }).catch(() => {});
    if (externalWait) {
      let timer;
      await Promise.race([
        loading,
        new Promise(resolve => { timer = setTimeout(resolve, EXTERNAL_LOAD_WAIT_MS); timer.unref?.(); }),
      ]);
      clearTimeout(timer);
    }
  }
  const rows = everyTag
    ? (await sessionView.everyTag()).filter(row => scoped === undefined || sessionView.workspaceOf(row.id) === scoped)
    : sessionView.list({ limit, includeInternal, workspaceId: scoped, externalLimit, automated });
  if (track) for (const row of rows) if (row.cwd) workspaceRoots.add(row.cwd);
  return rows;
}

/**
 * セッション検索（会話の本文まで）。本文はデータ置き場の search-index.db に持ち、search(input) に答える。
 * ここから呼ぶ（画面・MCP・CLI への口は core/ops/ が持つ）。起動後に裏で索引を作り、ターンの終わり・loadSession で更新する。
 * 一覧は workspaceRoots に足さない（検索が読むだけで、ファイルの許可を広げない）。
 */
const sessionSearch = createHostSessionSearch({
  file: path.join(store.dataDir, SEARCH_INDEX_FILE),
  listSessions: () => sessionList({ limit: 500, track: false }),
  resolveBackend: resolveBackendForSession,
  workspaceOf: id => sessionView.workspaceOf(id),
  onError: (id, err) => console.error(`  セッション検索の読み込みに失敗${id ? ` (${id})` : ''}:`, String(err?.message ?? err)),
});

/**
 * 次の発言の候補の作りかけ（core/prompt-suggestions.mjs）。Codex・Antigravity の会話は、ターンの後にここで作る（suggestAfterTurn）。
 * Claude の会話はターンの中で届く（promptSuggestions）。どちらも promptSuggestion の出来事で画面へ流す。保存はしない（画面が会話ごとに持つ）
 */
const promptSuggestions = createSuggestionJobs({
  onSuggestion: (sessionId, text) => emitGlobal({ type: 'promptSuggestion', sessionId, text }),
  onError: (id, err) => console.error(`  次の発言の候補を作れませんでした (${id}):`, String(err?.message ?? err)),
});

/**
 * 使用量の表示に使うアカウント。会話と同じ、アカウントごとの設定フォルダ（`claude auth login` 済み）で読む。
 * 認可が済んでいないものは理由を出す。
 * 1 件も登録していなければ空＝今までどおりログイン中のアカウントだけ
 */
async function usageAccounts(backendId = 'claude') {
  const backend = getBackend(backendId);
  if (accountKind(backend) === 'agent') {
    // Claude 以外: アカウントの置き場と資格情報で、エージェントが読む（backend.usage の accounts）
    const rows = await agentAccounts.list(backendId).catch(() => []);
    const accounts = await Promise.all(rows.map(async a => ({ id: a.id, name: a.name, ready: a.hasCredential,
      dir: (await agentAccounts.get(a.id))?.dir ?? null, credential: a.hasCredential ? await agentAccounts.credential(a.id).catch(() => null) : null })));
    return accounts.length ? { accounts } : {};
  }
  const accounts = await claudeAccounts.usageTargets().catch(() => []);
  return accounts.length ? { accounts } : {};
}

/**
 * プロバイダーの使用枠。設定の画面（providerUsage）・エージェント（pleiad_usage）・委譲の監視が
 * 同じ quotaStore を通すので、どちらから何度呼んでも各サービスへの問い合わせは 1 分に 1 回まで
 */
async function providerQuota(backend, { force = false } = {}) {
  if (!backend.usage) return { windows: [], checkedAt: null, message: t('quota.unsupported') };
  // skip … 読めない間、読む間隔を延ばしているアカウントの行（読まずに前回の行を残す）
  return quotaStore.refresh(backend.id, async ({ skip } = {}) => {
    const res = await backend.usage({ cwd: process.cwd(), ...(backend.capabilities?.accounts ? await usageAccounts(backend.id) : {}), ...(skip?.length ? { skip } : {}) });
    if (accountKind(backend) === 'token' && Array.isArray(res?.accounts)) {
      let changed = false;
      for (const row of res.accounts) {
        if (!row?.accountId) continue;
        // CLI が認証失敗を返した行に、画面用のログイン切れの印を付ける。
        if (shouldMarkUsageExpired(row)) {
          if ((await claudeAccounts.markUsageExpired(row.accountId, row.reason ?? 'no-login').catch(() => ({}))).changed) changed = true;
        } else if (!row.skipped && !row.reason && !row.needsUsageLogin && (row.windows?.length || row.plan)) {
          if ((await claudeAccounts.clearUsageExpired(row.accountId).catch(() => ({}))).changed) changed = true;
        }
      }
      if (changed) emitGlobal({ type: 'claudeAccountsChanged', sessionId: null });
    }
    return res;
  }, { force });
}

/**
 * どのエージェントで回すか決める。
 *   再開 … そのセッションのもの（sidecar の backend、無ければ各エージェントに聞く）
 *   新規 … クライアントの指定。1つしか有効になっていなければそれに落とす
 */
async function pickBackend(sessionId, given) {
  assertBackendAllowed(given);
  if (sessionId) {
    // 対応を終えたエージェントの会話もここで引ける（retired を持つ）。続ける操作は refuseRetired で断る
    const current = await resolveBackendForSession(sessionId);
    if (current && given && current.id !== given) throw new Error(t('agents.switchViaCommand'));
    if (current) return current;
    if (!given) throw new Error(t('agents.unknownForSession', { sessionId }));
  }
  if (typeof given === "string" && given) {
    const b = getBackend(given);
    if (!b) throw new Error(t('agents.unknownId', { id: given }));
    return b;
  }
  const remembered = (await store.getPrefs()).backend;
  const preferred = getBackend(remembered);
  if (preferred) return preferred;
  // 既定に覚えていたエージェントが無くなった（対応を終えた・無効にした）なら、有効なものの先頭へ落とす
  const only = listBackends();
  // 何も覚えていない（初回・設定を消した）ときも、新しい会話は先頭のエージェントで作る。起動しただけで
  // 「エージェントの指定が要る」の失敗を出さない（使えるかは入力欄・案内が見せる。docs/specs/desktop.md）
  if (only.length) return only[0];
  throw new Error(t('agents.required'));
}

/** サブフォルダーと worktree を本体のリポジトリへまとめる。Git 管理外はそのフォルダー。 */
async function repoDefaultKey(cwd) {
  const entry = worktreeHost.worktrees.lookup(cwd);
  if (entry?.repoDir) return entry.repoDir;
  const info = await worktreeHost.repoOf(cwd);
  return info ? worktreeHost.repoDirOf(info) : path.resolve(cwd);
}
/** そのフォルダーで人が選んだ設定（フォルダーの範囲。core/settings-scope.mjs の folderChoice）。無ければ null */
async function repoDefaultFor(cwd) {
  return folderChoice(await store.getPrefs(), await repoDefaultKey(cwd));
}

/** 対応を終えたエージェントの会話は続けられない。ターン・設定の変更・切り替えの前に断る */
function refuseRetired(backend) {
  if (backend?.retired) throw new Error(backend.retired);
  return backend;
}

/**
 * 明示した値は検証し、保存済みの値と新規会話の既定は非対応なら未指定に戻す。
 * 段はモデルごとに違う（Claude の Haiku は段を持たない）。以前は全モデル共通の段だったので、
 * 保存済みの値で送信を止めると、それまで動いていた会話が送れなくなる。
 */
async function resolveEffort(sessionId, asked, backend, model, cwd, endpoint = null) {
  const current = sessionId ? await store.get(sessionId) : {};
  const prefs = await store.getPrefs();
  // 互換の接続先では公式の既定（prefs）を持ち込まない（段の意味が接続先ごとに違う）
  const value = asked ?? current.effort ?? (endpoint ? '' : prefs.backends?.[backend.id]?.effort) ?? '';
  if (asked !== undefined) return validateEffort(backend, value, model, cwd, endpoint);
  if (Object.hasOwn(await effortOptions(backend, model, cwd, endpoint), value)) return value;
  // 一覧そのものが無い backend では、覚えている段を「一覧に無い」と黙って落とさない（別の強さで動くため）。
  // 一覧を取ってから候補を引き直し、取れた一覧でも未対応なら未指定に戻す（取れなければ requireModelCatalog が理由を分けた失敗を投げる）
  if (!endpoint && value !== '') {
    await backend.requireModelCatalog?.(cwd, model);
    if (Object.hasOwn(await effortOptions(backend, model, cwd, endpoint), value)) return value;
  }
  return '';
}

/**
 * モデルの検証。互換の接続先を選んでいる会話（endpointId）は、接続先の一覧＋自由入力なので形だけを見る
 * （`/` や `:` を含む ID も通す。黙って既定に戻さない）。'' は接続先のメインのモデル
 * passive: 手元の一覧だけで判定する（取り直しの確かめをしない。一覧の CLI を起こさない・待たない。使用量の判定用）
 */
async function validModel(backend, model, cwd, endpointId = '', { passive = false } = {}) {
  if (endpointId) return model === '' || isModelId(model);
  if (passive) {
    if (Object.hasOwn(await backend.models(cwd, { passive: true }), model)) return true;
    return backend.validModel ? backend.validModel(model, cwd) : false;
  }
  if (Object.hasOwn(await backend.models(cwd), model)) return true;
  // 一覧の置き場が古い間に「一覧に無い」と誤って断らないよう、取り直して確かめる（{ refresh } を読まない backend はそのまま再判定）
  if (Object.hasOwn(await backend.models(cwd, { refresh: true }), model)) return true;
  // 一覧をまだ持てない backend が、形の良い id を CLI の判断へ委ねる余地（antigravity。一覧が無い間に保存済みの
  // 明示モデルを「一覧に無い」で断らない。・0308）。一覧が取れている backend はここまでの結果どおり断る
  return backend.validModel ? backend.validModel(model, cwd) : false;
}
async function canonicalModel(backend, name, cwd, endpointId = '') {
  if (endpointId || typeof name !== 'string' || !backend.matchModel) return name;
  // 正式な ID（claude-sonnet-5-5 など）は一覧の id ではないので、取り直しを伴う確かめ（validModel → models({ refresh })）
  // の前に、手元の一覧と matchModel だけで当てる（当たる読み替えで CLI を起こして待たない）
  if (Object.hasOwn(await backend.models(cwd).catch(() => ({})), name)) return name;
  const matched = await backend.matchModel(name, cwd).catch(() => null);
  if (matched !== null && matched !== undefined) return matched;
  // 両方外れた名前はそのまま返す（一覧に無くても CLI に渡す）
  return name;
}
/** エラーに添える、選べるモデル名（隠し以外を先頭 30 件） */
async function knownModelNames(backend, cwd, endpointId = '') {
  if (endpointId) return '-';
  const models = await backend.models(cwd).catch(() => ({}));
  const names = Object.keys(models).filter(id => id && !models[id]?.hidden).slice(0, 30);
  return names.join(', ') || '-';
}
/** モデル名の末尾の窓の指定（'opus[1m]' の [1m]、'[200k]'） */
const CONTEXT_SUFFIX = /\[\d+[mk]\]$/i;
/** 固定の委譲で受け付けた明示モデルの注意。一覧で断らない代わりに、一覧に無いこと・確かめられなかったことを依頼元へ返す */
// i18n-dynamic: agent:delegation.modelNotInList
// i18n-dynamic: agent:delegation.modelListUnverified
async function fixedModelWarning(backend, model, cwd, endpointId, lng) {
  if (!model) return null;
  let verified = false, known = false, names = null;
  // 'opus[1m]' のような窓の指定つきの名前（\[\d+[mk]\]）は、指定を除いた名前の行と同じものとして扱う
  const base = model.replace(CONTEXT_SUFFIX, '');
  const listed = (ids) => ids.includes(model) || ids.includes(base);
  if (endpointId) {
    const row = await endpointRow(endpointId).catch(() => null);
    const ids = Array.isArray(row?.models) ? row.models.filter(id => typeof id === 'string' && id) : [];
    if (ids.length) { verified = true; known = listed(ids); names = ids.slice(0, 30); }
  } else {
    const models = await backend.models(cwd).catch(() => null);
    const ids = models && typeof models === 'object' ? Object.keys(models).filter(Boolean) : [];
    if (ids.length) {
      verified = true; known = listed(ids);
      names = ids.filter(id => !models[id]?.hidden).slice(0, 30);
    }
  }
  if (verified && known) return null;
  const key = verified ? 'delegation.modelNotInList' : 'delegation.modelListUnverified';
  const code = verified ? 'model_not_in_list' : 'model_list_unverified';
  return { code, model, backend: backend.id, models: verified ? names : null,
    message: agentT(lng, key, { model, backend: backend.id, models: (names ?? []).join(', ') || '-' }) };
}
async function resolveModel(sessionId, given, backend, cwd, endpointId = '') {
  const asked = typeof given === "string" ? given : null;
  const saved = sessionId ? (await store.get(sessionId)).model : null;
  const prefs = await store.getPrefs();
  // 公式の既定のモデル（prefs）は互換の接続先へは持ち込まない
  const fallback = endpointId ? '' : (prefs.backends ? prefs.backends[backend.id] : prefs)?.model;
  const model = asked ?? saved ?? fallback ?? "";
  return await validModel(backend, model, cwd, endpointId) ? model : "";
}

/**
 * 送信の経路のモデル決め。渡された値 → 会話の保存値 → そのエージェントの設定の既定（resolveModel と同じ順）。
 * 一覧では裁かない。形だけ確かめてそのまま CLI/API へ渡す（使えなければ CLI/API が断り、その理由が会話に出る。
 * 予約の送信と同じ）。エージェントを替えるとき（switchBackend）は保存値を消すので、別エージェントの名前は残らない
 */
async function sendModel(sessionId, given, backend, endpointId = '') {
  const asked = typeof given === "string" ? given : null;
  const saved = sessionId ? (await store.get(sessionId)).model : null;
  const prefs = await store.getPrefs();
  // 公式の既定のモデル（prefs）は互換の接続先へは持ち込まない
  const fallback = endpointId ? '' : (prefs.backends ? prefs.backends[backend.id] : prefs)?.model;
  const model = asked ?? saved ?? fallback ?? '';
  return model === '' || isModelId(model) ? model : '';
}

/** 接続先を選べるエージェントか（Claude Code・Codex） */
const endpointCapable = backend => !managedBackendIds && Boolean(backend?.capabilities?.compatEndpoints);
/** 一覧の行（キー無し）。effortOptions に渡す。'' なら null */
const endpointRow = async id => id ? await compatEndpoints.get(id) : null;

/** セッションに覚えさせた承認モードを読む。不明なものは既定に落とす。 */
function firstMode(modes) {
  return "default" in modes ? "default" : Object.keys(modes)[0] ?? "default";
}

async function resolveMode(sessionId, given, backend) {
  const modes = backend.modes();
  const asked = typeof given === "string" ? given : null;
  const saved = sessionId ? (await store.get(sessionId)).mode : null;
  // 新しいセッションは「前に選んだもの」から始める。毎回選び直させない
  const prefs = await store.getPrefs();
  const fallback = (prefs.backends ? prefs.backends[backend.id] : prefs)?.mode;
  const mode = asked ?? saved ?? fallback;
  // 何も選んでいなければ始まりのモード（クラウドの Pleiad Agent は bypass）。外したモードは近いものへ、知らないものは弱い既定へ
  if (mode == null) return startingMode(modes);
  return knownMode(modes, mode) ?? firstMode(modes);
}

/**
 * ターンを回す作業ディレクトリを決める。
 *
 * **暗黙の既定を持たない。** `process.cwd()` へ落とすと、AI が書いたファイルの行き先が
 * 「サーバをどこから起動したか」で変わる。指定を忘れたことに気づけないまま
 * 見当違いの場所に書かれるので、始める前に断る。
 *
 *   再開 … host が明示して送ってきたらそれ（人が変えた）。無ければセッション自身の cwd
 *          （人が host で変えたことがあれば sidecar、そうでなければエージェント優先）
 *   新規 … クライアントの指定が必須
 *
 * 戻りは { cwd, changedFrom }。changedFrom はそれまでの cwd と違うときだけ（履歴とイベントに使う）
 */
async function resolveCwd(resume, given, backend) {
  // 審査モードの会話の作業フォルダーは、置き場の中の空のフォルダー 1 つに固定する
  if (isReviewMode()) return { cwd: reviewWorkDir(), changedFrom: null };
  const asked = typeof given === "string" && given.trim() ? given : null;

  let cwd = asked;
  let changedFrom = null;
  if (resume) {
    const [info, extra] = await Promise.all([backend.getSession(resume).catch(() => null), store.get(resume)]);
    const human = (extra.history ?? []).some((h) => h?.field === "cwd");
    const own = (human ? extra.cwd ?? info?.cwd : info?.cwd ?? extra.cwd) ?? null;
    cwd = asked ?? own;
    if (!cwd) cwd = os.homedir();
    if (own && path.resolve(cwd) !== path.resolve(own)) changedFrom = own;
  } else if (!cwd) {
    cwd = os.homedir();
  }

  const stat = await fs.stat(cwd).catch(() => null);
  if (!stat) throw new Error(t('cwd.missing', { cwd }));
  if (!stat.isDirectory()) throw new Error(t('cwd.notDirectory', { cwd }));
  return { cwd, changedFrom };
}

// ---- 接続をまたいで生きるランタイム ----------------------------------------
//
// host（ブラウザ）が一瞬居なくなっただけでターンを殺さない。
// かといって、居ないあいだ「承認できないから deny」を返し続けるのは最悪で、
// エージェントは走り続けたまま書き込みだけが全部失敗し、
// 読み取り系（自動許可）だけが通るので「動いているのに成果ゼロ」になる。
// 居ないあいだは待たせ、戻ってきたら聞き直す。既定では打ち切らない（待ち続ける。issue #11）。
// リモートの端末はスリープで簡単に切れるので、切れただけで作業を止めない。
// PLEIAD_GRACE_MS に正の数を指定したときだけ、その時間戻らなければターンごと止める。
const HOST_GRACE_MS = parseGraceMs(process.env.PLEIAD_GRACE_MS);

/** 未指定・空・0 以下・数でないものは「打ち切らない」(0)。 */
function parseGraceMs(raw) {
  const n = Number(raw);
  return raw != null && String(raw).trim() !== "" && Number.isFinite(n) && n > 0 ? n : 0;
}
const EVENT_BUFFER_MAX = 500;
// 同時に回せるターン数に上限は置かない（2026-09-23 に廃止。委譲した子で埋まり、利用者の送信が待たされていた）

const runtime = {
  sockets: new Set(),    // つながっている host。タブが複数あってもよい
  turns: new Map(),      // 走っているターン: key -> Turn（key は sessionId か仮キー）
  waiting: new Map(),    // 承認待ち: id -> { settle, payload, askedAt }
  buffer: [],            // host が居ないあいだのイベント
  awaySince: 0,          // host が居なくなった時刻（0 = 居る）
  graceTimer: null,
  runningPoll: null,     // 実行中一覧を配る間隔タイマー
  // ターンの外で裏に残っている作業: sessionId -> { sessionId, backend, tasks, since }（setBackground）。
  // Codex のバックグラウンド端末はターンが終わっても残るので、ターン行（turn.info.background）とは別に持つ
  background: new Map(),
};


// Turn = 走っている1本。
// 新規セッションは走り出すまで id が無いので、仮キーで登録して後から差し替える。
// { key, ac, backend, control:{handle}, info:{sessionId,backend,startedAt,cwd,mode,model},
//   taskHints: Map<tool_use id, { label, prompt, model }>, pastSubagents: Set<agentId>, subagentOrigins: Map<agentId, tool_use id> }

/** host が居ない時間が猶予を超えたか。タイマーに頼らず、その場で判定する。猶予が無効（既定）なら常に false。 */
function graceExpired() {
  return HOST_GRACE_MS > 0 && runtime.awaySince !== 0 && Date.now() - runtime.awaySince > HOST_GRACE_MS;
}

function restartGrace() {
  if (runtime.awaySince === 0) return;
  runtime.awaySince = Date.now();
  clearTimeout(runtime.graceTimer);
  runtime.graceTimer = HOST_GRACE_MS > 0 ? setTimeout(giveUp, HOST_GRACE_MS + 500) : null;
}

/** 猶予切れの後始末。何度呼ばれても安全。走っているターンは全部止める。猶予が無効なら何もしない。 */
function giveUp() {
  if (HOST_GRACE_MS <= 0 || runtime.awaySince === 0) return;
  const seconds = Math.round((Date.now() - runtime.awaySince) / 1000);
  runtime.awaySince = 0;
  clearTimeout(runtime.graceTimer);
  runtime.graceTimer = null;
  // 承認待ちを却下する前に、止めるターンが抱えているもの（承認待ち・裏の作業）を控える（中断で終わったら会話の「止めたもの」に残す）
  for (const t of runtime.turns.values()) t.stops ??= captureStops(t);
  // エージェントへの理由は承認ごとに会話の言語で（askPermission が messageKey を訳す）。ログは日本語のまま
  for (const [, w] of [...runtime.waiting]) if (blocksTurn(w)) w.settle({ allow: false, messageKey: 'hostAway', messageParams: { seconds } });
  // 承認を返せないまま走らせ続けない。黙って deny し続けるより、止めて気づかせる。
  // 中断の理由は hostAway（会話に中断として残り、戻った人が「再開」で続けられる）
  for (const t of [...runtime.turns.values()]) { t.abortReason ??= "hostAway"; t.ac.abort(); }
  void agentTasks?.cancelOwner().then(list => recordTaskStops(list, 'hostAway')).catch(() => {});
  console.log(`  host が ${seconds} 秒戻らなかったので中断した`);
}

// 接続ごとに、いま開いている会話（loadSession の watch）。宣言した接続には、流れの出来事（streamEvents）を
// その会話の分だけ送る。画面は開いていない会話の流れを捨てていたが、全部の会話の文字の流れが全端末へ届き、
// 中継を通るスマホでは通信と処理の重さになっていた。
// 完了（turnEnd）は一覧・通知に使うので全部送る。宣言していない接続（古い画面・テスト）には今までどおり全部送る
// 見る会話は接続ごとに 2 枠: main（メインの画面の会話）と modal（作業のダイアログで開いている子の会話）。
// どちらかの枠に当たる分を送る。絞るのは main を宣言した接続だけ（wanted の先頭）。main を宣言していない接続は
// 今までどおり全部届くので、modal の枠だけを宣言しても絞りは変わらない（後から main を宣言した時点で modal の枠も効き始める）
// main を空で宣言した接続（会話を開いていない画面・開いている会話が別のホストの口。watchDeclared）は「どの会話も見ていない」として絞る。
// 空の宣言は前は「宣言なし」と同じ扱いで全部の流れが届き、一覧だけの画面にも 1 回の返事で約 1,000 件・135 KB が流れていた。
// 宣言を送らない古い画面には、今までどおり全部届く。sessionId を null で送ると宣言を取り下げ、全部届く形に戻る（見張りを外す）
// 3 つ目の枠 thread: スレッドの画面が開いているスレッド（{ channelId, threadId }。会話の id ではない）。
// そのスレッドに書いている途中の bot の会話の書きかけ（THREAD_STREAM_EVENTS）だけを、この枠の接続へ足して送る（保存は今のまま）。
// 枠を宣言していない接続への配信は変わらない（中継のスマホも、スレッドを開いた接続だけが増える）。
const watching = new WeakMap();        // ws -> sessionId（main の枠）
const watchingModal = new WeakMap();   // ws -> sessionId（modal の枠）
const watchingThread = new WeakMap();  // ws -> { channelId, threadId }（thread の枠）
const watchDeclared = new WeakSet();   // main の枠を一度でも宣言した接続（空の宣言も含む）
const WATCH_EXEMPT = new Set(["turnEnd"]);
// thread の枠へは、書きかけの流れ（THREAD_STREAM_EVENTS）のほかに、そのスレッドの bot の会話の圧縮・組み立て直しの出来事も届ける（入力欄の文脈メーター。読むだけ。使用量はターンの終わりの会話の一覧の更新で読む）。ほかの会話の分は増えない
const THREAD_SLOT_EVENTS = new Set([...THREAD_STREAM_EVENTS, "compaction", "contextRebuild"]);
/**
 * slot: 'modal' なら modal の枠、それ以外は main の枠。sessionId が空ならその枠を外す。
 * main の枠は、文字（空の '' も含む）なら宣言、null・省略なら宣言そのものを取り下げる（宣言しない接続と同じく全部届く。前の版の「見張りを外す」と同じ）
 */
function setWatch(ws, slot, sessionId) {
  const map = slot === "modal" ? watchingModal : watching;
  if (map === watching) {
    if (typeof sessionId === "string") watchDeclared.add(ws); else watchDeclared.delete(ws);
  }
  if (typeof sessionId === "string" && sessionId) map.set(ws, sessionId); else map.delete(ws);
}
/** thread の枠: channelId と threadId の両方が文字のときだけ登録し、足りなければ外す。登録できたら true */
function setWatchThread(ws, channelId, threadId) {
  if (typeof channelId === "string" && channelId && typeof threadId === "string" && threadId) { watchingThread.set(ws, { channelId, threadId }); return true; }
  watchingThread.delete(ws);
  return false;
}
function wanted(ws, event) {
  if (!watchDeclared.has(ws) || !event?.sessionId || !streamEvents.has(event.type) || WATCH_EXEMPT.has(event.type)) return true;
  if (watching.get(ws) === event.sessionId || watchingModal.get(ws) === event.sessionId) return true;
  const slot = watchingThread.get(ws);
  if (!slot || !THREAD_SLOT_EVENTS.has(event.type)) return false;
  const th = botHost?.threadOfSession?.(event.sessionId);
  return th?.threadId === slot.threadId && th.channelId === slot.channelId;
}
/** thread の枠を宣言した接続へ返す、書きかけの流し直し（そのスレッドで書いている途中の会話の分。伏せたあとの写しから） */
function threadStreamFor(channelId, threadId) {
  const sessions = botHost?.sessionsOfThread?.(channelId, threadId) ?? [];
  return sessions.map((sessionId) => ({ sessionId, events: threadStreamSnapshot(runtime.turns.get(sessionId)?.stream?.events) })).filter((s) => s.events.length);
}

// 共有ホストのメンバーの画面へ流すチャンネルの出来事（people に居るチャンネルだけ。core/remote/member-channel-events.mjs）。
// 引くのは命令の絞りと同じ持ち物（opsBelongings.channel。下で定義するので、呼ぶ時に読む）
const memberChannelFeed = createMemberChannelFeed({ lookup: id => opsBelongings.channel(id),
  log: line => console.warn(`  ${line}`) });
/**
 * つながっている host 全部に送る（開いている会話を宣言した接続には、その会話の流れだけ）。1つでも届けば true。
 * replay: 溜めた出来事の送り直し（attach）。メンバーの画面へは、その時に送ったチャンネルの出来事を重ねて送らない
 */
function sendTo(frame, waiting, { replay = false } = {}) {
  // 秘密情報の値（エージェントがシェルで表示したものなど）は、画面・リモートへ出す前に伏せる
  const text = secretMasker.json(JSON.stringify(frame));
  const event = frame.kind === P.EVENT ? frame.event : null;
  let sent = false;
  const channelId = event?.channelId ?? event?.channel?.id;
  const channels = channelId && botHost?.opsDeps().channels;
  const direct = channelId && channels?.directPeople(channelId);
  let channelOwner;
  const scoped = [];
  const members = [];
  // デスクトップの画面は、今いるワークスペースの会話だけを一覧に足す。ほかの所の会話を作った知らせは、行（session）を外して
  // 一覧の取り直しの合図だけにする（取り直しの一覧は所で狭めてある）。ブラウザー版の窓は下の browserCanUseSession が見る
  let desktopText;
  const textForDesktop = () => {
    if (desktopText !== undefined) return desktopText;
    const forDesktop = event?.type === 'sessionsChanged' && event.session
      ? eventForDesktop(event, { workspaceOf: (id) => sessionView.workspaceOf(id), desktopWorkspace: desktopWorkspaceNow() }) : event;
    desktopText = forDesktop !== event ? secretMasker.json(JSON.stringify({ ...frame, event: forDesktop })) : text;
    return desktopText;
  };
  for (const ws of runtime.sockets) {
    if (ws.readyState !== ws.OPEN) continue;
    if (direct) {
      const scope = browserConnections.get(ws);
      if (isNonOwnerScope(scope)) {
        if (!replay && memberChannelFeed.handles(event)) members.push(ws);
        continue;
      }
      if (!direct.some(p => p.uid === hostOwnerUid())) continue;
    }
    if (browserConnections.has(ws)) {
      if (event?.sessionId) {
        if (wanted(ws, event)) scoped.push(ws);
      } else if (!waiting && (isBrowserRemote(ws) ||
          (event?.type === 'notificationsChanged' && isNonOwnerScope(browserConnections.get(ws))))) {
        sent = true;
        // 通知の件数はホスト全体の数。共有ホストのメンバーの画面へは、その人宛ての数にして送る（持ち主の PC の通知を数で漏らさない。第 2 段 B1-5）。
        // メンバーの会話の範囲の窓へ届くホスト全体の知らせは、この件数だけ
        const forScope = eventForScope(event, browserConnections.get(ws), { countsFor: (uid) => inbox.counts(uid) });
        ws.send(forScope === event ? text : secretMasker.json(JSON.stringify({ ...frame, event: forScope })));
      } else if (!waiting && !replay && isNonOwnerScope(browserConnections.get(ws)) && memberChannelFeed.handles(event)) {
        // メンバーの画面へは、その人が people に居るチャンネルの出来事だけ（下で 1 件ずつ確かめる。第 2 段 B1-5）
        members.push(ws);
      }
      continue;
    }
    // 見ていない会話の分は送らないが、届け先が居たことにする（誰も居ないときだけ溜める）
    sent = true;
    if (event && !wanted(ws, event)) continue;
    const feed = workspaceFeeds.get(ws);
    if (!feed || waiting) ws.send(textForDesktop());
    else if (event?.workspaceSwitch) {
      if (!replay) ws.send(text);
    } else if (!replay || bufferedSelection.get(frame) === latestWorkspaceSwitch) {
      const payload = textForDesktop();
      if (channelId) channelOwner ??= channelOwnerForEvent(channels, channelId);
      feed(event, () => ws.send(payload), channelOwner);
    }
  }
  if (scoped.length) {
    const card = waiting && { ...waiting.payload, remote: waiting.remote };
    const scopedText = waiting
      ? secretMasker.json(JSON.stringify({ kind: P.EVENT, event: permissionNotice(event.id, card, true) }))
      : text;
    void Promise.all(scoped.map(async ws => {
      const scope = browserConnections.get(ws);
      const visible = waiting
        ? await browserCanSeeCard(scope, card)
        : await browserCanUseSession(scope, event.sessionId);
      if (visible && ws.readyState === ws.OPEN && browserConnections.get(ws) === scope && wanted(ws, event) &&
          (!waiting || (runtime.waiting.get(event.id) === waiting && waiting.remote === card.remote &&
            waiting.payload.remoteOrigin === card.remoteOrigin && waiting.payload.targetSessionId === card.targetSessionId &&
            waiting.payload.browserHandoff === card.browserHandoff))) {
        ws.send(scopedText);
        if (waiting) waiting.notified = true;
      }
    })).catch(error => console.error('Could not route browser conversation event:', error.message));
  }
  // メンバーへの分は届け先に数えない（オーナーの画面が居ない間は今までどおり溜め、送り直しではメンバーへ重ねない）
  if (members.length) {
    void memberChannelFeed.deliver(event, members.map(ws => {
      const scope = browserConnections.get(ws);
      return {
        key: ws, scope,
        current: () => ws.readyState === ws.OPEN && browserConnections.get(ws) === scope,
        send: out => ws.send(out === event ? text : secretMasker.json(JSON.stringify({ ...frame, event: out }))),
      };
    }));
  }
  return sent || (!waiting && scoped.length > 0);
}
// 入力欄の `!`（シェルの行）。走っている子のプロセスはサーバーの終わりに止める。保持役があれば保持役の子に載せ、引き継ぎで渡す（無停止の更新 段階 3）
const shellHolder = createShellHolder({ dataDir: store.dataDir, root: BOOT_ENV.PLEIAD_RUNTIME_ROOT, key: BOOT_ENV.PLEIAD_RUNTIME_KEY ?? '', appVersion: APP_VERSION });
const shellRuns = createShellRuns({ store, emit: event => emitGlobal(event), holder: shellHolder,
  // 秘密情報と変数。エージェントのシェルと同じく、その行の場所に渡すものを足す
  // 同意した PC の組織ワークスペースの会話は、そのワークスペースに登録した項目だけ（core/remote/shared-host-policy.mjs）
  envFor: async run => (await secrets.envFor(run.cwd, { only: await sharedSecretsOnly(run.sessionId) })).vars });
// git の動き。状態・変更の一覧と差分・履歴・残った隠し ref の片付け。git が無い・git 管理外は null
const gitActivity = createGitActivity();
// 会話が作った PR を会話に覚える（親の会話の git パネルが、委譲した子の PR も 1 つの一覧に出すため）。
// 作った瞬間（gh pr create の結果が届いたとき）とターンの終わりに呼ぶ。同じ PR は 1 件のまま、変わらなければ書かない。書き込みは順に
let prWrites = Promise.resolve();
function recordPrs(sessionId, events) {
  const found = (events ?? []).filter(e => e?.kind === 'pr');
  if (!sessionId || !found.length) return prWrites;
  prWrites = prWrites.then(async () => {
    const next = mergePrs((await store.get(sessionId)).prs, found);
    if (next) await store.setSessionData(sessionId, 'prs', next);
  }).catch(() => {});
  return prWrites;
}
// 会話の PR の状態を gh で読む（60 秒覚える。読み取りだけ）
const prReader = createPrReader();
// worktree。台帳・作成・片付けと、ぶつかり・委譲の判定。使っているもの（走っているターン・シェル・委譲の子）を見てから消す
const worktreeHost = createWorktreeHost({
  dataDir: store.dataDir, store,
  turns: () => runtime.turns, shellCwds: () => [...shellRuns.cwds(), ...shellBridge.cwds()],
  activeTasks: () => agentTasks?.worktreeUsers() ?? [], getTask: id => agentTasks?.get(id), background: () => runtime.background,
  emit: event => emitGlobal(event), reason: (key, params) => savedReason(key, params),
  // worktree を消す直前に、その中を cwd に持つプロセスを畳む（Issue #142。外部 MCP の接続と台帳・保持役の子・Pleiad が起こした子と子孫）
  unhold: async entry => {
    await contextBridge.closeUnder(entry.path);
    await mcpLedger.sweepCwd(entry.path);
    await killUnder(entry.path).catch(() => {});
    await killHeldUnder(entry.path, { dataDir: store.dataDir, inside: insideDir }).catch(() => {});
  },
  log: line => worktreeLog(line),
  // PLEIAD_WORKTREES=off で worktree を作らない。テストのサーバーが開発中のリポジトリ（<リポジトリ>.pleiad）に残さないため（tests/lib/server.mjs）
  worktreeOptions: {
    ...(process.env.PLEIAD_WORKTREE_GRACE_MS !== undefined ? { graceMs: Number(process.env.PLEIAD_WORKTREE_GRACE_MS) || 0 } : {}),
    ...(process.env.PLEIAD_WORKTREES === 'off' ? { disabled: true } : {}),
  },
});
/**
 * 片付けをまとめて 1 回（ターンの終わり・委譲の完了・パネルを開いたとき・起動の後）。いつ・どの範囲で走らせるかは core/worktree-sweeper.mjs
 *   - ターンの終わり: そのターンが触った作業場所だけ（touched）。全部は見ない
 *   - パネルを開いたとき: repoDir を渡すと、そのリポジトリの分だけを throttleMs の間に 1 回まで
 *   - 起動の後・委譲の完了（引数なし）: 全部。ただし PLEIAD_WORKTREE_FULL_SWEEP_MS（既定 3 分）に 1 回まで（間に届いた分はまとめて 1 回）
 * 始めた・終えた・飛ばした（間隔の中 interval・別の片付けの最中 busy）は、PLEIAD_WORKTREE_LOG のときログの行に出す（試験が時計で推し量らずに待つため）
 */
function worktreeLog(line) { if (process.env.PLEIAD_WORKTREE_LOG) console.log(`  worktree: ${line}`); }
const worktreeSweeper = createWorktreeSweeper({
  sweep: args => worktreeHost.sweep(args),
  log: worktreeLog,
  onError: e => console.error('  worktree の片付けに失敗:', String(e?.message ?? e)),
  fullMinMs: process.env.PLEIAD_WORKTREE_FULL_SWEEP_MS !== undefined ? Number(process.env.PLEIAD_WORKTREE_FULL_SWEEP_MS) || 0 : FULL_SWEEP_MIN_MS,
});
const worktreeSweepSoon = args => worktreeSweeper.sweepSoon(args);
/** パネルを開いたときの片付けの間隔（リポジトリごと）。PLEIAD_WORKTREE_PANEL_SWEEP_MS で変える（試験は 0 で毎回） */
const WORKTREE_PANEL_SWEEP_MS = process.env.PLEIAD_WORKTREE_PANEL_SWEEP_MS !== undefined ? Number(process.env.PLEIAD_WORKTREE_PANEL_SWEEP_MS) || 0 : 5 * 60_000;
/** 人が決めた次のターンの予約から外れた worktree を、使っていなければ片付ける */
async function settleWorktreeAt(cwd) {
  const entry = cwd ? await worktreeHost.worktrees.byPath(cwd).catch(() => null) : null;
  if (entry && entry.state === 'ready') await worktreeHost.worktrees.settle(entry.id).catch(() => {});
}
const publicWorktree = entry => ({ id: entry.id, branch: entry.branch, path: entry.path, origin: entry.origin, baseBranch: entry.baseBranch ?? null });
// PLEIAD_AGENT_BROWSER_PRESTART=off で agent-browser のデーモンを先に起こさない。偽の中継を使うテストのサーバーが、
// PATH の上の本物の agent-browser を起こして残さないため（tests/lib/server.mjs）。戻し道も兼ねる
const BROWSER_PRESTART = process.env.PLEIAD_AGENT_BROWSER_PRESTART !== 'off';
onExit(() => botHost?.stop());
onExit(() => removeControlFile({ dataDir: store.dataDir }));
onExit(() => mainLink?.dispose());
// 端末の Ctrl-C・kill でも、更新と同じ道で終わる（保持役の子は止めない。DB を書き切ってロックを放す）
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { void shutdownServer(); });
const completionNotices = createCompletionNotices({
  // 会話が空いたかもしれない出来事（ターンの終わり・裏の作業・切り替え・分岐・端末のジョブ）。始められずに待っている bot の配りを起こす
  onChanged: sessionId => botHost?.onFree(sessionId),
  // 裏の作業は委譲の完了と同じく awaitedBackground で見る。開きっぱなしの端末（開発サーバーなど）で通知が出なくならないように
  busy: sessionId => sessionBusy(sessionId) || awaitedBackground(sessionId) || hasPendingChild(agentTasks?.list(sessionId) ?? []),
  send: event => sendTo({ kind: P.EVENT, event }),
  prepareChannelPost: async (sessionId, address) => {
    const channels = botHost?.opsDeps().channels;
    if (!channels) return null;
    const { channelId, threadId } = address;
    const channel = await channels.get({ channelId });
    if (!channel || channel.archivedAt) return null;
    const root = threadId ? await channels.getPost({ channelId, postId: threadId }) : null;
    if (threadId && (!root || root.deletedAt)) return null;
    const title = root ? await channels.resolvedThreadTitle(root) : channel.name;
    const completedAt = Date.now();
    const post = await channels.completePost({ ...address, sessionId, completedAt });
    return post ? { ...address, title, completedAt: post.completedAt } : null;
  },
  // チャンネルの通知を切った（channel.notify === false）会話の完了・失敗は知らせない（承認・質問の待ちと未読の印は別の道なので残る）。
  // ルーティンの実行の完了・失敗は、ルーティンの notify で知らせを止めることがある（core/routines/notice.mjs）
  quietOf: async (sessionId, { outcome, channelPost, bot }) => {
    const sb = (await store.get(sessionId).catch(() => null))?.bot;
    const channelId = channelPost?.channelId ?? sb?.channelId;
    if (channelId && channelMuted(await botHost?.opsDeps().channels.get({ channelId }).catch(() => null))) return true;
    if (bot !== 'routine') return false;
    if (sb?.kind !== 'routine') return false;
    return await botHost?.routineNoticeQuiet({ routineId: sb.routineId ?? null, channelId: channelPost?.channelId ?? sb.channelId,
      threadId: channelPost?.threadId ?? sb.threadId, kind: outcome === 'error' ? 'failed' : 'done' }) === true;
  },
  // 落ち着いた時点で、画面が居なくてもスマホへ 1 回（委譲の子の完了は endTurn が渡さない。依頼元の完了に含む）
  // quiet（チャンネルの通知を切った・ルーティンの notify で止めた）なら受信箱・スマホへ出さない。イベントのトリガ（onSessionDone）は止めない
  ready: ({ sessionId, outcome, completedAt, startedAt, uuid, channelPost, quiet }) => {
    if (!quiet) void inboxSources.completion({ sessionId, outcome, completedAt, uuid, channelPost });
    if (channelPost) {
      if (quiet) return;
      const { channelId, threadId, title } = channelPost;
      pushNotifier.finished({ sessionId: channelNoticeId({ channelId, threadId }), target: channelNoticeId(channelPost),
        outcome, completedAt, startedAt, title });
      return;
    }
    store.get(sessionId).then(async meta => {
      if (meta?.delegation) return;
      botHost?.onSessionDone(sessionId, outcome);
      // スレッド・DM・ルーティンの完了は投稿の行き先を付けた上の経路で送る。
      // 隠れた会話（夜の整理・心拍）は失敗も送らない（endTurn が finished を呼ばないのでここへは来ないが、念のため）
      if (HIDDEN_BOT_KINDS.has(meta?.bot?.kind)) return;
      if (quiet || (meta?.bot && outcome !== 'error')) return;
      pushNotifier.finished({ sessionId, outcome, completedAt, startedAt, title: await conversationTitleOf(sessionId) });
    }).catch(() => {});
  },
});

/**
 * 保存した既定を全画面に通知する。セッション閲覧では既定を書き換えない。
 * scope・folder は設定の範囲（core/settings-scope.mjs。省くとこの PC）。アカウント・フォルダーへ書いても、この PC で効く値は頂（prefs の直下）
 */
async function savePref(key, value, backendId, { quiet = false, scope = HOST_SCOPE, folder } = {}) {
  assertBackendAllowed(backendId);
  if (key === 'backend') assertBackendAllowed(value);
  const prefs = scope === HOST_SCOPE && !FIELD_KEYS.includes(key)
    ? await store.setPref(key, value, backendId)   // ops-allow-setpref: prefs.json への書き込みの出口（設定の一覧 core/ops/settings.mjs と、既定の記憶だけがここを通る）
    : await store.setScopedPref(key, value, backendId, { scope, folder });
  prefsSaved(prefs, { quiet });
  // 操作の権限（ブラウザーの操作・使ってよいプロフィール）は、中継とプロフィールの選択にも伝える
  if (OPERATION_ACCESS_PREFS.has(key)) applyOperationAccess(prefs);
  // この PC の通知（設定 › 通知）の材料も配り直す
  if (key === NOTIFY_PREF && !quiet) await notifyChanged();
  // Codex の実行ファイル: 書いたら保留を置き、走っている会話が無ければ切り替える（設定の一覧・画面の選択のどちらからでも同じ）
  if (key === 'codexCliPath') await planCodexCliSwitch(value);
  if (CHROME_WINDOW_PREFS.has(key)) applyChromeWindowPrefs(prefs);
  return prefs;
}

/** 会話の Chrome の窓の使い回しと開き方の設定。中継は毎回この値を読む（次に窓を開く・引き継ぐときから効く） */
function applyChromeWindowPrefs(prefs) {
  chromeWindowReuse = resolveChromeWindowReuse(prefs.chromeWindowReuse);
  chromeWindowBackground = resolveChromeWindowBackground(prefs.chromeWindowBackground);
}

/**
 * 操作の権限（web/operation-access.mjs）を中継とプロフィールの選択へ伝える。確認するなら移動の確認を付け、使用しないならエージェントの接続を全部切って新しい接続も断る。
 * 使ってよいプロフィールの外は選ばせず、外の窓（絞る前から開いていた窓）のタブはエージェントに見せず操作を断る（窓は閉じない）
 */
function applyOperationAccess(prefs) {
  const access = browserAccessOf(prefs);
  chromeRelay?.setConfirm(access !== 'always');
  chromeRelay?.setBlocked(access === 'off');
  chromeProfiles?.setAllowed(prefs);
  chromeRelay?.profilesChanged();
}
/** ブラウザーの操作が「使用しない」か（会話にブラウザーを渡さない・pleiad_browser を断る） */
async function browserOff() { return browserAccessOf(await store.getPrefs()) === 'off'; }

/**
 * 範囲（{ scope, folder }）の層から設定のキーを外す（settings.reset）。その範囲は広い範囲の値か既定を継ぐ。
 * 頂（この PC で効く値）が変わったものは、サーバーの持つ値（自動の圧縮・委譲・ブラウザーの確認・Chrome の窓・通知）も合わせる
 */
async function resetPrefs(keys, backendId, where, item, { actor } = {}) {
  assertBackendAllowed(backendId);
  // 管理された構成で、広い範囲から使えないエージェントが既定に戻るなら書かない（settings.set の backend と同じ断り）
  const check = (next) => { if (keys.includes('backend')) assertOpBackendAllowed(viewAt(next, where.scope, where.folder).backend); };
  // 自動圧縮は、この PC の入切の上書きを外してアカウント（無ければ既定）に従う。前の版が書いた数は頂にだけ残る（core/settings-scope.mjs の NUMBERS_AT_TOP）
  const before = keys.includes('delegationRouting') ? await store.getPrefs() : null;
  const layer = { scope: where.scope, folder: where.folder };
  const versionBefore = before ? routingVersion(before, layer) : null;
  const prefs = await store.resetScopedPref(keys, backendId, { ...where, check, item });
  if (before) {
    const changes = routingChanges(routingOwn(before, layer), routingOwn(prefs, layer));
    if (Object.keys(changes).length) routingHistory.record({ outcome: 'saved', layer, actor, changes, versionBefore, versionAfter: routingVersion(prefs, layer) });
  }
  if (keys.includes('autoCompaction')) {
    const effective = effectiveCompaction(prefs);
    if (!isDeepStrictEqual(effective, compactionSettings)) await useCompaction(effective);
  }
  if (keys.includes('delegationRouting')) await useRoutingSettings(effectiveRouting(prefs));
  if (keys.some(key => OPERATION_ACCESS_PREFS.has(key))) applyOperationAccess(prefs);
  if (keys.includes('chromeIdleCloseMinutes')) {
    chromeIdleMs = resolveChromeIdleMs(prefs.chromeIdleCloseMinutes);
    if (chromeIdleMs !== null) void sweepChromeIdleWindows();
  }
  if (keys.some(key => CHROME_WINDOW_PREFS.has(key))) applyChromeWindowPrefs(prefs);
  prefsSaved(prefs);
  if (keys.includes(NOTIFY_PREF)) await notifyChanged();
  return prefs;
}

/** 設定を書いた後: 画面の言語を合わせ、全画面へ配る（quiet は起動時の移行など、利用者の操作でない保存） */
function prefsSaved(prefs, { quiet = false } = {}) {
  locale = localeInfo(prefs, localeEnv());
  setLocale(locale.lang);
  // 開いているファイルのページへも言語を知らせる（起動の途中で、まだ作っていなければ飛ばす）
  void pageRequests?.env({ lang: locale.lang });
  // デスクトップ版の main（ダイアログ・通知・更新のエラー文）にも知らせる（desktop/main.cjs）
  mainPort.postMessage({ type: "locale", locale: locale.lang });
  // quiet は起動時の移行など、利用者の操作でない保存（画面へ流さない）
  if (!quiet) emitGlobal({ type: "prefs", sessionId: null, prefs, locale });
  return prefs;
}

// ---- Codex の実行ファイルの選択（設定 › エージェント設定）。「自動」は core/cli-installation.mjs の恒久策 D。
// 走っている Codex の会話がある間は切り替えを保留し、終わったところで共有の app-server を止めて、次の利用で新しい実行ファイルを起こす
const codexCli = { pending: null, switching: null };

/** 実行ファイルの選択（cliSelection）を持つバックエンド。どのエージェントかは core/backends/ 側だけが知る */
function cliSelectionBackend() {
  return listBackends().find((backend) => backend?.cliSelection) ?? null;
}

/** except: 数えない 1 本（切り替えを頼んだこのターン自身） */
function runningCodexConversations({ except = null } = {}) {
  const backendId = cliSelectionBackend()?.id;
  if (!backendId) return [];
  return [...runtime.turns.entries()].filter(([, turn]) => turn !== except && (turn.backend?.id === backendId || turn.info?.backend === backendId)).map(([id]) => id);
}

function publicCodexExecutable(row) {
  if (!row) return null;
  return {
    path: row.path,
    pathDisplay: row.path ? homeShort(row.path) : '',
    ...(row.version ? { version: String(row.version) } : {}),
    prerelease: row.prerelease === true,
    ...(row.source ? { source: row.source } : {}),
    ...(row.missing ? { missing: true } : {}),
    ...(row.unreadable ? { unreadable: true } : {}),
    ...(row.exists === false ? { missing: true } : {}),
  };
}

async function codexCliStatus() {
  const info = inspectCodexCli({ log: () => {} });   // 探索は 1 回。下の状態（動いている版との比べ）にも同じ結果を渡す
  const running = runningCodexConversations().length;
  return fillCodexExecutableState(info, {
    mode: info.mode,
    selected: info.selected ?? null,
    envCommand: info.envCommand ?? null,
    missingSelected: info.missingSelected === true,
    unreadableSelected: info.unreadableSelected === true,
    newerVersion: info.newerVersion ?? null,
    automatic: publicCodexExecutable(info.automatic),
    effective: publicCodexExecutable(info.effective),
    runningExecutable: null,
    executableUpdate: null,
    candidates: info.candidates.map(publicCodexExecutable),
    runningConversations: running,
    pending: codexCli.pending ? { path: codexCli.pending.path, automatic: codexCli.pending.automatic } : null,
    switching: Boolean(codexCli.switching),
    selectable: info.mode !== 'env',
  });
}

async function fillCodexExecutableState(info, status) {
  const state = await cliSelectionBackend()?.cliSelection?.executableState?.({ log: () => {}, info }).catch(() => null);
  if (!state) return status;
  return { ...status,
    runningExecutable: state.running.length === 1 ? publicCodexExecutable(state.running[0]) : state.running.map(publicCodexExecutable),
    executableUpdate: state.updateAvailable ? { available: true, unknown: state.unknown === true } : null };
}

/** ターンの前の確かめ。動いている app-server より新しい Codex が自動で選ばれていれば、保留を置く（暇ならすぐ切り替える） */
async function maybePlanCodexCliUpdate(backend) {
  if (!backend?.cliSelection?.updateCheck || codexCli.pending || codexCli.switching) return;
  const state = await backend.cliSelection.updateCheck({ log: () => {} }).catch(() => null);
  if (!state?.updateAvailable) return;
  codexCli.pending = { path: null, automatic: true, upgrade: true };
  if (!runningCodexConversations().length) await applyCodexCliSwitch();
  else await emitCodexCliStatus().catch(() => {});
}

/**
 * モデルを断られた後のやり直し用（runArgs.switchExecutable）。頼んだターン以外が走っていれば（承認待ちも走っているターンの内）、
 * 保留を置いて false（案内つきのエラーだけを出す）。暇なら保留の流れ（applyCodexCliSwitch）で切り替え、済んだときだけ true
 */
async function codexCliSwitchForRetry(turn) {
  if (!cliSelectionBackend()) return false;
  if (codexCli.switching) await codexCli.switching.catch(() => {});
  if (!codexCli.pending) codexCli.pending = { path: null, automatic: true, upgrade: true };
  if (runningCodexConversations({ except: turn }).length) {
    await emitCodexCliStatus().catch(() => {});
    return false;
  }
  await applyCodexCliSwitch();
  return !codexCli.pending;
}

async function emitCodexCliStatus() {
  emitGlobal({ type: 'codexCli', sessionId: null, status: await codexCliStatus().catch(() => null) });
}

/**
 * 自動の更新が裏の端末・走っている依頼で保留になったら、会話の終わりを待たずに少し後でもう一度試す
 * （会話が 1 本も無いまま依頼だけがはける場合がある。走っている会話があれば、その終わり（codexCliTurnFinished）が進める）。
 * まだ忙しければ applyCodexCliSwitch が次のタイマーを置く。間は env（PLEIAD_CODEX_CLI_RETRY_MS）で試験が短くできる
 */
let codexCliRetryTimer = null;
function scheduleCodexCliRetry() {
  if (codexCliRetryTimer) return;
  const ms = Number(process.env.PLEIAD_CODEX_CLI_RETRY_MS ?? 30_000);
  codexCliRetryTimer = setTimeout(() => {
    codexCliRetryTimer = null;
    if (codexCli.pending && !runningCodexConversations().length) void applyCodexCliSwitch();
  }, Number.isFinite(ms) && ms > 0 ? ms : 30_000);
  codexCliRetryTimer.unref?.();
}

/** app-server を止めて終わるのを待ち、保留を解く。新しい実行ファイルは次に要ったときの起動で効く */
function applyCodexCliSwitch() {
  if (codexCli.switching) return codexCli.switching;
  // 先に印を置く: 最初の状態の配信（弧を出す）が、非同期の中身へ入る前の false にならないように
  codexCli.switching = Promise.resolve();
  const work = (async () => {
    await emitCodexCliStatus().catch(() => {});
    let kept = false;
    try {
      // 自動の更新（upgrade）は、裏の端末・走っている依頼があるうちは待つ（止めると切れる）。次に会話が終わったときに呼び直される。
      // 利用者が選んだ切り替え（パスの変更・今すぐ切り替え）は、これまでどおり止める
      if (codexCli.pending?.upgrade && await cliSelectionBackend()?.cliSelection?.busy?.().catch(() => false)) kept = true;
      else await cliSelectionBackend()?.restartExecutable?.();
    } finally {
      if (!kept) codexCli.pending = null;
      codexCli.switching = null;
      if (kept) scheduleCodexCliRetry();
      await emitCodexCliStatus().catch(() => {});
    }
  })();
  codexCli.switching = work;
  return work;
}

/** 実行中の会話が終わったところで、保留していた切り替えを進める（endTurn がターンを外した後に呼ぶ） */
function codexCliTurnFinished() {
  if (runningCodexConversations().length) return;
  if (codexCli.pending) {
    void applyCodexCliSwitch();
    return;
  }
  void maybePlanCodexCliUpdate(cliSelectionBackend());
}

async function codexCliSelect({ path: input = null } = {}) {
  const current = await codexCliStatus();
  if (!current.selectable) throw new Error(t('codexCli.envOverride'));
  const chosen = typeof input === 'string' && input.trim() ? input.trim() : null;
  // 検査（probe）と保存は設定の一覧（core/ops/settings.mjs の codexCliPath）と同じ道を通る。書いた後の保留・切り替えは savePref が進める
  const r = await opsRegistry.invoke({ by: 'human', via: 'ui', local: true }, 'settings.set', { key: 'codexCliPath', value: chosen }, opsDeps(locale.lang));
  if (!r.ok) throw new Error(r.error);
  return codexCliStatus();
}

/** codexCliPath を書いた後の副作用（savePref から呼ぶ）: 保留を置き、走っている会話が無ければすぐ切り替える */
async function planCodexCliSwitch(desired) {
  if (!cliSelectionBackend()) return;
  const value = typeof desired === 'string' && desired.trim() ? desired.trim() : null;
  codexCli.pending = { path: value, automatic: !value };
  if (!runningCodexConversations().length) await applyCodexCliSwitch();
  else await emitCodexCliStatus().catch(() => {});
}

async function codexCliSwitchNow() {
  if (!codexCli.pending) return codexCliStatus();
  codexCli.pending = { ...codexCli.pending, upgrade: false };   // 利用者が選んだ切り替えは、裏の端末があっても進める
  const running = runningCodexConversations();
  for (const sessionId of running) await abortSessions({ sessionId, reason: 'user' });
  if (!running.length) await applyCodexCliSwitch();
  return codexCliStatus();
}

/** セッションに紐づかない全体イベント。 */
const liveReads = new Set();
let streamSequence = 0;
function emitGlobal(event) {
  // 秘密情報の値は、流れの切れ端にまたがっても伏せる（core/secret-mask.mjs の createStreamMasker）。
  // ここで伏せれば、読み上げ・走っているターンの写し・届け直しの置き場・画面のどれにも値が残らない
  for (const ev of secretStream.process(event)) emitOne(ev);
}
function emitOne(event) {
  voiceHost.onEvent(event);   // 通話が見ている会話の読み上げ（core/voice/host.mjs）
  residentPublisher.onEvent(event);
  // 通知の一覧: 人以外の投稿の @あなた・チャンネルの既読・アーカイブ
  if (event.type === 'channelsChanged' || event.type === 'channelPost' && event.op !== 'add') void calls?.refresh();
  if (event.type === 'channelPost' || event.type === 'channelRead' || event.type === 'channelsChanged') void inboxSources.observe(event);
  if (streamEvents.has(event.type)) event = { ...event, streamSeq: ++streamSequence };
  const live = runtime.turns.get(event.sessionId);
  if (live && streamEvents.has(event.type)) live.stream.events.push(event);
  const frame = P.eventFrame(event);
  if (!sendTo(frame)) {
    if (graceExpired()) giveUp();
    bufferedSelection.set(frame, latestWorkspaceSwitch);
    runtime.buffer.push(frame);
    if (runtime.buffer.length > EVENT_BUFFER_MAX) {
      runtime.buffer.splice(0, runtime.buffer.length - EVENT_BUFFER_MAX);
    }
  }
}

/** Chrome への接続の状態の便り。ホストの PC の画面だけに流し（中継越しの端末には送らない）、取りこぼしても次の状態で足りるので溜めない */
const chromeBrowserFrame = state => ({ kind: P.EVENT, event: { type: 'chromeBrowser', sessionId: null, ...state } });
chromeConnection?.onChange(state => {
  const text = JSON.stringify(chromeBrowserFrame(state));
  for (const ws of runtime.sockets) if (ws.readyState === ws.OPEN && hostScreens.has(ws)) ws.send(text);
});

/**
 * エージェントの Chrome の窓の状態（chromeControl）と、エージェントが押した位置（chromeTap）の便り。会話ごと（sessionId つき）で、全部の接続へ流す。
 * 取りこぼしても次の状態で足りるので溜めない（emitGlobal の再送の置き場に積まない）
 */
const chromeControlSend = event => {
  const text = JSON.stringify({ kind: P.EVENT, event });
  for (const ws of runtime.sockets) {
    if (ws.readyState !== ws.OPEN) continue;
    if (!browserConnections.has(ws)) ws.send(text);
    else if (isBrowserRemote(ws)) sendBrowserSessionFrame(ws, event.sessionId, text);
  }
};
chromeControl?.onChange(state => chromeControlSend({ type: 'chromeControl', ...state }));
// The protected desktop pill needs only window refs and the control state. No page content is sent.
async function sendChromePillState(state) {
  if (!hostedPort || !chromeControl) return;
  const current = chromeControl.state(state.sessionId);
  if (current.state !== state.state || current.since !== state.since) return;
  const refs = current.state === 'paused' && current.by === 'pc'
    ? chromeRelay.scope.windows(state.sessionId).map(window => window.ref).filter(Boolean) : [];
  const agent = refs.length ? (runtime.turns.get(state.sessionId)?.backend
    ?? await resolveBackendForSession(state.sessionId).catch(() => null))?.label ?? '' : '';
  if (chromeControl.state(state.sessionId).since !== state.since) return;
  try { hostedPort.postMessage({ type: 'chrome-pill-state', ...current, refs, agent }); } catch { /* main が離れたら次の snapshot で送り直す */ }
}
chromeControl?.onChange(state => { void sendChromePillState(state); });
chromeControl?.onTap(tap => chromeControlSend({ type: 'chromeTap', ...tap }));
/** 引き継いで戻したときの会話の行（present kind: 'chromeHandover'）。ターンの外でも出すので、記録して全部の接続へ流す */
async function recordChromeHandover(sessionId, seconds) {
  const record = await history.recordPresent(sessionId, { kind: 'chromeHandover', chromeHandover: { seconds } });
  emitGlobal({ type: 'present', sessionId, ...record });
}
/** エージェントがプロフィールを切り替えた行（present kind: 'chromeProfile'）。「Claude が『仕事』に切り替えました」 */
async function recordChromeProfile(sessionId, { browser, dir, name }) {
  const agent = runtime.turns.get(sessionId)?.backend.label ?? [...runtime.turns.values()].find(turn => turn.info.sessionId === sessionId)?.backend.label ?? '';
  const record = await history.recordPresent(sessionId, { kind: 'chromeProfile', chromeProfile: { browser, dir, name, agent } });
  emitGlobal({ type: 'present', sessionId, ...record });
}
async function recordChromeWindowClose(sessionId, payload) {
  const record = await history.recordPresent(sessionId, payload);
  emitGlobal({ type: 'present', sessionId, ...record });
}
/** 会話の Chrome のウィンドウのダウンロードが決着したときの会話の行（present kind: 'chromeDownload'）。進行中は出さない */
async function recordChromeDownload(sessionId, download) {
  const record = await history.recordPresent(sessionId, { kind: 'chromeDownload', chromeDownload: { name: download.name, state: download.state, size: download.total || download.received, path: download.path } });
  emitGlobal({ type: 'present', sessionId, ...record });
}
chromeRelay?.downloads.onSettled(({ sessionId, download }) => { recordChromeDownload(sessionId, download).catch(error => console.log(`  chrome-downloads: record failed: ${error?.message ?? error}`)); });

/**
 * 会話の Chrome の窓の知らせ（右パネルの Chrome の入口。窓のある会話だけに出し、操作中は弧を出す）。リモートの端末にも流す。
 * 取りこぼしても次の知らせで足りるので溜めない。変わったときだけ送る。接続したての端末には chromeWindowFrames で今の分を送る
 */
function chromeWindowState(sessionId) {
  const summary = chromeRelay.view.summary(sessionId);
  const tabs = chromeRelay.view.tabs(sessionId);
  const windowIds = [...new Set(tabs.map(tab => tab.windowId).filter(id => id != null))];
  const currentWindowId = tabs.find(tab => tab.targetId === chromeRelay.view.shown(sessionId))?.windowId ?? null;
  // 固定は存在するウィンドウだけ（ウィンドウが消えた直後は、映像の側が解くより先にここが読まれる）
  const pinned = chromeScreencast?.pinned(sessionId) ?? null;
  return { windows: summary.windows, operating: summary.operating, windowIds, currentWindowId, pinnedWindowId: windowIds.includes(pinned) ? pinned : null };
}
const chromeWindowFrame = (sessionId, snapshot) => ({ kind: P.EVENT, event: { type: 'chromeWindow', sessionId, ...snapshot } });
const chromeWindowSent = new Map();   // 会話の id -> 最後に送った窓の状態
function chromeWindowFrames() {
  return chromeRelay ? chromeRelay.view.sessions().map(id => JSON.stringify(chromeWindowFrame(id, chromeWindowState(id)))) : [];
}
function sendChromeWindow(ids) {
  for (const id of ids) {
    const summary = chromeWindowState(id);
    const last = chromeWindowSent.get(id);
    if (last ? JSON.stringify(last) === JSON.stringify(summary) : !summary.windows) continue;
    if (summary.windows) chromeWindowSent.set(id, summary); else chromeWindowSent.delete(id);
    const text = JSON.stringify(chromeWindowFrame(id, summary));
    for (const ws of runtime.sockets) {
      if (ws.readyState !== ws.OPEN) continue;
      if (!browserConnections.has(ws)) ws.send(text);
      else if (isBrowserRemote(ws)) sendBrowserSessionFrame(ws, id, text);
    }
  }
}
chromeRelay?.view.onChange((sessionId, kind, from) => sendChromeWindow(kind === 'rebind' ? [from, sessionId] : [sessionId]));
// 映像に映すウィンドウの固定が変わった（人が選んだ・解いた・固定したウィンドウが消えた・パネルを閉じた）。全部の画面とリモートの端末へ配る
chromeScreencast?.onPin(sessionId => sendChromeWindow([sessionId]));

/**
 * グループ（fork でつながった会話のまとまり）を一覧の行から数える。
 * まとまりは持ち物ではなく、**親子でつながり・状態が同じ・人が外していない**ことで決まる。
 * 脇の描画は web/family.mjs が同じ規則で組む。ここはサーバ側で「根を動かすと中も動く」を守るためだけに使う。
 */
const canGroup = (child, parent) =>
  Boolean(parent) && !child.ungrouped && !parent.ungrouped && (child.status ?? null) === (parent.status ?? null);

/** その行が根か（自分より上に、同じまとまりに居られる祖先が居ない） */
function isGroupRoot(rows, id) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const me = byId.get(id);
  if (!me || me.ungrouped) return false;
  const seen = new Set([id]);
  let p = me.parent?.sessionId;
  for (let i = 0; p && i < 64; i++) {
    if (seen.has(p)) break;
    seen.add(p);
    const up = byId.get(p);
    if (up && canGroup(me, up)) return false;
    p = up?.parent?.sessionId;
  }
  return true;
}

/** 根と同じまとまりに居る子孫（根は含まない） */
function groupKin(rows, rootId) {
  const root = rows.find((r) => r.id === rootId);
  if (!root || root.ungrouped) return [];
  const kids = new Map();
  for (const r of rows) {
    const p = r.parent?.sessionId;
    if (!p || p === r.id) continue;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(r);
  }
  // 子孫を全部辿り、根と同じまとまりに居られるものだけ数える。
  // 間に別の状態の枝があっても、その先の子孫は根に付く（web/family.mjs の「近い祖先へ」と同じ）
  const seen = new Set([root.id]);
  const queue = [root.id];
  const out = [];
  for (let i = 0; i < queue.length && out.length < 200; i++) {
    for (const c of kids.get(queue[i]) ?? []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      queue.push(c.id);
      if (canGroup(c, root)) out.push(c);
    }
  }
  return out;
}

/** 人間からの状態の変更。setStatus コマンドと新規セッションの引き継ぎが同じ経路を通る。 */
async function applyStatus(backend, sessionId, status, why, actor) {
  const reason = reasonOf(why);
  const who = changeBy(actor);
  // ネイティブに持てるなら**そこが正本**。持てなくても sidecar には必ず残る
  if (backend.capabilities?.tag && backend.setTag) await backend.setTag(sessionId, status);
  await store.recordChange(sessionId, { ...who, field: "status", to: status, ...reason, backend });
  if (backend.capabilities?.tag && backend.setTag) sessionView.nativeEdit(backend, sessionId, { tag: status });
  emitGlobal({ type: "status", sessionId, status, by: who.by, ...reason });
}

// ---- 保存される変更理由 ------------------------
// 変更履歴（会話の記録の history）とイベントの reason は、従来どおり日本語の文を持つ（過去の記録・古い画面と互換）。
// 新しい記録には reasonKey（ui:saved.reason.<key>）と reasonParams を足し、画面が今の言語で出す（web/saved-text.mjs）。
// 過去の記録は reason の文のまま出る。reasonParams の配列（names）は、ja は「・」、画面は言語の区切りでつなぐ。
// i18n-dynamic: ui:saved.reason.
const SAVED_SEPARATOR_JA = '・';
function savedReason(key, params) {
  const ja = Object.fromEntries(Object.entries(params ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(SAVED_SEPARATOR_JA) : v]));
  return { reason: t(`ui:saved.reason.${key}`, { ...ja, lng: 'ja' }), reasonKey: key, ...(params ? { reasonParams: params } : {}) };
}
/** 呼び出しの引数の理由。文字列（従来）か savedReason の形。無ければ reason: null */
function reasonOf(why) {
  if (why && typeof why === 'object') return why;
  return { reason: typeof why === 'string' ? why : null };
}
/**
 * 画面から来た理由。reasonKey が辞書（ui:saved.reason）にあればキーで保存し、無ければ reason の文字列をそのまま。
 * reasonParams は文字列・数（とその配列）だけを受ける
 */
function clientReason(args) {
  const key = args?.reasonKey;
  if (typeof key === 'string' && /^[\w.-]{1,80}$/.test(key) && i18n.exists(`ui:saved.reason.${key}`, { lng: 'ja' })) {
    const plain = (v) => typeof v === 'string' ? v.slice(0, 500) : Number.isFinite(v) ? v : null;
    const params = args.reasonParams && typeof args.reasonParams === 'object' && !Array.isArray(args.reasonParams)
      ? Object.fromEntries(Object.entries(args.reasonParams).slice(0, 10)
        .map(([k, v]) => [k, Array.isArray(v) ? v.slice(0, 10).map(plain).filter(x => x !== null) : plain(v)])
        .filter(([k, v]) => /^\w{1,40}$/.test(k) && v !== null))
      : undefined;
    return savedReason(key, params && Object.keys(params).length ? params : undefined);
  }
  return reasonOf(args?.reason);
}

/** hooks の漏れの行（contextRecord.hooks.leaks・unknownNative）の同一判定の鍵 */
const hookLeakKey = ({ name, event, source }) => `${name}\0${event}\0${source ?? ''}`;
/** 会話に保存済みの漏れの行のうち、このターンの開始以後のものの数（付け直しの再生が重ねないため。鍵ごと） */
function savedHookLeaks(hooksRecord, startedAtMs) {
  const count = list => {
    const map = new Map();
    for (const row of list ?? []) {
      if (!(Date.parse(row?.at) >= startedAtMs)) continue;
      const key = hookLeakKey(row);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  };
  return { leaks: count(hooksRecord?.leaks), unknownNative: count(hooksRecord?.unknownNative) };
}

/**
 * ターンに属するイベントを流す。ついでにそのターンの文脈を拾う。
 * 並行して複数のターンが走るので、文脈はグローバルではなくターンごとに持つ。
 */
/** 証が無い・切れていてメンバーのターンを止めたときの文（名前が分からなければ名前なしの文） */
function actorProofStopText(name) {
  return typeof name === 'string' && name ? t('turn.actorProofStopped', { name }) : t('turn.actorProofStoppedUnnamed');
}

function makeEmit(turn) {
  // replay: 付け直しの再生（印から ack まで。core/adopt.mjs）。メモリの状態とスナップショットだけを作り、記録への書き込み・
  // 途中送信の合図・画面への送信は走らせない（docs/specs/host.md）
  const emit = (event, { recorded = false, replay = false } = {}) => {
    // ツールの始まりに、サーバーが受けた時刻（epoch ms）を付ける。走っている行の経過は、画面がこれから数える
    // （画面が受けた瞬間から数えると、開き直し・再接続の再生のたびに 0 に戻る）。実行中のスナップショットにも同じ値が残る。
    // バックエンドが付けた時刻は上書きしない（docs/specs/host.md）
    if (event?.type === 'tool.start' && !Number.isFinite(event.at)) event = { ...event, at: Date.now() };
    if (event?.type === 'tool.result' && !Number.isFinite(event.at)) event = { ...event, at: Date.now() };
    // 実行中のツール。中断したとき「止めたもの」としてエージェントへ伝える（captureStops。結果は戻らない）
    if (event?.type === 'tool.start' && event.id) (turn.openTools ??= new Map()).set(event.id, { id: event.id, name: event.name, input: event.input });
    if (event?.type === 'tool.result' && event.id) turn.openTools?.delete(event.id);
    if (event?.type) {
      agentTasks?.observe(turn.info.sessionId, event); sessionCommands?.observe(turn.info.sessionId, event);
      // 委譲の子が仕事を始めた印。再生でも立てる（起きた仕事の記録の再生は、起きたことの証拠）
      const execution = taskExecutions.get(turn.info.sessionId);
      if (execution && !execution.touched && !event.apiError
        && (REROUTE_TOUCHED_EVENTS.has(event.type) || (event.type === 'activity' && REROUTE_TOUCHED_ACTIVITY.has(event.state)))) execution.touched = true;
    }
    // git でしたこと（PR の作成など）をターンの終わりの要約に使う
    const gitFound = turn.gitCalls?.track(event);
    if (gitFound?.length && !replay) recordPrs(turn.info.sessionId, gitFound);
    // Internal activity and command observations do not add conversation UI events.
    if (event?.type === 'task.activity' || event?.type === 'task.command') return;
    // 新しい会話の最初のリクエストの文脈（固定の部分）。委譲の子の分だけ覚え、画面へは流さない
    if (event?.type === 'contextBase') { if (!replay) rememberContextBase(turn, event.tokens); return; }
    if (event?.type === 'usage') turn.usage = { ...turn.usage, ...event };
    // bot の投稿と途中送信の状態も記録の再生から戻す。確定済みの配達印は冪等に直し、画面への二重通知は出さない
    botHost?.onTurnEvent(turn, event, { replay });
    if (event?.type === 'contextWindow' && Number.isFinite(event.usedTokens) && Number.isFinite(event.windowTokens)) {
      turn.contextWindow = { usedTokens: event.usedTokens, windowTokens: event.windowTokens };
    }
    if (event?.type === 'compaction') {
      const phase = event.phase;
      const current = turn.compaction;
      const wasComplete = current?.phase === 'complete';
      if (phase === 'start' && current?.phase === 'start') return;
      if (phase === 'summary' && !current) return;
      const entry = phase === 'start' || !current
        ? { id: crypto.randomUUID(), at: Date.now(), trigger: turn.compactTrigger ?? event.trigger ?? 'auto' }
        : current;
      if (phase !== 'summary') entry.phase = phase;
      if (phase === 'complete' && !wasComplete) {
        const kept = turn.contextRecord?.delivered?.entries;
        if (kept) for (const key of Object.keys(kept)) delete kept[key];
        // bot の会話なら核の記憶の写しを次のターンで取り直す（snapshotDue）。bot でない会話は ToDo の配った版を忘れ、次のターンで出し直す
        if (turn.info.sessionId) {
          botHost?.onCompacted(turn.info.sessionId);
          const ctx = turnContexts.get(turn);
          if (ctx) ctx.sessionNotes = null;
          store.setSessionData(turn.info.sessionId, 'sessionNotes', null).catch(() => {});
          // 委譲の子なら、圧縮の回数・時間を台帳に足し、自動圧縮が短い間隔で続いた（空回り）なら線を広げる。依頼元は起こさない
          if (!replay) noteChildCompaction(turn.info.sessionId, { startedAt: entry.at, auto: entry.trigger !== 'manual' })
            // i18n-ignore: サーバーのログ
            .catch(err => console.error('  委譲の子の圧縮の記録に失敗:', String(err?.message ?? err)));
        }
      }
      for (const key of ['nativeId', 'turnId', 'beforeTokens', 'afterTokens', 'summary', 'reason', 'beforeMessageId', 'afterMessageId'])
        if (event[key] !== undefined && event[key] !== null) entry[key] = event[key];
      // 位置の手掛かりが無い区切りは、そのターンの最後の発言の後ろに置く（Devin は発言の時刻を持たない。issue #105）
      if (!entry.afterMessageId && !entry.beforeMessageId && turn.lastUuid) entry.afterMessageId = turn.lastUuid;
      // 量の分からない自動圧縮が続けて起きる（Devin が要求ごとに内部で圧縮する）と、区切りが増え続けて
      // 履歴の末尾に積み上がる。30 分以内の連続は最後の 1 つに畳む（2026-10-24）
      const tokenless = e => e && !Number.isFinite(e.beforeTokens) && !Number.isFinite(e.afterTokens);
      if (phase === 'complete' && turn.info.sessionId) {
        const prev = lastAutoCompaction.get(turn.info.sessionId);
        if (entry.trigger !== 'manual' && tokenless(entry) && prev && prev.trigger !== 'manual' && tokenless(prev)
          && entry.at - prev.at < 30 * 60_000) {
          entry.id = prev.id;
          entry.at = Date.now();
        }
        lastAutoCompaction.set(turn.info.sessionId, { id: entry.id, at: entry.at, trigger: entry.trigger, beforeTokens: entry.beforeTokens, afterTokens: entry.afterTokens });
      }
      turn.compaction = entry;
      event = { type: 'compaction', ...entry };
      if (phase !== 'start' && turn.info.sessionId && !replay) {
        const sessionId = turn.info.sessionId;
        turn.compactionWrite = turn.compactionWrite.then(async () => {
          const previous = await store.getCompactions(sessionId);
          const index = previous.findIndex(x => x.id === entry.id);
          const next = [...previous];
          if (index >= 0) next[index] = { ...entry }; else next.push({ ...entry });
          await store.setSessionData(sessionId, 'compactions', next);
          if (entry.phase === 'complete' && entry.trigger !== 'manual') await store.setSessionData(sessionId, 'compacted', true);
        }).catch(err => console.error('  圧縮の記録に失敗:', String(err?.message ?? err)));
      }
    }
    // hooks の発火（Claude の hook_started / hook_response）。画面へは流さず、ターンに集めて終わりに会話へ残す（右パネルの「発火の記録」）
    if (event?.type === 'hookRun') {
      turn.hookRuns ??= [];
      const { phase, hookId, name, event: hookEvent, outcome, exitCode, pleiad, id, source, ms } = event;
      // Hooks を Pleiad がそろえる会話で、止めたはずのネイティブの定義が走った（Claude の hook_started は設定ファイル・プラグインの hooks の分だけ届く。
      // Codex は source が user・project）。止められなかったことを会話の記録に残す（推定で止まったことにしない）
      const hooksRecord = turn.contextRecord?.hooks;
      // Claude の通知には出どころが無い（hook_name は「イベント:matcher」）。止めたはずの定義と同じイベント・matcher のものだけ漏れとし、
      // ほかは出どころの分からないネイティブの発火（管理者の hooks は止めない契約なので、それを漏れと言わない）
      const { leak, unknownNative } = classifyNativeRun({ record: hooksRecord, backend: turn.backend.id, pleiad, name, event: hookEvent, leak: event.leak });
      // 付け直しの再生（印から ack まで）は、ターンの途中で保存されていた漏れの行と重なる。同じ行を 1 つずつ使い切ってから積む（restoreTurn の savedHookLeaks）
      const saved = (map, key) => replay && map?.get(key) > 0 && map.set(key, map.get(key) - 1);
      if (leak && phase === 'started' && !saved(turn.savedHookLeaks?.leaks, hookLeakKey({ name, event: hookEvent, source })) && hooksRecord.leaks.length < HOOK_LEAKS_MAX) hooksRecord.leaks.push({ name, event: hookEvent, ...(source ? { source } : {}), at: new Date().toISOString() });
      if (unknownNative && phase === 'started' && !saved(turn.savedHookLeaks?.unknownNative, hookLeakKey({ name, event: hookEvent })) && (hooksRecord.unknownNative ??= []).length < HOOK_LEAKS_MAX) hooksRecord.unknownNative.push({ name, event: hookEvent, at: new Date().toISOString() });
      // 多いときは新しいほうを残す（ターンの最後の Stop などが記録から落ちないように）
      turn.hookRuns.push({ phase, hookId, name, event: hookEvent, ...(outcome ? { outcome } : {}), ...(Number.isInteger(exitCode) ? { exitCode } : {}),
        ...(pleiad ? { pleiad: true, ...(id ? { id } : {}) } : {}), ...(source ? { source } : {}), ...(leak ? { leak: true } : {}), ...(unknownNative ? { unknownNative: true } : {}),
        ...(Number.isInteger(ms) ? { ms } : {}), at: Date.now() });
      trimHookRuns(turn.hookRuns);
      return;
    }
    // 途中送信の合図（userMessage.delivered / dropped）を待っている控えは 3 つ（札の steers。docs/specs/host.md の 3）。
    // 付け直しの再生（印から ack まで）でも、札が控えていたものだけは処理する（手を離した後に旧サーバーが読み捨てた合図は、再生の側に来る）。
    // 控えが無い合図（旧サーバーが処理済み）は再生では何もしない
    const signal = event?.type === "userMessage.delivered" || event?.type === "userMessage.dropped";
    // 走っているターンへ渡した完了通知（liveNotices）は人間の発言ではない。渡ったら通知の一行にし、捨てられたら送り直す
    if (signal && liveNotices.has(event.messageId)) {
      const notice = liveNotices.get(event.messageId);
      liveNotices.delete(event.messageId);
      touchCard(turn);
      if (event.type === "userMessage.delivered") { emit({ type: "taskNotice", text: notice.prompt }, { replay }); notice.delivered?.(); }
      else if (notice.redeliver) notice.redeliver();
      else agentTasks?.renotify(notice.items).catch(() => {});
      return;
    }
    // 子のターンへ途中送信で渡した追加指示（pleiad_task_send。liveInstructions）の合図。指示の状態を決めてから、画面にも流す
    if (signal && liveInstructions.has(event.messageId)) {
      const sent = liveInstructions.get(event.messageId);
      liveInstructions.delete(event.messageId);
      touchCard(turn);
      const done = event.type === "userMessage.delivered" ? "delivered" : event.unknown ? "unknown" : "dropped";
      agentTasks?.steered(sent.taskId, sent.instructionIds, done, { nativeId: event.nativeId ?? null }).catch(() => {});
      if (done === 'delivered') recordDelivery(sent.sessionId, { id: `task-send-${sent.instructionIds[0]}`, by: 'ai', text: sent.text, nativeId: event.nativeId ?? null }).catch(() => {});
      // 1 つの合図にまとめて届いた全指示の、表示上の「配送中」を解く（受付の taskInstruction は指示ごとの messageId）
      for (const id of sent.instructionIds) {
        emitGlobal({ type: done === 'delivered' ? 'userMessage.delivered' : 'userMessage.dropped',
          sessionId: sent.sessionId, messageId: `task-send-${id}`, ...(event.nativeId ? { nativeId: event.nativeId } : {}) });
      }
      return;
    }
    // 受理済みの途中送信（送信待ちの項目）への合図。捨てられたら送信待ちへ戻す
    const awaited = signal && event.messageId && turn.pendingSteers?.delete(event.messageId);
    if (awaited) touchCard(turn);
    if (awaited && event.type === 'userMessage.delivered' && turn.info.sessionId) {
      recordHumanDelivery(turn.info.sessionId, event.messageId, event.nativeId ?? null).catch(() => {});
    }
    if (event?.type === "userMessage.dropped" && turn.info.sessionId && event.messageId && (!replay || awaited)) {
      outbox.returned(turn.info.sessionId, event.messageId).catch(() => {});
    }
    // 最後の発言の id（通知の一覧の飛び先。ターンの終わりに completionNotices へ渡す）
    if (event?.type === "text.end" && typeof event.uuid === "string" && event.uuid) turn.lastUuid = event.uuid;
    if (event?.type === "turnResult") {
      if (turn.compactTrigger) event = { ...event, compact: true };
      if (turn.stream.initialMessageId) event = { ...event, messageId: turn.stream.initialMessageId };
      turn.outcome = event.outcome;
      if (event.outcome === 'limited') {
        turn.limit = { resetsAt: Number.isFinite(event.resetsAt) ? event.resetsAt : null,
          window: event.window ?? null, account: limitAccount(turn.backend, turn.info.account), backend: turn.backend.id, model: turn.info.model ?? null,
          endpoint: turn.info.endpoint ?? '', ...(event.scope ? { scope: event.scope } : {}) };
        event = { ...event, ...turn.limit };
      }
      // ログインの期限切れ（401。バックエンドの kind: 'auth'）。互換の接続先の会話は接続先のキーの問題なので、ふつうの失敗のまま。
      // CLI のログイン（mode: cli）か、登録したアカウントのログイン（Claude は mode: connectorsLogin、ほかは mode: account）かを添える。CLI のときは期限切れを覚える
      // （claude auth status は期限が切れてもログイン済みを返すので、設定の行の ⚠ はこれで出す）
      if (event.outcome === 'error' && event.kind === 'auth' && !turn.info.endpoint) {
        const accountId = limitAccount(turn.backend, turn.info.account) || '';
        const name = turn.authAccount?.id === accountId ? turn.authAccount.name : null;
        const connErr = event.connectorsError ?? turn.connectorsError ?? null;
        // 登録した Claude のアカウントは、コネクターのオン・オフに関係なく専用フォルダのログインで走る
        const viaConnectors = Boolean(connErr || (accountId && accountKind(turn.backend) === 'token'));
        if (viaConnectors) {
          const ce = connErr ?? { kind: 'ownDirLogin', scope: null, code: 'connectors-ownDirLogin', accountId, accountName: name ?? '', reauth: true };
          event = { ...event, backend: turn.backend.id, connectorsError: ce, auth: { mode: 'connectorsLogin', accountId, name } };
          // トークンの時刻による停止とは別に、CLI が直接返した認証失敗を画面に記録する。
          if (!replay && accountId && !connErr) {
            void markConnectorsLoginExpired(accountId, 'no-login');
            claudeConnectorsCache.remove(accountId).catch(() => {});
          }
        } else {
          event = { ...event, backend: turn.backend.id, auth: accountId
            ? { mode: 'account', accountId, name }
            : { mode: 'cli', email: authAccounts.get(turn.backend.id) ?? null } };
          if (!accountId && !replay) authExpired.set(turn.backend.id, Date.now());
        }
        // ログイン切れで止まった。endTurn がほかの失敗と分けて、会話に中断（reason: auth）として残す（Issue #232）
        turn.authFailure = { backend: turn.backend.id, auth: event.auth };
      }
      // CLI のログインで走ったターンが通った = ログインは生きている（期限切れの印を消す）
      if (event.outcome === 'ok' && !replay && !turn.info.endpoint && !limitAccount(turn.backend, turn.info.account)) authExpired.delete(turn.backend.id);
      // 登録したアカウント（専用フォルダ）で通った = そのアカウントのログインは生きている。前に付けた期限切れの印を外す
      // （外さないと、使用量の読み取りが控えに回っている間、ログインし直しの印が残り続けた）
      if (event.outcome === 'ok' && !replay && !turn.info.endpoint && accountKind(turn.backend) === 'token') {
        const accountId = limitAccount(turn.backend, turn.info.account);
        if (accountId) void clearConnectorsLoginExpired(accountId);
      }
      // 中断で終わったら理由を添える（画面は会話の末尾の「中断しました」の文言を理由で選ぶ）
      if (event.outcome === "aborted") event = { ...event, reason: turn.abortReason ?? "user" };
      // バックエンドが失敗を知らせたら、server の catch では重ねて出さない（同じ失敗が 2 回並んでいた）
      if (event.outcome === "error" || event.outcome === 'limited') turn.errorShown = true;
      if (turn.backend.traits?.failureDiagnostics && (event.outcome === 'error' || event.outcome === 'limited') && !turn.failureReason)
        turn.failureReason = { source: 'backend.turnResult', error: String(event.error ?? '').slice(0, 1000) };
      if (turn.backend.traits?.failureDiagnostics && event.backendFailure)
        turn.failureReason = { source: 'backend.afterReply', status: String(event.backendFailure.status ?? '').slice(0, 100),
          error: String(event.backendFailure.error ?? '').slice(0, 1000) };
      // 使った人の証が無い・切れていて Plus がモデルの券を断った（持ち主にも組織にも回さず止めた）。会話とスレッドには何が起きたかの短い文を出す
      // （中身・uid・札は出さない。記録の failureReason は上で元の文のまま）
      if (event.outcome === 'error' && ACTOR_PROOF_STOP_CODES.has(event.code)) event = { ...event, error: actorProofStopText(turn.actorName) };
      const execution = taskExecutions.get(turn.info.sessionId);
      if (execution) { execution.outcome = event.outcome; execution.error = event.error ?? null; execution.limit = event.outcome === 'limited' ? turn.limit : null;
        // 上限で裏の作業を止めて閉じたターン（backends/claude.mjs）。切り替えた先の続きの文に添える
        execution.backgroundStopped = event.outcome === 'limited' && event.backgroundStopped === true;
        // CLI/API がモデルを断った（backend が kind: 'model' で知らせる）。pristine（ツール・返答がまだ出ていない）なら任せ直せる
        execution.modelRejected = event.outcome === 'error' && event.kind === 'model' ? { pristine: event.pristine === true } : null;
        // ログイン切れ（Issue #232）。自動で選んだ委譲先なら、上限のときと同じく別の委譲先に切り替えて同じ会話で続ける（agentTasks の run）
        execution.authFailed = event.outcome === 'error' && event.auth ? { backend: turn.backend.id, model: turn.info.model ?? null,
          account: limitAccount(turn.backend, turn.info.account) || null, name: event.auth.name ?? null } : null; }
      // 上限で止まった枠は、委譲の振り分けでしばらく飛ばす。同じ枠のターンが通ったら戻す
      // 解除の見込みを過ぎてすぐ同じ枠がまた止まったら、保留を延ばす（core/slot-limits.mjs。Issue #111）。
      // 解除時刻がもう過ぎている（取得元が古い）上限は覚えない。アカウント全体の枠（scope: 'account'。Claude の 5 時間・週）は、モデルを問わず 1 つに記録する
      // 互換の接続先の会話（429 など）は、接続先の枠（endpoint:<id>）として記録する（自動の選択がその候補を飛ばす）
      if (!replay) {
        const slot = turn.info.endpoint ? endpointSlot(turn.info.endpoint) : limitAccount(turn.backend, turn.info.account);
        // 接続先の枠のモデルは、実際に送ったモデル（空なら接続先のメインのモデル。段の候補 backend@ep-…:model と合わせる）
        const slotModel = turn.info.endpoint ? turn.slotModel || turn.info.model : turn.info.model;
        if (event.outcome === 'limited') limitedSlots.record({ backend: turn.backend.id, model: slotModel, account: slot,
          resetsAt: turn.limit?.resetsAt, window: turn.limit?.window, scope: turn.info.endpoint ? null : event.scope ?? null });
        else if (event.outcome === 'ok') {
          limitedSlots.clear(turn.backend.id, slotModel, slot);
          modelRejects.clear(turn.backend.id, slotModel, slot);
        }
      }
      turn.retry = null;
      turn.retryEpisode = null;
      const ctx = turnContexts.get(turn);
      if (event.outcome === 'error' && event.kind === 'auth' && !ctx?.acceptedSent
        && ctx?.hooks.claimFailureNotice?.() === false) return;
    }
    // エージェントが上限・一時的な失敗のあと再試行を待っている（OpenCode の session.status の retry）。
    // 委譲の子なら台帳が依頼元へ知らせ、pleiad_task_wait を待たずに返す（agentTasks の retrying）。
    // 待ちの回（retryEpisode）は、再試行の間の busy では切らず、返答・思考・ツールが出たら終える（同じ待ちで何度も知らせない）
    if (event?.type === 'activity') {
      if (event.state === 'retrying' && event.retry) {
        turn.retryEpisode ??= Date.now();
        turn.retry = { ...event.retry, since: turn.retryEpisode, seenAt: Date.now() };
        if (!replay) agentTasks?.wake();
      } else {
        if (turn.retry && !replay) agentTasks?.wake();
        turn.retry = null;
        if (['thinking', 'writing', 'waiting'].includes(event.state) || (event.state === 'running' && event.label)) turn.retryEpisode = null;
      }
    }
    if (turn.retryEpisode && ['text.delta', 'thinking.delta', 'tool.start'].includes(event?.type)) { turn.retry = null; turn.retryEpisode = null; }
    // 委譲の子で、バックエンドが実行前に拒否されたコマンドを知らせた（Codex・Antigravity。tool.result の rejection）。依頼元へ返す結果に集める
    if (event?.type === "tool.result" && event.rejection && typeof event.rejection === "object") {
      taskExecutions.get(turn.info.sessionId)?.rejections.push(event.rejection);
    }
    // 委譲の子の、流れてきた最後の返答。ターンの後に履歴を読めなかったときの結果にする（execute）
    if (event?.type === "text.delta" || event?.type === "text.end") {
      const execution = taskExecutions.get(turn.info.sessionId);
      if (execution && event.type === "text.end") execution.streamEnded = true;
      else if (execution) {
        if (execution.streamEnded) { execution.streamed = ""; execution.streamEnded = false; }
        execution.streamed += String(event.text ?? "");
      }
    }
    // main の状態と裏で動いているもの（docs/specs/host.md）。一覧と稼働表示は running の
    // ターン行から読むので、変わったらすぐ配る（4 秒ごとの定期便を待たない）
    if (event?.type === "phase" || event?.type === "background") {
      if (event.type === "phase") turn.info.phase = event.state === "waiting" ? "waiting" : "active";
      else turn.info.background = Array.isArray(event.tasks) ? event.tasks : [];
      // 再生では状態だけ。見張り・配り・送信待ちの流しは、再生の終わりに 1 回（adoptTurn）
      if (event.type === "phase" && !replay) watchChildBackground(turn);
      if (!replay) broadcastRunning();
      // 裏だけを待つ間は、次のターンの設定の予約があっても途中送信できる。待っている送信をすぐ流す
      if (!replay && event.type === "phase" && turn.info.phase === "waiting" && turn.info.sessionId) outbox.kick(turn.info.sessionId).catch(() => {});
    }
    // 新規セッションは走り出してから id が決まる。仮キーを本物へ差し替える。
    // sessionId が null の session は「まだ決まっていない」ので差し替えない
    // （差し替えると sidecar に "null" キーの行が生える）。
    if (event?.type === "session" && event.sessionId && !turn.info.sessionId) {
      turn.info.sessionId = event.sessionId;
      if (turn.browserRelayId && turn.browserRelayId !== event.sessionId) chromeProfiles?.rebind(turn.browserRelayId, event.sessionId);
      if (turn.browserRelayId && turn.browserRelayId !== event.sessionId) { agentBrowserEndpoints?.rebind(turn.browserRelayId, event.sessionId); turn.browserRelayId = event.sessionId; }
      turn.compactionRevision = compactionScheduler.revision(event.sessionId);
      for (const read of liveReads) if (read.sessionId === event.sessionId) read.turn = turn;
      const previousKey = turn.key;
      runtime.turns.delete(previousKey);
      sharedTurns.clear(previousKey);
      const connection = agentConnections.get(previousKey);
      if (connection) { agentConnections.delete(previousKey); connection.key = event.sessionId; connection.sessionId = event.sessionId; agentConnections.set(event.sessionId, connection); }
      turn.key = event.sessionId;
      runtime.turns.set(turn.key, turn);
      if (turn.actor) sharedTurns.start(turn.key, turn.actor);
      if (turn.actor || turn.userInitiated || turn.actorDecided) recordSessionActor(turn.info.sessionId, turn.actor);
      // 実際に使った承認モードとモデル、どのエージェントのものかをセッションに残す。
      // 既定から引き継いだ場合、書かないと一覧の表示と実際の挙動がずれる。
      // backend を書いておかないと、次に開いたときに誰に聞けばよいか分からない。
      const { sessionId, mode, model, cwd, status, attachments } = turn.info;
      turn.setup = Promise.all([
        // turnStartedAt: 走っている印。終わり（endTurn）で片付ける。起動時に残っていれば落ちたターン（store.recoverInterruptedTurns）
        store.setMeta(sessionId, {
          backend: turn.backend.id, cwd, createdAt: turn.info.startedAt, lastModified: Date.now(),
          turnStartedAt: turn.startedAtMs, interrupted: null,
        }),
        store.setMode(sessionId, mode),
          store.setModel(sessionId, model ?? ""),
          store.setSessionData(sessionId, "effort", turn.info.effort ?? ""),
          ...(turn.info.endpoint ? [store.setSessionData(sessionId, 'compatEndpoint', turn.info.endpoint)] : []),
          // 会話の言語。新しい会話は始めたときの画面の言語で、id が決まったここで保存する（再開・委譲の子は runTurn で保存済み）
          store.setSessionData(sessionId, 'agentLocale', turn.agentLocale),
          ...(turn.contextRecord ? [store.setSessionData(sessionId, 'contextSession', turn.contextRecord)] : []),
        // 新規セッションに最初から付ける状態。id が無いうちは host が予約として持っていて、
        // 生まれた瞬間にここで書く。経路は setStatus と同じ（ネイティブ + sidecar + イベント）
        // first（このターンで id が確定した）の 1 本にだけ付ける
        status && event.first ? applyStatus(turn.backend, sessionId, status, savedReason('inheritedStatus')) : null,
        // 送信と一緒に渡した添付も、id が決まった今、会話に載せる
        event.first && attachments?.length ? presentAttachments(sessionId, attachments, emit) : null,
      ]);
      turn.setup = turn.setup.then(() => chromeProfiles?.flush(sessionId));
      turn.setup.catch((err) => console.error("  設定の記録に失敗:", String(err?.message ?? err)));
      if (turn.worktreeId) worktreeHost.worktrees.update(turn.worktreeId, { sessionId: event.sessionId }).catch(() => {});
    }

    // サブエージェントの transcript には依頼のユーザー発言が入らない（assistant 発言のみ）。
    // 見出しに使えるよう、親側の委譲ツールの説明をここで拾っておく。
    // ツール名はエージェントが宣言する（v1 は Task / Agent を直書きしていた）。
    // どのサブエージェントの分かは tool_use id で引く（runningWork）
    if (event?.type === "tool.start" && event.id && turn.backend.listSubagents
        && (turn.backend.subagentTools ?? []).includes(event.name)) {
      // 依頼文の全体とモデルも覚える。依頼文は会話を読む画面の最初の発言に、モデルは記録にモデルが無い子の一覧の表示に使う
      turn.taskHints.set(event.id, {
        label: String(event.input?.description ?? event.input?.prompt ?? "").slice(0, 120),
        prompt: typeof event.input?.prompt === "string" ? event.input.prompt.slice(0, 20_000) : null,
        model: typeof event.input?.model === "string" && event.input.model ? event.input.model : null,
      });
    }

    if (event?.type === "present" && event.sessionId && !recorded && !replay) {
      const { type, sessionId, ...payload } = event;
      const pending = history.recordPresent(sessionId, { ...payload, turnKey: turn.presentKey });
      turn.presentWrites.push(pending);
      pending
        .catch((err) => console.error("  present の記録に失敗:", String(err?.message ?? err)));
    }

    if (replay && event?.type === 'text.end') turn.visualizations?.discard();
    else turn.visualizations?.accept(event);

    // 再生は実行中のスナップショット（画面がつなぎ直したときに配るもの）に積むだけで、画面へは送らない
    if (replay) {
      if (streamEvents.has(event?.type)) turn.stream.events.push({ ...P.stampSessionId(event, turn.info.sessionId), streamSeq: ++streamSequence });
      return;
    }
    // どのターンのものか分かるように必ず付ける。クライアントはこれで画面を選り分ける
    emitGlobal(P.stampSessionId(event, turn.info.sessionId));
  };
  return emit;
}

/**
 * 送信と一緒に渡された添付を会話に載せる。
 * 人間の添付も AI の提示と同じ present で並ぶ（設計メモ §7）。記録は emit（makeEmit）が present を見て行う。
 * - 置き場（uploads/）のファイル（attachFile が置いた、この端末から送ったもの）: 中身も載せる。origin は device
 * - それ以外（ホストのファイルをパスのまま渡したもの。origin は host）: 読み取りの検査は /local-file と同じ（UNC・データ置き場は
 *   拒否）。クライアントの言うことを鵜呑みにしてファイルを読まないため、中身は載せず、パス・出どころ・大きさだけを載せる。
 *   送信後の発言が、本文の印（[添付] パス）の位置にそのパスを札として出せる。エージェントは自分の道具でパスから読む
 */
async function presentAttachments(sessionId, attachments, emit) {
  for (const a of attachments) {
    const given = String(a?.path ?? "");
    const file = path.resolve(given);
    const mime = String(a.mime ?? "");
    // Windows はドライブ・フォルダーの大小を区別しない（区別すると、置き場の中のファイルがホストのファイルの枝に入る）
    const inUploads = inUploadDir(file);
    if (!inUploads) {
      let real, stat;
      try { ({ file: real, stat } = await inspectFile(file, fileAccess)); } catch { continue; }
      if (!stat.isFile()) continue;
      const name = path.basename(file);
      const isImage = IMAGE_MIME.test(mime) || /\.(?:png|jpe?g|gif|webp|avif)$/i.test(name);
      // path は本文の印と突き合わせる（web/timeline.mjs）ので、クライアントが渡した文字列のまま（絶対パスに直さない・実パスに直さない）。
      // 読めるかの検査（inspectFile）だけが、解決した後のパスで行う。原本の情報（file）は今のファイルの大きさ・更新時刻・画素数（画面は /local-file で読む）
      const original = await describeFile(real, stat, { store: 'path', name }).catch(() => null);
      emit({ type: "present", sessionId, kind: isImage ? "image" : "file", caption: t('ui:saved.caption.attachment', { name, lng: 'ja' }), captionKey: 'attachment',
        captionParams: { name }, path: given, by: "human", origin: "host", size: stat.size,
        ...(original ? { id: crypto.randomUUID(), file: original } : { truncated: true }) });
      continue;
    }
    const isImage = IMAGE_MIME.test(mime);
    // 画像は中身を載せず、原本の情報（file）を載せる（画面は /present-body?id で原本を読む）。文字のファイルは先頭だけ読む（添付は 1 件 500MB まである）
    let stat, buf = null, original = null;
    try { stat = await fs.stat(file); } catch { continue; }
    const name = path.basename(file).replace(/^\d{4}-\d{2}-\d{2}T[\d-]+Z_/, "");
    try {
      if (!isImage) buf = await readHead(file, PRESENT_TEXT_CHARS * 4);
      if (stat.size <= PRESENT_MAX_BYTES) original = await describeFile(file, stat, { store: 'upload', stored: await hashFile(file), name });
    } catch { continue; }
    emit({
      type: "present",
      sessionId,
      kind: isImage ? "image" : "file",
      // caption は従来どおり日本語の文（web/client.mjs が「添付:」を外して名前を取る）。画面は captionKey で今の言語に訳す（web/saved-text.mjs）
      caption: t('ui:saved.caption.attachment', { name, lng: 'ja' }),
      captionKey: 'attachment',
      captionParams: { name },
      path: file,
      by: "human",
      origin: "device",
      size: stat.size,
      // id はライブのイベントでも原本を指せるよう、記録の前に決める（core/history.mjs の recordPresent がそのまま使う）
      ...(original ? { id: crypto.randomUUID(), file: original } : isImage ? { truncated: true } : {}),
      ...(isImage ? {} : { content: buf.toString("utf8").slice(0, PRESENT_TEXT_CHARS) }),
    });
  }
}

/** パスが添付の置き場（UPLOAD_DIR）の中か。Windows はドライブ・フォルダーの大小を区別しない */
function inUploadDir(file) {
  return process.platform === "win32" ? file.toLowerCase().startsWith((UPLOAD_DIR + path.sep).toLowerCase()) : file.startsWith(UPLOAD_DIR + path.sep);
}

async function presentSteeredAttachments(sessionId, { key, prompt, attachments }, turn = runtime.turns.get(sessionId)) {
  if (!turn || !attachments?.length) return;
  (turn.steeredAttachments ??= []).push({ key, prompt });
  touchCard(turn);
  const work = presentAttachments(sessionId, attachments, makeEmit({ ...turn, presentKey: key }));
  turn.presentWrites.push(work);
  await work;
}

/**
 * チャンネルの投稿に付ける添付の実物を確かめる（channels.post の attachments）。会話の添付（presentAttachments）と同じ規則で、
 * 置き場（attachFile が置いた、この端末から送ったもの）の中のファイルと、読んでよいホストのファイル（UNC・データ置き場は断る）だけ。
 * 中身は載せない（記録はパス・名前・種類・大きさだけ。画像は /local-file で見せる）。返りの rejected は読めなかったものの名前
 */
async function describeAttachments(list) {
  const files = [], rejected = [];
  for (const a of list) {
    const given = String(a?.path ?? "");
    const file = path.resolve(given);
    const mime = String(a?.mime ?? "");
    const device = inUploadDir(file);
    let size;
    try {
      const stat = device ? await fs.stat(file) : (await inspectFile(file, fileAccess)).stat;
      if (!stat.isFile()) throw new Error("not a file");
      size = stat.size;
    } catch { rejected.push(path.basename(given) || given); continue; }
    const name = path.basename(file).replace(/^\d{4}-\d{2}-\d{2}T[\d-]+Z_/, "");
    const isImage = IMAGE_MIME.test(mime) || /\.(?:png|jpe?g|gif|webp|avif)$/i.test(name);
    files.push({ path: device ? file : given, name, kind: isImage ? "image" : "file", mime, size, origin: device ? "device" : "host" });
  }
  return { files, rejected };
}

/** ファイルの先頭 bytes バイトだけを読む */
async function readHead(file, bytes) {
  const h = await fs.open(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await h.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally { await h.close(); }
}

/** サブエージェントを生んだ委譲ツールの tool_use id。変わらないので、分かったらターンに覚えておく */
async function subagentOrigin(t, sessionId, agentId) {
  if (!t.subagentOrigins.has(agentId)) {
    const id = t.backend.getSubagentOrigin
      ? await t.backend.getSubagentOrigin(sessionId, agentId).catch(() => null) : null;
    if (!id) return null;   // 生まれた直後で、まだ書かれていないことがある。次の配信で聞き直す
    t.subagentOrigins.set(agentId, id);
  }
  return t.subagentOrigins.get(agentId);
}

const SUBAGENT_STATUS = new Set(["running", "completed", "failed", "stopped"]);

/**
 * サブエージェントの状態。バックエンドの任意メソッド getSubagentState の返りを検める。
 * 返せない・分からない・知らない語彙はすべて null（「分からない」）。終わった後も変わりうる
 * （再開された子は running に戻る）ので、origin と違ってターンに覚えない
 */
async function subagentState(t, sessionId, agentId) {
  if (typeof t.backend.getSubagentState !== "function") return null;
  const s = await t.backend.getSubagentState(sessionId, agentId).catch(() => null);
  if (!s || !SUBAGENT_STATUS.has(s.status)) return null;
  return { status: s.status, startedAt: s.startedAt ?? null, endedAt: s.endedAt ?? null };
}

/**
 * 実行中一覧に出す子の要約 { messages, said, lastAt, model }。4 秒ごとに全部の子へ聞くので、
 * バックエンドの任意メソッド getSubagentSummary（中身を全部読まずに答える）を先に使う。
 * 無い・読めない（null）ときは、これまでどおり最後の 200 件を読んで数える
 */
async function subagentSummary(backend, sessionId, agentId) {
  const s = typeof backend.getSubagentSummary === "function"
    ? await backend.getSubagentSummary(sessionId, agentId).catch(() => null) : null;
  if (s && Number.isInteger(s.messages)) {
    return { messages: s.messages, said: s.said ?? null, lastAt: s.lastAt ?? null, model: s.model ?? null };
  }
  const msgs = await backend.getSubagentMessages(sessionId, agentId, { limit: 200 }).catch(() => []);
  return {
    messages: msgs.length,
    said: msgs.map((m) => m.text).find(Boolean) ?? null,
    lastAt: msgs.at(-1)?.at ?? null,
    model: msgs.findLast((m) => m.model)?.model ?? null,
  };
}

/**
 * いま動いているものを集める。
 * 会話が終わってもサブエージェントが残ることがあるので、数だけでも常に見えるようにする。
 */
// ---- 設定を書く・会話を分ける・状態のグループを作る。画面の WS コマンドと操作の一覧（core/ops/）が同じ関数を通る

/**
 * 設定が変わったことを全画面へ。どの口から変えても開いている画面が更新される。prefs・autoCompactionSettings・delegationRoutingChanged など
 * 既存の配信に加えて、配信の無かった設定（context の既定）のために全設定で出す。by・via・bySession は変えた主体。
 */
function settingsChanged(keys, actor = { by: 'human' }) {
  const who = changeBy(actor);
  emitGlobal({ type: 'settingsChanged', sessionId: null, keys, by: who.by, ...(who.via ? { via: who.via } : {}), ...(who.bySession ? { bySession: who.bySession } : {}) });
  for (const fn of settingsListeners) { try { fn(keys); } catch {} }
}

/**
 * 自動圧縮の設定を保存して配る。予約が走っていれば新しい設定に合わせて取り消す。保存に失敗したら元に戻す。
 * where（{ scope, folder }）がアカウントの範囲なら層へ書き、この PC で効く値（この PC の値があればそちら）が変わったときだけ予約と配信を合わせる
 */
async function applyAutoCompaction(settings, where, patch) {
  const at = { scope: where?.scope ?? HOST_SCOPE, folder: where?.folder };
  // 層には変えた項目だけを置く（patch）。全体を受けたとき（同期）は、層がすでに持つ項目と、広い層・既定と違う項目だけ。数（閾値・待ち分）は層に置かず頂にだけ残る
  const own = layerFields(await store.getPrefs(), 'autoCompaction', { ...at, patch, all: settings });
  const save = () => savePref('autoCompaction', Object.keys(own).length ? own : null, undefined, { quiet: true, ...at });
  if (at.scope === HOST_SCOPE) return useCompaction(settings, save);
  // アカウントの範囲: この PC で効く値（この PC の値があればそちら）が変わったときだけ予約と配信を合わせる
  const effective = effectiveCompaction(await save());
  if (!isDeepStrictEqual(effective, compactionSettings)) await useCompaction(effective);
  return settings;
}

/** 頂の自動圧縮の設定（壊れていれば既定） */
function effectiveCompaction(prefs) {
  try { return normalizeCompactionSettings(prefs.autoCompaction ?? {}); } catch { return normalizeCompactionSettings(); }
}

/**
 * 会話の「ここまで育ったら区切る」線（トークン）。bot（ルーティンを含む）は、モデルの長さで丸めた線 − 5 万（選んでいなければ既定の線 25 万 → 1M のモデルなら 20 万）。
 * モデルの長さは測った窓（meta.contextWindow.windowTokens。まだ測っていなければ不明 = 丸めない）。
 * ほかの会話は設定の値（選んだ線は CLI の自動圧縮だけに渡し、放置の圧縮の線は変えない）
 */
function compactionMinTokens(meta) {
  return meta?.bot ? botRebuildTokens(meta.contextLimit, meta.contextWindow?.windowTokens) : compactionSettings.minTokens;
}

/** この PC で効く自動圧縮の設定を入れ替える。save があれば、入れ替えてから保存し、失敗したら元に戻す */
async function useCompaction(settings, save) {
  const previousSettings = compactionSettings;
  // A reservation already firing may be preparing its backend. Settings take effect before
  // the disk write, and ineligible in-flight reservations are invalidated before invocation.
  compactionScheduler.cancelFiring(entry => {
    const row = settings[idleCompactionKey(entry.backendId)];
    return !settings.enabled || !row?.enabled || entry.usedTokens < settings.minTokens;
  });
  compactionSettings = settings;
  try { await save?.(); }
  catch (err) { compactionSettings = previousSettings; throw err; }
  for (const entry of compactionScheduler.entries()) {
    const backend = await resolveBackendForSession(entry.sessionId);
    const row = settings[idleCompactionKey(backend?.id)];
    if (!settings.enabled || !row?.enabled
        || (await store.get(entry.sessionId)).contextWindow?.usedTokens < settings.minTokens)
      compactionScheduler.cancel(entry.sessionId);
  }
  emitGlobal({ type: 'autoCompactionSettings', sessionId: null, settings });
  return settings;
}

/**
 * 試験的な機能「会話の区切りで、記録から組み立て直す」の入切。次の区切りから効く。
 * 入れたときは、置いてある放置の圧縮の予約は全部取り消す（同じ区切りで 2 回は区切らない）。切れば今の経路へそのまま戻る
 */
async function applyContextRebuild(enabled) {
  const prefs = await savePref('contextRebuild', enabled);
  if (enabled) {
    compactionScheduler.cancelFiring();
    for (const entry of compactionScheduler.entries()) await compactionScheduler.cancel(entry.sessionId);
  }
  return prefs;
}

/**
 * 委譲先の自動選択の設定。patch は prefs.json の delegationRouting に重ねる項目（null の項目はその範囲の値を外す）。全体を検証してから保存する。
 * where（{ scope, folder }）の層には、その層で変えた項目だけを置く（広い層・この PC から継いだ値は写さない）。効く値は層を項目ごとに重ねて検証し、
 * この PC で効く値は頂から読み直す。その層の項目が無くなれば層のキーごと外して、広い層を継ぐ。
 * どの口（設定の画面・AI の操作・掃除）から書いても、ここ 1 か所を通る。1 件ずつ（読む → 版を比べる → 書く）に並べ、
 * 画面が読んだ版（setDelegationRouting が付ける）が今の層の版と違えば STALE_SETTINGS で断る。書いた・断ったことは履歴（routing-history.jsonl）へ残す。
 * actor は書いた主体（{ by, via, sessionId }。無ければ system）
 */
async function applyRoutingSettings(patch, where, { actor, version } = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error(t('routing.settings.notObject', { key: 'settings' }));
  const scope = where?.scope ?? HOST_SCOPE;
  const layer = { scope, folder: where?.folder };
  return routingWrites.exclusive(async ({ version: baseVersion }) => {
    const before = await store.getPrefs();
    const versionBefore = routingVersion(before, layer);
    if (baseVersion !== undefined && baseVersion !== versionBefore) {
      routingHistory.record({ outcome: 'rejected', layer, actor, baseVersion, versionBefore, changes: routingAttempt(patch) });
      throw new OpError(STALE_SETTINGS, t('routing.settings.stale'));
    }
    let own, settings;
    try {
      ({ own, settings } = layerRouting(before, patch, layer, {
        check: (changes) => {
          if (!managedBackendIds) return;
          for (const candidates of Object.values(changes.tiers ?? {})) {
            for (const candidate of candidates) assertBackendAllowed(parseCandidate(candidate, { allowDefault: true })?.backend);
          }
        },
        manage: managedBackendIds ? managedRoutingSettings : undefined,
      }));
    } catch (e) { throw routingSettingsError(e); }
    const prefs = await savePref('delegationRouting', Object.keys(own).length ? own : null, undefined, layer);
    const changes = routingChanges(routingOwn(before, layer), routingOwn(prefs, layer));
    if (Object.keys(changes).length) routingHistory.record({ outcome: 'saved', layer, actor, changes, versionBefore, versionAfter: routingVersion(prefs, layer) });
    await useRoutingSettings(effectiveRouting(prefs));
    return settings;
  }, { version });
}

/** 頂の委譲の設定（この PC で効く値） */
const effectiveRouting = (prefs) => managedRoutingSettings(normalizeSettings(prefs.delegationRouting));

/**
 * 会話の作業フォルダー（cwd）で効く委譲の設定。この PC で効く値（routingSettingsCache）に、そのフォルダーの層の項目を重ねる
 * （core/delegation-routing.mjs の routingAtFolder）。フォルダーの層に項目が無ければ routingSettingsCache そのもの
 */
async function routingSettingsFor(cwd) {
  if (!cwd) return routingSettingsCache;
  // フォルダーを引けない（無い場所など）ときは、フォルダーの層が無いものとして、この PC で効く値を使う
  const folder = await repoDefaultKey(cwd).catch(() => null);
  return routingAtFolder(await store.getPrefs(), folder, { manage: managedRoutingSettings }) ?? routingSettingsCache;
}
/** フォルダーの層を持つフォルダーすべての、効く委譲の設定（使用量の見回りが、フォルダーの層だけの候補も読むため） */
async function folderRoutingSettings() {
  const prefs = await store.getPrefs();
  return Object.keys(layersOf(prefs).folders).flatMap(folder => routingAtFolder(prefs, folder, { manage: managedRoutingSettings }) ?? []);
}

/** この PC で効く委譲の設定を入れ替えて、使用量の見回りと配信を合わせる */
async function useRoutingSettings(settings) {
  const previous = routingSettingsCache;
  const known = routingUsage.snapshot();
  const oldCandidates = new Set(levelOrder(previous).flatMap(level => previous.tiers[level] ?? []));
  const missingCandidate = levelOrder(settings).flatMap(level => settings.tiers[level] ?? []).some(candidate => {
    if (oldCandidates.has(candidate)) return false;
    const parsed = parseCandidate(candidate, { allowDefault: true });
    return !parsed || !Object.hasOwn(known[parsed.backend]?.models ?? {}, parsed.model ?? '');
  });
  routingSettingsCache = settings;
  modelRejects.reset();
  if (!settings.enabled) routingUsage.stop();
  else if (ROUTING_USAGE_AUTO) {
    routingUsage.start();
    if (previous.enabled && missingCandidate) routingUsage.refresh().catch(() => {});
  }
  emitGlobal({ type: 'delegationRoutingChanged', change: 'settings', sessionId: null });
  return settings;
}

/** 登録を消したアカウントの候補を段から外す。外した候補の強さの上書きは applyRoutingSettings が一緒に外す */
async function dropAccountCandidates(id) {
  return dropScopedCandidates(id, 'account');
}
/** 消した互換の接続先の候補を段から外す（アカウントと同じ扱い） */
async function dropEndpointCandidates(id) {
  return dropScopedCandidates(id, 'endpoint');
}
async function dropScopedCandidates(id, field) {
  if (!id) return;
  const tiers = routingSettingsCache.tiers;
  const changed = Object.fromEntries(levelOrder(routingSettingsCache).flatMap(tier => {
    const list = tiers[tier] ?? [];
    const kept = list.filter(c => parseCandidate(c, { allowDefault: true })?.[field] !== id);
    return kept.length === list.length ? [] : [[tier, kept]];
  }));
  if (!Object.keys(changed).length) return;
  await applyRoutingSettings({ tiers: { ...tiers, ...changed } }, undefined, { actor: { by: 'system', via: `drop-${field}` } });
}

/** Pleiad の指示の項目を保存する */
async function applyInstructions(next) {
  // agentsMigrated は、前の版の「Claude・Codex だけ」を今の全部へ広げる移行を済ませた印
  await savePref('plyInstructions', { items: next, agentsMigrated: true });
  hostInstructionsCache = next;
  return next;
}

/**
 * 一度だけ、前の版の「Claude・Codex だけ」（当時の全部）を今の全部へ広げる（2026-10-24）。
 * 印が無いときだけ。以後に 2 つだけ選び直した分は広げない
 */
async function migrateInstructionAgents() {
  const prefs = await store.getPrefs();
  if (prefs.plyInstructions?.agentsMigrated) return;
  const widened = widenLegacyAgents(hostInstructionsCache);
  // 起動時の移行なので画面へ流さない（利用者の操作ではない）
  await savePref('plyInstructions', { items: widened, agentsMigrated: true }, undefined, { quiet: true });
  hostInstructionsCache = widened;
}

/** ブラウザーの操作の権限・確認（ファイルの外部の読み込み・エージェントのサイト）と「このサイトは常に」。保存して、中継にも伝える（savePref の applyOperationAccess）。値の検査は呼び出し側 */
async function applyBrowserPref(key, value) {
  return savePref(key, value);
}

/** 会話を分ける。fork コマンドと sessions.fork が同じ経路を通る。actor は変更の記録の主体（無ければ人間） */
async function forkConversation(args, actor) { return withWritableSession(args.sessionId, () => forkWritableConversation(args, actor)); }
async function forkWritableConversation({ sessionId, upToMessageId, beforeMessageId, title, reason, backend: given }, actor) {
  const running = runtime.turns.get(sessionId);
  if (!sessionId || forking.has(sessionId) || switching.has(sessionId) && !running) throw new Error(t('session.preparingFork'));
  forking.add(sessionId);
  try {
    await settingsWrites.get(sessionId);
    const backend = refuseRetired(await pickBackend(sessionId, given));
    if (!backend.fork) throw Object.assign(new Error(t('session.cannotFork')), { code: 'UNSUPPORTED' });
    const snapshot = running ? {
      messageIds: running.stream.messages.map(m => m.uuid),
      presents: structuredClone(running.stream.presents),
    } : null;
    const { sessionId: child, persisted, parent: forkParent } = await backend.fork(sessionId, { upToMessageId, beforeMessageId, title, snapshot });
    // 「編集して再送信」は対象の発言の手前で切るので、その先で渡した本文は分岐先に残らない。渡し済みの控えを捨てる。
    // 写した履歴があれば最初のターンの引き継ぎ（pendingHandoff）でも捨てるが、最初の発言を編集した分岐は履歴が空で引き継ぎが起きない。
    // 「ここから分岐」は控えを引き継ぐ（Claude の SDK の分岐は履歴をそのまま写す）
    if (beforeMessageId) {
      const copied = (await store.get(child)).contextSession;
      if (copied?.delivered) await store.setSessionData(child, 'contextSession', { ...copied, delivered: null });
    }
    const parent = forkParent ?? { sessionId, atMessage: upToMessageId ?? null };
    if (!persisted) {
      await store.setParent(child, parent);
      await store.setMeta(child, { backend: backend.id, lastModified: Date.now() });
    }
    await store.recordChange(child, { ...changeBy(actor), field: "parent", to: parent, reason: reason ?? "fork", backend });
    // 分けた先も、元の会話の「子にも許可」の実効の一覧を引き継ぐ（分岐を挟んで一覧の外へ任せられないように。元に一覧が無ければ何も写さない）
    await inheritChildHosts(sessionId, child, { actor, via: 'fork', reason });
    if (!persisted) {
      // ネイティブで作った分岐の題なども、次の一覧の照合を待たずに出す。
      const native = await backend.getSession(child).catch(() => null);
      if (native) sessionView.nativeEdit(backend, child, native);
    }
    // 枝は親と同じ状態で始まる。そうでないと生まれた瞬間に親のグループから外れる（§4.1）
    const inherited = (await sessionList().catch(() => [])).find((r) => r.id === sessionId)?.status ?? null;
    if (inherited) await applyStatus(backend, child, inherited, "fork").catch(() => {});
    emitGlobal({ type: "fork", sessionId: child, parent,
      ...(actor?.by === 'agent' ? { by: 'ai', reason: reason ?? null } : {}) });
    return { sessionId: child, parent };
  } finally {
    forking.delete(sessionId); notifyFree(sessionId);
    completionNotices.changed(sessionId);
    outbox.kick(sessionId).catch(() => {});
  }
}

/**
 * 同じ会話の中で、ある発言（beforeMessageId。自分の発言）の手前まで巻き戻す（sendMessage の rewind）。
 * 会話の id は変わらない。分岐（forkConversation）と同じ排他（forking）で、実行中のターン・分岐・別の送り直しと重ならない。
 * 実行中のターンがあるときは stopRunning: true のときだけ止める（止まり終えてから巻き戻す）。
 * 巻き戻しは、バックエンドの履歴の切り方（conversations.mjs の rewind）のほかに、切り口より後のものを整える:
 *   送信待ち（送れていないものは全部、切り口より後に送られたもの）・切り口より後に生まれた委譲の子・裏の作業・
 *   渡し済みの控え（contextSession.delivered。巻き戻した先のモデルは、捨てたターンで渡された本文を持っていない）・
 *   中断の印と止めたもの（中断した位置が消える）・圧縮の記録のうち切り口より後
 * 提示（添付・可視化）は conversations.mjs の rewind が切る。下書きには触らない
 */
async function rewindConversation(args) { return withWritableSession(args.sessionId, () => rewindWritableConversation(args)); }
async function rewindWritableConversation({ sessionId, beforeMessageId, stopRunning = false }) {
  if (!sessionId) throw new Error(t('session.required'));
  const running = runtime.turns.get(sessionId);
  if (forking.has(sessionId) || switching.has(sessionId) && !running) throw new Error(t('session.preparingRewind'));
  forking.add(sessionId);
  try {
    settleOutlivingWaits(sessionId);   // ターンが走っていなくても残っている待ち
    compactionScheduler.cancel(sessionId);
    await settingsWrites.get(sessionId);
    const backend = refuseRetired(await pickBackend(sessionId));
    if (!backend.rewind) throw Object.assign(new Error(t('session.cannotRewind')), { code: 'UNSUPPORTED' });
    // 委譲された会話（子）は、同じ会話では送り直せない。走らせた委譲タスクの結果・状態が、巻き戻した履歴と食い違う（画面は分岐して送るだけを出す）
    if ((await store.get(sessionId)).delegation) throw new Error(t('rewind.delegated'));
    // 検証は、走っているターンを止める・委譲の子を取り消すより前に済ませる（止めてから断られると戻せない）。時刻は委譲の子を取り消す境目に使う
    const { since } = await backend.rewindPlan(sessionId, { beforeMessageId });
    if (running) {
      if (!stopRunning) throw Object.assign(new Error(t('rewind.running')), { code: 'SESSION_RUNNING' });
      await stopTurnForRewind(sessionId, running);
    }
    const result = await backend.rewind(sessionId, { beforeMessageId });
    // 巻き戻せたあとで、切り口より後に生まれた委譲の子を取り消す（完了通知も届けない）。子の会話そのものは一覧に独立の会話として残る
    if (Number.isFinite(since)) await agentTasks.cancelOwner(sessionId, { since });
    // ターンの外に残っている裏の作業（Codex の端末など）も止める
    const outside = runtime.background.get(sessionId);
    for (const x of outside?.tasks ?? []) await getBackend(outside.backend)?.stopBackground?.(sessionId, x.id).catch(() => {});
    await shellBridge.stopSession(sessionId).catch(() => {});
    // 送信待ちは、どれも切り口より後に送ったもの（送り終えたものは履歴にいる）。巻き戻した先では意味を失うので取り消す
    for (const m of await outbox.list(sessionId)) {
      if (!['sent', 'cancelled'].includes(m.status)) await outbox.action(sessionId, m.id, 'cancel').catch(() => {});
    }
    const entry = await store.get(sessionId);
    if (entry.contextSession?.delivered) await store.setSessionData(sessionId, 'contextSession', { ...entry.contextSession, delivered: null });
    // 中断した位置・止めたものは、捨てた範囲の出来事
    await store.setMeta(sessionId, { interrupted: null });
    await store.clearStops(sessionId);
    // 切り口より後の記録（圧縮・渡さなかった `!` の行・hooks の発火）は捨てる。渡していない `!` の結果（shellPending）は次の発言と一緒に渡るので残す
    if (Number.isFinite(since)) {
      const time = at => (typeof at === 'number' ? at : Date.parse(at ?? ''));
      for (const [field, list, at] of [['compactions', await store.getCompactions(sessionId), c => Number(c.at)], ['rebuilds', entry.rebuilds, c => Number(c.at)], ['shellKept', entry.shellKept, e => time(e.at)], ['hookRuns', entry.hookRuns, h => Number(h.at)], ['closedQuestions', entry.closedQuestions, q => Number(q.at)]]) {
        if (list?.some(x => at(x) >= since)) await store.setSessionData(sessionId, field, list.filter(x => !(at(x) >= since)));
      }
    }
    // 文脈量の表示は、巻き戻す前の履歴の量。次のターンの値で上書きされるまで古いままにしない
    await store.setSessionData(sessionId, 'contextWindow', null);
    // 捨てたターンの「未読の完了」の点は残さない
    if (Number.isFinite(entry.completedAt)) await store.markRead([[sessionId, entry.completedAt]]).catch(() => []);
    emitGlobal({ type: 'rewind', sessionId, renumbered: Boolean(result.renumbered), removed: result.removed });
    return result;
  } finally {
    forking.delete(sessionId); notifyFree(sessionId);
    completionNotices.changed(sessionId);
    outbox.kick(sessionId).catch(() => {});
  }
}

/** 走っているターンを止めて、止まり終える（runtime.turns から消える）のを待つ。巻き戻しのために止めたので、中断の記録は残さない（上の rewindConversation が消す） */
async function stopTurnForRewind(sessionId, turn) {
  turn.abortReason ??= 'user';
  turn.ac.abort();
  settleAll('aborted', sessionId);
  if (!turn.info.stopping) {
    turn.info.stopping = true;
    makeEmit(turn)({ type: 'activity', state: 'stopping' });
    broadcastRunning();
  }
  await awaitTurnStopped(sessionId, turn, t('rewind.stopTimeout'));
}

/**
 * 止めたターンが片付く（runtime.turns から消える）まで待つ。待つのは片付けの出来事（notifyFree）で、時間を見込みに使わない。
 * STOP_BACKSTOP_MS は「止まるまでの見込み」ではなく、中断に応えない相手（CLI）から呼び出しと会話の占有（分岐中の印）を守る最後の締め切り。
 * Claude の停止は最悪 stopAckMs + stopExitMs（claude.mjs）で自分で終わる。OpenAI Codex の中断には期限が無いので、ここで打ち切る。
 * 打ち切っても止めた指示は取り消さない（止まれば片付く）。呼んだ側へ failure で、まだ止まっていないことを返す
 */
const STOP_BACKSTOP_MS = 20_000;
async function awaitTurnStopped(sessionId, turn, failure) {
  let timer;
  const backstop = new Promise((resolve) => { timer = setTimeout(resolve, STOP_BACKSTOP_MS, 'backstop'); timer.unref?.(); });
  try {
    while (runtime.turns.get(sessionId) === turn) {
      const watch = watchFree(sessionId);
      try {
        const woke = await Promise.race([watch.woken, backstop]);
        if (woke === 'backstop' && runtime.turns.get(sessionId) === turn) throw new Error(failure);
      } finally { watch.close(); }
    }
  } finally { clearTimeout(timer); }
}

// ---- 作業中の設定の変更 ------------------
// 作業中に面で選んだ値は予約（nextSettings）に入り、入力欄の上の帯「以下の設定に変更予定」に並ぶ。
// ［今すぐ変える］か、作業中に送ったとき（message-queue の applyReserved）に、今のターンへ効かせる。
// 全部がその場で効くなら止めずに切り替える。1 つでも効かないものがあれば、今のターンを止め、次のターンの prepareTurn が予約を適用する。
// 止めたことは画面に出さない（AI にだけ interruptionNote の reason="settings" で伝える）。会話には「変えました」の跡の行だけを残す

// 予約を効かせるために止めたターンの会話（sessionId → { via }）。次の prepareTurn が予約を適用したとき、跡の行を残す
const settingsTraces = new Map();
const preparingSends = new Set();

async function consumeSendReservation(sessionId, snapshot) {
  // 適用中に始まった書き込みも、送信と一致する分まで引き取る。
  await settingsWrites.get(sessionId)?.catch(() => {});
  const consumed = await store.consumeNextSettings(sessionId, next => Object.entries(next).every(([key, value]) => (
    key === 'cwd' && snapshot.cwd ? path.resolve(value) === path.resolve(snapshot.cwd) : value === snapshot[key]
  )));
  if (consumed) { emitGlobal({ type: 'nextSettings', sessionId, nextSettings: null, applied: true }); notifyFree(sessionId); }
}

/** 今の設定と予約の違い。並びはエージェント → モデル → エフォート → 承認モード（帯と跡の行の並び） */
function settingsDiff(before, after) {
  const out = [];
  if (after.backend && after.backend !== before.backend) out.push({ field: 'backend', from: before.backend, to: after.backend });
  if ((after.model ?? '') !== (before.model ?? '')) out.push({ field: 'model', from: before.model ?? '', to: after.model ?? '' });
  if ((after.effort ?? '') !== (before.effort ?? '')) out.push({ field: 'effort', from: before.effort ?? '', to: after.effort ?? '' });
  if (after.mode !== undefined && after.mode !== (before.mode ?? '')) out.push({ field: 'mode', from: before.mode ?? '', to: after.mode });
  return out;
}

/** 会話に残す「変えました」の跡の行（present kind: 'settingsChange'）。live = 作業を止めずに切り替えた */
async function recordSettingsChange(sessionId, changes, { live }) {
  if (!changes.length) return;
  const record = await history.recordPresent(sessionId, { kind: 'settingsChange', by: 'human', settingsChange: { live, changes } });
  if (record) emitGlobal({ type: 'present', sessionId, ...record });
}

/**
 * 予約を効かせるために、走っているターンを止める。予約は残し、次のターンの prepareTurn が適用する。
 * 「中断しています」は出さない（止めたことは見せない）。wait なら止まり終える（runtime.turns から消える）まで待つ（STOP_BACKSTOP_MS で打ち切る）
 */
async function stopTurnForSettings(sessionId, turn, { wait = true } = {}) {
  turn.abortReason ??= 'settings';
  turn.ac.abort();
  settleAll('aborted', sessionId);
  broadcastRunning();
  if (!wait) return;
  await awaitTurnStopped(sessionId, turn, t('turn.settingsStopTimeout'));
}

/**
 * 予約を今のターンへ効かせる。via: 'button'（［今すぐ変える］）| 'send'（作業中に送った）。
 * 返り: 'live'（止めずに切り替えた）| 'stop'（止めた。次のターンで効く）| 'wait'（止められない。次のターンへ回す）| 'none'（予約・ターンが無い）。
 * その場で効くのは、同じエージェント・同じ作業場所・アカウント・接続先のまま、変える項目すべてにその場の口（setModelLive・
 * setEffortLive・setModeLive）があるときだけ。口が false を返したら止める道へ落とす。
 * 委譲の子は止めると委譲タスクが終わってしまうので、その場で効かないなら次のターンへ回す
 */
async function applyReservedNow(sessionId, { via = 'button', snapshot } = {}) {
  await settingsWrites.get(sessionId)?.catch(() => {});
  const turn = runtime.turns.get(sessionId);
  const meta = { ...(await store.get(sessionId)) };
  const next = snapshot ?? meta.nextSettings;
  if (!turn || !next || turn.ac.signal.aborted || turn.outcome || turn.compactTrigger) return 'none';
  const backend = turn.backend;
  if (snapshot) {
    const target = getBackend(snapshot.backend);
    if (!target) throw new Error(t('turn.reservedInvalid'));
    if (snapshot.endpoint) await compatEndpoints.resolve(snapshot.endpoint, target.id);
    else if (snapshot.account) await accountResolve(target, snapshot.account);
    if (runtime.turns.get(sessionId) !== turn) return 'none';
  }
  const before = snapshot ? turn.info : meta;
  const changes = settingsDiff({ backend: backend.id, model: before.model ?? '', effort: before.effort ?? '', mode: before.mode }, next);
  const want = Object.fromEntries(changes.map(c => [c.field, c.to]));
  const handle = turn.control.handle;
  // モデルを替えてエフォートが既定（''）に戻るだけなら、モデルの切り替えが新しいモデルの既定の段で走らせる
  // （OpenCode・Devin・Grok の setModelLive は段を渡さない）。その場のエフォートの口が無くても止めない
  const effortRides = want.effort === '' && want.model !== undefined;
  const sameAgent = next.backend === backend.id && (snapshot
    ? (!next.cwd || path.resolve(next.cwd) === path.resolve(turn.info.cwd)) && next.account === (turn.info.account ?? '') && next.endpoint === (turn.info.endpoint ?? '')
    : !next.cwd && next.account === undefined && next.endpoint === undefined);
  if (snapshot && sameAgent && !changes.length) {
    await consumeSendReservation(sessionId, snapshot);
    return 'live';
  }
  const liveable = sameAgent && Boolean(handle)
    && (want.model === undefined || (Boolean(want.model) && typeof backend.setModelLive === 'function'))
    && (want.effort === undefined || effortRides || typeof backend.setEffortLive === 'function')
    && (want.mode === undefined || typeof backend.setModeLive === 'function');
  if (liveable) {
    let ok = true;
    try {
      if (want.model !== undefined) ok = await backend.setModelLive(handle, want.model);
      if (ok && want.effort !== undefined && typeof backend.setEffortLive === 'function') ok = await backend.setEffortLive(handle, want.effort);
      if (ok && want.mode !== undefined) ok = await backend.setModeLive(handle, want.mode);
    } catch (err) {
      console.error('  作業中の設定の切り替えに失敗:', String(err?.message ?? err));
      ok = false;
    }
    if (ok && runtime.turns.get(sessionId) === turn) {
      // 使用量の行き先・上限の記録（info.model）と、Pleiad 自身の判定（委譲・pleiad_shell・MCP の承認。info.mode）も今の値に合わせる
      if (want.model !== undefined) { turn.info.model = want.model; await store.setModel(sessionId, want.model); }
      if (want.effort !== undefined) { turn.info.effort = want.effort; await store.setSessionData(sessionId, 'effort', want.effort); }
      if (want.mode !== undefined) { turn.info.mode = want.mode; await store.setMode(sessionId, want.mode); }
      touchCard(turn);
      if (snapshot) await consumeSendReservation(sessionId, snapshot);
      else await store.setSessionData(sessionId, 'nextSettings', null, { durable: true });
      if (want.model !== undefined) emitGlobal({ type: 'model', sessionId, model: want.model, by: 'human', live: true });
      if (want.mode !== undefined) emitGlobal({ type: 'mode', sessionId, mode: want.mode, by: 'human', live: true });
      if (!snapshot) emitGlobal({ type: 'nextSettings', sessionId, nextSettings: null, applied: true });
      notifyFree(sessionId);   // 予約が消えた（canSteerNotice が変わる）のを、渡せずに待っている知らせへ
      await recordSettingsChange(sessionId, changes, { live: true });
      return 'live';
    }
  }
  if (runtime.turns.get(sessionId) !== turn) return 'none';
  if (taskExecutions.has(sessionId) || snapshot && turn.info.phase === 'waiting') return 'wait';
  settingsTraces.set(sessionId, { via });
  await stopTurnForSettings(sessionId, turn, { wait: via === 'button' });
  return 'stop';
}

/**
 * ［今すぐ変える］（sessions.applyTurnSettings。WS の applyTurnSettingsNow の中身）。止めて効かせたときは、
 * 「設定を変えました。中断したところから作業を続けてください。」を AI にだけ渡して続けさせる（画面には出さない）。
 * 止めている間に送信待ちが入ったら、その先頭が新しい設定の最初の発言になるので、続ける文は送らない
 */
async function applyTurnSettingsNow(args, { actor = null } = {}) {
  const { sessionId } = args ?? {};
  if (!sessionId) throw new Error(t('session.required'));
  const applied = await applyReservedNow(sessionId, { via: 'button' });
  if (applied === 'stop') resumeAfterSettings(sessionId, actor).catch(err => console.error('  設定を変えた後の再開に失敗:', String(err?.message ?? err)));
  return { applied };
}

async function resumeAfterSettings(sessionId, actor = null) {
  // 止まったターンの片付け（releaseTurn）が終わるのを、その出来事（notifyFree）で待つ。
  // 時間では諦めない（以前は 30 秒で諦めて、再開ターンを黙って始めなかった）。止まったターンが片付かないなら、再開するものも無い
  for (;;) {
    const watch = watchFree(sessionId);
    try {
      if (!sessionBusy(sessionId)) break;
      await watch.woken;
    } finally { watch.close(); }
  }
  if ((await outbox.list(sessionId)).some(m => m.status === 'queued' || m.status === 'sending')) return;
  const lng = await ensureAgentLocale(sessionId);
  await runTurn({ sessionId, prompt: settingsResumePrompt(lng), ...actorArgs(actor) }, () => {}, { internal: true, quiet: true });
}

/** 状態グループのアイコン。人間が選んでも AI が渡しても同じ store に入る（設計メモ 2.2） */
async function setStatusIconOf(status, icon, workspaceId = null) {
  if (typeof status !== "string" || !status.trim()) throw new Error(t('statuses.statusRequired'));
  const saved = await store.setStatusIcon(status, icon, workspaceId);
  emitGlobal({ type: "statusIcon", sessionId: null, status, icon: saved, workspaceId });
  return { status, icon: saved };
}

/** 空のグループを作る。人が先に作った器は statuses.json にある限り存在する（セッション 0 件でも一覧に出る） */
async function createStatusGroup(status, actor, workspaceId = null) {
  const name = String(status ?? "").trim();
  if (!name) throw new Error(t('statuses.groupNameRequired'));
  await store.createStatus(name, workspaceId);
  emitGlobal({ type: "status", sessionId: null, status: name, by: changeBy(actor).by, bulk: 0, workspaceId, ...savedReason('createdGroup') });
  return { status: name };
}

/**
 * 人が探すときに、外で作った会話を古い方まで全部読み込み始め、読み込めていない分が残る間は部分結果にする（core/session-list.mjs の searchWithExternal）。
 * 起動の 3 秒後の裏の索引づくりはこれを呼ばない（数万件の外の会話を起動直後に読み足さない）。workspaceId: そのワークスペースの会話だけ（省けば全部）
 */
const searchSessionsIn = (input, workspaceId) => searchWithExternal({
  view: sessionView, ready: startSessionView, search: () => sessionSearch.search(input, { workspaceId }),
}, input, workspaceId);

// 操作の一覧（core/ops/）の handler へ渡す、サーバーの状態への口
const opsApp = {
  searchSessions: (input) => searchSessionsIn(input),
  // 一時チャットの流れ（sessions.roots）: bot の会話・委譲の子・未送信を除いた会話を新しい順に。頭は検索の写しから（会話の本文を読み直さない）
  // workspaceId（2 つ目）は opsAppIn が渡す（そのワークスペースの会話だけ）
  sessionRoots: async ({ before, limit = ROOTS_DEFAULT } = {}, workspaceId = undefined) => {
    const rows = (await sessionList({ limit: 500, track: false, workspaceId })).filter((r) => !r.bot && !r.delegation && !r.unsent && Number.isFinite(r.lastModified))
      .filter((r) => !before || r.lastModified < before).sort((a, b) => b.lastModified - a.lastModified);
    const page = rows.slice(0, Math.min(limit, ROOTS_MAX));
    return {
      roots: await Promise.all(page.map(async (r) => {
        const o = await sessionSearch.outline(r.id);
        return { sessionId: r.id, title: r.title && r.title !== '(no title)' ? r.title : '', lastModified: r.lastModified, createdAt: r.createdAt ?? null,
          first: o?.first ? { uuid: o.first.uuid, at: o.first.at ?? null, text: o.first.text.slice(0, ROOT_TEXT_MAX) } : null, count: o?.count ?? null };
      })),
      nextBefore: rows.length > page.length ? page.at(-1).lastModified : null,
    };
  },
  // 入力欄の ↑ の呼び出し（sessions.sentMessages）: bot の会話・委譲の子を除いた会話の送信済みのメッセージ。指定の会話の分を先に
  sentMessages: async ({ sessionId, shell = false, limit = SENT_DEFAULT, offset = 0 } = {}, workspaceId = undefined) => {
    const rows = (await sessionList({ limit: 500, track: false, workspaceId })).filter((r) => !r.bot && !r.delegation && (!r.unsent || r.id === sessionId));
    const { items, nextOffset } = await sessionSearch.sentMessages({ rows, first: sessionId ?? null, shell, limit: Math.min(limit, SENT_MAX), offset, textMax: SENT_TEXT_MAX });
    return { items, nextOffset };
  },
  status: async () => ({ version: APP_VERSION, protocolVersion: P.PROTOCOL_VERSION, startedAt: SERVER_STARTED_AT, locale: { ...locale }, running: (await runningWork()).count,
    userIdleMs: lastUserActiveAt === null ? null : Math.max(0, Math.floor(Date.now() - lastUserActiveAt)) }),
  // 画面が、人の操作（入力・送信・画面の切り替え）の印を知らせる。時刻をメモリに持つだけ（保存しない）。
  // クラウドのホストを動かす側が、app.status の userIdleMs で「人が操作していない時間」を読む
  userActive: () => { lastUserActiveAt = Date.now(); return { recorded: true }; },
  // Allow for 25 s to flush renderer drafts and 10 s to acquire the update lock, plus IPC and disk writes.
  lifecycle: createDesktopLifecycleClient({ port: mainPort, version: APP_VERSION, timeoutMs: 60_000 }),
  // 外の AI の MCP の設定に貼る pleiad mcp（app.cliSetup。core/cli-launcher.mjs）
  cliSetup: () => mcpSetup({ dataDir: store.dataDir }),
  // 遅い命令・イベントループ・送信待ちの診断ログ（slow-commands.log）
  reportSlow: (entries) => slowLog.recordClientBatch(waitingTrace ? entries : entries.filter(e => e.kind !== 'waiting-card')),
  // 画面が読む作業の状態。待ちカードは waitingCards で配信する。
  runningWork: async () => screenWork(await runningWork()),
  // いま走っている作業の要約（app.running）。会話のターン・委譲の子・承認待ちの数
  // workspaceId を渡すと、ターン・委譲はそのワークスペースの会話の分だけを並べる（題を出さない）。count・waiting はこの PC 全体の数のまま
  running: async (_input = {}, workspaceId = undefined) => {
    const work = await runningWork();
    const inScope = (id) => workspaceId === undefined || (id ? sessionView.workspaceOf(id) : null) === workspaceId;
    return {
      count: work.count,
      turns: await Promise.all(work.turns.filter((turn) => inScope(turn.sessionId)).map(async (turn) => ({ sessionId: turn.sessionId ?? null, backend: turn.backend ?? null,
        title: turn.sessionId ? (await store.get(turn.sessionId).catch(() => null))?.title ?? null : null }))),
      tasks: work.tasks.filter((task) => ['queued', 'running', 'cancelling'].includes(task.status) && inScope(task.parentSessionId))
        .map((task) => ({ taskId: task.taskId, status: task.status, parentSessionId: task.parentSessionId ?? null })),
      waiting: work.permissions.filter((p) => !p.relay).length,
    };
  },
};

/** そのワークスペースに狭めた opsApp（core/ops/workspace-scope.mjs の narrow が ctx.app に重ねる）。undefined は狭めない */
const opsAppIn = (workspaceId) => workspaceId === undefined ? opsApp : {
  ...opsApp,
  searchSessions: (input) => searchSessionsIn(input, workspaceId),
  sessionRoots: (input) => opsApp.sessionRoots(input, workspaceId),
  sentMessages: (input) => opsApp.sentMessages(input, workspaceId),
  running: (input) => opsApp.running(input, workspaceId),
};

/** 変更の主体 → 記録の by・via・bySession。人間は by: 'human'（これまでの記録と同じ）、操作の一覧の agent は by: 'agent' と、どの口から・どの会話の AI か */
const changeBy = (actor) => actor?.by === 'agent'
  ? { by: 'agent', ...(actor.via ? { via: actor.via } : {}), ...(actor.sessionId ? { bySession: actor.sessionId } : {}) }
  : { by: 'human' };

/** 題の変更。setTitle コマンドと sessions.setTitle が同じ経路を通る（人間も AI も同じ store・同じイベント）。reason は reasonOf / clientReason の形 */
async function changeTitle(backend, sessionId, title, { actor, reason } = {}) {
  const who = changeBy(actor);
  if (backend.capabilities?.title && backend.setTitle) await backend.setTitle(sessionId, title);
  await store.recordChange(sessionId, { ...who, field: "title", to: title, ...reason, backend });
  if (backend.capabilities?.title && backend.setTitle) sessionView.nativeEdit(backend, sessionId, { title });
  emitGlobal({ type: "title", sessionId, title, by: who.by, ...reason });
}

/** 状態の変更。グループの根を動かすと、まとまりごと移る（中の会話も同じ状態に保つ、§4.1）。中の会話を動かしたときは、その 1 本だけが出る。移した会話の id を返す */
async function changeStatus(backend, sessionId, status, { actor, reason, alone } = {}) {
  const rows = alone ? [] : await sessionList().catch(() => []);
  const kin = rows.length && isGroupRoot(rows, sessionId) ? groupKin(rows, sessionId) : [];
  await applyStatus(backend, sessionId, status, reason, actor);
  for (const r of kin) {
    const b = getBackend(r.backend) ?? backend;
    await applyStatus(b, r.id, status, reason.reason === null ? savedReason('groupMove') : reason, actor).catch(() => {});
  }
  return kin.map((r) => r.id);
}

// 会話に関する操作（sessions.*）の本体。画面の口と同じ一覧・同じ読み方を使う
const opsSessions = {
  clientReason,
  list: () => sessionList({ limit: 500, track: false }),
  // 画面のサイドバーが読む全部の行（作業場所を許可する場所に覚える。track）
  rows: (shown) => sessionList(shown),
  // 変更の記録（会話が無ければ null）。確実な旧内部会話は既定では返さない（Issue #180。診断は includeInternal）
  history: async (id, { includeInternal = false } = {}) => {
    const owner = await internalConversationOwner(id);
    if (owner && !includeInternal) return null;
    id = owner ?? id;
    return (await resolveBackendForSession(id)) ? (await store.get(id)).history ?? [] : null;
  },
  get: async (id, { includeInternal = false } = {}) => {
    // 確実な旧内部会話は、ネイティブ id の直接指定でも返さない（Issue #180。通常の会話操作と同じ境界）。
    // 診断の明示要求では、native id をその会話の host id に直して返す
    const owner = await internalConversationOwner(id);
    if (owner && !includeInternal) return null;
    id = owner ?? id;
    const rows = await sessionList({ limit: 500, track: false, includeInternal });
    let row = sessionView.get(id);
    const side = await store.get(id).catch(() => ({}));
    if (!row) {
      // 一覧の上限より古い会話。バックエンドに直に聞く
      const backend = await resolveBackendForSession(id);
      if (!backend) return null;
      row = withWorktree(sessionRow(backend, await backend.getSession(id).catch(() => null), { ...side, id }, savedCompactionTimes.get(id)));
    }
    return { row, children: rows.filter((r) => parentIdOf(r) === id).map((r) => r.id), history: side.history ?? [] };
  },
  read: async (id, { includeInternal = false } = {}) => {
    const owner = await internalConversationOwner(id);
    if (owner && !includeInternal) return null;
    id = owner ?? id;
    const backend = await resolveBackendForSession(id);
    return backend ? (await history.loadTranscript(id, backend)).messages : null;
  },
  // 引用カード用: 発言 1 件と、その発言に付いた提示（大きい中身は印だけ。画面が /present-body で取る）。会話が無ければ null、発言が無ければ { message: null }
  messageBody: async (id, messageId) => {
    if (await internalConversationOwner(id)) return null;
    const backend = await resolveBackendForSession(id);
    if (!backend) return null;
    const { messages, presents } = await history.loadTranscript(id, backend);
    const message = messages.find((m) => m.uuid === messageId) ?? null;
    return { message, presents: presentsOfMessage(messages, presents, messageId).map(({ p, pi }) => stubPresent(p, pi)) };
  },
  setTitle: async (id, title, { actor, reason, backend } = {}) => changeTitle(await pickBackend(id, backend), id, title, { actor, reason: reasonOf(reason) }),
  setStatus: async (id, status, { actor, reason, alone, backend } = {}) => changeStatus(await pickBackend(id, backend), id, status, { actor, reason: reasonOf(reason), alone }),
  fork: (input, { actor } = {}) => forkConversation(input, actor),
  setModel: (id, model, { actor, reason, backend } = {}) => changeModel(id, model, { actor, reason: reasonOf(reason), backend }),
  childHosts: id => childHostsRecord(id),
  setChildHosts: (id, hosts, { via, actor } = {}) => changeChildHosts(id, hosts, { via, actor }),
};

/** そのワークスペースの会話だけを並べる opsSessions（narrow が ctx.sessions に重ねる）。undefined は狭めない */
const opsSessionsFor = (workspaceId) => workspaceId === undefined ? opsSessions : {
  ...opsSessions,
  list: () => sessionList({ limit: 500, track: false, workspaceId }),
  rows: (shown) => sessionList({ workspaceId, ...shown }),
};

/**
 * 会話の「子にも許可」のホストを決める（sessions.setChildHosts。AI が広げるときは承認カードを挟む）。hosts が null なら一覧の制限なしに戻す。
 * 同じ中身なら何も書かない。変えたら、誰が（人・経路）いつ決めたかを会話に残し、変更の記録にも載せる
 */
async function changeChildHosts(sessionId, hosts, { via, actor } = {}) {
  const next = hosts === null ? null : normalizeChildHosts(hosts);
  const before = await childHostsRecord(sessionId);
  const same = next === null ? before === null : before !== null && before.hosts.length === next.length && before.hosts.every((h, i) => h === next[i]);
  if (same) return { hosts: before?.hosts ?? null, changed: false };
  // 変えた主体をそのまま残す（人は human、AI は agent と、どの会話の AI か）。AI が狭めたものを人が決めたことにしない
  const who = changeBy(actor);
  const route = via ?? who.via ?? 'ui';
  await store.setSessionData(sessionId, 'childHosts', next === null ? null
    : { hosts: next, by: who.by, via: route, at: new Date().toISOString(), ...(who.bySession ? { bySession: who.bySession } : {}) });
  await store.recordChange(sessionId, { ...who, via: route, field: 'childHosts', from: before?.hosts ?? null, to: next, reason: null });
  return { hosts: next, changed: true };
}

/**
 * 分岐（fork）・引き継ぎ（sessions.new の sourceSessionId）で生まれた会話へ、元の会話の「子にも許可」の実効の一覧
 * （自分・親・委譲に載った一覧の共通部分）を写す。元に一覧が無ければ何も写さない（制限なしのまま）。読めなければ空の一覧（どこへも任せない）に倒す
 */
async function inheritChildHosts(fromId, toId, { actor, via, reason } = {}) {
  return inheritSessionChildHosts({ store, fromId, toId, who: changeBy(actor), via, reason });
}

/** 受けた子の会話の一覧を、依頼元が今送ってきた一覧との共通部分に狭める（広げない）。一覧がまだ無ければ、送られた一覧にする */
async function narrowRemoteChildHosts(sessionId, list) {
  const delegation = (await store.get(sessionId).catch(() => null))?.delegation;
  if (!delegation?.remote) return;
  const current = delegation.remote.childHosts;
  const next = Array.isArray(current) ? current.filter(h => list.includes(h)) : [...list];
  if (Array.isArray(current) && next.length === current.length) return;
  await store.setSessionData(sessionId, 'delegation', { ...delegation, remote: { ...delegation.remote, childHosts: next } }, { durable: true });
}

/** 新しい会話を作る（sessions.new。WS の newSession の中身）。まだ送っていない（unsent）下書きの会話ができる */
const sessionCreations = new Map();
const measureSessionCreation = process.env.PLEIAD_BACKENDS === 'fake' && process.env.PLEIAD_PERF_STAGE3_CONFIRMATIONS === '1';
// workspaceId: 作る会話のワークスペース（個人は null）。undefined なら、デスクトップで選んでいるワークスペース
async function createSession(args, workspaceId = undefined, actor = undefined, screen) {
  if (workspaceId === undefined) workspaceId = await desktopWorkspaceId({ wait: true });
  // 組織につないでいるかは、作るときでなく送るとき（prepareTurn・acceptWritableSend）に確かめる。
  // 画面はワークスペースを開くたびに下書きを作るので、ここで断ると開くだけで失敗の通知が出る（下書きはホストで何も動かさない）
  if (!args?.requestId) return initializeSession(args, undefined, workspaceId, actor, screen);
  const { requestId, ...input } = args;
  const fingerprint = sha256(JSON.stringify(workspaceId === null ? input : [workspaceId, input]));
  const pending = sessionCreations.get(requestId);
  if (pending) {
    if (pending.fingerprint !== fingerprint) throw new Error(t('queue.idConflict'));
    return pending.work;
  }
  const work = initializeSession(input, { requestId, fingerprint }, workspaceId, actor, screen);
  sessionCreations.set(requestId, { fingerprint, work });
  try { return await work; }
  finally { sessionCreations.delete(requestId); }
}

async function initializeSession(args, creation, workspaceId, actor = undefined, screen) {
  const timing = measureSessionCreation && creation ? [performance.now()] : null;
  assertBackendAllowed(args?.backend);
  const existing = creation && await conversationForCreation(creation.requestId);
  if (existing) {
    if (existing.creation.fingerprint !== creation.fingerprint) throw new Error(t('queue.idConflict'));
    if ((await store.get(existing.id)).creationReady) return { sessionId: existing.id };
  }
  const sourceId = args?.sourceSessionId;
  if (sourceId) await settingsWrites.get(sourceId);
  const sourceBackend = sourceId ? await resolveBackendForSession(sourceId) : null;
  if (sourceId && !sourceBackend) throw new Error(t('session.sourceNotFound'));
  const source = sourceId ? await store.get(sourceId) : null;
  const cwd = isReviewMode() ? reviewWorkDir() : typeof args?.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : os.homedir();
  const sourceCwd = source?.nextSettings?.cwd ?? source?.cwd;
  const repo = await repoDefaultKey(cwd);
  const sameRepo = sourceCwd && (sourceCwd === cwd || await repoDefaultKey(sourceCwd) === repo);
  // そのフォルダーで人が選んだ設定（フォルダーの範囲）
  const remembered = folderChoice(await store.getPrefs(), repo);
  const selected = source?.nextSettings?.backend ?? sourceBackend?.id;
  // 引き継ぎ元が対応を終えたエージェントなら、エージェントは継がない（既定へ落とす）
  const selectedBackend = sameRepo && getBackend(selected) ? selected : undefined;
  const backend = await pickBackend(null, existing?.backend ?? args?.backend ?? selectedBackend ?? (getBackend(remembered?.backend) ? remembered.backend : undefined));
  const inherit = sameRepo && source && backend.id === selectedBackend;
  const chosen = !inherit ? remembered?.rowFor(backend.id) ?? null : null;
  const model = args?.model ?? (inherit ? source.nextSettings?.model ?? source.model ?? "" : chosen?.model);
  const mode = args?.mode ?? (inherit ? source.nextSettings?.mode ?? (backend.id === sourceBackend.id ? source.mode : undefined) : chosen?.mode);
  const status = typeof args?.status === "string" ? args.status.trim() || null : null;
  // draft: 入力欄に入れておく文（「見直しを頼む」）。作るのと同時に下書きとして保存し、送らない
  const draft = args?.draft;
  if (draft !== undefined && (typeof draft !== "string" || draft.length > 2_000_000)) throw new Error(t('session.draftTooLarge'));
  const now = Date.now();
  timing?.push(performance.now());
  // 既定のタイトルは保存しない（空）。画面が今の言語で既定名を出す（web/style.css の .row-t:empty など）。過去の記録には「新しいセッション」が残っている
  const info = { title: "", cwd, tag: status, createdAt: now, lastModified: now };
  const sessionId = existing?.id ?? await createConversation(backend, {
    ...info, ...(workspaceId === null ? {} : { workspaceId }), ...(creation ? { creation } : {}),
  });
  timing?.push(performance.now());
  try {
    await store.setMeta(sessionId, { backend: backend.id, ...info, status, unsent: true });
    // 互換の接続先（決定 2・3）: 同じエージェントの引き継ぎなら元の会話の接続先（予約中ならそれ）を継ぐ。
    // それ以外は設定で「既定にする」を押した接続先（無ければ公式）。削除済みは継がない
    let endpoint = '';
    if (endpointCapable(backend)) {
      if (typeof args?.endpoint === 'string') {
        endpoint = args.endpoint;
        if (endpoint && !(await compatEndpoints.has(endpoint, backend.id))) throw new Error(t('settings.endpointNotRegistered'));
      } else {
        endpoint = inherit ? source.nextSettings?.endpoint ?? source.compatEndpoint ?? '' : chosen?.endpoint ?? await compatEndpoints.defaultFor(backend.id);
        if (endpoint && !(await compatEndpoints.has(endpoint, backend.id))) endpoint = '';
      }
    }
    if (endpoint) await store.setSessionData(sessionId, 'compatEndpoint', endpoint);
    const inheritedAccount = inherit ? source.nextSettings?.account ?? source.claudeAccount ?? '' : chosen?.account ?? await defaultAccount(backend.id);
    const chosenAccount = inheritedAccount && await accountHas(backend, inheritedAccount) ? inheritedAccount : '';
    let scopedBackend = backend;
    let connectorsBlocked = false;
    if (!endpoint && chosenAccount) {
      try { scopedBackend = await backendForAccount(backend, await accountResolve(backend, chosenAccount)); }
      catch (error) {
        // そのアカウントの claude.ai のコネクターがオンで、止める条件に当たっている。会話は作り、送ったときに
        // 止めた理由と直す入口を出す。モデルの一覧はログイン中のアカウントへ落として引かない（モデル・強さは形だけ見て持ち越す）
        if (!error?.connectorsError) throw error;
        connectorsBlocked = true;
      }
    }
    const selected = connectorsBlocked ? await sendModel(null, model, backend, endpoint) : await resolveModel(null, model, scopedBackend, cwd || undefined, endpoint);
    await store.setModel(sessionId, selected);
    const effort = args?.effort ?? (inherit ? source.nextSettings?.effort ?? source.effort : chosen?.effort);
    const resolvedEffort = connectorsBlocked
      ? String(effort ?? (await store.getPrefs()).backends?.[backend.id]?.effort ?? '')
      : await resolveEffort(null, effort, scopedBackend, selected, cwd || undefined, await endpointRow(endpoint))
        .catch(async error => {
          if (args?.effort !== undefined || inherit) throw error;
          return resolveEffort(null, '', scopedBackend, selected, cwd || undefined, await endpointRow(endpoint));
        });
    await store.setSessionData(sessionId, 'effort', resolvedEffort);
    await store.setMode(sessionId, await resolveMode(null, mode, backend));
    // 引き継ぎ元の会話の「子にも許可」の実効の一覧も継ぐ（新しい会話を挟んで一覧の外へ任せられないように）
    if (sourceId) await inheritChildHosts(sourceId, sessionId, { actor, via: 'new' });
    // 引き継ぎ元の会話で選んでいたアカウントも継ぐ（予約中ならそれを）
    // 引き継ぎ元が無ければ、そのエージェントで前回選んだアカウント（削除済み・ほかのエージェントのものなら、ログイン中のアカウントのまま）
    if (chosenAccount) await store.setSessionData(sessionId, 'claudeAccount', chosenAccount);
    // 自動で選ぶ会話として始める。選んだ値は、切ったときに戻す値として控える（選ぶのは最初のターンの prepareTurn）
    if (args?.autoPick === true) {
      await store.setSessionData(sessionId, 'autoPick', { on: true, result: null,
        manual: { backend: backend.id, model: selected, effort: resolvedEffort, account: chosenAccount, endpoint } });
    }
    await store.setSessionData(sessionId, 'worktreePending', Boolean(remembered?.worktree && !worktreeHost.worktrees.lookup(cwd)));
    const selectedSettings = Object.fromEntries(['backend', 'model', 'effort', 'mode', 'endpoint', 'account'].filter(k => args?.[k] !== undefined).map(k => [k, true]));
    if (Object.keys(selectedSettings).length) await store.setSessionData(sessionId, 'selectedSettings', selectedSettings);
    if (draft) await store.setSessionData(sessionId, "draft", { text: draft, attached: [] }, { durable: true });
    timing?.push(performance.now());
    await chromeProfiles?.startNew(sessionId);
    timing?.push(performance.now());
    if (args?.taskLink) await store.setSessionData(sessionId, 'taskLink', args.taskLink, { durable: true });
    if (creation) await store.setSessionData(sessionId, 'creationReady', true, { durable: true });
    if (!existing) screen?.created(sessionId);
  } catch (e) { await deleteUnsentConversation(sessionId); await store.removeSession(sessionId); releaseAgentConnection(sessionId); throw e; }
  const session = sessionView.get(sessionId) ?? withWorktree(sessionRow(backend, null, { ...await store.get(sessionId), id: sessionId }));
  // workspaceId: 作った会話のワークスペース（個人は null）。行がまだ一覧に載っていない作成でも、sendTo が別の所の画面へ行を渡さないために載せる
  emitGlobal({ type: "sessionsChanged", sessionId, session, workspaceId, requestId: creation?.requestId });
  if (timing) {
    timing.push(performance.now());
    const phases = ['resolveInputs', 'createRecord', 'saveSettings', 'chooseChromeProfile', 'finalizeAndBroadcast'];
    console.log('[perf-session-creation]', JSON.stringify(Object.fromEntries(phases.map((name, index) =>
      [name, timing[index + 1] - timing[index]]))));
  }
  return { sessionId };
}

/** 自動で選ぶ前に人が選んでいた値（切ったときに戻す）。予約があればそれ、無ければ今の会話の値。承認モードは含めない */
function manualPickOf(meta) {
  const next = meta.nextSettings ?? {};
  return { backend: next.backend ?? meta.backend ?? '', model: next.model ?? meta.model ?? '', effort: next.effort ?? meta.effort ?? '',
    account: next.account ?? meta.claudeAccount ?? '', endpoint: next.endpoint ?? meta.compatEndpoint ?? '' };
}

/**
 * 会話の「エージェントとモデルを自動で選ぶ」を入れる・切る（sessions.setTurnSettings の autoPick）。
 * 入れるとき: 人が選んでいた値を控える（autoPick.manual）。選ぶのは次のターンの prepareTurn。
 * 切るとき: 控えた値を、ふだんの予約（nextSettings）として戻す。承認モードは今の会話のものを保ち、戻す先のエージェントが
 * 違うときだけ、今のモードの強さを超えない近いもの（carryMode）にする。戻せなかったら（アカウントを消したなど）
 * 切ったまま断りを返し、会話の値は自動で選んだ最後のものが残る。返り値は戻した予約（無ければ null）
 */
async function setAutoPick(args) {
  const { sessionId, autoPick } = args;
  if (typeof autoPick !== 'boolean') throw new Error(t('settings.autoPickInvalid'));
  await settingsWrites.get(sessionId)?.catch(() => {});
  const meta = await store.get(sessionId);
  const current = meta ? await resolveBackendForSession(sessionId) : null;
  if (!meta || !current) throw new Error(t('session.notFound'));
  if (meta.bot || meta.delegation) throw new Error(t('settings.autoPickUnavailable'));
  if (autoPick) {
    if (!meta.autoPick?.on) await store.setSessionData(sessionId, 'autoPick', { on: true, manual: manualPickOf(meta), result: null });
    emitGlobal({ type: 'sessionsChanged', sessionId, session: sessionView.get(sessionId) });
    return null;
  }
  const manual = meta.autoPick?.manual;
  if (!meta.autoPick) return null;
  await store.setSessionData(sessionId, 'autoPick', null);
  if (!manual?.backend) return null;
  // 戻す先のエージェントが今のものと違うとき、承認モードは今の会話のモードの強さを超えない近いものにする
  // （自動で選ぶときと同じ carryMode。始まりのモード（Bypass・yolo）へ黙って広げない）。同じエージェントなら保存値のまま
  const target = manual.backend !== current.id ? getBackend(manual.backend) : null;
  const carried = target && meta.mode ? carryMode({ fromModes: current.modes(), fromMode: meta.mode, toModes: target.modes() }) : null;
  const restored = await reserveTurnSettings({ sessionId, ...manual, ...(carried ? { mode: carried } : {}), keepPrefs: true });
  emitGlobal({ type: 'sessionsChanged', sessionId, session: sessionView.get(sessionId) });
  return restored;
}

/** 次のターンの設定を予約する（sessions.setTurnSettings。WS の setTurnSettings の中身）。予約は nextSettings。返り値は予約（取り消しは null） */
async function reserveTurnSettings(args, { delegated = false, limitSwitch = false } = {}) {
  assertBackendAllowed(args?.backend);
  const { sessionId, cwd: requestedCwd, cancel } = args ?? {};
  const explicit = { ...args };
  if (!sessionId) throw new Error(t('session.required'));
  if (args.autoPick !== undefined) return setAutoPick(args);
  // 自動圧縮の線（コンテキスト）は予約を通さず、会話に直接書く（次のターンの頭で読む）。ほかの設定と一緒に来たら、残りを予約へ回す
  if (args.contextLimit !== undefined) {
    const { contextLimit, ...rest } = args;
    if (contextLimit !== null && !validContextLimit(contextLimit)) throw new Error(t('settings.contextLimitInvalid'));
    await settingsWrites.get(sessionId)?.catch(() => {});
    const meta = await store.get(sessionId);
    if (!meta) throw new Error(t('session.notFound'));
    await store.setSessionData(sessionId, 'contextLimit', contextLimit, { durable: true });
    // 開いている画面へ（一覧の行は予約の通知で更新するので、同じ通知に載せる）
    emitGlobal({ type: 'nextSettings', sessionId, nextSettings: meta.nextSettings ?? null, contextLimit });
    if (Object.keys(rest).every(key => key === 'sessionId')) return meta.nextSettings ?? null;
    return reserveTurnSettings(rest, { delegated, limitSwitch });
  }
  if (forking.has(sessionId) || switching.has(sessionId) && !runtime.turns.has(sessionId) && !preparingSends.has(sessionId)) throw new Error(t('session.preparingSettings'));
  const work = (settingsWrites.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const source = refuseRetired(await resolveBackendForSession(sessionId));
    if (!source) throw new Error(t('session.notFound'));
    const current = { ...(await store.get(sessionId)) };
    if (limitSwitch && current.nextSettings) return null;
    const manual = { ...(current.selectedSettings ?? {}) };
    let pendingWorktree = current.worktreePending ?? false;
    let { backend: targetId, model, mode, account, endpoint } = args;
    // bot の会話の設定（エージェント・モデル・エフォート・承認モード・アカウント・接続先・worktree）は bot の定義で決まる。未送信でも作業場所の変更で人の既定を上書きしない
    if (!cancel && current.unsent && !current.bot && requestedCwd && await repoDefaultKey(requestedCwd) !== await repoDefaultKey(current.nextSettings?.cwd ?? current.cwd)) {
      const remembered = await repoDefaultFor(requestedCwd);
      const preferred = getBackend(remembered?.backend) ? remembered.backend : (await pickBackend(null)).id;
      if (!manual.backend && targetId === undefined) targetId = preferred;
      const bid = targetId ?? current.nextSettings?.backend ?? source.id;
      const scoped = remembered?.rowFor(bid) ?? null;
      // 全体の既定はそのエージェントの分だけ（resolveMode・resolveModel と同じ）。最上位の値（前の版の形）は別のエージェントのものでありうる
      const prefs = await store.getPrefs();
      const global = (prefs.backends ? prefs.backends[bid] : prefs) ?? {};
      if (!manual.model && model === undefined) model = scoped?.model ?? global.model ?? '';
      if (!manual.effort && args.effort === undefined) args = { ...args, effort: scoped?.effort ?? global.effort ?? '' };
      if (!manual.mode && mode === undefined) mode = scoped?.mode ?? global.mode;
      if (!manual.account && account === undefined) account = scoped?.account ?? await defaultAccount(bid);
      if (!manual.endpoint && endpoint === undefined) endpoint = scoped?.endpoint ?? await compatEndpoints.defaultFor(bid);
      pendingWorktree = Boolean(!manual.worktree && remembered?.worktree && !worktreeHost.worktrees.lookup(requestedCwd));
    }
    if (args.worktreePending === false || requestedCwd && worktreeHost.worktrees.lookup(requestedCwd)) pendingWorktree = false;
    // 予約の行き先が今は無いエージェント（対応を終えた procway など）なら、予約は無かったものとして扱う（取り消し・選び直しができるように）
    if (current.nextSettings?.backend && !getBackend(current.nextSettings.backend)) current.nextSettings = null;
    let target = getBackend(targetId ?? current.nextSettings?.backend ?? source.id);
    if (!target) throw new Error(t('agents.notFound'));
    // 場所を替えて引いた記録・既定の承認モードが替えた先に無ければ、替えた先の既定にする（送れなくしない）。手で選んだものは断る
    if (!cancel && explicit.mode === undefined && mode !== undefined && !target.modes()[mode]) mode = await resolveMode(null, undefined, target);
    const selectedMode = mode ?? (target.id === (current.nextSettings?.backend ?? source.id)
      ? current.nextSettings?.mode : target.id !== source.id ? await resolveMode(null, undefined, target) : undefined);
    if (!cancel && selectedMode !== undefined && !target.modes()[selectedMode]) throw new Error(t('settings.modeUnavailable'));
    const settingsCwd = requestedCwd || current.nextSettings?.cwd || current.cwd;
    // 互換の接続先（'' = 公式）。エージェントを変えたら、変えた先の既定（設定で「既定にする」を押したもの。無ければ公式）。
    // 元のエージェントへ戻したら、この会話の今の接続先に戻る
    if (endpoint !== undefined && typeof endpoint !== 'string') throw new Error(t('settings.endpointInvalid'));
    const previousSelection = current.nextSettings?.backend ?? source.id;
    const currentEndpoint = current.compatEndpoint ?? '';
    const previousEndpoint = current.nextSettings?.endpoint ?? currentEndpoint;
    let selectedEndpoint = !endpointCapable(target) ? ''
      : endpoint ?? (target.id === previousSelection ? previousEndpoint : target.id === source.id ? currentEndpoint : await compatEndpoints.defaultFor(target.id));
    if (!cancel && endpoint && !(await compatEndpoints.has(endpoint, target.id))) throw new Error(t('settings.endpointNotRegistered'));
    const previousBackend = current.nextSettings?.backend ?? source.id;
    // アカウント（'' = ログイン中のアカウント）。モデルと同じく次のターンから効く。
    // エージェントを替えたとき、今のアカウントが替えた先のものでなければ、替えた先のログイン中のアカウントにする
    if (account !== undefined && typeof account !== 'string') throw new Error(t('settings.accountInvalid'));
    const carried = current.nextSettings?.account ?? current.claudeAccount ?? '';
    const selectedAccount = account ?? (target.id === previousBackend || !carried || await accountHas(target, carried) ? carried : '');
    if (!cancel && account && !(await accountHas(target, account))) throw new Error(t('settings.accountNotRegistered'));
    if (!cancel && !selectedEndpoint && selectedAccount) target = await backendForAccount(target, await accountResolve(target, selectedAccount));
    // 接続先を変えたらモデルは接続先の既定（メインのモデル）に戻す（公式のモデル名を互換の先へ送らない）
    let selectedModel = model ?? (target.id === previousSelection && selectedEndpoint === previousEndpoint ? current.nextSettings?.model ?? current.model ?? "" : "");
    // 承認モードと同じく、場所を替えて引いたモデルが使えなければ既定（''）にする
    if (!cancel && !delegated && explicit.model === undefined && model !== undefined && !await validModel(target, selectedModel, settingsCwd, selectedEndpoint)) selectedModel = '';
    if (!cancel && !(delegated ? selectedModel === '' || isModelId(selectedModel) : await validModel(target, selectedModel, settingsCwd, selectedEndpoint))) throw new Error(t('settings.modelUnavailable'));
    const selectedEndpointRow = await endpointRow(selectedEndpoint);
    const previousEffort = target.id === previousBackend ? current.nextSettings?.effort ?? current.effort ?? ''
      : target.id === source.id ? current.effort ?? '' : (await store.getPrefs()).backends?.[target.id]?.effort ?? '';
    const choices = cancel ? { '': {} } : await effortOptions(target, selectedModel, settingsCwd, selectedEndpointRow);
    if (!explicit.effort && args.effort !== undefined && !Object.hasOwn(choices, args.effort)) args = { ...args, effort: '' };
    const selectedEffort = cancel ? '' : args.effort !== undefined
      ? await validateEffort(target, args.effort, selectedModel, settingsCwd, selectedEndpointRow, { allowUnlistedModel: delegated })
      : Object.hasOwn(choices, previousEffort) ? previousEffort : '';
    let selectedCwd = current.nextSettings?.cwd;
    if (!cancel && requestedCwd !== undefined) {
      if (typeof requestedCwd !== "string" || !requestedCwd.trim() || requestedCwd.length > 8192) throw new Error(t('cwd.required'));
      selectedCwd = (await resolveCwd(null, path.resolve(requestedCwd.trim()), source)).cwd;
      const info = await source.getSession(sessionId);
      const own = (current.history ?? []).some(h => h?.field === "cwd") ? current.cwd ?? info?.cwd : info?.cwd ?? current.cwd;
      if (own && path.resolve(own) === selectedCwd) selectedCwd = undefined;
    }
    // 検証の間に送信が設定を効かせることがあるので、保存は直前の会話の値と比べる。
    const latest = await store.get(sessionId);
    const latestBackend = latest.backend ?? source.id;
    const accountChanged = selectedAccount !== (latest.claudeAccount ?? '');
    const endpointChanged = selectedEndpoint !== (latest.compatEndpoint ?? '');
    if (selectedCwd && latest.cwd && path.resolve(latest.cwd) === path.resolve(selectedCwd)) selectedCwd = undefined;
    // A pending send can still apply its captured settings. Keep an explicit
    // selection if the send can change the current settings. A live change may
    // already be applied while its message is still queued for delivery.
    const hasPendingChange = latest.outbox?.some(item => {
      const snapshot = item.args.settings;
      return snapshot && item.status === 'queued' && (
        settingsDiff({ ...latest, backend: latestBackend }, snapshot).length > 0
        || snapshot.account !== (latest.claudeAccount ?? '') || snapshot.endpoint !== (latest.compatEndpoint ?? '')
        || snapshot.worktreePending || Boolean(snapshot.cwd && (!latest.cwd || path.resolve(snapshot.cwd) !== path.resolve(latest.cwd)))
      );
    });
    const preserveChoice = hasPendingChange && ['backend', 'model', 'effort', 'mode', 'cwd', 'account', 'endpoint'].some(key => explicit[key] !== undefined);
    const next = cancel || (!preserveChoice && latestBackend === target.id && (latest.model ?? "") === selectedModel && (selectedMode === undefined || selectedMode === latest.mode) && (latest.effort ?? "") === selectedEffort && !selectedCwd && !accountChanged && !endpointChanged)
      ? null : { backend: target.id, model: selectedModel, effort: selectedEffort, ...(selectedMode !== undefined ? { mode: selectedMode } : {}), ...(selectedCwd || preserveChoice && requestedCwd ? { cwd: selectedCwd ?? path.resolve(requestedCwd) } : {}), ...(accountChanged || preserveChoice && account !== undefined ? { account: selectedAccount } : {}), ...(endpointChanged || preserveChoice && endpoint !== undefined ? { endpoint: selectedEndpoint } : {}) };
    await store.setSessionData(sessionId, "nextSettings", next, { durable: true });
    if (current.unsent && pendingWorktree !== current.worktreePending) await store.setSessionData(sessionId, 'worktreePending', pendingWorktree);
    if (current.unsent) {
      for (const key of ['backend', 'model', 'effort', 'mode', 'account', 'endpoint']) if (explicit[key] !== undefined) manual[key] = true;
      if (explicit.worktreePending === false) manual.worktree = true;
      if (Object.keys(manual).length) await store.setSessionData(sessionId, 'selectedSettings', manual);
    }
    // 取り消した・別の場所に替えた予約が worktree なら、使っていなければ片付ける
    if (current.nextSettings?.cwd && current.nextSettings.cwd !== next?.cwd) settleWorktreeAt(current.nextSettings.cwd).catch(() => {});
    // keepPrefs: 依頼元の AI が子の設定を替えるとき（applyTaskSettings）。人の既定には覚えない
    if (!cancel && !args.keepPrefs) {
      if (explicit.backend !== undefined) await savePref("backend", target.id);
      // 互換の接続先のモデル・段は公式の既定（prefs）に覚えない。接続先の既定は設定の「既定にする」だけで決まる（決定 2）
      if (args.rememberEffort && !selectedEndpoint) await savePref("effort", selectedEffort, target.id);
      if (args.rememberModel && !selectedEndpoint) await savePref("model", selectedModel, target.id);
      if (args.rememberMode && selectedMode !== undefined) await savePref("mode", selectedMode, target.id);
      // 接続先（アカウントも）の既定は設定のカードの［既定にする］だけで決まる。入力欄で選んだ接続先は覚えない
    }
    emitGlobal({ type: "nextSettings", sessionId, nextSettings: next, worktreePending: Boolean(current.unsent && pendingWorktree) });
    notifyFree(sessionId);   // 予約を取り消した・替えた（canSteerNotice が変わる）のを、渡せずに待っている知らせへ
    return next;
  });
  settingsWrites.set(sessionId, work);
  try { return await work; }
  finally { if (settingsWrites.get(sessionId) === work) settingsWrites.delete(sessionId); }
}

/** 送っていない会話を消す（sessions.deleteUnsent。WS の deleteUnsentSession の中身） */
async function deleteUnsentSessionOf(args) {
  const { sessionId } = args ?? {};
  if (!sessionId || switching.has(sessionId) || forking.has(sessionId) || runtime.turns.has(sessionId)
      || (await outbox.list(sessionId)).some(m => !['sent', 'cancelled'].includes(m.status))
      || schedule.list().some(row => row.sessionId === sessionId && row.kind === 'send')) throw new Error(t('session.cannotDeleteBusy'));
  markSwitching(sessionId, 'deleting');
  try {
    if (!(await store.get(sessionId)).unsent) throw new Error(t('session.onlyUnsentDeletable'));
    compactionScheduler.cancel(sessionId);
    queuedCompactions.delete(sessionId);
    shellRuns.stopSession(sessionId);
    await deleteUnsentConversation(sessionId);
    await store.removeSession(sessionId);
    releaseAgentConnection(sessionId);
    settleWorktreesOf(sessionId).catch(() => {});
    emitGlobal({ type: "sessionsChanged", sessionId: null, deleted: sessionId });
    return "deleted";
  } finally { unmarkSwitching(sessionId); notifyFree(sessionId); completionNotices.changed(sessionId); }
}

/**
 * 会話を消せないなら、理由（code: CANNOT_DELETE）を投げる（sessions.delete の承認カードの前と、消す直前）。
 * 断るのは、走っている・準備中（切り替え・分岐）・承認や質問を待っている（ターンの終わった後も残る待ち outlivesTurn は断らず、消す時に片付ける）・裏の作業（Codex のバックグラウンド端末・シェルの行）がある・
 * 委譲の子として終わっていない・委譲した子が終わっていない（完了の通知がまだ届いていないものを含む）・送信待ちや送信予定がある会話と、bot の会話
 */
const deleteRefusal = (message) => Object.assign(new Error(message), { code: 'CANNOT_DELETE' });
async function refuseDelete(sessionId, { bot = false, discardQueued = false } = {}) {
  if (!sessionId) throw new Error(t('session.required'));
  const meta = await store.get(sessionId);
  // bot の会話は Channels のスレッド・DM・ルーティンが持つ（一覧にも出ない）。隠れた会話は host.deleteHidden が片付ける
  if (meta.bot && !bot) throw deleteRefusal(t('session.deleteBot'));
  if (sessionBusy(sessionId) || [...runtime.waiting.values()].some(w => w.payload?.sessionId === sessionId && !(w.outlivesTurn && w.origin === sessionId && !blocksTurn(w)))
      || runtime.background.get(sessionId)?.tasks?.length || shellRuns.runningIn(sessionId) || shellBridge.running(sessionId)
      || (agentTasks?.running() ?? []).some(r => r.sessionId === sessionId)) throw deleteRefusal(t('session.deleteBusy'));
  if ((agentTasks?.running() ?? []).some(r => r.parentSessionId === sessionId)) throw deleteRefusal(t('session.deleteChildren'));
  if (!discardQueued && ((await outbox.list(sessionId)).some(m => !['sent', 'cancelled'].includes(m.status))
      || schedule.list().some(row => (row.sessionId === sessionId && row.kind === 'send') || (meta.bot && row.kind === 'post' && row.channelId === meta.bot.channelId && row.threadId === meta.bot.threadId)))) throw deleteRefusal(t('session.deleteQueued'));
}

/**
 * 会話を消す（sessions.delete。WS の deleteSession の中身。送った会話も）。消すのは Pleiad の記録だけで、
 * ネイティブの会話（Claude の transcript・Codex の rollout・Antigravity の控え）は消さない（バックエンドの deleteSession は呼ばない）。
 * 一緒に消す: sidecar（DB の sessions・session_fields・context_entry_refs）・会話の記録（索引・本文・引き継ぎの写し）・提示の記録（presents）・
 * 撮影（computer use）・内蔵ブラウザーの設定・自動圧縮と上限の再開の予約・設定の変更の承認の結果・まだ知らせていない完了。
 * 残す: 会話に結び付いた worktree（ユーザーの変更が入っている。worktree の画面から扱う）・使用量の記録・委譲のタスクの記録（履歴）・
 * 添付のファイル（uploads。ネイティブの会話と分岐した会話がパスで指している）
 */
async function deleteSessionOf(sessionId, options) {
  await refuseDelete(sessionId, options);
  const backend = await resolveBackendForSession(sessionId);
  if (!backend && !options?.bot) throw new Error(t('session.notFound'));
  // 上の確かめの間（await）に始まったターン・準備は、ここで同期に見直してから押さえる（switching の間は送信も準備も始まらない）
  if (sessionBusy(sessionId)) throw deleteRefusal(t('session.deleteBusy'));
  markSwitching(sessionId, 'deleting');
  let deleted = false;
  try {
    settleOutlivingWaits(sessionId);   // ターンの終わった後も残る待ち。普通の待ちは上の sessionBusy で無い
    compactionScheduler.cancel(sessionId);
    queuedCompactions.delete(sessionId);
    shellRuns.stopSession(sessionId);
    try { await chromeWindowCloser?.forget(sessionId); } // 保存中の静止画も待ち、会話の記録を消した後に増やさない
    catch (error) { console.error('  消す会話の Chrome のウィンドウを閉じられない:', String(error?.message ?? error)); }
    await deleteConversation(sessionId, backend?.id);
    if (options?.bot) sessionTodos.removeSession(sessionId);
    await store.removeSession(sessionId);
    deleted = true;
    completionNotices.forget(sessionId);
    shellEndPending.delete(sessionId);   // 渡せずに待っているジョブの終わりの知らせも、会話と一緒に諦める
    notifyFree(sessionId);
    sessionCommands?.forget(sessionId);
    pushNotifier.viewed(sessionId);
    void inboxSources.sessionRemoved(sessionId);
    releaseAgentConnection(sessionId);
    pageWatch.removeSession(sessionId);   // ファイルの変化の見張りの登録（page:changed）も消す
    pageTranscripts.delete(sessionId);
    vizSourceIndex.delete(sessionId);
    sessionSearch.remove(sessionId);   // 検索の索引の行
    lastConversations.forget(sessionId);   // ワークスペースごとの「前の会話」からも外す
    const cleanups = [
      history.forgetPresents(sessionId),
      computerShots.removeSession(sessionId),
      forgetBrowserEnvironment({ bridge: agentBrowserEndpoints, dataDir: store.dataDir, sessionId, busy: agentBrowserBusy }),
      Promise.resolve().then(() => chromeHandoffs?.forget(sessionId)),
      Promise.resolve().then(() => chromeRelay?.forget(sessionId)),
      Promise.resolve().then(() => chromeProfiles?.forget(sessionId)),
      settingApprovals?.forget(sessionId),
    ];
    for (const r of await Promise.allSettled(cleanups)) {
      if (r.status === 'rejected') console.error('  消した会話の記録の片付けに失敗:', String(r.reason?.message ?? r.reason));
    }
    emitGlobal({ type: "sessionsChanged", sessionId: null, deleted: sessionId });
    return "deleted";
  } finally {
    if (!deleted) chromeWindowCloser?.revive(sessionId);
    unmarkSwitching(sessionId); notifyFree(sessionId);
    if (!deleted) completionNotices.changed(sessionId);
  }
}

/** 圧縮を走らせるエージェント（切り替えの予約があれば次のターンのエージェント。compact は runTurn 経由で予約が効く） */
async function compactionBackend(sessionId) {
  const reserved = sessionId ? (await store.get(sessionId).catch(() => null))?.nextSettings?.backend : null;
  if (reserved && getBackend(reserved)) return getBackend(reserved);
  return sessionId ? resolveBackendForSession(sessionId) : null;
}

/** 会話の圧縮を頼む（sessions.compact。WS の compactConversation の中身） */
/**
 * 前の起動で走っていた圧縮のターン（印が残っている会話）を、もう一度頼む。
 * 圧縮は冪等なので、付け直すより中断してやり直す方が安い。中断の記録（interrupted）は recoverInterruptedTurns が残している
 */
async function redoInterruptedCompactions(resuming = new Set()) {
  const rows = Object.entries(await store.getAll()).filter(([, meta]) => meta?.compacting && !meta.deletedBot);
  for (const [id, meta] of rows) {
    if (resuming.has(id)) continue;
    const trigger = typeof meta.compacting?.trigger === 'string' ? meta.compacting.trigger : 'auto';
    console.log(`  前の起動で終わらなかった圧縮をやり直す（${id}、${trigger}）`);
    compactConversation(id, trigger).catch(async err => {
      await compactionStartFailed(id, trigger, err);
      await store.setMeta(id, { compacting: null }).catch(() => {});
      console.error(`  圧縮をやり直せませんでした（${id}）:`, String(err?.message ?? err));
    });
  }
}

async function requestCompaction(args) { return withWritableSession(args?.sessionId, () => requestWritableCompaction(args)); }
async function requestWritableCompaction(args) {
  const sessionId = args?.sessionId;
  compactionScheduler.cancel(sessionId);
  const backend = await compactionBackend(sessionId);
  if (!backend) throw new Error(t('session.notFound'));
  if (!backend.capabilities?.compact) throw Object.assign(new Error(t('compaction.unsupported')), { code: 'UNSUPPORTED' });
  const queued = sessionBusy(sessionId);
  void compactConversation(sessionId, 'manual', { actor: args?.actor }).catch(err => compactionStartFailed(sessionId, 'manual', err));
  return { status: queued ? 'queued' : 'started' };
}

/** 予約・待ちの圧縮を取り消す（sessions.cancelCompaction） */
async function cancelRequestedCompaction(args) {
  const sessionId = args?.sessionId;
  compactionScheduler.cancel(sessionId);
  queuedCompactions.delete(sessionId);
  return { cancelled: true };
}

/** 会話ごとの自動圧縮の切り替え（sessions.setAutoCompaction） */
async function setConversationAutoCompactionOf(args) {
  const sessionId = args?.sessionId;
  const off = args?.off;
  if (typeof off !== 'boolean') throw new Error(t('compaction.invalidSetting'));
  if (!sessionId) throw new Error(t('session.notFound'));
  if (off) compactionScheduler.cancel(sessionId);
  const backend = await resolveBackendForSession(sessionId);
  if (!backend) throw new Error(t('session.notFound'));
  // 有効にする向きだけ能力を見る（止めるのはいつでも効く）。圧縮できないエージェントで入れても何も起きない
  if (!off && !(await compactionBackend(sessionId))?.capabilities?.compact)
    throw Object.assign(new Error(t('compaction.autoUnsupported')), { code: 'UNSUPPORTED' });
  await store.setSessionData(sessionId, 'autoCompactionOff', off);
  emitGlobal({ type: 'conversationAutoCompaction', sessionId, off });
  return { off };
}

/** 会話の題を考えてもらう（sessions.suggestTitle。WS の suggestTitle の中身）。会話は変えない */
async function suggestTitleOf(args) { return withWritableSession(args?.sessionId, () => suggestWritableTitleOf(args)); }
async function suggestWritableTitleOf(args) {
  const { sessionId } = args ?? {};
  if (!sessionId) throw new Error(t('session.required'));
  const backend = await resolveBackendForSession(sessionId);
  if (!backend) throw new Error(t('agents.notFound'));
  // アカウントを引けない会話（消した・トークンが無い）は、内部呼出しの印が外れている（accountUnavailableBackend）。「対応していない」と取り違えさせず、引けなかった理由で断る
  if (backend.accountError) throw new Error(t('title.failed', { error: String(backend.accountError?.message ?? backend.accountError) }));
  // 題を付けるには内部呼出しを分離して呼べる印が要る（Issue #180。呼べないなら通常の会話へは逃げない）
  if (!capabilityValue(backend.capabilities?.internalCall) || typeof backend.internalTurn !== 'function')
    throw Object.assign(new Error(t('title.unsupported')), { code: 'UNSUPPORTED' });
  const { messages } = await history.loadTranscript(sessionId, backend);
  // タイトルは会話の言語で作る（渡す見出しもその言語）
  const lng = await ensureAgentLocale(sessionId);
  const gist = messages
    .filter((m) => m.text)
    .slice(0, 6)
    .map((m) => m.role === "user" ? agentT(lng, 'title.request', { text: textForTitleModel(m.text).slice(0, 600) }) : agentT(lng, 'title.response', { text: m.text.slice(0, 600) }))
    .join(NL + NL);
  if (!gist) throw new Error(t('title.noContent'));

  let title = "";
  let endpoint = null;
  try {
    // タイトル生成もその会話で選んだアカウント・接続先で回す。使えないなら別のところへ落とさない
    const saved = await store.get(sessionId);
    if (saved.compatEndpoint) {
      endpoint = endpointCapable(backend) ? await compatEndpoints.resolve(saved.compatEndpoint, backend.id) : null;
      // 候補生成と同じ: 接続先を指定されているのに解決できないなら、既定の接続先へ黙って戻さない
      if (!endpoint) throw Object.assign(new Error(t('title.unsupported')), { code: 'UNSUPPORTED' });
    }
    // 題の指示はバックエンドが持つ（サーバーにエージェントごとの分岐を置かない）。無ければ共通の文。
    // Codex の exported backend は method を Promise で返すので、必ず解決してから連結する
    const prompt = typeof backend.titlePrompt === 'function' ? await backend.titlePrompt(lng) : agentT(lng, 'title.internal');
    // 共通の内部呼出し（Issue #180。usage は internalTask 欄付きで記録。kind 'title'）。外側の返りは従来どおり文字列
    const out = await internalCalls.call({ kind: 'title', backend, prompt: prompt + NL + NL + gist, locale: lng,
      ...backend.internalCallSettings?.(saved),
      endpoint: endpoint ?? undefined, accountId: endpoint ? undefined : (saved.claudeAccount ?? ''),
      billing: await conversationBilling(conversationWorkspaceLookup, sessionId, { bot: Boolean(saved.bot), internal: true, purpose: 'title' }),
      // 構造化出力を持つバックエンド（Claude）は {title} の JSON で返す。持たないものは文の指示のまま受け、下の整形で題の行を選ぶ
      schema: TITLE_SCHEMA });
    if (out?.aborted) throw new Error('aborted');
    title = String(out?.text ?? "");
  } catch (err) {
    if (err?.code === INTERNAL_UNAVAILABLE) throw Object.assign(new Error(t('title.unsupported')), { code: 'UNSUPPORTED' });
    if (err?.code === 'UNSUPPORTED') throw err;
    throw new Error(t('title.failed', { error: redactSecret(err?.message ?? err, endpoint?.key) }));
  }

  // JSON なら title を、文なら前置き・見出し・注釈の行を外した題の行を選ぶ（前後の鉤括弧・クオートも落とす。core/title-pick.mjs）
  title = parseTitleReply(title);
  if (!title) throw new Error(t('title.empty'));
  return { title };
}

/** 状態のグループの名前を替える（statuses.rename。WS の renameStatus の中身）。そのワークスペースの会話・スレッドだけを移し、変更の記録を残す */
async function renameStatusGroup(args, actor, workspaceId = null) {
  const { from, to, record = true } = args ?? {};
  if (typeof from !== "string" || !from) throw new Error(t('statuses.renameFromRequired'));
  const next = typeof to === "string" ? to.trim() : "";
  // 件数で切らない（500 件より古い会話の状態も外す・移す）。sidecar の行は sessionList が全部足し、tag の側は everyTag で全部読む
  const hit = (await sessionList({ limit: 500, track: false, everyTag: true, workspaceId })).filter((x) => (x.status ?? "") === from);
  const channels = botHost?.opsDeps().channels;
  // 一時チャットのスレッドだけ（チャンネルのスレッドの状態はチャンネルごとの別の組で、会話の状態とは混ぜない）
  const threadRows = (await (channels?.threads.withChatStatus ?? channels?.threads.list)?.().catch(() => [])) ?? [];
  const threadWorkspace = new Map();
  const workspaceOfChannel = async (channelId) => {
    if (!threadWorkspace.has(channelId)) {
      threadWorkspace.set(channelId, await channels.workspaceOf(channelId).then((v) => v ?? null, () => null));
    }
    return threadWorkspace.get(channelId);
  };
  const threadHits = [];
  for (const th of threadRows) {
    if (th.status === from && (await workspaceOfChannel(th.channelId)) === storedWorkspace(workspaceId)) threadHits.push(th);
  }
  const total = hit.length + threadHits.length;
  let done = 0;
  for (const x of hit) {
    const backend = getBackend(x.backend);
    const nativeSaved = backend?.capabilities?.tag && backend.setTag
      && await backend.setTag(x.id, next || null).then(() => true, () => false);
    await store.recordChange(x.id, {
      ...changeBy(actor), field: "status", from, to: next || null, backend,
      ...(next ? savedReason('renameStatus', { to: next }) : savedReason('deleteGroup')),
    });
    if (nativeSaved) sessionView.nativeEdit(backend, x.id, { tag: next || null });
    emitGlobal({ type: 'statusProgress', from, to: next, done: ++done, total, workspaceId });
  }
  // チャンネルのスレッドの状態（channels.setThreadStatus）も statuses.list で数えるので一緒に移す。
  // 書けなかったスレッドは数えず、1 件でも残れば旧名の器を残して failed を返す（会話側の失敗で途中で止まる動きとそろえる）
  let failed = 0;
  for (const th of threadHits) {
    const saved = await channels.threads.update(th.channelId, th.threadId, { status: next || null }).then(() => true, () => false);
    if (!saved) { failed += 1; continue; }
    emitGlobal({ type: 'statusProgress', from, to: next, done: ++done, total, workspaceId });
  }
  if (!failed) {
    // statuses.json の器（アイコン・作った時刻）も一緒に移す。削除なら捨てる（空のグループはこれで消える）
    await store.moveStatus(from, next || null, workspaceId);
    // 複数のホストの画面が、届かなかったホストの旧名を直すための記録（人の操作だけ。修復からの呼び出しは残さない）。残せなくても改名は成り立つ
    if (record !== false) {
      await store.recordStatusRename({ from, to: next || null, by: changeBy(actor).by, workspaceId }).catch(() => null);
    }
  }
  emitGlobal({ type: "status", sessionId: null, status: next, by: changeBy(actor).by, bulk: done, workspaceId,
         ...(next ? savedReason('renamedGroup', { from, to: next }) : savedReason('deletedGroup', { from })) });
  return { moved: done, ...(failed ? { failed } : {}) };
}

/** 設定の「使用量」の 1 エージェント分（delegation.usage。WS の providerUsage の中身） */
async function providerUsageOf(args, { force = false } = {}) {
  const backend = getBackend(args?.backend);
  if (!backend) throw new Error(t('agents.notFound'));
  return readProviderUsage(backend, {
    read: () => args?.snapshot && !force ? quotaStore.get(backend.id) ?? providerQuota(backend) : providerQuota(backend, { force }),
    latest: () => quotaStore.get(backend.id), summary: () => usageStore.summary(backend.id),
    held: () => heldSlots(backend.id),
  });
}

/**
 * 会話へ発言を送る（送信待ちに積む）。画面の送信（WS の sendMessage）と、別の会話からの送信（sessions.send）が同じ経路を通る。
 * 走っている会話では送信待ちのまま順番を待つ（途中送信できるエージェントは渡す）。rewind は画面だけ（同じ会話の中で発言の手前まで巻き戻す）
 */
async function acceptMessage(sessionId, messageId, args, options) { return withWritableSession(sessionId, () => acceptWritableMessage(sessionId, messageId, args, options)); }
async function acceptWritableMessage(sessionId, messageId, args, { rewind } = {}) {
  compactionScheduler.cancel(sessionId);
  if (rewind) {
    await requireWorkspaceHost(await conversationWorkspaceId(sessionId));
    // 巻き戻しと受け付けは 1 つの操作。受け付けられない送信（同じ id の別の中身・送信待ちが満杯）は、履歴を変える前に断る。
    // 受け付け済みの再送（応答が届かず送り直した同じ messageId）は、巻き戻し直さない（もう巻き戻してある）
    if (await outbox.check(sessionId, messageId, args) === 'accepted') return outbox.accept(sessionId, messageId, args);
    const rewound = await rewindConversation({ sessionId, beforeMessageId: rewind.beforeMessageId, stopRunning: rewind.stopRunning === true });
    return { ...(await outbox.accept(sessionId, messageId, args)), rewind: rewound };
  }
  return acceptWritableSend(sessionId, messageId, args);
}

// 別の会話の AI が送った発言の印（sessions.send）。本文のハッシュと送り手を会話に残し、履歴が「<送り手> があなたの代わりに送信」で描く
// （完了通知の taskNotices と同じ見分け方）。古いものから捨てる
const RELAYED_KEEP = 500;
async function recordRelayed(sessionId, prompt, sentBy) {
  const hash = crypto.createHash('sha256').update(prompt).digest('hex');
  const kept = ((await store.get(sessionId)).relayed ?? []).filter(r => r.hash !== hash);
  await store.setSessionData(sessionId, 'relayed', [...kept, { hash, sentBy: publicSender(sentBy) }].slice(-RELAYED_KEEP));
}
// 委譲の子の会話へ「実際に渡った」発言の台帳（sidecar deliveries）。人が直接送った発言（by: human）と、依頼元の AI の追加の指示
// （by: ai。pleiad_task_send）を、渡った順に { id, by, hash, at, nativeId? } で残す。履歴（core/history.mjs の prepareMessages）が
// 同じ本文の発言を台帳と突き合わせて「あなた」の名札を付ける（本文のハッシュだけで決めると、同じ文面の AI の指示まで「あなた」になる）。
// 人からの指示（完了通知の「これまでの出来事」に中身と添付の数を載せる）も、ここで初めて載った id だけを 1 回ずつ記録する
// （受け付けた時ではなく渡った時。取り消した送信待ちは数えない。同じ messageId の送り直しは台帳に既にあるので数えない）。
// 古いものから捨てる（DELIVERY_KEEP 件）。書けなかったときは送信そのものは止めず、ログに残す
const DELIVERY_KEEP = 500;
const deliveryChains = new Map();
const sha256 = text => crypto.createHash('sha256').update(String(text ?? '')).digest('hex');
function recordDelivery(sessionId, { id, by, text, attachments = 0, nativeId = null }) {
  const run = async () => {
    try {
      if (!sessionId || !id || !agentTasks.isChild(sessionId)) return false;
      const ledger = [...((await store.get(sessionId)).deliveries ?? [])];
      const known = ledger.find(e => e.id === id);
      if (known) {
        // 先に「渡った」と控えた後で合図が nativeId を運んできた分は、同じ行へ足す（数え直さない）
        if (nativeId && !known.nativeId) { known.nativeId = nativeId; await store.setSessionData(sessionId, 'deliveries', ledger); }
        return false;
      }
      ledger.push({ id, by, hash: sha256(text), at: Date.now(), ...(nativeId ? { nativeId } : {}) });
      await store.setSessionData(sessionId, 'deliveries', ledger.slice(-DELIVERY_KEEP));
      // 人の指示は中身と添付の数も、依頼元へ届ける出来事に残す（agent-tasks が伏せて 300 字に切る）
      if (by === 'human') await agentTasks.humanSent(sessionId, { text, attachments });
      return true;
    } catch (e) {
      console.error('  子の会話へ渡した発言の記録に失敗（名札・人からの指示の記録がずれうる）:', sessionId, id, String(e?.message ?? e));
      return false;
    }
  };
  const next = (deliveryChains.get(sessionId) ?? Promise.resolve()).then(run);
  deliveryChains.set(sessionId, next);
  next.finally(() => { if (deliveryChains.get(sessionId) === next) deliveryChains.delete(sessionId); }).catch(() => {});
  return next;
}
/**
 * 送信待ちの項目が人の送信なら台帳に載せる（渡った時に呼ぶ。項目は sidecar の outbox から引く＝付け直しの後でも分かる）。
 * Chrome を戻した続き（byHandoff）も 'handoff' で、再開の文（byResume）も 'resume' で載せる。
 * 名札を「Chrome を戻した続き」「再開」にするためで、人の指示には数えない
 */
async function recordHumanDelivery(sessionId, messageId, nativeId = null, item = null) {
  if (!sessionId || !messageId) return false;
  const found = item ?? ((await store.get(sessionId).catch(() => null))?.outbox ?? []).find(m => m.id === messageId);
  const by = found?.args?.byHuman ? 'human' : found?.args?.byHandoff ? 'handoff' : found?.args?.byResume ? 'resume' : null;
  if (!by) return false;
  return recordDelivery(sessionId, { id: messageId, by, text: found.args.prompt, attachments: found.args.attachments?.length ?? 0, nativeId });
}
/** 子の会話へ渡った発言の名札の印（画面の出来事 userMessage に付ける）。人の送信は「あなた」、Chrome を戻した続き・再開は別の名札 */
const senderMark = args => args?.byHuman ? { sentByHuman: true } : args?.byHandoff ? { sentByHandoff: true } : args?.byResume ? { sentByResume: true } : {};
/**
 * 委譲の子の会話で送信待ちから始まるターンの、回の終わりの出来事に載せるきっかけ。
 * 人の送信（human）は数で出すので、ここでは種類だけ返す。依頼元の追加の指示（pleiad_task_send）は送信待ちを通らない
 */
const wakeKind = args => args?.byHandoff ? 'handoff' : args?.byResume ? 'resume' : args?.byHuman ? 'human' : args?.sentBy ? 'relay' : null;
/** 画面と履歴に出す送り手。旧版で送信待ちに積んだ発言に残る連鎖の数は取り除く */
const publicSender = (sentBy) => {
  if (!sentBy) return null;
  const { hops, ...shown } = sentBy;
  return shown;
};

/** 完了を確認した印（readAt）を付け、変わった分を全画面へ知らせる（WS の markRead・sessions.markRead） */
async function markReads(reads) {
  const changed = await store.markRead(reads);
  if (changed.length) emitGlobal({ type: "read", sessionId: null, reads: changed });
  // 通知の一覧: 会話の既読が進んだ分の完了・失敗の通知も既読にする
  try { for (const [id, readAt] of changed) inbox.markSession(id, readAt); } catch (e) { console.error('  通知の一覧: 既読にできなかった:', String(e?.message ?? e)); }
  // どこかで見た完了・失敗は、スマホに出ている通知を消す
  for (const [id] of changed) pushNotifier.viewed(id);
  return changed;
}

// 会話の操作（sessions.new・abort・compact など。core/ops/conversations.mjs）の本体。画面の WS コマンドの中身を移したもの
const workspaceOperations = createWorkspaceOperations({
  session: plusSession, local: localPages ?? undefined, moves: pageMoves, onPlusWrite: pinVoicesForPlus,
  defaultPlace: pageDefaultPlace && (async () => pageDefaultPlace.get()),
  fileAccess: fileAccessFor,
  async workspaceOf(id) {
    if (!await resolveBackendForSession(id)) return null;
    return recordWorkspace({ workspaceId: await conversationWorkspaceId(id) });
  },
});

// 操作を呼んだ主体のワークスペース（core/ops/workspace-scope.mjs の narrow）。会話に束縛された AI はその会話の、
// 人の画面・束縛されない CLI はデスクトップで選んでいるワークスペース（個人は null）。起動の直後の種類の覚え直しを待つのは、会話を作る op だけ
const opsActorWorkspace = async (actor, op) => actor?.by === 'agent' && actor.sessionId
  ? await conversationWorkspaceId(actor.sessionId) : await desktopWorkspaceId({ wait: op?.id === 'sessions.new' });
// 共有ホストのメンバーのターンで動く AI か（B1(b): PC 全体の設定を変える ops を断るため）。
// 共有中の組織の会話で持ち主の動いているターンが確認できないときは安全側（メンバー側）に倒す。
// bot の会話は払い手で分けない（B1-3: 払い手は料金・使用量のためだけ。組織の bot のターンは下の opsActorIsOrgBotTurn が払い手に関係なく断る）
const opsActorIsNonOwner = async (actor, workspaceId) => {
  if (actor?.by !== 'agent' || !actor.sessionId) return false;
  const sid = actor.sessionId;
  if (await botSession(sid).catch(() => false)) return false;
  if (sharedTurns.get(sid)) return true;
  const live = runtime.turns.get(sid);
  if (live) return Boolean(live.actor);
  if (await sessionLastActor(sid)) return true;
  return Boolean(workspaceId && sharedHostOn() && (sharedTurns.isShared(workspaceId) || sharedTurns.isRemoved(workspaceId) ||
    // 組織のクラウドのホストは、その組織の会話がすべて共有の対象
    cloudRuntime.tenantId?.toLowerCase() === String(workspaceId).toLowerCase()));
};
// 組織の役割（Plus の名簿）。作成は member も、既存の bot の設定・削除は owner・admin だけに許す（docs/specs/remote-relay.md）
const orgRoles = createOrgRoles({ readRoster: readOrgRoster });
plusSession.onChange(({ type }) => { if (type === 'signedIn' || type === 'signedOut') orgRoles.clear(); });
// チャンネルの通話の TURN の鍵（core/plus/turn.mjs）。ホストが Plus から取り、call.join・call.state の返りで参加者に配る。
// PC はオーナーのサインインと PC の証明（モデルの券と同じ覚え）で、組織のクラウドのホストはホストの資格情報で取る。取れなければ直につなぐだけ
const callTurn = createTurnCredentials({ request: turnRequester({
  runtime: cloudRuntime, request: (...args) => plusSession.client.request(...args),
  pcProof: (o) => (pleiadAgentPlus ? pleiadAgentPlus.pcProof(o) : Promise.reject(new Error('Plus is not ready'))),
  personalTenant: () => cloudPersonalTenant(),
  ready: () => { const snap = plusSession.snapshot(); return Boolean(snap.signedIn) && snap.account?.status === 'plus'; },
}) });
plusSession.onChange(({ type }) => { if (type === 'signedIn' || type === 'signedOut') callTurn.forget(); });
// 操作の主体が組織の owner・admin か。メンバーのターンの AI はターンを始めた人、ほか（持ち主のターンの AI・CLI・HTTP）はホストのオーナーの役割で見る。
// メンバーのターンで始めた人が分からない・会話の組織と違うときと、Plus にサインインしていない（名簿を読めない）ときは断る側
const orgOperationAllowed = async (workspaceId, uid, creating) => {
  if (!uid) return false;
  if (!creating) return orgRoles.canManageBots(workspaceId, uid);
  return ['owner', 'admin', 'member'].includes(await orgRoles.roleOf(workspaceId, uid));
};
const opsActorCanManageBots = async (actor, workspaceId, creating) => {
  if (!workspaceId) return false;
  let uid = hostOwnerUid();
  if (await opsActorIsNonOwner(actor, workspaceId)) {
    const sid = actor.sessionId;
    const who = sharedTurns.get(sid) ?? runtime.turns.get(sid)?.actor ?? await sessionLastActor(sid);
    uid = who && String(who.workspace ?? '').toLowerCase() === String(workspaceId).toLowerCase() ? who.uid : null;
  }
  return orgOperationAllowed(workspaceId, uid, creating);
};
// 組織のワークスペースの bot の会話のターンで動く AI か（B1-3: PC 全体の書く操作と bot の管理を、頼んだ人・払う人に関係なく断るため）。
// 会話の所が分からないときは bot の持ち主のワークスペースで見る。個人のワークスペースの bot は今までどおり
const opsActorIsOrgBotTurn = async (actor, workspaceId) => {
  if (actor?.by !== 'agent' || !actor.sessionId || !botHost) return false;
  const sb = await botHost.opsDeps().botOfSession(actor.sessionId).catch(() => null);
  if (!sb) return false;
  if (workspaceId) return true;
  const bot = sb.botId ? await botHost.opsDeps().bots.get({ botId: sb.botId }).catch(() => null) : null;
  return Boolean(bot?.workspaceId);
};

const opsConversations = {
  // workspaceId は関所が決めた主体のワークスペース（ctx.actorWorkspaceId）。無ければデスクトップで選んでいるワークスペース
  create: (args, { actor, workspaceId } = {}) => createSession(args, workspaceId, actor),
  deleteUnsent: (sessionId) => deleteUnsentSessionOf({ sessionId }),
  canDelete: (sessionId) => refuseDelete(sessionId),
  delete: (sessionId) => deleteSessionOf(sessionId),
  // 止めた会話の変更の記録に、誰が・どこから・なぜを残す（AI の呼び出しだけ。画面の「止める」は今までどおり記録しない）
  abort: async ({ sessionId, kind, note, actor, turn }) => {
    const result = await abortSessions({ sessionId, reason: kind, turn });
    // 止めるものが無かった（印のターンはもう終わっている）呼び出しは、止めた記録を残さない
    if (note && sessionId && !result.stale) await store.recordChange(sessionId, { ...changeBy(actor), field: 'abort', to: result.reason, reason: note });
    return result;
  },
  compact: async (sessionId, { callerSessionId } = {}) => requestCompaction({
    sessionId,
    actor: callerSessionId ? ((sharedTurns.get(callerSessionId) ?? await sessionLastActor(callerSessionId)) ?? undefined) : null,
  }),
  cancelCompaction: (sessionId) => cancelRequestedCompaction({ sessionId }),
  setAutoCompaction: (sessionId, off) => setConversationAutoCompactionOf({ sessionId, off }),
  setTurnSettings: (args) => reserveTurnSettings(args),
  applyTurnSettings: async (args) => applyTurnSettingsNow(args, { actor: await sessionLastActor(args?.sessionId) }),
  suggestTitle: (sessionId) => suggestTitleOf({ sessionId }),
  outbox: (sessionId) => outbox.list(sessionId),
  messageAction: async (sessionId, messageId, action, { callerSessionId } = {}) => {
    const caller = callerSessionId ? sharedTurns.get(callerSessionId) : null;
    await outbox.action(sessionId, messageId, action, { actor: caller ? actorArgs(caller) : null });
  },
  // 別の会話からの送信（sessions.send）。画面の送信と同じ送信待ちに積む。承認モードは渡さない（宛先の会話のモードで走る）。
  // 宛先の変更の記録に、誰が・どこから・なぜを残す
  send: async ({ sessionId, text, sentBy, reason, actor }) => {
    if (!refuseRetired(await resolveBackendForSession(sessionId))) throw new Error(t('session.notFound'));
    const messageId = `send-${crypto.randomUUID()}`;
    await recordRelayed(sessionId, text, sentBy);
    const starter = actor?.by === 'agent' && actor.sessionId ? sharedTurns.get(actor.sessionId) : null;
    const item = await acceptMessage(sessionId, messageId, { prompt: text, sentBy, ...actorArgs(starter) });
    await store.recordChange(sessionId, { ...changeBy(actor), field: 'message', to: messageId, reason: reason ?? null });
    console.log(`  別の会話から送信: ${sentBy?.sessionId ?? '(束縛なし)'} → ${sessionId}`);
    return item;
  },
  // 宛先で次に走るときの承認モード（走っているターンのモードと、次のターンのモード。予約があれば予約の分）。sessions.send が送り手と比べる
  modesOf: async (sessionId) => {
    const out = [];
    const live = runtime.turns.get(sessionId);
    if (live) out.push(live.backend.modes()[live.info.mode]);
    const reserved = (await store.get(sessionId)).nextSettings;
    const backend = (reserved?.backend && getBackend(reserved.backend)) || await resolveBackendForSession(sessionId).catch(() => null);
    if (backend) out.push(backend.modes()[await resolveMode(sessionId, reserved ? reserved.mode : undefined, backend)]);
    return out.filter(Boolean);
  },
  // sessions.send の歯止めで断った（自分自身・委譲の親子・回数）。送り手の会話の変更の記録に残す
  refused: async ({ actor, op, sessionId, code }) => {
    console.log(`  ${op} を断った: ${code}（${actor?.sessionId ?? '(束縛なし)'} → ${sessionId}）`);
    if (actor?.sessionId) await store.recordChange(actor.sessionId, { ...changeBy(actor), field: 'opRefused', to: op, reason: code });
  },
  // 既読。at を省くと今の完了まで
  markRead: async (sessionId, at) => {
    const target = at ?? (await store.get(sessionId)).completedAt;
    const changed = Number.isFinite(target) ? await markReads([[sessionId, target]]) : [];
    const readAt = (await store.get(sessionId)).readAt;
    return { sessionId, readAt: Number.isFinite(readAt) ? readAt : null, changed: changed.length > 0 };
  },
};

// 選べるもの（agents.*。core/ops/agents.mjs）の本体
const opsAgents = {
  list: describeBackends,
  models: async (id, cwd, accountId) => {
    let backend = await pickBackend(null, id);
    if (accountId) backend = await backendForAccount(backend, await accountResolve(backend, accountId));
    return { backend: backend.id, models: await backend.models(cwd) };
  },
  modes: async (id) => { const backend = await pickBackend(null, id); return { backend: backend.id, modes: backend.modes() }; },
  efforts: async ({ backend: id, model, cwd, endpoint, account }) => {
    let backend = await pickBackend(null, id);
    if (!endpoint && account) backend = await backendForAccount(backend, await accountResolve(backend, account));
    // endpoint を渡すと互換の接続先の段（既定の段を作らない。Claude は「思考を送る」がオフなら段なし）
    const row = endpointCapable(backend) && typeof endpoint === 'string' ? await endpointRow(endpoint) : null;
    return { backend: backend.id, efforts: await effortOptions(backend, model ?? '', cwd, row) };
  },
  // 認証はエージェントごとに持ち方が違う。持たないものは supported:false を返す（web はボタンごと隠す）
  authStatus: async (id, probe = false) => {
    const backend = await pickBackend(null, id);
    const installed = installation(backend.id);
    // Claude Agent SDK の取得の状態（Claude だけ。配布物は SDK を持たない）。CLI の有無・ログインと別に出す
    const sdk = backend.sdk ? { sdk: backend.sdk.status() } : {};
    if (!installed.installed) return { backend: backend.id, status: { supported: true, ...installed, ...sdk } };
    // 使っている CLI の在り処（ホームは ~）と版（設定の行の名前の下。版は説明にだけ出す）。持つバックエンドだけ（Claude）
    const cli = await backend.cliInfo?.().catch(() => null);
    const where = cli?.path ? { cliPath: homeShort(cli.path), ...(cli.version ? { cliVersion: String(cli.version) } : {}) } : {};
    if (!backend.auth?.status) return { backend: backend.id, status: { supported: false, ...where, ...sdk } };
    const auth = noteAuth(backend.id, await backend.auth.status({ probe }));
    // 期限切れ（会話で 401 を受けた）。CLI はログイン済みを返したままなので、Pleiad が覚えている印で出す
    const expired = auth.loggedIn && authExpired.has(backend.id) ? { expired: true } : {};
    // Pleiad に登録したアカウント（トークン・資格情報）で会話が走る人は、CLI のログインが無くても使えるかもしれない（画面は「使えるかもしれない」に数える）
    const accountReady = !auth.loggedIn && (await accountRows(backend).catch(() => [])).some(a => a.ready) ? { accountReady: true } : {};
    return { backend: backend.id, status: { supported: true, ...installed, ...auth, ...where, ...expired, ...accountReady, ...sdk } };
  },
};

/**
 * 会話のモデルの変更。setModel コマンドと sessions.setModel が同じ経路を通る。走っているターンにも即時に伝える（できるエージェントだけ）。
 * 新しい会話の既定のモデル（prefs）として覚えるのは人間の変更だけ（AI が自分の会話で替えたモデルを、黙って全体の既定にしない）
 */
async function changeModel(sessionId, model, { actor, reason, backend: given } = {}) {
  const who = changeBy(actor);
  await settingsWrites.get(sessionId)?.catch?.(() => {});
  const backend = refuseRetired(await pickBackend(sessionId, given));
  const meta = await store.get(sessionId);
  const reserved = meta.nextSettings;
  const nextBase = !given && reserved?.backend ? getBackend(reserved.backend) : null;
  const base = nextBase ?? getBackend(backend.id) ?? backend;
  const sameBase = base.id === backend.id;
  // 互換の接続先の会話はモデル ID を形だけ見る（接続先の一覧＋自由入力）。公式の既定（prefs）には覚えない
  const endpointId = endpointCapable(base)
    ? (reserved?.endpoint !== undefined ? reserved.endpoint : (sameBase ? meta.compatEndpoint ?? '' : ''))
    : '';
  const accountId = !endpointId && accountKind(base)
    ? (reserved?.account !== undefined ? reserved.account : (sameBase ? meta.claudeAccount ?? '' : ''))
    : '';
  const hasOverride = Boolean(reserved && (
    nextBase && nextBase.id !== backend.id
    || reserved.endpoint !== undefined
    || reserved.account !== undefined
  ));
  const target = !hasOverride ? backend
    : (!endpointId && accountId ? await backendForAccount(base, await accountResolve(base, accountId)) : base);
  const targetCwd = reserved?.cwd || meta.cwd || undefined;
  if (!(await validModel(target, model, targetCwd, endpointId))) throw new OpError('INVALID', t('settings.unknownModel', { value: model }));
  const from = (reserved?.model ?? meta.model) ?? "";
  const liveTurn = runtime.turns.get(sessionId);
  const nextSwitched = Boolean(reserved && (
    (reserved.backend && reserved.backend !== backend.id)
    || (reserved.account !== undefined && reserved.account !== (meta.claudeAccount ?? ''))
    || (reserved.endpoint !== undefined && reserved.endpoint !== (meta.compatEndpoint ?? ''))
  ));
  // 走っている最中でも切り替える（できるエージェントだけ。能力の印 liveModel。次ターンの先が替わっていれば予約を保つ）。
  // 人の面からの変更は、その場で効くものも予約に入れ、帯の［今すぐ変える］か次の送信で効かせる（applyReservedNow）。AI の sessions.setModel は今までどおりその場で切り替える
  let live = false;
  if (who.by !== 'human' && !nextSwitched && model && liveTurn?.control.handle && backend.setModelLive) {
    live = await backend.setModelLive(liveTurn.control.handle, model)
      .catch((err) => { console.error("  モデルの即時切り替えに失敗:", String(err?.message ?? err)); return false; });
    // 使用量の行き先・上限の記録（turn.info.model）も、今走っているモデルに合わせる
    if (live) liveTurn.info.model = model;
  }
  const remember = who.by === 'human' && !meta.bot ? { rememberModel: true } : { keepPrefs: true };
  // ターンが走っていて即時には切り替えられない（非対応・失敗）ときや次ターンの予約があるときは、予約（nextSettings）にモデルを反映する
  if ((liveTurn && !live) || reserved) {
    if (live) await store.setModel(sessionId, model);
    await reserveTurnSettings({ sessionId, model, ...remember });
  } else {
    await store.setModel(sessionId, model);
    // bot の会話（スレッドだけの設定）で選んだものは、Chats の新しい会話の既定にしない
    if (!endpointId && who.by === 'human' && !meta.bot) await savePref("model", model, target.id);
  }
  await store.recordChange(sessionId, { ...who, field: "model", from, to: model, ...reason, backend: target });
  emitGlobal({ type: "model", sessionId, model, by: who.by, live });
  return { live };
}

// 状態のグループ（statuses.*）の本体。一覧・作成・改名・アイコンは、引き渡されたワークスペースの分だけ
const opsStatusesFor = (workspaceId = null) => ({
  setIcon: (status, icon) => setStatusIconOf(status, icon, workspaceId),
  create: (status, actor) => createStatusGroup(status, actor, workspaceId),
  // 既出の状態一覧。事前定義ではなく補完候補（設計メモ §6）
  // スレッドの状態（channels.setThreadStatus）も同じ器に数える。スレッドのワークスペースはチャンネルに従う
  list: async () => {
    await startSessionView();
    const channels = botHost?.opsDeps().channels;
    const rows = (await (channels?.threads.withChatStatus ?? channels?.threads.list)?.().catch(() => [])) ?? [];
    const cache = new Map();
    const extra = [];
    for (const th of rows) {
      if (!th.status) continue;
      if (!cache.has(th.channelId)) cache.set(th.channelId, await channels.workspaceOf(th.channelId).then((v) => v ?? null, () => null));
      if (cache.get(th.channelId) === storedWorkspace(workspaceId)) extra.push({ status: th.status, at: th.updatedAt });
    }
    return history.listStatuses(listBackends(), { list: backend => sessionView.statusRows(backend), extra,
      workspaceId, workspaceOf: (id) => sessionView.workspaceOf(id) });
  },
  rename: (from, to, actor, opts) => renameStatusGroup({ from, to, record: opts?.record }, actor, workspaceId),
  renames: () => store.getStatusRenames({ workspaceId }),
});
const opsStatuses = opsStatusesFor(null);

/** worktree を作れなかった理由 → 画面の言語の文（server:worktree.fail.<reason>）の OpError */
// i18n-dynamic: server:worktree.fail.
const worktreeFailure = (reason, error) => new OpError(reason === 'not-git' ? 'NOT_GIT' : 'WORKTREE_FAILED', t(`worktree.fail.${reason}`, { error: error ?? '' }));
const worktreeEntry = async (id) => {
  const entry = await worktreeHost.worktrees.get(String(id ?? ''));
  if (!entry) throw new OpError('WORKTREE_NOT_FOUND', t('worktree.notFound'));
  return entry;
};
// worktree（worktrees.*）の本体。画面の WS コマンドも AI もここを通る
const opsWorktrees = {
  split: async (args) => {
    const sessionId = typeof args?.sessionId === 'string' && args.sessionId ? args.sessionId : null;
    const cwd = await worktreeCwd(args);
    if (!cwd) throw worktreeFailure('not-git');
    const made = await worktreeHost.split({ cwd, sessionId });
    if (!made.ok) throw worktreeFailure(made.reason, made.error);
    return { worktree: made.entry, cwd: made.cwd };
  },
  // 変更なし・取り込み済みのときだけ消す（未取り込み・使っているものは残す）
  discard: async (id) => {
    const entry = await worktreeHost.worktrees.get(String(id ?? ''));
    // 台帳の外（パネルの「台帳の外」。Issue #728）は、消してよいときだけ片付ける（.git のある無登録・未取り込み・未コミットは残る）
    if (!entry) return worktreeHost.cleanupStray(String(id ?? ''));
    return worktreeHost.worktrees.settle(entry.id);
  },
  keep: async (id, kept) => {
    const entry = await worktreeEntry(id);
    await worktreeHost.worktrees.keep(entry.id, kept);
    return { id: entry.id, kept };
  },
  archive: async (id) => {
    const entry = await worktreeEntry(id);
    const result = await worktreeHost.archive(entry.id);
    sessionView.refreshWorktree(cwd => insideDir(cwd, entry.path));
    emitGlobal({ type: 'worktreesChanged', sessionId: null });
    return result;
  },
  restore: async (args) => {
    const cwd = await gitCwd(args);
    if (!cwd) throw worktreeFailure('not-git');
    const made = await worktreeHost.restore({ cwd, ref: String(args?.ref ?? '') });
    if (!made.ok) throw worktreeFailure(made.reason, made.error);
    sessionView.refreshWorktree(cwd => insideDir(cwd, made.entry.path));
    emitGlobal({ type: 'worktreesChanged', sessionId: null });
    return { worktree: made.entry, cwd: made.cwd };
  },
  // ぶつかりの確認（チップと面の元。worktrees.check）
  check: async (args) => {
    const sessionId = typeof args?.sessionId === 'string' && args.sessionId ? args.sessionId : null;
    const cwd = await worktreeCwd(args);
    if (!cwd) return { git: false, current: null, conflicts: [], canSplit: false };
    return worktreeHost.check({ sessionId, cwd, writes: await sessionWrites(sessionId, args?.backend, args?.mode) });
  },
};

// 通知の設定（notify.*）の本体。変えたら設定 › 通知の材料を全画面へ配る
const notifyChanged = async () => emitGlobal({ type: 'notifyStatus', status: await notifyStatus(), sessionId: null });
const opsNotify = {
  // 設定 › 通知の材料（notify.status）。スマホの一覧を含むので、AI への返りは操作が数だけにする
  status: () => notifyStatus(),
  // 保存の口（savePref）が設定 › 通知の材料を配り直す
  setPc: (patch) => notifySettings.set(patch),
  setDevice: async (id, muted) => {
    if (!remote.deviceInfo(id)) throw new OpError('DEVICE_NOT_FOUND', t('notify.error.unknownDevice'));
    await remote.setNotifyMuted(id, muted === true);
    await notifyChanged();
    return { id, muted: muted === true };
  },
};

// 互換の接続先のうち秘密を入力しない操作（compatEndpoints.*）。キーは返さない
async function availableEndpoints(agent) {
  const data = await compatEndpoints.list(agent);
  return {
    ...data,
    endpoints: data.endpoints.filter(e => backendAllowed(e.agent)),
    defaults: Object.fromEntries(Object.entries(data.defaults).filter(([id]) => backendAllowed(id))),
  };
}

const opsCompat = {
  get: (id) => compatEndpoints.get(String(id ?? '')),
  deleteNote: (e) => t('compat.deleteConfirm', { name: e?.name ?? e?.id ?? '' }),
  recheck: async (id) => {
    const endpoint = await opsCompat.get(id);
    if (endpoint) assertOpBackendAllowed(endpoint.agent);
    let result;
    try { result = await compatEndpoints.recheck(String(id ?? '')); }
    catch (e) { if (e instanceof CheckError) throw new OpError('ENDPOINT_NOT_FOUND', e.message); throw e; }
    emitGlobal({ type: 'compatEndpointsChanged', sessionId: null });
    return result;
  },
  remove: async (id) => {
    if (!(await compatEndpoints.has(String(id ?? '')))) throw new OpError('ENDPOINT_NOT_FOUND', t('compat.store.notRegistered'));
    await compatEndpoints.remove(String(id));
    // 段に入れていた候補も外す（外さないと、段に「登録の無い接続先」の候補が残る）
    await dropEndpointCandidates(String(id));
    emitGlobal({ type: 'compatEndpointsChanged', sessionId: null });
    return { id: String(id), deleted: true };
  },
};

// エージェントのブラウザー（PC の Chrome）への接続（browser.chrome*。core/ops/browser.mjs）。状態は chromeBrowser イベントでホストの画面へ流す
const opsChromeControl = chromeControl ? {
  takeOver: (sessionId, options) => chromeControl.takeOver(sessionId, options),
  resume: sessionId => chromeControl.resume(sessionId),
  stop: sessionId => chromeControl.stop(sessionId),
} : null;
// 会話の Chrome のプロフィール（browser.listProfiles・useProfile）。pleiad_browser の list_browser_profiles・use_browser_profile も ops を通す
const opsChromeProfiles = chromeProfiles;
const opsChrome = chromeConnection ? {
  status: () => chromeConnection.state(),
  connect: async () => { await chromeConnection.connect(); return chromeConnection.state(); },
  disconnect: () => { chromeConnection.disconnect(); return chromeConnection.state(); },
  raiseDialog: async () => { const result = await chromeConnection.raiseDialog(); return { raised: result.ok === true, method: String(result.method ?? 'none') }; },
  consent: () => chromeConnection.consent(),
  enable: () => chromeConnection.enable(),
  closeWindow: chromeWindowCloser ? (sessionId, windowId = null) => chromeWindowCloser.close(sessionId, { by: 'human', windowId }) : null,
  // 右パネルの映像に映すウィンドウを固定する・解く（core/chrome/screencast.mjs の pin）
  pinWindow: chromeScreencast ? (sessionId, windowId, tabId = null) => chromeScreencast.request('pin', sessionId, { windowId, tabId }) : null,
  // 会話の Chrome のウィンドウで始まったダウンロード（browser.listDownloads・cancelDownload。core/chrome/downloads.mjs）
  downloads: chromeRelay ? {
    list: sessionId => chromeRelay.downloads.list(sessionId),
    wait: (sessionId, seconds, signal) => chromeRelay.downloads.wait(sessionId, seconds, signal),
    stop: (sessionId, id) => chromeRelay.downloads.stop(sessionId, id),
  } : null,
  windows: async parentId => {
    const rows = delegatedChromeWindows(parentId, { rows: () => agentTasks?.rowsWhere(row => row.parentSessionId === parentId && row.sessionId && store.peek(row.sessionId)?.delegation?.taskId === row.taskId) ?? [],
      sessions: () => chromeRelay?.view.sessions() ?? [], summary: id => chromeRelay.view.summary(id), profile: id => chromeProfiles?.profileFor(id), state: id => chromeControl?.state(id)?.state ?? 'idle', waiting: id => Boolean(chromeHandoffs?.current?.(id)) });
    const profiles = (await chromeProfiles?.list({ all: true })?.catch(() => null))?.profiles ?? [];
    return rows.map(row => ({ ...row, profileName: profiles.find(p => p.browser === row.profile?.browser && p.dir === row.profile?.dir)?.name ?? row.profile?.dir ?? null }));
  },
} : null;

// コンピューターの操作を止める（computer.stop。docs/specs/desktop.md）。止める側なので、リモートの端末からも AI からも受ける
const opsComputer = {
  stop: (sessionId) => {
    const result = computerLock.stopSession(sessionId, 'stop');
    if (result.stopped && result.owner) computerDriver?.stop(result.owner);
    return { stopped: result.stopped };
  },
};

// MCP の登録（core/ops/mcp.mjs）の本体。WS の listPlyMcp などがしていた処理をそのまま持つ
const opsMcp = {
  native: { list: (args) => mcpConfig.list(args), get: (args) => mcpConfig.get(args), getWithSecrets: (args) => mcpConfig.getWithSecrets(args), save: (args) => mcpConfig.save(args) },
  list: async () => {
    const data = await plyMcp.list();
    const servers = await Promise.all(data.servers.map(async s => ({ ...s, authStatus: s.auth === 'oauth' ? await mcpOAuth.status(s.name, await plyMcp.registration(s.name)) : null })));
    return { ...data, servers, storage: await mcpSecrets.status(), settings: await plyMcp.settings() };
  },
  read: (name) => plyMcp.read(name),
  registration: (name) => plyMcp.registration(name),
  save: async (args) => {
    const saved = await plyMcp.save(args);
    if (saved.oauthReset) mcpOAuth.cancel(saved.name);
    return { ...saved, storage: await mcpSecrets.status() };
  },
  remove: async (name) => {
    const definition = await plyMcp.registration(name);
    // 消す前に失効させる（トークンを残したまま登録だけ消さない）
    const logout = definition.auth === 'oauth' ? await mcpOAuth.logout(name, definition, await plyMcp.connection(name, process.cwd()).catch(() => null)).catch(e => ({ revoked: false, reason: e.message })) : null;
    return { ...(await plyMcp.remove(name)), logout };
  },
  rename: async (name, to) => {
    // 秘密・OAuth の状態・リフレッシュのロック名を引き継いで名前だけ変える
    const renamed = await plyMcp.rename(name, to, { guard: (definition, fn) => mcpOAuth.rename(name, to, definition, fn) });
    // 設定 › コンテキストで名前で指したもの（外す・同じ名前の定義の選択）も新しい名前へ
    const followed = await contextSettings.renameMcp(name, to, { plyFile: (await plyMcp.scanInput()).file }).catch(() => 0);
    return { ...renamed, settingsUpdated: followed };
  },
  // Claude / Codex の登録を取り込む。トークンは流用しない（core/mcp-import.mjs の先頭のコメント）
  import: (items, includeSecrets) => importNativeMcp({ items, includeSecrets, mcpConfig, plyMcp, detect: definition => mcpOAuth.detect(definition) }),
  settings: () => plyMcp.settings(),
  setSettings: (value) => plyMcp.setSettings(value),
  authStatus: async (name) => {
    const names = name ? [name] : (await plyMcp.list()).servers.map(s => s.name);
    const rows = await Promise.all(names.map(async n => mcpOAuth.status(n, await plyMcp.registration(n))));
    return { servers: rows, storage: await mcpSecrets.status() };
  },
  reconnect: async (name, cwd) => {
    // 接続はターンごとに作り直すので、ここでは今の資格情報でつながるかを確かめる（期限切れならリフレッシュもする）
    const definition = await plyMcp.registration(name);
    const result = await connectServer({ id: 'manual', name, origins: [{ source: 'ply' }], definition }, { cwd: cwd ?? process.cwd(), plyMcp, oauth: mcpOAuth });
    await result.client?.close().catch(() => {});
    return { name, status: result.status, tools: result.tools?.length ?? 0, reason: result.reason ?? null };
  },
};

// Hooks の定義の読み出しの失敗の文はファイルの読み方（hooks-config・ply-hooks）が持つ
const hookFailure = (e) => new OpError('HOOK_NOT_FOUND', String(e?.message ?? e));
// Hooks（core/ops/hooks.mjs）の本体。各エージェントの設定ファイル（core/hooks-config.mjs。コマンドは実行しない）と、Pleiad の登録と担当（core/pleiad-hooks.mjs）
const opsHooks = {
  scan: async ({ cwd: dir, scope, trust } = {}) => {
    const cwd = dir ? await scanDirectory(dir) : null;
    const report = await hooksConfig.scan({ cwd, scopes: cwd && scope !== 'user' ? ['user', 'directory'] : ['user'] });
    const unifyTargets = hookTargetIds.map(id => ({ id, label: getBackend(id)?.label ?? agentShortName(id) }));
    return { ...await withCodexTrust(report, cwd ?? os.homedir(), { trust: trust === true }), unifyTargets };
  },
  read: (args) => hooksConfig.read(args).catch((e) => { throw hookFailure(e); }),
  save: (args) => hooksConfig.save(args),
  copy: (args) => hooksConfig.copy(args),
  session: async (args = {}) => {
    // 会話の右パネル: その会話の場所で見つかった定義（読み込まれたかは分からない）と、受け取った発火の記録。
    // Hooks を Pleiad がそろえた会話は、そのターンの記録（渡した登録・止めたネイティブ・渡せなかったもの・漏れ）も返す（unify）
    const id = args.sessionId ?? null;
    const agent = UNIFY_TARGETS.includes(args.backend) ? args.backend : null;
    const cwd = args.cwd ? await scanDirectory(args.cwd).catch(() => null) : null;
    const report = agent && cwd && HOOK_AGENTS.includes(agent) ? await hooksConfig.scan({ cwd, agents: [agent] }) : null;
    if (report && agent === 'codex') await withCodexTrust(report, cwd, { trust: args.trust === true });
    const saved = id ? await store.get(id).catch(() => ({})) : {};
    const live = id ? runtime.turns.get(id) : null;
    const unify = live?.contextRecord?.hooks ?? saved.contextSession?.hooks ?? null;
    const owner = cwd ? (await plyHooks.resolve(cwd).catch(() => null))?.owner ?? 'native' : 'native';
    // 発火を受け取れる接続: Claude（通知・コールバック）、Codex（hook/started・hook/completed）、Antigravity は Pleiad が渡した分だけ（アダプターの記録）
    // 真似て渡すエージェントのうち Pleiad の中で走らせるもの（OpenCode）は、Pleiad が渡した分だけ。
    // プラグインのファイルで渡すもの（Grok）は Grok が自分で走らせる。発火の知らせ（hook_execution の runs[].name =
    // `plugin/<置き場の名前>/hooks:<event>[i].hooks[j]`）は届くが、Pleiad の登録の id と結んでいないので観測できないとする
    const observable = agent === 'claude' || agent === 'codex' ? 'all'
      : (agent === 'antigravity' || (HOOK_EMULATED[agent] && HOOK_VIA[agent] !== 'plugin')) && unify?.owner === 'ply' ? 'pleiad' : null;
    return { agent, cwd, report, observable: Boolean(observable), observed: observable, owner, unify, runs: trimHookRuns([...(saved.hookRuns ?? []), ...(live?.hookRuns ?? [])]) };
  },
  view: (cwd) => plyHooks.view(cwd),
  readPly: (id) => plyHooks.readHook(id).catch((e) => { throw hookFailure(e); }),
  saveHook: (value, cwd) => plyHooks.save(value ?? {}, { cwd }),
  remove: (id, cwd) => plyHooks.remove(id, { cwd }),
  toggle: (id, enabled, cwd) => plyHooks.toggle(id, enabled, { cwd }),
  setOwner: async (args = {}) => {
    // 担当と取り込みを 1 回で保存する。取り込む定義はサーバーがファイルから読み直す（画面から来たコマンドは使わない）
    // 確認票: 確認の面で見た版（revision）と、取り込む行ごとの元の定義の hash（digest）。どちらかが変わっていれば保存しない（確認し直す）
    const place = args.place ?? null;
    if (typeof args.revision !== 'string') throw new Error(t('hooksUnify.reviewRequired'));
    const wanted = Array.isArray(args.imports) ? args.imports : [];
    if (wanted.length > 100 || wanted.some(x => typeof x?.id !== 'string' || typeof x?.digest !== 'string')) throw new Error(t('hooksUnify.importFailed'));
    const imports = [...new Map(wanted.map(x => [x.id, x])).values()];
    const dir = place ? await scanDirectory(place) : null;
    const { raws } = imports.length ? await nativeRaws(dir, imports.map(x => x.id)) : { raws: [] };
    const add = [];
    for (const want of imports) {
      const raw = raws.find(r => r.row.id === want.id);
      const c = raw ? importCandidate(raw) : null;
      if (!c?.importable) throw new Error(t('hooksUnify.importFailed'));
      if (c.digest !== want.digest) throw new Error(t('hooksUnify.importChanged'));
      add.push(c.value);
    }
    return plyHooks.setOwner({ place, value: args.value ?? null, add, cwd: args.cwd ?? place, expect: args.revision });
  },
  // 壊れた hooks.json を退避して、読めた部分だけで書き直す（画面で影響を知らせてから押させる）。
  // 読めない hooks-agents.json（Hook × エージェントの一覧）は退避して移行前の動きへ戻す。そのとき hooks.json が無事なら書き直さない
  repair: async (cwd) => {
    const agents = await hooksAgents.repair();
    if (agents) {
      const v = await plyHooks.view(cwd);
      if (!v.unreadable && !v.problems?.length) return { ...v, agentsBackup: agents.backup };
      return { ...(await plyHooks.repair({ cwd })), agentsBackup: agents.backup };
    }
    return plyHooks.repair({ cwd });
  },
  // 担当を変える前の見込み（hooks.unifyPreview）
  unifyPreview: (args) => hooksUnifyPreview(args),
  // Hook × エージェントの一覧と更新（hooks.matrix・hooks.setAgent など）
  agents: hooksAgents,
  // Hooks を書き換えた操作の後（core/ops/hooks.mjs）。開いている画面が取り直す
  changed: actor => settingsChanged(['hooks'], actor),
};

// 設定 › 外部 MCP に出す、Claude だけにある MCP（プラグイン・claude.ai のコネクター）。コネクターは最後に読めた一覧を覚えておく
// 読み取りは、新しい会話の既定の Claude のアカウント（無ければログイン中）で起こす。コネクターの入口がオンのアカウントは会話と同じ組み立てで読み、
// 止める条件に当たれば読めなかった扱いにする（ログイン中のアカウントで読み直さない・覚えの一覧を書かない）
async function probeClaudeConnectors(args) {
  assertBackendAllowed(claudeBackendId);
  const { probeClaudeConnectors: probe } = await import('./backends/claude.mjs');
  return probe(args);
}

const claudeConnectors = createConnectorReader({ file: path.join(store.dataDir, 'claude-connectors.json'),
  probe: connectorListProbe({
    defaultId: () => defaultAccount('claude'), // backend-allow: コネクターの一覧は Claude の既定のアカウントで読む
    resolve: id => accountResolve(getBackend('claude'), id), // backend-allow: コネクターの読み取りは Claude 固有
    probe: probeClaudeConnectors,
  }) });

/**
 * 表（context-agents.json）を触った後の旧い設定（担当・探す形式・除外）の変更は、表の結果を変えないことが多い。
 * 通るなら効く、効かないなら断る（レビュー S1）: 保存した後の表を前と比べ、どのエージェントに何が渡るかが同じなら保存しない。
 * 旧い設定の場所が表より深くなる（表を触っていない深さに旧い上書きを足す）・Skills の使う方（prefer）を変える、のように効くものは通す
 */
async function refuseIneffectiveLegacy(args = {}, actor = null) {
  const { kind } = args;
  if (!DOC_KINDS.includes(kind) || args.remove || !Object.hasOwn(args, 'value') || args.value === null) return;
  const [legacy, docAgents] = await Promise.all([contextSettings.read(), contextAgents.read()]);
  const dir = args.place ? await scanDirectory(args.place) : null;
  if (!resolveEffectiveDocSource(legacy, docAgents, dir, kind).touched) return;
  const next = structuredClone(legacy);
  const key = dir ? pathKey(dir) : null;
  // 場所は受け継ぐ値からの差分だけを持つ（形式 4）。保存の set と同じ書き方で、保存した後の形を作る
  try { setKindValue(next, key, kind, normalizeKind(kind, args.value, dir ?? SCAN_OPTIONS.home ?? os.homedir(), SCAN_OPTIONS.home ?? os.homedir()), dir); }
  catch { return; } // 形の誤りは保存の側（contextSettings.set）の誤りで返す
  if (key) pruneInherited(next, key);
  if (!resolveEffectiveDocSource(next, docAgents, dir, kind).touched) return;
  const { scan, matrixCwd, devinImportsStopped } = await docScanContext({ kind, cwd: dir, place: dir ?? 'default' });
  const shape = (legacyConfig) => {
    const m = buildDocMatrix({ kind, entries: scan.entries, legacyConfig, docAgentsConfig: docAgents, cwd: matrixCwd, home: scan.home, devinImportsStopped });
    return JSON.stringify({ owner: m.legacyOwner, summary: m.summaryRow?.cells ?? null, rows: m.rows.map((r) => [r.key, r.chosen?.path ?? null, r.cells]) });
  };
  if (shape(legacy) !== shape(next)) return;
  // i18n-dynamic: server:context.settings.legacyAfterTouch.instruction
  // i18n-dynamic: server:context.settings.legacyAfterTouch.skill
  // 画面の人が読む文には操作名を出さない。AI・CLI（人の画面以外）には代わりの操作名を足す（2 回目のレビュー）
  const text = t(`context.settings.legacyAfterTouch.${kind}`, { place: dir ?? t('context.settings.defaultPlace') });
  throw new OpError('INVALID', actor?.by === 'human' ? text : `${text}${t('context.settings.legacyAfterTouchOps')}`);
}

/**
 * 表のマスを書き、場所の設定（context-scans.json）にまだ無ければ場所を足す。2 つの保存の間で落ちたら、表の書き込みを戻す（レビュー S6）。
 * 表の規則だけが残り、場所が保存済みでない（右パネルの「全体の設定に戻す」で消せない）状態を作らない
 */
async function touchDocPlace(mutator, where, scanDir) {
  let before = null;
  const { config, pruned } = await contextAgents.mutate(async (cfg) => { before = structuredClone(cfg); return mutator(cfg); }, { withPruned: true });
  if (where) {
    try {
      const cur = await contextSettings.view(where);
      if (!cur.places.some((p) => p.saved && pathKey(p.path) === pathKey(where))) {
        await contextSettings.set({ place: where, add: true, cwd: scanDir });
      }
    } catch (err) {
      // 戻しも失敗したら握りつぶさない。表の変更だけが残ったことを、保存の失敗として言う（2 回目のレビュー）
      try { await contextAgents.mutate(() => before); }
      catch (undoErr) {
        throw Object.assign(new Error(t('context.settings.docPlaceUndoFailed', { error: err?.message ?? String(err), undo: undoErr?.message ?? String(undoErr) })), { code: 'DOC_AGENTS_PARTIAL', cause: err });
      }
      throw err;
    }
  }
  return { config, pruned };
}

/**
 * 旧い設定の保存（contextSettings.set）と、表（context-agents.json）の場所の設定の後始末を、この順で行う。
 * 場所の設定を消す（remove・種類の value: null）ときは、旧い設定を保存できてから表の場所を消す。
 * 先に表を消すと、旧い設定の保存が失敗したときに表だけ消える（2 回目のレビュー）
 */
async function setContextSettingsWithDocAgents(args = {}, actor = null) {
  await refuseIneffectiveLegacy(args, actor);
  const saved = await contextSettings.set(args ?? {});
  if (args?.place) {
    const removeKind = args.remove ? null
      : (Object.hasOwn(args, 'value') && args.value === null && DOC_KINDS.includes(args.kind) ? args.kind : undefined);
    if (removeKind !== undefined) {
      try { await contextAgents.removePlace(args.place, removeKind); }
      catch (err) {
        throw Object.assign(new Error(t('context.settings.docRemoveAfterLegacy', { error: err?.message ?? String(err) })), { code: err?.code ?? 'DOC_AGENTS_PARTIAL', cause: err });
      }
    }
  }
  return saved;
}

async function docScanContext({ kind, cwd, place }) {
  const isDefault = place === null || place === 'default' || (!place && !cwd);
  const defaultDir = SCAN_OPTIONS.home
    ? await fs.access(SCAN_OPTIONS.home).then(() => SCAN_OPTIONS.home, () => store.dataDir)
    : os.homedir();
  // 見つからなくなった場所: ユーザーの範囲だけを探し、その場所の保存した設定を重ねて見せる（読むだけ。書く操作は scanDirectory で断る）
  let scanDir = defaultDir, gone = null;
  if (!isDefault) {
    const want = place ?? cwd;
    try { scanDir = await scanDirectory(want); }
    catch (e) {
      if (!(await pathIsGone(want).catch(() => false))) throw e;
      gone = path.resolve(want);
    }
  }
  const scopes = isDefault || gone ? ['user'] : ['user', 'directory'];
  const effective = gone
    ? { cwd: gone, ...resolveConfig(await contextSettings.read(), pathKey(gone)) }
    : await contextSettings.get(scanDir, isDefault ? { level: 'default' } : {});
  const scanPlan = docScanPlan(effective.plan, kind);
  const [scan, rawConfig, docAgents] = await Promise.all([
    scanContext({ cwd: scanDir, plan: scanPlan }, { ...SCAN_OPTIONS, plyServers: await plyMcp.scanInput(), scopes }),
    contextSettings.read(),
    contextAgents.read(),
  ]);
  const matrixCwd = isDefault ? null : gone ?? scanDir;
  // その場所の Devin のターンで、Pleiad が Hook を渡すため Devin の取り込みが止まるか（指示・Skills の表の Devin のマスを事実に合わせる。段 2 のレビュー S2）
  const devinImportsStopped = await hooksAgents.devinImportsStopped(matrixCwd);
  return { scan, rawConfig, docAgents, scanDir, isDefault, matrixCwd, devinImportsStopped };
}

/** applyDocTouch を呼び、押せない物の誤りを利用者の言葉の OpError にする */
function docTouch(cfg, args) {
  try {
    return applyDocTouch(cfg, args);
  } catch (e) {
    // i18n-dynamic: server:context.settings.unknownAgent
    // i18n-dynamic: server:context.settings.unknownDocItem
    // i18n-dynamic: server:context.settings.docNotPressable
    // i18n-dynamic: server:context.settings.docRowLocked
    if (e instanceof DocTouchError) throw new OpError('INVALID', t(`context.settings.${e.code}`, e.params));
    throw e;
  }
}

function serializeDocRow(row) {
  const compactCopy = (c) => ({
    id: c.id, name: c.name, path: c.path, realPath: c.realPath ?? c.path, scope: c.scope,
    appliesTo: c.appliesTo ?? null, root: c.root ?? null, status: c.status, shadowedBy: c.shadowedBy ?? null,
    tokens: c.tokens ?? null, bytes: c.bytes ?? null, description: c.description ?? null,
    paths: c.paths ?? null, rule: c.rule ?? null, references: c.references ?? null,
    extensions: c.extensions ?? null, origins: c.origins ?? [],
  });
  const c = row.chosen;
  return {
    key: row.key, kind: row.kind, id: row.id, name: row.name, path: row.path, realPath: row.realPath,
    scope: row.scope, appliesTo: row.appliesTo, root: c.root ?? null, tokens: c.tokens ?? null,
    bytes: c.bytes ?? null, description: c.description ?? null, paths: c.paths ?? null,
    isRule: Boolean(c.rule), references: c.references ?? null, extensions: c.extensions ?? null,
    status: c.status, conditional: row.conditional, content: c.content ?? '',
    origins: row.origins, duplicates: row.duplicates.map(compactCopy),
    rule: row.rule, cells: row.cells, rowLocked: row.rowLocked, rowMixed: row.rowMixed,
    rowSwitchOn: row.rowSwitchOn, anyOn: row.anyOn,
    // 行のスイッチの押す向きと戻し先。画面は rowNextOn を setDocRow の on に送る
    rowFixed: row.rowFixed, rowChangeableOn: row.rowChangeableOn, rowNextOn: row.rowNextOn, rowRestore: row.rowRestore,
  };
}

/** 行の見かけ（エージェントごとのマスの状態と選んだ写し）。同じなら「受け継ぐ値どおり」 */
const docRowSig = (agents, row) => row ? `${agents.map((a) => row.cells[a]?.mode ?? '-').join(',')}|${row.chosen?.path ?? ''}` : null;

/** 場所の段（表と旧い設定の両方の、cwd を含む保存済みの場所）。浅い順 */
function docChainOf(rawConfig, docAgents, cwdKey) {
  if (!cwdKey) return [];
  return [...new Set([...Object.keys(docAgents.places ?? {}), ...Object.keys(rawConfig.places ?? {})])]
    .filter((p) => containsPath(p, cwdKey)).sort((a, b) => a.length - b.length);
}

/** 段 keep だけを残した設定（cwd を含むほかの場所を外す）。全体だけなら keep は [] */
function docConfigsUpTo(rawConfig, docAgents, chain, keep) {
  const legacy = structuredClone(rawConfig), agents = structuredClone(docAgents);
  for (const p of chain) {
    if (keep.includes(p)) continue;
    if (legacy.places) delete legacy.places[p];
    if (agents.places) delete agents.places[p];
  }
  return { legacy, agents };
}

/**
 * 指示・Skills の行ごとの出どころ。全体 → 上の場所 → この場所と段を重ねて表を作り、行の見かけが変わった最後の段を出どころにする。
 *   here:  この場所で変えた（この場所の段で見かけが変わった）行の key
 *   from:  上の保存済みの場所で変えた行の key → その場所のパス（全体からの受け継ぎは載せない）
 *   changes: この場所で変えた行の数（まとめの行も 1 つに数える）
 * 保存の中身（触ったときに写した基準）は変更の数に使わない。写しは受け継ぐ値と同じことが多い
 */
function docRowMarks({ kind, entries, rawConfig, docAgents, matrixCwd, home, devinImportsStopped }) {
  const pk = matrixCwd ? pathKey(matrixCwd) : null;
  const chain = docChainOf(rawConfig, docAgents, pk);
  const empty = { here: new Set(), from: new Map(), changes: 0 };
  if (!chain.length) return empty;
  const pathOf = (p) => rawConfig.places?.[p]?.path ?? docAgents.places?.[p]?.path ?? p;
  const build = (keep) => {
    const { legacy, agents } = docConfigsUpTo(rawConfig, docAgents, chain, keep);
    return buildDocMatrix({ kind, entries, legacyConfig: legacy, docAgentsConfig: agents, cwd: matrixCwd, home, devinImportsStopped });
  };
  const levels = [build([])];
  for (let i = 0; i < chain.length; i++) levels.push(build(chain.slice(0, i + 1)));
  const agents = levels.at(-1).agents;
  const sigAt = (m, key) => docRowSig(agents, key === WORKSPACE_SUMMARY_KEY ? m.summaryRow : m.byKey.get(key));
  const keys = [WORKSPACE_SUMMARY_KEY, ...levels.at(-1).rows.map((r) => r.key)];
  const here = new Set(), from = new Map();
  for (const key of keys) {
    for (let i = levels.length - 1; i >= 1; i--) {
      if (sigAt(levels[i], key) === sigAt(levels[i - 1], key)) continue;
      if (chain[i - 1] === pk) here.add(key); else from.set(key, pathOf(chain[i - 1]));
      break;
    }
  }
  return { here, from, changes: here.size };
}

/**
 * この PC（全体）の段で、Pleiad の表が既定から変えた行の key。既定は表（context-agents.json の defaults[kind]）が無いときの動き
 * （旧い設定か、エージェントそれぞれの設定）。表は初めて触ったときに全部の行の基準を写すので、保存の有無ではなく行の見かけで比べる
 */
function docDefaultChanges({ kind, entries, rawConfig, docAgents, home, devinImportsStopped, matrix }) {
  if (!docAgents.defaults?.[kind]) return new Set();
  const without = structuredClone(docAgents);
  delete without.defaults[kind];
  const base = buildDocMatrix({ kind, entries, legacyConfig: rawConfig, docAgentsConfig: without, cwd: null, home, devinImportsStopped });
  const rowOf = (m, key) => (key === WORKSPACE_SUMMARY_KEY ? m.summaryRow : m.byKey.get(key));
  const changed = new Set();
  for (const key of [WORKSPACE_SUMMARY_KEY, ...matrix.rows.map((r) => r.key)]) {
    if (docRowSig(matrix.agents, rowOf(matrix, key)) !== docRowSig(matrix.agents, rowOf(base, key))) changed.add(key);
  }
  return changed;
}

/**
 * 場所の表（context-agents.json の places[pk][kind]）から、消しても見かけが変わらない規則を消す。全部消えたら場所の種類ごと消す。
 * 触ったときに写した基準が残ると、全体の設定を変えても下の場所へ届かない（受け継ぐ値と同じ上書きは持たない）。
 * まとめの行（__workspace__）は、作業場所の行すべての見かけが変わらないときだけ消す。表に出ていない名前の規則は残す
 */
function pruneDocPlace(cfg, { kind, entries, legacyConfig, matrixCwd, home, devinImportsStopped }) {
  const pk = matrixCwd ? pathKey(matrixCwd) : null;
  const holder = pk ? cfg.places?.[pk]?.[kind] : null;
  if (!holder) return cfg;
  const build = (c) => buildDocMatrix({ kind, entries, legacyConfig, docAgentsConfig: c, cwd: matrixCwd, home, devinImportsStopped });
  const now = build(cfg);
  const agents = now.agents;
  const sigs = (m) => [docRowSig(agents, m.summaryRow), ...m.rows.map((r) => docRowSig(agents, r))].join('\n');
  const want = sigs(now);
  // 種類ごと消して同じなら、それで終わり（上の段・旧い設定の値と同じ）
  const without = structuredClone(cfg);
  delete without.places[pk][kind];
  if (!Object.keys(without.places[pk]).length) delete without.places[pk];
  if (sigs(build(without)) === want) return without;
  // 名前の規則は、その名前の行にしか効かない。まとめて消して、見かけが変わった名前だけ戻す
  const listed = new Set(now.rows.map((r) => r.key));
  const trial = structuredClone(cfg);
  const rules = trial.places[pk][kind].agents;
  const dropped = Object.keys(rules).filter((k) => k !== WORKSPACE_SUMMARY_KEY && listed.has(k));
  for (const k of dropped) delete rules[k];
  const after = build(trial);
  for (const k of dropped) if (docRowSig(agents, after.byKey.get(k)) !== docRowSig(agents, now.byKey.get(k))) rules[k] = holder.agents[k];
  if (Object.hasOwn(rules, WORKSPACE_SUMMARY_KEY)) {
    const ws = structuredClone(trial);
    delete ws.places[pk][kind].agents[WORKSPACE_SUMMARY_KEY];
    if (sigs(build(ws)) === want) return ws;
  }
  return trial;
}

const accountConnectorProbes = new Map(); // accountId -> Promise<void>
const accountConnectorFailed = new Set();

// 専用フォルダの準備（共有へのリンク・名前の重なりの退避）の結果。更新のあとの起動（prepareAllAccountConnectors）と、入口をオンにしたときに作る。
// failure: リンクを作れなかった理由（inspect の失敗の形）。方式 b1 へは戻さず、止めて理由を画面に出す（直せば、見るたびにやり直して消える）。
// moves: 共有へ移した・退避した項目（この起動の間だけ覚え、一覧の moved で画面に出す）
const accountConnectorPrepared = new Map(); // accountId -> { failure: object | null, moves: object[] }
const LINK_FAILURES = new Set(['ownDirLinks', 'ownDirLinksWindows']);
const movedSummary = moves => ({
  shared: [...new Set(moves.filter(m => m.action === 'shared').map(m => m.entry))],
  archived: [...new Set(moves.filter(m => m.action === 'archived').map(m => m.entry))],
});

async function prepareAccountConnectors(acct, { cwd = null } = {}) {
  const inspected = await claudeAccountConnectors.inspect({ id: acct.id, name: acct.name }, { cwd, prepare: true });
  const moves = [...(accountConnectorPrepared.get(acct.id)?.moves ?? []), ...(inspected.moves ?? [])];
  // ログイン切れ・版・設定の衝突は準備の失敗ではない（ふだんの検査がそのまま理由を出す）。リンクを作れなかったときだけ覚える
  const failure = !inspected.ok && LINK_FAILURES.has(inspected.kind) ? inspected : null;
  if (failure || moves.length) accountConnectorPrepared.set(acct.id, { failure, moves });
  else accountConnectorPrepared.delete(acct.id);
  return inspected;
}

/** 画面用の検査。準備に失敗したままのアカウントは、直したかもしれないので見るたびに準備をやり直す（直るまで止めて理由を出す） */
async function inspectAccountConnectors(acct, { cwd = null } = {}) {
  const inspected = await claudeAccountConnectors.inspect({ id: acct.id, name: acct.name }, { cwd });
  if (!inspected.ok || !accountConnectorPrepared.get(acct.id)?.failure) return inspected;
  const retried = await prepareAccountConnectors(acct, { cwd });
  return retried.ok ? inspected : retried;
}

/**
 * 更新のあとの起動で、既存のアカウントの専用フォルダを準備する（リンク・退避）。コネクターのオン・オフに関係なく全アカウント。
 * 1 件の失敗が残りを止めない
 */
async function prepareAllAccountConnectors() {
  const { accounts } = await claudeAccounts.list();
  let changed = false;
  for (const acct of accounts) {
    const had = accountConnectorPrepared.has(acct.id);
    await prepareAccountConnectors(acct).catch(() => {});
    changed ||= had || accountConnectorPrepared.has(acct.id);
  }
  if (changed) emitGlobal({ type: 'claudeAccountsChanged', sessionId: null });
}

/** 退避から 30 日を過ぎた項目を消す（claude-usage の直下）。起動時と、そのあとは 1 日ごと */
const sweepClaudeUsageArchives = () => sweepClaudeOwnDirArchives(path.join(store.dataDir, 'claude-usage')).catch(() => 0);

function probeAccountConnectors(acct, { identityHash, deny = [] }) {
  const existing = accountConnectorProbes.get(acct.id);
  if (existing) return existing;
  const isEnabled = async () => (await claudeAccountConnectors.settings.read(acct.id)).enabled;
  const run = (async () => {
    try {
      const account = await accountResolve(tokenAccountBackend(), acct.id);
      if (!account?.connectors) return;
      const raw = await probeClaudeConnectors({ deny, connectors: account.connectors });
      if (!await isEnabled()) return;
      const list = Array.isArray(raw) ? raw.map(x => (typeof x === 'string' ? { name: x, status: null } : x)).filter(x => typeof x?.name === 'string') : [];
      const connectors = [...new Set(list.map(x => x.name))].sort();
      const needsAuth = connectors.filter(n => list.some(x => x.name === n && x.status === 'needs-auth'));
      accountConnectorFailed.delete(acct.id);
      await claudeConnectorsCache.set(acct.id, { identityHash, connectors, needsAuth });
    } catch (err) {
      if (!await isEnabled()) return;
      accountConnectorFailed.add(acct.id);
      if (err?.cliAuthFailed === true) await markConnectorsLoginExpired(acct.id, 'no-login');
    } finally {
      if (accountConnectorProbes.get(acct.id) === run) accountConnectorProbes.delete(acct.id);
      emitGlobal({ type: 'claudeAccountsChanged', sessionId: null });
    }
  })();
  accountConnectorProbes.set(acct.id, run);
  return run;
}

async function knownDenyNames(cwd = null) {
  const [plugins, rawCtx] = await Promise.all([
    readClaudePlugins({ cwd }).catch(() => []),
    contextSettings.read().catch(() => ({})),
  ]);
  const registeredNames = await plyMcp.list?.().then(r => r.map(x => x.name)).catch(() => []) ?? [];
  const cfgNames = Object.keys(rawCtx?.mcp?.servers ?? {});
  return [...new Set([...registeredNames, ...cfgNames, ...plugins.map(p => p.key)])].filter(n => !String(n).startsWith('claude.ai '));
}

async function accountConnectorsList({ cwd = null, refresh = false, wait = false, targetId = null, force = false } = {}) {
  const [{ accounts }, enabledMap] = await Promise.all([claudeAccounts.list(), claudeAccountConnectors.settings.list()]);
  const rows = [];
  const waiting = [];
  let denyCache = null;
  const getDeny = async () => (denyCache ??= await knownDenyNames(cwd));
  for (const acct of accounts) {
    if (targetId && acct.id !== targetId) continue;
    const enabled = Boolean(enabledMap[acct.id]);
    const inspected = await inspectAccountConnectors(acct, { cwd });
    let cached = inspected.ok ? await claudeConnectorsCache.get(acct.id, { identityHash: inspected.identityHash, ttlMs: CONNECTOR_TTL_MS }) : null;
    if (enabled && inspected.ok && (!cached || force || (refresh && cached.stale))) {
      const p = probeAccountConnectors(acct, { identityHash: inspected.identityHash, deny: await getDeny() });
      if (wait || force) waiting.push({ acct, inspected, p });
    }
    rows.push({ acct, enabled, inspected, cached });
  }
  if (waiting.length) {
    await Promise.allSettled(waiting.map(w => w.p));
    for (const w of waiting) {
      const idx = rows.findIndex(r => r.acct.id === w.acct.id);
      if (idx >= 0) {
        const reInspected = await inspectAccountConnectors(w.acct, { cwd });
        rows[idx].inspected = reInspected;
        rows[idx].cached = reInspected.ok ? await claudeConnectorsCache.get(w.acct.id, { identityHash: reInspected.identityHash, ttlMs: CONNECTOR_TTL_MS }) : null;
      }
    }
  }
  return rows.map(({ acct, enabled, inspected, cached }) => ({
    id: acct.id,
    name: acct.name,
    enabled,
    ...(enabled && accountConnectorPrepared.get(acct.id)?.moves.length ? { moved: movedSummary(accountConnectorPrepared.get(acct.id).moves) } : {}),
    usageLogin: Boolean(acct.usageLogin),
    usageExpired: Boolean(acct.usageExpired),
    status: inspected.ok ? 'ok' : 'blocked',
    blockKind: inspected.ok ? null : inspected.kind,
    blockScope: inspected.ok ? null : inspected.scope,
    blockMessage: inspected.ok ? null : inspected.message,
    reauth: inspected.reauth === true,
    connectors: cached ? cached.connectors : null,
    needsAuth: cached ? cached.needsAuth : [],
    reading: accountConnectorProbes.has(acct.id),
    readFailed: accountConnectorFailed.has(acct.id),
    at: cached?.at ?? null,
  }));
}

async function enrichClaudeAccountsList(rawResult) {
  // 環境変数 ANTHROPIC_API_KEY があると、どの接続先でもそのキーが使われる（設定の接続先の一覧が 1 行の注意を出す）
  const result = { ...rawResult, envApiKey: Boolean(process.env.ANTHROPIC_API_KEY) };
  const enabledMap = await claudeAccountConnectors.settings.list();
  const enabledIds = result.accounts.filter(a => enabledMap[a.id]);
  if (!enabledIds.length) return result;
  const rows = await accountConnectorsList({});
  const byId = new Map(rows.map(r => [r.id, r]));
  return {
    ...result,
    accounts: result.accounts.map((a) => {
      const r = enabledMap[a.id] ? byId.get(a.id) : null;
      if (!r) return a;
      const total = Array.isArray(r.connectors) ? r.connectors.length : null;
      const needsAuthCount = Array.isArray(r.needsAuth) ? r.needsAuth.length : 0;
      const connectedCount = total === null ? null : Math.max(0, total - needsAuthCount);
      return {
        ...a,
        connectors: {
          enabled: r.enabled,
          status: r.status,
          blockKind: r.blockKind,
          blockScope: r.blockScope,
          blockMessage: r.blockMessage,
          reauth: r.reauth,
          connectedCount,
          needsAuthCount,
          reading: r.reading,
          readFailed: r.readFailed,
        },
      };
    }),
  };
}

async function setClaudeAccountConnectors(id, enabled, { cwd = null } = {}) {
  const { accounts } = await claudeAccounts.list();
  const acct = accounts.find(a => a.id === id);
  if (!acct) throw new Error(t('accounts.deleted'));
  if (enabled) {
    // オンにする前に専用フォルダを準備する（リンク・退避）。準備できなければオンにしない（理由を返す）
    const inspected = await prepareAccountConnectors(acct, { cwd });
    if (!inspected.ok) throw new OpError('INVALID', inspected.message);
  } else {
    accountConnectorPrepared.delete(id);
  }
  await claudeAccountConnectors.settings.setEnabled(id, Boolean(enabled));
  tokenAccountBackend()?.invalidateModels?.(id);
  emitGlobal({ type: 'claudeAccountsChanged', sessionId: null });
  if (enabled) void accountConnectorsList({ cwd, targetId: id, refresh: true }).catch(() => {});
  const [row] = await accountConnectorsList({ cwd, targetId: id });
  return row;
}

async function refreshClaudeAccountConnectors(id, { cwd = null } = {}) {
  const { accounts } = await claudeAccounts.list();
  if (!accounts.some(a => a.id === id)) throw new Error(t('accounts.deleted'));
  const [row] = await accountConnectorsList({ cwd, targetId: id, refresh: true, wait: true, force: true });
  return row;
}

async function sessionConnectorsInfo(sessionId) {
  if (!sessionId) return null;
  const meta = await store.get(sessionId);
  const tokenId = tokenAccountBackend()?.id;
  const backendId = meta.nextSettings?.backend ?? meta.backend;
  const endpointId = meta.nextSettings?.endpoint !== undefined ? meta.nextSettings.endpoint : (meta.compatEndpoint ?? '');
  const accountId = meta.nextSettings?.account !== undefined ? meta.nextSettings.account : (meta.claudeAccount ?? '');
  if (!tokenId || backendId !== tokenId || endpointId || !accountId) return null;
  const [{ accounts }, enabledMap] = await Promise.all([claudeAccounts.list(), claudeAccountConnectors.settings.list()]);
  const acct = accounts.find(a => a.id === accountId);
  if (!acct) return null;
  const enabled = Boolean(enabledMap[acct.id]);
  if (!enabled) {
    return { accountId: acct.id, accountName: acct.name, enabled: false, status: 'off', connectors: null, needsAuth: [], blockKind: null, blockMessage: null, reauth: false };
  }
  const inspected = await inspectAccountConnectors(acct, { cwd: meta.cwd ?? null });
  const cached = inspected.ok ? await claudeConnectorsCache.get(acct.id, { identityHash: inspected.identityHash, ttlMs: CONNECTOR_TTL_MS }) : null;
  return {
    accountId: acct.id,
    accountName: acct.name,
    enabled: true,
    status: inspected.ok ? 'active' : 'stopped',
    blockKind: inspected.ok ? null : inspected.kind,
    blockScope: inspected.ok ? null : inspected.scope,
    blockMessage: inspected.ok ? null : inspected.message,
    reauth: inspected.reauth === true,
    connectors: cached?.connectors ?? null,
    needsAuth: cached?.needsAuth ?? [],
  };
}

// 入力欄の「/」の候補の、走っている探索（全接続で 1 つ。同じ場所の呼び出しは合流する）
const skillRuns = createSkillRuns();
// コンテキスト（core/ops/context.mjs）の本体。設定を変えたら全画面へ settingsChanged（変えた主体つき）
const opsContext = {
  // deny: 読み取りで起こすとき止める、claude.ai 以外の既知の名前（Claude の設定・Pleiad の登録）。プラグインの名前はここで足す。
  // wait: コネクターの一覧が無いとき、読み終えるまで待つ（読めなかったら readFailed）
  claudeExtras: async ({ refresh = false, deny = [], wait = false, cwd = null } = {}) => {
    const [plugins, connectorAccounts, defaultId] = await Promise.all([
      readClaudePlugins({ cwd }).catch(() => []),
      accountConnectorsList({ cwd, refresh, wait }),
      defaultAccount('claude').catch(() => ''),   // backend-allow: コネクターの一覧は Claude の既定のアカウントで読む
    ]);
    // 入口がオンのアカウントのコネクターは、下部「claude.ai のコネクター（アカウントごと）」の行の畳みにだけ出す（上の表に並べない。利用者の判断 2026-11-19）。
    // 既定がそのアカウントのときは、上の表のための読み取りをしない（一覧は行の読み取り＝会話と同じ組み立てで読む）。
    // 既定がログイン中（''）・入口がオフ・未設定の登録アカウントは、今までどおり（main と同じ）
    if (defaultId && connectorAccounts.some(a => a.id === defaultId && a.enabled)) {
      return { plugins, connectors: [], needsAuth: [], reading: false, readFailed: false, connectorAccounts };
    }
    const names = [...new Set([...deny, ...plugins.map(p => p.key)])].filter(n => !n.startsWith('claude.ai '));
    let got = await claudeConnectors.get();
    let readFailed = false;
    if (wait && got.connectors === null) {
      readFailed = !(await claudeConnectors.refresh({ deny: names }));
      got = await claudeConnectors.get();
      readFailed = readFailed || got.connectors === null;
    } else if (refresh) { void claudeConnectors.refresh({ deny: names }); got = await claudeConnectors.get(); }
    return { plugins, connectors: got.connectors, needsAuth: got.needsAuth ?? [], reading: got.reading, readFailed, connectorAccounts };
  },
  view: async (cwd) => {
    const [v, docAgents] = await Promise.all([contextSettings.view(cwd), contextAgents.read()]);
    const attach = (p, key) => {
      const entry = key ? docAgents.places[pathKey(key)] : docAgents.defaults;
      if (!entry) return p;
      const kinds = { ...p.kinds };
      let extra = 0;
      for (const k of DOC_KINDS) {
        if (!entry[k]) continue;
        kinds[k] = { ...kinds[k], docOverride: true };
        if (key && !kinds[k].override) { kinds[k].override = true; extra++; }
      }
      return key ? { ...p, kinds, overrides: (p.overrides ?? 0) + extra } : { ...p, kinds };
    };
    // 今までの利用者の読み込み元を書き残したか（設定 › プラグインが、外せる読み込み元の一覧と案内を出すかの印）
    const pluginSourcesPinned = ((await store.getPrefs()).migrations ?? []).includes(PLUGIN_SOURCES_PINNED);
    return { ...v, pluginSourcesPinned, defaults: attach(v.defaults, null), places: v.places.map((p) => attach(p, p.path)) };
  },
  set: async (args, actor) => {
    const saved = await setContextSettingsWithDocAgents(args ?? {}, actor);
    const v = await opsContext.view(args?.cwd ?? (args?.remove ? null : args?.place || null));
    settingsChanged(['context.default'], actor);
    return { ...v, place: saved.place };
  },
  mcpRestore: { get: (place) => mcpWas.get(place), set: (place, name, list) => mcpWas.set(place, name, list) },
  docMatrix: async ({ kind, cwd, place } = {}) => {
    if (!DOC_KINDS.includes(kind)) throw new OpError('INVALID', t('context.settings.unknownKind'));
    const { scan, rawConfig, docAgents, matrixCwd, devinImportsStopped } = await docScanContext({ kind, cwd, place });
    const matrix = buildDocMatrix({ kind, entries: scan.entries, legacyConfig: rawConfig, docAgentsConfig: docAgents, cwd: matrixCwd, home: scan.home, devinImportsStopped });
    // inheritedOn: この場所の上書き（表と旧い設定の両方）が無かったときの行のスイッチ。右パネルの「全体の設定で外しています」と
    // 「この場所で外しています」を行ごとに分ける（レビュー S8）。この場所に何も無ければ今の値と同じ
    const pk = matrixCwd ? pathKey(matrixCwd) : null;
    let inherited = null;
    if (pk && (docAgents.places?.[pk]?.[kind] || rawConfig.places?.[pk]?.kinds?.[kind])) {
      const agentsBase = structuredClone(docAgents), legacyBase = structuredClone(rawConfig);
      if (agentsBase.places?.[pk]) delete agentsBase.places[pk][kind];
      if (legacyBase.places?.[pk]?.kinds) delete legacyBase.places[pk].kinds[kind];
      const base = buildDocMatrix({ kind, entries: scan.entries, legacyConfig: legacyBase, docAgentsConfig: agentsBase, cwd: matrixCwd, home: scan.home, devinImportsStopped });
      inherited = new Map(base.rows.map((r) => [r.key, r.rowSwitchOn]));
    }
    // 行の出どころ。場所: この場所で変えた（here）・上の場所の設定（from）。全体: 別の設定にした保存済みの場所（elsewhere）
    const marks = docRowMarks({ kind, entries: scan.entries, rawConfig, docAgents, matrixCwd, home: scan.home, devinImportsStopped });
    const elsewhere = new Map();
    if (!pk) {
      const places = [...new Set([...Object.keys(docAgents.places ?? {}), ...Object.keys(rawConfig.places ?? {})])];
      for (const p of places) {
        const at = rawConfig.places?.[p]?.path ?? docAgents.places?.[p]?.path ?? p;
        // ユーザーの物は場所に関わらず同じ写しなので、全体の探索の結果のまま、その場所の段を重ねて比べる
        const m = buildDocMatrix({ kind, entries: scan.entries, legacyConfig: rawConfig, docAgentsConfig: docAgents, cwd: at, home: scan.home, devinImportsStopped });
        for (const r of matrix.rows) {
          if (docRowSig(matrix.agents, m.byKey.get(r.key)) === docRowSig(matrix.agents, r)) continue;
          if (!elsewhere.has(r.key)) elsewhere.set(r.key, []);
          elsewhere.get(r.key).push(at);
        }
      }
    }
    // この PC の段では、既定（表が無いときの動き）から変えた行を「ここで変えた」にする（↺ で既定に戻せる行）。変えた数（changes）には足さない
    const here = pk ? marks.here : docDefaultChanges({ kind, entries: scan.entries, rawConfig, docAgents, home: scan.home, devinImportsStopped, matrix });
    const markOf = (key) => ({ changedHere: here.has(key), ruleFrom: marks.from.get(key) ?? null, elsewhere: elsewhere.get(key) ?? [] });
    return {
      kind, cwd: scan.cwd, home: scan.home, root: scan.root,
      touched: matrix.touched, agentsPlace: matrix.agentsPlace, legacyPlace: matrix.legacyPlace,
      legacyOwner: matrix.legacyOwner, prefer: matrix.legacyRule?.prefer ?? {},
      agents: matrix.agents, summaryRow: { ...matrix.summaryRow, ...markOf(WORKSPACE_SUMMARY_KEY) },
      changes: marks.changes,
      rows: matrix.rows.map((r) => ({ ...serializeDocRow(r), inheritedOn: inherited?.has(r.key) ? inherited.get(r.key) : r.rowSwitchOn, ...markOf(r.key) })),
      searched: scan.searched, skipped: scan.skipped, diagnostics: scan.diagnostics, limited: scan.limited,
    };
  },
  // keys: まとまりのチップ・確認の後の広げで、複数の名前の同じエージェントのマスを 1 回で書く（レビュー S3）
  setDocAgent: async ({ kind, key, keys, agent, on, place, cwd } = {}, actor) => {
    if (!DOC_KINDS.includes(kind)) throw new OpError('INVALID', t('context.settings.unknownKind'));
    const list = [...new Set([...(key ? [key] : []), ...(Array.isArray(keys) ? keys : [])])];
    if (!list.length) throw new OpError('INVALID', t('context.settings.docTargetRequired'));
    const where = !place || place === 'default' ? null : await scanDirectory(place);
    const { scan, scanDir, matrixCwd, devinImportsStopped } = await docScanContext({ kind, cwd: where ?? cwd, place: where ?? 'default' });
    const nextCfg = await touchDocPlace(async (cfg) => {
      const legacyConfig = await contextSettings.read();
      const next = docTouch(cfg, {
        kind, entries: scan.entries, legacyConfig, matrixCwd, home: scan.home, devinImportsStopped,
        place: where, placeKey: where ? pathKey(where) : null, agent, keys: list, on,
      });
      return where ? pruneDocPlace(next, { kind, entries: scan.entries, legacyConfig, matrixCwd, home: scan.home, devinImportsStopped }) : next;
    }, where, scanDir);
    settingsChanged(['context.default'], actor);
    return { ok: true, defaults: nextCfg.config.defaults, pruned: nextCfg.pruned, ...(where ? { place: where } : {}) };
  },
  setDocRow: async ({ kind, key, keys, on, place, cwd } = {}, actor) => {
    if (!DOC_KINDS.includes(kind)) throw new OpError('INVALID', t('context.settings.unknownKind'));
    const list = [...new Set([...(Array.isArray(keys) ? keys : []), ...(key ? [key] : [])])];
    if (!list.length) throw new OpError('INVALID', t('context.settings.docTargetRequired'));
    const where = !place || place === 'default' ? null : await scanDirectory(place);
    const { scan, scanDir, matrixCwd, devinImportsStopped } = await docScanContext({ kind, cwd: where ?? cwd, place: where ?? 'default' });
    const nextCfg = await touchDocPlace(async (cfg) => {
      const legacyConfig = await contextSettings.read();
      const next = docTouch(cfg, {
        kind, entries: scan.entries, legacyConfig, matrixCwd, home: scan.home, devinImportsStopped,
        place: where, placeKey: where ? pathKey(where) : null, keys: list, on,
      });
      return where ? pruneDocPlace(next, { kind, entries: scan.entries, legacyConfig, matrixCwd, home: scan.home, devinImportsStopped }) : next;
    }, where, scanDir);
    settingsChanged(['context.default'], actor);
    return { ok: true, defaults: nextCfg.config.defaults, pruned: nextCfg.pruned, ...(where ? { place: where } : {}) };
  },
  // 場所の行を受け継ぐ値へ戻す（「戻す」）。表の規則を消し、消して見かけが変わる名前は受け継ぐ規則を写す。Skills の選んだ写し（prefer）も戻す。
  // place が 'default' なら、この PC（全体）の段の行を既定（表が無いときの動き）へ戻す
  revertDocRows: async ({ kind, keys, place } = {}, actor) => {
    if (!DOC_KINDS.includes(kind)) throw new OpError('INVALID', t('context.settings.unknownKind'));
    const list = [...new Set(Array.isArray(keys) ? keys : [])];
    if (!list.length) throw new OpError('INVALID', t('context.settings.docTargetRequired'));
    if (!place) throw new OpError('INVALID', t('context.settings.placeRequired'));
    if (place === 'default') {
      // この PC（全体）の段: 表の規則を消して既定（表が無いときの動き）へ。消しても見かけが既定に戻らない名前は、既定の見かけの規則を写す
      const { scan, devinImportsStopped } = await docScanContext({ kind, place: 'default' });
      await contextAgents.mutate(async (cfg) => {
        const holder = cfg.defaults?.[kind];
        if (!holder) return cfg;
        const legacyConfig = await contextSettings.read();
        const build = (c) => buildDocMatrix({ kind, entries: scan.entries, legacyConfig, docAgentsConfig: c, cwd: null, home: scan.home, devinImportsStopped });
        const without = structuredClone(cfg);
        delete without.defaults[kind];
        const base = build(without);
        const rowOf = (m, k) => (k === WORKSPACE_SUMMARY_KEY ? m.summaryRow : m.byKey.get(k));
        for (const k of list) delete holder.agents[k];
        const now = build(cfg);
        for (const k of list) {
          const want = rowOf(base, k);
          if (!want || docRowSig(base.agents, rowOf(now, k)) === docRowSig(base.agents, want)) continue;
          const { was: _w, ...rule } = want.rule ?? { off: [], spread: [] };
          holder.agents[k] = { off: [...(rule.off ?? [])], spread: [...(rule.spread ?? [])] };
        }
        return cfg;
      });
      // Skills の選んだ写し（prefer）は全体では旧い設定の側にあり、既定の一部として比べているので、ここでは触らない
      settingsChanged(['context.default'], actor);
      return { ok: true, place: 'default' };
    }
    const where = await scanDirectory(place);
    const pk = pathKey(where);
    const { scan, matrixCwd, devinImportsStopped } = await docScanContext({ kind, cwd: where, place: where });
    await contextAgents.mutate(async (cfg) => {
      const holder = cfg.places?.[pk]?.[kind];
      if (!holder) return cfg;
      const legacyConfig = await contextSettings.read();
      const build = (c) => buildDocMatrix({ kind, entries: scan.entries, legacyConfig, docAgentsConfig: c, cwd: matrixCwd, home: scan.home, devinImportsStopped });
      const without = structuredClone(cfg);
      delete without.places[pk][kind];
      const base = build(without);
      const rowOf = (m, k) => (k === WORKSPACE_SUMMARY_KEY ? m.summaryRow : m.byKey.get(k));
      for (const k of list) delete holder.agents[k];
      const now = build(cfg);
      for (const k of list) {
        const want = rowOf(base, k);
        if (!want || docRowSig(base.agents, rowOf(now, k)) === docRowSig(base.agents, want)) continue;
        const { was: _w, ...rule } = want.rule ?? { off: [], spread: [] };
        holder.agents[k] = { off: [...(rule.off ?? [])], spread: [...(rule.spread ?? [])] };
      }
      return pruneDocPlace(cfg, { kind, entries: scan.entries, legacyConfig, matrixCwd, home: scan.home, devinImportsStopped });
    });
    if (kind === 'skill') await contextSettings.set({ place: where, kind: 'skill', revertRows: list.filter((k) => k !== WORKSPACE_SUMMARY_KEY) }).catch(() => {});
    settingsChanged(['context.default'], actor);
    return { ok: true, place: where };
  },
  /**
   * 設定 › プラグインの場所の一覧。保存した場所（設定・表・Hooks のどれかを持つ）ごとに、見つかるか・上の場所・変えた数。
   *   changes: { settings（外部 MCP と種類の設定）, roots（足した・使わないスキャン場所）, instruction, skill, hooks, total }
   * 指示・Skills の数は、その場所を探して行の見かけで数える（見つからない場所は保存の数）
   */
  scopes: async () => {
    const [v, docAgents, rawConfig, hooksM] = await Promise.all([
      contextSettings.view(null), contextAgents.read(), contextSettings.read(),
      hooksAgents.matrix({ cwd: null, trust: false }).catch(() => null),
    ]);
    const byKey = new Map();
    const at = (key, p) => { if (!byKey.has(key)) byKey.set(key, { id: key, path: p }); return byKey.get(key); };
    for (const p of v.places) if (p.saved) at(pathKey(p.path), p.path).level = p;
    for (const [k, e] of Object.entries(docAgents.places ?? {})) at(k, rawConfig.places?.[k]?.path ?? e.path ?? k).doc = true;
    for (const h of hooksM?.places ?? []) at(pathKey(h.path), h.path).hooks = h.changes ?? 0;
    const keys = [...byKey.keys()];
    const list = [];
    for (const key of keys) {
      const e = byKey.get(key);
      const missing = await pathIsGone(e.path).catch(() => false);
      const lv = e.level;
      const roots = lv ? ROOT_KINDS.reduce((n, k) => n + (lv.roots?.[k]?.changes ?? 0), 0) : 0;
      const settings = lv ? Object.values(lv.kinds ?? {}).reduce((n, k) => n + (k.changes ?? 0), 0) : 0;
      const docs = {};
      for (const kind of DOC_KINDS) {
        if (!docAgents.places?.[key]?.[kind]) { docs[kind] = 0; continue; }
        if (missing) { docs[kind] = Object.keys(docAgents.places[key][kind].agents ?? {}).length; continue; }
        try {
          const { scan, matrixCwd, devinImportsStopped } = await docScanContext({ kind, cwd: e.path, place: e.path });
          docs[kind] = docRowMarks({ kind, entries: scan.entries, rawConfig, docAgents, matrixCwd, home: scan.home, devinImportsStopped }).changes;
        } catch { docs[kind] = Object.keys(docAgents.places[key][kind].agents ?? {}).length; }
      }
      // 同じ数を 2 度数えない: 指示・Skills の種類の設定の数は表の数に含める（旧い設定の差分は Skills の選んだ写しだけ）
      const changes = { settings, roots, instruction: docs.instruction, skill: docs.skill, hooks: e.hooks ?? 0 };
      changes.total = changes.settings + changes.roots + changes.instruction + changes.skill + changes.hooks;
      const parent = keys.filter((k) => k !== key && containsPath(k, key)).sort((a, b) => b.length - a.length)[0] ?? null;
      list.push({ id: key, path: e.path, missing, changes, parent: parent ? { id: parent, path: byKey.get(parent).path } : null });
    }
    list.sort((a, b) => (a.missing - b.missing) || a.path.localeCompare(b.path));
    return { places: list };
  },
  // 場所の設定を全部消す（「全体の設定に戻す」「設定を消す」）。設定（context-scans）・表（context-agents）・Hooks（hooks-agents）。見つからない場所も消せる
  removePlace: async ({ place } = {}, actor) => {
    if (!place || place === 'default') throw new OpError('INVALID', t('context.settings.placeRequired'));
    await setContextSettingsWithDocAgents({ place, remove: true }, actor);
    const key = pathKey(place);
    const docAgents = await contextAgents.read();
    if (docAgents.places?.[key]) await contextAgents.removePlace(place, null);
    await hooksAgents.removePlace({ cwd: path.resolve(place) });
    settingsChanged(['context.default'], actor);
    return { ok: true };
  },
  // 読めない context-agents.json を context-agents.broken-<時刻>.json へ退避し、表を触る前の動きに戻す（レビュー M6）。読めるなら何もしない
  repairDocAgents: async (actor) => {
    const done = await contextAgents.repair();
    if (done) settingsChanged(['context.default'], actor);
    return { ok: true, repaired: Boolean(done), backup: done?.backup ?? null };
  },
  plyInstructions: async () => { await loadAccountInstructions(); return instructionsState(); },
  // 承認カードの前後。どちらも重ねた今の姿（変更が account でも host でも、効く値で比べる）
  plyInstructionItems: async () => { await loadAccountInstructions(); return effectiveInstructions(); },
  previewPlyInstructions: (action) => planInstructions(action).effective,
  setPlyInstructions: async (action, actor) => {
    await loadAccountInstructions();
    const { scope: _scope, ...rest } = action ?? {};
    if (action?.action === 'move') {
      // 層のあいだで移す。受け取る側に先に書き、そのあとで元を外す（途中で止まっても指示が消えない。重なった間は同じ id が 2 つの層にあるだけ）
      const args = { id: action.id, to: action.to, leaveAccount: action.leaveAccount };
      const wrap = (fn) => { try { return fn(); } catch (e) { throw e?.code ? new OpError(e.code, e.message) : e; } };
      const first = wrap(() => moveInstruction(hostInstructionsCache, accountInstructionsCache, args));
      if (action.to === 'account') {
        let next = null;
        await pleiadLayerFiles.account.update('instructions', (cur) => {
          next = wrap(() => moveInstruction(hostInstructionsCache, normalizeAccountInstructions(cur), args)).account;
          return { items: next };
        });
        accountInstructionsCache = next;
        await applyInstructions(first.host);
      } else {
        await applyInstructions(first.host);
        let next = null;
        await pleiadLayerFiles.account.update('instructions', (cur) => {
          next = normalizeAccountInstructions(cur).filter(i => i.id !== action.id);
          return { items: next };
        });
        accountInstructionsCache = next;
      }
    } else if (action?.scope === 'account') {
      // 読み直してから変える（同期で届いた変更を上書きしない）。保存した値で今の層を置き換える
      let next = null;
      await pleiadLayerFiles.account.update('instructions', (cur) => {
        next = changeAccountInstructions(normalizeAccountInstructions(cur), rest, currentLocale());
        return { items: next };
      });
      accountInstructionsCache = next;
    } else {
      await applyInstructions(planInstructions(action).host);
    }
    settingsChanged(['plyInstructions'], actor);
    return instructionsState();
  },
  // Pleiad の Skills（core/pleiad-skills.mjs）。名前なしは一覧、あれば本文つきの 1 件
  pleiadSkills: async ({ name } = {}) => (name ? pleiadSkills.get(name) : { skills: await pleiadSkills.list() }),
  savePleiadSkill: async (args, actor) => {
    const out = await pleiadSkills.save(args);
    settingsChanged(['plyInstructions'], actor);
    return out;
  },
  setPleiadSkill: async (args, actor) => {
    const out = await pleiadSkills.setState(args);
    settingsChanged(['plyInstructions'], actor);
    return out;
  },
  deletePleiadSkill: async ({ name }, actor) => {
    const out = await pleiadSkills.remove(name);
    settingsChanged(['plyInstructions'], actor);
    return out;
  },
  refresh: (sessionId) => contextSession.refresh(sessionId),
  setSessionMcp: (sessionId, name, removed) => contextSession.setMcp(sessionId, name, removed),
  removedMcp: async (sessionId) => {
    const live = runtime.turns.get(sessionId)?.contextRecord;
    return (live ?? (await store.get(sessionId)).contextSession)?.policy?.removedMcp ?? [];
  },
  // ---- 中身を読む（context.session・diff・scan・skills・agentMcp・nativeInstructions・findings）。WS の同じ名前のコマンドがしていた処理
  // 会話の文脈。固定された会話だけ、今のファイルと突き合わせる（ネイティブの会話では探索しない）。ほかの探索が走っている間は突き合わせを飛ばす
  session: async (sessionId, { compare = true, lock = null } = {}) => {
    const saved = sessionId ? (await store.get(sessionId)).contextSession : null;
    if (!saved?.report) return null;
    let changed = null;
    if (saved.pin && compare && !lock?.busy()) {
      try { changed = lock ? await lock.run(() => pinChanges(saved)) : await pinChanges(saved); }
      catch { changed = null; }
    }
    return { report: saved.report, owners: saved.policy?.owners ?? saved.report.owners, pinned: Boolean(saved.pin), changed,
      startedAt: saved.policy?.at ?? null, refreshedAt: saved.policy?.refreshedAt ?? null, removedMcp: saved.policy?.removedMcp ?? [], added: saved.added ?? [],
      // バックエンドが発言の前に足したネイティブの指示ファイル（agy のカスタムエージェントが読めない分。issue #107）
      nativeInjected: saved.nativeInjected ?? null,
      plyParts: saved.plyParts ?? null,
      claudeConnectors: await sessionConnectorsInfo(sessionId) };
  },
  diff: (sessionId) => contextSession.diff(sessionId),
  agentMcp: async (cwd) => contextSession.agentMcp((await contextSettings.get(cwd ?? process.cwd())).cwd),
  nativeInstructions: async (cwd, backend) => contextSession.nativeInstructions((await contextSettings.get(cwd ?? process.cwd())).cwd, backend),
  findings: async (sessionId, cwd, backend) => contextSession.findings(sessionId, (await contextSettings.get(cwd ?? process.cwd())).cwd, backend),
  // place: 'default' なら場所ごとの上書きを使わず既定だけで探す（設定の「すべての場所」）。scope: 'user' ならユーザーの範囲（home と足した場所）だけ、'directory' なら作業場所の範囲だけ
  scan: async ({ cwd, place, scope } = {}) => scanContext(await contextSettings.get(cwd ?? process.cwd(), { level: place === 'default' ? 'default' : null }),
    { plyServers: await plyMcp.scanInput(), ...(scope === 'user' || scope === 'directory' ? { scopes: [scope] } : {}) }),
  // 入力欄の「/」の候補。コンテキストの画面と同じ探索・名前×エージェントの表に従い、有効なスキルだけを返す
  // progress: 渡すと読めた分から知らせる（入力欄の「/」の progressive。skills-progressive.mjs）。progress({ read, total, list }) の list は、その時点の候補の並びを作る関数
  // signal: 止められる（progress と一緒に渡す。止まると SCAN_ABORTED で落ちる）
  skills: async (cwd, backend = null, { progress = null, signal = null } = {}) => {
    const target = cwd ?? process.cwd();
    const [effective, rawConfig, docAgents] = await Promise.all([
      contextSettings.get(target),
      contextSettings.read(),
      contextAgents.read(),
    ]);
    const sourceState = resolveEffectiveDocSource(rawConfig, docAgents, effective.cwd, 'skill');
    const agent = backend && DOC_AGENT_IDS.includes(backend) ? backend : null;
    // 候補の並びは Skills だけを使うので、進みを知らせるときは Skills だけを探す
    const watch = (render) => (progress ? { progress: (p) => progress({ read: p.read, total: p.total, list: () => render(p) }), only: ['skill'], signal } : {});
    if (!sourceState.touched && !agent) return skillList(await scanContext(effective, { ...SCAN_OPTIONS, ...watch((p) => skillList({ entries: p.entries })) }));
    const stopped = progress ? await hooksAgents.devinImportsStopped(effective.cwd) : null;
    const render = (entries, home, devinImportsStopped) => {
      const matrix = buildDocMatrix({ kind: 'skill', entries, legacyConfig: rawConfig, docAgentsConfig: docAgents, cwd: effective.cwd, home, devinImportsStopped });
      const chosen = matrix.rows
        .filter((row) => (agent ? Boolean(row.cells[agent]?.on) : row.anyOn))
        .map((row) => ({ ...row.chosen, status: 'candidate' }));
      return skillList({ home, entries: chosen });
    };
    const [scan, devinImportsStopped] = await Promise.all([
      scanContext({ cwd: effective.cwd, plan: docScanPlan(effective.plan, 'skill') },
        { ...SCAN_OPTIONS, plyServers: await plyMcp.scanInput(), ...watch((p) => render(p.entries, p.home, stopped)) }),
      progress ? stopped : hooksAgents.devinImportsStopped(effective.cwd),
    ]);
    return render(scan.entries, scan.home, devinImportsStopped);
  },
  // 入力欄の「/」の候補を、読めた分から返す（コマンド slashSkills の progressive）。同じ場所の 2 つ目の呼び出しは、走っている探索に合流する。
  // 探索を始めた呼び出しの間だけ探索の錠を持つ（lock。接続ごと）。続き・合流の呼び出しは錠を使わない
  // lock は接続ごとの錠で、探索の持ち主も兼ねる（同じ接続が別の場所を始めたら、前の探索は止める。接続が切れても止める。skillRuns.abortOwner）
  skillsProgressive: ({ cwd, backend = null, scan, after, gen, lock = null }) => skillRuns.poll({
    key: `${cwd ?? ''}\0${backend ?? ''}`, scan, after, gen, owner: lock,
    start: ({ progress, signal }) => (lock ? lock.run(() => opsContext.skills(cwd, backend, { progress, signal })) : opsContext.skills(cwd, backend, { progress, signal })),
  }),
  abortSkills: (lock) => skillRuns.abortOwner(lock),
};

/**
 * コンテキストの探索の錠（探索は 1 つずつ。走っている間の 2 つ目は SCAN_BUSY）。画面は接続ごと（ws.contextScanning）、
 * AI・CLI はまとめて 1 つ（agentScanLock）。context.* の操作が ctx.scanLock で受け取る
 */
function scanLockOf(holder) {
  return {
    busy: () => holder.contextScanning === true,
    run: async (fn) => {
      if (holder.contextScanning) throw Object.assign(new Error(t('scan.busy')), { code: 'SCAN_BUSY' });
      holder.contextScanning = true;
      try { return await fn(); } finally { holder.contextScanning = false; }
    },
  };
}
const agentScanLock = scanLockOf({});

// git の動き（git.*。core/ops/git.mjs）の本体。作業場所は会話の cwd。git が無い・git 管理外は git: null
const opsGit = {
  status: async (args) => {
    const cwd = await gitCwd(args);
    if (!cwd) return { git: null };
    return { git: await gitActivity.status(cwd, { fresh: args?.fresh === true }) };
  },
  // 右パネルの git の面。sweep: 開いたときに片付けられる worktree を片付ける（画面だけ）
  panel: async (args, { sweep = false } = {}) => {
    const sessionId = args?.sessionId;
    const cwd = await gitCwd(args);
    const only = ['changes', 'light', 'count'].includes(args?.only) ? args.only : null;
    const state = cwd ? await gitActivity.status(cwd, { fresh: only !== 'changes' && only !== 'count' }) : null;
    if (!state) return { git: null };
    // 新しいタブの「変更 N ファイル」だけ。一覧・worktree・会話の記録は読まない（変更のページと同じ定義の件数）
    if (only === 'count') {
      const files = await gitActivity.changeCount(cwd);
      return { git: state, changes: files == null ? null : { range: 'uncommitted', total: { files, add: 0, del: 0 }, files: [] }, at: Date.now() };
    }
    // 変更の一覧だけで足りるときは、会話の記録も worktree の一覧も読まない
    if (only === 'changes') return { git: state, changes: await gitActivity.changes(cwd, sessionId), at: Date.now() };
    if (sweep) {
      const repo = await worktreeHost.repoOf(cwd);
      worktreeSweepSoon(repo ? { repoDir: worktreeHost.repoDirOf(repo), throttleMs: WORKTREE_PANEL_SWEEP_MS } : {});
    }
    const worktrees = only === 'light' ? { current: null, leftovers: [] } : { current: await worktreeHost.worktrees.byPath(cwd).then(e => (e ? publicWorktree(e) : null)).catch(() => null), leftovers: await worktreeHost.leftovers({ cwd }).catch(() => []) };
    const backend = sessionId ? await resolveBackendForSession(sessionId) : null;
    const timeline = sessionId ? timelineOf((await history.loadTranscript(sessionId, backend).catch(() => ({ messages: [] }))).messages) : [];
    const changes = await gitActivity.changes(cwd, sessionId);
    return { git: state, timeline, changes, worktrees, at: Date.now() };
  },
  // 会話の PR（会話が作ったもの＋委譲した子の会話が作ったもの）。states: false は gh を呼ばず、覚えている番号・URL だけ（先に番号を出すため）。
  // 自分の会話の分は履歴からも拾い直す。子の分は今から作る PR の覚え書きだけ（昔の PR は戻さない）
  prs: async (args) => {
    const sessionId = args?.sessionId;
    if (!sessionId) return { prs: [], reason: null };
    const entry = await store.get(sessionId);
    const backend = await resolveBackendForSession(sessionId).catch(() => null);
    const past = backend ? timelineOf((await history.loadTranscript(sessionId, backend).catch(() => ({ messages: [] }))).messages).filter(e => e.kind === 'pr') : [];
    const children = await Promise.all((agentTasks?.descendants([sessionId]) ?? []).filter(r => r.sessionId).map(async r => ({ prs: (await store.get(r.sessionId)).prs ?? [] })));
    const list = unionPrs([...(entry.prs ?? []), ...past.map(e => ({ number: e.number, url: e.url, at: e.at }))], children);
    if (args?.states === false) return { prs: list.slice(0, PR_READ_MAX).map(basicPr), reason: null };
    return prReader.read(list);
  },
  diff: async (args) => {
    const cwd = await gitWorktreeCwd(args);
    const opts = { stage: args?.stage, commit: args?.commit, from: args?.from, to: args?.to, orig: args?.orig, context: args?.context, after: args?.after === true };
    return { diff: cwd ? await gitActivity.diff(cwd, args?.sessionId, String(args?.path ?? ''), opts) : null };
  },
  // コミットの履歴（グラフ）の 1 ページ。skip は読み飛ばす件数
  history: async (args) => {
    const cwd = await gitCwd(args);
    return { history: cwd ? await gitActivity.commits(cwd, { limit: args?.limit, skip: args?.skip }) : null };
  },
  // コミット 1 つの題・本文と変わったファイル
  commit: async (args) => {
    const cwd = await gitCwd(args);
    return { commit: cwd ? await gitActivity.commit(cwd, args?.hash) : null };
  },
  // このリポジトリの作業場所（git worktree）の一覧。Pleiad の台帳と突き合わせ、ふつうの git worktree add で作ったものも出す
  worktrees: async (args) => {
    const cwd = await gitCwd(args);
    const info = cwd ? await gitInfo.repoInfo(cwd) : null;
    // 一覧だけ（パネルを開いたとき。git は worktree list の 1 回）。各 worktree の状態は、作業場所のタブを開いたときに読む
    if (args?.only === 'list') {
      const listed = info ? await gitHistory.listWorktrees(info.root) : null;
      if (!listed) return { worktrees: null };
      const { list: _raw, ...light } = listed;
      return { worktrees: { ...light, partial: true } };
    }
    const view = info ? await gitHistory.readWorktrees(info.root) : null;
    if (!view) return { worktrees: null };
    const [ledger, left, all] = await Promise.all([worktreeHost.worktrees.list().catch(() => []), worktreeHost.leftovers({ cwd }).catch(() => []), store.getAll().catch(() => ({}))]);
    const rows = await Promise.all(view.rows.map(async (row) => {
      const entry = ledger.find(e => e.state === 'ready' && sameDir(e.path, row.path));
      if (row.here) return { ...row, kind: 'here' };
      if (!entry) {
        // Pleiad の形なのに台帳に無い（Issue #728）。理由「台帳の外」と片付けの操作を出す
        const stray = left.find(l => l.reason === 'stray' && sameDir(l.path, row.path));
        return stray ? { ...row, kind: 'left', leftover: stray } : { ...row, kind: 'plain' };
      }
      const leftover = left.find(l => l.id === entry.id);
      const users = await worktreeHost.users(entry, all).catch(() => ({ busy: [], attached: [] }));
      const busy = users.busy.length || users.attached.length;
      const who = users.attached.map(a => all?.[a.sessionId]?.title).find(Boolean) ?? '';
      if (busy) return { ...row, kind: 'busy', who, ...(leftover ? { leftover } : {}) };
      if (leftover) return { ...row, kind: 'left', leftover };
      return { ...row, kind: 'clean' };
    }));
    // Git の登録だけ先に外れて一覧に出ない残りも、消せなかった理由とやり直しの操作が見えるよう足す
    for (const leftover of left) {
      if (rows.some(row => sameDir(row.path, leftover.path))) continue;
      rows.push({ path: leftover.path, branch: leftover.branch, head: null, detached: false, exists: true, dirty: 0, ahead: 0, at: leftover.at,
        kind: 'left', leftover });
    }
    return { worktrees: { base: view.base, total: view.total, rows } };
  },
  // 作業場所 1 つの中身（主の作業場所の HEAD との分岐点からのコミット済みの変更と、コミットしていない変更）
  worktree: async (args) => {
    const cwd = await gitWorktreeCwd(args);
    const info = cwd ? await gitInfo.repoInfo(cwd) : null;
    if (!info || !args?.worktree) return { worktree: null };
    const list = await worktreeList(info.root);
    const baseHead = list?.[0]?.head ?? null;
    return { worktree: { path: cwd, ...(await gitHistory.readWorktreeDetail(info.root, cwd, baseHead)) } };
  },
};

// 会話のシェル（shell.*。core/ops/shell.mjs）の本体。WS の runShell・stopShell・skipShell がしていた処理
const opsShell = {
  // 承認カードの 1 文の材料（どの会話で・どこで動くか）
  describe: async (sessionId) => {
    const meta = await store.get(sessionId).catch(() => ({}));
    const backend = await resolveBackendForSession(sessionId).catch(() => null);
    return { backend: backend?.id ?? null, cwd: meta?.cwd ?? null, title: await conversationTitleOf(sessionId).catch(() => '') };
  },
  // 人の `!` と同じ。承認モードは掛けない（AI の呼び出しは操作の一覧の guarded で聞く）。送信待ちにも送り直しの控えにも積まない
  run: async (args) => withWritableSession(args.sessionId, () => opsShell.runWritable(args)),
  runWritable: async ({ sessionId, runId, command, cwd: asked }) => {
    const backend = sessionId ? refuseRetired(await resolveBackendForSession(sessionId)) : null;
    if (!backend) throw new Error(t('session.notFound'));
    if (!shellMode(backend)) throw Object.assign(new Error(t('shell.unavailable')), { code: 'SHELL_UNAVAILABLE' });
    const sidecar = await store.get(sessionId);
    // 次の送信でエージェントが替わる予約がある。渡す先がホストで走らせる形でなければ走らせない（渡せないまま残るため）
    const reservedId = sidecar.nextSettings?.backend;
    if (reservedId && reservedId !== backend.id && !(shellMode(backend) === 'host' && shellMode(getBackend(reservedId)) === 'host')) throw Object.assign(new Error(t('shell.unavailable')), { code: 'SHELL_UNAVAILABLE' });
    // Codex はスレッドができてから（最初の発言の後）
    if (shellMode(backend) === 'native' && !(await backend.shellReady?.(sessionId) ?? true)) throw Object.assign(new Error(t('shell.notStarted')), { code: 'SHELL_NOT_STARTED' });
    // Codex はターンの間（始める準備の間も）に走らせない。`!` がそのターンに入り、発言にモデルが返答しないまま閉じる（codex-cli 0.156.1 で確認）
    if (shellMode(backend) === 'native' && sessionBusy(sessionId)) throw Object.assign(new Error(t('shell.busy')), { code: 'SHELL_BUSY' });
    // 送信済みの会話は会話の作業ディレクトリ。まだ送っていない会話は入力欄で選んでいる場所
    const cwd = !sidecar.unsent && sidecar.cwd ? sidecar.cwd : typeof asked === 'string' && asked.trim() ? asked.trim() : sidecar.cwd;
    if (!cwd || !(await fs.stat(cwd).then(st => st.isDirectory(), () => false))) throw Object.assign(new Error(t('shell.noCwd')), { code: 'SHELL_NO_CWD' });
    return shellRuns.start({ sessionId, runId, command, cwd, backend });
  },
  wait: (runId, ms) => shellRuns.wait(runId, ms),
  stop: (runId) => ({ stopped: shellRuns.stop(runId) }),
  // 行ごとの「渡さない」。ホストで走らせる会話だけ。Codex は結果がエージェントの会話に入っていて外せない
  skip: async ({ sessionId, runId, skip }) => {
    return withWritableSession(sessionId, () => opsShell.skipWritable({ sessionId, runId, skip }));
  },
  skipWritable: async ({ sessionId, runId, skip }) => {
    const backend = sessionId ? await resolveBackendForSession(sessionId) : null;
    if (!backend) throw new Error(t('session.notFound'));
    try {
      return await shellRuns.setSkip({ sessionId, runId, skip: Boolean(skip), backend });
    } catch (e) {
      if (e?.code === 'SHELL_UNAVAILABLE') throw Object.assign(new Error(t('shell.skipUnavailable')), { code: e.code });
      if (e?.code === 'SHELL_HANDING') throw Object.assign(new Error(t('shell.handing')), { code: e.code });
      if (e?.code === 'SHELL_HANDED') throw Object.assign(new Error(t('shell.alreadyHanded')), { code: e.code });
      throw e;
    }
  },
};

// バックグラウンドの処理・サブエージェント・エージェントの切り替え・グループ（core/ops/session-work.mjs）の本体。WS の同じ名前のコマンドがしていた処理
const opsSessionWork = {
  // 切り替えの見込み: 今のエージェントと承認モード、切り替え先と、切り替えたときの承認モード（切り替え先の最初のモード。core/conversations.mjs の switchBackend）
  switchPlan: async (sessionId, targetId) => {
    assertBackendAllowed(targetId);
    const source = await resolveBackendForSession(sessionId).catch(() => null);
    if (!source) return null;
    const mode = await resolveMode(sessionId, undefined, source).catch(() => Object.keys(source.modes())[0] ?? 'default');
    const target = getBackend(targetId);
    const toMode = target ? Object.keys(target.modes())[0] ?? 'default' : null;
    return { title: await conversationTitleOf(sessionId).catch(() => ''), from: { backend: source.id, mode, position: source.modes()[mode] ?? null },
      to: target ? { backend: target.id, label: target.label ?? target.id, mode: toMode, position: target.modes()[toMode] ?? null } : null };
  },
  switchBackend: (sessionId, targetId) => withWritableSession(sessionId, () => opsSessionWork.switchWritableBackend(sessionId, targetId)),
  switchWritableBackend: async (sessionId, targetId) => {
    assertBackendAllowed(targetId);
    if (runtime.turns.has(sessionId) || switching.has(sessionId) || forking.has(sessionId)) throw new Error(t('session.finishBeforeSwitch'));
    compactionScheduler.cancel(sessionId);
    markSwitching(sessionId, 'switchBackend');
    try {
      const source = refuseRetired(await resolveBackendForSession(sessionId));
      const target = getBackend(targetId);
      if (!source || !target) throw new Error(t('agents.notFound'));
      await switchBackend(sessionId, source, target);
      // 入力欄の `!`: 走っている分は止め、渡していない分は捨てる（前のエージェントの形でしか渡せない）
      if (source.id !== target.id) await shellRuns.switched(sessionId, source, target);
      // 接続先はエージェントごとの形式なので、エージェントが変わったら変えた先の既定（「既定にする」を押したもの。無ければ公式）に置き直す
      if (source.id !== target.id) await store.setSessionData(sessionId, 'compatEndpoint', endpointCapable(target) ? await compatEndpoints.defaultFor(target.id) : '');
      await savePref("backend", target.id);
      emitGlobal({ type: "backend", sessionId, backend: target.id });
      return { sessionId, backend: target.id };
    } finally {
      unmarkSwitching(sessionId); notifyFree(sessionId);
      completionNotices.changed(sessionId);
    }
  },
  // グループから外す / 戻す。まとまりは親子と状態から決まるので、覚えるのは「外した」ことだけ
  setGrouped: async (sessionId, ungrouped) => {
    await store.setSessionData(sessionId, "ungrouped", ungrouped ? true : null);
    emitGlobal({ type: "group", sessionId, ungrouped: Boolean(ungrouped) });
    return { sessionId, ungrouped: Boolean(ungrouped) };
  },
  // 会話の裏の処理の一覧（ターンの外で動いているものと、走っているターンのもの）
  backgroundTasks: (sessionId) => {
    const rows = [...(runtime.background.get(sessionId)?.tasks ?? []), ...(runtime.turns.get(sessionId)?.info.background ?? []), ...shellBackground(sessionId)];
    return rows.filter((x, i) => x?.id && rows.findIndex((y) => y?.id === x.id) === i);
  },
  // 詳細の読み出しは停止から独立した操作
  background: async (sessionId, taskId) => {
    const found = findBackgroundTask(sessionId, taskId);
    // 一覧から外れた（終わった）もの。pleiad_shell のジョブか、まだ走っているターンが終わった直後の出力を読める（Claude の getTaskOutput）
    if (!found) return { task: await SHELL_JOBS_HOST.getBackgroundTask(sessionId, taskId) ?? await runtime.turns.get(sessionId)?.backend?.getBackgroundTask?.(sessionId, taskId) ?? null };
    const detail = await found.backend?.getBackgroundTask?.(sessionId, taskId);
    return { task: detail ?? { ...found.task, status: 'running', output: null } };
  },
  // ターンの中断（abort）とは別に、裏の作業を1本止める
  stopBackground: async (sessionId, taskId) => {
    const found = findBackgroundTask(sessionId, taskId);
    if (!found) throw new Error(t('background.notRunning'));
    if (!found.backend?.stopBackground) throw Object.assign(new Error(t('background.cannotStop', { backend: found.backendId })), { code: 'UNSUPPORTED' });
    const res = await found.backend.stopBackground(sessionId, taskId);
    return { stopped: res?.stopped !== false };
  },
  // サブエージェントの会話を読む。表示に要る最小形へ落とす。
  // window（画面だけが付ける）は会話の履歴と同じ頼み（serveHistory）: 末尾の窓（tail・tailBytes）、持っている先頭が合うときだけの続き（from・check）、
  // 上へ巻いたときの遡り（older）。長い子を開くたびに全部（数百件・数 MB）を運んで組み直さないため。無ければ今までどおり全部
  readSubagent: async (sessionId, agentId, window = null) => {
    const started = performance.now();   // serverMs: 画面の会話を開く印（history-open）が、要求から返事までの待ちと分けて残す
    // transcript が消えた子は、親の会話の記録に残る委譲ツールの結果だけを返す（空のカードにしない。内容が無い印は missingContent）
    const recordedToolId = typeof agentId === 'string' && agentId.startsWith('record:') ? agentId.slice('record:'.length) : null;
    if (recordedToolId) {
      const hit = await recordedSubagentCall(sessionId, recordedToolId);
      const text = typeof hit?.result?.text === 'string' ? hit.result.text : '';
      return { agentId, sessionId, origin: recordedToolId, prompt: hit?.prompt ?? null, missingContent: true,
        messages: text ? [{ role: 'assistant', text, at: hit?.at ?? null }] : [], serverMs: Math.round(performance.now() - started) };
    }
    const backend = await resolveBackendForSession(sessionId);
    if (!backend?.getSubagentMessages) return { agentId, sessionId, messages: [], serverMs: Math.round(performance.now() - started) };
    const raw = await backend.getSubagentMessages(sessionId, agentId, { limit: 500 }).catch(() => []);
    const messages = [];
    for (const m of raw) {
      const tools = (m.toolCalls ?? []).map((c) => c.name);
      if (!m.text && !m.thinking && tools.length === 0) continue;   // ツールの戻りだけの行は出さない
      // 入力と結果も渡す。名前だけだと、画面のカードが空の入力 {} になって何をしたのか読めない
      messages.push({ role: m.role, text: m.text, tools: tools.length ? tools : null,
        ...(m.toolCalls?.length ? { toolCalls: m.toolCalls } : {}), ...(m.thinking ? { thinking: m.thinking } : {}),
        ...(m.model ? { model: m.model } : {}), at: m.at ?? null });
    }
    // 依頼文。記録に依頼の発言が入らないエージェントがあるので、走っているターンが覚えた委譲ツールの入力から渡す。
    // ターンが終わった後は web が親の会話のツール呼び出し（origin の id）から拾う
    const turn = runtime.turns.get(sessionId);
    const origin = turn?.subagentOrigins.get(agentId) ?? null;
    let served = window && typeof window === 'object' ? serveHistory({ messages, presents: [] }, window) : { messages };
    // 続きが合わずに窓を返すとき（途中の発言にツールの結果が付いた など）、画面が持っている先頭（keep）より後ろからの窓だと、上へ巻いて足した分が消える。
    // そのときは持っている先頭からちょうどを返す（画面は同じ発言の行を残し、変わった行だけを作り直す）。
    // 窓の頭寄せ（windowStart が依頼の発言まで遡る）はしない。遡ると、画面が持っていない手前の行まで足して巻いた位置がずれる
    const keep = window?.keep;
    if (Number.isInteger(keep) && keep >= 0 && keep < messages.length && !Number.isInteger(served.from) && !served.older && !served.stale && served.base > keep) {
      served = { messages: messages.slice(keep), presents: [], base: keep, total: messages.length, presentBase: 0, presentTotal: 0 };
    }
    return { ...served, agentId, sessionId, origin, prompt: origin ? turn.taskHints.get(origin)?.prompt ?? null : null,
      messages: served.messages ?? [], serverMs: Math.round(performance.now() - started) };
  },
  // 会話の中の委譲ツールのカードから、それが生んだサブエージェントを引く（終わってターンの一覧から外れた子を開くため）
  findSubagent: async (sessionId, toolId) => {
    const backend = await resolveBackendForSession(sessionId);
    if (backend?.listSubagents && backend.getSubagentOrigin) {
      for (const id of await backend.listSubagents(sessionId).catch(() => [])) {
        if (await backend.getSubagentOrigin(sessionId, id).catch(() => null) === toolId) return { agentId: id, ...(await subagentStateOf(backend, sessionId, id)) };
      }
    }
    // ネイティブの記録に子が残っていなくても、親の会話の委譲ツールの結果があればカードを開ける（中身は読めない印付き）
    const recorded = await recordedSubagentCall(sessionId, toolId);
    if (recorded) return { agentId: `record:${toolId}`, missingContent: true,
      status: recorded.result ? (recorded.result.isError ? 'failed' : 'completed') : null, startedAt: recorded.at, endedAt: recorded.result ? recorded.at : null };
    return { agentId: null };
  },
  // 会話のサブエージェントの一覧（生んだ委譲ツールの id と、分かれば状態・依頼の最初の行）。
  // description は、ターンの外に出た子（委譲した子の会話の孫）を一覧に残す画面が、見出しにする
  // 作業の一覧の 1 ページに出す親の子の行。行に出すもの（見出し・状態・origin）だけを、offset 件目から rows 件まで読む。
  // 見出しは subagentHeading（最初の 5 件の発言の最初の行）。その範囲の外の子は読まず、数（total）だけ返す
  subagentPage: async (sessionId, rows, offset = 0) => {
    const backend = await resolveBackendForSession(sessionId);
    if (!backend?.listSubagents) return { total: 0, children: [] };
    const ids = await backend.listSubagents(sessionId).catch(() => []);
    const children = await Promise.all(ids.slice(offset, offset + rows).map(async (id) => ({ agentId: id,
      origin: backend.getSubagentOrigin ? await backend.getSubagentOrigin(sessionId, id).catch(() => null) : null,
      description: await subagentHeading(backend, sessionId, id),
      ...(await subagentStateOf(backend, sessionId, id)) })));
    return { total: ids.length, children };
  },
  subagents: async (sessionId) => {
    const backend = await resolveBackendForSession(sessionId);
    if (!backend?.listSubagents) return [];
    const ids = await backend.listSubagents(sessionId).catch(() => []);
    return Promise.all(ids.map(async (id) => ({ agentId: id, origin: backend.getSubagentOrigin ? await backend.getSubagentOrigin(sessionId, id).catch(() => null) : null,
      description: await subagentHeading(backend, sessionId, id),
      ...(await subagentStateOf(backend, sessionId, id)) })));
  },
};
/** 親の会話の記録にある委譲ツールの呼び出し。transcript が消えたサブエージェントの、結果と依頼の出どころ */
async function recordedSubagentCall(sessionId, toolId) {
  if (!sessionId || !toolId) return null;
  const record = await conversation(sessionId).catch(() => null);
  for (const message of [...(record?.messages ?? [])].reverse()) {
    for (const call of message.toolCalls ?? []) {
      if (call?.id !== toolId) continue;
      const input = call.input && typeof call.input === 'object' ? call.input : {};
      const prompt = input.prompt ?? input.task ?? input.description ?? null;
      return { result: call.result ?? null, prompt: typeof prompt === 'string' ? prompt : null, at: message.at ?? null };
    }
  }
  return null;
}
/** サブエージェントの見出し: 最初の発言の最初の行（120 字まで。読めなければ null） */
async function subagentHeading(backend, sessionId, id) {
  if (typeof backend.getSubagentMessages !== 'function') return null;
  const msgs = await backend.getSubagentMessages(sessionId, id, { limit: 5 }).catch(() => []);
  const said = msgs.map((m) => m.text).find(Boolean);
  return said ? String(said).split(/\r?\n/).find(Boolean)?.slice(0, 120) ?? null : null;
}
/** サブエージェントの状態（取れないエージェントは null） */
async function subagentStateOf(backend, sessionId, id) {
  const raw = typeof backend.getSubagentState === 'function' ? await backend.getSubagentState(sessionId, id).catch(() => null) : null;
  const state = raw && SUBAGENT_STATUS.has(raw.status) ? raw : null;
  return { status: state?.status ?? null, startedAt: state?.startedAt ?? null, endedAt: state?.endedAt ?? null };
}

// リモート（core/ops/remote.mjs）の本体。秘密・トークンは返さない（core/remote/connector.mjs）
const opsRemote = {
  // agentLines: この PC の AI からほかの PC へ任せる線の、ホストごとの状態（main が持つ。デスクトップ版の外では null）
  status: async () => ({ ...(await remoteStatus()), agentLines: await remoteAgentLinesNow() }),
  setResident: async (patch) => {
    await residentPrefs.set({ sleep: patch.sleep });
    const status = await remoteStatus();
    emitGlobal({ type: 'remoteStatus', status, sessionId: null });
    postResident({ status });
    return status;
  },
};

/** 変更の記録に残す値（長いものは切る。秘密は設定に持たないので入らない） */
const clipValue = (value) => { const text = JSON.stringify(value) ?? 'null'; return text.length > 300 ? `${text.slice(0, 299)}…` : text; };

// 出している設定の変更の承認カード（requestId -> 取り下げ用の AbortController）。カードはメモリだけで、台帳は settingApprovals
const settingCards = new Map();

// ---- 承認・質問のカードの控え ------------------------------------------------
// 現在の一覧は runtime.waiting。DB の waiting_cards の行は再起動後の復元に使う。
// 起動で行を読み、付け直したターンが同じ id で出し直したカードは拾い、拾わなかった行は取り下げを会話へ届ける（core/waiting-cards.mjs）
const waitingCards = createWaitingCards({
  load: () => store.loadWaitingCards(),
  put: card => store.putWaitingCard(card),
  remove: ids => store.removeWaitingCards(ids),
  log: line => console.error(line),
});
// 行に置く中身の上限。入力（Write の本文など）は大きく、秘密も混ざりうるので、切り詰めて種別と見出しだけ残す。
// stops に出す対象（target）は、切り詰める前の payload から作る
const WAITING_INPUT_MAX = 4 * 1024;
const WAITING_PAYLOAD_MAX = 16 * 1024;
function compactWaitingPayload(payload) {
  const out = { ...payload };
  if (out.input && typeof out.input === 'object' && JSON.stringify(out.input).length > WAITING_INPUT_MAX) out.input = { truncated: true };
  if (JSON.stringify(out).length <= WAITING_PAYLOAD_MAX) return out;
  if (out.settingChange) out.settingChange = { ...out.settingChange, rows: [] };
  delete out.questions;
  if (JSON.stringify(out).length <= WAITING_PAYLOAD_MAX) return out;
  return { type: out.type, kind: out.kind, toolName: out.toolName, sessionId: out.sessionId ?? null, toolUseID: out.toolUseID,
    title: out.title, conversationTitle: out.conversationTitle, truncated: true };
}

/**
 * 会話の承認カードで設定の変更を聞く（registry.invoke の approve）。カードを出し、答えを待たずに { pending: true, requestId } を返す。
 * カードは期限なしで残り（ターンの終わり・中断・host の不在では取り下げない。detached）、人の答えで決着する。
 * 許可なら proceed()（受領証の照合と実行。値が変わっていれば同じ requestId で聞き直す）を呼び、結果（変えた・拒否・変えられなかった）を
 * その会話へ届ける（settingApprovals。委譲の完了通知と同じ届け方）。同じ会話・同じ設定で待っている古いカードは取り下げ、置き換えたことを届ける。
 */
async function askSettingChange({ op, change, receipt, reason, actor, requestId, proceed }) {
  const sessionId = actor?.sessionId;
  if (!sessionId) return { allow: false, code: 'NEEDS_UI' };
  const turn = runtime.turns.get(sessionId);
  const backend = turn?.backend ?? await resolveBackendForSession(sessionId).catch(() => null);
  const agent = { id: backend?.id ?? '', label: backend?.label ?? '' };
  const key = change.key ?? null;
  const id = requestId ?? `setting-${crypto.randomUUID()}`;
  const pendingKey = change.pendingKey ?? key;
  for (const old of settingApprovals.pendingFor(sessionId, pendingKey, op)) if (old.requestId !== id) await withdrawSettingCard(old.requestId, 'superseded');
  await settingApprovals.add({ requestId: id, sessionId, key: pendingKey, op });
  const ac = new AbortController();
  settingCards.set(id, ac);
  askPermission({
    toolName: 'pleiad_control', input: {}, sessionId, kind: 'tool', canAlways: false, signal: ac.signal, detached: true,
    title: key ? t('permission.settingChange', { agent: agent.label, key }) : t('permission.opApproval', { agent: agent.label, op }),
    // words: 承認カードの言葉の組（defineOp の approvalWords。無ければ画面が共通の言葉にする）
    settingChange: { op, key: key ?? op, requestId: id, ...(change.words ? { words: change.words } : {}), rows: change.rows ?? [], ...(change.note ? { note: change.note } : {}), loosens: Boolean(change.loosens), ...(reason ? { reason } : {}), receipt, agent },
  }).then(async (answer) => {
    if (settingCards.get(id) === ac) settingCards.delete(id);
    // 取り下げた（置き換え）なら、取り下げた側が結果を積む
    if (ac.signal.aborted) return;
    if (!answer?.allow) return finishSettingApproval(id, 'denied');
    let r;
    try { r = await proceed(); } catch (e) { r = { ok: false, error: String(e?.message ?? e) }; }
    // 許可のあとに値が変わっていたので、同じ requestId で聞き直した（新しいカードが出ている）
    if (r?.pending) return;
    await finishSettingApproval(id, r?.ok ? 'allowed' : 'failed', r?.ok ? {} : { error: r?.error ?? r?.code ?? '' });
  }).catch((e) => console.error('  設定の変更の承認に失敗:', String(e?.message ?? e)));
  return { pending: true, requestId: id };
}

/** 設定の変更の承認カードを取り下げ、その結果（outcome）を会話へ届ける */
async function withdrawSettingCard(requestId, outcome) {
  const ac = settingCards.get(requestId);
  settingCards.delete(requestId);
  ac?.abort();
  await finishSettingApproval(requestId, outcome);
}

/** 設定の変更の承認の決着。台帳から外して結果を会話へ届ける列に積み、画面へ決着を知らせる（どの端末のカードも 1 行に畳む） */
async function finishSettingApproval(requestId, outcome, extra = {}) {
  const entry = await settingApprovals.settle(requestId, outcome, extra);
  if (entry) emitGlobal({ type: 'settingApproval', sessionId: entry.sessionId, requestId, outcome });
}

/**
 * 秘密情報の入力のカード（secrets.request）。会話にカードを出し、待たずに返す。人が値を入れて保存したら（secrets.answerRequest）
 * 項目を作ってカードを決着させ、保存した名前だけを会話へ届ける（設定の変更の承認と同じ台帳・同じ届け方）。値はカードにも結果にも載せない
 */
const secretRequests = new Map();   // requestId -> { sessionId, spec, settle }
/** cwd の git の本体のフォルダー（worktree なら元のリポジトリ）。git 管理外なら cwd */
async function mainFolderOf(cwd) {
  const info = cwd ? await gitInfo.repoInfo(cwd).catch(() => null) : null;
  return info ? (info.commonDir.endsWith('/.git') ? info.commonDir.slice(0, -5) : info.root) : cwd;
}
async function requestSecret(ctx, args) {
  const lng = ctx.locale;
  const sessionId = ctx.actor?.sessionId;
  if (!sessionId) throw new OpError('NEEDS_UI', agentT(lng, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'secrets.request' }));
  const name = String(args.name ?? '').trim();
  const sites = (args.sites ?? []).map(normalizeSite).filter(Boolean);
  if (args.kind !== 'login' || name) {
    if (!SECRET_ENV_NAME.test(name)) throw new SecretsError('INVALID_NAME', { name });
    if (reservedEnvName(name)) throw new SecretsError('RESERVED_NAME', { name });
  }
  if (args.kind === 'login' && !sites.length) throw new SecretsError('INVALID_SITE');
  const cwd = await gitCwd({ sessionId }).catch(() => null);
  const folder = args.scope === 'folder' && cwd ? normalizeFolder(await mainFolderOf(cwd)) : null;
  const spec = { kind: args.kind, name: name || null, label: String(args.label ?? '').trim() || name || sites[0] || '', reason: String(args.reason).slice(0, 500),
    sites, username: String(args.username ?? '').trim(), scope: folder ? { folders: [folder] } : 'all' };
  const key = spec.name ?? spec.label;
  const turn = runtime.turns.get(sessionId);
  const backend = turn?.backend ?? await resolveBackendForSession(sessionId).catch(() => null);
  const agent = { id: backend?.id ?? '', label: backend?.label ?? '' };
  const requestId = `secret-${crypto.randomUUID()}`;
  for (const old of settingApprovals.pendingFor(sessionId, key, 'secrets.request')) await withdrawSettingCard(old.requestId, 'superseded');
  await settingApprovals.add({ requestId, sessionId, key, op: 'secrets.request', envRequested: Boolean(spec.name) });
  const ac = new AbortController();
  settingCards.set(requestId, ac);
  askPermission({
    toolName: 'pleiad_control', input: {}, sessionId, kind: 'tool', canAlways: false, signal: ac.signal, detached: true,
    title: t('secrets.requestTitle', { agent: agent.label }),
    secretRequest: { requestId, ...spec, agent },
    onOpen: handle => secretRequests.set(requestId, { sessionId, spec, settle: handle.settle }),
  }).then(async (answer) => {
    secretRequests.delete(requestId);
    if (settingCards.get(requestId) === ac) settingCards.delete(requestId);
    if (ac.signal.aborted) return;
    await finishSettingApproval(requestId, answer?.allow ? 'allowed' : 'denied');
  }).catch((e) => console.error('  秘密情報の入力のカードに失敗:', String(e?.message ?? e)));
  return { status: 'pending', code: 'PENDING_INPUT', requestId, message: agentT(lng, 'ops.secrets.request.pending', { requestId, name: key }) };
}
/** 入力のカードへの人の答え。項目を作り（同じ名前・同じ場所・同じ種類の項目があれば値を差し替え）、カードを決着させる */
async function answerSecretRequest(ctx, args) {
  const r = secretRequests.get(args.requestId);
  if (!r) throw new OpError('ALREADY_RESOLVED', t('approval.alreadyResolved'));
  const { spec } = r;
  const scope = args.scope ?? spec.scope;
  const env = spec.name ? { name: spec.name, scope } : null;
  const listed = await secrets.list();
  const target = normalizeScope(scope);
  const same = env && listed.items.find(i => i.kind === spec.kind && i.env && i.env.name.toUpperCase() === env.name.toUpperCase() && JSON.stringify(i.env.scope) === JSON.stringify(target));
  let id;
  if (same) {
    const value = spec.kind === 'login' ? args.password : args.value;
    await secrets.update(same.id, { ...(spec.kind === 'var' ? { value: args.value ?? '' } : value ? { secretValue: value } : {}),
      ...(args.username !== undefined && spec.kind === 'login' ? { username: args.username } : {}) });
    id = same.id;
  } else {
    ({ id } = await secrets.create({ kind: spec.kind, label: String(args.label ?? '').trim() || spec.label, note: spec.reason, username: args.username ?? spec.username,
      value: args.value, password: args.password, sites: spec.sites, env }, { by: 'human' }));
  }
  r.settle({ allow: true });
  return { id, name: spec.name ?? spec.label };
}
/** ops の ctx.secrets（core/ops/secrets.mjs） */
const secretsOps = {
  store: secrets,
  /** API キーの使い道を、項目と同じ形で（secrets.setUses の危険度の判定と承認カード） */
  async keyUse(id) {
    const key = (await apiKeys.list().catch(() => null))?.keys.find(k => k.id === id);
    if (!key) return null;
    const use = (await secrets.list()).keyUses[id] ?? null;
    return { id, kind: 'apiKey', label: key.label || key.provider, env: use?.env ?? null, sites: [] };
  },
  request: requestSecret,
  answer: answerSecretRequest,
};

/** 設定と操作の承認結果を、エージェントへ渡す文にする。via は、求めた子ではなく依頼元へ届けるときの子（routeSettingNotice） */
function settingNotice(lng, notices, { live = null, sessionId = null } = {}) {
  // i18n-dynamic: agent:ops.settingNotice.
  return notices.map((n) => {
    // 秘密情報の入力のカード（secrets.request）の結果。値は載せず、保存した名前だけ（key に名前を持たせている）
    // i18n-dynamic: agent:ops.secrets.request.notice.
    if (n.op === 'secrets.request') {
      const waiting = n.outcome === 'allowed' && n.envRequested !== false && live && !live.secretsLive;
      return agentT(lng, `ops.secrets.request.notice.${waiting ? 'allowedWaiting' : n.outcome}`, { requestId: n.requestId, name: n.key ?? '', error: n.error ?? '' })
        + (waiting && pleiadShellOffered(sessionId) ? '\n' + agentT(lng, 'ops.secrets.request.notice.plyShell') : '')
        + (n.nextTurn ? '\n' + agentT(lng, 'ops.secrets.request.notice.continue') : '')
        + (n.via ? '\n' + agentT(lng, 'ops.settingNotice.opFromChild', { taskId: n.via.taskId, title: n.via.title ?? '', state: n.via.status }) : '');
    }
    const setting = n.op === 'settings.set' || n.op === 'settings.reset';
    const words = setting ? null : opsRegistry.get(n.op)?.approvalWords ?? 'op';
    const params = setting ? { target: settingTarget(lng, n.op, n.key) } : approvalWords(lng, words);
    const kind = setting ? '' : 'op';
    const outcome = kind + n.outcome[0].toUpperCase() + n.outcome.slice(1);
    return agentT(lng, `ops.settingNotice.${setting ? 'head' : 'opHead'}`, { requestId: n.requestId, status: agentT(lng, `ops.settingNotice.status.${n.outcome}`), words })
      + (n.via ? '\n' + agentT(lng, `ops.settingNotice.${setting ? 'fromChild' : 'opFromChild'}`, { taskId: n.via.taskId, title: n.via.title ?? '', state: n.via.status }) : '')
      + '\n' + agentT(lng, `ops.settingNotice.${setting ? n.outcome : outcome}`, { ...params, error: n.error ?? '' });
  }).join('\n\n');
}

/**
 * 承認の結果（設定の変更・ほかの guarded な操作。settingApprovals に積むものすべて）の届け先（「届け先」）。
 * 承認を求めた会話が委譲の子で、そのタスクが動いていない（完了・失敗・取り消しなど）なら、子の新しいターンは誰にも見られないので、
 * 依頼元の会話へ届ける（via に子のタスクを添える。依頼元は pleiad_task_send で子に続きを頼める）。
 * タスクが動いている（待機・実行中・子のターンが走っている）・依頼元の会話がもう無い・委譲の子でない会話は、求めた会話のまま（null）。
 */
async function routeSettingNotice(notice) {
  const sessionId = notice.sessionId;
  const delegation = (await store.get(sessionId)).delegation;
  if (!delegation?.taskId || !delegation.parentSessionId || delegation.parentSessionId === sessionId) return null;
  const task = agentTasks?.get(delegation.taskId);
  if (!task || task.sessionId !== sessionId || task.parentSessionId !== delegation.parentSessionId) return null;
  if (['queued', 'running', 'cancelling'].includes(task.status) || taskExecutions.has(sessionId)) return null;
  if (!await resolveBackendForSession(delegation.parentSessionId).catch(() => null)) return null;
  return { sessionId: delegation.parentSessionId, via: { taskId: task.taskId, title: task.title ?? null, status: task.status } };
}

function assertOpBackendAllowed(backend) {
  try {
    assertBackendAllowed(backend);
  } catch (err) {
    if (err.code === 'MANAGED_BACKEND_DENIED') throw new OpError(err.code, err.message);
    throw err;
  }
}

function validateManagedOpInput(id, input) {
  if (id === 'delegation.delegate' && input.host !== undefined) return;
  assertOpBackendAllowed(input.backend);
  if (id === 'settings.set' && input.key === 'backend') assertOpBackendAllowed(input.value);
  if (id === 'settings.set' && input.key === 'delegationRouting') {
    for (const candidates of Object.values(input.value?.tiers ?? {})) {
      if (Array.isArray(candidates)) for (const candidate of candidates) assertOpBackendAllowed(parseCandidate(candidate, { allowDefault: true })?.backend);
    }
  }
  if (id === 'bots.update') assertOpBackendAllowed(input.pulse?.backend);
  if (id === 'bots.setRouting') {
    for (const candidates of Object.values(input.settings.tiers)) {
      for (const candidate of candidates) assertOpBackendAllowed(parseCandidate(candidate, { allowDefault: true })?.backend);
    }
  }
  if (id.startsWith('mcp.native')) assertOpBackendAllowed(input.format);
  if (id === 'mcp.import') for (const { format } of input.items) assertOpBackendAllowed(format);
  if (id === 'endpoints.list' || id.startsWith('context.') || id.startsWith('hooks.')) assertOpBackendAllowed(input.agent);
}

/** 委譲のタスクの操作（ctx.delegation。core/ops/delegation.mjs）。所で狭めるのは関所（core/ops/workspace-scope.mjs） */
function opsDelegation() {
  return { list: (owner) => withWorktreeLive(agentTasks?.list(owner) ?? []), get: (taskId, offset) => agentTasks?.get(taskId, offset) ?? null,
    call: (owner, name, args, locale) => callAgentOp(owner, name, args, { locale }),
    instructions: (taskId) => agentTasks.instructions(taskId),
    // 委譲ごとの選択と結果（delegation.stats。core/delegation-stats.mjs）。使用量は子の会話 id で引く（ホストの子は手元に無い）
    attempts: (range) => agentTasks?.attempts(range) ?? [],
    usageOf: (sessionIds, since) => sessionIds.length ? usageStore.records({ sessionIds, since }) : [],
    // ホストに任せた子の会話の経過（delegation.hostView。画面の人だけ。core/remote-delegation.mjs の view）
    hostView: (args) => remoteDelegation.view(args),
    // 画面の「止める」。どの会話の委譲でも止められる（AI は pleiad_task_cancel で自分の子だけ）
    cancel: async (taskId) => {
      const task = agentTasks.get(taskId);
      if (!task) throw new Error(t('delegation.taskNotFound'));
      // 人が止めた。止まったら終了通知を 1 つ依頼元へ届ける
      await agentTasks.cancel(task.taskId, { by: 'human' });
      return agentTasks.get(task.taskId);
    },
    retry: (args) => retryAgentTask(args),
    // 委譲先の自動選択の設定（設定 › 委譲）。キーは返さない（hasKey だけ）。refresh: true なら使用量を取り直してから返す
    routing: async ({ refresh } = {}) => {
      if (refresh && routingSettingsCache.enabled) await routingUsage.refresh();
      return delegationRoutingState();
    },
    providerUsage: (id, { force } = {}) => providerUsageOf({ backend: id }, { force }) };
}

/**
 * 操作の一覧（registry.invoke）へ渡す依存。locale は呼び出し元の言語（会話の言語・PC の言語）。
 * modeOf は束縛された会話の承認モード（引けなければ undefined。policy は弱い側に倒す）。audit は書く操作の記録（by: 'agent'・via・sessionId）
 */
// 持ち物（bot・チャンネル）の持ち主の引き当て。関所（core/ops/workspace-scope.mjs）が、AI の名指しを持ち主のワークスペースで断るのに使う
const opsBelongings = {
  bot: async (id) => (await botHost?.opsDeps().bots.get({ botId: id }).catch(() => null)) ?? null,
  bots: async () => (await botHost?.opsDeps().bots.list().catch(() => null)) ?? [],
  channel: async (id) => {
    const channels = botHost?.opsDeps().channels;
    const ws = await channels?.workspaceOf(id).catch(() => undefined);
    if (ws === undefined) return null;
    // 一時チャット（home）は個人のものだが、人の画面はどのワークスペースでも出す（人の書き込みの安全網は home を断らない）
    const home = ws === null && (await channels.home?.().catch(() => null))?.id === id;
    if (home) return { workspaceId: null, home: true };
    // 共有ホストのメンバーに見える範囲を参加者と bot の DM の作成者で絞る
    const channel = await channels.get({ channelId: id }).catch(() => null);
    return { workspaceId: ws, kind: channel?.kind, people: channel?.people, createdBy: channel?.createdBy };
  },
  // ルーティンの持ち主は、動かす bot（plain なら投稿先のチャンネル）で決まる（core/routines/workspace.mjs）
  routine: async (id) => (await botHost?.opsDeps().routines.get({ routineId: id }).catch(() => null)) ?? null,
  routineWorkspace: (routine) => botHost.opsDeps().routines.workspaceOf(routine),
};

function opsDeps(lng = currentLocale(), { workspaceId, nonOwner = false, actor = null, browserUid = null } = {}) {
  // ワークスペースの範囲。画面の呼び出しは workspaceId を渡す（ブラウザー版はその窓の、デスクトップは選んでいる所）。
  // 渡さない呼び出し（AI・CLI・HTTP の口）は、関所が主体ごとに決める（core/ops/workspace-scope.mjs の narrow）。
  // 画面は withDeps で sessions・app を上書きするので、先に狭めた値を渡す（関所で重ねると上書きが消える）
  // 委譲のタスクは、関所が delegation.* の op のときに所で狭める（AI は一覧・結果・指示の履歴、画面は名指さない一覧）
  const fixed = workspaceId !== undefined;
  const delegation = opsDelegation();
  return {
    locale: lng,
    // 人ごとの形（第 2 段 A3）: 画面の操作の主（メンバーなら uid。オーナー・AI は null）と、ホストのオーナーの uid（Plus でなければ null）
    actorUid: actor?.actorUid ?? null,
    // メンバーの画面の今の証の札（投稿・リアクションの時点の証を、起きる bot のターンに結び付ける。B1-3）
    actorProofRef: actor?.actorProofRef ?? null,
    ownerUid: hostOwnerUid,
    // 組織のチャンネルに人を入れる（第 2 段 A5）: 共有ホストが効いているか（同意した PC・クラウド）と、組織の名簿（{ uid, role, name }[]。読めなければ null）
    sharedHost: sharedHostOn(),
    directory: ws => cardRoster.list(ws),
    validateInput: managedBackendIds ? validateManagedOpInput : undefined,
    withSessionWrite: withWritableSession,
    app: fixed ? opsAppIn(workspaceId) : opsApp,
    sessions: fixed ? opsSessionsFor(workspaceId) : opsSessions,
    ...(fixed ? { actorWorkspaceId: workspaceId,
      // nonOwner: 共有ホストのメンバーは、入っていないワークスペースの会話を名指したら断る（オーナーは断らない）
      narrow: createFixedScopeNarrow({ workspaceId, delegation, access: conversationWorkspaceAccess, belongings: opsBelongings, statusesFor: opsStatusesFor, nonOwner,
        actorUid: browserUid ?? (nonOwner ? actor?.actorUid ?? null : hostOwnerUid()), canManageBots: orgOperationAllowed, locale: lng }) } : {
      narrow: createOpsNarrow({ locale: lng, access: conversationWorkspaceAccess, sessionsFor: opsSessionsFor, appFor: opsAppIn, statusesFor: opsStatusesFor,
        delegation, workspaceOfActor: opsActorWorkspace, belongings: opsBelongings, isNonOwner: opsActorIsNonOwner, isOrgBotTurn: opsActorIsOrgBotTurn, canManageBots: opsActorCanManageBots,
        // conversationWorkspaceAccess は記録に無い会話を個人に数える。無い会話を名指した個人の AI も、チームの AI と同じ SESSION_NOT_FOUND で断る
        sessionExists: async (id) => (await conversationWorkspaceLookup(id)).found }),
    }),
    limitResume: {
      resume: (sessionId, opts) => resumeSession(sessionId, {
        ...opts,
        actor: actor ?? (opts?.callerSessionId ? actorArgs(sharedTurns.get(opts.callerSessionId)) : null),
      }),
      messages: id => outbox.list(id),
      schedules: id => schedule.list().filter(row => !id || row.sessionId === id),
      scheduleSend: (input, by, opts) => scheduleSendMessage(input, by, actor ?? (opts?.callerSessionId ? actorArgs(sharedTurns.get(opts.callerSessionId)) : null)),
      // 「今すぐ送る」。取り出した予定を同じ入口で送る。送れなければ予定に戻す（失っても二重にもしない）
      sendScheduledNow: async id => {
        const kind = schedule.get(id)?.kind;
        if (kind !== 'send' && kind !== 'post') throw new Error(t('schedule.notFound'));
        const taken = await schedule.take(id);
        if (!taken) throw new Error(t('schedule.notFound'));
        try { if (kind === 'post') await postScheduled(taken); else await sendScheduledNow(taken); }
        catch (e) { await schedule.put(taken).catch(() => {}); throw e; }
        return kind === 'post' ? { sent: true, sessionId: '', messageId: taken.clientId } : { sent: true, sessionId: taken.sessionId, messageId: taken.messageId };
      },
      cancel: async id => {
        const row = schedule.list().find(entry => entry.id === id);
        // 送信予定・投稿の予定は取り出して返す（画面の「編集」は本文を入力欄へ戻す。取り出したものは時刻が来ても動かない）
        if (row?.kind === 'send' || row?.kind === 'post') {
          const taken = await schedule.take(id);
          return { cancelled: Boolean(taken), ...(taken ? { entry: taken } : {}) };
        }
        return { cancelled: await schedule.cancel(id) };
      },
    },
    delegation,
    conversations: actor ? {
      ...opsConversations,
      compact: (sessionId) => requestCompaction({ sessionId, actor }),
      messageAction: (sessionId, messageId, action) => outbox.action(sessionId, messageId, action, { actor }),
      applyTurnSettings: (args) => applyTurnSettingsNow(args, { actor }),
    } : opsConversations,
    workspace: workspaceOperations,
    agents: opsAgents,
    accounts: {
      ...accountManager,
      setConnectors: ({ id, enabled, cwd }) => setClaudeAccountConnectors(id, enabled, { cwd }),
      refreshConnectors: ({ id, cwd }) => refreshClaudeAccountConnectors(id, { cwd }),
    },
    prefs: () => store.getPrefs(),
    voice: { status: refresh => voiceHost.status(refresh), retry: () => voiceHost.retry() },
    // 終わった通話を「この PC › 通話の記録」のページへ写す（core/call/pages.mjs。クラウドでは null）
    callPages,
    // 設定 › API キー（core/ops/api-keys.mjs）。キーの値は持たない。入れる・消す・割り当てるのは human-only の WS コマンド
    apiKeys: {
      async list() {
        const plus = await plusKeyInfo();
        return { ...await apiKeys.list(), plus: { ...plus, callFallback: callRoutes.settings(workspaceId, plus) } };
      },
      check: id => apiKeys.check(id),
    },
    // 設定 › 秘密情報と変数（core/ops/secrets.mjs）。値は返さない（変数の値だけ）
    secrets: secretsOps,
    // 組織ワークスペースの会話のターンが一覧で見てよい秘密情報・API キーの絞り（絞らないなら null）
    sharedSecretsOnly: (sessionId) => sharedSecretsOnly(sessionId),
    compactionSettings: () => compactionSettings,
    statuses: fixed ? opsStatusesFor(workspaceId) : opsStatuses,
    worktrees: opsWorktrees,
    notify: opsNotify,
    // 共有ホストのメンバーの画面は、その人宛ての通知だけ（第 2 段 B1-5。core/notifications.mjs の inboxForRecipient）。
    // dismiss: 入力欄の上の「あなた待ち」の「答えずに外す」（ToDo の返事待ちも外すので、行を書く側を通す）
    notifications: nonOwner ? inboxForRecipient(inboxForOps, actor?.actorUid) : inboxForOps,
    // 入力欄の書きかけのサーバーの写し（drafts.*）
    drafts: {
      load: args => threadDrafts.load(args),
      async save(args) {
        const channelId = /^(?:th|ch):([^:]+)/.exec(args.key)?.[1];
        if (!channelId) return threadDrafts.save(args);
        return (await botHost.opsDeps().channels.saveDraft(channelId, () => threadDrafts.save(args)))
          ?? { saved: false, at: args.at ?? Date.now() };
      },
    },
    todos: sessionTodos,
    todoBoards,
    memoryTodoSessions: async botId => Object.entries(await store.getAll())
      .filter(([, row]) => !row.unsent && !row.deletedBot && !isInternalConversationMeta(row)
        && (row.bot?.botId ?? null) === botId)
      .map(([id]) => id),
    compat: opsCompat,
    computer: opsComputer,
    chrome: opsChrome,
    chromeControl: opsChromeControl,
    chromeNavigate: args => browserUnifyWs.navigate(args),
    chromeProfiles: opsChromeProfiles,
    // MCP・Hooks・コンテキスト・リモート・接続先の操作（core/ops/mcp.mjs・hooks.mjs・context.mjs・remote.mjs）。WS の同じ名前のコマンドがしていた処理
    mcp: opsMcp,
    hooks: opsHooks,
    context: opsContext,
    remote: opsRemote,
    endpoints: { list: availableEndpoints },
    // Pleiad Plus の状態（plus.status。core/ops/plus.mjs）と同期（plus.sync*）
    plus: {
      status: (opts) => plusSession.status(opts),
      syncStatus: () => plusSync?.getSyncStatus() ?? null,
      syncSetEnabled: (enabled) => plusSync.setSyncEnabled(enabled),
      syncNow: () => plusSync.engine.run(),
      hostReregister: async () => {
        const before = plusHost.host();
        if (before.state !== 'removed') return;
        if (before.error?.permanent) await remote.plusHostRebind();
        await plusHost.reregister();
        if (plusHost.host().state !== 'registered') return;
        await plusSync.update();
        await plusSync.engine.run();
        if (plusSync.getSyncStatus()?.wait?.relogin) await plusSession.login();
      },
      syncApprove: (hostId, code) => plusSync.approveSync(hostId, code),
      syncDeny: (hostId) => plusSync.denySync(hostId),
      syncAcceptRestart: (keyId) => plusSync.acceptRestart(keyId),
      syncRecoveryStop: () => plusSync.stopRecovery(),
    },
    // git・会話のシェル・会話の裏の処理とサブエージェント・フォルダーの一覧（core/ops/git.mjs・shell.mjs・session-work.mjs・files.mjs）
    git: opsGit,
    shell: opsShell,
    sessionWork: opsSessionWork,
    files: { listDirs: (p, opts) => listDirs(p, isReviewMode() ? { ...opts, confine: reviewWorkDir() } : opts) },
    // 貼り付けた HTML の画像を取りに行く（attachments.*）
    attachments: { importImage: (input) => imageImporter.importImage(input), cancelImport: (id) => imageImporter.cancel(id) },
    // コンテキストの探索の錠。AI・CLI はまとめて 1 つ（画面の WS は接続ごとの錠で上書きする）
    scanLock: agentScanLock,
    sessionCwd: async (id) => (await store.get(id)).cwd ?? null,
    sessionBackend: async (id) => (await resolveBackendForSession(id).catch(() => null))?.id,
    // 設定を検査するために、サーバーの知っていること（エージェントの有無・モデルと承認モードの語彙・アカウント・Pleiad の指示）を借りる
    host: {
      hasBackend: (id) => Boolean(getBackend(id)),
      knows: async (key, value, backendId) => {
        const list = (backendId ? [getBackend(backendId)] : listBackends()).filter(Boolean);
        // 語彙はエージェントごとに違う（Claude のアカウントごとにも違う）。どれか 1 つでも知っていれば通す
        return (await Promise.all(list.map(async (b) => {
          if (key === 'mode') return Boolean(b.modes()[value]);
          if (value in (await b.models())) return true;
          if (!accountKind(b)) return false;
          const rows = (await accountRows(b).catch(() => [])).filter(a => a.ready);
          for (const r of rows) {
            try {
              const account = await accountResolve(b, r.id);
              if (!account) continue;
              const scoped = await backendForAccount(b, account);
              if (value in (await scoped.models())) return true;
            } catch { /* 読めないアカウントは次へ */ }
          }
          return false;
        }))).some(Boolean);
      },
      accountIds: async (backendId) => (backendId ? await accountRows(getBackend(backendId)) : (await claudeAccounts.list()).accounts).map(a => a.id),
      // settings.set の plyInstructions は「この PC の層」への変更（アカウントの層は context.setPlyInstructions の scope: account）
      changePlyInstructions: (action) => changeHostInstructions(hostInstructionsCache, accountInstructionsCache, action, currentLocale()),
      // フォルダーの範囲のキー（本体のリポジトリへまとめたパス。新しい会話の既定を引くときと同じ）
      folderKey: (folder) => repoDefaultKey(folder),
      // 実行ファイルの選択を持つバックエンドの probe（設定 codexCliPath の検査。core/backends/ 側の知識）
      cliSelectionProbe: () => cliSelectionBackend()?.cliSelection?.probe ?? null,
      // サインイン時の起動（OS の登録。main に頼む。core/login-item.mjs）
      loginItem: { get: () => loginItem.get() },
    },
    // 設定の保存。画面の setPref と同じ経路・同じ配信（prefs・autoCompactionSettings・delegationRoutingChanged）
    writes: {
      pref: (key, value, backendId) => savePref(key, value, backendId),
      loginItem: (enabled) => loginItem.set(enabled),
      browserPref: applyBrowserPref,
      chromeIdleCloseMinutes: async (value) => {
        const prefs = await savePref('chromeIdleCloseMinutes', value);
        chromeIdleMs = resolveChromeIdleMs(prefs.chromeIdleCloseMinutes);
        if (chromeIdleMs !== null) void sweepChromeIdleWindows();
        return prefs;
      },
      compaction: (value, patch) => applyAutoCompaction(value, undefined, patch),
      contextRebuild: applyContextRebuild,
      routing: applyRoutingSettings,
      plyInstructions: applyInstructions,
      context: async (args) => setContextSettingsWithDocAgents(args, { by: 'agent' }),
      // アカウント・フォルダーの範囲へ書く（where は { scope, folder }。core/settings-scope.mjs）
      scoped: {
        pref: (where, key, value, backendId) => savePref(key, value, backendId, where),
        compaction: (where, value, patch) => applyAutoCompaction(value, where, patch),
        routing: (where, patch, options) => applyRoutingSettings(patch, where, options),
      },
      // 範囲の層から外す（settings.reset）
      reset: (where, keys, backendId, item, options) => resetPrefs(keys, backendId, where, item, options),
    },
    // 設定を変えたことを全画面へ配り、会話に束縛された呼び出しならその会話の変更の記録に残す（by: 'agent'・via・bySession）
    recordSetting: async ({ key, before, after, reason, actor }) => {
      settingsChanged([key], actor);
      console.log(`  設定を変更: ${key} by=${actor?.by ?? 'human'}${actor?.via ? ` via=${actor.via}` : ''}${actor?.sessionId ? ` session=${actor.sessionId}` : ''}`);
      if (actor?.sessionId) await store.recordChange(actor.sessionId, { ...changeBy(actor), field: 'setting', from: { key, value: clipValue(before) }, to: { key, value: clipValue(after) }, reason: reason ?? null }).catch(() => {});
    },
    approve: askSettingChange,
    routingSettings: () => routingSettingsCache,
    plyInstructions: () => hostInstructionsCache,
    contextDefaults: () => contextSettings.get(os.homedir(), { level: 'default' }),
    // channels・bots・memory・routines・botOfSession（ops の handler が ctx.channels などで呼ぶ）
    ...botHost?.opsDeps(),
    effectiveChildHostsOf: (id) => readEffectiveChildHosts(id, (s) => store.get(s)),
    hostNameOf: (id) => (remoteAgentBridge?.hosts ?? []).find((h) => h.hostId === id)?.name || id,
    // スレッドへの返信の予定（channels.schedulePost。kind 'post'）
    schedulePost: (args) => schedulePost(args),
    // 会話の発言を、包みを分ける前の生の本文で読む（channels.deliveries。エージェントに渡した原文）
    // Pleiad が持つ会話（bot の会話）は、読み込んで最新の行を記録へ足してから、記録の生の行を返す（getMessages の返りは包みを分けた後の形）
    rawMessages: async (sessionId) => {
      const backend = await resolveBackendForSession(sessionId);
      if (!backend?.getMessages) return [];
      const shown = await backend.getMessages(sessionId);
      const record = await conversation(sessionId).catch(() => null);
      return Array.isArray(record?.messages) ? record.messages : shown;
    },
    describeAttachments,
    modeOf: async (sessionId) => {
      try {
        const live = runtime.turns.get(sessionId);
        if (live) return live.backend.modes()[live.info.mode];
        const backend = await resolveBackendForSession(sessionId);
        return backend ? backend.modes()[await resolveMode(sessionId, undefined, backend)] : undefined;
      } catch { return undefined; }
    },
    // 会話に束縛された呼び出しは、その会話の変更の記録に「どの口から何を呼んだか」を残す（束縛されない CLI は残す先が無い）。
    // 記録できなければ投げる（registry は記録に失敗したら操作を実行しない）
    audit: async ({ op, reason, actor }) => {
      if (!actor?.sessionId) return;
      await store.recordChange(actor.sessionId, { ...changeBy(actor), field: 'op', to: op, reason: reason ?? null });
    },
  };
}

/** ホストに任せたタスクの印に使う、つないでいるホストの名前とオンラインか（running に載せる。docs/specs/remote-relay.md） */
function remoteHostsNow() {
  const out = {};
  for (const h of remoteAgentBridge?.hosts ?? []) {
    const online = h.state === 'ready' && h.allowed === true;
    // since: 線が使えなくなった時刻（画面の「オフライン · HH:MM までの分」）。分からなければ付けない
    out[h.hostId] = { name: h.name, online, view: h.view === true,
      ...(h.cloud === true ? { cloud: true } : {}),
      ...(h.mine === false ? { mine: false } : {}),
      features: { instructionAnchor: h.features?.instructionAnchor === true, instructionSteer: h.features?.instructionSteer === true, childHosts: h.features?.childHosts === true },
      ...(!online && remoteDelegation?.offlineSince(h.hostId) ? { since: remoteDelegation.offlineSince(h.hostId) } : {}) };
  }
  return out;
}

/**
 * この PC の AI からほかの PC へ任せる線の、ホストごとの状態（remote.status の agentLines。読むだけで張り直さない）。
 * 経路（via）・線の状態（link.state）・AI の口の状態（agent.state）・最後に変わった時刻（since）・次の張り直し（retryAt）。
 * main との口が無い起動（デスクトップ版でない）と、main が答えない間（更新の引き継ぎ中など）は null
 */
async function remoteAgentLinesNow() {
  if (!remoteAgentBridge) return null;
  const names = new Map((remoteAgentBridge.hosts ?? []).map((h) => [h.hostId, h.name]));
  try {
    return (await remoteAgentBridge.lines()).map((l) => ({ ...l, name: names.get(l.hostId) ?? null }));
  } catch {
    return null;
  }
}

const hostInstance = crypto.randomUUID();
let waitingRevision = 0;
let blockingWaiting = new Set();
const waitingConnections = new WeakMap();
const waitingTrace = BOOT_ENV.PLEIAD_WAITING_TRACE === '1';

function waitingInput(w) {
  const source = w.payload.input;
  const cached = waitingInputs.get(w);
  if (cached && cached.source === source) return cached.preview;
  const json = JSON.stringify(source);
  const masked = json?.length >= LAZY_MIN ? secretMasker.json(json) : null;
  const preview = masked === null ? null : {
    inputPreview: masked.slice(0, INPUT_HEAD) + '…',
    lazyInput: { sig: hash53(masked) },
  };
  waitingInputs.set(w, { source, preview });
  return preview;
}

function waitingSnapshot(resolutions = []) {
  const cards = [...runtime.waiting].map(([id, w]) => {
    const { kind, sessionId, targetSessionId, toolName, input, toolUseID, title, conversationTitle,
      canAlways, questions, editableField, browserSite, computerApp, settingChange, secretRequest,
      browserHandoff, chromeWait, remoteOrigin, thread } = w.payload;
    const remote = w.remote && {
      hostId: w.remote.hostId, hostName: w.remote.hostName, taskId: w.remote.taskId,
      childSessionId: w.remote.childSessionId, online: w.remote.online, hostOnly: w.remote.hostOnly,
    };
    return {
      id, kind, sessionId, targetSessionId, toolName, toolUseID, title, conversationTitle,
      canAlways, questions, editableField, browserSite, computerApp, settingChange, secretRequest,
      browserHandoff, chromeWait, remoteOrigin, ...(thread ? { thread } : {}), remote, relay: Boolean(w.relay), detached: Boolean(w.detached),
      outlivesTurn: Boolean(w.outlivesTurn), blocking: blocksTurn(w), askedAt: w.askedAt,
      ...(w.requesterUid ? { requesterUid: w.requesterUid } : {}),
      ...(waitingInput(w) ?? { input }),
    };
  });
  return { type: 'waitingCards', hostInstance, revision: waitingRevision, cards, resolutions };
}

async function browserCanSeeCard(scope, card) {
  if (card.thread) return browserLevel(scope) === 'remote';
  // Delegated titles and shared Chrome targets are also conversation data.
  const ids = [card.sessionId, card.targetSessionId, card.browserHandoff?.targetSessionId];
  return Boolean(card.sessionId) && !card.remote && !card.remoteOrigin
    && (await Promise.all([...new Set(ids.filter(Boolean))].map(id => browserCanUseSession(scope, id)))).every(Boolean);
}

// ---- 承認のカードに答えられる人（第 2 段 A6。core/approval-answerers.mjs・docs/specs/host.md）
/** 接続の答える人。共有ホストのメンバーの接続だけ uid と組織を持つ。ほか（オーナーの画面・端末・ブラウザー）はオーナー */
function cardAnswerer(scope) {
  if (!isNonOwnerScope(scope)) return { owner: true };
  return { owner: false, uid: typeof scope?.uid === 'string' && scope.uid ? scope.uid : null, tenantId: browserWorkspaceKey(scope) };
}
const canAnswer = (card, who) => canAnswerCard(card, who, () => cardRoster.roleOf(who.tenantId, who.uid));
/** 答えられない人へ配るカード: answerable:false と、誰の承認待ちか（呼んだ人。呼んだ人の無いカードはホストのオーナー）の名前 */
async function cardForAnswerer(card, who) {
  if (who.owner || await canAnswer(card, who)) return card;
  const waitingOn = await cardRoster.nameOf(who.tenantId, card.requesterUid ?? hostOwnerUid()).catch(() => null);
  return { ...card, answerable: false, ...(waitingOn ? { waitingOn } : {}) };
}
/**
 * 人が答えた決着を、見る接続の言葉（by:'person'・peer: 答えた人の名前）にする。uid は配らない。
 * オーナーの接続でオーナー自身が答えたものは今までどおり（by 無し＝「別の場所で処理されました」）。オーナー 1 人の使い方は変わらない
 */
async function resolutionForViewer({ answeredBy, ...r }, scope) {
  if (!answeredBy || r.by) return r;
  const member = isNonOwnerScope(scope);
  if (!member && answeredBy === hostOwnerUid()) return r;
  const tenantId = member ? browserWorkspaceKey(scope) : await conversationWorkspaceId(r.sessionId).catch(() => null);
  const name = tenantId ? await cardRoster.nameOf(tenantId, answeredBy).catch(() => null) : null;
  return { ...r, by: 'person', peer: name ?? '' };
}

async function sendWaitingCards(ws, snapshot = structuredClone(waitingSnapshot())) {
  const connection = waitingConnections.get(ws);
  if (!connection || ws.readyState !== ws.OPEN) return;
  const scope = browserConnections.get(ws);
  let { cards, resolutions } = snapshot;
  if (scope) {
    const who = cardAnswerer(scope);
    cards = (await Promise.all(cards.map(async card => {
      if (!await browserCanSeeCard(scope, card)) return null;
      const shown = await cardForAnswerer(card, who);
      if (!shown.browserHandoff?.waitingTasks) return shown;
      const { waitingTasks, ...browserHandoff } = shown.browserHandoff;
      return { ...shown, browserHandoff };
    }))).filter(Boolean);
    // Only send display metadata for cards previously sent to this connection.
    resolutions = resolutions.filter(r => connection.visible.has(r.id)).map(({ peer, ...r }) => r);
  }
  if (resolutions.some(r => r.answeredBy)) resolutions = await Promise.all(resolutions.map(r => resolutionForViewer(r, scope)));
  if (ws.readyState !== ws.OPEN || !runtime.sockets.has(ws) || browserConnections.get(ws) !== scope
      || snapshot.revision < connection.sent) return;
  connection.sent = snapshot.revision;
  connection.visible = new Set(cards.map(card => card.id));
  const event = { ...snapshot, cards, resolutions, connectionId: connection.id };
  ws.send(secretMasker.json(JSON.stringify({ kind: P.EVENT, event })), waitingTrace ? error => {
    if (error) return;
    for (const { id } of cards) console.log('[waitingCards]', JSON.stringify({ phase: 'sent', id, revision: snapshot.revision, connectionId: connection.id }));
  } : undefined);
}

function deliverWaiting(ws, snapshot) {
  void sendWaitingCards(ws, snapshot).catch(() => console.error('[waitingCards] delivery failed'));
}

// Each caller finishes its synchronous changes to the map and its payloads
// before publishing, including changes to all copies of a shared Chrome card.
function waitingChanged(resolutions = []) {
  waitingRevision += 1;
  const snapshot = structuredClone(waitingSnapshot(resolutions));
  blockingWaiting = new Set(snapshot.cards.filter(card => card.blocking).map(card => card.id));
  for (const ws of runtime.sockets) deliverWaiting(ws, snapshot);
}

function syncWaitingBlocking() {
  for (const [id, w] of runtime.waiting) {
    if (w.outlivesTurn && blocksTurn(w) !== blockingWaiting.has(id)) {
      waitingChanged();
      return;
    }
  }
}

function permissionNotice(id, payload, scoped = false) {
  const { sessionId, computerApp, settingChange, conversationTitle } = payload;
  return { type: 'permission', id, sessionId, conversationTitle, notifyReply: true,
    ...(!scoped ? { computerApp, settingChange } : {}) };
}

function notifyWaiting(ws, scope = null) {
  for (const [id, w] of runtime.waiting) {
    // 手元の子の承認を祖先へ複製したカード（relay && !remote）は元のカードで通知済みなので飛ばす。
    // ほかのホストの子の承認の中継（relay && remote）はこの PC に元のカードが無いので通知する
    if ((w.relay && !w.remote) || w.notified || w.payload.thread) continue;
    if (scope) {
      const card = { ...w.payload, remote: w.remote };
      void browserCanSeeCard(scope, card).then(visible => {
        if (!visible || ws.readyState !== ws.OPEN || browserConnections.get(ws) !== scope) return;
        if (runtime.waiting.get(id) !== w || w.notified || w.remote !== card.remote ||
            w.payload.remoteOrigin !== card.remoteOrigin || w.payload.targetSessionId !== card.targetSessionId ||
            w.payload.browserHandoff !== card.browserHandoff) return;
        ws.send(secretMasker.json(JSON.stringify({ kind: P.EVENT, event: permissionNotice(id, w.payload, true) })));
        w.notified = true;
      }).catch(() => {});
      continue;
    }
    const event = permissionNotice(id, w.payload);
    ws.send(secretMasker.json(JSON.stringify({ kind: P.EVENT, event })));
    w.notified = true;
  }
}

function notifyNewWaiting(id) {
  const w = runtime.waiting.get(id);
  if (!w || w.notified || w.payload.thread) return;
  w.notified = sendTo({ kind: P.EVENT, event: permissionNotice(id, w.payload) }, w);
}

/**
 * 承認・質問のカードが開いたときの知らせ（bot のスレッド印・あなた待ち・スマホ通知・PC 通知）。
 * 手元の askPermission と、ホストの子の承認の中継（remoteCards.open）が同じ道を通る。
 * silent: 再起動で作り直した中継など、既に通知済みの承認は通知・受信箱の追加を重ねない。
 * deferNotice: 会話の題を非同期で読んでから PC 通知を送る（同期の open のため）
 */
function announcePermissionOpened({ id, payload, askedAt, detached = false, via = null, recipientUid = null, silent = false, deferNotice = false }) {
  botHost?.onPermission({ id, ...payload, sessionId: via || payload.sessionId, askedAt, detached: Boolean(detached) }, 'open', { silent });
  if (silent) return;
  // 通知の一覧のあなた待ち。委譲の子の承認は、カードが出ている依頼元の会話へ飛ぶ
  if (payload.sessionId) void inboxSources.permissionOpened({ id, sessionId: payload.sessionId, kind: payload.kind, via, chrome: Boolean(payload.browserHandoff || payload.chromeWait), recipientUid });
  // 離れたスマホへ（画面が居るかによらない。委譲の子の承認・質問は子の会話の分だけ。中継の複製は送らない）
  // （会話名を読むあいだに決着していたら送らない。送ると取り消しが先に行ってしまい、通知が残る）
  if (payload.sessionId) {
    conversationTitleOf(payload.sessionId).then(title => {
      const cur = runtime.waiting.get(id);
      if (!cur) return;
      if (title && !cur.payload.conversationTitle) cur.payload.conversationTitle = title;
      pushNotifier.approval({ id, sessionId: payload.sessionId, kind: payload.kind, title });
      if (deferNotice) notifyNewWaiting(id);
    }).catch(() => { if (deferNotice) notifyNewWaiting(id); });
  }
  if (!deferNotice) notifyNewWaiting(id);
}

/** 承認・質問のカードが決着したときの後片付け（スマホ通知の取り消し・あなた待ちの決着・bot のスレッド印） */
function announcePermissionSettled({ id, payload, answer, via = null, answeredBy = null }) {
  // スマホに出ている承認・質問の通知を消す（どの端末で答えても、ターンが終わっても）
  pushNotifier.approvalResolved({ id, sessionId: payload.sessionId });
  // 通知の一覧のあなた待ちを決着させる（承認済み・回答済み・却下・取り消し）
  void inboxSources.permissionSettled({ id, answer, kind: payload.kind, answeredBy });
  botHost?.onPermission({ id, ...payload, sessionId: via || payload.sessionId }, 'settled');
}

function screenWork({ permissions, ...work }) {
  // 脇の印に必要な所属だけを、画面に届ける作業に添える。会話やスレッドの一覧は読まない。
  const withChannel = (row, id) => {
    const bot = id && store.peek(id)?.bot;
    return isChannelThreadConversation(bot) ? { ...row, workChannelId: bot.channelId, workThreadId: bot.threadId } : row;
  };
  return { ...work,
    turns: work.turns.map(row => withChannel(row, row.sessionId)),
    background: work.background.map(row => withChannel(row, row.sessionId)),
    tasks: work.tasks.map(row => withChannel(row, row.parentSessionId)),
  };
}

async function runningWork() {
  // 保持役に載っているターン（子が保持役に居る。切り替えの待ちの表示が使う。desktop/switch.cjs）
  const held = new Set([...runtime.turns.values()].filter(heldTurn).map(t => t.info.sessionId));
  // updateStops: 今更新すると引き継げない理由（更新の前の知らせ。画面は更新の促しと入れるボタンのそばに印を出す）。記録の欠けは裏で探り、欠けたら配り直す
  const turns = [...runtime.turns.values()].map((t) => {
    void probeRecord(t);
    const stops = updateStopReason(t);
    return { kind: "turn", ...t.info, ...(held.has(t.info.sessionId) ? { held: true } : {}), ...(stops ? { updateStops: stops } : {}) };
  });

  const permissions = [...runtime.waiting].map(([id, w]) => ({
    id,
    kind: "permission",
    ...(held.has(w.payload.sessionId ?? null) ? { held: true } : {}),
    toolName: w.payload.toolName,
    sessionId: w.payload.sessionId ?? null,
    askedAt: w.askedAt ?? null,
    relay: Boolean(w.relay),   // 祖先の会話へ中継した複製。元のカードと同じ1件を指す
    cardKind: w.kind,
    ...(w.remote ? { remote: { hostId: w.remote.hostId, hostName: w.remote.hostName, online: w.remote.online !== false } } : {}),   // ホストの子の承認の中継（docs/specs/remote-relay.md）
    ...(w.detached ? { detached: true } : {}),   // ターンを止めていない承認（設定の変更）
    ...(w.outlivesTurn ? { outlivesTurn: true } : {}),   // ターンが終わっても残る待ち
    // Chrome の準備・許可・操作を待っている承認。一覧の行は「承認待ち」ではなく「Chrome の操作待ち」と言う
    ...(w.payload.browserHandoff || w.payload.chromeWait ? { chromeWait: true } : {}),
    // 質問（AskUserQuestion など）の待ち。一覧の行と会話は「承認待ち」ではなく「回答待ち」と言う（Issue #231）
    ...(w.payload.kind === 'question' ? { question: true } : {}),
    blocking: blocksTurn(w),   // 今ターンを止めているか（実行中の数に入るか）
  }));

  const nested = await Promise.all([...runtime.turns.values()].map(async (t) => {
    const sessionId = t.info.sessionId;
    // サブエージェントを持たないエージェントでは空。web は `?? []` で受ける
    if (!sessionId || !t.backend.listSubagents) return [];
    // listSubagents は前のターンまでの分も返す。このターンで生まれた分だけを載せる
    const ids = (await t.backend.listSubagents(sessionId).catch(() => [])).filter((id) => !t.pastSubagents.has(id));
    return Promise.all(ids.map(async (agentId) => {
      // 一覧が使うのは発言の数・最後の時刻・最初の発言の頭・最後のモデルだけ。中身を全部読まずに答えられる
      // バックエンド（getSubagentSummary）はそれを使い、無い・読めないときは発言を読んで数える
      const summary = await subagentSummary(t.backend, sessionId, agentId);
      // 依頼文（親の委譲ツールの説明）を優先し、無ければ本人の最初の発言を見出しにする。
      // 依頼文は生んだ委譲ツールの id で引く。listSubagents の並びは起動順ではないので、順番では当てない
      const said = summary.said;
      const origin = await subagentOrigin(t, sessionId, agentId);
      const hint = t.taskHints.get(origin);
      const state = await subagentState(t, sessionId, agentId);
      return {
        id: agentId,
        kind: "subagent",
        sessionId,
        backend: t.backend.id,
        // 生んだ委譲ツールの tool_use id。画面はこれで会話の中のツールカードと結ぶ
        origin: origin ?? null,
        // 答えたモデル。記録（Claude は assistant 行の message.model）を先に見て、無ければ依頼のときの指定。どちらも無ければ null（親と同じ）
        model: summary.model ?? hint?.model ?? null,
        messages: summary.messages,
        description: (hint?.label || said || "").slice(0, 120) || null,
        saying: said ? said.slice(0, 120) : null,
        lastAt: summary.lastAt,
        // 状態を返せないバックエンド・分からない子は null（web は印を出さず、count は走っている側に数える）
        status: state?.status ?? null,
        startedAt: state?.startedAt ?? null,
        endedAt: state?.endedAt ?? null,
        ...(held.has(sessionId) ? { held: true } : {}),
      };
    }));
  }));
  const subagents = nested.flat();

  // ターンの外で裏に残っている作業（Codex のバックグラウンド端末など）。
  // count には入れない: デスクトップは count > 0 の間は終了させないが、これは Pleiad から止める口が無い
  // held: 引き継ぎで止まらない作業（保持役の子の app-server の裏の端末。Codex。新しいサーバーが app-server に聞き直して数え直す。無停止の更新 段階 3）。切り替えは止まるものとして聞かない
  const background = [...runtime.background.values()].map(({ account, ...b }) => ({
    kind: "background", ...b, tasks: b.tasks.map((x) => ({ ...x })), ...(getBackend(b.backend)?.holdsBackground?.({ account }) ? { held: true } : {}),
  }));
  // pleiad_shell の裏のジョブ。保持役の子なら held（引き継ぎで止まらない）
  for (const sessionId of shellBridge.sessionsWithJobs()) {
    const tasks = shellBackground(sessionId);
    if (tasks.length) background.push({ kind: "background", sessionId, backend: SHELL_JOBS_HOST.id, capabilities: { backgroundDetails: true, stopBackground: true }, tasks, since: new Date(Math.min(...shellBridge.jobs(sessionId).filter(j => j.running && j.listed).map(j => j.startedAt))).toISOString(), ...(tasks.every(t => t.held) ? { held: true } : {}) });
  }

  const dueRows = schedule.list();
  // 委譲のタスクは、終わっていないものと完了通知が届いていないものだけ（agentTasks.running）。過去の分は会話ごとに delegation.tasks で読む
  const tasks = withWorktreeLive(agentTasks?.running() ?? []);
  const count = turns.length + [...runtime.waiting.values()].filter((w) => waitCountsAsWork(w) && blocksTurn(w)).length
    + subagents.filter((a) => a.status === "running" || a.status == null).length + tasks.filter(r => !r.host && ["queued", "running", "cancelling"].includes(r.status) && !runtime.turns.has(r.sessionId)).length;
  return {
    turns,
    permissions,
    updateStops: updatePreStops(turns),
    subagents,
    // 終了している間は動かない予定（送信予定）。終了の確認に件数と次の時刻を出す
    scheduled: { send: dueRows.filter(r => r.kind === 'send' && !r.held).length, held: dueRows.filter(r => r.kind === 'send' && r.held).length,
      nextSendAt: Math.min(Infinity, ...dueRows.filter(r => r.kind === 'send' && !r.held).map(r => r.at)) },
    tasks,
    background,
    // `!` の行。実行中の作業数には含めない。更新時は通常停止し、保持役に載った行は新しいサーバーが起動時に復元する。
    shells: shellRuns.list(),
    // ホストに任せたタスクの印（⇄ ホスト名とオンラインか）。docs/specs/remote-relay.md
    remoteHosts: remoteHostsNow(),
    // 中継の複製は数えない。1つの承認が会話の数だけ増えて見える
    // サブエージェントは走っている子だけを数える。終わった子はターンが終わるまで一覧に残るので、
    // そのまま数えると更新のゲート（web の count > 0）が閉じたままになる。status が null の子
    // （状態を返せないバックエンド・まだ分からない子）は数える。数えないとゲートを緩めてしまう
    // 設定の変更の承認（detached）は期限なしで残るので数えない（数えると、答えるまで終了も更新もできない）
    count,
  };
}

/** 委譲の行に、worktree が台帳に残っているか（live。画面の「未取り込み」の印）を付ける */
function withWorktreeLive(rows) {
  if (!rows.some(r => r.worktree)) return rows;
  const live = new Set(worktreeHost.worktrees.ids().map(x => x.id));
  return rows.map(r => (r.worktree ? { ...r, worktree: { ...r.worktree, live: live.has(r.worktree.id) } } : r));
}

/**
 * 実行中の状況を配る。増減が見えないと「動いているのか分からない」に戻る。
 * 集めるのは非同期（サブエージェントの一覧を読む）なので、続けて呼ぶと古い方が後から届きうる。
 * phase と background は同じ瞬間に続けて変わるので、最後に始めた 1 回だけを配る。
 * 4 秒ごとの定期便（poll）は、前に配ったものと中身が同じなら送らない（中継の細い帯域を埋めない）
 */
let runningSeq = 0, runningSent = '';
async function broadcastRunning({ poll = false } = {}) {
  syncWaitingBlocking();
  const seq = ++runningSeq;
  const work = await runningWork().catch(() => null);
  if (!work || seq !== runningSeq) return;
  const body = JSON.stringify(work);
  if (poll && body === runningSent) return;
  runningSent = body;
  emitGlobal({ type: "running", ...screenWork(work) }); postResident({ work });
}

/**
 * 走っている間の running の見直しの間隔。サブエージェントの増減・状態・最後の発言は、エージェントの CLI が書く記録（ファイル）にしか無く、
 * 変化を知らせる出来事が無い（listSubagents / getSubagentState が読む）ので、読み直して比べるしかない。
 * 見直しても中身が前と同じなら配らない（broadcastRunning の poll）。配るのは増減・状態の変化があったときだけ。
 * ターンの開始・終了・裏の作業・ジョブの変化は出来事で配る（broadcastRunning を直接呼ぶ）。この間隔は、記録の変化の見えるまでの遅れの上限
 */
const RUNNING_POLL_MS = 4000;
/**
 * 走っているターンの記録の欠けを探り直す間隔（runningWork が裏で probeRecord を呼ぶ。docs/specs/host.md）。探りは保持役への空の読み直し 1 回で軽いが、
 * 記録が上限に届くのは長いターンが何十 MB も出した後なので、running の見直し（RUNNING_POLL_MS）ごとには要らない。更新の門は間隔によらず読み直す
 */
const RECORD_PROBE_INTERVAL_MS = 15_000;
/** バックエンドを呼んでから、更新で引き継げないか（updateStops）を判じ始めるまで。バックエンドが子を保持役に載せて札の口（control.holder）を渡すのは、呼んでから 1 秒ほど */
const UPDATE_STOPS_SETTLE_MS = 5000;
/** サブエージェントは走っている最中に増える。1本でも走っていれば（裏に残っていれば）定期的に見直し、変わっていれば配る。 */
function syncRunningPoll() {
  const want = runtime.turns.size > 0 || runtime.background.size > 0 || shellBridge.sessionsWithJobs().length > 0;
  if (want && !runtime.runningPoll) runtime.runningPoll = setInterval(() => broadcastRunning({ poll: true }), RUNNING_POLL_MS);
  if (!want && runtime.runningPoll) { clearInterval(runtime.runningPoll); runtime.runningPoll = null; }
}

function attach(ws) {
  const hadGrace = runtime.awaySince !== 0;
  runtime.sockets.add(ws);
  runtime.awaySince = 0;
  clearTimeout(runtime.graceTimer);
  runtime.graceTimer = null;

  for (const frame of runtime.buffer.splice(0)) sendTo(frame, undefined, { replay: true });
  completionNotices.changed();
  // 今ロックを持っている・待っている会話の状態を送り直す（接続し直した画面が「止める」と待ちの表示を出せるように）
  for (const state of computerLock.snapshot()) sendTo({ kind: P.EVENT, event: { type: 'computer.state', ...state } });

  if (hadGrace) console.log(HOST_GRACE_MS > 0 ? "  猶予を解除した（host が戻った）" : "  host が戻った");
}

function detach(ws) {
  if (!runtime.sockets.delete(ws)) return;
  browserUnifyWs.screenClosed?.(ws);   // 切れた画面ぶんのファイルの見張りを外す（page:changed の owner）
  if (runtime.sockets.size > 0) return;          // まだ別のタブが居る
  if (runtime.turns.size === 0 && blockingWaits().length === 0) return;

  runtime.awaySince = Date.now();
  clearTimeout(runtime.graceTimer);
  runtime.graceTimer = null;
  if (HOST_GRACE_MS <= 0) {
    console.log(`  host が離れた。戻るまで待つ (turns=${runtime.turns.size}, waiting=${runtime.waiting.size})`);
    return;
  }
  console.log(`  host が離れた。${HOST_GRACE_MS / 1000} 秒待つ (turns=${runtime.turns.size}, waiting=${runtime.waiting.size})`);
  // 保険のタイマー。ただしこれ単体には頼らない（発火しなくても graceExpired() が拾う）
  runtime.graceTimer = setTimeout(giveUp, HOST_GRACE_MS + 500);
}

/** この会話のターンが走っているか */
const liveTurn = sessionId => Boolean(sessionId) && runtime.turns.has(sessionId);
/**
 * 承認待ちが今ターンを止めているか。設定の変更の承認（detached）は止めない。
 * outlivesTurn の待ちは、承認を求めた会話（origin。中継の複製でも元の子の会話）のターンが走っている間だけ止める
 */
const blocksTurn = w => w.outlivesTurn ? liveTurn(w.origin) : !w.detached;
/** ターンを止めている承認待ち */
const blockingWaits = () => [...runtime.waiting.values()].filter(blocksTurn);

/** 道具の応答が CLI へ出るのを待つ（finish か close。待ちすぎないよう ms で打ち切る） */
const WITHDRAW_FLUSH_MS = 3000;
const repliedOut = (res, ms = WITHDRAW_FLUSH_MS) => new Promise(resolve => {
  if (!res || res.writableFinished || res.destroyed) return resolve();
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); res.off?.('finish', done); res.off?.('close', done); resolve(); }
  res.once('finish', done); res.once('close', done);
});
/**
 * 更新のために、人の答えを待つ承認（withdrawable）を取り下げる。道具の結果は「断られたのではない」と読める文で AI へ返り（approval.updateWithdrawn）、
 * カード・あなた待ち・通知・会話の印は settle が消す。呼び出しの結果が CLI へ出てから返る（新しいサーバーが同じ道具の呼び出しを受けられるように、止める前に）。
 * pick: 取り下げる待ちを返す関数（ログインの束ねた承認は、1 つ決着すると次の子のカードが前に出るので、残りが無くなるまで繰り返す）。
 * 戻り値: { count, kinds }（updater.log に残す）
 */
async function withdrawApprovals(pick) {
  const replies = new Set(), kinds = new Set();
  let count = 0;
  for (let round = 0; round < 5; round++) {
    const settles = new Map();
    for (const w of pick()) if (!settles.has(w.settle)) settles.set(w.settle, w);
    if (!settles.size) break;
    for (const [settle, w] of settles) {
      count++;
      kinds.add(w.payload?.browserHandoff ? 'chrome-handoff' : w.payload?.computerApp ? 'computer' : String(w.payload?.toolName ?? 'tool'));
      if (w.reply) replies.add(w.reply);
      settle({ allow: false, messageKey: 'updateWithdrawn', withdrawn: true });
    }
  }
  await Promise.all([...replies].map(res => repliedOut(res)));
  return { count, kinds: [...kinds] };
}

// ---- 人の回答以外で閉じた質問（Issue #231）
// 中断・ホスト不在・ターンの終わり（失敗・保持役が落ちた）・再起動で答えを待たずに閉じた質問を、閉じた理由と中身ごと会話に残す。
// 画面はそれを「答えられずに閉じた質問」として出し、答えを送る・もう一度聞く入口を付ける。答えた・人が断った質問は残さない
const CLOSED_QUESTION_KEYS = new Set(['aborted', 'turnEnded', 'hostAway']);
const CLOSED_QUESTIONS_MAX = 20;
/** 記録した（記録を予約した）質問の id。同じ質問を二度残さない */
const closedQuestionIds = new Set();
const clipText = (value, max) => typeof value === 'string' ? value.slice(0, max) : value == null ? undefined : String(value).slice(0, max);
/** 会話に残す質問の中身（大きな preview は落とす） */
function closedQuestionsOf(questions) {
  if (!Array.isArray(questions)) return [];
  return questions.slice(0, 4).filter(q => q && typeof q === 'object').map(q => ({
    question: clipText(q.question, 1000) ?? '', ...(q.header ? { header: clipText(q.header, 60) } : {}), multiSelect: q.multiSelect === true,
    ...(q.custom === false ? { custom: false } : {}),
    options: (Array.isArray(q.options) ? q.options : []).slice(0, 12).filter(o => o && typeof o === 'object').map(o => ({
      label: clipText(o.label, 200) ?? '', ...(o.value != null && o.value !== o.label ? { value: clipText(o.value, 200) } : {}),
      ...(o.description ? { description: clipText(o.description, 400) } : {}) })),
  })).filter(q => q.question || q.options.length);
}
const liveTurnOf = (sessionId) => sessionId ? [...runtime.turns.values()].find(t => t.info.sessionId === sessionId) ?? null : null;
/** 閉じた質問の 1 件。questions が無い（切り詰められた）カードは残さない */
function closedQuestionEntry(id, payload) {
  const questions = closedQuestionsOf(payload?.questions);
  if (!questions.length || !payload?.sessionId) return null;
  return { id, at: Date.now(), toolName: payload.toolName ?? null, toolUseID: payload.toolUseID ?? null, questions };
}
/** 会話に残して画面へ知らせる。理由は items ごとに付ける */
async function recordClosedQuestions(sessionId, items) {
  if (!sessionId || !items.length) return;
  try {
    const previous = (await store.get(sessionId).catch(() => null))?.closedQuestions ?? [];
    const ids = new Set(items.map(item => item.id));
    await store.setSessionData(sessionId, 'closedQuestions', [...previous.filter(item => !ids.has(item.id)), ...items].slice(-CLOSED_QUESTIONS_MAX));
    emitGlobal({ type: 'questionsClosed', sessionId, items });
  } catch (error) { console.error(`  閉じた質問を会話に残せませんでした（${sessionId}）:`, String(error?.message ?? error)); }
}
/**
 * 答えを待たずに閉じた質問を控える（askPermission の settle から）。ターンが走っていれば、そのターンの終わり（endTurn）が
 * 中断の理由と一緒にまとめて残す。走っていなければ（ターンの外の質問）すぐ残す
 */
function noteClosedQuestion(id, payload, messageKey) {
  if (payload?.kind !== 'question' || !CLOSED_QUESTION_KEYS.has(messageKey) || closedQuestionIds.has(id)) return;
  const entry = closedQuestionEntry(id, payload);
  if (!entry) return;
  closedQuestionIds.add(id);
  const turn = liveTurnOf(payload.sessionId);
  if (turn && !turn.closedFlushed) { (turn.closedQuestions ??= []).push(entry); return; }
  void recordClosedQuestions(payload.sessionId, [{ ...entry, reason: messageKey === 'hostAway' ? 'hostAway' : 'stopped' }]);
}

/**
 * 承認待ちを片付ける。どのセッションの分かは呼び出し側が必ず指定する。
 * messageKey はエージェントへ返す理由（agent の approval.*。askPermission が会話の言語で訳す）
 */
function settleAll(messageKey, sessionId) {
  // id が決まらないまま終わったターンで全部を deny すると、
  // 走っている他のセッションの承認待ちまで巻き添えにする。何もしない方が安全。
  if (!sessionId) return;
  for (const [, w] of [...runtime.waiting]) {
    if (sessionId && w.payload.sessionId !== sessionId) continue;
    // 中継の複製は「別の会話の承認」をここに出しているだけ。
    // この会話のターンが終わっても取り下げない（元の会話が決着すれば一緒に消える）。
    // 取り下げると、依頼元が pleiad_task_wait を終えただけで子の承認が拒否される
    if (w.relay) continue;
    // 設定の変更の承認（detached）はターンを止めていない。ターンが終わっても、中断しても残す
    if (w.detached) continue;
    // ターンの終わった後も残す待ち（outlivesTurn）は、ターンの終わりでだけ飛ばす。人の「止める」・巻き戻しでは片付ける
    if (w.outlivesTurn && messageKey === 'turnEnded') continue;
    w.settle({ allow: false, messageKey });
  }
}

/** ターンの終わった後も残る待ち（outlivesTurn）のうち、この会話が求めたもの（中継の複製の元も）を片付ける。巻き戻し・会話の削除のため */
function settleOutlivingWaits(sessionId) {
  if (!sessionId) return;
  for (const [, w] of [...runtime.waiting]) if (w.outlivesTurn && w.origin === sessionId) w.settle({ allow: false, messageKey: 'aborted' });
}

/** 承認待ちの増減を知らせる。画面の実行中一覧と、依頼元の pleiad_task_wait の両方を起こす */
function permissionsChanged() {
  syncTodoTasks();
  broadcastRunning();
  agentTasks?.wake();
  remoteTasksChanged();
}

const DELEGATION_WALK_MAX = 1000;

/**
 * 委譲でつながった祖先の会話を、近い順に並べる。
 * 会話メタデータの delegation（prepare が書く）を親へ辿る。
 * 壊れた記録で回り続けないよう、同じ会話は二度通らない。委譲の深さに上限は無いので、辿る回数の上限（DELEGATION_WALK_MAX）は輪の守りの予備で、実際の鎖より十分大きくする。
 */
async function delegationAncestors(sessionId) {
  return (await delegationRoot(sessionId)).chain;
}

/**
 * delegationAncestors に、鎖のいちばん上が端末の AI（仮の親 remote:<deviceId>:<会話>）かどうかを足したもの。
 * chain はホストの会話の祖先だけ（仮の親は含めない。画面に出す先が無い）。remote は端末の AI に任された子の鎖なら
 * { deviceId, sessionId（端末の会話）, taskId（端末が任せたタスク）, owner（仮の親の ID）, deviceName?, title? }（docs/specs/remote-relay.md）
 */
async function delegationRoot(sessionId) {
  const chain = [];
  const seen = new Set([sessionId]);
  let id = sessionId;
  let remote = null;
  for (let i = 0; i < DELEGATION_WALK_MAX; i++) {
    const delegation = (await store.get(id)).delegation;
    const parent = delegation?.parentSessionId;
    if (!parent || seen.has(parent)) break;
    if (isRemoteOwner(parent)) {
      const p = parseRemoteOwner(parent);
      if (p) remote = { ...p, owner: parent, taskId: delegation.taskId ?? null, deviceName: delegation.remote?.deviceName ?? '', title: delegation.remote?.title ?? '', stoppedAt: delegation.remote?.stoppedAt ?? null };
      break;
    }
    seen.add(parent);
    chain.push(parent);
    id = parent;
  }
  return { chain, remote };
}

/**
 * エージェントから呼ばれる。permission イベントを出して、
 * クライアントの resolvePermission コマンドが来るまで待つ。
 * host が居なければ**送らずに待つ**。deny を即返してはいけない。
 *
 * kind / questions / canAlways はエージェントが正規形にして渡してくる。
 * 「常に許可」の候補の中身のような、エージェント固有の構造はここには来ない。
 *
 * 委譲の子の承認は、祖先の会話すべてにも同じ承認を複製して出す（中継）。
 * 人間は最上位の会話に居るので、1段だけ上げても誰も見ない場所に出るだけになる。
 * どれか1つで答えれば全部が決着し、残りは消える。
 */
const approvalIds = createApprovalIds();
async function chromeLoginOrigin(sessionId) {
  const targetId = chromeRelay?.view.shown(sessionId);
  if (!targetId) return null;
  try {
    const info = await chromeRelay.cdp?.send('Target.getTargetInfo', { targetId });
    const origin = new URL(info?.targetInfo?.url ?? '').origin;
    return origin === 'null' ? null : origin;
  } catch { return null; }
}
function chromeHandoffProfile(sessionId) {
  const targetId = chromeRelay?.view.shown(sessionId);
  const windowId = chromeRelay?.view.tabs(sessionId).find(tab => tab.targetId === targetId)?.windowId;
  const dir = chromeRelay?.scope.windows?.(sessionId)?.find(window => window.windowId === windowId)?.profile;
  return dir ? { browser: 'chrome', dir } : null;
}
const askPermission = async ({ toolName, input, sessionId, toolUseID, title, signal, canAlways, kind, questions, editableField, locale, browserSite, computerApp, settingChange, secretRequest, thread, detached = false, outlivesTurn = false, onOpen, onSettle, browserHandoff, replayable = false, withdrawable = false }) => {
  const { chain: ancestors, remote: remoteRoot } = sessionId ? await delegationRoot(sessionId) : { chain: [], remote: null };
  // 中継先の見出しは「どの会話の承認か」。委譲したときの info.title を使う
  const childTitle = ancestors.length || remoteRoot ? (await store.get(sessionId)).title || t('permission.childConversation') : "";
  const directParent = ancestors[0] ?? null;
  // 窓の記録から引けなければ、前のサーバーが預けた鍵の材料を使う（更新の後に承認を出し直すとき、中継の窓がまだ戻っていない）
  const loginAsk = browserHandoff?.reason === 'login' && directParent;
  const liveProfile = loginAsk ? chromeHandoffProfile(sessionId) : null;
  const liveOrigin = liveProfile ? await chromeLoginOrigin(sessionId) : null;
  const savedLogin = loginAsk && !(liveProfile && liveOrigin) ? chromeLoginGroups.recall(sessionId) : null;
  const selectedProfile = savedLogin?.profile ?? liveProfile;
  const loginOrigin = savedLogin?.origin ?? liveOrigin;
  if (loginAsk && selectedProfile && loginOrigin) chromeLoginGroups.remember(sessionId, { profile: selectedProfile, origin: loginOrigin });
  const groupKey = chromeLoginGroups.key({ parent: directParent, profile: selectedProfile, origin: loginOrigin, reason: browserHandoff?.reason });
  const askingMeta = sessionId ? await store.get(sessionId).catch(() => null) : null;
  // 承認を呼んだ人（第 2 段 A3・A7）: メンバーが始めた・呼んだ bot のターン（委譲の子は祖先のターン）なら、その uid。オーナー・分からなければ null（= オーナー）
  const requesterUid = cardRequesterUid([sessionId, ...ancestors], id => sharedTurns.get(id));
  const conversationTitle = askingMeta?.title ?? '';
  // 拒否・中断の理由はエージェントに返るので、承認を求めた会話の言語で訳す（settle には messageKey で来る）
  const lng = agentLocaleOf(locale) ?? await agentLocaleFor(sessionId);
  // i18n-dynamic: agent:approval.
  const localize = answer => answer?.messageKey ? { ...answer, message: agentT(lng, `approval.${answer.messageKey}`, answer.messageParams) } : answer;
  // 隠れた会話（心拍の安いモデル・夜の記憶の整理）は人に見えない。承認を求めても誰も答えず、その心拍・整理が止まったまま
  // （心拍は 1 本ずつ流すので、ほかの bot の心拍も）になる。カードもスマホの通知も出さず、すぐ断る（道具は使わせない）
  if (HIDDEN_BOT_KINDS.has(askingMeta?.bot?.kind)) return localize({ allow: false, messageKey: 'hiddenConversation' });
  // 祖先を読むあいだに中断されたなら、待たせずに返す（abort はもう来ない）
  if (signal?.aborted) return localize({ allow: false, messageKey: 'aborted' });
  // 更新の準備に入った後（update-lock が取り下げた直後の出し直し）は、カードを出さずに取り下げのまま返す。新しいサーバーが同じ操作を受ける
  if (withdrawable && updateGate.locked) return localize({ allow: false, messageKey: 'updateWithdrawn', withdrawn: true });
  const { group: loginGroup, joined: joinedLoginGroup } = chromeLoginGroups.prepare(groupKey);
  return new Promise((resolve) => {
    const payload = {
      type: "permission",
      kind: kind === "question" ? "question" : "tool",
      toolName,
      input,
      sessionId: sessionId ?? null,
      toolUseID,
      title,
      conversationTitle,
      canAlways: Boolean(canAlways) && !isContextGenericCall(toolName, input),
      ...(browserSite ? { browserSite } : {}),
      ...(computerApp ? { computerApp } : {}),
      ...(settingChange ? { settingChange } : {}),
      ...(thread ? { thread } : {}),
      // 秘密情報の入力のカード（secrets.request）。値は載せない。人が保存すると secrets.answerRequest が決着させる
      ...(secretRequest ? { secretRequest } : {}),
      ...(browserHandoff ? { browserHandoff } : {}),
      ...(questions ? { questions } : {}),
      ...(editableField ? { editableField } : {}),
      // 端末の AI に任された子の承認。画面は「依頼元の会話（⇄ 端末）でも答えられます」を添える（docs/specs/remote-relay.md）
      ...(remoteRoot ? { remoteOrigin: { deviceName: remoteRoot.deviceName || '' } } : {}),
    };
    // 祖先ごとに別の id の複製を作り、どれも同じ settle を指す。
    // web は「id ごとに1つの会話」の前提のまま動き、消せば勝手に片付く
    // 承認の id は、ツールの id があれば会話の id との組から決まる値（付け直しで旧サーバーと同じ id になる。core/approval-id.mjs）
    const cards = [{ id: approvalIds.next(sessionId, toolUseID), payload, relay: false }, ...ancestors.filter((ancestor, index) => !(joinedLoginGroup && index === 0)).map((ancestor) => ({
      id: approvalIds.next(ancestor, toolUseID),
      relay: true,
      // Tool-wide grants stay in the child. Browser and computer grants show the specific agent
      // and origin / app, so the same choices are available to ancestors.
      payload: { ...payload, sessionId: ancestor, targetSessionId: sessionId, canAlways: !!browserSite || !!computerApp, title: title ? t('permission.relayTitleWith', { child: childTitle, title }) : t('permission.relayTitle', { child: childTitle }) },
    }))];
    if (loginGroup) {
      loginGroup.members.set(sessionId, { sessionId, taskId: askingMeta?.delegation?.taskId ?? null, title: childTitle, cards, settle: answer => settle(answer) });
      if (!joinedLoginGroup) loginGroup.parentCardId = cards.find(card => card.payload.sessionId === directParent)?.id ?? null;
      const parentCard = runtime.waiting.get(loginGroup.parentCardId);
      if (parentCard) {
        const waitingTasks = chromeLoginGroups.tasks(loginGroup, parentCard.payload.targetSessionId ?? sessionId);
        parentCard.payload.browserHandoff = { ...parentCard.payload.browserHandoff, waitingTasks };
      }
    }
    // 端末の AI に任された子の承認は、端末（依頼元の会話）へも中継する（docs/specs/remote-relay.md）。決着したら端末のカードも畳む
    let remoteRelay = null;
    let answeredByDevice = false;
    let opened = false;
    // 決着していなければ、全部のカードの browserHandoff に patch を重ねて知らせる（カードの id は替えない）
    const updateCards = patch => {
      if (!cards.some(card => runtime.waiting.has(card.id))) return false;
      let changed = false;
      for (const card of cards) {
        const w = runtime.waiting.get(card.id);
        if (!w) continue;
        const handoff = { ...w.payload.browserHandoff, ...patch };
        if (JSON.stringify(handoff) === JSON.stringify(w.payload.browserHandoff)) continue;
        w.payload.browserHandoff = handoff;
        changed = true;
      }
      if (changed && opened) waitingChanged();
      // 端末の依頼元のカードも、同じ状態に替える（setup → permission → denied。docs/specs/remote-relay.md）
      remoteRelay?.update(chromeWaitOf(cards[0].payload.browserHandoff));
      return true;
    };
    // 待っている間に確認なしのモードへ替えたら、エージェントが通したことを示して閉じる（core/backends/pleiad-agent.mjs）
    const onAbort = () => settle(signal?.reason?.allowedByMode === true ? { allow: true } : { allow: false, messageKey: 'aborted' });
    const settle = (answer) => {
      if (groupKey) chromeLoginGroups.forget(sessionId);
      const nextLogin = loginGroup ? chromeLoginGroups.finish(groupKey, loginGroup, sessionId, answer) : null;
      const parentCard = nextLogin && cards.find(card => card.id === loginGroup.parentCardId);
      if (parentCard) {
        cards.splice(cards.indexOf(parentCard), 1);
        nextLogin.cards.push(parentCard);
        const waiting = runtime.waiting.get(parentCard.id);
        const nextWait = runtime.waiting.get(nextLogin.cards[0].id);
        if (waiting) {
          waiting.settle = nextLogin.settle;
          waiting.origin = nextLogin.sessionId;
          waiting.payload.targetSessionId = nextLogin.sessionId;
          waiting.payload.browserHandoff = { ...nextWait?.payload.browserHandoff, targetSessionId: nextLogin.sessionId,
            waitingTasks: chromeLoginGroups.tasks(loginGroup, nextLogin.sessionId) };
        }
      } else if (loginGroup && nextLogin) {
        const waiting = runtime.waiting.get(loginGroup.parentCardId);
        if (waiting) {
          waiting.payload.browserHandoff = { ...waiting.payload.browserHandoff,
            waitingTasks: chromeLoginGroups.tasks(loginGroup, waiting.payload.targetSessionId ?? waiting.payload.browserHandoff?.targetSessionId) };
        }
      }
      // どれか1つで決着し、残りの複製も消す。1つも残っていなければ二重解決
      let found = false;
      for (const card of cards) if (runtime.waiting.delete(card.id)) found = true;
      if (!found) return;
      // 決着したカードの行を DB から消す（続きに要るのは答えていないカードだけ）。
      // 中継の複製の id は行に無い（消しても何も起きない）
      waitingCards.remove(cards.map(card => card.id));
      touchCard(runtime.turns.get(sessionId));
      waitingChanged(cards.map(card => ({
        id: card.id, sessionId: card.payload.sessionId ?? null,
        allow: answer?.allow === true, reason: answer?.messageKey ?? null,
        ...(answer?.response?.kind ? { response: {
          kind: answer.response.kind, auto: answer.response.auto === true, continued: answer.response.continued === true,
        } } : {}),
        ...(card === cards[0] && answeredByDevice ? { by: 'device', peer: remoteRoot.deviceName || '' } : {}),
        // 答えた人（第 2 段 A6）。接続ごとに名前へ直して「〇〇が許可した」にする（sendWaitingCards の resolutionForViewer。uid は配らない）
        ...(typeof answer?.answeredBy === 'string' && answer.answeredBy ? { answeredBy: answer.answeredBy } : {}),
      })));
      remoteRelay?.end(answer?.messageKey === 'aborted' ? 'abort' : 'host', answer?.allow === true);
      // 呼び出し側へ生の答え（messageKey 付き）を渡す。操作待ち（core/chrome/handoff.mjs）が断る・中断を見分ける
      try { onSettle?.(answer); } catch (e) { console.error('  onSettle:', String(e?.message ?? e)); }
      // 人の回答以外（中断・ターンの終わり・ホスト不在）で閉じた質問は、理由と中身を会話に残す（Issue #231）
      if (answer?.allow !== true) noteClosedQuestion(cards[0].id, payload, answer?.messageKey);
      announcePermissionSettled({ id: cards[0].id, payload, answer, via: ancestors[0] ?? null, answeredBy: answer?.answeredBy ?? null });
      signal?.removeEventListener?.("abort", onAbort);
      // answeredBy（答えた人の uid）は通知の行に残すだけで、エージェントへは渡さない
      const { messageKey, messageParams, answeredBy: _answeredBy, ...rest } = localize(answer);
      resolve(rest);
      permissionsChanged();
    };

    // requesterUid: 承認を呼んだ人（メンバーのターン）。答えられる人を決める（第 2 段 A6。resolvePermission・sendWaitingCards）
    // withdrawable: 更新の準備が、人の答えを待つこの承認を取り下げてよい（サーバー側の道具の承認。reply = この道具の呼び出しの応答の口）
    const reply = withdrawable ? mcpReplies.getStore() ?? null : null;
    for (const card of cards) {
      const kind = assertWaitingCardKind(waitingCardKind({ payload: card.payload, relay: card.relay, detached, replayable }));
      runtime.waiting.set(card.id, { kind, settle, payload: card.payload, askedAt: new Date().toISOString(), relay: card.relay, notified: false, detached, outlivesTurn, replayable, origin: sessionId ?? null, requesterUid, withdrawable, reply });
    }
    // 続きに要る状態（カードの中身）を DB に置く。中継の複製は元のカードから作り直せるので置かない。
    // 起動で拾えなかった行は、取り下げを会話へ届ける（core/waiting-cards.mjs・withdrawRestoredCards）
    if (!thread) waitingCards.put({
      id: cards[0].id, sessionId: payload.sessionId ?? null, origin: sessionId ?? null,
      toolName: payload.toolName ?? null, askedAt: new Date().toISOString(),
      payload: compactWaitingPayload(payload), target: approvalStop(cards[0].id, payload).target,
      detached: Boolean(detached), outlivesTurn: Boolean(outlivesTurn),
      ...(requesterUid ? { requesterUid } : {}),
    });
    // 呼び出し側へ、元のカードの id と中身の差し替え・外からの決着の口を渡す（最初の送信より前に同期で）
    onOpen?.({
      id: cards[0].id,
      ids: cards.map(card => card.id),
      update: patch => updateCards(patch),
      settle: answer => settle(answer),
      // 同じ承認を別の呼び出しが待ち直すとき（操作待ちの wait）、取り下げの結果を出す応答の口を今の呼び出しに替える
      attach: () => { const res = mcpReplies.getStore(); if (res) for (const card of cards) { const w = runtime.waiting.get(card.id); if (w) w.reply = res; } },
    });
    opened = true;
    if (runtime.waiting.has(cards[0].id)) waitingChanged();
    touchCard(runtime.turns.get(sessionId));   // 札の waits（出している承認の id）が変わった
    // 承認・質問は端末へ中継して、そこで答えられる。設定の変更の承認（受領証つきで、決着が別の台帳へ届く）など、ターンを止めない承認（detached）は、
    // 端末の画面と AI に「ホストの画面で答えてください」と知らせるだけ（答えるボタンは無く、口からの答えも受けない。docs/specs/remote-relay.md）
    if (remoteRoot && remoteRoot.taskId) {
      const hostOnly = Boolean(settingChange) || detached;
      const asked = payload.kind === 'question' ? 'question' : 'tool';
      remoteRelay = remoteAgentPort.relayOpen({
        deviceId: remoteRoot.deviceId, taskId: remoteRoot.taskId, requesterSessionId: remoteRoot.sessionId,
        // childSessionId: 承認を求めている子（根か子孫）のホストでの会話。端末が、その子の詳細にだけカードを出すために使う
        payload: hostOnly ? { kind: 'hostOnly', toolName, title: title ?? null, childTitle, childSessionId: sessionId ?? null, canAlways: false }
          : { kind: asked, toolName, input, ...(asked === 'question' ? { questions } : {}), title: title ?? null, childTitle, childSessionId: sessionId ?? null, canAlways: false,
              // Chrome の操作待ち（core/chrome/handoff.mjs）。端末のカードは「許可」を出さず、「Chrome を使わずに続けてもらう」だけにする
              ...(browserHandoff ? { chromeWait: chromeWaitOf(cards[0].payload.browserHandoff ?? browserHandoff) } : {}) },
        // 端末の人の答え（docs/specs/remote-relay.md）。ホストが中継した今待っている承認の ID・受領証・1 回だけを照合した後にだけ来る。常に許可は受けない
        answer: hostOnly ? null : ({ allow, message, answers, annotations, response }) => {
          if (!runtime.waiting.has(cards[0].id)) return false;
          // Chrome の操作待ちは「許可」では進まない（ホストの画面と同じ。resolvePermission の HANDOFF_ONLY）。端末の人が答えられるのは「Chrome を使わずに続ける」だけ
          if (browserHandoff && allow === true) return 'HANDOFF_ONLY';
          store.recordChange(sessionId, { by: 'human', via: 'remote-device', byDevice: remoteRoot.deviceId, field: 'op', to: 'permission.answer', reason: null }).catch(() => {});
          // ホストの画面でも、端末で答えられたことを表示する。
          answeredByDevice = true;
          settle({ allow, always: false, scope: 'once', message: message ?? null,
            ...(!allow && browserHandoff ? { messageKey: 'chromeSkipped' } : !allow && !message && asked === 'tool' ? { messageKey: 'userDenied' } : {}),
            answers: answers ?? null, annotations: annotations ?? null, response: response ?? null });
          return true;
        },
      });
    }
    announcePermissionOpened({ id: cards[0].id, payload, askedAt: restoredCards.get(cards[0].id)?.askedAt, detached, via: ancestors[0] ?? null, recipientUid: requesterUid });
    signal?.addEventListener?.("abort", onAbort, { once: true });
    if (!runtime.sockets.size && graceExpired()) return giveUp();
    permissionsChanged();
  });
};

// サイトの利用の確認。Chrome の中継が使う
const browserSiteApprovals = createBrowserSiteApprovals({
  getPrefs: store.getPrefs,
  getAgent: async id => {
    const turn = runtime.turns.get(id) ?? [...runtime.turns.values()].find(turn => turn.browserRelayId === id);
    return turn ? { id: turn.backend.id, label: turn.backend.label, sessionId: turn.info.sessionId || turn.key, signal: turn.ac.signal, locale: turn.agentLocale } : null;
  },
  askPermission, translate: t,
  remember: async site => { const prefs = await store.rememberBrowserSite(site); emitGlobal({ type: 'prefs', sessionId: null, prefs, locale }); },
});
applyOperationAccess(await store.getPrefs());

// ---- コンピューターの操作（docs/specs/desktop.md） ----------------------------
// driver は main（Electron）への口。Electron でない起動では null で、pleiad_computer は渡さない。
// PLEIAD_COMPUTER_DRIVER=fake は偽の driver（実画面には何もしない。テスト用）。PLEIAD_COMPUTER_LOG にその呼び出しを 1 行ずつ残す
const computerDriver = process.env.PLEIAD_COMPUTER_DRIVER === 'fake'
  ? fakeComputerDriver({ log: process.env.PLEIAD_COMPUTER_LOG ? entry => appendFileSync(process.env.PLEIAD_COMPUTER_LOG, JSON.stringify(entry) + '\n') : undefined })
  : parentPortComputer(hostedPort);
const computerShots = createComputerShots({ dataDir: store.dataDir });
// 画面の一覧の差分（接続ごとの写し）と、中継越しの大きい返事の置き場
const listDeltas = createListDeltas();
const bulkReplies = createBulkReplies();
const computerLock = createComputerLock({
  waitMs: Number(process.env.PLEIAD_COMPUTER_LOCK_WAIT_MS) > 0 ? Number(process.env.PLEIAD_COMPUTER_LOCK_WAIT_MS) : undefined,
  onState: state => emitGlobal({ type: 'computer.state', ...state }),
  onArm: owner => computerDriver?.arm(owner),
  onStop: owner => computerDriver?.stop(owner),
});
// judge・computer・voice の料金の払い先（会話の属するワークスペース）と使った人（最後にターンを始めた共有ホストのメンバー）。
// 券が取れなければ個人の口へは落とさない（core/api-keys.mjs の plusEndpoint）
async function proxyBilling(sessionId, purpose) {
  const actor = await sessionLastActor(sessionId);
  const meta = await store.get(sessionId).catch(() => null);
  return conversationBilling(conversationWorkspaceLookup, sessionId, {
    actorUid: actor?.uid, actorProofRef: actor?.proofRef, bot: Boolean(meta?.bot), routine: Boolean(meta?.bot?.routineId), purpose,
  });
}

/**
 * 別のホストへ任せるときに送る、依頼元の会話の料金の払い先（core/remote/agent-protocol.mjs の normalizeRequesterBilling の形）。
 * 会話の workspaceId（個人は null）。クラウドのホストで会話に workspaceId が無いときは、そのホストの組織（ターンの料金と同じ所）。
 * 記録が無い・組織が分からないときは unavailable（個人と言わない）
 */
async function requesterBilling(sessionId) {
  const row = await conversationWorkspaceLookup(sessionId);
  if (!row.found) return { unavailable: true };
  if (row.workspaceId) return { workspaceId: row.workspaceId };
  if (BOOT_ENV.PLEIAD_KIND !== 'cloud') return { workspaceId: null };
  return cloudRuntime.tenantId ? { workspaceId: cloudRuntime.tenantId } : { unavailable: true };
}

/**
 * ほかの端末から任された委譲の、ホストでの払い先（requester.billing）。載せない古い端末の委譲は remoteDelegate が先に断る。
 * クラウドのホストは、どの端末からの依頼もそのホストの組織に付ける（ターンの料金と同じ。端末の値で別の組織へ移さない）ので null。
 * 端末の値は払い先の候補でしかない。Plus は券を出すとき、PC の持ち主がその組織のメンバーかを確かめる（メンバーでなければ判定は止まり、難しさは mid）
 */
function remoteRequesterBilling(requester) {
  if (BOOT_ENV.PLEIAD_KIND === 'cloud') return null;
  return requester?.billing ?? null;
}

const computerBridge = computerDriver ? createComputerBridge({
  // 偽の driver（試験）は Windows の偽のアプリを返すので、OS に依らず Windows の文と検査にする（hostCapabilities と同じ）
  driver: computerDriver, lock: computerLock, shots: computerShots, askPermission, translate: t, platform: computerDriver.kind === 'fake' ? 'win32' : process.platform,
  access: {
    getPrefs: store.getPrefs,
    sessionApps: async sessionId => (await store.get(sessionId)).computerApps ?? [],
    rememberSession: async (sessionId, ids) => store.setSessionData(sessionId, 'computerApps', [...new Set([...((await store.get(sessionId)).computerApps ?? []), ...ids])]),
    rememberAlways: async app => { const prefs = await store.rememberComputerApp(app); emitGlobal({ type: 'prefs', sessionId: null, prefs, locale }); },
    markIntroduced: async () => {
      if (normalizeComputerUse((await store.getPrefs()).computerUse).introduced) return;
      emitGlobal({ type: 'prefs', sessionId: null, prefs: await store.markComputerIntroduced(), locale });
    },
  },
  // wait_until の問い。キーは設定 › コンピューターの操作で人が選んだもの（computer:decider。Pleiad Plus か OpenRouter のキー）。選ぶまでは via が null で、画面を送らない
  decider: { route: async ctx => apiKeys.useRoute('computer:decider', await proxyBilling(ctx?.sessionId, 'computer')) },
}) : null;
// 物理の Esc（main が離す・隠すまで済ませて知らせる）。ロックの持ち主と、貸し借りでつながるターン全部に止めた印を付ける
computerDriver?.onEscape(owner => computerLock.escape(owner));
// main か core が作り直された。持ち主を外し、待っている先頭に譲る
computerDriver?.onReady(() => computerLock.reset());
// main が居なくなった（更新）。オーバーレイも Esc も無いまま画面を動かさないので、Esc と同じに使用を止める。ターンは止めず、ツールには更新のための停止と返す
computerDriver?.onAway?.(() => computerLock.stopAll('update'));

// 送信待ちの一覧が変わるたびに呼ぶもの（sessionId -> Set<fn(messages)>）。再開の受け付けを、送った項目が出ていくまで保つのに使う
const outboxWatchers = new Map();
// 会話の中断で取り消す委譲タスクの子の会話 -> 中断の理由。子のターンを実際に止める所（agentTasks の execute の stopChild）が
// 読んで付ける。止まらなかった子には付けない（abortSessions が取り消しの後に片付ける）
const taskStopReasons = new Map();
// 走っている依頼元のターンへ途中送信（control.steer）で渡した完了通知のうち、「渡った」合図（steerConfirms）を待っているもの。
// 通知の item id -> { owner, prompt, items: [{ taskId, revision }] }。渡れば画面へ通知の一行を出し、
// 読まれないままターンが死んだら（userMessage.dropped・ターンの終わり）空いたときの経路で送り直す。
// 付け直すターンへは札の steers で渡る（steersOf・restoreSteers。redeliver は関数なので settingNotices から作り直す）
const liveNotices = new Map();
// 走っている子のターンへ途中送信（control.steer）で渡した追加指示（pleiad_task_send）のうち、「渡った」合図（steerConfirms）を待っているもの。
// 指示の item id（task-send-<指示 ID>） -> { sessionId: 子の会話, taskId, instructionId }。合図で指示の状態を決め、
// 合図が来ないままターンが終わったら待機へ戻して次のターンで送る
const liveInstructions = new Map();
// 上限で止まったばかりの枠（エージェント・モデル・アカウント）。委譲の振り分けで飛ばす。
// 解除の見込み（最低 1 分。見込みを過ぎてすぐの再発は延ばす）を過ぎるか、同じ枠のターンが通ったら外す。
// 解除時刻が分からないものは 30 分（覚えるのはこのサーバーの間だけ。core/slot-limits.mjs）
const limitedSlots = createSlotLimits();
// CLI/API がモデルを断った枠（自動の振り分けのモデルの断り。30 分外す。振り分けの設定が変わったら忘れる）
const modelRejects = createModelRejects();
/**
 * 枠のアカウント（limitedSlots の記録・slotBlocked・heldSlots・turn.limit・完了の通知で同じ規則にする。Issue #121）。
 * アカウントを持たないエージェントは、会話が継いだ Claude のアカウントがあっても null（振り分けは null で引く）
 */
function limitAccount(backend, account) {
  return slotAccount(Boolean(accountKind(typeof backend === 'string' ? getBackend(backend) : backend)), account);
}
/** 振り分けで使えない枠か。再試行を待っているターンがある（retry_waiting）か、上限で止まったばかり（recently_limited）なら理由を返す */
function slotBlocked(backend, model, account) {
  const key = slotKey(backend, model, account);
  for (const turn of runtime.turns.values()) {
    if (turn.ended || !turn.retry) continue;
    // 互換の接続先の会話は接続先の枠
    const slot = turn.info.endpoint ? endpointSlot(turn.info.endpoint) : limitAccount(turn.backend, turn.info.account);
    if (slotKey(turn.backend.id, turn.info.endpoint ? turn.slotModel || turn.info.model : turn.info.model, slot) === key)
      return { reason: 'retry_waiting', ...(Number.isFinite(turn.retry.next) ? { until: turn.retry.next } : {}) };
  }
  const limited = limitedSlots.get(backend, model, account);
  if (limited) return { reason: 'recently_limited', until: limited.until };
  const rejected = modelRejects.get(backend, model, account);
  return rejected ? { reason: 'model_rejected', until: rejected.until } : null;
}
/**
 * 今止まっている枠（使用量の画面・pleiad_usage に出す。Issue #111）。日次・週次の枠が 0% でも、短い間隔の上限で使えないことがある。
 * 再試行を待っているターンの枠（retry_waiting）と、上限で止まったばかりの枠（recently_limited）。until は振り分けが外す時刻（ISO。分からなければ null）、
 * resetsAt はエージェントが告げた解除の見込み（ISO。分からなければ null）、window は止まった枠（Claude の five_hour など。短い間隔の上限なら null）。
 * アカウント全体の枠の上限は model: null の 1 行
 */
function heldSlots(backend) {
  const out = [], seen = new Set();
  for (const turn of runtime.turns.values()) {
    if (turn.ended || !turn.retry || turn.info.endpoint || turn.backend.id !== backend) continue;
    const account = limitAccount(turn.backend, turn.info.account);
    const key = slotKey(backend, turn.info.model, account);
    if (seen.has(key)) continue;
    seen.add(key);
    const until = Number.isFinite(turn.retry.next) ? new Date(turn.retry.next).toISOString() : null;
    out.push({ model: turn.info.model ?? null, account: account || null, reason: 'retry_waiting', until, resetsAt: until, window: null });
  }
  for (const s of limitedSlots.list(backend)) {
    // 互換の接続先の枠は、pleiad_usage の endpoints の行に出す（endpointHeld）
    if (seen.has(slotKey(backend, s.model, s.account)) || String(s.account ?? '').startsWith(endpointSlot(''))) continue;
    out.push({ model: s.model, account: s.account || null, reason: 'recently_limited', until: new Date(s.until).toISOString(),
      resetsAt: s.resetsAt != null ? new Date(s.resetsAt).toISOString() : null, window: s.window ?? null });
  }
  return out;
}
/** 互換の接続先の今止まっている枠（pleiad_usage の endpoints[].held。429 の後） */
function endpointHeld(backend, id) {
  return limitedSlots.list(backend).filter(s => s.account === endpointSlot(id))
    .map(s => ({ model: s.model ?? null, reason: 'recently_limited', until: new Date(s.until).toISOString(), resetsAt: s.resetsAt != null ? new Date(s.resetsAt).toISOString() : null }));
}
// 会話が空くのを待つ者の一覧。outbox の changed が起動中（recover）から notifyFree を呼ぶので、outbox より前に作る（後だと初期化前に触れて起動が落ちる）
const freeWaiters = new Map();   // sessionId -> Set<() => void>
const restingOutbox = new Set();   // 使用量の上限の休みで送信待ちにした会話（休みが明けたら kick する）
const outbox = createMessageQueue({
  store,
  discard: discardQueuedBotMessage,
  // 作業中に送ったら、予約（nextSettings）を今のターンへ効かせる（止めずに切り替えるか、止めて新しい設定で続ける）
  applyReserved: (id, _turn, snapshot) => measureSendPhase('sendSettings', id,
    () => applyReservedNow(id, { via: 'send', snapshot })),
  prepare: prepareQueuedSend,
  // メンバーの項目は、prepare（worktree の切り出し）の前に「共有中か」を確かめる（確かめられなければ hostRemoved の保留）
  shared: (_id, item) => memberWorkspaceShared(actorFromArgs(item.args).workspace),
  active: async (id, item) => {
    const turn = runtime.turns.get(id);
    if (!turn) {
      if (switching.has(id) || forking.has(id)) return { blocked: true, wait: { reason: 'preparing' } };
      // 別の会話の AI が送った発言（sessions.send）で bot の会話の新しいターンを始めると、休憩中は上限の 1 文で終わる。休みが明けるまで送信待ちにする（人の発言は止めない）
      if (item?.args?.sentBy && await botHost?.restingSession(id)) { restingOutbox.add(id); return { blocked: true, wait: { reason: 'resting' } }; }
      return null;
    }
    // 始めた人が動いているターンと違う発言は、途中送信（steer）せず今のターンの終わりまで送信待ちにする（G6: メンバーと持ち主の混線防止）
    if (item && !sameActor(actorFromArgs(item.args), sharedTurns.get(id) ?? turn.actor ?? null)) {
      return { turn, blocked: true, wait: { reason: 'turn' }, phase: turn.info.phase, steer: null };
    }
    const steer = turn.control.steer;
    // 送るのは outbox の item そのもの（本文だけではない）。バックエンドは item.id を
    // 相手に預け、「渡った」合図（userMessage.delivered）でこの id を返してくる
    return { turn, blocked: turn.ac.signal.aborted || Boolean(turn.outcome), phase: turn.info.phase,
      steer: steer ? async item => {
        // 渡った合図を後から出すバックエンドは、受理の応答より先に合図を出すことがある。受理を待つ前から控える（札の steers。付け直した先が合図を処理する）
        const confirms = Boolean(turn.control.steerConfirms);
        if (confirms) {
          turn.pendingSteers.add(item.id);
        }
        // ACP は保持役の子へ要求を書いた直後に呼ぶ。送信済みの札を残し、再起動後の二重送信を防ぐ。
        turn.control.persistSteer = confirms && turn.control.holder ? () => writeTurnCard(turn) : null;
        try {
          if (!item.args.sentBy && !item.args.scheduledFor) botHost?.enablement.promote(id);
          const accepted = await steer(item);
          if (!accepted && turn.pendingSteers.delete(item.id)) touchCard(turn);
          return accepted;
        } catch (err) {
          if (turn.pendingSteers.delete(item.id)) touchCard(turn);
          throw err;
        } finally {
          turn.control.persistSteer = null;
        }
      } : null };
  },
  // 委譲の子の会話で送信待ちから始まるターン（人の送信・Chrome を戻した続き・再開・別の会話からの送信・送信予定）は、
  // agentTasks に引き取らせる（タスクを running にして、止まったら結果を書いて依頼元へ知らせる）。
  // began は送信待ちがターンを受け付けた直後（onStarted が true）に呼ぶ。ターンが始まる前にタスクを動かす
  start: (args, onStarted) => agentTasks?.isChild(args.sessionId)
    ? agentTasks.external(args.sessionId, wakeKind(args), hooks => runTurn(args, async () => {
      if (await onStarted() === false) return false;
      await hooks?.began?.();
      return true;
    }, { signal: hooks?.signal, taskId: hooks?.taskId, queued: true }))
    : runTurn(args, onStarted, { queued: true }),
  changed: (sessionId, messages) => {
    if (messages.some(m => (m.status === 'queued' || m.status === 'sending') && actorFromArgs(m.args))) {
      queuedSharedSessions.add(sessionId);
      sharedRecheck.watch();
    } else {
      queuedSharedSessions.delete(sessionId);
    }
    emitGlobal({ type: 'outbox', sessionId, messages });
    botHost?.onFree(sessionId);
    for (const watch of [...(outboxWatchers.get(sessionId) ?? [])]) watch(messages);
    notifyFree(sessionId);   // 送信待ちが空いた（noticeBlocked が変わる）のを、渡せずに待っている知らせへ
  },
  delivered: async (sessionId, item, { turn, recovered = false }) => {
    // 受理と「エージェントに渡った」は別。後から合図を出せるバックエンド（steerConfirms）の分だけ
    // pending を立て、画面は渡るまで待っていることを出す。出せないバックエンドは今までどおり即時扱い
    emitGlobal({ type: 'userMessage', sessionId, messageId: item.id, text: item.args.prompt, at: item.at,
      ...(item.args.scheduledFor ? { scheduledFor: item.args.scheduledFor } : {}),
      ...(turn.control.steerConfirms ? { pending: true } : {}), ...(item.args.sentBy ? { sentBy: publicSender(item.args.sentBy) } : {}), ...senderMark(item.args) });
    if (recovered) emitGlobal({ type: 'userMessage.delivered', sessionId, messageId: item.id });
    // 渡った合図を出せないバックエンドは受理した時点で渡ったとみなす。合図を後から出すバックエンドは、その合図で台帳に載せる（nativeId も一緒に）
    if (!turn.control.steerConfirms || recovered) await recordHumanDelivery(sessionId, item.id, null, item);
    if (item.args.attachments?.length) {
      await presentSteeredAttachments(sessionId, { key: item.id, prompt: item.args.prompt, attachments: item.args.attachments }, turn);
    }
  },
});
// 付け直すターン（無停止の更新 2b-4。docs/specs/host.md）。後片付け（送信待ちの戻し・中断の記録・worktree の整理）と、
// ターンを始めうるもの（予定・上限の再開・bot）より前に runtime.turns に載せる。口を開き直して記録を流すのは待ち受けの後
// 前の起動が残した承認・質問のカードの行も読む。付け直すターンが同じ id で出し直すまでは、まだ何も出さない
const restoredCards = waitingCards.load();
if (restoredCards.size) console.log(`  前の起動が残した承認・質問のカード ${restoredCards.size} 件を読んだ`);
const startupHeldChildren = new Map();
let startupHolder = null, startupHolderUnreadable = false;
bootStage('setup');
botHost = makeBotHost();
await botHost.loadBots();
calls = createCallHost({
  replyRoute: callRoutes.route, enabled: callPagesEnabled,
  db: acquireDb(store.dataDir).db, botHost, voice: voiceHost.callVoice, hostInstance,
  ownerUid: hostOwnerUid, directory: ws => cardRoster.list(ws), policy: callRecords.policy, t,
  screens: () => [...callScreens.values()].map(actor => actor()),
  send(id, event) {
    const ws = callSockets.get(id);
    if (ws?.readyState === ws.OPEN) ws.send(JSON.stringify(P.eventFrame(event)));
  },
  push: delivery => pushNotifier.deliver(delivery), callMissed: inboxSources.callMissed,
  log: (error, fields) => {
    if (error === 'call.reply_failed') console.warn(error, inspect(fields, { breakLength: Infinity }));
    else console.warn('call.host', error?.code ?? 'INVALID');
  },
});
await calls.recover();
const adopting = await restoreAdoptedTurns();
adoptingCount = adopting.length;
adoptionKnown = true;
bootStage('turns');
const restoringAgentDecisions = await readRestorableAgentDecisions();
await botHost.recoverRoutines();

async function taskStopUnconfirmed(task) {
  if (startupHolderUnreadable) return true;
  if (!startupHeldChildren.size) return false;
  const nativeOwners = await nativeOwnerIndex();
  for (const child of startupHeldChildren.values()) {
    const { id, label, seq } = child;
    const cards = label?.k === CODEX_LABEL_KIND ? Object.values(label.turns ?? {}) : [label];
    const matches = id === task.heldQuit || cards.some(card => card?.taskId === task.taskId || card?.sessionId === task.sessionId)
      || hasHeldCodexThread(child, task, nativeOwners);
    if (!matches) continue;
    if (startupHolder.connected && !startupHolder.attached.has(id)) {
      try {
        const state = await startupHolder.attach(id, { from: seq + 1 });
        if (!state.alive) startupHeldChildren.delete(id);
      } catch (error) {
        if (error.reason === 'unknown') startupHeldChildren.delete(id);
      }
    }
    if (startupHeldChildren.has(id)) return true;
  }
  return false;
}
// 前のサーバーが保持役に残した idle の agy（ターンを終えて札も印も無い子）を止める。付け直したターンの子（札と印がある）には触れない。
// 待つ agy を止めるタイマーは前のサーバーのメモリにあったので、ここで止めないと agy を使わない間ずっと残る（core/backends/antigravity.mjs の sweepIdleAtStart）
{
  const stoppedAgy = await sweepIdleAtStart({ dataDir: store.dataDir }).catch(err => { console.error('  前のサーバーが残した agy を片付けられませんでした:', String(err?.message ?? err)); return []; });
  if (stoppedAgy.length) console.log(`  前のサーバーが残した待機中の agy ${stoppedAgy.length} 件を止めた`);
}
// 付け直さない会話のカードは、ここで取り下げを会話へ届ける（黙って消さない）。付け直すターンの分は、記録の再生が終わってから
await withdrawRestoredCards(adopting, restoringAgentDecisions);
// 前のサーバーが保持役に残した外部の stdio MCP も拾う（core/context-mcp-held.mjs）。規則 ③: 起動の処理が復元の処理。
// 子は保持役に居るので、次にその MCP を使うターンの acquire が付く（initialize は送り直さない。札の initialize の結果を読み直す）
{
  const adoptedMcp = await contextBridge.adoptHeld().catch(err => { console.error('  外部 MCP を引き取れませんでした:', String(err?.message ?? err)); return 0; });
  if (adoptedMcp) console.log(`  外部 MCP ${adoptedMcp} 件を引き取った`);
}
// 前のサーバーが保持役に残した `!` の行（無停止の更新 段階 3。core/shell-held.mjs）も引き取る。
// 起動の処理が復元の処理。保持役の子の一覧から自分の分（札が shell）を拾う（条件を付けない）
{
  const restoredShells = shellRuns.restore(await shellHolder.adoptable().catch(err => { console.error('  `!` の行を復元できませんでした:', String(err?.message ?? err)); return []; }));
  if (restoredShells) console.log(`  \`!\` の行 ${restoredShells} 件を復元した`);
}
// 前のサーバーが保持役に残した pleiad_shell のジョブ（core/pleiad-shell-held.mjs）は、schedule と sessionCommands を作った後に引き取る
// （onJobStart が running の配りと見張りを使うため。規則 ③: 起動の処理が復元の処理）
// 前の起動で消し損ねた Claude のフラグ設定のファイル（core/compat-endpoints.mjs）。同じデータ置き場を別の Pleiad（開発版と配布版）が使っていることがあるので、
// 走っている会話のファイルは消さない（1 日より古いものだけ）。付け直すターンの札が指すファイル（無停止の更新 2c）も消さない（そのターンの終わりに消える）
sweepClaudeFlagSettings(store.dataDir, { olderThanMs: 24 * 60 * 60_000, except: adopting.map(a => a.ctx.card.backendCard?.flag).filter(Boolean) }).catch(() => {});
// 同じく、秘密情報と変数を Claude のシェルへ渡すファイル（core/claude-env-file.mjs。値ファイルに値を含む）
sweepClaudeEnvFiles(store.dataDir, { olderThanMs: 24 * 60 * 60_000, except: adopting.map(a => a.ctx.card.backendCard?.envFile).filter(Boolean) }).catch(() => {});
// 同じく、Claude へ渡す HTTP の MCP の設定のファイル（core/claude-mcp-file.mjs。トークンを含む）
sweepClaudeMcpFiles(store.dataDir, { olderThanMs: 24 * 60 * 60_000, except: adopting.map(a => a.ctx.card.backendCard?.mcpFile).filter(Boolean) }).catch(() => {});
sweepOpencodeEnvFiles(store.dataDir, { olderThanMs: 24 * 60 * 60_000, except: adopting.map(a => a.ctx.card.backendCard?.envFile).filter(Boolean) }).catch(() => {});
await outbox.recover({ adopted: new Map(adopting.map(a => [a.ctx.sessionId, new Set(Object.keys(a.ctx.card.steers))])) });
bootStage('adopt');
// 前の起動で走っていたのに終わりが記録されていないターン（落ちた・強制終了）を、会話の中断（reason: restart）として残す
// interruptedAtStart: 中断として残した会話。その会話の委譲の子は、保持役のジョブが残っていても付け直さない（ターンの途中で止まった）
const interruptedAtStart = new Set();
{
  const recovered = await store.recoverInterruptedTurns(Date.now(), { except: new Set([...adopting.map(a => a.ctx.sessionId), ...restoringAgentDecisions.keys()]) })
    .catch(err => { console.error("  中断の記録に失敗:", String(err?.message ?? err)); return []; });
  for (const id of recovered) interruptedAtStart.add(id);
  if (recovered.length) console.log(`  前の起動で終わらなかったターン ${recovered.length} 件を中断として残した`);
}
// 前の起動で待っていた承認・質問はメモリにしか無く、再起動で消えた。通知の一覧のあなた待ちも決着させる
// 付け直すターンの出している承認（札の waits。止め始めていたターンは承認を出し直さないので外さない）の行は残す。承認の id が決まった値（core/approval-id.mjs）なので、
// 付け直しで出し直す承認が同じ行になる（決着の行が dedupeKey で居座って新しい行が載らない、を防ぐ）
try { inbox.settleAllWaiting('cancelled', { except: [...adopting.flatMap(a => a.ctx.card.stopping ? [] : a.ctx.card.waits),
    ...[...restoringAgentDecisions.values()].map(item => item.cardId)] }); } catch (e) { console.error('  通知の一覧: あなた待ちを決着させられなかった:', String(e?.message ?? e)); }
// 前の版の、同期で届いた変更の受け入れ待ちの行（受け入れ待ちはもう無い）。残っていれば消す
try { inbox.standing('syncInbox', null); } catch (e) { console.error(`  notifications: ${e.message}`); }
// ToDo の人の返事待ちは ToDo の表が正本（起動時の決着から外してある）。今の返事待ちに通知の行と画面の印をそろえる
refreshTodoWaits();
// 親が走っている・裏の作業が残っている・送信待ちの先頭が自動で進むときは完了通知を送らない（docs/specs/host.md）
const noticeOccupied = async owner => sessionBusy(owner) || awaitedBackground(owner) || blocksNotice(await outbox.list(owner));
// bot の会話が使用量の上限で休んでいる枠に乗っているときも渡さない（新しいターンを始めても上限の 1 文で終わるだけ。Issue #329）。
// 休みが明けたら botHost の restingChanged が配り直す（agentTasks.wake・outbox の kick）。通知を落とさず、明けるまで待たせる
const noticeBlocked = async owner => (await noticeOccupied(owner)) || Boolean(await botHost?.restingSession(owner));

/**
 * 完了通知を今すぐ渡せる、依頼元の走っているターン（無ければ null）。docs/specs/host.md。
 * 人間の送信待ちを優先する決まりは変えない（outbox に未送があれば渡さない）。
 * 渡してよい条件は completion-notices.mjs の canSteerNotice
 */
async function noticeTarget(owner, actor = undefined) {
  const turn = runtime.turns.get(owner);
  if (!turn) return null;
  if (actor !== undefined && !sameActor(actor, sharedTurns.get(owner) ?? turn.actor ?? null)) return null;
  const unsent = (await outbox.list(owner)).some(m => !['sent', 'cancelled'].includes(m.status));
  return canSteerNotice(turn, { unsent, nextSettings: (await store.get(owner)).nextSettings }) ? turn : null;
}

/** 完了通知の本文のハッシュを会話に残す。履歴が人間の発言と見分ける印（taskNotices）。すでにあれば書かない */
async function recordTaskNotice(sessionId, prompt) {
  const hashes = (await store.get(sessionId)).taskNotices ?? [];
  const digest = crypto.createHash('sha256').update(prompt).digest('hex');
  if (!hashes.includes(digest)) await store.setSessionData(sessionId, 'taskNotices', [...hashes, digest]);
}

/** 完了通知の委譲先の名前（backend:model。アカウントがあれば backend@account:model。候補の一覧と同じ形） */
const candidateNoticeName = target => candidateId(target?.backend ?? '', target?.model ?? '', target?.account || null);

/** 完了通知の本文（組み立ては core/task-notice-events.mjs の buildCompletionNotice。server.mjs 内の道具だけを渡す） */
const completionNotice = (lng, tasks) => buildCompletionNotice(lng, tasks, { rejectionNotice, workspaceNotice, candidateNoticeName });

/**
 * 完了通知を、走っているターンへ途中送信（control.steer）で渡す。人間の発言ではないので、outbox は通さず
 * 本文のハッシュを記録して（履歴が通知として描く）、画面へは通知の一行を出す。
 * true=受理 → ok / false=受理できない → requeue（空いてから新しいターンで）/ throw=結果不明 → error（自動で再送しない）。
 * 「渡った」合図を後から出すバックエンド（steerConfirms）では、通知の一行を渡った時点で出し、捨てられたら送り直す（liveNotices）。
 * 送り直し先は、タスクの完了通知なら agentTasks.renotify（items）、設定の変更の承認の結果なら台帳へ戻す（settingNotices。付け直す先でも作り直せる形）
 */
async function steerNotice(turn, owner, prompt, tasks, settingNotices = null, hooks = null) {
  await recordTaskNotice(owner, prompt);
  const item = { id: `task-notice-${crypto.randomUUID()}`, args: { prompt } };
  const confirms = Boolean(turn.control.steerConfirms);
  // 合図は受理の応答より先に来ることがある。先に登録しておく
  if (confirms) {
    liveNotices.set(item.id, noticeEntry(owner, prompt, tasks.map(x => ({ taskId: x.taskId, revision: x.revision ?? 0, noticeId: x.noticeId ?? null })), settingNotices, hooks));
    touchCard(turn);
  }
  let accepted;
  try {
    await hooks?.beforeDelivery?.();
    accepted = await turn.control.steer?.(item);
  } catch { if (liveNotices.delete(item.id)) touchCard(turn); return 'error'; }
  if (!accepted) { if (liveNotices.delete(item.id)) touchCard(turn); return 'requeue'; }
  if (!confirms) { emitGlobal({ type: 'taskNotice', sessionId: owner, text: prompt }); hooks?.delivered?.(); }
  return 'ok';
}

/**
 * 渡った合図を待つ完了通知の控え（liveNotices の値）。設定の変更の承認の結果は、台帳へ戻す口を settingNotices から作る。
 * hooks（{ delivered, redeliver }）は、長いコマンドの知らせが受け取り・捨てられたことを知る口（メモリだけ。付け直した先には無い）
 */
function noticeEntry(owner, prompt, items, settingNotices = null, hooks = null) {
  return { owner, prompt, items, ...(settingNotices ? { settingNotices, redeliver: () => settingApprovals.requeue(settingNotices) } : {}),
    ...(hooks?.delivered ? { delivered: hooks.delivered } : {}), ...(hooks?.redeliver && !settingNotices ? { redeliver: hooks.redeliver } : {}) };
}

/**
 * 追加指示（pleiad_task_send）を今すぐ渡せる、子の走っているターン。委譲の子として実行中のターンだけを対象にする。
 * 返り値は { turn }（渡せる）か { block }（'requeue'=このターンでは無理なので次のターン / 'wait'=このターンで
 * まだ受けられるかもしれないので、待機のまま次の kick・ready でまた試す）。
 * instruction は渡そうとしている指示（{ nextTurn }）。設定と同じ呼び出しで積まれた指示は、予約（nextSettings）が
 * 残るあいだ替えた後のターンを待つ。関係ない nextSettings の予約・送信待ちの人の発言では止めない
 * （人の送信待ちは追い越さないので待つが、消えれば同じターンで渡す）
 */
async function childTarget(sessionId, instruction = null) {
  const turn = taskExecutions.has(sessionId) ? runtime.turns.get(sessionId) : null;
  if (!turn || turn.ac?.signal?.aborted || turn.outcome || typeof turn.control?.steer !== 'function') return { block: 'requeue' };
  const unsent = (await outbox.list(sessionId)).some(m => !['sent', 'cancelled'].includes(m.status));
  if (unsent || turn.compactTrigger) return { block: 'wait' };
  const nextSettings = (await store.get(sessionId)).nextSettings;
  if (nextSettings && instruction?.nextTurn) return { block: 'wait' };
  return { turn };
}

/**
 * 追加指示を、走っている子のターンへ途中送信（control.steer）で渡す。人間の発言ではないので outbox は通さず、
 * 会話への位置の確定は受付時の taskInstruction イベントに任せる（履歴にはバックエンドの記録が入る）。
 * 'delivered'=受理（合図の無いバックエンドは渡ったものとして扱う）/ 'pending'=受理して「渡った」合図を待つ（liveInstructions）/
 * 'requeue'=このターンでは受理できない → 待機のまま次のターンで / 'wait'=一時的に渡せない → 待機のままこのターンで再試行 /
 * 'error'=結果不明 → 自動で送り直さない
 */
async function steerInstruction(task, instruction) {
  const target = await childTarget(task.sessionId, instruction);
  if (!target.turn) return target.block;
  const turn = target.turn;
  const item = { id: `task-send-${instruction.id}`, args: { prompt: instruction.text } };
  const confirms = Boolean(turn.control.steerConfirms);
  // 合図は受理の応答より先に来ることがある。先に登録しておく
  if (confirms) {
    liveInstructions.set(item.id, { sessionId: task.sessionId, taskId: task.taskId, instructionIds: instruction.ids ?? [instruction.id], text: instruction.text });
    touchCard(turn);
  }
  let accepted;
  try { accepted = await turn.control.steer?.(item); }
  catch { if (liveInstructions.delete(item.id)) touchCard(turn); return 'error'; }
  if (!accepted) { if (liveInstructions.delete(item.id)) touchCard(turn); return 'wait'; }
  if (!confirms) await recordDelivery(task.sessionId, { id: item.id, by: 'ai', text: instruction.text });
  if (!confirms) for (const id of instruction.ids ?? [instruction.id]) {
    // 合図の無いバックエンドは受理した時点で渡ったものとする。pending の行をここで解く
    emitGlobal({ type: 'userMessage.delivered', sessionId: task.sessionId, messageId: `task-send-${id}` });
  }
  return confirms ? 'pending' : 'delivered';
}
/** 追加の指示（pleiad_task_send）で再開した子の作業場所が、前の完了で片付いていたら作り直す（元の場所に書かせない）。作り直したら公開の形を返す */
async function renewTaskWorktree(task) {
  if (!task.worktree || await worktreeHost.worktrees.get(task.worktree.id)) return { needed: false, ok: true, worktree: null };
  if (!await fs.stat(task.worktree.origin).then(s => s.isDirectory(), () => false)) return { needed: true, ok: false, worktree: null, reason: 'missing', error: task.worktree.origin };
  const made = await worktreeHost.createForTask({ cwd: task.worktree.origin, owner: task.parentSessionId, taskId: task.taskId, sessionId: task.sessionId });
  if (!made.ok) return { needed: true, ok: false, worktree: null, reason: made.reason ?? 'git', error: made.error ?? null };
  const current = (await store.get(task.sessionId)).cwd ?? null;
  await store.recordChange(task.sessionId, { by: 'ply', field: 'cwd', from: current, to: made.cwd, ...savedReason('worktreeSplit') });
  emitGlobal({ type: 'cwd', sessionId: task.sessionId, cwd: made.cwd, by: 'ply', ...savedReason('worktreeSplit') });
  return { needed: true, ok: true, worktree: publicWorktree(made.entry) };
}
/** 作り直せなかった理由（renewTaskWorktree の reason・error）を、人が読む今の言語の 1 文にする（送信待ちの「送れなかった」の行に出す） */
function renewFailureText(renewal) {
  if (renewal.reason === 'missing') return t('cwd.missing', { cwd: renewal.error ?? '' });
  // i18n-dynamic: worktree.fail.
  if (renewal.reason && renewal.reason !== 'git' && i18n.exists(`worktree.fail.${renewal.reason}`)) return t(`worktree.fail.${renewal.reason}`);
  return t('worktree.fail.git', { error: renewal.error ?? renewal.reason ?? '' });
}

/**
 * 委譲の子のターンの実行の控え（taskExecutions の値）。makeEmit が出来事を集め、finishChild が結果にする。
 * waitingSince は、main が返答を終えて裏の作業だけを待ち始めた時刻（watchChildBackground）。付け直すターンでは札の delegation から戻す
 */
function newExecution(card = null) {
  return { outcome: null, error: null, limit: null, rejections: [], waitingSince: Number.isFinite(card?.waitingSince) ? card.waitingSince : null, streamed: '', streamEnded: false,
    // 仕事を始めた印。下の REROUTE_TOUCHED_* の出来事が 1 つでも来たら立つ。経過時間では測らない
    touched: false };
}

// 委譲の子のターンで「仕事を始めた」と数える出来事。稼働表示（activity の thinking・preparing・idle・stopping）は
// プロンプトの受理で出るもので仕事の痕跡ではないので数えない。task.activity / task.command は実行の中身（hook・コマンド）の通知
const REROUTE_TOUCHED_EVENTS = new Set(['text.delta', 'text.end', 'thinking.delta', 'thinking.end', 'tool.start', 'tool.result', 'task.activity', 'task.command']);
const REROUTE_TOUCHED_ACTIVITY = new Set(['writing', 'running', 'compacting', 'waiting', 'retrying']);

/**
 * 委譲の子のターンの実行の前半（agentTasks の execute と、付け直し）: 実行の控えを置き、タスクの取り消しで子のターンを止める口をつなぐ。
 * 戻り値は外す関数（結果を確定したら呼ぶ）
 */
function trackChild(task, signal, execution) {
  taskExecutions.set(task.sessionId, execution);
  const stopChild = () => {
    const child = runtime.turns.get(task.sessionId);
    // 依頼元の会話を止めた理由（abortSessions が置く）。この取り消しが実際に止めるターンにだけ付ける
    const why = taskStopReasons.get(task.sessionId);
    taskStopReasons.delete(task.sessionId);
    if (child && why) child.abortReason ??= why;
    child?.ac.abort();
    // 委譲を取り消したら、子が残した pleiad_shell のジョブも止める（完了を待つ逃げ道。dev サーバーなどを残さない）
    void shellBridge.stopSession(task.sessionId).catch(() => {});
    // タスクの記録の backend は、依頼元が替えた次のターンの値のことがある。止めるのは今の会話のエージェント
    resolveBackendForSession(task.sessionId).then(b => b?.stopSession?.(task.sessionId)).catch(() => {});
  };
  signal.addEventListener('abort', stopChild, { once: true });
  return () => { signal.removeEventListener('abort', stopChild); if (taskExecutions.get(task.sessionId) === execution) taskExecutions.delete(task.sessionId); };
}

/**
 * 委譲の子の実行の後半（execute と、付け直したターンの adoptChild）: 子のターンが終わった（outcome）のを受けて、孫の完了・裏の作業を待ち、
 * 子の最後の返答と作業場所の状態から、依頼元へ届ける結果（agentTasks の run が書く形）を作る。renewed は、前半で作り直した作業場所
 */
async function finishChild(task, signal, execution, outcome, renewed = null) {
  // A child can itself delegate. Its result is final only after those results
  // have been delivered and it has finished responding to them.
  const childrenBusy = () => agentTasks.list(task.sessionId).some(r => ['queued', 'running', 'cancelling'].includes(r.status) || ['pending', 'delivering'].includes(r.notification));
  // ターンの外に残る端末（Codex）は待たない。終わっても main は再開せず、結果は変わらない（awaitedBackground）
  // 外から起きたターン（人の送信・Chrome を戻した続きなど）が合流している間・送信待ちが次のターンを始めようとしている間も待つ。
  // 待ち終えたら closeRun で回を締める（この後に来たターンは次の回として走り、もう 1 回知らせる）
  // pleiad_shell のジョブは start / 裏へ移った run のどちらでも待つ。終わりの知らせで子がもう一度動き、ジョブを止めるか結果を受け取って返答を終えるまで完了にしない
  const free = () => !sessionBusy(task.sessionId) && !agentTasks.joining(task.taskId) && !outbox.busySessions().includes(task.sessionId);
  const shellBusy = () => shellBridge.running(task.sessionId) || shellEndWaiting(task.sessionId);
  for (;;) {
    while (!signal.aborted && (!free() || awaitedBackground(task.sessionId) || shellBusy() || childrenBusy())) await waitFree(task.sessionId, 250);
    if (signal.aborted) break;
    await new Promise(resolve => setImmediate(resolve));
    if (!free() || shellBusy()) continue;
    if (agentTasks.closeRun(task.taskId)) break;
  }
  // 履歴の読み出しが一時的な SQLite のエラーで失敗したら、間を空けて読み直す（core/history-retry.mjs）。
  // 読み直しても読めなければ、子の作業は終わっているので失敗にせず、流れてきた最後の返答を注意書き付きで結果にする。
  // Codex の履歴が大きすぎる・応答が無い（historyGaveUp）ときも読み直さずに同じく扱う。
  // それ以外のエラーは今までどおり投げて失敗にする（docs/specs/host.md）
  let last, historyNote = null;
  try {
    last = await readWithRetry(() => lastReply(task.sessionId), {
      // i18n-ignore: サーバーのログ
      onRetry: (e, n, ms) => console.error(`  [delegation] 子 ${task.sessionId} の履歴を読めなかったので ${ms}ms 後に読み直す（${n} 回目）:`, String(e?.message ?? e).slice(0, 300)),
    });
  } catch (e) {
    const gaveUp = historyGaveUp(e);
    if (!transientStorageError(e) && !gaveUp) throw e;
    // i18n-ignore: サーバーのログ
    console.error(`  [delegation] 子 ${task.sessionId} の履歴を読み直しても読めなかった。流れてきた返答を結果にする:`, String(e?.message ?? e).slice(0, 300));
    last = execution.streamed;
    const locale = await agentLocaleFor(task.parentSessionId);
    const error = String(e?.message ?? e).slice(0, 300);
    historyNote = gaveUp ? agentT(locale, 'delegation.historyNotLoaded', { error }) : agentT(locale, 'delegation.historyUnreadable', { error });
  }
  const text = last;
  // error は完了通知に載って依頼元のエージェントが読む（依頼元の会話の言語）
  const rejections = execution.rejections.map(peerRejection);
  // 子の worktree の状態。片付けは agentTasks が、切り替えを含む回全体が終わったときに 1 回だけ行う
  const workspace = await worktreeHost.taskState(renewed ?? task.worktree).catch(() => null);
  const extra = { ...(workspace ? { workspace } : {}), ...(renewed ? { worktree: renewed } : {}) };
  const withNote = error => [error, historyNote].filter(Boolean).join('\n') || null;
  if (agentTasks.list(task.sessionId).some(r => r.notification === 'unknown')) return { outcome: 'error', text, error: withNote(agentT(await agentLocaleFor(task.parentSessionId), 'delegation.noticeUnknown')), rejections, touched: Boolean(execution.touched), ...extra };
  // 上限で止まった（limited）は、解除時刻・枠と、止まった委譲先（エージェント・モデル・アカウント）を結果に添える
  // （台帳の row.limit。失敗と分けて知らせ、自動の振り分けがいつまで選ばないかを添える。、Issue #111）
  const limit = !signal.aborted && execution.outcome === 'limited' && execution.limit
    ? { resetsAt: execution.limit.resetsAt ?? null, window: execution.limit.window ?? null,
      backend: execution.limit.backend ?? null, model: execution.limit.model ?? null, account: execution.limit.account ?? null } : null;
  // モデルを断られた（pristine）ときは、断りの文面そのものが assistant の発言として流れていても仕事の痕跡に数えない
  const modelRejected = !signal.aborted && execution.outcome === 'error' && Boolean(execution.modelRejected);
  const authFailed = !signal.aborted && execution.outcome === 'error' && execution.authFailed ? execution.authFailed : null;
  return { outcome: signal.aborted ? 'aborted' : execution.outcome ?? outcome, text, error: withNote(execution.error), rejections,
    touched: modelRejected && execution.modelRejected.pristine ? false : Boolean(execution.touched),
    ...(modelRejected ? { modelRejected: true } : {}), ...(limit ? { limit } : {}), ...(limit && execution.backgroundStopped ? { backgroundStopped: true } : {}), ...(authFailed ? { authFailed } : {}), ...extra };
}

/**
 * 付け直したターンが委譲の子のとき、結果の確定を agentTasks に引き継ぐ（adopt。docs/specs/host.md の 2・S8）。turnPromise は adoptTurn の戻り値
 * （通常のターンの runTurn と同じ。子のターンが終わると解決する）。引き継げなかった（タスクが終わっている・取り消し済みなど）ときは、
 * 子の実行の控えだけ外す（結果は書かず、そのターンだけを締める）。引き継げたら true
 */
function adoptChild(ctx, turnPromise, { abandon = false } = {}) {
  const { taskId, execution, sessionId } = ctx;
  const claims = Object.values(ctx.card.steers).flatMap(entry => entry.waiters.includes('agentTasks') && entry.taskId === taskId && Array.isArray(entry.instructionIds) ? entry.instructionIds : []);
  // 待ち受けのポートが取れない場合も、停止の確認は agentTasks に任せる。
  const adopted = agentTasks.adoptRun(taskId, abandon ? null : async (task, signal) => {
    const release = trackChild(task, signal, execution);
    try {
      const outcome = await turnPromise;
      if (ctx.adoptionFailed) return { adoptionFailed: true };
      if (outcome === 'requeue') return { requeue: true };
      // 作業場所を作り直した（追加指示で再開した子）。旧サーバーが結果を書く前に落ちたときも、子の会話の今の作業場所から台帳を引き直す
      const renewed = await adoptedWorktree(task);
      return await finishChild(task, signal, execution, outcome, renewed);
    } finally { release(); }
  }, { claims, prompt: ctx.prompt });
  if (adopted) {
    // ターン開始の入力にした指示は、付け直したターンへプロンプトが渡ったら delivered にする（execute の onAccepted と同じ）。
    // 旧サーバーですでに渡っていたなら付け直しの時点で確定する。渡る前に手を離した分は、札の合図（hooks.onAccepted）で
    ctx.hooks.onAccepted = nativeId => agentTasks.promptAccepted(taskId, nativeId).then(async ids => {
      if (ids?.length) await recordDelivery(sessionId, { id: `task-send-${ids[0]}`, by: 'ai', text: ctx.prompt, nativeId });
      for (const id of ids ?? []) emitGlobal({ type: 'userMessage.delivered', sessionId, messageId: `task-send-${id}`, ...(nativeId ? { nativeId } : {}) });
    });
    if (ctx.initialDelivered) void agentTasks.promptAccepted(taskId).then(ids => {
      for (const id of ids ?? []) emitGlobal({ type: 'userMessage.delivered', sessionId, messageId: `task-send-${id}` });
    }).catch(() => {});
  }
  if (!adopted) void turnPromise.finally(() => { if (taskExecutions.get(sessionId) === execution) taskExecutions.delete(sessionId); });
  return adopted;
}

/** 付け直した子の作業場所が、前半（renewTaskWorktree）で作り直したものなら公開の形を返す（作り直していなければ null）。台帳の taskId で見分ける */
async function adoptedWorktree(task) {
  const cwd = (await store.get(task.sessionId).catch(() => null))?.cwd;
  const entry = cwd ? await worktreeHost.worktrees.byPath(cwd).catch(() => null) : null;
  return entry && task.worktree && entry.id !== task.worktree.id && entry.taskId === task.taskId ? publicWorktree(entry) : null;
}

/** 画面が聞く「この会話の承認モードは書き込みの範囲か」。読むだけの会話には分ける注記を出さない */
async function sessionWrites(sessionId, backendId, modeId) {
  const backend = sessionId ? await resolveBackendForSession(sessionId).catch(() => null) : getBackend(backendId);
  const useBackend = (backendId && getBackend(backendId)) || backend;
  if (!useBackend) return false;
  const mode = await resolveMode(sessionId, modeId, useBackend).catch(() => null);
  return Boolean(mode) && writesScope(useBackend.modes()?.[mode]);
}
/** 会話を消した（下書きの削除）。その会話のために作った worktree を、使っていなければ片付ける */
async function settleWorktreesOf(sessionId) {
  for (const e of await worktreeHost.worktrees.list()) {
    if (e.purpose === 'conversation' && e.sessionId === sessionId && e.state === 'ready') await worktreeHost.worktrees.settle(e.id).catch(() => {});
  }
}
// この PC の AI からリモートのホストへ任せる（docs/specs/host.md）。main との口は parentPort（デスクトップ版だけ）。
// ホストの子の承認は、依頼元の会話の中継のカードとして出す（手元の委譲の中継と同じ runtime.waiting。ただし答えはホストへ運ぶ）
/** 端末へ中継する Chrome の操作待ちの印。端末のカードが「ホストの Chrome で何をするか」を書き分けるのに要る分だけ（core/chrome/handoff.mjs の状態） */
const chromeWaitOf = bh => ({ reason: bh?.reason ?? null, state: bh?.state ?? null, dialog: bh?.dialog === true,
  message: typeof bh?.message === 'string' ? bh.message : null });
const remoteCards = {
  open(c) {
    // ホストと中継の id から決まる id。この PC の Pleiad が再起動してカードを作り直しても同じ id になり、
    // 受信箱の行・PC 通知・スマホ通知を重ねない
    const id = approvalCardId(`remote:${c.hostId}`, c.relayId);
    const child = c.childTitle || t('permission.childConversation');
    const remote = { hostId: c.hostId, hostName: c.hostName, relayId: c.relayId, taskId: c.taskId, online: c.online !== false, ...(c.hostOnly ? { hostOnly: true } : {}),
      ...(c.childSessionId ? { childSessionId: c.childSessionId } : {}) };
    const payload = { type: 'permission', kind: c.kind === 'question' ? 'question' : 'tool', toolName: c.toolName, input: c.input, sessionId: c.sessionId, toolUseID: undefined,
      title: c.title ? t('permission.relayTitleWith', { child, title: c.title }) : t('permission.relayTitle', { child }), conversationTitle: '',
      canAlways: false, remote, ...(c.kind === 'question' ? { questions: c.questions } : {}), ...(c.chromeWait ? { chromeWait: c.chromeWait } : {}) };
    const askedAt = c.askedAt ?? new Date().toISOString();
    // 同じ承認のあなた待ちが既に受信箱にあれば開き直すだけで、通知を重ねない（この PC の再起動で作り直したとき）
    const reopened = Boolean(payload.sessionId) && inbox.reopen(`wait:${id}`);
    // settle は使わない（決着はホストの便りか、画面の人の答え。remoteDelegation が closeRelay で消す）
    runtime.waiting.set(id, { kind: assertWaitingCardKind('remoteRelay'), settle: () => {}, payload, askedAt, relay: true, notified: reopened, detached: false, remote });
    waitingChanged();
    announcePermissionOpened({ id, payload, askedAt, silent: reopened, deferNotice: Boolean(payload.sessionId) });
    permissionsChanged();
    return id;
  },
  /** ホストの Chrome の操作待ちの状態が変わった。開いているカードの中身だけ差し替える（カードも通知も増やさない） */
  update(id, patch) {
    const w = runtime.waiting.get(id);
    if (!w?.payload.chromeWait || !patch?.chromeWait) return;
    const chromeWait = { ...w.payload.chromeWait, ...patch.chromeWait };
    if (JSON.stringify(chromeWait) === JSON.stringify(w.payload.chromeWait)) return;
    w.payload.chromeWait = chromeWait;
    waitingChanged();
  },
  close(id, resolution) {
    const w = runtime.waiting.get(id);
    if (!w) return;
    runtime.waiting.delete(id);
    waitingChanged([{ id, sessionId: w.payload.sessionId, by: resolution?.by ?? null,
      allow: resolution?.allow ?? null, peer: resolution?.hostName ?? w.remote.hostName }]);
    // この PC かホストで答えたときは allow をそのまま決着にし、中断・ホスト停止・離脱は取り消し（cancelled）
    const answered = resolution?.by === 'device' || resolution?.by === 'host';
    const answer = answered ? { allow: resolution.allow === true } : { allow: false, messageKey: 'aborted' };
    announcePermissionSettled({ id, payload: w.payload, answer });
    permissionsChanged();
  },
  online(hostId, flag) {
    let changed = false;
    for (const w of runtime.waiting.values()) {
      if (w.remote?.hostId !== hostId || (w.remote.online !== false) === flag) continue;
      w.remote.online = flag;
      changed = true;
    }
    if (changed) waitingChanged();
    if (runtime.waiting.size) broadcastRunning();
  },
};
// The cloud runner owns the paired device and the credentials for its /agent
// connections. Accept only the remote delegation protocol over its private IPC.
const cloudAgentPort = managedBackendIds && process.connected ? {
  postMessage(message) {
    if (!process.connected) return false;
    process.send(message, () => {});
    return true;
  },
  on(type, listener) {
    if (type === 'message') process.on('message', message => {
      if (message?.type?.startsWith?.('remote-agent')) listener({ data: message });
    });
    if (type === 'detach') process.on('disconnect', listener);
  },
} : null;
const remoteAgentBridge = parentPortRemoteAgent(hostedPort ?? cloudAgentPort);
const remoteDelegation = createRemoteDelegation({
  bridge: remoteAgentBridge, tasks: () => agentTasks, agentT, titleOf: async id => (await store.get(id)).title ?? '', cards: remoteCards,
  locale: () => currentLocale(), changed: () => permissionsChanged(), log: line => console.log(`  ${line}`),
  childHostsOf: owner => effectiveChildHosts(owner, id => store.get(id)),
  billingOf: owner => requesterBilling(owner),
  // ホストが落ちたままのとき・つながり直したときの、依頼元の会話への知らせ（無音の通知と同じ道）
  deliverNotice: async (owner, build) => {
    if (isRemoteOwner(owner)) return 'ok';
    if (await noticeBlocked(owner)) return 'requeue';
    const [lng, actor] = await Promise.all([ensureAgentLocale(owner), sessionLastActor(owner)]);
    return runTurn({ sessionId: owner, prompt: build(lng), ...actorArgs(actor) }, () => {}, { internal: true });
  },
});
function syncTodoTasks() {
  if (!agentTasks) return;
  try { sessionTodos.syncTasks(); } catch (error) { console.error('Could not update linked to-dos:', error.message); }
}

// 前のサーバーが保持役に残した pleiad_shell のジョブは、ここで 1 回だけ読む（委譲の子を付け直すかを決めるのと、後の shellBridge.restore の両方に使う）
const heldShellJobs = await shellJobHolder.adoptable().catch(err => { console.error('  pleiad_shell のジョブを復元できませんでした:', String(err?.message ?? err)); return []; });
// 返答を終えて、保持役のジョブ（終わりをまだ処理していないもの）だけを待っていた委譲の子の会話。
// ターンの途中で止まった会話（interruptedAtStart）と、ターンごと付け直す会話（adopting）は除く
const heldWaitingSessions = new Set(heldShellJobs.filter(item => item.held.unsettled).map(item => item.card.sessionId)
  .filter(id => !interruptedAtStart.has(id) && !adopting.some(a => a.ctx.sessionId === id)));
let delegatedQueueReady = false;
agentTasks = await createAgentTasks({
  resumeQueued: Boolean(hostedPort && BOOT_ENV.PLEIAD_QUEUED_RESUME_VERSION && BOOT_ENV.PLEIAD_QUEUED_RESUME_VERSION === APP_VERSION),
  canStart: () => delegatedQueueReady && !updateGate.locked,
  dataDir: store.dataDir,
  // 付け直す委譲の子のタスクは、起動の復元で interrupted にしない（結果の確定は adoptChild が引き継ぐ。docs/specs/host.md S8）
  adopting: adopting.flatMap(a => a.ctx.taskId ? [a.ctx.taskId] : []),
  // 保持役のジョブだけを待っていた子も interrupted にしない（結果の確定は、pleiad_shell のジョブを引き取るところで引き継ぐ）
  adoptingSessions: heldWaitingSessions,
  // ターンの途中で止まった会話は、孫が残っていても「返答を終えて孫を待っている」とは判じない
  interruptedSessions: interruptedAtStart,
  stopUnconfirmed: taskStopUnconfirmed,
  reportUnconfirmedStop: task => recordTaskStops([{ ...task, stopUnconfirmed: true }], 'restart'),
  recoverNotice: async task => isRemoteOwner(task.parentSessionId) ? 'unknown'
    : store.recoverTaskNotice(task, taskStop(task, { noticeUnconfirmed: true })),
  // 依頼元の会話が bot のスレッドの会話で、候補の切り替えで置き換えられていたら、完了の通知は今の会話へ届ける（#261。core/bots/supersede.mjs）
  ownerOf: sessionId => isRemoteOwner(sessionId) ? sessionId : (botHost?.currentSessionOf(sessionId) ?? sessionId),
  // 委譲の子を追加指示で起こすとき、依頼元の走っているターンの始めた人を引き継ぐ（走っていなければ変えない）
  actorOf: owner => runtime.turns.has(owner) ? (runtime.turns.get(owner).actor ?? null) : undefined,
  changed: () => { syncTodoTasks(); broadcastRunning(); completionNotices.changed(); remoteTasksChanged(); },
  // 人間の承認を待っているか。承認は core/server.mjs 側にしかないので判定を渡す。
  // 中継の複製も数える（孫が止まっていれば、その子も止まっている）
  waiting: sessionId => Boolean(sessionId) && [...runtime.waiting.values()].some(w => w.payload.sessionId === sessionId && (blocksTurn(w) || (!w.relay && w.payload.browserHandoff))),
  // ホストに任せたタスクの写し: 依頼元の会話に中継された承認を待っているか・会話の中断でホストのタスクも止める（core/remote-delegation.mjs）
  remoteWaiting: row => remoteDelegation.waitingFor(row.taskId),
  cancelHost: row => remoteDelegation.cancelHost(row),
  // コンピューターの操作のロックを待っている子は、黙っているとは数えない（承認待ちではないので pleiad_task_wait の waiting にはしない）
  lockWaiting: sessionId => computerLock.snapshot().some(s => s.sessionId === sessionId && s.state === 'waiting'),
  // 委譲の子が止まった（完了・失敗・取り消し）: 子のエージェントのブラウザーのデーモンを止め、置き場を消す。依頼元の会話は消すまで止めない
  ended: sessionId => {
    if (!agentBrowserEndpoints || agentBrowserBusy(sessionId)) return;
    discardBrowserEnvironment({ bridge: agentBrowserEndpoints, dataDir: store.dataDir, sessionId, busy: agentBrowserBusy })
      .catch(error => console.error('  終わった子のブラウザーのデーモンを止められない:', String(error?.message ?? error)));
  },
  rollback: async ({ sessionId, worktree }) => {
    await deleteUnsentConversation(sessionId); await store.removeSession(sessionId); releaseAgentConnection(sessionId);
    if (worktree) await worktreeHost.abandon(worktree.id).catch(() => {});
  },
  // 子の worktree の今の状態（pleiad_task_status・pleiad_task_wait の workspaceSummary）
  workspaceState: task => worktreeHost.taskState(task.worktree),
  // 子の回が終わったときの worktree の片付け。agentTasks が回ごとに 1 回だけ呼ぶ
  settleWorkspace: async (task, options) => {
    const workspace = await worktreeHost.taskDone(task, options).catch(() => null);
    worktreeSweepSoon();
    return workspace;
  },
  prepare: async (owner, args, taskId, signal) => {
    const parent = runtime.turns.get(owner);
    // 端末の AI から任された委譲（remoteAgentInvoke が付ける。docs/specs/remote-relay.md）。依頼元の会話はホストに無く、言語と承認モードは端末が送ってきたもの
    const remoteReq = args.remote ?? null;
    // エラーは pleiad_delegate の結果として依頼元のエージェントが読む。子の会話は依頼元の会話の言語を継ぐ
    const lng = parent?.agentLocale ?? remoteReq?.locale ?? await agentLocaleFor(owner);
    // 人が委譲カードの「別の候補でやり直す」で作るタスク（retryAgentTask）は、依頼元のターンの外で作る。
    // 作業場所は元のタスクの絶対パスを渡すので、依頼元のターンが無くても決まる
    const manual = args.routing?.mode === 'manual';
    if ((!parent && !manual && !remoteReq) || signal?.aborted) throw new Error(agentT(lng, 'delegation.parentEnded'));
    assertBackendAllowed(args.backend);
    let backend = getBackend(args.backend);
    if (!backend) throw new Error(agentT(lng, 'delegation.backendDisabled'));
    // 自動圧縮の線を受け取れないエージェントへ線を決めても効かない。黙って落とさず断る
    if (args.contextLimit !== undefined && !backend.capabilities?.autoCompactWindow) throw new Error(agentT(lng, 'delegation.contextLimitUnsupported', { backend: backend.label }));
    let cwd = path.resolve(parent?.info.cwd ?? (remoteReq ? os.homedir() : (await store.get(owner)).cwd) ?? process.cwd(), args.cwd ?? '.');
    if (!(await fs.stat(cwd)).isDirectory()) throw new Error(agentT(lng, 'delegation.cwdNotDirectory'));
    // 自動の振り分けで選んだ委譲先（agentBridge の call の routeDelegation）と、人が使用量を見て選び直した委譲先。
    // 公式の候補は使用枠で選んでいるので、接続先は継がず公式で走らせ、アカウントも選んだものを使う。
    // 互換の接続先の候補を選んだときは、その接続先で走らせる（docs/specs/host.md）
    const auto = args.routing?.mode === 'auto' || manual;
    // 振り分け・依頼元の名指し（pleiad_delegate の endpoint）で決めた互換の接続先
    const routedEndpoint = endpointCapable(backend) ? String(args.routing?.target?.endpoint ?? args.endpoint ?? '') : '';
    // 依頼元が固定の委譲で選んだアカウント（routeDelegation の requestedAccount が確かめた内部の値）。
    // 互換の接続先はアカウントを使わないので、自動と同じく接続先は継がず公式で走らせる
    const chosen = !auto && !routedEndpoint && Boolean(accountKind(backend)) && typeof args.account === 'string';
    // 接続先（決定 3）: 同じエージェントへの委譲なら親の会話の接続先を継ぐ。違うエージェントへは公式に戻す（形式が合わない）
    const parentEndpoint = (await store.get(owner)).compatEndpoint ?? '';
    const inherited = endpointCapable(backend) && !auto && !chosen && !routedEndpoint ? delegatedEndpoint(parent?.backend?.id, backend.id, parentEndpoint) : '';
    // 継ぐべき接続先・選んだ接続先が消えていたら委譲を断る（黙って公式で走らせない）
    const endpoint = routedEndpoint || inherited;
    if (endpoint && !(await compatEndpoints.has(endpoint, backend.id))) throw new Error(agentT(lng, 'delegation.endpointDeleted'));
    const inheritedAccount = (auto || chosen) && accountKind(backend) ? args.account ?? '' : (await store.get(owner)).claudeAccount ?? '';
    const sourceBackend = parent?.backend?.id ?? (await store.get(owner)).backend;
    const carried = !inheritedAccount ? '' : auto || chosen || sourceBackend === backend.id ? inheritedAccount
      : await accountHas(backend, inheritedAccount) ? inheritedAccount : '';
    // アカウントを書かない固定の委譲は、段ごとの候補に入っているアカウントだけを使う（継ぐアカウントが入っていなければ段の中から選ぶ）。
    // 互換の接続先はアカウントを使わないので見ない
    const tierRule = !auto && !chosen && !endpoint && Boolean(accountKind(backend)) && (await accountRows(backend)).length > 0;
    const account = routedEndpoint ? '' : tierRule ? await tierAccountFor(backend, carried, typeof args.model === 'string' ? args.model : null, lng, cwd) : carried;
    if (!endpoint) backend = await backendForAccount(backend, await accountResolve(backend, account));
    // 明示したモデルは全 backend でその文字列を送る。正式な ID は正確に一致する行だけ読み替え、未掲載による拒否はしない。
    const asked = auto ? args.model : await canonicalModel(backend, args.model, cwd, endpoint);
    const model = auto ? (isModelId(asked) ? asked : '') : typeof asked === 'string' ? asked : await resolveModel(null, undefined, backend, cwd, endpoint);
    // 文字列の形だけを確かめる。使えるかは CLI/API が決める。
    if (!auto && !(model === '' || isModelId(model))) {
      throw new Error(agentT(lng, 'delegation.modelUnknown', { model: args.model, backend: backend.id, models: await knownModelNames(backend, cwd) }));
    }
    const modelWarning = !auto && typeof args.model === 'string' && args.model ? await fixedModelWarning(backend, model, cwd, endpoint, lng) : null;
    // 選んだモデルを使えなくなっていたら、黙って既定に落とさず断る
    if (auto && model !== (args.model ?? '')) throw new Error(agentT(lng, 'routing.modelUnavailable', { model: args.model, backend: backend.id }));
    // 自動の振り分け・人が選び直した委譲の子の強さは、上書き → 段の既定 → そのモデルに合わせる。
    // 振り分けでは断らず、モデルが持たない強さは合わせて記録に残す。固定の委譲は依頼元が書いた値のまま（検証する）
    const routedSettings = auto ? await routingSettingsFor(cwd) : null;
    const routedTier = auto ? (manual ? args.routing.effortTier ?? null : args.routing.tier ?? null) : null;
    const routedCandidate = auto ? candidateId(backend.id, model, accountKind(backend) && !endpoint ? account || null : null, endpoint || null) : null;
    const { effort, decided } = auto ? await routedEffort({ settings: routedSettings, tier: routedTier, candidate: routedCandidate, backend, model, cwd, endpoint })
      : { effort: args.effort !== undefined
      ? await validateEffort(backend, args.effort, model, cwd, await endpointRow(endpoint), { allowUnlistedModel: true })
      : await resolveEffort(null, undefined, backend, model, cwd, await endpointRow(endpoint)) };
    // 承認モードは委譲を受け付けた側（agentBridge の call）が親の強さから決めてある。
    // ここで決め直すと「聞いた内容」と「実際に動く強さ」がずれるので、来た値をそのまま使う。
    const modes = backend.modes();
    const mode = modes[args.mode] ? args.mode : firstMode(modes);
    // 子は親の会話のアカウントで走る（親が別のエージェントでも、その会話で選んであるものを継ぐ）。
    // 自動で Claude を選んだときは使用量で選んだアカウント、依頼元が選んだときはそのアカウント（'' はログイン中のアカウント）

    // 振り分けの記録（タスクと子の会話に残す）。委譲先は実際に使う値で書く（固定のときのモデルの既定への戻り・継いだアカウントも）。
    // アカウントの見出しは、選んだアカウントのまま走るときだけ残す
    const { effortTier: _tier, ...routed } = args.routing ?? {};
    const label = accountKind(backend) && args.routing?.target?.accountLabel && (args.routing.target.account ?? null) === account ? { accountLabel: args.routing.target.accountLabel }
      : tierRule ? { accountLabel: await accountLabelOf(account) } : {};
    // 互換の接続先で走らせるときは、アカウントではなく接続先を書く（見出しは接続先の名前。カード・一覧の「モデル · 接続先」）
    const where = endpoint ? { account: null, endpoint, endpointLabel: (routedEndpoint && args.routing?.target?.endpointLabel) || (await compatEndpoints.get(endpoint))?.name || endpoint }
      : { account: accountKind(backend) ? account : null, ...label };
    const routing = args.routing ? { ...routed, target: { backend: backend.id, model, ...where, effort:(decided?.source === 'model' ? decided.effort : effort) || null },
      ...(decided ? { effortSource: decided.source, ...(decided.tier ? { effortTier: decided.tier } : {}), ...(decided.asked ? { effortAsked: decided.asked } : {}) } : {}) } : null;
    // worktree。子の作業場所をここで作る。作れなければ（git でない・コミットが無い・失敗）今の場所のまま走らせる
    let worktree = null;
    if (args.isolate === true) {
      const made = await worktreeHost.createForTask({ cwd, owner, taskId });
      if (made.ok) { worktree = publicWorktree(made.entry); cwd = made.cwd; }
      else console.error('  worktree を作れなかったので、元の場所で走らせる:', made.reason, made.error ?? '');
    }
    const info = { title: args.title, cwd, createdAt: Date.now(), lastModified: Date.now() };
    let sessionId;
    // 子の会話は依頼元の会話と同じ作業場所に置く（子のターンの料金もそこに付く）。ほかの端末から任された子は、端末が送った
    // 依頼元の会話の作業場所（remoteDelegate が remote.workspaceId に入れる。送らない古い端末・個人の会話は個人）
    const workspaceId = remoteReq ? (typeof remoteReq.workspaceId === 'string' && remoteReq.workspaceId ? remoteReq.workspaceId : null)
      : await conversationWorkspaceId(owner);
    try { sessionId = await createConversation(backend, workspaceId ? { ...info, workspaceId } : info); }
    catch (e) { if (worktree) await worktreeHost.abandon(worktree.id).catch(() => {}); throw e; }
    if (worktree) await worktreeHost.worktrees.update(worktree.id, { sessionId }).catch(() => {});
    try {
      await store.setMeta(sessionId, { ...info, backend: backend.id, unsent: true });
      await chromeProfiles?.inherit(owner, sessionId);
      await store.setMode(sessionId, mode); await store.setModel(sessionId, model);
      await store.setSessionData(sessionId, 'effort', effort);
      // 自動圧縮の線（コンテキスト）。依頼元が pleiad_delegate で決めた線が先で、無ければ候補に選んである線。
      // どちらも無ければ書かない（子の線は今までどおり自動で決める）
      const childLimit = validContextLimit(args.contextLimit) ? args.contextLimit
        : auto ? contextLimitFor({ settings: routedSettings, tier: routedTier ?? effortTierFor({ settings: routedSettings, candidate: routedCandidate }), candidate: routedCandidate }) : null;
      if (childLimit) await store.setSessionData(sessionId, 'contextLimit', childLimit, { durable: true });
      // 端末の AI から任された子は、出どころ（どの端末の・どの会話の AI か。画面の「⇄ <端末> の AI から」）と、依頼元の承認モードを残す
      // 期限（ms）と速さは、子の実行の予算の行（ターンごと）に載せる。渡したときだけ残す
      await store.setSessionData(sessionId, 'delegation', { taskId, parentSessionId: owner, manager: 'pleiad',
        ...(Number.isFinite(args.deadlineAtMs) ? { deadlineAtMs: args.deadlineAtMs } : {}), ...(args.pace ? { pace: args.pace } : {}),
        // 依頼元が決めた線は、候補の既定と区別して持つ（再振り分けで消さない）
        ...(validContextLimit(args.contextLimit) ? { parentContextLimit: args.contextLimit } : {}),
        ...(remoteReq ? { remote: { deviceId: remoteReq.deviceId, deviceName: remoteReq.deviceName, sessionId: remoteReq.sessionId, title: remoteReq.title, mode: remoteReq.mode,
          ...(Array.isArray(remoteReq.childHosts) ? { childHosts: remoteReq.childHosts } : {}) } } : {}) }, { durable: true });
      await store.setSessionData(sessionId, 'agentLocale', lng);
      if (account) await store.setSessionData(sessionId, 'claudeAccount', account);
      if (endpoint) await store.setSessionData(sessionId, 'compatEndpoint', endpoint);
      if (routing) await store.setSessionData(sessionId, 'routing', routing);
      if (signal?.aborted) throw new Error(agentT(lng, 'delegation.aborted'));
    } catch (e) {
      await deleteUnsentConversation(sessionId); await store.removeSession(sessionId); releaseAgentConnection(sessionId);
      if (worktree) await worktreeHost.abandon(worktree.id).catch(() => {});
      throw e;
    }
    return { backend: backend.id, model, effort, cwd, mode, sessionId, ...(modelWarning ? { modelWarning } : {}), ...(worktree ? { worktree } : {}), ...(routing ? { routing } : {}),
      ...(parent?.actor ? { actor: parent.actor } : {}),
      ...(remoteReq ? { requester: { deviceId: remoteReq.deviceId, deviceName: remoteReq.deviceName, sessionId: remoteReq.sessionId, title: remoteReq.title,
        ...(Array.isArray(remoteReq.childHosts) ? { childHosts: remoteReq.childHosts } : {}) } } : {}) };
  },
  // 上限なら同じ子の次のターンを予約し、仕事前のエラーなら新しい子の会話を作る。
  // 候補の選び方・子の会話の作り方は prepare の自動の分と同じ規則（公式の接続先・使用量で選んだアカウント・段の強さ）。
  // worktree は新しく作らずタスクのものを継ぐ（片付け済みなら execute の renewTaskWorktree が作り直す）。
  // 失敗した子の会話は消さず、delegation に superseded を添えて残す。次の候補が無ければ null
  reroute: async (task, failed) => {
    const owner = task.parentSessionId;
    const prev = task.routing ?? {};
    const continuing = Boolean(failed?.triedLimits);
    // タスクの worktree が生きていればその中で、無ければ（先の完了で片付けられた）元の場所で走らせる
    const wt = task.worktree ? await worktreeHost.worktrees.get(task.worktree.id).catch(() => null) : null;
    const cwd = wt?.path ?? task.worktree?.origin ?? task.cwd;
    // 委譲した作業場所のフォルダーの層を重ねた設定で選び直す
    const settings = await routingSettingsFor(cwd);
    if (continuing && !settings.enabled) return null;
    const lng = await agentLocaleFor(owner);
    const oldSessionId = task.sessionId;
    // 失敗した候補を外す。上限で続ける場合は、同じターンで試した枠だけを再試行しない。
    const rejected = {};
    const excluded = continuing ? failed.triedLimits.map(target => ({ target, reason: target?.auth ? 'login_expired' : 'recently_limited' }))
      : [...(prev.attempts ?? []), { target: prev.target, reason: failed?.modelRejected ? 'model_rejected' : null }];
    for (const a of excluded)
      if (a?.target?.backend) rejected[targetCandidate(a.target)] = a.reason ?? 'rejected_before_work';
    // CLI/API がモデルを断った（最初のターン）: その枠をしばらく振り分けから外し、続く委譲も選ばない
    if (failed?.modelRejected && prev.target?.backend && prev.target.model)
      modelRejects.record({ backend: prev.target.backend, model: prev.target.model,
        account: prev.target.endpoint ? endpointSlot(prev.target.endpoint) : limitAccount(prev.target.backend, prev.target.account), message: failed.error });
    const judged = { judge: prev.judge ?? 'none', signals: prev.signals ?? null, probabilities: prev.probabilities ?? null, fallback: prev.fallback ?? null };
    // 選んだ候補を確かめ直す（routeDelegation の preflight と同じ。一覧では裁かず、走らせない版は次の候補へ）
    const child = continuing ? await store.get(oldSessionId) : null;
    const source = continuing ? getBackend(child?.backend ?? task.backend) : null;
    if (continuing && (!source || child.nextSettings)) return null;
    let ok, next, backend = null, account = '', endpoint = '', model = null, switchMode = null;
    // ログインが切れた委譲先（Issue #232）。同じエージェント・アカウントなら、ほかのモデルでも同じログインで断られる
    const loggedOut = continuing ? failed.triedLimits.filter(x => x?.auth && x.backend) : [];
    const loginBlocked = (b, a) => loggedOut.some(x => x.backend === b && (x.account || '') === (a || '')) ? { reason: 'login_expired' } : null;
    // 枠の口（a）は、互換の接続先の候補では endpoint:<id>（endpointSlot）。候補の id へ戻して試した枠を引く
    const slotCandidate = (b, m, a) => String(a ?? '').startsWith('endpoint:') ? candidateId(b, m, null, a.slice('endpoint:'.length)) : candidateId(b, m, a || null);
    const endpoints = await routingEndpoints([], settings);
    for (;;) {
      const blocked = continuing ? (b, m, a) => loginBlocked(b, a) ?? slotBlocked(b, m, a)
        ?? (rejected[slotCandidate(b, m, a)] ? { reason: rejected[slotCandidate(b, m, a)] } : null) : slotBlocked;
      ({ ok, routing: next } = route({ kind: prev.kind, judged, settings, usage: routingUsage.snapshot(), now: Date.now(),
        rejected: continuing ? {} : rejected, blocked, endpoints }));
      if (!ok) {
        // モデルを断られた後に候補が尽きた: 振り分けの失敗と同じ集計の文面で失敗にする（今の routing.exhausted と同じ見せ方）
        if (!failed?.modelRejected) return null;
        const skipped = formatSkippedCandidates(next.skipped);
        return { exhausted: agentT(lng, 'routing.exhausted', { kind: prev.kind, difficulty: next.difficulty, avoidPercent: settings.avoidPercent, skipped }) };
      }
      const confirmed = await confirmRoutingTarget(next.target, cwd).catch(() => null);
      if (confirmed) {
        const scoped = confirmed.backend;
        if (continuing) {
          const decision = source.id === scoped.id ? { mode: child.mode, escalation: false }
            : resolveDelegatedMode({ parentMode: child.mode, parentModes: source.modes(), childModes: scoped.modes() });
          if (!decision.mode || decision.escalation) {
            rejected[targetCandidate(next.target)] = 'unavailable';
            continue;
          }
          switchMode = decision.mode;
        }
        ({ backend, account, endpoint, model } = confirmed);
        break;
      }
      rejected[targetCandidate(next.target)] = getBackend(next.target.backend) ? 'model_unknown' : 'unavailable';
    }
    const nextCandidate = targetCandidate(next.target);
    const { decided, effort } = await routedEffort({ settings, tier: next.tier ?? null,
      candidate: nextCandidate, backend, model, cwd, endpoint });
    // 自動圧縮の線（コンテキスト）。依頼元が決めた線（delegation.parentContextLimit。pleiad_delegate・pleiad_task_send）が先で、無ければ
    // 次の候補に選んである線（選んでいなければ null）。空回りで自動に広げた線は、モデルが変わるので持ち越さない。
    // モデルの長さへの丸めは走らせるときの effectiveContextLimit が受け持つ
    const parentLimit = (child ?? await store.get(oldSessionId).catch(() => null))?.delegation?.parentContextLimit;
    const nextLimit = validContextLimit(parentLimit) ? parentLimit
      : contextLimitFor({ settings, tier: next.tier ?? effortTierFor({ settings, candidate: nextCandidate }), candidate: nextCandidate });
    const modes = backend.modes();
    const mode = continuing ? switchMode : modes[task.mode] ? task.mode : firstMode(modes);
    const label = accountKind(backend) && next.target.accountLabel && (next.target.account ?? null) === account ? { accountLabel: next.target.accountLabel } : {};
    // 失敗した回の記録（error は完了通知に載せるのと同じ、伏せ済みの文言）。新しい子の会話の routing にも同じ attempts を書く
    const where = endpoint ? { account: null, endpoint, endpointLabel: next.target.endpointLabel || (await compatEndpoints.get(endpoint))?.name || endpoint }
      : { account: accountKind(backend) ? account : null, ...label };
    const target = { backend: backend.id, model, ...where, effort: (decided?.source === 'model' ? decided.effort : effort) || null };
    const attempt = { target: { backend: prev.target?.backend ?? null, model: prev.target?.model ?? null, account: prev.target?.account ?? null,
      ...(prev.target?.endpoint ? { endpoint: prev.target.endpoint, ...(prev.target.endpointLabel ? { endpointLabel: prev.target.endpointLabel } : {}) } : {}) },
      sessionId: oldSessionId, outcome: failed?.outcome ?? null, error: continuing ? null : failed?.error ?? null,
      ...(continuing ? { continued: true, continuedTo: target } : {}), ...(failed?.modelRejected ? { reason: 'model_rejected' } : {}),
      ...(failed?.authFailed ? { reason: 'login_expired' } : {}) };
    const routing = { ...next, target,
      ...(decided ? { effortSource: decided.source, ...(decided.tier ? { effortTier: decided.tier } : {}), ...(decided.asked ? { effortAsked: decided.asked } : {}) } : {}),
      attempts: [...(prev.attempts ?? []), attempt] };
    if (continuing) {
      if (failed.signal.aborted || sessionBusy(oldSessionId)) return null;
      // 線（コンテキスト）は候補ごと。次の候補の線（無ければ null = 自動）を、ほかの設定と一緒に渡す（予約を通らず会話に直接書かれる）
      const priorLimit = validContextLimit(child.contextLimit) ? child.contextLimit : null;
      const restoreLimit = () => priorLimit === nextLimit ? null : reserveTurnSettings({ sessionId: oldSessionId, contextLimit: priorLimit }).catch(() => {});
      const reserved = await reserveTurnSettings({ sessionId: oldSessionId, backend: backend.id, model, effort, mode,
        ...(accountKind(backend) ? { account } : {}), endpoint: endpoint || '', contextLimit: nextLimit, keepPrefs: true }, { delegated: true, limitSwitch: true }).catch(async e => { await restoreLimit(); throw e; });
      if (!reserved) { await restoreLimit(); return null; }
      const rollback = async () => {
        const current = await store.get(oldSessionId);
        if (JSON.stringify(current.nextSettings) !== JSON.stringify(reserved)) return;
        await store.setSessionData(oldSessionId, 'nextSettings', null, { durable: true });
        emitGlobal({ type: 'nextSettings', sessionId: oldSessionId, nextSettings: null });
        await restoreLimit();
      };
      return { sessionId: oldSessionId, backend: backend.id, model, effort, cwd, mode, routing, rollback };
    }
    const info = { title: task.title ?? null, cwd, createdAt: Date.now(), lastModified: Date.now() };
    // 新しい子も依頼元の会話の作業場所。ほかの端末から任された子は依頼元の会話がこのホストに無いので、失敗した子の会話の作業場所を継ぐ
    const workspaceId = await conversationWorkspaceId(isRemoteOwner(owner) ? oldSessionId : owner);
    const sessionId = await createConversation(backend, workspaceId ? { ...info, workspaceId } : info);
    try {
      await store.setMeta(sessionId, { ...info, backend: backend.id, unsent: true });
      await chromeProfiles?.inherit(owner, sessionId);
      await store.setMode(sessionId, mode); await store.setModel(sessionId, model);
      await store.setSessionData(sessionId, 'effort', effort);
      // 次の候補の線（無ければ null。失敗した子の線は持ち越さない）
      await store.setSessionData(sessionId, 'contextLimit', nextLimit, { durable: true });
      const previous = await store.get(oldSessionId).catch(() => null);
      await store.setSessionData(sessionId, 'delegation', { taskId: task.taskId, parentSessionId: owner, manager: 'pleiad',
        ...(previous?.delegation?.deadlineAtMs !== undefined ? { deadlineAtMs: previous.delegation.deadlineAtMs } : {}), ...(previous?.delegation?.pace ? { pace: previous.delegation.pace } : {}),
        ...(previous?.delegation?.remote ? { remote: previous.delegation.remote } : {}),
        ...(validContextLimit(previous?.delegation?.parentContextLimit) ? { parentContextLimit: previous.delegation.parentContextLimit } : {}) }, { durable: true });
      await store.setSessionData(sessionId, 'agentLocale', lng);
      if (account) await store.setSessionData(sessionId, 'claudeAccount', account);
      if (endpoint) await store.setSessionData(sessionId, 'compatEndpoint', endpoint);
      await store.setSessionData(sessionId, 'routing', routing);
      // 失敗した子の会話は残す。任せ直しで役目を終えたことが分かるよう、delegation に次の会話の id を添える
      if (previous?.delegation) await store.setSessionData(oldSessionId, 'delegation', { ...previous.delegation, superseded: sessionId }, { durable: true });
      if (wt) await worktreeHost.worktrees.update(wt.id, { sessionId }).catch(() => {});
    } catch (e) {
      await deleteUnsentConversation(sessionId); await store.removeSession(sessionId); releaseAgentConnection(sessionId);
      throw e;
    }
    return { sessionId, backend: backend.id, model, effort, cwd, mode, routing };
  },
  execute: async (task, prompt, signal, meta = {}) => {
    if (signal.aborted) return { outcome: 'aborted' };
    // 外から起きたターン（meta.external）は送信待ちが始めるターンなので、忙しいかは runTurn が見る（requeue で送信待ちへ戻る）
    if (!meta.external && sessionBusy(task.sessionId)) return { requeue: true };
    // 子の会話を人が消した（sessions.delete）。追加の指示・やり直しは、消した会話を作り直さずに失敗で返す
    if (!(await resolveBackendForSession(task.sessionId))) throw new Error(agentT(await agentLocaleFor(task.parentSessionId), 'delegation.childDeleted'));
    const execution = newExecution();
    const release = trackChild(task, signal, execution);
    try {
      // 追加の指示（pleiad_task_send）で再開した子の作業場所が、前の完了で片付いていたら作り直す（元の場所に書かせない）
      const renewal = await renewTaskWorktree(task).catch(e => ({ needed: true, ok: false, worktree: null, reason: 'git', error: String(e?.message ?? e) }));
      if (renewal.needed && !renewal.ok) {
        // 外から起きたターン（人の送信など）は始めずに断る。発言は送信待ちに「送れなかった」で残り、理由を人の言語で出す
        if (meta.external) meta.external.refuse?.(t('queue.worktreeRenewFailed', { reason: renewFailureText(renewal) }));
        return { outcome: 'error', text: '', error: agentT(await agentLocaleFor(task.parentSessionId), 'delegation.worktreeRenewFailed') };
      }
      const renewed = renewal.worktree;
      // 外から起きたターン: 作業場所を作り直した後で、送信待ちのターンを走らせる（人の発言なので onAccepted で指示を配送済みにしない）
      if (meta.external) {
        const outcome = await meta.external.turn({ signal, taskId: task.taskId });
        if (outcome === 'requeue' || !meta.external.started) return { requeue: true };
        return await finishChild(task, signal, execution, outcome, renewed);
      }
      if (meta.continuing) await store.setSessionData(task.sessionId, 'routing', task.routing);
      // ターン開始の入力にした指示は、子がプロンプトを受け取った時点で配送済みにする（onAccepted。ターンの終わりを待たない）
      // i18n-dynamic: agent:delegation.continueAfter
      const input = meta.continuing ? agentT(await agentLocaleFor(task.sessionId), meta.continuing === 'auth' ? 'delegation.continueAfterAuth' : meta.backgroundStopped ? 'delegation.continueAfterLimitBackground' : 'delegation.continueAfterLimit', { task: task.task, prompt }) : prompt;
      // 圧縮の線を替えるために止めてよいターン（setChildLine）。付け直したターン・外から起きたターンは止めない
      execution.restartable = true;
      let outcome = await runTurn({ sessionId: task.sessionId, prompt: input, ...actorArgs(task.actor), ...(meta?.messageId ? { messageId: meta.messageId } : {}) }, () => {}, { signal, taskId: task.taskId,
        onAccepted: nativeId => agentTasks.promptAccepted(task.taskId, nativeId).then(async ids => {
          if (ids?.length) await recordDelivery(task.sessionId, { id: `task-send-${ids[0]}`, by: 'ai', text: input, nativeId });
          for (const id of ids ?? []) emitGlobal({ type: 'userMessage.delivered', sessionId: task.sessionId, messageId: `task-send-${id}`, ...(nativeId ? { nativeId } : {}) });
        }) });
      // 線を替えるために止めたターン（setChildLine）は、同じ会話で続ける。完了として依頼元へ返さず、続きのターンの終わりを結果にする。
      // 続きの文は設定を変えて止めたときと同じ（人にも画面にも出さない）。止まったターンの片付けを待ってから始める
      while (outcome === 'ok' && execution.lineRestart && !signal.aborted) {
        while (sessionBusy(task.sessionId) && !signal.aborted) await waitFree(task.sessionId, 250);
        if (signal.aborted) break;
        execution.lineRestart = false;
        Object.assign(execution, { outcome: null, error: null, limit: null });
        outcome = await runTurn({ sessionId: task.sessionId, prompt: settingsResumePrompt(await agentLocaleFor(task.sessionId)), ...actorArgs(task.actor) }, () => {},
          { signal, taskId: task.taskId, internal: true, quiet: true });
        // 始められなかった（待つ間に別のターンが入った）。元の指示を送り直さず、空くのを待ってもう一度
        if (outcome === 'requeue') { execution.lineRestart = true; outcome = 'ok'; await waitFree(task.sessionId, 250); }
      }
      if (outcome === 'requeue') return { requeue: true };
      return await finishChild(task, signal, execution, outcome, renewed);
    } finally { release(); }
  },
  // 依頼元の会話を人が止めたままか（直前のターンが人の中断で終わり、その後ターンが始まっていない）。
  // その間は、終了通知でその会話のターンを始めない（次のターンの始めに beginTurn が takeHeld で渡す）。
  // 上限・ログイン切れ・再起動など人の中断でない止まり方は数えない（子が終われば起こす。・0161）
  ownerStopped: owner => !isRemoteOwner(owner) && !runtime.turns.has(owner) && interruptedOf(store.peek(owner)?.interrupted)?.reason === 'user',
  // 依頼元が完了通知を受け取れるか。受け取れない間、委譲の管理は通知の状態を書き換えない（保存を減らす）
  ready: async task => isRemoteOwner(task.parentSessionId) ? remoteAgentPort.online(parseRemoteOwner(task.parentSessionId)?.deviceId) : !(await noticeBlocked(task.parentSessionId)),
  // 走っている依頼元のターンへ、今すぐ途中送信で渡せるか（無音・コマンドの通知は使わない）
  steerable: async task => !isRemoteOwner(task.parentSessionId) && Boolean(await noticeTarget(task.parentSessionId, task.actor ?? null)),
  // 追加指示を受け付けた直後（agentTasks が保存した時点）。会話への位置はこの出来事の位置（streamSeq）で確定する。
  // 画面の行の向こう側は instructions の記録（state）で描くので、渡るまでの表示も位置もこれだけで済む
  accepted: (r, instruction) => {
    if (!r.sessionId || r.host) return;
    // messageId は配送に使う id の素（steer の item.id・ターン開始の発言の messageId の先頭）と揃えてあり、
    // pending の行は userMessage.delivered/dropped（messageId 照合）で解決する
    emitGlobal({ type: 'taskInstruction', sessionId: r.sessionId, taskId: r.taskId, instructionId: instruction.id,
      messageId: `task-send-${instruction.id}`, text: instruction.text, at: instruction.at, pending: true });
  },
  // 受け付けた時点で直前に見えていたもの（発言の uuid・ツール呼び出し・人の発言・直前の指示）を錨として取る。
  // 出来事（marker）が無くなる読み直し後も、同じ位置へ戻せる手がかり（永続は instruction.anchor）
  anchorProbe: async sessionId => {
    const turn = runtime.turns.get(sessionId);
    if (turn) {
      for (let i = turn.stream.events.length - 1; i >= 0; i--) {
        const ev = turn.stream.events[i];
        if (ev.type === 'taskInstruction' && ev.instructionId) return { kind: 'instruction', v: ev.instructionId };
        if ((ev.type === 'tool.start' || ev.type === 'tool.result') && ev.id) return { kind: 'tool', v: ev.id };
        if (ev.type === 'text.end' && ev.uuid) return { kind: 'uuid', v: ev.uuid };
        if (ev.type === 'userMessage' && ev.messageId) return { kind: 'msg', v: ev.messageId };
      }
      for (let i = turn.stream.messages.length - 1; i >= 0; i--) {
        const m = turn.stream.messages[i];
        if (m?.uuid) return { kind: 'uuid', v: m.uuid };
        const tc = (m?.toolCalls ?? []).at(-1);
        if (tc?.id) return { kind: 'tool', v: tc.id };
      }
      return null;
    }
    // ターンが走っていない（子が返答を終えて待っている）ときは、会話の記録の末尾の行を錨にする。
    // 記録の行の uuid は画面の行と同じ形（conversations.mjs の mergeMessages・hostEvent が backend:nativeId:liveUuid に揃える）
    const record = await conversation(sessionId).catch(() => null);
    for (let i = (record?.messages ?? []).length - 1; i >= 0; i--) {
      const m = record.messages[i];
      if (m?.uuid) return { kind: 'uuid', v: m.uuid };
      const tc = (m?.toolCalls ?? []).at(-1);
      if (tc?.id) return { kind: 'tool', v: tc.id };
    }
    return null;
  },
  // 走っている子のターンへ、追加指示を今すぐ途中送信で渡せるか。instruction は先頭の指示（{ nextTurn }）
  childSteerable: async (task, instruction) => Boolean((await childTarget(task.sessionId, instruction)).turn),
  steer: steerInstruction,
  // 同じ依頼元への完了通知をまとめて 1 つ届ける。走っているターンへ渡せれば途中送信で（noticeTarget）、
  // 渡せなければ（requeue）空いてから新しいターンで
  // accepted は、依頼元の新しいターンにプロンプトが受け取られた（引き継げる状態になった）ときに呼ぶ口。受け取られた後は、ターンの終わりまで引き継ぎを待たせない
  deliver: async (tasks, { accepted, claimFailureNotice } = {}) => {
    const owner = tasks[0].parentSessionId;
    // 端末の AI に任された作業の完了は、依頼元（端末）へ便りで届ける。ホストの会話に新しいターンは始めない
    if (isRemoteOwner(owner)) return remoteDeliver(tasks);
    // 取り消し・すべて止めるで止めた子の会話へは、孫の完了通知も新しいターンを始めずに捨てる（止めた依頼の続きをホストで動かさない）
    if ((await delegationRoot(owner)).remote?.stoppedAt) return 'ok';
    const wakeActor = sharedWakeActor(tasks);
    const live = await noticeTarget(owner, wakeActor);
    if (!live && await noticeBlocked(owner)) return 'requeue';
    // 完了通知は依頼元の会話の言語で。人間の発言と見分ける印は文言ではなく、送った本文のハッシュ（taskNotices。recordTaskNotice）
    const prompt = completionNotice(await ensureAgentLocale(owner), tasks);
    const beforeDelivery = () => store.recordTaskNoticeReceipt(owner, tasks, 'attempting');
    let receipt, dropped = false;
    const accept = () => receipt ??= store.recordTaskNoticeReceipt(owner, tasks, 'received').then(accepted);
    const redeliver = () => {
      if (!receipt) { dropped = true; return; }
      void receipt.then(() => agentTasks.renotify(tasks)).catch(() => {});
    };
    const delivered = () => { void accept().catch(() => {}); };
    const outcome = live
      ? await steerNotice(live, owner, prompt, tasks, null, { beforeDelivery, delivered, redeliver })
      : await runTurn({ sessionId: owner, prompt, ...actorArgs(wakeActor) }, () => {}, {
        internal: true, beforeDelivery, onAccepted: accept, retryUndelivered: true, claimFailureNotice,
      });
    if (outcome === 'ok') {
      await accept();
      if (dropped) await agentTasks.renotify(tasks);
    } else if (receipt) await receipt;
    else if (outcome === 'requeue' || outcome === 'undelivered') await store.recordTaskNoticeReceipt(owner, tasks, 'undelivered');
    return ['ok', 'requeue', 'undelivered'].includes(outcome) ? outcome : 'error';
  },
  // 止まった子に残った裏のコマンドが、まだ生きているか。OS のプロセス ID はどのバックエンドも渡さないので、
  // バックエンドが裏の作業として挙げているか（Codex の端末・Claude のターンが抱える裏の作業・pleiad_shell の裏のジョブ）で答える
  commandAlive: (sessionId, command) => Boolean(findBackgroundTask(sessionId, command.nativeTaskId ?? command.toolCallId)),
  cancelBackground: async task => {
    for (const command of task.activeCommands) {
      const found = findBackgroundTask(task.sessionId, command.nativeTaskId ?? command.toolCallId);
      if (found) await found.backend.stopBackground(task.sessionId, found.task.id);
    }
  },
  deliverCommand: async (task, command, { accepted } = {}) => {
    const owner = task.parentSessionId;
    if (isRemoteOwner(owner)) return 'ok';   // 初版は、ホストの子の長いコマンド・無音を端末へ知らせない（docs/specs/remote-relay.md）
    if (await noticeBlocked(owner)) return 'requeue';
    const lng = await ensureAgentLocale(owner);
    const prompt = agentT(lng, 'delegation.commandNotice', { taskId: task.taskId, noticeId: command.noticeId,
      title: delegatedNoticeTitle(task), command: redactForPeer(command.command, 200), minutes: command.elapsedMinutes });
    return runTurn({ sessionId: owner, prompt, ...actorArgs(task.actor) }, () => {}, { internal: true, onAccepted: accepted });
  },
  // 子が上限・一時的な失敗のあと再試行を待っている（OpenCode の session.status の retry）。makeEmit が turn.retry に置く
  retrying: sessionId => runtime.turns.get(sessionId)?.retry ?? null,
  deliverLimitSwitch: async (task, target, { redeliver }) => {
    const owner = task.parentSessionId;
    if (isRemoteOwner(owner)) return 'ok';
    const lng = await ensureAgentLocale(owner);
    const name = [getBackend(target.backend)?.label ?? target.backend, target.model, target.endpointLabel ?? target.accountLabel].filter(Boolean).join(' · ');
    // i18n-dynamic: agent:delegation.notice
    const prompt = target.reason === 'idle'
      // モデルの長さまで線を広げても圧縮が空回りする。切り替えではなく、依頼元が決めるべきこと（線の決め直し・やり方の見直し）を知らせる
      ? agentT(lng, 'delegation.noticeLineStuck', { taskId: task.taskId, title: delegatedNoticeTitle(task), line: target.line, minutes: target.intervalMinutes })
      : agentT(lng, target.reason === 'auth' ? 'delegation.noticeAuthSwitched' : 'delegation.noticeLimitSwitched', { target: name, taskId: task.taskId, title: delegatedNoticeTitle(task) });
    const live = await noticeTarget(owner, task.actor ?? null);
    if (live) return steerNotice(live, owner, prompt, [], null, { redeliver });
    if (await noticeBlocked(owner)) return 'requeue';
    await recordTaskNotice(owner, prompt);
    return runTurn({ sessionId: owner, prompt, ...actorArgs(task.actor) }, () => {}, { internal: true });
  },
  // 再試行の待ちを依頼元へ知らせる（待ちの回ごとに 1 回）。走っている依頼元のターンへは途中送信で、空いていれば新しいターンで
  deliverRetry: async (task, retry, { accepted } = {}) => {
    const owner = task.parentSessionId;
    if (isRemoteOwner(owner)) return 'ok';
    const lng = await ensureAgentLocale(owner);
    const when = Number.isFinite(retry.next)
      ? agentT(lng, 'delegation.retryWhen', { time: clockText(retry.next), attempt: retry.attempt ?? 1 })
      : agentT(lng, 'delegation.retryWhenUnknown', { attempt: retry.attempt ?? 1 });
    const vars = { taskId: task.taskId, title: delegatedNoticeTitle(task), when, message: redactForPeer(String(retry.message ?? ''), 300) };
    const prompt = retry.limit ? agentT(lng, 'delegation.retryNoticeLimit', vars) : agentT(lng, 'delegation.retryNoticeError', vars);
    const live = await noticeTarget(owner, task.actor ?? null);
    if (live) { const r = await steerNotice(live, owner, prompt, []); if (r === 'ok') accepted?.(); return r; }
    if (await noticeBlocked(owner)) return 'requeue';
    return runTurn({ sessionId: owner, prompt, ...actorArgs(task.actor) }, () => {}, { internal: true, onAccepted: accepted });
  },
  deliverSilence: async (task, minutes, { accepted } = {}) => {
    const owner = task.parentSessionId;
    if (isRemoteOwner(owner)) return 'ok';
    const lng = await ensureAgentLocale(owner);
    const prompt = agentT(lng, 'delegation.silenceNotice', { taskId: task.taskId, title: delegatedNoticeTitle(task), minutes });
    const live = await noticeTarget(owner, task.actor ?? null);
    if (live) { const r = await steerNotice(live, owner, prompt, []); if (r === 'ok') accepted?.(); return r; }
    if (await noticeBlocked(owner)) return 'requeue';
    return runTurn({ sessionId: owner, prompt, ...actorArgs(task.actor) }, () => {}, { internal: true, onAccepted: accepted });
  },
  // 子の main が返答を終えて裏の作業だけを待っている。止めずに、待っているものを依頼元へ見せる
  backgroundWaiting: sessionId => {
    const execution = taskExecutions.get(sessionId);
    const turn = runtime.turns.get(sessionId);
    if (!execution || (turn && turn.info.phase !== 'waiting')) return null;
    const native = turn?.info.phase === 'waiting' ? (turn.info.background ?? []).map(waitingBackground) : [];
    // pleiad_shell のジョブはターンが終わった後も残る。finishChild が結果を確定せずに待っている間だけ、ネイティブの裏の作業と同じ形で親へ見せる
    const shell = shellBackground(sessionId).map(waitingBackground);
    if (!turn && shell.length) execution.shellWaitingSince ??= Date.now();
    else if (!shell.length) execution.shellWaitingSince = null;
    const since = turn?.info.phase === 'waiting' ? execution.waitingSince : execution.shellWaitingSince;
    const tasks = [...native, ...shell];
    return since && tasks.length ? { since, tasks } : null;
  },
  deliverBackground: async (task, notice, { accepted } = {}) => {
    const owner = task.parentSessionId;
    if (isRemoteOwner(owner)) return 'ok';
    if (await noticeBlocked(owner)) return 'requeue';
    const lng = await ensureAgentLocale(owner);
    const reply = notice.count > 1 ? null : task.host ? task.hostBackground?.reply ?? null : await lastReply(task.sessionId).catch(() => null);
    return runTurn({ sessionId: owner, prompt: backgroundNotice(lng, task.host ? { ...task, title: delegatedNoticeTitle(task) } : task, notice, reply), ...actorArgs(task.actor) }, () => {}, { internal: true, onAccepted: accepted });
  },
});
// 普通の会話の長いコマンドを、その会話自身へ知らせる。委譲の子は上の台帳が親へ知らせる。止めない。
// 走っているターンへは途中送信で渡し（渡った合図で受け取り）、渡せなければ空いてから新しいターンで渡す。
// 受け取られないまま（エージェントが自分のシェルのツールの中で固まっている）なら、通知の一覧のあなた待ちに載せる
sessionCommands = createSessionCommands({
  delegated: sessionId => taskExecutions.has(sessionId),
  waiting: sessionId => [...runtime.waiting.values()].some(w => w.payload.sessionId === sessionId && blocksTurn(w)),
  shellProcess: async sessionId => {
    const pid = runtime.turns.get(sessionId)?.control?.processRootPid?.();
    return Number.isInteger(pid) ? processTreeHasShell(pid) : null;
  },
  deliver: async (sessionId, command, { accept, requeue }) => {
    if (isRemoteOwner(sessionId)) return 'ok';
    const lng = await ensureAgentLocale(sessionId);
    // i18n-dynamic: agent:shell.command
    const prompt = agentT(lng, command.startUnconfirmed ? 'shell.commandStartNotice' : 'shell.commandNotice', { noticeId: `${command.source}:${command.id}`, command: redactForPeer(command.command, 200),
      minutes: command.elapsedMinutes, hint: pleiadShellOffered(sessionId) ? agentT(lng, 'shell.commandHint') : '' });
    const actor = await sessionLastActor(sessionId);
    const live = await noticeTarget(sessionId, actor);
    if (live) return steerNotice(live, sessionId, prompt, [], null, { delivered: accept, redeliver: requeue });
    if (await noticeBlocked(sessionId)) return 'requeue';
    await recordTaskNotice(sessionId, prompt);
    return runTurn({ sessionId, prompt, ...actorArgs(actor) }, () => {}, { internal: true, onAccepted: accept });
  },
  raise: (sessionId, command) => { void inboxSources.commandStuck({ sessionId, id: `${command.source}:${command.id}` }); },
  settle: (sessionId, command) => { void inboxSources.commandSettled({ sessionId, id: `${command.source}:${command.id}` }); },
});
// 前の起動で走っていて、再起動で止まった委譲タスクを、依頼元の会話の「止めたもの」に残す（次のターンで伝える）。
// 裏の作業と承認待ちは保存していないので分からない
syncTodoTasks();
await recordTaskStops(agentTasks.restored, 'restart', { restart: true });
bootStage('tasks');
// ホストに任せたタスクの写し: 動いていたものはホストで続いている。ホストの便りを聞き、つながり次第追いつく（remote-delegation.mjs）
remoteDelegation.start();
// 持ち主の居ないエージェントのブラウザーのデーモンと置き場の掃除（起動の 1 分後と 1 時間ごと）。
// 持ち主は記録にある会話と走っているターン。終わった委譲の子のものも止める
if (agentBrowserEndpoints) {
  const sweep = async () => {
    const sessions = new Set(Object.keys(await store.getAll()));
    for (const turn of runtime.turns.values()) for (const id of [turn.key, turn.browserRelayId, turn.info?.sessionId]) if (id) sessions.add(id);
    const finished = agentTasks.finishedSessions();
    const result = await sweepBrowserEnvironments({ bridge: agentBrowserEndpoints, dataDir: store.dataDir, sessions, finished: id => finished.has(id), busy: agentBrowserBusy });
    if (result.removed || result.unused || result.empty) console.log(`  agent-browser: 掃除 デーモン ${result.stopped} を止め、置き場 ${result.removed + result.unused} と空のソケットの置き場 ${result.empty} を消した`);
  };
  const run = () => { sweep().catch(error => console.error('  agent-browser の掃除に失敗:', String(error?.message ?? error))); };
  setTimeout(run, 60_000).unref();
  setInterval(run, 60 * 60_000).unref();
}
// 活動はメモリだけで更新される。変化をまとめ、最大 30 秒に 1 通だけ状態の便りへ載せる。
const remoteTelemetryTimer = setInterval(() => remoteTasksChanged(true), 30_000);
remoteTelemetryTimer.unref();
// 設定の変更の承認の結果を会話へ届ける。届け方は委譲の完了通知と同じ: 走っているターンへ途中送信で渡せればそこへ、
// 渡せなければ会話が空いてから新しいターンで。前の起動で待っていた要求は、再起動で取り下げた結果として届ける
secretsTurnsReady = true;
settingApprovals = await createSettingApprovals({
  dataDir: store.dataDir,
  route: routeSettingNotice,
  onError: e => console.error('  設定の変更の承認の台帳:', String(e?.message ?? e)),
  deliver: async (sessionId, notices, { accepted } = {}) => {
    const actor = await sessionLastActor(sessionId);
    const live = await noticeTarget(sessionId, actor);
    // 途中で入れられなかった分の続きは、走っているターンへ繰り返し送らない。
    if (notices.some(n => n.nextTurn) && (live || await noticeBlocked(sessionId))) return 'requeue';
    if (!live && await noticeBlocked(sessionId)) return 'requeue';
    if (live && notices.some(n => n.op === 'secrets.request' && n.outcome === 'allowed')) await refreshRunningSecrets();
    const prompt = settingNotice(await ensureAgentLocale(sessionId), notices, { live, sessionId });
    if (live) {
      const r = await steerNotice(live, sessionId, prompt, [], notices.map(({ requestId, sessionId, key, op, outcome, error, at, envRequested }) => ({ requestId, sessionId, key, op, outcome, error, at, envRequested })));
      if (r === 'ok' && !live.secretsLive) {
        const nextTurn = notices.filter(n => n.op === 'secrets.request' && n.outcome === 'allowed' && n.envRequested !== false).map(n => n.requestId);
        if (nextTurn.length) return { nextTurn };
      }
      return r === 'requeue' ? 'requeue' : r === 'ok' ? 'ok' : 'error';
    }
    return (await runTurn({ sessionId, prompt, ...actorArgs(actor) }, () => {}, { internal: true, onAccepted: accepted })) === 'requeue' ? 'requeue' : 'ok';
  },
});
if (settingApprovals.restored) console.log(`  前の起動で承認を待っていた設定の変更 ${settingApprovals.restored} 件を取り下げた（結果を会話へ届ける）`);
// worktree: 台帳と git worktree list を突き合わせ（作成の途中で落ちたものは巻き戻す）、使っていない片付けられるものを消す
await worktreeHost.worktrees.reconcile()
  .then(r => { const n = Object.values(r).reduce((a, l) => a + l.length, 0); if (n) console.log(`  worktree を ${n} 件整理した`); })
  .catch(e => console.error('  worktree の整理に失敗:', String(e?.message ?? e)));
bootStage('worktrees');
worktreeSweepSoon();

// bot・Channels・ルーティン。保持役からターンを付け直す前に組み立てる
function makeBotHost() {
  return createBotHost({
    store, dataDir: store.dataDir, usageStore, sessionSearch, runtime, outbox, todos: sessionTodos, ownerUid: hostOwnerUid,
    threadTasks: (botId, threads) => {
      const parent = id => store.peek(id)?.bot;
      return agentTasks.rowsWhere(row => {
        const bot = parent(row.parentSessionId);
        return isChannelThreadConversation(bot) && bot.botId === botId && threads.has(bot.threadId);
      }).map(({ taskId, status, title, updatedAt, parentSessionId }) => ({
        taskId, status, title, updatedAt, threadId: parent(parentSessionId).threadId,
      }));
    },
    // オーナー以外の人の既読（第 2 段 A4）。その人宛ての通知の行だけ既読にする（channelRead はオーナーの既読なので出さない）
    personRead: read => void inboxSources.personRead(read),
    // 組織のチャンネルの人の表示名（第 2 段 A5。Plus の名簿から。メールは使わない）。同意の無い PC では空を返す（人の @ は解かない）。
    // 同意は動いている間に変わるので、呼ぶたびに見る
    listPeople: async channel => (sharedHostOn() ? channelDirectoryNames(channel?.workspaceId) : []),
    createConversation, runTurn, noticeTarget, noticeBlocked: id => noticeOccupied(id), abortSessions, emitGlobal, presentSteeredAttachments,
    // その会話を止めると取り消しで止まる、終わっていない委譲の子がいるか（スレッドの [止める] を確かめている間に、止めるものが残っているかの確認）。
    // ほかのホストに任せた子（会話の id の無い行）も、取り消し（agentTasks.cancelOwner）が止めるので数える
    hasLiveChildren: (sessionId) => hasLiveChildrenOf(owner => agentTasks.list(owner), sessionId),
    // 使用量の上限の休みが始まった・明けた。明けたら、休みで待たせていた完了通知・sessions.send を配り直す
    restingChanged: () => {
      // 休みの始まり・明けは、会話の「空いた」出来事ではないので、待っている知らせ（ジョブの終わり・完了通知・設定の承認の結果）を個別に起こす（Issue #329）
      wakeFreeWaiters(); completionNotices.changed(); agentTasks?.wake();
      const ids = [...restingOutbox]; restingOutbox.clear();
      for (const id of ids) outbox.kick(id).catch(() => {});
    },
    updating: () => updateGate.locked,
    reserveBotStart: () => updateGate.locked ? null : updateGate.enter({ label: 'botStart' }),
    // 内部 AI 呼出し（Issue #180。learn・pulse の安いモデルは、会話を作らずここを通る。分離できない印の backend は投げる）
    internalCall: internalCalls.call,
    // スレッドの最初の返事の後に付ける AI の題（✦ ボタンと同じ処理。会話の id から { title } を返す）
    suggestTitle: (sessionId) => suggestTitleOf({ sessionId }),
    approveThreadCwd: async ({ channelId, threadId, bot, cwd, signal, onOpen }) => {
      const answer = await askPermission({
        toolName: 'channels.wake', title: agentT(currentLocale(), 'channel.initialCwd.approval', { bot: bot.name, cwd }),
        input: {}, thread: { channelId, threadId }, detached: true, signal, onOpen,
      });
      return answer?.allow === true;
    },
    generateBotSuggestion: ({ request, reply, turn, signal }) => {
      const gist = suggestionGist([{ role: 'user', text: request.text }, { role: 'assistant', text: reply.text }]);
      return gist ? runPromptSuggestion(turn, gist, signal, { action: true }) : null;
    },
    getBackend, assertBackendAllowed: managedBackendIds ? assertBackendAllowed : undefined, listBackends, resolveModel, resolveEffort, agentLocaleFor, agentT, currentLocale, lastReply,
    routeBotSession, botSlots, routingHistory, accountRows,
    // bot の指示の、投稿へのリンクの案内に埋める今のサーバーの住所（待ち受ける前など、取れないときは null で、その案内を出さない）
    origin: () => { try { return localOrigin(); } catch { return null; } },
    // 夜の整理が止まった（halted）知らせ。続いている状態のあなた待ち（名前 memoryLearn）に 1 行だけ。null で消す
    memoryHaltNotice: row => inbox.standing('memoryLearn', row),
    botRoutingView: bot => delegationRoutingState(bot),
    refreshBotRouting: () => (ROUTING_USAGE_AUTO ? routingUsage.refresh() : Promise.resolve()),
    // bot のアカウントを検査する側（checkModelEffort）は、引けないアカウントを投げて断る。会話・心拍の側は、投げずに使えないバックエンドを受ける
    // （ログイン中の一覧へ黙って落とさない。保存済みの会話は読める）
    backendForAccount: async (backend, accountId) => !backend || !accountId || !accountKind(backend)
      ? backend
      : backendForAccount(backend, await accountResolve(backend, accountId)),
    accountBackend: (backend, accountId) => scopedOrUnavailable(backend, accountId),
    sessionBusy: id => sessionBusy(id),
    // イベントのトリガ（scope: 'all'）が、終わった会話と同じワークスペースのルーティンだけを動かすために使う（個人は null）
    sessionWorkspaceId: id => conversationWorkspaceId(id),
    refuseBotDelete: id => refuseDelete(id, { bot: true }),
    async deleteChannelSessions(channelId) {
      const entries = Object.entries(await store.getAll());
      const ids = new Set(entries.filter(([, meta]) => meta.bot?.channelId === channelId).map(([id]) => id));
      // スレッドの ToDo は「bot とスレッド」の持ち物で、会話を消しても残る。会話を消す前に持ち主を集めて、後で持ち主ごと消す
      const threadScopes = channelThreadScopes(entries.map(([, meta]) => meta), channelId);
      const options = { bot: true, discardQueued: true };
      for (const id of ids) await refuseDelete(id, options);
      for (const row of schedule.list()) {
        if (row.channelId === channelId || ids.has(row.sessionId)) await schedule.cancel(row.id);
      }
      for (const id of ids) await deleteSessionOf(id, options);
      for (const id of threadScopes) sessionTodos.removeScope({ kind: 'thread', id });
      threadDrafts.removeChannel(channelId);
    },
    // スレッドを分ける（channels.branchThread）: bot の会話の発言（分けた行）を読み、切り口で会話を分ける
    readMessages: async (id) => { const backend = await resolveBackendForSession(id); return backend?.getMessages ? backend.getMessages(id) : []; },
    forkSession: ({ sessionId, beforeMessageId }) => forkConversation({ sessionId, ...(beforeMessageId ? { beforeMessageId } : {}), reason: 'branch' }, { by: 'human' }),
    // スレッドの送り直し（channels.resend）: 巻き戻せるかを先に全部確かめ、確かめた後で巻き戻す
    rewindPlan: async ({ sessionId, beforeMessageId }) => (await pickBackend(sessionId)).rewindPlan(sessionId, { beforeMessageId }),
    rewindSession: (args) => rewindConversation(args),
    // 隠れた会話（夜の整理・心拍）をネイティブの会話ごと消す。消せないバックエンド・走っている会話は残して false
    deleteHidden: async id => {
      if (sessionBusy(id) || !HIDDEN_BOT_KINDS.has((await store.get(id)).bot?.kind)) return false;
      if (!await conversation(id)) { await store.removeSession(id); return true; }
      if (!await deleteHiddenConversation(id, getBackend)) {
        // ネイティブ削除に対応しないエージェントでは、非表示の印を保持する。続行は永続の閲覧用状態で拒否する。
        return Boolean((await store.get(id)).deletedBot);
      }
      await store.removeSession(id);
      return true;
    },
    // bot のアカウント（bots.setAccount）の検査: そのエージェントに登録があり、使えるものだけ選ばせる（入力欄と同じ一覧）
    accountList: async (backendId) => { const b = getBackend(backendId); return b ? accountRows(b) : []; },
    // bot の互換の接続先（bots.setAccount）: そのエージェントに登録のある接続先だけ選ばせる。心拍の内部呼出しは resolve（引けなければ投げる）
    endpointHas: (backendId, id) => compatEndpoints.has(id, backendId),
    endpointRow: (id) => endpointRow(id),
    endpointResolve: (id, backendId) => compatEndpoints.resolve(id, backendId),
    // bot のアカウントを、送った会話（Codex・OpenCode）では次のターンの予約にする。人の既定には覚えない
    reserveAccount: (sessionId, account) => reserveTurnSettings({ sessionId, account, keepPrefs: true }),
    // 入力欄で選んだ作業場所を、いる会話へ効かせる（次のターンの予約と「子にも許可」。channels.setThreadPlace。フォルダーは dispatch が先に通している）
    reserveCwd: (sessionId, cwd) => reserveTurnSettings({ sessionId, cwd, keepPrefs: true }),
    setChildHosts: (sessionId, hosts) => changeChildHosts(sessionId, hosts, { via: 'ui' }),
    hostNameOf: (id) => (remoteAgentBridge?.hosts ?? []).find((h) => h.hostId === id)?.name || id,
  });
}
// ターンの外で起きたことをバックエンドから受け取る口（docs/specs/host.md）。
// codex（バックグラウンド端末）が使う
pleiadAgentPlus = createPlusModelConnection({
  apiBase: plusConfig.apiBase, client: plusSession.client, cloud: Boolean(managedBackendIds),
  runtime: cloudRuntime, identity: () => remote.store.peekIdentity(), actorProof: actorProofs.resolve,
});
// 別のアカウントの券・ワークスペースの一覧・PC の証明を持ち越さない
plusSession.onChange(({ type }) => { if (type === 'signedIn' || type === 'signedOut') pleiadAgentPlus.forget(); });
for (const b of listBackends()) {
  b.attachHost?.({
    pleiadAgentPlus,
    async pleiadAgentModelKey({ protocol, url, official, keyId }) {
      const { keys } = await apiKeys.list();
      const key = keys.find(entry => entry.id === keyId);
      if (!key) return null;
      const valid = key.host ? key.host === url.host : url.origin === official && key.provider === protocol;
      return valid ? apiKeys.keyValue(key.id) : null;
    },
    background: (sessionId, tasks, options) => setBackground(b, sessionId, tasks, options),
    event: (emit => (sessionId, event) => emit(event, sessionId))(contractEmit((event, sessionId) => emitOutsideTurn(sessionId, event), b.id, { outsideTurn: true })),
  });
}

async function runTurn(args, onStarted = () => {}, hooks = {}) {
  if (hooks.internal && updateGate.locked) return 'requeue';
  const releaseUpdateGate = updateGate.enter({ turn: true, label: 'runTurn', sessionId: args?.sessionId ?? null });
  try {
    return await withWritableSession(args.sessionId, async () => {
      const gate = botHost?.enablement;
      if (!gate || !(hooks.botWork || await botSession(args.sessionId))) return runTurnInternal(args, onStarted, hooks);
      if (hooks.queued && await discardQueuedBotMessage(args.sessionId, args, true)) return 'discarded';
      if (!await gate.allowed()) return hooks.queued ? 'discarded' : 'cancelled';
      const generation = gate.generation();
      const allowed = () => gate.enabled() && gate.generation() === generation;
      const manual = hooks.manualBot ?? (!hooks.internal && !hooks.compact && !args.sentBy && !args.scheduledFor);
      const outcome = await gate.run(args.sessionId, manual, (background) =>
        runTurnInternal(args, onStarted, { ...hooks,
          signal: manual ? hooks.signal : hooks.signal ? AbortSignal.any([hooks.signal, background]) : background,
          canStart: () => allowed() && (hooks.canStart?.() ?? true),
          canInvoke: () => allowed() && (hooks.canInvoke?.() ?? true),
        }));
      return hooks.queued && !allowed() && (outcome === 'cancelled' || outcome === 'requeue') ? 'discarded' : outcome;
    });
  } finally { releaseUpdateGate(); }
}

// バックエンドがプロンプトを受け取った後にしか出せないイベント。初回の発言の「渡った」合図の代わりに使う
const ANSWER_EVENTS = new Set(['text.delta', 'text.end', 'thinking.delta', 'tool.start']);

async function runTurnInternal(args, onStarted, hooks) {
  const { sessionId = null } = args ?? {};
  // 外された・共有中と確かめられないワークスペースのメンバーのターンは始めない（G1/G7。送信待ちからは「外された」印を付けた保留に戻し、
  // actorUid は外さない。印が有る項目は、始めた人以外の再開では持ち主の項目にならない）
  const starter = actorFromArgs(args);
  if (starter && !(await memberWorkspaceShared(starter.workspace))) return hooks.queued ? 'hostRemoved' : 'cancelled';
  if (hooks.canStart && !hooks.canStart()) return 'cancelled';
  if ((hooks.internal || hooks.signal) && (sessionBusy(sessionId))) return 'requeue';
  if (switching.has(sessionId) || forking.has(sessionId)) throw new Error(t('agents.switching'));
  // 同じセッションの二重実行は防ぐ。別のセッションなら並行して回してよい
  if (sessionId && runtime.turns.has(sessionId)) throw new Error(t('session.running'));
  if (sessionId && hooks.compact !== 'idle') compactionScheduler.cancel(sessionId);
  // 次の発言の候補の作りかけは、次のターンが始まったら要らない
  if (sessionId) promptSuggestions.cancel(sessionId);
  const compactionRevision = sessionId ? compactionScheduler.revision(sessionId) : null;
  if (sessionId) markSwitching(sessionId, 'turnPreparing');
  if (args?.settings) preparingSends.add(sessionId);
  try {
    const prepare = () => prepareTurn(args, hooks, compactionRevision);
    const ctx = await (args?.settings ? measureSendPhase('sendSettings', sessionId, prepare) : prepare()).catch(error => {
      const ce = error?.connectorsError;
      if (!args?.settings && hooks.retryUndelivered && ce) {
        if (hooks.claimFailureNotice?.() !== false) emitGlobal({ type: 'turnResult', sessionId, outcome: 'error',
          error: String(error.message ?? error), kind: 'auth', pristine: true, backend: tokenAccountBackend()?.id, connectorsError: ce,
          auth: { mode: 'connectorsLogin', accountId: ce.accountId ?? '', name: ce.accountName || null } });
        return null;
      }
      throw error;
    });
    if (!ctx) return 'undelivered';
    return await driveTurn(ctx, async () => {
      if (!args?.settings && await onStarted() === false) return { requeue: true, beforeInvoke: true };
      ctx.didStart = true;
      await beginTurn(ctx);
      // Preparation can await context and settings. A send or cancellation may have invalidated
      // an idle reservation since the first check; do not invoke the backend in that case.
      if (hooks.canInvoke && !hooks.canInvoke()) return { requeue: true, beforeInvoke: true };
      return await launchTurn(ctx, args?.settings ? onStarted : null);
    });
  } finally {
    preparingSends.delete(sessionId);
    await releaseTurn(sessionId);
  }
}

/**
 * 区切り（放置後の送信。「会話の区切りで、記録から組み立て直す」）: 送信のターンの直前に確かめ、条件がそろえば
 * 今のネイティブの会話を捨てて、次の送信を新しい会話＋記録からの引き継ぎで始める印を立てる。
 * 条件は放置の圧縮と同じ組（全体・そのエージェントの行が入っていて、使用トークンが最小サイズ以上）に、
 * キャッシュの持ち時間を過ぎた（エージェントごとの rebuildIdleMinutes）ことを足す。bot は、放置に加えて、
 * 最小サイズを超えたまま次のターンを送るときも区切る。圧縮のターン・中断中・委譲の子は対象外。
 * ここで条件に合わなければ今の経路（同じ会話の続き。予約があれば放置の圧縮）のまま
 */
async function maybeRebuildForSend(sessionId, backend) {
  if (!sessionId || !rebuildEnabled(await store.getPrefs())) return;
  const meta = await store.get(sessionId).catch(() => null);
  if (!meta || meta.delegation || meta.autoCompactionOff || interruptedOf(meta.interrupted)) return;
  const row = compactionSettings[idleCompactionKey(backend.id)];
  if (!compactionSettings.enabled || !row?.enabled) return;
  const minutes = rebuildIdleMinutes(backend.id);
  if (!Number.isFinite(minutes)) return;
  const last = toMs(meta.completedAt);
  const bot = Boolean(meta.bot);
  const kind = rebuildTrigger({ bot, idle: Number.isFinite(last) && Date.now() - last >= minutes * 60_000,
    usedTokens: meta.contextWindow?.usedTokens, minTokens: compactionMinTokens(meta), rebuilds: meta.rebuilds });
  if (!kind) return;
  if (await backend.markForRebuild?.(sessionId, { kind, beforeTokens: meta.contextWindow?.usedTokens })) {
    // 組み立て直しでは記憶の写し・ToDo・ほかのスレッドの一覧はネイティブの会話に残らない。
    // 圧縮の後と同じく、このターンで全部取り直す（bot でなければ no-op）
    if (bot) await botHost?.onCompacted(sessionId);
    // i18n-ignore: サーバーのログ
    console.log(`  会話の区切り: ${sessionId} を記録から組み立て直す（${kind}）`);
  }
}

/** 放置の圧縮を「記録から組み立て直す」に譲るか。組み立てられない bot（未対応のエージェント・失敗の直後）は譲らず、圧縮に落とす */
async function rebuildSuppressesIdleCompaction(meta, backendId) {
  return rebuildReplacesIdleCompaction({ enabled: rebuildEnabled(await store.getPrefs()), bot: Boolean(meta?.bot),
    supported: Number.isFinite(rebuildIdleMinutes(backendId)), rebuilds: meta?.rebuilds });
}

async function prepareTurn(args, hooks, compactionRevision) {
  const { prompt, sessionId = null } = args ?? {};
  // 組織の会話は、その組織につないだホストでだけ動かす（人の送信・bot・ルーティン。内部の呼び出しと圧縮は、もう在る会話の手入れなので止めない）
  if (sessionId && !hooks.internal && !hooks.compact) await requireWorkspaceHost(await conversationWorkspaceId(sessionId));

  // 行き先が決まらないターンは始めない。断るのは登録する前。
  const settingsWrite = settingsWrites.get(sessionId);
  await (args?.settings ? settingsWrite?.catch(() => {}) : settingsWrite);
  let backend = await pickBackend(sessionId, args?.backend);
  if (!args?.settings) {
    assertBackendAllowed(backend.id);
    backend = refuseRetired(backend);
  }
  if (hooks.pendingDecision && !backend.getPendingDecision) throw new Error('Agent decision recovery is unavailable');
  const userReserved = args?.settings ?? (sessionId && !hooks.pendingDecision ? (await store.get(sessionId)).nextSettings : null);
  // 自動で選ぶ会話は、エージェント・接続先・アカウント・モデル・エフォートを毎ターンの選び直しで決める（承認モード・作業場所は予約のまま）。
  // bot・委譲の子・内部の呼び出し・圧縮・承認待ちの復旧には効かせない
  const autoMeta = sessionId && !hooks.pendingDecision && !hooks.internal && !hooks.compact ? await store.get(sessionId) : null;
  const auto = autoMeta?.autoPick?.on && !autoMeta.bot && !autoMeta.delegation
    ? await routeChatTurn(autoMeta, { cwd: userReserved?.cwd ?? args?.worktreeCwd ?? autoMeta.cwd ?? args?.cwd }).catch(() => null) : null;
  // 予約しておいた承認モードが、自動で選んだエージェントの語彙に無ければ使わない（下で前のモードの強さから選び直す）。
  // 自動で選ぶ会話では、送信が運ぶ承認モード（args.mode）も使わない（人が選ぶのは予約か会話の保存値）
  const autoVocab = auto ? getBackend(auto.target.backend)?.modes() : null;
  let reserved = auto ? { ...userReserved, ...auto.target, ...(userReserved?.mode && autoVocab && !autoVocab[userReserved.mode] ? { mode: undefined } : {}) } : userReserved;
  // bot の会話に予約された作業場所は、ターンの始まりに実パスで確かめ直す（選んだ後に bot のフォルダーから外れていたら予約を打ち消し、今のフォルダーのまま動かす）。
  // 通ったときは、検査に使った実パスで走らせる（検査のあとに junction・symlink が差し替わっても、通ったものと別の場所では動かさない）
  if (sessionId && reserved?.cwd && botHost && (await store.get(sessionId).catch(() => null))?.bot) {
    const checkedCwd = await botHost.reservedCwdFor(sessionId, reserved);
    if (checkedCwd) {
      if (checkedCwd !== reserved.cwd) reserved = { ...reserved, cwd: checkedCwd };
    } else {
      const { cwd: _drop, ...rest } = reserved;
      reserved = rest;
      if (userReserved?.cwd && !args?.settings) {
        const next = Object.keys(rest).length ? rest : null;
        await store.setSessionData(sessionId, 'nextSettings', next, { durable: true }).catch(() => {});
        emitGlobal({ type: 'nextSettings', sessionId, nextSettings: next });
      }
    }
  }
  const priorMode = auto && sessionId ? (await store.get(sessionId)).mode : null;   // エージェントを替える前の会話の承認モード
  assertBackendAllowed(reserved?.backend);
  if (args?.settings && !getBackend(reserved.backend)) throw new Error(t('turn.reservedInvalid'));
  const delegated = Boolean(sessionId && (await store.get(sessionId)).delegation);
  // 予約を効かせるために止めたターンの続き（applyReservedNow）。予約を適用したら「変えました」の跡の行を残す
  const settingsTrace = sessionId && settingsTraces.get(sessionId);
  if (settingsTrace) settingsTraces.delete(sessionId);
  const prior = settingsTrace && reserved ? { ...(await store.get(sessionId)) } : null;
  let { cwd, changedFrom } = await resolveCwd(sessionId, args?.worktreeCwd ?? reserved?.cwd ?? args?.cwd, backend);
  // 同意した PC の組織ワークスペースの会話は、そのワークスペースに登録した作業フォルダーの中でだけ動かす（誰が始めたかでは変えない。
  // core/remote/shared-host-policy.mjs）。内部の呼び出しと圧縮は、もう在る会話の手入れなので止めない
  if (!hooks.internal && !hooks.compact) await requireSharedFolder(sessionId, cwd);
  // Claude のアカウント。削除済み・トークンが読めないものを選んでいる会話は、ここで止める
  // （黙ってログイン中のアカウントで走らせない）。予約の切り替えより前に確かめる
  const accountBackend = (reserved && getBackend(reserved.backend)) || backend;
  // 互換の接続先（'' = 公式）。削除済み・確認に失敗している・キーを読めないものを選んでいる会話は、ここで止める
  // （黙って公式で走らせない。アカウントと同じ扱い）。新しい会話は、設定で「既定にする」を押した接続先（無ければ公式）
  if (managedBackendIds && chatGptEndpoint(reserved?.endpoint ?? args?.endpoint ??
      (sessionId ? (await store.get(sessionId)).compatEndpoint : ''))) throw new Error(t('chatgpt.unavailable'));
  const endpointId = !endpointCapable(accountBackend) ? ''
    : reserved?.endpoint !== undefined ? reserved.endpoint
    : sessionId ? (await store.get(sessionId)).compatEndpoint ?? ''
    : typeof args?.endpoint === 'string' ? args.endpoint : await compatEndpoints.defaultFor(accountBackend.id);
  if (chatGptEndpoint(endpointId) && (delegated || (sessionId && (await store.get(sessionId)).bot) ||
      hooks.internal || (hooks.compact && hooks.compact !== 'manual'))) {
    throw new Error(t('chatgpt.unavailable'));
  }
  const endpoint = endpointId ? await compatEndpoints.resolve(endpointId, accountBackend.id) : null;
  const endpointInfo = endpointId ? await endpointRow(endpointId) : null;
  // Claude のアカウント。互換の接続先では使わない（接続先のキーで送る）ので引かない
  const accountId = reserved?.account !== undefined ? reserved.account : sessionId ? (await store.get(sessionId)).claudeAccount ?? "" : "";
  const account = !endpoint ? await accountResolve(accountBackend, accountId) : null;
  const previousTurnBackend = backend;
  backend = await backendForAccount(getBackend(accountBackend.id) ?? accountBackend, account);
  if (reserved) {
    const target = refuseRetired(backend);
    // モデルの一覧の確かめはしない。予約してから送信までに一覧が縮んでいても、選んだモデルをそのまま CLI/API へ渡す
    // （使えなければ CLI/API が断り、その理由が会話に出る。黙って既定へ戻さない）。形（文字列・長さ・制御文字）だけは断る
    if (!target || !(reserved.model === '' || isModelId(reserved.model)) || (reserved.mode && !target.modes()[reserved.mode])) throw new Error(t('turn.reservedInvalid'));
    await validateEffort(target, reserved.effort ?? '', reserved.model, cwd, endpointInfo, { allowUnlistedModel: delegated });
    if (target.id !== previousTurnBackend.id) {
      await switchBackend(sessionId, previousTurnBackend, target);
      await shellRuns.switched(sessionId, previousTurnBackend, target);
    } else if (accountKind(target) === 'agent' && accountId !== ((await store.get(sessionId)).claudeAccount ?? '')) {
      // 認証ごとのネイティブ会話は混ぜない。保存した会話を引き継ぎ、新しい認証の実行区間を始める。
      await switchBackend(sessionId, previousTurnBackend, target, { restart: true });
    }
    backend = target;
  }
  await maybePlanCodexCliUpdate(backend);
  await backend.prepareTurn?.(sessionId);
  if (!hooks.compact) await maybeRebuildForSend(sessionId, backend);
  // Reject before marking the conversation sent or consuming its pending handoff.
  if (hooks.compact && backend.compact) {
    const record = await conversation(sessionId);
    if (record && !record.nativeId) throw new Error(t('compaction.notStarted'));
  }
  // 再開のセッションの作業ディレクトリを人が変えた。status / title と同じく履歴に残し、一覧と会話に知らせる。
  // エージェントが新しい cwd でセッションを見つけられるかはエージェント次第（claude は init の id で確かめる）
  if (changedFrom) {
    await store.recordChange(sessionId, { by: "human", field: "cwd", from: changedFrom, to: cwd, ...savedReason('resumeCwd'), backend });
    emitGlobal({ type: "cwd", sessionId, cwd, by: "human", ...savedReason('cwdFrom', { from: changedFrom }) });
  }
  // 会話の言語（エージェントに渡す文の言語）。記録にあればそれ、無ければ今の画面の言語で決めて保存する（新規は id が決まったとき）
  const agentLocale = sessionId ? await ensureAgentLocale(sessionId) : currentLocale();
  // 自動で選んだ結果エージェントが替わったときは、前の承認モードの強さを超えない、新しい語彙でいちばん近いものを使う（保存値の名前を写さない）
  const carried = auto && !reserved?.mode && previousTurnBackend.id !== backend.id
    ? carryMode({ fromModes: previousTurnBackend.modes(), fromMode: priorMode, toModes: backend.modes() }) : null;
  const permissionMode = carried ?? await resolveMode(sessionId, reserved ? reserved.mode || undefined : args?.mode, backend);
  // 予約のモデルは選んだときに確かめ、送る直前に形を確かめた値をそのまま渡す。予約の無い送信も同じく、保存値を一覧で裁かず
  // そのまま渡す（一覧が縮んでいても黙って既定へ戻さない。別エージェントのモデルだけ既定に戻す。sendModel）
  const model = reserved ? reserved.model : await sendModel(sessionId, args?.model, backend, endpointId);
  const askedEffort = reserved ? reserved.effort ?? '' : args?.effort ?? (delegated ? (await store.get(sessionId)).effort ?? '' : undefined);
  const effort = delegated && askedEffort !== undefined
    ? await validateEffort(backend, askedEffort, model, cwd, endpointInfo, { allowUnlistedModel: true })
    : await resolveEffort(sessionId, askedEffort, backend, model, cwd, endpointInfo);
  // worktree。使う場所が worktree の中なら控える（片付けの印・取り込みを頼む相手）。片付けている最中の場所では始めない。
  const worktreeEntry = await worktreeHost.worktrees.byPath(cwd);
  if (worktreeEntry && worktreeEntry.state !== 'ready') throw new Error(t('worktree.cleaning'));
  if (sessionId) {
    if (!hooks.compact) await store.setSessionData(sessionId, 'compacted', false);
    await store.setModel(sessionId, model);
    await store.setSessionData(sessionId, "effort", effort);
    if (reserved?.account !== undefined) await store.setSessionData(sessionId, 'claudeAccount', reserved.account);
    if (reserved?.endpoint !== undefined) await store.setSessionData(sessionId, 'compatEndpoint', reserved.endpoint);
    await store.setMode(sessionId, permissionMode);
    await store.setMeta(sessionId, { cwd, unsent: false, lastModified: Date.now() });
    if (reserved) {
      // 予約はこの送信の設定として効いた（model・effort などは予約の値で送る）。applied: true で画面に効いた値として知らせる
      if (args?.settings) {
        await consumeSendReservation(sessionId, userReserved);
        if (args.worktreeCwd) {
          await store.setSessionData(sessionId, 'worktreePending', false, { durable: true });
          emitGlobal({ type: 'sessionsChanged', sessionId: null });
        }
      } else if (userReserved) {
        await store.setSessionData(sessionId, "nextSettings", null, { durable: true });
        emitGlobal({ type: "nextSettings", sessionId, nextSettings: null, applied: true });
      }
      // 自動で選んだ結果は会話に控える（再開は、候補が今も使えるあいだ同じ結果を使う）。前の結果と同じなら書かない
      if (auto && !auto.keep) await store.setSessionData(sessionId, 'autoPick', { ...autoMeta.autoPick, result: { candidate: auto.candidate, target: auto.target, at: Date.now() } });
      if (userReserved || previousTurnBackend.id !== backend.id) emitGlobal({ type: "backend", sessionId, backend: backend.id, applied: true });
      if (prior) {
        await recordSettingsChange(sessionId, settingsDiff(
          { backend: previousTurnBackend.id, model: prior.model ?? '', effort: prior.effort ?? '', mode: prior.mode },
          { backend: backend.id, model, effort, mode: permissionMode },
        ), { live: false }).catch(err => console.error('  設定の変更の跡を残せません:', String(err?.message ?? err)));
      }
    }
    // 委譲の子なら、タスクの記録を実際に走る値に合わせる（依頼元が替えた予約を人が取り消した・替えたとき）
    const synced = await agentTasks?.sync(sessionId, { backend: backend.id, model, effort, mode: permissionMode, account: accountKind(backend) ? accountId : null }).catch(() => null);
    if (synced) emitGlobal({ type: 'agentTaskChanged', sessionId: null, taskId: synced });
  }

  if (changedFrom) settleWorktreeAt(changedFrom).catch(() => {});
  // 新規のときだけ効く状態。再開したセッションの状態は setStatus で変える
  const status = !sessionId && typeof args?.status === "string" && args.status.trim()
    ? args.status.trim() : null;
  // 入力欄に溜めていた添付（attachFile が置いたもの）。送信と一緒に会話へ載せる
  const attachments = Array.isArray(args?.attachments) ? args.attachments : [];
  const baseline = await history.loadTranscript(sessionId, backend);
  // 前のターンまでのサブエージェント。listSubagents は全期間の分を返すので、実行中一覧から外すために覚える。
  // CLI を起こす前に取る（後で取ると、このターンで生まれた分まで前の分に数えてしまう）
  const pastSubagents = new Set(sessionId && backend.listSubagents
    ? await backend.listSubagents(sessionId).catch(() => []) : []);
  const previousContext = sessionId ? (await store.get(sessionId)).contextSession : null;
  // 方針（担当・探索の計画）はターンごとに今の設定と作業場所で解き直す。設定の変更は始まっている会話にも次のターンから効く。
  // 「この会話では外す」MCP と開始時刻は会話の方針として引き継ぐ（followSettings）。コンテキストの記録が無いまま送信済みの会話
  // （この機能より前の会話）はエージェント任せのまま。作業場所を変えたときの探し直しは下の読み込み直し（refreshedContext）で知らせる
  const [rawContextCfg, docAgentsCfg] = await Promise.all([contextSettings.read(), contextAgents.read()]);
  const effectiveSettings = attachDocPolicy(await contextSettings.get(cwd), rawContextCfg, docAgentsCfg);
  const { policy: followed, changed: settingsChanged } = followSettings(previousContext?.policy ?? null, effectiveSettings,
    { keepNative: !previousContext && baseline.messages.length > 0 });
  // どのエージェントのターンか（外部 MCP を名前ごとに中継・止めるために使う）。読み込み直しも同じエージェントで解く
  let policy = { ...followed, agent: backend.id };
  // Pleiad 担当のコンテキストを受け取れないバックエンド（antigravity）では、担当が Pleiad でもエージェント任せとして扱う。
  // 開いても届かない上に、外部 MCP へ無駄に接続（stdio なら起動）してしまう
  let useManagedContext = managed(policy) && acceptsPleiadContext(backend, policy);
  let resolvedContext = useManagedContext ? await resolveRuntime(policy, { ...SCAN_OPTIONS, plyServers: await plyMcp.scanInput(), snapshots: CONTEXT_SNAPSHOTS, locale: agentLocale, agent: backend.id,
    devinImportsStopped: await hooksAgents.importsStoppedFor(backend.id, cwd) }) : null;
  // 読めなかった・扱えなかったファイルはターンを止めずに渡さない。どのファイルが・なぜ（OS のコード）を server.log に残す（エージェントにはプロンプトで伝える）
  for (const d of resolvedContext?.report.diagnostics ?? []) console.error(`  context: 渡せなかったファイル（${sessionId ?? '-'}）: ${d.path} — ${d.message}${d.code ? ` (${d.code})` : ''}`);
  // 名前ごとのモデルで、指示・Skills がエージェントそのまま、中継する MCP も止める名前も 0 なら、エージェント任せの道と同じにする
  // （ターンだけの口・中継を起こさない。/ ）
  // off にしたのに止められなかった名前（作業場所の定義・リンクを作れない PC）だけは、エージェント任せの記録にも残す（右パネルの鍵）
  let unstopped = [];
  if (nativeEquivalentTurn(policy, resolvedContext)) {
    unstopped = unstoppedMcp(resolvedContext.report);
    useManagedContext = false; resolvedContext = null;
  }
  // 開始時の固定と違う＝指示・Skills が変わった。止めずに今の内容で続ける（resolvedContext が今のファイルで解き直した結果なので、
  // 記録も pin も自動で新しくなる）。指示本文は毎ターン指示欄へ渡し直し、Skills はカタログしか渡していないので技術的な制約は無い。
  // 右パネルの「渡したもの」との食い違いだけが問題なので、読み込み直したことを履歴と会話に残す
  const refreshedContext = Boolean(useManagedContext && previousContext?.pin && resolvedContext?.pin !== previousContext.pin);
  // コンテキストの設定の変更（担当・探す範囲・外部 MCP の登録や有効／無効）を、このターンから反映した
  const appliedSettings = Boolean(previousContext && settingsChanged.length);
  // instructions_for_path / load_skill で渡し済みの本文の控え（行の id → 本文のハッシュ）。会話の記録に残して
  // 次のターンへ持ち越し、同じものを頼まれたら短い一行だけを返す（core/context-runtime.mjs の contextTools）。
  // 履歴を引き継ぎの文で渡し直すターン（バックエンドの切り替え・ホスト側で写した分岐）と、記録した相手と違うバックエンドでは捨てる。
  // 渡した本文が相手の手元に残っているとは限らないため
  const handoff = await pendingHandoff(sessionId).catch(() => true);
  const delivered = !handoff && previousContext?.delivered?.backend === backend.id ? { ...previousContext.delivered.entries } : {};
  if (resolvedContext) resolvedContext.delivered = delivered;
  // エージェント任せにしたターンでも固定（pin）は捨てない。Pleiad 担当を受け取れるエージェントへ戻したときに突き合わせる
  const contextRecord = { policy: refreshedContext || appliedSettings ? { ...policy, refreshedAt: new Date().toISOString() } : policy,
    pin: resolvedContext?.pin ?? (useManagedContext ? null : previousContext?.pin ?? null), report: resolvedContext?.report ?? nativeContextReport(policy, cwd, backend, undefined, unstopped),
    delivered: { backend: backend.id, entries: delivered },
    // Pleiad が足した文の量。渡す文が出そろった所（下の runArgs の後）で数え直す。それまでは前のターンの値を見せる
    ...(previousContext?.plyParts ? { plyParts: previousContext.plyParts } : {}),
    // 会話の最初に渡した共通の指示の固定（core/prompt-freeze.mjs）。ターンの間は変えず、渡った後（onPromptDelivered）に更新する
    ...(previousContext?.frozen ? { frozen: previousContext.frozen } : {}) };
  // Pleiad の指示（core/pleiad-instructions.mjs）。担当によらず、ターンごとに今の設定・モード・子かどうか・エージェントで決める。
  // 渡すのは pleiad_agents の instructions の後ろ（下の agentRuntime）。項目ごとに入れたか（入れなかった理由）を会話の記録に残し、右パネルに出す
  // 指示は アカウントの層 → この PC の層 を重ねた今の姿（同期で届いた変更も、ターンごとに読み直して入る）。cwd が渡す場所の外の項目は入れない
  await loadAccountInstructions();
  // 渡す場所は、作業場所と git の本体のフォルダーの両方で合わせる（worktree の会話も、本体のフォルダーに絞った項目に当たる。秘密情報と同じ）
  const placeDirs = [cwd, await repoRootMemo.root(cwd).catch(() => null)].filter(Boolean);
  const instructed = turnInstructions({ list: effectiveInstructions(), locale: agentLocale, routing: routingSettingsCache.enabled,
    child: Boolean(sessionId && (await store.get(sessionId)).delegation), supported: Boolean(backend.capabilities?.plyInstructions),
    canDelegate: canDelegate(backend.modes()[permissionMode]), bridge: Boolean(backend.capabilities?.plyAgents),
    agent: INSTRUCTION_AGENTS.includes(backend.id) ? backend.id : null, cwd: cwd === undefined ? undefined : placeDirs });
  // Pleiad の Skills（core/pleiad-skills.mjs）。入っていて、この作業場所に渡すものの名前・説明・SKILL.md の場所を、指示と同じ口
  // （contextRecord.added → pleiad_agents の instructions の後ろ / addedInstructions）で渡す。受け取れるのは plyInstructions の能力を持つエージェントだけ
  const skillsAdded = backend.capabilities?.plyInstructions ? skillsItem({ skills: await pleiadSkills.catalog(placeDirs).catch(() => []), locale: agentLocale }) : null;
  const added = skillsAdded ? [...(instructed ?? []), skillsAdded] : instructed;
  if (added) contextRecord.added = added;
  // Hooks の担当が Pleiad の場所。このエージェントへ渡す登録・止めるネイティブ・渡せないものを組み立て、会話の記録に残す。
  // 組み立てられなければ送らない（ネイティブと登録が二重に動くか、どちらも動かないため）
  let hooksTurn = null;
  try { if (backend.capabilities?.hooks) hooksTurn = await prepareHooksTurn({ agent: backend.id, cwd, ctx: { plyHooks, hooksConfig, hooksAgents, dataDir: store.dataDir, findNode: findNodeOnPath,
    context: { owners: policy.owners, delivered: useManagedContext } } }); }
  catch (e) { throw new Error(t('hooksUnify.prepareFailed', { error: String(e?.message ?? e) })); }
  if (hooksTurn) contextRecord.hooks = hooksTurn.record;
  if (appliedSettings) {
    await store.recordChange(sessionId, { by: 'pleiad', field: 'context', from: previousContext.pin ?? null, to: contextRecord.pin,
      ...savedReason('contextSettingsApplied'), backend });
    emitGlobal({ type: 'contextRefreshed', sessionId, settings: true, kinds: settingsChanged, names: [], count: 0 });
  } else if (refreshedContext) {
    // 何が変わったかは前の記録と今の記録の突き合わせで出す（pinChanges を呼ぶと同じターンで探索がもう一度走る）
    const changed = pinnedChanges(previousContext.report?.entries ?? [], resolvedContext.report.entries);
    const names = changed.map(c => c.name || path.basename(c.path ?? '')).filter(Boolean).slice(0, 3);
    const reason = !names.length ? savedReason('contextReloaded')
      : changed.length > names.length ? savedReason('contextChangedMore', { names, count: changed.length - names.length })
      : savedReason('contextChanged', { names });
    await store.recordChange(sessionId, { by: 'pleiad', field: 'context', from: previousContext.pin, to: resolvedContext.pin, ...reason, backend });
    emitGlobal({ type: 'contextRefreshed', sessionId, names, count: changed.length });
  }
  const turn = {
    stream: {
      ...structuredClone(baseline),
      user: hooks.internal || hooks.compact ? null : { role: "user", text: String(prompt ?? ""), at: new Date().toISOString(), backend: backend.id,
        ...(args.messageId ? { messageId: args.messageId } : {}),
        // 送り手の印。文字起こしが書かれる前の最初の発言は、開き直した画面がここから名札（あなた・追加の指示）を描く（履歴の台帳は渡った後に残る）
        ...(args.sentBy ? { sentBy: publicSender(args.sentBy) } : {}), ...senderMark(args) },
      initialMessageId: args.messageId ?? null,
      events: [],
    },
    key: sessionId ?? `new:${crypto.randomUUID()}`,
    // このターンを始めた共有ホストのメンバー（{ uid, workspace }。オーナー・不明は null。サーバーだけが args から読む）
    actor: actorFromArgs(args),
    ac: new AbortController(),
    // 中断の理由（abortSessions / giveUp が止める前に付ける。無いまま中断で終わったら user）
    abortReason: null,
    startedAtMs: Date.now(),
    userSentAt: toMs(args.at) ?? Date.now(),
    backend,
    connectorsEnabled: Boolean(account?.connectors),
    agentLocale,
    control: { handle: null, touch: () => touchCard(turn), onReady: () => {
      outbox.kick(sessionId).catch(() => {});
      agentTasks?.sendQueued(sessionId).catch(() => {});
      notifyFree(turn.info.sessionId ?? sessionId);   // 途中送信を受けられるようになった（立ち上がり中に渡せず待っていた知らせを渡し直す）
    } },
    outcome: null,
    compactTrigger: hooks.compact ?? null,
    compactionRevision,
    userInitiated: !hooks.internal && !hooks.compact,
    // 呼び出し元が払い手を決めた内部のターン（bot の配送。B1-3）。オーナーのターン（actor 無し）でも「最後にターンを始めた人」を null に書き直し、
    // 前のメンバーのターンの払い手を、後の知らせ・圧縮・ジョブの終わりのターンへ引き継がない
    actorDecided: hooks.actorDecided === true,
    // Pleiad が人の代わりに送った定型文（Chrome を戻した続き・再開の文）のターン。人が打った本文として関連記憶の検索に使わない（bots/dispatch.mjs turnExtras）
    notTyped: args.notTyped === true,
    // Pleiad が起こした内部のターン（子の完了の知らせなど）の入力。人の発言と違い stream.user に残らないので、
    // bot が使用量の上限で候補を替えたとき、同じ入力を次の候補の送信待ちへ移すために控える（bots/dispatch.mjs onTurnEnd）。
    // ledgerNotice = 委譲の台帳が配送を持っている（onAccepted がある）。promptAccepted が立つまでは、台帳が持ち主
    ...(hooks.internal && !hooks.quiet && !hooks.compact && prompt ? { internalPrompt: String(prompt), ledgerNotice: Boolean(hooks.onAccepted), promptAccepted: false } : {}),
    compaction: null,
    compactionWrite: Promise.resolve(),
    contextWindow: null,
    contextRecord,
    taskHints: new Map(),
    pastSubagents,
    subagentOrigins: new Map(),
    presentKey: crypto.randomUUID(),
    presentWrites: [],
    // 受理した途中送信（送信待ちの項目）のうち、渡った合図（userMessage.delivered / dropped）をまだ待っているものの id（steerConfirms のバックエンドだけ）。札の steers
    pendingSteers: new Set(),
    ended: false,
    // このターンが使う Claude のアカウント（Pleiad で発行したトークン）の id と名前。401 の失敗の行に名前を出す（makeEmit）
    authAccount: account ? { id: account.id, name: account.name } : null,
    // 互換の接続先の会話で実際に送るモデル（モデルを選んでいなければ接続先のメインのモデル）。429 を委譲の候補の枠に記録する鍵
    slotModel: endpointId ? model || endpointInfo?.roles?.main || '' : null,
    info: {
      sessionId,
      backend: backend.id,
      startedAt: new Date().toISOString(),
      cwd,
      mode: permissionMode,
      model: model || "",
      effort,
      endpoint: endpointId,
      account: accountId,
      status,
      attachments,
      // active = main が動いている / waiting = main は返答済みで、裏の subagent などを待っている
      phase: "active",
      background: [],
    },
  };
  // 止めた瞬間に、このターンが抱えていたもの（裏の作業・承認待ち）を控える。中断で終わったら会話の「止めたもの」に残す（endTurn）。
  // 承認待ちの却下（settleAll）より先に走るよう、ほかの abort の受け手より前に付ける
  turn.ac.signal.addEventListener('abort', () => { turn.stops ??= captureStops(turn); touchCard(turn); }, { once: true });
  // Plus のモデルで答えるメンバーのターンで、始める時点で証が引けない（札が無い・切れた・再起動で台帳が空）ときは、止まったときに
  // スレッドへ出す名前を先に引いておく（makeEmit の turnResult は同期で書き換える。証が引けるふつうのターンでは名簿を読まない）
  if (turn.actor && backend.id === PLUS_BACKEND_ID && !actorProofs.resolve(turn.actor.proofRef, { tenantId: turn.actor.workspace, uid: turn.actor.uid })) {
    void cardRoster.nameOf(turn.actor.workspace, turn.actor.uid).then(name => { turn.actorName = name; }).catch(() => {});
  }
  if (hooks.signal?.aborted) turn.ac.abort();
  const abortFromTask = () => turn.ac.abort();
  hooks.signal?.addEventListener('abort', abortFromTask, { once: true });
  runtime.turns.set(turn.key, turn);
  // 動いているターンの始めた人を台帳へ載せる（メンバーが始めたターンだけ。オーナーは載せない。終わりは endTurn で消す）
  sharedTurns.start(turn.key, turn.actor);
  if (turn.info.sessionId && (turn.actor || turn.userInitiated || turn.actorDecided)) recordSessionActor(turn.info.sessionId, turn.actor);
  if (turn.actor) {
    if (sharedTurns.isRemoved(turn.actor.workspace)) {
      turn.abortReason = HOST_REMOVED_REASON;
      turn.ac.abort();
    } else {
      sharedRecheck.watch();
    }
  }
  for (const read of liveReads) if (read.sessionId === sessionId) read.turn = turn;
  // worktree を使うターン。会話の id が決まったら台帳に控える
  turn.worktreeId = worktreeEntry?.id ?? null;
  if (turn.worktreeId && sessionId) worktreeHost.worktrees.update(turn.worktreeId, { sessionId }).catch(() => {});
  turn.gitCalls = createCallTracker();
  const emit = makeEmit(turn);
  turn.visualizations = createVisualizationCollector({
    access: fileAccess,
    dataDir: VIZ_BUNDLE_DIR,
    publish: async payload => {
      await turn.setup;
      const id = turn.info.sessionId;
      if (!id) throw new Error(t('agentRuntime.visualizeNotStarted'));
      const record = await history.recordPresent(id, { ...payload, turnKey: turn.presentKey });
      emit({ type: 'present', sessionId: id, ...record }, { recorded: true });
    },
  });

  // 入力欄の `!` の結果。人の発言のターンでだけ、発言と一緒に渡す（完了通知で再開するターン・圧縮では渡さない）。
  // 'host' の会話は未送の追記を shouldQuery: false の行で先に渡す。'native'（Codex）はエージェントの会話に既に入っている。
  // 「渡さない」の行は渡さず、渡った後に会話に残す行へ移す
  const shellHandoff = sessionId && !hooks.internal && !hooks.compact && shellMode(backend)
    ? (shellMode(backend) === 'host' ? await shellRuns.appendsFor(sessionId) : { ids: [], skipped: [], lines: [] }) : null;

  const ctx = {
    args,
    hooks,
    sessionId,
    prompt,
    backend,
    cwd,
    account,
    accountId,
    endpoint,
    endpointId,
    agentLocale,
    permissionMode,
    model,
    effort,
    attachments,
    baselineLength: baseline.messages.length,
    policy,
    resolvedContext,
    contextRecord,
    hooksTurn,
    turn,
    emit,
    abortFromTask,
    didStart: false,
    backendInvoked: false,
    runtimeContext: null,
    initialDelivered: false,
    // 中断で止めたもの（stops）を伝える文。このターンの発言の前に 1 回だけ添え、渡ったら会話から消す
    interruption: null,
    interruptionTaken: false,
    shellHandoff,
    shellHanded: false,
    runArgs: null,
  };
  bindTurnContext(ctx);
  turnContexts.set(turn, ctx);
  return ctx;
}

/** 渡った合図（onPromptDelivered）と文脈の保存（saveContext）を ctx に付ける。準備（prepareTurn）と付け直し（restoreTurn）が使う */
function bindTurnContext(ctx) {
  const { args, turn, emit } = ctx;
  ctx.onPromptDelivered = (nativeId = null) => {
    if (ctx.sessionNotes && !ctx.sessionNotesDelivered) {
      ctx.sessionNotesDelivered = true;
      store.setSessionData(ctx.sessionId, 'sessionNotes', ctx.sessionNotes)
        .catch(e => console.error('Could not record delivered conversation notes:', e.message));
    }
    touchCard(turn);   // 札の渡った合図の印（delivery）が変わりうる
    // 内部のターン（完了通知など）の依頼元へ「受け取られた」と知らせる。以後は引き継げる。記録の確定（agentTasks・settingApprovals）が済むまで引き継ぎを待たせる
    if (ctx.hooks?.onAccepted && !ctx.acceptedSent) {
      ctx.acceptedSent = true;
      turn.promptAccepted = true;   // 台帳（agentTasks）が送達済みにして手放した。bot が候補を替えるときに渡し直してよい合図（bots/dispatch.mjs onTurnEnd）
      if (ctx.hooks.retryUndelivered) emit({ type: 'taskNotice', text: String(ctx.prompt ?? '') });
      Promise.resolve().then(() => ctx.hooks.onAccepted(nativeId)).catch(e => console.error('  通知の受け取りの記録に失敗:', String(e?.message ?? e)));
    }
    if (ctx.interruption && !ctx.interruptionTaken) {
      ctx.interruptionTaken = true;
      store.takeStops(ctx.sessionId, ctx.interruption.keys, { dropped: ctx.interruption.dropped }).catch(e => console.error('  中断で止めたものを伝えた記録に失敗:', String(e?.message ?? e)));
    }
    if (ctx.heldNotice && !ctx.heldNoticeTaken) {
      ctx.heldNoticeTaken = true;
      const held = ctx.heldNotice;
      store.recordTaskNoticeReceipt(ctx.sessionId, held.tasks, 'received').then(() => held.settle('ok'))
        .catch(e => console.error('  止められている間の終了通知を渡した記録に失敗:', String(e?.message ?? e)));
    }
    if (ctx.shellHandoff && !ctx.shellHanded) {
      ctx.shellHanded = true;
      shellRuns.delivered(ctx.sessionId, ctx.shellHandoff.ids, ctx.shellHandoff.skipped).catch(e => console.error('  shell: 渡した記録に失敗:', String(e?.message ?? e)));
    }
    // 共通の指示の固定と、変わったことを知らせた印は、渡った後に記録する（core/prompt-freeze.mjs）
    if (ctx.frozenNext && !ctx.frozenCommitted && ctx.contextRecord) {
      ctx.frozenCommitted = true;
      ctx.contextRecord.frozen = ctx.frozenNext;
      ctx.saveContext().catch(e => console.error('  Could not record the frozen instructions:', String(e?.message ?? e)));
    }
    if (ctx.initialDelivered || !args.messageId) return;
    ctx.initialDelivered = true;
    if (args.settings) {
      recordSendPhase('sendAgentStartup', ctx.sessionId, ctx.dispatchStartedAt, 'ok');
      outbox.confirmed(ctx.sessionId, args.messageId).catch(() => {});
    }
    recordHumanDelivery(ctx.sessionId, args.messageId, nativeId).catch(() => {});
    emit({ type: 'userMessage.delivered', messageId: args.messageId, ...(nativeId ? { nativeId } : {}) });
  };

  ctx.saveContext = async () => {
    // 付け直したターンは、会話に保存済みのコンテキストの記録が無いことがある（記録の無い会話）。そのときは書かない
    if (!ctx.contextRecord) return;
    await turn.setup;
    if (turn.info.sessionId) await store.setSessionData(turn.info.sessionId, 'contextSession', ctx.contextRecord);
    emit({ type: 'contextUsage', report: structuredClone(ctx.contextRecord.report), plyParts: ctx.contextRecord.plyParts ?? null });
  };
}

/**
 * 記録からの組み立て直しの区切りを会話へ残し、全画面へ配る。conversations.mjs の引き継ぎの包みが
 * args.onContextRebuild 経由で渡す。start は組み立て中の帯だけ（会話へは残さない）。complete/failed は区切りの記録（rebuilds）へ。
 * at は区切りの直後の発言の前に置くため、その発言の時刻の直前（区切りは発言がエージェントへ渡る直前に組み立てる）
 */
async function recordContextRebuild(turn, info) {
  const sessionId = turn.info.sessionId;
  if (!sessionId || !info?.kind) return;
  const entry = { id: typeof info.id === 'string' && info.id ? info.id : crypto.randomUUID(), at: (turn.userSentAt ?? Date.now()) - 1, kind: info.kind, phase: info.phase,
    ...(info.reason ? { reason: info.reason } : {}), ...(info.stats ? { stats: info.stats } : {}), ...(info.ref ? { ref: info.ref } : {}),
    ...(Number.isFinite(info.beforeTokens) ? { beforeTokens: info.beforeTokens } : {}),
    ...(Number.isFinite(info.afterTokens) ? { afterTokens: info.afterTokens } : {}),
    ...(info.afterEstimated ? { afterEstimated: true } : {}) };
  if (entry.phase === 'start') { emitGlobal({ type: 'contextRebuild', sessionId, ...entry }); return; }
  const previous = (await store.get(sessionId)).rebuilds ?? [];
  await store.setSessionData(sessionId, 'rebuilds', [...previous, entry].slice(-REBUILD_LIMITS.entries));
  emitGlobal({ type: 'contextRebuild', sessionId, ...entry });
}

/**
 * 共通の指示（ツールの説明は橋が開いた時に固定する。core/agent-bridge.mjs）を会話の最初に渡した文に固定し、変わったことは次の発言の末尾の知らせにする。
 * 途中で文が変わると、プロンプトのキャッシュと前のターンの思考が捨てられる（Claude の Opus 5.5）ので、変えるのは圧縮のとき（キャッシュを捨てるとき）だけ。
 * 固定した文は contextRecord.frozen に持つ。知らせた印は、渡った後（onPromptDelivered）に記録する（渡らなかったターンの知らせを落とさない）
 */
async function applyPromptFreeze(ctx, runArgs, agentPort) {
  const { contextRecord, backend, hooks, agentLocale } = ctx;
  if (hooks.compact) {
    // 圧縮の後は新しい会話の記録で始まり、前の知らせも畳まれる。次のターンから今の文で固定し直す
    if (contextRecord.frozen) { delete contextRecord.frozen; await ctx.saveContext(); }
    return;
  }
  const agentsOwn = Boolean(runArgs.agentRuntime);
  const addedOwn = !agentsOwn && Boolean(backend.capabilities?.plyInstructions);
  const { used, changes, next } = freezeParts(contextRecord.frozen, backend.id, {
    context: runArgs.contextRuntime?.prompt ?? null,
    visualize: runArgs.visualizeInstructions ?? null,
    browser: runArgs.browserInstructions ?? null,
    agent: agentsOwn ? runArgs.agentRuntime.instructions : addedOwn ? runArgs.addedInstructions : null,
    control: runArgs.controlRuntime?.instructions ?? null,
    shell: runArgs.shellRuntime?.instructions ?? null,
    secrets: runArgs.secretsRuntime?.instructions ?? null,
  }, { targets: agentsOwn ? agentPort.liveTargets : null });
  if (runArgs.contextRuntime) runArgs.contextRuntime = { ...runArgs.contextRuntime, prompt: used.context };
  if ('visualizeInstructions' in runArgs) runArgs.visualizeInstructions = used.visualize;
  if ('browserInstructions' in runArgs) runArgs.browserInstructions = used.browser;
  if (agentsOwn) runArgs.agentRuntime = { ...runArgs.agentRuntime, instructions: used.agent };
  else if (addedOwn) runArgs.addedInstructions = used.agent;
  if (runArgs.controlRuntime) runArgs.controlRuntime = { ...runArgs.controlRuntime, instructions: used.control };
  if (runArgs.shellRuntime) runArgs.shellRuntime = { ...runArgs.shellRuntime, instructions: used.shell };
  if (runArgs.secretsRuntime) runArgs.secretsRuntime = { ...runArgs.secretsRuntime, instructions: used.secrets };
  ctx.frozenNext = next;
  const notice = freezeNotice(agentLocale, changes);
  if (notice) runArgs.notes = [...(runArgs.notes ?? []), innerEnvelope({ kind: 'tail', at: new Date().toISOString() }, notice)];
}

async function beginTurn(ctx) {
  const { args, hooks, sessionId, prompt, backend, cwd, account, accountId, endpoint, endpointId, agentLocale,
    permissionMode, model, effort, attachments, contextRecord, hooksTurn, turn, emit,
    resolvedContext, shellHandoff } = ctx;

  // 依頼元を人が止めている間に終わった子の終了通知は、ターンを始めずに貯めてある。このターンの始めに渡す。
  // 人が止めていたか（中断の印。理由が user）は、印を消す前に読む（ownerStopped と同じ）。圧縮のターンでは渡さない（次の普通のターンで渡す）
  if (sessionId && !hooks.compact && agentTasks) {
    const stopped = interruptedOf(store.peek(sessionId)?.interrupted)?.reason === 'user';
    ctx.heldNotice = await agentTasks.takeHeld(sessionId, { stopped }).catch(err => {
      console.error("  止められている間の終了通知を渡せませんでした:", String(err?.message ?? err)); return null;
    });
    if (ctx.heldNotice) {
      ctx.heldNote = heldNoticeNote(agentLocale, completionNotice(agentLocale, ctx.heldNotice.tasks));
      await store.recordTaskNoticeReceipt(sessionId, ctx.heldNotice.tasks, 'attempting').catch(() => {});
    }
  }
  // 次のターンが始まったので中断の印を消し、走っている印を付ける（新しい会話は id が決まったとき。makeEmit の session）
  // 圧縮のターンは印も置く（落ちたら、起動で中断として残してもう一度頼む）
  if (sessionId) await store.setMeta(sessionId, { turnStartedAt: turn.startedAtMs, interrupted: null,
    ...(hooks.compact ? { compacting: { trigger: hooks.compact, at: Date.now() } } : {}) }).catch(err => {
    console.error("  ターンの開始の記録に失敗:", String(err?.message ?? err));
  });
  // 中断で止めたものがあれば、エージェントの言語で文にして発言の前に添える（圧縮のターンでは添えない）。
  // 画面には、何を伝えたかを開ける 1 行で出す（履歴は system-messages.mjs の splitInterruptionNotes が同じ行にする）。
  // 発言の吹き出しの後に送り、画面は messageId の吹き出しの前へ置く（履歴と同じ並び）
  if (sessionId && !hooks.compact) {
    const stops = (await store.get(sessionId).catch(() => null))?.stops;
    if (store.peek(sessionId)?.taskLink) void taskLinks.publish(sessionId).catch(() => {});
    ctx.interruption = interruptionNote(agentLocale, stops, stops?.reason);
  }
  if (args.messageId) emit({ type: "userMessage", messageId: args.messageId, text: String(prompt ?? ""), at: args.at, initial: true, pending: true,
    ...(args.scheduledFor ? { scheduledFor: args.scheduledFor } : {}),
    ...(args.sentBy ? { sentBy: publicSender(args.sentBy) } : {}), ...senderMark(args) });
  if (ctx.interruption && !ctx.interruption.hidden) emit({ type: 'interruptionNote', text: ctx.interruption.body, ...(args.messageId ? { messageId: args.messageId } : {}) });
  if (ctx.heldNote) emit({ type: 'interruptionNote', text: ctx.heldNote.body, ...(args.messageId ? { messageId: args.messageId } : {}) });
  broadcastRunning();
  syncRunningPoll();
  if (resolvedContext?.servers.length) emit({ type: 'activity', state: 'preparing' });
  // quiet: 設定を変えるために止めたターンの続き（resumeAfterSettings）。AI にだけ渡し、画面には何も出さない
  if (hooks.internal && !hooks.quiet) {
    await recordTaskNotice(sessionId, prompt);
    // bot の会話へ渡すチャンネルの出来事・記憶の包みは、履歴と同じ行の形で出す（splitLeadingNotes）。それ以外は、本文も載せる。
    // 画面の「タスクの結果で再開」の 1 行を開くと読める
    const rows = channelEventRows(prompt);
    if (rows.length) emit({ type: 'channelEvent', rows });
    else if (!hooks.retryUndelivered) emit({ type: 'taskNotice', text: String(prompt ?? '') });
  }
  await ctx.saveContext();
  // agy のように会話のあいだ 1 本のプロセスを生かすバックエンドには、会話ごとの同じトークンで開く（起動時にしか渡せない）
  if (resolvedContext) ctx.runtimeContext = await contextBridge.open({ runtime: resolvedContext, prompt, sessionId: turn.info.sessionId,
    ...(backend.capabilities?.plyContext === 'conversation' ? { token: conversationConnection(turn).contextToken } : {}),
    origin: localOrigin(), signal: turn.ac.signal,
    isActive: () => runtime.turns.get(turn.key) === turn && !turn.ac.signal.aborted, changed: ctx.saveContext,
    progress: ({ current, total }) => emit({ type: 'activity', state: 'preparing', current, total }),
    activity: (state, name) => emit({ type: 'activity', state, ...(name ? { name } : {}) }),
    authorize: mcpApprovalByHost(backend, permissionMode)
      ? async (serverName, toolName, input) => {
        const answer = await askPermission({ toolName: `${serverName} / ${toolName}`, input, sessionId: turn.info.sessionId, signal: turn.ac.signal, kind: 'tool', canAlways: false, locale: agentLocale, withdrawable: true });
        // 更新のために取り下げた依頼は、断りではなく取り下げの文を返す（core/context-bridge.mjs）
        return answer?.withdrawn ? { withdrawn: answer.message } : Boolean(answer?.allow);
      }
      : undefined });
  if (resolvedContext?.servers.length) emit({ type: 'activity', state: 'thinking' });
  // 再開なら id が分かっているので先に載せる。新規は session イベントで id が決まった瞬間に（makeEmit）
  if (sessionId && attachments.length) await presentAttachments(sessionId, attachments, emit);
  if (hooks.signal?.aborted) throw new Error(t('turn.aborted'));
  // Codex は走っている `!` のターンに発言を入れ、返答しないまま閉じる。終わるまで待ってから始める
  if (sessionId && shellMode(backend) === 'native' && shellRuns.runningIn(sessionId)) {
    await shellRuns.settled(sessionId, turn.ac.signal);
    if (turn.ac.signal.aborted) throw new Error(t('turn.aborted'));
  }
  // 委譲の子と bot の Claude は、CLI の自動圧縮の閾値を「固定の部分 + 空き」に下げる（親は CLI の既定のまま）
  const compactLimit = await delegatedCompaction(ctx);
  // 委譲の子は、可視化（出力は依頼元が受け取る）と pleiad_control の指示を渡さず、Claude は使わない組み込みの道具も外す
  const sessionMeta = sessionId ? await store.get(sessionId).catch(() => null) : null;
  const delegatedChild = Boolean(sessionMeta?.delegation);
  // 実行の予算（Issue #583。core/execution-budget.mjs）。このターンの始めの 1 行と、道具の結果の末尾の経過の 1 行の元。
  // 圧縮のターンには付けない。ターンごとに変わる値なので system prompt には入れず、ターンの始めの notes に入れる
  if (!hooks.compact) {
    // bot・ルーティンの行は、CLI へ渡す窓（compactLimit。Claude は線 + 33,000）ではなく、利用者に見える線（安全網の位置）と組み立て直しの位置で書く
    // 数はモデルの長さで丸めた後（組み立て直しの位置と同じ式）
    const botLine = sessionMeta?.bot
      ? { compactAt: botContextLimit(sessionMeta.contextLimit, sessionMeta.contextWindow?.windowTokens), rebuildAt: compactionMinTokens(sessionMeta) }
      : { compactAt: compactLimit };
    turn.executionBudget = executionBudget({
      kind: sessionMeta?.bot?.routineId ? 'routine' : sessionMeta?.bot ? 'bot' : delegatedChild ? 'child' : 'conversation',
      startedAtMs: turn.startedAtMs, ...botLine,
      // 委譲の子の期限と速さは、依頼元が pleiad_delegate で渡したときだけ記録にある（無ければ期限なし・資源を使ってよい）
      deadlineAtMs: delegatedChild ? sessionMeta.delegation.deadlineAtMs : null,
      pace: delegatedChild ? sessionMeta.delegation.pace : 'free',
      approvalMin: sessionMeta?.bot?.routineId ? (await botHost?.opsDeps().routines?.get({ routineId: sessionMeta.bot.routineId }).catch(() => null))?.approvalTimeoutMin : null,
    });
    turn.executionBudgetLine = budgetLine(turn.executionBudget, agentLocale);
  }
  // bot の会話なら、人格（botInstructions）と、ターンの末尾（記憶の核の写し・差分。notes）を足す。bot でなければ空
  const botExtras = await botHost?.turnExtras(turn) ?? { botInstructions: null, notes: [] };
  const notes = [...(ctx.interruption ? [ctx.interruption.text] : []), ...(ctx.heldNote ? [ctx.heldNote.text] : []), ...botExtras.notes];
  // bot の会話は、予算の行を末尾の時刻の行と 1 つにして notes に入れてある（budgetIncluded）。それ以外は、ここで別の note として足す
  // 試験だけ PLEIAD_TEST_NO_BUDGET_NOTE=1（tests/lib/test-env.mjs）で足さない。予算の行に関係ない試験の「送った本文・履歴の並び」の確かめが、毎ターンの先頭の行で崩れないように。予算の試験（tests/unit/execution-budget.mjs・server-execution-budget）は外して確かめる
  if (turn.executionBudgetLine && !botExtras.budgetIncluded && process.env.PLEIAD_TEST_NO_BUDGET_NOTE !== '1') notes.push(turnContextEnvelope(turn.executionBudgetLine));
  if (turn.info.sessionId && !ctx.hooks?.internal && !ctx.hooks?.onAccepted) {
    const meta = await store.get(turn.info.sessionId);
    if (!meta?.bot && !isInternalConversationMeta(meta)) {
      // bot でない会話へ渡すのは ToDo だけ（記憶は bot の会話にだけ渡す）。以前の版が残した sessionNotes.memory は読まず、次の保存で落ちる
      const previous = meta?.sessionNotes;
      const { items } = sessionTodos.list({ id: turn.info.sessionId });
      const { text, versions } = todoContext({ items, locale: agentLocale, previous: previous?.todos,
        wrap: body => innerEnvelope({ kind: 'tail', at: new Date().toISOString() }, body) });
      if (text) notes.push(text);
      if (text || Object.keys(previous?.todos ?? {}).length) ctx.sessionNotes = { todos: versions };
    }
  }
  // 送った設定はフォルダーの既定に覚えない（フォルダーの値は人が設定で選んだものだけ。docs/specs/host.md）
  if (!args.settings && sessionId && sessionMeta?.worktreePending) await store.setSessionData(sessionId, 'worktreePending', false);
  // 次の発言の候補（Claude はターンの中で予測を受ける。core/prompt-suggestions.mjs）。設定がオフ・委譲の子・bot・圧縮のターンでは頼まない
  const wantsSuggestion = !delegatedChild && !sessionMeta?.bot && !hooks.compact && (await store.getPrefs()).composerSuggestions !== false;
  // pleiad_agents の口と、このターンの instructions（委譲先の自動選択の ON / OFF を今の設定で決めた文。渡す文と量の記録で同じものを使う）
  const agentPort = agentConnection(turn);
  const runArgs = {
    prompt,
    messageId: args.messageId ?? null,
    ...(hooks.pendingDecision ? { pendingDecision: hooks.pendingDecision } : {}),
    ...(shellHandoff?.lines.length ? { shellAppends: shellHandoff.lines } : {}),
    ...(notes.length ? { notes } : {}),
    ...(botExtras.botInstructions ? { botInstructions: botExtras.botInstructions } : {}),
    ...(botExtras.folders ? { botFolders: botExtras.folders } : {}),
    ...(hooks.compact ? { compact: hooks.compact } : {}),
    sessionId,
    cwd,
    mode: permissionMode,
    model: model || undefined,
    effort,
    // AI の料金を払うワークスペース（会話の属する所）と使った人（core/plus/turn-billing.mjs）
    // 圧縮のターンは purpose compaction（Plus の使用量の内訳で会話本体と分ける）。会話の記録が読めなければ個人へ寄せず止める（unavailable）
    billing: await conversationBilling(conversationWorkspaceLookup, sessionId, { actorUid: args.actorUid, actorProofRef: args.actorProofRef, bot: Boolean(sessionMeta?.bot), routine: Boolean(sessionMeta?.bot?.routineId),
      internal: Boolean(hooks.internal), ...(hooks.compact ? { purpose: 'compaction' } : {}) }),
    // 渡った合図（onPromptDelivered）を呼ばないバックエンド（antigravity）もある。返答の中身が届いたら渡ったとみなす
    // 試験のサーバー（PLEIAD_BACKEND_CONTRACT=strict）では、バックエンドが出したイベントを契約（core/backends/contract.mjs）に照らす
    emit: contractEmit((event, opts) => { if (ANSWER_EVENTS.has(event?.type)) ctx.onPromptDelivered(); return emit(event, opts); }, backend.id),
    onPromptDelivered: ctx.onPromptDelivered,
    // 実行ファイルの切り替えの頼み（Codex がモデルを断られた後のやり直し）。保留の流れに通し、このターン以外が走っていなければ済ませる
    ...(backend.cliSelection ? { switchExecutable: () => codexCliSwitchForRetry(turn) } : {}),
    // 記録からの組み立て直しの区切り（conversations.mjs が start/complete/failed で呼ぶ。失敗は渡し損なわないよう内側で握りつぶす）
    onContextRebuild: (info) => recordContextRebuild(turn, info).catch(error => { console.error('  区切りの記録に失敗:', String(error?.message ?? error)); }),
    // 拒否・中断の理由をこの会話の言語で返すため、会話の言語を添えて聞く
    askPermission: request => askPermission({ ...request, locale: agentLocale, replayable: true }),
    hostInvoke: hostInvokeFor(agentLocale),
    signal: turn.ac,
    control: turn.control,
    // エージェントに渡す文（指示・ツールの説明・タイトル生成など）の言語。会話ごとに決めて保存したもの
    locale: agentLocale,
    // コンテキスト探索の置き場（agy が発言の前に足すネイティブの指示ファイルの探索）。試験の差し替え用
    scanOptions: SCAN_OPTIONS,
    visualizeInstructions: delegatedChild || !backend.capabilities?.visualize ? null : visualizeInstructions(agentLocale),
    ...(delegatedChild ? { delegatedChild: true } : {}),
    // Chrome の層が使えないホスト（Windows 以外・Electron なし）や、ブラウザーを受け取れないエージェント（印 browser）、ブラウザーの操作が「使用しない」では、環境・指示・pleiad_browser のどれも渡さない
    // Windows では agent-browser のデーモンを Pleiad が先に起こす（子のシェルのパイプをデーモンが持ったまま残らないように）
    browserEnv: !backend.capabilities?.browser || chromeConnection?.state().state === 'unsupported' || await browserOff() ? null : await browserEnvironment({ bridge: agentBrowserEndpoints, dataDir: store.dataDir, sessionId: sessionId || turn.key, unlock: turn.userInitiated,
      daemon: agentBrowserEndpoints && BROWSER_PRESTART ? await locateAgentBrowser() : null, cwd, log: line => console.log(`  ${line}`) }).catch(error => { console.error('agent browser unavailable:', error.message); return null; }),
    browserInstructions: null,
    // pleiad_browser。エージェントのブラウザー（Chrome）を渡すターンだけ（下で入れる）
    browserRuntime: null,
    // pleiad_computer（url・headers・instructions）。使えない・オフ・対応しないエージェントなら null（computerRuntimeFor）
    computerRuntime: await computerRuntimeFor(turn),
    // pleiad_control（操作の一覧）。印 plyControl のあるエージェントに渡す。env は会話のシェルへ渡す CLI の接続情報
    // 委譲の子には指示（約 0.2k）だけ渡さない。MCP は残す: 子の設定変更の承認を依頼元へ中継する口が pleiad_control を通るため
    controlRuntime: !backend.capabilities?.plyControl ? null : delegatedChild ? { ...controlRuntimeFor(turn), instructions: null } : controlRuntimeFor(turn),
    // pleiad_shell。受け取れるエージェントだけ。nativeOff ならエージェントのシェルのツールを切る（§3）
    shellRuntime: await shellRuntimeFor(turn),
    // Pleiad の指示を受け取るが委譲の橋を持たないバックエンドだけ addedInstructions で渡す（橋を持つものは agentRuntime.instructions の後ろに足す）
    addedInstructions: backend.capabilities?.plyInstructions && !backend.capabilities?.plyAgents ? withAdded(null, contextRecord.added) : null,
    contextRuntime: backend.capabilities?.plyContext ? ctx.runtimeContext : null,
    // Hooks を Pleiad がそろえるターンだけ（担当がエージェントなら渡さない。エージェントの設定の hooks がそのまま動く）
    ...(hooksTurn?.runtime ? { hooksRuntime: hooksTurn.runtime } : {}),
    // 橋は会話ごとに使い回すので、Pleiad の指示はターンごとにここで足す（設定の変更が始まっている会話にも次のターンから効く）
    agentRuntime: !backend.capabilities?.plyAgents ? null : { ...agentPort, instructions: withAdded(agentPort.instructions, contextRecord.added) },
    // アカウント: Claude は専用フォルダ（束縛したバックエンドが整える）、ほかのエージェントはアカウントの置き場と資格情報
    ...(account ? { account } : {}),
    // 互換の接続先（キーを含む。backend の中でだけ使い、ログ・イベントには出さない。core/compat-endpoints.mjs）
    ...(endpoint ? { endpoint } : {}),
    ...(compactLimit ? (usesTokenThreshold(backend) ? { autoCompactThreshold: compactLimit } : { autoCompactWindow: compactLimit }) : {}),
    ...(wantsSuggestion ? { promptSuggestions: true } : {}),
  };
  if (runArgs.browserEnv) {
    // 中継へ渡したキー。新規会話の id 決定での付け替え（rebind）と、承認の問い合わせ（getAgent）がこれで照合する
    turn.browserRelayId = sessionId || turn.key;
    // 新しい会話は設定の chromeNewProfile で始まる（id が決まったら rebind で会話のメタに書く）
    if (!sessionId) await chromeProfiles?.startNew(turn.key).catch(error => console.error('  chrome-profile: the new conversation profile was not applied:', String(error?.message ?? error)));
    chromeHandoffs?.turnChanged(sessionId || turn.key, true);
    // 使ってよいプロフィールが 2 つ以上なら、選び方と一覧（メモ付き）を足す。読めなければ一覧なしで始める（ターンを止めない）
    const instructionProfiles = await chromeProfiles?.forInstructions().catch(error => { console.error('  chrome-profile: the instruction list was not built:', String(error?.message ?? error)); return []; }) ?? [];
    runArgs.browserInstructions = browserInstruction(runArgs.browserEnv, agentLocale, agentT, instructionProfiles);
    runArgs.browserRuntime = browserRuntimeFor(turn);
  }
  // 秘密情報と変数。この会話の場所に渡す環境変数（シェルにだけ入る）と、名前だけの一覧の文。圧縮のターンには渡さない
  turn.secretsEnabled = !hooks.compact && Boolean(backend.capabilities?.secrets);
  // 下で読む前の世代を控える。読んだ後〜エージェントの起動までに変わったときだけ、起動の前に読み直す
  turn.secretsGen = secretsGen;
  turn.control.readSecretsEnv = () => readSecretsEnvIfChanged(turn);
  if (turn.secretsEnabled) {
    // env file 経由（CLAUDE_ENV_FILE）のエージェントは Bash のシェルにだけ届く。文の出し分けは性質の印から（agent-marks.mjs）
    const secretsRuntime = await secretsRuntimeFor(cwd, agentLocale, { browser: Boolean(runArgs.browserRuntime), envFile: Boolean(backend.traits?.secretsViaEnvFile), sessionId });
    if (secretsRuntime) runArgs.secretsRuntime = secretsRuntime;
  }
  // pleiad_shell のコマンドへ渡す、会話のシェルの環境変数（エージェントのシェルと同じ: ブラウザー・CLI の接続・秘密情報）
  conversationConnection(turn).shellEnv = { ...(runArgs.browserEnv ?? {}), ...(runArgs.controlRuntime?.env ?? {}) };
  await applyPromptFreeze(ctx, runArgs, agentPort);
  // Pleiad が足した文の量（右パネルの「指示の量」）。このターンで渡す文が出そろったここで数え、変わったときだけ記録し直す
  const parts = pleiadInstructionParts({ plyAgents: Boolean(backend.capabilities?.plyAgents), context: ctx.runtimeContext?.sections ?? null,
    visualize: runArgs.visualizeInstructions, browser: runArgs.browserInstructions, agents: agentPort.instructions, added: contextRecord.added,
    computer: computerPrompt(runArgs.computerRuntime, { locale: agentLocale, agent: backend.id }), control: runArgs.controlRuntime?.instructions ?? null,
    secrets: runArgs.secretsRuntime?.instructions ?? null, shell: runArgs.shellRuntime?.instructions ?? null });
  if (JSON.stringify(parts) !== JSON.stringify(contextRecord.plyParts ?? null)) { contextRecord.plyParts = parts; await ctx.saveContext(); }
  ctx.runArgs = gateRunArgs(runArgs, backend.capabilities);
}

/**
 * ターンの自動圧縮の設定。Claude は窓、Codex と Grok は閾値（トークン数）を受け取る。
 * 委譲の子: 閾値 = 固定の部分 + 空き（delegatedHeadroom）。固定の部分は、子自身の値 → 同じ作業場所・同じモデルの直近の子 → 定数の順
 * （別のモデルの値は使わない。モデルで固定の部分が違い、小さい値を引くと圧縮が空回りする）。線を選んである子（人・依頼元・空回りの自動の広げ）はその線。
 * 使った閾値と内訳をタスクの記録（compaction）に残す。新しい会話の最初の返答が出す contextBase を覚えるため、ターンに作業場所とモデルを付ける（makeEmit）。
 * bot: 線（選んでいなければ BOT_CONTEXT_LIMIT_DEFAULT = 組み立て直しの位置 + 5 万。ターンの途中で育ちすぎたときの安全網）を、選んだ線と同じ経路で渡す
 */
async function delegatedCompaction({ backend, sessionId, cwd, model, turn }) {
  if (!backend.capabilities?.autoCompactWindow || !sessionId) return null;
  const meta = await store.get(sessionId);
  const limitOf = plan => plan?.window ?? plan?.threshold ?? null;
  // bot は線を選んでいなくても既定の線（25 万）を、選んだ線と同じ経路に通す
  const line = validContextLimit(meta.contextLimit) ? meta.contextLimit : meta.bot ? BOT_CONTEXT_LIMIT_DEFAULT : null;
  const chosen = line ? await turnCompactLimit(backend, line, { meta, endpointRow, readListed: () => listedContextTokens(backend, model, cwd) }) : null;
  // bot は固定の部分を測らない。CLI の線は bot の線（選んでいなければ既定の 25 万）そのもので、選んだ線と同じ経路（turnCompactLimit → contextLimitWindow）で
  // モデルの長さに丸める。「線 − 5 万（下限 7 万）」にするのは組み立て直しの線（botRebuildTokens）だけ。自動圧縮が全体でオフなら付けない
  if (!meta.delegation) {
    if (meta.bot) return compactionSettings.enabled ? chosen : null;
    return chosen;
  }
  turn.contextBaseKey = { cwd, model: model || '' };
  // 委譲の子で線を選んであれば、固定の部分 + 空きの見積もりの代わりにその線を使う（記録は残さない）。
  // 線がモデルの長さ以上（chosen が null = CLI の既定のままで足りる）でも見積もりへ戻らない。戻ると、空回りでモデルの長さまで広げた線が
  // 「固定の部分 + 空き」へ縮んでしまう
  if (line) {
    const changed = await agentTasks?.compaction(sessionId, null).catch(() => null);
    if (changed) emitGlobal({ type: 'agentTaskChanged', sessionId: null, taskId: changed });
    return chosen;
  }
  const own = meta.contextBase?.tokens;
  const base = validContextBase(own) ? { tokens: own, source: 'own' } : contextBases.estimate(turn.contextBaseKey);
  const plan = delegatedCompactPlan(compactionSettings, base, process.env, backend);
  const recorded = plan ? { threshold: plan.threshold, base: plan.base, source: plan.source, headroom: plan.headroom } : null;
  const changed = await agentTasks?.compaction(sessionId, recorded).catch(() => null);
  if (changed) emitGlobal({ type: 'agentTaskChanged', sessionId: null, taskId: changed });
  return limitOf(plan);
}

/** 委譲の子の線の今の値。人か依頼元が選んだ線、無ければ前のターンに付けた閾値（行の compaction）。分からなければ null */
async function childLineOf(sessionId, row = null) {
  const chosen = (await store.get(sessionId).catch(() => null))?.contextLimit;
  if (validContextLimit(chosen)) return chosen;
  const threshold = row?.compaction?.threshold;
  return Number.isFinite(threshold) ? threshold : null;
}

/** 子のモデルの長さ（トークン）。接続先の宣言 → エージェントの一覧 → 測った窓の順。分からなければ null */
async function childModelTokens(backend, meta) {
  const declared = meta.compatEndpoint ? (await endpointRow(meta.compatEndpoint).catch(() => null))?.options?.contextTokens : null;
  const listed = Number.isInteger(declared) && declared > 0 ? declared : await listedContextTokens(backend, meta.model, meta.cwd).catch(() => null);
  const measured = meta.contextWindow?.windowTokens;
  return [listed, measured].find(n => Number.isInteger(n) && n > 0) ?? null;
}

/**
 * 委譲の子の自動圧縮の線を決める。空回りの自動の広げ（widenIdleLine）と、依頼元の pleiad_task_send の contextLimit が通る 1 つの入口。
 * 会話の contextLimit に書く（人が委譲の画面で選ぶのと同じ値・同じ口 reserveTurnSettings）。
 * 走っている CLI の窓は、SDK の applyFlagSettings でも変わらない（環境変数 CLAUDE_CODE_AUTO_COMPACT_WINDOW が優先され、起動時の設定だけが効く）ので、
 * 走っているターンは止めて同じ会話で続ける（execute の続きのターン。設定を変えて止めたときと同じで、依頼元へ完了は返さない）。
 * 返り: 'restart'（走っているターンを止めて続ける）| 'nextTurn'（走っているターンが無い・止められない。次のターンから）| 'unchanged'（同じ線）
 */
async function setChildLine(sessionId, line) {
  const same = (await store.get(sessionId))?.contextLimit === line;
  if (!same) await reserveTurnSettings({ sessionId, contextLimit: line });
  const turn = runtime.turns.get(sessionId);
  const execution = taskExecutions.get(sessionId);
  if (same) return 'unchanged';
  // 付け直したターン・外から起きたターン（restartable でない）、裏の作業だけを待つターン、圧縮そのもののターンは止めない
  if (!turn || !execution?.restartable || turn.ac.signal.aborted || turn.outcome || turn.compactTrigger || turn.info.phase === 'waiting') return 'nextTurn';
  execution.lineRestart = true;
  await stopTurnForSettings(sessionId, turn, { wait: false });
  return 'restart';
}

/**
 * 委譲の子の圧縮が 1 回終わった（makeEmit）。回数・時間を台帳に足す。自動圧縮が、前の自動圧縮の終わりから COMPACT_IDLE_INTERVAL_MS 以内に
 * また始まっていたら、圧縮しては戻る空回りなので線を広げる。依頼元は起こさない
 */
async function noteChildCompaction(sessionId, { startedAt, auto }) {
  const endedAt = Date.now();
  const noted = await agentTasks?.compacted(sessionId, { endedAt, ms: endedAt - startedAt, auto });
  if (!noted) return;
  emitGlobal({ type: 'agentTaskChanged', sessionId: null, taskId: noted.taskId });
  if (auto && noted.previousAutoEndAt != null && startedAt - noted.previousAutoEndAt < COMPACT_IDLE_INTERVAL_MS) await widenIdleLine(sessionId, noted.taskId, startedAt - noted.previousAutoEndAt);
}

/**
 * 空回りの自動の広げ。線を「固定の部分 + 空き × 2」にし、続けて空回りするたびにもう 2 倍にする（モデルの長さまで）。
 * 広げたことは依頼元の次の知らせに添える（起こさない）。モデルの長さまで広げても空回りするときだけ、依頼元を起こして知らせる
 */
async function widenIdleLine(sessionId, taskId, intervalMs) {
  const backend = await resolveBackendForSession(sessionId);
  const meta = await store.get(sessionId);
  if (!backend?.capabilities?.autoCompactWindow || !meta?.delegation) return;
  const row = agentTasks.get(taskId);
  const line = await childLineOf(sessionId, row);
  // 線を付けていない（自動圧縮がオフ）子は、空回りもしない
  if (line == null) return;
  const modelTokens = await childModelTokens(backend, meta);
  const cap = effectiveContextLimit(CONTEXT_LIMIT_MAX, modelTokens);
  const intervalMinutes = Math.round(intervalMs / 60_000);
  if (line >= cap) {
    if (await agentTasks.lineStuck(sessionId, { line, intervalMinutes })) emitGlobal({ type: 'agentTaskChanged', sessionId: null, taskId });
    return;
  }
  const own = meta.contextBase?.tokens;
  const base = [row?.compaction?.base, own, contextBases.estimate({ cwd: meta.cwd, model: meta.model || '' })?.tokens].find(validContextBase) ?? DEFAULT_CONTEXT_BASE;
  // 倍にした値は上限（cap）で丸めてから渡す（effectiveContextLimit は保存の上限を超えると null を返し、setChildLine に渡すと線が消える）
  const next = widenedContextLimit({ line, base, headroom: compactionSettings.delegatedHeadroom, cap });
  await agentTasks.lineWidened(sessionId, { from: line, to: next, intervalMinutes, atModelLength: next >= cap });
  await setChildLine(sessionId, next);
  emitGlobal({ type: 'agentTaskChanged', sessionId: null, taskId });
}

async function listedContextTokens(backend, model, cwd) {
  const models = await backend.models(cwd, { passive: true }).catch(() => null);
  const entry = models?.[model ?? ''];
  const listed = entry?.contextTokens ?? entry?.contextWindowTokens ?? (entry?.resolvesTo ? models?.[entry.resolvesTo]?.contextTokens ?? models?.[entry.resolvesTo]?.contextWindowTokens : undefined);
  return listed;
}

/** 委譲の子の新しい会話の最初の返答が出した固定の部分（contextBase）を、子自身の値と直近の値に残す */
function rememberContextBase(turn, tokens) {
  const sessionId = turn.info.sessionId;
  if (!turn.contextBaseKey || !sessionId || !validContextBase(tokens)) return;
  store.setSessionData(sessionId, 'contextBase', { tokens, at: Date.now() })
    .catch(err => console.error('  委譲の子の固定の部分を記録できませんでした:', String(err?.message ?? err)));
  void contextBases.remember({ ...turn.contextBaseKey, tokens });
}

/** バックエンドの host の口（in-process の MCP）から操作の一覧を呼ぶ。ターンを始めるとき（beginTurn）と付け直すとき（adoptTurn） */
function hostInvokeFor(agentLocale) {
  return (op, args) => (async () => {
    const result = await opsRegistry.invoke({ by: 'agent', via: 'mcp', sessionId: args.sessionId }, op, args, opsDeps(agentLocale));
    if (!result.ok) throw new Error(result.error);
    return result.result;
  })();
}

async function launchTurn(ctx, dispatch = null) {
  // ここで git は走らせない（遅いファイルシステムでターンの始まりを待たせない）
  const { turn, backend, hooks, runArgs } = ctx;
  await hooks.beforeDelivery?.();
  if (dispatch) {
    if (await dispatch() === false) return { requeue: true, beforeInvoke: true };
    ctx.dispatchStartedAt = performance.now();
  }
  ctx.backendInvoked = true;
  ctx.backendInvokedAt = Date.now();
  return hooks.compact && backend.compact
    ? await backend.compact({ ...runArgs, trigger: hooks.compact })
    : await backend.runTurn(runArgs);
}

async function afterResult(ctx, result) {
  const { turn, emit, hooks, sessionId, attachments, prompt } = ctx;
  // カスタムエージェントが読めない分のネイティブ指示をバックエンドが発言の前に足した（agy。issue #107）。
  // 何を渡したかを会話の記録に残す（毎ターン。渡さなかった・読めなかったターンは null）
  if (ctx.contextRecord && result && Object.hasOwn(result, 'nativeInjected')) {
    ctx.contextRecord.nativeInjected = result.nativeInjected ?? null;
    await ctx.saveContext().catch(() => {});
  }
  if (hooks.compact && !turn.compaction?.phase?.match(/^complete$/)) {
    emit({ type: 'compaction', phase: 'failed', trigger: hooks.compact,
      reason: result?.compactionFailureReason || turn.compaction?.reason || t('compaction.noCompletion') });
  }
  if (hooks.compact && turn.outcome == null) emit({ type: 'turnResult', outcome: 'ok' });
  // 相手が別のターンを走らせていて、何も届かなかった。
  // 完了ではない。送信待ちへ戻し（message-queue）、そのターンが終わってから送り直す
  if (result?.requeue) turn.outcome = "requeue";
  await turn.visualizations.close();
  // Complete any accepted steering write before releasing the live snapshot.
  if (sessionId) await outbox.settleSteering(sessionId);
  if (turn.info.sessionId) {
    await turn.setup;
    if (attachments.length || turn.steeredAttachments?.length) {
      for (let seen = 0; seen < turn.presentWrites.length;) {
        const batch = turn.presentWrites.slice(seen);
        seen = turn.presentWrites.length;
        await Promise.all(batch);
      }
      // 中断の後に添えた文は発言から切り分けてから照らす（history.loadTranscript と同じ）。bot の会話ではチャンネル包みの行（channelEvent）も元の prompt と照らす
      const shownMessages = await ctx.backend.getMessages(turn.info.sessionId);
      const messages = splitLeadingNotes(shownMessages);
      const record = await conversation(turn.info.sessionId).catch(() => null);
      const sourceMessages = Array.isArray(record?.messages) ? record.messages : shownMessages;
      const channelTextByUuid = new Map(sourceMessages.filter(m => m?.role === 'user' && m.uuid).map(m => [m.uuid, stripMetaLeadingNotes(m.text)]));
      let cursor = ctx.baselineLength;
      // 付け直したターン（restoreTurn）の札は本文の代わりにハッシュを持つ（core/turn-card.mjs）
      const sameText = (text, a) => (a.promptHash ? promptHash(text) === a.promptHash : text === a.prompt);
      const matches = (m, a) => (m.role === 'user' && sameText(m.text, a))
        || (m.kind === 'channelEvent' && Boolean(m.uuid) && channelTextByUuid.has(m.uuid) && sameText(channelTextByUuid.get(m.uuid), a));
      for (const attachment of [{ key: turn.presentKey, ...(ctx.card ? { promptHash: ctx.card.promptHash } : { prompt }) }, ...(turn.steeredAttachments ?? [])]) {
        const index = messages.findIndex((m, i) => i >= cursor && matches(m, attachment));
        if (index < 0) continue;
        cursor = index + 1;
        await history.anchorAttachments(turn.info.sessionId, attachment.key, messages[index].uuid);
      }
    }
    await store.setMeta(turn.info.sessionId, { lastModified: Date.now() }).catch(() => {});
  }
}

async function driveTurn(ctx, start) {
  const { turn, emit, hooks, sessionId, args } = ctx;
  // バックエンドを呼ぶ前に戻した（canInvoke）。後始末の失敗で turn.outcome が変わっても 'requeue' を返す
  let beforeInvoke = false;
  let undelivered = false;
  try {
    const result = await start();
    undelivered = result?.undelivered === true;
    if (result?.beforeInvoke) {
      beforeInvoke = true;
      turn.outcome = 'requeue';
    } else {
      await afterResult(ctx, result);
    }
  } catch (err) {
    undelivered ||= err?.undelivered === true || (!ctx.backendInvoked && !!err?.connectorsError);
    if (hooks.compact && turn.compaction?.phase !== 'complete') emit({ type: 'compaction', phase: 'failed', trigger: hooks.compact,
      reason: String(err?.message ?? err) });
    // 発言を渡した後に失敗したターンでも、バックエンドが注入した分は記録に残す（agy のネイティブ指示。issue #107）
    if (ctx.contextRecord && err?.nativeInjected) { ctx.contextRecord.nativeInjected = err.nativeInjected; }
    if (ctx.resolvedContext) { ctx.contextRecord.report.status = 'failed'; await ctx.saveContext().catch(() => {}); }
    else if (ctx.contextRecord && err?.nativeInjected) await ctx.saveContext().catch(() => {});
    if (!turn.errorShown) {
      if (turn.backend.traits?.failureDiagnostics) turn.failureReason = { source: 'server.catch', error: String(err?.message ?? err).slice(0, 1000) };
      // コネクターの検査で止めた。会話の失敗の行が直す入口（ログインし直す・再送する）を出す。
      // undelivered: 発言は渡っていない（送信待ちの「送れませんでした」に戻る）。画面は発言の下の行で直させ、送り直しは送信待ちの再送で行う
      const ce = err?.connectorsError;
      emit({ type: "turnResult", outcome: "error", error: String(err?.message ?? err),
        ...(ce ? { kind: 'auth', pristine: true, connectorsError: ce, backend: turn.backend.id,
          auth: { mode: 'connectorsLogin', accountId: ce.accountId ?? '', name: ce.accountName || null },
          ...(args.messageId && (err?.undelivered || !ctx.backendInvoked || !ctx.initialDelivered) ? { messageId: args.messageId, undelivered: true } : {}) } : {}) });
    }
    // プロンプトを渡す前に失敗した（backends/undelivered.mjs）。送信済みにしたままだと、本文がどこにも残らず消える。
    // 送信待ちの「失敗」に戻し、利用者に再送か取り消しを選ばせる
    if ((err?.undelivered || !ctx.backendInvoked || !ctx.initialDelivered) && sessionId && args.messageId) {
      // 渡った合図を出せないバックエンド（性質 promptDelivery = false）では、合図が無い=渡っていないとは言えない。
      // 届いているかもしれない発言を自動で送り直すとネイティブの履歴に二重に登るので、結果不明（unknown）に落とす
      const uncertain = !err?.undelivered && ctx.backendInvoked && !ctx.initialDelivered && !turn.backend.traits?.promptDelivery;
      await (uncertain
        ? outbox.uncertain(sessionId, args.messageId, String(err?.message ?? err))
        : outbox.undelivered(sessionId, args.messageId, String(err?.message ?? err), err?.connectorsError ?? null)).catch(() => {});
    }
    if (!ctx.didStart) throw err;
  } finally {
    await closeTurn(ctx);
    hooks.signal?.removeEventListener("abort", ctx.abortFromTask);
  }
  if (hooks.retryUndelivered && undelivered && !ctx.acceptedSent) return 'undelivered';
  // 設定を変えるために止めたターンは、送信待ちの列には「終わった」と返す（列を止めない。message-queue の pause）
  return beforeInvoke ? 'requeue' : turn.abortReason === 'settings' && turn.outcome === 'aborted' ? 'ok' : turn.outcome;
}

/** ターンの締め（driveTurn の後始末）。送信待ち・表示・コンテキスト・git の終わりを書き、endTurn で終える */
async function closeTurn(ctx) {
  const { turn, emit, sessionId, args } = ctx;
  if (args.settings && !ctx.initialDelivered) recordSendPhase('sendAgentStartup', sessionId, ctx.dispatchStartedAt, 'error');
  // 渡らずに終わった `!` の行は、また「渡さない」を切り替えられる
  if (ctx.shellHandoff && !ctx.shellHanded) shellRuns.release(sessionId, ctx.shellHandoff);
  // 渡らずに終わった、止められている間の終了通知は pending に戻す（普通の配送か、次のターンの始めに渡る）
  if (ctx.heldNotice && !ctx.heldNoticeTaken) {
    ctx.heldNoticeTaken = true;
    await store.recordTaskNoticeReceipt(sessionId, ctx.heldNotice.tasks, 'undelivered').catch(() => {});
    await ctx.heldNotice.settle('undelivered').catch(e => console.error('  止められている間の終了通知を戻せませんでした:', String(e?.message ?? e)));
  }
  // ターンは始まったが渡った合図（initialDelivered）の無いまま終わった発言は、送信済みのままだと本文がどこにも残らず消える。
  // 未達（failed）に戻し、再送か取り消しを選ばせる（requeue は送信待ちに戻るので触らない。catch で戻した分は undelivered がそのまま通る）。
  // 渡った合図を出せないバックエンド（性質 promptDelivery = false。antigravity）では、届いたまま無出力で終わることがあるので、
  // 失敗（再開で自動再送される）にせず結果不明（unknown）にして、利用者に確かめて選ばせる
  if (ctx.didStart && sessionId && args.messageId && !ctx.initialDelivered && turn.outcome !== 'requeue')
    await (turn.backend.traits?.promptDelivery
      ? outbox.undelivered(sessionId, args.messageId, t('queue.undelivered'))
      : outbox.uncertain(sessionId, args.messageId, t('queue.uncertain'))).catch(() => {});
  // 設定を変えるために止めた（applyReservedNow）ときは、送信待ちを止めない（続きの送信が新しい設定の最初の発言になる）
  if (ctx.didStart && turn.outcome !== 'ok' && turn.outcome !== 'requeue' && turn.abortReason !== 'settings') await outbox.pause(sessionId).catch(() => {});
  await turn.visualizations.close().catch(err => {
    if (turn.backend.traits?.failureDiagnostics) turn.failureReason = { source: 'visualizations.close', error: String(err?.message ?? err).slice(0, 1000) };
    emit({ type: 'turnResult', outcome: 'error', error: t('turn.visualizationSaveFailed', { error: err.message }) });
  });
  await Promise.allSettled([ctx.runtimeContext?.close()]);
  await ctx.saveContext().catch(() => {
    if (turn.backend.traits?.failureDiagnostics) turn.failureReason = { source: 'saveContext', error: t('turn.contextSaveFailed') };
    emit({ type: 'turnResult', outcome: 'error', error: t('turn.contextSaveFailed') });
  });
  // 作った PR の覚え書きを残す（作った瞬間に書いた分は、変わらないので書かない）
  if (turn.gitCalls && turn.info.sessionId) await recordPrs(turn.info.sessionId, turn.gitCalls.events());
  await endTurn(turn, emit, { record: ctx.didStart });
}

async function releaseTurn(sessionId, { adopted = false } = {}) {
  if (!adopted && sessionId) unmarkSwitching(sessionId);
  completionNotices.changed(sessionId);
  notifyFree(sessionId);
  await kickQueued();
}

// ---- 付け直し（無停止の更新 2b-4。docs/specs/host.md）----------------------

/** 出している承認のカード（中継の複製・設定の変更の承認・ホストへ任せた子の承認を除く）の id。札の waits */
const openWaitIds = sessionId => !sessionId ? [] : [...runtime.waiting]
  .filter(([, w]) => waitAttachesToTurn(w) && blocksTurn(w) && w.payload.sessionId === sessionId).map(([id]) => id);

/** 完了通知の本文を札に置く文字数の上限。長い結果が載る通知で札が上限を超えないよう、本文は切る（付け直した先の画面の通知の一行が短くなるだけ。ハッシュと元の文字数は残す） */
const NOTICE_CARD_CHARS = 4000;

/**
 * 札の途中送信の欄（steers。docs/specs/host.md の 3）: 渡った合図（userMessage.delivered / dropped）を待っている控えを、項目の id ごとに
 * 「誰が待っているか」（waiters）と一緒にまとめる。送信待ちの項目の受理（pendingSteers）・走っている依頼元へ渡した完了通知（liveNotices）・
 * 子のターンへ渡した追加指示（liveInstructions と、agentTasks の steers の claim）。bot の liveSteers は bot の会話を付け直さないので入れない。
 * Claude の pendingSteers（CLI の uuid との組）は 2c が backendCard に足す。付け直す側は restoreSteers で同じ控えを作り直す
 */
function steersOf(turn) {
  const sessionId = turn.info.sessionId;
  const steers = {};
  const add = (id, waiter, detail = {}) => { const entry = steers[id] ??= { waiters: [] }; entry.waiters.push(waiter); Object.assign(entry, detail); };
  for (const id of turn.pendingSteers ?? []) add(id, 'pendingSteers');
  for (const [id, notice] of liveNotices) {
    if (notice.owner !== sessionId) continue;
    add(id, 'liveNotices', { notice: { prompt: notice.prompt.slice(0, NOTICE_CARD_CHARS), promptHash: promptHash(notice.prompt), promptChars: notice.prompt.length,
      items: notice.items, ...(notice.settingNotices ? { settingNotices: notice.settingNotices } : {}) } });
  }
  for (const [id, sent] of liveInstructions) {
    if (sent.sessionId !== sessionId) continue;
    add(id, 'liveInstructions', { taskId: sent.taskId, instructionIds: sent.instructionIds });
    add(id, 'agentTasks');
  }
  return steers;
}

/**
 * 札の steers から、付け直すターンの途中送信の控えを作り直す（steersOf の逆。restoreTurn が呼ぶ）。戻り値は pendingSteers の id の集合。
 * texts は、このターンの transcript の人の発言（ハッシュ -> 本文）。札で切った完了通知の本文は、折り込まれていればここから戻す（2c）
 */
function restoreSteers(sessionId, steers, texts = new Map()) {
  const pending = new Set();
  for (const [id, entry] of Object.entries(steers)) {
    if (entry.waiters.includes('pendingSteers')) pending.add(id);
    const notice = entry.waiters.includes('liveNotices') ? entry.notice : null;
    if (notice && typeof notice.prompt === 'string' && Array.isArray(notice.items)) {
      const prompt = notice.promptChars > notice.prompt.length ? texts.get(notice.promptHash) ?? notice.prompt : notice.prompt;
      liveNotices.set(id, noticeEntry(sessionId, prompt, notice.items.map(x => ({ taskId: String(x?.taskId ?? ''), revision: x?.revision ?? 0, noticeId: typeof x?.noticeId === 'string' ? x.noticeId : null })),
        Array.isArray(notice.settingNotices) ? notice.settingNotices : null));
    }
    if (entry.waiters.includes('liveInstructions') && typeof entry.taskId === 'string' && Array.isArray(entry.instructionIds)) {
      liveInstructions.set(id, { sessionId, taskId: entry.taskId, instructionIds: entry.instructionIds.filter(x => typeof x === 'string') });
    }
  }
  return pending;
}

/** ターンの札（cardOf の { card, secrets }）。会話の口のトークン・出している承認の id・途中送信の控え・委譲の子の実行の控えを足す。作れなければ投げる */
function heldTurnCard(ctx) {
  const { turn } = ctx;
  const entry = agentConnections.get(turn.key);
  // pleiad_context の口は、会話のあいだ同じ値で開くバックエンド（agy）でなければ、ターンごとの値で開く（launchTurn）。CLI が持つのはその値なので、札にはその値を置く
  // （付け直す側の adoptTurn が同じ値で開き直す。2c）
  const live = /^Bearer ([a-f0-9]{64})$/.exec(ctx.runtimeContext?.headers?.Authorization ?? '')?.[1] ?? null;
  const tokens = entry ? { ...connectionTokens(entry), ...(live ? { context: live } : {}) } : null;
  // バックエンドの欄（backendCard）は、保持役に子を載せるバックエンドが control.backendCard で渡す（Claude の途中送信の控え・費用の基準など。2c）
  return cardOf({ ...ctx, initialDelivered: ctx.initialDelivered || botHost?.initialDeliveredFor(turn.info.sessionId),
    backendCard: turn.control?.backendCard?.() ?? null, connectionTokens: tokens, waits: openWaitIds(turn.info.sessionId),
    stopping: Boolean(turn.info.stopping || turn.ac.signal.aborted), steers: steersOf(turn), execution: taskExecutions.get(turn.info.sessionId) ?? null,
    botLiveSteers: botHost?.liveSteersFor?.(turn.info.sessionId) ?? [],
    botManual: botHost?.enablement.finishing(turn.info.sessionId) ?? false,
    botItemIds: botHost?.itemIdsFor?.(turn.info.sessionId) ?? [],
    botCallers: botHost?.callersFor?.(turn.info.sessionId) ?? [] });
}

/**
 * 札の置き直し（無停止の更新 2b-6）。保持役に子を載せるバックエンドは、ターンの control に holder: { label(card) } を渡す（置き直す口）。
 * 札の中身が変わるたび（ターンの始まり・渡った合図・承認の出入り・中断の始まり・途中送信の添付・git の撮影）にここへ来て、保持役の子の札（label）を
 * 置き直す。サーバーが落ちた（更新・強制終了）とき、新しいサーバーが付け直すのは、この札を読んで。
 * 同じ tick の呼び出しは 1 回にまとめる（変わった後の値を置く）。バックエンドを呼ぶ前・会話の id が決まる前・手を離した後・終わった後は置かない
 */
function touchCard(turn) {
  if (!turn?.control?.holder || turn.cardPending || turn.ended) return;
  turn.cardPending = true;
  setImmediate(() => {
    turn.cardPending = false;
    const ctx = turnContexts.get(turn);
    if (!ctx || turn.ended || !turn.info.sessionId || !ctx.backendInvoked) return;
    writeTurnCard(turn, ctx);
  });
}

/** 保持役の入力へ先行させる必要がある札は、遅延まとめを待たず同じ接続へ書く。TCP の順序で札を先に届ける */
function writeTurnCard(turn, ctx = turnContexts.get(turn), { requireRestorable = false } = {}) {
  if (!ctx || turn.ended || !turn.info.sessionId || !ctx.backendInvoked) return false;
  try {
    const { card } = heldTurnCard(ctx);
    if (requireRestorable) {
      const fields = restoreFields(card);
      if (!fields?.presentKey || !fields.connectionTokens?.context) return false;
    }
    return turn.control.holder.label(card) !== false;
  }
  catch (e) { console.error(`  札を保持役に置き直せない（${turn.info.sessionId}）:`, String(e?.message ?? e)); return false; }
}

/**
 * このターンの子は保持役に居るか（札を置く口 control.holder を持つバックエンドの、バックエンドを呼んだ後のターン）。
 * 起動の復元で拾えるので、更新・落ちたときでも止まらない。切り替えの待ちの表示（running の held）が使う
 */
function heldTurn(turn) {
  const ctx = turn && turnContexts.get(turn);
  return Boolean(ctx?.backendInvoked && turn.control?.holder && !turn.ended && turn.info.sessionId);
}

/** 札から付け直せるか（writeTurnCard の requireRestorable と同じ見方。札は置かない。running の updateStops が 4 秒ごとに見る） */
function restorableCard(turn, ctx = turnContexts.get(turn)) {
  if (!ctx) return false;
  try {
    const fields = restoreFields(heldTurnCard(ctx).card);
    return Boolean(fields?.presentKey && fields.connectionTokens?.context);
  } catch { return false; }
}

/**
 * 付け直しに要る記録（ターンの印から後）が保持役の上限で欠けていないかを探る（docs/specs/host.md）。札の口が intact を持つバックエンド
 * （Claude・fake の held。印の通番を正確に知っているもの）だけ。控えは turn.recordProbe = { at, lost, pending }。欠けは戻らないので、lost になったら探り直さない。
 * 欠けたのを初めて見たら running を配り直す（画面の更新の印をすぐ出す）。fresh: true は前の結果の古さによらず読み直す（更新の門）。
 * 戻りは欠けていれば false、欠けていなければ true、探れない・答えが無いときは null
 */
function probeRecord(turn, { fresh = false } = {}) {
  const intact = turn?.control?.holder?.intact;
  if (typeof intact !== 'function' || turn.ended) return Promise.resolve(null);
  const probe = turn.recordProbe ??= { at: 0, lost: false, pending: null, last: null };
  if (probe.lost) return Promise.resolve(false);
  if (!probe.pending && !fresh && Date.now() - probe.at < RECORD_PROBE_INTERVAL_MS) return Promise.resolve(probe.last);
  probe.pending ??= Promise.resolve().then(() => intact()).catch(() => null).then(result => {
    probe.at = Date.now();
    probe.pending = null;
    probe.last = result;
    if (result === false && !probe.lost) {
      probe.lost = true;
      console.log(`  ターンの記録が保持役の上限で欠けた（${turn.info.sessionId}）: このターンは更新で付け直せない`);
      if (!turn.ended) void broadcastRunning();
    }
    return result;
  });
  return probe.pending;
}

/**
 * 今更新すると、このターンは新しいサーバーへ引き継げないか（更新の前の知らせ。running のターンの updateStops）。理由の名前を返し、引き継げれば null。
 * update-lock が断る条件と同じ: 付け直しに要る記録が欠けた（truncated）・保持役に居ない（unheld）・バックエンドが付け直せない（unadoptable）・札から作り直せない（card）。
 * 記録の欠けのほかは、バックエンドを呼んでから UPDATE_STOPS_SETTLE_MS 経つまで判じない（子を保持役に載せて札の口を渡すまでの間に、印が一瞬出ないように）。
 * 名前付きパイプで main とつながっていない起動（utilityProcess・npm start）は、更新でターンを引き継がない（main は preserveTurns を付けず、
 * 走っているターンがあれば update-lock がまとめて断る）ので、記録の欠けのほかは付けない
 */
function updateStopReason(turn) {
  if (turn.recordProbe?.lost) return 'truncated';
  if (!mainLink) return null;
  const ctx = turnContexts.get(turn);
  if (!ctx?.backendInvoked || turn.ended || Date.now() - (ctx.backendInvokedAt ?? 0) < UPDATE_STOPS_SETTLE_MS) return null;
  if (!heldTurn(turn)) return 'unheld';
  if (!turn.backend?.adoptTurn) return 'unadoptable';
  if (!restorableCard(turn, ctx)) return 'card';
  return null;
}

/**
 * 更新を押す前の印（running の updateStops）。update-lock と同じ正本の preNotice: true の理由だけを載せる。
 * replayable でターンごと引き継げる承認・更新時に取り下げられる承認、中継の写し・複製、detached は残存ブロックではないので載せない。
 * 返り値: { count, truncated, reasons: [{ id, sessionIds }] }。count は理由をまたいだ会話のユニーク数
 */
function updatePreStops(turnRows) {
  const empty = { count: 0, truncated: 0, reasons: [] };
  const sessionsByReason = new Map();
  const add = (id, sessionId) => {
    if (!UPDATE_BLOCKER_REASONS[id]?.preNotice || typeof sessionId !== 'string' || !sessionId) return;
    if (!sessionsByReason.has(id)) sessionsByReason.set(id, new Set());
    sessionsByReason.get(id).add(sessionId);
  };
  for (const row of turnRows) {
    if (!row.updateStops) continue;
    add(row.updateStops === 'truncated' ? 'truncated' : 'nonResumable', row.sessionId);
  }
  const preservedSessions = new Set(turnRows.filter(row => !row.updateStops).map(row => row.sessionId).filter(Boolean));
  const preservedTasks = new Set([...runtime.turns.values()].filter(turn => preservedSessions.has(turn.info.sessionId)).map(turn => {
    const ctx = turnContexts.get(turn);
    return ctx?.taskId ?? ctx?.hooks?.taskId;
  }).filter(Boolean));
  for (const wait of runtime.waiting.values()) {
    if (!waitBlocksUpdate(wait) || !blocksTurn(wait) || wait.withdrawable === true) continue;
    if (wait.replayable && preservedSessions.has(wait.origin)) continue;
    add('approvals', wait.payload?.sessionId ?? wait.origin);
  }
  const blockers = agentTasks?.restartBlockers({ preservedTasks, handover: childWaitsOnHandover, preserve: true, resumeQueued: Boolean(mainLink) }) ?? [];
  for (const blocker of blockers) {
    if (blocker.settling || blocker.status === 'cancelling' || blocker.preparing) continue;
    add('delegation', blocker.sessionId ?? blocker.parentSessionId);
  }
  for (const sessionId of [...new Set([...runtime.background.keys(), ...shellBridge.sessionsWithJobs()])].filter(unheldBackground)) add('background', sessionId);
  const all = new Set();
  for (const ids of sessionsByReason.values()) for (const id of ids) all.add(id);
  return {
    count: all.size,
    truncated: sessionsByReason.get('truncated')?.size ?? 0,
    reasons: [...sessionsByReason].map(([id, ids]) => ({ id, count: ids.size, sessionIds: [...ids] })),
  };
}

/**
 * 札と付け直す元（core/adopt.mjs の source）から、走っているターン（runtime.turns の 1 件と ctx）を組み立てて登録する。
 * 起動時の後片付け（送信待ちの戻し・中断の記録）より前に呼ぶ。口を開き直すのと記録を流すのは、待ち受けの後の adoptTurn。
 * 札や記録が不完全なときや、バックエンドや bot の配達の記録を復元できないときは投げる。起動時の中断処理に任せる。
 * bot の配達、圧縮、委譲の実行は、札の種別に応じて付け直す。
 */
async function restoreTurn(card, source) {
  if (Buffer.byteLength(JSON.stringify(card ?? null), 'utf8') > CARD_MAX_BYTES) throw new Error('card too large');
  const fields = restoreFields(card);
  if (!fields) throw new Error('unknown card version');
  const { sessionId, startedAtMs } = fields;
  if (!sessionId || fields.key !== sessionId) throw new Error('no session id');
  if (await discardQueuedBotMessage(sessionId, { at: startedAtMs })) throw botHost.enablement.error();
  if (runtime.turns.has(sessionId)) throw new Error('already running');
  if (!fields.presentKey || !fields.connectionTokens?.context) throw new Error('card is incomplete');
  let backend = getBackend(fields.backendId);
  if (!backend?.adoptTurn) throw new Error(`backend cannot adopt: ${fields.backendId}`);
  // main がつながる前に復号を待たない（秘密の復号は main に頼むが、main とのパイプはこの付け直しの後に立つ。待つと起動が上限まで止まる）。
  // 引き継ぐ CLI の専用ホームにある認証をバックエンドが検証する。登録した Claude アカウントは、一覧の行（名前）とコネクターの設定だけを読む
  let restoredAccount = null;
  if (!fields.endpointId && fields.accountId) {
    if (accountKind(backend) === 'agent') {
      restoredAccount = await agentAccounts.get(fields.accountId);
      if (!restoredAccount || restoredAccount.backend !== backend.id) throw new Error(t('accounts.deleted'));
      backend = await backendForAccount(backend, restoredAccount);
    } else if (accountKind(backend) === 'token') {
      const entry = await claudeAccounts.get(fields.accountId);
      const config = entry ? await claudeAccountConnectors.settings.read(entry.id) : null;
      if (entry) restoredAccount = { ...entry, connectors: config.enabled === true };
    }
  }
  const meta = await store.get(sessionId);
  // 札が、この会話の走っている印（turnStartedAt）のターンのものか。合わない札は前の版のターンのもの
  if (!meta.turnStartedAt || meta.turnStartedAt !== startedAtMs) throw new Error('turn mismatch');
  // 圧縮も保持役の記録から続ける。付け直せない場合だけ interrupted の印を使って起動後に再試行する。
  // 委譲の子は、タスクの id が分かるときだけ（結果の確定は adoptChild が agentTasks へ引き継ぐ。2b-7）
  const taskId = meta.delegation ? (meta.delegation.taskId ?? null) : null;
  if (meta.delegation && (!taskId || (fields.taskId && fields.taskId !== taskId))) throw new Error('not adoptable');
  if (!Number.isInteger(source?.state?.marks?.[ADOPT_TURN_MARK])) throw new Error('no turn mark');
  if (source.state.truncated) throw new Error('record truncated');
  if (!source.attachable) throw new Error('child cannot be attached');

  // ターンの前の履歴（T1）。付け直しの時点の履歴にはこのターンの途中の発言が入っているので、札の切り口で切る。
  // このターンの present（turnKey）は記録の再生が積むので外す
  const transcript = await history.loadTranscript(sessionId, backend).catch(() => ({ messages: [], presents: [] }));
  const lastAt = fields.baseline.lastUuid ? transcript.messages.findIndex(m => m.uuid === fields.baseline.lastUuid) : -1;
  const count = lastAt >= 0 ? lastAt + 1 : Math.min(fields.baseline.count, transcript.messages.length);
  const turnKeys = new Set([fields.presentKey, ...fields.steeredAttachments.map(a => a.key)]);
  const baseline = { ...transcript, messages: transcript.messages.slice(0, count),
    presents: (transcript.presents ?? []).filter(p => !turnKeys.has(p.turnKey)) };
  // 発言の本文は札に入れていない（core/turn-card.mjs）。履歴の切り口の後ろか、送信待ちの項目から引き、ハッシュで突き合わせる
  const queued = fields.messageId ? (await outbox.list(sessionId).catch(() => [])).find(m => m.id === fields.messageId) : null;
  const restoredSteers = (await outbox.list(sessionId).catch(() => []))
    .filter(item => item.status === 'sending' && Object.hasOwn(fields.steers, item.id) && typeof item.args?.prompt === 'string')
    .filter(item => !transcript.messages.slice(count).some(message => message.role === 'user' && message.text === item.args.prompt))
    .map(item => ({ id: item.id, prompt: item.args.prompt }));
  const prompt = [...transcript.messages.slice(count).filter(m => m.role === 'user').map(m => m.text), queued?.args?.prompt]
    .find(text => typeof text === 'string' && promptHash(text) === fields.promptHash) ?? '';

  const cwd = meta.cwd ?? fields.cwd;
  const agentLocale = fields.agentLocale;
  // 会話の記録の写し（store.get は記録そのものを返す。そのまま持つと、ターンの途中の変更が saveContext の「変わっていない」の判定で書かれない）
  const contextRecord = structuredClone(meta.contextSession ?? null);
  const turn = {
    stream: {
      ...structuredClone(baseline),
      user: fields.internal ? null : { role: 'user', text: prompt, at: fields.user?.at ?? new Date(startedAtMs).toISOString(), backend: backend.id },
      initialMessageId: fields.messageId,
      events: [],
    },
    key: sessionId,
    ac: new AbortController(),
    abortReason: fields.abortReason,
    startedAtMs,
    userSentAt: fields.userSentAt ?? startedAtMs,
    backend,
    authAccount: restoredAccount ? { id: restoredAccount.id, name: restoredAccount.name } : null,
    connectorsEnabled: Boolean(restoredAccount?.connectors),
    agentLocale,
    control: { handle: null, touch: () => touchCard(turn), onReady: () => {
      outbox.kick(sessionId).catch(() => {});
      agentTasks?.sendQueued(sessionId).catch(() => {});
      notifyFree(turn.info.sessionId ?? sessionId);   // 途中送信を受けられるようになった（立ち上がり中に渡せず待っていた知らせを渡し直す）
    } },
    outcome: null,
    compactTrigger: fields.compactTrigger,
    // 予約の版は compactionScheduler のメモリの値。待ち受けの後（adoptTurn）で取り直す（T15）
    compactionRevision: null,
    userInitiated: !fields.internal,
    compaction: null,
    compactionWrite: Promise.resolve(),
    contextWindow: null,
    contextRecord,
    taskHints: new Map(),
    pastSubagents: fields.pastSubagents,
    subagentOrigins: new Map(),
    presentKey: fields.presentKey,
    presentWrites: [],
    // 渡った合図を待つ途中送信の控え。付け直しでは札の steers から作り直す（restoreSteers。作るのは下の登録の前）
    pendingSteers: new Set(),
    ended: false,
    // id は決まっている（付け直すのは id が決まったターンだけ。T5）。id 決定時の書き込みは済んでいる（T36）
    setup: Promise.resolve(),
    ...(fields.steeredAttachments.length ? { steeredAttachments: fields.steeredAttachments } : {}),
    ...(fields.browserRelayId ? { browserRelayId: fields.browserRelayId } : {}),
    info: {
      sessionId,
      backend: backend.id,
      startedAt: new Date(startedAtMs).toISOString(),
      cwd,
      mode: meta.mode ?? fields.permissionMode,
      model: meta.model ?? fields.model ?? '',
      effort: meta.effort ?? fields.effort,
      endpoint: fields.endpointId,
      account: fields.accountId,
      status: null,
      attachments: fields.attachments,
      phase: 'active',
      background: [],
    },
  };
  // 止め始めていたターン（T7）。中断をもう一度送るのは adoptTurn
  if (fields.stopping) turn.info.stopping = true;
  turn.savedHookLeaks = savedHookLeaks(contextRecord?.hooks, startedAtMs);
  // 古い版がターンのカードに書いた fields.git（ターン開始時の変更の記録）は読まない。
  turn.ac.signal.addEventListener('abort', () => { turn.stops ??= captureStops(turn); touchCard(turn); }, { once: true });
  turn.worktreeId = (await worktreeHost.worktrees.byPath(cwd).catch(() => null))?.id ?? null;
  turn.gitCalls = createCallTracker();
  const emit = makeEmit(turn);
  turn.visualizations = createVisualizationCollector({
    access: fileAccess,
    dataDir: VIZ_BUNDLE_DIR,
    publish: async payload => {
      const record = await history.recordPresent(sessionId, { ...payload, turnKey: turn.presentKey });
      emit({ type: 'present', sessionId, ...record }, { recorded: true });
    },
  });
  const ctx = {
    args: { sessionId, prompt, messageId: fields.messageId, at: fields.userSentAt, scheduledFor: fields.scheduledFor, sentBy: fields.sentBy },
    hooks: { internal: fields.internal, ...(taskId ? { taskId } : {}) },
    sessionId,
    prompt,
    backend,
    cwd,
    account: restoredAccount,
    connectors: null,
    accountId: fields.accountId,
    endpoint: null,
    endpointId: fields.endpointId,
    agentLocale,
    permissionMode: turn.info.mode,
    model: turn.info.model,
    effort: turn.info.effort,
    attachments: fields.attachments,
    baselineLength: count,
    policy: contextRecord?.policy ?? null,
    resolvedContext: null,
    contextRecord,
    hooksTurn: null,
    turn,
    emit,
    abortFromTask: () => {},
    // 付け直すのはバックエンドを呼んだ後のターンだけ（L4）
    didStart: true,
    backendInvoked: true,
    backendInvokedAt: Date.now(),
    // pleiad_context の口（contextBridge.open）は、待ち受けの後の adoptTurn が札のトークンで開き直す（外部 MCP は起こし直す。呼び出しの最中の分は戻らない。R15）
    runtimeContext: null,
    initialDelivered: fields.delivery.initialDelivered,
    interruption: fields.interruption,
    interruptionTaken: fields.delivery.interruptionTaken,
    shellHandoff: fields.shellHandoff,
    shellHanded: fields.delivery.shellHanded,
    runArgs: null,
    card: fields,
    restoredSteers,
    // 委譲の子のターン: タスクの id と実行の控え（結果の確定は adoptChild。rejections・streamed は再生の出来事から作り直る。waitingSince は札）
    taskId,
    execution: taskId ? newExecution(fields.delegation) : null,
  };
  bindTurnContext(ctx);
  turnContexts.set(turn, ctx);
  if (meta.bot && !fields.compactTrigger && !await botHost?.restoreTurn(turn, fields)) throw new Error('bot turn cannot be restored');
  turn.secretsEnabled = !fields.compactTrigger && Boolean(backend.capabilities?.secrets);
  // 付け直し（無停止の更新）は、旧サーバーの間の変更を知らないので必ず読み直す
  turn.secretsGen = -1;
  turn.control.readSecretsEnv = () => readSecretsEnvIfChanged(turn);
  runtime.turns.set(turn.key, turn);
  // 途中送信の控え（札の steers）。登録の後に作り直す（ここから先は投げない）
  // 札で切った完了通知の本文は、折り込まれていれば transcript の人の発言にある（Claude）。ハッシュで引いて戻す
  const texts = new Map(transcript.messages.slice(count).filter(m => m.role === 'user' && typeof m.text === 'string').map(m => [promptHash(m.text), m.text]));
  turn.pendingSteers = restoreSteers(sessionId, fields.steers, texts);
  if (ctx.execution) taskExecutions.set(sessionId, ctx.execution);
  return ctx;
}

/**
 * 付け直しの入口（無停止の更新 2b-4）: 札と付け直す元から走っているターンの制御を作り、driveTurn で締める（締めの道は通常のターンと 1 本。R2）。
 * ctx は restoreTurn の戻り値（起動では、後片付けより前に登録しておき、待ち受けの後にこれを呼ぶ）。無ければここで組み立てる。
 * 会話の口は札のトークンで開き直す（restoreConnection。待ち受けの後でないと開けない）。記録は backend.adoptTurn が流す
 * （印から ack までは再生。makeEmit の replay）。付け直せなかったら、そのターンを restart の中断で締める（起動時の後片付けと同じ印）
 */
async function adoptTurn(card, source, ctx = null, { abandon = null, onConnection = () => {} } = {}) {
  ctx ??= await restoreTurn(card, source);
  const { turn, sessionId, backend, agentLocale } = ctx;
  const emit = ctx.emit;
  let retryCompact = null;
  const releaseUpdateGate = updateGate.enter({ turn: true, label: 'adoptTurn', sessionId: ctx?.card?.sessionId ?? card?.sessionId ?? null });
  // pleiad_context の口は下で開き直す。それまでに CLI から届いた呼び出しは断らずに待たせる（待ち受けた直後から呼べる。外部の MCP の起こし直しは数秒かかりうる）
  const contextToken = ctx.card.connectionTokens?.context;
  const releaseContext = contextToken ? contextBridge.reserve(contextToken) : () => {};
  try {
    turn.compactionRevision = compactionScheduler.revision(sessionId);
    const drive = () => driveTurn(ctx, async () => {
      // 再生の終わりに 1 回ずつ（makeEmit が再生では走らせない分。§4.4）
      let replayed = false, settled = false;
      // 子の始末がバックエンドへ移ったか（adoptTurn が最後まで済んだ。以後は Claude は held.finish で止め、Antigravity は会話の寿命で次の発言を待つ）。
      // adoptTurn を呼んだだけでは移っていない: 記録の再生（欠け・読めない区切りのファイル）で、子に付ける前に投げうる
      let handedOver = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        botHost?.onTurnReplayEnd(turn);
        watchChildBackground(turn);
        broadcastRunning();
        if (turn.info.phase === 'waiting') outbox.kick(sessionId).catch(() => {});
      };
      try {
        // 待ち受けのポートが取れず付け直しをあきらめた（起動の待ち受け。MCP の口の URL が変わるので付け直せない。§3 の 9）
        if (abandon) throw new Error(abandon);
        if (await discardQueuedBotMessage(sessionId, { at: ctx.card.startedAtMs })) throw botHost.enablement.error();
        restoreConnection({ key: turn.key, sessionId, locale: agentLocale, tokens: ctx.card.connectionTokens, computerBackend: backend.id });
        onConnection();   // 口を戻した。起動の途中で保留した MCP の呼び出しを通せる（起動の mcpGate）
        broadcastRunning();
        syncRunningPoll();
        // Pleiad の Hooks の登録（札の hooks があるターン）。Claude は 2 回目の initialize でコールバックを渡し直す（2c）ので、今の設定で組み直す。
        // 記録（contextRecord.hooks）は札の会話の記録のまま。組めなければ渡さない（そのターンの残りで Pleiad の Hooks が動かない）
        const hooksTurn = ctx.card.hooks && backend.capabilities?.hooks ? await prepareHooksTurn({ agent: backend.id, cwd: ctx.cwd, ctx: { plyHooks, hooksConfig, hooksAgents, dataDir: store.dataDir, findNode: findNodeOnPath,
          context: { owners: ctx.policy?.owners ?? {}, delivered: false } } }).catch(e => { console.error(`  Hooks を組み直せない（${sessionId}）:`, String(e?.message ?? e)); return null; }) : null;
        // pleiad_context の口（Pleiad がコンテキストを担当する会話。2c）。札のトークンで開き直す。外部の stdio MCP は、保持役の子が居ればその子のまま
        // （状態が残る）、居なければこのターンのために起こし直す（R15。ツールの名前は項目の id とツールの名前から決まるので同じ）。
        // 開けなければ口の無いまま続ける（CLI の pleiad_context の呼び出しが失敗する）。CLI は口の URL・ヘッダーを持っているので、バックエンドには渡さない
        if (managed(ctx.policy) && acceptsPleiadContext(backend, ctx.policy)) {
          try {
            const agentId = ctx.policy?.agent ?? backend.id;
            const resolved = await resolveRuntime(ctx.policy, { ...SCAN_OPTIONS, plyServers: await plyMcp.scanInput(), snapshots: CONTEXT_SNAPSHOTS, locale: agentLocale, agent: agentId,
              devinImportsStopped: await hooksAgents.importsStoppedFor(agentId, ctx.cwd) });
            const opened = await contextBridge.open({ runtime: resolved, prompt: ctx.prompt, sessionId, token: ctx.card.connectionTokens.context, restarted: true,
              origin: localOrigin(), signal: turn.ac.signal, isActive: () => runtime.turns.get(turn.key) === turn && !turn.ac.signal.aborted,
              activity: (state, name) => emit({ type: 'activity', state, ...(name ? { name } : {}) }) });
            ctx.runtimeContext = opened;
            const kept = opened.held?.length ?? 0;
            console.log(`  pleiad_context の口を開き直した（${sessionId}）: 外部の MCP ${resolved.servers.length} 件（保持役の子のまま ${kept} 件、起こし直した ${resolved.servers.length - kept} 件）`);
          } catch (e) { console.error(`  pleiad_context の口を開き直せない（${sessionId}）:`, String(e?.message ?? e)); }
        }
        releaseContext();
        // 付け直しでも秘密情報以外の既存の環境を保つ。OpenCode の再送と pleiad_shell が同じ接続情報を使う。
        const browserEnv = !backend.capabilities?.browser || chromeConnection?.state().state === 'unsupported' || await browserOff() ? null
          : await browserEnvironment({ bridge: agentBrowserEndpoints, dataDir: store.dataDir, sessionId, cwd: ctx.cwd }).catch(() => null);
        const controlRuntime = backend.capabilities?.plyControl ? controlRuntimeFor(turn) : null;
        conversationConnection(turn).shellEnv = { ...(browserEnv ?? {}), ...(controlRuntime?.env ?? {}) };
        ctx.runArgs = {
          sessionId, cwd: ctx.cwd, mode: ctx.permissionMode, model: ctx.model || undefined, effort: ctx.effort,
          browserEnv, controlRuntime,
          card: ctx.card.backendCard, source, ...(ctx.account ? { account: ctx.account } : {}), ...(ctx.connectors ? { connectors: ctx.connectors } : {}),
          restoredSteers: ctx.restoredSteers,
          ...(hooksTurn?.runtime ? { hooksRuntime: hooksTurn.runtime } : {}),
          emit: contractEmit((event, opts) => {
            if (opts?.replay) replayed = true;
            else { if (replayed) settle(); if (ANSWER_EVENTS.has(event?.type)) ctx.onPromptDelivered(); }
            return emit(event, opts);
          }, backend.id),
          onPromptDelivered: ctx.onPromptDelivered,
          askPermission: request => askPermission({ ...request, locale: agentLocale, replayable: true }),
          hostInvoke: hostInvokeFor(agentLocale),
          signal: turn.ac,
          control: turn.control,
          locale: agentLocale,
        };
        gateRunArgs(ctx.runArgs, backend.capabilities);
        // 止め始めていたターン（T7）は、中断をもう一度送る（旧サーバーの中断が子に届いたか分からない。届いていても重ねて送って害は無い）。理由は札のまま。
        // 記録の再生は止めない（実行中のスナップショットは印から全部作る）。子への書き込みは付け直した後に出る（core/adopt.mjs の holderSource）
        if (ctx.card.stopping) {
          turn.ac.abort();
          emit({ type: 'activity', state: 'stopping' });
        }
        const result = await backend.adoptTurn(ctx.runArgs);
        handedOver = true;
        if (replayed) settle();
        console.log(`  ターンを付け直した（${sessionId}）: 記録 ${source.state.id}・ack ${source.acked ?? source.state.acked}`);
        return result;
      } catch (err) {
        ctx.adoptionFailed = true;
        console.error(`  ターンを付け直せなかった（${sessionId}）:`, String(err?.message ?? err));
        if (turn.compactTrigger) retryCompact = turn.compactTrigger;
        releaseContext();
        turn.abortReason = 'restart';
        emit({ type: 'turnResult', outcome: 'aborted' });
        // 付け直せなかった子（待ち受けのポート・bot の配達の取り消し・adoptTurn の失敗）は、持ち主のいない CLI として残る（保持役は親がつながっている間、止めない）。
        // 止めて記録を捨てる（holderSource の abandon。購読もやめる）。adoptTurn が途中まで付けてから投げても、生かしておく持ち主はいない
        // （バックエンドが止め済みなら abandon は止められなかったと返すだけ）。Codex・OpenCode の展開した元（共有の子）は abandon を持たないので止めず、
        // 付け直しの待ちだけ外す（共有の app-server の frame を預かっている）
        if (!handedOver && typeof source.abandon === 'function') {
          const exited = await source.abandon();
          console.log(`  付け直せなかった子を${exited ? '止めた' : '止められなかった'}（${sessionId}・記録 ${source.state.id}）`);
        } else source.dispose?.();
        return { sessionId };
      }
    });
    if (!await botSession(sessionId)) return await drive();
    return await botHost.enablement.track(sessionId, ctx.card.botManual, async (signal) => {
      const stop = () => turn.ac.abort();
      if (signal?.aborted) stop();
      signal?.addEventListener('abort', stop, { once: true });
      try { return await drive(); }
      finally { signal?.removeEventListener('abort', stop); }
    });
  } finally {
    releaseUpdateGate();
    releaseContext();
    // session・activity は承認の再提示より先に届く。askPermission の登録も非同期なので、
    // 初期の出来事では取り下げず、ターンの終わりで出し直されなかった行を確定する。
    finalizeAdoptedCards(sessionId);
    // 札の承認のうち、出し直されず決着の行も付かなかったもの（答えが旧サーバーの手を離す前後で記録に入った・付け直しをあきらめた）の通知の一覧の行を畳む。
    // 決着済みの行には何もしない（出し直して答えた承認は、その答えで決着している）
    for (const id of ctx.card.waits) void inboxSources.permissionSettled({ id, answer: { messageKey: 'turnEnded' } });
    await releaseTurn(sessionId, { adopted: true });
    if (retryCompact) setImmediate(() => compactConversation(sessionId, retryCompact).catch(async err => {
      await compactionStartFailed(sessionId, retryCompact, err);
      await store.setMeta(sessionId, { compacting: null }).catch(() => {});
    }));
  }
}

/**
 * 起動で付け直すターンを読み、登録する（restoreTurn）。**条件を付けない**: 保持役に居る子のうち、札とターンの印を持つものを
 * 自分の分として拾う（core/adopt.mjs の readHolderSources）。utilityProcess 起動でも保持役を使う。
 * 付け直せない元は子を止めて記録を捨て（holderSource の abandon）、ターンは起動時の restart の回復（中断）に任せる
 */
async function restoreAdoptedTurns() {
  const failed = err => {
    startupHolderUnreadable = true;
    console.error('  付け直す元を読めませんでした:', String(err?.message ?? err));
    return [];
  };
  const root = holderRootFor({ dataDir: store.dataDir });
  const sources = root ? await readHolderSources({ dataDir: store.dataDir, root, appVersion: APP_VERSION, log: console.log,
    observeChildren(client, children) {
      startupHolder = client;
      client.on('exit', ({ id }) => startupHeldChildren.delete(id));
      for (const child of children) if (child.alive) startupHeldChildren.set(child.id, child);
    },
  }).catch(failed) : [];
  const adopted = [], abandoned = [];
  for (const source of sources) {
    const card = source.state.label;
    try { adopted.push({ card, source, ctx: await restoreTurn(card, source) }); }
    catch (err) {
      console.error(`  ターンを付け直せない（記録 ${source.id}）:`, String(err?.message ?? err));
      // 付け直せない子は、持ち主のいないまま入力を待ち続ける。ここで止めて記録を捨てる（ターンは起動時の restart の回復が中断で締める）。
      // Codex・OpenCode の展開した元（共有の子）は abandon を持たない。待つのは、後の taskStopUnconfirmed が止まった子を数えないため
      if (typeof source.abandon === 'function') abandoned.push(source.abandon().then(exited => {
        console.log(`  付け直せない子を${exited ? '止めた' : '止められなかった'}（記録 ${source.id}）`);
      }));
      else source.dispose?.();
    }
  }
  await Promise.all(abandoned);
  return adopted;
}

// ---- 前の起動が残した承認・質問のカード ----------------------------------------
// 付け直したターンが同じ id で出し直したカードは、記録の再生の間に runtime.waiting へ戻る（core/waiting-cards.mjs の put が印を付ける）。
// 出し直されなかった行は、黙って消さずに「止めたもの」（stops）と permissionSettled で取り下げを届ける。
// ターンの外の待ち（outlivesTurn。Chrome の接続・ログイン）は waits、ターンの中のカードは approvals に残す。
// 設定の変更の承認（detached）は、台帳（core/setting-approvals.mjs）が起動で「取り下げ」を会話へ届けるので、ここでは stops を足さない。
const cardsFinalized = new Set();

/** カード 1 枚を取り下げる（DB の行を消し、stops と画面の決着を残す） */
async function withdrawCards(rows) {
  if (!rows.length) return;
  const stops = new Map(), closed = new Map();
  for (const row of rows) {
    const sessionId = row.origin ?? row.sessionId;
    if (!row.detached && sessionId) {
      const list = row.outlivesTurn ? 'waits' : 'approvals';
      const item = row.outlivesTurn ? waitStop(row.id, row.payload ?? {}) : approvalStop(row.id, row.payload ?? {});
      // 行の target・toolName は切り詰める前の payload から作った値（payload の入力は落ちていることがある）
      if (row.target) item.target = row.target;
      if (row.toolName) item.tool = row.toolName;
      const entry = stops.get(sessionId) ?? { approvals: [], waits: [] };
      entry[list].push(item);
      stops.set(sessionId, entry);
    }
    // 再起動で閉じた質問は、理由（restart）と中身を会話に残す（Issue #231。中身が切り詰められたカードは残せない）
    if (row.payload?.kind === 'question' && !closedQuestionIds.has(row.id)) {
      const key = row.payload.sessionId ?? row.sessionId;
      const entry = closedQuestionEntry(row.id, { ...row.payload, sessionId: key });
      if (entry) {
        closedQuestionIds.add(row.id);
        closed.set(key, [...(closed.get(key) ?? []), { ...entry, reason: 'restart' }]);
      }
    }
    // 開いている画面のカードを畳み、スマホの通知と通知の一覧のあなた待ちを決着させる
    pushNotifier.approvalResolved({ id: row.id, sessionId: row.sessionId });
    void inboxSources.permissionSettled({ id: row.id, answer: { messageKey: 'turnEnded' } });
    botHost?.onPermission({ id: row.id, ...(row.payload ?? {}) }, 'settled');
  }
  for (const [sessionId, patch] of stops) {
    const lists = Object.fromEntries(Object.entries(patch).filter(([, list]) => list.length));
    await store.addStops(sessionId, { ...lists, reason: 'restart' }).catch(error => {
      console.error(`  取り下げた承認・待ちを会話に残せませんでした（${sessionId}）:`, String(error?.message ?? error));
    });
  }
  for (const [sessionId, items] of closed) await recordClosedQuestions(sessionId, items);
  waitingCards.remove(rows.map(row => row.id));
  console.log(`  前の起動が残した承認・質問のカード ${rows.length} 件を取り下げた（会話へ届ける）`);
}

/**
 * 起動で、付け直さない会話のカードを取り下げる。付け直すターンの分は、記録の再生が終わってから（finalizeAdoptedCards）
 */
async function readRestorableAgentDecisions() {
  const pending = new Map();
  for (const row of restoredCards.values()) {
    if (!row.origin || !row.payload?.toolUseID || pending.has(row.origin)) continue;
    try {
      const record = await conversation(row.origin);
      if (!record?.nativeId) continue;
      const decision = await getBackend(record.backend)?.getPendingDecision?.(record.nativeId);
      if (decision?.id === row.payload.toolUseID) pending.set(row.origin, { decision, cardId: row.id });
    } catch (error) {
      console.error('Could not read Pleiad Agent decision:', String(error?.message ?? error));
    }
  }
  return pending;
}

async function withdrawRestoredCards(adopting, restoring) {
  const adopted = new Set(adopting.map(item => item.ctx?.sessionId).filter(Boolean));
  const rows = waitingCards.unclaimed().filter(row => !adopted.has(row.origin) && !adopted.has(row.sessionId) && restoring.get(row.origin)?.cardId !== row.id);
  if (!rows.length) return;
  await withdrawCards(rows);
}

/** 付け直したターンが終わった（出し直されなかったカードを取り下げる。1 会話 1 回） */
function finalizeAdoptedCards(sessionId) {
  if (!sessionId || cardsFinalized.has(sessionId)) return;
  cardsFinalized.add(sessionId);
  const rows = waitingCards.unclaimed(sessionId);
  if (rows.length) void withdrawCards(rows).catch(error => console.error(`  取り下げに失敗（${sessionId}）:`, String(error?.message ?? error)));
}

/**
 * ターンの後始末。使用量と完了時刻を残し、turnEnd を出して一覧から外す。
 * requeue（相手が別のターンを走らせていて何も届かなかった）は完了ではないので、使用量も完了時刻も残さない。
 */
async function endTurn(turn, emit, { record = true } = {}) {
  if (turn.ended) return;
  turn.ended = true;
  const requeued = turn.outcome === "requeue";
  const completedAt = requeued ? null : Date.now();
  // 中断で終わった（バックエンドが aborted を返した。止めた後に失敗として終わったものも含む）なら、会話に中断として残す。
  // 時刻は completedAt と同じ値にする（確認済みの印 readAt は completedAt で丸めるので、ずらすと未読から戻れない）
  const limited = !requeued && turn.outcome === 'limited';
  const stopped = !requeued && (limited || turn.outcome === "aborted" || (turn.ac.signal.aborted && turn.outcome !== "ok"));
  // 上限で止まった会話は自動では再開しない。解除時刻がもう過ぎている（取得元が古い）なら、分からないものとして残す
  // 作業中の設定の変更のために止めた（settings）ターンは中断として残さない。すぐ新しい設定で続きのターンが始まり、
  // 利用者には「変えました」の跡の行だけを見せる
  const settingsStop = stopped && !limited && turn.abortReason === 'settings';
  // ログインが切れて（401・トークンの失効）止まったターン（Issue #232）。会話を開き直しても「ログイン切れ（どのアカウント）」と
  // ログインし直す入口が出るように、中断（reason: auth）として残す。止めたもの（承認待ち・裏の作業）も記録する
  const authStop = !requeued && !stopped && turn.outcome === 'error' && Boolean(turn.authFailure);
  const interrupted = limited ? { at: completedAt, reason: 'limit', ...turn.limit, resetsAt: limitResetsAt(turn.limit?.resetsAt, completedAt) }
    : stopped && !settingsStop ? { at: completedAt, reason: turn.abortReason ?? "user" }
    : authStop ? { at: completedAt, reason: 'auth', backend: turn.authFailure.backend, auth: authOfInterrupt(turn.authFailure.auth) } : null;
  if (authStop && !turn.stops) turn.stops = captureStops(turn);
  if (record && !requeued) await usageStore.record({ ...turn.usage, id: turn.presentKey, backend: turn.backend.id, sessionId: turn.info.sessionId })
    .catch(() => { console.error('  使用量を記録できませんでした'); });
  if (turn.backend.traits?.failureDiagnostics && turn.info.sessionId && (turn.outcome === 'error' || turn.outcome === 'limited' || turn.failureReason?.source === 'backend.afterReply')) {
    // 失敗の理由を残すエージェント（traits.failureDiagnostics）。項目の名前は最初に使った agy の名前のまま（保存の形）
    const previous = (await store.get(turn.info.sessionId).catch(() => ({}))).antigravityFailures ?? [];
    await store.setSessionData(turn.info.sessionId, 'antigravityFailures', [...previous, {
      at: completedAt, outcome: turn.outcome, ...(turn.failureReason ?? { source: 'unknown', error: '' }),
    }].slice(-16)).catch(err => console.error('  agy の失敗理由を記録できませんでした:', String(err?.message ?? err)));
  }
  if (turn.info.sessionId) {
    await turn.setup?.catch(() => {});
    await turn.compactionWrite;
    if (turn.contextWindow) {
      await store.setSessionData(turn.info.sessionId, 'contextWindow', turn.contextWindow).catch(() => {});
      // 区切りの記録で見積もり（0.70 トークン/字）にしていた afterTokens を、このターンの実際の使用量で置き換える（区切りの札の数を本物に）
      if (Number.isFinite(turn.contextWindow.usedTokens)) {
        const rebuilds = (await store.get(turn.info.sessionId).catch(() => null))?.rebuilds;
        const estimated = rebuilds?.findLast(e => e.phase === 'complete' && e.afterEstimated);
        if (estimated) {
          const entry = { ...estimated, afterTokens: turn.contextWindow.usedTokens };
          delete entry.afterEstimated;
          await store.setSessionData(turn.info.sessionId, 'rebuilds', rebuilds.map(e => e.id === entry.id ? entry : e)).catch(() => {});
          emitGlobal({ type: 'contextRebuild', sessionId: turn.info.sessionId, ...entry });
        }
      }
    }
    if (turn.hookRuns?.length) {
      const previous = (await store.get(turn.info.sessionId).catch(() => ({}))).hookRuns ?? [];
      await store.setSessionData(turn.info.sessionId, 'hookRuns', trimHookRuns([...previous, ...turn.hookRuns])).catch(() => {});
      turn.hookRuns = [];
    }
    // 走っている印（turnStartedAt）はどの終わり方でも片付ける。requeue は何も届いていないので完了も中断も書かない
    // 始まらなかったターン（record が false）は前の中断の印を消さない（開始で消していないので）
    const patch = requeued ? { turnStartedAt: null }
      : { completedAt, turnStartedAt: null, ...(turn.compactTrigger ? { compacting: null } : {}), ...(record || stopped ? { interrupted } : {}) };
    if (!requeued && store.peek(turn.info.sessionId)?.taskLink) patch.taskLinkFailed = turn.outcome !== 'ok';
    await store.setMeta(turn.info.sessionId, patch).catch(err => {
      console.error("  完了の記録に失敗:", String(err?.message ?? err));
    });
    if (store.peek(turn.info.sessionId)?.taskLink) void taskLinks.publish(turn.info.sessionId).catch(() => {});
    // このターンで進んだ分を検索の写しへ（裏で読み直す。待たない）
    if (!requeued) sessionSearch.refresh(turn.info.sessionId);
    // 中断で終わったターンが抱えていた裏の作業・承認待ちを、会話の「止めたもの」に残す（次のターンで伝える）
    if ((stopped || authStop) && turn.stops) await store.addStops(turn.info.sessionId, { ...turn.stops, reason: interrupted?.reason ?? turn.abortReason ?? 'user' }).catch(err => {
      console.error("  中断で止めたものの記録に失敗:", String(err?.message ?? err));
    });
  }
  // 委譲された子の会話（delegation）の完了は、画面が通知しない。結果は依頼元の会話へ届く
  const endMeta = turn.info.sessionId ? await store.get(turn.info.sessionId).catch(() => null) : null;
  const delegated = Boolean(endMeta?.delegation);
  // bot の会話の種類（thread・dm・routine・learner・pulse）。完了の知らせの出し分けに使う
  const botKind = endMeta?.bot?.kind ?? null;
  // 答えを待たずに閉じた質問（Issue #231）。中断などで先に閉じた分と、この後の settleAll('turnEnded') が閉じる分を、
  // 閉じた理由（中断の理由・失敗・答える前にターンが終わった）と一緒に、turnEnd より前に会話へ残す
  if (turn.info.sessionId && !requeued) {
    const closing = [];
    for (const [id, w] of runtime.waiting) {
      if (w.payload.sessionId !== turn.info.sessionId || w.relay || w.detached || w.outlivesTurn || w.payload.kind !== 'question' || closedQuestionIds.has(id)) continue;
      const entry = closedQuestionEntry(id, w.payload);
      if (entry) { closedQuestionIds.add(id); closing.push(entry); }
    }
    turn.closedFlushed = true;
    // 止めた後にエージェントが ok で返したターン（中断として残らない）も、止めた理由で閉じたとする
    const reason = interrupted?.reason ?? (turn.ac.signal.aborted ? turn.abortReason ?? 'user' : turn.outcome === 'error' ? 'error' : 'turnEnded');
    const items = [...(turn.closedQuestions ?? []), ...closing].map(item => ({ ...item, reason }));
    turn.closedQuestions = [];
    await recordClosedQuestions(turn.info.sessionId, items);
  }
  // 空いている間の自動圧縮（idle）は利用者の作業ではないので、完了として知らせない
  // 夜の整理・心拍の隠れた会話（learner・pulse）は、完了も失敗も知らせない（失敗は memory.learnStatus・bot のページで見える）
  const notifyCompletion = !delegated && !HIDDEN_BOT_KINDS.has(botKind) && turn.compactTrigger !== 'idle';
  // スレッド・DM・ルーティンの実行の正常完了は、そのターンの投稿が残ったときだけ、投稿を付けて知らせる（黙って終えた・投稿が消えたなら知らせない）
  const notifyChannelPost = turn.outcome === 'ok' && POSTING_BOT_KINDS.has(botKind);
  // ターンを手放してから、このターンの完了（finished）を渡すまでの間は、前のターンの保留中の知らせを出さない。
  // bot のスレッド・DM・ルーティンは返事の投稿の保存（onPostSaved）を待ってから渡すので、その間に会話が空いた合図（changed）で
  // 古い知らせが出て、新しい知らせが置き換えずに 2 つ目になっていた。外すのは渡した後か、渡さずに終わったとき（finally）
  const releaseNotice = turn.info.sessionId && !requeued && notifyCompletion ? completionNotices.hold(turn.info.sessionId) : () => {};
  let noticeHandedOver = false;
  try {
    // Retain turnEnd in snapshots already being read, then release the turn.
    emit({ type: "turnEnd", completedAt, outcome: turn.outcome, interrupted, ...(requeued ? { requeued: true } : {}), ...(delegated ? { delegated: true } : {}) });
    runtime.turns.delete(turn.key);
    sharedTurns.clear(turn.key);
    codexCliTurnFinished();
    syncWaitingBlocking();
    // 渡った合図が来ないまま終わった完了通知は、読まれたか分からない。通知は送り直してよいので、空いたときの経路へ戻す
    for (const [id, notice] of [...liveNotices]) {
      if (notice.owner !== turn.info.sessionId) continue;
      liveNotices.delete(id);
      if (notice.redeliver) notice.redeliver();
      else agentTasks?.renotify(notice.items).catch(() => {});
    }
    // 子のターンに渡した追加指示のうち、渡った合図が来ないまま終わったものは読まれたか分からない（読まれていれば合図が先に来ている）。
    // 待機へ戻して次のターンで送る。子の結果を確定する execute がこの後に返るので、結果の記録より先に戻る。
    // 画面には、渡っていない発言を下げる
    if (turn.info.sessionId) {
      await agentTasks?.settleSteers(turn.info.sessionId).catch(() => {});
      for (const [id, sent] of [...liveInstructions]) {
        if (sent.sessionId !== turn.info.sessionId) continue;
        liveInstructions.delete(id);
        for (const iid of sent.instructionIds ?? [id]) emitGlobal({ type: 'userMessage.dropped', sessionId: sent.sessionId, messageId: `task-send-${iid}` });
      }
    }
    agentBrowserEndpoints?.endTurn(turn.info.sessionId || turn.key);
    // このターンで agent-browser を呼ばなかったなら、ターンの初めに書いた設定の置き場を消す。先に起こしたまま使わなかったデーモンも止める
    if (agentBrowserEndpoints && turn.browserRelayId) settleBrowserEnvironment({ bridge: agentBrowserEndpoints, dataDir: store.dataDir, sessionId: turn.browserRelayId, busy: agentBrowserBusy }).catch(() => {});
    chromeHandoffs?.turnChanged(turn.info.sessionId || turn.key, false);
    // ロックの解放、止めた印・このターンの拒否の消去、main への後始末（押したままの入力を離し、オーバーレイを消す）
    if (computerLock.endTurn(turn.presentKey)) computerDriver?.turnEnded(turn.presentKey);
    notifyFree(turn.key);
    syncRunningPoll();
    // 片付けるのはこのセッションの承認待ちだけ。他のターンの分は残す
    settleAll('turnEnded', turn.info.sessionId);
    broadcastRunning();
    // 走っている間に立てた文字の質問（ToDo の返事待ち）は、止まったこの時点で載せる。askedIn はこのターンの最後の AI の発言
    if (turn.info.sessionId && !requeued) {
      if (turn.lastUuid) lastTurnUuid.set(turn.info.sessionId, turn.lastUuid);
      scheduleTodoWaits();
    }
    // worktree: このターンで取り込まれたもの・使われなくなったものを片付ける。触った作業場所だけ（全部は起動・パネル・委譲の完了で見る）
    worktreeSweepSoon({ touched: [{ sessionId: turn.info.sessionId, cwd: turn.info.cwd }] });
    const finishNotice = channelPost => completionNotices.finished(turn.info.sessionId, turn.outcome, completedAt,
      { startedAt: turn.startedAtMs, bot: botKind, uuid: turn.lastUuid, channelPost });
    if (notifyCompletion && !notifyChannelPost) { finishNotice(); releaseNotice(); }
    settingApprovals?.changed();
    // bot の会話なら、ターンの投稿を確定し、たまった出来事を渡す（ターンを手放した後。待たない）
    // ログイン切れ（auth）は bot・ルーティンには今までどおりの失敗として渡す（止めた・中断ではない）
    if (!requeued) {
      const awaitsPost = notifyCompletion && notifyChannelPost && !turn.compactTrigger && !turn.compaction;
      const finishing = botHost?.onTurnEnd(turn, { outcome: turn.outcome, interrupted: interrupted?.reason === 'auth' ? null : interrupted, requeued,
        onPostSaved: awaitsPost
          ? post => { try { if (post) finishNotice(post); else completionNotices.changed(turn.info.sessionId); } finally { releaseNotice(); } }
          : undefined });
      // 投稿の保存の合図（onPostSaved）は止めた・やり直す・失敗したときには来ない。その道でも、bot の後始末が終われば印を外す
      if (awaitsPost && finishing) { noticeHandedOver = true; void Promise.resolve(finishing).then(releaseNotice, releaseNotice); }
      // bot の会話の文字の質問の askedIn は返事の投稿。投稿を確定した後にもう一度集め直す（先に載せた行に askedIn を足す）
      if (finishing) void Promise.resolve(finishing).then(scheduleTodoWaits, scheduleTodoWaits);
      if (botHost?.enablement.finishing(turn.info.sessionId)) await finishing;
    }
  } finally {
    if (!noticeHandedOver) releaseNotice();
  }
  // 利用者の送信でも、委譲の完了通知などで始まったターンでも予約する。圧縮のターンの後は予約し直さない
  if (record && turn.outcome === 'ok' && !turn.compactTrigger && !turn.compaction
      && !delegated && turn.info.sessionId) {
    const id = turn.info.sessionId;
    const meta = await store.get(id);
    const queued = await outbox.list(id);
    const row = compactionSettings[idleCompactionKey(turn.backend.id)];
    const usage = turn.contextWindow ?? meta.contextWindow;
    // 「記録から組み立て直す」が入っている間は放置の圧縮を予約しない（区切りは次の送信で記録からの引き継ぎになる）
    if (compactionScheduler.revision(id) === turn.compactionRevision && !runtime.turns.has(id)
        && !queued.some(m => !['sent', 'cancelled'].includes(m.status))
        && compactionSettings.enabled && row?.enabled && turn.backend.capabilities?.compact
        && usage?.usedTokens >= compactionMinTokens(meta) && !meta.autoCompactionOff
        && !await rebuildSuppressesIdleCompaction(meta, turn.backend.id)
        && !blockingWaits().some(w => w.payload.sessionId === id))
      compactionScheduler.schedule(id, turn.backend.id, row.delayMinutes * 60_000,
        turn.compactionRevision, usage.usedTokens);
  }
  if (record) void suggestAfterTurn(turn, { delegated, bot: Boolean(botKind) }).catch(err => console.error('  次の発言の候補を作れませんでした:', String(err?.message ?? err)));
}

/**
 * 次の発言の候補を、ターンの後に作る（Codex・Antigravity。backend.suggestNext。core/prompt-suggestions.mjs）。
 * Claude はターンの中で届くので作らない（capabilities.promptSuggestions が 'native'）。
 * 成功で終わった、人と話している会話（委譲の子・bot・圧縮でない）で、設定がオンで、次のターンも送信待ちも無いときだけ。
 * 要約は会話の言語のまま渡し、モデルは軽いもの（バックエンドが選ぶ）。会話で選んだ互換の接続先があればそれで回す
 */
async function suggestAfterTurn(turn, { delegated, bot }) {
  const id = turn.info.sessionId;
  const backend = turn.backend;
  if (!id || turn.outcome !== 'ok' || turn.compactTrigger || turn.compaction || delegated || bot) return;
  // 'native'（Claude。ターンの中で届く）は内部呼出しを伴わないので従来どおり。covered は内部呼出しを分離して呼べる印が要る（Issue #180）
  if (backend.capabilities?.promptSuggestions === 'native' || typeof backend.suggestNext !== 'function') return;
  if (!backend.internalTurn || !capabilityValue(backend.capabilities?.internalCall)) return;
  if ((await store.getPrefs()).composerSuggestions === false) return;
  if (runtime.turns.has(id) || (await outbox.list(id)).some(m => !['sent', 'cancelled'].includes(m.status))) return;
  promptSuggestions.start(id, async (signal) => {
    const { messages } = await history.loadTranscript(id, backend);
    const gist = suggestionGist(messages);
    if (!gist || signal.aborted) return null;
    return runPromptSuggestion(turn, gist, signal);
  });
}

async function runPromptSuggestion(turn, gist, signal, options) {
  const backend = turn.backend;
  if (!backend?.internalTurn || !capabilityValue(backend.capabilities?.internalCall)) return null;
  const id = turn.info.sessionId;
  const saved = await store.get(id);
  if (chatGptEndpoint(saved.compatEndpoint)) return null;
  const endpoint = endpointCapable(backend) && saved.compatEndpoint ? await compatEndpoints.resolve(saved.compatEndpoint, backend.id) : null;
  if ((saved.compatEndpoint && !endpoint) || signal.aborted) return null;
  const out = await internalCalls.call({ kind: 'suggest', backend, prompt: suggestionPrompt(gist, options), schema: suggestionSchema(options), signal,
    ...backend.internalCallSettings?.(saved),
    endpoint: endpoint ?? undefined, accountId: endpoint ? undefined : (saved.claudeAccount ?? ''), locale: await ensureAgentLocale(id),
    billing: await conversationBilling(conversationWorkspaceLookup, id, { internal: true, purpose: 'suggestions' }) });
  return out?.aborted ? null : (out?.text ?? null);
}

/** 送信待ちが残っている会話を全部 kick する。ターンが終わるたびに呼ぶ。 */
async function kickQueued() {
  for (const [id, meta] of Object.entries(await store.getAll())) {
    if (meta.outbox?.some(m => m.status === 'queued')) outbox.kick(id).catch(() => {});
  }
}

// ---- ターンの外（docs/specs/host.md）----------------------------------
//

// 同じ会話のターン（準備中を含む）が終わるのを待つ
const sessionBusy = (id) => runtime.turns.has(id) || switching.has(id) || forking.has(id);
const COMPACTION_SCHEDULE_FILE = path.join(store.dataDir, 'compaction-schedule.json');
// 見えている予約をファイルに写す。同じティック内の連続変更は 1 回にまとめ、書き込みは順に行う
let compactionSaveTimer = null;
let compactionSaveChain = Promise.resolve();
function saveCompactionSchedule() {
  if (compactionSaveTimer) return;
  compactionSaveTimer = setTimeout(() => {
    compactionSaveTimer = null;
    compactionSaveChain = compactionSaveChain.then(async () => {
      const entries = {};
      for (const { sessionId, at, backendId, usedTokens } of compactionScheduler.entries())
        entries[sessionId] = { at, backend: backendId, usedTokens };
      await writeAtomic(COMPACTION_SCHEDULE_FILE, JSON.stringify({ version: 1, entries }, null, 2));
      const previous = savedCompactionTimes;
      savedCompactionTimes = new Map(Object.entries(entries).map(([id, { at }]) => [id, at]));
      for (const sessionId of new Set([...previous.keys(), ...savedCompactionTimes.keys()])) {
        const at = savedCompactionTimes.get(sessionId) ?? null;
        if (at === (previous.get(sessionId) ?? null)) continue;
        sessionView.update(sessionId);
        emitGlobal({ type: 'compactionSchedule', sessionId, at });
      }
    }).catch(err => console.error('  自動圧縮の予約を保存できませんでした:', String(err?.message ?? err)));
  }, 0);
}
async function readCompactionSchedule() {
  try {
    const saved = JSON.parse(await fs.readFile(COMPACTION_SCHEDULE_FILE, 'utf8'));
    return saved?.version === 1 && saved.entries && typeof saved.entries === 'object' ? Object.entries(saved.entries) : [];
  } catch { return []; }
}
// 前の起動で置いた予約を戻す。猶予（8 分）を過ぎたもの、会話が無いもの、バックエンドが変わったものは捨てる。
// 発火時の canRun は今までどおり全条件を確かめる
async function restoreCompactionSchedule() {
  const revived = [];
  for (const [id, saved] of await readCompactionSchedule()) {
    if (!Number.isFinite(saved?.at) || typeof saved.backend !== 'string' || !(compactionScheduler.now() <= saved.at + compactionScheduler.graceMs)) continue;
    const backend = await compactionBackend(id).catch(() => null);
    if (backend?.id === saved.backend) revived.push([id, saved]);
  }
  for (const [id, saved] of revived) {
    compactionScheduler.schedule(id, saved.backend, Math.max(0, saved.at - compactionScheduler.now()),
      undefined, Number.isFinite(saved.usedTokens) ? saved.usedTokens : null);
    savedCompactionTimes.set(id, saved.at);
  }
  saveCompactionSchedule();
}
const compactionScheduler = createCompactionScheduler({
  changed: saveCompactionSchedule,
  canRun: async (id, expectedBackend) => {
    // 圧縮のターンは runTurn 経由なので、切り替えの予約があれば次のエージェントで走る。可否はそのエージェントで見る
    const [meta, backend, queued] = await Promise.all([store.get(id), compactionBackend(id), outbox.list(id)]);
    const row = compactionSettings[idleCompactionKey(backend?.id)];
    // 「記録から組み立て直す」が入っている間は発火しない（予約は予約のまま消える）
    return backend?.id === expectedBackend && !sessionBusy(id) && !meta.autoCompactionOff && !meta.delegation
      && !await rebuildSuppressesIdleCompaction(meta, backend?.id)
      && !queued.some(m => !['sent', 'cancelled'].includes(m.status))
      && compactionSettings.enabled && row?.enabled && backend?.capabilities?.compact
      && meta.contextWindow?.usedTokens >= compactionMinTokens(meta)
      && !blockingWaits().some(w => w.payload.sessionId === id);
  },
  compact: async (id, _sessionId, current) => {
    if (current()) await runTurn({ sessionId: id, prompt: '/compact', ...actorArgs(await sessionLastActor(id)) }, () => {},
      { compact: 'idle', ...idleCompactionGuards(current, () => sessionBusy(id)) });
  },
});
const queuedCompactions = new Set();
async function compactionStartFailed(sessionId, trigger, err) {
  const entry = { id: crypto.randomUUID(), at: Date.now(), trigger, phase: 'failed', reason: String(err?.message ?? err) };
  try {
    const previous = await store.getCompactions(sessionId);
    await store.setSessionData(sessionId, 'compactions', [...previous, entry]);
  } catch (saveError) { console.error('  圧縮失敗の記録に失敗:', String(saveError?.message ?? saveError)); }
  emitGlobal({ type: 'compaction', sessionId, ...entry });
}
async function compactConversation(sessionId, trigger = 'manual', opts = {}) { return withWritableSession(sessionId, () => compactWritableConversation(sessionId, trigger, opts)); }
async function compactWritableConversation(sessionId, trigger = 'manual', { actor } = {}) {
  const backend = await compactionBackend(sessionId);
  if (!backend?.capabilities?.compact) throw Object.assign(new Error(t('compaction.unsupported')), { code: 'UNSUPPORTED' });
  const compactActor = actor === undefined ? await sessionLastActor(sessionId) : actor;
  if (sessionBusy(sessionId)) {
    if (queuedCompactions.has(sessionId)) return 'queued';
    queuedCompactions.add(sessionId);
    void (async () => {
      try {
        while (sessionBusy(sessionId)) await waitFree(sessionId, 30_000);
        if (queuedCompactions.has(sessionId)) await runTurn({ sessionId, prompt: '/compact', ...actorArgs(compactActor) }, () => {}, { compact: trigger });
      } catch (err) {
        await compactionStartFailed(sessionId, trigger, err);
      } finally { queuedCompactions.delete(sessionId); }
    })();
    return 'queued';
  }
  return runTurn({ sessionId, prompt: '/compact', ...actorArgs(compactActor) }, () => {}, { compact: trigger });
}
function notifyFree(id) {
  botHost?.onFree(id);
  for (const done of [...(freeWaiters.get(id) ?? [])]) done();
}
/** 待ち受け（watchFree）をすべて起こす。会話の空きではなく、使用量の上限の休みが変わったとき（restingChanged）に、休みで待っている知らせが渡し直す */
function wakeFreeWaiters() {
  for (const set of [...freeWaiters.values()]) for (const done of [...set]) done();
}
/**
 * 会話が空いた出来事（notifyFree）の待ち受け。置いた後に起きた出来事も woken が拾う（見る → 待つの間の取りこぼしが無い）。
 * 使い終えたら close する（待ち受けを外す）
 */
function watchFree(id) {
  let set = freeWaiters.get(id);
  if (!set) freeWaiters.set(id, (set = new Set()));
  let wake;
  const woken = new Promise((resolve) => { wake = resolve; });
  const close = () => {
    set.delete(done);
    if (!set.size && freeWaiters.get(id) === set) freeWaiters.delete(id);
  };
  const done = () => { close(); wake(); };
  set.add(done);
  return { woken, close, wake: done };
}
function waitFree(id, ms) {
  const watch = watchFree(id);
  // 解放を知らせない経路（切り替え・分岐の終わり）の保険
  const timer = setTimeout(watch.wake, ms);
  timer.unref?.();
  return watch.woken.finally(() => clearTimeout(timer));
}

/**
 * ターンの外に残っている裏の作業のうち、終わりを待つもの（web/work-status.mjs の behindOfTasks と同じ基準）。
 * Codex の端末（kind: terminal）は数えない。dev サーバーのように終わらないことがあり、終わっても main は再開しない。
 * 以前は端末があるだけで委譲の子の結果を待ち続け（running のまま）、端末のある親には完了通知を送らなかった（2026-09-27）
 */
function awaitedBackground(sessionId) {
  return (runtime.background.get(sessionId)?.tasks ?? []).some((x) => x.waitable === true || (x.kind !== "shell" && x.kind !== "terminal"));
}

/** 新しいサーバーへ引き継げない裏の作業（保持役に載っていない pleiad_shell のジョブと、保持しないバックエンドの裏の作業）がある会話か */
function unheldBackground(sessionId) {
  const work = runtime.background.get(sessionId);
  return shellBridge.jobs(sessionId).some(job => job.running && job.listed && !job.held) || Boolean(work && !getBackend(work.backend)?.holdsBackground?.({ account: work.account }));
}

/**
 * 返答を終えた委譲の子が、委譲の孫を除けば新しいサーバーへ引き継げない待ちを残していないか（更新・再起動を止めない判定の一部。
 * docs/specs/host.md）。孫が引き継げるかは agentTasks.restartBlockers が再帰で見る。
 * finishChild が待つもののうち、ターン・合流・送信待ち・バックエンドの裏の作業・終わりの知らせが無く、
 * pleiad_shell のジョブは全部保持役に載っているときだけ true（待つものは、保持役のジョブか委譲の孫が要る）
 */
function childWaitsOnHandover(task) {
  const id = task.sessionId;
  if (!id || task.status !== 'running' || sessionBusy(id) || agentTasks.joining(task.taskId) || outbox.busySessions().includes(id)) return false;
  if (awaitedBackground(id) || shellEndWaiting(id)) return false;
  const running = shellBridge.jobs(id).filter(job => job.running);
  if (!running.every(job => job.held)) return false;
  const children = agentTasks.list(id).some(r => ['queued', 'running', 'cancelling'].includes(r.status) || ['pending', 'delivering'].includes(r.notification));
  return running.length > 0 || children;
}

/** 委譲の結果にする子の返答（agent-tasks.mjs の finalReply。Stop フックの続きの一言は飛ばす）。無ければ空文字 */
async function lastReply(sessionId) {
  const backend = await resolveBackendForSession(sessionId);
  return finalReply(await backend.getMessages(sessionId, { fullResults: true }));
}

/**
 * 委譲の子のターンで、main が返答を終えて裏の作業だけを待ち始めた時刻を控える（phase: waiting）。
 * 裏の作業は止めない。agentTasks が控えを見て依頼元へ知らせ（backgroundWaiting・deliverBackground）、終われば main が再開して完了になる。
 * 以前は 10 分で止めていたが、裏へ回った長い試験を止め、途中の報告が完了として届いた（2026-10-08。docs/specs/host.md）
 */
function watchChildBackground(turn) {
  const execution = taskExecutions.get(turn.info.sessionId);
  if (!execution) return;
  execution.waitingSince = turn.info.phase === "waiting" ? (execution.waitingSince ?? Date.now()) : null;
}

/**
 * 会話に紐づく、ターンの外で裏に残っている作業。バックエンドが全量で渡し、空で消える。
 * running の background に載り、web は一覧の行と稼働表示を衛星にする。
 */
function setBackground(backend, sessionId, tasks, { account = null } = {}) {
  if (!sessionId) return;
  const list = (Array.isArray(tasks) ? tasks : [])
    .filter((x) => x && typeof x.id === "string" && x.id)
    .map((x) => ({
      id: x.id,
      kind: ["agent", "shell", "terminal", "other"].includes(x.kind) ? x.kind : "other",
      label: String(x.label ?? "").slice(0, 200),
      // 終わりの通知が必ず来るか（§2.2）。落とすと web が待っていることを出せなくなる
      ...(x.waitable === true ? { waitable: true } : {}),
    }));
  const had = runtime.background.get(sessionId);
  if (!list.length) {
    if (!had) return;
    runtime.background.delete(sessionId);
  } else {
    if (had && JSON.stringify(had.tasks) === JSON.stringify(list)) return;
    // account: 保持役を接続先ごとに見る（holdsBackground）ための印。画面へは出さない（runningWork が外す）
    runtime.background.set(sessionId, { sessionId, backend: backend.id, tasks: list, since: had?.since ?? new Date().toISOString(), ...(account ? { account } : {}) });
  }
  syncRunningPoll();
  broadcastRunning();
  completionNotices.changed(sessionId);
  notifyFree(sessionId);   // 裏の作業が変わった（awaitedBackground が変わる）のを、渡せずに待っている知らせへ
}

/**
 * 裏で動いているタスクを 1 本引く。読む（loadBackground）と止める（stopBackground）が使う。
 *
 * 置き場は 2 つある。ターンの外に残っているもの（Codex の `runtime.background`）と、
 * 走っているターンが抱えているもの（Claude の `turn.info.background`。§2.2 の phase: waiting）。
 * 画面はどちらも同じ行として並べるので、ここで両方を見る。
 */
function findBackgroundTask(sessionId, taskId) {
  const known = runtime.background.get(sessionId);
  const outside = known?.tasks.find((x) => x.id === taskId);
  if (outside) return { task: outside, backend: getBackend(known.backend), backendId: known.backend };
  const turn = runtime.turns.get(sessionId);
  const inTurn = turn?.info.background?.find((x) => x.id === taskId);
  if (inTurn) return { task: inTurn, backend: turn.backend, backendId: turn.backend.id };
  const job = shellBackground(sessionId).find((x) => x.id === taskId);
  if (job) return { task: job, backend: SHELL_JOBS_HOST, backendId: SHELL_JOBS_HOST.id };
  return null;
}

/**
 * ターンの外で起きた、会話に属する正規化イベント（docs/specs/host.md）。
 * Codex の端末の稼働・終了を委譲の台帳に伝える。端末がターンの後に終わったときは、
 * 走ったままに見えているツールカードへ結果を差し込む。
 * ターンを作らないので `running` にも使用量にも出ない。何でも流せる口にはしない
 * （本文や turnResult をターンの外から出すと、web の吹き出し・稼働表示の前提が崩れる）。
 */
const OUTSIDE_TURN_EVENTS = new Set(["tool.result", "task.command", "task.activity"]);
function emitOutsideTurn(sessionId, event) {
  if (!sessionId || !OUTSIDE_TURN_EVENTS.has(event?.type)) return;
  agentTasks?.observe(sessionId, event);
  sessionCommands?.observe(sessionId, event);
  if (event.type.startsWith("task.")) return;
  emitGlobal({ ...event, sessionId });
}

/** 会話を止めると取り消しで止まる、手元の委譲の子孫の会話（孫以下も）。範囲の決め方は core/task-stop-scope.mjs */
const stoppedDescendants = sessionId => stoppedDescendantsOf(owner => agentTasks.list(owner), sessionId);

/**
 * 止めた瞬間にターンが抱えていたもの（stops の background / approvals）。
 * 裏の作業は Claude の run_in_background の Bash・サブエージェント（turn.info.background。CLI の終了で止まる）。
 * Codex の端末はターンの外（runtime.background）にあり、中断では止まらないので数えない。
 * 承認待ちはこの会話のもの（中継の複製は、元の会話の分として数える）
 */
function captureStops(turn) {
  const id = turn.info.sessionId;
  const waiting = id ? [...runtime.waiting].filter(([, w]) => !w.relay && blocksTurn(w) && w.payload.sessionId === id) : [];
  // 承認待ちのツールは承認待ちの方で伝える（同じツールを 2 度数えない）
  const asked = new Set(waiting.map(([, w]) => w.payload.toolUseID).filter(Boolean));
  return {
    tools: [...(turn.openTools?.values() ?? [])].filter(x => !asked.has(x.id)).map(toolStop),
    background: (turn.info.background ?? []).map(backgroundStop),
    approvals: waiting.map(([key, w]) => approvalStop(key, w.payload)),
  };
}

/** 取り消した委譲タスク（agentTasks.cancelOwner / cancel / restored の項目）を、依頼元の会話ごとに「止めたもの」へ足す */
async function recordTaskStops(list, reason, { restart = false } = {}) {
  const owners = new Map();
  for (const x of list ?? []) {
    // 端末の AI に任された作業の依頼元（端末の会話）はホストに無い。端末が同期で知る
    if (!x?.parentSessionId || isRemoteOwner(x.parentSessionId)) continue;
    if (!owners.has(x.parentSessionId)) owners.set(x.parentSessionId, []);
    owners.get(x.parentSessionId).push(taskStop(x, { restart }));
  }
  for (const [owner, tasks] of owners) await store.addStops(owner, { tasks, reason }).catch(err => {
    console.error("  中断で止めたものの記録に失敗:", String(err?.message ?? err));
  });
}

/**
 * 会話を止める（WS の abort と、デスクトップの「中断して終了」）。sessionId を省略したら全部。
 * 止めたターンは会話に中断（interrupted { at, reason }）として残る（endTurn）。
 * 委譲の子の会話も独立した会話なので、同じ理由で中断として残り、個別に再開できる。委譲タスクそのものは取り消す。
 * turn = 止めるつもりのターンの印（info.startedAt。画面の「中断」の確かめを開いた時のもの）。今走っているターンの印と違えば
 * （確かめている間に終わった・次のターンに替わった）、何も止めず・何も保留せず stale を返す。無ければ今のターンを止める（今までどおり）
 */
async function abortSessions({ sessionId = null, reason, internal = false, turn: markedTurn = null } = {}) {
  // hostRemoved は内部の呼び出し（共有ホストが外されたとき）だけが渡せる。画面・操作の abort からは user になる
  const why = internal && reason === HOST_REMOVED_REASON ? HOST_REMOVED_REASON : abortReason(reason);
  // 確かめの間に入れ替わったターンを止めない。次のターンの送信待ちを止める（outbox.pause）ことも、その子を取り消すこともしない
  if (markedTurn && sessionId && runtime.turns.get(sessionId)?.info?.startedAt !== markedTurn) return { aborted: 0, reason: why, stale: true, tasks: 0, pausedMessages: 0 };
  const taskRowsBefore = agentTasks.list();
  const ownBefore = sessionId ? taskRowsBefore.find(r => r.sessionId === sessionId) : null;
  const taskCount = new Set((sessionId ? [...taskRowsUnder(owner => taskRowsBefore.filter(r => r.parentSessionId === owner), sessionId), ...(ownBefore ? [ownBefore] : [])] : taskRowsBefore)
    .filter(r => r && LIVE_TASK.has(r.status)).map(r => r.taskId)).size;
  const paused = sessionId ? [sessionId] : [...runtime.turns.keys()];
  // 実際の中断を**最初に同期的に**行う。以前は Pleiad タスクの停止と送信待ちの保留（どちらもディスクへの
  // 書き込み）を待ってから中断していたので、タスクを多く作った会話ほど止まるのが遅れ、その間は途中送信も
  // 通ってしまっていた（steer は turn.ac.signal.aborted で断る）
  const targets = sessionId
    ? [runtime.turns.get(sessionId)].filter(Boolean)
    : [...runtime.turns.values()];
  // 1 つの会話を止めると、その会話の委譲タスク（終わっていないもの）も取り消しで止まる。子のターンにも同じ理由を付けるが、
  // 付けるのは取り消しが実際にそのターンを止めるとき（stopChild）。先に止め始めていた（理由が付いている）ターンは最初の理由のまま
  const children = sessionId ? [...stoppedDescendants(sessionId)] : [];
  for (const id of children) if (!taskStopReasons.has(id)) taskStopReasons.set(id, why);
  if (why === 'quit' && !sessionId) await deferQuitAppServers(targets);
  for (const t of targets) {
    t.abortReason ??= why;
    t.ac.abort();
    settleAll('aborted', t.info.sessionId);
    // 受け付けたことをすぐ画面に出す。バックエンドが止まり終えるまで（Claude は CLI の終了まで）
    // turnResult / turnEnd は来ないので、それまでの間「中断している」を出す
    if (!t.info.stopping) {
      t.info.stopping = true;
      makeEmit(t)({ type: 'activity', state: 'stopping' });
    }
  }
  if (targets.length) broadcastRunning();
  const cancelOpts = why === HOST_REMOVED_REASON ? {} : { by: 'human' };
  let cancelled = [];
  try {
    // 1 つの会話を人が止めた: 子の終了通知は止めず、この会話の次のターンの始めに渡す。返るのはホストに任せた子だけ。
    // すべて止める（終了）・共有ホストの外れ（hostRemoved）は通知を止めて依頼元を起こさない
    cancelled = await agentTasks.cancelOwner(sessionId || undefined, sessionId ? cancelOpts : {});
  } finally {
    // 取り消しで止まった子は stopChild が読み終えている。残りは止まらなかった子（付けない）
    for (const id of children) if (taskStopReasons.get(id) === why) taskStopReasons.delete(id);
  }
  const ownTask = sessionId ? agentTasks.list().find(r => r.sessionId === sessionId) : null;
  // 子の会話を直接止めたときは、その委譲タスクも取り消す（終わっていれば止めるものは無く、届いていない結果は依頼元へ届く）。
  // 人が止めた子の回は終了通知を 1 つ作り、依頼元が止められていなければすぐ届けて起こす（hostRemoved では起こさない）
  const own = ownTask ? await agentTasks.cancel(ownTask.taskId, cancelOpts) : null;
  // 決まりの外（ホストに任せた子・すべて止める）の取り消しと届いていなかった結果を、依頼元の会話ごとに残す（次のターンで伝える）
  await recordTaskStops([...cancelled, ...(own ? [own] : [])], why);
  let pausedMessages = 0;
  for (const id of paused) pausedMessages += await outbox.pause(id) || 0;
  return { aborted: targets.length, reason: why, tasks: taskCount, pausedMessages };
}

/** 送信待ちの ids がどれも queued / sending でなくなるまで待つ（始まった・失敗した・取り消した）。ms で諦める */
function outboxSettled(sessionId, ids, ms = 120000) {
  const wanted = new Set(ids);
  return new Promise(resolve => {
    let set = outboxWatchers.get(sessionId);
    if (!set) outboxWatchers.set(sessionId, set = new Set());
    const done = () => {
      clearTimeout(timer);
      set.delete(check);
      if (!set.size && outboxWatchers.get(sessionId) === set) outboxWatchers.delete(sessionId);
      resolve();
    };
    const check = messages => {
      if (!messages.some(m => wanted.has(m.id) && (m.status === 'queued' || m.status === 'sending'))) done();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    set.add(check);
    outbox.list(sessionId).then(check, done);
  });
}

/**
 * ターンの外で人が Chrome を戻した・Chrome につながったとき、会話へ「続けてください」を送る（core/chrome/handoff.mjs）。
 * 文は会話の言語で、人の送信として見える。messageId はカードの id から決まる値なので、同じカードで二度呼んでも 1 件にまとまる
 */
async function continueAfterHandoff(sessionId, kind, messageId) {
  const entry = await store.get(sessionId);
  const lng = agentLocaleOf(entry.agentLocale) ?? currentLocale();
  // i18n-dynamic: browserHandoff.continue.
  const prompt = t(`browserHandoff.continue.${kind === 'connected' ? 'connected' : 'resumed'}`, { lng });
  // 委譲の子では「Chrome を戻した続き」の名札にし、完了通知のきっかけにする（人の指示には数えない）
  const actor = await sessionLastActor(sessionId);
  // notTyped = 人が打った本文ではない定型文（bot の記憶の「発言に関係する記憶」の検索に使わない）。履歴の名札には影響しない
  return outbox.accept(sessionId, messageId, { prompt, notTyped: true, ...(agentTasks.isChild(sessionId) ? { byHandoff: true } : {}), ...actorArgs(actor) });
}

// 再開を受け付けている最中の会話（二度押し・別の端末からの再開で二重に送らない）。
// 送った項目が送信待ち・送信中を出る（ターンが始まる・失敗する）まで保つ。始まれば sessionBusy が引き継ぐ
const resuming = new Set();
const resumeRunning = () => Object.assign(new Error(t('resume.running')), { code: 'SESSION_RUNNING' });
/**
 * 中断した会話を続ける。人が「再開」を押したときだけ呼ばれる（勝手には再開しない）。
 * 保留（paused）の未送信があれば、それを並びのまま送り直す（1 件ずつの「再送する」と同じ経路。「続けて」は送らない）。
 * 先頭が送れなかった（failed。エージェントに渡っていない）ものなら、それも一緒に送り直す。
 * 先頭が結果不明（unknown）なら断る（届いているかもしれないので、人が一覧で再送か取り消しを選ぶ）。
 * 保留の後ろで止まっていた送信待ち（中断中に送った指示）は、保留を戻せば続いて送られる。
 * 送り直すものが無ければ理由ごとの文を、普通の送信（sendMessage と同じ送信待ち）で送る。文は会話の言語で、見える発言になる。
 * 実行中（準備中・切り替え・分岐を含む。先頭が送信待ち・送信中も）の会話と、中断していない会話は断る
 */
async function resumeSession(sessionId, options) { return withWritableSession(sessionId, () => resumeWritableSession(sessionId, options)); }
async function resumeWritableSession(sessionId, { onSettled, actor = null } = {}) {
  if (!sessionId || typeof sessionId !== 'string' || !refuseRetired(await resolveBackendForSession(sessionId))) throw new Error(t('session.notFound'));
  if (resuming.has(sessionId) || sessionBusy(sessionId)) throw resumeRunning();
  resuming.add(sessionId);
  let sent = null;
  try {
    const items = await outbox.list(sessionId);
    // 一覧は送信待ちの処理（kick）の後ろに並ぶので、読み終えた時点でもう始まっているかもしれない。読んだ後に確かめ直す
    if (sessionBusy(sessionId)) throw resumeRunning();
    const entry = await store.get(sessionId);
    assertBackendAllowed(entry.nextSettings?.backend);
    const interrupted = interruptedOf(entry.interrupted);
    if (!interrupted) throw Object.assign(new Error(t('resume.notInterrupted')), { code: 'NOT_INTERRUPTED' });
    const open = items.filter(m => !['sent', 'cancelled'].includes(m.status));
    // 送信中、または先頭が送信待ち（すぐ送られる）なら、もう続きを送っている（再開の二度押し・別の端末から）。
    // 中断の後に送った（受け付けた）ものが既に渡っていても同じ（ターンの開始で中断の印が消えるまでの間）
    if (open.some(m => m.status === 'sending') || open[0]?.status === 'queued'
      || items.some(m => m.status === 'sent' && Date.parse(m.at) > interrupted.at)) throw resumeRunning();
    if (open.some(m => m.status === 'unknown')) throw Object.assign(new Error(t('resume.outboxUnknown')), { code: 'OUTBOX_UNKNOWN' });
    const starterArgs = actorArgs(actor);
    const starter = Object.keys(starterArgs).length ? starterArgs : null;
    const released = await outbox.retryPaused(sessionId, { failed: true, actor: starter });
    if (released.length) {
      sent = released;
      return { sent: 'outbox', count: released.length };
    }
    const lng = agentLocaleOf(entry.agentLocale) ?? currentLocale();
    // i18n-dynamic: resume.prompt.
    const prompt = t(`resume.prompt.${interrupted.reason}`, { lng });
    // 委譲の子では、完了通知のきっかけを「再開」にする
    const item = await outbox.accept(sessionId, crypto.randomUUID(), { prompt, notTyped: true, ...(agentTasks.isChild(sessionId) ? { byResume: true } : {}), ...(starter ?? {}) });
    sent = [item.id];
    return { sent: 'text', count: 1 };
  } finally {
    if (sent) outboxSettled(sessionId, sent).finally(() => resuming.delete(sessionId))
      .then(() => onSettled?.(sent)).catch(() => {});
    else resuming.delete(sessionId);
  }
}

/**
 * 閲覧だけの会話か（Pleiad の外で作った会話。Pleiad から続けられない）。
 * どのエージェントの会話かの覚え（meta.backend）は、開く・検索の索引が付けるまで無い。覚えが無い会話（一度も開いていない外の会話を
 * ops で名指しで呼ぶ経路）も通すと書き込みが抜けるので、覚えが無いときは閲覧用を持つ全エージェントへ聞く（記録 1 行を引くだけで、起動も書き込みもしない）
 */
function isViewOnlySession(sessionId, backendId) {
  if (backendId) return Boolean(sessionBackend(backendId)?.isViewOnly?.(sessionId));
  return listBackends().some(backend => backend.isViewOnly?.(sessionId));
}

/**
 * 送信を受け付ける（画面の送信・送信予定の時刻・「今すぐ送る」が同じ入口）。
 * 中断した会話に新しい指示を送ったら、中断で保留になった未送信を先に並びのまま送り直す（再開と同じ）。
 * 戻さないと新しい指示は保留の後ろで順番を待ち続ける。画面は「保留中の N 件の後にこの指示で続けます」と出している
 */
async function withWritableSession(sessionId, fn) {
  if (!sessionId) return fn();
  const meta = await store.get(sessionId);
  if (managedBackendIds) assertBackendAllowed(meta.backend);
  if (meta.deletedBot) throw new OpError('READ_ONLY', t('session.deletedBotReadOnly'));
  // Pleiad の外で作った Antigravity の会話は閲覧だけ（docs/specs/host.md）。送る・題を替える・圧縮する等は断る
  if (isViewOnlySession(sessionId, meta.backend)) throw new OpError('READ_ONLY', t('session.viewOnly'));
  // 確実な旧内部会話はもう書けない（Issue #180。送る・題を替える・圧縮する等の会話操作は全部ここを通る）。
  // ネイティブ id の直接指定も、その id を持つ Pleiad の会話の印まで辿って断る
  if (await isInternalSessionId(sessionId)) throw new OpError('SESSION_NOT_FOUND', t('session.notFound'));
  // 夜の記憶整理（learner）だけは bot 定義を持たない内部会話。一般の不明な bot は許可しない。
  const internalLearner = meta.bot?.botId === 'b_learner' && meta.bot.kind === 'learner' && meta.bot.channelId === null && meta.bot.threadId === null;
  let release;
  try { release = meta.bot?.botId && !internalLearner ? botHost.acquireBot(meta.bot.botId) : () => {}; }
  catch (err) { if (err.code) throw new OpError(err.code, err.message); throw err; }
  try { return await fn(); } finally { release(); }
}

async function acceptSend(sessionId, messageId, args) { return withWritableSession(sessionId, () => acceptWritableSend(sessionId, messageId, args)); }
async function acceptWritableSend(sessionId, messageId, args) {
  await requireWorkspaceHost(await conversationWorkspaceId(sessionId));
  if (await botSession(sessionId)) await botHost.enablement.requireEnabled();
  const resumePaused = !sessionBusy(sessionId);
  return outbox.accept(sessionId, messageId, args, { resumePaused });
}

async function botSession(sessionId) {
  return Boolean(sessionId && botHost && await botHost.opsDeps().botOfSession(sessionId));
}

async function discardQueuedBotMessage(sessionId, { at }, knownBot = false) {
  if (!knownBot && !await botSession(sessionId)) return false;
  const gate = botHost.enablement;
  await gate.load();
  return !gate.enabled() || (typeof at === 'number' ? at : Date.parse(at)) < gate.workSince();
}

function recordSendPhase(command, sessionId, start, outcome) {
  if (Number.isFinite(start)) slowLog.recordServerCommand({ command, sessionId, ms: performance.now() - start, outcome });
}

async function measureSendPhase(command, sessionId, work) {
  const start = performance.now();
  let outcome = 'error';
  try {
    const result = await work();
    outcome = 'ok';
    return result;
  } finally {
    recordSendPhase(command, sessionId, start, outcome);
  }
}

async function prepareQueuedSend(sessionId, item) {
  const args = item.args;
  const settings = args.settings;
  if (!settings.worktreePending) return args;
  return measureSendPhase('sendWorktree', sessionId, async () => {
    const backend = getBackend(settings.backend);
    if (!backend) throw new Error(t('turn.reservedInvalid'));
    const { cwd } = await resolveCwd(sessionId, settings.cwd, backend);
    const made = await worktreeHost.split({ cwd, sessionId, sendId: item.id });
    if (!made.ok) throw worktreeFailure(made.reason, made.error);
    return { ...args, worktreeCwd: made.cwd };
  });
}

function sendSettings(value) {
  if (value === undefined) return undefined;
  const limits = { backend: 40, model: 200, effort: 40, mode: 60, endpoint: 200, account: 200, cwd: 8192 };
  if (!value || typeof value !== 'object' || typeof value.worktreePending !== 'boolean') throw new Error(t('turn.sendSettingsInvalid'));
  const settings = {};
  for (const [key, limit] of Object.entries(limits)) {
    if (typeof value[key] !== 'string' || value[key].length > limit) throw new Error(t('turn.sendSettingsInvalid'));
    settings[key] = value[key];
  }
  assertBackendAllowed(settings.backend);
  return { ...settings, worktreePending: value.worktreePending };
}

const schedule = createSchedule({ file: path.join(store.dataDir, 'schedule.json'),
  changed: entries => emitGlobal({ type: 'schedules', sessionId: null, entries }),
  fire: async row => {
    if (row.kind === 'send') return fireScheduledSend(row);
    if (row.kind === 'post') return fireScheduledPost(row);
    throw new Error(`Unsupported schedule kind: ${row.kind}`);
  },
});
// 前のサーバーが保持役に残した pleiad_shell のジョブ（core/pleiad-shell-held.mjs）を引き取る。
// 規則 ③: 起動の処理が復元の処理。ジョブのプロセスと出力（output・list で読む分）は保持役の子の記録にある。
// onJobStart が running の配り（schedule を使う）と見張り（sessionCommands）を使うので、どちらも作った後に呼ぶ
{
  const heldJobs = heldShellJobs;
  // 返答を終えて保持役のジョブだけを待っていた委譲の子は、結果の確定をここで引き継ぐ。下の restore がジョブの終わりを子へ届け、子の返答で結果が決まる。
  // restore より先に置く（終わりの知らせで始まる子のターンの出来事を、実行の控え（trackChild）が受ける）
  for (const { taskId, sessionId } of agentTasks.waitingAdoptions()) {
    const jobsSince = Math.min(...heldJobs.filter(item => item.card.sessionId === sessionId && item.held.unsettled).map(item => item.card.startedAt));
    agentTasks.adoptRun(taskId, async (task, signal) => {
      const execution = newExecution();
      execution.touched = true;
      // 前のサーバーが依頼元へ知らせた待ちの回を続ける（ジョブより後に始まった回だけ。新しい待ちとして知らせ直さない）
      if (Number.isFinite(task.backgroundNotice?.since) && task.backgroundNotice.since >= jobsSince) execution.shellWaitingSince = task.backgroundNotice.since;
      const release = trackChild(task, signal, execution);
      try { return await finishChild(task, signal, execution, 'ok', await adoptedWorktree(task)); } finally { release(); }
    });
  }
  shellJobsRestoring = true;
  let restoredJobs;
  try { restoredJobs = shellBridge.restore(heldJobs); } finally { shellJobsRestoring = false; }
  if (heldJobs.length) console.log(`  pleiad_shell のジョブ ${restoredJobs} 件を復元した（保持役の記録 ${heldJobs.length} 件のうち、古い ${heldJobs.length - restoredJobs} 件は捨てた）`);
  bootStage('shell');
}

/**
 * 送信予定の時刻が来た。ふつうの送信と同じ入口（acceptSend）から送信待ちの末尾へ入れるので、会話が走っていれば
 * 「作業が終わると自動で送信」で待ち、上限で止まっていれば解除まで待つ。予定は送信待ちの順番を塞がない。
 * 遅れが 1 時間以内なら送り、それより遅れていたら送らずに行を残して確かめさせる
 */
async function fireScheduledSend(row) {
  const bot = await botSession(row.sessionId);
  if (bot && await holdBotSchedule(row)) return { hold: 'botDisabled' };
  if (!(await resolveBackendForSession(row.sessionId).catch(() => null))) {
    console.error(`  送信予定を捨てた（会話が無い）: ${row.sessionId}`);
    return undefined;
  }
  if (decideFire(row).action === 'hold') {
    notifyScheduleMissed(row);
    return { hold: 'missed' };
  }
  try { await sendScheduledNow(row); }
  catch (error) { if (error.code === 'BOT_DISABLED') return { hold: 'botDisabled' }; throw error; }
  return undefined;
}

/** 送らずに確かめを待っている予定をスマホに知らせる（一度だけ。起動の直後はリモートがまだつながっていないので遅らせて呼ぶ） */
function notifyScheduleMissed(row) {
  if (row.notified) return;
  void conversationTitleOf(row.sessionId).then(title => pushNotifier.scheduleMissed({ sessionId: row.sessionId, title }))
    .then(sent => (sent?.length ? schedule.patch(row.id, { notified: true }) : null)).catch(() => {});
}

/** 予定の発言を送信待ちへ渡す。遅れて送ったことを、履歴の発言に添えるため会話に覚える（decorateScheduled） */
async function sendScheduledNow(row) {
  compactionScheduler.cancel(row.sessionId);
  await acceptSend(row.sessionId, row.messageId, sendArgs(row));
  const meta = await store.get(row.sessionId);
  await store.setSessionData(row.sessionId, 'scheduledSends', addRecord(meta.scheduledSends, row));
}

/** 予定を置く。会話ごと・全体の数を絞り、同じ messageId の置き直しは 1 件のまま（二重の予定を作らない） */
/** スレッドへの返信・チャンネルの流れへの投稿の予定（channels.schedulePost。kind 'post'。threadId が無ければ流れ）。人の投稿として、同じ clientId で 1 回だけ投稿する */
async function schedulePost(input) {
  return botHost.withPost(input, { kind: 'human' }, () => scheduleWritablePost(input));
}
async function scheduleWritablePost(input) {
  await botHost?.enablement.requireEnabled();
  const channels = botHost?.opsDeps().channels;
  if (!channels) throw new Error(t('schedule.notFound'));
  const threadId = input.threadId ?? null;
  if (threadId) {
    const root = await channels.getPost({ channelId: input.channelId, postId: threadId });
    if (!root || root.threadId !== null) throw new Error(t('schedule.notFound'));
  } else {
    const channel = await channels.get({ channelId: input.channelId }).catch(() => null);
    if (!channel || channel.archivedAt) throw new Error(t('schedule.notFound'));
  }
  const row = buildPostRow({ ...input, threadId, by: 'human' });
  const rows = schedule.list().filter((r) => r.kind === 'post' || r.kind === 'send');
  const existing = rows.find((r) => r.id === row.id);
  if (existing) return { id: existing.id, at: existing.at };
  const sameTarget = (r) => r.kind === 'post' && r.channelId === input.channelId && (r.threadId ?? null) === threadId;
  if (rows.filter(sameTarget).length >= MAX_PER_SESSION || rows.length >= MAX_TOTAL)
    throw new Error(t('schedule.full', { max: MAX_PER_SESSION }));
  await botHost.enablement.requireEnabled();
  await schedule.put(row);
  return { id: row.id, at: row.at };
}
/** 予定の時刻が来た投稿。遅れすぎていれば送らずに確かめさせる（送信予定と同じ決まり） */
async function fireScheduledPost(row) {
  if (await holdBotSchedule(row)) return { hold: 'botDisabled' };
  const decision = decideFire(row);
  if (decision.action === 'hold') return { hold: 'late' };
  try { await postScheduled(row); }
  catch (error) { if (error.code === 'BOT_DISABLED') return { hold: 'botDisabled' }; throw error; }
  return undefined;
}
async function holdBotSchedule(row) {
  const gate = botHost?.enablement;
  if (!gate) return false;
  await gate.load();
  return !gate.enabled() || row.at < gate.workSince();
}
const postScheduled = (row) => botHost.opsDeps().channels.post({ channelId: row.channelId, threadId: row.threadId, text: row.args.prompt,
  ...(row.args.attachments?.length ? { attachments: row.args.attachments } : {}), ...(row.args.to ? { to: row.args.to } : {}), ...(row.args.answerTo ? { answerTo: row.args.answerTo } : {}), clientId: row.clientId }, { kind: 'human' });

async function scheduleSendMessage(input, by = 'human', actor = null) { return withWritableSession(input.sessionId, () => scheduleWritableSendMessage(input, by, actor)); }
async function scheduleWritableSendMessage(input, by = 'human', actor = null) {
  const { sessionId } = input ?? {};
  const gate = await botSession(sessionId) ? botHost.enablement : null;
  await gate?.requireEnabled();
  if (!sessionId || !refuseRetired(await resolveBackendForSession(sessionId))) throw new Error(t('session.notFound'));
  const row = buildSendRow({ ...input, ...actorArgs(actor), sessionId, by });
  const rows = schedule.list().filter(r => r.kind === 'send');
  const existing = rows.find(r => r.id === row.id);
  if (existing) {
    // 証の札は比べない（つなぎ直すと札が変わる。先に予約した行は予約した時点の札のまま）
    const { actorProofRef: _er, ...existingArgs } = existing.args ?? {};
    const { actorProofRef: _nr, ...rowArgs } = row.args ?? {};
    if (JSON.stringify(existingArgs) !== JSON.stringify(rowArgs) || existing.sessionId !== row.sessionId || existing.at !== row.at)
      throw new Error(t('queue.idConflict'));
    return { id: existing.id, at: existing.at, messageId: existing.messageId };
  }
  if (rows.filter(r => r.sessionId === sessionId).length >= MAX_PER_SESSION || rows.length >= MAX_TOTAL)
    throw new Error(t('schedule.full', { max: MAX_PER_SESSION }));
  await gate?.requireEnabled();
  await schedule.put(row);
  return { id: row.id, at: row.at, messageId: row.messageId };
}

wss.on("connection", (ws, req) => {
  const browserHandle = req.headers[BROWSER_SCOPE_HEADER];
  const browserScope = takeBrowserScope(browserHandle, '/ws');
  if (browserHandle !== undefined && !browserScope) return ws.close(1008);
  if (isNonOwnerScope(browserScope) && sharedTurns.isRemoved(browserWorkspaceKey(browserScope))) return ws.close(4401, 'account');
  if (browserScope) browserConnections.set(ws, browserScope);
  // 切替後の画面だけが要求する。ブラウザーの券や別ホストの接続には適用しない。
  const switched = !browserScope && new URL(req.url, 'http://localhost').searchParams.has('workspaceEvents');
  const selection = latestWorkspaceSwitch;
  const connectedWorkspace = switched ? desktopWorkspaceNow() : undefined;
  const connectedUid = switched ? plusSession.snapshot().uid : undefined;
  const currentSelection = () => selection === latestWorkspaceSwitch
    && connectedUid === plusSession.snapshot().uid && connectedWorkspace === desktopWorkspaceNow();
  if (switched) workspaceFeeds.set(ws, workspaceEvents({
    workspaceId: connectedWorkspace,
    current: () => ws.readyState === ws.OPEN && currentSelection(),
    sessionWorkspace: id => sessionView.workspaceOf(id),
  }));
  const voiceScreen = cloudCallAvailable(browserScope) ? voiceScreens.open(browserScope, ws) : null;
  if (isNonOwnerScope(browserScope)) {
    sharedWsConnections.add(ws);
    sharedRecheck.watch();
  }
  // Plus のブラウザーの接続が、端末のリモートと同じ命令を使えるか（'remote'）、そのワークスペースの会話だけか（'conversation'）
  const browserRemote = browserLevel(browserScope) === 'remote';
  // OS の操作（revealPath / openPath）を許すのは、サーバーのある PC の画面からの接続だけ（core/os-open.mjs）
  const local = !browserScope && isLocalRequest(req);
  // 中継越しの端末の画面（接続口が付ける x-pleiad-device）。見ている印と通知鍵の登録はこの端末のものとして扱う
  const via = local ? null : remote.deviceInfo(req.headers['x-pleiad-device']);
  if (via) connectionDevices.set(ws, via);
  // コンテキストの探索の錠（この接続で 1 つずつ。context.scan・context.skills・context.session の突き合わせ）
  const wsScanLock = scanLockOf(ws);
  // チャンネルの通話（core/call/）の参加者の ID。接続ごとに 1 つ（同じ人の 2 つのタブは別の参加者）
  const callConnId = crypto.randomUUID();
  if (voiceScreen) voiceScreen.connId = callConnId;
  callSockets.set(callConnId, ws);
  const screenActor = (workspaceId = browserScope ? browserWorkspaceKey(browserScope) : desktopWorkspaceNow()) =>
    callActor(browserScope, callConnId, workspaceId, () => ws.readyState === ws.OPEN);
  callScreens.set(callConnId, screenActor);
  // 古い接続を閉じてはいけない。クライアントは切れると自動再接続するので、
  // 「新しい方に付け替える」と互いに閉じ合って永久に落ち着かなくなる。
  // タブが複数あってもよい設計にして、イベントは全部に配る（流れの出来事だけは開いている会話の分。sendTo）。
  const resumed = runtime.turns.size > 0;
  // ready はこの接続にだけ返す。全部に配ると、受けた側のクライアントは初期化し直す
  // （一覧と開いている会話を読み込み直す）ので、別の端末がつながるたびに他の画面が揺れる（issue #11）。
  ws.send(JSON.stringify({
    kind: P.READY,
    ...(switched && selection && switchOwner && switchOwner === connectedUid && workspaceSelection.get(connectedUid) === selection.workspaceId
      ? { workspaceSwitch: selection } : {}),
    protocolVersion: P.PROTOCOL_VERSION,
    version: APP_VERSION,
    build: BUILD,
    hostInstance,
    // このホスト自身の ID。画面は 'local' のような別名を持たず、これを自分のホストの宛先にする
    ...(ownHostIdNow() ? { hostId: ownHostIdNow() } : {}),
    homeDir: os.homedir(),
    resumedTurn: (!browserScope || browserRemote) && resumed,
    // Plus のブラウザーの接続だけ。画面は 'conversation' のとき、ホストが答えない確かめ（git・worktree）をしない
    ...(browserScope ? { browserAccess: browserRemote ? 'remote' : 'conversation' } : {}),
    startedAt: SERVER_STARTED_AT,
    // この PC の今の時刻（ms）。画面は端末の時計とのずれを覚え、出来事の時刻（tool.start の at など）から経過を数えるときに補う（web/server-clock.mjs）
    now: Date.now(),
    // 離れた端末への通知を受けられる。古いホストにはこの欄が無く、端末は鍵の登録を送らない
    notify: 1,
    // 通話モード（/voice-ws）に対応している。この PC の画面・中継越しのペアリング済み端末（スマホ・リモートの窓）・ブラウザー範囲が remote の画面。
    // 鍵はホストが持ったまま（音声だけが中継を通る）。ブラウザー範囲が conversation の画面には出さない（docs/specs/web.md）
    voice: voiceAllowed({ local, via, browserScope }) ? 1 : 0,
    // クラウドの声: チャットはホストの持ち主だけ、通話は組織のメンバー全員（それぞれの券で読む）
    ...(voiceScreen && cloudVoiceAvailable(browserScope) ? { cloudChatVoice: 1 } : {}),
    ...(voiceScreen ? { cloudCallVoice: 1 } : {}),
    // 画面の言語。setting は設定値（auto|ja|en）、lang は実際に使う言語（ja|en）、explicit は利用者か環境変数で明示的に選ばれているか
    locale,
    // 送信予定の時刻をこの PC の時刻でも添えるため（見ている端末と時刻帯が違うとき）
    hostTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    // 遅い命令・送信待ちの診断記録のしきい値（ms）
    slow: slowLog.clientConfig(),
    waitingTrace,
  }));
  // 切断中の通知を受けた画面が一覧を取り直せるよう、宛先の hostId を送ってから通知を再送する。
  attach(ws);
  waitingConnections.set(ws, { id: crypto.randomUUID(), sent: -1, visible: new Set() });
  deliverWaiting(ws);
  if (!browserScope || browserRemote) notifyWaiting(ws, browserScope);
  void sendTodoWaits(ws).catch(() => {});
  // エージェントのブラウザー（PC の Chrome）への接続の今の状態。ホストの PC の画面だけ（リモートの端末へは送らない）
  if (local) hostScreens.add(ws);
  if (chromeConnection && local) ws.send(JSON.stringify(chromeBrowserFrame(chromeConnection.state())));
  // 待機中でない Chrome の窓の今の状態（会話ごと。つなぎ直した画面が、引き継ぎ中などを取りこぼさない）
  if (!browserScope) {
    for (const state of chromeControl?.snapshot() ?? []) ws.send(JSON.stringify({ kind: P.EVENT, event: { type: 'chromeControl', ...state } }));
    for (const text of chromeWindowFrames()) ws.send(text);
  } else if (browserRemote) {
    for (const state of chromeControl?.snapshot() ?? []) {
      sendBrowserSessionFrame(ws, state.sessionId, JSON.stringify({ kind: P.EVENT, event: { type: 'chromeControl', ...state } }));
    }
    for (const id of chromeRelay?.view.sessions() ?? []) {
      sendBrowserSessionFrame(ws, id, JSON.stringify(chromeWindowFrame(id, chromeWindowState(id))));
    }
  }
  ws.on("close", () => {
    detach(ws);
    notifyPresence.clear(ws);
    // 見ていた Chrome の窓の映像は、見る端末がいなくなれば止める
    const viewer = screencastClients.get(ws);
    if (viewer) chromeScreencastHub?.forget(viewer);
    // 共有ホストのメンバーの接続が切れた: Plus が外したときの切断（4401 'account'）かもしれないので、ホストの共有先を見直す
    if (isNonOwnerScope(browserScope)) {
      sharedWsConnections.delete(ws);
      sharedRecheck.nudge();
    }
    // 「/」の候補を読んでいる途中なら止める（探索の錠を手放し、要らない読みを続けない）
    opsContext.abortSkills(wsScanLock);
    // 通話に入っていたら、ほかの参加者へ「出た」を送って部屋から外す
    callScreens.delete(callConnId);
    calls?.disconnect(callConnId);
    callSockets.delete(callConnId);
  });

  let pendingLogout;
  ws.on("message", async (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg?.kind !== P.COMMAND) return;
    msg.command = P.incomingCommand(msg.command);
    if (!msg.command) return;
    if (switched && !currentSelection()) {
      if (!pendingLogout) ws.close(1000);
      return;
    }

    const cmdStart = performance.now();
    // 接続ごとに重複する msg.id の代わりに、画面が読み出しごとに振った UUID だけを記録する。
    const historyId = msg.command === 'loadSession' && msg.args?.historyRequestId;
    const traceHistory = typeof historyId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(historyId);
    if (traceHistory) console.log('[history-request]', historyId, 'received');
    const cmdLabel = msg.command === 'invoke' && typeof msg.args?.op === 'string'
      ? `invoke:${msg.args.op}`
      : msg.command;
    const cmdSessionId = typeof msg.args?.sessionId === 'string'
      ? msg.args.sessionId
      : (typeof msg.args?.args?.sessionId === 'string' ? msg.args.args.sessionId : undefined);
    wsInFlight += 1;
    let settled = false;
    let replied = false;
    const finishCmd = () => {
      if (settled) return;
      settled = true;
      wsInFlight = Math.max(0, wsInFlight - 1);
    };

    // Command IDs are scoped to a socket. Broadcast events, never private replies
    // (connection-check receipts and concurrent clients can share the same ID).
    // code: 失敗の種類。画面は文言（言語で変わる）ではなくこれで見分ける
    // extra: 失敗に添える機械が読む欄（invoke の issues）
    // 画面が bulk を添えたコマンドの大きい返事は、中継越しなら WS の外（HTTP の /bulk/<id>）で渡す。WS の後の返事・出来事を待たせない
    const reply = (ok, payload, code, extra) => {
      if (!replied) {
        replied = true;
        slowLog.recordServerCommand({
          command: cmdLabel,
          ms: performance.now() - cmdStart,
          sessionId: cmdSessionId,
          outcome: ok ? 'ok' : 'error',
          errorCode: !ok && typeof code === 'string' ? code : undefined,
          inFlight: wsInFlight,
        });
      }
      finishCmd();
      if (ws.readyState !== ws.OPEN) return;
      const changed = switched && !currentSelection();
      if (changed) {
        // ログアウト自身が UID を消す。その要求の成功だけを返してから閉じる。
        if (pendingLogout && pendingLogout !== msg) return;
        if (pendingLogout !== msg || !ok || selection !== latestWorkspaceSwitch || !connectedUid
          || plusSession.snapshot().signedIn || payload?.signedIn !== false || payload.uid !== null) return ws.close(1000);
      }
      const bulk = !changed && ok && msg.bulk === true && !local
        ? bulkReplies.offer(secretMasker.json(JSON.stringify(payload ?? null)), browserPartition(browserScope)) : null;
      ws.send(secretMasker.json(JSON.stringify(P.commandResponse(msg.id, ok, payload, { bulk, code, extra }))));
      if (changed) ws.close(1000);
      if (traceHistory) console.log('[history-request]', historyId, ok ? 'replied' : 'replied-error');
    };

    // 審査モード: 許可の一覧（core/review-mode.mjs の COMMAND_PASS）にある命令だけ通す。ほかは何もせずに断る
    if (isReviewMode() && !commandAllowed(msg.command)) return reply(false, t('review.commandRefused'), 'REVIEW_MODE');
    // ホストの PC の画面だけでできる操作。中継越しの端末から来たものは断る
    if (!local && HOST_ONLY_COMMANDS.has(msg.command)) return reply(false, t('remote.hostOnly'), 'host_only');

    // 画面のコマンドは、操作の一覧（core/ops/）の同じ操作を人（画面）として呼ぶだけの外側。返り値は人に返す形（uiHandler）のまま。
    // viaOp(id)                  msg.args をそのまま渡す。then（成功の返り値を画面の形に直す）は第 2 引数に関数で渡せる
    // viaOp(id, input, { shape })  input を渡す（送らない欄 null・undefined は省く）。shape は従来の返り値の形へ寄せるとき
    // code が FAILED（code の無い失敗）なら画面へは code を付けない
    // msg.args をそのまま渡すときは、操作の入力に無い欄を無視する（昔の呼び出しは、前の返りをそのまま重ねて渡すことがある）
    const args = msg.args;
    // 画面の操作は、その画面のワークスペースに固定して呼ぶ（ブラウザー版はその窓の、デスクトップは選んでいる所）。
    // デスクトップは今の値をすぐ使い、起動の直後の種類の覚え直しを待つのは会話を作る op だけ
    // 状態のグループ（statuses.*）だけは、呼び出しが渡す workspaceId に従う（scope の無い PC 同士の接続）。ブラウザー版は scope で決め、違えば断る。
    // 渡さない古い版の端末は個人として扱う。どれも受け側が今選んでいるワークスペースへは書かない（resolveStatusWorkspace）
    const uiOpsScope = async (id) => {
      let workspaceId;
      if (STATUS_WORKSPACE_OPS.has(id)) {
        const r = resolveStatusWorkspace({ scope: browserScope, claimed: claimedWorkspace(msg.args), local });
        if (!r.ok) throw Object.assign(new Error(t('statuses.workspaceMismatch')), { code: r.code });
        workspaceId = r.workspaceId;
      } else if (browserScope) workspaceId = browserWorkspaceKey(browserScope);
      if (workspaceId === undefined) workspaceId = switched ? connectedWorkspace : await desktopWorkspaceId({ wait: id === 'sessions.new' });
      return { workspaceId, nonOwner: isNonOwnerScope(browserScope), actor: actorOf(browserScope), browserUid: browserScope?.uid };
    };
    const known = (id, raw) => {
      const shape = opsRegistry.get(id)?.input?.shape;
      if (!shape || !raw || typeof raw !== 'object' || Array.isArray(raw)) return raw ?? {};
      return Object.fromEntries(Object.entries(raw).filter(([k]) => Object.hasOwn(shape, k)));
    };
    const viaOp = async (id, second, { shape = (r) => r, withDeps = d => d, keepNull = [] } = {}) => {
      const then = typeof second === 'function' ? second : shape;
      const input = typeof second === 'function' || second === undefined ? known(id, msg.args)
        : Object.fromEntries(Object.entries(second ?? {}).filter(([k, v]) => v !== undefined && (v !== null || keepNull.includes(k))));
      // 操作が投げても必ず返事をする。返事が無いと画面の cmd は待ち続け、一覧の取り直し（refresh）が後の分まで止まる
      try {
        const scope = await uiOpsScope(id);
        const r = await opsRegistry.invoke({ by: 'human', via: 'ui', local }, id, input, { ...withDeps(opsDeps(locale.lang, scope)), scanLock: wsScanLock, chromeNavigate: args => browserUnifyWs.navigate(args, { by:browserUnifyWs.clientId(ws), client:ws }) });
        return r.ok ? reply(true, await then(r.result, scope)) : reply(false, r.error, r.code === FAILED ? undefined : r.code, r.issues ? { issues: r.issues } : undefined);
      } catch (err) {
        console.error(`  [command ${msg.command}]`, String(err?.stack ?? err));
        return reply(false, String(err?.message ?? err), typeof err?.code === 'string' ? err.code : undefined);
      }
    };

    let releaseUpdateGate;
    let browserTarget = null;
    try {
      if (browserScope) {
        if (isNonOwnerScope(browserScope) && sharedTurns.isRemoved(browserWorkspaceKey(browserScope))) {
          reply(false, t('session.notFound'), 'SESSION_NOT_FOUND');
          ws.close(4401, 'account');
          return;
        }
        let target = browserCommandTarget(msg.command, args, browserRemote ? 'remote' : 'conversation', browserScope);
        if (msg.command === 'resolvePermission' && !args?.always && args?.scope !== 'always') {
          target = null;   // resolvePermission checks both the displayed conversation and the target.
        }
        if (['attachChunk', 'attachFinish', 'attachCancel'].includes(msg.command)) {
          target = attachPending.get(args?.uploadId)?.sessionId;
        }
        if (target === undefined) return reply(false, t('session.notFound'), 'SESSION_NOT_FOUND');
        if (target !== null && !(await browserCanUseSession(browserScope, target))) {
          return reply(false, t('session.notFound'), 'SESSION_NOT_FOUND');
        }
        // 共有ホストのメンバー: 命令の対象のほかに入力が名指す会話（parentSessionId など）も、入っていないワークスペースなら断る。
        if (isNonOwnerScope(browserScope) && await firstOutsideSession(args, id => browserCanUseSession(browserScope, id).catch(() => false))) {
          return reply(false, t('session.notFound'), 'SESSION_NOT_FOUND');
        }
        if (['attachFile', 'attachStart'].includes(msg.command) && !await resolveBackendForSession(target)) {
          return reply(false, t('session.notFound'), 'SESSION_NOT_FOUND');
        }
        if (!browserRemote && msg.command === 'sendMessage' && Array.isArray(args?.attachments) &&
            (await Promise.all(args.attachments.map(file => browserAttachment(target, file?.path)))).some(file => !file)) {
          return reply(false, t('send.invalidAttachments'));
        }
        browserTarget = target ?? null;
      }
      const operation = msg.command === 'invoke' ? opsRegistry.get(msg.args?.op) : opsRegistry.getLegacy(msg.command);
      // Only definitions guaranteed to remain reads can be abandoned during
      // shutdown. Dynamic risks and unknown commands keep protecting writes.
      const readOnly = operation?.risk === 'read' && !operation.riskOf;
      // runTurn holds its own lease, classified by whether it can be resumed.
      releaseUpdateGate = updateGate.enter({ blocking: !readOnly && msg.command !== 'runTurn', label: operation?.id ?? msg.command, sessionId: browserTarget ?? msg.args?.sessionId ?? null });
      // ブラウザーの一本化の WS のコマンド（core/browser-unify-ws.mjs）
      if (isBrowserUnifyCommand(msg.command)) {
        try {
          // client は接続そのもの（pageResult が「この会話を見ている接続か」を確かめる）
          return reply(true, await browserUnifyWs.handle({ command: msg.command, args: msg.args ?? {}, local, client: ws }));
        } catch (err) {
          return reply(false, String(err?.message ?? err), typeof err?.code === 'string' ? err.code : undefined);
        }
      }
      switch (msg.command) {
        case 'chromeAddress':
        case 'pageResult':
        case 'pageEnv':
          return reply(false, 'UNSUPPORTED', 'UNSUPPORTED');
        case 'chromeNavigate':
          return await viaOp('browser.chromeNavigate');
        case 'listMcpConfig':
          return await viaOp('mcp.nativeList');
        case 'readMcpServer':
          return await viaOp('mcp.nativeRead');
        case 'saveMcpServer':
          return await viaOp('mcp.nativeSave');
        // ---- Pleiad 自身の MCP 登録と、その認証（担当が Pleiad のときに使う）。秘密の値は返さない
        case 'listPlyMcp':
          return await viaOp('mcp.list');
        case 'setPlyMcpSettings':
          return await viaOp('mcp.setSettings');
        case 'renamePlyMcp':
          return await viaOp('mcp.rename');
        case 'importPlyMcp':
          return await viaOp('mcp.import');
        case 'readPlyMcp':
          return await viaOp('mcp.read');
        case 'savePlyMcp':
          return await viaOp('mcp.save');
        case 'deletePlyMcp':
          return await viaOp('mcp.delete');
        case 'mcpAuthStart': {
          const name = msg.args?.name, definition = await plyMcp.registration(name);
          return reply(true, await mcpOAuth.start(name, definition, await plyMcp.connection(name, process.cwd())));
        }
        case 'mcpAuthStatus':
          return await viaOp('mcp.authStatus');
        case 'mcpAuthLogout': {
          const name = msg.args?.name, definition = await plyMcp.registration(name);
          return reply(true, await mcpOAuth.logout(name, definition, await plyMcp.connection(name, process.cwd()).catch(() => null)));
        }
        case 'mcpReconnect':
          return await viaOp('mcp.reconnect');
        // Pleiad Plus。状態は plus.status 操作を通し、ログイン・取り消し・ログアウトは人だけ（HUMAN_ONLY のアカウント）
        case 'plusStatus':
          return await viaOp('plus.status');
        case 'plusBillingRefresh':
          return reply(true, await plusSession.billingRefresh({ reconcile: msg.args?.reconcile === true }));
        case 'plusSettingsLink':
          if (msg.args?.section === 'navigation') return reply(true, await plusSettingsNavigation(plusSession.client));
          return reply(true, { url: await plusSettingsLink(plusSession.client, msg.args) });
        case 'plusLogin':
          return reply(true, await plusSession.login());
        case 'plusLoginCancel':
          return reply(true, await plusSession.cancelLogin());
        case 'plusLogout':
          if (switched) pendingLogout = msg;
          try { return reply(true, await plusSession.logout()); }
          finally { pendingLogout = undefined; }
        // プロフィール画像。画像は画面が切り抜いた base64（100 KB まで）。人だけ
        case 'plusAvatarSet':
          return reply(true, await plusAvatar.set({ image: msg.args?.image }));
        case 'plusAvatarGoogle':
          return reply(true, await plusAvatar.google());
        case 'plusAvatarDelete':
          return reply(true, await plusAvatar.remove());
        // 表示名。null か空なら初期値（Google のアカウント名、無ければメールの @ より前）に戻す。人だけ
        case 'plusProfileSet':
          return reply(true, await plusProfile.setName({ displayName: msg.args?.displayName }));
        case 'remotePcWorkspaces': {
          const { pcHostId: hostId, tenantId, enabled } = args ?? {};
          if (!plusSession.snapshot().signedIn || typeof hostId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(hostId)) {
            return reply(false, t('remote.pcWorkspacesInvalid'));
          }
          const endpoint = `/v1/hosts/${hostId}/workspaces`;
          if (tenantId === undefined) return reply(true, await plusSession.client.request('GET', endpoint));
          if (typeof tenantId !== 'string' || !/^[0-9a-f-]{36}$/.test(tenantId) || typeof enabled !== 'boolean') {
            return reply(false, t('remote.pcWorkspacesInvalid'));
          }
          const result = await plusSession.client.request('PATCH', `${endpoint}/${tenantId}`, { body: { enabled } });
          plusHostsCache = null;
          await plusHost.confirmWorkspaces();
          emitGlobal({ type: 'workspaceHostsChanged', sessionId: null });
          return reply(true, result);
        }
        // 設定 › 共有（core/remote/shared-host-policy.mjs）。ホストの画面の人だけ（HOST_ONLY_COMMANDS・HUMAN_ONLY）
        case 'sharedHostPolicy':
          return reply(true, await sharedHostPolicyView());
        case 'sharedHostPolicySet': {
          const { consent, tenantId, folders, secrets: secretIds } = args ?? {};
          if (consent !== undefined) {
            if (typeof consent !== 'boolean') return reply(false, t('remote.sharedHostPolicyInvalid'));
            const before = sharedHostOn();
            await sharedHostPolicy.setConsent(consent);
            // 同意が変わったら（capabilities.sharedHost を載せるかが変わる）、新しい host の券で中継を張り直す
            // （Plus は今の capabilities で非オーナーを通す・断る。同意を外したら、つながっていたメンバーは入り直せない）
            // （登録済みの PC は PUT をやり直さない。capabilities は中継の券で Plus に届く）
            if (before !== sharedHostOn()) remote.restartPlus();
          }
          if (tenantId !== undefined) {
            if (!Array.isArray(folders) || !Array.isArray(secretIds)) return reply(false, t('remote.sharedHostPolicyInvalid'));
            try { await sharedHostPolicy.setWorkspace(tenantId, { folders, secrets: secretIds }); }
            catch (e) { if (e instanceof SharedHostPolicyError) return reply(false, t('remote.sharedHostPolicyInvalid')); throw e; }
          }
          // 動いているターンのシェルへ渡す秘密情報を入れ直す（同意・登録の変更が次のコマンドから効く）
          void refreshRunningSecrets();
          return reply(true, await sharedHostPolicyView());
        }
        case 'plusCloudStoppedRead': {
          // 止まったクラウドの読み取りだけを Plus へ中継する。起こす口（wake）ではない
          const { tenantId = null, hostId = null, kind, params = {} } = msg.args ?? {};
          if (!['lists', 'chat', 'channel', 'people'].includes(kind)) return reply(false, 'invalid stopped-read kind');
          if (hostId !== null && typeof hostId !== 'string') return reply(false, 'invalid stopped-read host');
          const tenant = typeof tenantId === 'string' && /^[0-9a-f-]{36}$/i.test(tenantId) ? tenantId : await cloudPersonalTenant();
          if (!tenant) return reply(false, t('plus.notSignedIn'));
          const query = new URLSearchParams();
          for (const key of ['sessionId', 'channelId', 'threadId', 'limit', 'offset', 'before', 'part', 'after']) {
            if (params?.[key] !== undefined && params[key] !== null && params[key] !== '') query.set(key, String(params[key]));
          }
          const path = `/v1/tenants/${encodeURIComponent(tenant)}/cloud-host${hostId ? `/shared/${encodeURIComponent(hostId)}` : ''}/stopped/${kind}${query.size ? `?${query}` : ''}`;
          try {
            return reply(true, await plusSession.client.request('GET', path));
          } catch (error) {
            const body = error?.body && typeof error.body === 'object' && typeof error.body.state === 'string' ? error.body : null;
            if (body) return reply(true, body);
            throw error;
          }
        }
        case 'workspaceHosts': {
          const workspaceId = switched ? connectedWorkspace : await desktopWorkspaceId({ wait: true });
          if (!plusSession.snapshot().signedIn) return reply(true, { workspaceId, hosts: [], localShared: false });
          const wanted = workspaceId?.toLowerCase() ?? await cloudPersonalTenant();
          if (!wanted || !/^[0-9a-f-]{36}$/i.test(wanted)) throw new Error('workspace unavailable');
          const ownHostId = plusHost.host()?.hostId ?? remote.hostInfo()?.hostId ?? null;
          const [catalog, ownRows] = await Promise.all([
            desktopCatalog(wanted, true),
            ownHostId ? plusSession.client.request('GET', '/v1/hosts/' + ownHostId + '/workspaces').catch(() => null) : null,
          ]);
          await plusHost.confirmWorkspaces();
          const ownRow = ownRows?.workspaces?.find(w => w.id?.toLowerCase() === wanted);
          const rows = catalog.filter(h => h.id !== ownHostId).map(({ id, name, kind, status, workspaces, mine, ownerName, updateRequired }) =>
            ({ id, name, kind, status: kind === 'cloud' && status === 'offline' ? 'stopped' : status, workspaces, mine, ownerName, updateRequired }));
          return reply(true, {
            workspaceId,
            localShared: catalog.some(h => h.id === ownHostId),
            pcNotAllowed: ownRow?.reason === 'pc_not_allowed',
            hosts: rows,
          });
        }
        case 'contextSettings':
          return await viaOp('context.settings');
        // 会話の文脈（context.session）。突き合わせはこの接続の探索の錠の中（別のスキャンが走っていれば飛ばす）
        case 'sessionContext':
          return await viaOp('context.session');
        case 'plyInstructions':
          return await viaOp('context.plyInstructions');
        case 'setPlyInstructions':
          return await viaOp('context.setPlyInstructions');
        case 'refreshContext':
          return await viaOp('context.refresh');
        case 'contextDiff':
          return await viaOp('context.diff');
        // ---- git の動き（読み取りだけ）。作業場所は会話の cwd。git が無い・git 管理外は git: null
        case 'gitStatus':
          return await viaOp('git.status');
        case 'gitPanel':
          return await viaOp('git.changes');
        case 'gitDiff':
          return await viaOp('git.diff');
        case 'gitHistory':
          return await viaOp('git.history');
        case 'gitCommit':
          return await viaOp('git.commit');
        case 'gitWorktrees':
          return await viaOp('git.worktrees');
        case 'gitWorktree':
          return await viaOp('git.worktree');
        case 'gitPrs':
          return await viaOp('git.prs');
        // ---- worktree。ぶつかりの確認・明示的な作成・片付けの操作
        case 'worktreeCheck':
          return await viaOp('worktrees.check');
        // 作成・片付け・残す・退避・元に戻すは worktrees.*（core/ops/worktrees.mjs。AI も同じ操作を呼ぶ）
        case 'worktreeSplit':
          return await viaOp('worktrees.split');
        case 'worktreeDiscard':
          return await viaOp('worktrees.discard');
        case 'worktreeKeep':
          return await viaOp('worktrees.keep');
        case 'worktreeArchive':
          return await viaOp('worktrees.archive');
        case 'worktreeRestore':
          return await viaOp('worktrees.restore');
        case 'setSessionMcp':
          return await viaOp('context.setSessionMcp');
        case 'agentMcp':
          return await viaOp('context.agentMcp');
        case 'mcpMatrix':
          return await viaOp('context.mcpMatrix');
        case 'setMcpAgent':
          return await viaOp('context.setMcpAgent');
        case 'setMcpRow':
          return await viaOp('context.setMcpRow');
        case 'docMatrix':
          return await viaOp('context.docMatrix');
        case 'setDocAgent':
          return await viaOp('context.setDocAgent');
        case 'setDocRow':
          return await viaOp('context.setDocRow');
        case 'revertDocRows':
          return await viaOp('context.revertDocRows');
        case 'contextScopes':
          return await viaOp('context.scopes');
        case 'removeContextPlace':
          return await viaOp('context.removePlace');
        case 'repairDocAgents':
          return await viaOp('context.repairDocAgents');
        case 'nativeInstructions':
          return await viaOp('context.nativeInstructions');
        case 'contextFindings':
          return await viaOp('context.findings');
        case 'setContextSettings':
          return await viaOp('context.setSettings');
        // ---- Hooks（各エージェントの元の設定ファイル。core/hooks-config.mjs）。コマンドは実行しない
        case 'scanHooks':
          return await viaOp('hooks.scan');
        case 'readHook':
          return await viaOp('hooks.read');
        case 'hookTargets':
          return reply(true, await hooksConfig.targets(msg.args ?? {}));
        case 'saveHooks':
          return await viaOp('hooks.saveNative');
        case 'copyHooks':
          return await viaOp('hooks.copy');
        case 'sessionHooks':
          return await viaOp('hooks.session');
        // ---- Pleiad の Hooks の登録と担当（<data>/hooks.json。core/pleiad-hooks.mjs）。エージェントの設定ファイルは書かない
        case 'plyHooks':
          return await viaOp('hooks.list');
        case 'readPlyHook':
          return await viaOp('hooks.readPly');
        case 'savePlyHook':
          return await viaOp('hooks.save');
        case 'removePlyHook':
          return await viaOp('hooks.remove');
        case 'togglePlyHook':
          return await viaOp('hooks.toggle');
        case 'plyHookPreview': {
          // 追加・編集のシートの確認: エージェントごとの渡し方（イベント・matcher・アダプター・渡せない理由）。保存はしない
          const value = msg.args?.value ?? {};
          const hook = { ...value, targets: Array.isArray(value.targets) ? value.targets : [], matcher: value.matcher ?? '' };
          return reply(true, { targets: Object.fromEntries(hookTargetIds.map(a => { const d = hook.targets.includes(a) ? deliverable(hook, a) : null;
            return [a, d ? { status: d.status, reasons: d.reasons, warnings: d.warnings ?? [], event: d.event, matcher: d.matcher, adapter: d.adapter } : null]; })) });
        }
        case 'hooksUnifyPreview':
          return await viaOp('hooks.unifyPreview');
        case 'setHooksOwner':
          return await viaOp('hooks.setOwner');
        case 'repairPlyHooks':
          return await viaOp('hooks.repair');
        case 'hooksMatrix':
          return await viaOp('hooks.matrix');
        case 'setHookAgent':
          return await viaOp('hooks.setAgent');
        case 'setHookRow':
          return await viaOp('hooks.setRow');
        case 'setHookGroup':
          return await viaOp('hooks.setGroup');
        case 'setHookPlace':
          return await viaOp('hooks.setPlace');
        case 'revertHookRow':
          return await viaOp('hooks.revertRow');
        case 'removeHookPlace':
          return await viaOp('hooks.removePlace');
        case 'resetHooksAgents':
          return await viaOp('hooks.resetAgents');
        // 探索は接続ごとに 1 つずつ（context.scan・context.skills）。走っている間の 2 つ目は SCAN_BUSY
        case 'scanContext':
          return await viaOp('context.scan');
        case 'slashSkills':
          return await viaOp('context.skills');
        // 画面の一覧は行を細くし、delta なら前に受けた写し（since）からの差分で返す（core/session-list-delta.mjs）。
        // delta・since は画面の受け方の指定なので、操作（sessions.list）の入力には渡さない
        case "listSessions": {
          // externalLimit・automated は、Pleiad の外で作った会話をどこまで出すかの指定（core/session-list.mjs の list）。
          // externalMore は返り値に足し、一覧の終わりの先にまだ外の会話があるかを画面へ知らせる（delta のときだけ）
          // window・keep は、画面が一覧を開いていない間に頼む小さい一覧の指定（core/session-list-window.mjs。delta のときだけ効く）。
          // 古い画面は付けないので全部を返す
          // listed は一覧を開いている画面の頼み。脇の一覧に出ない委譲された子を、keep の家族のほかは外す（同じ所）
          const { delta, since, externalLimit, automated, window: windowSize, paged, recentOnly, cursor, keep, listed, ...input } = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
          const shown = {
            externalLimit: Number.isInteger(externalLimit) && externalLimit > 0 ? Math.min(externalLimit, EXTERNAL_LIMIT_MAX) : 0,
            automated: automated === true,
          };
          return await viaOp('sessions.list', args === undefined ? undefined : input, {
            withDeps: deps => ({ ...deps, sessions: { ...deps.sessions, rows: async () => {
              // 差分の印（since）の無い頼み = 画面の最初の一覧。外の会話の読み足しは待たない（sessionList の externalWait）
              const listArgs = { ...shown, externalWait: since !== undefined };
              const rows = browserScope ? await sessionList({ track: false, browserScope, ...listArgs }) : await deps.sessions.rows(listArgs);
              if (delta === true && paged === true && Number.isInteger(windowSize) && windowSize > 0) {
                const page = sidebarPage(rows, { size: Math.min(windowSize, rows.length), cursor, keep, recentOnly: recentOnly === true });
                const shownRows = page.rows.map(sessionListPresentation);
                const data = listDeltas.reply(ws, shownRows, { since });
                return { ...data, next: page.next, loaded: page.loaded, unread: page.unread };
              }
              const slim = rows.map(sessionListPresentation);
              return delta === true ? listDeltas.reply(ws, windowRows(slim, { size: windowSize, keep, listed: listed === true }), { since }) : slim;
            } } }),
            shape: (result, scope) => shown.externalLimit && result && !Array.isArray(result)
              ? { ...result, externalMore: sessionView.externalMore(shown.externalLimit, { automated: shown.automated, workspaceId: scope?.workspaceId }) }
              : result,
          });
        }

        // リモート（ホスト側）。秘密・トークンは返さない（core/remote/connector.mjs）
        case 'remoteStatus':
          return await viaOp('remote.status');
        case 'setRemoteSettings':
          return reply(true, withResident(await remote.setSettings(msg.args ?? {})));
        case 'setRemoteResident':
          return await viaOp('remote.setResident');
        case 'remotePairingStart':
          return reply(true, await remote.startPairing());
        case 'remotePairingCancel':
          return reply(true, withResident(await remote.cancelPairing()));
        case 'remotePairingApprove':
          return reply(true, await remote.approve(msg.args?.id));
        case 'remotePairingDeny':
          return reply(true, withResident(await remote.deny(msg.args?.id)));
        // 通知。この PC の設定とスマホの一覧は設定 › 通知。スマホの通知鍵と設定の登録は、端末の画面（中継越し）からだけ
        case 'notifyStatus':
          return await viaOp('notify.status');
        // この PC の通知・スマホごとの切り替えは notify.*（AI も同じ操作を呼ぶ）。画面には設定 › 通知の材料を返す
        case 'setNotifyPc':
          return await viaOp('notify.setPc', () => notifyStatus());
        case 'setNotifyDevice':
          return await viaOp('notify.setDevice', () => notifyStatus());
        case 'notifyRegister': {
          const via = connectionDevices.get(ws);
          if (!via?.mobile) throw new Error(t('notify.error.notDevice'));
          const registered = await remote.registerNotify(via.id, msg.args ?? {});
          emitGlobal({ type: 'notifyStatus', status: await notifyStatus(), sessionId: null });
          return reply(true, registered);
        }
        // 取り消しは端末からもできる（失くした端末を別の端末から止める）。by は取り消した機器
        case 'remoteRevoke':
          return reply(true, withResident(await remote.revoke(msg.args?.id, { by: connectionDevices.get(ws)?.id ?? 'host' })));
        case 'remoteRevokedHide':
          return reply(true, withResident(await remote.hideRevoked(msg.args?.key)));
        // 続けて断ったので止めていた、公式の中継からの申し込みを再開する（ホストの PC の画面だけ）
        case 'remotePlusRequestsResume':
          return reply(true, withResident(await remote.resumePlusRequests()));
        case 'plusHostRebind':
          return reply(true, withResident(await remote.plusHostRebind()));
        // Claude のアカウント（会話ごとに選ぶ）。返すのは名前と専用フォルダのログインの有無だけ
        // 互換の接続先（core/compat-endpoints.mjs）。キーは返さない。確認の失敗は例外ではなく { ok: false, error, lines } で返す（理由の行を画面に出すため）
        case 'compatEndpoints':
          return await viaOp('endpoints.list');
        case 'compatEndpointCheck': {
          assertBackendAllowed(msg.args?.input?.agent);
          try { return reply(true, await compatEndpoints.check(msg.args?.input, { id: msg.args?.id ?? null })); }
          catch (e) { if (e instanceof CheckError) return reply(true, { ok: false, error: e.message, lines: e.lines ?? [], code: e.code }); throw e; }
        }
        case 'compatEndpointSave': {
          assertBackendAllowed(msg.args?.input?.agent);
          const saved = await compatEndpoints.save(msg.args?.input, msg.args?.receipt, { id: msg.args?.id ?? null });
          emitGlobal({ type: 'compatEndpointsChanged', sessionId: null });
          return reply(true, saved);
        }
        // 保存済みの接続先の確認し直しと削除は compatEndpoints.*（キーを入力しない。AI も同じ操作を呼ぶ）
        case 'compatEndpointRecheck':
          return await viaOp('compatEndpoints.recheck');
        case 'compatEndpointDelete':
          return await viaOp('compatEndpoints.delete', () => availableEndpoints());
        // 設定の接続先の［既定にする］（新しい会話の既定は 1 つ）。互換の接続先は id。CLI のログイン・登録したアカウントは
        // account（'' = CLI のログイン）を付け、既定の接続先を公式に戻してから既定のアカウントを書く（データの形は今のまま）
        case 'compatEndpointDefault': {
          const agentId = String(msg.args?.agent ?? '');
          assertBackendAllowed(agentId);
          const account = msg.args?.account;
          if (account !== undefined) {
            const backend = getBackend(agentId);
            if (!backend || typeof account !== 'string' || (account && !(await accountHas(backend, account)))) throw new Error(t('settings.accountNotRegistered'));
            if (backend.capabilities?.compatEndpoints) await compatEndpoints.setDefault(agentId, '');
            await rememberAccount(agentId, account);
            emitGlobal({ type: 'compatEndpointsChanged', sessionId: null });
            return reply(true, await availableEndpoints());
          }
          await compatEndpoints.setDefault(agentId, String(msg.args?.id ?? ''));
          emitGlobal({ type: 'compatEndpointsChanged', sessionId: null });
          return reply(true, await availableEndpoints());
        }
        case 'claudeAccounts':
          assertBackendAllowed(claudeBackendId);
          return reply(true, await enrichClaudeAccountsList(await claudeAccounts.list()));
        // 名前の変更だけ（新しいアカウントは claudeLoginStart の名前とログインで作る）
        case 'saveClaudeAccount': {
          assertBackendAllowed(claudeBackendId);
          const { id, name } = msg.args ?? {};
          const saved = await claudeAccounts.rename({ id, name });
          emitGlobal({ type: 'claudeAccountsChanged', sessionId: null });
          return reply(true, { ...saved, ...(await enrichClaudeAccountsList(await claudeAccounts.list())) });
        }
        case 'deleteClaudeAccount': {
          assertBackendAllowed(claudeBackendId);
          const accountId = String(msg.args?.id ?? '');
          claudeLogin.cancelAccount(accountId);
          await claudeAccounts.remove(accountId);
          await claudeAccountConnectors.settings.remove(accountId).catch(() => {});
          accountConnectorPrepared.delete(accountId);
          await claudeConnectorsCache.remove(accountId).catch(() => {});
          refreshClaudeAccountCatalog(accountId);
          await dropAccountCandidates(accountId);
          quotaStore.invalidate();
          if (routingSettingsCache.enabled && ROUTING_USAGE_AUTO) routingUsage.refresh().catch(() => {});
          emitGlobal({ type: 'claudeAccountsChanged', sessionId: null });
          return reply(true, await enrichClaudeAccountsList(await claudeAccounts.list()));
        }
        // アカウントの認可（専用フォルダの claude auth login）を Pleiad から回す。accountId が無ければ name の新しいアカウント。進み具合は claudeLogin イベント
        case 'claudeLoginStart': {
          assertBackendAllowed(claudeBackendId);
          const { kind, accountId, name, open } = msg.args ?? {};
          if (accountId && !(await claudeAccounts.has(String(accountId)))) throw new Error(t('accounts.notRegistered'));
          if (!accountId) await claudeAccounts.assertNameFree(name);   // 認可を回す前に、名前の不正・重複を止める
          return reply(true, claudeLogin.start({ kind, accountId: accountId ? String(accountId) : undefined, name: name ? String(name).trim() : undefined, open: Boolean(open) }));
        }
        case 'claudeLoginCode':
          assertBackendAllowed(claudeBackendId);
          return reply(true, claudeLogin.submitCode(String(msg.args?.loginId ?? ''), msg.args?.code));
        case 'claudeLoginCancel':
          assertBackendAllowed(claudeBackendId);
          return reply(true, claudeLogin.cancel(String(msg.args?.loginId ?? '')));

        // 使えるエージェントと、その語彙・出し分けの材料
        case 'providerUsage':
          return await viaOp('delegation.usage', args);
        case "backends":
          return await viaOp('agents.list', args);

        case "setTurnSettings":
          return await viaOp('sessions.setTurnSettings', args, { keepNull: ['contextLimit'] });
        // 帯の［今すぐ変える］。作業中の予約を今のターンへ効かせる（applyTurnSettingsNow）
        case "applyTurnSettingsNow":
          return await viaOp('sessions.applyTurnSettings', args);

        case "saveDraft": {
          const { sessionId, text = "", attached = [], version, revision } = msg.args ?? {};
          if (!sessionId || !(await resolveBackendForSession(sessionId))) throw new Error(t('session.notFound'));
          if (typeof text !== "string" || text.length > 2_000_000 || !Array.isArray(attached)) throw new Error(t('session.draftTooLarge'));
          // 件数の上限は無い（添付の上限は 1 件 100MB だけ）。from は札の出どころの印（ホスト / この端末）
          const files = attached.map(a => ({ name: String(a.name ?? ""), path: String(a.path ?? ""), kind: String(a.kind ?? "file"), mime: String(a.mime ?? ""),
            ...(a?.from === "host" || a?.from === "device" ? { from: a.from } : {}),
            // size: 一覧の面に出す大きさ（分かるときだけ）
            ...(Number.isFinite(a?.size) && a.size >= 0 ? { size: a.size } : {}) }));
          if (files.some(a => a.path.length > 8192 || a.name.length > 4096)) throw new Error(t('session.attachmentInfoTooLarge'));
          // version: 2 = text が文中の添付の印（[添付] パス）を含む Markdown（位置が残る）。無い下書きは印が無く、添付は文末に付く
          const edit = sanitizeDraftEdit(msg.args?.edit);
          const editing = normalizeEditingState(text, msg.args?.editing);
          await store.setSessionData(sessionId, "draft", { text, attached: files, ...(editing ? { editing } : {}), ...(Number.isInteger(version) ? { version } : {}), ...(typeof revision === 'string' && revision.length <= 80 ? { revision } : {}), ...(edit ? { edit } : {}) }, { durable: true });
          if (!isReviewMode() && (await store.get(sessionId)).unsent && typeof msg.args?.cwd === "string") {
            await store.setMeta(sessionId, { cwd: msg.args.cwd });
          }
          return reply(true, "saved");
        }

        case "deleteUnsentSession":
          return await viaOp('sessions.deleteUnsent', args, { shape: () => "deleted" });
        case "deleteSession":
          return await viaOp('sessions.delete', args, { shape: () => "deleted" });

        // エージェントの切り替え（sessions.switchBackend）
        case "switchBackend":
          return await viaOp('sessions.switchBackend');

        case "runTurn": {
          // actorUid・actorWorkspace・actorProofRef はサーバーだけが付ける欄。WS からは受け取らない
          const { actorUid: _au, actorWorkspace: _aw, actorProofRef: _ar, ...turnArgs } = msg.args ?? {};
          await runTurn(turnArgs, () => reply(true, "started"));
          return;
        }
        case 'sendMessage': {
          const { sessionId, messageId, prompt, attachments, cwd, mode, rewind, settings: snapshot } = msg.args ?? {};
          if (!sessionId || !(await resolveBackendForSession(sessionId))) throw new Error(t('session.notFound'));
          const settings = sendSettings(snapshot);
          if (!settings) refuseRetired(await resolveBackendForSession(sessionId));
          if (typeof messageId !== 'string' || !/^[a-zA-Z0-9-]{8,80}$/.test(messageId)) throw new Error(t('send.messageIdRequired'));
          if (typeof prompt !== 'string' || !prompt.trim()) throw new Error(t('send.messageRequired'));
          if (attachments !== undefined && !Array.isArray(attachments)) throw new Error(t('send.invalidAttachments'));
          // 同じ会話の中で、発言の手前まで巻き戻して送り直す。{ beforeMessageId, stopRunning? }
          if (rewind !== undefined && (typeof rewind?.beforeMessageId !== 'string' || !rewind.beforeMessageId)) throw new Error(t('rewind.invalid'));
          // 委譲の子へ人が直接送る分には byHuman を付ける。届いた出来事が「あなた」の名札を付ける元（履歴は渡った時に残す台帳 recordDelivery）。
          // 共有ホストのメンバーの接続からは、サーバーだけが actorUid・actorWorkspace を付ける（画面・WS からは渡せない）
          const args = { prompt, ...(attachments ? { attachments } : {}), ...(cwd ? { cwd } : {}), ...(mode ? { mode } : {}), ...(settings ? { settings } : {}), ...(agentTasks.isChild(sessionId) ? { byHuman: true } : {}), ...actorArgs(actorOf(browserScope)) };
          const accepted = await acceptMessage(sessionId, messageId, args, { rewind });
          voiceScreen?.sent(sessionId);
          // 人の発言: 同じ会話の文字の質問と、リンクが指す質問に答えた（入力欄の上の「あなた待ち」から消す）。送った人が受け手の質問だけ（メンバーは actorUid、オーナーは null）
          void inboxSources.humanSaid({ place: `s/${sessionId}`, waitId: msg.args.waitId, text: prompt, answeredIn: `s/${sessionId}/${messageId}`, byUid: actorOf(browserScope)?.actorUid ?? null });
          return reply(true, accepted);
        }
        // 入力欄の `!`（シェルの行）。人の操作なので承認モードは掛けない。送信待ちにも送り直しの控えにも積まない
        case 'runShell':
          return await viaOp('shell.run');
        case 'stopShell':
          return await viaOp('shell.stop');
        // 行ごとの「渡さない」
        case 'skipShell':
          return await viaOp('shell.skip');
        case 'compactConversation':
          return await viaOp('sessions.compact', args);
        case 'cancelCompaction':
          return await viaOp('sessions.cancelCompaction', args);
        case 'setConversationAutoCompaction':
          return await viaOp('sessions.setAutoCompaction', args);
        case 'messageAction':
          return await viaOp('sessions.messageAction', args);
        case 'listMessages':
          return await viaOp('sessions.listMessages', args);

        // { sessionId?, reason?, turn? }。sessionId を省略したら全部止める。reason は user|update|quit（ほかは user）。操作では reason は理由の文で、この種類は kind。
        // turn は止めるつもりのターンの印（画面の確かめを開いた時の開始時刻）。今走っているターンと違えば何もせず { aborted: 0, stale: true } を返す
        case "abort":
          return await viaOp('sessions.abort', { sessionId: args?.sessionId, kind: ['user', 'update', 'quit'].includes(args?.reason) ? args.reason : undefined,
            ...(typeof args?.turn === 'string' && args.turn.trim() ? { turn: args.turn } : {}) });

        // 中断した会話を続ける。{ sessionId } -> { sent: "outbox"|"text", count }
        case "resume":
          return await viaOp('sessions.resume', args);

        case 'agentTasks':
          return await viaOp('delegation.tasks', { parentSessionId: args?.sessionId, parentSessionIds: args?.sessionIds, tree: args?.tree, taskIds: args?.taskIds, outline: args?.outline, page: args?.page });
        case 'agentTaskInstructions':
          return await viaOp('delegation.instructions', args);
        case 'cancelAgentTask':
          return await viaOp('delegation.taskCancel', args);
        // 委譲カードの「別の候補でやり直す」。{ taskId, candidate, stop?, approved? } -> { task } か、承認モードが強くなるときは { confirm }
        case 'retryAgentTask':
          return await viaOp('delegation.retry', args);

        // 委譲先の自動選択の設定（設定 › 委譲）。タスクごとの振り分けの記録は agentTasks の各行の routing。
        // キーは返さない（hasKey だけ）。refresh: true なら使用量を取り直してから返す
        case 'delegationRouting':
          return await viaOp('delegation.routing', args);
        // settings は prefs.json の delegationRouting に重ねる項目（null の項目は既定に戻す）。全体を検証してから保存する（settings.set の delegationRouting と同じ定義）
        // version は画面が読んだ版（delegationRouting の version）。今の版と違えば保存せず STALE_SETTINGS で断る（古い画面が後の変更を上書きしない）。
        // 付けない呼び出し（AI の操作・古い画面）は従来どおり通り、履歴に残る
        case 'setDelegationRouting':
          return await routingWrites.exclusive(
            async () => await viaOp('settings.set', { key: 'delegationRouting', value: args?.settings }, { shape: () => delegationRoutingState() }),
            { version: typeof args?.version === 'string' ? args.version : undefined });
        // API キー（設定 › API キー）。値は返さない。入れる・消す・割り当てるのは人だけ（HUMAN_ONLY の秘密の値）。
        // 登録しただけでは送らない。送り始めるのは、自動選択・wait_until の問いに使うキーを選んだとき（setApiKeyUse）と、接続先で選んだとき（compatEndpointSave の keyRef）
        case 'setApiKey': {
          const a = msg.args ?? {};
          return reply(true, a.id ? await apiKeys.replace(String(a.id), a.key) : await apiKeys.add({ provider: a.provider, label: a.label, key: a.key }));
        }
        case 'deleteApiKey':
          return reply(true, await apiKeys.remove(String(msg.args?.id ?? '')));
        // { use: judge:routing | computer:decider, id: キーの id | null（使わない）}
        case 'setApiKeyUse':
          return reply(true, await apiKeys.setUse(String(msg.args?.use ?? ''), msg.args?.id ?? null));
        // 移行の案内。{ keep: キーの id }（ほかの同じプロバイダーのキーをまとめる）か { keep: null }（このままにする）。どちらでも案内は二度と出ない
        case 'resolveApiKeyGuide':
          return reply(true, await apiKeys.resolveGuide(msg.args?.keep ?? null));
        case "resolvePermission": {
          const { id, allow, always, scope, message, messageKey, answers, annotations, response, receipt, editedInput } = msg.args ?? {};
          const w = runtime.waiting.get(id);
          // 片付いた承認への答え。画面は失敗にせず、そのカードを「別の場所で処理されました」に畳む（code で見分ける）
          if (!w) {
            deliverWaiting(ws);
            if (browserScope && !browserRemote) return reply(false, t('session.notFound'), 'SESSION_NOT_FOUND');
            return reply(false, t('approval.alreadyResolved'), 'ALREADY_RESOLVED');
          }
          if (browserScope) {
            const { targetSessionId, browserHandoff } = w.payload;
            if (!await browserCanSeeCard(browserScope, { ...w.payload, remote: w.remote })
                || targetSessionId !== w.payload.targetSessionId || browserHandoff !== w.payload.browserHandoff)
              return reply(false, t('session.notFound'), 'SESSION_NOT_FOUND');
          }
          // 答えられる人（第 2 段 A6）: 呼んだ人・組織の owner と admin・ホストのオーナー。ほかの人の画面には答える操作を出さないが、ホストでも断る
          if (!await canAnswer({ requesterUid: w.requesterUid }, cardAnswerer(browserScope)))
            return reply(false, t('approval.notAnswerer'), 'NOT_ANSWERER');
          if (runtime.waiting.get(id) !== w) return reply(false, t('approval.alreadyResolved'), 'ALREADY_RESOLVED');
          // ホストの子の承認の中継（この PC の会話のカード）。人の答えをホストへ運ぶ（受領証・1 回だけはホストが照合する。docs/specs/remote-relay.md）。
          // この道は画面（human）の WS のこの処理だけ。AI の道具（MCP・CLI・pleiad_task_*）からは作れない
          if (w.remote) {
            const r = await remoteDelegation.answerCard(id, { allow: allow === true, message: typeof message === 'string' ? message : null, answers, annotations, response });
            if (r.ok) return reply(true, 'ok');
            return reply(false, r.code === 'OFFLINE' ? t('approval.remoteOffline', { host: w.remote.hostName }) : r.code === 'HANDOFF_ONLY' ? t('approval.browserHandoffAllow') : t('approval.alreadyResolved'), r.code);
          }
          // Chrome の操作待ち（core/chrome/handoff.mjs）の「戻した・つながった」は、専用のボタン（browser.chromeResume ほか）からしか決まらない。
          // 一般の「許可」を受けると、人が戻していないのに「Chrome を戻しました」になる（botやスマホの通知の許可ボタンなど）。断る・止めるは通す
          if (w.payload.browserHandoff && allow === true) return reply(false, t('approval.browserHandoffAllow'), 'HANDOFF_ONLY');
          // 秘密情報の入力のカードは、値を保存する操作（secrets.answerRequest）でしか「保存した」にならない。ここで通すのは断るだけ
          if (w.payload.secretRequest && allow === true) return reply(false, t('secrets.requestAnswerOnly'), 'SECRET_INPUT_ONLY');
          // 設定の変更の承認は受領証つき。画面は出したカードの受領証を添えて答える。合わなければ別の変更への答えなので受け取らない（取り違え・再送を防ぐ）
          if (w.payload.settingChange && w.payload.settingChange.receipt !== receipt) return reply(false, t('approval.receiptMismatch'), 'RECEIPT_MISMATCH');
          // 回答を伴うツール（質問カード）は、承認ではなく入力の差し替えとして返る。
          // ここでは解釈しない。エージェントが自分の形へ戻す（§2.2）。
          // 拒否の理由は画面の言語ではなく会話の言語でエージェントへ返すので、画面は文ではなく印（messageKey: 'userDenied'）で送る。
          // 文（message）で来たら従来どおりそのまま渡す
          // scope（once / session / always）は pleiad_computer の承認が使う。無ければ always の真偽から読む（今の画面との互換）
          const answeredScope = ['once', 'session', 'always'].includes(scope) ? scope : always ? 'always' : 'once';
          // 答えた人（第 2 段 A3）: メンバーの接続ならその uid、オーナーなら自分の uid（Plus でなければ残さない）。通知のあなた待ちの行に残す
          const answeredBy = isNonOwnerScope(browserScope) && typeof browserScope?.uid === 'string' && browserScope.uid ? browserScope.uid : hostOwnerUid();
          w.settle({
            ...(answeredBy ? { answeredBy } : {}),
            allow: !!allow,
            always: !!always || answeredScope === 'always',
            scope: answeredScope,
            message: message ?? null,
            ...(!allow && !message && messageKey === 'userDenied' ? { messageKey } : {}),
            answers: answers ?? null,
            annotations: annotations ?? null,
            ...(w.payload.editableField && typeof editedInput === 'string' && editedInput.length <= 1_000_000 ? { editedInput } : {}),
            response: response ?? null,
          });
          return reply(true, "ok");
        }

        // 開いている会話を登録し直す（読み直しは要らないとき。loadSession の watch と同じ）
        case "watchSession": {
          // slot: 'modal' は作業のダイアログで開いた子の会話の枠（main は外れない。閉じるときは sessionId を空にして外す）
          // slot: 'thread' はスレッドの画面が開いているスレッド（{ channelId, threadId }。空なら外す）。そのスレッドの bot の書きかけを足して送り、
          //   いま書いている途中の分は返事に載せる（枠を決めた同じ場所で写しを切るので、取りこぼしも重なりも無い）
          const { sessionId, slot, channelId, threadId, checkEmpty } = msg.args ?? {};
          if (slot === "thread") {
            if (!setWatchThread(ws, channelId, threadId)) return reply(true, "ok");
            for (const id of botHost?.threadSessions?.(channelId, threadId) ?? []) browserUnifyWs.snapshot(ws, id);
            return reply(true, { threadStream: threadStreamFor(channelId, threadId) });
          }
          setWatch(ws, slot, sessionId);
          if (!browserScope || browserRemote) browserUnifyWs.snapshot(ws, sessionId);
          if (checkEmpty === true && sessionId) {
            const meta = await store.get(sessionId);
            const empty = meta.unsent === true && !meta.outbox?.length && !sessionBusy(sessionId);
            return reply(true, empty && meta.draft ? { empty, draft: meta.draft } : { empty });
          }
          return reply(true, "ok");
        }

        // 各画面が「いま見ている会話」を知らせる（可視でその会話を開いているときだけ）。スマホへの通知を送らない・消すために使う。
        // 画面は変わるたびと 1 分ごとに送り直す（一定時間更新が無い印は捨てる）
        case 'presence': {
          const a = msg.args ?? {};
          const via = connectionDevices.get(ws);
          // shownAt: 画面がこの会話を読み込んで描き終えた履歴の時点（loadSession の返事の shownAt。サーバーの時計）。描けていない画面は付けない
          const shownAt = Number.isFinite(a.shownAt) && a.shownAt > 0 ? Math.min(a.shownAt, Date.now()) : null;
          notifyPresence.set(ws, { deviceId: via?.id ?? null, platform: via?.platform ?? null, visible: a.visible === true, sessionId: a.sessionId, slot: a.slot, shownAt });
          if (a.visible === true && typeof a.sessionId === 'string' && a.sessionId) {
            // スマホへの通知を送らない・消すのは、見ている報告だけで決める（今までどおり）
            pushNotifier.viewed(a.sessionId);
            // 通知の一覧の既読は、実際に表示した位置（shownAt）まで。読み込み中・読み込みに失敗した画面の報告では進めない
            if (shownAt != null && a.slot !== 'channel') {
              try { inbox.viewSession(a.sessionId, shownAt); } catch (e) { console.error('  通知の一覧: 既読にできなかった:', String(e?.message ?? e)); }
            }
            // デスクトップの主の枠で開いている会話を、その会話のワークスペースの「前の会話」として覚える（次に開いたときに戻す）。
            // ブラウザー版の窓・つないだ端末・子の窓・チャンネルの枠は覚えない（デスクトップの選びとは別の画面）
            if (!browserScope && !via && !a.slot) {
              const sessionId = a.sessionId;
              void conversationWorkspaceId(sessionId).then(workspaceId => lastConversations.set(workspaceId, sessionId))
                .catch(e => console.error('  前の会話を覚えられない:', String(e?.message ?? e)));
            }
          }
          return reply(true, 'ok');
        }

        // 履歴を読み直す。sessionId が無いときは空（新規セッション相当）。
        case "loadSession":
          return await loadSession(msg, reply, {
            ws, setWatch, browserScope, browserRemote, browserUnifyWs,
            runtime, liveReads, resolveBackendForSession, getBackend, store, isInternalSessionId,
            usageStore, pleiadAgentBackend, interruptedOf, history, sessionSearch, shellRuns,
            compactionScheduler, getStreamSequence: () => streamSequence,
          });

        // Allocate the host identity before the native engine has a first turn.
        case "newSession": {
          const { includeSession, requestId, workspaceId, ...request } = args ?? {};
          // ブラウザー版はその窓の所、workspaceId を渡した端末はその所に作る。渡さない接続（画面・中継越しの端末の今の版）は
          // 前と同じく関所の値（opts.workspaceId）か、無ければデスクトップで選んでいる所（個人にはしない）
          const claimed = local ? undefined : workspaceId;
          const target = browserScope || claimed !== undefined ? resolveStatusWorkspace({ scope: browserScope, claimed, local }) : null;
          if (target && !target.ok) return reply(false, target.code, target.code);
          if (requestId != null && (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{8,80}$/.test(requestId))) {
            return reply(false, t('queue.idConflict'));
          }
          return await viaOp('sessions.new', request, {
            withDeps: deps => target || requestId ? {
              ...deps, conversations: { ...deps.conversations,
                create: (input, opts) => createSession({ ...input, requestId }, target ? target.workspaceId : opts?.workspaceId, undefined, voiceScreen) },
            } : deps,
            shape: async result => {
              if (includeSession !== true) return result;
              const meta = await store.get(result.sessionId);
              const backend = getBackend(meta.backend);
              if (!backend) return result;
              const session = sessionView.get(result.sessionId) ?? withWorktree(sessionRow(backend, null, { ...meta, id: result.sessionId }));
              return { ...result, session };
            },
          });
        }

        // 既出の状態一覧。事前定義ではなく補完候補（設計メモ §6）。
        case "listStatuses":
          return await viaOp('statuses.list');

        case "modes":
          return await viaOp('agents.modes', args);
        case "efforts":
          return await viaOp('agents.efforts', args);
        case "models":
          return await viaOp('agents.models', args);
        // 作業ディレクトリを選ぶ簡易ブラウザー（ブラウザー版の入力欄）。フォルダーの名前だけを返す
        // files は true のときだけ（ほかの値はファイルを付けない。今までどおり）
        case "listDirs":
          return await viaOp('files.listDirs', { path: msg.args?.path, files: msg.args?.files === true });


        // 会話の Chrome の窓の映像を見る・操作する（core/browser-screencast.mjs）
        case 'browserScreencast': case 'browserScreencastStop': case 'browserScreencastAck': case 'browserScreencastInput': {
          if (!screencastClients.has(ws)) screencastClients.set(ws, { send: message => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); } });
          const answer = await screencastCommand({ command: msg.command, args: msg.args ?? {},
            chrome: chromeScreencastHub ? { hub: chromeScreencastHub, bridge: chromeScreencast } : null,
            client: screencastClients.get(ws) });
          // i18n-dynamic: server:remoteBrowser.
          return answer.ok ? reply(true, answer.result) : reply(false, t(`remoteBrowser.${answer.code}`), answer.code);
        }

        // ファイルの操作（web/file-actions.mjs）。範囲は /file-preview と同じで、実体を解決した後のパスで確かめる。
        // ホストで開く・検査済みのパスを画面へ返す操作は遠隔から断る。開けるのは HTML だけ
        case "hostCapabilities": {
          // hostName は添付の「ホストから <ホスト名>」の見出し（リモートの印の無いブラウザーで使う）
          // hostId はこのホストの実 ID（hello の hostId と同じ）
          // chromeWindow: 会話の Chrome の窓の映像を見られるか（リモートの端末も。見るだけ）
          // features.childHosts: この接続で会話ごとの「子にも許可」（sessions.childHosts / sessions.setChildHosts）を読み書きできるか
          const ownHostId = ownHostIdNow();
          const childHosts = (!browserScope || browserRemote)
            && Boolean(opsRegistry.get('sessions.childHosts')?.surfaces?.ui && opsRegistry.get('sessions.setChildHosts')?.surfaces?.ui);
          return reply(true, { osActions: local, hostName: remote.hostInfo()?.hostName ?? os.hostname(), ...(ownHostId ? { hostId: ownHostId } : {}), ...(isReviewMode() ? { reviewMode: true } : {}), chromeWindow: Boolean(chromeScreencast),
            ...(childHosts ? { features: { childHosts: true } } : {}),
            // エージェントのブラウザー（PC の Chrome）への接続の入口。ホストの PC の画面だけ。Electron の無いホストは false、OS の層が使えなければ 'unsupported'
            chromeBrowser: local && chromeConnection ? (chromeConnection.state().state === 'unsupported' ? 'unsupported' : 'available') : false,
            computerUse: computerUseCapability({ hasParentPort: Boolean(computerDriver), platform: computerDriver?.kind === 'fake' ? 'win32' : undefined, ready: computerDriver?.state() ?? null }),
            // ファイルのページと隔離の port（リスナーが立つ前は null）
            browserUnify: { pages: pagePorts?.pages ?? null, isolated: pagePorts?.isolated ?? null },
            // このホストの持ち物（チャンネル・bot・ToDo・記憶・brain）の関所がワークスペースで狭まっているか。無いホストは新しい画面で update-required に数える
            hostScoped: true });
        }
        // コンピューターの操作を止める（docs/specs/desktop.md）。ホストの OS を操作する命令ではなく、止める側なので、リモートの端末からも受ける（computer.stop）
        case "computerStop":
          return await viaOp('computer.stop');
        // エージェントのブラウザー（PC の Chrome）への接続。つなぐ・切る・前に出すはホストの PC の画面だけ（browser.chrome*。ops が断る）
        case 'chromeStatus': return await viaOp('browser.chromeStatus');
        case 'chromeConnect': return await viaOp('browser.chromeConnect');
        case 'chromeDisconnect': return await viaOp('browser.chromeDisconnect');
        case 'chromeRaiseDialog': return await viaOp('browser.chromeRaiseDialog');
        // 接続のカードの「許可」「オンにしてつなぐ」（人だけ。画面とリモートの端末から）
        case 'chromeConsent': return await viaOp('browser.chromeConsent');
        case 'chromeEnable': return await viaOp('browser.chromeEnable');
        // エージェントの Chrome の窓の引き継ぐ・戻す・止める（人だけ。画面とリモートの端末から。browser.chromeTakeOver・chromeResume・chromeStop）
        case 'chromeTakeOver': return await viaOp('browser.chromeTakeOver');
        case 'chromeResume': return await viaOp('browser.chromeResume');
        case 'chromeStop': return await viaOp('browser.chromeStop');
        case 'chromeCloseWindow': return await viaOp('browser.chromeCloseWindow');
        case 'chromePinWindow': return await viaOp('browser.chromePinWindow');
        // openDefault は許した拡張子のファイルを既定のアプリで。拡張子はリンクを解いた実体で見る
        case "resolvePath": case "revealPath": case "openPath": case "openDefault": {
          const hostAction = msg.command !== 'resolvePath';
          if (hostAction && !local) return reply(false, t('files.remoteOnly'));
          try {
            const sessions = await store.getAll();
            const roots = fileRoots(sessions);
            const args = msg.args ?? {};
            const resolved = await resolveSessionFile({ path: args.path, sessionId: args.sessionId, at: args.at, base: args.base }, sessions, roots);
            // lenient: 在り処だけを知りたい（可視化の元のパス。元のファイルは消えていることがある）。ファイルには触れない
            if (!hostAction && args.lenient === true) return reply(true, { path: resolved.path, cwd: resolved.cwd ?? null });
            const { file, stat } = await inspectFile(resolved.path, fileAccess);
            const directory = stat.isDirectory();
            // defaultAppAllowed: 「既定のアプリで開く」を出してよいか（検査した実体の名前で決める。core/os-open.mjs）
            if (!hostAction) return reply(true, { path: file, cwd: resolved.cwd ?? null, kind: directory ? 'directory' : 'file', defaultAppAllowed: !directory && defaultAppAllowed(file) });
            // フォルダーの「既定のブラウザーで開く」: フォルダーのページを、入場券を付けた URL で既定のブラウザーに開く（ページの port があるとき）
            if (msg.command === 'openPath' && directory && pagePorts?.pages) {
              const sessionId = typeof args.sessionId === 'string' && Object.hasOwn(sessions, args.sessionId) ? args.sessionId : null;
              if (!sessionId) return reply(false, t('files.htmlOnly'));
              if (!osActionAllowed()) return reply(false, t('files.tooMany'));
              const ticket = pageTickets.issue(`/_pleiad/s/${encodeURIComponent(sessionId)}/dir?${new URLSearchParams({ path: file })}`);
              if (process.env.PLEIAD_OS_OPEN !== 'dry') openUrlOnHost(`http://localhost:${pagePorts.pages}/_pleiad/enter?ticket=${ticket}`);
              return reply(true, { path: file, cwd: resolved.cwd ?? null });
            }
            if (msg.command === 'openPath' && (directory || !OPENABLE.test(file))) return reply(false, t('files.htmlOnly'));
            if (msg.command === 'openDefault' && (directory || !defaultAppAllowed(file))) return reply(false, t('files.typeNotAllowed'));
            if (!osActionAllowed()) return reply(false, t('files.tooMany'));
            await openOnHost({ openPath: 'open', openDefault: 'default' }[msg.command] ?? 'reveal', file, { directory });
            return reply(true, { path: file, cwd: resolved.cwd ?? null });
          } catch (error) {
            const failure = previewFailure(error);
            return reply(false, failure.code === 'read-failed' && error?.message ? error.message : failure.message);
          }
        }

        // 認証はエージェントごとに持ち方が違う。持たないものは supported:false を返す
        // （web はボタンごと隠す。「押せるのに何も起きない」を作らない）。
        case "authStatus":
          return await viaOp('agents.authStatus', args);
        case "codexCliStatus":
          return reply(true, await codexCliStatus());
        case "codexCliProbe":
          return reply(true, probeCodexExecutable(msg.args?.path ?? ''));
        case "codexCliSelect":
          return reply(true, await codexCliSelect(msg.args ?? {}));
        case "codexCliSwitchNow":
          return reply(true, await codexCliSwitchNow());

        case "authLogin": {
          const backend = await pickBackend(null, msg.args?.backend);
          if (!backend.auth?.login) return reply(true, { supported: false });
          // URL は auth イベントで出る。完了まで待つので応答は最後に返る
          let told = false;
          await backend.auth.login({
            emit: (ev) => { if (ev?.phase === 'error') told = true; emitGlobal({ ...ev, backend: backend.id, sessionId: null }); },
          }).catch((e) => {
            // 始めた窓は応答で知るが、ほかの窓（リモートの窓も）はイベントで待ちを畳み、時間切れ・失敗の一文を出す。
            // やめたものは失敗として出さない。エージェントが失敗を出さずに投げたもの（Codex・Claude）はここで出す
            if (e?.code === 'CANCELLED') emitGlobal({ type: 'auth', phase: 'cancelled', backend: backend.id, sessionId: null });
            else if (!told) emitGlobal({ type: 'auth', phase: 'error', code: e?.code, message: String(e?.message ?? e), backend: backend.id, sessionId: null });
            throw e;
          });
          quotaStore.invalidate();
          authExpired.delete(backend.id);
          return reply(true, { supported: true, ...noteAuth(backend.id, await backend.auth.status?.() ?? {}) });
        }

        // 待っているログイン（authLogin）をやめる（設定のカード・初回の案内・会話の失敗の行の［やめる］。リモートの窓からも）。authLogin は CANCELLED の失敗で返る
        case "authCancel": {
          const backend = await pickBackend(null, msg.args?.backend);
          if (!backend.auth?.cancel) return reply(true, { supported: false });
          return reply(true, { supported: true, ...(await backend.auth.cancel()) });
        }

        // Claude Agent SDK を npm から取る（設定の Claude の行の「取得」。案内に同意して押した）。人だけ（HUMAN_ONLY の accounts）。
        // 進み具合は claudeSdk イベントで出る。取り終わるか失敗するまで待ち、その時の状態を返す（失敗は状態の error に載る）
        case "claudeSdkInstall": {
          const backend = await pickBackend(null, 'claude');
          if (!backend.sdk) return reply(true, { supported: false });
          await backend.sdk.ensure({ consent: true }).catch(() => { /* 状態の error に載る */ });
          return reply(true, backend.sdk.status());
        }

        // ログインの折り返しをローカルに受けられないとき（1455 番が塞がっている等）、
        // 人間がブラウザから貼り戻したリダイレクト URL / code をエージェントへ渡す。
        // 待っているのは authLogin の側なので、ここは投げ込むだけで応答は即返る。
        case "authSubmit": {
          const backend = await pickBackend(null, msg.args?.backend);
          if (!backend.auth?.submitCode) return reply(true, { supported: false });
          await backend.auth.submitCode(msg.args?.input);
          return reply(true, { supported: true });
        }

        case "authLogout": {
          const backend = await pickBackend(null, msg.args?.backend);
          if (!backend.auth?.logout) return reply(true, { supported: false });
          await backend.auth.logout();
          quotaStore.invalidate();
          authExpired.delete(backend.id);
          return reply(true, { supported: true, ...noteAuth(backend.id, await backend.auth.status?.() ?? {}) });
        }

        case "running":
          return await viaOp('app.running', args);

        // 操作の一覧（core/ops/）の汎用の口。画面は新しい機能をここから呼ぶ（protocol.mjs を触らずに増やせる）
        // call: チャンネルの通話の合図（core/ops/call.mjs）。この接続に結び付くので、ここ（/ws の invoke）でだけ渡す
        case 'invoke': {
          const r = await opsRegistry.invoke({ by: 'human', via: 'ui', local }, msg.args?.op, msg.args?.args, { ...opsDeps(locale.lang, await uiOpsScope(msg.args?.op)), chromeNavigate: args => browserUnifyWs.navigate(args, { by:browserUnifyWs.clientId(ws), client:ws }),
            call: { v2: calls, actor: screenActor, connectionId: callConnId, hostInstance, turn: callTurn, records: callRecords } });
          // メンバーの画面が読めたチャンネルを覚える（people から外れたら、そのチャンネルの「消えた」だけを送るため）
          if (r.ok && isNonOwnerScope(browserScope)) memberChannelFeed.remember(ws, msg.args?.op, msg.args?.args, r.result);
          return r.ok ? reply(true, r.result) : reply(false, r.error, r.code, r.issues ? { issues: r.issues } : undefined);
        }

        // 次に新しく始めるときの既定
        case "onboardingStatus":
          return reply(true, {
            homeDir: os.homedir(),
            agents: listBackends().map(b => ({ id: b.id, label: b.label, description: b.description ?? "", ...installation(b.id) })),
            ...(await readOnboarding()),
            ...(BOOT_ENV.PLEIAD_KIND === 'cloud' && { skipOnboarding: true }),
          });
        case "onboardingSeen": {
          const saved = { ...(await readOnboarding()), seen: true };
          await fs.mkdir(store.dataDir, { recursive: true });
          await fs.writeFile(path.join(store.dataDir, "onboarding.json"), JSON.stringify(saved), { mode: 0o600 });
          return reply(true, saved);
        }
        case "completeSetup": {
          const backend = await pickBackend(null, msg.args?.backend);
          if (!installation(backend.id).installed) throw new Error(t('agents.installRequired'));
          // 「使える」の判定は画面と同じ 1 つの関数（web/agent-usable.mjs）。画面が選ばせた行はここでも通る（接続先だけで使えるもの・ログインの口を持たないもの）
          // 確かめたのに確かめられなかったもの（確認の失敗・時間切れ）は、画面と同じに「確かめられなかった」として通す（web/agent-usable.mjs の canPick）
          const probed = await opsAgents.authStatus(backend.id, true).then(r => r.status, e => ({ supported: false, error: String(e?.message ?? e) }));
          const status = probed.unconfirmed ? { ...probed, checkFailed: true } : probed;
          const confirmed = await compatEndpoints.list(backend.id).then(r => r.endpoints.some(e => e.verifiedAt), () => false);
          if (!canPick(agentLevel({ st: status, endpointConfirmed: confirmed, endpointsKnown: true, canEndpoint: endpointCapable(backend) }))) throw new Error(t('agents.checkLogin'));
          const { cwd } = await resolveCwd(null, msg.args?.cwd, backend);
          const saved = { seen: true, setupComplete: true, backend: backend.id, cwd: path.resolve(cwd) };
          await fs.mkdir(store.dataDir, { recursive: true });
          await fs.writeFile(path.join(store.dataDir, "onboarding.json"), JSON.stringify(saved), { mode: 0o600 });
          await savePref("backend", backend.id);
          return reply(true, saved);
        }
        case "prefs": {
          // 既定のエージェントが無くなっていたら（対応を終えた・無効にした）載せない。web は有効なものへ落とす
          const prefs = await store.getPrefs();
          if (prefs.backend && !getBackend(prefs.backend)) delete prefs.backend;
          prefs.autoCompaction = compactionSettings;
          return reply(true, prefs);
        }
        // 設定 › 自動圧縮。settings.set の compaction.auto と同じ定義を通る
        case 'setAutoCompaction':
          return await viaOp('settings.set', { key: 'compaction.auto', value: args?.settings }, { shape: (r) => r.value });

        /**
         * AI にタイトルを考えてもらう。
         * 会話の中身を見て決めるので、走っているターンとは別に小さく1本立てる。
         * 生成はエージェントの仕事、整形（前後の記号を落とす）はここ。
         */
        case "suggestTitle":
          return await viaOp('sessions.suggestTitle', args);

        /**
         * 人間が会話へファイルを渡す。present の逆方向（設計メモ §7）。
         * 中身は作業ディレクトリではなく uploads/ に置く。
         * 相手のリポジトリに勝手に物を増やさないため。
         */
        // 手元のフォルダーを送る（core/folder-uploads.mjs）。作業フォルダーにするのは画面（setTurnSettings の cwd / 未送信の会話の下書き）
        case "uploadCheck":
          return reply(true, await folderUploads.check(msg.args ?? {}));
        case "uploadStart":
          return reply(true, await folderUploads.start(msg.args ?? {}));
        case "uploadChunk":
          return reply(true, await folderUploads.chunk(msg.args ?? {}));
        case "uploadFinish":
          return reply(true, await folderUploads.finish(msg.args ?? {}));
        case "uploadCancel":
          return reply(true, await folderUploads.cancel(msg.args ?? {}));

        case "attachFile": {
          const { sessionId, name, mime, data } = msg.args ?? {};
          if (typeof data !== "string" || !data) return reply(false, t('attach.noContent'));
          // 中身を 1 通で受ける古い口。上限は 8MB のまま（大きなものは attachStart からの断片で送る）
          const buf = Buffer.from(data, "base64");
          if (buf.length > ATTACH_INLINE_MAX) {
            return reply(false, t('attach.tooLarge', { size: Math.round(buf.length / 1024 / 1024), limit: ATTACH_INLINE_MAX / 1024 / 1024 }));
          }
          const { dir, rel } = attachTarget(sessionId, name);
          await fs.mkdir(dir, { recursive: true });
          const file = path.join(dir, rel);
          await fs.writeFile(file, buf);

          // ここでは置くだけ。会話に載るのは送信のとき（runTurn の attachments）。
          // 送る前の添付は入力欄のものであって、会話の出来事ではない
          return reply(true, { path: file, bytes: buf.length, kind: IMAGE_MIME.test(String(mime ?? "")) ? "image" : "file" });
        }

        // 添付を断片で送る（1 件 100MB まで。手元のフォルダーを送る口と同じ仕組み・同じ 512 KiB の断片）。
        //   attachStart { sessionId, name, mime, size } -> { uploadId, path, received, chunkBytes }
        //   attachChunk { uploadId, offset, data } -> { received }（data が空なら今の位置を返すだけ。つなぎ直した後に使う）
        //   attachFinish { uploadId } -> { path, bytes, kind }   attachCancel { uploadId }
        // 置くだけで、会話に載るのは送信のとき（attachFile と同じ）
        case "attachStart": {
          const { sessionId, name, mime, size } = msg.args ?? {};
          if (!Number.isSafeInteger(size) || size < 0) return reply(false, t('attach.noContent'));
          if (size > ATTACH_MAX_BYTES) return reply(false, t('attach.tooLarge', { size: Math.round(size / 1e6), limit: ATTACH_MAX_BYTES / 1e6 }));
          const { bucket, dir, rel } = attachTarget(sessionId, name);
          const r = await attachUploads.start({ name: bucket, dest: dir, files: [{ path: rel, size, mtime: 0 }], overwrite: true });
          // 返すパスは置き場（UPLOAD_DIR）からたどった形にする。r.dest は realpath 済みで、データ置き場の途中にジャンクション・
          // 8.3 の短い名前（CI の Windows の TEMP など）があると UPLOAD_DIR と字面が違い、送信時の presentAttachments が置き場の外として落とすため
          const file = path.join(dir, rel);
          attachPending.set(r.uploadId, { file, mime: String(mime ?? ""), sessionId });
          return reply(true, { uploadId: r.uploadId, path: file, received: r.received[0], chunkBytes: r.chunkBytes });
        }
        case "attachChunk": {
          const args = msg.args ?? {};
          if (!attachPending.has(args.uploadId)) return reply(false, t('upload.unknownUpload'));
          return reply(true, await attachUploads.chunk({ uploadId: args.uploadId, file: 0, offset: args.offset, data: args.data }));
        }
        case "attachFinish": {
          const id = msg.args?.uploadId;
          const pending = attachPending.get(id);
          if (!pending) return reply(false, t('upload.unknownUpload'));
          const r = await attachUploads.finish({ uploadId: id });
          if (r.needsConfirm) return reply(false, t('upload.unknownUpload'));
          attachPending.delete(id);
          return reply(true, { path: pending.file, bytes: r.bytes, kind: IMAGE_MIME.test(pending.mime) ? "image" : "file" });
        }
        // 貼り付けた HTML の画像（https）をホストが取りに行く。取れなければ失敗（画面は理由を出さず、札を静かに外す）
        case "attachImport":
          return await viaOp('attachments.importImage');
        case "attachImportCancel":
          return await viaOp('attachments.cancelImport');
        case "attachCancel": {
          const id = msg.args?.uploadId;
          if (!attachPending.has(id)) return reply(true, { cancelled: false });
          attachPending.delete(id);
          return reply(true, await attachUploads.cancel({ uploadId: id }));
        }

        // セッションを選んでいなくても既定は変えられる。検査も保存も配信も設定の一覧（core/ops/settings.mjs）の定義を通る（AI の settings.set と同じ）
        case "setPref": {
          const { key, value, backend } = msg.args ?? {};
          const r = await opsRegistry.invoke({ by: 'human', via: 'ui', local }, 'settings.set', { key, value, ...(backend ? { backend } : {}) }, opsDeps(locale.lang));
          return r.ok ? reply(true, await store.getPrefs()) : reply(false, r.error, r.code, r.issues ? { issues: r.issues } : undefined);
        }

        // 状態の一括改名。to が空なら状態を外す（＝グループの削除）。
        // 状態は事前定義しないので「グループ」は実体を持たず、付いているセッションの集合でしかない。
        // だから改名も削除も、対象セッションの状態を書き換えるだけで足りる。
        case "renameStatus":
          return await viaOp('statuses.rename', (r, scope) => ({ ...r, workspaceId: scope.workspaceId }));

        // 詳細の読み出しは停止から独立した操作。
        case "loadBackground":
          return await viaOp('sessions.background');

        // ターンの中断（abort）とは別に、裏の作業を1本止める。
        case "stopBackground":
          return await viaOp('sessions.stopBackground');

        // サブエージェントの会話を読む。表示に要る最小形へ落とす。
        case "loadSubagent":
          return await viaOp('sessions.readSubagent');

        // 会話の中の委譲ツールのカードから、それが生んだサブエージェントを引く（終わってターンの一覧から外れた子を開くため）
        case "findSubagent":
          return await viaOp('sessions.subagents');

        // モデルの切り替え（sessions.setModel）。AI も同じ操作を呼ぶ。承認モードは人間だけ（下の setMode）
        case "setModel":
          return await viaOp('sessions.setModel', (r) => ({ live: r.live }));

        // 承認モードの切り替えは人間の操作からしか来ない。AI にツールは生やさない。
        case "setMode": {
          const { sessionId, mode } = msg.args;
          const backend = refuseRetired(await pickBackend(sessionId, msg.args?.backend));
          if (!backend.modes()[mode]) return reply(false, t('settings.unknownMode', { value: mode }));
          const meta = await store.get(sessionId);
          const from = (meta.nextSettings?.mode ?? meta.mode) ?? "default";
          const liveTurn = runtime.turns.get(sessionId);
          const live = false;
          // 作業中の変更は、その場で効くものも含めて予約（nextSettings）に入れる。入力欄の上の帯「以下の設定に変更予定」の
          // ［今すぐ変える］か、次の送信で適用する（applyReservedNow）。
          // 返答の間でも予約があれば予約を書き直す: 次のターンは予約を使うので（prepareTurn の reserved.mode）、
          // store.setMode だけでは選び直しが予約に負ける
          if (liveTurn || meta.nextSettings) {
            // 予約先のエージェント（切り替えの予約があればそちら）の既定にも覚える。bot の会話のモードは全体の既定にしない
            await reserveTurnSettings({ sessionId, mode, ...(!meta.bot ? { rememberMode: true } : {}) });
            await store.recordChange(sessionId, {
              by: "human", field: "mode", from, to: mode, ...clientReason(msg.args), backend,
            });
            emitGlobal({ type: "mode", sessionId, mode, by: "human", live: false });
            return reply(true, { live: false });
          }
          await store.setMode(sessionId, mode);
          // 人間が選んだものを、次に新しく始めるときの既定にする（bot の会話のモードは、その会話だけのもの。既定にしない）
          if (!meta.bot) await savePref("mode", mode, backend.id);
          await store.recordChange(sessionId, {
            by: "human", field: "mode", from, to: mode, ...clientReason(msg.args), backend,
          });
          emitGlobal({ type: "mode", sessionId, mode, by: "human", live });
          return reply(true, { live });
        }

        // 人間からの変更。AI 用ツールと同じ store・同じイベントを通る（設計メモ 2.2）
        case "setStatus": {
          const r = await opsRegistry.invoke({ by: 'human', via: 'ui', local }, 'sessions.setStatus', msg.args, opsDeps(locale.lang));
          return r.ok ? reply(true, { moved: r.result.moved }) : reply(false, r.error, r.code);
        }

        // 完了を確認した。ホストに 1 つで、別の窓・別の端末にも read で知らせる（store.markRead が巻き戻さない）。
        // 旧版がブラウザーに持っていた確認済みも、最初につないだときにここへまとめて届く（web/unread.mjs）
        // 1 件（{ sessionId, at }）は sessions.markRead。画面がまとめて送る形（{ reads: [[sessionId, at], …] }）は同じ markReads を直に通す
        case "markRead": {
          const a = msg.args ?? {};
          if (!Array.isArray(a.reads)) return await viaOp('sessions.markRead', { sessionId: a.sessionId, at: a.at });
          return reply(true, { reads: await markReads(a.reads.slice(0, 5000)) });
        }

        // グループから外す / 戻す。まとまりは親子と状態から決まるので、覚えるのは「外した」ことだけ
        case "setGrouped":
          return await viaOp('sessions.setGrouped');

        // 状態グループのアイコン。人間の操作。AI が set_status で渡す経路も同じ store に入る（設計メモ 2.2）
        case "setStatusIcon":
          return await viaOp('statuses.setIcon', (r, scope) => ({ ...r, workspaceId: scope.workspaceId }));

        // 空のグループを作る。状態は使われた時点で存在する（設計メモ §6）が、
        // 人が先に作った器は statuses.json にある限り存在する（セッション 0 件でも一覧に出る）
        case "createStatus":
          return await viaOp('statuses.create', (r, scope) => ({ ...r, workspaceId: scope.workspaceId }));

        /**
         * 同じ根を持つセッション群。分岐の筋を描く材料。
         * 一覧と同じ行（sessionRow の合成。parent は sidecar とネイティブの両方）から
         * 根へ遡り、子孫を集める（core/lineage.mjs）。行はここに揃っているので、
         * 家族の分だけエージェントへ聞き直すことはしない。
         */
        case "lineage":
          return await viaOp('sessions.lineage', args);

        // 会話の変更の記録（時刻・誰が・前 → 後・理由）。脇の会話の行の「変更の記録」が読む
        case "sessionChanges":
          return await viaOp('sessions.changes', args);

        case "setTitle": {
          const r = await opsRegistry.invoke({ by: 'human', via: 'ui', local }, 'sessions.setTitle', msg.args, opsDeps(locale.lang));
          return r.ok ? reply(true, "ok") : reply(false, r.error, r.code);
        }

        // send: { messageId, prompt, attachments? }（［分岐して送る］）。分岐を作るのと同じ操作で、分岐先の送信待ちに受け付ける。
        // 中身は分岐を作る前に確かめる。分岐はできて受け付けだけが失敗したら、分岐の id と sendError を返す（画面は中身を分岐先の下書きに残す）
        case "fork": {
          const { send, ...forkArgs } = msg.args ?? {};
          if (send !== undefined) {
            if (!send || typeof send.messageId !== 'string' || !/^[a-zA-Z0-9-]{8,80}$/.test(send.messageId)) throw new Error(t('send.messageIdRequired'));
            if (typeof send.prompt !== 'string' || !send.prompt.trim()) throw new Error(t('send.messageRequired'));
            if (send.attachments !== undefined && !Array.isArray(send.attachments)) throw new Error(t('send.invalidAttachments'));
          }
          const r = await opsRegistry.invoke({ by: 'human', via: 'ui', local }, 'sessions.fork', forkArgs, opsDeps(locale.lang));
          if (!r.ok) return reply(false, r.error, r.code);
          const child = r.result.sessionId;
          if (send === undefined) return reply(true, { sessionId: child });
          try {
            const args = { prompt: send.prompt, ...(send.attachments ? { attachments: send.attachments } : {}), ...(agentTasks.isChild(child) ? { byHuman: true } : {}) };
            const accepted = await acceptMessage(child, send.messageId, args);
            return reply(true, { sessionId: child, accepted });
          } catch (e) {
            return reply(true, { sessionId: child, sendError: String(e?.message ?? e) });
          }
        }
      }
    } catch (err) {
      reply(false, String(err?.message ?? err), typeof err?.code === 'string' ? err.code : undefined);
    } finally {
      if (!replied) {
        replied = true;
        slowLog.recordServerCommand({
          command: cmdLabel,
          ms: performance.now() - cmdStart,
          sessionId: cmdSessionId,
          outcome: ws.readyState === ws.OPEN ? 'ok' : 'closed',
          inFlight: wsInFlight,
        });
      }
      finishCmd();
      releaseUpdateGate?.();
    }
  });
});

async function readOnboarding() {
  try { return JSON.parse(await fs.readFile(path.join(store.dataDir, "onboarding.json"), "utf8")); }
  catch { return { setupComplete: false }; }
}

mainPort.on("message", async ({ data }) => {
  if (data?.type === 'chrome-pill-snapshot') {
    for (const state of chromeControl?.snapshot() ?? []) void sendChromePillState(state);
  }
  if (data?.type === 'chrome-pill-resume' && typeof data.sessionId === 'string') {
    // 戻せなかったときは必ず返す（黙って捨てるとピルが押せないままになる）
    void resumeFromPill({ control: chromeControl, reply: message => mainPort.postMessage(message), log: line => console.warn(line) }, data);
  }
  if (data?.type === 'plus-token') {
    try {
      const snap = plusSession.snapshot();
      if (!snap.signedIn) {
        mainPort.postMessage({ type: 'plus-token', id: data.id, ok: false, error: 'not_signed_in' });
      } else {
        const idToken = await plusSession.getIdToken({ force: data.force === true });
        mainPort.postMessage({ type: 'plus-token', id: data.id, ok: true, idToken, uid: snap.uid });
      }
    } catch (e) {
      mainPort.postMessage({ type: 'plus-token', id: data.id, ok: false, error: String(e?.message ?? e) });
    }
  }
  // 端末の券を取る api の呼び出し（desktop/remote-windows.cjs。証明は端末の鍵を持つ main が作る）。通すのは券の 2 つの口だけ
  if (data?.type === 'plus-ticket') {
    const admission = await plusAdmission();
    const p = data.path === '/v1/tickets/challenge' || data.path === '/v1/tickets' ? data.path : null;
    try {
      if (!p) throw Object.assign(new Error('bad path'), { status: 400, code: 'bad_request' });
      if (!plusSession.snapshot().signedIn) throw Object.assign(new Error('not signed in'), { code: 'not_signed_in' });
      let body;
      if (data.tenantId) {
        const { tenantId, hostId } = data;
        await checkDesktopWorkspace(data);
        const row = (await desktopCatalog(tenantId)).find(h => h.id === hostId);
        if (!row) throw new Error('host outside workspace');
        const origin = BOOT_ENV.PLEIAD_REMOTE_BROWSER_ORIGIN || 'https://app.pleiad.dev';
        const path = '/v1/tenants/' + tenantId + '/hosts/' + encodeURIComponent(hostId) + '/ticket';
        body = await plusSession.client.request('POST', path + (p.endsWith('/challenge') ? '/challenge' : ''), {
          headers: { origin }, body: data.body,
        });
        body.origin = origin;
      } else body = await plusTicketRequest('POST', p, data.body && typeof data.body === 'object' ? data.body : {});
      mainPort.postMessage({ type: 'plus-ticket', id: data.id, ok: true, body, admission });
    } catch (e) {
      mainPort.postMessage({ type: 'plus-ticket', id: data.id, ok: false, status: typeof e?.status === 'number' ? e.status : null,
        code: typeof e?.code === 'string' ? e.code : null, error: String(e?.message ?? e), admission });
    }
  }
  // デスクトップの main が拾った pleiad://plus/enable|disable（desktop/plus-link.cjs。ほかの pleiad://… は来ない）
  if (data?.type === 'plus-entrance' && (data.action === 'enable' || data.action === 'disable')) {
    void setPlusEntrance(data.action === 'enable');
  }
  if (data?.type === 'plus-hosts') {
    try {
      const { uid, signedIn } = plusSession.snapshot();
      if (data.catalog && uid && signedIn) {
        const relayUrl = (await plusConfig.get().catch(() => null))?.urls?.relay;
        const tenantId = (await desktopWorkspaceId({ wait: true })) ?? await cloudPersonalTenant();
        const hosts = tenantId ? await desktopCatalog(tenantId, data.fresh === true) : [];
        mainPort.postMessage({ type: 'plus-hosts', id: data.id, ok: true, tenantId, relayUrl,
          hosts: hosts.map(h => ({ ...h, hostId: h.id, tenantId, uid })) });
        return;
      }
      const res = await getPlusHosts({ fresh: data.fresh === true });
      mainPort.postMessage({ type: 'plus-hosts', id: data.id, ok: !res.error, ...res });
    } catch (e) {
      mainPort.postMessage({ type: 'plus-hosts', id: data.id, ok: false, error: String(e?.message ?? e), hosts: [] });
    }
  }
  // デスクトップのクラウドのホスト。切り替え前に始まった起動や状態確認は続けない。
  if (data?.type === 'plus-cloud') {
    try {
      if (data.tenantId) await checkDesktopWorkspace(data);
      const cloud = await getCloudDesktop({ tenant: data.tenantId, sharedHost: data.sharedHost, fresh: data.fresh === true, wake: data.op === 'wake' });
      mainPort.postMessage({ type: 'plus-cloud', id: data.id, ok: true, cloud });
    } catch (e) {
      const cloud = cloudFromApi({ signedIn: true, accountStatus: 'plus', status: e?.status ?? null, code: e?.code ?? 'unavailable', body: e?.body ?? null });
      mainPort.postMessage({ type: 'plus-cloud', id: data.id, ok: false, cloud });
    }
  }
  if (data?.type === 'wake') await schedule.check();
  if (data?.type === 'update-lock') {
    const UPDATE_LOCK_TITLE_MS = 1500;
    // 一瞬の書き込み・切り替え・通知配送は、新規着手を止めてから終わるのを待つ。時間切れのときだけ理由にする
    const UPDATE_LOCK_DRAIN_MS = 4000;
    const UPDATE_LOCK_DRAIN_POLL_MS = 50;
    const uniq = list => [...new Set(list.filter(id => typeof id === 'string' && id))];
    const drainSleep = () => new Promise(resolve => setTimeout(resolve, UPDATE_LOCK_DRAIN_POLL_MS));   // wait: ドレイン中の状態変化を見る間隔
    const blockerDef = id => {
      const def = UPDATE_BLOCKER_REASONS[id];
      if (!def) throw new Error(`undeclared update blocker reason: ${String(id)}`);
      return def;
    };
    const reasonText = (id, params = {}) => {
      const key = blockerDef(id).i18nKey;
      // i18n-dynamic: updateLock.
      return t(key.replace(/^server:/, ''), params);
    };
    const reasonEntry = (id, sessionIds = [], params = {}, extra = {}) => {
      const def = blockerDef(id);
      return { id, reason: reasonText(id, params), sessionIds: uniq(sessionIds), preNotice: def.preNotice, handover: def.handover, retryable: def.retryable, ...extra };
    };
    const collect = async ({ probe = true } = {}) => {
      const truncated = new Set();
      const turns = [...runtime.turns.values()];
      if (data.preserveTurns) {
        // probe は保持役へ読み直すが、欠けの判定は確定済みの recordProbe.lost だけを見る。
        // ドレイン中の再収集で truncated を空に作り直し、確定済みの欠けを ok にすり替えない。
        if (probe) await Promise.all(turns.map(turn => probeRecord(turn, { fresh: true })));
        for (const turn of turns) if (turn.recordProbe?.lost === true) truncated.add(turn);
      }
      const nonResumable = turns.filter(turn => !data.preserveTurns || truncated.has(turn) || !heldTurn(turn) ||
        !turn.backend?.adoptTurn || !writeTurnCard(turn, undefined, { requireRestorable: true }));
      const preserved = new Set(data.preserveTurns ? turns.filter(turn => !nonResumable.includes(turn)).map(turn => turn.info.sessionId) : []);
      const preservedTasks = new Set(turns.filter(turn => preserved.has(turn.info.sessionId)).map(turn => {
        const ctx = turnContexts.get(turn);
        return ctx?.taskId ?? ctx?.hooks?.taskId;
      }).filter(Boolean));
      // Native approvals are replayed from the holder. A server-side tool callback is not.
      // 写し・複製は WAITING_CARD_POLICY が除く。元のカードだけを数える
      const stopping = wait => !wait.replayable || !preserved.has(wait.origin);
      const withdrawing = wait => data.preserveTurns && wait.withdrawable === true;
      const waits = blockingWaits().filter(wait => waitBlocksUpdate(wait) && stopping(wait) && !withdrawing(wait));
      // 委譲の子。返答を終えて保持役のジョブ・引き継げる孫だけを待っている子は、新しいサーバーが引き継ぐので止めない（childWaitsOnHandover）
      const blockers = agentTasks.restartBlockers({ preservedTasks, handover: childWaitsOnHandover, preserve: Boolean(data.preserveTurns), resumeQueued: Boolean(data.preserveTurns && data.resumeQueued) });
      const transientDelegation = blockers.filter(b => b.settling || b.status === 'cancelling' || b.preparing);
      const hardDelegation = blockers.filter(b => !transientDelegation.includes(b));
      const onBackground = hardDelegation.length > 0 && hardDelegation.every(b => !b.settling && b.sessionId && !sessionBusy(b.sessionId) && unheldBackground(b.sessionId));
      const steering = outbox.busySessions().filter(id => !preserved.has(id));
      const switchingAll = [...switching].filter(id => !runtime.turns.has(id));
      const turnPreparingIds = switchingAll.filter(id => switchingReasons.get(id) === 'turnPreparing');
      const switchingIds = switchingAll.filter(id => switchingReasons.get(id) !== 'turnPreparing');
      const backgroundIds = data.preserveTurns ? [...new Set([...runtime.background.keys(), ...shellBridge.sessionsWithJobs()])].filter(unheldBackground) : [];
      const gate = updateGate.state();
      const operations = gate.entries.filter(entry => !entry.turn);
      const closingTurns = gate.entries.filter(entry => entry.turn && entry.sessionId && !runtime.turns.has(entry.sessionId));
      return { turns, truncated, nonResumable, preserved, waits, blockers, hardDelegation, transientDelegation, onBackground,
        steering, switchingIds, turnPreparingIds, forkingIds: [...forking], backgroundIds, gate, operations, closingTurns };
    };
    const reasonsFrom = (state, { includeTransient = false } = {}) => {
      const reasons = [];
      if (!data.preserveTurns && state.nonResumable.length) {
        reasons.push(reasonEntry('turns', state.nonResumable.map(turn => turn.info.sessionId), { count: state.nonResumable.length }));
      } else if (state.nonResumable.length) {
        const lost = state.nonResumable.filter(turn => state.truncated.has(turn));
        const other = state.nonResumable.filter(turn => !state.truncated.has(turn));
        if (lost.length) reasons.push(reasonEntry('truncated', lost.map(turn => turn.info.sessionId), { count: lost.length }));
        if (other.length) reasons.push(reasonEntry('nonResumable', other.map(turn => turn.info.sessionId), { count: other.length }));
      }
      if (state.waits.length) reasons.push(reasonEntry('approvals', state.waits.map(wait => wait.payload?.sessionId ?? wait.origin), { count: state.waits.length }));
      if (state.hardDelegation.length) {
        reasons.push(reasonEntry(state.onBackground ? 'background' : 'delegation',
          state.hardDelegation.map(b => (b.settling ? b.parentSessionId : b.sessionId) ?? b.parentSessionId)));
      }
      if (includeTransient && state.transientDelegation.length) {
        reasons.push(reasonEntry('delegation', state.transientDelegation.map(b => (b.settling ? b.parentSessionId : b.sessionId) ?? b.parentSessionId)));
      }
      if (includeTransient && state.steering.length) reasons.push(reasonEntry('steer', state.steering));
      if (includeTransient && state.turnPreparingIds.length) reasons.push(reasonEntry('turnPreparing', state.turnPreparingIds));
      if (includeTransient && (state.switchingIds.length || state.forkingIds.length)) reasons.push(reasonEntry('switching', [...state.switchingIds, ...state.forkingIds]));
      if (state.backgroundIds.length) reasons.push(reasonEntry('background', state.backgroundIds));
      const operations = [...state.operations, ...state.closingTurns];
      if (includeTransient && operations.length) {
        const labels = [...new Set(operations.map(entry => entry.label).filter(Boolean))].slice(0, 3);
        reasons.push(reasonEntry('operation', operations.map(entry => entry.sessionId), { count: operations.length, operation: labels.join(', ') },
          { operations: operations.slice(0, 10).map(entry => ({ label: entry.label, sessionId: entry.sessionId ?? null, turn: entry.turn === true, startedAt: entry.startedAt })) }));
      }
      return reasons;
    };
    const hasDrainWork = state => Boolean(state.transientDelegation.length || state.steering.length || state.turnPreparingIds.length ||
      state.switchingIds.length || state.forkingIds.length || state.operations.length || state.closingTurns.length);
    const titleOf = sessionId => new Promise(resolve => {
      const timer = setTimeout(resolve, UPDATE_LOCK_TITLE_MS, '');
      void conversationTitleOf(sessionId).catch(() => '').then(title => { clearTimeout(timer); resolve(title); });
    });
    const attachTitles = async (reasons, blockers) => {
      const taskTitles = new Map(blockers.filter(b => !b.settling && b.sessionId && b.title).map(b => [b.sessionId, b.title]));
      const ids = uniq(reasons.flatMap(entry => entry.sessionIds)).slice(0, 20);
      const titled = new Map(await Promise.all(ids.map(async sessionId => [sessionId, (await titleOf(sessionId)) || taskTitles.get(sessionId) || ''])));
      return reasons.map(entry => ({ ...entry, sessions: entry.sessionIds.slice(0, 20).map(sessionId => ({ sessionId, title: titled.get(sessionId) || taskTitles.get(sessionId) || '' })) }));
    };

    let state = await collect();
    let reasons = reasonsFrom(state);
    // 長期の理由があるときはドレインを始めず、同時に当たっている過渡期の理由も全部返す（1 種類だけに隠さない）
    if (reasons.length) reasons = reasonsFrom(state, { includeTransient: true });
    let acquired = false;
    if (!reasons.length) {
      acquired = updateGate.forceAcquire(data.leaseId);
      if (!acquired) {
        const lease = updateGate.state().lease;
        reasons = [reasonEntry('other', [], {}, { operations: lease ? [{ label: 'updateLockLease', sessionId: null, turn: false, startedAt: lease.since }] : [] })];
      } else {
        // forceAcquire より前の collect と lease の間に始まった操作を取りこぼさないよう、新規着手を止めてから必ず読み直す
        state = await collect({ probe: false });
        const deadline = Date.now() + UPDATE_LOCK_DRAIN_MS;
        let drained = false;
        while (hasDrainWork(state) && Date.now() < deadline) {
          drained = true;
          await drainSleep();
          state = await collect({ probe: false });
        }
        // ドレイン中に記録が欠けたときも取りこぼさない。最後に 1 回だけ保持役へ読み直す
        if (drained) state = await collect();
        reasons = reasonsFrom(state, { includeTransient: true });
      }
    }
    const ok = acquired && reasons.length === 0;
    if (!ok && acquired) updateGate.release(data.leaseId);
    if (ok) lifecycleLeaseId = data.leaseId ?? null;
    // lock が取れた（ほかの理由が無く、答えを送っている最中の承認も無い）ので、残る承認を取り下げる。lock 中の出し直しは askPermission が取り下げのまま返す。
    // 後で更新が別の理由で失敗しても元に戻さない（AI は同じ操作をもう一度求める）
    const stoppingForWithdraw = wait => !wait.replayable || !state.preserved.has(wait.origin);
    const withdrawingForUpdate = wait => data.preserveTurns && wait.withdrawable === true;
    const withdrawn = ok ? await withdrawApprovals(() => blockingWaits().filter(wait => waitBlocksUpdate(wait) && stoppingForWithdraw(wait) && withdrawingForUpdate(wait))) : null;
    const detailed = ok ? [] : await attachTitles(reasons, state.blockers);
    const sessions = uniq(detailed.flatMap(entry => entry.sessionIds)).slice(0, 20)
      .map(sessionId => detailed.flatMap(entry => entry.sessions).find(row => row.sessionId === sessionId) ?? { sessionId, title: '' });
    const operations = detailed.flatMap(entry => entry.operations ?? []).slice(0, 20);
    if (!ok) {
      console.log(`  update-lock: refused (${detailed.map(entry => entry.id).join(', ') || 'unknown'})`,
        detailed.map(entry => ({ id: entry.id, sessions: entry.sessionIds, operations: entry.operations ?? [] })));
    }
    mainPort.postMessage({ type: 'update-lock', id: data.id, ok,
      reason: ok ? null : detailed.map(entry => entry.reason).join(' / ') || t('updateLock.other'),
      reasons: detailed, sessions, operations, ...(withdrawn?.count ? { withdrawn } : {}) });
  }
  if (data?.type === 'update-unlock') {
    updateGate.release(data.leaseId);
    if (data.leaseId === lifecycleLeaseId) lifecycleLeaseId = null;
    botHost?.onFree();
  }
  // main がこれから離れる（更新のためなど）。切れた後に作業が無いまま居続ける上限が決まる（core/orphan-guard.mjs）
  // 更新を取りやめた（インストーラーが起きなかった・失敗した）。main は居続けるので、猶予を数える状態と切断の上限を元に戻す
  if (data?.type === "running") mainPort.postMessage({ type: "running", work: await runningWork() });
  // デスクトップの「中断して終了」（desktop/main.cjs の closeSafely）。全部を reason 付きで止める。
  // main は running の count が 0 になるのを待ってから終了する
  if (data?.type === 'abort') {
    const result = await abortSessions({ reason: data.reason }).catch(err => ({ error: String(err?.message ?? err) }));
    mainPort.postMessage({ type: 'abort', id: data.id, ...result });
  }
  // 終わり（アプリの終了・更新・OS の終了）。止めるのはアプリの終了だけ（stopHeld: true）。更新では保持役の子を止めずに手を離す
  if (data?.type === "shutdown") void shutdownServer({ stopHeld: data.stopHeld === true });
});

/**
 * 接続の子のために起こした保持役を終わらせる。保持役の shutdown は、中の子を全部止めて終わる。ほかの子（app-server・シェル）がまだ居るなら終わらせない。
 * 書き込みが済むのを待ってから戻る（exit のハンドラの中では、送る前にプロセスが終わる）。待つのは 1 秒まで
 */
async function shutdownChromeHolder() {
  if (!chromeHolder) return;
  // 子の一覧は、つなぎ直した welcome の写しを見る（つなぎ直すと古い親は外れる。終わるところなので構わない）
  const client = await holderLink({ dataDir: store.dataDir, root: holderRootFor({ dataDir: store.dataDir }), launch: false }).catch(() => null) ?? chromeHolder;
  await shutdownHolderIfIdle(client);
}

/**
 * アプリの終了: 保持役の子（app-server・OpenCode・`!` の行・pleiad_shell のジョブ・`!` の出力）を止めてから終わる。
 * 利用者が終了を選んだ・アンインストールのときだけ通る
 */
const quitAppServers = new Map();

async function deferQuitAppServers(turns) {
  const tasks = new Map(agentTasks.list().map(task => [task.sessionId, task.taskId]));
  for (const turn of turns) {
    const held = turn.control.holder?.codexAppServer ?? adopting.find(item => item.ctx.turn === turn)?.source.held;
    const taskId = tasks.get(turn.info.sessionId);
    if (held && taskId && !quitAppServers.has(taskId) && await agentTasks.deferHeldStop(taskId, held.id)) quitAppServers.set(taskId, held);
  }
}

async function stopHeldChildren() {
  await deferQuitAppServers(runtime.turns.values());
  shellRuns.stopAll();
  const orphaned = [...startupHeldChildren.values()].filter(child => child.label?.k === CODEX_LABEL_KIND)
    .map(child => ({ client: startupHolder, child }));
  const receipts = new Map();
  const codex = stopHeldAppServer({ extra: quitAppServers.values(), orphaned, onStopped: (id, exited) => receipts.set(id, exited) });
  const stopped = await Promise.race([
    Promise.allSettled([codex, stopHeldOpencode(), stopHeldAgy(), contextBridge.dispose(), shellBridge.closeAll()]),
    new Promise(resolve => setTimeout(resolve, 2500)),
  ]);
  const tasks = [];
  for (const [taskId, held] of quitAppServers) tasks.push(await agentTasks.settleHeldStop(taskId, receipts.get(held.id) === true));
  const unconfirmed = !stopped || stopped.some(result => result.status === 'rejected') || [...receipts.values()].includes(false);
  if (unconfirmed) console.warn('  アプリの終了時に、保持役の子の停止を確認できませんでした');
  await recordTaskStops(tasks, 'quit');
  await shutdownChromeHolder().catch(() => {});
}

/**
 * サーバーの終わり方（1 つ）。SIGTERM・SIGINT・更新・孤児の見張りのどれでも、保持役の子を止めずに手を離し、
 * DB を書き切ってデータ置き場のロックを放して終わる。止めるのはアプリの終了（stopHeld: true）と、会話の後片付けだけ。
 * 何度呼んでも 1 回（途中で SIGTERM が重なっても、後片付けを二重に走らせない）
 */
/** 終了のとき、Chrome の専用窓を閉じ終えるのを待つ締め切り（ms）。守るもの: 返事をしない Chrome の前で、アプリの終了が止まらないこと。窓は同時に閉じるので、通常はこれより前に終わる */
const CHROME_SHUTDOWN_CLOSE_WAIT_MS = 1500;
let shuttingDown = null;
function shutdownServer({ stopHeld = false } = {}) {
  shuttingDown ??= (async () => {
    if (!stopHeld) {
      // 通常の停止では、保持役の Claude CLI を Claude SDK の終了時の後片付け（killAll）から外し、次のサーバーが付け直せるようにする
      preserveClaudeProcessesForRestart();
    }
    // 通話の使用量の台帳を書き切る（止めるのはアプリの終了だけ）
    await voiceHost.close().catch(error => console.error('voice host shutdown failed:', error?.code ?? error?.message ?? error));
    clearInterval(chromeIdleTimer);
    chromeWindowCloser?.stop();
    chromeScreencast?.close();
    chromeHandoffs?.close();
    if (stopHeld) {
      // Chrome に許可の確認や引き継ぎ外の専用窓を残して終わらない。接続の子も終える
      if (chromeRelay) {
        await Promise.race([
          chromeRelay.closeAllWindows({ skipSession: id => chromeControl?.state(id)?.state === 'paused' || Boolean(chromeHandoffs?.current?.(id)) }),
          new Promise(resolve => setTimeout(resolve, CHROME_SHUTDOWN_CLOSE_WAIT_MS)),
        ]).catch(() => {});
      }
      chromeRelay?.close();
      if (chromeConnection) await Promise.race([chromeConnection.close(), new Promise(resolve => setTimeout(resolve, 2000))]).catch(() => {});
      if (chromeLink) await Promise.race([chromeLink.quit(), new Promise(resolve => setTimeout(resolve, 2000))]).catch(() => {});
      await stopHeldChildren();
    } else if (chromeLink?.alive) {
      chromeRelay?.releaseForRestart();
      // relay の状態変化で既に予約された carry だけを書き切る。終わり専用の状態コピーは持たない。
      try { await chromeLink.flush(); } catch (error) { console.error('  chrome-link: could not flush its pending state:', String(error?.message ?? error)); }
    }
    try { store.flushNow(); } catch (e) { console.error('session store shutdown save failed:', e?.code ?? e?.message ?? e); }
    // 待ち受けと main との口を先に閉じる（Windows の名前付きパイプは持ち主が消えるまで同じ名前で立てられない）。新しいサーバーは同じポート・同じパイプで立つ
    server.close();
    await sessionSearch.stop().catch(() => {});
    server.closeAllConnections?.();
    // 履歴を読むためだけに起こした Devin/Grok の CLI は、返事を待たずに裏で終わらせている。ここで終了を待って残さない
    await Promise.all(listBackends().map(async backend => {
      await backend.shutdown?.().catch(error => console.error(`  ${backend?.id ?? 'backend'}: shutdown failed:`, error?.message ?? error));
    }));
    // ファイルのページと隔離のリスナーも放す（新しいサーバーが同じ port を取る）
    if (pageListeners) await Promise.race([pageListeners.close(), new Promise(resolve => setTimeout(resolve, 1000))]).catch(() => {});
    htmlKeys.close();
    pageWatch.close();
    await mainLink?.close?.().catch(error => console.error('main link shutdown failed:', error?.code ?? error?.message ?? error));
    // bot の DB（別のファイル）とデータ置き場の DB の接続を閉じてから、ロックを放す（次のサーバーが取ってすぐ開く）
    await botHost?.close?.();
    // 内部呼出しの journal（memory_state）の書き込みを待って離す。既存の hooks.internal の注入ターンとは別の経路
    await internalCalls.close().catch(error => console.error('internal call journal shutdown failed:', error?.code ?? error?.message ?? error));
    await slowLog.close().catch(error => console.error('slow log shutdown failed:', error?.code ?? error?.message ?? error));
    await routingHistory.flush();
    store.closeStore();
    closeDataDb(store.dataDir);
    releaseDataLock();
    console.log(`  [exit] released the data lock at=${Date.now()}${stopHeld ? ' (requested held child shutdown)' : ''}`);
    process.exit(0);
  })().catch(error => {
    console.error('  終わりの後片付けに失敗:', String(error?.message ?? error));
    process.exit(1);
  });
  return shuttingDown;
}

// 名前付きパイプの main が居ないまま長く居続けない（utilityProcess は main と一緒に終わるので要らない）。作業が 0 件のまま上限を過ぎたら、shutdown と同じに終わる
const orphanGuard = mainLink ? createOrphanGuard({
  isBusy: async () => (await runningWork()).count > 0,
  onExpire: () => {
    // main が戻らないまま作業が無くなった（Pleiad は終わっている）。保持役の子も止めて終わる
    void shutdownServer({ stopHeld: true });
  },
  log: line => console.log(`  [main-link] ${line}`),
}) : null;
mainPort.on('disconnect', () => {
  if (lifecycleLeaseId && !shuttingDown) { updateGate.release(lifecycleLeaseId); botHost?.onFree(); }
  lifecycleLeaseId = null;
  orphanGuard?.disconnected();
});
orphanGuard?.disconnected();   // 起こした main が最初につながる前に落ちても、居続けない（最初のつながりで connected になる）
let readyMessage = null;
mainAway.onBack(({ first }) => {
  // 付け直した main へ、言語を送り直す。居ない間に過ぎた予定（送信予定）は、wake と同じに確かめる（powerMonitor の resume は届かなかった）
  mainPort.postMessage({ type: 'locale', locale: locale.lang });
  if (!first) void Promise.resolve(schedule.check()).catch(() => {});
  restartGrace();
});
mainPort.on('connect', () => {
  orphanGuard?.connected();
  if (readyMessage) mainPort.postMessage(readyMessage);
  // 付いた main は常駐の状態を持っていない。同じ内容でも送り直す
  residentPublisher.reset();
  void postResident();
});

async function announce() {
  const { port } = server.address();
  // OpenCode の中継の口の宛先（OpenCode の共有のサーバーは、これが決まってから起こす。core/backends/opencode.mjs）
  opencodeRelay.setOrigin(localOrigin());
  // CLI がつなぎ先を見つける control.json。権限 0600。終了時に pid が自分のときだけ消す。
  // 起動の案内（下の URL の行）を見て CLI や検査が動き出すので、その前に書き終える
  // main とのパイプは、control.json に名前を書く前に立てる（main-link.json の秘密も一緒に書く）
  const link = await mainLink?.listen().catch(err => { console.error('  main とのパイプを立てられませんでした:', String(err?.message ?? err)); return null; });
  await writeControlFile({ dataDir: store.dataDir, origin: localOrigin(), cliToken: CLI_TOKEN, startedAt: SERVER_STARTED_AT, appVersion: APP_VERSION, kind: mainPort.hosted ? 'desktop' : 'server',
    ...(link ? { mainLink: link } : {}) })
    .catch((err) => console.error('  control.json を書けませんでした:', String(err?.message ?? err)));
  bootStage('announce');
  console.log(`  [start] boot stages ms ${bootStages.join(' ')} at=${Date.now()}`);
  // パイプの口は、main がつながるのが ready より後になりうる。つながるたびに最新の ready を送る
  // appVersion・build・runtimeKey は、付け直した新しい main が版を比べて切り替える・前の版へ戻すのに使う（desktop/switch.cjs）
  readyMessage = { type: "ready", port, token: TOKEN, locale: locale.lang, pid: process.pid, startedAt: SERVER_STARTED_AT, appVersion: APP_VERSION, build: BUILD, runtimeKey: BOOT_ENV.PLEIAD_RUNTIME_KEY || null,
    // 起動で拾ったターンの数（main の切り替えの記録に載る。desktop/switch.cjs）
    adopted: adopting.length };
  if (adopting.length) console.log(`  起動で拾ったターン ${adopting.length} 件（付け直しは待ち受けの後）`);
  mainPort.postMessage(readyMessage);
  remoteEmitReady = true;
  void refreshSessionView().catch(console.error);
  setInterval(() => { void refreshSessionView().catch(console.error); }, SESSION_LIST_RECONCILE_MS).unref();
  setInterval(() => { void sessionView.refreshPlaces(); }, PLACE_CHECK_TTL_MS).unref();
  remote.start().catch(() => {});
  taskLinks.start();
  // 更新のあとの最初の起動で、既存のアカウントの専用フォルダを準備する（共有へのリンク・退避。作れなければ理由を画面に出す。前の版のトークンも消す）。
  // 退避から 30 日を過ぎた項目は、起動時とそのあと 1 日ごとに消す
  void prepareAllAccountConnectors().catch(() => {});
  void sweepClaudeUsageArchives();
  setInterval(() => { void sweepClaudeUsageArchives(); }, 24 * 60 * 60 * 1000).unref();
  // 接続先ごとの記録の整理（sweepStorage を持つ接続先。今は Devin: 古い会話の削除と、空きのファイルからの返却）。
  // 起動直後は会話の開始と重ならないよう 5 分置き、そのあと 1 日ごと
  startStorageSweeps({ listBackends });
  // Pleiad Plus: ログインの読み込みと中継の接続のあとで、登録とつながりの条件を最初に見直す
  void syncPlusLink();
  if (ROUTING_USAGE_AUTO) routingUsage.start();
  // Claude Agent SDK（配布物は持たず、初めて要るときに npm から取る）: 取得の状態を全端末へ配る。
  // 同意済みで固定の版が無ければ（更新で版が変わった）裏で取り、少し後に古い版を片付ける。取り終えたらモデルの一覧を引き直す
  for (const b of listBackends()) {
    if (!b.sdk) continue;
    let wasReady = b.sdk.status().ready;
    b.sdk.onChange((status) => {
      emitGlobal({ type: 'claudeSdk', sessionId: null, status });
      if (status.ready && !wasReady) warmCatalogs(b);
      wasReady = status.ready;
    });
    b.sdk.maintain();
  }
  // 共有の app-server がつながったとき（保持役から付け直した古い版を含む）も、ターンを待たずに新しい版かを確かめる
  for (const b of listBackends()) {
    b.cliSelection?.onExecutableStart?.(() => { void maybePlanCodexCliUpdate(b); });
    // 登録より先に共有の app-server が起きていた分（起きていなければ updateCheck はすぐ false）
    if (b.cliSelection) void maybePlanCodexCliUpdate(b);
  }
  // モデルの一覧を裏で引いておく。新しい会話・モデル選択が、CLI を起こす 10 秒ほどを待たない。
  // 作業場所は新しい会話の既定（ホーム）。取れなければ一覧の要求のときにまた引く（テストは ROUTING_USAGE_AUTO=off で起こさない）
  if (ROUTING_USAGE_AUTO) for (const b of listBackends()) warmCatalogs(b);
  // 起動直後の常駐の状態（リモートが無効でも送る。main はそれを見てトレイを出さない）
  if (mainPort.hosted) Promise.all([residentPrefs.loaded, remote.status(), runningWork()])
    .then(([, status, work]) => postResident({ status: withResident(status), work })).catch(() => {});
  console.log("");
  // 待ち受けがループバックか全アドレスなら、覚えやすい localhost で案内する（開く先は同じ）
  const shown = /^(127\.0\.0\.1|0\.0\.0\.0|::1?)$/.test(HOST) ? "localhost" : HOST.includes(":") ? `[${HOST}]` : HOST;
  console.log(`  pleiad  http://${shown}:${port}/?token=${TOKEN}`);
  console.log(`  data        ${store.dataDir}`);
  console.log(`  backends    ${listBackends().map((b) => b.id).join(", ") || "(なし)"}`);
  console.log("");
}

// ---- 待ち受けの完了 ------------------------------------------------------------
// 設定とバックエンドが揃った後に、前の起動の放置圧縮の予約を戻す
// 検索の写しは、起動の混み合いが落ち着いてから裏で作る（探されたときは待たずに読めた分で答える）
setTimeout(() => sessionSearch.start().catch(() => {}), 3000).unref();
await restoreCompactionSchedule().catch(err => console.error('  自動圧縮の予約を戻せませんでした:', String(err?.message ?? err)));
// 早い待ち受けがポートを取り終えるのを待つ（空きポートへ移ったときはそのポート）。ここから通常の待ち受け: 画面・WebSocket・announce
await listening;
bootStage('serve');
serving = true;
void announce();
slowLog.startLoopMonitor({ getInFlight: () => wsInFlight });
await Promise.all([...restoringAgentDecisions].map(([sessionId, { decision }]) => new Promise(started => {
  void sessionLastActor(sessionId).then(actor => runTurn({ sessionId, prompt: '', ...actorArgs(actor) }, started, { internal: true, quiet: true, pendingDecision: decision }))
    .catch(error => console.error('Could not resume Pleiad Agent decision:', String(error?.message ?? error)))
    .finally(() => {
      finalizeAdoptedCards(sessionId);
      started();
    });
})));
await kickQueued();
// 中継の移動の検査が本体の port を知る（ページのリスナーが立つ前から、本体の port を断る手当てを効かせる）
chromeRelay?.setPagePorts({ main: server.address().port });
// ファイルのページと隔離のリスナー。待たない（覚えた port を前のサーバーが放すのを待つことがある）
void startPageListeners();
// 前の版が可視化を内蔵ブラウザーで開くために書いた写し（visualization-snapshots/。で無くした）を消す。待たない・失敗しても続ける
void fs.rm(path.join(store.dataDir, "visualization-snapshots"), { recursive: true, force: true }).catch(() => {});
// 登録しておいた付け直すターンの口を開き直し、記録を流して締める（待たない。ターンが終わるまで続く）
// 付け直した口を戻し終えたら（失敗・あきらめも含む）、起動の途中で保留した MCP の呼び出しを通す（mcpGate）
const connectionsSettled = [];
for (const { card, source, ctx } of adopting) {
  const stopUnconfirmed = ctx.taskId && agentTasks.get(ctx.taskId)?.status === 'stopUnconfirmed';
  const abandon = adoptAbandoned ?? (stopUnconfirmed ? 'previous app stop unconfirmed' : null);
  let settleConnection;
  connectionsSettled.push(new Promise(resolve => { settleConnection = resolve; }));
  const turnPromise = adoptTurn(card, source, ctx, { abandon, onConnection: settleConnection });
  void turnPromise.then(settleConnection, settleConnection);
  void turnPromise.catch(err => console.error('  ターンの付け直しに失敗:', String(err?.message ?? err)));
  // 委譲の子は、結果の確定（execute の後半）を agentTasks へ引き継ぐ。
  if (ctx.taskId && !stopUnconfirmed) adoptChild(ctx, turnPromise, { abandon: Boolean(abandon) });
}
// 試験用: 門を開くのを遅らせ、重い起動の段の間に MCP の呼び出しが届く状況を作る（tests/unit/mcp-boot-hold.mjs。本番では未設定）
const testGateDelayMs = Number(process.env.PLEIAD_TEST_BOOT_HOLD_MS) > 0 ? Number(process.env.PLEIAD_TEST_BOOT_HOLD_MS) : 0;
void Promise.all(connectionsSettled).then(() => (testGateDelayMs ? new Promise(resolve => setTimeout(resolve, testGateDelayMs)) : null)).then(() => {
  mcpGate.open();
  // 実行中の会話の接続も復元し終えたので、次の定期点検を待たずに未使用の窓を整理する
  void sweepChromeIdleWindows();
  const { held, timedOut, gone, full } = mcpGate.stats();
  console.log(`  [start] MCP gate opened after ${mcpGate.openedAfterMs} ms: held ${held} calls while starting (timed out ${timedOut}, dropped ${gone}, refused over the limit ${full}), connections of ${adopting.length} adopted turns restored at=${Date.now()}`);
});
await schedule.restore().catch(err => console.error('  再開の予定を戻せませんでした:', String(err?.message ?? err)));
delegatedQueueReady = true;
await redoInterruptedCompactions(new Set(adopting.filter(item => item.ctx.turn.compactTrigger).map(item => item.ctx.sessionId)))
  .catch(err => console.error('  圧縮をやり直せませんでした:', String(err?.message ?? err)));
// 起動のときに過ぎていた送信予定の知らせは、リモートがつながってからでないと届かない。落ち着いたころにもう一度だけ確かめる
setTimeout(() => { for (const row of schedule.list()) if (row.kind === 'send' && row.held && !row.notified) notifyScheduleMissed(row); }, 15_000).unref();
// 届ける前の出来事の戻し・ルーティンの取りこぼし（ターンを始めるので、ポートが決まった後）
await botHost.start();
// 前の版の「Claude・Codex だけ」（当時の全部）を今の全部へ広げる（一度だけ）
await migrateInstructionAgents().catch(err => console.error('  Pleiad の指示の移行に失敗:', String(err?.message ?? err)));

export { askPermission, remoteAgentPort, steerNotice, claudeAccounts, claudeAccountConnectors };
export { runTurn, prepareTurn, beginTurn, launchTurn, driveTurn, releaseTurn, endTurn, restoreTurn, adoptTurn };
