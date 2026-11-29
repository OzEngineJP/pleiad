import { dismissPopup } from './dismiss-popup.mjs';
import { terminalView, updateTerminal, batchTerminalUpdates } from './terminal.mjs';
import { setupDrawerSwipe, drawerBlockingOverlay } from './drawer-swipe.mjs';
import { delegateResult, delegateTaskId, isPlyDelegateToolName } from './delegate-result.mjs';
import { isComposingKey, shortcutLabel } from "./keyboard.mjs";
import { createCompletionNotifications } from './notifications.mjs';
import { setupFilePreview } from './file-preview.mjs';
import { isManagedContext, setupBrowserEntry } from './header-entries.mjs';
import { setupChromePanel, createWindowTable } from './chrome-panel.mjs';
import { setupChromeProfilePill } from './chrome-profile-pill.mjs';
import { setupBrowserSettings } from './browser-settings.mjs';
import { setupComputerSettings } from './computer-settings.mjs';
import { configurePreviewConfirmation, refreshPreviewConfirmation } from './preview-confirm.mjs';
import { configureIsolatedOrigin } from './visualize-frame.mjs';
import { setupLinkMenu } from './link-menu.mjs';
import { download, notify, copyPathText } from './file-actions.mjs';
import { browserEmbedded, createHostSocket, installHostDownloads } from './remote/browser-view.mjs';
import { paintUserBody, userTools, attachmentImageSrc } from './user-message.mjs';
import { watchHostOnlyLinks } from './host-only-links.mjs';
import { fileDownloadUrl } from './file-reference.mjs';
import { setupCodeCopy, copyText } from './code-copy.mjs';
import { setupMessagePeek } from './message-peek.mjs';
import { actionButtons, copyToClipboard, messageMenuPlan, CHILD_MENU, hoverless, setupMessageMenu, openSourceDialog, announce, writeClipboard, reportAiContent } from './message-actions.mjs';
import { tailInfo, penGlyph } from './resend-band.mjs';
import { paintAuthFailure, resentNote } from './auth-expired.mjs';
import { paintConnectorsFailure } from './connectors-fail.mjs';
import { authLinks } from './auth-links.mjs';
import { mountFold, revealFold } from './fold.mjs';
import { isSearchShortcut } from './session-find.mjs';
import { captureViewState, restoreViewState } from './view-state.mjs';
import { followMode, followsEvent, createDetailGate, gapFor, shouldHold, typingIn, selectingIn, markFocus, restoreFocus, FOLLOW_MIN_MS, SUBAGENT_MIN_MS, FOLLOW_INSURANCE_MS } from './detail-follow.mjs';
setupCodeCopy();
import { setupUpdates } from './updates.mjs';
import { setupCliSetup } from './cli-setup.mjs';
import { setupRemoteBadge, remoteInfo } from './remote-badge.mjs';
import { setupUsage } from './usage.mjs';
import { setupHeaderUsage, weekUsage } from './header-usage.mjs';
import { contextMetrics, conversationMenuItems, menuMeter, createConversationSheet, renderContextUsage } from './conversation-usage.mjs';
import { setupOnboarding } from "./onboarding.mjs";
import { createRowKit } from "./agent-row.mjs";
import { paintSendFailure, fixable } from "./send-fail.mjs";
import { usableReport, listKind } from "./agent-usable.mjs";
import { setupNoAgent } from "./no-agent.mjs";
import { createRecheck } from "./agent-recheck.mjs";
import { setupMemorySettings } from "./memory-settings.mjs";
import { createBotEnablement } from "./bot-enablement.mjs";
import { setupClaudeAccounts } from './claude-accounts.mjs';
import { setupAgentAccounts, composerAccount } from './agent-accounts.mjs';
import { setupCompatEndpoints } from './compat-endpoints.mjs';
import { setupRemote } from './remote.mjs';
import { setupPlusSettings } from './plus-settings.mjs';
import { setupResidentSettings } from './resident-settings.mjs';
import { setupNotifySettings } from './notify-settings.mjs';
import { setupInputSettings, inputPrefs } from './input-settings.mjs';
import { createRecall } from './composer/recall.mjs';
import { createSuggestion } from './composer/suggestion.mjs';
import { setupMobileNotify } from './mobile-notify.mjs';
import { createPresenceReporter } from './presence.mjs';
import { compatModelText } from './compat-models.mjs';
import { KIND, KIND_LABEL, PRESETS, CLAUDE_ROLES, lostText } from './compat-presets.mjs';
import { connCard, connConfirm } from './conn-card.mjs';
// host の UI。core とは WebSocket + protocolVersion で話す。
// 人間の操作と AI のツールは、経路が違っても同じ store・同じイベントを通る（設計メモ 2.2）。
// 見た目の規則は docs/design-system.md。
import { batchToolMeasurements, renderAssistantMarkdown, renderMarkdown, renderPresent, applyToolHints, applySubagentTools, plainTextHtml } from "./render.mjs";
import { ACTIVITY_LABEL } from "./live-turn.mjs";
import { createConversationView } from "./conversation-view.mjs";
import { batchToolUpdates, bundleOf, clock, fadeIn, markRunning, markWaiting, swapHeight } from "./tool-bundle.mjs";
import { localTime, syncServerClock } from "./server-clock.mjs";
import { createContextMenu } from "./context-menu.mjs";
import { setupLongPress } from "./long-press.mjs";
import { whenText, timeText } from './schedule-times.mjs';
import { setupSendMenu } from './send-menu.mjs';
import { setupComposerControls, resolvedModel, folderBrowser, modelChipLabel } from "./composer-controls.mjs";
import { createFolderUpload, canSendFolders, entriesFromDirectory, summarize, askDroppedFolder } from "./folder-upload.mjs";
import { setupAttachMenu } from "./attach-menu.mjs";
import { promptMaxHeight, attachSources, attachFolderHints } from "./composer-layout.mjs";
import { sendAttachment, ATTACH_MAX_BYTES, IMAGE_READ_HINT_BYTES } from "./attach-upload.mjs";
import { formatBytes } from "./folder-upload.mjs";
import { modelRowIds, modelDisplayName } from "./composer-labels.mjs";
import { modelSwitchNode } from "./model-switch.mjs";
import { setupSlashSkills } from "./slash-skills.mjs";
import { createMarkdownEditor } from "./md-editor.mjs";
import { attachedImageSrc } from "./composer/attachments.mjs";
import { createComposer, composerEls, rememberComposerTemplate } from "./composer/composer.mjs";
import { channelNoticeAddress, channelNoticeId, createViewAddress, readAddress, toShowDetail } from "./view-address.mjs";
import { childRoute, restoredSession, createOpenGate } from "./child-route.mjs";
import { runMark, satMark, stillMark } from "./arc.mjs";
import { approvalTarget } from "./approval-summary.mjs";
import { approvalApps, approvalBody, approvalHeading, approvalSaid, lockWaitBox, relayLabel } from "./computer-use.mjs";
import { approvalChange, changeBody, changeHeading, changeWord } from "./setting-change.mjs";
import { backgroundTitle, taskTree, nativeChildren, backgroundTotals, childNativeEntry, groupByOwner, visibleRows } from './background-model.mjs';
import { hostViewCursor, joinHostView, hostTreeRows, mergeHostTree, hostRowStale, hostRowRunning, HOST_ROW_STALE_MS } from './host-view.mjs';
import { createCardRoll } from './card-roll.mjs';
import { mergeTasks, tasksToFetch, staleTasks, treeSessions } from './task-cards.mjs';
import { paintTaskChrome, closeRiskOf, confirmCloseWindow } from './task-chrome.mjs';
import { createBackgroundChip } from './background-chip.mjs';
import { overlaySessions, revertFailed, currentRows } from './pending-sidebar.mjs';
import { createMoveLanes, settleAll } from './sidebar-moves.mjs';
import { vocabKey, vocabReady, defaultModelOf, createEffortsView } from './composer-vocab.mjs';
import { createAuxSlot, beginAux, settleAux, clearAux, auxState, auxData } from './composer-aux.mjs';
import { behindOfTasks, liveTasksOf, threadActivity } from './work-status.mjs';
import { ARCHIVE_FOLDER, ROOT_FOLDER } from './channels/thread-folders.mjs';
import { isAutoRouting, routingLine, routingDetail, pinnedDetail, retryPanel, retryCandidates, splitCandidate, fallbackName, parseRoutingFailure, routingFailureParts, kindText, difficultyText } from './delegation-routing-view.mjs';
import { setupDelegationSettings } from './delegation-settings.mjs';
import { createSide, backendLogo } from "./side.mjs";
import { setAgentBrands } from "./agent-brands.mjs";
import { preloadBrandMarks } from "./brand-marks.mjs";
import { setupChannels } from "./channels/index.mjs";
import { setupVoice } from "./voice/index.mjs";
import { createVoiceDelivery } from "./voice/delivery.mjs";
import { createChatVoiceSender } from "./voice/chat-send.mjs";
import { setupVoiceSettings } from "./voice/settings.mjs";
import { setupApiKeysSettings } from "./api-keys-settings.mjs";
import { keyInput } from "./api-key-ui.mjs";
import { familiesOf } from "./family.mjs";
import { createBranches, commonPrefix, nodeKeys } from "./branches.mjs";
import { createSessionStore } from './session-store.mjs';
import { createTransport } from './transport.mjs';
import { createUiStore } from './generated/store.mjs';
import { retainPlan, subagentCalls, subagentToolSet, DEFAULT_SUBAGENT_TOOLS } from "./history-sync.mjs";
import { makeBranchRow, layoutBranchSpine, motionDuration, EASING } from "./branch-view.mjs";
import { el, svgEl, icon, relTime, randomId, chevron } from "./dom.mjs";
import { browserHandoffView, settledLine as handoffSettledLine, handoffMark } from "./browser-handoff-card.mjs";
import { chromeWaitView, chromeSettledLine } from "./chrome-wait-card.mjs";
import { t, fmt, lang as uiLang, applyDom, languageName, rememberLang, onLanguageChange } from "./i18n.mjs";
import { savedEvent, savedTitle } from "./saved-text.mjs";
import { buildItems, attachmentMessageIndex, attachmentLine, ATTACHMENT_LINE, normalizeAttachmentPath } from "./timeline.mjs";
import { commandParts, sysFold, teammateNode, shellFailed, elapsedText as shellElapsed } from "./system-messages.mjs";
import { parseTaskNotice, parseSettingNotices } from "./task-notice.mjs";
import { createShellComposer } from "./shell-composer.mjs";
import { createReadCompletions } from "./unread.mjs";
import { isInterrupted, interruptUnread, interruptReadPoint, interruptLineText, reasonOf, stopMark, pausedCount, resumeLabel,
  resumeNoteText, resumeVisible, updateInterrupted, limitLineNote, versionReload } from './interrupt.mjs';
import { workStop } from './work-stop.mjs';
import { setupContext } from './context.mjs';
import { setupSessionContext } from './session-context.mjs';
import { budgetOf } from './instruction-amount.mjs';
import { renderOutbox } from './outbox.mjs';
import { injectTaskInstructions, waitsForNextTurn } from './task-instructions.mjs';
import { openChangeLog } from './change-log.mjs';
import { mergeToolTurns } from './tool-turns.mjs';
import { streamMessages } from './stream-messages.mjs';
import { createComposerWait } from './composer-wait.mjs';
import { createSlowClient } from './slow-client.mjs';
import { createConnectionStatus } from './connection-status.mjs';
import { attentionCounts, paintOpenSidebar, paintOpenSidebars, setOpenSidebarsExpanded, paintOpenList } from './open-sidebar-mark.mjs';
import { createWorkSide, SIDE_STORE as WORK_SIDE_STORE } from './work-side.mjs';
import { setupNotificationInbox } from './notification-inbox.mjs';
import { createConversationNav } from './conversation-nav-view.mjs';
import { createConversationRail } from './conversation-rail.mjs';
import { createConversationToc } from './conversation-toc.mjs';
import { createSessionTodo } from './session-todo.mjs';
import { openExternalLink } from './link-open.mjs';
import { createThreadNav } from './thread-nav.mjs';
import { setupGitPanel } from './git-panel.mjs';
import { branchLabel } from './git-view.mjs';
import { busyPlan, paintWorktreeLine, setWorktreeLineMode, askText, shortPath } from './worktree-ui.mjs';
import { chromeControlStore, createChromeControlView, createTabHolderStore, setChromeHandoverAgentName, setChromeClosedSession } from './chrome-control.mjs';
import { setSettingsTraceLabels } from './settings-trace.mjs';
import { branchIcon, closeIcon } from './icons.mjs';
import { watchModalTitleBar } from './modal-title-bar.mjs';
import { createSessionListSync } from './session-list-sync.mjs';
import { whileStill, rightPanelMoving } from './panel-moving.mjs';
import { createSender } from './composer/sender.mjs';
import { createWorkComposer } from './composer/work-composer.mjs';
import { createWorkControls } from './composer/work-controls.mjs';
import { fetchToolInput } from './tool-input-lazy.mjs';
const outboxes = new Map();
let workComposer = null;   // 子の会話のモーダルの入力欄（web/composer/work-composer.mjs。下の操作の節で作る）
const slowClient = createSlowClient({
  isConnected: () => transport.connected,
  sendBatch: (entries) => {
    if (!transport.connected) return Promise.reject(new Error('not connected'));
    return transport.request('invoke', { op: 'app.reportSlow', args: { entries } });
  },
});
const submittingMessages = new Set();
// Persist the request ID before transport so an acknowledgement lost on reload
// can be reconciled with server acceptance instead of sending a second copy.
const receipts = new Map();
// 編集で入力欄へ戻した送信予定の時刻（sessionId -> 時刻）。送ると同じ時刻で予定し直し、チップの × で外せばふつうの送信になる
const armedSends = new Map();
try {
  for (const [id, request] of JSON.parse(localStorage.getItem('ply-message-receipts') ?? '[]')) receipts.set(id, request);
} catch {}
function saveReceipts() {
  localStorage.setItem('ply-message-receipts', JSON.stringify([...receipts]));
}
/** 入力欄の上は送信予定だけ。送った発言は会話の中の吹き出しに出す（送信待ち・保留は conversation-view.mjs の syncOutboxRows、送りかけは paintReceiptRow） */
function paintOutbox() {
  renderOutbox($('outbox'), sendSchedules(state.current), scheduleActions);
  paintReceiptRow(mainView, state.current, () => submit({ retry: true }));
  // 保留の件数で「再開」の字が変わる（renderSessions より先に届くこともある）
  syncResume();
}
// 送りかけの発言（受け取り）のうち、サーバーの送信待ちにまだ載っていないものの姿（messageId -> { kind: 'failed' | 'unknown', error }）。
// 押した瞬間から会話の中に吹き出しが出ていて、応答が無い・送れなかったときにここへ入る。渡った（userMessage）か
// サーバーの送信待ちに載った（outbox）ら、受け取りは役目を終えて消える（settleReceipt）。
const unsentLocal = new Map();
const sendingIds = new Set();   // 応答を待っている最中の送信の messageId
function settleReceipt(messageId) {
  if (!messageId) return;
  unsentLocal.delete(messageId);
  for (const [key, receipt] of receipts) {
    if (receipt.messageId !== messageId) continue;
    receipts.delete(key);
    saveReceipts();
  }
}
/** ［取り消す］: サーバーが受け付けていたなら取り消し（受け付けていない・もう渡ったなら断られるだけ）、受け取りを捨てる */
async function cancelReceipt(receipt) {
  if (receipt.sessionId) await cmd('messageAction', { sessionId: receipt.sessionId, messageId: receipt.messageId, action: 'cancel' }).catch(() => {});
  settleReceipt(receipt.messageId);
}
/** 欄の送りかけの受け取り（新しい会話の欄は ''。作った会話は、最初の送信の受け取りが '' のまま会話の id を持つ） */
function receiptFor(id) {
  return receipts.get(id ?? '') ?? (id && receipts.get('')?.sessionId === id ? receipts.get('') : null);
}
/**
 * 送りかけの発言の吹き出しを、会話（view。主か子のモーダル）の中に出す・描き直す。応答を待つ間は「送信中」、応答が無かったものは
 * 「送信結果を確認できません」、送れなかったものは「送れませんでした · 理由」。ページを開き直したあとの受け取りは、結果不明として出す。
 * サーバーの送信待ちが持っている発言の姿はそちらが決める（conversation-view.mjs の syncOutboxRows）ので、受け取りは捨てる。
 * retry: 吹き出しの［再送する］（欄ごとの送り直し）
 */
function paintReceiptRow(view, id, retry) {
  const receipt = receiptFor(id);
  if (!receipt || (view === mainView && state.loadingSession && state.loadingSession !== freshSessionId)) return;
  const sending = sendingIds.has(receipt.messageId);
  let row = view.messageRow(receipt.messageId);
  // サーバーの送信待ちに載った・もう会話の行になって渡った（送信中の印も、送れなかった印も付いていない）: 役目を終えた
  if ((outboxes.get(id) ?? []).some(m => m.id === receipt.messageId)
    || (!sending && row && !row.dataset.unsent && !row.dataset.deliverySending)) { settleReceipt(receipt.messageId); return; }
  row ??= view.ensureMessageRow(receipt.messageId, receipt.prompt, new Date().toISOString());
  if (sending) {
    if (row.dataset.unsent || !row.dataset.deliverySending) view.markDelivery(row, 'sending');
    return;
  }
  const local = unsentLocal.get(receipt.messageId) ?? { kind: 'unknown' };
  if (row.dataset.unsent === local.kind) return;
  view.paintUnsentRow(row, local.kind, { error: local.error, leave: ['cancel'], act: { retry, cancel: () => cancelReceipt(receipt) } });
}
/** この会話の送信予定（時刻順）。schedule.json の kind: 'send'（サーバーが持つので、どの端末からも同じ） */
const sendSchedules = (id) => (state.schedules ?? []).filter(r => r.kind === 'send' && r.sessionId === id).sort((a, b) => a.at - b.at);
/** 脇の行の印の材料（会話 -> { next: 次の時刻, missed: 送らず確かめを待っているものがあるか }） */
function sideSchedules() {
  const out = new Map();
  for (const r of state.schedules ?? []) {
    if (r.kind !== 'send') continue;
    const now = out.get(r.sessionId) ?? { next: null, missed: false };
    if (r.held) now.missed = true; else now.next = Math.min(now.next ?? Infinity, r.at);
    out.set(r.sessionId, now);
  }
  return out;
}
const scheduleActions = {
  now: async (entry) => { await limitOp('sessions.sendScheduledNow', { id: entry.id }); },
  cancel: async (entry) => { await limitOp('sessions.cancelSchedule', { id: entry.id }); },
  // 本文を入力欄へ戻す。取り出した予定は時刻が来ても動かず、送ると同じ時刻で予定し直す（時刻のチップ）
  edit: async (entry) => {
    const taken = await limitOp('sessions.cancelSchedule', { id: entry.id });
    if (taken?.entry) restoreScheduled(taken.entry);
  },
};
async function refreshSchedules() {
  state.schedules = await limitOp('sessions.schedules');
  if (state.current) paintOutbox();
  workComposer?.paintOutbox();
  syncWorkResume();
  renderSessions();
  try { channelsUi.schedulesChanged(); } catch { /* 起動の途中 */ }
}
function restoreScheduled(entry) {
  if (state.current !== entry.sessionId) return;
  const prompt = entry.args?.prompt ?? '';
  const field = $('prompt');
  const current = field.value;
  if (current.trim()) field.setRangeText(`${prompt}\n\n`, 0, 0);
  else field.value = prompt;
  for (const a of entry.args?.attachments ?? []) {
    if (!attachedByPath(a.path)) state.attached.push({ path: a.path, name: a.name ?? shortPath(a.path), kind: 'file', mime: a.mime ?? '', from: 'host' });
  }
  armedSends.set(entry.sessionId, entry.at);
  renderAttached(); fitPrompt(); paintArmed();
  saveDraft().catch(() => {});
  $('prompt').focus();
}
/** 時刻のチップ「◷ 10/4（日）9:00 ×」と、入力欄の下の「送ると、〜の送信予定にし直します」 */
function paintArmed() {
  const at = armedSends.get(state.current);
  const chip = $('armedChip'), note = $('armedNote');
  const was = !chip.hidden;
  chip.hidden = !at;
  if (was !== Boolean(at)) controls.fit();
  if (!at) { if (note.dataset.armed) { note.hidden = true; delete note.dataset.armed; } return; }
  $('armedText').textContent = whenText(at);
  note.dataset.armed = '1';
  note.hidden = false; note.classList.remove('quiet');
  note.textContent = t('schedule.armedNoteEdit', { when: whenText(at) });
}
async function refreshOutbox(id) {
  const before = outboxes.get(id);
  const messages = await cmd('listMessages', { sessionId: id });
  if (outboxes.get(id) !== before) return outboxes.get(id);
  outboxes.set(id, messages);
  for (const m of messages) settleReceipt(m.id);
  if (state.current === id) syncOutboxRows(messages);
  if (modalChild?.id === id) modalChild.view.syncOutboxRows(messages);
  return messages;
}

let readStorage;
try { readStorage = localStorage; } catch {}
// 確認済みはホストのもの（markRead / read イベント / 一覧の readAt）。どの窓・端末から見ても同じ（web/unread.mjs）
const readCompletions = createReadCompletions({ storage: readStorage, send: reads => cmd("markRead", { reads }) });
const displayedCompletions = new Map();
// 更新の知らせ（web/updates.mjs）。実行中の件数が変わったら脇の知らせの一行を描き直す。setupUpdates が下で入れる
let updatesUi = null;

const token = new URL(location.href).searchParams.get("token") ?? "";
const $ = (id) => document.getElementById(id);
if (browserEmbedded) {
  document.documentElement.dataset.remoteEmbedded = '';
  installHostDownloads(notify);
}
const log = $("log");
const thread = $("thread");
setupMessagePeek(thread);   // タッチ: 発言を押すと時刻を 4 秒出す
// 静的な HTML の文言（data-i18n*）を今の言語で埋める。以降の処理が書き換える文言より先に済ませる
applyDom(document);
// 入力欄の骨組みを写しておく（スレッドの入力欄はこの写しから作る。web/composer/composer.mjs）
rememberComposerTemplate($("composer"));
// 「サイドバーを開く」の名前は件数を入れて書く（web/open-sidebar-mark.mjs）ので、HTML の data-i18n には置かない。一覧が届くまでは件数なし
paintOpenSidebars({}, t);
// 開閉の状態（aria-expanded）も始めから全部の ≡ に持たせる（引き出しは閉じて始まる。以後は setDrawer が写す）
setOpenSidebarsExpanded(document.documentElement.classList.contains("side-open"));
// 作業のダイアログの一覧の開け閉め（web/work-side.mjs）。ボタンの名前は ◆ の有無で替わるので、HTML の data-i18n には置かない。
// 右の欄の幅の測り直しは filePreview（後で作る）へ。Ctrl+B はダイアログが開いている間、この一覧を開け閉めする（脇には効かない）
const workSide = createWorkSide({
  dialog: $("workDialog"), openButton: $("workOpenList"), closeButton: $("workCloseList"),
  width: () => innerWidth, duration: () => motionDuration(240), steps: () => matchMedia("(max-width:700px)").matches,
  store: { get: () => { try { return localStorage.getItem(WORK_SIDE_STORE); } catch { return null; } }, set: v => localStorage.setItem(WORK_SIDE_STORE, v) },
  relayout: () => { if (filePreview.mounted() === $("workDialog")) filePreview.layout(); },
  paint: waiting => paintOpenList($("workOpenList"), waiting, t),
});
$("workDialog").addEventListener("file-preview:layout", e => workSide.layout(e.detail.open));
workSide.setWaiting(false);
// CSS の content: に出す文言。style.css・file-preview.css が var(--i18n-…) で読む（CSS に言語ごとの文言を持たない）
for (const [name, text] of [["untitled", t("session.untitled")], ["default", t("chat.model.default")], ["showing", ` ${t("app.previewShowing")}`]]) {
  document.documentElement.style.setProperty(`--i18n-${name}`, JSON.stringify(text));
}

// 入力欄（web/md-editor.mjs、ADR 0060）。Markdown をその場で整える編集欄。textarea と同じ窓口（value・selectionStart・placeholder…）を持つので、
// 以降のコードは今までどおり $("prompt").value などで触る。添付は字の間の 1 行の印（[添付] パス）が原子になり、実体の情報は state.attached、
// 送っている途中のものは uploads（仮の ID）が持つ。シェルの形の間は整形も文中の添付もしない（composerPlain）
let composerPlain = false, composerShellMode = null;
// 入力欄の部品（web/composer/composer.mjs）。字の欄・添付・書けない待ち・高さ・キー・送信の口を持つ。チップ・送信の日時・/・! は下で use〜 で差し込む。
// 添付の実体は state.attached に置き、持ち主は今の会話（作っている間は null）。書けない待ちの間は積まない（開いた会話の下書きで消されるか、
// 予約した送信に紛れる）。札の出入りだけでは下書きを保存しない（字の入力で保存される）。
// 書けない待ちは disabled ではなく readonly + aria-busy。初めて接続して会話を開くまでは「接続しています…」（その間に書いた字は、開いた会話の下書きで上書きされるため）
const chatComposer = createComposer({
  els: composerEls(""), t,
  attach: {
    host: { cmd: (command, args) => cmd(command, args), whenOnline: (err) => whenOnline(err), openImage: (src, name, path) => openLightbox(src, name, path),
      filePreview: { open: (...a) => filePreview.open(...a) } },
    owner: () => state.current ?? null,
    store: { get: () => state.attached, set: (items) => { state.attached = items; } },
    accepts: () => composerWait.accepts(),
    say: (text) => composerError(text),
    notify: (text) => notify(text),
    onChange: saveDraftSoon,
    changeOnAtoms: false,
    onRender: () => syncRunState(),
    adopt: (owner, item) => adoptAttachment(owner, item),
    thumbnails: true,
    locale: () => composerAgentLang(),
  },
  isPlain: () => composerPlain,
  wait: { runMark, onChange: () => syncRunState() },
  // 入力欄の `!` と「/」の候補が開いている間は、その操作を先に取る（Ctrl+Enter は送信のまま）。次に候補の Tab、↑ の呼び出し
  keys: [(e) => shellComposer.keydown(e), (e) => slashSkills.keydown(e), (e) => chatSuggestion.keydown(e), (e) => chatRecall.keydown(e)],
  onSubmit: () => submit(),
  onSchedule: () => sendMenu.open(),
});
const chatAttach = chatComposer.attach, composerEditor = chatComposer.editor, composerWait = chatComposer.wait;
// 発言の ⋯ › 「編集して再送信」「再送信」は、いつもの入力欄を「編集中」にする（web/composer/edit-mode.mjs。ADR 0178）。関数は下で宣言する
const chatEdit = chatComposer.useEdit({
  announce: (text) => announce(text),
  host: {
    read: () => editRead(), write: (content) => editWrite(content),
    send: (ctx) => editSend(ctx), branch: (ctx) => editBranch(ctx),
    decorate: (id, on, tail) => editDecorate(id, on, tail), locate: (id) => editLocate(id),
    takeExtra: () => editTakeExtra(), putExtra: (extra) => editPutExtra(extra),
    change: () => saveDraftSoon(),
  },
});
// 入力欄の ↑ で送信済みのメッセージを呼び出す（web/composer/recall.mjs。設定 › 入力）。並びはこの会話 → ほかの会話の新しい順
// （sessions.sentMessages。検索の写しはターンの終わりに追いつくので、このページで送ったばかりの分を先に足す）
const recentSent = [];
const RECENT_SENT_MAX = 50;
function noteSent(sessionId, text, shell = false) {
  if (!sessionId || !String(text ?? '').trim()) return null;
  const item = { sessionId, title: '', uuid: '', at: new Date().toISOString(), text: String(text), shell };
  recentSent.unshift(item);
  recentSent.length = Math.min(recentSent.length, RECENT_SENT_MAX);
  return item;
}
async function loadSentMessages(shell) {
  const { items = [] } = await cmd('invoke', { op: 'sessions.sentMessages', args: { ...(state.current ? { sessionId: state.current } : {}), ...(shell ? { shell: true } : {}) } });
  const local = recentSent.filter(r => r.shell === shell && r.sessionId === state.current);
  const seen = new Set();
  return [...local, ...items].filter(r => { const key = r.text.trim(); if (!key || seen.has(key)) return false; seen.add(key); return true; })
    .map(r => (r.title || r.sessionId !== state.current ? r : { ...r, title: state.sessions.find(s => s.id === r.sessionId)?.title ?? '' }));
}
const chatRecall = createRecall({
  prompt: $('prompt'), box: $('cbox'), t,
  enabled: () => inputPrefs(state.prefs).historyRecall,
  blocked: () => chatEdit.active || slashSkills.isOpen?.(),
  shell: () => shellComposer.active,
  load: ({ shell }) => loadSentMessages(shell),
  current: () => state.current,
  take: () => ({ text: $('prompt').value, attached: state.attached.slice(), editing: composerEditor.snapshotEditing() }),
  restore: (draft) => { state.attached = draft?.attached ?? []; composerEditor.restoreDraft(draft?.text ?? '', draft?.editing); fitPrompt(); renderAttached(); },
  put: (item) => putRecalled(item),
  // タッチの画面は欄の右に履歴のボタン。候補を入れるボタンが出ている間は譲る
  touch: () => matchMedia('(pointer:coarse)').matches,
  covered: () => chatSuggestion.visible,
});
/** 呼び出したものを欄に入れる。文中の添付の印があれば、その発言の添付も戻す（再送信と同じ。recalledAttachments） */
function putRecalled(item) {
  state.attached = [];
  $('prompt').value = item.text;
  fitPrompt(); renderAttached();
  if (!shellComposer.active && item.uuid && item.text.split(/\r?\n/).some(line => ATTACHMENT_LINE.test(line.trim()))) void recalledAttachments(item);
}
async function recalledAttachments(item) {
  const data = await cmd('loadSession', { sessionId: item.sessionId }).catch(() => null);
  const index = data?.messages?.findIndex(row => row.uuid === item.uuid) ?? -1;
  if (index < 0 || $('prompt').value !== item.text || !chatRecall.active) return;
  state.attached = messageAttachments(data, index);
  // 印は添付の実体があるときだけ札になる。実体を置いたので値を入れ直す（入れ直さないと印が字のまま残り、末尾にも札が付く）
  $('prompt').value = item.text;
  fitPrompt();
  renderAttached();
}
// 次のメッセージの候補（web/composer/suggestion.mjs。設定 › 入力）。会話ごとに最後に届いたもの（promptSuggestion の出来事）を持つ。
// 送った・別の端末から発言が入ったら捨てる
const suggestions = new Map();
const chatSuggestion = createSuggestion({
  prompt: $('prompt'), box: $('cbox'), t,
  touch: () => matchMedia('(pointer:coarse)').matches,
  enabled: () => inputPrefs(state.prefs).suggestions,
  blocked: () => !state.current || state.current === freshSessionId || isRunningHere() || chatEdit.active || chatRecall.active
    || shellComposer.active || shellComposer.blocked || Boolean(state.loadingSession),
  accept: (text) => {
    suggestions.delete(state.current);
    const prompt = $('prompt');
    prompt.value = text;
    prompt.setSelectionRange?.(text.length, text.length);
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
    prompt.focus();
  },
  announce: (text) => announce(text),
  // Esc で消した候補は、次の返答で新しい候補が届くまで出さない
  dismiss: () => suggestions.delete(state.current),
  painted: () => chatRecall.refresh(),
});
function dropSuggestion(sessionId) {
  if (!suggestions.delete(sessionId) && sessionId !== state.current) return;
  if (sessionId === state.current) chatSuggestion.set(null);
}
$('prompt').addEventListener('input', () => { chatRecall.input(); chatSuggestion.refresh(); });
$('prompt').addEventListener('focus', () => chatSuggestion.refresh());
// 接続の状態（web/connection-status.mjs）。切れた一行は 1.5 秒続いてから、トークンが古いと分かったら案内に替えて再接続をやめる
const connStatus = createConnectionStatus({ note: $("connNote"), sideLine: $("connLost"), live: $("connLive"), t, runMark,
  time: (ms) => fmt.time(ms), check: checkToken, reconnect: () => connect(), onChange: () => syncRunState(),
  // モバイルの殻: 線が止まった案内から、ホストの一覧へ戻れる（殻の plyRemote は文書の頭で入る）
  leave: remoteInfo(window.plyRemote)?.shell === "mobile" && typeof window.plyRemote.backToHosts === "function" ? () => window.plyRemote.backToHosts() : null });
// 作ったばかりで、いま select している会話の id。開き直しと違い入力欄が正本（saveDraft・送信の予約・送信ボタンが見る）
let freshSessionId = null;

const NL = String.fromCharCode(10);
const PROTOCOL = 4;
// この画面を配ったサーバーの版（サーバーが index.html に埋める。web/interrupt.mjs の versionReload）
const SERVED_BUILD = document.querySelector('meta[name="pleiad-build"]')?.content ?? "";
// この PC の通知（設定 › 通知 › この PC）。切った種類と、いま見ている会話は出さない（ADR 0086）
let notifyPc = { done: true, reply: true, failed: true };
// スマホのアプリの殻が背面に回っている間は、画面が可視でも見ていない（殻が plyremote:stop / plyremote:start を投げる）
let shellStopped = false;
const watchingNow = () => !shellStopped && document.visibilityState === 'visible';
function openNotificationTarget(id, options) {
  const address = channelNoticeAddress(id);
  return address ? viewAddress.go(address) : openConversation(id, options);
}
const completionNotifications = createCompletionNotifications({ openSession: openNotificationTarget, openSettings: page => openSettingsPage(page),
  // 子の会話は、モーダルで開いている間も「見ている」（ホストへ伝える在席の 2 つ目の置き場 modalPresence と同じ会話。ADR 0315・0318）
  settings: () => notifyPc, isViewing: id => watchingNow() && (state.current === id || modalWatchId() === id
    || channelNoticeId(channelsUi.completionScope() ?? undefined) === id), isFocused: () => watchingNow() && document.hasFocus() });

const transport = createTransport({
  message: key => t(`app.${key}`), fetchBulk,
  canSend: (command, args) => waitingReady || command !== 'resolvePermission'
    && (command !== 'invoke' || args.op !== 'secrets.answerRequest'),
});
const uiStore = createUiStore();
const sessionStore = createSessionStore({ cmd, browserEmbedded, selection: uiStore });
const state = {
  // 安全装置で別のモデルに切り替わった印（承認済み 2026-11-13。docs/design-system.md「モデルの切り替え」）。{ sessionId, model, from, turnLive }。
  // 入力欄のモデルの札の「⇄ X」と使用量の行き先に使い、切り替わらずに終わったターンの後か、人がモデルを替えたときに消える
  switched: null,
  threadIndex: { threads: [], totals: {} },   // bot のスレッドの索引（channels.threads。脇の置き場所の木）
  get current() { return sessionStore.current; },
  set current(id) { sessionStore.current = id; },
  get loadingSession() { return sessionStore.loadingSession; },
  set loadingSession(id) { sessionStore.loadingSession = id; },
  homeDir: "",
  serverStartedAt: null,   // サーバーの起動時刻（ready の startedAt）
  osActions: false,   // サーバーのある PC の画面から見ているか（エクスプローラー・ブラウザーで開くを出す）。hostCapabilities で知る
  draft: { status: null, cwd: "" },   // 新規セッションの予約（引き継いだ状態と作業ディレクトリ）。current が null のときだけ意味を持つ
  sessions: [],
  statuses: [],
  backends: [],       // 使えるエージェント [{id,label,capabilities,toolHints}]
  backendId: null,    // 新しいセッションを始めるときに使うエージェント
  vocab: new Map(),   // backendId -> { modes, models }。語彙はエージェントごとに違う
  modes: {},
  mode: "default",     // 次のターンに使う承認モード
  models: {},
  vocabKey: null,   // models・modes がどの選択（エージェント・アカウント・作業場所）の一覧か（web/composer-vocab.mjs）
  model: "",           // 次のターンに使うモデル（空 = 既定に従う）
  // 入力欄のチップ（web/composer-controls.mjs）が出す値。予約があれば予約の値
  cwd: "",             // 次のターンの作業ディレクトリ
  shownBackend: null,  // 次のターンのエージェント
  efforts: {},         // 選べるエフォートの段（core/effort.mjs の形。'' の resolvesTo が既定の段）
  effort: "",          // 次のターンのエフォート（空 = 既定に従う）
  effortDisabled: false,
  account: "",         // 次のターンの Claude のアカウント（空 = ログイン中のアカウント）
  accountShown: false, // アカウントの選択を出すか（登録が無く、選んでもいない会話には出さない）
  endpoint: "",        // 次のターンの互換の接続先（空 = 公式）。Claude Code・Codex だけ
  endpointShown: false, // 接続先の節を出すか（接続先を選べるエージェントのとき）
  prefs: {},           // 新しいセッションを始めるときの既定
  awaitingSession: false,  // 新規セッションの id 待ち（自分が送った直後だけ真）
  attached: [],        // 次の送信で渡す添付（{name, path, kind}）
  drafts: sessionStore.drafts,
  askedFor: new Set(), // 一覧に無いセッションのために取り直した記録（取り直しの繰り返しを防ぐ）
  work: { count: 0, turns: [], subagents: [], background: [] },
  runningIds: new Set(),   // いま走っているセッション（サーバの running が正）
  stopping: new Set(),     // 中断を頼んだが、まだ止まり終えていないセッション（押した瞬間と、サーバの running の stopping）
  bgWaiting: new Map(),    // 裏を待っているセッション -> 待っている本数（running のターン行の phase と background が正）
  waitingIds: new Set(),   // 承認・回答を待っているセッション
  chromeWaitIds: new Set(),
  answerWaitIds: new Set(),   // waitingIds のうち、待っているものが質問への回答だけのセッション（一覧は「回答待ち」と言う。Issue #231）   // waitingIds のうち、待っているものが Chrome の操作だけのセッション（一覧は「Chrome の操作待ち」と言う）
  // 未解決の承認: id -> permission イベントの中身。会話を開き直すたびに描き直す材料。
  // running が載せるのは id と道具名だけなので、カードを組み立てられるのはこちらだけ
  waitingCards: new Map(),
  // 会話ごとのコンピューター操作の状態（computer.state。running / waiting のものだけ。idle は消す）。waiting の行の表示に使う
  computerStates: new Map(),
  submitting: false,       // 新規セッションを送った直後（id が決まるまで）
  contextInfo: null,   // 今のセッションの読み込み記録（sessionContext の戻り）。右パネル「この会話のコンテキスト」と「…」の変更ありの点に使う
  contextInfoId: null, // 上の記録がどのセッションのものか
  // worktree（ADR 0136）。worktreeCheck の結果（今の場所・作成できるか・同じリポジトリに書き込み中の別の会話）。
  // 「このまま元の場所で始める」を選んだ会話×場所は stay（今回だけ。メモリだけで、送ったら外す）
  worktree: createAuxSlot(),   // worktreeCheck の答え（web/composer-aux.mjs。確認中・失敗・確定を区別する）
  git: { ...createAuxSlot(), fetchKey: null, sessionId: null },   // 作業場所の git の状態（gitStatus。ADR 0085）。入力欄のブランチ・「…」のメニューに使う
  auth: new Map(),         // backendId -> authStatus の戻り（{ supported, loggedIn, account?, detail?, pending?, unconfirmed? }。unconfirmed は受動では分からない = 未ログインと断定しない）
  authUrl: new Map(),      // backendId -> { url, message } ログインの途中で出た URL
  authNote: new Map(),     // backendId -> 直前のログインの時間切れ・失敗の一文（カードの中に出す。次のログインで消える。ADR 0243）
  logoutNote: new Map(),   // backendId -> 直前のログアウトの失敗の一文（押したカードの中に出す。次のログアウト・ログインで消える）
  busy: false,             // 枝の動きの最中。重ねて動かさない
  compactions: [],
  rebuilds: [],            // 記録からの組み立て直しの区切り（contextRebuild イベント・loadSession の rebuilds。ADR 0287）
  closedQuestions: [],     // 人の回答以外（中断・再起動・失敗）で閉じた質問（questionsClosed イベント・loadSession の closedQuestions。Issue #231）
  schedules: [],
  hostTimeZone: null,
  contextWindow: null,
  compactionAt: null,
  compactionPhase: null,
  rebuildPhase: null,      // 組み立て中（contextRebuild phase start）の帯の印
};

// 会話の本文の面（web/conversation-view.mjs。ADR 0319 段 6-5）。進行中のターン（live-turn.mjs）と履歴の面（history-pane.mjs）の実例、
// 履歴を読む間の出来事の取り置き、筋への行の置き方をこの実例が持つ。今の関数名は、この実例への薄い委任として残す。
// 部品は state.current などを直に読まない。主の会話の値は下の hooks で渡す。
// 声で送った発言の配送の一行（3 つの言い方。web/voice/delivery.mjs）。入力欄から送った発言の言い方は変えない
const voiceDelivery = createVoiceDelivery({ cancel: (item) => cmd('messageAction', { sessionId: state.current, messageId: item.id, action: 'cancel' }) });
// 送った直後の仮の添付（messageId -> 添付）。本物の添付が届くまで、吹き出しにその場で出す
const provisionalByMessage = new Map();
const mainView = createConversationView({
  role: 'main',
  log, thread, frame: $("logFrame"),
  hooks: {
    // 進行中のターン
    isRunning: () => isRunningHere(),
    stopping: () => stoppingHere(),
    behind: () => behindHere(),
    backgroundCounts: () => backgroundCounts(),
    turnStart: () => turnStartHere(),
    aiMsg: (opts) => aiMsg({ model: state.switched?.turnLive && state.switched.sessionId === state.current ? state.switched.model : undefined, ...opts }),
    onActivity: () => syncWorkEntry(),
    stopComputer: (bundle) => stopComputer(bundle),
    // 履歴の面
    spine: () => spine(),
    placeJunctions: (opts) => placeJunctions(opts),
    paintDelegateStates: () => paintDelegateStates(),
    paintCompactions: () => paintCompactions(),
    syncEdit: () => syncEdit(),
    paintable: (p) => paintable(p),
    updateBranches: (id, messages, opts) => branches.update(id, messages, opts),
    cmd: (command, args, opts) => cmd(command, args, opts),
    select: (id, opts) => select(id, opts),
    finalizing: (on) => nav.finalizing(on),
    systemHistoryNode: (m) => systemHistoryNode(m),
    stripActions: (node) => stripActions(node),
    userMsg: (text, opts) => userMsg(text, opts),
    noteEndpointFailure: (card, result, sessionId) => noteEndpointFailure(card, result, sessionId),
    linkDelegateCard: (card, input, result, ctx) => linkDelegateCard(card, input, result, ctx),
    activeBackendId: () => activeBackendId(),
    subagentToolsOf: (id) => subagentToolsOf(id),
    isBoundaryTool: (name, tools) => isBoundaryTool(name, tools),
    // 会話を開く（mainView.paint）
    setUuid: (m, uuid) => setUuid(m, uuid),
    isEditing: () => chatEdit.active,
    outbox: (id) => outboxes.get(id) ?? [],
    onEvent: (ev, replay) => onEvent(ev, replay),
    batchPaint: (fn) => batchToolMeasurements(() => batchTerminalUpdates(() => batchToolUpdates(() => liveTurn.runningTools.batch(fn)))),
    // 出来事を描く（mainView.apply）
    userRaw: (m) => userRaw(m),
    paintUser: (m, text, presents) => paintUser(m, text, presents),
    paintUserTools: (m) => paintUserTools(m),
    markSentBy: (m, sentBy) => markSentBy(m, sentBy),
    markSentLate: (m, at, planned) => markSentLate(m, at, planned),
    hhmm: (at) => hhmm(at),
    taskNoticeNode: (text, at) => taskNoticeNode(text, at),
    paintInterruptLine: (live) => paintInterruptLine(live),
    turnFailedRow: (ev) => turnFailedRow(ev),
    syncHistory: () => syncHistory(),
    // 主だけの仕事（画面全体の送信待ちの一覧・声の配送・走っている印・既読）
    paintOutbox: () => paintOutbox(),
    // 送信待ちの吹き出しの［再送する］［取り消す］（サーバーの送信待ちへの操作。開いている会話の分）
    messageAction: (messageId, action) => cmd('messageAction', { sessionId: state.current, messageId, action }),
    markFailedMessage: (row, item) => markFailedMessage(row, item),
    voiceDelivery,
    provisionalByMessage,
    onStopping: (ev) => onStopping(ev),
    onTurnOk: () => onTurnOk(),
    onReplyArrived: (ev, replay) => onReplyArrived(ev, replay),
    onTurnSettled: (ev) => onTurnSettled(ev),
    // 主の会話の値
    currentSession: () => state.current,
    isBusy: () => state.busy,
    isLoadingSession: () => state.loadingSession,
    // 発言者のモデル名の引き先。一覧はアカウントごとに違いうる（Mythos など）ので、会話のアカウントがあればその一覧を引く
    backendVocab: (backend, account = '') => cachedVocabFor(backend, account),
  },
});
const { liveTurn, historyPane } = mainView;
const sessionLoads = mainView.loads;
// state の同名の項目は、本文の面の持つ状態へつなぐ（会話を開いている最中の読み込み・開いた直後に送った発言の id）
for (const key of ["displayLoad", "initialMessageId"]) {
  Object.defineProperty(state, key, { get: () => mainView[key], set: (v) => { mainView[key] = v; }, enumerable: true });
}
// state の同名の項目は、部品の持つ状態へつなぐ（読む側は書き換えない）
Object.defineProperty(state, "toolCards", { get: () => liveTurn.toolCards, enumerable: true });
for (const key of ["turnEl", "bundle", "pendingUuid", "endedWithText", "turnClosed", "streamEl", "thinkEl"]) {
  Object.defineProperty(state, key, { get: () => liveTurn[key], set: (v) => { liveTurn[key] = v; }, enumerable: true });
}
const {
  activity, runningTools, ensureTurnEl, openTurnEl, closeBundle, liveBundle, closeTurnEl, settleStrays, resetLiveTurn,
  thinkBox, closeThink, thinkFromText, flushStream, cancelStream, endStream, appendText,
} = liveTurn;
// state の同名の項目は、部品の持つ状態へつなぐ（messages・base・presents・presentBase・earlierCalls）
for (const key of ["messages", "base", "presents", "presentBase", "earlierCalls"]) {
  Object.defineProperty(state, key, { get: () => historyPane[key], set: (v) => { historyPane[key] = v; }, enumerable: true });
}
const {
  clearThread, retainThread, holdReading, paintHistory, historyRow, splitFirstPaint,
  paintedFloor, scheduleBackfill, cancelBackfill, flushBackfill,
  prepareHistoryHeights, maybeLoadOlder, loadOlder, loadAllOlder,
} = historyPane;

const compactNumber = n => `${Math.round(n / 1000)}k`;
const compactTime = at => new Date(at).toLocaleTimeString(uiLang, { hour: '2-digit', minute: '2-digit' });
function canCompactHere() { return Boolean(state.current && capsOf(selectedBackend()).compact && !retiredHere()); }
function closeMeterPop(focus = false) {
  $('contextMeterPop').hidden = true;
  $('contextMeter').setAttribute('aria-expanded', 'false');
  if (focus) $('contextMeter').focus();
}
/** 入力欄の上の帯の左（文脈）が描いたか。右端のバックグラウンドの入口（syncWorkEntry）と合わせて、帯ごと出すか決める */
let contextShown = false;
const stripNarrow = matchMedia('(max-width:480px)');
// 文脈メーターの省略は480px以下。上部の入口の集約はnarrowView（700px以下）に従う。
const phoneView = stripNarrow;
// 帯は列の幅で縮める。右のパネルを開くと広い画面でも列が狭くなり、画面の幅の media query では縮まない。
// 段 0 は広い形、1 は 480px 以下と同じ形（.compact）、2 は棒も外す（.tight）。入り切らなければ 1 段縮め、
// 縮めたときに要った幅を覚えて、列がそこまで広がったら 1 段戻す
let stripLevel = 0;
const stripNeed = [];
const stripIsNarrow = () => stripNarrow.matches || stripLevel > 0;
function fitContextStrip() {
  const strip = $('contextStrip');
  const width = strip.getBoundingClientRect().width;
  if (strip.hidden || !width) return;
  const set = level => {
    stripLevel = level;
    strip.classList.toggle('compact', stripIsNarrow());
    strip.classList.toggle('tight', level > 1);
  };
  // 札が要る幅。押せる範囲の ::before が帯の外へ 2px 出るので、scrollWidth ではなく札の右端で測る
  const need = () => {
    const left = strip.getBoundingClientRect().left;
    let right = 0;
    for (const node of strip.children) if (node.offsetParent) right = Math.max(right, node.getBoundingClientRect().right - left);
    return right;
  };
  const before = stripLevel;
  while (stripLevel > 0 && width >= stripNeed[stripLevel - 1]) set(stripLevel - 1);
  if (stripLevel !== before) paintContextStrip(false);
  while (stripLevel < 2 && need() > width + 0.5) {
    stripNeed[stripLevel] = need();
    set(stripLevel + 1);
    paintContextStrip(false);
  }
}
// 札の中身（使用量・作業の数）が変わって幅が増えたときも測り直す
{
  const fit = new ResizeObserver(() => fitContextStrip());
  for (const id of ['contextStrip', 'contextMeterWrap', 'usageChip', 'workEntry']) fit.observe($(id));
}
function syncStripVisible() {
  const strip = $('contextStrip');
  strip.hidden = (narrowView.matches || !contextShown) && (narrowView.matches || $('usageChip').hidden) && $('workEntry').hidden;
  strip.classList.toggle('compact', stripIsNarrow());
  if (strip.hidden) closeMeterPop();
}
/** 狭い画面（480px 以下）は、メーターを「文脈 ▬ 30% · ◷ 17:57」に縮め、数値と予約のキャンセルはメニューの頭へ移す。圧縮中・失敗はメーターの位置に出す */
function paintContextStrip(fit = true) {
  paintContextStripNow();
  if (fit) fitContextStrip();
}
function paintContextStripNow() {
  document.dispatchEvent(new Event('ply-context-usage'));
  const usage = state.contextWindow;
  const show = Boolean(state.current && (usage || state.compactionAt || state.compactionPhase || state.rebuildPhase));
  contextShown = show;
  const wrap = $('contextMeterWrap'), meter = $('contextMeter'), text = $('contextStripText'), status = $('contextStripStatus');
  if (!show) {
    wrap.hidden = true;
    text.textContent = '';
    for (const node of [...status.children]) if (node !== text) node.remove();
    $('contextStrip').removeAttribute('data-phase');
    syncStripVisible();
    return;
  }
  const narrow = stripIsNarrow();
  const phase = state.rebuildPhase?.phase === 'start' ? 'rebuilding'
    : state.compactionPhase?.phase === 'start' ? 'running' : state.compactionPhase?.phase === 'failed' ? 'failed' : state.compactionAt ? 'scheduled' : null;
  $('contextStrip').dataset.phase = phase ?? '';
  const time = state.compactionAt ? compactTime(state.compactionAt) : '';
  const amounts = usage ? { rate: Math.round(100 * usage.usedTokens / usage.windowTokens), used: compactNumber(usage.usedTokens), window: compactNumber(usage.windowTokens) } : null;
  // メーター: 文脈の使用量が分かるとき。狭い画面は予約だけでも出す（キャンセルの入口になる）。圧縮中・失敗は別の形に替わる
  const showMeter = Boolean((usage || (narrow && phase === 'scheduled')) && !(narrow && (phase === 'running' || phase === 'failed')));
  wrap.hidden = !showMeter;
  if (!showMeter) closeMeterPop();
  if (showMeter) {
    const spoken = [];
    const parts = [];
    let caret = null;
    if (usage) {
      const rate = Math.min(100, Math.max(0, amounts.rate));
      // 入力欄のチップと同じ ▾（composer-controls.mjs の CARET。12px の線画）
      caret = svgEl('svg', { class: 'i caret', viewBox: '0 0 24 24', 'aria-hidden': 'true' }); caret.append(svgEl('path', { d: 'M7 10l5 5 5-5' }));
      const bar = el('span', 'context-meter-bar'); const fill = el('span'); fill.style.width = `${rate}%`; bar.append(fill);
      parts.push(document.createTextNode(t('compaction.context')), bar,
        document.createTextNode(narrow ? t('compaction.meterShort', { rate: amounts.rate }) : t('compaction.meter', amounts)));
      spoken.push(t('compaction.meterLabel', amounts));
    }
    if (phase === 'scheduled') {
      if (narrow) {
        if (usage) parts.push(el('span', 'context-meter-sep', '·'));
        parts.push(el('span', 'context-meter-clock', t('compaction.scheduledShort', { time })));
      }
      spoken.push(t('compaction.scheduledSpoken', { time }));
    }
    spoken.push(t('compaction.openActions'));
    if (caret) parts.push(caret);   // 480px 以下は compaction.css が隠す
    meter.replaceChildren(...parts);
    meter.setAttribute('aria-label', spoken.join(t('compaction.spokenJoin')));
    paintMeterMenu(narrow, amounts, time, phase === 'scheduled');
  }
  // 状態の文（role=status は文だけ。ボタンの名前を状態として読ませない）
  for (const node of [...status.children]) if (node !== text) node.remove();
  const action = (label, run) => { const button = el('button', null, label); button.type = 'button'; button.onclick = run; status.append(button); };
  text.replaceChildren();
  const failed = state.compactionPhase?.phase === 'failed' ? state.compactionPhase : null;
  if (phase === 'rebuilding') {
    text.append(runMark(), t('contextRebuild.running'));
  } else if (phase === 'running') {
    if (narrow) text.append(runMark(), t('compaction.runningShort'));
    else text.append(t('compaction.running'));
  } else if (phase === 'failed') {
    if (narrow) {
      const warn = svgEl('svg', { class: 'i', viewBox: '0 0 24 24', 'aria-hidden': 'true' }); warn.append(svgEl('path', { d: 'M12 4l9 16H3z' }), svgEl('path', { d: 'M12 10v4' }), svgEl('path', { d: 'M12 17h.01' }));
      text.append(warn, t('compaction.failedShort'));
    } else text.append(t('compaction.failed'));
    text.title = failed.reason ?? '';
    if (canCompactHere()) action(t('compaction.retry'), () => requestCompaction());
    if (failed.reason && !narrow) status.append(el('small', null, failed.reason));
  } else if (phase === 'scheduled' && !narrow) {
    text.append(t('compaction.scheduled', { time }));
    action(t('compaction.cancel'), cancelScheduledCompaction);
  }
  if (phase !== 'failed') text.removeAttribute('title');
  syncStripVisible();
}
function cancelScheduledCompaction() { closeMeterPop(); cmd('cancelCompaction', { sessionId: state.current }).catch(showCompactionError); }
/** メーターのメニューの頭（狭い画面だけ）: 数値と予約、予約のキャンセル。開いている間に描き直しても、中身が同じなら触らない */
function paintMeterMenu(narrow, amounts, time, scheduled) {
  const pop = $('contextMeterPop');
  let head = pop.querySelector(':scope > .head');
  let cancel = pop.querySelector(':scope > .meter-cancel');
  if (!narrow) { head?.remove(); cancel?.remove(); return; }
  const headText = [amounts ? t('compaction.menuTokens', amounts) : '', scheduled ? t('compaction.scheduled', { time }) : ''].filter(Boolean).join(' · ');
  if (!head) { head = el('div', 'head wrap'); head.setAttribute('role', 'presentation'); pop.prepend(head); }
  if (head.textContent !== headText) head.textContent = headText;
  head.hidden = !headText;
  const label = scheduled ? t('compaction.cancelAt', { time }) : '';
  if (scheduled) {
    if (!cancel) {
      cancel = el('button', 'li meter-cancel'); cancel.type = 'button'; cancel.setAttribute('role', 'menuitem');
      cancel.onclick = cancelScheduledCompaction;
      head.after(cancel);
    }
    if (cancel.textContent !== label) cancel.textContent = label;
  } else cancel?.remove();
}
stripNarrow.addEventListener('change', () => { paintContextStrip(); paintMoreEntry(); });
function showCompactionError(error) { state.compactionPhase = { phase: 'failed', reason: String(error?.message ?? error) }; paintContextStrip(); }
async function showRowCompactionError(session, error, setting = false) {
  // i18n-dynamic: compaction.settingFailed
  // i18n-dynamic: compaction.otherConversationFailed
  if (state.current !== session.id) {
    try { await select(session.id); } catch { /* Keep the error visible even if this conversation cannot be opened. */ }
  }
  if (state.current === session.id) {
    if (setting) sys(tHtml('compaction.settingFailed', { error: String(error?.message ?? error) }));
    else showCompactionError(error);
  } else {
    sys(tHtml('compaction.otherConversationFailed', { title: sessionLabel(session.id), error: String(error?.message ?? error) }));
  }
}
function requestCompaction() {
  if (!canCompactHere()) return;
  closeMeterPop();
  cmd('compactConversation', { sessionId: state.current }).catch(showCompactionError);
}
function compactionBoundary(entry) {
  const m = el('div', 'm compaction-boundary');
  const line = el('div', 'boundary-line');
  // i18n-dynamic: compaction.done compaction.doneAuto
  line.append(el('strong', null, t(entry.phase === 'failed' ? "compaction.failed" : entry.trigger === 'manual' ? "compaction.done" : "compaction.doneAuto")));
  if (entry.phase === 'complete' && Number.isFinite(entry.beforeTokens) && Number.isFinite(entry.afterTokens))
    line.append(el('span', 'boundary-tokens', t('compaction.tokenChange', { before: compactNumber(entry.beforeTokens), after: compactNumber(entry.afterTokens) })));
  if (entry.phase === 'failed' && canCompactHere()) {
    const retry = el('button', null, t('compaction.retry')); retry.type = 'button'; retry.onclick = requestCompaction; line.append(retry);
  }
  m.append(line);
  if (entry.phase === 'failed' && entry.reason) m.append(el('small', null, entry.reason));
  if (entry.phase === 'complete' && entry.summary) {
    const details = el('details'); details.append(el('summary', null, t('compaction.showSummary')), el('div', 'summary-body', entry.summary)); m.append(details);
  }
  return m;
}
/**
 * 「記録から組み立て直しました」の区切り（ADR 0287）。畳んだときは 1 行、開くと渡した内訳（発言・索引・直近のやりとりの数と
 * ファイル・コマンドの先頭のいくつか）と、「渡した全文を開く」（handoff-<sha>.json。Pleiad の記録の写し）を出す。
 * エージェントが前の会話を受け付けず、記録を新しい会話へ引き継いで送り直した区切り（kind: recover。docs/multi-backend.md §2.8）は、その旨の 1 行にする
 */
function rebuildBoundary(entry) {
  const m = el('div', 'm compaction-boundary rebuild-boundary');
  const line = el('div', 'boundary-line');
  // i18n-dynamic: contextRebuild.
  line.append(el('strong', null, t(entry.phase === 'failed' ? 'contextRebuild.failed' : entry.kind === 'recover' ? 'contextRebuild.recovered' : 'contextRebuild.done')));
  if (entry.phase === 'complete') {
    if (Number.isFinite(entry.beforeTokens) && Number.isFinite(entry.afterTokens))
      line.append(el('span', 'boundary-tokens', t('compaction.tokenChange', { before: compactNumber(entry.beforeTokens), after: compactNumber(entry.afterTokens) })));
    else if (Number.isFinite(entry.afterTokens))
      line.append(el('span', 'boundary-tokens', t('contextRebuild.tokens', { tokens: compactNumber(entry.afterTokens) })));
  }
  m.append(line);
  if (entry.phase === 'failed') {
    if (entry.reason) m.append(el('small', null, entry.reason));
    return m;
  }
  const stats = entry.stats ?? {};
  const details = el('details');
  const rows = el('dl', 'boundary-rows');
  const row = (label, value) => { if (value === null || value === undefined || value === 0) return; rows.append(el('dt', null, label), el('dd', null, value)); };
  const list = (items, count) => { const head = (items ?? []).join(t('contextRebuild.itemJoin')); return count > (items?.length ?? 0) ? `${head}${t('contextRebuild.more', { count: count - items.length })}` : head; };
  row(t('contextRebuild.rows.users'), stats.users);
  row(t('contextRebuild.rows.files'), stats.fileCount ? `${stats.fileCount} · ${list(stats.files, stats.fileCount)}` : 0);
  row(t('contextRebuild.rows.commands'), stats.commandCount ? `${stats.commandCount} · ${list(stats.commands, stats.commandCount)}` : 0);
  row(t('contextRebuild.rows.urls'), stats.urls);
  row(t('contextRebuild.rows.reports'), stats.reports);
  row(t('contextRebuild.rows.presents'), stats.presents);
  row(t('contextRebuild.rows.turns'), stats.turns);
  // 内訳も全文も無い区切り（記録の写しを渡さなかった）は 1 行だけ
  if (!rows.childElementCount && !entry.ref) return m;
  details.append(el('summary', null, t('contextRebuild.show')), rows);
  if (entry.ref) {
    const open = el('button', 'rebuild-open', t('contextRebuild.openFull'));
    open.type = 'button';
    open.onclick = () => filePreview.open({ path: entry.ref, line: null }, open);
    details.append(open);
  }
  m.append(details);
  return m;
}
/** 画面に描く提示。本文が印のままの提示（ADR 0182）には、本文を取る URL が使う会話の id を足す */
function paintable(p) {
  const e = savedEvent(p);
  return p?.lazy ? { ...e, lazy: { ...p.lazy, sessionId: state.current } } : e;
}
function paintCompactions() {
  // 作り直しても、開いていた「要約を表示」は開いたままにする
  const open = new Set();
  for (const old of thread.querySelectorAll('.mw[data-compaction-id]')) {
    if (old.querySelector('details')?.open) open.add(old.dataset.compactionId);
    old.remove();
  }
  // 手前の発言をまだ描いていないとき（窓の手前を読んでいない・手前を足している最中）、描いた最初の発言より前の区切りは描かない
  // （最初の発言の上に出ると、手前の発言が無いのに区切りだけが見える）
  const floor = paintedFloor();
  const messages = [...thread.querySelectorAll('.mw:not([data-compaction-id]):not([data-closed-question])')];
  const byId = new Map();
  for (const message of messages) {
    const uuid = message.querySelector('.m[data-uuid]')?.dataset.uuid;
    if (uuid) byId.set(uuid, message);
  }
  // 量の分からない自動圧縮が続けて起きた分は、最後の 1 つだけ出す（Devin が要求ごとに内部で圧縮する。2026-10-24）
  const tokenlessAuto = e => e?.phase === 'complete' && e.trigger !== 'manual' && !Number.isFinite(e.beforeTokens) && !Number.isFinite(e.afterTokens);
  // 圧縮の区切りは記録の並びのまま、記録からの組み立て直しの区切り（ADR 0287）は時刻で間に挿す
  // （圧縮の記録は一部に実測の時刻が無いものがあり、時刻で並べ替えると順序が逆転する。2026-11-05）
  const rebuildEntries = (state.rebuilds ?? []).slice().sort((a, b) => a.at - b.at);
  const boundaries = [];
  let ri = 0;
  for (const [index, entry] of state.compactions.entries()) {
    while (ri < rebuildEntries.length && Number.isFinite(rebuildEntries[ri].at) && Number.isFinite(entry.at) && rebuildEntries[ri].at <= entry.at)
      boundaries.push({ entry: rebuildEntries[ri++], rebuild: true });
    boundaries.push({ entry, next: state.compactions[index + 1], rebuild: false });
  }
  while (ri < rebuildEntries.length) boundaries.push({ entry: rebuildEntries[ri++], rebuild: true });
  for (const { entry, next, rebuild } of boundaries) {
    if (!['complete', 'failed'].includes(entry.phase)) continue;
    if (!rebuild && tokenlessAuto(entry) && tokenlessAuto(next)) continue;
    const before = byId.get(entry.beforeMessageId);
    const previous = byId.get(entry.afterMessageId);
    // Item order locates boundaries even when every message in a turn has the same timestamp.
    if (floor && (entry.beforeMessageId || entry.afterMessageId)) {
      if ((!before && !previous) || (before === messages[0] && !previous)) continue;
    } else if (floor && Number.isFinite(floor.at) && !(entry.at > floor.at)) continue;
    const row = append(rebuild ? rebuildBoundary(entry) : compactionBoundary(entry), `${rebuild ? 'rebuild' : 'compaction'}:${entry.id}`);
    row.classList.add('compaction-boundary'); row.dataset.compactionId = entry.id;
    if (open.has(entry.id)) { const details = row.querySelector('details'); if (details) details.open = true; }
    const after = before ?? (previous ? messages[messages.indexOf(previous) + 1] : messages.find(message => {
      const at = message.querySelector('.m[data-at]')?.dataset.at;
      return at && Date.parse(at) > entry.at;
    }));
    after?.before(row);
    // 区切りの後ろの AI の発言は、前の発言の続き（見出しを省いた形）にしない。要約の行が間に無くなったので（ADR 0053）
    if (after?.classList.contains('cont')) {
      after.classList.replace('cont', 'node');
      after.querySelector(':scope .m.ai.cont')?.classList.remove('cont');
    }
  }
  paintClosedQuestions();
}

// ---------------------------------------------------------------- 答えられずに閉じた質問（Issue #231）
// 中断・再起動・失敗などで、人が答える前に閉じた質問。閉じた理由と時刻を添えて、閉じた時刻の位置に同じ選択肢で出し直す。
// 「答えを送る」は選んだ答えを発言として送り（入力欄に書きかけがあれば足すだけ）、「もう一度聞く」は同じ質問を出し直すよう頼む。
// 後に人の発言がある（もう続けた）なら、ボタンは出さない
const CLOSED_QUESTION_REASONS = new Set(['user', 'update', 'quit', 'hostAway', 'restart', 'limit', 'auth', 'settings', 'timeout', 'error', 'turnEnded', 'stopped']);
function closedQuestionReason(reason) {
  // i18n-dynamic: chat.closedQuestion.reason
  return t(`chat.closedQuestion.reason.${CLOSED_QUESTION_REASONS.has(reason) ? reason : 'stopped'}`);
}
function acceptClosedQuestions(event) {
  if (event.sessionId !== state.current || !Array.isArray(event.items)) return;
  const ids = new Set(event.items.map(item => item.id));
  state.closedQuestions = [...(state.closedQuestions ?? []).filter(item => !ids.has(item.id)), ...event.items];
  paintClosedQuestions();
}
function paintClosedQuestions() {
  const items = state.closedQuestions ?? [];
  const keep = new Set(items.map(item => item.id));
  for (const row of thread.querySelectorAll('.mw[data-closed-question]')) if (!keep.has(row.dataset.closedQuestion)) row.remove();
  const floor = paintedFloor();
  const userAts = [...thread.querySelectorAll('.m.user[data-at]')].map(node => Date.parse(node.dataset.at)).filter(Number.isFinite);
  for (const item of items) {
    const at = Number(item.at);
    let row = thread.querySelector(`.mw[data-closed-question="${CSS.escape(String(item.id))}"]`);
    if (!row) {
      // 手前の発言をまだ描いていない範囲の質問は描かない（区切りと同じ）
      if (floor && Number.isFinite(floor.at) && !(at > floor.at)) continue;
      const m = questionCard({ id: item.id, questions: item.questions }, null, item);
      if (!m) continue;
      // 中断で「別の場所で処理された」に畳まれた元のカードは、閉じた質問のカードに置き換える
      thread.querySelector(`.mw[data-key="perm:${CSS.escape(String(item.id))}"]`)?.remove();
      row = append(m, `closed-question:${item.id}`);
      row.dataset.closedQuestion = item.id;
      const after = [...thread.querySelectorAll('.mw:not([data-compaction-id]):not([data-closed-question])')].find(message => {
        const when = Date.parse(message.querySelector('.m[data-at]')?.dataset.at ?? '');
        return Number.isFinite(when) && when > at;
      });
      after?.before(row);
    }
    if (userAts.some(when => when > at)) closeQuestionActions(row.querySelector('.m.card'), null);
  }
}
/** 閉じた質問のカードのボタンを下げる（答えを送った・後に発言がある）。note があれば代わりに出す */
function closeQuestionActions(m, note) {
  if (!m || m.dataset.replied) return;
  m.dataset.replied = '1';
  m.closest('.mw')?.classList.add('done');
  m.classList.add('done');
  const card = m.querySelector('.card');
  card?.classList.add('done');
  for (const input of card?.querySelectorAll('button, input') ?? []) input.disabled = true;
  card?.querySelector('.card-actions')?.replaceChildren(...(note ? [el('span', 'res', note)] : []));
}
/** 閉じた質問への答え・聞き直しの頼みを送る。入力欄に書きかけがあれば、消さずに後ろへ足して欄へ戻す */
async function replyToClosedQuestion(m, text) {
  const prompt = $('prompt');
  if (String(prompt.value ?? '').trim()) {
    prompt.value = `${String(prompt.value).replace(/\s+$/, '')}\n\n${text}`;
    fitPrompt();
    prompt.focus();
    const res = m.querySelector('.card-actions .res');
    if (res) res.textContent = t('chat.closedQuestion.filled');
    return;
  }
  prompt.value = text;
  fitPrompt();
  closeQuestionActions(m, t('chat.closedQuestion.sent'));
  await submit();
}
function acceptCompaction(event) {
  if (event.phase === 'start') state.compactionPhase = event;
  else if (event.phase === 'complete' || event.phase === 'failed') {
    state.compactionPhase = event.phase === 'failed' ? event : null;
    const index = state.compactions.findIndex(item => item.id === event.id);
    if (index >= 0) state.compactions[index] = event; else state.compactions.push(event);
    paintCompactions();
  }
  paintContextStrip();
}
/** 記録からの組み立て直しの区切り（contextRebuild イベント。ADR 0287）。ほかの会話の分は捨てる */
function acceptRebuild(event) {
  if (event.sessionId !== state.current) return;
  if (event.phase === 'start') state.rebuildPhase = event;
  else if (event.phase === 'complete' || event.phase === 'failed') {
    state.rebuildPhase = null;
    const index = state.rebuilds.findIndex(item => item.id === event.id);
    if (index >= 0) state.rebuilds[index] = event; else state.rebuilds.push(event);
    paintCompactions();
  }
  paintContextStrip();
}
function paintAutoCompactionSettings() {
  const settings = state.prefs.autoCompaction ?? { enabled: true, minTokens: 150_000, delegatedHeadroom: 100_000 };
  $('autoCompactionEnabled').setAttribute('aria-checked', String(settings.enabled));
  $('autoCompactionMin').value = String(settings.minTokens / 1000);
  $('autoCompactionDelegated').value = String((settings.delegatedHeadroom ?? 100_000) / 1000);
  paintAutoCompactionAgents(settings);
  paintAutoCompactionOff();
}
/**
 * 「会話の区切りで、要約せず記録から組み立て直す」（ADR 0287。すべての会話に効く設定で、記憶とは関係ない）は自動圧縮のページの先頭にある。
 * 入っている間は、放置後の圧縮の面（全体の入切・最小サイズ・エージェントごとの行・決まり）を止まった見た目にして触れなくする
 * （理由は、すぐ上のスイッチの説明に書いてある）。委譲の子の自動圧縮の設定は別の仕組みなので触れるまま
 */
function paintAutoCompactionOff() {
  const off = state.prefs.contextRebuild === true;
  $('contextRebuildEnabled').setAttribute('aria-checked', String(off));
  $('autoCompactionEnabled').disabled = off;
  if (off) $('autoCompactionEnabled').setAttribute('aria-describedby', 'contextRebuildNote');
  else $('autoCompactionEnabled').removeAttribute('aria-describedby');
  $('autoCompactionEnabled').closest('.rm-switch').classList.toggle('off-part', off);
  for (const part of $('autoCompactionPanel').querySelectorAll('.auto-compaction-minimum')) {
    // 委譲の子の枠（delegatedHeadroom）は組み立て直しと関係ないので止めない
    if (part.contains($('autoCompactionDelegated'))) continue;
    part.classList.toggle('off-part', off);
    for (const input of part.querySelectorAll('input')) input.disabled = off;
  }
  const agents = $('autoCompactionAgents').closest('.mp-panel');
  agents.classList.toggle('off-part', off);
  for (const input of agents.querySelectorAll('input,button')) input.disabled = off;
  $('autoCompactionRules').classList.toggle('off-part', off);
}
// 設定 › bot のページ（毎晩の整理。web/memory-settings.mjs。ページの内部名は memory）
let memorySettings = null;

/** 設定 › bot を開く（bot の記憶欄の導線から）。状態は開くたびに読み直す */
function openMemorySettings() {
  onboarding.open('memory');
  memorySettings?.refresh();
}
/**
 * エージェントごとの行。会話を離れた後の自動の圧縮の行を持つエージェント（記述の idleCompaction が自分の id）は入切と待ち時間、
 * 自分で圧縮するエージェント（compact を持たない）は 1 行の注記。並びはエージェントの一覧の順。入力中に作り直さないよう、顔ぶれが変わったときだけ作る
 */
function paintAutoCompactionAgents(settings) {
  const box = $('autoCompactionAgents');
  const own = state.backends.filter((b) => b.idleCompaction === b.id && settings[b.id]);
  const managed = state.backends.filter((b) => !b.capabilities?.compact);
  const key = JSON.stringify([document.documentElement.lang, own.map((b) => b.id), managed.map((b) => b.id)]);
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.replaceChildren(...own.map((b) => {
      const row = el('div', 'auto-compaction-row');
      row.dataset.agent = b.id;
      const sw = el('button', 'cx-sw');
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-label', t('compaction.agentEnabled', { agent: b.label }));
      const delay = el('label', 'rt-number-row');
      const input = el('input');
      Object.assign(input, { type: 'number', min: '1', max: '10080' });
      input.setAttribute('aria-label', t('compaction.agentDelay', { agent: b.label }));
      delay.append(input, ' ', el('span', 'rt-unit', t('compaction.minutes')));
      row.append(el('span', null, b.label), sw, delay);
      return row;
    }), ...managed.map((b) => el('div', 'auto-compaction-managed', t('compaction.agentAutoManaged', { agent: b.label }))));
  }
  for (const row of box.querySelectorAll('.auto-compaction-row')) {
    const value = settings[row.dataset.agent];
    row.querySelector('.cx-sw').setAttribute('aria-checked', String(Boolean(value?.enabled)));
    row.querySelector('input').value = String(value?.delayMinutes ?? '');
  }
}
async function saveAutoCompactionSettings() {
  // 今の設定を土台にする（無効にしていて行を出していないエージェントの行を、既定に戻さない）
  const settings = { ...(state.prefs.autoCompaction ?? {}), enabled: $('autoCompactionEnabled').getAttribute('aria-checked') === 'true',
    minTokens: Number($('autoCompactionMin').value) * 1000,
    delegatedHeadroom: Number($('autoCompactionDelegated').value) * 1000 };
  for (const row of $('autoCompactionAgents').querySelectorAll('.auto-compaction-row')) {
    settings[row.dataset.agent] = { enabled: row.querySelector('.cx-sw').getAttribute('aria-checked') === 'true', delayMinutes: Number(row.querySelector('input').value) };
  }
  try {
    const saved = await cmd('setAutoCompaction', { settings });
    state.prefs.autoCompaction = saved;
    $('autoCompactionError').textContent = '';
    paintAutoCompactionSettings();
  } catch (error) {
    $('autoCompactionError').textContent = t('compaction.saveFailed', { error: error.message });
    paintAutoCompactionSettings();
  }
}

// ---------------------------------------------------------------- 表示の下請け

const escText = (s) => {
  const n = document.createElement("span");
  n.textContent = String(s ?? "");
  return n.innerHTML;
};

const hhmm = (at) => {
  if (!at) return "";
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toTimeString().slice(0, 5);
};

/** 発言の入れ物（本体は web/conversation-view.mjs） */
function wrap(node, key) { return mainView.wrap(node, key); }

const atBottom = () => mainView.atBottom();

/** 末尾へ送り、高さが落ち着くまで末尾に合わせ直す（本体は web/conversation-view.mjs） */
function scrollToEnd() { mainView.scrollToEnd(); }

// 会話の移動（最新へ。docs/design-system.md「会話の移動」）。末尾へ送るのは上の scrollToEnd（実寸の確定を待つ）
let navSession = null;   // 最新へのボタンの新着を数えている会話。替わったら数え直す（paintSession）
const navNarrow = matchMedia("(max-width:700px)");
const nav = createConversationNav({ frame: $("logFrame"), log, thread, scrollToEnd, isRunning: () => isRunningHere(), narrow: navNarrow });
createConversationRail({ frame: $("logFrame"), log, thread, nav, narrow: navNarrow });

// 入力欄は履歴の下端に重ねる（ADR 0266）。その高さを --composer-h に入れて、#log の末尾の余白・最新へ・末尾の判定を上げる。
// 字の欄が伸びる・添付の札・帯の出入りで高さが変わる。末尾にいたら、伸びた分だけ末尾に合わせ直す（最後の行を入力欄の後ろに隠さない）
{
  const frame = $("logFrame"), composer = $("composer");
  let height = -1;
  new ResizeObserver(() => {
    const next = Math.ceil(composer.offsetHeight);
    if (next === height) return;
    const stick = atBottom();
    height = next;
    frame.style.setProperty("--composer-h", `${next}px`);
    nav.setBottomInset(next);
    if (stick) log.scrollTop = log.scrollHeight;
  }).observe(composer);
}

/** 筋の末尾に置く（本体は web/conversation-view.mjs） */
function place(w) { mainView.place(w); }

function append(node, key) { return mainView.append(node, key); }

/** 出来事の一行。筋の節は持たない。html はこちらで組み立てた文字列だけ（中身は escText 済み） */
function sys(html, { mount = true } = {}) {
  const m = el("div", "m sys");
  m.innerHTML = html;
  if (mount) append(m);
  return m;
}

/**
 * 操作の失敗・知らせは会話の流れに入れない（ADR 0067）。会話の中の出来事の行（sys）は、その会話のターンの失敗・履歴を読めない・
 * 圧縮と接続の問題のように、会話そのものの出来事だけにする。
 * 脇の行・メニューからの操作は脇の帯（side.showUndo。失敗は再試行の無い形）へ、入力欄・メッセージ・タイトルからの操作は入力欄の上のエラー行（#settingsError）へ、
 * ログインの時間切れ・失敗はそのエージェントのカードの中（state.authNote）へ出す
 */
const sideNote = (text, { failed = true } = {}) => side.showUndo(text, null, { retry: failed });
const composerError = (text) => { $("settingsError").textContent = text; };

/**
 * 訳文を sys() に渡す HTML にする。訳文も差し込みの値もエスケープし、bold に挙げた差し込みだけ <b> で包む。
 * 訳文と HTML を混ぜないため、差し込みは印に置き換えて訳してから、エスケープした値に戻す
 */
function tHtml(key, params = {}, bold = []) {
  const slots = [];
  const opts = {};
  for (const [k, v] of Object.entries(params)) {
    if (k === "count") { opts.count = v; continue; }   // 複数形の選択に使う数。数字だけなのでそのまま
    opts[k] = `\u{E000}${slots.length}\u{E001}`;
    slots.push(bold.includes(k) ? `<b>${escText(v)}</b>` : escText(v));
  }
  return escText(t(key, opts)).replace(/\u{E000}(\d+)\u{E001}/gu, (_, i) => slots[Number(i)]);
}
/** sys(html.t('キー', 差し込み, 太字にする差し込み))。.t の形にしておくと tests/lint-i18n.mjs がキーを拾う */
const html = { t: tHtml };

/** markedHead() に渡す訳文の差し込み。{{mark}} の位置を示す */
const MARK = "\u{E000}";
/**
 * 見出しの一語だけを差し色にする（承認・質問のカード。docs/design-system.md の差し色）。
 * text は t(キー, { mark: MARK }) の結果。{{mark}} の位置に差し色の語 mark を置き、前後の文は差し色にしない
 */
function markedHead(text, mark) {
  const [before = "", after = ""] = text.split(MARK);
  return [
    ...(before ? [el("span", "card-kind-rest", before)] : []),
    el("span", "card-kind", mark),
    ...(after ? [el("span", "card-kind-rest", after)] : []),
  ];
}

function spine() {
  const svg = svgEl("svg", { class: "spine", "aria-hidden": "true" });
  svg.append(svgEl("path", { d: "M20,0 L20,0" }));
  return svg;
}


// ---------------------------------------------------------------- 発言

// 発言の操作（10）。発言者の行のコピーと ⋯、⋯ と右クリック（タッチは長押し）が開く同じメニュー、キーボード（Shift+F10・メニューキー）。
// コピーは自分の発言なら原文、エージェントの返答なら次の自分の発言までの本文の Markdown（ツールは含めない）。
// 「ここから分岐」は、返答では ⋯ からその返答の終わりから、続きの発言を右クリックしたときはその発言から。

/** 発言者の行の操作を付ける（コピー・⋯）。ボタンは whoLine が置いてある。読むだけの筋（委譲の詳細）では、システム側の行だけ stripActions で外す（人の発言と返答は本体と同じ操作を持つ） */
function wireActions(m) {
  const who = m.querySelector(':scope > .who');
  const copy = who?.querySelector('.who-copy'), more = who?.querySelector('.who-more');
  if (copy) copy.onclick = (e) => { e.stopPropagation(); copyToClipboard(messageCopyText(m), copy); };
  if (more) more.onclick = (e) => { e.stopPropagation(); openMessageMenu({ m, part: false }, { via: more }); };
}

/** 読むだけの筋（委譲の詳細）の発言から、操作を外す */
function stripActions(m) {
  const who = m.querySelector(':scope > .who');
  who?.querySelectorAll('.who-btn').forEach(b => b.remove());
  who?.classList.remove('acts');
  return m;
}

/** 返答の頭（見出しの行のある発言）。続きの発言から前へ辿る */
function replyHead(m) {
  if (!m.classList.contains('cont')) return m;
  for (let w = m.closest('.mw')?.previousElementSibling; w; w = w.previousElementSibling) {
    const x = w.querySelector?.(':scope .m.ai');
    if (x && !x.classList.contains('cont')) return x;
    if (w.querySelector?.(':scope .m.user:not(.cmd)')) break;
  }
  return m;
}

/** 返答（頭から、次の自分の発言・次の返答の前まで）の発言 */
function replyMessages(head) {
  const out = [head];
  for (let w = head.closest('.mw')?.nextElementSibling; w; w = w.nextElementSibling) {
    const x = w.querySelector?.(':scope .m[data-role]');
    if (!x) continue;
    if (x.dataset.role === 'user' && !x.classList.contains('cmd')) break;
    if (x.classList.contains('ai')) { if (!x.classList.contains('cont')) break; out.push(x); }
  }
  return out;
}

/** コピーする字。自分の発言は原文、返答は本文の Markdown をつなげたもの（ツール・考え中は含めない） */
function messageCopyText(m) {
  if (m.dataset.role === 'user') return m.classList.contains('cmd') ? (m.commandText?.() ?? '') : userRaw(m);
  return replyMessages(replyHead(m))
    .flatMap(x => [...x.querySelectorAll(':scope > .body')].map(b => b.dataset.raw ?? b.textContent ?? ''))
    .filter(Boolean).join('\n\n');
}

/** ⋯ から返答の終わりへ分岐するときの発言。uuid のある最後の発言（走っている最中の末尾は uuid がまだ無い） */
function forkAtReplyEnd(head) {
  return replyMessages(head).reverse().find(x => x.dataset.uuid) ?? null;
}

/** 発言（data.messages[index]）に人が付けた添付を、入力欄の添付の形にする（再送信・↑ の呼び出し） */
function messageAttachments(data, index) {
  return (data.presents ?? []).filter(p => attachmentMessageIndex(data.messages, p) === index)
    // 名前は captionParams.name（新しい記録）。無い過去の記録は保存された見出し「添付: 名前」から取る
    .map(p => ({ path: p.path, name: p.captionParams?.name || p.caption?.replace(/^添付:\s*/, '') || p.path.split(/[\\/]/).at(-1),
      mime: p.mime ?? /^data:([^;,]+)/.exec(p.dataUri ?? '')?.[1] ?? '', kind: p.kind, dataUri: p.dataUri,
      // 出どころと大きさも引き継ぐ（入力欄の一覧が出す）
      ...(p.origin === 'host' || p.origin === 'device' ? { from: p.origin } : {}), ...(Number.isFinite(p.size) ? { size: p.size } : {}) }));
}

/**
 * 発言の「編集して再送信」「再送信」。基本は同じ会話の中で送り直す（後ろの発言は消える。ADR 0102）。
 * 編集は、いつもの入力欄に元の本文と添付を入れて「編集中」にする（chatEdit。送り直すと消えるものは入力欄の上の帯に出る）。
 * 後ろに消えるものがある再送信も同じ形で、［送り直す］へフォーカスを置く。何も消えない再送信はすぐ送り直す
 */
async function resendFrom(m, edit) {
  if (state.busy || m.dataset.resending || rewindingNow === state.current || chatEdit.sending) return;
  const source = state.current;
  m.dataset.resending = '1';
  try {
    const data = await cmd('loadSession', { sessionId: source });
    if (state.current !== source || !m.isConnected || state.busy) return;
    const index = data.messages.findIndex(row => row.uuid === m.dataset.uuid);
    if (index < 0) throw new Error(t('chat.message.notSaved'));
    const attached = messageAttachments(data, index);
    // 印（[添付] / [Attachment]）は本文の位置のまま入力欄へ戻す。文中の位置を保つ（編集で印を消した添付は送らない。resendPayload）
    const content = { text: data.messages[index].text ?? '', attached };
    // 委譲された作業の会話は同じ会話では送り直せない（サーバーも断る）。分岐して送るだけにする
    const forkOnly = Boolean(state.sessions.find(x => x.id === source)?.delegation);
    const tail = tailInfo(data.messages, index, { running: isRunningHere(), forkOnly });
    // 何も消えない再送信は、確かめずにすぐ送り直す
    if (!edit && !tail.any && !forkOnly) { void rewindSend({ m, source, tail, text: content.text, attached }); return; }
    chatEdit.begin({ id: m.dataset.uuid, time: m.querySelector(':scope > .who .when')?.textContent ?? '', tail }, content, { focus: edit ? 'text' : 'send' });
  } catch (e) { composerError(t('chat.message.resendPrepareFailed', { error: e.message })); }
  finally { delete m.dataset.resending; }
}

/**
 * 発言のメニューを開く。hit.m は触れた発言、hit.part は続きの発言（見出しの行が無い）を右クリックしたとき。
 * at: { via } ⋯ のボタンの下に右を揃えて出す / { x, y } 押した位置 / { key: true } キーボード（⋯ の下）
 */
function openMessageMenu({ m, part = false }, at = {}) {
  const head = replyHead(m);
  const owner = part ? head : m;
  const more = (part ? head : m).querySelector(':scope > .who .who-more');
  const user = m.dataset.role === 'user';
  const kind = user ? (m.classList.contains('cmd') ? 'cmd' : 'user') : 'ai';
  const target = kind === 'ai' && !part ? forkAtReplyEnd(m) : (m.dataset.uuid ? m : null);
  const canFork = Boolean(target) && capsOf(activeBackendId()).fork !== false;
  const command = kind === 'cmd' ? m.shellCommand?.() : null;
  const plan = messageMenuPlan({ kind, part, canFork, shell: Boolean(command), source: kind === 'user', editable: Boolean(m.dataset.uuid), ...(m.closest('#workBody') ? CHILD_MENU : {}) });
  const busy = state.busy || Boolean(retiredHere());
  const run = {
    copy: () => copyToClipboard(messageCopyText(m), owner.querySelector(':scope > .who .who-copy')),
    toComposer: () => copyShellToComposer(command),
    fork: () => forkFrom(target, { pending: more }),
    edit: () => resendFrom(m, true),
    resend: () => resendFrom(m, false),
    source: () => openSourceDialog({ text: userRaw(m), at: m.querySelector(':scope > .who .when')?.textContent ?? '', opener: more }),
    report: reportAiContent,
  };
  const items = plan.map(p => (p.sep ? { sep: true } : { label: p.label, disabled: busy && ['fork', 'edit', 'resend'].includes(p.key), onClick: run[p.key] }));
  // ホバーが無い端末は、時刻を出す手段が押すことしか無いので、メニューの先頭に置く
  const when = m.querySelector(':scope > .who .when')?.textContent ?? '';
  const title = hoverless() && when
    ? (user ? t('chat.message.sentAt', { time: when }) : `${when} · ${m.querySelector(':scope > .who > span:not(.row-be):not(.when)')?.textContent ?? ''}`)
    : undefined;
  let x = at.x, y = at.y, alignRight = false;
  if (at.via || at.key || (!x && !y)) {
    const r = (more ?? m).getBoundingClientRect();
    x = more ? r.right : r.left + 8; y = r.bottom + 4; alignRight = Boolean(more);
  }
  owner.classList.add('menu-open');
  more?.setAttribute('aria-expanded', 'true');
  showMenu(x, y, items, title, { alignRight, onClose: () => {
    owner.classList.remove('menu-open');
    more?.setAttribute('aria-expanded', 'false');
  } });
}

setupMessageMenu(thread, {
  resolve: (target) => {
    const m = target.closest('.m[data-role]');
    if (!m) return null;
    return { m, part: m.classList.contains('ai') && m.classList.contains('cont') };
  },
  open: (hit, at) => openMessageMenu(hit, at),
});
// 作業のダイアログの子の会話の発言も、同じメニュー（項目は CHILD_MENU で絞る）
setupMessageMenu($('workBody'), {
  resolve: (target) => {
    const m = target.closest('.m[data-role]');
    if (!m) return null;
    return { m, part: m.classList.contains('ai') && m.classList.contains('cont') };
  },
  open: (hit, at) => openMessageMenu(hit, at),
});
// 同じ会話で送り直している間の会話（サーバーの rewind イベントで自分の画面を二重に読み直さない）
let rewindingNow = null;

/** 送り直す発言の後ろの行（送り直すと消える範囲） */
function rowsAfter(m) {
  const rows = [];
  for (let w = m.closest('.mw')?.nextElementSibling; w; w = w.nextElementSibling) if (!w.classList.contains('spine')) rows.push(w);
  return rows;
}

/** 送り直す本文と添付（入力欄の送信と同じ決め方: 文中に印の無い添付だけ末尾に印を足す） */
function resendPayload(text, attached, sessionId) {
  const agentLang = state.sessions.find(s => s.id === sessionId)?.agentLocale ?? uiLang;
  const marked = new Set(String(text).split(/\r?\n/).map(line => ATTACHMENT_LINE.exec(line.trim())?.[1]).filter(Boolean).map(normalizeAttachmentPath));
  const unmarked = attached.filter(a => !marked.has(normalizeAttachmentPath(a.path)));
  return {
    prompt: [text.trim(), unmarked.map(a => attachmentLine(agentLang, a.path)).join(NL)].filter(Boolean).join(NL + NL),
    attachments: attached.map(a => ({ path: a.path, name: a.name, mime: a.mime ?? '' })),
  };
}

/**
 * 同じ会話の中で送り直す（sendMessage の rewind）。消える範囲は先に畳み、サーバーが巻き戻して送り終えたら履歴を読み直して
 * 消えた発言を片付け、新しい発言の吹き出しを置く（会話は切り替えない）。送れなかったら畳んだ範囲を戻して理由を出す。成功したら true。
 * 押した時点の実行中の判定は、帯を開いたときのものではなく今のもの（開いたあとに走り出していたら、入力欄の帯を作り直して、もう一度押してもらう）。
 * 実行中かは送り直す会話（source）で見る（画面がいま開いている会話ではない）。止めてよいかは、押した時に見せた帯（tail.running）で決める。
 * 送る中身と設定は押した時に決め、巻き戻しと受け付けはサーバーの 1 つの操作（sendMessage の rewind）。設定を添えたら保存は待たない（ADR 0347）。
 * 巻き戻しは済んで受け付けだけが失敗したときは、rewind を外して同じ messageId で送り直す（起点の発言はもう無いので、巻き戻し直せない）
 */
async function rewindSend({ m, source, tail, text, attached, editing = false, after = null }) {
  if (state.runningIds.has(source) && !tail.running) {
    const next = { ...tail, running: true, any: true };
    if (editing) chatEdit.setTail(next);
    return false;
  }
  const { prompt, attachments } = resendPayload(text, attached, source);
  const messageId = randomId();
  const doomed = rowsAfter(m);
  for (const w of doomed) w.classList.add('leaving');
  if (attached.length) provisionalByMessage.set(messageId, attached.map(provisionalPresent));
  rewindingNow = source;
  // 設定は押した時の入力欄のもの（送り直す会話を開いているときだけ。メインの送信と同じ settings）。開いていなければ会話の保存済みの設定で届ける
  const captured = state.current === source ? captureSendSettings() : null;
  const settings = typeof captured?.worktreePending === 'boolean' ? captured : null;
  const request = { sessionId: source, messageId, prompt, ...(settings ? { settings } : {}), ...(attachments.length ? { attachments } : {}) };
  const done = async () => {
    $('settingsError').textContent = '';
    announce(tail.users > 0 ? t('chat.resend.doneUsers', { count: tail.users }) : tail.saved > 0 ? t('chat.resend.doneReplies') : t('chat.resend.done'));
    // 履歴を読み直す。同じ先頭の行は残し、巻き戻した所から後ろだけ描き替える（消えた発言と新しい発言）
    if (state.current === source) await select(source, { reload: true });
    // 読み直せなかったときに、畳んだ行が隠れたまま残らないように（高さ 0・不透明度 0 のまま）
    for (const w of doomed) if (w.isConnected) w.remove();
    // 呼び手の後始末（ログインし直して自動で送ったときの「送りました」の行。resendFailedTurn）
    if (state.current === source) after?.();
    return true;
  };
  try {
    if (!settings) {
      await settingsWrites.get(source)?.catch(() => {});
      await modeWrites.get(source);
    }
    await cmd('sendMessage', { ...request, rewind: { beforeMessageId: m.dataset.uuid, ...(tail.running ? { stopRunning: true } : {}) } });
    return await done();
  } catch (e) {
    for (const w of doomed) w.classList.remove('leaving');
    // サーバーの見立ては「実行中」だった（開いたあとに走り出した）。帯を作り直して、もう一度押してもらう
    if (e.code === 'SESSION_RUNNING' && !tail.running && editing) chatEdit.setTail({ ...tail, running: true, any: true });
    composerError(t('chat.resend.failed', { error: e.message }));
    const data = await cmd('loadSession', { sessionId: source }).catch(() => null);
    const uuids = list => (list ?? []).map(x => x.uuid).join();
    if (data && state.current === source && uuids(data.messages?.slice(state.base)) !== uuids(state.messages)) {
      // 巻き戻しは済んでいる（受け付けだけが失敗した）。同じ本文を、巻き戻さずに同じ messageId で送る
      try {
        await cmd('sendMessage', request);
        return await done();
      } catch (retry) {
        provisionalByMessage.delete(messageId);
        const copied = await writeClipboard(prompt);
        composerError(copied ? t('chat.resend.failedCopied', { error: retry.message }) : t('chat.resend.failed', { error: retry.message }));
        select(source, { reload: true }).catch(() => {});
        return false;
      }
    }
    provisionalByMessage.delete(messageId);
    return false;
  } finally { rewindingNow = null; }
}

// ---- 入力欄の「編集中」の持ち分（chatEdit の host。web/composer/edit-mode.mjs）
/** 元の発言の行 */
function editRow(id) {
  return [...thread.querySelectorAll('.m[data-uuid]')].find(x => x.dataset.uuid === id) ?? null;
}
/** 履歴から見た元の発言と、送り直すと消えるものの見立て。無ければ null */
function editTarget(id) {
  if (!state.current) return null;
  const local = state.messages.findIndex(x => x.uuid === id);
  if (local < 0) return null;
  const forkOnly = Boolean(state.sessions.find(x => x.id === state.current)?.delegation);
  return { index: state.base + local, tail: tailInfo(state.messages, local, { running: isRunningHere(), forkOnly }) };
}
const editRead = () => ({ text: shellComposer.draftText(), attached: orderedAttachments(), editing: shellComposer.active ? undefined : composerEditor.snapshotEditing() });
function editWrite({ text, attached, editing }) {
  shellComposer.reset();
  state.attached = attached.slice();
  chatAttach.dropFailed();
  composerEditor.restoreDraft(text, editing);
  fitPrompt();
  renderAttached();
}
function editTakeExtra() {
  const at = armedSends.get(state.current);
  if (at === undefined) return undefined;
  armedSends.delete(state.current);
  paintArmed();
  return at;
}
function editPutExtra(at) {
  if (state.current) armedSends.set(state.current, at);
  paintArmed();
}
let editObserver = null;
/** 元の発言に「編集中」の札を付け、消える範囲の行を薄くする。帯を開いたあとに（走っている返答などで）増える行にも付ける */
function editDecorate(id, on, tail) {
  editObserver?.disconnect();
  editObserver = null;
  for (const w of thread.querySelectorAll('.mw.doomed')) w.classList.remove('doomed');
  for (const x of thread.querySelectorAll('.editing-tag')) x.remove();
  for (const x of thread.querySelectorAll('.edit-src')) x.classList.remove('edit-src');
  if (!on) return;
  const m = editRow(id);
  if (!m) return;
  m.classList.add('edit-src');
  const tag = el('span', 'editing-tag');
  tag.append(penGlyph(), t('chat.resend.tag'));
  const name = m.querySelector(':scope > .who > span:not(.row-be):not(.when)');
  (name ?? m.querySelector(':scope > .who'))?.after(tag);
  if (!tail?.any || tail.forkOnly) return;
  for (const w of rowsAfter(m)) w.classList.add('doomed');
  const mw = m.closest('.mw');
  if (typeof MutationObserver !== 'function' || !mw) return;
  editObserver = new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType === 1 && node.classList.contains('mw') && (mw.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) node.classList.add('doomed');
    }
  });
  editObserver.observe(thread, { childList: true });
}
function editLocate(id) {
  const m = editRow(id);
  const row = m?.closest('.mw');
  if (m && row) nav.scrollToRow(row, 90, () => flashMessage(m));
}
/** 送れない理由（設定の保存待ち・送っている途中の添付）があれば、理由を出して true */
function editBlocked() {
  if (composerWait.held) { composerWait.point(); return true; }
  const reason = uploadBlockReason();
  if (reason) { notify(reason); flashAttachEntry(); return true; }
  return false;
}
async function editSend({ id, text, attached, tail }) {
  if (editBlocked()) return false;
  const m = editRow(id);
  if (!m) { chatEdit.targetLost(); return false; }
  return rewindSend({ m, source: state.current, tail, text, attached, editing: true });
}
async function editBranch({ id, text, attached }) {
  if (editBlocked()) return false;
  const m = editRow(id);
  const found = editTarget(id);
  if (!m || !found) { chatEdit.targetLost(); return false; }
  const source = state.current;
  const stash = chatEdit.stashed();
  const made = await forkFrom(m, { draft: { text, attached, editing: composerEditor.snapshotEditing(), index: found.index } });
  // 分岐の先へ移ったなら、元の会話の下書きは編集前の書きかけに戻す（直した内容は分岐の先へ渡った）。移れなかったら（理由は forkFrom が出した）開いたまま。
  // 分岐の先へ送れたのに移れなかったときは、編集を終える（開いたままだと、同じ内容をもう一度送れてしまう）
  if (state.current === source) return Boolean(made?.sent);
  persistDraft(source, { text: stash?.text ?? '', attached: stash?.attached ?? [], editing: stash?.editing, version: 2, dirty: true }).catch(() => {});
  if (stash?.extra !== undefined) armedSends.set(source, stash.extra);
  announce(t('chat.resend.doneBranch'));
  return false;
}
/** 履歴を描き直したあと: 元の発言がまだあれば札と薄めを付け直し、無ければ編集をやめる（送っている間は rewindSend が読み直すので触らない） */
function syncEdit() {
  if (!chatEdit.active || chatEdit.sending) return;
  const found = editTarget(chatEdit.id);
  if (!found) { chatEdit.targetLost(); return; }
  chatEdit.setTail(found.tail);
}
/** 走り出した・止まったとき、帯の「走っている返答は止まる」とボタンの名前だけを合わせる */
function syncEditTail() {
  const tail = chatEdit.tail;
  if (!tail || chatEdit.sending) return;
  const running = isRunningHere();
  if (running === tail.running) return;
  chatEdit.setTail({ ...tail, running, any: tail.saved > 0 || running });
}

function setUuid(m, uuid) {
  if (!uuid) return;
  m.dataset.uuid = uuid;   // ⋯ のメニューの「ここから分岐」は、uuid が分かった発言だけに出る（openMessageMenu）
}

/**
 * 発言者の行。「[ロゴ] 名前 …… 時刻」。ロゴ（エージェントの発言だけ。「あなた」には付けない）は名前の左に置き、読み上げには出さない。
 * 時刻は触れている・焦点がある間だけ見える（style.css。場所は取ったままなので並びは動かない）。右端の操作の列（24px）は ⋯、
 * 時刻の左にコピー（actions: false は操作を持たない行。wireActions が押したときの動きを付ける）
 */
function whoLine(who, at, { backend, account = '', actions = true, model = '' } = {}) {
  const w = el("div", "who");
  if (backend) {
    const logo = backendLogo(backend, who);
    logo.removeAttribute("title");
    logo.setAttribute("aria-hidden", "true");
    w.append(logo);
  }
  w.append(el("span", null, who));
  // 選んだモデルと違うモデルが書いた返答は、名前の後ろにそのモデルを弱い字で添える（「Claude Code · Opus 4.8」）
  if (model) w.append(el("span", "who-model", `· ${modelDisplayName(cachedVocabFor(backend ?? activeBackendId(), account)?.models ?? state.models ?? {}, model)}`));
  if (actions) {
    const { copy, more } = actionButtons();
    w.classList.add("acts");
    w.append(copy, el("span", "when", hhmm(at)), more);
  } else w.append(el("span", "when", hhmm(at)));
  return w;
}

/**
 * 自分の発言。本文は Markdown で描き、この発言に結び付いた添付（presents。human の present）は本文の印の位置に置く
 * （web/user-message.mjs、ADR 0059）。markdown: false は今までの平文（委譲の子の会話を読む面）
 */
function userMsg(text, { uuid, at, presents = [], markdown = true, scheduledFor, sentBy = null } = {}) {
  const m = el("div", "m user");
  m.dataset.role = "user";
  if (at) m.dataset.at = at;
  m.append(whoLine(t("chat.message.you"), at));
  if (sentBy) markSentBy(m, sentBy);
  const body = el("div", "body");
  m.append(body);
  wireActions(m);
  paintUser(m, text, presents, { markdown });
  setUuid(m, uuid);
  if (scheduledFor) markSentLate(m, at, scheduledFor);
  return m;
}

/**
 * 別の会話の AI が送った発言（sessions.send。ADR 0104）。見出しの「あなた」に「<送り手> があなたの代わりに送信」を添え、送った会話を開けるようにする
 * （`!` の行の「{agent} に渡した」と同じ並び）。送り手は bot の名前（name）、無ければ送った会話の題
 */
function markSentBy(m, sentBy) {
  const who = m.querySelector(':scope > .who');
  if (!who || who.querySelector('.sent-by')) return;
  const sender = (sentBy.name ? [sentBy.icon, sentBy.name].filter(Boolean).join(' ') : '') || (sentBy.title ? t('chat.message.sentByConversation', { title: sentBy.title }) : t('chat.message.sentByAnother'));
  m.classList.add('relayed');
  who.firstChild.append(' · ', el('span', 'handed sent-by', t('chat.message.sentBy', { sender })));
  if (!sentBy.sessionId) return;
  const open = el('button', 'who-act', t('chat.message.openSender'));
  open.type = 'button';
  open.title = t('chat.message.openSenderTitle');
  open.onclick = (e) => { e.stopPropagation(); openConversation(sentBy.sessionId); };
  who.firstChild.append(open);
}

/** 送信予定の時刻に遅れて送った発言の下の一言「9:00 の予定を 9:32 に送りました」。時刻どおり（2 分以内）なら出さない */
const LATE_NOTE_MS = 2 * 60_000;
function markSentLate(m, at, planned) {
  m.querySelector(':scope > .sent-late')?.remove();
  const sent = Date.parse(at ?? '');
  if (!Number.isFinite(sent) || !Number.isFinite(planned) || sent - planned < LATE_NOTE_MS) return;
  const note = el('div', 'sent-late', t('schedule.late', { planned: whenText(planned, sent), sent: timeText(sent) }));
  m.querySelector(':scope > .body')?.after(note);
}

/** 発言の原文。描画は原文から作り直せるよう、吹き出しが持つ（履歴との突き合わせ・添付の突き合わせもこれを読む） */
const userRaw = (m) => m.querySelector(":scope > .body")?.dataset.raw ?? m.querySelector(":scope > .body")?.textContent ?? "";

/** 発言の本文と、その下の行（添付 N 件・原文）を描く。m.attached は結び付いた添付 */
function paintUser(m, text, presents = [], { markdown = m.querySelector(":scope > .body")?.classList.contains("md-user") ?? true } = {}) {
  const body = m.querySelector(":scope > .body");
  m.attached = presents;
  paintUserBody(body, text, presents, { markdown });
  if (markdown) paintUserTools(m);
  else m.querySelector(":scope > .msg-tools")?.remove();
}

/** 発言の下の「📎 N ▾」。結び付いた添付（m.attached）から作り直す（本文は触らない） */
function paintUserTools(m) {
  m.querySelector(":scope > .msg-tools")?.remove();
  const tools = userTools({ presents: m.attached ?? [],
    openItem: (item, present) => {
      const src = present && attachmentImageSrc(present);
      if (src) openLightbox(src, item.name, item.path);
      else if (item.path) filePreview.open({ path: item.path, line: null }, null);
    },
    copyPath: (path) => copyPathText(path) });
  if (tools) m.querySelector(":scope > .body")?.after(tools);
}

/**
 * 送った直後の吹き出しに渡す仮の添付（入力欄の添付から。web/attachment-frame.mjs）。パスの字を出さず、画像は枠から始める。
 * 後から同じパスの present が届いたら、描き直さずに中身だけ差し替える（present のハンドラ）
 */
const provisionalPresent = (a) => ({ by: 'human', provisional: true, kind: a.kind === 'image' ? 'image' : 'file', path: a.path,
  captionParams: { name: a.name }, mime: a.mime ?? '',
  ...(a.from === 'host' || a.from === 'device' ? { origin: a.from } : {}), ...(Number.isFinite(a.size) ? { size: a.size } : {}),
  ...(a.width > 0 && a.height > 0 ? { width: a.width, height: a.height } : {}) });
/** 送ってから吹き出しができるまでの仮の添付（messageId で引く。行を作るときに 1 度だけ使う） */

/**
 * Pleiad の完了通知の 1 行。「✓（失敗は ✕）・委譲先のロゴ・依頼の題 …… 届いた時刻」の並びで、字は出さない（委譲のカードと同じ並び。ADR 0067）。
 * 「委譲の結果（完了）」は読み上げ名と title、委譲先の名前はロゴの title が持つ。時刻は触れたときだけ。子の会話へは矢印のアイコン。
 * 開くと結果の本文だけで、エージェントに渡した全文は奥の折りたたみ。読めない形（まとめ通知・古い形）や本文が無いときは、従来の「再開しました」の 1 行
 */
function taskNoticeNode(text, at = '') {
  // 設定と操作の承認結果（ADR 0088）は、開ける 1 行にする
  const settings = parseSettingNotices(text);
  if (settings.length > 1) return sysFold(settings.every((n) => n.kind === 'setting')
    ? t('chat.sys.settingResults', { count: settings.length }) : t('chat.sys.opResults', { count: settings.length }), text, at);
  // i18n-dynamic: chat.sys.settingState.
  // i18n-dynamic: chat.sys.opState.
  if (settings.length) {
    const n = settings[0];
    const state = n.kind === 'setting' ? t(`chat.sys.settingState.${n.outcome}`)
      : n.outcome === 'allowed' ? t(`chat.sys.opState.${n.words}.allowed`, { defaultValue: t('chat.sys.opState.op.allowed') })
        : n.outcome === 'failed' ? t(`chat.opApproval.${n.words}.failed`, { defaultValue: t('chat.opApproval.op.failed') })
          : t(`chat.sys.opState.${n.outcome}`);
    return sysFold(n.kind === 'setting' ? t('chat.sys.settingResult', { state }) : t('chat.sys.opResult', { state }), text, at);
  }
  const notice = parseTaskNotice(text);
  if (!notice) return text ? sysFold(t('chat.sys.taskResumed'), text, at) : el('div', 'm sys', t('chat.sys.taskResumed'));
  const task = taskById(notice.taskId);
  const first = notice.task.split(/\r?\n/).find(Boolean) ?? '';
  const title = task ? backgroundTitle(task) : [...first].slice(0, 40).join('');
  const backend = task?.backend || notice.backend;
  const failed = notice.status === 'failed';
  const resultName = t('chat.sys.taskResultState', { state: TASK_STATUS[notice.status] ?? notice.status });
  const mark = stillMark(notice.status === 'completed' ? 'done' : failed ? 'fail' : 'stop', resultName);
  const m = el('div', 'm sys task-notice' + (failed ? ' failed' : ''));
  const d = el('details', 'sys-fold');
  const s = el('summary');
  s.setAttribute('aria-label', `${resultName}: ${title}`);
  const verb = el('span', 'tn-verb');
  verb.append(mark);
  const res = el('span', 'tn-res');
  res.append(el('span', 'tc-go-slot'));   // 行の外に重ねた矢印（.tc-go）の場所
  if (at) res.append(el('span', 't', at));
  const logo = backend ? routingLogo(backend) : null;
  logo?.setAttribute('aria-hidden', 'true');
  s.append(verb, ...(logo ? [logo] : []), el('span', 'tn-title', title), res, chevron());
  watchValueWidth(res);
  // 字は書いたとおり。URL だけリンクにする（sysFold と同じ。パスは字のまま）
  const linked = (source) => { const box = el('div', 'sys-body'); box.innerHTML = plainTextHtml(source, { paths: false }); return box; };
  const body = linked(notice.result || text);
  const full = el('details', 'tc-fold tc-json');
  full.append(el('summary', null, t('chat.sys.taskFull')), linked(text));
  d.append(s, body, full);
  m.append(d);
  if (task) m.append(goButton(t('timeline.delegate.openChild'), () => openWork(`t:${task.taskId}`)));
  return m;
}

/**
 * 履歴のシステム側のメッセージ（サーバーが kind を付けた発言。core/system-messages.mjs、ADR 0053）の行。
 * 落とすものは null、システム側のものでなければ undefined（呼び出し側が普通の発言として描く）
 */
function systemHistoryNode(m) {
  if (m.kind === 'turnFailure') return turnFailedRow(m, { mount: false });
  if (m.kind === 'compactSummary') return null;   // 区切りの「要約を表示」に入っている（サーバーが外す。念のため）
  if (m.kind === 'interrupt') return interruptHistoryLine(m);
  if (m.kind === 'teammate') return teammateNode(m, hhmm(m.at));
  if (m.kind === 'command' || m.kind === 'shell') return commandMsg(m);
  // 中断で止めたものを Pleiad がエージェントへ伝えた文。開くと中身が読める
  // 作業中の設定の変更で止めたとき（hidden）は、エージェントへは伝えるが画面には出さない（ADR 0341）
  if (m.kind === 'interruptionNote') return m.hidden ? null : sysFold((m.reason === 'auth' ? t('chat.sys.authRestartNote') : t('chat.sys.interruptionNote')), m.body ?? '');
  if (m.kind === 'modelSwitch') return switchRow(m);
  // bot の会話の先頭の包み（core/system-messages.mjs の splitLeadingNotes）。チャンネルの出来事は「#チャンネル · 発言者」、記憶は渡した印。開くと中身が読める
  if (m.kind === 'channelEvent') return sysFold(m.history ? t('channels:event.thread', { channel: m.channel }) : t('channels:event.post', { channel: m.channel, from: m.from }), m.body ?? '', hhmm(m.at));
  if (m.kind === 'contextNote') return sysFold(m.tag === 'memory-core' ? t('channels:event.memoryCore') : m.tag === 'bot-recent' ? t('channels:event.botRecent') : m.tag === 'inner' ? (m.innerKind === 'wake' ? t('channels:event.wake') : t('channels:event.inner')) : t('channels:event.turnContext'), m.body ?? '', hhmm(m.at));
  // Pleiad の完了通知。「タスクの結果で再開」の 1 行を開くと、エージェントに渡した本文が読める
  if (m.internalTaskNotice) return taskNoticeNode(m.text, hhmm(m.at));
  return undefined;
}

/**
 * スラッシュコマンド・`!` モードの 1 行。発言者は「あなた」、吹き出しは付けない（web/system-messages.mjs）。
 * 操作は「ここから分岐」だけ。`!` は「入力欄に写す」（走らせない）も。編集して再送信・再送信は付けない
 */
function commandMsg(m) {
  const node = el('div', 'm user cmd' + (shellFailed(m) ? ' failed' : ''));
  node.dataset.role = 'user';
  if (m.at) node.dataset.at = m.at;
  const who = whoLine(t('chat.message.you'), m.at);
  // 入力欄の `!`（ADR 0054）: 渡す前は「次の発言で {agent} に渡す」、渡した後は「{agent} に渡した」。
  // ホストで走らせる会話は、渡す前なら行ごとに「渡さない」を選べる。渡さなかった行は「{agent} に渡していない」で残る（ADR 0055）
  const agent = labelOf(m.backend ?? activeBackendId()) || t('browser.agentFallback');
  if (m.kind === 'shell') {
    const label = retiredHere() && m.pending ? t('ui:deletedBotReadOnly') : m.kept ? t('chat.shell.kept', { agent }) : m.pending ? (m.skip ? t('chat.shell.skipped', { agent }) : t('chat.shell.pending', { agent })) : t('chat.system.handedTo', { agent });
    who.firstChild.append(' · ', el('span', 'handed', label));
    if (!retiredHere() && m.pending && m.runId && capsOf(m.backend ?? activeBackendId()).shell === 'host') who.firstChild.append(shellSkipButton(m));
  }
  // 操作は ⋯ のメニュー（コピー・`!` は「入力欄に写す」・ここから分岐）。走らせ直した行の内容は、その時点の行から読む
  node.commandText = () => (m.runId ? shellRows.get(m.runId)?.m : null)?.command ?? m.command ?? '';
  node.shellCommand = () => { const x = (m.runId ? shellRows.get(m.runId)?.m : null) ?? m; return !retiredHere() && x.kind === 'shell' && x.command && !x.running ? x.command : null; };
  const parts = commandParts(m, { onStop: m.runId ? () => cmd('stopShell', { runId: m.runId }).catch(() => {}) : null });
  // 0 以外の終了コードが分かるときだけ、行の面を一段上げる（ツールの失敗と同じ語彙。design-system「システム側のメッセージ」）
  if (shellFailed(m)) { const box = el('div', 'cmd-box'); box.append(...parts); node.append(who, box); }
  else node.append(who, ...parts);
  if (m.runId) { node.dataset.runId = m.runId; shellRows.set(m.runId, { m, node }); if (m.running) syncShellTicker(); }
  wireActions(node);
  if (m.uuid) node.dataset.uuid = m.uuid;
  return node;
}

/**
 * `!` の行の「入力欄に写す」（走らせない）。空の欄で走らせられる会話なら、シェルの形でコマンドを入れる（web/shell-composer.mjs）。
 * 書きかけがある・使えない会話では、`! コマンド` の文として後ろに足す
 */
function copyShellToComposer(command) {
  if (retiredHere()) return;
  if (!shellComposer.copy(command)) return copyToComposer(`! ${command}`);
  const prompt = $('prompt');
  prompt.dispatchEvent(new Event('input', { bubbles: true }));
  prompt.focus();
}

// ---------------------------------------------------------------- 入力欄の `!`（シェルの行。ADR 0054）
// 走らせた行は会話にすぐ積み、出力を流しながら出す。行は runId で引く（履歴の行も commandMsg が登録する）
const shellRows = new Map();   // runId -> { m, node }
const shellPaints = new Map(); // runId -> requestAnimationFrame の番号（出力が速いときは 1 フレームにまとめて描き直す）
let shellTicker = null;

/** 見出しの横の「渡さない」／「渡す」（ADR 0055）。全部の接続へ流れる shell.skip で描き直す */
function shellSkipButton(m) {
  const b = el('button', 'who-act', m.skip ? t('chat.shell.unskip') : t('chat.shell.skip'));
  b.type = 'button';
  b.onclick = async () => {
    if (retiredHere()) return;
    const sessionId = state.current;
    b.disabled = true;
    try {
      const r = await cmd('skipShell', { sessionId, runId: m.runId, skip: !m.skip });
      if (sessionId === state.current) { m.skip = r.skip; repaintShellRow(m.runId); }
      $('settingsError').textContent = '';
    } catch (e) {
      b.disabled = false;
      $('settingsError').textContent = t('chat.shell.skipFailed', { error: e.message });
    }
  };
  return b;
}

/** 走っている行の経過を 1 秒ごとに書き換える。走っている行が無くなったら止める */
function syncShellTicker() {
  const running = () => [...shellRows.values()].filter(e => e.m.running && e.node.isConnected);
  if (shellTicker || !running().length) return;
  shellTicker = setInterval(() => {
    const live = running();
    if (!live.length) { clearInterval(shellTicker); shellTicker = null; return; }
    for (const { m, node } of live) {
      const span = node.querySelector('.cmd-res.running .elapsed');
      if (span) span.textContent = t("chat.shell.running", { elapsed: shellElapsed(Date.now() - Date.parse(m.at ?? 0)) });
    }
  }, 1000);
}

/** 行を描き直す。開閉と、出力の末尾に付いていたかは引き継ぐ */
function repaintShellRow(runId) {
  const entry = shellRows.get(runId);
  if (!entry?.node.isConnected) return;
  const open = {}, stuck = {};
  for (const d of entry.node.querySelectorAll('details[data-stream]')) {
    open[d.dataset.stream] = d.open;
    const pre = d.querySelector('pre');
    stuck[d.dataset.stream] = !pre || pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4;
  }
  entry.m.openStreams = open;
  const stick = atBottom();
  const old = entry.node;
  const fresh = commandMsg(entry.m);
  old.replaceWith(fresh);
  for (const d of fresh.querySelectorAll('details[data-stream]')) {
    const pre = d.querySelector('pre');
    if (pre && stuck[d.dataset.stream] !== false) pre.scrollTop = pre.scrollHeight;
  }
  if (stick) log.scrollTop = log.scrollHeight;
}
function scheduleShellRow(runId) {
  if (shellPaints.has(runId)) return;
  shellPaints.set(runId, requestAnimationFrame(() => { shellPaints.delete(runId); repaintShellRow(runId); }));
}

/** shell.* の出来事（core/shell-runs.mjs）。開いている会話の分だけ描く */
function onShellEvent(ev) {
  // 開いている会話の分と、スレッドに出している行（宛先の bot の会話の `!`。web/channels/thread.mjs）の分を描く
  if (ev.sessionId !== state.current && !(ev.type !== 'shell.start' && shellRows.get(ev.runId)?.node.isConnected)) return;
  if (ev.type === 'shell.start') {
    if (shellRows.get(ev.runId)?.node.isConnected) return;
    const m = { role: 'user', kind: 'shell', text: `! ${ev.command}`, command: ev.command, stdout: '', stderr: '', at: ev.at, backend: ev.backend,
      runId: ev.runId, pending: true, running: true, live: true };
    append(commandMsg(m), `shell:${ev.runId}`);
    return;
  }
  if (ev.type === 'shell.handed') {
    for (const runId of ev.runIds ?? []) {
      const entry = shellRows.get(runId);
      if (entry) { entry.m.pending = false; repaintShellRow(runId); }
    }
    // 渡さなかった行（ADR 0055）
    for (const runId of ev.keptIds ?? []) {
      const entry = shellRows.get(runId);
      if (entry) { Object.assign(entry.m, { pending: false, skip: false, kept: true }); repaintShellRow(runId); }
    }
    return;
  }
  if (ev.type === 'shell.skip') {
    const entry = shellRows.get(ev.runId);
    if (entry && entry.m.pending) { entry.m.skip = Boolean(ev.skip); repaintShellRow(ev.runId); }
    return;
  }
  const entry = shellRows.get(ev.runId);
  if (!entry) return;
  const m = entry.m;
  if (ev.type === 'shell.output') {
    m[ev.stream] = (m[ev.stream] || '') + ev.text;
    return scheduleShellRow(ev.runId);
  }
  if (ev.type === 'shell.done') {
    Object.assign(m, { running: false, exitCode: ev.exitCode ?? null, stopped: ev.stopped, timedOut: ev.timedOut, truncated: ev.truncated,
      error: ev.error ?? null, ...(ev.timeoutMs ? { timeoutMs: ev.timeoutMs } : {}), ...(typeof ev.stdout === 'string' ? { stdout: ev.stdout } : {}) });
    cancelAnimationFrame(shellPaints.get(ev.runId));
    shellPaints.delete(ev.runId);
    repaintShellRow(ev.runId);
  }
}

/** 空の欄の先頭で `!` を打ったときに、いまの会話で走らせられるか */
function shellAvailability() {
  const row = state.sessions.find(s => s.id === state.current);
  // 次の送信でエージェントが替わる予約があれば、渡す先（替えた先）で決める。ホストで走らせる形どうしでなければ渡せない
  const current = activeBackendId();
  const backend = row?.nextSettings?.backend ?? current;
  const caps = capsOf(backend);
  if (!caps.shell || (backend !== current && !(caps.shell === 'host' && capsOf(current).shell === 'host'))) return { ok: false, text: t('chat.shell.unavailable', { agent: labelOf(backend) || t('browser.agentFallback') }) };
  // Codex はスレッドができてから（最初の発言の後）
  if (caps.shell === 'native' && (!row || row.unsent || state.current === freshSessionId)) return { ok: false, text: t('chat.shell.notStarted') };
  return { ok: true };
}

/** シェルの形の欄で Ctrl+Enter / ▶。欄はすぐ空に戻し、行は shell.start で会話に積む。送信待ちにも送り直しの控えにも積まない */
async function runShellFromComposer() {
  if (connStatus.blocksSend() || retiredHere()) return;
  const command = $('prompt').value;
  if (!command.trim()) return;
  if (!state.current) {
    const created = await (creatingSession ?? startNew());
    if (!created || state.current !== created) return;
  }
  const sessionId = state.current;
  const runId = randomId();
  chatRecall.sent(noteSent(sessionId, command, true));
  $('prompt').value = '';
  shellComposer.exit();
  fitPrompt();
  saveDraft().catch(() => {});
  try {
    await cmd('runShell', { sessionId, runId, command, cwd: state.cwd.trim() || undefined });
    $('settingsError').textContent = '';
  } catch (e) {
    // 走らなかった。書いたコマンドを欄に戻す（送り直しはしない。もう一度押すかは人が決める）
    if (state.current === sessionId && !$('prompt').value) { shellComposer.enter(); $('prompt').value = command; fitPrompt(); }
    $('settingsError').textContent = t('chat.shell.runFailed', { error: e.message });
  }
}

/** 入力欄に字を入れる（送らない）。書きかけがあれば改行して後ろに足す */
function copyToComposer(text) {
  const prompt = $('prompt');
  composerEditor.append(prompt.value && !prompt.value.endsWith('\n') ? `\n${text}` : text);
  prompt.dispatchEvent(new Event('input', { bubbles: true }));
  prompt.focus();
}

/**
 * 履歴に残った中断（CLI の `[Request interrupted by user]`）。吹き出しにせず、保存された中断と同じ 1 行にする。
 * 末尾の中断は paintInterruptLine が同じ行を保存された理由・時刻で描き直すので、二重にならない
 */
function interruptHistoryLine(m) {
  const line = el('div', 'm sys interrupted');
  line.dataset.interrupted = 'user';
  line.append(stopMark(), el('span', null, interruptLineText({ reason: 'user' })));
  const at = hhmm(m.at);
  if (at) line.append(el('span', null, '·'), el('span', 't', at));
  return line;
}

/** 入力欄のモデルの一覧から、切り替え先のモデル（id）に当たる鍵を探す（無ければ ''。「次のターンから使う」を出さない） */
function modelKeyFor(id) {
  const models = state.models ?? {};
  if (!id) return '';
  if (id in models) return id;
  return Object.keys(models).find((k) => models[k]?.resolvedModel === id) ?? '';
}

/** この会話で何回目の切り替えか（履歴に並んだ切り替えの行と、ライブで受けた分を数える） */
function switchCount(m) {
  if (m.nth) return m.nth;
  let n = 0;
  for (const x of state.messages) { if (x?.kind === 'modelSwitch' && x.phase === 'switched') n++; if (x === m) return n; }
  return state.switchTotal ?? n;
}

/** 切り替えの行。履歴（systemHistoryNode）とライブ（conversation-view の modelSwitch）で同じ形 */
function switchRow(m) {
  const names = state.models ?? {};
  const key = m.phase === 'switched' ? modelKeyFor(m.to) : '';
  let before = null;
  return modelSwitchNode({ ...m, count: m.phase === 'switched' ? switchCount(m) : 0 }, {
    name: (id) => (id ? modelDisplayName(names, id) : ''),
    at: m.at ? hhmm(m.at) : '',
    onUse: key ? (on) => {
      if (on) { before = state.model; chooseModel(key); } else chooseModel(before ?? '');
    } : null,
    onRetry: () => retryWithModel(),
  });
}

/** モデルを人が選んだ（入力欄・「次のターンから使う」）。切り替わった印は人の選択で消える */
function chooseModel(v) {
  state.switched = null;
  state.model = v;
  controls.paint();
  adoptEfforts().catch(() => {});
  chooseSettings({ model: v, rememberModel: true });
  if (retryRow) {
    const row = retryRow; retryRow = null;
    resendFrom(row, false);
  }
}

let retryRow = null;
/** 応答が止まって切り替え先も無いとき: モデルの選び直しを開き、選んだら同じ発言をそのモデルで送り直す */
function retryWithModel() {
  const rows = thread.querySelectorAll('.m[data-role="user"]:not(.cmd)');
  retryRow = rows[rows.length - 1] ?? null;
  controls.panels.model.show();
}

/** 切り替えの出来事で、札と使用量の行き先を合わせる（ターンが終わるまで持ち、切り替えなしで通って終わると消す） */
function trackSwitch(ev) {
  if (ev.type === 'modelSwitch') {
    if (ev.phase !== 'switched' || !ev.to) return;
    // ライブの行の「何回目」: 履歴を開いた時点の数（restoreSwitched）に、このターンで受けた分を足す。同じ出来事の描き直しでは数え直さない
    if (ev.nth === undefined) ev.nth = state.switchTotal = (state.switchTotal ?? 0) + 1;
    // 選んだモデルが答えているなら、替わった印も使用量の行き先の切り替えも出さない（行は出す）
    state.switched = answeredByChosen(ev.to) ? null : { sessionId: ev.sessionId ?? state.current, model: ev.to, from: ev.from, turnLive: true };
    controls.paint(); paintHeaderUsage();
  } else if (ev.type === 'turnResult' && !ev.compact && state.switched) {
    if (state.switched.turnLive) state.switched.turnLive = false;
    else if (ev.outcome === 'ok') { state.switched = null; controls.paint(); paintHeaderUsage(); }
  }
}

/** 履歴を開いたとき: 最後の人の発言より後ろに切り替えの行があれば、札と使用量をそのモデルにする */
function restoreSwitched(id, messages) {
  const rows = messages ?? [];
  state.switchTotal = rows.filter((m) => m?.kind === 'modelSwitch' && m.phase === 'switched').length;
  state.switched = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = rows[i];
    if (m.role === 'user' && !m.kind) break;
    if (m.kind === 'modelSwitch' && m.phase === 'switched' && m.to) { if (!answeredByChosen(m.to)) state.switched = { sessionId: id, model: m.to, from: m.from, turnLive: false }; break; }
  }
}

/** 答えたモデル（id）が、入力欄で選んでいるモデルと同じか（同じなら「替わった」印は要らない） */
const answeredByChosen = (id) => Boolean(id) && Boolean(state.model) && (id === state.model || modelKeyFor(id) === state.model);
const switchedHere = () => (state.switched && state.switched.sessionId === state.current ? state.switched.model : null);
function paintHeaderUsage() { try { controls.paint(); syncTopbar().catch(() => {}); } catch {} }

function aiMsg({ uuid, at, cont, backend, model } = {}) {
  const m = el("div", "m ai" + (cont ? " cont" : ""));
  m.dataset.role = "assistant";
  if (at) m.dataset.at = at;
  const be = backend ?? activeBackendId();
  m.append(whoLine(labelOf(be) || "AI", at, { backend: be, model: cont ? "" : model }));
  wireActions(m);
  setUuid(m, uuid);
  return m;
}

/** まとまりの外に置くツール（委譲・サブエージェント）。子は親のターンの後も動くので、閉じても見える。tools はその発言のエージェントの申告（subagentToolsOf） */
const isBoundaryTool = (name, tools) => isDelegateTool(name) || name === 'invoke_subagent' || tools.has(name);

/** 会話の下端に付いていく（本体は web/conversation-view.mjs） */
function followBottom(ms = 320) { mainView.followBottom(ms); }

// ---------------------------------------------------------------- コンピューターの操作
// 止める・別の会話を待つ・承認カード（docs/computer-use.md、ADR 0071・0073）。行と塊は web/render.mjs・web/tool-bundle.mjs、中身は web/computer-use.mjs

/** 塊の「止める」。その会話の走っているターンに止めた印を付ける（Esc と同じ。ターンは続き、エージェントには止められたと返る）。リモートの端末からも押せる */
async function stopComputer(bundle) {
  if (!state.current) return;
  bundle.setStopping(true);
  // 応答が来ないまま押せなくならないよう、一定時間で戻す（サーバーが知らないコマンドは黙って捨てられる）
  const silent = new Promise((_, reject) => setTimeout(() => reject(new Error(t("timeline.computer.bundle.stopFailed"))), 8000));
  try {
    const r = await Promise.race([cmd("computerStop", { sessionId: state.current }), silent]);
    if (r?.stopped === false) bundle.setStopping(false);
  } catch (e) {
    bundle.setStopping(false);
    if (bundle.stopEl) bundle.stopEl.title = e.message;
  }
}

/** 別の会話が操作中で待っている行を外し、行を戻す */
function clearLockWait(box) {
  const row = box.closest?.(".tc");
  box.remove();
  const shell = row?.querySelector(".tc-details");
  if (shell && !row.querySelector(".tc-appr")) shell.hidden = false;
}

/** この会話の computer.state に合わせて、走っているコンピューターの行を「別の会話（{題}）が操作中です。終わったら続けます」にする / 戻す */
function paintComputerWait() {
  const ev = state.computerStates.get(state.current);
  // 開き直した会話でロックを持っている（操作中）なら、最後の塊に「止める」を出す。履歴から作った塊は走っている行を持たない
  const bundles = [...thread.querySelectorAll(".bundle.cu")].map((n) => n.bundle).filter(Boolean);
  for (const b of bundles) b.setOperating(Boolean(ev) && b === bundles.at(-1), stopComputer);
  const rows = [...thread.querySelectorAll(".tc.tc-computer.tc-running")];
  const row = ev?.state === "waiting" ? rows.at(-1) : null;
  for (const box of thread.querySelectorAll(".tc-lockwait")) if (box.closest?.(".tc") !== row) clearLockWait(box);
  if (!row || row.querySelector(".tc-lockwait, .tc-appr")) return;
  const details = row.querySelector(".tc-details"), host = row.closest(".in") ?? row;
  const box = lockWaitBox(ev.holder, ev.since, (id) => openConversation(id));
  swapHeight(host, () => { if (details) details.hidden = true; row.append(box); });
  fadeIn(box);
  bundleOf(row)?.reveal(row);
}

function onComputerState(ev) {
  if (!ev.sessionId) return;
  if (ev.state === "running" || ev.state === "waiting") state.computerStates.set(ev.sessionId, ev);
  else state.computerStates.delete(ev.sessionId);
  if (ev.sessionId === state.current) paintComputerWait();
}

/** アプリの承認を出す行。ツールの行が分かればその行、無ければ今の塊の最新の行（待っているのは今の呼び出しなので）。見つからなければ null（単独のカード） */
function computerApprovalRow(ev) {
  const live = (row) => (row?.isConnected && row.classList.contains("tc-computer") && (row.classList.contains("tc-at-end") || bundleOf(row)?.live) ? row : null);
  // 中継された承認（委譲の子の分）は、こちらの塊の行ではない
  if (relayLabel(ev.title)) return null;
  if (ev.toolUseID) return live(state.toolCards.get(ev.toolUseID));
  return live(state.bundle?.kind === "computer" ? state.bundle.cards.at(-1) : null);
}

/**
 * アプリの承認（permission の computerApp）。見出しは「{エージェント} に「{アプリ}」の操作を許可しますか？」、答えは
 * 「常に許可」（文字だけ）・「拒否」（薄い面）・「この会話で許可」（塗り）。置き場はツールの承認と同じ（塊の最新の行の場所 / 単独のカード）
 */
function computerApproval(ev, approval, row) {
  const canAlways = ev.canAlways !== false;
  const scoped = (scope) => ({ allow: true, always: scope === "always", scope });
  const verb = (scope) => (scope === null ? t("chat.approval.deny") : scope === "always" ? t("chat.approval.always") : t("chat.computerApproval.allowSession"));
  const mk = () => {
    const always = el("button", "btn", t("chat.approval.always"));
    const deny = el("button", "btn btn-quiet", t("chat.approval.deny"));
    const session = el("button", "btn btn-primary", t("chat.computerApproval.allowSession"));
    for (const b of [always, deny, session]) b.type = "button";
    return { always, deny, session, all: [always, deny, session] };
  };
  const b = mk();
  const res = el("span", "res");
  const send = async (scope, { buttons, onSending, onFailed }) => {
    onSending();
    res.className = "res";
    res.removeAttribute("role");
    res.replaceChildren(el("span", null, t("chat.approval.sending", { action: verb(scope) })));
    const arc = setTimeout(() => res.prepend(runMark()), 150);
    try {
      await cmd("resolvePermission", { id: ev.id, ...(scope === null ? { allow: false, always: false, messageKey: "userDenied" } : scoped(scope)) });
    } catch (err) {
      clearTimeout(arc);
      onFailed();
      if (alreadyResolved(err, ev.id)) { foldElsewhere(ev.id); return false; }
      for (const x of buttons) x.disabled = false;
      res.className = "res fail";
      res.setAttribute("role", "alert");
      res.replaceChildren(`✕ ${t("chat.approval.sendFailedInline", { action: verb(scope), error: err.message })}`);
      return false;
    }
    clearTimeout(arc);
    return true;
  };

  if (row) {
    const details = row.querySelector(".tc-details");
    const line = row.querySelector(".tc-line");
    const host = row.closest(".in") ?? row;
    const box = el("div", "tc-appr");
    box.setAttribute("role", "group");
    box.dataset.permId = ev.id;
    box.setAttribute("aria-label", `${t("chat.approval.headingMark")}: ${approvalHeading(approval)}`);
    box.append(el("div", "h", t("chat.approval.headingMark")), approvalBody(approval, relayLabel(ev.title)));
    const acts = el("div", "acts");
    acts.append(res, ...(canAlways ? [b.always] : []), b.deny, b.session);
    box.append(acts);
    const settle = async (scope) => {
      if (box.dataset.sending) return;
      const ok = scope !== null;
      const ran = await send(scope, {
        buttons: b.all,
        onSending: () => {
          box.dataset.sending = "1";
          box.classList.add("sending");
          // 拒否の印は送る前に付ける（確認より先に結果が届いても、失敗と数えない）。送れなかったら外す
          if (!ok) row.dataset.denied = "1";
          for (const x of b.all) x.disabled = true;
        },
        onFailed: () => { delete box.dataset.sending; box.classList.remove("sending"); if (!ok) delete row.dataset.denied; },
      });
      if (!ran) return;
      // カードを行に戻す。補足は「この会話で許可した」「常に許可した」、拒否は右端に弱い字で「拒否した」
      swapHeight(host, () => {
        box.remove();
        if (details) details.hidden = false;
        row.classList.remove("tc-waiting");
        if (ok) {
          const said = el("span", "tc-note tc-said", approvalSaid(scope, true, approval));
          line.querySelector(".tc-res")?.before(said);
        }
        if (details) fadeIn(details);
        const finished = row.classList.contains("tc-done") || row.classList.contains("tc-error");
        if (ok) { if (!finished) markRunning(row); }
        else if (!finished) line.querySelector(".tc-res").textContent = t("chat.approval.denied");
      });
      bundleOf(row)?.paint();
      activity.afterPermission(undefined, { suspend: ok });
    };
    b.session.onclick = () => settle("session");
    b.always.onclick = () => settle("always");
    b.deny.onclick = () => settle(null);
    markWaiting(row);
    swapHeight(host, () => { if (details) details.hidden = true; row.append(box); });
    fadeIn(box);
    bundleOf(row)?.reveal(row);
    openCards.add(ev.id, { el: box, sending: () => Boolean(box.dataset.sending), fold: () => foldApprovalRow(ev.id, { box, row, details, host }) });
    return box;
  }

  // 単独のカード（塊の外。委譲の子から中継された承認・開き直した会話）
  const m = el("div", "m card");
  const card = el("div", "card");
  m.append(card);
  const head = el("div", "card-head");
  head.append(...markedHead(t("chat.approval.heading", { mark: MARK }), t("chat.approval.headingMark")));
  const body = approvalBody(approval, relayLabel(ev.title));
  const actions = el("div", "card-actions cu-actions");
  actions.append(res, ...(canAlways ? [b.always] : []), b.deny, b.session);
  card.append(head, body, actions);
  const settle = async (scope) => {
    if (card.dataset.sending) return;
    const ok = scope !== null;
    const ran = await send(scope, {
      buttons: b.all,
      onSending: () => { card.dataset.sending = "1"; for (const x of b.all) x.disabled = true; },
      onFailed: () => { delete card.dataset.sending; },
    });
    if (!ran) return;
    if (card.classList.contains("done")) return;   // 答えを待つ間に、よそで片付いて畳まれていた
    m.classList.add("done");
    m.closest(".mw")?.classList.add("done");
    card.classList.add("done");
    for (const rest of head.querySelectorAll(".card-kind-rest")) rest.remove();
    head.querySelector(".card-kind").textContent = t("chat.approval.done");
    head.append(el("span", "desc", approvalHeading(approval)), el("span", "res", `${approvalSaid(scope, ok, approval)} · ${hhmm(new Date())}`));
    body.remove();
    actions.remove();
    activity.afterPermission(ok ? t("activity.runningTool", { tool: "ply_computer" }) : t("activity.continuing"));
  };
  b.session.onclick = () => settle("session");
  b.always.onclick = () => settle("always");
  b.deny.onclick = () => settle(null);
  placeCard(m, ev, null);
  registerRelayCard(ev, { m, card, head, code: null, actions, res, buttons: b.all, removeOnFold: [body], desc: approvalHeading(approval) });
  return m;
}

// 設定の操作結果を、すでに畳んだカードの文言へ反映する。カードの開閉は待ち一覧で決まる。
const settingCardsOpen = new Map();

/** 承認カードの決着（settingApproval イベント）を、カードの 1 行の言葉にする。許可した・できなかったは操作の言葉（「送信を許可した」など） */
function settingOutcomeText(change, outcome) {
  if (outcome === "allowed") return changeWord(change, "allowed");
  if (outcome === "denied") return t("chat.approval.denied");
  if (outcome === "failed") return changeWord(change, "failed");
  return t("chat.settingApproval.withdrawn");
}

function settleSettingCards(ev) {
  for (const entry of settingCardsOpen.get(ev.requestId) ?? []) entry.setOutcome(ev.outcome);
  settingCardsOpen.delete(ev.requestId);
}

function trackSettingCard(ev, m, card, collapse, outcomeText) {
  const requestId = ev.settingChange?.requestId ?? ev.secretRequest?.requestId;
  let outcome;
  if (requestId) {
    if (!settingCardsOpen.has(requestId)) settingCardsOpen.set(requestId, new Set());
    settingCardsOpen.get(requestId).add({ m, setOutcome(value) {
      outcome = value;
      if (card.classList.contains('done')) collapse(outcomeText(outcome));
    } });
  }
  openCards.add(ev.id, {
    el: m,
    sending: () => Boolean(card.dataset.sending),
    fold: ({ by }) => {
      const threadCard = m.closest('.th-perms .mw');
      if (threadCard) { threadCard.remove(); return; }
      if (!by) { (m.closest('.mw') ?? m).remove(); return; }
      collapse(outcome ? outcomeText(outcome) : t('chat.approval.elsewhere'));
    },
  });
  return fallback => outcome ? outcomeText(outcome) : fallback ? outcomeText(fallback) : t('chat.approval.elsewhere');
}

/**
 * 設定の変更などの guarded の操作の承認（permission の settingChange。ADR 0082・0088）。会話の単独のカード: 呼び出しは承認を待たずに返り、カードはターンが終わっても残るので、
 * ツールの行の下には置かない（閉じた塊の中に隠れる）。ボタンは「拒否」と塗りの許可（操作の言葉。設定なら「変更を許可」、送信なら「送信を許可」）だけ（「常に許可」は出さない）。
 * 答えには出したカードの受領証を添える（サーバーが照合する）。押したら「◯◯を送っています…」でボタンを止め、受け取られてから 1 行に畳む
 * （失敗したら押す前の形に戻って押し直せる）。別の端末での回答・取り下げは待ち一覧への反映で畳む。
 */
function settingChangeApproval(ev, change) {
  const res = el("span", "res");
  const deny = el("button", "btn btn-quiet", t("chat.approval.deny"));
  const allow = el("button", "btn btn-primary", changeWord(change, "allow"));
  for (const b of [deny, allow]) b.type = "button";
  const buttons = [deny, allow];
  const verb = (ok) => (ok ? changeWord(change, "allow") : t("chat.approval.deny"));
  const m = el("div", "m card");
  const card = el("div", "card");
  m.append(card);
  const head = el("div", "card-head");
  head.append(...markedHead(t("chat.approval.heading", { mark: MARK }), t("chat.approval.headingMark")));
  const body = changeBody(change, relayLabel(ev.title));
  const actions = el("div", "card-actions cu-actions");
  actions.append(res, deny, allow);
  card.append(head, body, actions);
  let said = null;
  // 1 行に畳む。畳んだ後に届いた決着は、右端の言葉だけ合わせる
  const collapse = (text) => {
    if (said) { said.textContent = `${text} · ${said.dataset.at}`; return; }
    m.classList.add("done");
    m.closest(".mw")?.classList.add("done");
    card.classList.add("done");
    for (const rest of head.querySelectorAll(".card-kind-rest")) rest.remove();
    head.querySelector(".card-kind").textContent = t("chat.approval.done");
    said = el("span", "res", "");
    said.dataset.at = hhmm(new Date());
    said.textContent = `${text} · ${said.dataset.at}`;
    head.append(el("span", "desc", changeHeading(change)), said);
    body.remove();
    actions.remove();
  };
  const settle = async (ok) => {
    if (card.dataset.sending) return;
    card.dataset.sending = "1";
    for (const b of buttons) b.disabled = true;
    res.className = "res";
    res.removeAttribute("role");
    res.replaceChildren(el("span", null, t("chat.approval.sending", { action: verb(ok) })));
    const arc = setTimeout(() => res.prepend(runMark()), 150);
    try {
      await cmd("resolvePermission", { id: ev.id, receipt: change.receipt, allow: ok, always: false, ...(ok ? {} : { messageKey: "userDenied" }) });
    } catch (err) {
      clearTimeout(arc);
      delete card.dataset.sending;
      if (alreadyResolved(err, ev.id)) return collapse(resultText());
      for (const b of buttons) b.disabled = false;
      res.className = "res fail";
      res.setAttribute("role", "alert");
      res.replaceChildren(`✕ ${t("chat.approval.sendFailedInline", { action: verb(ok), error: err.message })}`);
      return;
    }
    clearTimeout(arc);
    collapse(resultText(ok ? "allowed" : "denied"));
  };
  allow.onclick = () => settle(true);
  deny.onclick = () => settle(false);
  placeCard(m, ev, null);
  const resultText = trackSettingCard(ev, m, card, collapse, outcome => settingOutcomeText(change, outcome));
  return m;
}

/**
 * 秘密情報の入力のカード（permission の secretRequest。ADR 0217、docs/design-system.md「秘密情報の入力のカード」）。
 * AI が secrets.request で人に値を頼んだ。値は画面から保存先へ直に送り（secrets.answerRequest）、AI には保存した名前だけが後で届く。
 * カードは承認カードと同じ並びで、ターンが終わっても残る。保存・やめると 1 行に畳む。
 */
function secretRequestCard(ev) {
  const req = ev.secretRequest;
  const name = req.name || req.label || "";
  const m = el("div", "m card");
  const card = el("div", "card sr-card");
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", `${t("chat.secretRequest.headingMark")} ${name}`.trim());
  m.append(card);
  const head = el("div", "card-head");
  head.append(...markedHead(t("chat.approval.heading", { mark: MARK }), t("chat.secretRequest.headingMark")));
  const where = req.kind === "login" ? (req.sites ?? []).join(", ") : req.scope && req.scope !== "all" ? req.scope.folders.join(", ") : t("secrets.scope.all");
  head.append(el("span", "desc", req.agent?.label ? t("chat.secretRequest.from", { agent: req.agent.label }) : ""), el("span", "relay-host", where));
  const body = el("div", "sr-body");
  // i18n-dynamic: chat.secretRequest.ask.
  body.append(el("p", "sr-ask", t(`chat.secretRequest.ask.${["login", "var"].includes(req.kind) ? req.kind : "secret"}`, { name: req.label || name })));
  if (req.reason) body.append(el("p", "sr-reason", req.reason));
  const inputs = {};
  const secretField = (label, key, { mono = false, aria } = {}) => {
    const { row, input } = keyInput({ ariaLabel: aria ?? label });
    inputs[key] = input;
    const f = el("label", "mp-field"); f.append(el("span", mono ? "ak-mono" : null, label), row);
    return f;
  };
  if (req.kind === "login") {
    const user = el("input"); user.type = "text"; user.autocomplete = "off"; user.spellcheck = false; user.value = req.username ?? ""; user.setAttribute("aria-label", t("secrets.fields.username"));
    inputs.username = user;
    const f = el("label", "mp-field"); f.append(el("span", null, t("secrets.fields.username")), user);
    body.append(f, secretField(t("secrets.fields.password"), "password"));
  } else if (req.kind === "var") {
    const v = el("input"); v.type = "text"; v.autocomplete = "off"; v.spellcheck = false; v.classList.add("ak-mono"); v.setAttribute("aria-label", req.name);
    inputs.value = v;
    const f = el("label", "mp-field"); f.append(el("span", "ak-mono", req.name), v);
    body.append(f);
  } else body.append(secretField(req.name, "value", { mono: true }));
  const res = el("span", "res");
  const deny = el("button", "btn btn-quiet", t("chat.secretRequest.cancel"));
  const save = el("button", "btn btn-primary", t("chat.secretRequest.save"));
  for (const b of [deny, save]) b.type = "button";
  const actions = el("div", "card-actions cu-actions");
  actions.append(res, deny, save);
  card.append(head, body, actions);
  let said = null;
  const collapse = (text) => {
    for (const i of Object.values(inputs)) i.value = "";
    if (said) { said.textContent = `${text} · ${said.dataset.at}`; return; }
    m.classList.add("done");
    m.closest(".mw")?.classList.add("done");
    card.classList.add("done");
    for (const rest of head.querySelectorAll(".card-kind-rest")) rest.remove();
    head.querySelector(".card-kind").textContent = t("chat.secretRequest.headingMark");
    head.querySelector(".desc").textContent = name;
    said = el("span", "res", "");
    said.dataset.at = hhmm(new Date());
    said.textContent = `${text} · ${said.dataset.at}`;
    head.append(said);
    body.remove();
    actions.remove();
  };
  const outcomeText = (outcome) => (outcome === "allowed" ? t("chat.secretRequest.saved", { name }) : outcome === "denied" ? t("chat.secretRequest.cancelled") : t("chat.settingApproval.withdrawn"));
  const send = async (ok) => {
    if (card.dataset.sending) return;
    const args = { requestId: req.requestId };
    if (ok) {
      if (req.kind === "login") { args.username = inputs.username.value.trim(); args.password = inputs.password.value; if (!args.password) return inputs.password.focus(); }
      else { args.value = inputs.value.value; if (req.kind !== "var" && !args.value) return inputs.value.focus(); }
    }
    card.dataset.sending = "1";
    for (const b of [deny, save]) b.disabled = true;
    res.className = "res";
    res.removeAttribute("role");
    res.replaceChildren(el("span", null, ok ? t("chat.secretRequest.saving") : t("chat.approval.sending", { action: t("chat.secretRequest.cancel") })));
    const arc = setTimeout(() => res.prepend(runMark()), 150);
    try {
      if (ok) await cmd("invoke", { op: "secrets.answerRequest", args });
      else await cmd("resolvePermission", { id: ev.id, allow: false, always: false, messageKey: "userDenied" });
    } catch (err) {
      clearTimeout(arc);
      delete card.dataset.sending;
      if (alreadyResolved(err, ev.id)) return collapse(resultText());
      for (const b of [deny, save]) b.disabled = false;
      res.className = "res fail";
      res.setAttribute("role", "alert");
      res.replaceChildren(`✕ ${err.message}`);
      return;
    }
    clearTimeout(arc);
    collapse(resultText(ok ? "allowed" : "denied"));
  };
  save.onclick = () => send(true);
  deny.onclick = () => send(false);
  body.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing && e.target.tagName === "INPUT") { e.preventDefault(); send(true); } };
  placeCard(m, ev, null);
  const resultText = trackSettingCard(ev, m, card, collapse, outcomeText);
  return m;
}

// ---------------------------------------------------------------- 質問カード
// 質問は「危ないから承認する」ツールではなく、**こちらに聞いている**ツール。
// 承認チャネルはそのまま使い（core は保留・猶予をこの経路で面倒を見ている）、
// UI だけ専用のものにする。core が permission.kind === "question" として正規化して送ってくる。

/** 承認・質問のカードを置く。into を渡すとその筋（バックグラウンドのダイアログの子の会話）へ、無ければ会話へ */
function placeCard(m, ev, into) {
  if (into) { into.append(wrap(m, `perm:${ev.id}`)); return; }
  append(m, `perm:${ev.id}`);
  m.scrollIntoView({ block: "nearest" });   // あなたを待っている。見えていないと止まったまま
}

/**
 * 質問のカード。closed（会話に残った閉じた質問 { id, at, reason, questions }。Issue #231）を渡すと、答えを待たずに閉じた質問として
 * 閉じた理由・時刻と同じ選択肢を出し、「答えを送る」「もう一度聞く」を付ける（答えは承認の経路ではなく発言で送る）
 */
function questionCard(ev, into = null, closed = null) {
  const qs = Array.isArray(ev.questions) ? ev.questions : [];
  if (!qs.length) return null;

  const m = el("div", closed ? "m card closed-question" : "m card");
  const card = el("div", "card");
  m.append(card);
  const head = el("div", "card-head");
  if (closed) {
    head.append(...markedHead(t("chat.closedQuestion.heading", { mark: MARK }), t("chat.closedQuestion.headingMark")));
    head.append(el("span", "desc", [closedQuestionReason(closed.reason), hhmm(Number(closed.at))].filter(Boolean).join(" · ")));
  } else {
    head.append(...markedHead(t("chat.ask.heading", { mark: MARK }), t("chat.ask.headingMark")));
    head.append(el("span", "desc", ev.title ?? ""));
  }
  // ホストの子の質問の中継（端末の会話のカード。⇄ ホスト名。オフラインの間は答えを止める）
  if (ev.remote) head.append(el("span", "relay-host", t("chat.approval.relay.host", { host: ev.remote.hostName })));
  card.append(head);

  // question文字列をキーに答えを集める（SDK の answers がその形）
  // 選択肢は value を返す（無ければ label。ラベルにカンマが入ると区切りが壊れるので、value があるものは value で）
  const picked = new Map();   // question -> Set<選択肢の value（無ければ label）>
  const notes = new Map();    // question -> 自由記述

  for (const q of qs) {
    const box = el("div", "q");
    box.append(el("div", "q-text", q.question ?? ""));
    const multi = Boolean(q.multiSelect);
    box.append(el("div", "q-note", `${q.header ? q.header + " · " : ""}${multi ? t("chat.ask.pickMany") : t("chat.ask.pickOne")}`));

    const opts = el("div", "opts");
    for (const o of q.options ?? []) {
      const key = String(o.value ?? o.label ?? "");
      const b = el("button", "opt");
      b.type = "button";
      b.dataset.v = key;
      b.append(el("span", "opt-label", o.label ?? ""));
      if (o.description) b.append(el("span", "opt-desc", o.description));
      b.onclick = () => {
        const set = picked.get(q.question) ?? new Set();
        if (multi) { set.has(key) ? set.delete(key) : set.add(key); }
        else { set.clear(); set.add(key); }
        picked.set(q.question, set);
        for (const other of opts.querySelectorAll(".opt")) {
          other.classList.toggle("on", set.has(other.dataset.v));
        }
        sync();
      };
      opts.append(b);

      // 選択肢に preview があれば畳んで見せる（コード片やモックが入る）
      if (o.preview) {
        const d = document.createElement("details");
        d.className = "opt-preview";
        const sm = document.createElement("summary");
        sm.textContent = t("chat.ask.preview", { label: o.label });
        const pre = el("pre");
        pre.append(el("code", null, o.preview));
        d.append(sm, pre);
        opts.append(d);
      }
    }
    box.append(opts);

    // 「その他」は選択肢に含めない決まりなので、こちらで用意する。
    // custom: false の選択肢フォームは自由入力を受け付けない（送っても拒否される）ので、入れ口を出さない
    if (!(q.custom === false && (q.options ?? []).length)) {
      const other = document.createElement("input");
      other.className = "other";
      other.placeholder = t("chat.ask.other");
      other.oninput = () => { notes.set(q.question, other.value.trim()); sync(); };
      box.append(other);
    }
    card.append(box);
  }

  const actions = el("div", "card-actions");
  const skip = el("button", "btn", closed ? t("chat.closedQuestion.askAgain") : t("chat.ask.skip"));
  skip.type = "button";
  const send = el("button", "btn btn-primary", closed ? t("chat.closedQuestion.send") : t("chat.ask.answer"));
  send.type = "button";
  send.disabled = true;
  actions.append(skip, send);
  card.append(actions);

  function answersNow() {
    const out = {};
    for (const q of qs) {
      const set = picked.get(q.question);
      const free = notes.get(q.question);
      // 複数選択は配列のまま（選択肢の value にカンマが入りうる。単一は従来どおり文字列で）
      const parts = [...(set ?? [])];
      if (free) parts.push(free);
      if (parts.length) out[q.question] = q.multiSelect ? parts : parts.join(", ");
    }
    return out;
  }

  function sync() {
    // 全部の質問に答えが付いたら送れるようにする
    send.disabled = Object.keys(answersNow()).length < qs.length;
  }

  // 承認カードと同じく、サーバーが受け取るまで「◯◯を送っています…」、受け取ってから決着。失敗したら戻して理由をカードの中に
  const res = el("span", "res");
  actions.prepend(res);
  /** 答えを選択肢のラベルで読める形にする（value で集めた答えをラベルへ戻す） */
  const shownOf = (q, raw) => {
    const byKey = new Map((q.options ?? []).map((o) => [String(o.value ?? o.label ?? ""), o.label ?? ""]));
    return (Array.isArray(raw) ? raw : String(raw ?? "").split(", ")).map((v) => byKey.get(v) ?? v).join(", ");
  };
  if (closed) {
    send.onclick = () => replyToClosedQuestion(m, t("chat.closedQuestion.answerText", {
      answers: qs.map((q) => `- ${q.question}: ${shownOf(q, answersNow()[q.question])}`).join("\n") }));
    skip.onclick = () => replyToClosedQuestion(m, t("chat.closedQuestion.askAgainText", { questions: qs.map((q) => `- ${q.question}`).join("\n") }));
    return m;
  }
  async function settle(answers) {
    if (card.dataset.sending) return;
    card.dataset.sending = "1";
    const inputs = [...card.querySelectorAll("button, input")];
    const was = inputs.map((b) => b.disabled);
    for (const b of inputs) b.disabled = true;
    res.className = "res";
    res.removeAttribute("role");
    res.replaceChildren(el("span", null, t("chat.ask.sending")));
    const arc = setTimeout(() => res.prepend(runMark()), 150);
    try {
      await cmd("resolvePermission", { id: ev.id, allow: true, answers: answers ?? {} });
    } catch (e) {
      clearTimeout(arc);
      delete card.dataset.sending;
      if (alreadyResolved(e, ev.id)) return foldElsewhere(ev.id);
      inputs.forEach((b, i) => { b.disabled = was[i]; });
      res.className = "res fail";
      res.setAttribute("role", "alert");
      res.replaceChildren(`✕ ${t("chat.ask.sendFailedInline", { error: e.message })}`);
      return;
    }
    clearTimeout(arc);
    if (card.classList.contains("done")) return;   // 中継のカードは、決着の便りが先に届いて畳まれていることがある
    m.classList.add("done");
    m.closest(".mw")?.classList.add("done");
    card.classList.add("done");
    for (const rest of head.querySelectorAll(".card-kind-rest")) rest.remove();
    head.querySelector(".card-kind").textContent = t("chat.ask.done");
    const summary = answers
      ? qs.map((q) => `${q.header || q.question}: ${shownOf(q, answers[q.question])}`).join(" / ")
      : t("chat.ask.skipped");
    actions.replaceChildren(el("span", "res", summary));
    activity.afterPermission();
  }

  send.onclick = () => settle(answersNow());
  skip.onclick = () => settle(null);
  placeCard(m, ev, into);
  registerRelayCard(ev, { m, card, head, code: null, actions, res, question: true,
    get buttons() { return [...card.querySelectorAll("button, input")]; } });
  return m;
}

// ---------------------------------------------------------------- 承認カード
// モーダルは使わない。ブラウザのダイアログは以降のイベントを止めるうえ、
// 会話の流れから目を離させる（＝離れさせない、という価値命題に反する）。

let foldSeq = 0;
/**
 * 決着した承認カードの見出しを押せる一行にし、入力（code）を中に畳む。ツール名の後ろに対象の要約（等幅の弱い字、全体は title）。
 * ▸ はツールの行の折りたたみと同じ。Enter・Space でも開閉する。開いている間は 55% に沈めない（style.css）
 */
function foldSettledCard(card, head, code, target) {
  code.querySelector('.approval-input-load')?.remove();
  const caret = el("span", "caret", "▸");
  caret.setAttribute("aria-hidden", "true");
  head.prepend(caret);
  if (target) {
    const sum = el("span", "sum", target);
    sum.title = target;
    (head.querySelector(".tool") ?? head.querySelector(".card-kind")).after(sum);
  }
  const body = el("div", "done-body");
  body.id = `permDone${++foldSeq}`;
  body.hidden = true;
  body.append(code);
  card.append(body);
  head.classList.add("done-toggle");
  head.setAttribute("role", "button");
  head.tabIndex = 0;
  head.setAttribute("aria-expanded", "false");
  head.setAttribute("aria-controls", body.id);
  const toggle = () => {
    const open = head.getAttribute("aria-expanded") !== "true";
    head.setAttribute("aria-expanded", String(open));
    body.hidden = !open;
    card.classList.toggle("open", open);
  };
  head.onclick = toggle;
  head.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } };
}

function approvalEditor(ev, container) {
  const original = ev.editableField ? ev.input?.[ev.editableField] : null;
  if (typeof original !== 'string' || original.length > 1_000_000) return () => ({});
  const details = el('details');
  const label = t('chat.approval.editInput');
  const textarea = el('textarea', 'code');
  textarea.dataset.approvalInput = '';
  textarea.value = original;
  textarea.setAttribute('aria-label', label);
  textarea.rows = 5;
  textarea.style.width = '100%';
  details.append(el('summary', null, label), textarea);
  container.append(details);
  const displayed = textarea.value;
  return () => textarea.value === displayed ? {} : { editedInput: textarea.value };
}

/**
 * ツールの承認を、走っているまとまりの最新の行の場所に出す（許可・拒否をその場で押せる）。決着したらカードが縮んで普通の行に戻り、
 * まとまりに残る（外に ◇ の 1 行を残さない）。行は「動詞・主役・補足」の並びのまま、押したら 3 つのボタンを止めて受け取りを待つ
 */
function rowApprovalCard(ev, row, { activity: act = activity } = {}) {   // act: 稼働表示の持ち主（既定は主。子の会話の窓は自分の実例のもの）
  const details = row.querySelector(".tc-details");
  const line = row.querySelector(".tc-line");
  const host = row.closest(".in") ?? row;
  const box = el("div", "tc-appr");
  box.setAttribute("role", "group");
  box.dataset.permId = ev.id;
  const ln = el("div", "ln");
  for (const n of line.querySelectorAll(".tc-label, .tc-server, .tc-main, .tc-note")) ln.append(n.cloneNode(true));
  // 書き込みは行数を補足に（行の右端の結果は、書き終えてから出る）
  const change = row.toolChange;
  if (change && !change.del && change.add && !ln.querySelector(".tc-note")) ln.append(el("span", "tc-note", t("timeline.result.lines", { count: change.add, n: change.add })));
  box.append(el("div", "h", t("chat.approval.headingMark")), ln);
  box.setAttribute("aria-label", `${t("chat.approval.headingMark")}: ${line.querySelector(".tc-label")?.textContent ?? ""} ${line.querySelector(".tc-main")?.textContent ?? ""}`.trim());

  const canAlways = ev.canAlways && capsOf(activeBackendId()).alwaysAllow !== false;
  const acts = el("div", "acts");
  const res = el("span", "res");
  const always = el("button", "btn", t("chat.approval.always"));
  const deny = el("button", "btn btn-quiet", t("chat.approval.deny"));
  const allow = el("button", "btn btn-primary", t("chat.approval.allow"));
  for (const b of [always, deny, allow]) b.type = "button";
  acts.append(res, ...(canAlways ? [always] : []), deny, allow);
  const editApproval = approvalEditor(ev, box);
  box.append(acts);
  const buttons = [always, deny, allow];
  const verb = (ok, forever) => (ok ? (forever ? t("chat.approval.always") : t("chat.approval.allow")) : t("chat.approval.deny"));

  const settle = async (ok, forever = false) => {
    if (box.dataset.sending) return;
    box.dataset.sending = "1";
    box.classList.add("sending");
    // 拒否の印は送る前に付ける（確認より先に結果が届いても、失敗と数えない）。送れなかったら外す
    const change = row.toolChange;
    if (!ok) { row.dataset.denied = "1"; row.toolChange = null; }
    for (const b of buttons) b.disabled = true;
    res.className = "res";
    res.removeAttribute("role");
    res.replaceChildren(el("span", null, t("chat.approval.sending", { action: verb(ok, forever) })));
    const arc = setTimeout(() => res.prepend(runMark()), 150);
    try {
      await cmd("resolvePermission", { id: ev.id, allow: ok, always: forever, ...(ok ? editApproval() : { messageKey: "userDenied" }) });
    } catch (e) {
      clearTimeout(arc);
      delete box.dataset.sending;
      box.classList.remove("sending");
      if (!ok) { delete row.dataset.denied; row.toolChange = change; }
      if (alreadyResolved(e, ev.id)) return foldElsewhere(ev.id);
      for (const b of buttons) b.disabled = false;
      res.className = "res fail";
      res.setAttribute("role", "alert");
      res.replaceChildren(`✕ ${t("chat.approval.sendFailedInline", { action: verb(ok, forever), error: e.message })}`);
      return;
    }
    clearTimeout(arc);
    // カードを行に戻す。補足は「許可した」「常に許可した」、拒否は右端に弱い字で「拒否した」（失敗ではない。変更にも数えない）
    swapHeight(host, () => {
      box.remove();
      details.hidden = false;
      row.classList.remove("tc-waiting");
      const said = el("span", "tc-note", ok ? (forever ? t("chat.approval.allowedAlways") : t("chat.approval.allowed")) : "");
      line.querySelector(".tc-note")?.remove();
      if (ok) line.querySelector(".tc-res").before(said);
      fadeIn(details);
      // 結果が確認より先に届いていたら（tc-done / tc-error）、終わった行に弧を付けない
      const finished = row.classList.contains("tc-done") || row.classList.contains("tc-error");
      if (ok) { if (!finished) markRunning(row); }
      else if (!finished) line.querySelector(".tc-res").textContent = t("chat.approval.denied");
    });
    bundleOf(row)?.paint();
    act.afterPermission(undefined, { suspend: ok });
  };
  allow.onclick = () => settle(true);
  deny.onclick = () => settle(false);
  always.onclick = () => settle(true, true);

  markWaiting(row);
  swapHeight(host, () => { details.hidden = true; row.append(box); });
  fadeIn(box);
  bundleOf(row)?.reveal(row);
  // よそで片付いた。行へ戻すだけ（どう答えたかは分からない。結果はツールの流れで届く）
  openCards.add(ev.id, { el: box, sending: () => Boolean(box.dataset.sending), fold: () => foldApprovalRow(ev.id, { box, row, details, host, act }) });
  return box;
}

/** ツールの行の中の承認を、答えを待たずに畳んで普通の行へ戻す（rowApprovalCard・computerApproval の行） */
function foldApprovalRow(id, { box, row, details, host, act = activity }) {
  if (!box.isConnected) return;   // 答えて、もう行へ戻っている
  swapHeight(host, () => {
    box.remove();
    if (details) { details.hidden = false; fadeIn(details); }
    row.classList.remove("tc-waiting");
  });
  bundleOf(row)?.paint();
  act.afterPermission();
}

/**
 * Chrome の操作待ちのカード（waitingCards の browserHandoff。web/browser-handoff-card.mjs）。ターンが終わっても残り、
 * 一覧の同じカードで中身を替え、一覧から消えたら畳む。
 */
const handoffCards = new Set();
/** Chrome の操作待ちのカードの見出しの名前を引き直す（エージェントの一覧・会話の一覧が届いた後）。外れたカードは台帳から落とす */
function renameHandoffCards() {
  for (const rename of [...handoffCards]) if (!rename()) handoffCards.delete(rename);
}
function browserHandoffCard(ev, into = null) {
  const m = el("div", "m card");
  const card = el("div", "card");
  m.append(card);
  const head = el("div", "card-head");
  // 接続の案内は承認（承認を待っている）、人への依頼は Chrome の操作待ち
  head.append(...markedHead(t("chat.approval.heading", { mark: MARK }), handoffMark(t, ev.browserHandoff)));
  const actions = el("div", "card-actions");
  // リモートの端末では「この端末で操作する」（右の欄の Chrome の映像で操作する）を足す。人が操作している間の「画面を開く」は右の欄にその会話の映像を開く
  const operateHere = window.plyRemote ? async (target) => (await chromePanel?.measure(null, { target })) ?? null : null;
  const openScreen = (target) => chromePanel?.openAiTab(target);
  const answer = (...args) => waitingReady ? cmd(...args) : Promise.reject(new Error(t('app.notConnected')));
  const view = browserHandoffView(ev, { el, t, cmd: answer, operateHere, openScreen, spinner: runMark, agentName: chromeAgentName, onChange: (buttons, res) => actions.replaceChildren(res, ...buttons) });
  const desc = el("span", "desc", view.summary());
  head.append(desc);
  card.append(head, view.body, actions);
  placeCard(m, ev, into);
  // 名前が後から分かる（エージェントの一覧・会話の一覧が届く）と、見出しと本文の名前を引き直す
  const rename = () => {
    if (!desc.isConnected || card.classList.contains("done")) return false;   // 畳んだ・外れたカードは描き直さない（ボタンを戻さない）
    view.refresh();
    desc.textContent = view.summary();
    return true;
  };
  handoffCards.add(rename);
  registerRelayCard(ev, { m, card, head, code: null, actions, res: view.res, buttons: [], removeOnFold: [view.body],
    settled: (settledEv) => handoffSettledLine(t, settledEv), onUpdate: (patch) => { view.update(patch.browserHandoff); rename(); } });
  return m;
}

/**
 * 端末の依頼元に出る、ホストの Chrome の操作待ちのカード（web/chrome-wait-card.mjs、ADR 0204）。1 会話 1 枚。
 * 状態の変わり（setup → permission → denied）は一覧の同じカードで中身を替え、一覧から消えたら ◇ の 1 行に縮む。
 * 「許可」は出さない。押せるのは「Chrome を使わずに続けてもらう」（子へは「人が Chrome を使わずに続けるよう選んだ」と返る）
 */
function chromeWaitCard(ev, into = null) {
  const m = el("div", "m card");
  const card = el("div", "card cw-card");
  card.setAttribute("role", "group");
  m.append(card);
  const head = el("div", "card-head");
  head.append(...markedHead(t("chat.approval.heading", { mark: MARK }), t("chat.browserHandoff.headingMark")));
  head.append(el("span", "desc", ev.title ?? ""), el("span", "relay-host", t("chat.approval.relay.host", { host: ev.remote.hostName })));
  card.setAttribute("aria-label", `${t("chat.browserHandoff.headingMark")} ${ev.title ?? ""}`.trim());
  const view = chromeWaitView(ev, { el, t, cmd, spinner: runMark, foldElsewhere });
  const actions = el("div", "card-actions");
  actions.append(view.res, view.skip);
  card.append(head, view.body, actions);
  placeCard(m, ev, into);
  const host = ev.remote.hostName;
  registerRelayCard(ev, { m, card, head, code: null, actions, res: view.res, buttons: [], removeOnFold: [view.body],
    doneKind: t("chat.browserHandoff.headingMark"),
    doneLine: ({ by, allow }) => chromeSettledLine(t, { by, allow, reason: ev.chromeWait?.reason, host }),
    setOnline: (online) => { if (card.classList.contains("done")) return; card.classList.toggle("relay-offline", !online); view.setOnline(online); },
    onUpdate: (patch) => view.update(patch.chromeWait),
    onSettle: () => view.settle() });
  // 「詳細を見る」は registerRelayCard が足す。足の並びは 待った時間 / 詳細を見る / Chrome を使わずに続けてもらう
  actions.prepend(view.res);
  // 待った時間の字を今に合わせる。カードが外れたら止める
  const timer = setInterval(() => { if (!m.isConnected || card.classList.contains("done")) clearInterval(timer); else view.tick(); }, 30_000);
  return m;
}

function permissionCard(ev, into = null) {
  if (ev.browserHandoff) return browserHandoffCard(ev, into);
  if (ev.chromeWait && ev.remote) return chromeWaitCard(ev, into);
  if (into?.matches?.(".tc")) return rowApprovalCard(ev, into);
  const m = el("div", "m card");
  const card = el("div", "card");
  m.append(card);
  const head = el("div", "card-head");
  head.append(...markedHead(t("chat.approval.heading", { mark: MARK }), t("chat.approval.headingMark")));
  if (ev.browserSite) card.classList.add('browser-site-approval');
  if (!ev.browserSite) head.append(el("span", "tool", ev.toolName ?? ""));
  head.append(el("span", "desc", ev.title ?? ""));
  // ホストの子の承認の中継（端末の会話のカード。見出しに ⇄ ホスト名）。ホストの側の子のカードには、依頼元でも答えられる 1 行
  if (ev.remote) head.append(el("span", "relay-host", t("chat.approval.relay.host", { host: ev.remote.hostName })));
  card.append(head);
  if (ev.remoteOrigin) card.append(el("p", "relay-note", t("chat.approval.relay.hostCanAnswer", { device: ev.remoteOrigin.deviceName })));

  let input = ev.input;
  const preview = ev.inputPreview ?? JSON.stringify(input ?? {}, null, 2);
  const short = preview.length > 1200 ? preview.slice(0, 1200) + NL + "…" : preview;
  const code = el("div", "code-block");
  const pre = el("pre");
  pre.append(el("code", null, short));
  code.append(pre);
  if (!ev.browserSite) card.append(code);

  // Browser grants are owned by Pleiad, independent of backend tool permissions.
  const canAlways = ev.canAlways && (ev.browserSite || capsOf(activeBackendId()).alwaysAllow !== false);
  const actions = el("div", "card-actions");
  actions.append(el("span", "res", ev.browserSite ? '' : t("chat.approval.blocking")));
  const always = el("button", "btn", ev.browserSite ? t('settings.browser.confirm.alwaysSite') : t("chat.approval.always"));
  always.type = "button";
  const deny = el("button", "btn btn-quiet", ev.browserSite ? t('settings.browser.confirm.deny') : t("chat.approval.deny"));
  deny.type = "button";
  const allow = el("button", "btn btn-primary", ev.browserSite ? t('settings.browser.confirm.once') : t("chat.approval.allow"));
  allow.type = "button";
  if (ev.browserSite) { actions.append(allow); if (canAlways) actions.append(always); actions.append(deny); }
  else { if (canAlways) actions.append(always); actions.append(deny, allow); }
  let editApproval = approvalEditor(ev, card);
  if (ev.lazyInput && !ev.browserSite) {
    const load = el("button", "btn btn-quiet approval-input-load", t("dialog.work.showFull"));
    load.type = "button";
    load.onclick = async () => {
      load.disabled = true;
      load.textContent = t("timeline.tool.inputLoading");
      try {
        const full = await fetchToolInput({ ...ev.lazyInput, id: ev.id, sessionId: ev.sessionId, waiting: true });
        if (!load.isConnected || !state.waitingCards.has(ev.id)) return;
        input = full;
        pre.firstChild.textContent = JSON.stringify(full, null, 2);
        load.remove();
        editApproval = approvalEditor({ ...ev, input: full }, card);
        card.append(actions);
      } catch {
        load.disabled = false;
        load.textContent = `${t("timeline.tool.inputFailed")} · ${t("timeline.tool.inputRetry")}`;
      }
    };
    code.append(load);
  }
  card.append(actions);

  // 押したらサーバーが受け取るまで「◯◯を送っています…」（ボタンは止め、カードは待っている形のまま）。
  // 受け取ってから決着の一行に畳む。失敗したら押す前の形に戻し、左端の一行を理由に替えて押し直せるようにする
  // （docs/design-system.md §4.5。自動で送り直さない。承認は判断なので、つながった後に利用者がもう一度押す）
  const res = actions.querySelector(".res");
  const buttons = [always, deny, allow];
  const verb = (ok, forever) => (ok ? (forever ? t("chat.approval.always") : t("chat.approval.allow")) : t("chat.approval.deny"));
  const settle = async (ok, forever = false) => {
    if (card.dataset.sending) return;
    card.dataset.sending = "1";
    for (const b of buttons) b.disabled = true;
    res.className = "res";
    res.replaceChildren(el("span", null, t("chat.approval.sending", { action: verb(ok, forever) })));
    const arc = setTimeout(() => res.prepend(runMark()), 150);
    try {
      // 拒否の理由はエージェントに返る。画面の言語ではなく会話の言語で返すよう、文ではなく印を送る（サーバーが会話の言語で訳す）
      await cmd("resolvePermission", { id: ev.id, allow: ok, always: forever, ...(ok ? editApproval() : { messageKey: "userDenied" }) });
    } catch (e) {
      clearTimeout(arc);
      delete card.dataset.sending;
      // 先によそで片付いていた。失敗ではないので、押す前の形には戻さず畳む
      if (alreadyResolved(e, ev.id)) return foldElsewhere(ev.id);
      for (const b of buttons) b.disabled = false;
      res.className = "res fail";
      res.setAttribute("role", "alert");
      res.replaceChildren(`✕ ${t("chat.approval.sendFailedInline", { action: verb(ok, forever), error: e.message })}`);
      return;
    }
    clearTimeout(arc);
    // 待ち一覧の更新が回答の応答より先に届き、カードが畳まれていることがある。
    if (card.classList.contains("done")) return;
    m.classList.add("done");
    m.closest(".mw")?.classList.add("done");
    card.classList.add("done");
    for (const rest of head.querySelectorAll(".card-kind-rest")) rest.remove();
    head.querySelector(".card-kind").textContent = t("chat.approval.done");
    head.append(el("span", "res", `${ok ? (forever ? t("chat.approval.allowedAlways") : t("chat.approval.allowed")) : t("chat.approval.denied")} · ${hhmm(new Date())}`));
    actions.remove();
    // 決着後は一行に畳み、押せば承認したときの入力をその場で開ける（何を許可・拒否したかを後からたどれる）
    if (!ev.browserSite) foldSettledCard(card, head, code, approvalTarget(input));
    activity.afterPermission(ok ? t("activity.runningTool", { tool: ev.toolName }) : t("activity.continuing"));
  };
  allow.onclick = () => settle(true);
  deny.onclick = () => settle(false);
  always.onclick = () => settle(true, true);
  placeCard(m, ev, into);
  registerRelayCard(ev, { m, card, head, code, actions, res, buttons });
  return m;
}

/** ホストの画面でしか答えられない承認の知らせ（答えるボタンは無い。「詳細を見る」は作業の窓のそのタスクの詳細を開く） */
function hostOnlyCard(ev, into = null) {
  const m = el("div", "m card");
  const card = el("div", "card");
  m.append(card);
  const head = el("div", "card-head");
  head.append(...markedHead(t("chat.approval.heading", { mark: MARK }), t("chat.approval.headingMark")));
  head.append(el("span", "desc", ev.title ?? ""), el("span", "relay-host", t("chat.approval.relay.host", { host: ev.remote.hostName })));
  // 「ホストで開く」は作業の窓の詳細の頭にあり、デスクトップ版の手元の窓にしか無い。ほかの端末では入口を書かない
  const viaDesktop = window.plyDesktop?.openRemoteSession && !window.plyRemote;
  card.append(head, el("p", "relay-note strong", viaDesktop ? t("chat.approval.relay.hostOnlyDesktop") : t("chat.approval.relay.hostOnly")));
  const actions = el("div", "card-actions");
  const res = el("span", "res");
  actions.append(res);
  card.append(actions);
  placeCard(m, ev, into);
  registerRelayCard(ev, { m, card, head, code: null, actions, res, buttons: [], hostOnly: true });
  return m;
}

// 出ている承認・質問のカード（permission id → カードの集合。web/card-roll.mjs）。ほかで片付いたときに畳むための名簿。
// 同じ承認のカードが 2 か所に出ることがある（ホストの子の承認は、依頼元の会話と作業の窓の詳細の両方）ので、id ごとに集合で持つ。
// 端末の会話のカード（ev.remote）はホストのオフラインでボタンを止め、ホストで先に答えられたら 1 行に畳む。
// ホストの側の子のカード（ev.remoteOrigin）は、端末で答えられたら 1 行に畳む（docs/remote.md §4.5、ADR 0146）。
const openCards = createCardRoll();
const alreadyResolved = (err, id) => err?.code === 'ALREADY_RESOLVED' || !state.waitingCards.has(id);
const foldElsewhere = id => openCards.fold(id, { by: 'elsewhere' });
let waitingHost, waitingRevision = -1, waitingReady = false;
let waitingTrace = false, waitingConnection;
const tracedWaitingNodes = new WeakSet();

function traceWaiting(phase, revision, { id }, surface) {
  const entry = { phase, revision, id, connectionId: waitingConnection, surface };
  console.debug('[waitingCards]', JSON.stringify(entry));
  if (!browserEmbedded) slowClient.recordWaiting(entry);
}

function traceWaitingDraw(card, node, surface) {
  if (!waitingTrace || !node || tracedWaitingNodes.has(node)) return;
  const revision = waitingRevision;
  const generation = transport.generation;
  requestAnimationFrame(() => {
    if (generation !== transport.generation || !node.isConnected || tracedWaitingNodes.has(node)) return;
    tracedWaitingNodes.add(node);
    traceWaiting('drawn', revision, card, surface);
  });
}

function applyWaitingCards(ev) {
  if (ev.hostInstance !== waitingHost || !Number.isSafeInteger(ev.revision) || !Array.isArray(ev.cards)) return;
  const fresh = ev.revision > waitingRevision;
  if (waitingTrace) {
    waitingConnection = ev.connectionId;
    for (const card of ev.cards) traceWaiting(fresh ? 'received' : 'ignored', ev.revision, card);
  }
  if (ev.revision < waitingRevision || (!fresh && waitingReady)) return;
  waitingReady = true;
  if (!fresh) return;
  waitingRevision = ev.revision;
  const previous = state.waitingCards;
  state.waitingCards = new Map(ev.cards.map(card => [card.id, card]));
  const resolutions = new Map((ev.resolutions ?? []).map(r => [r.id, r]));
  if (!sessionLoads.isPending(state.displayLoad)) {
    openCards.prune();
    for (const [requestId, entries] of settingCardsOpen) {
      for (const entry of entries) if (!entry.m.isConnected) entries.delete(entry);
      if (!entries.size) settingCardsOpen.delete(requestId);
    }
  }
  for (const id of openCards.ids()) {
    const card = state.waitingCards.get(id);
    if (card) {
      const before = previous.get(id);
      if (JSON.stringify(card.browserHandoff ?? card.chromeWait) !== JSON.stringify(before?.browserHandoff ?? before?.chromeWait))
        openCards.update(id, card);
      if (card.remote && card.remote.online !== before?.remote?.online)
        for (const entry of openCards.of(id)) entry.setOnline?.(card.remote.online !== false);
      continue;
    }
    const r = resolutions.get(id);
    // The submitting card shows its own response. Other copies fold immediately.
    const how = r?.by || (r && Object.hasOwn(r, 'by')) ? { by: r.by, allow: r.allow === true, peer: r.peer }
      : previous.get(id)?.browserHandoff && r ? { by: 'handoff', settled: r } : { by: 'elsewhere' };
    openCards.fold(id, how, { keepSending: true });
  }
  for (const card of state.waitingCards.values()) {
    if (modalChild?.id === card.sessionId && state.current !== card.sessionId) modalChildPermission(card);
  }
  const detail = bg.view;
  const detailThread = detail?.item && !detail.liveChild && $('workBody').querySelector(':scope > .bg-thread');
  if (detailThread) paintDetailWaitingCards(detailThread, detail.item, detail);
  if (state.current && !state.loadingSession && !sessionLoads.isPending(state.displayLoad)) paintPendingPerms(state.current);
  channelsUi.onEvent(ev);
  browserEntry?.paint();
  browserSettings.chromeRepaint();
  paintComputerWait();
  if (syncWaitingStatus()) renderSessions();
  syncStopAndResume();
  controls.fit();
  syncWorkEntry();
  if ($('workDialog').open) renderBackground({ skipDetailRead: true });
  paintDelegateCards();
}

function registerRelayCard(ev, parts) {
  // removeOnFold・desc は、見出しの要約と本文が code の外にあるカード（コンピューターの操作の承認）が、畳むときに本文を外して要約を見出しへ移すため
  const { m, card, head, code, actions, res, buttons, question = false, hostOnly = false, removeOnFold = [], desc = "", settled = null, doneKind = "", doneLine = null } = parts;
  const blocking = ev.remote ? null : t("chat.approval.blocking");
  if (ev.remote && !detailCardMode) {
    // 詳細を見る（作業の窓のそのタスクの詳細。経過・同じカードで答えられる。どの端末の画面でも開ける）。詳細の中のカードには出さない
    const view = el("button", "btn btn-quiet", t("chat.approval.relay.viewDetail"));
    view.type = "button";
    view.onclick = () => openWork(`t:${ev.remote.taskId}`);
    actions.prepend(view);
  }
  const setOnline = parts.setOnline ?? ((online) => {
    if (hostOnly || card.classList.contains("done") || card.dataset.sending) return;
    for (const b of buttons) b.disabled = !online;
    card.classList.toggle("relay-offline", !online);
    res.className = online ? "res" : "res strong";
    res.replaceChildren(online ? (blocking ?? "") : t("chat.approval.relay.offline", { host: ev.remote.hostName }));
    if (!online) res.setAttribute("role", "status"); else res.removeAttribute("role");
  });
  const fold = ({ by, allow, peer, settled: settledEv }) => {
    const threadCard = m.closest('.th-perms .mw');
    if (threadCard) { threadCard.remove(); return; }
    // 誰がどこで答えたか分からない決着（つなぎ直しで消えた・タスクが止まった）は、カードごと下げる
    if (!by) { (m.closest('.mw') ?? m).remove(); activity.afterPermission(); return; }
    if (card.classList.contains("done")) return;
    const what = question ? t("chat.approval.relay.answered") : allow ? t("chat.approval.allowed") : t("chat.approval.denied");
    // Chrome の操作待ちの中継は、ホストでつながった・断った・子が待つのをやめた、をカード自身の字で 1 行にする（◇ とその 1 行だけ）
    const own = doneLine && by !== "elsewhere" && by !== "handoff" ? doneLine({ by, allow, peer }) : null;
    parts.onSettle?.();
    // この端末（の別の窓）で答えた決着は、ふつうの承認と同じ「許可した · 時刻」。ホストで先に答えられたら「ホスト名で…」、ホストの子のカードは「端末名で…」。
    // 別の場所（別の窓・子の会話の側・ターンの終わりや中断）で片付いたものは、どう答えたかを問わず「別の場所で処理されました · 時刻」
    const line = by === "handoff" && settled ? `${settled(settledEv)} · ${hhmm(new Date())}` : by === "elsewhere" ? `${t("chat.approval.elsewhere")} · ${hhmm(new Date())}`
      : ev.remote ? (by === "device" ? `${what} · ${hhmm(new Date())}` : t("chat.approval.relay.answeredByHost", { host: peer || ev.remote.hostName, what, time: hhmm(new Date()) }))
      : t("chat.approval.relay.answeredByDevice", { device: peer || ev.remoteOrigin?.deviceName || "", what, time: hhmm(new Date()) });
    m.classList.add("done");
    m.closest(".mw")?.classList.add("done");
    card.classList.add("done");
    for (const rest of head.querySelectorAll(".card-kind-rest")) rest.remove();
    head.querySelector(".card-kind").textContent = own ? `${own} · ${hhmm(new Date())}` : question ? t("chat.ask.done") : doneKind || t("chat.approval.done");
    if (own) {
      head.querySelector(".desc")?.remove();
      head.querySelector(".relay-host")?.remove();
    } else {
      if (desc) head.append(el("span", "desc", desc));
      head.append(el("span", "res", line));
    }
    card.querySelector(".relay-note")?.remove();
    for (const n of removeOnFold) n.remove();
    actions.remove();
    if (code && !ev.browserSite) foldSettledCard(card, head, code, approvalTarget(ev.input));
    activity.afterPermission();
  };
  // 同じ承認のカードが依頼元の会話と詳細の両方に出ることがある。先に答えた方で決まり、残りは同じ決着で畳む（名簿は id ごとの集合）
  openCards.add(ev.id, { el: m, sending: () => Boolean(card.dataset.sending), setOnline, fold, update: (patch) => parts.onUpdate?.(patch) });
  if (ev.remote && ev.remote.online === false) setOnline(false);
}

/**
 * 承認・質問のカードを筋へ出す。届いたときと、その会話を開き直したときの両方から通る。
 * 同じ承認を二度描かない（枝の切り替えでは筋の前半が残るため）。
 */
function renderPermission(ev) {
  if (thread.querySelector(`.mw[data-key="perm:${CSS.escape(ev.id)}"], [data-perm-id="${CSS.escape(ev.id)}"]`)) return;
  // ホストの画面でしか答えられない承認（設定の変更など。ホストの子の承認の中継）は、答えるボタンの無い知らせのカード
  if (ev.remote?.hostOnly) { closeTurnEl(); activity.show(t("activity.waitingApproval")); return hostOnlyCard(ev); }
  // 設定の変更の承認（ply_control の guarded。ADR 0082）。読めなければ（形が違う）ふつうの承認として出す
  // 秘密情報の入力のカード（secrets.request。ADR 0217）
  if (ev.secretRequest?.requestId) {
    closeTurnEl();
    return secretRequestCard(ev);
  }
  const settingChange = ev.settingChange ? approvalChange(ev.settingChange) : null;
  if (settingChange) {
    closeTurnEl();
    return settingChangeApproval(ev, settingChange);
  }
  // Chrome の操作待ち（hand_to_user・接続の案内）。ターンの外でも残る札なので、稼働表示は「承認を待っている」にする
  if (ev.browserHandoff) {
    closeTurnEl();
    if (isRunningHere()) activity.show(t("activity.waitingApproval"));
    return browserHandoffCard(ev);
  }
  // アプリの承認（コンピューターの操作）。アプリが読めなければ（形が違う）ふつうの承認として出す
  const computerApp = ev.computerApp ? approvalApps(ev.computerApp) : null;
  if (computerApp) {
    const row = computerApprovalRow(ev);
    if (row) { markWaiting(row); activity.suspend(); return computerApproval(ev, computerApp, row); }
    closeTurnEl();
    activity.show(t("activity.waitingApproval"));
    return computerApproval(ev, computerApp, null);
  }
  // 実行中の行は元の所属へ戻して承認カードにする。本文が先に来てまとまりを閉じた場合も同じ。
  const row = ev.kind !== "question" && !ev.lazyInput && !ev.browserSite && ev.toolUseID ? state.toolCards.get(ev.toolUseID) : null;
  if (row?.isConnected && (row.classList.contains("tc-at-end") || bundleOf(row)?.live)) {
    markWaiting(row);
    activity.suspend();   // 承認カードが「承認を待っている」を語る
    return permissionCard(ev, row);
  }
  closeTurnEl();
  // 質問は承認ではない。専用のカードで選択肢を出す
  if (ev.kind === "question") {
    activity.show(t("activity.waitingAnswer"));
    const card = questionCard(ev);
    if (card) return card;
  }
  activity.show(ev.chromeWait && ev.remote ? t("activity.waitingChrome") : t("activity.waitingApproval"));
  return permissionCard(ev);
}

/** 開いている会話で、まだ答えていない承認を描き直す。clearThread() の後に呼ぶ。 */
function paintPendingPerms(id) {
  for (const ev of state.waitingCards.values()) if (ev.sessionId === id) traceWaitingDraw(ev, renderPermission(ev), 'conversation');
}

// main が返答を終え、裏の subagent などだけを待っている間（running のターン行の phase が waiting）は、
// 弧の代わりに衛星（§6）を置き、見出しを「サブエージェントを待っている」にする。
// その間に来る show()（subagent 側のツール名など）は text に覚えるだけで、見出しは変えない。

/** ターン行 -> 裏を待っているなら { n, label }、そうでなければ null */
// 委譲した Pleiad タスク（ply_delegate の子の会話）も、この会話の裏で動いている子として数える
const behindOf = (t) => (t?.phase === "waiting"
  ? behindOfTasks([...(t.background ?? []), ...liveTasksOf(state.work.tasks, t.sessionId)], { waiting: true }) : null);
/**
 * この画面の会話が裏を待っているか。ターンが走っていればターン行（Claude の phase: waiting）、
 * 走っていなければ running の background（Codex: ターンは終わったがバックグラウンド端末が残っている）
 */
function behindHere() {
  const t = (state.work.turns ?? []).find(belongsHere);
  if (t) return behindOf(t);
  const b = (state.work.background ?? []).find(belongsHere);
  const all = [...(b?.tasks ?? []), ...liveTasksOf(state.work.tasks, state.current)];
  return all.length ? behindOfTasks(all) : null;
}

/** この会話で走っているターンが始まった時刻（この画面の時計の ms）。分からなければ null */
const turnStartHere = () => localTime((state.work.turns ?? []).find(belongsHere)?.startedAt);

// ---------------------------------------------------------------- イベント

/**
 * このイベントを今の画面に描いてよいか。
 * サーバは全部のタブに配るので、別セッションの流れが混ざりうる。
 * 自分が走らせているターンのものか、いま開いているセッションのものだけを描く。
 * ※ tests/unit/stream-routing.mjs に同じ規則を写してある。変えたら合わせること。
 */
function isMine(ev) {
  if (ev.type === "running") return true;      // 全体の状況。セッションに紐づかない
  const id = ev.sessionId;
  if (!id) return true;                       // セッションに紐づかないものは通す

  // 基準は「実行中かどうか」ではなく「いま何を表示しているか」。
  if (state.current) return id === state.current;

  // 新規セッションは最初の session イベントまで id が分からない。
  // 自分が送った直後だけ、しかも `first` の付いた session からのみ採用する
  // （本文の流れから拾うと、別タブが走らせたターンを取り違えうる。first の無い session は
  // 再開ターンのモデル通知でも流れるので、それを掴むと他所の id を自分のものにしてしまう）。
  if (state.awaitingSession && ev.type === "session" && ev.first) {
    state.current = id;
    syncWorkEntry();
    state.awaitingSession = false;
    // 自分が走らせたターン。サーバの running が id を載せて来るまでの間も「走っている」扱いにする
    // （ここで止まっていると見なすと、追記中の発言が途中で閉じられる）
    state.runningIds.add(id);
    state.submitting = false;
    syncTopbar();
    return true;
  }
  return false;
}

// ---- 途中送信の配達（server の userMessage.pending / userMessage.delivered）
//
// 受理（吹き出しを出す）と「エージェントに渡った」は別の瞬間。渡るまでの間だけ、吹き出しの下に
// 回る弧と一言を出す（docs/design-system.md §6。印は待っている間しか DOM に置かない）。
// 渡ったら「AIへ送信済み」に戻し、渡らないままターンが終わったら、次のターンで答えることを言う。
// mainView.apply の主だけの仕事（hooks が呼ぶ）
function turnFailedRow(ev, { mount = true } = {}) {
  // ターンの失敗は会話の出来事として残す。「✕ 失敗」は強い字（ツールの失敗と同じ語）
  const node = sys(html.t("chat.sys.failed", { head: t("timeline.result.failed"), error: ev.error ?? t("chat.sys.unknownReason") }, ["head"]), { mount });
  node.classList.add("turn-failed");
  // ログインの期限切れ（401）だけは、何が切れたかの一文と直す入口に替える（web/auth-expired.mjs。ADR 0212）
  if (ev.kind === 'auth' && ev.auth?.mode === 'connectorsLogin') {
    // 発言が渡らずに止まったら、直す入口は発言の下（送れませんでした）に出す。行は二重に出さない（発言の行が無いときだけここに出す）
    if (ev.undelivered && messageRow(ev.messageId)) node.hidden = true;
    else connectorsFailure(node, { sessionId: ev.sessionId, messageId: ev.messageId, ce: ev.connectorsError, layout: 'sys', pristine: ev.pristine === true, ev });
  } else if (ev.kind === 'auth' && ev.auth) authFailureRow(node, ev);
  return node;
}
function onStopping(ev) {
  // 別のタブで押した中断・開き直した会話でも、止まり終えるまで中断ボタンを押せなくする
  if (ev.sessionId && isRunningHere()) { state.stopping.add(ev.sessionId); syncRunState(); }
}
// 通ったターンでは、設定の行に期限切れを出しているなら、消えたかを読み直す（server が印を消す）
function onTurnOk() { if ([...state.auth.values()].some((st) => st?.expired)) refreshAuth().catch(() => {}); }
function onReplyArrived(ev, replay) {
  // 読み返している間に返答が終わったら、最新へのボタンに新着の印（リプレイと、ほかの会話・送信待ちへ戻っただけの分は数えない）
  if (!replay && !ev.requeued && (!ev.sessionId || ev.sessionId === state.current)) { nav.replyArrived(); toc.refresh(); }
}
function onTurnSettled(ev) {
  state.awaitingSession = false;
  state.submitting = false;
  if (ev.sessionId) { state.runningIds.delete(ev.sessionId); state.stopping.delete(ev.sessionId); resumeSettled(ev.sessionId); }
  syncRunState();
}
const messageRow = (messageId) => mainView.messageRow(messageId);
function markDelivery(row, kind) { mainView.markDelivery(row, kind); }
function ensureMessageRow(messageId, text, at, sentBy = null) { return mainView.ensureMessageRow(messageId, text, at, sentBy); }

/**
 * 送れなかった原因が「エージェントがまだ使えない」ことなら、原因の一文と、設定と同じ形の行をその場に出す（web/send-fail.mjs）。
 * 状態が変わるたびに描き直し（renderAuth → repaintSendFailures）、直ったら「再送する」が塗りになる。
 */
const sendFailures = new Set();
function paintFixableFailure(status, item) {
  const sid = state.current;
  const bid = item.args?.backend ?? state.sessions.find((s) => s.id === sid)?.backend ?? state.backendId;
  const b = state.backends.find((x) => x.id === bid);
  if (!b || window.plyRemote) return false;
  if (!fixable(usableNow().levels.get(b.id))) return false;
  const entry = { status, bid: b.id };
  const act = (action) => cmd('messageAction', { sessionId: sid, messageId: item.id, action }).catch((e) => composerError(e.message));
  entry.paint = () => {
    const level = usableNow().levels.get(entry.bid);
    paintSendFailure(status, { agent: rowAgent(b), st: state.auth.get(b.id), kit: agentRows, level, on: { resend: () => act('retry'), cancel: () => act('cancel') } });
  };
  entry.paint();
  status.classList.add('outbox-fix');
  sendFailures.add(entry);
  return true;
}
function repaintSendFailures() {
  for (const e of [...sendFailures]) { if (!e.status.isConnected) sendFailures.delete(e); else e.paint(); }
}
// 送れなかった時点で画面の状態が古く「使える」のままだったとき: 状態を読み直して、原因が分かれば行に出す（発言ごとに 1 回）
const failureChecked = new Set();
function recheckFailure(status, item) {
  if (failureChecked.has(item.id)) return;
  failureChecked.add(item.id);
  refreshAuth().then(() => { if (status.isConnected && status.classList.contains('outbox-status-failed')) paintFixableFailure(status, item); }).catch(() => {});
}

function markFailedMessage(row, item) {
  const status = row.querySelector('.outbox-status');
  // コネクターで止まった発言（ADR 0340 段 3）。描いた行は送信待ちの読み直しのたびに描き直さない（ログインを待っている間の姿を保つ）
  if (item.connectorsError) {
    if (status.dataset.connectors === item.id && status.isConnected) return;
    mainView.clearDeliveryTimer(row);
    delete row.dataset.deliveryPending;
    delete row.dataset.deliverySending;
    status.classList.remove('outbox-status-mark');
    status.classList.add('outbox-status-failed');
    status.dataset.connectors = item.id;
    connectorsFailure(status, { sessionId: state.current, messageId: item.id, ce: item.connectorsError, layout: 'outbox' });
    return;
  }
  if (status.dataset.connectors) { delete status.dataset.connectors; status.classList.remove('outbox-fix', 'conn-fail'); }
  mainView.clearDeliveryTimer(row);
  delete row.dataset.deliveryPending;
  delete row.dataset.deliverySending;
  status.classList.remove('outbox-status-mark');
  status.classList.add('outbox-status-failed');
  const reason = item.error ? ` · ${item.error}` : '';
  status.replaceChildren(el('b', null, t('chat.delivery.failed')), document.createTextNode(reason));
  if (paintFixableFailure(status, item)) return;
  recheckFailure(status, item);
  for (const [action, label] of [['retry', t('outbox.retry')], ['cancel', t('outbox.cancel')]]) {
    const button = el('button', 'btn', label);
    button.type = 'button';
    button.onclick = async () => {
      button.disabled = true;
      try { await cmd('messageAction', { sessionId: state.current, messageId: item.id, action }); }
      catch (e) { status.childNodes[1].textContent = ` · ${e.message}`; }
      finally { button.disabled = false; }
    };
    status.append(button);
  }
}

/**
 * 登録した Claude アカウントの claude.ai のコネクターで止まった発言・ターンの、直す入口（web/connectors-fail.mjs。ADR 0340 段 3）。
 * outbox: 発言は渡っていない（送信待ちの「送れませんでした」）。送り直しは送信待ちの再送（messageAction の retry）。
 * そうでなければ（ターンの途中で切れた）、ログインの期限切れの行と同じ巻き戻しの送り直し（resendFailedTurn）
 */
// claude.ai のログイン（使用量の認可）を待っている失敗の行（アカウントの id → 済んだ・失敗・取り消しを渡す口）
const connectorsLogins = new Map();
function connectorsLoginEvent(ev) {
  if (ev.kind !== 'usage-login' || !ev.accountId || !['done', 'error', 'cancelled'].includes(ev.phase)) return;
  const waiting = connectorsLogins.get(ev.accountId);
  connectorsLogins.delete(ev.accountId);
  for (const done of waiting ?? []) done(ev.phase);
}
function connectorsFailure(node, { sessionId, messageId, ce, layout, pristine = true, ev = null }) {
  const accountId = ce?.accountId ?? '';
  const name = (accountId && claudeAccounts.list().find((a) => a.id === accountId)?.name) || ce?.accountName || '';
  const outbox = layout === 'outbox' || ev?.undelivered === true;
  const b = ev ? state.backends.find((x) => x.id === ev.backend) : null;
  return paintConnectorsFailure(node, { ce, name, layout, on: {
    login: () => new Promise((resolve) => {
      const set = connectorsLogins.get(accountId) ?? new Set();
      set.add(resolve);
      connectorsLogins.set(accountId, set);
      claudeAccounts.open({ usageLogin: accountId });
    }),
    resend: async ({ auto }) => {
      if (outbox) { await cmd('messageAction', { sessionId, messageId, action: 'retry' }); return true; }
      return resendFailedTurn({ sessionId, messageId, node, auto, pristine, auth: ev?.auth, agent: b?.label ?? '' });
    },
    cancel: outbox ? () => cmd('messageAction', { sessionId, messageId, action: 'cancel' }).catch((e) => composerError(e.message)) : null,
    spinner: () => runMark(),
  } });
}

/** 送れなかった発言が会話に残っている（発言のある会話には一覧を出さず、送れなかった行で知らせる） */
function hasFailedOutbox() {
  return (outboxes.get(state.current) ?? []).some(m => m.status === 'failed');
}
function syncOutboxRows(messages) { mainView.syncOutboxRows(messages); }

function onEvent(ev, replay = false) {
  if (ev.type === 'botEnablementChanged') { memorySettings?.refresh(); return; }
  if (['tab:info', 'tab:holder', 'tab:page-request', 'tab:viewport', 'tab:downloads'].includes(ev.type)) { loadBrowserUnify().then(ui => ui.onEvent(ev)); return; }
  // 開いているファイルが変わった・ページの port が替わった（ADR 0295 の 6・8）。画面の中のタブは browser-unify がページへ届ける
  if (ev.type === 'page:changed') { loadBrowserUnify().then(ui => ui.onEvent(ev)).catch(() => {}); return; }
  if (ev.type === 'page:moved') {
    const port = ev.ports?.isolated;
    if (Number.isInteger(port) && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
      configureIsolatedOrigin({ port, mintOnce: origins => cmd('vizOnce', { origins }).then(r => r?.token ?? null) });
    }
    loadBrowserUnify().then(ui => ui.onEvent(ev)).catch(() => {}); return;
  }
  // bot・Channels・ルーティンの画面（web/channels/）。この画面の出来事ならここで終わる。ほかの出来事（permission など）も部品へ渡る
  // スレッドが動いた・投稿が増えた・既読が進んだ: 脇のスレッドの行を読み直す（まとめて 1 回）
  if (THREAD_INDEX_EVENTS.has(ev.type)) loadThreadIndexSoon();
  if (channelsUi.onEvent(ev, replay)) return;
  if (ev.type === 'notificationsChanged') { notificationInbox.onEvent(ev); return; }
  if (ev.type === 'todosChanged' || ev.type === 'todoListChanged') { sessionTodo.onEvent(ev); return; }
  if (ev.type?.startsWith('shell.')) return onShellEvent(ev);
  if (ev.type === 'completionReady') {
    completionNotifications.completed(ev, state.sessions.find(s => s.id === ev.sessionId), replay);
    // スマホのアプリでは、最初の作業が終わったときに「離れていても知らせますか？」を尋ねる
    // bot の会話（隠れた夜の整理・心拍を含む）の完了は、利用者が待っていた作業ではないので数えない
    if (ev.outcome !== 'error' && !ev.bot) void mobileNotify.completed(replay);
    return;
  }
  if (ev.type === 'notifyStatus') { notifySettings.event(ev); return; }
  if (ev.type === 'outbox') {
    outboxes.set(ev.sessionId, ev.messages);
    for (const m of ev.messages) settleReceipt(m.id);   // サーバーの送信待ちに載ったら、以後の姿はサーバーが決める
    if (state.current === ev.sessionId) { syncOutboxRows(ev.messages); noAgent?.sync(); }
    if (modalChild?.id === ev.sessionId) modalChild.view.syncOutboxRows(ev.messages);
    if (workComposer?.childId === ev.sessionId) workComposer.paintOutbox();
    return;
  }
  if (ev.type === "turnEnd" && ev.sessionId) {
    // ターンが終わったのに「送信中」のままの吹き出し（渡った合図が来なかった）は片付ける。失敗なら outbox が先に失敗へ替えている
    if (ev.sessionId === state.current && !ev.requeued) mainView.settleSending();
    const s = state.sessions.find(s => s.id === ev.sessionId);
    // requeued は完了ではない（何も届かず送信待ちへ戻った）。完了時刻も既読も触らない
    if (s && !ev.requeued) s.completedAt = ev.completedAt;
    // 中断で終わったら {at, reason}、ほかは null（docs/design-system.md「中断と再開」）。載せない古いサーバーでは触らない
    if (s && !ev.requeued && 'interrupted' in ev) s.interrupted = ev.interrupted ?? null;
    if (ev.sessionId === state.current && !state.loadingSession && !ev.requeued) {
      displayedCompletions.set(ev.sessionId, ev.completedAt);
      if (document.visibilityState === "visible") readCompletions.mark(ev.sessionId, ev.completedAt);
    }
    // Process completion for every session, before filtering events to the open conversation.
    state.runningIds.delete(ev.sessionId);
    // ターンを回した分だけ使用量が動く。ヘッダーのチップをそのエージェントの分だけ取り直す（読み直しの再生では取らない）
    if (!replay && !ev.requeued) headerUsage.turnEnded(s?.backend);
    renderSessions();
    if (ev.sessionId !== state.current) scheduleRefresh().catch(() => {});
  }
  if (ev.type === 'permission') {
    completionNotifications.waiting(ev, state.sessions.find(s => s.id === ev.sessionId), replay);
    return;
  }
  // 子の会話のモーダルが見ている会話の出来事なら、詳細を読み直す（間引いて。ADR 0315 の段 2）
  if (!replay) followDetail(ev);
  if (!replay && sessionLoads.capture(ev, state.current)) return;
  // 作業のダイアログが子の会話の実例で開いているなら、その会話の出来事は実例が描く（主が同じ会話を開いているときは主が描く）
  if (!replay && modalChild && routeModalChild(ev)) return;
  if (ev.type === "prefs") { state.prefs = ev.prefs ?? {}; if (connPrefsSig() !== connPrefsSeen) { connPrefsSeen = connPrefsSig(); repaintConn(); } applyLocale(ev.locale); paintAutoCompactionSettings(); memorySettings?.refresh(); browserSettings.paint(); computerSettings.paint(); refreshPreviewConfirmation(); sessionContext.refresh(); inputSettings.paint(); chatSuggestion.refresh(); return; }
  if (ev.type === 'autoCompactionSettings') { state.prefs.autoCompaction = ev.settings; paintAutoCompactionSettings(); document.dispatchEvent(new Event('ply-context-usage')); return; }
  if (ev.type === 'schedules') {
    state.schedules = ev.entries ?? [];
    paintOutbox(); renderSessions();
    channelsUi.schedulesChanged();   // スレッドへの返信の予定（kind post）の行
    return;
  }
  // どの口（画面・AI・CLI）から設定を変えても届く。prefs などの既存の配信が無い設定（コンテキストの既定）は、開いている設定の画面がここで取り直す
  if (ev.type === 'settingsChanged') { window.dispatchEvent(new CustomEvent('ply:settings-changed', { detail: ev })); voiceSettings.event(ev); if (ev.keys?.includes?.('voice')) voiceUi.refresh({ changed: true }); return; }
  // 通話に使うキーの選び直し・差し替え・削除（設定 › 通話。core/voice/host.mjs）
  if (ev.type === 'voiceChanged') { voiceSettings.event(ev); voiceUi.refresh({ changed: true }); return; }
  // API キーの登録・差し替え・削除・割り当て・確認の結果（設定 › API キー。core/api-keys.mjs）。キーを選ぶ 3 つの画面も取り直す
  if (ev.type === 'apiKeysChanged') { apiKeysSettings.event(ev); voiceSettings.event(ev); delegationSettings.event(ev); computerSettings.event(ev); plusSettings.event(ev); compatEndpoints.keysChanged(); return; }
  if (ev.type === 'secretsChanged') { apiKeysSettings.event(ev); return; }
  // 設定の変更の承認が決着した（どの端末で答えても・取り下げても）。開いているカードを 1 行に畳む（ADR 0088）
  if (ev.type === 'settingApproval') { settleSettingCards(ev); return; }
  if (ev.type === 'compactionSchedule') {
    if (ev.sessionId === state.current) { state.compactionAt = ev.at; paintContextStrip(); }
    return;
  }
  if (ev.type === 'conversationAutoCompaction') {
    const row = state.sessions.find(s => s.id === ev.sessionId);
    if (row) row.autoCompactionOff = ev.off;
    if (ev.sessionId === state.current) document.dispatchEvent(new Event('ply-context-usage'));
    return;
  }
  // 別の窓・別の端末（この窓も含む）で完了を確認した。一覧の青い丸だけが変わる
  if (ev.type === "read") { if (readCompletions.apply(ev.reads)) renderSessions(); return; }
  // Pleiad に登録した外部 MCP のログインの進み具合。会話には出さず、設定 › コンテキストと会話の右パネル（web/context.mjs・web/session-context.mjs）へ渡す
  if (ev.type === 'mcpAuth') { window.dispatchEvent(new CustomEvent('ply:mcp-auth', { detail: ev })); return; }
  // Claude のアカウントの claude.ai のログイン（claude auth login）の進み具合。設定のアカウントの画面へ渡す
  if (ev.type === 'claudeLogin') { claudeAccounts.loginEvent(ev); connectorsLoginEvent(ev); return; }
  // リモート（ホスト側）の状態とペアリング。承認のダイアログはどの画面にいても出す（web/remote.mjs）
  if (ev.type === 'remoteStatus' || ev.type === 'remotePairing') {
    // 端末の追加の承認待ちは、ホストの画面だけが OS の通知でも知らせる（端末の画面では許可できない）
    if (ev.type === 'remotePairing' && ev.phase === 'request' && state.osActions === true) completionNotifications.deviceWaiting(ev.request);
    remoteSettings.event(ev); residentSettings.event(ev); return;
  }
  // Pleiad Plus のアカウントの状態（設定 › Pleiad Plus）
  if (ev.type === 'plusStatus') {
    sessionTodo.onEvent(ev);
    plusSettings.event(ev); remoteSettings.event(ev); paintSideFoot();
    if (state.backends.some(b => b.id === openConnAgent && b.defaultConnectionLabel)) renderAuth();
    return;
  }
  if (ev.type === 'plusSyncStatus') { plusSettings.event(ev); paintSideFoot(); return; }
  // worktree が増えた・消えた。開いている右パネルの「残っている worktree」を取り直す
  // 委譲の子の worktree が片付くと、カードの「未取り込み」の印が変わる（worktree.live）
  if (ev.type === 'worktreesChanged') {
    gitPanel?.changed();
    sessionStore.invalidateWorktrees();
    sessionStore.invalidateTaskTrees();
    refreshWorktree().catch(() => {});
    if (state.current) loadTaskCards(state.current).then(repaintTasks).catch(() => {});
    return;
  }
  // 委譲の振り分けの設定・キー・使用量が変わった。設定 › 委譲を開いていれば取り直す
  if (ev.type === 'delegationRoutingChanged') { delegationSettings.event(ev); return; }
  // 使用枠の正本に新しい値が届いた・無効化した（backend が無ければ全部）。購読している面へ結果を配る
  if (ev.type === 'usageChanged') { ev.backend ? usageSource.changed(ev.backend).catch(() => {}) : usageSource.reload(); return; }
  // 依頼元が委譲の子の設定を替えた（ADR 0134）。持っている行なら読み直す（終わったタスクは running に載らないため）
  // Channels のスレッドの入れ物（watched.rows）にだけある行も読み直す（ADR 0347 第 3 段）
  if (ev.type === 'agentTaskChanged') {
    sessionStore.invalidateTaskTrees(ev);
    if (taskCards.rows.has(ev.taskId) || watched.rows.has(ev.taskId)) fetchTaskCards([ev.taskId]).catch(() => {});
    return;
  }
  if (ev.type === 'fork' || (ev.type === 'sessionsChanged' && ev.deleted)) sessionStore.invalidateLineage();
  if (!replay && ev.sessionId && (ev.type === 'rewind' || ev.type === 'turnEnd')) sessionStore.invalidateLineageHistory(ev.sessionId);
  // コンピューターの操作の状態（別の会話が操作中で待っている）。全部の会話の分が届くので、開いている会話の分だけ行に出す
  if (ev.type === 'computer.state') { onComputerState(ev); return; }
  // エージェントのブラウザー（PC の Chrome）への接続の状態。ホストの画面だけに届く（設定 › ブラウザー）
  if (ev.type === 'chromeBrowser') { chromeLink = ev.state ?? null; browserSettings.chromeEvent(ev); return; }
  // エージェントの Chrome の窓の状態（会話ごと。running・idle・stopped・paused）と、エージェントが押した位置。右パネルの「Chrome の窓」が置き場から引く（web/chrome-control.mjs）
  if (ev.type === 'chromeControl' || ev.type === 'chromeTap') { chromeControlStore.event(ev); if (ev.type === 'chromeControl') refreshTaskChromeWindows(); return; }
  // 会話の Chrome の窓の有無と、エージェントが操作中か（リモートの端末にも届く）
  if (ev.type === 'chromeWindow') { if (chromePanel ? chromePanel.windowEvent(ev) : chromeWindows.apply(ev)) { browserEntry?.paint(); paintChromeControl(); refreshTaskChromeWindows(); browserUnifyUi?.conversationsChanged?.(); } return; }
  if (ev.type === 'chromeProfile') { chromeProfilePill?.onProfileEvent(ev); refreshTaskChromeWindows(); return; }
  // 次のメッセージの候補（どの会話のものも覚える。開いている会話なら出す）。発言が入った会話の候補は捨てる
  if (ev.type === 'promptSuggestion' && ev.sessionId) {
    suggestions.set(ev.sessionId, ev.text);
    if (ev.sessionId === state.current) chatSuggestion.set(ev.text);
    return;
  }
  if (ev.type === 'userMessage' && ev.sessionId && !replay) dropSuggestion(ev.sessionId);
  // 渡った（会話の行になった）発言の受け取りは役目を終える（開いていない会話・子の会話の分も）
  if ((ev.type === 'userMessage' || ev.type === 'userMessage.delivered') && ev.messageId) settleReceipt(ev.messageId);
  if (ev.type === 'nextSettings' && typeof ev.worktreePending === 'boolean') {
    const row = state.sessions.find(s => s.id === ev.sessionId);
    if (row) row.worktreePending = ev.worktreePending;
  }
  // 子の会話のモーダルの入力欄の上の帯（文脈）は、子ごとの最後の値を持つ。メインの state.contextWindow とは別
  if (ev.type === 'contextWindow' && ev.sessionId) {
    childContext.set(ev.sessionId, ev);
    if (ev.sessionId === workComposer?.childId) syncWorkContext();
  }
  if (ev.type === 'compaction' && ev.sessionId) {
    if (ev.phase === 'start' || ev.phase === 'failed') childCompaction.set(ev.sessionId, ev); else childCompaction.delete(ev.sessionId);
    if (ev.sessionId === workComposer?.childId) syncWorkContext();
  }
  if (!isMine(ev)) {
    // 一覧に効くものだけは取り込む（画面には出さない）。セッションに紐づかないもの（statusIcon 等）はここへ来ない
    if (["status", "group", "title", "fork", "mode", "model", "cwd", "backend", "nextSettings"].includes(ev.type)) {
      // 家族の枝の名前が変わったなら、筋と分岐点の印にも出す
      if (ev.type === "title" && branches.has(ev.sessionId)) return scheduleRefresh().then(paintBranchNames).catch(() => {});
      // 開いている会話から枝が分かれた（fork イベントは子の id で来るのでここへ落ちる）
      if (ev.type === "fork") return scheduleRefresh().then(() => reloadBranches(ev)).catch(() => {});
      scheduleRefresh().catch(() => {});
    }
    return;
  }
  switch (ev.type) {
    case 'contextWindow': state.contextWindow = ev; paintContextStrip(); return;
    case 'compaction': acceptCompaction(ev); return;
    case 'contextRebuild': acceptRebuild(ev); return;
    case 'questionsClosed': acceptClosedQuestions(ev); return;
    // 本文を描く出来事（送った発言の行・進行中のターン・稼働表示・結果・提示）は本文の面が描く。画面全体の仕事は hooks
    case 'taskInstruction':
    case 'userMessage':
    case 'userMessage.delivered':
    case 'userMessage.dropped':
    case "text.delta":
    case "text.end":
    case "thinking.start":
    case "thinking.delta":
    case "tool.start":
    case "tool.result":
    case "activity":
    case 'taskNotice':
    case 'channelEvent':
    case 'interruptionNote':
    case "present":
      return mainView.apply(ev, replay);
    case 'modelSwitch':
    case "turnResult":
      if (!replay && ev.outcome === 'error' && ev.sessionId === state.current && state.endpoint?.startsWith('chatgpt-')) {
        compatEndpoints.invalidate();
        sessionStore.invalidateHeader();
        for (const b of state.backends.filter(chatGptAvailable)) connAsked.delete(b.id);
        syncTopbar().catch(() => {}); renderAuth();
      }
      trackSwitch(ev);
      return mainView.apply(ev, replay);
    case "sessionsChanged":
      if (ev.deleted === state.current) {
        // 開いていた会話が消えた（未送信の削除・sessions.delete。ADR 0147）。前の会話の文脈のメーター・圧縮の予約も持ち越さない
        state.current = null; clearThread(); loadDraft();
        state.messages = []; state.base = 0; state.contextWindow = null; state.compactionAt = null; state.compactionPhase = null; state.compactions = [];
        state.rebuilds = []; state.rebuildPhase = null; state.closedQuestions = [];
        paintContextStrip();
        refreshContextInfo().catch(() => {});
      }
      return refresh();
    // Claude Agent SDK の取得の状態（ADR 0208）。prompt は、同意が無いまま Claude の会話を始めようとした（取得の案内を開く）
    case 'claudeSdk': {
      if (!ev.status) break;
      const { prompt, ...status } = ev.status;
      setClaudeSdk(status);
      if (prompt) openSettings();
      break;
    }
    case 'claudeAccountsChanged':
      claudeAccounts.invalidate();
      forgetVocab(claudeAccounts.agent);
      delegationSettings.event({ change: 'accounts' });
      window.dispatchEvent(new CustomEvent('ply:claude-accounts-changed'));
      connAsked.clear(); renderAuth();
      try { channelsUi.connChanged(); } catch {}
      break;
    case 'agentAccountsChanged':
      agentAccounts.invalidate(ev.backend);
      forgetVocab(ev.backend);
      delegationSettings.event({ change: 'accounts' });
      connAsked.clear(); renderAuth();
      try { channelsUi.connChanged(); } catch {}
      break;
    case 'compatEndpointsChanged':
      compatEndpoints.invalidate();
      effortsLoader.invalidate(selection => Boolean(selection.endpoint));
      sessionStore.invalidateHeader();
      syncTopbar().catch(() => {});
      // 数と既定の印は取り直した一覧で描く（askConnLists が読み終えてから描き直す）
      connAsked.clear(); renderAuth();
      try { channelsUi.connChanged(); } catch {}
      // 設定 › 委譲の互換の接続先の候補（名前・「使えない（確認に失敗）」。ADR 0361）を取り直す
      try { delegationSettings.event({ type: 'delegationRoutingChanged', change: 'endpoints' }); } catch {}
      break;
    case "nextSettings": {
      // 送った瞬間、サーバーは予約を消す知らせを「走っている」より先に流す。取り直しを待つと、その間だけ
      // 「走っている、かつ行には古い予約」になり、止まっていた会話の帯が一瞬出る。知らせの値を先に行へ載せ、帯はここですぐ描く。
      // 消す知らせではチップを描き直さない（行のモデルはまだ予約の前の値で、描き直すと選んだモデルが一瞬戻る）。
      // 書く前に始まった取り直しが古い予約のまま届いても、settleNext が消した値を載せ直す。
      const row = ev.sessionId ? state.sessions.find((s) => s.id === ev.sessionId) : null;
      if (row && Object.hasOwn(ev, "nextSettings")) {
        const previous = row.nextSettings;
        row.nextSettings = ev.nextSettings;
        settledNext.set(ev.sessionId, {
          value: ev.nextSettings,
          // サーバーが効かせて消した予約（applied: true）だけ、古い取り直しがチップを予約の前へ戻さないように行へ写す。
          // 今の値に戻した・取り消しは applied を持たないので写さない（推測しない）
          applied: ev.applied === true && ev.nextSettings == null ? previous : null,
          worktreePending: typeof ev.worktreePending === "boolean" ? ev.worktreePending : row.worktreePending,
          version: refreshVersion,
        });
      }
      paintSettingsNotice();
      if (ev.nextSettings) syncTopbar().catch(() => {});
      return refresh().then(() => { shellComposer.sync(); paintWorktreeLines(); });
    }
    // エージェントの変更は会話に行を出さない（入力欄の「次のターンから」の行と引き継ぎの案内が持つ。ADR 0067）
    case "backend":
      return refresh().then(() => shellComposer.sync());
    case "auth":
      // アカウントのログイン（Claude 以外。web/agent-accounts.mjs）は accountId 付き
      if (ev.accountId) { agentAccounts.authEvent(ev); return; }
      return onAuthEvent(ev);

    case "session":
      if (ev.sessionId && state.current !== ev.sessionId) {
        state.current = ev.sessionId;
        syncTopbar();
      }
      return;

    // 設定の変化（状態・タイトル・承認モード・モデル・作業ディレクトリ・AI の分岐・指示の読み直し）は会話に行を出さない。
    // 結果は別の場所（脇の行・見出し・入力欄のチップと「次のターンから」・分岐の節）に出ている。誰がいつ変えたかは脇の行の「変更の記録」（ADR 0067）
    case "status":
      return refresh();

    case 'statusProgress': {
      // i18n-dynamic: pending.movingProgress
      // i18n-dynamic: pending.deletingProgress
      const pending = pendingStatuses.get(ev.to || ev.from);
      if (pending && pending.from === ev.from && pending.to === ev.to) {
        pending.done = ev.done; pending.total = ev.total;
        pending.text = t(pending.to ? 'pending.movingProgress' : 'pending.deletingProgress', { done: ev.done, total: ev.total });
        if (pending.visible) renderSessions();
      }
      return;
    }

    case "statusIcon":
      return refresh();

    // グループ（fork のまとまり）から外れた / 戻った。会話には何も出さない（脇の見た目だけが変わる）
    case "group":
      return refresh();

    case "title":
      return refresh().then(paintBranchNames);

    case "fork":
      // 今の会話の家族が増えたなら系譜を読み直し、分岐点の印を置き直す
      return refresh().then(() => reloadBranches(ev));

    case "rewind":
      // 同じ会話の中で巻き戻した（別の画面からの送り直しも）。履歴を静かに読み直す。
      // 自分が送り直しているときは、送り終えてから自分で読み直す（rewindSend）
      if (rewindingNow !== ev.sessionId) select(ev.sessionId, { reload: true }).catch(() => {});
      return;

    case "mode":
    case "model":
    case "cwd":
      return refresh();

    // 開始時と指示・Skills が変わっていた、またはコンテキストの設定が変わったので、送信時に自動で読み込み直した（core/server.mjs の runTurn）
    case 'contextRefreshed': {
      // 会話には行を出さない（タイトル行のプラグインの「変更あり」の点が消える。ADR 0067）。
      // 新しい記録はこの直後の contextUsage で届く。ここでは「変更あり」の印だけ先に消す
      if (state.contextInfo && state.contextInfoId === ev.sessionId) {
        state.contextInfo = { ...state.contextInfo, changed: { differs: false, paths: [], files: [] } };
        paintHeaderEntries();
        sessionContext.refresh();
      }
      return;
    }

    // ターンの開始（と MCP の接続後）に届く、この会話が読み込んだものの記録
    case 'contextUsage': {
      // 開始時刻・外した MCP などは sessionContext の戻りにしか無いので、同じ会話なら前の値を引き継ぐ
      const id = state.current ?? state.contextInfoId;
      const prev = state.contextInfoId === id ? state.contextInfo : null;
      state.contextInfo = { ...prev, pending: false, error: false, report: ev.report, owners: ev.report?.owners, pinned: isManagedContext(ev.report), changed: { differs: false, paths: [], files: [] },
        plyParts: ev.plyParts ?? prev?.plyParts ?? null };
      state.contextInfoId = id;
      paintHeaderEntries();
      sessionContext.refresh();
      return;
    }

    case "running":
      // 走っている本数はサーバが持っている。こちらはそれに合わせるだけ
      applyRunning(ev);
      return;

    case "turnEnd":
      mainView.apply(ev, replay);
      // git の状態（ブランチ・変更の数）はターンの終わりに取り直す。開いている git パネルも（ADR 0085）
      if (ev.sessionId && ev.sessionId === state.current) {
        state.git.fetchKey = null;
        refreshGit({ force: gitPanel?.isOpen() === true }).catch(() => {});
        gitPanel?.changed();
      }
      // 右パネルの Hooks の「発火の記録」はターンの終わりに会話へ残る。開いていれば取り直す
      if (ev.sessionId && ev.sessionId === state.current && sessionContext.isOpen()) sessionContext.refresh();
      return refresh();
  }
}

/** running イベント / running コマンドの戻り。走っているもの・待っているものを一覧と稼働表示へ */
function syncWaitingStatus() {
  const waiting = new Set();
  const chromeOnly = new Set(), answerOnly = new Set();
  for (const card of state.waitingCards.values()) {
    const id = card.sessionId;
    if (!id) continue;
    const chrome = Boolean(card.browserHandoff || card.chromeWait);
    const question = card.kind === 'question';
    if (!waiting.has(id)) {
      waiting.add(id);
      if (chrome) chromeOnly.add(id);
      if (question) answerOnly.add(id);
    } else {
      if (!chrome) chromeOnly.delete(id);
      if (!question) answerOnly.delete(id);
    }
  }
  const changed = !sameSet(waiting, state.waitingIds) || !sameSet(chromeOnly, state.chromeWaitIds) || !sameSet(answerOnly, state.answerWaitIds);
  state.waitingIds = waiting;
  state.chromeWaitIds = chromeOnly;
  state.answerWaitIds = answerOnly;
  return changed;
}

function applyRunning(work) {
  const previous = state.work.turns ?? [];
  state.work = work ?? { count: 0, turns: [], subagents: [], background: [] };
  worktreeTurnsChanged(previous, state.work.turns ?? []);
  syncTaskCards();
  const running = new Set((state.work.turns ?? []).map((t) => t.sessionId).filter(Boolean));
  const behind = new Map();
  for (const t of state.work.turns ?? []) {
    const b = behindOf(t);
    if (b && t.sessionId) behind.set(t.sessionId, b.n);
  }
  // ターンの外で裏に残っている作業（Codex の端末）。ターンが走っていればそちらが優先（弧）
  // 委譲したタスクが終わっていない依頼元の会話も衛星（ターンが走っていれば behindOf が数える）
  const idle = new Set([...(state.work.background ?? []).map((x) => x.sessionId), ...(state.work.tasks ?? []).map((x) => x.parentSessionId)]);
  for (const id of idle) {
    if (!id || running.has(id)) continue;
    const tasks = [...((state.work.background ?? []).find((x) => x.sessionId === id)?.tasks ?? []), ...liveTasksOf(state.work.tasks, id)];
    const b = behindOfTasks(tasks);
    if (b) behind.set(id, b.n);
  }
  // ターンが始まった会話は中断ではなくなる（サーバーも次の一覧で null を返す）
  let resumed = false;
  for (const s of state.sessions) if (s.interrupted && running.has(s.id)) { s.interrupted = null; resumed = true; }
  for (const id of running) if (resumeSettled(id)) resumed = true;
  // 4 秒ごとの放送で印が変わっていなければ一覧を描き直さない
  const changed = resumed || !sameSet(running, state.runningIds)
    || behind.size !== state.bgWaiting.size || [...behind].some(([id, n]) => state.bgWaiting.get(id) !== n);
  state.runningIds = running;
  // 中断中の印はサーバの turn.info.stopping が正。走り終えた会話の分は外す
  for (const t of state.work.turns ?? []) if (t.stopping && t.sessionId) state.stopping.add(t.sessionId);
  for (const id of [...state.stopping]) if (!running.has(id)) state.stopping.delete(id);
  state.bgWaiting = behind;
  if (state.current && state.runningIds.has(state.current)) state.submitting = false;
  syncRunState();
  activity.sync();
  paintSettingsNotice();
  if (changed) renderSessions();
  // バックグラウンドはこの会話の分だけ稼働表示に出す。他所の分は一覧の行に付く
  syncWorkEntry();
  restorePastSubagents(state.current);
  restoreChildSubagents();
  // 開いているダイアログは一覧を描き直し、選んでいる子が動いていれば続きを読み直す（読んでいる位置は保つ）
  if ($("workDialog").open) renderBackground();
  // 会話の中の委譲カード（振り分けの記録・やり直しの行）
  paintDelegateCards();
  // 走り出したばかりのセッションはまだ一覧に無い。そのときだけ取り直す
  for (const id of state.runningIds) {
    if (state.sessions.some((x) => x.id === id) || state.askedFor.has(id)) continue;
    state.askedFor.add(id);
    if (id === state.current) refresh().catch(() => {}); else scheduleRefresh().catch(() => {});
    break;
  }
}

const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

// ---------------------------------------------------------------- コマンド

/**
 * timeoutMs を渡すと、その間に返事が無ければ失敗にする（返事を待ち続けて後の処理まで止めないため。refresh）
 * bulk を渡すと、大きい返事をサーバーが WS の外（/bulk/<id>）に置いてよい。中継越しの線で後の返事・出来事を待たせない（ADR 0179）。
 * 返事は HTTP で取ってから渡すので、その間に届いた出来事より後になる。順が要るコマンドには付けない
 */
function cmd(command, args = {}, options) {
  const sent = transport.request(command, args, options);
  // この端末が「端末で操作」で引き継いだ会話を覚える（上の列の切り替えは、自分が操作している間は押せる。inapp-browser.md）
  if (command === 'chromeTakeOver' && args?.by === 'device' && typeof args?.sessionId === 'string') sent.then(() => deviceOperating.add(args.sessionId), () => {});
  else if (command === 'chromeResume' && typeof args?.sessionId === 'string') sent.then(() => deviceOperating.delete(args.sessionId), () => {});
  return typeof slowClient !== 'undefined' ? slowClient.track(command, args, sent) : sent;
}

/** WS の外に置かれた返事を取る（同じ源なのでクッキーのトークンで通る） */
async function fetchBulk(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`bulk ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------- エージェント
// 実行先と次ターンの予約を区別する。履歴の発言は生成したエージェントを表示する。
// できること（fork / タイトル提案 / 常に許可 / サブエージェント）はエージェントごとに違うので、
// capabilities を見て口を出し分ける。押せるのに何も起きない口は作らない。

/** 今の会話が対応を終えたエージェントのものなら、続けられない理由（core/backends/index.mjs の RETIRED） */
function retiredHere() {
  const session = state.sessions.find((x) => x.id === state.current);
  return session?.deletedBot ? t('deletedBotReadOnly') : session?.retired ?? null;
}

function activeBackendId() {
  const s = state.sessions.find((x) => x.id === state.current);
  return s?.backend ?? state.backendId ?? null;
}

function capsOf(id) {
  return state.backends.find((b) => b.id === id)?.capabilities ?? {};
}

/** エージェントが申告した、サブエージェントを呼ぶツール名の集合（describeBackends の subagentTools）。申告が無い・一覧がまだなら既定の一覧（互換） */
function subagentToolsOf(id) {
  return subagentToolSet(state.backends.find((b) => b.id === id)?.subagentTools);
}

function labelOf(id) {
  return state.backends.find((b) => b.id === id)?.label ?? id ?? "";
}

/** 一覧に2つ以上並ぶときだけ、どのエージェントのものか出す（1つなら情報にならない）。 */
function backendLabels() {
  if (state.backends.length <= 1) return null;
  return Object.fromEntries(state.backends.map((b) => [b.id, b.label]));
}

async function loadBackends(early = null) {
  if (state.backends.length) return state.backends;
  const list = early ?? await cmd("backends").catch(() => []);
  state.backends = Array.isArray(list) ? list : [];
  renameHandoffCards();
  // ロゴと短い名前（エージェントの記述）。脇の行・入口のチップ・入力欄の区切りがここから引く
  if (setAgentBrands(state.backends)) context.refreshBrands();
  // mark 型のロゴを文書内シンボルとして先に読み始める（開く前に届いていればちかちかしない）
  preloadBrandMarks(state.backends);
  for (const b of state.backends) { applyToolHints(b.toolHints); applySubagentTools(b.subagentTools); }
  state.backendId = state.backends.some((b) => b.id === state.prefs.backend)
    ? state.prefs.backend : state.backendId ?? state.backends[0]?.id ?? null;
  state.shownBackend ??= state.backendId;
  controls.paint();
  // 次の発言の候補の行も、届いたエージェントの能力で出し分ける
  inputSettings.paint();
  // 自動の圧縮の行はエージェントの一覧から作る
  if (state.prefs.autoCompaction) paintAutoCompactionSettings();
  // 認証の状態はエージェントを引いたときに 1 回だけ。以降はログイン / ログアウトの後に取り直す
  refreshAuth().catch(() => {});
  return state.backends;
}

const { vocab: vocabRequests, efforts: effortsLoader, loadHistory } = sessionStore;
const effortsView = createEffortsView({ loader: effortsLoader });
const noEfforts = () => ({ '': { label: t('chat.next.useDefault') } });
const vocabCache = (id, account, cwd) => JSON.stringify([id, account ?? '', cwd ?? '']);
function cachedVocabFor(backend, account = '', { exact = false } = {}) {
  if (!backend) return null;
  const acct = account ?? '';
  for (const [key, value] of vocabRequests.cache) {
    const [b, a] = JSON.parse(key);
    if (b === backend && a === acct) return value;
  }
  if (exact) return null;
  for (const [key, value] of vocabRequests.cache) {
    if (JSON.parse(key)[0] === backend) return value;
  }
  return state.vocab.get(backend) ?? null;
}
async function loadVocab(id, account = '', cwd = '') {
  if (!id) return { modes: {}, models: {} };
  const v = await vocabRequests.get(vocabCache(id, account, cwd)) ?? { modes: {}, models: {} };
  // 表示だけに使う写し（モードの見出し・モデルの読み方。state.vocab はエージェントごとに最後に読んだ一覧）
  state.vocab.set(id, v);
  return v;
}

async function fetchVocab(id, account = '', cwd = '') {
  const v = await sessionStore.refreshVocab(id, account, cwd) ?? { modes: {}, models: {} };
  state.vocab.set(id, v);
  return v;
}

/**
 * 語彙を裏で取り直す（モデルの面を開いたとき）。codex のモデルは更新や入れ替えで変わる。
 * 届くまでは覚えている一覧を出したまま。空（失敗）なら fetchVocab が覚えている方を残す
 */
function revalidateVocab(id, account = '', cwd = '') {
  if (!id) return;
  const key = vocabCache(id, account, cwd);
  const before = vocabRequests.cache.get(key);
  fetchVocab(id, account, cwd).then((v) => {
    if (vocabRequests.cache.get(key) !== v || JSON.stringify(before) === JSON.stringify(v)) return;
    effortsLoader.invalidate(selection => selection.backend === id);
    sessionStore.invalidateHeader();
    syncTopbar().catch(() => {});
  }).catch(() => {});
}

/** ログイン・ログアウトの後。使えるモデルはアカウントで変わるので、そのエージェントの覚えた語彙を捨てて描き直す */
function forgetVocab(id) {
  sessionStore.invalidateVocab(id);
  if (id) state.vocab.delete(id);
  else state.vocab.clear();
  if (!id || id === composerSelection().backend) {
    sessionStore.invalidateHeader();
    syncTopbar().catch(() => {});
  }
}

// ---------------------------------------------------------------- エージェントの認証
// ログインの持ち方はエージェントごとに違う（Claude は Claude Code のログインをそのまま、
// codex は app-server 越しに ChatGPT）。カードは全エージェントに出す（login に対応しない
// エージェントにもインストール・CLI の情報がある。サインインなどの操作は capabilities ごとに畳む）。
// 置き場は設定メニューの中。常設しない。ログインが要るときだけ脇の下に一行で知らせる。
// 設定モーダル内にURLを出し、コールバックを取れないときは手貼りの欄を出す。

/** 自分の窓が始めて、いま走っているログイン（backend id → 始めた時刻）。サーバーが pending を返さないエージェントでも、終わるまで待つ状態を保つ。
 *  ほかの窓のログインの終わりを取りこぼしても外れるよう、ログインの有効な時間（サーバーは 10 分で時間切れ）を過ぎたら外す */
const loginActive = new Map();
const LOGIN_HOLD_MS = 10 * 60 * 1000;
function loginRunning(id) {
  const at = loginActive.get(id);
  if (at === undefined) return false;
  if (Date.now() - at > LOGIN_HOLD_MS) { loginActive.delete(id); return false; }
  return true;
}

/** 認証の状態を取り直す。refresh() は毎イベント走るので、ここは起動時とログイン / ログアウトの後だけ */
async function refreshAuth({ unsettled = false } = {}) {
  // unsettled: 使えると分かっているエージェントは読み直さない（裏の確かめ直しが、CLI を起こすのは「まだ変わりうるもの」だけ）
  const levels = unsettled ? usableNow().levels : null;
  const targets = levels ? state.backends.filter((b) => !state.auth.has(b.id) || levels.get(b.id)?.level !== 'usable') : state.backends;
  await Promise.all(targets.map(async (b) => {
    const st = await cmd("authStatus", { backend: b.id }).catch((e) => ({ supported: false, error: e.message }));
    // ログインの途中は、取り直した結果で「待っている」を消さない（行が「ログイン」に戻り、URL の欄が消え、二重に始められてしまう）
    state.auth.set(b.id, loginRunning(b.id) && !st.loggedIn && !st.pending ? { ...st, pending: true } : st);
  }));
  renderAuth();
  await onboarding.refresh();
  noAgent?.sync();
}

/** 「接続先」の一覧を開いているエージェント（'' は全部閉じ）。一度に開くのは 1 枚 */
let openConnAgent = '';
/** 「接続先の種類」（［＋ 接続先を追加］の次）を開いているエージェント（'' は閉じ） */
let connAddOpen = '';

/** 接続先の一覧の中の 1 節（管理の面が入る枠。見出しは置かない。ADR 0359） */
function connSection(which) {
  const sec = el('section', 'conn-sec');
  sec.dataset.sec = which;
  sec.append(el('div', 'conn-slot'));
  return sec;
}

/**
 * 新しい会話の既定の接続先（設定のカードの「· 新しい会話の既定」は 1 か所だけ。ADR 0359）。
 * 互換の既定があればそれ。無ければ既定のアカウント（無い・消えたなら CLI のログイン）。保存の形は今のまま（既定の接続先・既定のアカウント）
 */
function connDefaultOf(bid) {
  const caps = capsOf(bid);
  const ep = caps.compatEndpoints ? compatEndpoints.defaults()[bid] : '';
  if (ep && compatEndpoints.get(ep)) return { kind: 'endpoint', id: ep };
  const acct = composerAccount({ backend: bid, prefs: state.prefs ?? {}, kind: caps.accounts });
  if (acct && accountList(bid).some((a) => a.id === acct)) return { kind: 'account', id: acct };
  return { kind: 'cli', id: '' };
}
const connIsDefault = (bid, kind, id = '') => { const d = connDefaultOf(bid); return d.kind === kind && d.id === id; };
/**
 * ［既定にする］。互換の接続先は既定の接続先を書く。アカウント・CLI のログイン（''）は既定のアカウントを書き、既定の接続先を公式に戻す
 * （サーバーの compatEndpointDefault が 1 回で両方を書く）
 */
async function setConnDefault(bid, target) {
  $("setupError").textContent = "";
  try { await cmd('compatEndpointDefault', { agent: bid, ...target }); }
  catch (e) { $("setupError").textContent = t('conn.defaultFailed', { error: e.message }); return; }
  if (target.account !== undefined) {
    // prefs の便りを待たずに印を移す（便りが来れば同じ値で上書きされる）
    const prefs = state.prefs ?? {};
    const value = target.account || null;
    state.prefs = { ...prefs, backends: { ...(prefs.backends ?? {}), [bid]: { ...(prefs.backends?.[bid] ?? {}), account: value } },
      ...(capsOf(bid).accounts === 'token' ? { claudeAccount: value } : {}) };
  }
  if (capsOf(bid).compatEndpoints) await compatEndpoints.load(true).catch(() => {});
  repaintConn();
}
/** 既定のアカウントの記憶の写し（prefs の便りで変わったときだけ描き直す） */
const connPrefsSig = () => JSON.stringify([state.prefs?.claudeAccount ?? null,
  Object.entries(state.prefs?.backends ?? {}).map(([k, v]) => [k, v?.account ?? null])]);
let connPrefsSeen = '';

/** 頭の行の数を出すために一覧（アカウント・互換）を取りに行ったエージェント（変わったという便りで空にする） */
const connAsked = new Set();
const chatGptAvailable = b => b.chatGptConnection === true && !window.plyRemote;
let chatGptStatus = {};
let chatGptAction = '';
let chatGptError = '';
let chatGptLogout = '';

async function updateChatGpt(action, args) {
  if (action !== 'status' && action !== 'cancel' && chatGptAction) return;
  if (action !== 'status' && action !== 'cancel') {
    chatGptAction = action;
    chatGptError = '';
    renderAuth();
  }
  try {
    const status = await cmd('chatGptConnection', { action, ...args }, { timeoutMs: action === 'login' ? 1220000 : 60000 });
    if (action === 'status') {
      chatGptStatus = { ...chatGptStatus, ...status };
    } else {
      chatGptStatus = status;
    }
    if (action !== 'status') compatEndpoints.invalidate();
  } catch (error) {
    if (action !== 'status') chatGptError = error.message;
  } finally {
    if (action === chatGptAction) chatGptAction = '';
    repaintConn();
    if (action !== 'status') syncTopbar().catch(() => {});
  }
}

function chatGptCards(b) {
  const cards = [];
  if (chatGptStatus.legacy) cards.push(el('p', 'mp-note mp-warn', t('chatgpt.legacy')));
  if (chatGptError || chatGptStatus.note || chatGptStatus.firstSignIn) {
    const message = chatGptError || (chatGptStatus.note === 'chatgpt.revokeUnconfirmed' ? t('chatgpt.revokeUnconfirmed')
      : chatGptStatus.note ? t('chatgpt.refreshRequired') : t('chatgpt.firstSignIn'));
    const notice = el('p', 'mp-note', message);
    notice.setAttribute('role', 'status');
    cards.push(notice);
  }
  if (chatGptAction === 'login' || chatGptStatus.pending) {
    cards.push(connCard({ name: 'ChatGPT', status: t('chatgpt.pending'), actions: [
      { label: t('conn.cancel'), onClick: () => updateChatGpt('cancel') },
    ] }));
  }
  for (const account of chatGptStatus.accounts ?? []) {
    const { id, endpointId, connected, planEnabled, limited, models } = account;
    const busy = Boolean(chatGptAction || chatGptStatus.pending);
    const isDefault = connIsDefault(b.id, 'endpoint', endpointId);
    const confirming = chatGptLogout === id;
    const usage = el('a', 'btn mp-link', t('chatgpt.manageUsage'));
    usage.href = 'https://chatgpt.com/settings/usage';
    usage.target = '_blank'; usage.rel = 'noopener noreferrer';
    const status = !connected ? t('conn.signedOut')
      : limited ? t('chatgpt.limitTurn')
      : !planEnabled ? t('chatgpt.consentRequired')
      : models.length ? t('chatgpt.usingPlan') : t('chatgpt.refreshRequired');
    cards.push(connCard({
      name: account.email ? 'ChatGPT · ' + account.email : 'ChatGPT',
      status, isDefault, confirming, warn: !connected || !planEnabled || limited || !models.length,
      actions: confirming ? [] : [
        !connected && { label: t('chatgpt.signIn'), disabled: busy, onClick: () => updateChatGpt('login', { id }) },
        connected && !planEnabled && { label: t('chatgpt.enablePlan'), disabled: busy, onClick: () => updateChatGpt('login', { id, consent: true }) },
        connected && planEnabled && !limited && { label: t('chatgpt.refreshModels'), disabled: busy, onClick: () => updateChatGpt('models', { id }) },
        limited && { label: t('chatgpt.resume'), disabled: busy, onClick: () => updateChatGpt('resume', { id }) },
        connected && planEnabled && !limited && models.length && !isDefault && {
          label: t('conn.makeDefault'), disabled: busy, onClick: () => setConnDefault(b.id, { endpoint: endpointId }),
        },
        connected && { label: t('conn.logout'), disabled: busy, onClick: () => { chatGptLogout = id; renderAuth(); } },
      ],
      extra: [
        connected && !confirming && usage,
        confirming && connConfirm({ text: t('chatgpt.logoutConfirm'), yesLabel: t('conn.logout'),
          onNo: () => { chatGptLogout = ''; renderAuth(); },
          onYes: () => { chatGptLogout = ''; void updateChatGpt('logout', { id }); } }),
      ],
    }));
  }
  return cards;
}
function askConnLists(b) {
  if (connAsked.has(b.id)) return;
  connAsked.add(b.id);
  if (chatGptAvailable(b)) void updateChatGpt('status');
  Promise.all([b.capabilities?.accounts ? loadAccounts(b.id) : null, b.capabilities?.compatEndpoints ? compatEndpoints.load().catch(() => []) : null])
    .then(() => repaintConn()).catch(() => {});
}
/** 既定・数が変わった: 設定のカードと、開いている一覧の面を描き直す */
function repaintConn() {
  renderAuth();
  if (!claudeAccounts.panel.hidden) claudeAccounts.repaint();
  agentAccounts.repaint(); compatEndpoints.repaint();
}
/** 一覧の接続先の数と、対応が要る数（アカウントのログインがまだ・互換の確認に失敗・既定の CLI のログインが切れている） */
function connCounts(b, st) {
  const accts = b.capabilities?.accounts ? accountList(b.id) : [];
  const eps = b.capabilities?.compatEndpoints ? compatEndpoints.list(b.id) : [];
  const cliBad = st.supported && (!st.loggedIn || st.expired) && !st.pending && !st.unconfirmed;
  const fix = accts.filter((a) => !a.ready).length + eps.filter((e) => e.ready === false).length + (cliBad && connDefaultOf(b.id).kind === 'cli' ? 1 : 0);
  return { n: 1 + accts.length + eps.length, fix };
}

/** CLI のログインの接続先のカード（一覧の先頭。［ログインする］［既定にする］［ログアウト］。ログイン中のメールは状態の行。ADR 0359） */
function cliLoginCard(b, st) {
  const remote = Boolean(window.plyRemote);
  const isDef = connIsDefault(b.id, 'cli');
  if (b.defaultConnectionLabel) {
    const signedIn = b.managedConnection || plusSettings.status?.signedIn;
    return connCard({
      name: b.defaultConnectionLabel, isDefault: isDef, dataset: { conn: 'cli' },
      status: signedIn ? t('conn.official') : t('conn.signedOut'), warn: !signedIn,
      actions: [
        !signedIn && !remote && { label: t('conn.login'), act: 'login', quiet: true, onClick: openPlusPage },
        !isDef && { label: t('conn.makeDefault'), act: 'default', onClick: () => setConnDefault(b.id, { endpoint: '' }) },
      ],
    });
  }
  const status = !st.supported ? (st.error ? t("settings.agents.statusError", { error: st.error }) : t("settings.agents.loginUnsupported"))
    : st.pending ? t('conn.pending')
    : st.expired ? t('conn.expired')
    : st.loggedIn ? (st.account ? t('conn.officialAs', { email: st.account }) : t('conn.signedIn'))
    : st.checkFailed ? t("settings.agents.checkFailed")
    : st.unconfirmed ? t("settings.agents.unconfirmed")
    : remote ? `${t('conn.signedOut')} · ${t("remote.loginOnHostShort")}` : t('conn.signedOut');
  const warn = Boolean(st.supported && !st.pending && !st.unconfirmed && (!st.loggedIn || st.expired));
  // ログインを待っている間の［やめる］は頭の行（初回の案内の行と同じ部品）が持つ
  const canLogin = !remote && st.supported && !st.pending && (!st.loggedIn || st.expired);
  // ログイン済みで外せる場面。Pleiad から外せるエージェント（能力の印 logout）は［ログアウト］、外せないもの（OpenCode・Antigravity）は押しても失敗するので
  // ボタンを出さず、状態の行の下に外し方を案内する（コマンドがあればそれと［コピー］、無ければ説明の 1 行）
  const signedIn = !remote && st.supported && st.loggedIn && !st.pending;
  // 状態が口の無いことを知らせたとき（logout: false。ACP の logout を返さない古い agy）は出さない
  const canLogout = Boolean(b.capabilities?.logout) && st.logout !== false;
  // i18n-dynamic: conn.logoutConfirm.
  // 外す前に確かめるエージェント（記述の logoutConfirm。1 つ目のログインをほかのアプリと共用する Antigravity）は、削除と同じ確かめをカードの中に出す
  const asking = signedIn && canLogout && Boolean(b.logoutConfirm) && logoutAsking === b.id;
  const busy = loggingOut.has(b.id);
  return connCard({
    name: t('conn.cliLogin'), isDefault: isDef, status, warn, dataset: { conn: 'cli' }, confirming: asking,
    note: state.logoutNote.get(b.id) ?? '',
    actions: [
      canLogin && { label: st.expired ? t('conn.relogin') : t('conn.login'), act: 'login', quiet: true,
        onClick: () => { authFocus = { agent: b.id, pending: true }; authLogin(b); } },
      !isDef && { label: t('conn.makeDefault'), act: 'default', onClick: () => setConnDefault(b.id, { account: '' }) },
      signedIn && canLogout && { label: t('conn.logout'), act: 'logout', disabled: busy, onClick: () => askLogout(b) },
    ],
    extra: [
      asking && connConfirm({ text: t(b.logoutConfirm), yesLabel: t('conn.logout'),
        onNo: () => { logoutAsking = ''; logoutFocus = { agent: b.id, sel: '[data-act="logout"]' }; renderAuth(); },
        onYes: () => { logoutAsking = ''; authLogout(b); } }),
      signedIn && !canLogout && logoutGuide(b),
    ],
  });
}

/** 確かめを開いている CLI のログインのカード（エージェントの id。'' は閉じ。一度に 1 枚） */
let logoutAsking = '';
/** ログアウトを頼んで、答えを待っているエージェント（［ログアウト］を二度押させない） */
const loggingOut = new Set();
/** 描き直しの後に焦点を置く所（{ agent, sel }。確かめを開いた・閉じた・ログアウトが済んだ） */
let logoutFocus = null;

/** ［ログアウト］: 記述に確かめ（logoutConfirm）があれば、カードの中で確かめてから外す。無ければ今までどおりすぐ外す */
function askLogout(b) {
  if (loggingOut.has(b.id)) return;
  if (!b.logoutConfirm) { authLogout(b); return; }
  logoutAsking = b.id;
  logoutFocus = { agent: b.id, sel: '.mp-confirm [data-confirm="no"]' };
  renderAuth();
}

/** 外せないエージェントの「CLI のログイン」のカードに出す外し方の案内。外すコマンド（logoutCommand）があれば 1 文 + コマンドと［コピー］、
 *  無いもの（agy の口が無い古い版）は、その CLI 側で外す説明の 1 行だけ（名前は埋め込み、エージェントで分けない） */
function logoutGuide(b) {
  if (!b.logoutCommand) return el('div', 'mp-note conn-guide', t('conn.logoutElsewhere', { agent: b.label }));
  const guide = el('div', 'mp-note conn-guide');
  guide.append(el('span', null, t('conn.logoutGuide')), authLinks(b.logoutCommand));
  return guide;
}

/** 一覧の下の［＋ 接続先を追加］と、押した後の「接続先の種類」（公式 1 つ・互換のプリセット）。追加の欄が開いている間は出さない */
function connAddArea(b) {
  const box = el('div', 'conn-add');
  const kind = b.capabilities?.accounts, compat = Boolean(b.capabilities?.compatEndpoints);
  const adding = (kind === 'token' && claudeAccounts.openAgent === b.id && claudeAccounts.adding)
    || (kind === 'agent' && agentAccounts.openAgent === b.id && agentAccounts.adding)
    || (compat && compatEndpoints.openAgent === b.id && compatEndpoints.adding);
  if (adding) { box.hidden = true; return box; }
  const official = () => {
    connAddOpen = '';
    if (kind === 'token') claudeAccounts.add().then(() => renderAuth());
    // 記述に注意（accountAddNotice）があるエージェントは、モーダルで［理解して追加する］を押してから名前の欄が開く
    else if (kind === 'agent') agentAccounts.add({ notice: b.accountAddNotice ?? null }).then(() => renderAuth());
  };
  const closeKinds = () => { connAddOpen = ''; renderAuth(); $("authSec").querySelector(`[data-agent="${b.id}"] [data-add]`)?.focus(); };
  if (connAddOpen !== b.id) {
    const add = el('button', 'btn mp-link', t('conn.add'));
    add.type = 'button'; add.dataset.add = b.id;
    add.onclick = (e) => {
      e.stopPropagation();
      // 互換を持たないエージェントは、種類を選ぶまでもなく公式（アカウント）を足す
      if (!compat && kind) { official(); return; }
      connAddOpen = b.id; renderAuth();
      $("authSec").querySelector(`[data-agent="${b.id}"] .conn-kinds .mp-preset`)?.focus();
    };
    box.append(add);
    return box;
  }
  const stage = connCard({ name: t('conn.kindTitle'), actions: [{ label: t('conn.cancel'), onClick: closeKinds }] });
  stage.classList.add('is-open', 'conn-kinds');
  stage.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeKinds(); } };
  const preset = (name, hint, onClick, id) => {
    const p = el('button', 'mp-preset');
    p.type = 'button'; p.dataset.kind = id;
    p.append(el('span', null, name), el('small', null, hint));
    p.onclick = (e) => { e.stopPropagation(); onClick(); };
    return p;
  };
  const group = (label, buttons) => {
    const g = el('div', 'mp-presets');
    g.setAttribute('role', 'group'); g.setAttribute('aria-label', label);
    g.append(...buttons);
    stage.append(el('div', 'conn-kind-h', label), g);
  };
  if (kind) group(t('conn.kindOfficial'), [preset(t('conn.officialPreset'), t('conn.officialHint', { agent: b.label }), official, 'official')]);
  if (chatGptAvailable(b)) {
    const button = el('button', 'btn chatgpt-sign-in', t('chatgpt.signIn'));
    button.type = 'button'; button.setAttribute('data-oai-siwc-button', '');
    button.disabled = Boolean(chatGptAction || chatGptStatus.pending);
    button.onclick = () => { connAddOpen = ''; void updateChatGpt('login'); };
    stage.append(button, el('p', 'mp-note', t('chatgpt.hint')));
  }
  if (compat) {
    const defaultKind = KIND[b.id];
    const presets = PRESETS[b.id] ?? [];
    const multipleKinds = presets.some(p => p.kind && p.kind !== defaultKind);
    const label = multipleKinds ? t('compat.form.apiKey') : t('conn.kindCompat', { kind: KIND_LABEL[defaultKind] ?? '' });
    group(label, presets.map((p) => preset(p.name, p.hint ?? '', () => {
      connAddOpen = '';
      compatEndpoints.startAdd(b.id, p.id).then(() => renderAuth());
    }, p.id)));
  }
  box.append(stage);
  return box;
}

/** 接続先の一覧の面（灰色の面 1 枚: CLI のログイン → 登録したアカウント → 互換の接続先 →［＋ 接続先を追加］。ADR 0359） */
function connPanel(b, st, { accounts, endpoints }) {
  const p = el('div', 'mp-panel conn-panel');
  // 環境変数の API キーは、どの接続先を選んでもそちらが使われる（事故になるので、そのときだけ 1 行）
  if (b.capabilities?.accounts === 'token' && claudeAccounts.envApiKey()) p.append(el('p', 'mp-note mp-warn conn-env', t('conn.envKey')));
  p.append(cliLoginCard(b, st));
  if (chatGptAvailable(b)) p.append(...chatGptCards(b));
  if (accounts) p.append(connSection('accounts'));
  if (endpoints) p.append(connSection('endpoints'));
  if (accounts || endpoints) p.append(connAddArea(b));
  return p;
}
/** 追加の欄を閉じた（足し終えた・やめた）: 一覧の［＋ 接続先を追加］を戻し、そこへフォーカスを置く */
function connAddEnd() {
  const id = openConnAgent;
  renderAuth();
  if (id) $("authSec").querySelector(`[data-agent="${id}"] [data-add]`)?.focus({ preventScroll: true });
}

/** 設定のそのエージェントの「接続先」の一覧を開く（入力欄の「接続先を管理…」・API キーのページなど） */
function openAgentConns(bid) {
  const b = state.backends.find((x) => x.id === bid);
  if ($('onboardingDialog').open) $('onboardingDialog').close();
  onboarding.open();
  if (!b) return;
  if (openConnAgent !== bid) toggleAgentConn(b);
  $("authSec").querySelector(`[data-agent="${bid}"]`)?.scrollIntoView({ block: 'nearest' });
}
/** そのエージェントの一覧の面（アカウント・互換）のうち、まだ開いていないものを開く（片方だけが外から開かれたとき） */
function openConnModules(id) {
  const b = state.backends.find((x) => x.id === id);
  if (!b || state.auth.get(id)?.installed === false) return;
  const caps = b.capabilities ?? {};
  if (caps.accounts === 'token' && claudeAccounts.openAgent !== id) claudeAccounts.open();
  if (caps.accounts === 'agent' && agentAccounts.openAgent !== id) agentAccounts.open(id);
  if (caps.compatEndpoints && compatEndpoints.openAgent !== id) compatEndpoints.open(id);
}

/**
 * 管理の面を、そのエージェントのカードの中の枠へ移して開く（各モジュールの onOpen が呼ぶ）。
 * 面は ID で探さず、モジュールが返した参照で受ける（カードの描き直しで文書から外れていても見失わない）
 */
function mountPanel(agentId, sec, panel) {
  const slot = document.querySelector(`#authSec [data-agent="${agentId}"] .agent-conn [data-sec="${sec}"] .conn-slot`);
  if (!slot || !panel) return;
  slot.append(panel);
  const fresh = openConnAgent !== agentId;
  openConnAgent = agentId;
  if (fresh) { connAddOpen = ''; openConnModules(agentId); }
  paintConnState();
}

function paintConnState() {
  for (const card of document.querySelectorAll('#authSec .agent-card')) {
    const open = card.dataset.agent === openConnAgent;
    const conn = card.querySelector('.agent-conn');
    if (conn) conn.hidden = !open;
    card.classList.toggle('open', open);
    card.querySelector('.connect')?.setAttribute('aria-expanded', String(open));
  }
}

/** 「接続」を全部畳む（面側も閉じて、途中の追加・ログインの流れも片付ける） */
function closeAgentConns() {
  openConnAgent = ''; connAddOpen = '';
  claudeAccounts.close(); agentAccounts.close(); compatEndpoints.close();
  paintConnState();
}

/** カードの［接続先］。開いていれば畳み、畳んでいればそのエージェントの一覧を開く */
function toggleAgentConn(b) {
  if (openConnAgent === b.id) { closeAgentConns(); return; }
  const st = state.auth.get(b.id) ?? {};
  const accounts = b.capabilities?.accounts && st.installed !== false;
  const endpoints = b.capabilities?.compatEndpoints && st.installed !== false;
  openConnAgent = b.id; connAddOpen = '';
  const onToggle = document.activeElement?.matches?.("#authSec .connect");
  paintConnState();
  // open() が onOpen → mountPanel を呼び、面がカードの中の枠へ移る
  if (accounts) (b.capabilities.accounts === 'token' ? claudeAccounts.open() : agentAccounts.open(b.id));
  if (endpoints) compatEndpoints.open(b.id);
  // open() は設定の脇のメニューへフォーカスを移す（onboarding.open）。［接続先］を押した人は、そこに残す
  if (onToggle) $("authSec").querySelector(`[data-agent="${b.id}"] .connect`)?.focus({ preventScroll: true });
}

/** 描き直しで外れた管理の面を、開いているカードの枠へ戻す（面は作り直さない。中身と途中の流れはそのまま） */
function restoreConnPanels() {
  if (!openConnAgent) return;
  const conn = document.querySelector(`#authSec [data-agent="${openConnAgent}"] .agent-conn`);
  if (!conn) { openConnAgent = ''; return; }
  const slots = {
    accounts: conn.querySelector('[data-sec="accounts"] .conn-slot'),
    endpoints: conn.querySelector('[data-sec="endpoints"] .conn-slot'),
  };
  if (claudeAccounts.openAgent === openConnAgent && slots.accounts) slots.accounts.append(claudeAccounts.panel);
  if (agentAccounts.openAgent === openConnAgent && slots.accounts) slots.accounts.append(agentAccounts.panel);
  if (compatEndpoints.openAgent === openConnAgent && slots.endpoints) slots.endpoints.append(compatEndpoints.panel);
  conn.hidden = false;
  conn.closest('.agent-card')?.classList.add('open');
  conn.closest('.agent-card')?.querySelector('.connect')?.setAttribute('aria-expanded', 'true');
}

/**
 * 描き直しの前に、カードの枠へ移した管理の面を元の置き場（#agentControls。#authSec の外）へ戻す。
 * 戻さないと、面は古いカードごと文書から外れて二度と出せない。面は作り直さないので、打ちかけのフォームと認可の途中はそのまま。
 * 面の中で打っていた欄を返す（移すとフォーカスが外れるので、描き直しの後に restoreConnFocus で戻す）
 */
function parkConnPanels(sec) {
  const panels = [claudeAccounts.panel, agentAccounts.panel, compatEndpoints.panel].filter((p) => sec.contains(p));
  const active = document.activeElement;
  const focus = active && panels.some((p) => p.contains(active))
    ? { el: active, start: active.selectionStart ?? null, end: active.selectionEnd ?? null } : null;
  if (panels.length) $("agentControls").append(...panels);
  return focus;
}

/** parkConnPanels が覚えた欄が描き直しの後も見えていれば、フォーカスと選択の位置を戻す */
function restoreConnFocus(focus) {
  if (!focus?.el.isConnected || focus.el.closest("[hidden]")) return;
  focus.el.focus({ preventScroll: true });
  if (focus.start !== null) try { focus.el.setSelectionRange(focus.start, focus.end); } catch {}
}

/** ［やめる］を押して、ログインの終わりを待っているエージェント（描き直しても押せないままにする） */
const authCancelling = new Set();
/** ［ログイン］→［やめる］、［やめる］→［ログイン］と、押したボタンが消えるカードの焦点の行き先（{ agent, pending: 待つ状態 }） */
let authFocus = null;

/** Anthropic の規約（Claude Code の Legal and compliance。商用・消費者の規約と利用ポリシーへの入口） */
const CLAUDE_TERMS_URL = "https://code.claude.com/docs/en/legal-and-compliance";

/** 確かめ済みの互換の接続先を持つエージェントの id。読めなければ null（使えるかの判定は「分からない」に倒す。web/agent-usable.mjs） */
let confirmedEndpoints = null;
async function loadConfirmedEndpoints(force = false) {
  try {
    const list = await compatEndpoints.load(force);
    confirmedEndpoints = new Set(list.filter((e) => e.verifiedAt).map((e) => e.agent));
  } catch { confirmedEndpoints = null; }
  return confirmedEndpoints;
}
/** 行の部品に渡すエージェントの形（状態は state.auth から読む） */
const rowAgent = (b) => {
  const st = state.auth.get(b.id);
  return { id: b.id, label: b.label, capabilities: b.capabilities, installUrl: st?.installUrl, installCommand: st?.installCommand };
};
/** いま使えるエージェントの見立て（0 件かどうかの判定は 1 か所: web/agent-usable.mjs） */
const usableNow = () => usableReport({ agents: state.backends, auth: state.auth, endpoints: confirmedEndpoints });
/** 空の会話の中の「使えるエージェントがありません」（setupNoAgent で作る。作る前の描き直しでは触らない） */
let noAgent = null;
const agentRows = createRowKit({
  getAuth: (id) => state.auth.get(id),
  getEndpoints: () => confirmedEndpoints,
  isRemote: () => Boolean(window.plyRemote),
  termsUrl: CLAUDE_TERMS_URL,
  actions: {
    login: (b) => { authFocus = { agent: b.id, pending: true }; authLogin(state.backends.find((x) => x.id === b.id) ?? b); },
    cancel: (b) => { authFocus = { agent: b.id, pending: false }; cancelLogin(state.backends.find((x) => x.id === b.id) ?? b); },
    check: (b) => checkAuthNow(state.backends.find((x) => x.id === b.id) ?? b),
    sdk: () => installClaudeSdk(),
  },
  onChange: () => { renderAuth(); onboarding.paint(); },
});
/** 読み上げに伝えたカードの状態（変わったときだけ #authLive に書く） */
const authSpoken = new Map();

/** 設定のカードの中で、描き直しのたびに作り直される要素に居るとき、描き直しの後に同じ役の要素を指す selector（無ければ null） */
function authKeepSel(a) {
  if (!a?.closest?.("#authSec .agent-card")) return null;
  if (a.matches(".connect")) return ".connect";
  if (a.matches("[data-add]")) return "[data-add]";
  if (a.matches(".conn-kinds .mp-preset")) return `.conn-kinds .mp-preset[data-kind="${CSS.escape(a.dataset.kind ?? "")}"]`;
  // CLI のログインのカードの中の確かめ（ログアウトの［やめる］［ログアウト］）。描き直しても確かめの中に居させる（Esc が確かめに届くように）
  if (a.matches(".mp-confirm [data-confirm]")) return `[data-conn="cli"] .mp-confirm [data-confirm="${CSS.escape(a.dataset.confirm ?? "")}"]`;
  const act = a.closest("[data-act]");
  return act ? `[data-act="${act.dataset.act}"]` : null;
}

function renderAuth() {
  const sec = $("authSec");
  const targets = state.backends;
  sec.hidden = targets.length === 0;
  const focus = parkConnPanels(sec);
  // 描き直しで消えるカードの要素（［ログイン］［やめる］・［接続先］・［＋ 接続先を追加］・種類のタイル）に居たら、同じカードの同じ役の要素へ戻す
  const keepSel = authKeepSel(document.activeElement);
  const keepAgent = keepSel ? document.activeElement.closest(".agent-card")?.dataset.agent : null;
  for (const id of authCancelling) if (!state.auth.get(id)?.pending) authCancelling.delete(id);
  sec.replaceChildren();
  if (!targets.length) { $("authNeed").hidden = true; syncAuthDot(); return; }
  const need = [];
  const plan = agentRows.plan(targets.map(rowAgent));
  const list = el("div", "agent-list");
  for (const b of targets) {
    const st = state.auth.get(b.id) ?? {};
    const card = el("article", "agent-card");
    card.dataset.agent = b.id;
    const text = st.installed === false ? t("settings.agents.notInstalled") : !st.supported ? (st.error ? t("settings.agents.statusError", { error: st.error }) : t("settings.agents.loginUnsupported"))
      : st.pending ? t("settings.agents.loginPending")
      : st.checkFailed ? t("settings.agents.checkFailed")
      : st.unconfirmed ? t("settings.agents.unconfirmed")
      : st.loggedIn ? t("settings.agents.stateOn")
      : t("settings.agents.loggedOut");
    // 行は初回の案内・会話の中の一覧と同じ部品（web/agent-row.mjs）。ここだけが持つ操作（ログアウト・状態を確認・接続）は行の右の列へ足す
    const rowEl = agentRows.build(rowAgent(b), { near: plan.near });
    const actions = rowEl.querySelector(".ar2-a");
    // 接続先の一覧を持つエージェント（アカウント・互換）。持たない Devin の頭の行は今のまま（ADR 0359。Antigravity は 2 つ目以降のアカウントを持つので Claude・Codex と同じ）
    const accounts = b.capabilities?.accounts && st.installed !== false;
    const endpoints = b.capabilities?.compatEndpoints && st.installed !== false;
    const conns = st.installed !== false && Boolean(accounts || endpoints || b.defaultConnectionLabel);
    if (conns) {
      askConnLists(b);
      // 頭の行の状態は「● 接続先 N」か「⚠ 対応が要る接続先 N」。ログイン・ログアウトは CLI のログインのカードへ移す
      const body = agentRows.bodyOf(rowAgent(b));
      // 登録したアカウントが使えるだけで CLI のログインが無い（accountReady）行も、数で見せる（CLI のカードに「ログインしていません」が出る）
      if (["ok", "nologin", "expired"].includes(body) || (body === "unconfirmed" && st.accountReady && !st.loggedIn && !st.unconfirmed)) {
        const { n, fix } = connCounts(b, st);
        rowEl.querySelector(".ar2-h .arow-s")?.replaceChildren(el("span", fix ? "st fail" : "st", fix ? t("conn.needFix", { n: fix }) : t("conn.count", { n })));
      }
      actions.querySelector(':scope > [data-act="login"]')?.remove();
      if (st.supported && !st.pending && !window.plyRemote && !actions.querySelector('[data-act="check"]')) {
        const check = el("button", "btn", t("settings.agents.checkStatus"));
        check.type = "button";
        check.dataset.act = "check";
        check.onclick = (e) => { e.stopPropagation(); checkAuthNow(b); };
        actions.append(check);
      }
    } else if (st.supported && st.loggedIn && !st.pending && !window.plyRemote) {
      const out = el("button", "btn", t("settings.agents.signOut"));
      out.type = "button";
      out.dataset.act = "login";
      out.onclick = (e) => { e.stopPropagation(); askLogout(b); };
      // ログイン済みでも［状態を確認］を残す: 受動の確認では接続やモデルが空のまま残ることがあるため、人の明示操作で確かめ直せる入口にする
      const check = el("button", "btn", t("settings.agents.checkStatus"));
      check.type = "button";
      check.dataset.act = "check";
      check.onclick = (e) => { e.stopPropagation(); checkAuthNow(b); };
      actions.append(out, check);
    }
    if (conns) {
      const connect = el("button", "btn connect");
      connect.type = "button";
      connect.append(el("span", "t", t("conn.toggle")));
      const chev = svgEl("svg", { viewBox: "0 0 12 12", "aria-hidden": "true" });
      chev.append(svgEl("path", { d: "M2 4l4 4 4-4", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" }));
      connect.append(chev);
      connect.setAttribute("aria-expanded", "false");
      connect.onclick = (e) => { e.stopPropagation(); toggleAgentConn(b); };
      actions.append(connect);
    }
    card.append(rowEl);
    // 使っているアカウントと CLI の在り処（あるものだけ。版は説明の title に出す。ADR 0212）。接続先の一覧を持つエージェントのメールは CLI のログインのカードへ
    const meta = el("div", "agent-meta");
    if (!conns && st.loggedIn && st.account) meta.append(el("span", "acct", st.account));
    if (st.cliPath) {
      if (meta.childNodes.length) meta.append(el("span", "sep", "·"));
      const where = el("span", "path", st.cliPath);
      if (st.cliVersion) where.title = t("settings.agents.cliVersion", { agent: b.label, version: st.cliVersion });
      meta.append(where);
    }
    if (meta.childNodes.length) card.append(meta);
    // 接続先の一覧（開け閉めはカードの右上の［接続先］だけ。面に見出しと［閉じる］は置かない）
    if (conns) {
      const conn = el("div", "agent-conn");
      conn.hidden = true;
      conn.append(connPanel(b, st, { accounts, endpoints }));
      card.append(conn);
    }
    // 直前のログインの時間切れ・失敗（やめたものは出さない）
    const failed = !st.pending && state.authNote.get(b.id);
    if (failed) card.append(el("div", "auth-note", failed));
    // 接続先の一覧を持たないエージェントのログアウトの失敗は、頭の行の［ログアウト］を押したこのカードに出す（持つものは CLI のログインのカード）
    const outFailed = !conns && state.logoutNote.get(b.id);
    if (outFailed) { const note = el("div", "auth-note", outFailed); note.setAttribute("role", "alert"); card.append(note); }
    // 待っている間の、ログインの画面を開く・リンクを写す入口（URL はホストの窓にだけ届く）
    const pend = st.pending && state.authUrl.get(b.id);
    const links = pend && authLinks(pend.url);
    if (links) card.append(links);
    if (st.installed !== false && st.supported && !st.loggedIn && !st.pending && !st.unconfirmed) need.push(b.label);

    const box = authUrlBox(b.id);
    if (box) card.append(box);
    list.append(card);
    // 状態が変わったカードだけ読み上げる（初めて描くときは読まない）
    const said = [text, failed].filter(Boolean).join(" ");
    if (authSpoken.has(b.id) && authSpoken.get(b.id) !== said) $("authLive").textContent = `${b.label}: ${said}`;
    authSpoken.set(b.id, said);
  }
  sec.append(list);
  restoreConnPanels();
  restoreConnFocus(focus);
  // 押したボタンが消えたカードでは、入れ替わったボタンへ。描き直しで消えたボタンは同じ役のボタンへ戻す
  const lost = !document.activeElement || document.activeElement === document.body;
  if (authFocus && Boolean(state.auth.get(authFocus.agent)?.pending) === authFocus.pending) {
    const target = sec.querySelector(`[data-agent="${authFocus.agent}"] :is([data-act="login"],[data-act="cancel"])`);
    authFocus = null;
    if (lost) target?.focus();
  } else if (keepSel && keepAgent && lost) {
    sec.querySelector(`[data-agent="${keepAgent}"] ${keepSel}`)?.focus({ preventScroll: true });
  }
  // ログアウトの確かめを開いた（［やめる］へ）・閉じた（［ログアウト］へ）・済んだ（［ログインする］へ）
  if (logoutFocus) {
    sec.querySelector(`[data-agent="${logoutFocus.agent}"] ${logoutFocus.sel}`)?.focus({ preventScroll: true });
    logoutFocus = null;
  }
  const line = $("authNeed");
  // 使えるものが 1 つも無いと分かっているときは、その一言（押すと設定）。一部にだけログインが要るときは従来どおり
  const none = usableNow().count0;
  line.hidden = !none && need.length === 0;
  if (none) line.textContent = t("app.noUsableAgent");
  else if (need.length) {
    const names = need.join(t("app.listSeparator"));
    // リモートの窓ではログインはホストの PC で行う（行の押し先は設定。一覧の行と同じ言い方にそろえる）
    line.textContent = window.plyRemote ? `${names} · ${t("remote.loginOnHostShort")}` : t("app.authNeed", { agents: names });
  }
  syncAuthDot();
  noAgent?.sync();
  repaintSendFailures();
}

/**
 * Claude Agent SDK の取得の案内と、端末で打つコマンドの案内と、コールバックを取れないときの手貼り。
 * 設定画面と初期設定ダイアログの両方に出す。**初期設定は modal なので、
 * ここを設定画面にしか出さないと、初回の利用者はログインを終われない。**
 * ログインの画面を開く・リンクを写す入口は、カード（初回の案内は行）の authLinks
 */
function authUrlBox(id) {
  const b = state.backends.find((x) => x.id === id);
  const sdk = null;   // SDK の取得は行の下の同じ形の行（web/agent-row.mjs）
  const pend = b && state.authUrl.get(id);
  if (!pend) return sdk;
  const frag = document.createDocumentFragment();
  if (sdk) frag.append(sdk);
  // ブラウザーで開く URL は入口のボタンだけで足りる。端末で打つコマンドは、どこで打つかの案内を添える
  if (pend.message && !/^https?:\/\//i.test(pend.url)) frag.append(el("div", "auth-url", pend.message));
  // 貼り戻しを受けられるバックエンドにだけ入力欄を出す。
  // 受け取る口が無いのに出すと、貼っても何も起きない欄になる（agy がそれ）
  if (pend.message && b.capabilities?.submitCode) {
    const paste = el("div", "auth-paste");
    const inp = document.createElement("input");
    inp.className = "field";
    inp.placeholder = t("settings.agents.pasteCode");
    const send = el("button", "btn", t("settings.agents.submitCode"));
    send.type = "button";
    const submit = async () => {
      const v = inp.value.trim();
      if (!v) return;
      send.disabled = true;
      try {
        await cmd("authSubmit", { backend: b.id, input: v });
      } catch (err) {
        state.authNote.set(b.id, t("settings.agents.loginFailed", { error: err.message }));
        renderAuth();
        onboarding.paint();
        send.disabled = false;
      }
    };
    send.onclick = (e) => { e.stopPropagation(); submit(); };
    inp.onkeydown = (e) => { if (isComposingKey(e)) return; if (e.key === "Enter") { e.preventDefault(); submit(); } };
    paste.append(inp, send);
    frag.append(paste);
  }
  return frag.childNodes.length ? frag : null;
}

/** 取得の状態を置き換えて描き直す。取り終えたら Claude のモデルの一覧を引き直させる */
function setClaudeSdk(status) {
  const before = state.auth.get("claude");
  state.auth.set("claude", { ...(before ?? {}), sdk: status });
  if (status?.ready && before?.sdk && !before.sdk.ready) forgetVocab("claude");
  renderAuth();
  onboarding.paint();
}

/** 「取得する」（同意して取る）。進みは claudeSdk イベントで届く。答えは取り終わったか失敗した後の状態 */
function installClaudeSdk() {
  const sdk = state.auth.get("claude")?.sdk ?? {};
  setClaudeSdk({ ...sdk, fetching: sdk.fetching ?? { received: 0, total: null }, error: null });
  cmd("claudeSdkInstall")
    .then((status) => { if (status && typeof status.ready === "boolean") setClaudeSdk(status); })
    .catch((e) => setClaudeSdk({ ...sdk, fetching: null, error: { kind: "disk", message: e.message } }));
}

/**
 * ログインは完了まで返ってこない（サーバがコールバックを待つ。10 分で時間切れ）。応答待ちで画面を止めない。
 * fromRow は会話の失敗の行の［ログインし直す］（web/auth-expired.mjs）: 設定の面を開かず、済んだ・やめたの一行も会話に足さない。
 * そのときだけ、終わりを待てる約束（成功ならログインの状態、失敗・取り消しは reject）を返す
 */
function authLogin(b, { fromRow = false } = {}) {
  if (window.plyRemote) { sys(html.t("remote.loginOnHost")); return Promise.resolve(null); }   // リモートの窓からは始めない（renderAuth と同じ理由）
  state.auth.set(b.id, { ...(state.auth.get(b.id) ?? {}), supported: true, pending: true });
  loginActive.set(b.id, Date.now());
  state.authNote.delete(b.id);
  state.logoutNote.delete(b.id);
  renderAuth();
  onboarding.paint();
  if (fromRow) rowLogins.add(b.id);
  let failure, result = null;
  const done = cmd("authLogin", { backend: b.id })
    .then((r) => { result = r; })
    .catch((e) => { failure = e; })
    .finally(async () => {
      rowLogins.delete(b.id);
      loginActive.delete(b.id);
      state.authUrl.delete(b.id);
      forgetVocab(b.id);
      // やめた（［やめる］）は失敗として出さない。失敗の行から始めたものは、行が理由を出す
      if (failure && failure.code !== 'CANCELLED' && !fromRow) state.authNote.set(b.id, authFailureNote(failure));
      await refreshAuth().catch(() => {});
      // ログインが済んだ: 期限切れのまま待っているほかの失敗の行を［もう一度送る］にする（自動では送らない。始めた行は待っている最中なので触らない）
      if (!failure) authRowsSignedIn(b.id);
    })
    .then(() => { if (failure) throw failure; return result; });
  if (!fromRow) done.catch(() => {});
  return done;
}

/**
 * ［状態を確認］（受動で分からない接続を、明示の操作で確かめる）。
 * probe:true で CLI を起こしてよいのはこの明示操作だけ（通常の refreshAuth・設定の表示・定期の確認では付けない）
 */
async function checkAuthNow(b) {
  try {
    const st = await cmd("authStatus", { backend: b.id, probe: true });
    // 確かめたのに、まだ確かめられない（時間切れ・起動の失敗）: 「確かめられなかった」として、初回の窓では選べる行にする（web/agent-usable.mjs の canPick）
    if (st) state.auth.set(b.id, st.unconfirmed ? { ...st, checkFailed: true } : st);
  } catch {
    // 確かめる呼び出し自体が失敗（CLI の起動失敗・切れた接続）。生の文は出さず固定の一文だけ添え、
    // 前の状態と supported は消さないので［状態を確認］［ログイン］の入口は残る
    state.auth.set(b.id, { ...(state.auth.get(b.id) ?? {}), checkFailed: true });
  }
  renderAuth();
  onboarding?.paint();
}

/** カードに出す時間切れ・失敗の一文 */
function authFailureNote(e) {
  if (e?.code === 'TIMEOUT') return t("settings.agents.loginTimedOut");
  // agy が断った理由（「Antigravity がログインを断りました: …」）はそれだけで 1 行。前置きを重ねない
  if (e?.code === 'AGY_LOGIN_REFUSED') return String(e.message ?? "");
  return t("settings.agents.loginFailed", { error: e?.message ?? "" });
}

/**
 * ［やめる］（設定のカード・初回の案内）。待っている authLogin は CANCELLED で返り、カードは未ログインに戻る（一文は出さない。ADR 0243）。
 * ほかの窓が始めたログインもやめられる（その窓はサーバーの cancelled のイベントで待ちを畳む）
 */
async function cancelLogin(b) {
  if (authCancelling.has(b.id)) return;
  authCancelling.add(b.id);
  onboarding.paint();
  await cmd("authCancel", { backend: b.id }).catch(() => null);
  // 「やめる」を押したら、返事の中身によらず待ちを外し、いまの状態を読み直して描き直す（やめたの便りを取りこぼしても戻る）
  loginActive.delete(b.id);
  authCancelling.delete(b.id);
  await refreshAuth().catch(() => {});
}

// 失敗の行から始めたログイン（バックエンドの id）。設定の面を開かず、済んだの一行を会話に足さない（onAuthEvent）
const rowLogins = new Set();
// 会話の中の、ログインの期限切れの失敗の行（{ backend, row }。web/auth-expired.mjs の paintAuthFailure の返り）
let authRows = [];
function authRowsSignedIn(backend) {
  authRows = authRows.filter((x) => x.node.isConnected);
  for (const x of authRows) if (x.backend === backend) x.row.signedIn();
}

/**
 * ターンがログインの期限切れ（401）で失敗した行を、何が切れたかの一文と直す入口にする（docs/design-system.md「ログインの期限切れ」、ADR 0212）。
 * CLI のログインなら、設定の行にも期限切れを出す（server も覚えている。開いていない窓は次の authStatus で知る）
 */
function authFailureRow(node, ev) {
  const b = state.backends.find((x) => x.id === ev.backend);
  const agent = b?.label ?? ev.backend ?? '';
  const auth = ev.auth;
  const pristine = ev.pristine === true;
  const before = auth.mode === 'cli' ? auth.email ?? state.auth.get(ev.backend)?.account ?? null : null;
  const accountName = auth.accountId ? accountList(ev.backend).find(a => a.id === auth.accountId)?.name ?? '' : '';
  const row = paintAuthFailure(node, {
    auth, pristine, agent, accountName, before, remote: Boolean(window.plyRemote) || !b,
    login: () => authLogin(b, { fromRow: true }),
    cancel: () => cmd('authCancel', { backend: ev.backend }).catch(() => {}),
    resend: ({ auto }) => resendFailedTurn({ sessionId: ev.sessionId, messageId: ev.messageId, node, auto, pristine, auth, agent }),
    reissue: () => auth.mode === 'token' ? claudeAccounts.open({ usageLogin: auth.accountId }) : agentAccounts.open(ev.backend),
    spinner: () => runMark(),
  });
  authRows = authRows.filter((x) => x.node.isConnected);
  authRows.push({ backend: ev.backend, node, row });
  const st = state.auth.get(ev.backend);
  // 保存された中断から描いた行（stored）は、もうログインし直したかもしれないので、設定の行の期限切れには数えない
  if (!ev.stored && auth.mode === 'cli' && st?.loggedIn && !st.expired) { state.auth.set(ev.backend, { ...st, expired: true }); renderAuth(); }
}

/** 失敗したターンの自分の発言の行（.m）。送信待ちの id の行、無ければ失敗の行より前の最後の自分の発言 */
function failedUserRow(node, messageId) {
  const own = messageRow(messageId)?.querySelector('.m[data-role="user"]');
  if (own) return own;
  for (let w = node.closest('.mw')?.previousElementSibling; w; w = w.previousElementSibling) {
    const m = w.querySelector(':scope .m[data-role="user"]');
    if (m) return m;
  }
  return null;
}

/**
 * 失敗した発言をもう一度送る（ログインし直したあと）。同じ会話の中で、その発言の手前まで巻き戻して送り直す（「再送信」と同じ rewindSend。ADR 0102）。
 * 巻き戻すので、失敗した発言と失敗の返答は履歴に二重に残らない。何も出ていないターン（pristine）で、後ろに自分の発言も走っている返答も無いときだけ
 * 確かめずに送る。そうでなければ（auto なら送らずに false）、いつもの「再送信」（消えるものを入力欄の上の帯で確かめる）に任せる。
 * auto で送れたら、送り直した発言の手前に「ログインし直して、もう一度送りました」の行を置く（元の失敗の行は巻き戻した範囲と一緒に消える）
 */
async function resendFailedTurn({ sessionId, messageId, node, auto, pristine, auth, agent }) {
  if (state.current !== sessionId || !node.isConnected) return false;
  let m = failedUserRow(node, messageId);
  // 発言の uuid はターンの後の履歴の読み直し（syncHistory）で付く。まだなら読み直す
  if (m && !m.dataset.uuid) { await syncHistory().catch(() => {}); m = failedUserRow(node, messageId); }
  if (!m?.dataset.uuid || state.current !== sessionId) {
    if (!auto) composerError(t('chat.resend.failed', { error: t('chat.message.notSaved') }));
    return false;
  }
  const confirm = async () => { if (!auto) await resendFrom(m, false); return false; };
  if (!pristine) return confirm();
  const data = await cmd('loadSession', { sessionId }).catch(() => null);
  if (!data || state.current !== sessionId || !m.isConnected) return false;
  const index = data.messages.findIndex((x) => x.uuid === m.dataset.uuid);
  if (index < 0) return confirm();
  const tail = tailInfo(data.messages, index, { running: state.runningIds.has(sessionId), forkOnly: Boolean(state.sessions.find((x) => x.id === sessionId)?.delegation) });
  if (tail.users > 0 || tail.running || tail.forkOnly || tail.files) return confirm();
  return rewindSend({ m, source: sessionId, tail, text: data.messages[index].text ?? '', attached: messageAttachments(data, index),
    after: auto ? () => placeResentNote(auth, agent) : null });
}

/** 送り直した発言（会話の最後の自分の発言）の手前に「ログインし直して、もう一度送りました」の行を置く */
function placeResentNote(auth, agent) {
  const users = thread.querySelectorAll('.m[data-role="user"]');
  const target = users[users.length - 1]?.closest('.mw');
  const w = wrap(resentNote(auth, { agent }));
  if (target) target.before(w); else thread.append(w);
  relayoutBranches();
}

/** ログアウト。失敗は押したカードの中（CLI のログインのカード、接続先の一覧を持たないエージェントはそのカード）に出す */
async function authLogout(b) {
  if (loggingOut.has(b.id)) return;
  loggingOut.add(b.id);
  state.logoutNote.delete(b.id);
  renderAuth();
  let failed = false;
  try {
    await cmd("authLogout", { backend: b.id });
  } catch (e) {
    failed = true;
    state.logoutNote.set(b.id, t("settings.agents.logoutFailed", { agent: b.label, error: e.message }));
  } finally { loggingOut.delete(b.id); }
  forgetVocab(b.id);
  // 済んだら［ログインする］へ、失敗したら［ログアウト］へ焦点を戻す（描き直しでボタンが入れ替わるため）
  logoutFocus = { agent: b.id, sel: failed ? '[data-act="logout"]' : '[data-act="login"]' };
  await refreshAuth().catch(() => renderAuth());
}

function onAuthEvent(ev) {
  const b = state.backends.find((x) => x.id === ev.backend);
  const name = b?.label ?? ev.backend ?? "";
  if (ev.phase === "url") {
    // ほかの窓が始めたログインでも、待っている間はカードに［やめる］を出す
    state.auth.set(ev.backend, { ...(state.auth.get(ev.backend) ?? {}), supported: true, pending: true });
    state.authNote.delete(ev.backend);
    // URL はホストの窓にだけ出す（リモートの窓で開いても、ログインの戻り先はホストの PC。docs/remote.md §7.3）
    if (window.plyRemote) { renderAuth(); onboarding.paint(); return; }
    // URL はサーバ経由とはいえ外から来うる。http(s) だと確かめたものだけリンクにする（web/auth-links.mjs）
    state.authUrl.set(ev.backend, { url: String(ev.url ?? ""), message: ev.message ? String(ev.message) : "" });
    renderAuth();
    onboarding.paint();             // 初期設定ダイアログの中でログインを始めたときは、そちらに出す
    // 設定・初回の案内から始めたログインは、カード（行）が待っている様子と開く・写す入口を出すので、会話に URL の一行を足さない（ADR 0243）
    // 開いている設定・案内はそのまま（開き直すと、押した［やめる］から焦点が外れる）
    if (!rowLogins.has(ev.backend)) { if (!onboarding.isOpen()) openSettings(); return; }
    // 会話の失敗の行から始めたログインは、設定の面を開かず、その行に開く・写す入口を出す（URL の一行も会話に残す）
    authRows = authRows.filter((x) => x.node.isConnected);
    for (const x of authRows) if (x.backend === ev.backend) x.row.authUrl?.(String(ev.url ?? ""));
    const row = el("div", "m sys", t("settings.agents.loginUrl", { agent: name }));
    const url = String(ev.url ?? "");
    const a = el("a", null, url);
    if (/^https?:\/\//i.test(url)) { a.href = url; a.target = "_blank"; a.rel = "noreferrer"; }
    row.append(a);
    if (ev.message) row.append(el("span", null, ` ${ev.message}`));
    return append(row);
  }
  state.authUrl.delete(ev.backend);
  loginActive.delete(ev.backend);
  const fromRow = rowLogins.has(ev.backend);
  // やめた（どの窓の［やめる］でも）: 一文は出さず、未ログインに戻す
  if (ev.phase === "cancelled") { refreshAuth().catch(() => {}); return; }
  if (ev.phase === "error") { if (!fromRow) state.authNote.set(ev.backend, authFailureNote(ev)); }
  // 失敗の行から始めたログインは、その行が「✓ ログインしました」に替わるので、会話に一行を足さない
  else if (!fromRow) {
    sys(html.t("settings.agents.loginMessage", { agent: name, message: ev.message ?? t("settings.agents.loginDone") }));
    // ほかの窓・設定からのログイン。期限切れのまま待っている失敗の行を［もう一度送る］にする
    if (ev.phase === "done") authRowsSignedIn(ev.backend);
  }
  refreshAuth().catch(() => {});
}

// ---------------------------------------------------------------- 入力欄の combo
// 人間が入力する箇所は同時に候補も出す（docs/design-system.md §2.4）。

const settingsWrites = new Map();
const modeWrites = new Map();
const settingsFailures = new Map();

function writeMode(sessionId, mode) {
  const write = reserveSettings({ mode, rememberMode: true }, sessionId);
  modeWrites.set(sessionId, write);
  write.finally(() => { if (modeWrites.get(sessionId) === write) modeWrites.delete(sessionId); }).catch(() => {});
  return write;
}
let cwdSaving = 0;   // 作業ディレクトリを保存している間、チップの字を弱くする（docs/design-system.md §4.6）
// 予約を書いている間（まだ行の nextSettings に載っていない間）の選択。入力欄の表示は、最後に選んだ意図をこれで重ねて決める。
// 書いている間に別の会話の変更などで取り直しが走っても、チップが前の選択へ戻らない（pendingChoice）
const inflightNext = new Map();   // sessionId -> [{ patch }]（書く順）
// 書けた予約と、そのときの取り直しの版。それ以前に始まった取り直しの写しは書く前の値を持つので、載せ直す（settleNext）
const settledNext = new Map();    // sessionId -> { value, applied?, worktreePending, version }
function reserveSettings(patch, targetId = state.current) {
  const id = targetId;
  if (!id) return;
  const entry = { patch };
  inflightNext.set(id, [...(inflightNext.get(id) ?? []), entry]);
  if (state.current === id) syncTopbar().catch(() => {});
  const release = () => {
    const rest = (inflightNext.get(id) ?? []).filter((e) => e !== entry);
    if (rest.length) inflightNext.set(id, rest); else inflightNext.delete(id);
  };
  const write = (settingsWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
    let value;
    try { value = await cmd("setTurnSettings", { sessionId: id, ...patch }); } catch (e) { release(); throw e; }
    release();
    const row = state.sessions.find(s => s.id === id);
    if (row && patch.worktreePending === false) row.worktreePending = false;
    settledNext.set(id, { value, worktreePending: row?.worktreePending, version: refreshVersion });
    if (row) row.nextSettings = value;
    settingsFailures.delete(id);
    // 設定保存を待つ操作から、チップの描き直しは独立させる。
    if (state.current === id) { syncSettingsHold(); syncTopbar().catch(() => {}); }
    else syncWorkResume();
    return value;
  });
  settingsWrites.set(id, write);
  write.catch(e => {
    settingsFailures.set(id, { patch, error: e.message });
    // チップは保存できた値に戻し、欄の上に理由と操作を出す。
    if (state.current === id) { syncSettingsHold(); syncTopbar().catch(() => {}); }
    else syncWorkResume();
  }).finally(() => { if (settingsWrites.get(id) === write) settingsWrites.delete(id); }).catch(() => {});
  return write;
}
/**
 * 設定のチップの入口。会話があれば次のターンへ予約する。新しい会話の欄（まだ会話が無い・作っている間）なら state.draft.changes に
 * 選んだ順に集め、会話ができたら startNew が同じ順で流す（できた後に選んだ分は、その場で新しい会話へ流す）。
 * 作業場所は state.draft.cwd（applyCwd）。集めた変更はチップの表示（syncTopbar → draftView）にも使うので、一覧の読み直しでチップが戻らない
 */
function chooseSettings(patch) {
  if (!state.current) { noteDraftChange(patch); syncTopbar().catch(() => {}); return; }
  if (justCreated()) noteDraftChange(patch);
  return reserveSettings(patch);
}
/** いま開いているのは、作ったばかりの会話か（startNew の途中。一覧の行が載るまでは、集めた変更が表示の元になる） */
function justCreated() {
  return Boolean(state.draft.created) && state.current === state.draft.created;
}
function noteDraftChange(patch) {
  const changes = state.draft.changes ??= [];
  const last = changes.at(-1);
  // 同じ項目の続けての変更（モデルを何度か選び直した）は最後の 1 つにまとめる
  if (last && Object.keys(last).sort().join() === Object.keys(patch).sort().join()) changes[changes.length - 1] = patch;
  else changes.push(patch);
}
/**
 * 集めた変更を、いまの値の見え方に畳む。エージェント・接続先を変えると、その先の既定へ戻る（core/server.mjs の reserveTurnSettings と同じ）。
 * base: 別の会話から新しい会話を作るときの、作る前に見えていた選択（startNew の draft.base）。サーバーが引き継ぐ値と同じなので、
 * 作っている間・できた後でチップのモデルが既定（prefs）へ戻らない。別のエージェントを選んだら base は使わない（その先の既定）
 */
function draftView(changes, base = null) {
  const view = base && !(changes ?? []).some((patch) => "backend" in patch && patch.backend !== base.backend) ? { ...base } : {};
  for (const patch of changes ?? []) {
    if ("backend" in patch) { delete view.effort; delete view.mode; delete view.endpoint; if (patch.backend !== view.backend) delete view.account; }
    if ("endpoint" in patch) { delete view.effort; view.model = ""; }
    Object.assign(view, patch);
  }
  return view;
}
/**
 * できた会話へ、作っている間に選んだ設定を流す（作業場所 → 選んだ順の変更）。newSession の引数に載せた分（持ち越した設定）も、
 * 覚える印（rememberModel など）とエージェントの切り替えに伴う既定への戻りは予約を通すのが正本なので、もう一度流す（同じ値なら予約は変わらない）
 */
function sendDraftSettings(draft, sessionId, requestedCwd) {
  const chosenCwd = draft.cwd;
  if (chosenCwd && chosenCwd !== requestedCwd) {
    const ticket = ++cwdSaving;
    $("cwdChip")?.classList.add("saving");
    const write = reserveSettings({ cwd: chosenCwd }, sessionId);
    write?.catch(() => {}).finally(() => { if (ticket === cwdSaving) $("cwdChip")?.classList.remove("saving"); });
  }
  for (const patch of draft.changes ?? []) reserveSettings(patch, sessionId);
}
/**
 * 設定を保存できなかった会話では、入力欄の上に理由と「再試行」「選び直す」（作業ディレクトリのとき）「取り消す」を出し、
 * 送信を止める（web/composer-wait.mjs の hold。docs/design-system.md「入力欄の待ち」）。開いている会話に合わせて出し入れする
 */
function syncSettingsHold() {
  const id = state.current;
  const failure = settingsFailures.get(id);
  if (!failure) { composerWait.release(); return; }
  const { patch, error } = failure;
  const cwd = typeof patch.cwd === "string" ? patch.cwd : null;
  const drop = () => { settingsFailures.delete(id); composerWait.release(); };
  // 押したボタンは一行ごと消える。結果が出たら、また失敗なら出し直した一行の「再試行」へ、通れば入力欄へフォーカスを移す
  // （その間にほかへ移っていたら動かさない）
  const retry = () => {
    drop();
    const work = reserveSettings(patch, id);
    const lost = () => !document.activeElement || document.activeElement === document.body;
    Promise.resolve(work).then(() => { if (state.current === id && lost()) $("prompt").focus(); }, () => { if (state.current === id && lost() && !composerWait.focusAction()) $("prompt").focus(); });
  };
  const actions = [{ label: t("chat.settingsHold.retry"), onClick: retry }];
  if (cwd != null) actions.push({ label: t("chat.settingsHold.rechoose"), onClick: () => { drop(); syncTopbar().catch(() => {}); controls.panels.folder.show(); controls.typeCwd(cwd); } });
  actions.push({ label: t("chat.settingsHold.cancel"), onClick: () => { drop(); syncTopbar().catch(() => {}); $("prompt").focus(); } });
  const reason = cwd != null ? t("chat.settingsHold.cwd", { error }) : t("chat.settingsHold.settings", { error });
  composerWait.hold(`✕ ${reason}`, actions);
}
function paintSettingsNotice() {
  const s = state.sessions.find(s => s.id === state.current);
  const next = s?.nextSettings;
  const pendingWorktree = Boolean(s?.unsent && s.worktreePending);
  // main が返答を終えて裏だけを待っている間（ターンの phase が waiting）は、送信が予約より先に今のターンへ届く（途中送信）。
  const behind = Boolean(next) && (state.work.turns ?? []).find(belongsHere)?.phase === "waiting";
  // 走っているターンが無いときは、次に送るメッセージがそのまま新しい設定で動き、チップも新しい値を出している。
  // 帯は「今のターンには効かない」ことを伝えるためのものなので、走っているターン（と裏の作業待ち）があるときだけ出す
  const show = pendingWorktree || Boolean(next) && (isRunningHere() || behind);
  $("nextSettings").hidden = !show;
  if (!show) {
    $("applySettings").hidden = true;
    $("nextSettingsBehind").hidden = true;
    $("nextSettings").classList.remove("wt-compact");
    paintHandoffNote(s, null);
    return;
  }
  // i18n-dynamic: worktree.pendingTitle
  // i18n-dynamic: worktree.pendingCancel
  $("nextSettings").querySelector('b').textContent = t(pendingWorktree ? 'worktree.pendingTitle' : 'chat.next.title');
  $("cancelSettings").title = t(pendingWorktree ? 'worktree.pendingCancel' : 'chat.next.cancel');
  $("cancelSettings").setAttribute('aria-label', $("cancelSettings").title);
  // ［今すぐ変える］は走っているターンがあるときだけ（裏だけを待っている間は止めない。送ったメッセージは差し込み、予約は次のターンへ。ADR 0341）
  const applyNow = !pendingWorktree && Boolean(next) && !behind && isRunningHere();
  $("applySettings").hidden = !applyNow;
  // i18n-dynamic: chat.next.applyLive
  // i18n-dynamic: chat.next.applyStop
  if (applyNow) $("applySettings").title = t(reservedAppliesLive(s, next) ? 'chat.next.applyLive' : 'chat.next.applyStop');
  if (pendingWorktree) {
    const mark = el('span', 'wt-ic');
    mark.innerHTML = branchIcon;
    mark.setAttribute('aria-hidden', 'true');
    $("nextSettingsText").replaceChildren(mark, el('span', null, t('worktree.pendingSame')));
    $("nextSettings").classList.add('wt-compact');
    $("nextSettingsBehind").hidden = true;
    paintHandoffNote(s, null);
    return;
  }
  if (!next) $("nextSettings").classList.remove("wt-compact");
  // 予約は次のターンから効くので、そう書く（docs/multi-backend.md §2.2）
  $("nextSettingsBehind").hidden = !behind;
  if (behind) $("nextSettingsBehind").textContent = t("chat.next.behindNote");
  if (next) {
    // 項目は「名前: 値」（値だけ太字）。変わったものだけを、エージェント → モデル → エフォート → 承認モードの順に（docs/design-system.md「作業中の設定の変更」）
    const items = [];
    const item = (field, value) => {
      const node = el("span", "next-item");
      // i18n-dynamic: chat.next.name.
      node.append(document.createTextNode(t("chat.next.itemLabel", { name: t(`chat.next.name.${field}`) })), el("b", null, value));
      items.push(node);
    };
    // 既定のモデルは実際に当たる名前を添える（分からなければ「既定」だけ）
    const fallback = state.models[""]?.resolvesTo || state.models[""]?.resolvedLabel ? t("chat.model.defaultResolved", { model: resolvedModel(state.models, "").label }) : t("chat.model.default");
    const nextEndpoint = next.endpoint ?? (next.backend !== s.backend ? "" : s.compatEndpoint ?? "");
    // 互換の接続先のモデルは表示名（web/compat-models.mjs。札を置けないので 1M は（1M））
    const epMain = nextEndpoint ? compatEndpoints.get(nextEndpoint)?.roles?.main : "";
    const epFallback = nextEndpoint ? t("chat.model.defaultResolved", { model: epMain ? compatModelText(epMain) : t("chat.next.endpointMain") }) : fallback;
    const switching = next.backend !== s.backend;
    if (switching) item("backend", labelOf(next.backend));
    if (switching || next.model !== (s.model ?? "")) item("model", `${next.model ? (nextEndpoint ? compatModelText(next.model) : state.models[next.model]?.label ?? next.model) : epFallback}${switching && !next.model && fallback === t("chat.model.default") ? t("chat.next.targetDefault") : ""}`);
    if (next.effort !== undefined && next.effort !== (s.effort ?? "")) item("effort", next.effort || t("chat.next.useDefault"));
    if (next.mode !== undefined && next.mode !== s.mode) item("mode", state.modes[next.mode]?.label ?? next.mode);
    if (next.cwd) item("cwd", worktreeNextText(next.cwd) ?? next.cwd);
    // 接続先は 1 項目（互換ならその名前、公式ならアカウントの名前。'' は CLI のログイン。ADR 0359）
    const connChanged = next.endpoint !== undefined && next.endpoint !== (s.compatEndpoint ?? "")
      || !nextEndpoint && next.account !== undefined && next.account !== (s.claudeAccount ?? "");
    if (connChanged) item("endpoint", nextEndpoint ? endpointLabel(nextEndpoint) : accountLabel(next.account ?? s.claudeAccount ?? "", next.backend));
    if (!items.length) {
      $("nextSettings").hidden = true;
      $("applySettings").hidden = true;
      $("nextSettingsBehind").hidden = true;
      $("nextSettings").classList.remove("wt-compact");
      $("nextSettingsText").replaceChildren();
      paintHandoffNote(s, null);
      return;
    }
    // 変えるのが worktree だけのときは、軽い 1 行（「次のターンから適用」＋枝分かれの印の札。ADR 0089）
    const compact = !behind && items.length === 1 && Boolean(next.cwd && worktreeNextText(next.cwd));
    $("nextSettings").classList.toggle("wt-compact", compact);
    if (compact) {
      const mark = el("span", "wt-ic");
      mark.innerHTML = branchIcon;
      mark.setAttribute("aria-hidden", "true");
      $("nextSettingsText").replaceChildren(mark, el("span", null, worktreeNextText(next.cwd)));
      $("nextSettings").querySelector('b').textContent = t('chat.next.titleCompact');
    } else $("nextSettingsText").replaceChildren(...items);
  }
  paintHandoffNote(s, next);
}
/**
 * 予約が全部、止めずにその場で効くか（［今すぐ変える］の title の出し分け。決めるのはサーバーの applyReservedNow で、これは見込み）。
 * エージェント・作業ディレクトリ・接続先・アカウントを変えるときはいつも止める。Claude Code の Bypass は、Bypass で始めたターンでなければ止める
 */
function reservedAppliesLive(s, next) {
  if (!s || !next || (next.backend && next.backend !== s.backend) || next.cwd || next.endpoint !== undefined || next.account !== undefined) return false;
  const caps = capsOf(s.backend);
  if (next.model !== undefined && next.model !== (s.model ?? "") && (!next.model || caps.liveModel !== true)) return false;
  if (next.effort !== undefined && next.effort !== (s.effort ?? "") && caps.liveEffort !== true) return false;
  if (next.mode !== undefined && next.mode !== s.mode && (caps.liveMode !== true || (s.backend === "claude" && next.mode === "bypass"))) return false;   // backend-allow: Claude の SDK は Bypass をクエリーの開始でしか許さない（claude.mjs の bypassQueries）。ボタンの説明の見込みだけ
  return true;
}
/**
 * エージェントを変える予約のときだけ、引き継がないものを 1 行で出し、残りは「詳しく」に畳む（既定は閉じる。デスクトップもスマホも）。
 * 境界は docs/backend-handoff.md（発言・ツールの記録は渡す。過去の承認・考えた内容・元のエージェントの内部の状態は渡さない）
 */
function paintHandoffNote(s, next) {
  const box = $("nextHandoff");
  const switching = Boolean(next?.backend) && next.backend !== s?.backend;
  box.hidden = !switching;
  if (!switching) { box.replaceChildren(); delete box.dataset.key; return; }
  const from = labelOf(s.backend), to = labelOf(next.backend);
  // 同じ切り替えなら作り直さない（開いた「詳しく」を閉じない）
  const key = `${s.backend}>${next.backend}`;
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.open = false;
  const summary = el("summary");
  summary.append(el("span", null, t("chat.next.handoff.line")), el("span", "more", t("chat.next.handoff.more")));
  const rows = el("dl");
  const facts = [
    [t("chat.next.handoff.keep"), t("chat.next.handoff.keepValue")],
    [t("chat.next.handoff.drop"), t("chat.next.handoff.dropValue", { from, to })],
    [t("chat.next.handoff.change"), t("chat.next.handoff.changeValue", { to })],
  ];
  for (const [label, value] of facts) {
    const row = el("div");
    row.append(el("dt", null, label), el("dd", null, value));
    rows.append(row);
  }
  box.replaceChildren(summary, rows);
}
// ［今すぐ変える］: 全部がその場で効けば止めずに切り替え、1 つでも効かなければ止めて新しい設定で続けさせる（サーバーが決める。ADR 0341）
$("applySettings").onclick = async () => {
  const sessionId = state.current;
  const button = $("applySettings");
  button.disabled = true;
  try {
    await cmd("applyTurnSettingsNow", { sessionId });
    $("settingsError").textContent = "";
  } catch (e) {
    if (state.current === sessionId) $("settingsError").textContent = e.message;
  } finally {
    button.disabled = false;
  }
};
$("cancelSettings").onclick = () => {
  const s = state.sessions.find(s => s.id === state.current);
  if (s?.unsent && s.worktreePending) {
    s.worktreePending = false;
    reserveSettings({ worktreePending: false });
    controls.paint();
    paintSettingsNotice();
  } else reserveSettings({ cancel: true });
};

/** 最近使った作業ディレクトリ。いつ使ったかを添える */
function cwdOptions() {
  const seen = new Map();
  for (const s of state.sessions) {
    if (!s.place) continue;
    if (!seen.has(s.place) || (s.lastModified ?? 0) > seen.get(s.place)) seen.set(s.place, s.lastModified ?? 0);
  }
  return [...seen].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([d, t]) => ({ value: d, hint: relTime(t), time: t }));
}

// Claude のアカウントの設定（web/claude-accounts.mjs）。入力欄のチップが候補を引くので、controls より先に作る
const claudeAccounts = setupClaudeAccounts({ cmd, requests: sessionStore.connections.claude,
  openSettings: () => { if ($('onboardingDialog').open) $('onboardingDialog').close(); onboarding.open(); },
  onChange: () => { forgetVocab(claudeAccounts.agent); delegationSettings.event({ change: 'accounts' }); connAsked.clear(); renderAuth(); },
  isDefault: (id) => connIsDefault(claudeAccounts.agent, 'account', id),
  makeDefault: (id) => setConnDefault(claudeAccounts.agent, { account: id }),
  onAddEnd: () => connAddEnd() });
// Claude 以外のエージェントのアカウントの設定（web/agent-accounts.mjs。ADR 0222）
const agentAccounts = setupAgentAccounts({ cmd, labelOf, requests: sessionStore.connections.accounts,
  openSettings: () => { if ($('onboardingDialog').open) $('onboardingDialog').close(); onboarding.open(); },
  onChange: backend => { forgetVocab(backend); connAsked.clear(); renderAuth(); },
  isDefault: (bid, id) => connIsDefault(bid, 'account', id),
  makeDefault: (bid, id) => setConnDefault(bid, { account: id }),
  onAddEnd: () => connAddEnd() });
/** エージェントのアカウントの一覧（共通の形 { id, name, ready }）。取ってあるもの（同期） */
function accountList(bid) {
  const kind = capsOf(bid).accounts;
  if (kind === 'token') return claudeAccounts.list().map((a) => ({
    id: a.id, name: a.name, ready: Boolean(a.usageLogin), connectors: a.connectors ?? null,
  }));
  if (kind === 'agent') return agentAccounts.list(bid).map((a) => ({ id: a.id, name: a.name, ready: Boolean(a.hasCredential) }));
  return [];
}
/** エージェントのアカウントの一覧を取り直す */
async function loadAccounts(bid) {
  const kind = capsOf(bid).accounts;
  if (kind === 'token') await claudeAccounts.load().catch(() => []);
  else if (kind === 'agent') await agentAccounts.load(bid).catch(() => []);
  return accountList(bid);
}
/**
 * 会話の予約を書いている間の選択（まだ nextSettings に載っていない分）。書いている間に来た一覧の写しは書く前の予約を持つので、
 * そのまま表示すると、選んだ直後のチップが前の選択へ戻る。最後に選んだ意図を、一覧の写しや保存の応答より優先して見せる。
 * エージェントを変える選択は、その先の既定へ戻る（draftView と同じ）ので reset を付け、前のエージェントの予約の値を読ませない。
 * 取り消す操作（cancel）が混ざるときは重ねない（保存できた値を見せる）
 */
function pendingChoice(session) {
  const list = session ? inflightNext.get(session.id) : null;
  if (!list?.length || list.some((e) => e.patch.cancel)) return null;
  const view = draftView(list.map((e) => e.patch));
  const saved = session.nextSettings?.backend ?? session.backend;
  return view.backend !== undefined && view.backend !== saved ? { ...view, reset: true } : view;
}
/** 取り直しの写しを載せた後に呼ぶ。書けた予約より前に始まった取り直しなら、書けた値を載せ直す（後に始まった取り直しなら、正本として任せる） */
function settleNext(version) {
  for (const [id, entry] of settledNext) {
    if (version > entry.version) { settledNext.delete(id); continue; }
    const row = state.sessions.find((s) => s.id === id);
    if (!row) continue;
    // 送って消した予約を、書く前の取り直しが古い nextSettings のまま戻しても帯を出し直さない。
    // チップの元（会話の行）も、その予約の値にしてから消す（予約の前のモデルへ戻さない）。取り消しは applied を持たない
    if (entry.value == null && entry.applied) {
      const applied = entry.applied;
      if (applied.backend !== undefined) row.backend = applied.backend;
      if (applied.model !== undefined) row.model = applied.model;
      if (applied.effort !== undefined) row.effort = applied.effort;
      if (applied.mode !== undefined) row.mode = applied.mode;
      if (applied.cwd) row.cwd = applied.cwd;
      if (applied.account !== undefined) row.claudeAccount = applied.account;
      if (applied.endpoint !== undefined) row.compatEndpoint = applied.endpoint;
    }
    row.nextSettings = entry.value;
    if (entry.worktreePending !== undefined) row.worktreePending = entry.worktreePending;
  }
}
function composerSelection() {
  const session = state.sessions.find(s => s.id === state.current);
  const draft = !session || justCreated() ? draftView(state.draft.changes, state.draft.base) : pendingChoice(session);
  const backend = draft?.backend ?? session?.nextSettings?.backend ?? activeBackendId();
  const account = composerAccount({ backend, session, draft, prefs: state.prefs, kind: capsOf(backend).accounts });
  const endpoint = draft?.endpoint ?? (draft?.reset ? '' : endpointOf(session));
  const model = draft?.model ?? (draft?.reset ? '' : session?.nextSettings?.model ?? session?.model) ?? '';
  return { session, draft, backend, account, endpoint, model, hasAccounts: Boolean(capsOf(backend).accounts) };
}
function selectedBackend() { return composerSelection().backend; }
/**
 * アカウントの候補。選んでいたものが消えていれば、その旨の行を残す（黙って別のものに見せない）。
 * 使えるアカウントの行には、その週の使用量を添える（quota はそのエージェントの使用量。web/header-usage.mjs の weekUsage）
 */
function accountOptions(quota) {
  const { backend, account, model } = composerSelection();
  return accountOptionsOf(backend, account, quota, model || state.models['']?.resolvesTo);
}
/**
 * 登録した Claude アカウントの claude.ai のコネクター（ADR 0340 段 3）の、モデルの面の 2 行目の短い文。
 * スイッチがオンのアカウントだけ（サーバーの enrichClaudeAccountsList が connectors を足す）。止まっていれば warn
 */
// i18n-dynamic: composer.account.connectors.why.
function connectorsNote(c) {
  if (!c?.enabled) return null;
  if (c.status !== 'ok') {
    const key = c.blockKind === 'env' && c.blockScope === 'settings' ? 'settings' : (c.blockKind ?? 'login');
    return { text: t('composer.account.connectors.stopped', { why: t(`composer.account.connectors.why.${key}`) }), warn: true };
  }
  if (c.connectedCount == null) return null;
  return { text: c.needsAuthCount ? t('composer.account.connectors.countAuth', { n: c.connectedCount, auth: c.needsAuthCount }) : t('composer.account.connectors.count', { n: c.connectedCount }) };
}
/** 「CLI のログイン」の接続先の 2 行目（公式 · ログイン中のメール。メールが分からなければ「公式」） */
function cliLoginSub(bid) {
  const st = state.auth.get(bid);
  return st?.loggedIn && st.account ? t("conn.officialAs", { email: st.account }) : t("conn.official");
}
function accountOptionsOf(backend, value, quota, model) {
  const list = accountList(backend);
  return [
    { value: "", label: t("conn.cliLogin"), hint: cliLoginSub(backend), usage: weekUsage(quota, "", model), isDefault: connIsDefault(backend, "cli") },
    ...list.map((a) => ({ value: a.id, label: a.name, hint: a.ready ? t("conn.official") : t("conn.subSignedOut"), warn: !a.ready,
      usage: a.ready ? weekUsage(quota, a.id, model) : null, conn: a.ready ? connectorsNote(a.connectors) : null, isDefault: connIsDefault(backend, "account", a.id) })),
    ...(value && !list.some((a) => a.id === value) ? [{ value, label: t("chat.endpoint.deleted"), hint: t("chat.account.chooseAgain"), gone: true }] : []),
  ];
}
function accountLabel(id, bid = null) {
  if (!id) return defaultEndpointLabel(bid);
  const lists = bid ? [accountList(bid)] : state.backends.map((b) => accountList(b.id));
  return lists.flat().find((a) => a.id === id)?.name ?? t("chat.endpoint.deleted");
}
/**
 * 接続先の警告（入力欄の上の一文）は 1 つ。互換の接続先を選んでいればその警告、公式なら選んだアカウントの警告（ADR 0359）
 */
const connWarnings = { account: "", endpoint: "" };
let connWarning = "";
function paintConnWarning(part, text) {
  connWarnings[part] = text;
  const next = state.endpoint ? connWarnings.endpoint : connWarnings.account;
  if (connWarning && $("settingsError").textContent === connWarning) $("settingsError").textContent = "";
  connWarning = next;
  if (next) $("settingsError").textContent = next;
}
/** 入力欄のアカウントの出し分け。登録が無く、選んでもいない会話には、モデルの面にアカウントの節を出さない */
async function syncAccount(s, bid, { value = composerSelection().account, visible = true, current = () => true } = {}) {
  const supported = Boolean(capsOf(bid).accounts);
  const list = supported && visible && !browserEmbedded ? await loadAccounts(bid) : [];
  if (!current()) return;
  state.accountShown = visible && supported && (list.length > 0 || Boolean(value));
  const chosen = list.find((a) => a.id === value);
  const warning = !state.accountShown || !value ? "" : !chosen ? t("chat.endpoint.deletedWarning")
    : !chosen.ready ? t("chat.account.noTokenWarning", { name: chosen.name }) : "";
  state.account = value;
  paintConnWarning("account", warning);
}

// 互換の接続先の設定（web/compat-endpoints.mjs）。入力欄の面が候補を引くので、controls より先に作る
const compatEndpoints = setupCompatEndpoints({ cmd, requests: sessionStore.connections.endpoints,
  openSettings: () => { if ($('onboardingDialog').open) $('onboardingDialog').close(); onboarding.open(); },
  openPage: name => $(`${name}Tab`)?.click(),
  onChange: () => { effortsLoader.invalidate(selection => Boolean(selection.endpoint)); sessionStore.invalidateHeader(); syncTopbar().catch(() => {}); renderAuth(); },
  onAddEnd: () => connAddEnd() });
// 管理の面が開きたいとき、面をそのエージェントのカードの「接続先」の一覧の中へ移す
claudeAccounts.onOpen(() => mountPanel(claudeAccounts.agent, 'accounts', claudeAccounts.panel));
agentAccounts.onOpen(id => mountPanel(id, 'accounts', agentAccounts.panel));
compatEndpoints.onOpen(id => { if (id) mountPanel(id, 'endpoints', compatEndpoints.panel); });
function defaultEndpointLabel(bid) {
  return state.backends.find(b => b.id === bid)?.defaultConnectionLabel ?? t("conn.cliLogin");
}
function endpointLabel(id) {
  return compatEndpoints.get(id)?.name ?? t("chat.endpoint.deleted");
}
/** 会話の次のターンの接続先（予約があればそれ。エージェントを変える予約で接続先が書かれていなければ公式） */
function endpointOf(s) {
  if (!s) return "";
  const next = s.nextSettings;
  return next?.endpoint ?? (next && next.backend !== s.backend ? "" : s.compatEndpoint ?? "");
}
/** 入力欄の接続先の出し分け。選べないエージェントでは節を出さない。消えた・確認に失敗した接続先は入力欄の上に一文 */
async function syncEndpoint(s, bid, { value: selected = endpointOf(s), visible = Boolean(s), current = () => true } = {}) {
  const supported = Boolean(capsOf(bid).compatEndpoints);
  const list = supported && !browserEmbedded ? await compatEndpoints.load().catch(() => []) : [];
  if (!current()) return;
  const value = supported ? selected : '';
  state.endpointShown = visible && supported;
  const chosen = list.find((e) => e.id === value);
  const warning = !value ? "" : !chosen ? t("chat.endpoint.deletedWarning")
    : chosen.limited ? t('chatgpt.limitTurn')
    : chosen.ready === false ? t("chat.endpoint.failedWarning", { name: chosen.name }) : "";
  state.endpoint = value;
  paintConnWarning("endpoint", warning);
}
/** 入力欄のモデルの面に渡す接続先の値と口（web/composer-controls.mjs の endpointSection / compatModelSection） */
function endpointView(bid) {
  if (!state.endpointShown) return null;
  return endpointViewOf(bid, state.endpoint);
}
/** 接続先の値と口（選んでいる接続先 selected を渡す版。子の会話のモーダルの入力欄もこれで作る） */
function endpointViewOf(bid, selected) {
  const list = compatEndpoints.list(bid);
  const row = list.find((e) => e.id === selected) ?? null;
  const where = (e) => e.kind === 'chatgpt-plan' ? t('chatgpt.usingPlan') : `${KIND_LABEL[e.kind]} · ${e.baseUrl.replace(/^https?:\/\//, "")}`;
  return {
    selected, row, lost: lostText(bid),
    roleNames: bid === "claude" ? CLAUDE_ROLES.map((r) => [r.key, r.short]) : [],
    // 先頭は CLI のログイン（アカウントの節が無い面ではこれが公式の行。web/composer-controls.mjs の connOptions）
    options: [
      { value: "", label: defaultEndpointLabel(bid), sub: cliLoginSub(bid), usage: weekUsage(usageSource.get(bid)?.quota, ""), isDefault: connIsDefault(bid, "cli") },
      ...list.map((e) => ({ value: e.id, label: e.name, isDefault: connIsDefault(bid, "endpoint", e.id), warn: e.ready === false,
        sub: e.ready === false ? t("conn.subFailed", { kind: where(e) }) : where(e), title: `${e.name}（${e.baseUrl}）` })),
      ...(selected && !row ? [{ value: selected, label: t("chat.endpoint.deleted"), sub: t("chat.account.chooseAgain"), gone: true }] : []),
    ],
    manage: () => openAgentConns(bid),
  };
}

/**
 * 接続先の候補の取得口（メインの入力欄と同じ部品で、選んでいる値だけ呼び手のもの）。子の会話のモーダルの入力欄・bot のページが使う。
 * 登録が無く選んでもいないアカウントの節、選べないエージェントの接続先の節は出さない（syncAccount / syncEndpoint と同じ）
 */
const connChoices = {
  load: async (backend) => {
    await Promise.all([loadAccounts(backend), capsOf(backend).compatEndpoints ? compatEndpoints.load().catch(() => []) : null]);
  },
  accounts: (backend, value, model) => {
    if (!capsOf(backend).accounts) return null;
    if (!accountList(backend).length && !value) return null;
    return accountOptionsOf(backend, value, usageSource.get(backend)?.quota, model);
  },
  endpointView: (backend, selected) => (capsOf(backend).compatEndpoints ? endpointViewOf(backend, selected) : null),
  hasAccounts: (backend) => accountList(backend).length > 0,
};

/** 作業ディレクトリを変える（入力欄のチップ・フォルダーを送り終えたとき）。送信済みの会話は次のターンから */
function applyCwd(v) {
  state.cwd = v;
  controls.paint();
  // 会話がまだ無い間、または作ったばかりで一覧に行が載る前は、作業場所は草稿（syncTopbar が読む）に持つ
  if (!state.current || justCreated()) state.draft.cwd = v;
  if (!state.current) { adoptEfforts().catch(() => {}); return; }
  // 保存できるまでは弱い字。失敗したら reserveSettings がチップを元の値へ戻す
  const ticket = ++cwdSaving;
  $("cwdChip").classList.add("saving");
  const write = reserveSettings({ cwd: v });
  write?.catch(() => {}).finally(() => { if (ticket === cwdSaving) $("cwdChip").classList.remove("saving"); });
  return write;
}

// 手元のフォルダーをホストへ送る（リモートの窓だけ。入口は添付のボタンのメニュー。web/folder-upload.mjs・web/attach-menu.mjs、
// docs/remote.md §8.1）。送り終えたら、「作業フォルダーにする」が入なら送り先を送り始めたときの会話の作業フォルダーにする。
// 切ってあれば作業フォルダーは変えず、送り先を会話に一行で知らせる
const folderUpload = canSendFolders() ? createFolderUpload({
  cmd,
  connected: () => transport.connected,
  session: () => state.current ?? null,
  onDone: async (dest, sessionId, { makeCwd = true } = {}) => {
    if (!makeCwd) return "other";   // 送り先は送る面の「applied.other」が知らせる
    if (sessionId === (state.current ?? null)) {
      const unsent = !sessionId || state.sessions.find((s) => s.id === sessionId)?.unsent;
      applyCwd(dest);
      return unsent ? "now" : "next";
    }
    if (!sessionId) return "other";
    await cmd("setTurnSettings", { sessionId, cwd: dest });
    return "next";
  },
  onChange: () => attachMenu?.refresh(),
}) : null;
let attachMenu = null;   // 添付のボタン（+）のメニュー（wireDropZone で作る。どの接続でも開く。ADR 0252）

/** 添付のボタンの読み上げと title（いつもメニューを開く。開いている間は + が × に回る。style.css の .attach-plus） */
function syncAttachButton() {
  const b = $("attach");
  b.title = t("chat.attach.source.buttonTitle");
  b.setAttribute("aria-label", b.title);
  b.setAttribute("aria-haspopup", "dialog");
  if (!b.hasAttribute("aria-expanded")) b.setAttribute("aria-expanded", "false");
}

/** モデルの一覧・エフォートの段が見る作業場所。会話があればその次のターンの場所、まだ無い草稿では選んでいる場所。
 *  その場所のプロジェクト設定が Claude のモデルの一覧・段を変える（作ったばかりの会話は予約が届くまで下書きの場所） */
function vocabCwd(s, choice = null) {
  if (s) return (justCreated() && state.draft.cwd) || choice?.cwd || s.nextSettings?.cwd || s.cwd || '';
  return state.draft.cwd || state.cwd || '';
}
/** いま入力欄で選んでいるものの、エフォートの段の問い合わせ（モデル・作業場所・接続先まで。表示の鍵と取得の鍵は同じ） */
function effortSelection() {
  const s = state.sessions.find(x => x.id === state.current);
  const choice = composerSelection();
  return { backend: state.shownBackend ?? activeBackendId(), account: choice.account, endpoint: choice.endpoint, model: state.model, cwd: vocabCwd(s, choice.draft) };
}
/**
 * これから選ぶ値（予約の保存はまだ）のエフォートの段を、裏で取っておく。予約が書けたあとの描き直しは、同じ鍵の取得に相乗りする。
 * 選び直された後の結果は、鍵が違うので使われない
 */
function warmEfforts(next) {
  effortsLoader.load({ ...effortSelection(), ...next }).catch(() => {});
}
/** いま選んでいるもののエフォートの段を取り、まだ同じ選択なら描く。モデルを選んだ直後から始め、予約の保存を待たない */
async function adoptEfforts() {
  const selection = effortSelection();
  if (effortsView.fresh(selection)) return true;
  if (!await effortsView.adopt(selection, effortSelection, noEfforts())) return false;
  state.efforts = effortsView.efforts;
  state.effortDisabled = Object.keys(state.efforts).length <= 1;
  controls.paint();
  return true;
}
/**
 * エージェントを選んだ瞬間に、そのエージェントのモデル・エフォートの取得を始める。会話があるときは、選択の予約を書き終えてから
 * syncTopbar が描き直すので、取得をそれまで待たせない（同じ鍵の取得は相乗りする）。選び直されたら結果は使われない（鍵が違う）
 */
function warmAgentChoices(backend) {
  const s = state.sessions.find(x => x.id === state.current);
  const { backend: curBackend, endpoint: curEndpoint } = composerSelection();
  const draft = s ? state.drafts.get(s.id) : state.draft;
  const sameDraft = draft && (!draft.backend || draft.backend === backend);
  const account = curBackend === backend && curEndpoint ? '' : composerAccount({
    backend, session: s, draft: sameDraft ? draft : null, prefs: state.prefs, kind: capsOf(backend).accounts,
  });
  const cwd = vocabCwd(s);
  loadVocab(backend, account, cwd).then(({ models }) => {
    if (state.shownBackend !== backend) return;
    effortsLoader.load({ backend, account, model: defaultModelOf(models), cwd }).catch(() => {});
  }).catch(() => {});
}

// 使用量の取得は設定の「使用量」とヘッダーのチップで共有する（同じエージェントの取得が走っていれば相乗り）。
// 入力欄の controls は作る時点で get() を呼ぶ（承認モードのチップの when）ので、それより前に作る
const usageSource = sessionStore.usage;
// i18n-dynamic: channels:side.botState.
const controls = chatComposer.useControls({
  cmd,
  get: () => {
    const bid = state.shownBackend ?? activeBackendId();
    // 切り替えた直後は、前のエージェントのモデル・エフォートの一覧を出さない（取れたら syncTopbar が鍵を合わせる）
    const choice = composerSelection();
    const wanted = vocabKey({ backend: bid, account: choice.account, endpoint: choice.endpoint,
      cwd: vocabCwd(choice.session, choice.draft) });
    const modelsReady = vocabReady(state.vocabKey, wanted), effortsReady = modelsReady && effortsView.ready(effortSelection());
    return {
      cwd: state.cwd, recent: cwdOptions(),
      backends: state.backends, backend: bid,
      // エージェントの行の右端の週の使用量（取れないものは出さない）
      backendUsage: (id) => weekUsage(usageSource.get(id)?.quota, ""),
      // 一覧のほかのエージェントがアカウントを登録しているか（登録していれば棒はアカウントの行だけ。今のエージェントは accounts で決まる）
      backendHasAccounts: (id) => accountList(id).length > 0,
      // エージェントが 1 つしか無ければ選ぶ口を出さない
      backendSwitchable: state.backends.length > 1,
      agentView: (id) => { const b = state.backends.find((x) => x.id === id); return b ? agentRows.condensed(rowAgent(b)) : null; },
      models: modelsReady ? state.models : {}, modelsPending: !modelsReady, model: state.model,
      // 安全装置で切り替わったモデル（選んだモデルの札に「⇄ X」を添える）
      switched: state.switched && state.switched.sessionId === state.current && !answeredByChosen(state.switched.model) ? { label: modelDisplayName(state.models ?? {}, state.switched.model) } : null,
      efforts: effortsReady ? state.efforts : {}, effortsPending: !effortsReady, effort: state.effort, effortDisabled: !effortsReady || state.effortDisabled,
      accounts: state.accountShown ? accountOptions(usageSource.get(bid)?.quota) : null, account: state.account,
      endpoint: endpointView(bid),
      modes: modelsReady ? state.modes : {}, modesPending: !modelsReady, mode: state.mode,
      // 普通のチャットは bot を選ばない（bot の仕事は bot の面の DM から。ADR 0362）。エージェントの名前と「使用量」の口だけ
      destination: {
        sent: true, backendLabel: labelOf,
        // エージェントの一覧の下の「使用量」（使用量の画面を開く）
        openUsage: () => { onboarding.open('usage'); $('usageTab').click(); },
      },
      git: state.git.data,
      worktree: state.worktree.data,
      worktreePending: Boolean(state.sessions.find(s => s.id === state.current)?.worktreePending),
      // 別の会話が同じリポジトリに書き込み中なら { who }。チップと面に知らせる
      worktreeBusy: worktreeBusyPlan(),
      // 書き込み中の確認の状態（'checking' / 'failed' / 'confirmed'）。確認中・失敗を「書き込みなし」の顔で出さない
      worktreeCheck: worktreeCheckState(),
    };
  },
  on: {
    cwd: applyCwd,
    worktreeSplit: () => startWorktree(),
    worktreeBack: () => backFromWorktree(),
    backend: (v) => { state.shownBackend = v; controls.paint(); warmAgentChoices(v); chooseSettings({ backend: v, model: "" }); },
    model: (v) => chooseModel(v),
    // 互換の接続先。'' は公式。モデルは接続先の既定（メイン）に戻る（server も同じ）
    endpoint: (v) => { state.endpoint = v; state.model = ""; state.effort = ""; controls.paint(); chooseSettings({ endpoint: v }); warmEfforts({ endpoint: v, model: "" }); },
    // Claude のアカウント。'' は CLI のログイン
    account: (v) => { state.account = v; controls.paint(); chooseSettings({ account: v }); warmEfforts({ account: v }); },
    // 接続先の一覧で CLI のログイン・アカウントを選んだ（互換を選んでいれば公式に戻す。1 回の予約で両方を書く。ADR 0359）
    conn: ({ endpoint = "", account = "" }) => {
      const moved = endpoint !== (state.endpoint ?? "");
      state.endpoint = endpoint; state.account = account;
      if (moved) { state.model = ""; state.effort = ""; }
      controls.paint();
      chooseSettings(capsOf(state.shownBackend ?? activeBackendId()).compatEndpoints ? { endpoint, account } : { account });
      warmEfforts(moved ? { endpoint, account, model: "" } : { account });
    },
    effort: (effort) => { state.effort = effort; controls.paint(); chooseSettings({ effort, rememberEffort: true }); },
    mode: (v) => {
      state.mode = v;
      controls.paint();
      // 新しい会話の欄（まだ会話が無い・作っている間）: 覚える印つきで集め、会話ができたらそこへ流す。
      // 以前はここで setPref を送り、新しい会話に届かないまま既定のモードだけを書き換えていた
      if (!state.current) { chooseSettings({ mode: v, rememberMode: true }); return; }
      if (justCreated()) noteDraftChange({ mode: v, rememberMode: true });
      const sessionId = state.current, backend = activeBackendId();
      const s = state.sessions.find(s => s.id === sessionId);
      if (s?.nextSettings?.backend && s.nextSettings.backend !== backend) {
        reserveSettings({ mode: v, rememberMode: true });
        return;
      }
      // この会話の次の送信と、同じエージェントで作る会話の既定に使う
      writeMode(sessionId, v).catch(() => {});
    },
    // モデルの面を開いた。候補を裏で取り直し、変わっていたら描き直す
    openModel: () => {
      const { backend, account, endpoint } = composerSelection();
      revalidateVocab(backend, endpoint ? '' : account, vocabCwd(state.sessions.find(x => x.id === state.current)));
      usageSource.load(backend).catch(() => {});
      // エージェントの一覧で、ほかのエージェントの棒を出すかを決めるのに、そのアカウントの登録も要る（取ってあれば何もしない）
      const registered = () => state.backends.map((b) => accountList(b.id).length > 0).join();
      const before = registered();
      Promise.all(state.backends.filter((b) => b.id !== backend && capsOf(b.id).accounts).map((b) => loadAccounts(b.id)))
        .then(() => { if (registered() !== before && controls.panels.model.open) controls.paint(); }).catch(() => {});
    },
  },
});

// カーソル位置の「/」。候補はコンテキスト画面と同じ探索結果から来る（core の slashSkills）。
// 送信・下書きの後片付けからも触るので、入力欄と送信の配線より先に用意する
const slashSkills = chatComposer.useSlash({
  cwd: () => state.cwd.trim() || state.draft.cwd || "",
  canCompact: () => canCompactHere(),
  compactNote: () => t('compaction.agentManaged', { agent: labelOf(selectedBackend()) }),
  load: (cwd) => cmd("slashSkills", { cwd: cwd || undefined }),
  off: () => shellComposer.active || composerEditor.inCode(),
});

// ---------------------------------------------------------------- セッション一覧（web/side.mjs）

// ルーティンの見出しと「チャンネル ＋」の節（web/channels/sidebar.mjs が描く）。絞り込んでいないとき一覧に入る（web/side.mjs の buildPlaces）
const channelExtraNodes = [...document.querySelectorAll('#channelsSide .cs-sec[data-sec="routines"], #channelsSide .cs-sec[data-sec="channels"]')];
// メインの面（会話 / Channels）。channelsUi はこの後で作るので、作る前（起動の途中）は会話の面とみなす
const surface = () => { try { return channelsUi.tab; } catch { return 'chats'; } };
/** 脇の行の id がスレッドの行（"thread:<チャンネル>:<根>"）なら { channelId, threadId } */
const threadOfRow = (id) => { const m = /^thread:([^:]+):(.+)$/.exec(String(id ?? '')); return m ? { channelId: m[1], threadId: m[2] } : null; };

const side = createSide({
  onOpen: (id, jump) => {
    const thread = threadOfRow(id);
    if (thread) return viewAddress.go(thread);
    channelsUi.setTab('chats');
    return id == null || id === pendingNewSession?.id ? startNew(state.draft) : openFromSearch(id, jump);
  },
  onOpenChannel: (channelId) => viewAddress.go({ channelId }),
  onNewBot: async (anchor) => {
    if (await botEnablement.request(anchor)) viewAddress.go({ kind: 'bot', id: 'new' });
  },
  // チャンネルの見出しの ＋: 流れを開いて、流れの入力欄（新しいスレッドを書く所）へ
  onNewInChannel: (channelId) => {
    viewAddress.go({ channelId });
    // 狭い画面では移ると引き出しが閉じる（channels:show）。背後の inert を外してから置く
    requestAnimationFrame(() => { settleDrawer(); document.querySelector('#chFeed .ch-input')?.focus({ preventScroll: true }); });
  },
  channelExtras: () => channelExtraNodes,
  // 本文まで探す。画面は新しい WS コマンドを足さず、操作の一覧の sessions.search を汎用の invoke で呼ぶ（core/ops/sessions.mjs）
  onSearch: (input) => cmd("invoke", { op: "sessions.search", args: input }),
  // 新しいチャットは会話の面で始める（Channels の面を見ていたら戻す）
  onNew: (o) => { channelsUi.setTab('chats'); return startNew(o); },
  onSetStatus: (id, status) => {
    if (id == null) {
      state.draft.status = status || null;
      side.keep(status);
      renderSessions();
      return;
    }
    // スレッドの行（id "thread:<チャンネル>:<根>"）はスレッドの状態（channels.setThreadStatus）。会話は setStatus
    const thread = threadOfRow(id);
    if (thread) { setThreadStatusOf(thread, status); return; }
    side.keep(status);
    setStatusOf(id, status);
  },
  onSetIcon: (status, icon) => cmd("setStatusIcon", { status, icon })
    .catch((e) => sideNote(t("session.menu.iconFailed", { error: e.message }))),
  onContext: (s, x, y, placement) => (s.thread ? threadMenu(s, x, y, placement) : rowMenu(s, x, y)),
  onOrganizeThreads: organizeThreads,
  onThreadFolderMenu: threadFolderMenu,
  onGroupContext: (st, x, y) => groupMenu(st, x, y),
  onFamilyContext: familyMenu,
  onSetGrouped: (s, ungrouped) => setGrouped(s, ungrouped),
  onJoinGroup: (s, root) => joinGroup(s, root),
  onMoveGroup: (root, status) => moveGroup(root, status),
  onListContext: (x, y) => showMenu(x, y, [newGroupItem()]),
  onSettings: () => openSettings(),
  cwdNow: () => state.cwd,
  visible: () => !document.body.classList.contains("settings") && (narrowView.matches ? drawerOpen() : !document.documentElement.classList.contains("side-closed")),
});

// ---- 脇のスレッドの行（channels.threads の索引。web/side.mjs の置き場所の木）
const THREAD_INDEX_EVENTS = new Set(['channelThread', 'channelPost', 'channelsChanged', 'channelRead', 'botsChanged']);
let threadIndexTimer = 0;
// 起動の最初の一覧は、会話（listSessions）とスレッド（この索引）の両方が届いてから 1 度だけ描く。それまでは骨組み（web/side.mjs の skeleton）。
// 片方だけの一覧を見せると、行が入れ替わって見え、開いた直後のパネルが空に見える
const listLoaded = { sessions: false, threads: false };async function loadThreadIndex() {
  clearTimeout(threadIndexTimer);
  try {
    state.threadIndex = await cmd('invoke', { op: 'channels.threads', args: { all: true } });
    listLoaded.threads = true;
    renderSessions();
  } catch {
    /* 読めなければ前の索引のまま（接続し直したら読み直す） */
    if (!listLoaded.threads) { listLoaded.threads = true; renderSessions(); }
  }
}
function loadThreadIndexSoon() {
  clearTimeout(threadIndexTimer);
  threadIndexTimer = setTimeout(loadThreadIndex, 150);
}

/** スレッドの bot の会話の作業場所（最初に見つかった会話の cwd）。無ければ空 */
function threadCwd(s) {
  const th = (state.threadIndex?.threads ?? []).find((x) => x.channelId === s.thread.channelId && x.threadId === s.thread.threadId);
  for (const sid of Object.values(th?.sessions ?? {})) { const cwd = state.sessions.find((z) => z.id === sid)?.cwd; if (cwd) return cwd; }
  return '';
}

/** スレッドの状態を変える（脇の行のメニュー。会話と同じ状態のグループ） */
function setThreadStatusOf({ channelId, threadId }, status) {
  return cmd('invoke', { op: 'channels.setThreadStatus', args: { channelId, threadId, status } })
    .then(() => loadThreadIndex())
    .catch((e) => sideNote(t('session.statusFailed', { error: e.message })));
}

function organizeThreads(args) {
  return cmd('invoke', { op: 'channels.organizeThreads', args })
    .catch(e => sideNote(t('channels:side.organizeFailed', { error: e.message })));
}

function threadFolderMenu({ channel, folder, index, onOpenChannel, onNewInChannel }, x, y) {
  const channelId = channel.id;
  const folders = channel.threadFolders?.folders ?? [];
  const move = (beforeId) => organizeThreads({ channelId, action: 'moveFolder', folderId: folder.id, beforeId });
  const items = folder ? [
    { label: t('channels:side.renameFolder'), sub: () => [
      { input: { value: folder.name, placeholder: t('channels:side.folderName'), onCommit: name => organizeThreads({ channelId, action: 'renameFolder', folderId: folder.id, name }) } },
    ] },
    ...(index > 0 ? [{ label: t('channels:side.moveUp'), onClick: () => move(folders[index - 1].id) }] : []),
    ...(index < folders.length - 1 ? [{ label: t('channels:side.moveDown'), onClick: () => move(folders[index + 2]?.id) }] : []),
  ] : [
    { label: t('channels:side.openFeed'), onClick: () => onOpenChannel?.(channelId) },
    { label: t('channels:side.newInChannel', { name: channel.name }), onClick: () => onNewInChannel?.(channelId) },
    { label: t('channels:side.createFolder'), sub: () => [
      { input: { placeholder: t('channels:side.folderName'), onCommit: name => organizeThreads({ channelId, action: 'createFolder', name }) } },
    ] },
  ];
  showMenu(x, y, items, folder?.name ?? channel.name);
}

/** 開く・作業フォルダーと ID のコピー・スレッドの所属と状態 */
function threadMenu(s, x, y, placement) {
  const { channelId, threadId } = s.thread;
  const known = side.statusChoices();   // 脇の見出しと同じ候補（web/side.mjs の statusChoices）
  const setStatus = (status) => setThreadStatusOf({ channelId, threadId }, status);
  const move = (folderId, beforeId) => organizeThreads({ channelId, threadId, action: 'moveThread', folderId, beforeId });
  const destinations = placement ? [
    { id: ROOT_FOLDER, name: t('channels:side.noFolder') },
    ...placement.folders,
    { id: ARCHIVE_FOLDER, name: t('channels:side.threadArchive') },
  ] : [];
  showMenu(x, y, [
    { label: t('channels:side.openThread'), onClick: () => viewAddress.go({ channelId, threadId }) },
    { label: t('channels:side.openFeed'), onClick: () => viewAddress.go({ channelId }) },
    ...(placement ? [
      { label: t('channels:side.moveThread'), sub: () => [
        ...destinations.map(({ id, name }) => ({
          label: name, checked: id === placement.folderId,
          disabled: id === placement.folderId,
          onClick: () => move(id),
        })),
        ...(placement.previousId ? [{ label: t('channels:side.moveUp'), onClick: () => move(placement.folderId, placement.previousId) }] : []),
        ...(placement.nextId ? [{ label: t('channels:side.moveDown'), onClick: () => move(placement.folderId, placement.afterNextId) }] : []),
      ] },
      ...(placement.folderId === ARCHIVE_FOLDER ? [{
        label: t('channels:side.restoreThread'), onClick: () => organizeThreads({ channelId, threadId, action: 'restoreThread' }),
      }] : []),
    ] : []),
    // 作業フォルダー（スレッドの bot の会話の作業場所）と ID のコピー（Chats の会話の行と同じ）
    ...(threadCwd(s) ? [{ label: t("session.menu.copyCwd"), hint: threadCwd(s), onClick: () => copy(threadCwd(s), t("session.menu.cwdCopied"), t("session.menu.cwdCopyFailed")) }] : []),
    { label: t("session.menu.copyId"), onClick: () => copy(threadId, t("session.menu.idCopied"), t("session.menu.idCopyFailed")) },
    { label: t('session.menu.changeStatus'), hint: s.status || t('session.status.none'), sub: () => [
      { input: { placeholder: t('session.menu.newStatus'), onCommit: (v) => setStatus(v) } },
      ...known.map((k) => ({ label: k, checked: k === s.status, onClick: () => setStatus(k) })),
      { sep: true },
      { label: t('session.menu.clearStatus'), onClick: () => setStatus('') },
    ] },
  ], s.title || t('session.untitled'));
}

function renderSessions() {
  workComposer?.paintControls();   // 子の行（モデル・予約）が変わったら、モーダルの入力欄のチップも今に合わせる
  // 委譲された子の会話（Pleiad タスク）は一覧に出さない。開くのは「Pleiad タスク」の一覧から。
  // 依頼元の会話を消した子（ADR 0147）は、開く口が無くなるので一覧に出す
  // bot の会話（Channels のスレッド・DM・ルーティン。ADR 0109）は会話としては出さない。スレッドは下の threadRows が 1 スレッド 1 行で出す。
  // DM・ルーティンの待ちは Bots の行に出す。待っている会話は脇を開く入口の印にも数える
  // 端末の AI から任された会話（delegation.remote）は、依頼元の会話がこの PC に無いので一覧に出す（⇄ の印つき）
  const ids = new Set(state.sessions.map(s => s.id));
  const listed = state.sessions.filter(s => (!s.delegation || s.delegation.remote || !ids.has(s.delegation.parentSessionId)) && (!s.bot || (state.waitingIds.has(s.id) && s.bot.kind !== 'thread')));
  const unreadIds = new Set(listed.filter(s => readCompletions.hasUnread(s)).map(s => s.id));
  // bot のスレッド（channels.threads の索引）。会話に似た行にして、走っている・あなた待ち・未読の印は会話と同じ集合で渡す
  const runningIds = new Set(state.runningIds), waitingIds = new Set(state.waitingIds);
  const bgWaiting = new Map(state.bgWaiting);
  const threadRows = (state.threadIndex?.threads ?? []).map((th) => {
    const id = `thread:${th.channelId}:${th.threadId}`;
    const activity = threadActivity(th, state);
    if (activity.running) runningIds.add(id);
    else if (activity.behind) bgWaiting.set(id, activity.behind);
    if (activity.waiting) waitingIds.add(id);
    if (th.unread) unreadIds.add(id);
    return { id, thread: { channelId: th.channelId, threadId: th.threadId, ...(th.branchOf ? { branch: true } : {}) }, bot: { botId: th.bots?.[0] ?? null, channelId: th.channelId, threadId: th.threadId, kind: 'thread' },
      title: th.title, status: th.status ?? '', lastModified: th.lastAt, stopped: th.stopped };
  });
  // 脇で選ばれて見える行: Channels の面ではそのスレッド、会話の面では開いている会話
  const where = (() => { try { return viewAddress.current; } catch { return null; } })();   // 起動の途中（アドレスを作る前）は無い
  const currentId = surface() === 'channels' ? (where?.threadId ? `thread:${where.channelId}:${where.threadId}` : null)
    : pendingNewSession && !state.current ? pendingNewSession.id : state.current;
  // 脇が見えていない間の印（web/open-sidebar-mark.mjs）。今の会話は数えない。閉じたレールの P の印にも同じ印を付ける
  lastAttention = attentionCounts(listed, { currentId: state.current, waitingIds: state.waitingIds, unreadIds,
    busyIds: new Set([...state.runningIds, ...state.bgWaiting.keys()]) });
  paintOpenSidebars(lastAttention, t);
  paintSideChrome();
  if (!(listLoaded.sessions && listLoaded.threads)) side.skeleton();
  else side.render(listed, {
    statuses: state.statuses,
    currentId,
    runningIds,
    waitingIds,
    chromeWaitIds: state.chromeWaitIds,
    answerWaitIds: state.answerWaitIds,
    threads: threadRows,
    bgWaiting,
    unreadIds,
    // 中断した会話（注意の三角）。未読は --ink、既読は --ink-weak（web/interrupt.mjs）
    interrupted: new Map(listed.filter(isInterrupted).map(s => [s.id, { ...s.interrupted, unread: interruptUnread(s, readCompletions.readAt(s.id)) }])),
    draft: null,      // 新規のときだけ。予約は current が無いときに意味を持つ
    backendLabels: backendLabels(),
    pendingRows,
    pendingStatuses,
    pendingNew: pendingNewSession,
    schedules: sideSchedules(),
  });
  syncResumeStrip();
  syncResume();
}

// ---------------------------------------------------------------- 中断と再開（docs/design-system.md「中断と再開」）

const currentSession = () => state.sessions.find(s => s.id === state.current) ?? null;
// 再開を送った会話 -> 待ちの上限のタイマー。送ってからターンが始まる（applyRunning）か終わる（turnEnd）まで、
// 再開ボタンを押せないままにする（中断の印はサーバーが消すまで下ろさない。先に下ろすと、何も始まらなかったときに嘘になる）
const resuming = new Map();
const RESUME_HOLD_MS = 15000;
function resumeSettled(sessionId) {
  if (!resuming.has(sessionId)) return false;
  clearTimeout(resuming.get(sessionId));
  resuming.delete(sessionId);
  return true;
}

/**
 * 会話の末尾の「■ 中断しました · 14:32」。保存された中断（セッションの interrupted）から描くので読み直しても消えない。
 * ライブの中断（turnResult）も同じ関数で描く。最後の人間の発言より後に既に 1 行あれば、文だけ合わせて足さない
 */
function paintInterruptLine(live) {
  const s = currentSession();
  const interrupted = live ?? (isInterrupted(s) ? s.interrupted : null);
  if (!interrupted || (!live && isRunningHere())) return;
  const last = [...thread.querySelectorAll('.m.sys[data-interrupted]')].at(-1);
  const lastUser = [...thread.querySelectorAll('.m.user')].at(-1);
  const line = last && (!lastUser || lastUser.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING) ? last : null;
  // ライブの行は届いた理由・時刻で描いてある。保存された方が正なので、同じ行を描き直す
  if (reasonOf(interrupted) === 'auth') { paintAuthInterrupt(interrupted, line, lastUser, s); return; }
  const m = line ?? el('div', 'm sys interrupted');
  m.dataset.interrupted = reasonOf(interrupted);
  const at = Number(interrupted.at);
  if (reasonOf(interrupted) === 'limit') {
    // 1 行目は「■ 使用量の上限に達したため中断しました（private · 5 時間枠）· 01:43」。2 行目に解除の時刻
    const scope = [capsOf(interrupted.backend).accounts ? accountLabel(interrupted.account) : '',
      interrupted.window === 'five_hour' ? t('interrupt.limitWindowFiveHour') : interrupted.window ?? ''].filter(Boolean).join(' · ');
    // ■・本文・時刻は 1 つの流れの文にする（狭い幅でも ■ は本文の 1 文字目の前に付いたまま、時刻は本文の末尾に続く）
    const head = el('span', 'limit-interrupt-head');
    head.append(stopMark(), el('span', null, scope ? t('interrupt.limitHead', { line: interruptLineText(interrupted), scope }) : interruptLineText(interrupted)));
    if (Number.isFinite(at) && at > 0) head.append(el('span', 'sep', '·'), el('span', 't', hhmm(at)));
    const sub = el('span', 'limit-interrupt-sub');
    sub.append(el('span', null, limitLineNote(interrupted)));
    m.classList.add('limit');
    m.replaceChildren(head, sub);
  } else {
    m.classList.remove('limit');
    m.replaceChildren(stopMark(), el('span', null, interruptLineText(interrupted)));
    if (Number.isFinite(at) && at > 0) m.append(el('span', null, '·'), el('span', 't', hhmm(at)));
  }
  if (!line) append(m);
}

/**
 * ログインが切れて止まった会話の末尾（Issue #232）。「ログインが切れたため止まりました · 時刻」と、何が切れたか（アカウントの名前）・
 * ログインし直す入口（web/auth-expired.mjs。ライブの失敗の行と同じ）。止まったばかりで同じターンのライブの行があれば、そちらに任せて足さない
 */
function paintAuthInterrupt(interrupted, line, lastUser, s) {
  const after = (n) => !lastUser || (lastUser.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
  const liveRow = [...thread.querySelectorAll('.m.sys.auth-fail:not([data-interrupted])')].at(-1);
  if (liveRow && after(liveRow)) { line?.remove(); return; }
  // 描いた行は描き直さない（ログインの途中の状態を消さない）
  if (line?.dataset.interrupted === 'auth' && line.dataset.authAt === String(interrupted.at)) return;
  const m = el('div', 'm sys interrupted');
  m.dataset.interrupted = 'auth';
  m.dataset.authAt = String(interrupted.at);
  authFailureRow(m, { backend: interrupted.backend, auth: interrupted.auth ?? { mode: 'cli' }, sessionId: s?.id ?? state.current, pristine: false, stored: true });
  const head = m.firstElementChild;
  const at = Number(interrupted.at);
  if (head) {
    head.replaceChildren(stopMark(), el('b', null, interruptLineText(interrupted)), ...[...head.childNodes].slice(1));
    if (Number.isFinite(at) && at > 0) head.append(el('span', 'sep', ' · '), el('span', 't', hhmm(at)));
  }
  if (line) line.replaceWith(m); else append(m);
}

/**
 * 入力欄の「▶ 再開」。中断状態・走っていない・欄が空のときだけ「中断」の位置に出す。
 * 字を書くと再開を隠す。保留の未送信があるときは、欄の下に注記を出す。
 * 中断中だけプレースホルダを「指示を変えて続ける…」にする
 */
function syncResume() {
  const s = currentSession();
  const interrupted = isInterrupted(s) && !retiredHere() && state.current !== freshSessionId;
  const running = isRunningHere() || submittingMessages.has(state.current);
  const text = $('prompt').value;
  const attached = state.attached.length > 0 || uploadsHere().length > 0;   // 送っている途中の添付も「書いてある」に数える
  const show = resumeVisible({ interrupted, running, waiting: isWaitingHere(), text, attached });
  const button = $('resume');
  const paused = interrupted ? pausedCount(outboxes.get(state.current)) : 0;
  const label = resumeLabel(paused);
  if ($('resumeLabel').textContent !== label) {
    $('resumeLabel').textContent = label;
    button.title = label;
    button.setAttribute('aria-label', label);
  }
  // 上限で止まった会話も、解除前から押せる（先回りして待たせない。まだ上限ならもう一度止まるだけ。ADR 0352）
  button.disabled = resuming.has(state.current);
  const note = $('resumeNote');
  // 保留があれば、送った指示は保留の後ろに並ぶ（サーバーが保留を先に送り直す。sendMessage）
  const noteText = resumeNoteText(paused);
  note.hidden = !interrupted || running || !noteText;
  if (note.textContent !== noteText) note.textContent = noteText;
  // 書いていない間も高さは取っておく（書き始めたときに入力欄が跳ねない）
  note.classList.toggle('quiet', !note.hidden && !(text.trim() || attached));
  const placeholder = t('interrupt.placeholder');
  if (!$('prompt').disabled) {
    if (interrupted && !running) $('prompt').placeholder = placeholder;
    else if ($('prompt').placeholder === placeholder) $('prompt').placeholder = promptPlaceholder();
  }
  if (button.hidden === show) { button.hidden = !show; controls.fit(); }
  syncSendMore();
  syncWorkResume();   // モーダルの子の「再開」も同じ流れで描き直す
}

/**
 * 再開。サーバーが保留・送れなかった未送信を送るか、理由に合った「続けて」の文を普通の送信で送る（WS resume）。
 * 中断の印はここでは下ろさない。ターンが始まれば applyRunning と turnEnd が下ろす。それまでボタンは押せない
 */
async function resumeSession(sessionId) {
  if (!sessionId || resuming.has(sessionId)) return false;
  resuming.set(sessionId, null);
  syncResume();
  try {
    await cmd('resume', { sessionId });
  } catch (e) {
    resumeSettled(sessionId);
    renderSessions();
    throw e;
  }
  // 始まらないまま（同時実行の上限待ちなど）でも、ずっと押せないままにはしない
  if (resuming.has(sessionId)) resuming.set(sessionId, setTimeout(() => { if (resumeSettled(sessionId)) syncResume(); }, RESUME_HOLD_MS));
  renderSessions();
  return true;
}

/**
 * 子の会話のモーダルの「▶ 再開」と欄の下の一行。出す条件と字はメインの syncResume と同じ（web/interrupt.mjs）。
 * 子が中断状態・走っていない・承認待ちでない・欄が空のときだけ再開を出す。
 */
function syncWorkResume() {
  if (!workComposer) return;
  const id = workComposer.childId;
  const s = id ? state.sessions.find(x => x.id === id) : null;
  const interrupted = Boolean(s) && isInterrupted(s) && !s.deletedBot && !s.retired;
  if (!interrupted) { workComposer.setResume({}); return; }
  const running = state.runningIds.has(id) || submittingMessages.has(id);
  const waiting = [...state.waitingCards.values()].some((p) => (p.blocking ?? !p.detached) && p.sessionId === id);
  const written = workComposer.hasDraft();
  const paused = pausedCount(outboxes.get(id));
  workComposer.setResume({
    show: resumeVisible({ interrupted, running, waiting, text: '', attached: written }),
    label: resumeLabel(paused),
    disabled: resuming.has(id),
    note: running ? '' : resumeNoteText(paused),
    quiet: !written,
    placeholder: running ? '' : t('interrupt.placeholder'),
  });
}

$('resume').onclick = () => {
  const sessionId = state.current;
  completionNotifications.requestPermission();
  $('settingsError').textContent = '';
  resumeSession(sessionId).catch(e => { $('settingsError').textContent = t('interrupt.resumeFailed', { error: e.message }); });
};

const limitOp = (op, args = {}) => cmd('invoke', { op, args });

/** 脇の下の「更新で中断した会話が N 件あります［まとめて再開］［×］」。× は閉じたときの最大の at を覚える */
const RESUME_STRIP_KEY = 'ply-update-interrupts-dismissed';
function resumeStripDismissed() {
  try { return Number(localStorage.getItem(RESUME_STRIP_KEY)) || 0; } catch { return 0; }
}
let resumeStripError = '';
// 更新で Pleiad が再起動した後だけ出す: サーバーの起動（ready の startedAt）より前の中断だけを数え、
// この画面で更新を進めている間（作業の中断・保存・インストール）は出さない
const updateInterruptedNow = (dismissedAt) => updateInterrupted(state.sessions, dismissedAt, { startedAt: state.serverStartedAt ?? 0 });
function syncResumeStrip() {
  const { ids, maxAt, show } = updateInterruptedNow(resumeStripDismissed());
  const strip = $('resumeStrip');
  strip.hidden = updatesUi?.applying || (!show && !resumeStripError);
  if (strip.hidden) return;
  $('resumeStripText').textContent = resumeStripError || t('interrupt.strip', { count: ids.length });
  strip.classList.toggle('failed', Boolean(resumeStripError));
  $('resumeAll').hidden = !ids.length;
  strip.dataset.maxAt = String(maxAt);
}
$('resumeAll').onclick = async () => {
  const { ids } = updateInterruptedNow(0);
  $('resumeAll').disabled = true;
  resumeStripError = '';
  const failed = [];
  for (const id of ids) {
    // 押した後に別の所（入力欄の再開・別の端末）で続いた会話は飛ばす。失敗には数えない
    const session = state.sessions.find(s => s.id === id);
    if (session?.deletedBot || !isInterrupted(session) || resuming.has(id)) continue;
    await resumeSession(id).catch(e => { if (e.code !== 'NOT_INTERRUPTED') failed.push(e); });
  }
  $('resumeAll').disabled = false;
  if (failed.length) resumeStripError = t('interrupt.resumeAllFailed', { count: failed.length, error: failed[0].message });
  syncResumeStrip();
};
$('closeResumeStrip').onclick = () => {
  const { maxAt } = updateInterruptedNow(0);
  try { localStorage.setItem(RESUME_STRIP_KEY, String(Math.max(maxAt, resumeStripDismissed()))); } catch {}
  resumeStripError = '';
  syncResumeStrip();
};

// 会話 → 描き終えた履歴の時点（loadSession の返事の shownAt。サーバーの時計）。閲覧状況の報告（presence）に載せ、
// ホストは通知の一覧をここまでだけ既読にする。読み込みを始めたら消し、描き終えたら付ける（読み込みに失敗した会話は既読にしない。ADR 0347 第 3 段）
const shownUpTo = new Map();
function noteShown(id, at) {
  if (!id || !Number.isFinite(at)) return;
  shownUpTo.set(id, Math.max(shownUpTo.get(id) ?? 0, at));
}
function acknowledgeDisplayed(id, completedAt) {
  displayedCompletions.set(id, Math.max(displayedCompletions.get(id) ?? 0, completedAt ?? 0));
  if (document.visibilityState === "visible") readCompletions.mark(id, displayedCompletions.get(id));
  renderSessions();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.current && !state.loadingSession) {
    acknowledgeDisplayed(state.current, displayedCompletions.get(state.current));
  }
});

/** 新しいセッション。絞り込みの条件（一意に定まるもの）を引き継ぐ */
let creatingSession = null;
let pendingNewSession = null;
async function startNew({ status = null, cwd = "", backend, changes, keepDrawer = false } = {}) {
  if (state.busy || creatingSession) return creatingSession;
  if (!keepDrawer) setDrawer(false);   // keepDrawer: 起動で自動で作るとき（利用者が開いた脇のパネルを閉じない）
  bootHold = null; uiStore.setState({ historyWait: null });
  saveDraft().catch(() => {});
  const source = state.current;
  const requestedCwd = cwd || state.cwd || state.homeDir || '';
  // もう新しい会話の欄にいる（作成に失敗してやり直す・最初の送信）なら、そこで選んだ設定（chooseSettings）を持ち越す。
  // 別の会話から作るときは、その会話の設定をサーバーが引き継ぐ（newSession の sourceSessionId）
  const carried = changes ?? (source ? [] : state.draft.changes ?? []);
  const chosen = draftView(carried);
  // 別の会話から作るときは、作る前に見えていた選択を表示の元に残す（サーバーも同じ作業場所の会話からは同じ値を引き継ぐ。
  // 持ち越した変更とは別: 作成の引数には載せず、「選んだ」印（selectedSettings）も付けない）
  // サーバーが引き継ぐのは、同じリポジトリで、元の会話のエージェントのまま作るとき。ここで確実に言えるのは、同じ作業場所（同じリポジトリの
  // 別の場所はサーバーの判定が要るので、作る前の選択は残さず、できた会話の値に合わせる）と、別のエージェントを明示していないとき
  const sourceRow = source && !changes ? state.sessions.find((s) => s.id === source) : null;
  const shownBackend = state.shownBackend ?? activeBackendId();
  const base = sourceRow && requestedCwd === (sourceRow.nextSettings?.cwd ?? sourceRow.cwd) && (!backend || backend === shownBackend)
    ? { backend: shownBackend, model: state.model ?? '', effort: state.effort ?? '', mode: state.mode, endpoint: state.endpoint ?? '', account: state.account ?? '' }
    : null;
  pendingNewSession = { id: `pending-${randomId()}`, title: t('pending.newSession'), status: status ?? '', cwd: requestedCwd,
    backend: backend ?? chosen.backend ?? state.backendId, lastModified: new Date().toISOString(), unsent: true };
  state.current = null;
  // changes: 作っている間も集め続ける。created: できた会話の id（できた後の選び直しはその場で流す）
  const previousRequest = !source ? state.drafts.get('')?.creationRequest : null;
  const creationRequest = previousRequest ?? { requestId: randomId(), includeSession: true, sourceSessionId: source,
    backend: backend ?? chosen.backend, cwd: requestedCwd, status,
    ...Object.fromEntries(['model', 'effort', 'mode', 'endpoint'].filter(k => chosen[k] !== undefined).map(k => [k, chosen[k]])) };
  const draft = { status, cwd: pendingNewSession.cwd, changes: [...carried], base, created: null, creationRequest };
  state.draft = draft;
  const firstSend = !source && receipts.get('');
  if (firstSend && !firstSend.sessionId && !firstSend.creationRequest) {
    firstSend.creationRequest = creationRequest;
    saveReceipts();
  }
  state.messages = [];
  state.base = 0;
  state.contextInfo = null;
  state.contextInfoId = null;
  // 入力欄は作っている間もずっと書ける（読み込むものが無い）。空にするのは別の会話から移ってきたときだけ。
  // もう新しい会話の欄にいる（作成に失敗してやり直す・最初の接続）なら、書いてある字と添付はそのまま新しい会話の下書きになる
  composerWait.idle();
  if (source) {
    draftRevision = randomId();
    $('prompt').value = '';
    state.attached = [];
    renderAttached();
    fitPrompt();
  }
  saveDraft().catch(() => {});
  clearThread();
  syncTopbar();
  pendingRows.set(pendingNewSession.id, { kind: 'new', text: t('pending.creating'), visible: false });
  renderSessions();
  settleDrawer();   // 閉じた脇の背後の inert を、入力欄へ置く前に外す（setDrawer は後ろへ回している）
  $('prompt').focus();
  const cancel = pendingAfterDelay(pendingRows.get(pendingNewSession.id));
  creatingSession = (async () => {
    try {
      const result = await cmd('newSession', creationRequest, { timeoutMs: 15_000 });
      pendingRows.delete(pendingNewSession.id);
      pendingNewSession = null;
      side.keep(status);

      // 新規作成の応答にある会話をすぐ開く。一覧・空の履歴の読み直しは送信と並行して進める。
      if (result.session && !state.sessions.some(s => s.id === result.sessionId)) state.sessions.push(result.session);
      draft.created = draft.sessionId = result.sessionId;
      sendDraftSettings(draft, result.sessionId, creationRequest.cwd);
      const listing = refresh({ listedOnly: true }).catch(() => {});
      if (state.current === null && state.draft === draft) {
        // 開き直しと違い、欄に触らない（無効にしない・下書きを読み直さない）。写しも取らない:
        // 作っている間に書いた字は、終わった時点で欄にあるものがそのまま、この会話の下書きになる
        if (result.session) state.mode = result.session.mode;
        const opening = select(result.sessionId, { fresh: true });
        if (state.current === result.sessionId) {
          if ($('prompt').value || state.attached.length) saveDraft().catch(() => {});
          dropBlankDraft();
        }
        opening.catch(() => {});
      } else if (state.drafts.get("")) {
        // 作っている間に別の会話へ移った。新しい会話の欄に書いてあった分（"" の下書き）は、この会話の下書きへ移す
        const blank = state.drafts.get("");
        const { creationRequest: _, ...value } = blank;
        if (value.text || value.attached?.length) persistDraft(result.sessionId, { ...value, dirty: true }).catch(() => {});
        dropBlankDraft();
      }
      adoptUploads(result.sessionId);   // 作っている間に始めた添付（会話を開けなかった・別の会話へ移った場合も、できた会話のもの）
      listing.then(async () => {
        await settingsWrites.get(result.sessionId)?.catch(() => {});
        // 一覧と予約が揃ったら、表示も会話に保存した値を使う。
        const touched = draft.changes.length > 0 || draft.cwd !== requestedCwd;
        if (state.draft === draft) { draft.changes = []; draft.base = null; draft.created = null; }
        if (touched && state.current === result.sessionId) syncTopbar().catch(() => {});
      }).catch(() => {});
      return result.sessionId;
    } catch (e) {
      if (pendingNewSession) pendingRows.delete(pendingNewSession.id);
      pendingNewSession = null;
      renderSessions();
      // 理由を案内の窓か空の会話の一覧が見せているときだけ、失敗の札を出さない（0 件でも、一覧が出ない場面 = 「たぶん」だけ・会話が開いている・リモートでは、札が唯一の知らせ）
      if (noAgent?.visible() || onboarding.gated()) return null;
      // やり直しは、失敗の後に欄で選び直した作業場所・設定も引き継ぐ
      side.showUndo(t('pending.failed', { reason: e.message }), () => startNew({ status, cwd: draft.cwd || cwd, backend, changes: draft.changes }), { retry: true });
    }
    finally { cancel(); creatingSession = null; }
  })();
  return creatingSession;
}

/**
 * 「見直しを頼む」（ADR 0056「③ 見直しを頼む」。右パネルの指示の量の面）。同じ作業場所に未送信の新しい会話を作り、
 * 入力欄に依頼文の下書きを入れて開く。送らない。設定（エージェント・モデルなど）は今の会話から新しい会話を作るときと同じ引き継ぎ
 * （newSession の sourceSessionId）。下書きはサーバーが作るのと同時に保存する（開き直しても残る）。作っている間の二度目は同じ約束を返す
 */
let reviewDrafting = null;
function draftReview({ cwd, text }) {
  if (reviewDrafting) return reviewDrafting;
  const source = state.current;
  reviewDrafting = (async () => {
    try {
      await saveDraft().catch(() => {});
      await settingsWrites.get(source)?.catch(() => {});
      await modeWrites.get(source);
      const { sessionId } = await cmd("newSession", { sourceSessionId: source, cwd: cwd || state.cwd || state.homeDir || "", draft: text });
      await refresh().catch(() => {});
      await select(sessionId);
      // 依頼文は頭から読むので、欄の先頭を見せる（末尾に置くと下書きの終わりだけが見える）
      if (state.current === sessionId) { const p = $('prompt'); p.focus({ preventScroll: true }); p.setSelectionRange(0, 0); p.scrollTop = 0; }
      return sessionId;
    } finally { reviewDrafting = null; }
  })();
  return reviewDrafting;
}

function branchIsFresh(id) {
  const r = branches.family?.rows.get(id);
  return Boolean(r) && r.messages.length === r.k + 1;
}

// ---------------------------------------------------------------- バックグラウンド
// サブエージェント・委譲した Pleiad タスク・裏で動くコマンドを 1 つのダイアログ（左に一覧、右に詳細）にまとめる。
// 利用者から見ればネイティブのサブエージェントと Pleiad タスクの違いは要らないので、どちらも「サブエージェント」として並べ、
// モデル名で見分けられるようにする。入口は会話末尾の「バックグラウンド N」と、会話の中の委譲のツールカード。
// 詳細はメインパネルと同じ部品（筋・節・発言者と時刻・考えた内容・ツールカード・画像）で描く（docs/design-system.md「バックグラウンド」）。

/**
 * いま開いている画面に属する項目か。
 * id の決まっていないターン（走り出したばかり）を「新規セッション」の分として数えてはいけない。
 * 自分が送った直後（submitting）だけ、id 無しを自分の分とみなす。
 * ※ tests/unit/work-attribution.mjs に同じ規則を写してある。変えたら合わせること。
 */
function belongsHere(x) {
  if (state.current) return x.sessionId === state.current;
  return state.submitting && !x.sessionId;
}

/** 稼働表示のボタンの数と一覧に出す分。同じ規則で数える（tests/unit/work-attribution.mjs） */
const subagentsHere = () => (state.work.subagents ?? []).filter(belongsHere);
/** 走っている子か。状態を返せないバックエンドの子（status: null）も走っている側に置く（server の count と同じ） */
const subagentLive = (a) => a.status === "running" || a.status == null;

/**
 * 行の左端に置く状態の印（docs/design-system.md §2.2）。running は回る弧（走っている間だけ DOM に置く）、
 * 終わった子は静止した印。status が null（分からない）なら印を置かない
 */
const STATE_MARK = {
  running: { label: t("dialog.work.state.running") },
  completed: { shape: "done", label: t("dialog.work.state.completed") },
  failed: { shape: "fail", label: t("dialog.work.state.failed") },
  stopped: { shape: "stop", label: t("dialog.work.state.stopped") },
};
function stateMark(status) {
  const m = STATE_MARK[status];
  if (!m) return null;
  if (m.shape) return stillMark(m.shape, m.label);
  const run = runMark(m.label);
  run.setAttribute("role", "img");
  run.setAttribute("aria-label", m.label);
  return run;
}

// Pleiad タスクの状態 -> 行の印（サブエージェントと同じ語彙）。まだ終わっていないものは弧、文字の状態はそのまま残す
const TASK_STATUS = { queued: t('dialog.tasks.status.queued'), running: t('dialog.tasks.status.running'), cancelling: t('dialog.tasks.status.cancelling'),
  waiting: t('dialog.tasks.status.waiting'), completed: t('dialog.tasks.status.completed'), failed: t('dialog.tasks.status.failed'),
  cancelled: t('dialog.tasks.status.cancelled'), interrupted: t('dialog.tasks.status.interrupted'),
  stopUnconfirmed: t('dialog.tasks.status.stopUnconfirmed') };
const TASK_MARK = { queued: 'running', running: 'running', cancelling: 'running', waiting: 'running',
  completed: 'completed', failed: 'failed', cancelled: 'stopped', interrupted: 'stopped', stopUnconfirmed: 'waiting' };
const TASK_LIVE = new Set(['queued', 'running', 'cancelling']);
/**
 * 委譲のタスクの行（web/task-cards.mjs）。running は終わっていない・通知が届いていない短い行だけなので、
 * 開いている会話の分（子孫まで。依頼文・振り分けの記録付き）を読んで持ち、running の行を重ねて使う。
 * rows: taskId → 行、live: 前の running の行（taskId → 行）、asked: 会話の中のカードのために読みに行った id。
 * 重ねた結果は、rows を書き換える（ver を進める）か running が届くまで使い回す（カードごとに引くので）
 */
const taskCards = { sessionId: null, rows: new Map(), ver: 0, live: new Map(), asked: new Set(), merged: null };
const taskChromeRows = new Map();
/** browser.chromeWindows の行そのまま（この会話と直接の子。入口の窓数と ⋯ の一覧が読む）。会話を替えたら捨てる */
let chromeWindowRows = [];
let taskChromeRequest = 0;
/** 子の Chrome の窓を閉じている最中の会話（カードの × を押せなくする） */
const closingChildWindows = new Set();
/** 引き継ぎ中・依頼待ちの印（行の state / 依頼のカード）から、閉じると途中で終わるか */
const handoffWaiting = id => [...state.waitingCards.values()].some(ev => ev.sessionId === id && ev.browserHandoff);
/**
 * 「Chrome の窓を見る」: 今の会話の子なら、会話を移らずに右パネルで子の Chrome を映す（上の列の会話の題で親へ戻れる）。
 * 今の会話の子でなければ（Channels のスレッドのカードなど）、子の会話へ移ってから開く（会話が替わる時に閉じるので、移った後に開く）
 */
async function openChildChromeWindow(sessionId) {
  if (state.current && chromeWindowRows.some(row => row.sessionId === sessionId && row.taskId)) { chromePanel?.open($('browserEntry'), { target: sessionId }); return; }
  // 窓が右パネルの行に無い（Channels のスレッドのカードなど）: 子の会話をモーダルで開いてから、モーダルの入口で映す（ADR 0318）
  await openConversation(sessionId);
  if (modalPaneTarget() === sessionId) modalRightPane.open();
}
/** カードの ×。引き継ぎ中・依頼待ちの窓は確かめてから閉じる。閉じている間は押せない */
function closeChildChromeWindow(row, anchor) {
  const id = row.sessionId;
  if (closingChildWindows.has(id)) return;
  const run = async () => {
    if (closingChildWindows.has(id)) return;
    closingChildWindows.add(id);
    paintDelegateCards();
    try {
      const result = await cmd('chromeCloseWindow', { sessionId: id });
      if (result?.failed) notify(t('browser.chromeWindow.closeFailed'));
    } catch (error) { notify(error?.message ?? String(error)); }
    finally { closingChildWindows.delete(id); refreshTaskChromeWindows(); paintDelegateCards(); }
  };
  const live = taskChromeRows.get(row.taskId) ?? row;
  confirmCloseWindow({ risk: closeRiskOf({ state: live.state, waiting: live.waiting === true || handoffWaiting(id) }), run, anchor, t,
    showMenu: (x, y, items, title) => showMenu(x, y, items, title) });
}
async function refreshTaskChromeWindows({ opening = false } = {}) {
  const sessionId = state.current;
  const request = ++taskChromeRequest;
  if (!sessionId || browserEmbedded || (!opening && !rightPane.isOpen() && !$('workDialog').open)) return;
  const rows = await cmd('invoke', { op: 'browser.chromeWindows', args: { sessionId } }).catch(() => []);
  if (request !== taskChromeRequest || state.current !== sessionId) return;
  taskChromeRows.clear();
  chromeWindowRows = Array.isArray(rows) ? rows : [];
  for (const row of chromeWindowRows) if (row.taskId) taskChromeRows.set(row.taskId, row);
  browserUnifyUi?.conversationsChanged?.();
  paintDelegateCards();
  browserEntry?.paint();
}
/**
 * Channels のスレッドが見ている bot の会話（子孫まで）の委譲の行。Chats の会話の分（taskCards.rows）とは別に持つので、Chats の会話を切り替えても消えない。
 * sessions: 見ている会話、rows: taskId → 行、loaded: 読み終えた会話、listeners: 一覧・数が変わったときに呼ぶ（スレッドの入口）。
 * 委譲のカード・一覧は Chats と同じ部品で、taskById / allTasks がこの行も引く
 */
const watched = { sessions: new Set(), rows: new Map(), loaded: new Set(), listeners: new Set() };
/** Channels の画面の委譲カード（スレッドの作業ログ）の置き場 → そのスレッドの範囲。card → { scope, sessionId, backend }（linkDelegateCard が覚える） */
const channelRoots = new Map();
const cardCtx = new WeakMap();
/** 委譲カードを探して描く置き場: Chats の会話と、Channels のスレッド。[置き場, 範囲 | null] */
const delegateRoots = () => [[thread, null], ...channelRoots];
const notifyWatchers = () => { for (const fn of [...watched.listeners]) fn(); };
function mergedTasks() {
  const m = taskCards.merged;
  if (m && m.ver === taskCards.ver && m.live === state.work.tasks) return m;
  const list = mergeTasks(watched.rows.size ? new Map([...watched.rows, ...taskCards.rows]) : taskCards.rows, state.work.tasks);
  return (taskCards.merged = { ver: taskCards.ver, live: state.work.tasks, list, byId: new Map(list.map(r => [r.taskId, r])) });
}
const allTasks = () => mergedTasks().list;
const taskById = (id) => (id ? mergedTasks().byId.get(id) : undefined);
/** 会話を開いた・つなぎ直した・作業場所が変わった。その会話の分を読み直す（読めなければ今の分のまま） */
async function loadTaskCards(sessionId) {
  if (!sessionId) return;
  const load = state.displayLoad;
  const rows = await sessionStore.taskTree(sessionId).catch(() => null);
  if (Array.isArray(rows) && state.current === sessionId && state.displayLoad === load) setTaskCards(sessionId, rows);
}
function setTaskCards(sessionId, rows) {
  const previous = taskCards.sessionId === sessionId ? taskCards.rows : new Map();
  taskCards.sessionId = sessionId;
  taskCards.rows = new Map(rows.map(r => [r.taskId, isOlderTask(r, previous.get(r.taskId)) ? previous.get(r.taskId) : r]));
  taskCards.ver++;
  taskCards.asked.clear();
  const stale = staleTasks(rows, state.work.tasks);
  if (stale.length) fetchTaskCards(stale, { again: false }).catch(() => {});
}
/** 指定の行だけ読み直す。読んでいる間に終わったもの（running から外れた）は、もう一度だけ読む */
async function fetchTaskCards(ids, { again = true } = {}) {
  const sessionId = taskCards.sessionId;
  const rows = [];
  for (let i = 0; i < ids.length; i += 100) {
    const part = await sessionStore.tasks(ids.slice(i, i + 100)).catch(() => null);
    if (!Array.isArray(part) || taskCards.sessionId !== sessionId) return;
    rows.push(...part);
  }
  // 読んでいる間に、より新しい行（updatedAt が後）が届いていたら古い取得結果で戻さない
  const fresh = rows.filter(r => !isOlderTask(r, taskCards.rows.get(r.taskId)) && !isOlderTask(r, watched.rows.get(r.taskId)));
  for (const r of fresh) taskCards.rows.set(r.taskId, r);
  const forWatched = keepWatched(fresh);
  taskCards.ver++;
  if (state.current === sessionId || forWatched) repaintTasks();
  const stale = staleTasks(rows, state.work.tasks);
  if (again && stale.length) fetchTaskCards(stale, { again: false }).catch(() => {});
}
/** 取った行 r が、持っている行 have より古いか（同じ委譲の updatedAt で比べる。無ければ古いとは言わない） */
function isOlderTask(r, have) {
  return Boolean(have && r && have.updatedAt != null && r.updatedAt != null && r.updatedAt < have.updatedAt);
}
/** running が届いた。この会話の木の新しい委譲と、終わって running から外れたものを読む */
function syncTaskCards() {
  const live = state.work.tasks ?? [];
  const nextLive = new Map(live.map(r => [r.taskId, r]));
  for (const r of live) {
    const old = taskCards.live.get(r.taskId);
    if (!old || old.updatedAt !== r.updatedAt || old.status !== r.status) sessionStore.invalidateTaskTrees(r);
  }
  for (const r of taskCards.live.values()) {
    if (!nextLive.has(r.taskId)) sessionStore.invalidateTaskTrees(r);
  }
  const ids = taskCards.sessionId === state.current
    ? tasksToFetch({ cards: taskCards.rows, live, prevLive: taskCards.live, sessionId: state.current }) : [];
  // Channels のスレッドが見ている会話の分も、同じ規則で（持っている行は Chats の分と合わせて引く）
  if (watched.sessions.size) {
    const cards = new Map([...watched.rows, ...taskCards.rows]);
    for (const sessionId of watched.sessions) ids.push(...tasksToFetch({ cards, live, prevLive: taskCards.live, sessionId }));
  }
  taskCards.live = nextLive;
  if (ids.length) fetchTaskCards([...new Set(ids)]).catch(() => {});
}
/** 読んだ行のうち、Channels のスレッドが見ている会話の木に入るものを、その分の入れ物にも置く。置いたものがあれば true */
function keepWatched(rows) {
  if (!watched.sessions.size) return false;
  const all = [...watched.rows.values(), ...taskCards.rows.values(), ...rows];
  const tree = new Set([...watched.sessions].flatMap(id => [...treeSessions(id, all)]));
  let kept = false;
  for (const r of rows) if (watched.rows.has(r.taskId) || tree.has(r.parentSessionId)) { watched.rows.set(r.taskId, r); kept = true; }
  return kept;
}
/**
 * Channels のスレッドが見る会話（bot の会話）を決める。まだ読んでいない会話の分（子孫まで）を読む。force は読み直す（一覧を開いたとき。
 * 配信の間に始まって終わった子孫の委譲も出すため）
 */
function watchSessions(ids, { force = false } = {}) {
  watched.sessions = new Set(ids);
  if (force) for (const id of watched.sessions) watched.loaded.delete(id);
  for (const id of watched.sessions) {
    if (watched.loaded.has(id)) continue;
    watched.loaded.add(id);
    sessionStore.taskTree(id).then((rows) => {
      if (!rows) { watched.loaded.delete(id); return; }
      for (const r of rows) if (!isOlderTask(r, watched.rows.get(r.taskId))) watched.rows.set(r.taskId, r);
      taskCards.ver++;
      const stale = staleTasks(rows, state.work.tasks);
      if (stale.length) fetchTaskCards(stale, { again: false }).catch(() => {});
      repaintTasks();
    }).catch(() => { watched.loaded.delete(id); });
  }
  notifyWatchers();
}
function repaintTasks() {
  paintDelegateCards();
  syncWorkEntry();
  activity.sync();
  restoreChildSubagents();
  if ($('workDialog').open) renderBackground();
}
/** 子の会話を親として辿り、この会話からの委譲とその子孫を集める。 */
const plyTasksHere = () => state.current ? taskTree(allTasks(), state.current) : [];
/** 子の会話が人間の承認を待っているか。work.tasks の status は保存した値なので、承認の一覧から引く */
const taskWaiting = (task) => task.host ? [...state.waitingCards.values()].some(p => p.remote?.taskId === task.taskId)
  : [...state.waitingCards.values()].some(p => p.sessionId === task.sessionId && !p.relay);

/** ホストに任せたタスクの「⇄ ホスト名」の印（リモートのバッジと同じ差しの青）。ホストがオフラインの間は中抜きの丸（色だけに頼らず title と読み上げ名にも）。docs/remote.md §4.5 */
function hostMark(host) {
  const online = state.work.remoteHosts?.[host?.hostId]?.online !== false;
  const name = state.work.remoteHosts?.[host?.hostId]?.name ?? host?.name ?? "";
  const mark = el("span", `host-mark${online ? "" : " off"}`, t("chat.approval.relay.host", { host: name }));
  mark.title = online ? name : `${name} (${t("chat.approval.relay.hostOffline")})`;
  if (!online) mark.setAttribute("aria-label", `${t("chat.approval.relay.host", { host: name })} (${t("chat.approval.relay.hostOffline")})`);
  return mark;
}

// ---- ホストに任せた子の経過（docs/remote.md §4.5「経過の読み出し」、docs/design-system.md「バックグラウンド」） ----
// 詳細を開いている間だけ、ホストの子の会話を delegation.hostView で読む（今の読み直し refreshDetail と同じ作り。購読は持たない）。
/** 根のタスク id → 読み出しで知ったホストの子孫の要約。一覧へ字下げの行で出す（端末の台帳には保存しない。詳細を一度でも開いた後に出る） */
const hostTree = new Map();
/** タスク id → 最後に読み出しの答えに入った時刻（読んだタスク自身と、答えの子孫の要約の行。オフラインの「HH:MM までの分」・孫の行が古いかの目安） */
const hostSeen = new Map();
/** 孫の行が古くなる時刻に一覧を描き直す（「動いている」の数から外す）。1 つだけ持つ */
let hostStaleTimer = null;
const hostChildKey = (sessionId) => `hs:${sessionId}`;
const hostInfo = (hostId) => state.work.remoteHosts?.[hostId] ?? null;
const hostOnlineNow = (hostId) => hostInfo(hostId)?.online !== false;
/** オフラインの間の「ここまでの分」の時刻（ms）。線が使えなくなった時刻、無ければ最後に読めた時刻・台帳の更新 */
const hostUntil = (hostId, taskId, updatedAt) => hostInfo(hostId)?.since ?? hostSeen.get(taskId) ?? (timeOf(updatedAt) || null);
const clockOf = (ms) => (ms ? hhmm(new Date(ms)) : "");
/** 詳細の中に置く中継のカード（registerRelayCard が「詳細を見る」を出さない・同じ id のカードを重ねて持つ） */
let detailCardMode = false;

const KIND_SUB = {
  terminal: t("dialog.work.kind.terminal"),
  agent: t("dialog.work.kind.agent"),
  shell: t("dialog.work.kind.shell"),
  other: t("dialog.work.kind.other"),
};

/**
 * この会話で裏に動いているコマンドを、行ごとに平らにする。
 *
 * 2 つある。ターンの外に残っているもの（Codex の端末）と、
 * 走っているターンが抱えているもの（Claude のバックグラウンドのコマンド）。
 * ターンの中のサブエージェントは会話を読む専用の行が別にあるので、ここでは重ねない。
 */
function backgroundHere() {
  const rows = (state.work.background ?? []).filter(belongsHere)
    .flatMap((entry) => (entry.tasks ?? []).map((task) => ({ task, entry })));
  for (const turn of (state.work.turns ?? []).filter(belongsHere)) {
    for (const task of turn.background ?? []) {
      if (task.kind === "agent") continue;
      rows.push({ task, entry: { sessionId: turn.sessionId, backend: turn.backend } });
    }
  }
  return rows;
}

const timeOf = (v) => (v ? new Date(v).getTime() || 0 : 0);

/** history は過去のツールカードから findSubagent で引き直した子。 */
const bg = { scope: null, selected: null, extra: new Map(), history: new Map(), childHistory: new Map(), childNames: new Map(), childFinding: new Set(), finding: new Set(), notFound: new Set(), view: null, narrowDetail: false, shownEnded: 10 };

/**
 * Past native subagents no longer appear in runningWork; resolve their tool IDs from the loaded history.
 * 窓の手前の分（state.earlierCalls）も同じに引く。窓の外の子が過去の一覧から消えない
 */
function pastSubagentCalls() {
  const backend = activeBackendId();
  return [...(state.earlierCalls ?? []), ...subagentCalls(state.messages ?? [], 0, (state.messages ?? []).length, id => subagentToolsOf(id ?? backend))];
}

function restorePastSubagents(sessionId) {
  if (browserEmbedded || !$('workDialog').open || !sessionId || state.current !== sessionId) return;
  if (isRunningHere()) return;
  const backend = activeBackendId();
  const liveOrigins = new Set(subagentsHere().map(a => a.origin));
  for (const call of pastSubagentCalls()) {
    if (liveOrigins.has(call.id)) continue;
    const lookup = `${sessionId}:${call.id}`;
    if ((bg.history.has(lookup) && !subagentLive(bg.history.get(lookup))) || bg.finding.has(lookup) || bg.notFound.has(lookup)) continue;
    bg.finding.add(lookup);
    cmd('findSubagent', { sessionId, toolId: call.id }).then(({ agentId, status, startedAt, endedAt }) => {
      if (!agentId) {
        if (call.done) {
          bg.notFound.add(lookup);
          if (state.current === sessionId) syncWorkEntry();
        }
        return;
      }
      bg.history.set(lookup, { id: agentId, sessionId, backend, origin: call.id,
        description: call.said || agentId,
        status: status ?? (call.failed ? 'failed' : 'completed'), startedAt: startedAt ?? call.at ?? null,
        endedAt: endedAt ?? call.at ?? null });
      if (state.current === sessionId) { syncWorkEntry(); if ($('workDialog').open) renderBackground(); }
    }).catch(() => {}).finally(() => bg.finding.delete(lookup));
  }
}

/**
 * 一覧の項目。種類ごとの違いはここで吸収し、描く側は同じ形だけを見る。
 * group: agent（サブエージェント。ネイティブと Pleiad タスクを区別しない）| command（裏のコマンド・端末）
 */
function nativeItem(a, extra = {}) {
  return {
    key: `a:${a.sessionId}:${a.id}`, group: 'agent', source: 'native', title: a.description || a.saying || a.id,
    backend: a.backend ?? activeBackendId(), model: a.model ?? null, effort: null, status: a.status ?? null,
    live: subagentLive(a), startedAt: a.startedAt ?? null, endedAt: a.endedAt ?? null, messages: a.messages,
    origin: a.origin ?? null, parentId: a.sessionId, agentId: a.id, ...extra,
  };
}

/** 終わった子の会話のサブエージェント（孫）を一度に読む上限。見つかった分を全部出すが、読み出しは 1 回 */
const CHILD_SUBS_MAX = 100;
/** 委譲した子の会話のネイティブのサブエージェント（孫）。走っている分は配信（work.subagents）、終わった分は読み出し済みの分（bg.childHistory） */
const childNatives = (task) => {
  if (task.host) return [];
  const rows = nativeChildren(task.sessionId, state.work.subagents, bg.childHistory.get(task.sessionId)?.rows);
  // 走っている間に見た題（委譲ツールの description）を、終わって読み出した行にも使う（題が途中で替わらないように）
  return rows.map((a) => {
    if (!a.origin) return a;
    const key = `${a.sessionId}:${a.origin}`;
    if (state.work.subagents?.includes(a)) { if (a.description) bg.childNames.set(key, a.description); return a; }
    const name = bg.childNames.get(key);
    return name ? { ...a, description: name } : a;
  });
};

/**
 * 終わった委譲の子の会話が生んだサブエージェントを、子の会話ごとに 1 回だけ読む（ターンが終わると配信から外れるため）。
 * 子の履歴のメッセージを読まず、サーバーの sessions.subagents（listSubagents・origin・状態・見出し）だけで済ませる。
 * 読み直すのは、子が次のターンで更新された（updatedAt が変わった）とき・走っている孫が残っていそうなときだけ。
 * 作業ダイアログを開いている間に同時に 4 つまで読む。
 */
function restoreChildSubagents() {
  if (browserEmbedded || !$('workDialog').open) return;
  const now = Date.now();
  const trees = [...plyTasksHere(), ...(bg.scope ? [...bg.scope.sessions()].flatMap(id => taskTree(allTasks(), id)) : [])];
  for (const { task } of trees) {
    const id = task.sessionId;
    if (!id || task.host || TASK_LIVE.has(task.status) || bg.childFinding.has(id)) continue;
    const held = bg.childHistory.get(id);
    if (held && held.updatedAt === (task.updatedAt ?? null)
      && !(held.failed && now - held.at > 30000) && !(held.rows.some(subagentLive) && now - held.at > 15000)) continue;
    if (bg.childFinding.size >= 4) break;
    bg.childFinding.add(id);
    cmd('invoke', { op: 'sessions.subagents', args: { sessionId: id, limit: CHILD_SUBS_MAX } }).then((r) => {
      const rows = (r?.subagents ?? []).filter(s => s?.agentId).map(s => ({ id: s.agentId, sessionId: id, backend: task.backend, origin: s.origin ?? null,
        description: s.description || s.agentId, status: s.status ?? 'completed', startedAt: s.startedAt ?? null, endedAt: s.endedAt ?? null }));
      bg.childHistory.set(id, { updatedAt: task.updatedAt ?? null, at: Date.now(), rows, failed: false });
    }).catch(() => {
      bg.childHistory.set(id, { updatedAt: task.updatedAt ?? null, at: Date.now(), rows: bg.childHistory.get(id)?.rows ?? [], failed: true });
    }).finally(() => {
      bg.childFinding.delete(id);
      syncWorkEntry();
      if ($('workDialog').open) renderBackground();
      restoreChildSubagents();
    });
  }
}

function backgroundItems(scope = null) {
  const items = [];
  // scope: Channels のスレッドの一覧。そのスレッドの bot の会話から委譲した子だけ（裏のコマンド・過去のネイティブの子は含めない）
  const here = scope ? new Set(scope.sessions()) : null;
  const natives = here ? (state.work.subagents ?? []).filter(a => here.has(a.sessionId))
    : [...subagentsHere(), ...bg.history.values()].filter(a => a.sessionId === state.current);
  for (const a of natives) items.push(nativeItem(a));
  const nativeKeys = new Set(items.map(i => i.key));
  const trees = here ? [...here].flatMap(id => taskTree(allTasks(), id)) : plyTasksHere();
  for (const { task, depth, rootLive, childCount } of trees) {
    // 終わった子へ人が直接送った・Chrome を戻した続きのターンも、タスクそのものが running になる（ADR 0355）。状態はタスクの記録どおりに出す
    const taskStatus = task.status;
    const live = TASK_LIVE.has(taskStatus);
    const waiting = live && taskWaiting(task);
    const hostOffline = Boolean(task.host) && live && !hostOnlineNow(task.host.hostId);
    const item = {
      key: `t:${task.taskId}`, group: 'agent', source: 'task', title: backgroundTitle(task), request: task.task,
      depth, rootLive, childCount, parentSessionId: task.parentSessionId, backend: task.backend,
      model: task.model || null, effort: task.effort || null, status: TASK_MARK[taskStatus] ?? null,
      taskStatus: waiting ? 'waiting' : taskStatus, live, waiting, startedAt: task.createdAt ?? null, endedAt: live ? null : task.updatedAt ?? null,
      childId: task.sessionId, taskId: task.taskId, error: task.error, notification: task.notification, routing: task.routing ?? null,
      pendingMessages: task.pendingMessages ?? 0, instructionRevision: task.instructionRevision ?? 0,
      worktree: task.worktree ?? null, updatedAt: task.updatedAt ?? null,
      // 上限で止まった（{ resetsAt, backend, model, account }。ADR 0229・Issue #111）。カードの右端に解除の見込みを出す
      limit: task.status === 'failed' ? task.limit ?? null : null,
      // ホストに任せたタスク: 子の会話はホストにある（childId はホストでの会話の印。孫の行の親子に使う）。オフラインの間は経過を止める
      ...(task.host ? { host: task.host, remoteSessionId: task.remoteSessionId ?? null, childId: task.remoteSessionId ? hostChildKey(task.remoteSessionId) : null,
        hostOffline, hostUntil: hostOffline ? hostUntil(task.host.hostId, task.taskId, task.updatedAt) : null } : {}),
    };
    items.push(item);
    // 委譲した子の会話が生んだネイティブのサブエージェント（孫）も、手元の孫と同じ字下げの行で出す。親の行の「委譲 N」にも数える
    for (const a of childNatives(task)) {
      const sub = nativeItem(a, { depth: depth + 1, rootLive, parentSessionId: task.sessionId, ...childNativeEntry(a, live) });
      if (nativeKeys.has(sub.key)) continue;
      nativeKeys.add(sub.key);
      items.push(sub);
      item.childCount++;
    }
    // ホストで孫に任せた分は、詳細を読んだ後、手元と同じ字下げの行で出す（端末の台帳には無い。読み出しの答えの子孫の要約）
    if (task.host && hostTree.has(task.taskId)) {
      const subs = hostTreeRows(task.taskId, task.remoteSessionId, hostTree.get(task.taskId), hostChildKey);
      item.childCount = subs.filter(x => x.depth === 1).length;
      for (const sub of subs) items.push(hostDescendantItem(item, sub));
    }
  }
  for (const { task, entry } of here ? [] : backgroundHere()) items.push({
    key: `c:${entry.sessionId}:${task.id}`, group: 'command', title: task.label || task.id, kindLabel: KIND_SUB[task.kind] ?? KIND_SUB.other,
    status: 'running', live: true, startedAt: task.startedAtMs ?? null, task, entry,
  });
  for (const x of bg.extra.values()) if ((!here || here.has(x.parentId)) && !items.some(i => i.key === x.key)) items.push(x);
  // 親を区分・時刻で並べ、子孫はその直後に置く。途中の子が終わっても親から離さない。
  const roots = [], children = new Map();
  for (const item of items) {
    if (item.depth > 0) {
      const siblings = children.get(item.parentSessionId) ?? [];
      siblings.push(item); children.set(item.parentSessionId, siblings);
    } else roots.push(item);
  }
  roots.sort((a, b) => Number(!a.live) - Number(!b.live) || timeOf(b.startedAt) - timeOf(a.startedAt));
  const ordered = [], seen = new Set();
  // owner: 親（根）の会話。Channels のスレッドの一覧が bot ごとに分けるのに使う（子孫は根と同じ）
  const add = (item, owner) => {
    if (seen.has(item.key)) return;
    seen.add(item.key); item.owner = owner; ordered.push(item);
    for (const child of children.get(item.childId) ?? []) add(child, owner);
  };
  roots.forEach(item => add(item, item.parentSessionId ?? item.parentId ?? null));
  return ordered;
}

function backgroundCounts() {
  return backgroundTotals(backgroundItems());
}

const workChip = createBackgroundChip($('workEntryButton'));
function syncWorkEntry() {
  const items = backgroundItems();
  if (state.current && !state.loadingSession && !browserEmbedded && !isRunningHere()) {
    const known = new Set(items.filter(item => item.source === 'native').map(item => item.origin));
    for (const call of pastSubagentCalls()) {
      if (known.has(call.id) || bg.notFound.has(`${state.current}:${call.id}`)) continue;
      items.push({ group: 'agent', live: false });
      known.add(call.id);
    }
  }
  const { live, ended } = backgroundTotals(items);
  $('workEntry').hidden = !live && !ended;
  workChip.update(items, state.current);
  syncStripVisible();
  notifyWatchers();
}
$('workEntryButton').onclick = () => openWork();

/**
 * 端末の AI から任された会話（delegation.remote。メインで開く例外の子）では、題の下に出所の行を出す。
 * 委譲の子はメインに開かないので、依頼元へ戻る「↖ 依頼元」の口は無い（ADR 0318。子はモーダルで、Esc で根へ戻る）
 */
function syncRemoteOriginLine() {
  const remote = state.sessions.find(s => s.id === state.current)?.delegation?.remote ?? null;
  const origin = $('remoteOriginLine');
  origin.hidden = !remote;
  origin.textContent = remote ? [t('session.remoteOrigin.badge', { device: remote.deviceName || '' }),
    ...(remote.title ? [t('session.remoteOrigin.request', { title: remote.title })] : []),
    (() => { const label = state.modes?.[state.sessions.find(s => s.id === state.current)?.mode]?.label; return label ? t('session.remoteOrigin.modeIs', { mode: label }) : t('session.remoteOrigin.mode'); })()].join(' · ') : '';
}

/** 作業の項目の会話のアカウント（項目が持つか、無ければタスクの記録から。ログイン中・持たないものは ''）。モデルの表示名はこのアカウントの一覧で引く */
function itemAccount(item) {
  return item?.account ?? (item?.taskId && taskById(item.taskId)?.account) ?? '';
}

const vocabAsked = new Set();
/** モデルの表示名。語彙がまだ無いエージェントは取りに行き、取れたら描き直す */
function modelText(item) {
  const account = itemAccount(item);
  const vocab = cachedVocabFor(item.backend, account, { exact: true });
  const askedKey = JSON.stringify([item.backend, account]);
  if (!vocab && item.backend && !vocabAsked.has(askedKey)) {
    vocabAsked.add(askedKey);
    loadVocab(item.backend, account, (item.taskId && taskById(item.taskId)?.cwd) || '').then(() => { if ($('workDialog').open) renderBackground(); }).catch(() => {});
  }
  const models = (vocab ?? cachedVocabFor(item.backend, account))?.models ?? {};
  const name = item.model ? modelDisplayName(models, item.model) : item.source === 'task' ? resolvedModel(models, '').label : '';
  return name && item.effort ? `${name} · ${item.effort}` : name;
}

/**
 * 状態の字。弧・印で足りる状態（実行中・待機中・完了・停止）は字にしない（読み上げ名・title は印が持つ）。
 * 字を残すのは、人を待っている「承認待ち」（差し色）と「✕ 失敗」だけ（ADR 0067）
 */
function statusText(item) {
  if (item.group === 'command') return item.kindLabel;
  if (item.waiting) return TASK_STATUS.waiting;
  const failed = item.source === 'task' ? item.taskStatus === 'failed' : item.status === 'failed';
  return failed ? t('timeline.result.failed') : '';
}

/** 経過の形は 1 つ。`m:ss`、1 時間以上は `h:mm:ss`（会話の中のカード・一覧・詳細で同じ。web/tool-bundle.mjs の clock） */
const clockText = (ms) => clock(ms / 1000);

/** 経過時間。走っている間は今まで（m:ss）、終わったら終わった時刻（今日は HH:MM） */
function elapsedText(item) {
  // 古い孫の行（しばらく読めていない）は、最後に読んだ時刻までの経過で止める（終わった時刻ではない）
  if (item.hostStale) { const start = timeOf(item.startedAt); return start && item.hostUntil ? clockText(item.hostUntil - start) : ''; }
  if (!item.live) {
    const end = timeOf(item.endedAt);
    if (!end) return '';
    const date = new Date(end), now = new Date();
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (end >= day) return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    if (end >= day - 86400000) return t('dialog.work.yesterday');
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
  const start = timeOf(item.startedAt);
  // ホストがオフラインの間は、知らないことを進めない（最後に届いた時刻までで止める）
  if (item.hostOffline) return start && item.hostUntil ? clockText(item.hostUntil - start) : '';
  return start ? clockText(Date.now() - start) : '';
}

/** 行・詳細の頭の状態の印。字は出さないので、名前（読み上げ・title）は印が持つ。Pleiad タスクはタスクの状態の語（待機中・承認待ち…） */
function markOf(item) {
  // ホストがオフラインの間は、走っている弧の代わりに衛星（「裏で待っている」の既存の印）。時計も止める（elapsedText）
  if ((item.hostOffline && item.live && !item.waiting) || item.hostStale) {
    const label = item.hostStale ? t('dialog.work.hostStaleMark') : t('dialog.work.hostOfflineMark');
    const sat = satMark(1, label);
    sat.setAttribute('role', 'img');
    sat.setAttribute('aria-label', label);
    return sat;
  }
  const mark = item.waiting ? stateMark('running') : stateMark(item.status);
  if (!mark) return mark;
  if (item.waiting) mark.classList.add('waiting');
  const name = item.waiting ? TASK_STATUS.waiting : item.source === 'task' ? TASK_STATUS[item.taskStatus] : '';
  if (name) { mark.setAttribute('aria-label', name); mark.title = name; }
  return mark;
}

function listRow(item) {
  const row = el('button', 'bg-row');
  if (item.depth) {
    row.classList.add('sub');
    row.style.setProperty('--bg-depth', item.depth);
  }
  row.type = 'button';
  row.dataset.key = item.key;
  if (item.key === bg.selected) row.setAttribute('aria-current', 'true');
  row.append(markOf(item) ?? el('span', 'bg-nomark'));
  // 1 行目は「状態の印・ロゴ・題 …… 経過」（カード・完了通知と同じ並び。ADR 0067）。ロゴは題の前
  const title = el('span', `bg-row-title${item.group === 'command' ? ' mono' : ''}`);
  if (item.group === 'agent') title.append(backendLogo(item.backend, labelOf(item.backend)));
  if (item.host) title.append(hostMark(item.host));
  title.append(el('span', 'bg-row-name', item.title));
  row.append(title);
  row.append(el('span', 'bg-row-time', elapsedText(item)));
  const meta = el('span', 'bg-row-meta');
  if (item.group === 'agent') {
    // 2 行目はモデル名だけ。委譲先を自動で選んだかは詳細の「委譲先」に書く
    const model = modelText(item);
    if (model) meta.append(el('span', 'bg-model', model));
    const status = statusText(item);
    if (status) meta.append(el('span', item.waiting ? 'bg-waiting' : null, status));
    if (item.hostOffline) meta.append(el('span', null, item.hostUntil ? t('dialog.work.hostOfflineRow', { time: clockOf(item.hostUntil) }) : t('chat.approval.relay.hostOffline')));
    else if (item.hostStale) meta.append(el('span', null, item.hostUntil ? t('dialog.work.hostStaleRow', { time: clockOf(item.hostUntil) }) : t('dialog.work.hostStaleRowNoTime')));
    if (item.source === 'task' && item.pendingMessages > 0) meta.append(el('span', null, t('dialog.work.instructionsWaiting', { count: item.pendingMessages })));
    if (item.childCount) meta.append(el('span', null, t('dialog.work.delegated', { count: item.childCount })));
  } else {
    meta.append(el('span', null, item.kindLabel));
    if (item.task?.cwd) meta.append(el('span', 'mono', item.task.cwd));
  }
  row.append(meta);
  row.onclick = () => selectBackground(item.key);
  return row;
}

/** いま開いている一覧の項目（Channels のスレッドから開いたときは、そのスレッドの bot の分） */
const dialogItems = () => backgroundItems(bg.scope);

/** Channels のスレッドの一覧: bot ごとに区切り、中は動いているものが先（親の直後に子孫）。終わった親は bot ごとに 10 件ずつ */
function renderScopedList(list, items) {
  for (const [owner, rows] of groupByOwner(items)) {
    const who = bg.scope.group(owner);
    const head = el('div', 'bg-group bg-bot');
    const logo = who.icon?.();
    if (logo) head.append(logo);
    head.append(el('span', null, who.name));
    list.append(head);
    const { rows: visible, remaining } = visibleRows(rows, bg.shownEnded);
    list.append(...visible.map(listRow));
    if (remaining > 0) {
      const more = el('button', 'btn bg-more', t('dialog.work.showMore', { count: remaining }));
      more.type = 'button'; more.onclick = () => { bg.shownEnded += 10; renderBackground(); };
      list.append(more);
    }
  }
}

/** 一覧を描き直す。詳細は選んでいる項目が変わったときだけ描き直す（読んでいる位置を保つ） */
function renderBackground({ skipDetailRead = false } = {}) {
  const items = dialogItems();
  if (!items.some(x => x.key === bg.selected) && !(bg.view?.item.group === 'command' && bg.view.key === bg.selected)) bg.selected = items[0]?.key ?? null;
  const { live, ended } = backgroundTotals(items);
  workSide.setWaiting(items.some(x => x.waiting));
  $('workCount').textContent = t('dialog.work.count', { live, ended });
  const list = $('workList');
  list.replaceChildren();
  if (bg.scope) renderScopedList(list, items);
  const agents = bg.scope ? [] : items.filter(x => x.group === 'agent');
  const active = agents.filter(x => x.rootLive ?? x.live);
  const finished = agents.filter(x => !(x.rootLive ?? x.live));
  if (active.length) list.append(el('div', 'bg-group', t('dialog.work.groupRunning')), ...active.map(listRow));
  const finishedRoots = finished.filter(x => !x.depth);
  const shownRootKeys = new Set(finishedRoots.slice(0, bg.shownEnded).map(x => x.key));
  let currentRoot = null;
  const visibleFinished = finished.filter(x => {
    if (!x.depth) { currentRoot = x.key; return shownRootKeys.has(x.key); }
    return shownRootKeys.has(currentRoot);
  });
  if (finished.length) {
    list.append(el('div', 'bg-group', t('dialog.work.groupEnded')), ...visibleFinished.map(listRow));
    const remaining = finishedRoots.length - shownRootKeys.size;
    if (remaining > 0) {
      const more = el('button', 'btn bg-more', t('dialog.work.showMore', { count: remaining }));
      more.type = 'button'; more.onclick = () => { bg.shownEnded += 10; renderBackground(); };
      list.append(more);
    }
  }
  const commands = items.filter(x => x.group === 'command');
  if (commands.length) list.append(el('div', 'bg-group', t('dialog.work.groupCommands')), ...commands.map(listRow));
  if (!items.length) list.append(el('div', 'bg-empty', t('dialog.work.none')));
  $('workSplit').classList.toggle('showing', bg.narrowDetail && Boolean(bg.selected));
  let item = items.find(x => x.key === bg.selected) ?? null;
  // Keep an open command's last output when it leaves the running list.
  if (!item && bg.view?.item.group === 'command' && bg.view.key === bg.selected) item = { ...bg.view.item, live: false };
  if (bg.view?.key !== item?.key) return openDetail(item);
  // 同じ項目。見出し（状態・経過時間）だけ更新し、動いている子は続きを読み直す
  bg.view.item = item;
  paintDetailHead(item);
  workComposer?.show(item);
  syncWorkStop();
  if (bg.view.liveChild) { syncModalChildItem(item); return; }
  if (skipDetailRead) return;
  const changed = item?.source === 'task' && bg.view.instructionRevision !== item.instructionRevision;
  const becameIdle = bg.view.wasLive && !item?.live;
  // ホストの線がオフライン・オンラインに変わったら、すぐ読み直す（筋の末尾の「ホストがオフライン」の行を替える・追いつく）
  const hostFlipped = Boolean(item?.host) && bg.view.hostOffline !== undefined && bg.view.hostOffline !== item.hostOffline;
  if (hostFlipped) bg.view.hostOffline = item.hostOffline;
  // ホストの根の詳細は、根が終わっていても孫が走っている間は読み直す（孫の行を新しく保つ）
  const treeLive = Boolean(item?.host) && !item.hostDescendant && (hostTree.get(item.taskId) ?? []).some(hostRowRunning);
  if (item?.live || treeLive || becameIdle || changed || hostFlipped) refreshDetail({ force: changed || becameIdle || hostFlipped });
}

function selectBackground(key) {
  bg.selected = key;
  bg.narrowDetail = true;
  renderBackground();
}

/** ダイアログを開く。key を渡すとその項目を選んだ状態で開く（会話の中のカードから） */
function openWork(key, scope = null) {
  bg.scope = scope;
  $('workTitle').textContent = scope ? t('dialog.work.titleSub') : t('dialog.work.title');
  bg.shownEnded = 10;
  if (typeof key === 'string') {
    const rows = dialogItems().filter(x => x.group === 'agent' && !(x.rootLive ?? x.live));
    let root = 0;
    for (const row of rows) {
      if (!row.depth) root++;
      if (row.key === key) { bg.shownEnded = Math.max(10, Math.ceil(root / 10) * 10); break; }
    }
  }
  bg.narrowDetail = typeof key === 'string';
  if (typeof key === 'string') bg.selected = key;
  else if (!bg.selected || !dialogItems().some(x => x.key === bg.selected && x.live)) bg.selected = dialogItems()[0]?.key ?? null;
  disposeModalChild();
  bg.view?.follow?.cancel();
  flushDetailSettled(bg.view);
  bg.view = null;
  // 先に開く。詳細の読み込みは開いているときだけ走る
  if (!$('workDialog').open) workSide.begin();
  $('workDialog').showModal();
  restorePastSubagents(state.current);
  refreshTaskChromeWindows();
  renderBackground();
  restoreChildSubagents();
  // 配信の間に始まって終わった子孫の委譲も一覧に出すため、会話の分を読み直す
  if (scope) watchSessions([...scope.sessions()], { force: true });
  else loadTaskCards(state.current).then(repaintTasks).catch(() => {});
  if (typeof key !== 'string') $('workList').scrollTop = 0;
  else $('workList').querySelector(`[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' });
}

function paintDetailHead(item) {
  const head = $('workHead');
  // 見出しの右のボタン（検索・パネル・「…」）は描き直しで外れないよう、先に置き場へ戻す
  $('workEntries').append($('workTocEntry'), $('workBrowserEntry'), $('workMore'));
  head.replaceChildren();
  if (!item) return;
  const back = el('button', 'btn btn-icon bg-back');
  back.type = 'button';
  back.setAttribute('aria-label', t('dialog.work.backToList'));
  back.append(icon('M15 5l-7 7 7 7'));
  back.onclick = () => { bg.narrowDetail = false; $('workSplit').classList.remove('showing'); };
  const title = el('div', 'bg-dt');
  const h = el('h3', 'bg-dt-title');
  const mark = markOf(item);
  if (mark) h.append(mark);
  h.title = item.request ?? item.title;
  h.append(el('span', item.group === 'command' ? 'mono' : null, item.title));
  const meta = el('div', 'bg-dt-meta');
  if (item.group === 'agent') {
    const who = el('span', 'bg-model');
    who.append(backendLogo(item.backend, labelOf(item.backend)), el('span', null, modelText(item) || labelOf(item.backend)));
    meta.append(who);
    if (item.host) meta.append(hostMark(item.host));
  }
  const status = statusText(item);
  if (status) meta.append(el('span', item.waiting ? 'bg-waiting' : null, status));
  const elapsed = elapsedText(item);
  if (item.hostOffline) meta.append(el('span', 'bg-elapsed', item.hostUntil ? t('dialog.work.hostOfflineUntil', { time: clockOf(item.hostUntil) }) : t('dialog.work.hostOfflineThread')));
  else if (elapsed) meta.append(el('span', 'bg-elapsed', elapsed));
  title.append(h, meta);
  head.append(back, title);
  const actions = el('div', 'bg-dt-actions');
  // 主の頭の行と同じ並び: 検索・パネル・「…」（狭い幅）。ホストで開く ↗ は最後
  actions.append($('workTocEntry'), $('workBrowserEntry'), $('workMore'));
  // 子の会話をメインの画面で開く ↗ は無い（子の会話はこのモーダルが唯一の場所。ADR 0318）。
  // ホストに任せたタスクの子の会話はホストにある。経過はこの詳細で読めるので、手元の窓なら、そのホストのリモートの窓で開く入口だけを残す（ホストで続きを見る・指示を送る）。
  // 止めるのは見出しではなく入力欄の中断ボタン（syncWorkStop。ADR 0317）
  if (item.source === 'task' && item.host && window.plyDesktop?.openRemoteSession && !window.plyRemote && item.remoteSessionId) {
    const open = el('button', 'btn btn-icon bg-open');
    open.type = 'button';
    open.title = t('dialog.work.openOnHost');
    open.setAttribute('aria-label', t('dialog.work.openOnHost'));
    open.append(icon(GO_PATH));
    open.onclick = () => openOnHost(item);
    actions.append(open);
  }
  if (item.group === 'command' && item.live !== false && (item.entry.capabilities ?? capsOf(item.entry.backend)).stopBackground) {
    actions.append(backgroundStopButton(item.entry.sessionId, item.task));
  }
  head.append(actions);
}

/**
 * 子の会話のモーダルの中断ボタンを今に合わせる（出す条件と押せるかは web/work-stop.mjs）。
 * 子のターンの出入り・承認の出入り・タスクの状態が変わるたびに呼ぶ
 */
function syncWorkStop() {
  if (!workComposer) return;
  const item = workComposer.item;
  const id = item?.childId ?? null;
  const live = (task) => TASK_LIVE.has(task.status);
  workComposer.setStop(workStop({
    item,
    running: Boolean(id) && state.runningIds.has(id),
    approval: Boolean(id) && [...state.waitingCards.values()].some((p) => (p.blocking ?? !p.detached) && p.sessionId === id),
    grandchild: Boolean(id) && allTasks().some((task) => task.parentSessionId === id && live(task)),
    stopping: Boolean(id) && state.stopping.has(id),
  }));
  syncWorkContext();
  syncWorkResume();
}

/** 子ごとの文脈の使用量（モーダルの入力欄の上の帯）。読み込み（loadSession）と contextWindow の出来事で更新する */
const childContext = new Map();
/** 子ごとの圧縮の状態（compaction の出来事。start = 圧縮中、failed = 失敗。終われば消す）。メインの state.compactionPhase の子の版 */
const childCompaction = new Map();
/** モーダルの入力欄の使用量のチップ（メインの headerUsage の 2 つ目。ポップはモーダルの中に置く）。下の操作の節で作る */
let workUsage = null;
function syncWorkUsage() {
  if (!workUsage) return;
  const id = workComposer?.childId;
  const s = id ? workControls.selection(id) : null;
  // 互換の接続先で動く子はサブスクの枠を使わない（メインの syncTopbar と同じ）
  workUsage.show(s?.backend ? { backend: s.backend, account: s.endpoint ? '' : s.account, endpoint: s.endpoint, model: s.model, models: workControls.get(id).models } : { backend: null });
}
function compactFromDialog(id) {
  cmd('compactConversation', { sessionId: id }).catch((e) => { childCompaction.set(id, { phase: 'failed', reason: String(e?.message ?? e) }); syncWorkContext(); });
}
function syncWorkContext() {
  if (!workComposer) return;
  const id = workComposer.childId;
  syncWorkUsage();
  const usage = id ? childContext.get(id) : null;
  const phase = id ? childCompaction.get(id) ?? null : null;
  const hasUsage = Boolean(usage && usage.windowTokens > 0);
  if (!id || (!hasUsage && !phase)) { workComposer.setContext(null); return; }
  const backend = workControls.selection(id).backend;
  const canCompact = Boolean(capsOf(backend).compact);
  const parts = { canCompact, compacting: phase?.phase === 'start', why: canCompact ? '' : t('compaction.agentManaged', { agent: labelOf(backend) }), actions: [] };
  parts.phase = phase?.phase === 'start' ? 'running' : phase?.phase === 'failed' ? 'failed' : '';
  // 狭い形では、圧縮中・失敗はメーターの位置に状態のチップを出す（メインと同じ）
  if (hasUsage && !(workComposer.narrow && parts.phase)) {
    const rate = Math.round(100 * usage.usedTokens / usage.windowTokens);
    const amounts = { rate, used: compactNumber(usage.usedTokens), window: compactNumber(usage.windowTokens) };
    const bar = el('span', 'context-meter-bar');
    const fill = el('span');
    fill.style.width = `${Math.min(100, Math.max(0, rate))}%`;
    bar.append(fill);
    const caret = svgEl('svg', { class: 'i caret', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    caret.append(svgEl('path', { d: 'M7 10l5 5 5-5' }));
    parts.nodes = [document.createTextNode(t('compaction.context')), bar, document.createTextNode(workComposer.narrow ? t('compaction.meterShort', { rate }) : t('compaction.meter', amounts)), caret];
    parts.label = [t('compaction.meterLabel', amounts), t('compaction.openActions')].join(t('compaction.spokenJoin'));
  }
  if (phase?.phase === 'start') parts.text = [runMark(), document.createTextNode(t('compaction.running'))];
  else if (phase?.phase === 'failed') {
    parts.text = [document.createTextNode(t('compaction.failed'))];
    parts.title = phase.reason ?? '';
    if (canCompact) {
      const retry = el('button', null, t('compaction.retry'));
      retry.type = 'button';
      retry.onclick = () => compactFromDialog(id);
      parts.actions.push(retry);
    }
    if (phase.reason && !workComposer.narrow) parts.actions.push(el('small', null, phase.reason));
  }
  workComposer.setContext(parts);
}

/**
 * モーダルの中断ボタンを押した。入力欄のある子には、メインの中断ボタンと同じ「中断」（abort）を送る。
 * ホストに任せた子（入力欄なし）は abort が別の PC に届かないので、タスクの取り消し（cancelAgentTask）を送る
 */
function stopFromDialog(item) {
  const plan = workStop({
    item,
    running: Boolean(item.childId) && state.runningIds.has(item.childId),
    approval: Boolean(item.childId) && [...state.waitingCards.values()].some((p) => (p.blocking ?? !p.detached) && p.sessionId === item.childId),
    grandchild: Boolean(item.childId) && allTasks().some((task) => task.parentSessionId === item.childId && TASK_LIVE.has(task.status)),
  });
  if (!plan.show) return;
  if (plan.via === 'cancelAgentTask') {
    cmd('cancelAgentTask', { taskId: item.taskId }).catch((e) => detailNote(e.message));
    return;
  }
  const id = item.childId;
  // 走っているターンの中断は、押した瞬間に受け付けた見た目にする（メインの中断ボタンと同じ）。ターンの外（順番待ち・承認待ち・孫の待ち）は止まり終える待ちが無い
  if (state.runningIds.has(id)) { state.stopping.add(id); syncRunState(); }
  cmd('abort', { sessionId: id }).catch((e) => {
    state.stopping.delete(id);
    syncRunState();
    detailNote(e.message);
  });
}

/** 詳細の下に一行（失敗の理由など）。読み直しで消える */
function detailNote(text) {
  $('workBody').append(el('div', 'work-head', text));
}

/** 詳細を描く。項目の種類ごとに読み方が違うだけで、描く部品は会話と同じ */
function openDetail(item) {
  const body = $('workBody');
  disposeModalChild();
  clearTimeout(bg.view?.commandTimer);
  bg.view?.follow?.cancel();
  flushDetailSettled(bg.view);
  bg.view = item ? { key: item.key, item, busy: false, wasLive: item.live, at: 0, hostOffline: item.host ? item.hostOffline : undefined, settleWaiters: [] } : null;
  if (bg.view) bg.view.follow = followGate(bg.view);
  body.replaceChildren();
  modalToc.reset();
  delete body.dataset.sessionId; delete body.dataset.paneKind;
  // 別の項目へ切り替えたら、前の子の欄は閉じる（映す会話が違う）
  if (filePreview.mounted() === $('workDialog') && chromePanel?.isOpen()) chromePanel.close();
  syncModalWatch();
  paintDetailHead(item);
  workComposer?.show(item);
  syncWorkStop();
  if (!item) return;
  if (item.source === 'task' && item.childId) refreshOutbox(item.childId).then(() => workComposer?.paintOutbox()).catch(() => {});
  // 最初の描画が終わる約束。外から開いた（openConversation）とき、描けた後に検索の発言へ送るために待つ
  if (liveChildEligible(item)) { bg.view.liveChild = true; bg.view.firstPaint = openLiveChild(bg.view); return; }
  body.append(el('div', 'work-head', t('dialog.work.loading')));
  bg.view.firstPaint = refreshDetail({ first: true });
}

/**
 * 詳細の「読み直しが済んだ」印（外から開いた openConversation が、検索の発言へ送る前に待つ）。
 * refreshDetail が、続けて読み直す予定が無い形で終わる・読み直しを見送る・別の項目へ替わる・ダイアログが閉じる、のどれかで待っている人を起こす。
 * 待つ側は上限（max ms）も持つ（読み直しが続く間・見送られ続けても、そこで待つのをやめる）
 */
function flushDetailSettled(view) {
  const waiters = view?.settleWaiters;
  if (!waiters?.length) return;
  view.settleWaiters = [];
  for (const wake of waiters) wake();
}
function waitDetailSettled(view, max) {
  return new Promise((resolve) => {
    if (!view || bg.view !== view || !view.settleWaiters || (!view.busy && !view.pendingRefresh)) return resolve();
    const timer = setTimeout(resolve, max);
    view.settleWaiters.push(() => { clearTimeout(timer); resolve(); });
  });
}

/** 読み直しの間隔。出来事が届かない詳細は、running の配信（4 秒ごと）に合わせて読み直す */
const DETAIL_MIN_MS = 2500;

/**
 * 出来事が届く詳細（委譲した子・開いている会話のサブエージェント）は、出来事ごとに間引いて読み直す（ADR 0315 の段 2）。
 * 配信での読み直しは取りこぼしに備えた長い間隔に残す。ホストに任せた子・コマンド・親が別の会話のサブエージェントは出来事が届かないので従来どおり。
 */
const followGate = (view) => createDetailGate({
  gap: () => gapFor(view.lastReadMs, followMode(view.item, state.current) === 'subagent' ? SUBAGENT_MIN_MS : FOLLOW_MIN_MS),
  run: ({ urgent }) => { if (bg.view === view && $('workDialog').open) refreshDetail({ force: true, urgent }); },
});

/** 詳細の出来事（承認のカード・本文の流れ）を受けたら、読み直しを頼む。承認の出入りは一覧の行と見出しも今に合わせる */
function followDetail(ev) {
  const view = bg.view;
  if (!view?.follow || !$('workDialog').open) return;
  const hit = followsEvent(view.item, state.current, ev);
  if (!hit) return;
  if (!view.liveChild) view.follow.poke(hit);   // 実例で開いている子は、出来事が本文へ流れる。読み直さない
  if (hit.urgent) queueMicrotask(() => { if (bg.view === view && $('workDialog').open) renderBackground(); });
}

/** 打っている途中・文字を選んでいる間に待たせた読み直しは、欄を離れた・選びを解いたときに続ける */
function releaseHeldDetail() {
  const view = bg.view;
  if (view?.held && $('workDialog').open) view.follow?.poke();
}
document.addEventListener('selectionchange', releaseHeldDetail);
$('workBody').addEventListener('focusout', () => setTimeout(releaseHeldDetail, 0));

/** 見出しの経過時間だけを今にする（見出しを描き直さないので、回っている印やフォーカスは動かない） */
function tickDetailHead(item) {
  if (!item?.live) return;
  const node = $('workHead').querySelector('.bg-elapsed');
  const text = elapsedText(item);
  if (node && text && node.textContent !== text) node.textContent = text;
}

async function refreshDetail({ first = false, force = false, urgent = false } = {}) {
  const view = bg.view;
  if (!view || !$('workDialog').open || view.liveChild) return;
  if (view.busy) { if (force) view.pendingRefresh = true; return; }
  const driven = Boolean(followMode(view.item, state.current));
  if (!first && !force && Date.now() - view.at < (driven ? FOLLOW_INSURANCE_MS : DETAIL_MIN_MS)) return;
  const body = $('workBody');
  // 打っている途中・文字を選んでいる間は読み直さない（作り直すと消える）。欄を離れたら続きを読む
  if (!first && shouldHold({ typing: typingIn(body, document.activeElement), selecting: selectingIn(body, window.getSelection()), urgent })) { view.held = true; flushDetailSettled(view); return; }
  view.held = false;
  view.busy = true;
  view.at = Date.now();
  view.follow?.note();
  const nearBottom = () => body.scrollHeight - body.scrollTop - body.clientHeight < 40;
  let stick = first || nearBottom();
  try {
    const item = view.item;
    if (item.group === 'command') await paintCommandDetail(view);
    else {
      const content = item.source === 'task' ? await taskThread(item) : await subagentThread(item);
      if (bg.view !== view) return;
      // 読み込みの間に読む位置を上げていたら、底へ引き戻さない
      stick = first || (stick && nearBottom());
      // 作り直すと開いていたツールの詳細・まとまり・畳みが閉じるので、読み込みの間に開いたものまで控えて戻す。位置も今のまま。フォーカスも同じ場所へ戻す
      const keep = body.scrollTop;
      const focus = markFocus(body, document.activeElement);
      restoreViewState(content, captureViewState(body));
      body.replaceChildren(content);
      body.scrollTop = keep;
      restoreFocus(body, focus);
    }
    view.lastReadMs = Date.now() - view.at;
    tickDetailHead(view.item);
    view.wasLive = view.item.live;
    view.instructionRevision = view.item.instructionRevision;
    if (stick) body.scrollTop = body.scrollHeight;
    // 最初の読み込みの間は、この会話の出来事の口がまだ開いていない。開く間に流れた分を、間隔を空けて 1 回だけ追いかける
    // 終わっている子は出来事が来ないので追いかけない（読み直すと、開いたばかりの画面の DOM が無駄に作り直される）
    if (first && driven && view.item.live) view.follow?.poke();
  } catch (e) {
    if (bg.view === view) body.replaceChildren(el('div', 'work-head', t('dialog.work.readFailed', { error: e.message })));
  } finally {
    view.busy = false;
    clearTimeout(view.commandTimer);
    // The running list suppresses identical broadcasts; command output still changes.
    if (bg.view === view && view.item.group === 'command' && view.item.live && $('workDialog').open) {
      view.commandTimer = setTimeout(() => { if (bg.view === view) refreshDetail(); }, 4000);
    }
    if (view.pendingRefresh && bg.view === view) {
      view.pendingRefresh = false;
      queueMicrotask(() => refreshDetail({ force: true }));   // 続けて読み直す。待っている人は、その読み直しの終わりで起こす
    } else flushDetailSettled(view);
  }
}

/** ネイティブのサブエージェントの会話。依頼文は記録に入らないエージェントがあるので、親の委譲ツールの入力から補う */
async function subagentThread(item) {
  const data = await cmd('loadSubagent', { sessionId: item.parentId, agentId: item.agentId });
  $('workBody').dataset.sessionId = item.parentId;
  $('workBody').dataset.paneKind = 'subagent';
  syncModalWatch();
  const origin = data.origin ?? item.origin;
  const prompt = data.prompt ?? requestOf(origin);
  // モデルは記録から分かることがある（一覧の配信より先に読めたとき）
  const model = (data.messages ?? []).findLast(m => m.model)?.model;
  if (model && !item.model) { item.model = model; paintDetailHead(item); }
  return readonlyThread(data.messages ?? [], { backend: item.backend, prompt, live: item.live, item, sessionId: item.parentId });
}

/** 親の会話のツール呼び出し（id）の入力にある依頼文 */
function requestOf(toolId) {
  if (!toolId) return null;
  for (const m of state.messages ?? []) {
    const call = (m.toolCalls ?? []).find(c => c.id === toolId);
    if (call) return typeof call.input?.prompt === 'string' ? call.input.prompt : null;
  }
  return null;
}

/**
 * Pleiad タスクの子の会話。普通の会話なので、会話を開くときと同じ読み込み（live）の結果を描く。
 * 走っている間はターン前の履歴と、ここまでの出来事（stream.events）が返る。出来事は仮の発言に畳んで後ろに足す
 * （web/stream-messages.mjs。Antigravity はターンが終わるまで履歴に何も書かない）。
 * watch は付けない（付けると、この接続がメインパネルで見ている会話が子へ書き換わる）
 */
/** ホストの子の会話を、そのホストのリモートの窓で開く（手元の窓だけ。見るための補助） */
function openOnHost(item) {
  const view = window.plyDesktop?.openRemoteSession;
  if (!view || window.plyRemote || !item.remoteSessionId) return;
  view(item.host.hostId, item.remoteSessionId)
    .then((r) => { if (r && r.ok === false) detailNote(t('chat.approval.relay.viewChildFailed', { error: r.message ?? '' })); })
    .catch((e) => detailNote(t('chat.approval.relay.viewChildFailed', { error: e?.message ?? '' })));
}

/**
 * 読み出しで知ったホストの孫の行（一覧へ字下げで出す）。根と同じ「⇄ ホスト名」・オフラインの扱い。
 * 詳細を閉じると読み出しは止まるので、走っている印のまましばらく読めていない行は古い（hostStale）として「動いている」に数えず、
 * 弧の代わりに衛星と「HH:MM の時点」を出す（根か孫の詳細を開けば読み直す）
 */
function hostDescendantItem(root, { row, depth, parentKey, childCount }) {
  const raw = row.rawStatus ?? row.status;
  const seenAt = hostSeen.get(row.taskId) ?? null;
  const stale = hostRowStale(row, seenAt, Date.now());
  if (hostRowRunning(row) && !stale) hostStaleSoon(seenAt + HOST_ROW_STALE_MS);
  const live = TASK_LIVE.has(raw) && !stale;
  const waiting = live && row.status === 'waiting';
  const hostOffline = live && root.hostOffline === true;
  return {
    key: `t:${row.taskId}`, group: 'agent', source: 'task', title: row.title || row.taskId, request: undefined,
    depth: (root.depth ?? 0) + depth, rootLive: root.rootLive, childCount, parentSessionId: parentKey,
    backend: row.backend, model: row.model || null, effort: row.effort || null, status: TASK_MARK[raw] ?? null,
    taskStatus: waiting ? 'waiting' : raw, live, waiting, startedAt: row.createdAt ?? null, endedAt: live || stale ? null : row.updatedAt ?? null, updatedAt: row.updatedAt ?? null,
    childId: row.sessionId ? hostChildKey(row.sessionId) : null, taskId: row.taskId, error: row.error ?? null, notification: null, routing: null,
    pendingMessages: 0, instructionRevision: 0, worktree: null,
    host: root.host, remoteSessionId: row.sessionId ?? null, hostDescendant: true, rootTaskId: root.rootTaskId ?? root.taskId,
    hostOffline, hostUntil: hostOffline ? root.hostUntil : stale ? seenAt : null, hostStale: stale,
  };
}

/** 孫の行が古くなる時刻（at）に一覧と入口の数を描き直す。近い方の 1 つだけを持つ */
function hostStaleSoon(at) {
  if (hostStaleTimer && hostStaleTimer.at <= at) return;
  clearTimeout(hostStaleTimer?.id);
  hostStaleTimer = { at, id: setTimeout(() => { hostStaleTimer = null; repaintTasks(); }, Math.max(0, at - Date.now()) + 50) };
}

/**
 * ホストに任せたタスクの詳細（docs/remote.md §4.5「経過の読み出し」）。子の会話はホストにあるので、端末のサーバーが /agent 越しに読み、
 * 手元の委譲と同じ筋（readonlyThread）で描く。読み出しは詳細を開いている間だけ（refreshDetail の読み直しに乗る）。続きは cursor から、
 * 終わったタスクは 1 回読んで止まる。読めないホスト（古い版・許可が無い）や読めなかったときも同じ筋で、端末の台帳にある分（依頼と、
 * 便りで写した結果）だけを描いて、理由やオフラインはシステムの行・活動の行で添える
 */
async function hostTaskThread(item) {
  const view = bg.view;
  const held = view.host ??= { base: 0, messages: [], sigs: [], total: 0, userCount: null, instructions: [], descendantsOmitted: 0, ok: false, lastOk: 0 };
  // 読み出しを知らない古いホストは、ready の view で先に分かる（読み出しの往復を待たずに、台帳の分だけの筋）
  const info = hostInfo(item.host.hostId);
  if (!held.ok && info?.online && info.view !== true) return ledgerThread(item, t('dialog.work.readFailed', { error: t('dialog.work.hostViewUnsupported') }));
  const args = { taskId: item.taskId, hostId: item.host.hostId };
  const cursor = held.ok ? hostViewCursor(held) : null;
  const r = await cmd('invoke', { op: 'delegation.hostView', args: cursor ? { ...args, cursor } : args }).catch(() => ({ state: 'failed' }));
  const rootId = item.hostDescendant ? item.rootTaskId : item.taskId;
  if (r.state === 'ok') {
    Object.assign(held, joinHostView(held, r), { ok: true, instructions: r.instructions ?? [], lastOk: Date.now(),
      userCount: Number.isInteger(r.userCount) ? r.userCount : null, ...(item.hostDescendant ? {} : { descendantsOmitted: r.descendantsOmitted ?? 0 }) });
    const now = Date.now();
    hostSeen.set(item.taskId, now);
    for (const d of r.descendants ?? []) if (typeof d?.taskId === 'string') hostSeen.set(d.taskId, now);
    if (hostSeen.size > 2000) hostSeen.delete(hostSeen.keys().next().value);
    const before = JSON.stringify(hostTree.get(rootId) ?? []);
    // 孫の詳細の答えは、孫自身の今の形（r.task）でその行も置き換える（終われば行の弧が止まり、読み直しも止まる）
    const rows = mergeHostTree(hostTree.get(rootId), [...(r.descendants ?? []), ...(item.hostDescendant && r.task ? [r.task] : [])], { replace: !item.hostDescendant });
    if (rows.length || hostTree.has(rootId)) hostTree.set(rootId, rows);
    // 行が変わった・走っている孫がいる（読んだ時刻が新しくなり、古い印が外れる）ときは一覧を描き直す
    const running = rows.some(hostRowRunning);
    if (running || JSON.stringify(rows) !== before) setTimeout(() => repaintTasks(), 0);
    // 根が終わっていても、孫が走っている間は根の詳細を読み直す（走っている根は running の配信で読み直す）
    clearTimeout(view.treeTimer);
    if (running && !item.live && !item.hostDescendant) view.treeTimer = setTimeout(() => { if (bg.view === view && $('workDialog').open) refreshDetail(); }, 4000);
  } else if (r.state === 'offline' && !held.ok) {
    // まだ一度も読めていないうちにオフライン（端末の再起動の後など）。台帳の分だけの筋に、走っているタスクならオフラインの活動の行（衛星の印）を付ける
    const until = r.since ?? item.hostUntil;
    return ledgerThread(item, null, { hostOffline: item.live ? { time: clockOf(until) } : null });
  } else if (r.state !== 'offline' && (!held.ok || r.state === 'unsupported' || r.state === 'denied')) {
    // 読めない（古いホスト・許可が無い・読めなかった）。台帳の分だけの筋に、読めなかった旨の 1 行
    held.ok = false;
    const why = r.state === 'unsupported' ? t('dialog.work.hostViewUnsupported') : r.state === 'denied' ? t('dialog.work.hostViewDenied') : hostViewError(r);
    return ledgerThread(item, t('dialog.work.readFailed', { error: why }));
  }
  const offline = item.live && (item.hostOffline || r.state === 'offline');
  const until = (r.state === 'offline' ? r.since : null) ?? item.hostUntil ?? held.lastOk;
  const messages = held.messages;
  const th = readonlyThread(messages, { backend: item.backend, prompt: held.base === 0 ? item.request : null, live: item.live, item, base: held.base,
    instructions: held.instructions,
    hostOffline: offline ? { time: clockOf(until) } : null, omitted: held.base > 0 ? { count: held.base, item } : null });
  // 子孫の要約は、走っているもの・新しいものから 40 件まで。省いた分は件数だけ
  if (!item.hostDescendant && held.descendantsOmitted > 0) th.querySelector('.spine').after(el('div', 'work-head omitted', t('dialog.work.hostDescendantsOmitted', { count: held.descendantsOmitted })));
  paintDetailWaitingCards(th, item, view);
  // 読み出しはできるが指示の受付位置・即時配送を名乗らない（古い）ホスト: 追加指示の見え方が旧い動きになる旨の 1 行
  if (info?.view === true && info.features?.instructionAnchor !== true) th.append(wrap(el('div', 'm sys', t('dialog.work.hostOldInstructions'))));
  if (r.state === 'failed' && held.ok) th.append(wrap(el('div', 'm sys', t('dialog.work.readFailed', { error: hostViewError(r) }))));
  if (item.error) th.append(wrap(el('div', 'm sys', item.error)));
  return th;
}

function paintDetailWaitingCards(th, item, view) {
  const rootId = item.rootTaskId ?? item.taskId;
  // 承認・質問は、依頼元の会話の中継のカードと同じカード・同じ答えの道で、ここでも答えられる（常に許可は出さない）。
  // 根の詳細にはホストの木の分すべて、孫の詳細にはその子の分だけ。ホストの画面でしか答えられない承認は知らせの 1 行。
  // 読み直しのたびに作り直さず、前の筋のカードを新しい筋へ移す（送っている途中の形を保つ・外れたカードを名簿に溜めない）
  const cards = view.detailCards ??= new Map();
  const shown = new Set();
  detailCardMode = true;
  try {
    for (const pending of state.waitingCards.values()) {
      if (item.host) {
        if (pending.remote?.taskId !== rootId) continue;
        if (item.hostDescendant && pending.remote.childSessionId !== item.remoteSessionId) continue;
      } else if (pending.sessionId !== item.childId) continue;
      shown.add(pending.id);
      if (th.querySelector(`.mw[data-key="perm:${CSS.escape(pending.id)}"]`)) continue;

      let node = cards.get(pending.id);
      if (!node) {
        const ev = pending;
        const card = ev.remote?.hostOnly ? hostOnlyCard(ev, th) : ev.kind === 'question' ? questionCard(ev, th) : permissionCard(ev, th);
        node = card?.closest('.mw') ?? null;
        if (node) cards.set(pending.id, node);
        traceWaitingDraw(ev, node, 'detail');
      }
      if (!node) continue;
      const act = th.querySelector('.mw.activity');
      if (act) act.before(node); else th.append(node);
    }
  } finally { detailCardMode = false; }
  for (const id of [...cards.keys()]) if (!shown.has(id)) cards.delete(id);
}

/** 読み出しが失敗したときの理由の 1 行。ホストの英語の文やコードはそのまま出さず、よくあるものは訳した文にする */
const HOST_VIEW_ERRORS = {
  NOT_FOUND: () => t('dialog.work.hostViewNotFound'), TOO_LARGE: () => t('dialog.work.hostViewTooLarge'),
  TIMEOUT: () => t('dialog.work.hostViewTimeout'), RATE_LIMITED: () => t('dialog.work.hostViewBusy'),
};
const hostViewError = (r) => (HOST_VIEW_ERRORS[r?.code] ?? (() => t('dialog.work.hostViewFailed')))();

/**
 * 経過を読めないホストの詳細: 端末の台帳にある分（依頼と、ホストの便りで写した結果）だけを、手元の委譲と同じ筋（readonlyThread）で描く。
 * 結果は 1 つの AI の発言として、note は読めなかった理由の 1 行（システムの行）、hostOffline は走っているタスクのオフラインの活動の行
 */
async function ledgerThread(item, note, { hostOffline = null } = {}) {
  const r = await cmd('invoke', { op: 'delegation.status', args: { taskId: item.taskId } }).catch(() => null);
  const at = Number.isFinite(r?.updatedAt) ? new Date(r.updatedAt).toISOString() : null;
  const messages = r?.result?.trim() ? [{ role: 'assistant', text: r.result, at, backend: r.backend ?? item.backend }] : [];
  const th = readonlyThread(messages, { backend: item.backend, prompt: item.request, live: item.live, item, hostOffline });
  if (note) th.append(wrap(el('div', 'm sys', note)));
  if (item.error) th.append(wrap(el('div', 'm sys', item.error)));
  return th;
}


// ---------------------------------------------------------------- 子の会話のモーダル（ADR 0319 段 6-6）
// 作業のダイアログで「委譲の子」（task）を開いたら、本文は子の役の createConversationView の実例が描く（読み直さず、出来事を流す）。
// 主の会話の本文とは別の実例（別の thread・別の取り置き）。同じ会話を主が開いている間は、主が描き、ここは何も描かない（ADR 0318）。
// ネイティブのサブエージェント・ホストに任せた子・設定 childThreadRenderer = 'reread'（URL ?childThread=reread）は、従来の読み直し（refreshDetail）のまま。
let modalChild = null;   // { view, id, owner（bg.view）, ready, instrStale, instrBusy, instrAgain }

/** 子の会話のモーダルの描き方。'live'（既定）か 'reread'（従来の読み直し）。URL の ?childThread=reread が設定より先 */
function childThreadRenderer() {
  try { if (new URLSearchParams(location.search).get('childThread') === 'reread') return 'reread'; } catch {}
  return state.prefs?.childThreadRenderer === 'reread' ? 'reread' : 'live';
}
const liveChildEligible = (item) => Boolean(item) && item.source === 'task' && item.group === 'agent' && Boolean(item.childId)
  && !item.host && !item.hostDescendant && childThreadRenderer() === 'live';

/** 実例の本文の面が描く出来事（追加の指示のまわりは除く。指示の一覧を読み直して描く） */
const MODAL_CHILD_EVENTS = new Set(['userMessage', 'userMessage.delivered', 'userMessage.dropped', 'text.delta', 'text.end', 'thinking.start', 'thinking.delta', 'tool.start', 'tool.result', 'activity',
  'taskNotice', 'channelEvent', 'interruptionNote', 'modelSwitch', 'turnResult', 'present', 'turnEnd']);

function modalChildPermission(ev) {
  const mc = modalChild;
  if (!mc || !mc.ready) return;
  const th = mc.view.thread;
  if (th.querySelector(`.mw[data-key="perm:${CSS.escape(ev.id)}"], [data-perm-id="${CSS.escape(ev.id)}"]`)) return;
  // ツールの承認は、主と同じに、走っているツールの行の中に出す（renderPermission のツール行の分岐と同じ条件・同じ手順。持ち主は子の実例）
  const lt = mc.view.liveTurn;
  const row = ev.kind !== 'question' && !ev.lazyInput && !ev.browserSite && !ev.browserHandoff && !(ev.chromeWait && ev.remote) && !ev.computerApp && !ev.settingChange && !ev.secretRequest && ev.toolUseID
    ? lt.toolCards.get(ev.toolUseID) : null;
  if (row?.isConnected && (row.classList.contains('tc-at-end') || bundleOf(row)?.live)) {
    markWaiting(row);
    lt.activity.suspend();
    traceWaitingDraw(ev, rowApprovalCard(ev, row, { activity: lt.activity }), 'detail');
    return;
  }
  const card = ev.kind === 'question' ? questionCard(ev, th) : permissionCard(ev, th);
  if (!card) return;
  const act = th.querySelector('.mw.activity');
  if (act) act.before(card.closest('.mw')); else th.append(card.closest('.mw'));
  traceWaitingDraw(ev, card, 'detail');
}

/** 追加の指示の一覧を読み直して、描いてある行の状態を替える（まとめて 1 回）。読み込みの途中なら、描き終えた後に 1 回 */
function refreshModalInstructions() {
  const mc = modalChild;
  if (!mc) return;
  if (!mc.ready) { mc.instrStale = true; return; }
  if (mc.instrBusy) { mc.instrAgain = true; return; }
  mc.instrBusy = true;
  cmd('agentTaskInstructions', { taskId: mc.owner.item.taskId })
    .then((r) => { if (modalChild === mc) mc.view.syncInstructions(r.instructions ?? []); })
    .catch(() => {})
    .finally(() => { mc.instrBusy = false; if (mc.instrAgain && modalChild === mc) { mc.instrAgain = false; refreshModalInstructions(); } });
}

/**
 * onEvent から。モーダルの子の会話の出来事なら、この実例へ流す（true で処理済み）。
 * 主が同じ会話を開いているときは主が描く（呼ぶ側が見る）。承認の覚え（state.waitingCards）は全体のまま、カードの置き場だけここで決める
 */
function routeModalChild(ev) {
  const mc = modalChild;
  if (!mc || ev.sessionId !== mc.id || state.current === mc.id) return false;
  const { view } = mc;
  if (view.isInstructionEvent(ev)) { refreshModalInstructions(); return true; }
  if (!MODAL_CHILD_EVENTS.has(ev.type)) return false;
  if (view.loads.capture(ev, mc.id)) return true;
  view.apply(ev, false);
  return true;
}

function modalChildNotes(item) {
  const mc = modalChild;
  if (!mc) return;
  const { view } = mc;
  const note = (key, text) => {
    const old = view.thread.querySelector(`:scope > .mw[data-key="${key}"]`);
    if (!text) { old?.remove(); return; }
    if (old?.textContent === text) return;
    old?.remove();
    view.place(view.wrap(el('div', 'm sys', text), key));
  };
  note('note:error', item.error || '');
  note('note:notification', item.notification === 'unknown' ? t('dialog.tasks.notificationUnknown') : '');
}

/** 同じ項目を見ている間の一覧の更新（見出し以外）。走っているか・待っているか・指示の受付が変わったら、実例に伝える */
function syncModalChildItem(item) {
  const mc = modalChild;
  if (!mc || mc.owner !== bg.view || !mc.ready) return;
  const { view } = mc;
  const was = view.childState.live;
  view.setChild({ live: item.live, waiting: item.waiting === true });
  const owner = bg.view;
  if (!item.live && was) {
    view.liveTurn.settleStrays?.();
    view.liveTurn.activity.hide();
    view.relayoutBranches();   // 稼働表示の行が消えたので、筋の終わりを最後の節に戻す
  } else if (item.live && (!view.liveTurn.activity.el?.isConnected || (item.waiting && !view.thread.querySelector('.tc-appr') && view.liveTurn.activity.text !== t('activity.waitingApproval')))) {
    view.liveTurn.activity.show(modalChildActivityText(view, item));
  }
  if (owner.instructionRevision !== item.instructionRevision || was !== item.live) { owner.instructionRevision = item.instructionRevision; refreshModalInstructions(); }
  owner.wasLive = item.live;
  modalChildNotes(item);
  paintDelegateStates(view.thread);
  tickDetailHead(item);
}

/** 実例を閉じる（項目を替える・ダイアログを閉じる・'reread' へ替えるとき）。取り置き・タイマー・描く仕事を止める。nav・toc は 1 つを使い回す */
function disposeModalChild() {
  const mc = modalChild;
  if (!mc) return;
  modalChild = null;
  mc.view.dispose();
}

function createModalChildView(item, th) {
  const childId = item.childId;
  const account = itemAccount(item);
  const modelName = (backend) => modelDisplayName(cachedVocabFor(backend, account)?.models ?? {}, item.model);
  const none = () => {};
  let view;
  view = createConversationView({
    sessionId: childId, role: 'child', log: $('workBody'), thread: th, frame: $('workBodyFrame'),
    hooks: {
      isRunning: () => view.childState.live,
      stopping: () => state.stopping.has(childId),
      behind: () => null,
      backgroundCounts: () => ({ live: 0 }),
      turnStart: () => null,
      aiMsg: (opts) => {
        const backend = opts?.backend ?? item.backend;
        const m = aiMsg({ ...opts, uuid: undefined, backend });
        if (item.model) m.querySelector('.who > span:not(.row-be)').textContent = modelName(backend);
        return m;
      },
      onActivity: none,
      stopComputer: none,
      spine: () => spine(),
      placeJunctions: () => [],
      paintDelegateStates: () => paintDelegateStates(th),
      paintCompactions: none,
      syncEdit: none,
      paintable: (p) => { const e = savedEvent(p); return p?.lazy ? { ...e, lazy: { ...p.lazy, sessionId: childId } } : e; },
      updateBranches: none,
      cmd: (command, args, opts) => cmd(command, args, opts),
      // 手前の読み足しがつながらなかったとき（historyPane.loadOlder）の読み直し。主の select(reload) と同じく、窓を読み直して描き替える
      select: (_id, opts) => (opts?.reload ? syncModalChildHistory(view, { force: true }) : undefined),
      finalizing: (on) => modalNav.finalizing?.(on),
      systemHistoryNode: (m) => systemHistoryNode(m),
      stripActions: (node) => stripActions(node),
      userMsg: (text, opts) => userMsg(text, opts),
      noteEndpointFailure: (card, result, sessionId) => noteEndpointFailure(card, result, sessionId),
      linkDelegateCard: (card, input, result, ctx) => linkDelegateCard(card, input, result, ctx),
      activeBackendId: () => item.backend ?? activeBackendId(),
      subagentToolsOf: (id) => subagentToolsOf(id),
      isBoundaryTool: (name, tools) => isBoundaryTool(name, tools),
      setUuid: none,   // 子の行は data-uuid を持たない（主の発言の分岐・検索が拾わない）。検索の飛び先は data-hit-uuid
      isEditing: () => false,
      // 送った発言の吹き出しの下（送信待ち・保留・結果不明・送れなかった）。主と同じ描きで、［編集］は入力欄へ戻す
      outbox: () => outboxes.get(childId) ?? [],
      messageAction: (messageId, action) => cmd('messageAction', { sessionId: childId, messageId, action }),
      editQueued: (queued) => workComposer.editQueued(queued),
      paintOutbox: () => { if (workComposer?.childId === childId) workComposer.paintOutbox(); },
      onEvent: (ev, replay) => {
        if (modalChild?.view !== view) return;
        if (view.isInstructionEvent(ev)) { if (replay) modalChild.instrStale = true; return; }
        if (MODAL_CHILD_EVENTS.has(ev.type)) view.apply(ev, replay);
      },
      batchPaint: (fn) => batchToolMeasurements(() => batchTerminalUpdates(() => batchToolUpdates(() => view.liveTurn.runningTools.batch(fn)))),
      userRaw: (m) => userRaw(m),
      paintUser: (m, text, presents) => paintUser(m, text, presents),
      paintUserTools: (m) => paintUserTools(m),
      markSentBy: (m, sentBy) => markSentBy(m, sentBy),
      markSentLate: (m, at, planned) => markSentLate(m, at, planned),
      hhmm: (at) => hhmm(at),
      taskNoticeNode: (text, at) => taskNoticeNode(text, at),
      paintInterruptLine: none,
      turnFailedRow: (ev) => turnFailedRow(ev),
      syncHistory: () => { void syncModalChildHistory(view); },
      currentSession: () => childId,
      isBusy: () => false,
      isLoadingSession: () => false,
      backendVocab: (backend, acct = '') => cachedVocabFor(backend, acct || account),
    },
  });
  return view;
}

/** 子の実例の稼働表示の文言。ツールの行の中に承認が出ていれば、主と同じにその行が待ちを語り、稼働表示は走っているままの文言（承認の札が別の行のときだけ「承認を待っている」） */
function modalChildActivityText(view, item) {
  if (item.waiting && !view.thread.querySelector('.tc-appr')) return t('activity.waitingApproval');
  return view.liveTurn.activity.text || ACTIVITY_LABEL.running;
}

/** 描き終えた子の実例の仕上げ: 承認待ち・通知・稼働表示・委譲カードの状態。開いた直後と、ターンの終わりの読み直しで同じ手順 */
function settleModalChild(mc, data) {
  const { view, id } = mc, item = mc.owner.item, th = view.thread;
  // 子が承認を待っていれば、ここで答えられる（子の会話へ移らなくてよい）。同じ承認は依頼元の会話にも中継されている
  for (const ev of state.waitingCards.values()) if (ev.sessionId === id) modalChildPermission(ev);
  modalChildNotes(item);
  const cur = bg.view.item;
  view.setChild({ live: cur.live, waiting: cur.waiting === true });
  if (cur.live && !view.liveTurn.activity.el?.isConnected) view.liveTurn.activity.show(modalChildActivityText(view, cur));
  if (!th.querySelector(':scope > .mw') && !cur.live) th.append(el('div', 'work-head', t('dialog.work.noMessages')));
  paintDelegateStates(th);
  tickDetailHead(cur);
  return cur;
}

/**
 * ターンの終わりに、子の実例の履歴を保存された履歴から描き直す（主の syncHistory と同じ時機。ライブで描いた行を履歴の並びに揃える）。
 * 走っている間に開いた窓・ライブで描いた行（data-key が live:）があるときだけ。静かな読み直し（今の位置を保つ）で、
 * 読み込みの間に届いた出来事は loads が取り置いて流し直す。重なって呼ばれたら 1 回だけやり直す
 */
async function syncModalChildHistory(view, { force = false } = {}) {
  const mc = modalChild;
  if (!mc || mc.view !== view || !mc.ready) return;
  if (mc.syncing) { mc.syncAgain = true; if (force) mc.syncForce = true; return; }
  const th = view.thread;
  if (!force && !view.historyPane.messages.some(m => m?.live) && !th.querySelector(':scope > .mw[data-key^="live:"]')) return;
  mc.syncing = true;
  const id = mc.id;
  const alive = () => modalChild === mc && bg.view === mc.owner && $('workDialog').open;
  try {
    const load = view.loads.begin(id);
    view.displayLoad = load;
    // 主の静かな読み直し（loadAndPaint）と同じ読み方: 今持っている窓の続きだけを頼み（差分。ADR 0062）、大きい返事は WS の外で受ける（bulk。ADR 0179）。
    // 返事は出来事より後に届くが、読み込み（load）を頼む前に始めてあるので、その間の出来事は取り置かれ、streamSeq で流し直される（順序は保たれる）。
    // 描く行は残さず全部描き直す（retainPlan の items は子の項目＝追加の指示・依頼を含まない並びなので、子の筋の添字と合わない）
    const pane = view.historyPane;
    const prev = pane.messages.length ? { messages: pane.messages, presents: pane.presents, base: pane.base, presentBase: pane.presentBase } : null;
    const data = await loadHistory({ sessionId: id, live: true }, prev, { window: true, bulk: true });
    if (!alive() || view.displayLoad !== load) return;
    view.adopt(data);
    const res = await view.paint(data, { id, load, quiet: true });
    if (!res || !alive()) return;
    view.finish(res, { quiet: true });
    noteShown(id, data?.shownAt);
    settleModalChild(mc, data);
    if (load.syncHistory) mc.syncAgain = true;   // 流し直しの間にターンが終わった（主の loadAndPaint の後と同じ。下の finally がもう 1 回読む）
    modalToc.refresh();   // 筋が作り直されたので、会話内検索の印を待たずに付け直す（開いていれば。debounce の間だけ印が消えるのを避ける）
  } catch { /* 読み直しが切れただけなら今の表示を残す */ }
  finally {
    mc.syncing = false;
    const syncForce = mc.syncForce === true;
    mc.syncForce = false;
    if (mc.syncAgain && alive()) { mc.syncAgain = false; void syncModalChildHistory(view, { force: syncForce }); }
  }
}

/** 子の会話を実例で開く。順序は、見張り（watch）→ 末尾の窓の読み込み → 取り置いた出来事の流し直し */
async function openLiveChild(owner) {
  const item = owner.item;
  const body = $('workBody');
  const id = item.childId;
  disposeModalChild();
  const th = el('div', 'thread bg-thread live-child');   // live-child: 画面外の行を省く（style.css の content-visibility）。実寸の確定は historyPane の担当で、読むだけの筋（readonlyThread）には付けない
  th.append(svgEl('svg', { class: 'spine', 'aria-hidden': 'true' }));   // 線は layoutBranchSpine が引く（主と同じ筋）
  const loading = el('div', 'work-head', t('dialog.work.loading'));
  body.replaceChildren(th, loading);
  modalToc.reset();
  body.dataset.sessionId = id;
  body.dataset.paneKind = 'task';
  syncModalWatch();
  const view = createModalChildView(item, th);
  const mc = modalChild = { view, id, owner, ready: false, instrStale: false, instrBusy: false, instrAgain: false };
  owner.liveChild = true;
  shownUpTo.delete(id);
  view.setChild({ backend: item.backend, live: item.live, steer: capsOf(item.backend)?.steer !== false, prompt: item.request, waiting: item.waiting === true });
  const load = view.loads.begin(id);
  view.displayLoad = load;
  const alive = () => modalChild === mc && bg.view === owner && $('workDialog').open;
  try {
    const [data, instr] = await Promise.all([
      loadHistory({ sessionId: id, live: true }, null, { window: true, bulk: true }),   // 主の openConversation と同じく大きい返事は WS の外（bulk）で受ける
      cmd('agentTaskInstructions', { taskId: item.taskId }),
    ]);
    if (!alive()) return;
    view.setInstructions(instr.instructions ?? []);
    view.adopt(data);
    workComposer?.offerDraft(id, data.draft);
    if (data.contextWindow) { childContext.set(id, data.contextWindow); syncWorkContext(); }
    loading.remove();
    const res = await view.paint(data, { id, load });
    if (!res || !alive()) return;
    view.finish(res, {});
    noteShown(id, data?.shownAt);
    mc.ready = true;
    owner.lastReadMs = 0;
    owner.wasLive = item.live;
    owner.instructionRevision = item.instructionRevision;
    settleModalChild(mc, data);
    if (load.syncHistory) void syncModalChildHistory(view);   // 読み込みの間にターンが終わっていた（主の loadAndPaint の後と同じ）
    if (mc.instrStale) { mc.instrStale = false; refreshModalInstructions(); }
  } catch (e) {
    if (alive()) { loading.remove(); body.replaceChildren(el('div', 'work-head', t('dialog.work.readFailed', { error: e.message }))); }
  } finally {
    flushDetailSettled(owner);
  }
}

async function taskThread(item) {
  if (item.host) return hostTaskThread(item);
  const view = bg.view;
  // 出来事の見張りは読み込みより先に送る（同じ WebSocket なので順に届く）。読み込みの間に子が出した出来事を落とさず、読み込みの後に追いかけられる
  $('workBody').dataset.sessionId = item.childId;
  $('workBody').dataset.paneKind = 'task';
  syncModalWatch();
  const [data, instructionData] = await Promise.all([
    cmd('loadSession', { sessionId: item.childId, live: true }), cmd('agentTaskInstructions', { taskId: item.taskId }),
  ]);
  workComposer?.offerDraft(item.childId, data.draft);
  if (data.contextWindow) { childContext.set(item.childId, data.contextWindow); syncWorkContext(); }
  const live = streamMessages(data.stream?.events, { backend: item.backend, model: item.model, initialMessageId: data.initialMessageId });
  const messages = [...(data.messages ?? []), ...live.messages];
  const th = readonlyThread(messages, { presents: [...(data.presents ?? []), ...live.presents], backend: item.backend, prompt: item.request, live: item.live, item,
    sessionId: item.childId, instructions: instructionData.instructions ?? [] });
  // 子が承認を待っていれば、ここで答えられる（子の会話へ移らなくてよい）。同じ承認は依頼元の会話にも中継されている
  if (view === bg.view) paintDetailWaitingCards(th, item, view);
  if (item.error) th.append(wrap(el('div', 'm sys', item.error)));
  if (item.notification === 'unknown') th.append(wrap(el('div', 'm sys', t('dialog.tasks.notificationUnknown'))));
  return th;
}

/**
 * 読むだけの筋。メインパネルの paintHistory と同じ部品（wrap・userMsg・aiMsg・考えた内容・ツールカード・画像）で、描く先だけを変える。
 * 発言のメニューは本体と同じ部品（⋯・右クリック・コピー）で、分岐・編集・再送は出さない（この会話の発言ではない。項目は CHILD_MENU が絞る）。走っている子は末尾に稼働表示（弧だけ）を置く。
 * 依頼元（親）は「あなた」と同じ扱いで、最初の「依頼」も追加の指示も自分の発言と同じ部品（Markdown・吹き出し・畳み方・時刻）で描き、
 * 発言者の語だけ「依頼」「追加の指示」にする。まだ子に渡っていない追加の指示は、差し込み待ち（sending）ならメインパネルの作業中の送信と同じ状態の行、
 * 待機（queued。途中送信できない子）なら末尾に時計の印、届かず終わったもの（dropped）は弱い字（ADR 0067。docs/design-system.md「バックグラウンド」）
 */
function readonlyThread(messages, { presents = [], backend, prompt = null, live = false, item, instructions = [], sessionId = null, hostOffline = null, omitted = null, base = 0 } = {}) {
  // 指示の行はツール呼び出しのまとまりを作る前に差し込む（まとまりの途中の受付位置にも置けるように）
  messages = mergeToolTurns(injectTaskInstructions(instructions, messages));
  const th = el('div', 'thread bg-thread');
  const spine = svgEl('svg', { class: 'spine spine-static', 'aria-hidden': 'true' });
  spine.append(svgEl('line', { x1: 20, y1: 0, x2: 20, y2: '100%' }));
  th.append(spine);
  // ホストの子の長い会話は末尾だけ運ぶ。省いた分は先頭に 1 行（デスクトップ版は「ホストで開く」で全文へ）
  if (omitted) {
    const note = el('div', 'work-head omitted', t('dialog.work.hostOmitted', { count: omitted.count }));
    if (window.plyDesktop?.openRemoteSession && !window.plyRemote && omitted.item?.remoteSessionId) {
      const open = el('button', 'btn btn-quiet', t('dialog.work.openOnHost'));
      open.type = 'button';
      open.onclick = () => openOnHost(omitted.item);
      note.append(open);
    }
    th.append(note);
  }
  const put = (node, key) => { const w = wrap(node, key); th.append(w); return w; };
  const parentMsg = (text, at, word) => {
    const m = userMsg(text, { at });
    m.querySelector('.who > span').textContent = word;
    return m;
  };
  const requestNode = (text, at) => parentMsg(text, at, t('dialog.work.request'));
  const followUp = (text, at) => parentMsg(text, at, t('dialog.work.instruction'));
  // 人が子の会話へ直接送った発言は「あなた」（ADR 0317）。親の AI の追加の指示と見分ける。印は送った時に記録する（履歴は sentByHuman）
  const youNode = (text, at) => parentMsg(text, at, t('chat.message.you'));
  // 人が Chrome を戻した後の「続けてください」（ADR 0355）。人の発言とも依頼元の指示とも分ける
  const handoffNode = (text, at) => parentMsg(text, at, t('dialog.work.handoffContinue'));
  const resumeNode = (text, at) => parentMsg(text, at, t('dialog.work.resumeContinue'));
  const pendingNode = (instruction) => {
    const m = followUp(instruction.text, instruction.at);
    m.dataset.instructionId = instruction.id;
    if (instruction.state === 'sending') {
      const status = el('div', 'outbox-status outbox-status-mark');
      status.append(runMark(t('chat.delivery.notYet')), t('chat.delivery.pending'));
      m.append(status);
    } else if (instruction.state === 'dropped') {
      m.append(el('div', 'outbox-status', t('dialog.work.instructionDropped')));
    } else if (instruction.state === 'delivered') {
      // 届いた分は何も付けない（発言そのものが配送の記録。待機の印は付けない）
    } else {
      // 待機中。字の代わりに、発言者の行の静止した時計の印（title・読み上げ名）
      m.classList.add('queued');
      const clock = el('span', 'who-queued');
      clock.setAttribute('role', 'img');
      clock.title = t('dialog.work.instructionQueued');
      clock.setAttribute('aria-label', t('dialog.work.instructionQueued'));
      clock.append(clockIcon());
      m.querySelector('.who > span').after(clock);
      // 途中で渡せない子（antigravity など）・設定の変更と一緒に積んだ指示は、今の作業が終わるまで届かない。印だけでなく字で書き添える
      if (waitsForNextTurn(instruction, { live, steer: capsOf(backend)?.steer !== false })) m.append(el('div', 'outbox-status', t('dialog.work.instructionNextTurn')));
    }
    const w = wrap(m, `instruction:${instruction.id}`);
    if (instruction.state !== 'sending') w.classList.remove('node');
    return w;
  };
  let last = null, prevRole = null;
  if (prompt && messages[0]?.role !== 'user') { last = put(requestNode(prompt, messages[0]?.at), 'request'); prevRole = 'user'; }
  const refs = presents.map(p => p.reference);
  // 追加指示の行は、受け付けた位置（出来事・錨・受付時刻）に置く。配送中・待機・届かなかった分も同じ行で状態だけ変わる
  for (const it of buildItems(messages, presents)) {
    // worktree の印の行は、押して開く先（今の会話の右パネル）が読んでいる子の会話ではないので、読むだけの筋には出さない
    // （古い保存分の kind: 'git' は buildItems が既に省く。ADR 0354）
    if (it.kind === 'present' && (it.p.kind === 'git' || it.p.kind === 'worktree')) continue;
    if (it.kind === 'present') { last = put(renderPresent(savedEvent(it.p)), `p:${it.pi}`); continue; }
    if (it.m?.role === 'instruction') {
      last = pendingNode(it.m.instruction);
      th.append(last);
      prevRole = 'user';
      continue;
    }
    const { node, role } = historyRow(it.m, { cont: prevRole === 'assistant', refs, prev: last, readonly: true, backend, account: itemAccount(item), sessionId,
      // 古い分を省いた筋（base > 0）の最初の発言は会話の途中。依頼ではなく追加の指示として描く
      user: (m) => (it.mi === 0 && !base ? requestNode : m.sentByHuman ? youNode : m.sentByHandoff ? handoffNode : m.sentByResume ? resumeNode : followUp)(m.text, m.at) });
    prevRole = role;
    if (node) last = put(node, `m:${it.mi}`);
  }
  if (live) {
    const act = el('div', 'm activity');
    if (hostOffline) act.append(el('span', 'txt', t('dialog.work.hostOfflineThread')), el('span', 'el', hostOffline.time ? t('dialog.work.hostOfflineCatchUp', { time: hostOffline.time }) : t('dialog.work.hostOfflineCatchUpNoTime')));
    else if (item?.waiting) act.append(el('span', 'txt', t('activity.waitingApproval')));
    put(act, 'activity');
    const tip = el('span', 'activity-tip');
    const mark = hostOffline ? satMark(1, t('dialog.work.hostOfflineMark')) : runMark(t('activity.turnRunning'));
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', hostOffline ? t('dialog.work.hostOfflineMark') : t('activity.turnRunning'));
    tip.append(mark);
    act.prepend(tip);
  }
  if (th.childElementCount === 1) th.append(el('div', 'work-head', t('dialog.work.noMessages')));
  return th;
}

/** 裏のコマンドの詳細。表示中は定期的に出力を取り直す。 */
async function paintCommandDetail(view) {
  const body = $('workBody');
  const { task, entry } = view.item;
  if (!view.nodes) {
    const status = el('div', 'work-head');
    status.setAttribute('role', 'status');
    const cwd = el('div', 'work-location');
    const output = terminalView();
    output.setAttribute('aria-label', t('dialog.work.outputLabel'));
    view.nodes = { status, cwd, output };
    body.replaceChildren(status, cwd, output);
  }
  const { status, cwd, output } = view.nodes;
  const canRead = (entry.capabilities ?? capsOf(entry.backend)).backgroundDetails;
  const live = backgroundHere().some(x => x.entry.sessionId === entry.sessionId && x.task.id === task.id);
  const data = canRead
    ? await cmd('loadBackground', { sessionId: entry.sessionId, taskId: task.id })
    : { task: live ? { ...task, output: null } : null };
  if (bg.view !== view) return;
  if (!data.task) {
    view.item.live = false;
    view.item.status = 'completed';
    paintDetailHead(view.item);
    status.textContent = t('dialog.work.ended');
    updateTerminal(output, { ...view.terminal, running: false, note: t('dialog.work.ended') });
    for (const b of $('workHead').querySelectorAll('.work-stop')) b.disabled = true;
    return;
  }
  const got = data.task;
  if (got.status === 'completed') {
    Object.assign(view.item, { live: false, status: got.stopped ? 'stopped' : got.failed || got.exitCode ? 'failed' : 'completed', endedAt: got.endedAt });
    paintDetailHead(view.item);
  }
  status.textContent = [(got.status === 'completed' ? t('dialog.work.ended') : t('dialog.work.live')), ...(got.startedAtMs ? [t('dialog.work.startedAt', { time: fmt.dateTime(got.startedAtMs) })] : []),
    ...(got.outputTruncated ? [got.outputTotalBytes != null ? t('dialog.work.truncatedOf', { size: formatBytes(got.outputTotalBytes) }) : t('dialog.work.truncated')] : [])].join(' · ');
  if (got.status === 'completed') for (const b of $('workHead').querySelectorAll('.work-stop')) b.disabled = true;
  const command = got.command || got.label || task.label || task.id;
  cwd.textContent = got.cwd ? t('dialog.work.cwd', { cwd: got.cwd }) : '';
  view.terminal = { command, output: got.output ?? '', running: got.status !== 'completed' && got.output !== null,
    exitCode: got.exitCode ?? null, note: got.output === null ? t('dialog.work.outputUnsupported') : got.stopped ? t('dialog.work.state.stopped') : '' };
  updateTerminal(output, view.terminal);
}

function backgroundStopButton(sessionId, task) {
  const button = el('button', 'btn btn-quiet work-stop', t('dialog.work.stop'));
  button.type = 'button';
  button.setAttribute('aria-label', t('dialog.work.stopLabel', { name: task.label || task.id }));
  button.onclick = () => stopBackground(button, sessionId, task);
  return button;
}

/**
 * 裏の作業を 1 本止める。
 * 消えたかどうかはサーバが codex に数え直させて `running` で配るので、**先回りして消さない**
 * （止めたつもりで生きている端末の印を落とす方が、消え遅れるより悪い）。
 */
async function stopBackground(button, sessionId, task) {
  button.disabled = true;
  button.textContent = t("dialog.work.stopping");
  try {
    const result = await cmd("stopBackground", { sessionId, taskId: task.id });
    if (result.stopped === false) throw new Error(t('dialog.work.stopUnconfirmed'));
    button.textContent = t('dialog.work.stopRequested');
    if (bg.view) { bg.view.at = 0; await refreshDetail(); }
  } catch (e) {
    button.textContent = t("dialog.work.stopAgain");
    button.disabled = false;
    detailNote(t("dialog.work.stopFailed", { error: e.message }));
  }
}

// ---- 会話の中の委譲のカードから開く

const isDelegateTool = isPlyDelegateToolName;

const GO_PATH = 'M9 5h10v10M19 5L6 18';
function clockIcon() {
  const svg = svgEl('svg', { class: 'i', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.append(svgEl('circle', { cx: 12, cy: 12, r: 8 }), svgEl('path', { d: 'M12 8v4.5l3 2' }));
  return svg;
}

/**
 * 子の会話へ移る矢印のボタン。押せる要素を入れ子にしないため、開閉の行（summary）の中には置かず、行の外に重ねる。
 * 位置は「値の列」のすぐ左。値の列の幅は watchValueWidth が --res-w に入れる（web/tools.css）
 */
function goButton(label, onclick) {
  const b = el('button', 'btn btn-icon tc-go');
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(icon(GO_PATH));
  b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); onclick(b); };
  return b;
}
const valueWidths = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const host = target.closest('.tc, .task-notice');
    if (!host?.isConnected) { valueWidths.unobserve(target); continue; }
    // 値の列のすぐ右に時刻ボタン（.tc-time）が居るときは、その分も矢印の位置に含める
    const timeW = host.querySelector('.tc-line > .tc-time')?.getBoundingClientRect?.().width ?? 0;
    host.style.setProperty('--res-w', `${target.getBoundingClientRect().width + timeW}px`);
  }
}) : null;
/** 行の右端の値の列（.tc-res / .tn-res）の幅を、重ねた矢印の位置のために宿主へ伝える */
const watchValueWidth = (res) => valueWidths?.observe(res);

/**
 * 委譲のカードに、子の会話へ移る矢印を足す。押すとバックグラウンドのダイアログでその子を選んだ状態になる。
 * Pleiad タスクは結果（taskId）が届いてから押せるようにする。メインの会話のカードだけに付ける
 */
function linkDelegateCard(card, input = null, result = null, ctx = null) {
  if (card && ctx) cardCtx.set(card, ctx);   // Channels のスレッドのカード: どの範囲・会話・エージェントの子か（無ければ今開いている会話）
  const name = card?.dataset.tool;
  // 一覧の見出しに使う依頼の一行（結果が後から届くカードは、始まったときに覚えた分を使う）
  const said = input?.description || input?.task || (typeof input?.prompt === 'string' ? input.prompt.split(/\r?\n/).find(Boolean) : '');
  if (said && card) card.dataset.bgTitle = String(said).slice(0, 120);
  // ply_delegate の見出しの主役は依頼の題（無ければ依頼の 1 行目）。バックグラウンドの一覧と同じ語
  if (name && isDelegateTool(name) && input) retitleDelegate(card, input.title || said);
  if (!name) return;
  if (isDelegateTool(name)) {
    const id = delegateTaskId(result);
    if (!id) { decorateFailedDelegate(card, result); return; }
    if (card.dataset.taskId && card.dataset.taskId !== id) {
      // 結果を読み直したら、前のタスクの内訳や操作を残さない。
      for (const node of card.querySelectorAll('.rt-target-logo, .host-mark, .rt-request, .rt-where, .rt-detail, .wt-delegate')) node.remove();
      for (const key of ['routed', 'routeSig', 'hostId', 'dstate']) delete card.dataset[key];
      cardRouting.delete(card);
      const res = card.querySelector('.tc-res');
      if (res) delete res.dataset.sig;
    }
    card.dataset.taskId = id;
    // 振り分けの記録。ply_delegate の結果（JSON）にある。タスクの一覧（running）にあればそちらを使う
    const routing = delegateResult(result)?.routing;
    if (routing) cardRouting.set(card, routing);
  } else if (card.querySelector(':scope > .tc-go') || !subagentToolsOf(ctx?.backend ?? activeBackendId()).has(name) || !card.dataset.id || capsOf(ctx?.backend ?? activeBackendId()).subagents === false) return;
  card.classList.add('tc-delegate');
  if (!card.querySelector(':scope > .tc-go')) card.append(goButton(t('timeline.delegate.openChild'), (b) => openFromCard(card, b)));
  const res = card.querySelector('.tc-res');
  if (res) watchValueWidth(res);
  if (card.dataset.taskId) {
    if (result && card.parentElement) paintDelegateCardsIn(card.parentElement, cardCtx.get(card)?.scope ?? null);
    else decorateDelegateCard(card);
  }
}

/** ply_delegate の 1 行目: サーバー名とツール名・入力の要約を、依頼の題に替える */
function retitleDelegate(card, title) {
  const head = card.querySelector('.tc-head');
  const main = head?.querySelector('.tc-main');
  const text = String(title ?? '').trim();
  if (!main || !text || card.dataset.retitled) return;
  head.querySelector('.tc-server')?.remove();
  head.querySelector('.tc-note')?.remove();
  main.className = 'tc-main tc-text';
  main.textContent = text;
  main.title = text;
  card.dataset.retitled = '1';
}

// ---- 委譲カードの振り分けの理由（docs/design-system.md「委譲カード」）
// 閉じたカードは 1 行（「委譲・ロゴ・題 …… 状態の印・経過」）。ロゴは委譲先。開くと「依頼」「委譲先」（自動・種類・難しさ → 行き先、飛ばした候補）と
// 内訳（web/delegation-routing-view.mjs）、入力・出力の JSON は折りたたみの奥。自動で選んだときだけ「自動」の印・判定・候補・やり直し（固定の委譲には持ち込まない）

/** カード -> 結果から読んだ routing（タスクの一覧から外れていても出せるように） */
const cardRouting = new WeakMap();
function missingVocabTargets(list) {
  const seen = new Map();
  for (const item of list) {
    const backend = item?.backend;
    if (!backend) continue;
    const account = item.account ?? '';
    const k = JSON.stringify([backend, account]);
    if (!seen.has(k) && !cachedVocabFor(backend, account, { exact: true })) seen.set(k, [backend, account]);
  }
  return [...seen.values()];
}
const routingNames = {
  backend: (id) => fallbackName('backend', id, labelOf(id)),
  model: (backend, model, account = '') => (model ? fallbackName('model', backend, modelDisplayName(cachedVocabFor(backend, account)?.models ?? {}, model)) : ''),
};
function routingLogo(backend) { return backendLogo(backend, routingNames.backend(backend)); }
/** カードの入力・出力の JSON（ツールカードの .tc-input / .tc-output の文字）。読めなければ null */
function cardJson(card, selector) {
  const text = card.querySelector(`${selector} pre`)?.textContent ?? '';
  if (!text.trim().startsWith('{')) return null;
  try { return JSON.parse(text); } catch { return null; }
}
/** routing の無い古いタスクでも、依頼元が委譲先を書いていれば固定の委譲として見せる */
function inputRouting(card) {
  const input = cardJson(card, '.tc-input');
  if (typeof input?.backend !== 'string' || !input.backend) return null;
  return { mode: 'pinned', kind: input.kind ?? '', target: { backend: input.backend, model: input.model ?? null } };
}
/** 固定の委譲の内訳（承認モード・作業場所）。ply_delegate の返り値から、無ければタスクの一覧から */
function pinnedFacts(card, routing) {
  const result = cardJson(card, '.tc-output') ?? {};
  const task = taskById(card.dataset.taskId) ?? {};
  // 依頼元が子の設定を替えたら（ADR 0134）、ply_delegate の返り値は前の委譲先のもの。タスクの記録の今の mode を使う
  const mode = (routing.changed ? task.mode ?? result.mode : result.mode ?? task.mode) ?? '';
  // worktree の子は、パスの代わりに「作業場所」の行（ブランチ付き。paintDelegateWorkspace）が出る
  return { names: routingNames, mode: mode ? cachedVocabFor(routing.target.backend, routing.target.account ?? task.account ?? '')?.modes?.[mode]?.label ?? mode : '', cwd: task.worktree ? '' : result.cwd ?? task.cwd ?? '',
    compaction: task.compaction ?? null };
}
function delegateDetail(card, routing) {
  // 子の自動圧縮の閾値と内訳（タスクの記録の compaction。最後に走った子のターンの分。ADR 0166）
  return isAutoRouting(routing)
    ? routingDetail(routing, { names: routingNames, logo: routingLogo, onRetry: (root, button) => toggleRetry(card, root, button),
      compaction: taskById(card.dataset.taskId)?.compaction ?? null })
    : pinnedDetail(routing, { ...pinnedFacts(card, routing), onRetry: (root, button) => toggleRetry(card, root, button) });
}
const foldLabels = () => ({ open: t('dialog.work.showFull'), close: t('dialog.work.collapse') });
/** 開いた内訳の先頭の「依頼」。4 行で畳み、はみ出すときだけシェブロン（自分の長い発言・バックグラウンドの詳細と同じ部品。web/fold.mjs） */
function delegateRequest(card) {
  const task = cardJson(card, '.tc-input')?.task;
  if (typeof task !== 'string' || !task.trim()) return null;
  const box = el('div', 'rt-request');
  const text = el('div', 'rt-request-text');
  text.innerHTML = plainTextHtml(task.trim(), { paths: false });   // 字は書いたとおり。URL だけリンクにする
  box.append(el('div', 'rt-request-label', t('dialog.work.request')), text);
  // 閉じたカードでは高さが取れないので、開いて見えるようになってから測る（mountFold の measure）
  mountFold(box, text, { measure: true, labels: foldLabels() });
  return box;
}
/** 入力・出力の JSON は「入力」の面の折りたたみの奥へ（消さずに残す）。結果の読み直しもこの中に入る（render.mjs の applyToolResult）。
   ツールカードは主面⇄入力のタブ構造になったので、折りたたみは .tc-pane-input の中。既にあれば足さない */
function foldDelegateJson(card) {
  const body = card.querySelector('.tc-details-body');
  if (!body || body.querySelector('.tc-json')) return;
  const fold = el('details', 'tc-fold tc-json');
  const summary = el('summary', null, t('routing.detail.json'));
  const inner = el('div', 'tc-json-body');
  inner.append(...[...body.children].filter(n => n.matches('.tc-section-label, .tc-input, .tc-out')));
  fold.append(summary, inner);
  body.append(fold);
}
function decorateDelegateCard(card) {
  const taskId = card.dataset.taskId;
  const routing = taskById(taskId)?.routing ?? cardRouting.get(card) ?? inputRouting(card);
  if (!routing?.target || card.dataset.routed) return;
  card.dataset.routed = '1';
  const auto = isAutoRouting(routing);
  // モデル・承認モードの表示名は語彙から。まだ無ければ取りに行き、届いたら理由の行を書き直す
  const missing = missingVocabTargets([routing.target, ...(routing.skipped ?? []).map(s => splitCandidate(s.candidate))]);
  for (const [b, acct] of missing) loadVocab(b, acct, taskById(taskId)?.cwd ?? '').then(() => { if (card.dataset.taskId === taskId) paintRouteLine(card, routing); }).catch(() => {});
  const head = card.querySelector('.tc-head');
  const label = head.querySelector('.tc-label');
  label.textContent = t('timeline.tool.label.delegate');
  // ロゴは題の前（カード・バックグラウンドの一覧の行・完了通知でそろえる）。名前は title と、行の読み上げ名（paintDelegateStates）が持つ
  const logo = routingLogo(routing.target.backend);
  logo.setAttribute('aria-hidden', 'true');
  logo.classList.add('rt-target-logo');
  label.after(logo);
  // ホストに任せたタスク: 題の前に ⇄ ホスト名（ホストがオフラインなら中抜き）。ホストの内訳の専用の行は作らない（固定の内訳のまま）
  const hostRow = taskById(taskId)?.host;
  if (hostRow) { logo.after(hostMark(hostRow)); card.dataset.hostId = hostRow.hostId; }
  card.dataset.routeSig = routeSig(routing);
  // 委譲先の行（自動の印・種類・難しさ → 行き先・飛ばした候補）は開いた中へ
  const route = el('span', 'rt-route');
  if (auto) {
    const mark = el('span', 'tc-auto', t('routing.auto'));
    mark.title = t('routing.autoTitle');
    route.append(mark);
  }
  const routeLogo = routingLogo(routing.target.backend);
  routeLogo.setAttribute('aria-hidden', 'true');
  routeLogo.classList.add('rt-target-logo');
  route.append(routeLogo, el('span', 'rt-route-text'));
  const where = el('div', 'rt-where');
  where.append(el('div', 'rt-request-label', t('routing.detail.target')), route);
  foldDelegateJson(card);
  const request = delegateRequest(card);
  // 委譲の中身（依頼・委譲先・内訳）は主タブの面へ。タブの外に置くと「結果」タブが空の面になる
  (card.querySelector('.tc-pane-main') ?? card.querySelector('.tc-details-body'))?.prepend(...(request ? [request] : []), where, delegateDetail(card, routing));
  paintRouteLine(card, routing);
  paintRetried(card);
  // 開いたとき、子の作業場所（worktree のブランチ）の行を出す。「変更」の行（ADR 0085 の決定 6）は ADR 0354 でやめた
  const shell = card.querySelector('.tc-details');
  if (shell && !shell.dataset.gitHook) {
    shell.dataset.gitHook = '1';
    shell.addEventListener('toggle', () => { if (shell.open) paintDelegateWorkspace(card); });
    if (shell.open) paintDelegateWorkspace(card);
  } else if (shell?.open) paintDelegateWorkspace(card);
}
/** 委譲カードの「作業場所」の行（worktree のとき。ブランチと「worktree」。ADR 0089）。開いたときに出す */
function paintDelegateWorkspace(card) {
  const task = taskById(card.dataset.taskId);
  card.querySelector('.wt-delegate')?.remove();
  if (!task?.worktree) return;
  const row = el('div', 'wt-delegate');
  const value = el('div', 'wt-delegate-value');
  const ic = el('span', 'wt-ic');
  ic.innerHTML = branchIcon;
  value.append(ic, el('span', null, t('worktree.label')), el('code', null, task.worktree.branch));
  value.title = task.worktree.path;
  row.append(el('div', 'wt-delegate-label', t('routing.detail.cwd')), value);
  card.querySelector('.rt-where')?.after(row);
}
/**
 * 自動の振り分けで使える委譲先が無かったカード（タスクはできていない）。見出しを成功と同じ「委譲 · 自動 · 種類・難しさ →」にして
 * 行き先の代わりに「使える委譲先がありません」、開かなくても見える位置に理由ごとの行と直す場所への入口、候補ごとの一覧は折りたたむ。
 * エージェント向けのエラー文（内部の理由のコード）は、開いた中の「入力・出力（JSON）」の折りたたみの奥に残す（docs/design-system.md「委譲カード」）
 */
function decorateFailedDelegate(card, result) {
  if (!result || card.dataset.routed || !(result.isError ?? result.is_error)) return;
  const failure = parseRoutingFailure(typeof result === 'string' ? result : result.text);
  if (!failure) return;
  card.dataset.routed = '1';
  card.classList.add('tc-route-failed');
  const head = card.querySelector('.tc-head');
  const label = head.querySelector('.tc-label');
  label.textContent = t('timeline.tool.label.delegate');
  const auto = el('span', 'tc-auto', t('routing.auto'));
  auto.title = t('routing.autoTitle');
  const line = el('span', 'tc-route');
  const text = el('span', 'tc-route-text', t('routing.line.head', { kind: kindText(failure.kind), difficulty: difficultyText(failure.difficulty), target: t('routing.failure.none') }));
  line.title = text.textContent;
  line.append(auto, text);
  head.append(line);
  // 入力と返り値（エージェント向けのエラー文）は、成功・固定のカードと同じ「入力・出力（JSON）」の折りたたみの奥へ
  foldDelegateJson(card);
  const open = (reason) => {
    if (reason === 'unavailable') return { label: t('routing.failure.openAgents'), run: () => { if ($('onboardingDialog').open) $('onboardingDialog').close(); onboarding.open('setup'); } };
    if (reason === 'model_unknown' || reason === 'model_rejected') return { label: t('routing.failure.openDelegation'), run: () => { onboarding.open('delegation'); $('delegationTab').click(); } };
    if (['quota_full', 'quota_high', 'pace_high', 'pace_unknown'].includes(reason)) return { label: t('routing.failure.openUsage'), run: () => { onboarding.open('usage'); $('usageTab').click(); } };
    return null;
  };
  const paint = () => {
    for (const n of card.querySelectorAll(':scope > .tc-why, :scope > .tc-cands-fold')) n.remove();
    card.append(...routingFailureParts(failure, { names: routingNames, open }));
  };
  paint();
  // モデルの表示名は語彙から。まだ無ければ取りに行き、届いたら書き直す（折りたたみを開いていれば開いたまま）
  const missing = missingVocabTargets(failure.skipped.map(s => splitCandidate(s.candidate)));
  for (const [b, acct] of missing) loadVocab(b, acct, state.cwd || '').then(() => {
    const wasOpen = card.querySelector(':scope > .tc-cands-fold')?.open;
    paint();
    if (wasOpen) card.querySelector(':scope > .tc-cands-fold').open = true;
  }).catch(() => {});
}
/** 委譲先の印（依頼元が子の設定を替えると変わる。ADR 0134） */
const routeSig = routing => [routing?.target?.backend, routing?.target?.model, routing?.changed?.at].join('|');
/** 依頼元が委譲先を替えた。題の前と行き先の行のロゴ、行き先の行を新しい委譲先で書き直す */
function repaintRouteTarget(card) {
  const routing = taskById(card.dataset.taskId)?.routing;
  if (!routing?.target || card.dataset.routeSig === routeSig(routing)) return;
  card.dataset.routeSig = routeSig(routing);
  for (const old of card.querySelectorAll('.rt-target-logo')) {
    const logo = routingLogo(routing.target.backend);
    logo.setAttribute('aria-hidden', 'true');
    logo.classList.add('rt-target-logo');
    old.replaceWith(logo);
  }
  paintRouteLine(card, routing);
}
function paintRouteLine(card, routing) {
  const line = card.querySelector('.rt-route');
  if (!line) return;
  line.lastChild.textContent = routingLine(routing, routingNames);
  line.title = line.lastChild.textContent;
  // 内訳の候補の名前も語彙が届いてから書き直す（開いていないので作り直してよい。やり直しの面を開いていたら触らない）
  const detail = card.querySelector('.rt-detail');
  if (detail && !detail.querySelector('.rt-retry')) {
    detail.replaceWith(delegateDetail(card, routing));
    paintRetried(card);
  }
}
/** 内訳の「やり直し」の行（このタスクを人が別の候補でやり直したもの）。タスクの一覧が変わるたびに書き直す */
function paintRetried(card) {
  const box = card.querySelector('.rt-retried');
  if (!box) return;
  const retries = allTasks().filter(x => (x.routing?.retry?.of ?? x.retryOf) === card.dataset.taskId);
  // 4 秒ごとの放送で変わっていなければ触らない（「開く」のフォーカスを奪わない）
  const sig = retries.map(x => `${x.taskId}:${x.status}:${x.model}:${x.account ?? ''}`).join();
  if (box.dataset.sig === sig && box.childElementCount === retries.length) return;
  box.dataset.sig = sig;
  box.replaceChildren(...retries.map(task => {
    const row = el('div', 'rt-retried-row');
    row.append(el('span', 'rt-retried-label', t('routing.detail.retried')), routingLogo(task.backend),
      el('span', 'rt-retried-model', routingNames.model(task.backend, task.model, task.account ?? '') || task.model || labelOf(task.backend)),
      el('span', 'rt-retried-state', TASK_STATUS[task.status] ?? task.status ?? ''));
    const open = el('button', 'btn', t('dialog.work.open'));
    open.type = 'button';
    open.onclick = (e) => { e.preventDefault(); openWork(`t:${task.taskId}`, cardCtx.get(card)?.scope ?? null); };
    row.append(open);
    return row;
  }));
}
/** タスクの一覧が変わったら、会話の中の委譲カードを追いつかせる（記録が後から届いたカード・やり直しの行） */
function paintDelegateCards() {
  for (const [root, scope] of delegateRoots()) paintDelegateCardsIn(root, scope);
}
function paintDelegateCardsIn(root, scope) {
  const missing = [];
  for (const card of root.querySelectorAll('.tc[data-task-id]')) {
    if (card.dataset.routed) { repaintRouteTarget(card); paintRetried(card); }
    else decorateDelegateCard(card);
    // 始まって終わるまでが running の配信の間に収まった委譲は、会話の分を読んだ後に増えている。カードの分だけ 1 度読む
    const id = card.dataset.taskId;
    if ((scope || taskCards.sessionId === state.current) && !taskCards.asked.has(id) && !taskById(id)) { taskCards.asked.add(id); missing.push(id); }
  }
  paintDelegateStates(root, scope);
  if (missing.length) fetchTaskCards(missing).catch(() => {});
}

/**
 * 委譲カードの右端（値の列）。動いている間は弧と経過（m:ss）、承認待ちは差し色の字だけ、失敗は「✕ 失敗」、
 * 終わったものは静止した印（✓・横線）。終わった時刻は触れたときだけ。弧・印で足りる状態の字は出さない（ADR 0067）。
 * 印の名前は読み上げ・title が持つ
 */
function delegateStateOf(item) {
  if (item.waiting) return { key: 'waiting', text: TASK_STATUS.waiting };
  // ホストがオフライン: 時計を止め、衛星と「HH:MM まで」（知らないことを進めない）
  if (item.live && item.hostOffline) return { key: 'offline', mark: markOf(item), when: item.hostUntil ? t('dialog.work.hostUntil', { time: clockOf(item.hostUntil) }) : '' };
  if (item.live) return { key: 'running', mark: markOf(item), start: timeOf(item.startedAt) };
  const when = elapsedText(item);
  if (item.status === 'completed') return { key: 'done', mark: markOf(item), when };
  // 上限で止まった子は、失敗と分けて解除の見込みを出す（過ぎていれば「上限で停止」だけ）
  if (item.status === 'failed' && item.limit) {
    const resetsAt = Number(item.limit.resetsAt);
    return { key: 'failed', mark: null, when, text: Number.isFinite(resetsAt) && resetsAt > Date.now()
      ? t('timeline.result.limitedUntil', { time: clockOf(resetsAt) }) : t('timeline.result.limited') };
  }
  if (item.status === 'failed') return { key: 'failed', mark: null, text: t('timeline.result.failed'), when };
  return item.status ? { key: 'stopped', mark: markOf(item), when } : null;
}

/** 走っているカードの経過を 1 秒ごとに書き換える。走っているカードが無くなったら止める */
let delegateTicker = 0;
function tickDelegateElapsed() {
  const spans = delegateRoots().flatMap(([root]) => [...root.querySelectorAll('.tc-el[data-start]')]);
  if (!spans.length) { clearInterval(delegateTicker); delegateTicker = 0; return; }
  const now = Date.now();
  for (const span of spans) span.textContent = clockText(now - Number(span.dataset.start));
}

function paintDelegateStates(root = thread, scope = null) {
  const cards = [...root.querySelectorAll('.tc[data-tool]')].filter(c => c.querySelector(':scope > .tc-go'));
  if (!cards.length) return;
  const items = backgroundItems(scope).filter(i => i.group === 'agent');
  for (const card of cards) {
    if (card.dataset.taskId) paintTaskChrome(card, taskChromeRows.get(card.dataset.taskId), { el, open: openChildChromeWindow,
      close: closeChildChromeWindow, busy: id => closingChildWindows.has(id), t });
    const res = card.querySelector('.tc-res');
    if (!res || card.classList.contains('tc-error')) continue;
    const item = card.dataset.taskId ? items.find(i => i.taskId === card.dataset.taskId) : items.find(i => i.origin && i.origin === card.dataset.id);
    const next = item ? delegateStateOf(item) : null;
    // 走っている間の経過は署名に入れない（秒ごとの書き換えは tickDelegateElapsed）
    // worktree が終わった後も台帳に残っている（未取り込み）。閉じた行の右端に出す（ADR 0089）
    const unmerged = Boolean(item?.worktree?.live) && !item.live;
    const sig = next ? `${next.key}|${next.when ?? ''}|${next.mark?.getAttribute('aria-label') ?? ''}|${next.text ?? ''}|${unmerged ? 'u' : ''}` : '';
    // 読み上げ名は、題・委譲先・状態。押すと開く（summary は開閉の状態を持つ）
    const head = card.querySelector('.tc-head');
    const stateName = next ? (next.key === 'waiting' ? TASK_STATUS.waiting : next.mark?.getAttribute('aria-label') ?? next.text ?? '') : '';
    const agent = item ? [labelOf(item.backend), modelText(item)].filter(Boolean).join(' ') : '';
    head.setAttribute('aria-label', t('timeline.delegate.label', { title: card.querySelector('.tc-main')?.textContent ?? '', agent, state: stateName }));
    if (res.dataset.sig === sig) continue;
    res.dataset.sig = sig;
    res.classList.toggle('tc-res-wait', next?.key === 'waiting');
    // 走っている・承認待ち・失敗のカードは沈めない（web/tools.css）
    if (next?.key === 'waiting') card.dataset.dstate = 'waiting';
    else if (item?.live) card.dataset.dstate = 'running';
    else if (item?.status === 'failed') card.dataset.dstate = 'failed';
    else delete card.dataset.dstate;
    // 先頭の空きは、行の外に重ねた矢印（.tc-go）の場所
    const parts = [el('span', 'tc-go-slot')];
    if (next) {
      if (unmerged) parts.push(el('span', 'wt-unm', t('worktree.delegate.unmerged')));
      if (next.mark) parts.push(next.mark);
      if (next.key === 'running' && next.start) { const span = el('span', 'tc-el', clockText(Date.now() - next.start)); span.dataset.start = String(next.start); parts.push(span); }
      else if (next.text) parts.push(el('span', next.key === 'failed' ? 'tc-res-err' : null, next.text));
      if (next.when) parts.push(el('span', 'tc-when', next.when));
    }
    res.replaceChildren(...parts);
  }
  if (!delegateTicker && root.querySelector('.tc-el[data-start]')) delegateTicker = setInterval(tickDelegateElapsed, 1000);
}
/** 「別の候補でやり直す」の面を開閉する。候補は設定 › 委譲と同じ一覧から、今使えるものだけ */
async function toggleRetry(card, root, button) {
  const opened = root.querySelector('.rt-retry');
  if (opened) { opened.remove(); button.setAttribute('aria-expanded', 'false'); return; }
  button.disabled = true;
  try {
    const data = await cmd('delegationRouting');
    const taskId = card.dataset.taskId;
    const task = taskById(taskId);
    const routing = task?.routing ?? cardRouting.get(card);
    for (const [b, acct] of missingVocabTargets(data.candidates ?? [])) await loadVocab(b, acct, task?.cwd ?? '').catch(() => {});
    const panel = retryPanel({ candidates: retryCandidates(data.candidates, routing, (data.settings?.levels ?? []).map(l => l.id)), running: TASK_LIVE.has(task?.status),
      names: routingNames, logo: routingLogo,
      run: (args) => cmd('retryAgentTask', { taskId, ...args }),
      close: (result) => {
        panel.remove();
        button.setAttribute('aria-expanded', 'false');
        button.focus();
        if (result?.task && !taskById(result.task.taskId)) { taskCards.rows.set(result.task.taskId, result.task); taskCards.ver++; }
        paintRetried(card);
      } });
    root.querySelector('.rt-actions').after(panel);
    button.setAttribute('aria-expanded', 'true');
    panel.querySelector('input:checked, button')?.focus();
  } catch (e) { retryNote(root, t('routing.retry.failed', { error: e.message })); }
  finally { button.disabled = false; }
}

/** 「別の候補でやり直す」の候補を読めなかったとき。内訳の中の一行（会話の流れには入れない） */
function retryNote(root, text) {
  root.querySelector('.rt-retry-fail')?.remove();
  root.append(el('p', 'rt-retry-note rt-retry-fail', text));
}
/** 子の会話を開けなかったとき。カードのすぐ下の一行（会話の流れには入れない） */
function cardNote(card, text) {
  card.querySelector(':scope > .tc-go-note')?.remove();
  card.append(el('p', 'tc-endpoint-note tc-go-note', text));
}

async function openFromCard(card, button) {
  const ctx = cardCtx.get(card) ?? null, scope = ctx?.scope ?? null;
  if (card.dataset.taskId) return openWork(`t:${card.dataset.taskId}`, scope);
  const toolId = card.dataset.id;
  const live = backgroundItems(scope).find(x => x.origin === toolId);
  if (live) return openWork(live.key, scope);
  const sessionId = ctx?.sessionId ?? state.current;
  button.disabled = true;
  try {
    const { agentId, status, startedAt, endedAt } = await cmd('findSubagent', { sessionId, toolId });
    if (!agentId) throw new Error(t('dialog.work.notFound'));
    const key = `a:${sessionId}:${agentId}`;
    const title = card.dataset.bgTitle;
    bg.extra.set(key, { key, group: 'agent', source: 'native', title: title || agentId, backend: ctx?.backend ?? activeBackendId(), model: null, effort: null,
      status: status ?? (card.classList.contains('tc-fail') ? 'failed' : 'completed'), live: status === 'running', extra: true,
      startedAt: startedAt ?? null, endedAt: endedAt ?? null, origin: toolId, parentId: sessionId, agentId });
    openWork(key, scope);
  } catch (e) { cardNote(card, t('dialog.work.openFailed', { error: e.message })); }
  finally { button.disabled = false; }
}

$('workDialog').addEventListener('close', () => { disposeModalChild(); workComposer?.hide(); workSide.end(); clearTimeout(bg.view?.commandTimer); bg.view?.follow?.cancel(); flushDetailSettled(bg.view); bg.view = null; bg.extra.clear(); bg.scope = null; modalToc.reset(); closeModalPane(); delete $('workBody').dataset.paneKind; syncModalWatch(); });

// ---------------------------------------------------------------- 配色
// 明示的に選んだらそれを守る。選んでいなければ OS の設定に従う。端末ごとの好みなのでブラウザ側に覚える。

const THEMES = ["auto", "light", "dark"];

function applyTheme(mode) {
  const m = THEMES.includes(mode) ? mode : "auto";
  if (m === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = m;
  try { localStorage.setItem("agent-host-theme", m); } catch { /* 保存できなくても動く */ }
  for (const b of $("themeSeg").querySelectorAll("button")) b.classList.toggle("on", b.dataset.theme === m);
  paintShellTheme();
  // 会話の Chrome のファイルのページと右パネルの iframe も同じ配色にする（ADR 0295。browserUnify を返す本体だけ）
  if (state.hostCaps?.browserUnify) { cmd('pageEnv', { theme: m }).catch(() => {}); browserUnifyLoad?.then((ui) => ui.envChanged({ theme: m })); }
}

/**
 * モバイル版の殻へ、今の配色が暗いかと、画面の上端・下端の地の色を知らせる。殻は状態バー・ナビゲーションバーの下に画面を描かず
 * （2026-09-24）、バーをこの色で塗り、記号の明暗を合わせる（mobile/android の HostActivity）。古い殻には口が無いので黙って何もしない
 */
let shellThemeSent = "";
function paintShellTheme() {
  const setTheme = window.plyRemote?.setTheme;
  if (typeof setTheme !== "function") return;
  const m = document.documentElement.dataset.theme;
  const dark = m === "dark" || (m !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  const colors = { top: edgeColor(0), bottom: edgeColor(innerHeight - 1) };
  const key = JSON.stringify([dark, colors]);
  if (key === shellThemeSent) return;
  shellThemeSent = key;
  try { setTheme(dark, colors); } catch { /* 殻が受けなくても画面は動く */ }
}

/** 画面の横の中ほど、高さ y にある地の色（#rrggbb）。透ける面（幕など）は飛ばして下の面を見る */
function edgeColor(y) {
  for (let node = document.elementFromPoint(innerWidth / 2, y); node; node = node.parentElement) {
    const c = getComputedStyle(node).backgroundColor.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
    if (c && (c[4] === undefined || Number(c[4]) >= 1)) return `#${c.slice(1, 4).map(n => Number(n).toString(16).padStart(2, "0")).join("")}`;
  }
  return "";
}

/** 地の色が変わりうるとき（脇・設定の開閉、幅の変化、動きの終わり）に、次の描画で送り直す。送るのは変わったときだけ */
function watchShellTheme() {
  if (typeof window.plyRemote?.setTheme !== "function") return;
  let frame = 0;
  const soon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; paintShellTheme(); }); };
  const watch = new MutationObserver(soon);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
  watch.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  addEventListener("resize", soon);
  document.addEventListener("transitionend", soon);
  soon();
}

function initTheme() {
  let saved = "auto";
  try { saved = localStorage.getItem("agent-host-theme") ?? "auto"; } catch { /* 読めなくても動く */ }
  applyTheme(saved);
  for (const b of $("themeSeg").querySelectorAll("button")) b.onclick = () => applyTheme(b.dataset.theme);
  // 自動のときは OS の明暗が変わると面の色も変わる。窓のボタンの地も追いかける
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintShellTheme);
}

// ---------------------------------------------------------------- 言語
// 設定値（auto|ja|en）はサーバーの prefs.json に置く。サーバーが OS の言語と合わせて解決した言語が画面の正本で、
// ready と prefs イベントで届く。今の画面と違う言語が届いたら、写し（localStorage）を直して読み直す。
// 途中で文言を差し替える経路は持たない（読み直せば全部が確実にその言語になる）。

state.locale = { setting: "auto", lang: uiLang };

function paintLocale() {
  const { setting, lang } = state.locale;
  for (const b of $("localeSeg").querySelectorAll("button")) {
    const v = b.dataset.locale;
    b.classList.toggle("on", v === setting);
    b.setAttribute("aria-pressed", String(v === setting));
    b.textContent = v === "auto"
      ? setting === "auto" ? t("settings.appearance.language.autoResolved", { lang: languageName(lang) }) : t("settings.appearance.language.auto")
      : languageName(v);
  }
  $("localeNow").textContent = t("settings.appearance.language.current", { lang: languageName(uiLang) });
}

/** サーバーから届いた言語を受ける。読み直すなら true */
/** 版の違うサーバーにつながったら、入力欄の下書きを保存してから読み直す。読み直すなら true（docs/zero-downtime-update/design.md §8） */
function reloadForVersion(ready) {
  let done = null;
  try { done = sessionStorage.getItem("ply-version-reload"); } catch {}
  const key = versionReload(SERVED_BUILD, ready, done);
  if (!key) return false;
  // 印を残せない（保存が禁止されている）と、読み直しを繰り返しうるので読み直さない
  try { sessionStorage.setItem("ply-version-reload", key); } catch { return false; }
  Promise.race([saveDraft().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 3000))]).finally(() => location.reload());
  return true;
}

function applyLocale(info) {
  if (!info || !["ja", "en"].includes(info.lang)) return false;
  state.locale = { setting: info.setting ?? "auto", lang: info.lang };
  // 写しを書けないとき（保存が禁止されている）は読み直しても同じ言語で始まるので、読み直さない（繰り返さないため）
  if (rememberLang(info.lang) && info.lang !== uiLang) { location.reload(); return true; }
  paintLocale();
  return false;
}

function initLocale() {
  for (const b of $("localeSeg").querySelectorAll("button")) b.onclick = () => {
    if (b.dataset.locale === state.locale.setting) return;
    // 結果は prefs イベントで届く（ほかのタブにも）。ここでは失敗だけ拾う
    cmd("setPref", { key: "locale", value: b.dataset.locale })
      .catch((e) => { $("localeNow").textContent = t("settings.appearance.language.saveFailed", { error: e.message }); });
  };
  paintLocale();
}

// ---------------------------------------------------------------- 窓の上端（デスクトップ版）
// 閉じる・最小化のボタンは OS が描くので、地（帯の右端の面）と記号（本文の字）の色を今の配色から読んで送る。
// 地は脇の開閉・設定・プレビュー・窓の幅でも変わる（style.css の --surface-bar-end）。どの条件で何色かは CSS だけが決め、
// ここは解決した結果を読むだけ。tokens.css の値も二重に持たない。同じ色は送り直さない
function watchTitleBar() {
  const desktop = window.plyDesktop;
  const bar = document.querySelector('.titlebar');
  if (bar && desktop?.setTitleBar && desktop.platform !== 'darwin') {
    watchModalTitleBar({ document, window, bar, send: colors => desktop.setTitleBar(colors) });
  }
}

// 入力欄の既定の案内。指で使う画面には Ctrl+Enter が無いので、送信のボタンを案内する
const promptPlaceholder = () => (matchMedia("(pointer:coarse)").matches ? t("chat.composer.placeholderTouch") : t("chat.composer.placeholder"));

// ---------------------------------------------------------------- 脇の開閉
// 端末ごとの好みなのでブラウザ側に覚える。最初の描画での反映は index.html の先頭の script が済ませている。
// 設定の間は脇が設定メニューなので、開閉は受け付けない（CSS でも必ず開いて見える）

const SIDEBAR_STORE = "agent-host-sidebar";
let sidebarMoving;
// 狭い画面（style.css の「狭い画面・タッチ」と同じ 700px）では、脇は会話の上に重ねる引き出し（docs/remote.md §8.4）。
// 開閉は side-open で持ち、覚えない（広い画面の好み side-closed はそのまま残す）。会話を選ぶ・幕を押す・Esc で閉じる
const narrowView = matchMedia("(max-width:700px)");
narrowView.addEventListener('change', syncStripVisible);
// 頭の行の [N] の幅（アドレスバー・札のスマホ判定と同じ 600px。web/browser-unify.mjs の phoneQuery）
const phoneEntryView = matchMedia("(max-width:600px)");
const drawerOpen = () => document.documentElement.classList.contains("side-open");

// タップの中では開閉の印（side-open・aria-expanded）だけを付け、動き（--dur）を次のフレームから始める。
// 一覧の描き直し・背後の inert・フォーカスは、開き始めた後（settleDrawer）へ回す。長い会話では main への inert の付け外しと
// たまった一覧の描き直しだけで 200ms 以上かかり、押してから動くまでが止まって見えた（docs/remote.md §8.4）
let drawerSwipe = null;
let drawerSettle = null;   // { frame, timer, safety, from, refocus }
function setDrawer(open, { refocus = true } = {}) {
  drawerSwipe?.cancel();
  const root = document.documentElement;
  if (drawerOpen() === open) return;
  root.classList.toggle("side-open", open);
  setOpenSidebarsExpanded(open);
  // 押された時点の居場所（閉じるときの戻し先の判断に使う）。続けて何度か切り替わったら最初の分を持つ
  const from = drawerSettle?.from ?? document.activeElement;
  if (drawerSettle) { cancelAnimationFrame(drawerSettle.frame); clearTimeout(drawerSettle.timer); clearTimeout(drawerSettle.safety); }
  const pending = drawerSettle = { frame: 0, timer: 0, safety: 0, from, refocus: refocus && (drawerSettle?.refocus ?? true) };
  // 描いたコマの後ろで 1 回（rAF の後の timer）。コマが来ない（隠れたタブ）ときの保険の timer も付ける
  pending.frame = requestAnimationFrame(() => { pending.timer = setTimeout(settleDrawer, 0); });
  pending.safety = setTimeout(settleDrawer, 300);
}
/** 開閉の後始末。今の開閉の状態に合わせるだけなので、何度呼んでも同じ（待っていなければ何もしない） */
function settleDrawer() {
  const pending = drawerSettle;
  if (!pending) return;
  drawerSettle = null;
  cancelAnimationFrame(pending.frame); clearTimeout(pending.timer); clearTimeout(pending.safety);
  const open = drawerOpen();
  if (open) side.redraw();
  // 開いている間は背後を inert にする。Tab は脇の中だけを巡り、見えない会話を操作させない（設定で会話を覆うときと同じ手）
  for (const n of document.body.children) if (n.matches("main, .file-preview, .host-bar")) n.inert = open;
  const { from, refocus } = pending;
  // 検索欄には置かない（スマホでキーボードが出る）。閉じるボタンへ。閉じたら開いたボタンへ戻す。
  // 開くときは style.css が visibility をすぐ visible にするので、この場で置ける。置けなかったら（まだ隠れていた）次のフレームで置き直す
  if (open) {
    const close = $("closeSidebar");
    close.focus({ preventScroll: true });
    if (document.activeElement !== close) requestAnimationFrame(() => { if (drawerOpen() && !$("sidebar").contains(document.activeElement)) close.focus({ preventScroll: true }); });
  }
  else if (refocus && (!from || from === document.body || $("sidebar").contains(from))) visibleOpener().focus({ preventScroll: true });
}
/** 今見えている ≡（Chats・チャンネル・スレッドの頭のどれか）。Channels の面に覆われた Chats の頭（inert）は数えない。見えていなければ Chats の #openSidebar */
const visibleOpener = () => [...document.querySelectorAll(".side-opener")].find(b => b.getClientRects().length && !b.closest("[inert]")) ?? $("openSidebar");

/** 広い画面で脇がレールに畳まれている（閉じている）間か。狭い画面の引き出しと設定の間は数えない */
const sideClosedRail = () => !narrowView.matches && document.documentElement.classList.contains("side-closed") && !document.body.classList.contains("settings");

// 脇の外枠（P の印・レール・Plus の丸）の押し方と名前。開閉・狭い画面・設定の出入りで塗り直す。
//   閉じている間: P の印は「サイドバーを開く」のボタン（件数の印・名前は #openSidebar と同じ。web/open-sidebar-mark.mjs）、
//   レールのボタンと Plus の丸は押せる。開いている間: P は名札の絵（role=img）、レールは出ない、Plus の丸は #sidePlus の絵
let lastAttention = { waiting: 0, unread: 0 };
function paintSideChrome() {
  const closed = sideClosedRail();
  const pm = $("sideMark");
  if (closed) {
    pm.removeAttribute("role");                     // ボタンとして読ませる（開いている間は role=img の絵）
    pm.tabIndex = 0;
    pm.title = t("app.openSidebarTitle", { key: shortcutLabel("B") });
    paintOpenSidebar(pm, lastAttention, t);
  } else {
    pm.setAttribute("role", "img");
    pm.setAttribute("aria-label", "Pleiad");
    pm.removeAttribute("title");
    pm.tabIndex = -1;
    pm.querySelector(".side-mark")?.remove();
  }
  const rail = $("sideRail");
  rail.setAttribute("aria-hidden", String(!closed));
  for (const b of rail.querySelectorAll("button")) b.tabIndex = closed ? 0 : -1;
  $("sideAvatar").tabIndex = closed ? 0 : -1;
}

// 脇の下端の一行: Pleiad Plus の丸と名（設定 › Pleiad Plus の status で塗る。web/plus-settings.mjs）。
//   ログイン中は頭文字の丸とメール、ログアウト中は人の形の丸と「Pleiad Plus にログイン」、
//   使えない（status.available === false）は左を出さず設定だけ。どれも押すと設定 › Pleiad Plus を開く
function paintSideFoot() {
  const s = plusSettings.status;
  const off = !s || s.available === false;
  $("sidebar").classList.toggle("plus-off", off);
  const email = s?.account?.email ?? s?.email ?? "";
  const signedIn = Boolean(s?.signedIn && email);
  const face = signedIn ? document.createTextNode((email.trim()[0] ?? "?").toUpperCase())
    : (() => { const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "i"); svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
      svg.innerHTML = '<circle cx="12" cy="8.5" r="3.5"/><path d="M5.5 19c1.2-3.2 3.6-4.8 6.5-4.8s5.3 1.6 6.5 4.8"/>';
      return svg; })();
  for (const av of [$("sideAvatarIn"), $("sidePlusAv")]) av.replaceChildren(face.cloneNode(true));
  $("sidePlusName").textContent = signedIn ? email : t("settings.remote.groups.plusLogin");
  $("sidePlus").setAttribute("aria-label", signedIn ? `Pleiad Plus（${email}）` : t("settings.remote.groups.plusLogin"));
}
/** 設定 › Pleiad Plus のページを開く（脇の下端の丸・名・レールの丸から）。引き出しは閉じておく */
function openPlusPage() { setDrawer(false); onboarding.open("plus"); plusSettings.openMain(); }

// 「ログインが要る」の印は #authNeed の行と、下端・レールの設定の点の両方に出す
function syncAuthDot() {
  const need = !$("authNeed").hidden;
  $("settingsAuthDot").hidden = $("railAuthDot").hidden = !need;
}

function setSidebar(open) {
  const root = document.documentElement;
  if (narrowView.matches && !document.body.classList.contains("settings")) return setDrawer(open);
  if (document.body.classList.contains("settings") || root.classList.contains("side-closed") !== open) return;
  document.body.classList.add("side-moving");
  root.classList.toggle("side-closed", !open);
  if (open) side.redraw();
  try { localStorage.setItem(SIDEBAR_STORE, open ? "open" : "closed"); } catch { /* 保存できなくても動く */ }
  paintSideChrome();
  // 押したボタンは消える。居場所を body に落とさず、反対側のボタンへ移す（閉じると P の印、開くと閉じるボタン）
  const from = document.activeElement;
  if (!open && $("sidebar").contains(from)) $("sideMark").focus();
  else if (open && (from === $("sideMark") || from?.matches?.(".side-opener"))) $("closeSidebar").focus();
  // 動き終わったら動きを外し、会話の幅が変わった分だけプレビューの幅と枝のグラフを測り直す。--dur（240ms）より少し待つ
  clearTimeout(sidebarMoving);
  sidebarMoving = setTimeout(() => { document.body.classList.remove("side-moving"); filePreview.layout(); relayoutBranches(); }, motionDuration(240) + 40);
}

function initSidebar() {
  drawerSwipe = setupDrawerSwipe({ sidebar: $("sidebar"), veil: $("sideVeil"), narrowView, isOpen: drawerOpen, setDrawer });
  $("closeSidebar").onclick = () => setSidebar(false);
  $("openSidebar").onclick = () => setSidebar(true);
  $("sideVeil").onclick = () => setDrawer(false);
  // 閉じている間の P の印は「サイドバーを開く」。検索は脇を開いて検索欄へ、ルーティン（時計）は脇を開いて
  // ルーティンの見出しを開いて指す（Ctrl+Shift+F・木の項目と同じ動き）。設定は脇を開かずに設定の画面へ
  $("sideMark").onclick = () => { if (sideClosedRail()) { setSidebar(true); $("closeSidebar").focus(); } };
  $("railSearch").onclick = () => { setSidebar(true); side.focusSearch(); };
  $("railRoutines").onclick = () => { setSidebar(true); channelsUi.openRoutines?.(); side.focusKey("c:routines"); };
  $("railSettings").onclick = () => openSettings();
  $("sideAvatar").onclick = () => { if (sideClosedRail()) openPlusPage(); };
  $("sidePlus").onclick = () => openPlusPage();
  // 引き出しは移動したときだけ閉じる。脇の中で済む操作（見出しの開閉・フィルター・「…」）では閉じない。
  // 押して閉じるのは会話の行（開いている会話の行は会話へ戻る）と設定。メニューから開く・新しく始めるときは select / startNew が、
  // チャンネルの面へ移るとき（チャンネルの名前・＋・スレッドの行・bot）は channels:show が閉じる
  $("sidebar").addEventListener("click", (e) => {
    if (!narrowView.matches || !drawerOpen()) return;
    if (e.target.closest(".row, #settings, #authNeed")) setDrawer(false);
  });
  document.addEventListener("channels:show", () => { if (narrowView.matches) setDrawer(false); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !drawerOpen() || e.defaultPrevented || isComposingKey(e)) return;
    if (drawerBlockingOverlay(document)) return;
    setDrawer(false);
  });
  // 広い画面へ戻ったら引き出しの印を外す（幕が残らないように）。P・レール・Plus の押し方も画面の幅に合わせる
  narrowView.addEventListener("change", () => { setDrawer(false, { refocus: false }); side.redraw(); paintMoreEntry(); paintSideChrome(); });
  // 設定の出入り（body.settings）でも P・レール・Plus の押し方が変わるので塗り直す
  new MutationObserver(() => paintSideChrome()).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  // Ctrl+B（macOS は ⌘B）。入力欄でも太字などの既定の意味は無いので、どこからでも効かせる。
  // macOS の Ctrl+B は入力欄で「1 文字戻る」なので奪わない
  const mac = /Mac/.test(navigator.platform);
  document.addEventListener("keydown", (e) => {
    if (isComposingKey(e) || e.altKey || e.shiftKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "b") return;
    // 作業のダイアログが一番上に開いている間は、その一覧を開け閉めする（脇は動かさない）。ほかのダイアログが上なら何もしない
    const dialogs = [...document.querySelectorAll("dialog[open]")];
    if (dialogs.length) {
      if (dialogs.at(-1) === $("workDialog") && workSide.set(!workSide.folded())) e.preventDefault();
      return;
    }
    e.preventDefault();
    setSidebar(document.documentElement.classList.contains("side-closed"));
  });
  // Ctrl+Shift+O（macOS は ⌘⇧O）で新しいチャット。一時チャットの見出しの ＋ と同じく絞り込みを引き継ぐ。脇を閉じていても効く
  document.addEventListener("keydown", (e) => {
    if (isComposingKey(e) || e.altKey || !e.shiftKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "o") return;
    if (document.querySelector("dialog[open]") || document.body.classList.contains("settings")) return;
    e.preventDefault();
    side.newChat();
  });
  // P の印・レール・Plus の丸の押し方と名前（閉じている間だけボタンになる）
  paintSideChrome();
}

// ---------------------------------------------------------------- 下書き
// 書きかけの文章と添付をセッションごとに持つ。共有にすると A で書いたものが B から送れてしまう。

const draftKey = () => state.current ?? "";
let draftRevision = randomId();
let openingDraft = null;
const DRAFT_STORE = "agent-host-drafts-v1";
try { state.drafts = new Map(JSON.parse(localStorage.getItem(DRAFT_STORE) ?? "[]")); } catch { /* server copy remains available */ }
const draftWrites = new Map();
// 打鍵ごとの保存は間引く（長い下書きを毎打鍵ぶん localStorage とサーバーへ書かない）。静かな間の最初の打鍵はすぐ保存し、
// 続く打鍵は DRAFT_THROTTLE_MS ごとに 1 回（最後の打鍵の分は必ず保存する）。会話の切り替え・送信・ページを離れる・欄を離れるときは直ちに保存する
const DRAFT_THROTTLE_MS = 400;
let draftTimer = null, draftSavedAt = 0;
function saveDraftSoon() {
  draftRevision = randomId();
  const wait = draftSavedAt + DRAFT_THROTTLE_MS - Date.now();
  if (wait <= 0) saveDraft().catch(() => {});
  else if (draftTimer === null) draftTimer = setTimeout(() => saveDraft().catch(() => {}), wait);
}
/** 間引いて待っている保存があれば、いま保存する */
function flushDraft() { if (draftTimer !== null) saveDraft().catch(() => {}); }
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = null;
  draftSavedAt = Date.now();
  const id = draftKey();
  if (id && openingDraft?.id === id && (!openingDraft.editable || openingDraft.revision === draftRevision)) return Promise.resolve();
  // シェルの形の欄は `!` を頭に戻して残す（復元ではシェルの形に入らない。web/shell-composer.mjs）
  // text は文中の添付の印（[添付] パス）を含む Markdown（位置が残る）。version: 2 より前の下書きは印が無く、添付は「文末に付く」になる
  const text = shellComposer.draftText();
  const old = state.drafts.get(id);
  const attached = state.attached.slice();
  if (old?.revision === draftRevision && (text !== old.text || JSON.stringify(attached) !== JSON.stringify(old.attached))) draftRevision = randomId();
  const creationRequest = !id ? state.draft.creationRequest ?? old?.creationRequest : null;
  const value = { text, attached, editing: shellComposer.active ? undefined : composerEditor.snapshotEditing(), version: 2, revision: draftRevision, dirty: true, ...(creationRequest ? { creationRequest } : {}) };
  // 「編集中」も下書きと一緒に残す（会話を切り替えても、読み込み直しても続く。web/composer/edit-mode.mjs の snapshot）
  const edit = chatEdit.snapshot();
  if (edit) value.edit = edit;
  return persistDraft(id, value);
}
function persistDraft(id, value) {
  state.drafts.set(id, value);
  try { localStorage.setItem(DRAFT_STORE, JSON.stringify([...state.drafts])); } catch { /* report server result below */ }
  if (!id) return Promise.resolve();
  if (state.current === id) setDraftNote("saving");
  const work = (draftWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(() => cmd("saveDraft", { sessionId: id, ...value }));
  draftWrites.set(id, work);
  work.then(() => {
    if (state.drafts.get(id) === value) {
      value.dirty = false;
      try { localStorage.setItem(DRAFT_STORE, JSON.stringify([...state.drafts])); } catch {}
    }
    const s = state.sessions.find(s => s.id === id);
    if (s) s.hasDraft = Boolean(value.text || value.attached.length);
    if (state.current === id && draftWrites.get(id) === work) setDraftNote("saved");
  }, () => {
    if (state.current === id) setDraftNote("failed");
  });
  return work;
}
/**
 * 新しい会話の欄の下書き（キー ""）を消す。本物の会話が引き取った後に残すと、
 * 後で current が null に戻ったとき（開いていた会話が消された等）に古い字が欄に戻ってくる
 */
function dropBlankDraft() {
  if (!state.drafts.delete("")) return;
  try { localStorage.setItem(DRAFT_STORE, JSON.stringify([...state.drafts])); } catch {}
}
/**
 * 下書きの保存の状態。state は saving | saved | failed | restored。保存できている間は何も出さず、失敗だけを
 * 行の空き（「保存できませんでした … · 再試行」）に出す（ADR 0252）。700px 以下は行に出さず、チップの行の上の一行（#draftFail）に出す
 * （行の隙間では文が途中で切れるため。style.css）
 */
function setDraftNote(st) {
  const b = $("draftSaved");
  const failed = st === "failed";
  b.textContent = failed ? t("chat.draft.saveFailed") : "";
  b.hidden = !failed;
  b.dataset.state = st;
  $("draftFail").hidden = !failed;
  $("draftFailText").textContent = failed ? t("chat.draft.saveFailedNote") : "";
}
function loadDraft() {
  const d = state.drafts.get(draftKey());
  chatEdit.reset();
  shellComposer.reset();
  // 添付の実体を先に置く（本文の印は、ここにあるものだけが札になる。無い印・古い下書きの添付は「文末に付く」）
  state.attached = Array.isArray(d?.attached) ? d.attached.slice() : [];
  chatAttach.dropFailed();
  composerEditor.restoreDraft(typeof d?.text === "string" ? d.text : "", d?.editing);
  draftRevision = d?.revision ?? randomId();
  fitPrompt();
  renderAttached();
  // ホストのファイルの面で選んでいたもの・開いていた場所は会話ごと（次は新しい会話の作業ディレクトリから）
  attachMenu?.reset();
  setDraftNote("restored");
  // 編集中だった会話は、元の発言がまだあれば「編集中」に戻す（無ければ脇の書きかけを足して編集をやめる）
  if (d?.edit && state.current) chatEdit.restore(d.edit, id => { const f = editTarget(id); return f ? { tail: f.tail } : null; });
}
$("draftSaved").onclick = () => saveDraft().catch(() => {});
// 狭い幅の「再試行」。押すと一行は「保存中…」で消えるので、フォーカスは入力欄へ（失敗すれば一行が出直す）
$("draftFailRetry").onclick = () => { $("prompt").focus(); saveDraft().catch(() => {}); };
// 引き継いで戻した行（present kind: 'chromeHandover'）の「Claude に戻しました」の名前
setChromeHandoverAgentName(() => labelOf(activeBackendId()));
// 作業中に設定を変えた跡の行（web/settings-trace.mjs）の値の表示名。届くのは id なので、今の会話の一覧から引く（無ければ id のまま）
setSettingsTraceLabels({
  backend: (id) => labelOf(id),
  model: (id) => state.models[id]?.label ?? id,
  mode: (id) => state.modes[id]?.label ?? id,
  logo: (id) => backendLogo(id, ''),
});
setChromeClosedSession(() => state.current);
let modalEntry = null;   // 作業のダイアログの見出しのパネルのボタン（下の setupBrowserEntry。2 つ目）
let browserEntry = null;   // 頭の行のボタン（下の setupBrowserEntry）。状態の知らせが先に届いても落ちないよう先に宣言する
// エージェントの Chrome の窓（右パネル「Chrome の窓」。web/chrome-panel.mjs）。会話ごとの窓の有無はサーバーの chromeWindow イベントで届く。知らせが先に届いても受けられるよう表を先に作る
const chromeWindows = createWindowTable();
let chromePanel = null, chromeControlView = null, chromeProfilePill = null;   // 状態の知らせが先に届いても落ちないよう先に宣言する
// 会話の右の欄（ADR 0294〜0297）。サーバーの hostCapabilities.browserUnify（ページと隔離の origin の口）が届いてから読む
let browserUnifyLoad = null, browserUnifyUi = null;
// タブの持ち手の置き場（web/chrome-control.mjs。会話に人が触っているタブがあるか。頭の行の印と右の欄の札が同じ置き場を見る。ADR 0296）
const tabHolderStore = createTabHolderStore();
// この端末が「端末で操作」（chromeTakeOver by:'device'）で引き継いでいる会話（ほかの端末の操作中と区別する。上の列の切り替えが押せる）
const deviceOperating = new Set();
const loadBrowserUnify = () => (browserUnifyLoad ??= import("./browser-unify.mjs").then((m) => (browserUnifyUi = m.createBrowserUnify({ cmd, state, chrome:() => chromePanel, showMenu, notify, preview:filePreview,
  controlStore:chromeControlStore, holderStore:tabHolderStore, agentName:id => chromeAgentName(id), onPageRequest:handlePageRequest,
  // 上の列: 窓の表・窓のある子の一覧・依頼待ち・この端末が端末で操作しているか（inapp-browser.md「見るウィンドウを選ぶ」）
  windows:chromeWindows, conversations:() => chromeWindowRows, waiting:handoffWaiting, deviceOperating:id => deviceOperating.has(id),
  // タブの列を描き直したら、頭の行の [N] も数を追う（スマホの入口。承認済み 2026-11-08）
  onTabsChange:() => { browserEntry?.paint(); modalEntry?.paint(); }, osActions:() => state.osActions === true,
  // ✖ で閉じたら頭のアイコンへフォーカスを戻す（docs/design-system.md「会話の頭の行のアイコン」）
  focusEntry:() => $('browserEntry')?.focus({ preventScroll:true }) }))));
const filePreview = setupFilePreview({
  // サブエージェントの会話（作業のダイアログ）は、親の会話の sessionId を data-session-id に持つ
  // Channels の中のリンクは、そのスレッドの bot の会話を基準にする（web/channels/）。それ以外は今の会話
  // 要素の無い問い合わせ（右の欄の ⋮ の「今のタブ」の操作など）でも、欄がいまダイアログに付いている間は、そのダイアログの子の会話の内容を答える
  getContext: anchor => channelsUi.contextForPanel(anchor) ?? workContext(anchor ?? (inWorkModal(null) ? $('workBody') : null)) ?? ({ sessionId:state.current, at:anchor?.closest('.m')?.dataset.at }),
  onLayout: () => { requestAnimationFrame(() => relayoutBranchesStill()); browserEntry?.paint(); modalEntry?.paint(); },
  // 内蔵ブラウザーの開け閉めのばね。頭のアイコンと ✖ の受け渡しが追う（web/panel-handoff.mjs）
  onMotion: (p, phase, px) => browserEntry?.motion?.(p, phase, px),
  // ファイルの操作メニューは会話一覧と同じ 1 つを使う。OS の操作はサーバーが「この PC の画面」と答えたときだけ
  showMenu: (x, y, items, title) => showMenu(x, y, items, title),
  cmd: (command, args) => cmd(command, args),
  osActions: () => state.osActions === true,
  // 作業のダイアログの中（子の会話・その右の欄）で押したら、いま選んでいる子の入力欄へ。そのほかはメインの入力欄へ
  useFile: (file, element) => {
    if (inWorkModal(element)) { workComposer?.insert({ files: [file] }); return; }
    if (attachHostFiles([file])) $('prompt').focus();
  },
  canUse: element => (inWorkModal(element) ? Boolean(workComposer?.visible) : undefined),
});
/** 作業のダイアログの中の操作か。押した要素があればその位置で、無ければ（右の欄の ⋮ の今のタブの操作）右の欄がいまダイアログに付いているかで決める */
function inWorkModal(element) {
  return element ? Boolean(element.closest?.('#workDialog')) : $('filePreview')?.parentElement?.id === 'workSplit';
}
// 頭の行の右の欄のボタンと近道（web/header-entries.mjs）。会話を開いていない間は出さない
// 右の欄の開け閉め。Chrome の窓かタブがあればその窓を映す。つないであって窓がまだ無ければ、新しいタブ（Pleiad の新しいタブのページ）で窓を作る
// （ADR 0294 の 4 の 5 と同じ。Chrome の窓はいつもタブを 1 つ持つ）。Chrome が無ければ、新しいタブのページを 1 枚の iframe で出す
// （4 の 2。git・プラグイン・作業フォルダーへの入口はこのページだけ。5 の 5）
let chromeLink = null;   // 中継の接続の状態（chromeBrowser の便り。ホストの PC の画面だけに届く）
const rightPane = {
  isOpen: () => chromePanel?.isOpen() === true,
  close() { if (chromePanel?.isOpen()) chromePanel.close(); },
  open(anchor) {
    const id = state.current; if (!id) return;
    refreshTaskChromeWindows({ opening: true });
    loadBrowserUnify().then(unify => {
      if (state.current !== id) return;
      // 入口を押したときの規則（inapp-browser.md 32 行）: 操作中・依頼待ち・あなたが操作中なら Chrome のタブ、それ以外は最後に見た方
      if (chromeWindows.has(id) || unify.tabsOf(id).length) unify.openEntry(id, anchor).catch(error => notify(error?.message || t('tabs:address.failed')));
      else unify.openTab({ sessionId: id }).catch(error => notify(error?.message || t('tabs:address.failed')));
      browserEntry?.paint();
    });
  },
};

// ---------------------------------------------------------------- 作業のダイアログの中の右の欄（ADR 0315）
// 子の会話のダイアログの中のリンクは、ダイアログを閉じずに、同じ右の欄をダイアログの中に出して開く。
// 欄は画面に 1 つだけ。ダイアログを開いている間は #workSplit の右へ載せ替え、閉じたらメインへ戻す。
/** その要素がいるダイアログの会話の内容。子の会話（task）・サブエージェント（subagent）だけが右の欄を持てる。委譲先ホストの会話（hostTaskThread）は持たない */
function workContext(anchor) {
  const body = anchor?.closest?.('#workBody');
  const sessionId = body?.dataset.sessionId;
  if (!sessionId) return null;
  return { sessionId, at: anchor.closest('.m')?.dataset.at, modal: modalPaneFor(sessionId) };
}
/** 選択したローカルの子の会話の右の欄を、委譲のダイアログの中に出せるか */
function modalPaneFor(sessionId) {
  return Boolean(sessionId) && modalPaneTarget() === sessionId;
}
const modalPane = { wasMain: false, owner: null, opener: null, openerPath: '' };
/** 欄をダイアログの中へ載せ替える（載せ替え済みなら何もしない）。メインで開いていた欄は閉じて、ダイアログを閉じたら開き直す */
function mountModalPane() {
  const dialog = $('workDialog');
  if (filePreview.mounted() === dialog) return;
  modalPane.wasMain = rightPane.isOpen();
  modalPane.owner = state.current;
  if (modalPane.wasMain) rightPane.close();
  filePreview.mount(dialog, $('workSplit'));
}
/** ダイアログの中で右の欄を開く前の支度: 欄を載せ替え、映す会話をこの子の会話にする */
async function prepareModalPane(sessionId) {
  if (!modalPaneFor(sessionId)) return;
  await loadBrowserUnify();
  if (!modalPaneFor(sessionId)) return;
  mountModalPane();
  if (!chromePanel.isOpen() || chromePanel.sessionId !== sessionId) chromePanel.open(null, { target: sessionId });
}
/** ダイアログを閉じた（別の子へ切り替えた）とき: 欄をメインへ戻し、メインで開いていたなら親のタブで開き直す */
function closeModalPane() {
  if (filePreview.mounted() !== $('workDialog')) return;
  const reopen = modalPane.wasMain && modalPane.owner === state.current;
  filePreview.unmount();
  modalPane.wasMain = false; modalPane.owner = null; modalPane.opener = null; modalPane.openerPath = '';
  if (reopen) rightPane.open();
}
/** 欄を閉じたら、開いたときに押したリンクへフォーカスを戻す（一覧が描き直されて消えていたら、同じパスのリンク。それも無ければ会話の本文） */
function restoreModalOpener() {
  const dialog = $('workDialog');
  if (!dialog.open || filePreview.mounted() !== dialog) return;
  const { opener, openerPath } = modalPane;
  let target = opener?.isConnected ? opener : null;
  if (!target && openerPath) target = [...$('workBody').querySelectorAll('[data-file-path]')].find(node => node.dataset.filePath === openerPath) ?? null;
  const body = $('workBody');
  if (!target) { body.tabIndex = -1; target = body; }
  target.focus({ preventScroll: true });
}
$('workBody').addEventListener('click', event => {
  const hit = event.target.closest?.('a,button');
  if (!hit) return;
  modalPane.opener = hit;
  modalPane.openerPath = hit.closest('[data-file-path]')?.dataset.filePath ?? '';
}, true);
// ダイアログが見ている会話。子の会話を見ている間は、メインの会話とは別にホストへ伝える（ホストは窓口ごとに許可する会話を決める）
let modalWatched = null;
const modalPaneTarget = () => {
  const { paneKind, sessionId } = $('workBody').dataset;
  return $('workDialog').open && paneKind ? sessionId || null : null;
};
const modalWatchId = () => $('workBody').dataset.paneKind === 'task' ? modalPaneTarget() : null;
const modalPresence = createPresenceReporter({
  send: (visible, sessionId, shownAt) => cmd('presence', { visible, sessionId, slot: 'modal', ...(shownAt ? { shownAt } : {}) }),
  current: modalWatchId, visible: watchingNow, shown: id => shownUpTo.get(id) ?? null });
function syncModalWatch({ force = false } = {}) {
  const want = modalWatchId();
  if (force || want !== modalWatched) {
    modalWatched = want;
    cmd('watchSession', { sessionId: want, slot: 'modal' }).catch(() => {});
  }
  modalPresence.report(force);
}
browserEntry = setupBrowserEntry({ button: $('browserEntry'),
  chrome: () => rightPane, windows: chromeWindows, pagesOnly: () => chromeLink !== 'connected' && !chromeWindows.has(state.current), getSessionId: () => state.current ?? null, getAgentName: () => labelOf(activeBackendId()),
  getChromeState: id => chromeControlStore.get(id).state,
  humanHeld: id => tabHolderStore.anyHuman(id),
  waiting: handoffWaiting, announce,
  chromeAvailable: () => state.hostCaps?.chromeWindow === true,
  // スマホは窓のアイコンでなくタブの数の四角（承認済み 2026-11-08）。押すと人の操作中・最後に見たタブを全画面で開く（数が 0 でもファイル・フォルダー・git の入口として出す）
  mobile: () => phoneEntryView.matches,
  tabs: id => browserUnifyUi?.tabsOf(id) ?? (chromeWindows.has(id) ? [{ targetId: 'window' }] : []),
  openEntry: id => {
    refreshTaskChromeWindows({ opening: true });
    loadBrowserUnify().then(ui => ui.openEntry(id)).catch(error => notify(error?.message || t('tabs:address.failed')));
  },
  panelClose: () => document.querySelector('#filePreview .bu-panel-close:not([hidden])'),
  blocked: () => document.body.classList.contains('settings') || !!document.querySelector('dialog[open]') });
phoneEntryView.addEventListener('change', () => { browserEntry?.paint(); modalEntry?.paint(); });
// 作業のダイアログの見出しの「パネルを開く」（主の #browserEntry と同じ部品の 2 つ目。見る先は選んでいる子の会話）。
// 子の会話（task）は子のタブ、サブエージェント（subagent）は親のタブ。委譲先ホストの子は欄を持たないので隠れる（sessionId が無い）
const modalRightPane = {
  isOpen: () => { const id = modalPaneTarget(); return Boolean(id) && chromePanel?.isOpen() === true && filePreview.mounted() === $('workDialog') && chromePanel.sessionId === id; },
  close() { if (modalRightPane.isOpen()) chromePanel.close(); },
  open(anchor) {
    const id = modalPaneTarget(); if (!id) return;
    // 主と同じ入口の規則（操作中なら Chrome のタブ、それ以外は最後に見た方、無ければ新しいタブ）。欄はダイアログの中へ載せ替えてから開く
    loadBrowserUnify().then(unify => {
      if (modalPaneTarget() !== id) return;
      mountModalPane();
      return unify.openEntry(id, anchor);
    }).catch(error => notify(error?.message || t('tabs:address.failed'))).finally(() => modalEntry?.paint());
  },
};
const workMore = $('workMore');
{
  const entry = setupBrowserEntry({ button: $('workBrowserEntry'),
    chrome: () => modalRightPane, windows: chromeWindows, pagesOnly: () => chromeLink !== 'connected' && !chromeWindows.has(modalPaneTarget()), getSessionId: modalPaneTarget,
    getChromeState: id => chromeControlStore.get(id).state,
    humanHeld: id => tabHolderStore.anyHuman(id),
    waiting: handoffWaiting,
    chromeAvailable: () => state.hostCaps?.chromeWindow === true,
    mobile: () => phoneEntryView.matches,
    tabs: id => browserUnifyUi?.tabsOf(id) ?? (chromeWindows.has(id) ? [{ targetId: 'window' }] : []),
    openEntry: () => modalRightPane.open(),
    panelClose: () => (filePreview.mounted() === $('workDialog') ? document.querySelector('#filePreview .bu-panel-close:not([hidden])') : null),
    // 近道（Ctrl+Shift+B）は最前面の面に効かせる: 作業のダイアログだけが開いている間はこちら、主の側は dialog[open] で止まる
    blocked: () => document.body.classList.contains('settings') || [...document.querySelectorAll('dialog[open]')].some(d => d !== $('workDialog')) });
  // 「…」は主と同じく 700px 以下で、隠れたパネルの入口を持つ
  modalEntry = entry && { ...entry, paint() { entry.paint(); workMore.hidden = !entry.available(); } };
  workMore.onclick = () => {
    if (contextMenu.isOpenFor(workMore)) return contextMenu.close(true);
    const id = modalPaneTarget(); if (!id) return;
    const r = workMore.getBoundingClientRect();
    showMenu(r.right, r.bottom + 4, [{
      label: chromeLink === 'connected' || chromeWindows.has(id) ? t('browser.unifiedEntryLabel') : (modalRightPane.isOpen() ? t('tabs:address.closePanel') : t('tabs:address.openPagePanel')),
      onClick: () => entry.toggle(workMore) }], null, { alignRight: true });
  };
  const watch = new MutationObserver(() => modalEntry?.paint());
  watch.observe($('workBody'), { attributes: true, attributeFilter: ['data-session-id', 'data-pane-kind'] });
  watch.observe($('workDialog'), { attributes: true, attributeFilter: ['open'] });
}
// いま見ている場所のアドレス（web/view-address.mjs）。通知の一覧・検索・脇の行・スレッドの開閉はここを通り、見ている場所を 1 つで残す。
// 前の回に見ていた場所は、会話を開く（select が残す）前に読んでおく（起動時に Channels の面の位置を戻す）
const savedView = readAddress(localStorage);
let viewRestored = false;
const viewAddress = createViewAddress({ storage: localStorage,
  openSession: async ({ sessionId, uuid }) => {
    channelsUi.setTab('chats');
    await openFromSearch(sessionId, uuid ? { uuid, role: 'assistant', query: '', speaker: 'assistant' } : null);
  },
  openChannels: (detail) => document.dispatchEvent(new CustomEvent('channels:show', { detail })) });
// 通話モード（承認済み 2026-10-06。web/voice/、docs/voice-call.md）。部品を差し込む口は 1 か所ずつ: Chats の会話はこの下の voiceUi.mount、スレッドは web/channels/thread.mjs
const voiceUi = setupVoice({ token, invoke: async (op, args = {}) => cmd('invoke', { op, args }), openSettings: () => { onboarding.open('voice'); voiceSettings.load(); }, available: () => state.voice === true });
const botEnablement = createBotEnablement((op, args) => cmd('invoke', { op, args }));
// bot・Channels・ルーティンの画面（web/channels/index.mjs。docs/channels.md「画面の口」）。client.mjs が持つのはこの 1 つの口だけ
const channelsUi = setupChannels({
  botEnablement,
  lastBotView: () => viewAddress.lastBot,
  voice: voiceUi,
  cmd: (command, args) => cmd(command, args),
  invoke: async (op, args = {}) => cmd('invoke', { op, args }),
  state, filePreview, side, t,
  whenOnline,              // 切れている間、つながり直すのを待つ（入力欄の添付の断片の送り手。web/attach-upload.mjs）
  openImage: (src, caption, path, origin) => openLightbox(src, caption, path, origin),   // 添付の画像を大きく見る（会話と同じライトボックス）
  traceWaitingDraw: (ev, node) => traceWaitingDraw(ev, node, 'thread'),
  permissionCard: (ev, into) => (ev.kind === 'question' ? questionCard(ev, into) : permissionCard(ev, into)),   // 質問も同じ口（bot の質問）
  openSession: (id) => viewAddress.go({ sessionId: id }),
  completionPresenceChanged: () => queueMicrotask(() => channelPresence.report()),
  isForeground: watchingNow,
  // 見ている場所が替わった（Channels の面・スレッドの開閉）・Chats の側へ戻った
  noteView: (view) => {
    viewAddress.note(view);
    queueMicrotask(() => channelPresence.report());
    renderSessions();
  },
  quota: (backend) => usageSource.load(backend),
  composerUsage: ({ chip, column, onVisibility }) => {
    const pop = el('div', 'pop usage-pop');
    pop.id = chip.id.replace(/Chip$/, 'Pop'); pop.setAttribute('role', 'dialog'); pop.hidden = true;
    return setupComposerUsage({ chip, pop, column, onVisibility, hideWithoutBackend: true });
  },
  usageOf: (backend) => usageSource.get(backend),
  agentView: (id) => { const b = state.backends.find((x) => x.id === id); return b ? agentRows.condensed(rowAgent(b)) : null; },
  recentCwds: () => cwdOptions(),   // チャンネルの設定の作業フォルダーの「最近」（入力欄の作業フォルダーと同じ一覧）
  onUsage: (fn) => usageSource.onResult(fn),
  openUsage: () => { onboarding.open('usage'); $('usageTab').click(); },
  // bot の記憶欄の「自動整理: …」から、全 bot 共通の 設定 › bot へ
  openMemory: () => openMemorySettings(),
  // 送信の日時の面の一言（窓を閉じても動き続けるか・ホストの時刻帯）。会話の入力欄と同じ材料
  scheduleEnvironment: async () => {
    const status = await cmd('remoteStatus').catch(() => null);
    const resident = status?.resident;
    return { persistent: !resident?.available || Boolean(status?.enabled && resident.keepRunning), hostZone: state.hostTimeZone };
  },
  // bot のページの接続先の行（入力欄と同じ部品。登録が変わったら connChanged で知らせる）
  conn: connChoices,
  openRoutingAccount: (backend, account) => capsOf(backend).accounts === 'token' ? claudeAccounts.open({ focus: account })
    : capsOf(backend).accounts ? agentAccounts.open(backend, { focus: account }) : null,
  openRoutingConnections: (backend) => openAgentConns(backend),
  noteChats: () => { if (state.current) viewAddress.note({ sessionId: state.current }); queueMicrotask(() => channelPresence.report()); renderSessions(); },
  // 委譲の子の様子（スレッドの入口・作業ログの委譲カード）。Chats と同じ部品を使う（docs/design-system.md「バックグラウンド」「委譲カード」）
  background: {
    watch: (ids) => watchSessions(ids),
    items: (scope) => backgroundItems(scope).filter(i => i.group === 'agent'),
    subscribe: (fn) => { watched.listeners.add(fn); return () => watched.listeners.delete(fn); },
    open: (scope, key) => openWork(key, scope),
    link: (card, input, result, ctx) => linkDelegateCard(card, input, result, ctx),
    mount: (root, scope) => { channelRoots.set(root, scope); },
    paint: () => paintDelegateCards(),
  },
  openSidebar: () => setSidebar(true),
  // ToDo（スレッド・DM の頭。web/channels/thread.mjs・feed.mjs）: Chats の会話と同じ部品を、頭・面・入口だけ替えて作る。道具は後から読む（この下の定義より先に呼ばれるので、関数で包む）
  todo: (o) => {
    const inst = createSessionTodo({
      ...o,
      cmd: (command, args) => cmd(command, args), notify: (text) => notify(text), labelOf: (backend) => labelOf(backend), logo: (backend) => backendLogo(backend, ''),
      openLink: (link) => (link.kind === 'url' ? openExternalLink(link.url) : filePreview.open({ path: link.path, line: null }, null)),
      linkMenu: (x, y, link, missing) => filePreview.menu(x, y, { path: link.path, kind: link.kind === 'dir' ? 'directory' : 'file', sessionId: inst.sessionId(), missing }),
    });
    return inst;
  },
  // スレッドの `!` の行（宛先の bot の会話のシェル）。Chats の行と同じ部品で、出力・終わりは onShellEvent が描き直す
  shellRow: (m) => commandMsg(m),
  showMenu: (x, y, items, title, opts) => showMenu(x, y, items, title, opts),
  renderAssistantMarkdown, renderPresent,
});
// 通知ボタンと通知の一覧（承認済み 2026-10-06。web/notification-inbox.mjs）。件数は notificationsChanged、一覧は notifications.list
const notificationInbox = setupNotificationInbox({
  bell: $('notifBell'), panel: $('notifPanel'), veil: $('notifVeil'),
  invoke: (op, args = {}) => cmd('invoke', { op, args }), t, relTime,
  titleOf: id => { const title = state.sessions.find(s => s.id === id)?.title; return title && title !== '(no title)' ? title : ''; },
  open: target => openFromNotification(target),
  narrow: narrowView, anchor: () => $('sidebar'),
});
// External resource confirmation is available on every screen.
const computerSettings = setupComputerSettings({ cmd: (command, args) => cmd(command, args), getPrefs: () => state.prefs, getHostCaps: () => state.hostCaps, openPage: name => $(`${name}Tab`)?.click() });
const browserSettings = setupBrowserSettings({ cmd: (command, args) => cmd(command, args), getPrefs: () => state.prefs, getAgentLabel: labelOf, getHostCaps: () => state.hostCaps,
  getChromeWaiting: () => [...state.waitingCards.values()].filter(p => p.browserHandoff && !p.remote).map(p => state.sessions.find(s => s.id === p.sessionId)?.title || t("session.untitled")) });
// 通話モードの差し込み口（Chats の会話）。契約は web/voice/index.mjs の冒頭。入力欄・頭・メインの面へは、ここの 1 か所だけで繋ぐ
const voiceWraps = new WeakMap();
voiceUi.mount({
  id: 'chat',
  canStart: () => !retiredHere(),
  header: document.querySelector('body > main > header.top'), headerBefore: $('todoEntry'),
  composer: chatComposer.voiceSlot(),
  main: document.querySelector('body > main'), log: $('log'), overlay: $('logFrame'), replyScope: () => $('log'),
  tail: {
    // 本物の行と同じ入れ物（.mw > 筋 + .mw-body。wrap・place が作る）に入れて、同じ列・同じ幅の規則で出す。「止める」の行も同じ列へ（一度だけ包む）
    place: (node) => place(node.classList.contains('mw') ? node : (voiceWraps.get(node) ?? voiceWraps.set(node, wrap(node)).get(node))), rows: thread,
    isRow: (node) => node.classList.contains('mw') && Boolean(node.querySelector('.m.user')),   // 会話の列の行は .mw の中に .m.user が入る
    markHost: (row) => row.querySelector('.m.user > .who > span'),
    createRow: () => { const m = el('div', 'm user'); m.append(whoLine(t('chat.message.you'), new Date().toISOString(), { actions: false })); const body = el('div', 'body'); m.append(body); return { el: wrap(m), body }; },
  },
  target: () => ({ kind: 'chat', sessionId: state.current && state.current !== freshSessionId ? state.current : null }),
  // 送り先は発言を確定した時の会話（target）。新しい会話の欄（sessionId: null）なら、そのとき会話を作る
  send: (text, target) => submitVoiceText(text, target ? { sessionId: target.sessionId ?? null, fresh: !target.sessionId } : null),
  sendTo: (target, text) => submitVoiceText(text, { sessionId: target.sessionId ?? null }),
  follow: () => { const log = $('log'); if (log.scrollHeight - log.scrollTop - log.clientHeight < 160) log.scrollTop = log.scrollHeight; },
});
// 文中の URL・名前付きのリンクの、行き先の一行と右クリックのメニュー（web/link-menu.mjs）。押したリンクは既定のブラウザーへ（web/link-open.mjs）
setupLinkMenu({ showMenu: (x, y, items, title) => showMenu(x, y, items, title) });
configurePreviewConfirmation({ getPrefs: () => state.prefs, openSettings: () => {
  onboarding.open('browser');
  const heading = $('browserAllowedSites'); heading?.focus({ preventScroll: true }); heading?.scrollIntoView({ block: 'start' });
} });

/** ホストのファイルをパスのまま添付に積む（送らない。ファイルプレビューの「会話で使う」とホストのファイルの面）。積めたら true */
function attachHostFiles(files, o) {
  return chatAttach.attachHost(files, o);
}
$("prompt").addEventListener("input", saveDraftSoon);
$("prompt").addEventListener("blur", flushDraft);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushDraft(); });
addEventListener("pagehide", () => saveDraft().catch(() => {}));

// ---------------------------------------------------------------- 添付
// present の逆方向。AI が人間に見せるのと同じ流れに、人間からも置けるようにする（設計メモ §7）。
// 添付は字の欄の、置いた位置の 1 行の印（[添付] パス）として持つ（web/md-editor.mjs、ADR 0060）。state.attached が添付の実体
// （パス・名前・出どころ）、文中の位置は本文が持つ。文中に無い添付（古い下書き・平文の間に足したもの）は「文末に付く」で、
// 送るときに末尾へ印を足す。会話に載るのは送信のとき（runTurn の attachments → present）。
// 札・入口・一覧・送っている途中のものは入力欄の部品（web/composer/attachments.mjs の chatAttach）が持つ。

/** 添付の札に出どころを付けるか（null ならホストの画面で、付けない）。composer-layout.mjs の attachSources */
const currentAttachSources = () => attachSources({ remote: window.plyRemote, osActions: state.hostCaps?.osActions });

const attachedKey = (path) => `p:${normalizeAttachmentPath(path)}`;
const attachedByPath = (path) => chatAttach.byPath(path);
/** 添付の印の言語（会話の言語。まだ決まっていない会話は画面の言語） */
const composerAgentLang = () => state.sessions.find(s => s.id === state.current)?.agentLocale ?? uiLang;

/**
 * この会話の、まだ届いていない添付（送信中・失敗）。札を外した（やめた）ものは数えない。
 * 新しい会話を作っている間（state.current が null）に始めたものは持ち主が null で、会話ができたら adoptUploads がその id へ付け替える
 */
function uploadsHere() {
  return chatAttach.here();
}
/**
 * 新しい会話の欄（持ち主が null）で始めた添付の持ち主を、できた会話 id にする。会話を開く（select の fresh）のと同時に呼ぶので、
 * 作成中から作成後へ変わる間も「送っている途中の添付がある」判定（uploadsHere・uploadBlockReason）が途切れない
 */
function adoptUploads(id) {
  chatAttach.adoptOwner(null, id);
}
/** 送れない理由（送信中・失敗の添付があるとき）。無ければ null */
function uploadBlockReason() {
  return chatAttach.blockReason();
}
/** 添付を字の欄の位置の順に並べる。文中に無いものは後ろ（文末に付く） */
function orderedAttachments() {
  return chatAttach.ordered();
}
/**
 * 添付の実体が替わった。文中に無い添付（古い下書き・予定から戻したもの）は字の欄の末尾に札で置き（一覧の面は無い。ADR 0252）、
 * 送信ボタンの状態を合わせる。字の欄の値を入れた後に呼ぶ
 */
function renderAttached() {
  chatAttach.placeTail();
  chatAttach.render();
}
/** 送れない理由を知らせたとき、理由の札（送信中・失敗）を短く強調する */
function flashAttachEntry() {
  chatAttach.flash();
}
/**
 * 送っている間に別の会話へ移った添付を、その会話の下書きに積む（位置は持たない: 文末に付く）。"" は持ち主の会話が無い欄の下書き。
 * 保存できなければ例外のまま返す（部品が札を消さず、本当の理由つきの失敗にする）
 */
async function adoptAttachment(owner, item) {
  const key = owner ?? "";
  const draft = state.drafts.get(key) ?? { text: "", attached: [] };
  await persistDraft(key, { ...draft, attached: [...(draft.attached ?? []), item], version: 2, dirty: true });
}

// 切れている間に待っている断片の送り手。ready で起こす（attach-upload.mjs の online）
const onlineWaiters = new Set();
function whenOnline(err) {
  if (transport.connected) return Promise.reject(err);   // 切れたのではない失敗
  return new Promise((res, rej) => {
    const done = () => { clearTimeout(timer); onlineWaiters.delete(done); res(); };
    const timer = setTimeout(() => { onlineWaiters.delete(done); rej(err); }, 120_000);
    onlineWaiters.add(done);
  });
}

/**
 * 画像を大きく見る。会話の present・生成画像・本文の画像も入力欄の添付も同じ。
 * 下端に所在（フルパスとコピー）と操作（右パネルで開く・エクスプローラーで表示・保存）を並べる。
 * パスが分からない画像（data URI だけ）は保存だけ。origin は会話の中の元の画像（発言の時刻で相対パスを解く）
 */
let lightboxFile = null;
function openLightbox(src, caption, path, origin) {
  const d = $("lightbox");
  d.querySelector("img").src = src;
  d.querySelector(".lb-cap").textContent = caption ?? "";
  lightboxFile = path ? { path, element: origin ?? null } : null;
  const where = d.querySelector(".lb-path");
  where.hidden = !path;
  d.querySelector(".lb-path-text").textContent = path ?? "";
  d.querySelector(".lb-path-text").title = path ?? "";
  d.querySelector(".lb-panel").hidden = !path;
  d.querySelector(".lb-reveal").hidden = !path || state.osActions !== true;
  // 既定のアプリで開く: ホストの画面で、実体（添付なら uploads の中のファイル）が許した種類のときだけ。サーバーに聞いてから出す
  const openDefault = d.querySelector(".lb-default");
  openDefault.hidden = true;
  const asked = lightboxFile;
  if (asked) filePreview.defaultAppAllowed({ path, element: origin ?? null }).then((ok) => { if (ok && lightboxFile === asked && d.open) openDefault.hidden = false; });
  const save = d.querySelector(".lb-save");
  const name = (path ?? caption ?? "image").split(/[\\/]/).at(-1) || "image";
  // 絶対パスは認証付きの /local-file?download=1、パスの無い画像は data URI をそのまま保存する
  const absolute = path && /^(?:[a-z]:[\\/]|\/)/i.test(path);
  save.hidden = !absolute && !/^data:image\//.test(src);
  save.onclick = (e) => { e.preventDefault(); download(absolute ? fileDownloadUrl(path, state.current) : src, name); };
  d.showModal();
}

/** この端末のファイルを添付として送る（ドロップ・貼り付け・クリップの「ファイル…」）。web/composer/attachments.mjs の attachFiles */
function attachFiles(files, o) {
  return chatAttach.attachFiles(files, o);
}
/**
 * 入力欄の高さの上限を決める。1 行から始めて中身に合わせて伸び（CSS）、上限はマウス 10 行・タッチ 6 行（promptMaxLines）。
 * その先は欄の中でスクロールする（送信の行は常に見える）。画面が低いとき（キーボードが出ている）は画面の 40% でも止める
 */
function fitPrompt() {
  chatComposer.fit();
}

function wireDropZone() {
  // + → 「この端末から / ホストから」のメニュー（web/attach-menu.mjs）。ホストの PC の画面でも同じ面を出す（ADR 0252）。
  // 「ファイル…」は隠した file input。選んだものはドロップ・貼り付けと同じ列に入る。フォルダーを送るのはリモートの窓だけ
  attachMenu = setupAttachMenu({
    button: $("attach"), sources: () => currentAttachSources() ?? { folder: false }, upload: folderUpload, pickFiles: () => $("fileIn").click(), recent: cwdOptions, cmd,
    hostName: () => remoteInfo(window.plyRemote)?.host ?? state.hostCaps?.hostName ?? "",
    startDir: () => state.cwd.trim(),
    attachHost: (files) => { if (attachHostFiles(files)) $("prompt").focus(); },
  });
  // クリップを押す前の字の欄の位置を覚える（メニューやファイルの選択でフォーカスが移っても、そこへ札を置く）
  $("attach").addEventListener("pointerdown", chatAttach.rememberAt, true);
  $("attach").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") chatAttach.rememberAt(); }, true);
  syncAttachButton();
  $("fileIn").onchange = () => { attachFiles([...$("fileIn").files]); $("fileIn").value = ""; };
  // 会話に載った画像も同じライトボックスで大きく見る
  const zoomImage = (e) => {
    const zoom = e.target.closest(".msg-att-zoom");
    const img = zoom ? zoom.querySelector("img") : e.target.closest(".present-body > img, .tc-preview > img, .md-img");
    if (img) openLightbox(img.src, img.alt, img.dataset.filePath, img);
  };
  log.addEventListener("click", zoomImage);
  // サブエージェントの会話（作業のダイアログ）の画像も。ライトボックスはダイアログの上に重なる
  $("workBody").addEventListener("click", zoomImage);
  const lb = $("lightbox");
  lb.addEventListener("click", (e) => {
    if (e.target === lb || e.target.closest("[data-close]")) lb.close();
  });
  lb.querySelector(".lb-copy").onclick = (e) => copyText(e.currentTarget, lightboxFile?.path ?? "", t("files.menu.copyPath"));
  lb.querySelector(".lb-panel").onclick = () => {
    const target = lightboxFile;
    if (!target) return;
    lb.close();
    // 作業のダイアログの画像なら、ダイアログも閉じないと右パネルがその裏に隠れる
    target.element?.closest("dialog[open]")?.close();
    filePreview.open({ path: target.path, line: null }, target.element?.isConnected ? target.element : null);
  };
  lb.querySelector(".lb-reveal").onclick = () => { if (lightboxFile) filePreview.reveal(lightboxFile); };
  lb.querySelector(".lb-default").onclick = () => { if (lightboxFile) filePreview.openDefault(lightboxFile); };
  const zone = document.querySelector("main");
  let depth = 0;
  const show = (on) => zone.classList.toggle("dropping", on);
  // Channels の画面（#channelsView）に落としたファイルは、そこの入力欄（web/channels/ch-attachments.mjs）が受ける。Chats の入力欄へは入れない
  // （受け口の無い所へ落としたときも、ブラウザーがファイルを開いて画面を離れないよう、既定の動作だけは止める）
  const inChannels = (e) => Boolean(e.target?.closest?.("#channelsView"));
  zone.addEventListener("dragenter", (e) => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    if (!inChannels(e)) { depth++; show(true); }
  });
  zone.addEventListener("dragover", (e) => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    if (!inChannels(e)) e.dataTransfer.dropEffect = "copy";
  });
  zone.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; show(false); } });
  zone.addEventListener("drop", (e) => {
    if (!e.dataTransfer.files?.length) return;
    e.preventDefault();
    if (inChannels(e)) return;
    depth = 0; show(false);
    // リモートの窓にフォルダーを落としたら、添付するか作業フォルダーとして送るかを聞く。
    // webkitGetAsEntry はイベントの中でしか読めないので、先に取っておく
    if (folderUpload) {
      const entries = [...e.dataTransfer.items].map((i) => (i.kind === "file" ? i.webkitGetAsEntry?.() : null)).filter(Boolean);
      if (entries.some((x) => x.isDirectory)) { dropFolder(entries); return; }
    }
    // 字の欄の上に落としたら、その位置へ。それ以外はキャレットの位置
    attachFiles([...e.dataTransfer.files], { at: composerEditor.posFromPoint(e.clientX, e.clientY) });
  });
  // 貼り付けで渡すファイル（スクショを撮ってそのまま貼る動線）は、部品が字の欄で受ける（chatAttach.bind）
}

/** リモートの窓に落としたフォルダー（最初のフォルダーを送る。添付はフォルダーの中のファイルと、一緒に落としたファイル） */
async function dropFolder(entries) {
  const dir = entries.find((x) => x.isDirectory);
  let picked;
  try { picked = await entriesFromDirectory(dir); }
  catch (e) { composerError(t("upload.dropFailed", { error: e?.message ?? String(e) })); return; }
  const excludes = folderUpload.state.excludes;
  const sum = summarize(picked.entries, excludes);
  const choice = await askDroppedFolder({ name: picked.name, files: sum.files, bytes: sum.bytes, excludes });
  if (choice === "send") {
    if (folderUpload.busy) { composerError(t("upload.busy")); attachMenu?.openUpload(); return; }
    folderUpload.choose(picked, { makeCwd: true });
    attachMenu?.openUpload();
  } else if (choice === "attach") {
    const loose = await Promise.all(entries.filter((x) => x.isFile).map((x) => new Promise((res) => x.file(res, () => res(null)))));
    attachFiles([...sum.included.map((x) => x.file), ...loose.filter(Boolean)]);
  }
}

// ---------------------------------------------------------------- 右クリックのメニュー
// サブメニューはホバーで右へ展開。端では左へ返し、クリックとキーボードでも辿れる。

const contextMenu = createContextMenu();
const closeMenu = () => contextMenu.close();
function showMenu(x, y, items, title, opts) { side.closePops(); return contextMenu.open(x, y, items, title, opts); }

/** クリップボードへ写し、結果を脇の帯に出す（脇の行のメニューの操作）。done / failed は出す文 */
const copy = (text, done, failed) => {
  navigator.clipboard?.writeText(String(text ?? ""))
    .then(() => sideNote(done, { failed: false }))
    .catch(() => sideNote(failed));
};

function setStatusOf(sessionId, status) {
  const s = state.sessions.find((x) => x.id === sessionId);
  if (s) return changeStatus(s, status);
  cmd("setStatus", { sessionId, status, reasonKey: "menu" })
    .catch((e) => sideNote(t("session.statusFailed", { error: e.message })));
}

// ---------------------------------------------------------------- グループ（fork のまとまり、§4.1）
// グループは持ち物ではなく、親子・状態・「人が外した印」から決まる。だから操作は 2 つしかない:
// 状態を変える（setStatus）と、外した印を付け外しする（setGrouped）。
// 状態が黙って動く操作なので、どれも脇の下に「元に戻す」を出す。

const rowLabel = (s) => (s.title && s.title !== "(no title)" ? s.title : t("session.untitled"));
const statusWord = (st) => st || t("session.status.none");
const pendingRows = new Map();
const pendingPatches = new Map();
const pendingStatuses = new Map();
const pendingStatusRenames = new Map();
const pendingDeletedRows = new Map();

function pendingAfterDelay(entry, repaint = renderSessions) {
  const timer = setTimeout(() => { entry.visible = true; repaint(); }, 150);
  return () => clearTimeout(timer);
}

/** Keep local changes while an older listSessions response is in flight. */
function applyPendingPatches(sessions) {
  return overlaySessions(sessions, new Map([...pendingPatches, ...moveLanes.patches()]), pendingDeletedRows);
}
function applyPendingStatuses(statuses) {
  return statuses.map(s => pendingStatusRenames.has(s.status) ? { ...s, status: pendingStatusRenames.get(s.status) } : s);
}

/**
 * 行の移動は web/sidebar-moves.mjs の列に並べる。画面へは受理した瞬間に最新の移動先を出し、保存は行ごとに 1 本ずつ流す。
 * 保存の完了は一覧と入力欄の取り直しを待たない（取り直しは裏で走る）。
 */
const moveLanes = createMoveLanes({
  onChange: () => { syncMoveRows(); renderSessions(); },
  describe: ({ queued, target }) => (queued ? t('pending.movingTo', { status: statusWord(target) }) : t('pending.moving')),
  stamp: () => refreshVersion,
});
/** 最後に受け取ったサーバーの一覧の、移動で動く項目（失敗した移動を戻す先の正本） */
const serverMoveFields = new Map();
function syncMoveRows() {
  // 削除を受理した行は「削除中」の印を保つ（移動の印で上書きしない）
  for (const [id, entry] of moveLanes.entries) if (!pendingDeletedRows.has(id)) pendingRows.set(id, entry);
  for (const [id, entry] of pendingRows) if (entry.kind === 'move' && !moveLanes.entries.has(id)) pendingRows.delete(id);
}

/**
 * 移動を受理する。rows・patches・run は受理の時点で確定したものを渡す（run の中で画面の状態を読み直さない）。
 * coalesceKey が同じで、まだ送っていない移動は、この最新の 1 件へまとまる
 */
async function sidebarChange({ rows, patches, run, success, retry, coalesceKey }) {
  rows = [...new Map(currentRows(rows, state.sessions).map(row => [row.id, row])).values()];
  if (rows.some(row => pendingDeletedRows.has(row.id))) return;
  side.showUndo(null);
  const before = snapOf(rows);
  for (const row of rows) Object.assign(row, patches.get(row.id) ?? {});
  const result = await moveLanes.accept({ rows, patches, before: new Map(before.map(b => [b.sessionId, b])), coalesceKey, run });
  if (result.status === 'superseded') return;
  const settledRows = !rows.some(row => moveLanes.isActive(row.id));
  // 全対象の意図が後続の移動に覆われていれば、失敗は札にしない（最新の意図がこの後に保存される）。一部の行だけ覆われるなら、覆われない行の失敗は知らせる
  const covered = rows.every(row => moveLanes.isActive(row.id));
  const snapshots = [...result.before.values()];
  if (result.status === 'done') {
    renderSessions();
    refresh().catch(() => {});
    // 先行の失敗が一部だけ保存できていたかもしれない行（uncertain）は、戻す先が確かでない。確かでない過去の値を「元に戻す」として書かない
    if (success && settledRows && !snapshots.some(b => b.uncertain)) side.showUndo(success, () => restore(snapshots));
    return;
  }
  // 失敗: 列に残る移動 → 最後に受け取ったサーバーの値 → 操作前の値、の順で戻す（後から来た移動・別の端末の変更を古い値で上書きしない）。
  // 途中まで保存できていることもあるので、サーバーへ逆向きの書き込みはせず、一覧を取り直して正本に合わせる
  state.sessions = revertFailed(state.sessions, snapshots, result.patches, serverMoveFields, id => moveLanes.patchFor(id));
  renderSessions();
  for (const row of rows) document.querySelector(`[data-session="${CSS.escape(row.id)}"]`)?.classList.add('pending-bounce');
  refresh().catch(() => {});
  const reason = result.error?.message ?? String(result.error);
  // 再試行は操作の全対象をやり直す。後続の移動に覆われた行まで巻き戻さないよう、再試行の札は全対象が落ち着いたときだけ付ける
  if (settledRows) side.showUndo(t('pending.failed', { reason }), retry, { retry: true });
  else if (!covered) sideNote(t('pending.failed', { reason }));
}

/** 取り消し用に、触る前の状態と所属を覚える */
const snapOf = (rows) => rows.map((s) => ({ sessionId: s.id, status: s.status ?? "", ungrouped: Boolean(s.ungrouped) }));

/** 覚えた通りに戻す。1 本ずつ戻すので、途中の伝播（根を動かすと中も動く）は起こさない。全部の応答が決着してから結果を返す */
function restoreServer(before) {
  return settleAll(before.map(async (b) => {
    await cmd("setStatus", { sessionId: b.sessionId, status: b.status, reasonKey: "undo", alone: true });
    await cmd("setGrouped", { sessionId: b.sessionId, ungrouped: b.ungrouped });
  }));
}
/** 元に戻す。ほかの移動と同じ列に並べるので、保存中の移動と重ならない */
function restore(before) {
  // 受理の時点で一覧に居る行だけを戻す（消えた行へは書かない。表示の対象と保存の対象を同じにする）
  const rows = before.map(b => state.sessions.find(row => row.id === b.sessionId)).filter(Boolean);
  const live = before.filter(b => rows.some(row => row.id === b.sessionId));
  if (!live.length) return;
  return sidebarChange({ rows, patches: new Map(live.map(b => [b.sessionId, { status: b.status, ungrouped: b.ungrouped }])),
    run: () => restoreServer(live), retry: () => restore(before) });
}

/** その行と同じグループに居る行（描画と同じ規則。web/family.mjs） */
function groupOf(root) {
  const fam = familiesOf(state.sessions, state.sessions).find((f) => f.root.id === root.id);
  return fam ? [fam.root, ...fam.kin] : [root];
}

/**
 * 行の状態を変える。グループの根なら、まとまりごと移る（サーバが根の移動として広げる）。
 * 中の行なら、その 1 本だけが出る。どちらも脇の下に「元に戻す」を出す
 */
function changeStatus(s, status) {
  const fam = familiesOf(state.sessions, state.sessions).find((f) => f.kin.length && f.root.id === s.id);
  if (fam) return moveGroup(s, status);
  const wasIn = familiesOf(state.sessions, state.sessions).some((f) => f.kin.some((k) => k.id === s.id));
  return sidebarChange({ rows: [s], patches: new Map([[s.id, { status }]]),
    run: () => cmd("setStatus", { sessionId: s.id, status, reasonKey: "manual", alone: true }),
    success: wasIn ? t("session.undo.statusLeft", { title: rowLabel(s), status: statusWord(status) }) : t("session.undo.status", { title: rowLabel(s), status: statusWord(status) }),
    retry: () => changeStatus(s, status), coalesceKey: `status:${s.id}` });
}

/** グループごと別の状態へ。中の会話も一緒に動く（サーバが根の移動として広げる） */
function moveGroup(root, status) {
  const rows = groupOf(root);
  return sidebarChange({ rows, patches: new Map(rows.map(s => [s.id, { status }])),
    run: async () => {
      await cmd("setStatus", { sessionId: root.id, status, reasonKey: "groupMove", alone: true });
      await settleAll(rows.filter(row => row.id !== root.id).map(row => cmd("setStatus", { sessionId: row.id, status, reasonKey: "groupMove", alone: true })));
    },
    success: t("session.undo.groupMoved", { title: rowLabel(root), status: statusWord(status), count: rows.length }),
    retry: () => moveGroup(root, status), coalesceKey: `status:${root.id}` });
}

/** グループから外す / 戻す。外すだけなら状態は動かさない */
function setGrouped(s, ungrouped) {
  return sidebarChange({ rows: [s], patches: new Map([[s.id, { ungrouped }]]),
    run: () => cmd("setGrouped", { sessionId: s.id, ungrouped }),
    success: ungrouped ? t("session.undo.left", { title: rowLabel(s) }) : t("session.undo.rejoined", { title: rowLabel(s) }),
    retry: () => setGrouped(s, ungrouped), coalesceKey: `grouped:${s.id}` });
}

/** そのグループへ入れる。状態を根に合わせるところまでが 1 つの操作 */
function joinGroup(s, root) {
  s = state.sessions.find(row => row.id === s.id) ?? s;
  root = state.sessions.find(row => row.id === root.id) ?? root;
  const rows = groupOf(s);
  const status = root.status ?? '';
  return sidebarChange({ rows, patches: new Map(rows.map(row => [row.id, { status, ungrouped: false }])),
    run: async () => {
      await cmd("setGrouped", { sessionId: s.id, ungrouped: false });
      await settleAll(rows.map(row => cmd("setStatus", { sessionId: row.id, status, reasonKey: row.id === s.id ? "joinGroup" : "groupMove", alone: true })));
    },
    success: t("session.undo.joined", { title: rowLabel(s), group: rowLabel(root), status: statusWord(status) }),
    retry: () => joinGroup(s, root), coalesceKey: `join:${s.id}` });
}

/** グループを解除する。中の会話は独立した行になり、状態はそのまま */
function ungroupFamily(root, members) {
  return sidebarChange({ rows: members, patches: new Map(members.map(m => [m.id, { ungrouped: true }])),
    run: () => settleAll(members.map(m => cmd("setGrouped", { sessionId: m.id, ungrouped: true }))),
    success: t("session.undo.ungrouped", { title: rowLabel(root), count: members.length }),
    retry: () => ungroupFamily(root, members), coalesceKey: `ungroup:${root.id}` });
}

/** 散らばっている枝をまとめてグループにする。状態は根に揃える */
function gatherKin(root, loose) {
  root = state.sessions.find(row => row.id === root.id) ?? root;
  loose = loose.map(m => state.sessions.find(row => row.id === m.id) ?? m);
  const rows = [root, ...loose];
  const status = root.status ?? '';
  const different = new Set(rows.filter(m => (m.status ?? null) !== (root.status ?? null)).map(m => m.id));
  return sidebarChange({ rows, patches: new Map(rows.map(m => [m.id, { ungrouped: false, status }])),
    run: () => settleAll(rows.map(async (m) => {
    await cmd("setGrouped", { sessionId: m.id, ungrouped: false });
    if (different.has(m.id)) {
      await cmd("setStatus", { sessionId: m.id, status, reasonKey: "mergeBranches", alone: true });
    }
  })), success: t("session.undo.gathered", { title: rowLabel(root), count: loose.length, status: statusWord(status) }),
    retry: () => gatherKin(root, loose), coalesceKey: `gather:${root.id}` });
}

/** その行の系譜（fork でつながった会話。グループに入っているかどうかは見ない） */
function kinOf(s) {
  const byId = new Map(state.sessions.map((r) => [r.id, r]));
  const rootOf = (r) => {
    let cur = r;
    const seen = new Set([r.id]);
    for (let i = 0; i < 64; i++) {
      const p = cur.parent?.sessionId;
      if (!p || seen.has(p) || !byId.has(p)) break;
      seen.add(p);
      cur = byId.get(p);
    }
    return cur;
  };
  const root = rootOf(s);
  return { root, all: state.sessions.filter((r) => rootOf(r).id === root.id) };
}

/** 行の右クリックに出すグループの項目。当てはまらないときは何も出さない */
function groupItems(s) {
  const fams = familiesOf(state.sessions, state.sessions);
  const mine = fams.find((f) => f.kin.length && (f.root.id === s.id || f.kin.some((k) => k.id === s.id)));
  if (mine && mine.root.id === s.id) {
    const members = [mine.root, ...mine.kin];
    return [{ label: t("session.menu.ungroup"), hint: t("session.menu.count", { count: members.length }), onClick: () => ungroupFamily(mine.root, members) }];
  }
  if (mine) return [{ label: t("session.menu.leaveGroup"), hint: t("session.menu.keepStatus"), onClick: () => setGrouped(s, true) }];
  // 外に居る行。入れる先（同じ系譜にできているグループ）があれば入れる、無ければ枝をまとめる
  const { root, all } = kinOf(s);
  if (all.length < 2) return [];
  const host = fams.find((f) => f.kin.length && all.some((r) => r.id === f.root.id));
  if (host) return [{ label: t("session.menu.joinGroup", { title: rowLabel(host.root) }), hint: t("session.menu.joinStatus", { status: statusWord(host.root.status) }),
    onClick: () => joinGroup(s, host.root) }];
  const loose = all.filter((r) => r.id !== root.id);
  return [{ label: t("session.menu.gather"), hint: t("session.menu.count", { count: loose.length }), onClick: () => gatherKin(root, loose) }];
}

/** 親の会話の操作に、グループごとの状態変更を加える。 */
function familyMenu(root, members, x, y) {
  const count = members.length;
  const ungroup = t("session.menu.ungroup");
  rowMenu(root, x, y, [
    // 絞り込みで元の親が隠れた場合も、表示中のまとまりを解除できる。
    ...(groupItems(root).some(item => item.label === ungroup) ? [] : [
      { label: ungroup, hint: t("session.menu.count", { count }), onClick: () => ungroupFamily(root, members) },
    ]),
    { label: t("session.menu.groupStatus"), hint: statusWord(root.status), sub: () => [
      { input: { placeholder: t("session.menu.newStatus"), onCommit: (v) => moveGroup(root, v) } },
      ...side.statusChoices().map((k) => ({ label: k, hint: t("session.menu.count", { count }), checked: k === root.status, onClick: () => moveGroup(root, k) })),
      { sep: true },
      { label: t("session.menu.clearStatus"), onClick: () => moveGroup(root, "") },
    ] },
  ]);
}

/** 会話を消す。未送信は deleteUnsentSession、送った会話は deleteSession（sessions.delete。ADR 0147） */
async function deleteSessionRow(s, command = 'deleteUnsentSession') {
  const pending = { kind: 'delete', text: t('pending.deleting'), visible: false };
  pendingRows.set(s.id, pending);
  pendingDeletedRows.set(s.id, s);
  renderSessions();
  const cancel = pendingAfterDelay(pending);
  try {
    // 受理済みの移動（待っているものも含む）の保存が決着してから消す（削除済みの会話へ移動の保存が走らない）。
    // 削除を受理した後の新しい移動は sidebarChange が受けない
    await moveLanes.idle(s.id);
    await cmd(command, { sessionId: s.id });
    state.drafts.delete(s.id);
    try { localStorage.setItem(DRAFT_STORE, JSON.stringify([...state.drafts])); } catch {}
    const row = document.querySelector(`[data-session="${CSS.escape(s.id)}"]`);
    if (row) { row.style.height = `${row.offsetHeight}px`; row.getBoundingClientRect(); row.classList.add('pending-gone'); await new Promise(resolve => setTimeout(resolve, 240)); }
    pendingRows.delete(s.id); pendingDeletedRows.delete(s.id);
    state.sessions = state.sessions.filter(row => row.id !== s.id);
    renderSessions();
    await refresh().catch(() => {});
  } catch (e) {
    pendingRows.delete(s.id); pendingDeletedRows.delete(s.id);
    await refresh().catch(() => {});
    renderSessions();
    document.querySelector(`[data-session="${CSS.escape(s.id)}"]`)?.classList.add('pending-bounce');
    side.showUndo(t('pending.failed', { reason: e.message }), () => deleteSessionRow(s, command), { retry: true });
  } finally { cancel(); }
}

/**
 * 会話の操作のメニュー（脇の行の右クリック・「…」、701px以上のタイトル行の「…」）。lead は先頭への追加項目。
 */
function rowMenu(s, x, y, lead = []) {
  let vocab = null, efforts = null, conns = null;
  let waitingVisible = false;
  const known = side.statusChoices();   // 脇の見出しと同じ候補（web/side.mjs の statusChoices）
  const parentId = s.parent?.sessionId;
  const parent = parentId ? state.sessions.find(row => row.id === parentId) : null;
  // 枝の行き来。親があるか子がある行だけ。家族は開いている間に取り寄せる（メニューは同期で組む）
  const hasKin = Boolean(parentId) || state.sessions.some((z) => z.parent?.sessionId === s.id);
  let kin = null;
  if (hasKin) cmd("lineage", { sessionId: s.id }).then((r) => { kin = r; }).catch(() => {});
  const kinItems = () => !kin ? [{ label: t("session.menu.loading") }]
    : kin.sessions.map((r) => ({ label: r.title && r.title !== "(no title)" ? r.title : t("session.untitled"),
        hint: r.id === s.id ? t("session.menu.thisRow") : r.parent?.sessionId ? t("session.menu.branch") : t("session.menu.root"), checked: r.id === state.current, onClick: () => openConversation(r.id) }));
  const paint = () => {
  const mode = vocab ? selectedMode(s, s.nextSettings?.backend ?? s.backend, vocab.modes) : '';
  const items = [
    ...lead, ...(lead.length ? [{ sep: true }] : []),
    // 頭の「…」（開いている会話。先頭に「開く」の見出しを足したとき）では、同じ語の「開く」（この会話を開く）を出さない
    ...(lead.length && s.id === state.current ? [] : [{ label: t("session.menu.open"), onClick: () => openConversation(s.id) }]),
    ...(parentId ? [{ label: t("session.menu.openParent"), hint: parent ? rowLabel(parent).slice(0, 20) : "", onClick: () => openConversation(parentId) }] : []),
    ...(hasKin ? [{ label: t("session.menu.branches"), sub: kinItems }] : []),
    { label: t("session.menu.rename"), sub: () => [
      { input: { placeholder: t("session.menu.newTitle"), value: s.title === "(no title)" ? "" : s.title, onCommit: (v) =>
        cmd("setTitle", { sessionId: s.id, title: v, reasonKey: "menu" })
          .catch((e) => sideNote(t("session.titleFailed", { error: e.message }))) } },
    ] },
    { label: t('compaction.compact'), disabled: !capsOf(s.nextSettings?.backend ?? s.backend).compact,
      note: !capsOf(s.nextSettings?.backend ?? s.backend).compact ? t('compaction.agentManaged', { agent: labelOf(s.nextSettings?.backend ?? s.backend) }) : '',
      onClick: () => cmd('compactConversation', { sessionId: s.id }).catch(error => showRowCompactionError(s, error)) },
    ...(!capsOf(s.nextSettings?.backend ?? s.backend).compact ? [] : [{ label: t('compaction.disableConversation'), checked: Boolean(s.autoCompactionOff),
      onClick: () => cmd('setConversationAutoCompaction', { sessionId: s.id, off: !s.autoCompactionOff })
        .then(({ off }) => { s.autoCompactionOff = off; renderSessions(); }).catch(error => showRowCompactionError(s, error, true)) }]),
    { label: t("session.menu.changeStatus"), hint: s.status ?? t("session.status.none"), sub: () => [
      { input: { placeholder: t("session.menu.newStatus"), onCommit: (v) => setStatusOf(s.id, v) } },
      ...known.map((k) => ({ label: k, checked: k === s.status, onClick: () => setStatusOf(s.id, k) })),
      { sep: true },
      { label: t("session.menu.clearStatus"), onClick: () => setStatusOf(s.id, "") },
    ] },
    // 会話の設定を誰がいつ変えたか（AI が変えた状態・タイトルもここで辿れる。会話の中には行を出さない。ADR 0067）
    { label: t("changeLog.menu"), onClick: () => showChangeLog(s) },
    ...(capsOf(s.backend).fork === false ? [] : [{ label: t("session.menu.forkTail"), disabled: Boolean(s.deletedBot), onClick: () => forkTail(s.id) }]),
    ...groupItems(s),
    { sep: true },
    { label: t("session.menu.mode"), pending: !vocab && waitingVisible, hint: vocab?.modes[mode]?.label ?? mode, sub: () =>
      Object.entries(vocab?.modes ?? {}).map(([id, m]) => ({
        label: m.label, hint: m.note, checked: id === mode,
        onClick: () => (s.nextSettings?.backend && s.nextSettings.backend !== s.backend
          ? cmd("setTurnSettings", { sessionId: s.id, backend: s.nextSettings.backend, mode: id, rememberMode: true })
          : cmd("setMode", { sessionId: s.id, mode: id, reasonKey: "menu" }))
          .then(refresh).catch((e) => sideNote(t("session.menu.modeFailed", { error: e.message }))),
      })) },
    // 名前は版付き（入力欄のチップと同じ）。「既定に従う」には実際に当たるモデルを添える。隠した別名は選んでいるときだけ。
    // 段違いを系統にまとめた一覧（antigravity）は系統ごとに 1 行（composer-labels.mjs の modelRowIds）
    { label: t("session.menu.model"), pending: !vocab && waitingVisible, hint: vocab ? (endpointOf(s) && (s.nextSettings?.model ?? s.model) ? compatModelText(s.nextSettings?.model ?? s.model) : resolvedModel(vocab.models, s.nextSettings?.model ?? s.model ?? "").label) : '', sub: () =>
      Object.entries(vocab?.models ?? {}).filter(([id]) => id === "" || modelRowIds(vocab.models, s.nextSettings?.model ?? s.model ?? "").includes(id)).map(([id, m]) => ({
        label: id === "" && m.resolvesTo ? `${m.label}（${vocab?.models[m.resolvesTo]?.label ?? m.resolvesTo}）` : m.label,
        hint: m.note, checked: id === (s.nextSettings?.model ?? s.model ?? ""),
        onClick: () => cmd("setTurnSettings", { sessionId: s.id, backend: s.nextSettings?.backend ?? s.backend, model: id, rememberModel: true })
          .then(refresh).catch((e) => sideNote(t("session.menu.modelFailed", { error: e.message }))),
      })) },
    ...(conns ?? (capsOf(s.nextSettings?.backend ?? s.backend).compatEndpoints || capsOf(s.nextSettings?.backend ?? s.backend).accounts ? [{ label: t('session.menu.endpoint'), pending: waitingVisible, sub: () => [] }] : [])),
    { sep: true },
    { label: t("session.menu.effort"), pending: !efforts && waitingVisible, hint: efforts ? ((s.nextSettings?.effort ?? s.effort) || efforts[""]?.resolvesTo || t("chat.model.default")) : '', sub: () =>
      Object.entries(efforts ?? {}).map(([effort, m]) => ({
        label: effort === "" && m.resolvesTo ? `${m.label}（${m.resolvesTo}）` : m.label,
        hint: m.note, checked: effort === (s.nextSettings?.effort ?? s.effort ?? ""),
        onClick: () => cmd("setTurnSettings", { sessionId: s.id, effort, rememberEffort: true })
          .then(refresh).catch(e => sideNote(t("session.menu.effortFailed", { error: e.message }))),
      })) },
    // サイドバーの全操作メニューにも git の入口を残す。
    ...(s.id === state.current && narrowView.matches && !phoneView.matches && state.git.data ? [{ label: t('git.entry'), hint: branchLabel(state.git.data), onClick: () => gitPanel?.open($('sessionMore')) }] : []),
    { label: t("session.menu.copyCwd"), hint: s.cwd ?? "", onClick: () => copy(s.cwd, t("session.menu.cwdCopied"), t("session.menu.cwdCopyFailed")) },
    { label: t("session.menu.copyId"), onClick: () => copy(s.id, t("session.menu.idCopied"), t("session.menu.idCopyFailed")) },
    ...(s.unsent ? [{ label: t("session.menu.deleteUnsent"), sub: () => [
      { label: t("session.menu.deleteWithDraft"), onClick: () => deleteSessionRow(s) },
    ] }] : [{ label: t("session.menu.delete"), onClick: () => confirmDeleteSession(s, x, y) }]),
  ];
  return items;
  };
  const title = s.title && s.title !== "(no title)" ? s.title : t("session.untitled");
  const update = showMenu(x, y, paint(), title);
  const repaint = () => update(paint(), title);
  setTimeout(() => { waitingVisible = true; repaint(); }, 150);
  const bid = s.nextSettings?.backend ?? s.backend;
  (async () => { try { vocab = await loadVocab(bid, s.nextSettings?.account ?? s.claudeAccount ?? '', s.nextSettings?.cwd || s.cwd || ''); } catch { vocab = { modes: {}, models: {} }; } repaint(); })();
  effortsLoader.load({ backend: bid, account: s.nextSettings?.account ?? s.claudeAccount ?? '', endpoint: endpointOf(s),
    model: s.nextSettings?.model ?? s.model ?? "", cwd: s.nextSettings?.cwd || s.cwd || '' })
    .then(value => { efforts = value; repaint(); }).catch(() => { efforts = {}; repaint(); });
  rowConnItems(s).then(value => { conns = value; repaint(); });
}

/** 脇の会話の行の「変更の記録」。会話の記録の history を、時刻・誰が・前 → 後・理由で並べる面を開く */
async function showChangeLog(s) {
  try {
    const { changes } = await cmd("sessionChanges", { sessionId: s.id });
    openChangeLog({ title: rowLabel(s), changes, anchor: document.querySelector(`[data-session="${CSS.escape(s.id)}"]`) });
  } catch (e) { sideNote(t("changeLog.failed", { error: e.message })); }
}

/** 「新しいグループを作る…」。その場に名前の欄が出て、Enter で作る。空のままでも一覧に残る（statuses.json） */
function newGroupItem() {
  return { label: t("session.menu.newStatusEllipsis"), sub: () => [
    { input: { placeholder: t("session.menu.statusName"), onCommit: (v) =>
      cmd("createStatus", { status: v }).then(refresh)
        .catch((e) => sideNote(t("session.menu.createStatusFailed", { error: e.message }))) } },
  ] };
}

async function changeStatusName(from, to) {
  const next = to.trim();
  if (!from || next === from || pendingStatuses.has(from) || pendingStatuses.has(next)) return;
  const rows = state.sessions.filter(s => s.status === from);
  const deleting = !next;
  const key = next || from;
  const pending = { from, to: next, done: 0, total: rows.length, visible: false,
    text: t(deleting ? 'pending.deletingProgress' : 'pending.movingProgress', { done: 0, total: rows.length }) };
  pendingStatuses.set(key, pending);
  if (!deleting) {
    pendingStatusRenames.set(from, next);
    state.statuses = applyPendingStatuses(state.statuses);
    for (const row of rows) { row.status = next; pendingPatches.set(row.id, { status: next }); }
  }
  renderSessions();
  const cancel = pendingAfterDelay(pending);
  try {
    await cmd('renameStatus', { from, to: next });
    if (deleting) {
      for (const row of rows) row.status = '';
      state.statuses = state.statuses.filter(s => s.status !== from);
    }
    await refresh().catch(() => {});
    pendingStatuses.delete(key); pendingStatusRenames.delete(from);
    for (const row of rows) pendingPatches.delete(row.id);
    renderSessions();
    if (deleting) side.showUndo(t('pending.deletedStatus', { status: from }));
  } catch (e) {
    pendingStatuses.delete(key); pendingStatusRenames.delete(from);
    for (const row of rows) pendingPatches.delete(row.id);
    await refresh().catch(() => {});
    renderSessions();
    side.showUndo(t('pending.failed', { reason: e.message }), () => changeStatusName(from, next), { retry: true });
  } finally { cancel(); }
}

/** 送った会話を消す前の確かめ。戻せないことと、エージェント側の会話の記録は残ることを書く（ADR 0147） */
function confirmDeleteSession(s, x, y) {
  const title = s.title && s.title !== "(no title)" ? s.title : t("session.untitled");
  showMenu(x, y, [
    { label: t('pending.cancel'), onClick: () => {} },
    { label: t('session.menu.deleteConfirm'), onClick: () => deleteSessionRow(s, 'deleteSession') },
  ], { text: t('pending.deleteSessionConfirm', { title }), wrap: true });
}

function confirmDeleteStatus(st, count, x, y) {
  showMenu(x, y, [
    { label: t('pending.cancel'), onClick: () => {} },
    { label: t('session.menu.deleteStatus'), onClick: () => changeStatusName(st, '') },
  ], { text: t('pending.deleteStatusConfirm', { status: st, count, destination: t('session.status.none') }), wrap: true });
}

function groupMenu(st, x, y) {
  if (st == null) return showMenu(x, y, [newGroupItem()], t("session.status.none"));
  const n = state.sessions.filter((s) => s.status === st).length;
  showMenu(x, y, [
    // 見出しの ＋ と同じ。キーボード（Shift+F10）からも届くように
    { label: t("sidebar.group.newSession"), onClick: () => side.newIn(st) },
    { label: t("session.menu.changeIcon"), hint: state.statuses.find((s) => s.status === st)?.icon ?? "", onClick: () => side.pickIcon(st) },
    { label: t("session.menu.renameStatus"), sub: () => [
      { input: { placeholder: t("session.menu.newName"), value: st, onCommit: (v) =>
        changeStatusName(st, v) } },
    ] },
    newGroupItem(),
    { sep: true },
    { label: t("session.menu.deleteStatus"), hint: n ? t("session.menu.deleteStatusHint", { count: n }) : t("session.menu.empty"),
      onClick: () => confirmDeleteStatus(st, n, x, y) },
  ], st);
}

// ---------------------------------------------------------------- 読み込んだコンテキスト
// タイトル行の入口と、共通読み込みの会話に残る一行（docs/design-system.md §9）。
// 出所はどちらも sessionContext の記録で、ターンの開始に届く contextUsage で更新する。

/** 設定のコンテキストのページを開く。place（フォルダーのパス）を渡すと、範囲をそのフォルダーにして開く（無ければ全体の設定。ADR 0348） */
function openContextPage(place = null) {
  onboarding.open('context');
  context.openPage({ place });
}
/** 頭の行の右の欄のボタンと「…」の点を描き直す。会話が替わったとき・読み込み記録が届いたとき */
function paintHeaderEntries() {
  chromePanel?.reset(); browserUnifyUi?.sessionChanged?.(state.current); browserEntry?.paint(); paintChromeControl();   // 会話が替わった
  paintMoreEntry();
}
/** 「…」の右上の変更ありの点。700px 以下の「…」のメニューにあるプラグイン・git の状態を見る。 */
function paintMoreEntry() {
  const button = $('sessionMore');
  // ToDo の未確認の変更（AI が変えた項目）も、狭い画面では ⋮ の点で知らせる（web/session-todo.mjs）
  const changed = narrowView.matches && !!state.current && (!!state.contextInfo?.changed?.differs || (state.git.data?.dirty ?? 0) > 0 || sessionTodo.hasUnseen());
  const dot = button.querySelector('.entry-dot');
  if (changed && !dot) { const mark = el('span', 'entry-dot'); mark.setAttribute('aria-hidden', 'true'); button.append(mark); }
  else if (!changed) dot?.remove();
  button.setAttribute('aria-label', changed ? `${t('session.more')} · ${t('session.context.changed')}` : t('session.more'));
}
/** 今のセッションの読み込み記録を取り直す。固定された会話ではサーバが今のファイルと突き合わせる */
let contextInfoRequest = 0;
async function refreshContextInfo({ force = false } = {}) {
  const id = state.current;
  if (!id) {
    state.contextInfo = null;
    state.contextInfoId = null;
  } else if (!browserEmbedded && (force || state.contextInfoId !== id)) {
    const request = ++contextInfoRequest;
    const pending = { ...(state.contextInfoId === id ? state.contextInfo : null), pending: true, error: false };
    state.contextInfo = pending;
    state.contextInfoId = id;
    paintHeaderEntries();
    sessionContext.refresh();
    try {
      const info = await cmd('sessionContext', { sessionId: id });
      if (state.current !== id || contextInfoRequest !== request) return state.contextInfo;
      // 取得中に届いたターンの報告は新しい。付随情報だけ応答から補う。
      const live = state.contextInfo;
      state.contextInfo = !live?.report || live.report === pending.report ? info ?? {} : { ...live, ...info, pending: false, error: false,
        report: live.report, owners: live.owners, pinned: live.pinned, changed: live.changed, plyParts: live.plyParts ?? info?.plyParts };
    } catch {
      if (state.current !== id || contextInfoRequest !== request) return state.contextInfo;
      state.contextInfo = { ...state.contextInfo, pending: false, error: true };
    }
  } else return state.contextInfo;
  paintHeaderEntries();
  sessionContext.refresh();
  return state.contextInfo;
}

// ---------------------------------------------------------------- git の状態（ADR 0085）
// 入力欄の作業場所のチップのブランチ・狭い画面の「…」の項目と変更ありの点。
// 取り直しは、会話・作業場所が変わったとき、会話を開いたとき、ターンの終わり、パネルの再読み込み。git が無い・git 管理外は null（何も出さない）
let gitPanel = null;
async function refreshGit({ force = false } = {}) {
  const sessionId = state.current ?? null;
  const cwd = state.cwd;
  const s = state.sessions.find(x => x.id === sessionId);
  // 次のターンから別の作業場所へ変える予約があるときは、その場所（使ったことのある場所だけサーバーが通す）
  const reserved = Boolean(s && state.cwd && s.cwd && state.cwd !== s.cwd);
  const key = JSON.stringify([sessionId, cwd, reserved]);
  if (browserEmbedded || !state.cwd || !force && state.git.fetchKey === key) return;
  // 作業場所（scope）が同じなら、会話の id が変わっただけ（新しい会話ができた）では消さず、静かに取り直す。
  // 別の会話へ移るときは面だけ畳む（面の中身は会話ごと）。作業場所が変われば前の場所の値を捨てる
  const previous = state.git.scope, switched = Boolean(state.git.sessionId && sessionId && state.git.sessionId !== sessionId);
  const ticket = beginAux(state.git, { scope: state.cwd ?? '' });
  if (previous !== state.git.scope || switched) { gitPanel?.reset(); paintGit(); }
  state.git.fetchKey = key; state.git.sessionId = sessionId;
  const result = await cmd('gitStatus', { ...(reserved || !sessionId ? { cwd: state.cwd } : { sessionId }), fresh: force })
    .then((res) => ({ ok: true, data: res?.git ?? null }), () => ({ ok: false }));
  if (sessionId !== state.current || cwd !== state.cwd || !settleAux(state.git, ticket, result)) return;
  if (result.ok) sessionStore.rememberGitRoot(cwd, result.data?.root);
  paintGit();
}
function paintGit() { paintMoreEntry(); controls.paint(); }

// ---------------------------------------------------------------- worktree（ADR 0089）
const normDir = (p) => String(p ?? '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
const insideDir = (dir, parent) => { const d = normDir(dir), p = normDir(parent); return Boolean(d && p) && (d === p || d.startsWith(`${p}/`)); };
function worktreeTurnsChanged(before, after) {
  const key = turn => JSON.stringify([turn.sessionId, turn.cwd, turn.mode, turn.backend]);
  const old = new Set(before.map(key)), next = new Set(after.map(key));
  const changed = [...before.filter(turn => !next.has(key(turn))), ...after.filter(turn => !old.has(key(turn)))];
  if (!changed.length) return;
  let refreshCurrent = false;
  sessionStore.invalidateWorktrees((args, result, root) => {
    const affected = changed.some(turn => turn.sessionId !== args.sessionId &&
      (insideDir(turn.cwd, root || args.cwd) || insideDir(args.cwd, turn.cwd) ||
        result?.conflicts?.some(conflict => conflict.sessionId && conflict.sessionId === turn.sessionId)));
    if (affected && args.sessionId === state.current && args.cwd === state.cwd) refreshCurrent = true;
    return affected;
  });
  if (refreshCurrent) refreshWorktree().catch(() => {});
}
/** 次のターンの予約の行の文。予約が worktree なら「worktree（短い名前）」、そうでなければ null（作業ディレクトリのパスのまま） */
function worktreeNextText(cwd) {
  const current = state.worktree.data?.current;
  return current && insideDir(cwd, current.path) ? t('worktree.next', { path: shortPath(current.path) }) : null;
}
/** 会話・場所・エージェント・モードが同じ確認はストアで共有する。 */
async function refreshWorktree() {
  const sessionId = state.current;
  const cwd = state.cwd;
  const backend = state.shownBackend ?? activeBackendId();
  const mode = state.mode;
  const owner = sessionId ?? '';
  if (!cwd || browserEmbedded) { clearAux(state.worktree, owner); paintWorktree(); return; }
  const ticket = beginAux(state.worktree, { scope: JSON.stringify([cwd, backend, mode]), owner });
  paintWorktree();
  const result = await sessionStore.worktree({ ...(sessionId ? { sessionId } : {}), cwd, backend, mode })
    .then(res => res === undefined ? null : { ok: true, data: res?.git ? res : null }, () => ({ ok: false }));
  if (result && state.current === sessionId && settleAux(state.worktree, ticket, result)) paintWorktree();
}

function paintWorktree() { controls.paint(); paintSettingsNotice(); paintWorktreeLines(); }
/** ほかの会話が同じリポジトリに書き込み中なら、チップと面に知らせる。確認中・取得失敗は「書き込み中」とも「なし」とも扱わない（worktreeCheckState） */
function worktreeBusyPlan() {
  return busyPlan(auxData(state.worktree, state.current ?? ''), { running: Boolean(state.current && state.runningIds.has(state.current)) });
}
/** 書き込み中の確認の状態: 'confirmed'（答えがある）/ 'checking' / 'failed' */
function worktreeCheckState() { return auxState(state.worktree, state.current ?? ''); }
/** worktree を作り、次のターンの作業場所に予約する（下書きなら作業場所をそれにする） */
async function startWorktree() {
  const sessionId = state.current;
  const draft = state.draft;
  const visible = () => state.current === sessionId && (sessionId || state.draft === draft);
  try {
    const res = await cmd('worktreeSplit', { ...(sessionId ? { sessionId } : {}), cwd: state.cwd });
    const target = sessionId ?? draft.sessionId;
    if (target) await reserveSettings({ cwd: res.cwd, worktreePending: false }, target);
    else {
      draft.cwd = res.cwd;
      if (visible()) await applyCwd(res.cwd);
    }
    if (visible() || target && state.current === target) $('settingsError').textContent = '';
    refreshWorktree().catch(() => {});
    return true;
  } catch (e) {
    if (visible()) $('settingsError').textContent = t('worktree.splitFailed', { error: e.message });
  }
  refreshWorktree().catch(() => {});
  return false;
}
/** 元の場所へ戻す（次のターンから）。origin を言わなければ、今の worktree の元 */
async function backFromWorktree(origin = state.worktree.data?.current?.origin) {
  if (!origin) return;
  try { await applyCwd(origin); $('settingsError').textContent = ''; }
  catch (e) { $('settingsError').textContent = e.message; }
  refreshWorktree().catch(() => {});
}
/** 会話の中の「worktree で始めました」の行の今の状態。会話の cwd と次のターンの予約から決める */
function worktreeLineMode(note) {
  const s = state.sessions.find((x) => x.id === state.current);
  const actual = s?.cwd ?? state.cwd ?? '', reserved = s?.nextSettings?.cwd ?? '';
  if (!note?.path || !insideDir(actual, note.path)) return 'back';
  return reserved && !insideDir(reserved, note.path) ? 'backing' : 'here';
}
setWorktreeLineMode(worktreeLineMode);
function paintWorktreeLines() {
  for (const row of thread.querySelectorAll('.wt-line')) if (row.worktreeNote) paintWorktreeLine(row, worktreeLineMode(row.worktreeNote));
}
document.addEventListener('ply-worktree', (event) => {
  const { act, note } = event.detail ?? {};
  if (act === 'back') backFromWorktree(note?.origin);
  else if (act === 'again') startWorktree();
});
/** 右パネル「残っている worktree」の操作（web/worktree-ui.mjs の createLeftovers） */
const worktreeOps = {
  keep: (id, kept) => cmd('worktreeKeep', { id, kept }),
  // 取り込みを頼む: 取り込む役（委譲の子なら依頼元、人が分けた会話ならその会話）へ依頼文を送る
  ask: async (row) => {
    if (!row.mergeSessionId) return null;
    const title = state.sessions.find((s) => s.id === row.mergeSessionId)?.title ?? '';
    const messageId = randomId();
    await cmd('sendMessage', { sessionId: row.mergeSessionId, messageId, prompt: askText(row) });
    return { title: title === '(no title)' ? '' : title, messageId, sessionId: row.mergeSessionId };
  },
  unask: (sent) => cmd('messageAction', { sessionId: sent.sessionId, messageId: sent.messageId, action: 'cancel' }).then(() => true, () => false),
  archive: async (row) => { const res = await cmd('worktreeArchive', { id: row.id }); return res; },
  restore: (row, ref) => cmd('worktreeRestore', { ...(state.current ? { sessionId: state.current } : {}), ref }).then(() => true, () => false),
};
/** 会話の中のこの場所へ（ツールの行は畳まれたまとまりを開いて）。見つからなければ false。狭い画面は右パネルが全面なので閉じてから */
function jumpToConversation({ uuid, toolId }) {
  const card = toolId ? state.toolCards.get(toolId) : null;
  const message = uuid ? thread.querySelector(`.m[data-uuid="${CSS.escape(uuid)}"]`) : null;
  const target = card?.isConnected ? card : message;
  if (!target) return false;
  const bundle = card?.isConnected ? bundleOf(card) : null;
  let animated = false;
  if (bundle && !bundle.expanded && card !== bundle.cur) { bundle.reveal(card); animated = true; }
  for (let node = target.closest('details'); node; node = node.parentElement?.closest('details')) node.open = true;
  revealFold(target);
  if (narrowView.matches) filePreview.close(false);
  const row = target.closest('.mw') ?? target;
  if (animated) setTimeout(() => nav.scrollToRow(row, 90), 320); else nav.scrollToRow(row, 90);
  return true;
}
/**
 * ファイル・フォルダー・git のページを、Chrome の接続にかかわらず画面内のタブへつなぐ。
 */
let filePagesConnected = false;
function connectFilePages(unify) {
  if (filePagesConnected) return;
  filePagesConnected = true;
  filePreview.configureBrowserUnify({
    caps: () => state.hostCaps?.browserUnify ?? null,
    connected: () => true,
    tabs: (id) => unify.tabsOf(id),
    openTab: async (args) => { await prepareModalPane(args.sessionId); return unify.openTab(args); },
    focusTab: async (tab, id) => { await prepareModalPane(id); return unify.focusTab(tab, id); },
    flashTab: (tab, id) => unify.flashTab(tab, id),
    markViz: (tab, viz) => unify.markViz?.(tab, viz),
  });
}
/**
 * ファイルのページからの頼み（web/pages/bridge.mjs の request）。ページは書き込まず、ここで Pleiad の画面の操作にする。
 * 入力欄・会話の場所に触る頼みは今の会話の分だけ。worktree の頼みは戻り値・例外をページへ返す（web/browser-unify.mjs・web/page-frame.mjs）
 */
async function handlePageRequest(request, { sessionId } = {}) {
  const here = typeof sessionId === 'string' && sessionId === state.current;
  const path = typeof request?.path === 'string' && request.path ? request.path : null;
  switch (request?.type) {
    case 'file-menu':
      if ((!path && !request?.viz?.hash) || !Number.isFinite(request.x) || !Number.isFinite(request.y)) return false;
      await filePreview.menu(request.x, request.y, { path, kind: request.kind === 'directory' ? 'directory' : 'file', sessionId,
        ...(request.viz ? { viz: request.viz } : {}), missing: request.missing === true,
        ...(typeof request.base === 'string' ? { base: request.base } : {}) });
      return true;
    case 'open-viz':
      // 新しいタブの可視化の行。元の HTML・保存した版・消失の切り替えは filePreview 側（pageOpen がパスを確かめる）
      if (!request?.viz?.hash) return false;
      return filePreview.openVisualization({ sessionId, path:path ?? '', missing:request.missing === true,
        hash:request.viz.hash, entry:request.viz.entry, title:request.viz.title }) !== false;
    case 'use-file': {
      if (!here || !path) return false;
      const where = await cmd('resolvePath', { path, sessionId });
      if (sessionId !== state.current || !where?.path) return false;
      if (!attachHostFiles([{ path: where.path, name: where.path.split(/[\\/]/).at(-1), mime: '' }])) return false;
      $('prompt').focus();
      return true;
    }
    case 'use-text':
      if (!here || typeof request.text !== 'string') return false;
      useGitText(request.text);
      return true;
    case 'jump':
      return here && jumpToConversation(request.event ?? {});
    case 'worktree':
      return pageWorktree(request);
  }
  return false;
}
/** git のページの「残っている worktree」の操作。右パネルの git と同じ worktreeOps を通す。取り込みを頼む先は知っている会話だけ */
async function pageWorktree({ action, id, kept, row, ask, ref }) {
  const known = (sessionId) => typeof sessionId === 'string' && state.sessions.some((s) => s.id === sessionId);
  if (action === 'keep' && typeof id === 'string') { await worktreeOps.keep(id, kept === true); return true; }
  if (action === 'ask' && row && known(row.mergeSessionId)) return worktreeOps.ask(row);
  if (action === 'unask' && known(ask?.sessionId) && typeof ask.messageId === 'string') return worktreeOps.unask(ask);
  if (action === 'archive' && typeof row?.id === 'string') return worktreeOps.archive(row);
  if (action === 'restore' && row && (ref == null || typeof ref === 'string')) return worktreeOps.restore(row, ref);
  throw new Error('unavailable');
}
/** 「会話で使う」: 入力欄の末尾へ字を足す */
function useGitText(text) {
  const field = $('prompt');
  const end = field.value.length;
  field.setRangeText(`${end ? String.fromCharCode(10) : ''}${text}`, end, end);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  if (!narrowView.matches) field.focus();
}

// ---------------------------------------------------------------- 上部と入力欄の同期

/**
 * 右クリックメニューの「接続先（次のターン）」（入力欄と同じ並び: CLI のログイン → アカウント → 互換。ADR 0359）。
 * 選べる先が CLI のログインだけで、それを選んでいれば出さない
 */
async function rowConnItems(s) {
  const bid = s.nextSettings?.backend ?? s.backend;
  const caps = capsOf(bid);
  if (!caps.accounts && !caps.compatEndpoints) return [];
  const [list, eps] = await Promise.all([caps.accounts ? loadAccounts(bid) : [],
    caps.compatEndpoints ? compatEndpoints.load().then((all) => all.filter((e) => e.agent === bid)).catch(() => []) : []]);
  const account = caps.accounts ? s.nextSettings?.account ?? s.claudeAccount ?? "" : "";
  const endpoint = caps.compatEndpoints ? endpointOf(s) : "";
  if (!list.length && !eps.length && !account && !endpoint) return [];
  const official = caps.compatEndpoints ? { endpoint: "" } : {};
  const choices = [
    { key: "account:", label: defaultEndpointLabel(bid), note: "", patch: { ...official, account: "" } },
    ...list.map((a) => ({ key: `account:${a.id}`, label: a.name, note: a.ready ? "" : t("conn.subSignedOut"), patch: { ...official, account: a.id } })),
    ...eps.map((e) => ({ key: `endpoint:${e.id}`, label: e.name, note: e.ready === false ? t("chat.endpoint.failedNote") : "", patch: { endpoint: e.id } })),
  ];
  const sel = endpoint ? `endpoint:${endpoint}` : `account:${account}`;
  return [{ label: t("session.menu.endpoint"), hint: endpoint ? endpointLabel(endpoint) : accountLabel(account, bid), sub: () => choices.map((c) => ({
    label: c.label, hint: c.note, checked: c.key === sel,
    onClick: () => cmd("setTurnSettings", { sessionId: s.id, ...c.patch })
      .then(refresh).catch((e) => sideNote(t("session.menu.endpointFailed", { error: e.message }))),
  })) }];
}

/**
 * 互換の接続先の会話で Web 検索が失敗したら、そのカードに理由を一文足す（画面 4）。
 * エージェントの失敗文だけでは接続先が原因だと分からないため。公式の会話では何もしない。
 * sessionId はカードのある会話（作業の詳細では子の会話。既定はメインパネルの会話）
 */
function noteEndpointFailure(card, result, sessionId = state.current) {
  if (!card || !(result?.isError ?? result?.is_error) || !/^(WebSearch|webSearch|web_search)$/.test(card.dataset?.tool ?? "")) return;
  const s = state.sessions.find((x) => x.id === sessionId);
  const e = s?.compatEndpoint ? compatEndpoints.get(s.compatEndpoint) : null;
  if (!e || card.querySelector(".tc-endpoint-note")) return;
  const note = el("p", "tc-endpoint-note", t("chat.endpoint.noWebSearch", { name: e.name }));
  const more = el("button", "clink", t("chat.endpoint.details")); more.type = "button";
  more.onclick = () => openAgentConns(e.agent);
  note.append(" ", more);
  card.append(note);   // 畳んだ詳細（details）の外に置く。畳んでいても見える
}

// AI がタイトルを考えている会話。その間は欄に書き込ませず、途中で一覧が更新されても開け直さない
const titleGenerating = new Set();
function syncTitleControls() {
  const s = state.sessions.find((x) => x.id === state.current);
  const on = Boolean(state.current);
  const caps = capsOf(activeBackendId());
  const busy = on && titleGenerating.has(state.current);
  $("titleField").classList.toggle("generating", busy);
  $("titleEdit").disabled = !on || busy;
  $("titleEdit").setAttribute("aria-busy", String(busy));
  $("titleWand").classList.toggle("busy", busy);
  $("titleWand").hidden = caps.suggestTitle === false;
  $("titleWand").disabled = !on || busy || s?.unsent || caps.suggestTitle === false;
  // この会話の操作（脇の行の「…」と同じメニュー）。一覧に載っている会話だけ
  $("sessionMore").hidden = !s;
  // 会話の ToDo（ADR 0342）。一覧に載っている（送った）会話だけ。入口の出し入れは session-todo.mjs
  sessionTodo.load(s && !s.unsent ? s.id : null);
  paintHeaderEntries();
}
function selectedMode(s, bid, modes, chosen = null) {
  const prefs = (state.prefs.backends ? state.prefs.backends[bid] : state.prefs) ?? {};
  const mode = chosen?.mode ?? (chosen?.reset ? undefined : s?.nextSettings?.mode) ?? (s?.backend === bid ? s.mode : prefs.mode);
  return mode in modes ? mode : "default" in modes ? "default" : Object.keys(modes)[0] ?? "";
}
// 前に開いていた会話の題を覚えておき、殻（スマホのアプリ）では接続を待つ間も、その題と骨組みを出す（「新しいセッション」を見せない）。
// 会話が読めるまでの間だけ持つ（paintSession・startNew で外す）。覚えは会話ごとの題で、localStorage の現在の会話と同じ生き方
const BOOT_TITLE_KEY = "agent-host-current-title";
/** モバイル版の殻の中か（デスクトップ版のリモートの窓も plyRemote を持つので、殻の印まで見る） */
const inMobileShell = () => remoteInfo(window.plyRemote)?.shell === "mobile";
let bootHold = null, rememberedTitle = "";
function rememberTitle(id, title) {
  const value = JSON.stringify({ id, title });
  if (value === rememberedTitle) return;
  rememberedTitle = value;
  try { localStorage.setItem(BOOT_TITLE_KEY, value); } catch {}
}
function readBootTitle() {
  try {
    const saved = localStorage.getItem("agent-host-current");
    const rec = JSON.parse(localStorage.getItem(BOOT_TITLE_KEY) ?? "null");
    return saved && rec?.id === saved && typeof rec.title === "string" && rec.title ? { id: saved, title: rec.title } : null;
  } catch { return null; }
}
async function syncTopbar() {
  syncRemoteOriginLine();
  const s = state.sessions.find((x) => x.id === state.current);
  if (s?.title && s.title !== "(no title)") rememberTitle(s.id, s.title);
  const held = !s && bootHold && (!state.current || bootHold.id === state.current) ? bootHold.title : null;
  const id = state.current;
  // 新しい会話の欄（まだ会話が無い）と、作ったばかりの会話（startNew が予約を流し終えるまで）は、そこで選んだ設定を見せる。
  // 流している途中に来た一覧の読み直しは書く前の予約を持つことがあり、そのまま見せるとチップが一瞬戻る（chooseSettings）
  const { draft: chosen, backend: bid, account: selectedAccount, endpoint: selectedEndpoint, model: selectedModel } = composerSelection();
  syncResume();
  paintContextStrip();
  $("titleEdit").value = s?.title === "(no title)" ? "" : (s?.title ?? held ?? "");
  syncTitleControls();

  // 復元 ID で履歴を開く間は、別のエージェントの候補を先に取りに行かない。
  if (id && !s && !listLoaded.sessions) return;
  const prefs = (state.prefs.backends ? state.prefs.backends[bid] : state.prefs) ?? {};
  const cwd = s ? ((justCreated() && state.draft.cwd) || (chosen?.cwd ?? s.nextSettings?.cwd ?? s.cwd ?? state.homeDir ?? ''))
    : state.draft.cwd || state.homeDir || state.cwd;
  const workingDirectory = vocabCwd(s, chosen);
  const key = JSON.stringify([id, bid, selectedAccount, selectedEndpoint, selectedModel, cwd, workingDirectory, s?.cwd,
    chosen?.mode, chosen?.reset, chosen?.effort, s?.backend, s?.mode, s?.nextSettings?.mode,
    s?.effort, s?.nextSettings?.effort, prefs.mode, prefs.model, capsOf(bid).accounts, capsOf(bid).compatEndpoints,
    state.switched?.sessionId === id ? state.switched?.model : null, document.documentElement.lang]);
  return sessionStore.updateHeader(key, current => paintComposerHeader({
    s, bid, chosen, selectedAccount, selectedEndpoint, selectedModel, cwd, workingDirectory, current,
  }));
}

async function paintComposerHeader({ s, bid, chosen, selectedAccount, selectedEndpoint, selectedModel, cwd, workingDirectory, current }) {
  if (bid) state.shownBackend = bid;
  state.account = selectedAccount;
  // 帯の使用量の札は、この会話（予約があれば次のターン）のエージェントとアカウントの枠を出す
  headerUsage.show({ backend: bid, account: selectedEndpoint ? '' : selectedAccount, endpoint: selectedEndpoint, model: selectedModel });

  state.cwd = cwd;
  controls.paint();
  refreshGit().catch(() => {});

  // 語彙はエージェントごとに違う。切り替えたら取り直す。互いに待たない問い合わせ（語彙・接続先・アカウント）は一緒に出す
  const wanted = vocabKey({ backend: bid, account: selectedAccount, endpoint: selectedEndpoint, cwd: workingDirectory });
  const vocabRequest = loadVocab(bid, selectedEndpoint ? '' : selectedAccount, workingDirectory);
  const endpointRequest = syncEndpoint(s, bid, { value: selectedEndpoint, visible: Boolean(s), current });
  const accountRequest = syncAccount(s, bid, { value: selectedAccount, visible: true, current });
  endpointRequest.catch(() => {}); accountRequest.catch(() => {});
  const { modes, models } = await vocabRequest;
  if (!current()) return;
  state.modes = modes;
  state.models = models;
  if (s) { state.mode = s.mode ?? "default"; state.model = selectedModel; }
  else { const prefs = (state.prefs.backends ? state.prefs.backends[bid] : state.prefs) ?? {}; state.mode = prefs.mode ?? "default"; state.model = chosen.model ?? prefs.model ?? ""; }
  state.mode = selectedMode(s, bid, modes, chosen);
  refreshWorktree().catch(() => {});   // 作業場所・モードが決まったら始める（接続先・エフォート・アカウントの取得を待たない）
  await endpointRequest;
  if (!current()) return;
  // 互換の接続先のモデルは接続先の一覧＋自由入力なので、公式の一覧に無くても戻さない
  if (!state.endpoint && !(state.model in models)) state.model = defaultModelOf(models);
  // モデルの一覧が揃ったらすぐ描く（エフォートの段を待たない）。エフォートは取れるまで「読み込み中」
  state.vocabKey = wanted;
  controls.paint();
  const adopted = await adoptEfforts();
  if (!current()) return;
  if (adopted) {
    state.effort = chosen?.effort ?? (chosen?.reset ? '' : s?.nextSettings?.effort ?? s?.effort) ?? '';
    controls.paint();
  }
  await accountRequest;
  if (!current()) return;
  controls.paint();
  // 確定したモデルで使用量の札をもう一度絞り直す（先の呼び出し時点ではモデルが未確定のことがある）
  headerUsage.show({ backend: bid, account: selectedEndpoint ? '' : selectedAccount, endpoint: selectedEndpoint, model: (state.switched?.sessionId === state.current ? state.switched.model : '') || state.model, models: state.models });
  paintSettingsNotice();
  renderSessions();
}

/**
 * 一覧・状態・設定を取り直す。他の会話の出来事（完了・状態・タイトル…）のたびに呼ばれ、続けて来ることが多い。
 * 1 回ごとに一覧（数百 KB）と入力欄の上の設定を往復するので、中継を通るスマホでは重なると操作全体が重くなっていた。
 * 走っている取り直しがあれば、それが終わった後に 1 回だけ取り直す（その間に来た呼び出しは全部その 1 回を待つ）。
 * 走っている分は呼ばれる前に始まったので、それだけを待つと、呼んだ側が直前にした変更（fork など）が載らない
 */
let refreshRun = null, refreshAgain = null, refreshSnapshotReady = false;
let scheduledRefresh = null;
function scheduleRefresh() {
  if (scheduledRefresh) return scheduledRefresh;
  scheduledRefresh = new Promise((resolve, reject) => {
    setTimeout(() => {
      scheduledRefresh = null;
      refresh().then(resolve, reject);
    }, 400);
  });
  return scheduledRefresh;
}
function refresh({ sharePending = false, listedOnly = false } = {}) {
  const run = startRefresh(sharePending);
  if (!listedOnly) return run;
  run.catch(() => {});   // 一覧だけを待つ呼び手は通信の失敗を受けない。
  return run.listed;
}
/**
 * refresh の本体。返す約束には、一覧・状態を載せ終えた時点の約束（listed）が付く。
 * listed は失敗しても拒否せず終える（呼び手は一覧が古いままでも先へ進む）。
 */
function startRefresh(sharePending) {
  // 起動時の重複だけは未受信の写しを共有する。出来事や自分の操作後は新しい写しを取り直す。
  if (!refreshRun) {
    let listed, run;
    const listedPromise = new Promise((resolve) => { listed = resolve; });
    const doneListing = () => { listed(); if (refreshRun === run) { refreshRun = null; refreshSnapshotReady = false; } };
    run = runRefresh(doneListing).finally(doneListing);
    run.listed = listedPromise;
    return refreshRun = run;
  }
  if (sharePending && !refreshSnapshotReady) return refreshRun;
  if (!refreshAgain) {
    let listed;
    const listedPromise = new Promise((resolve) => { listed = resolve; });
    const again = refreshRun.listed.then(() => {
      refreshAgain = null;
      const next = startRefresh(false);
      next.listed.then(listed);
      return next;
    });
    again.listed = listedPromise;
    refreshAgain = again;
  }
  return refreshAgain;
}

let refreshVersion = 0;
let openRecentOnList = null;
// 一覧は前に受けた写しからの差分で受ける（web/session-list-sync.mjs。ADR 0179）
const sessionListSync = createSessionListSync();
async function listSessions(wait) {
  const ask = () => cmd("listSessions", sessionListSync.args(), { ...wait, bulk: true }).then((r) => sessionListSync.apply(r));
  // 差分を組み立てられなければ（写しが崩れた）、全部を頼み直す
  return ask().catch((e) => (e?.listSync ? ask() : Promise.reject(e)));
}
// 取り直しの返事を待つ上限。後の refresh() は走っている分の終わりを待つので、返事が来ないと一覧が二度と更新されず、
// それを待つ操作（脇の移動の「移動中」など）も止まったままになる
const REFRESH_REPLY_TIMEOUT_MS = 60_000;
async function runRefresh(listed) {
  const version = ++refreshVersion;
  const wait = { timeoutMs: REFRESH_REPLY_TIMEOUT_MS };
  // 互いに待たない問い合わせ（エージェントの一覧・走っている作業）も最初に一緒に出す。順に待つと中継を通るスマホでは往復の数だけ遅くなる
  const [sessions, statuses, prefs, backends, running] = await Promise.all([
    listSessions(wait).then(sessions => {
      const open = openRecentOnList;
      openRecentOnList = null;
      open?.(sessions);
      return sessions;
    }),
    cmd("listStatuses", {}, wait).catch(() => []),
    cmd("prefs", {}, wait).catch(() => ({})),
    state.backends.length ? null : cmd("backends").catch(() => []),
    cmd("running").catch(() => null),
  ]);
  refreshSnapshotReady = true;
  if (version !== refreshVersion) return;
  moveLanes.confirm(version);
  serverMoveFields.clear();
  for (const s of sessions) serverMoveFields.set(s.id, { status: s.status ?? '', ungrouped: Boolean(s.ungrouped) });
  // 作成前に取り始めた一覧が届いても、新しい会話の応答で得た行を保つ。
  const createdId = state.draft.created;
  const created = createdId && state.sessions.find(s => s.id === createdId);
  state.sessions = applyPendingPatches(created && !sessions.some(s => s.id === createdId) ? [...sessions, created] : sessions);
  renameHandoffCards();
  settleNext(version);
  readCompletions.fromSessions(sessions);
  state.statuses = applyPendingStatuses(statuses);
  state.prefs = prefs ?? {};
  paintAutoCompactionSettings();
  browserSettings.paint();
  computerSettings.paint();
  refreshPreviewConfirmation();
  await loadBackends(backends);
  if (version !== refreshVersion) return;
  // 走っている作業の印は、最初の一覧を描く前に載せる（描いた後に印が足されて行が変わらないように）
  if (running) applyRunning(running);
  // 最初の一覧は、スレッドの索引も届いていればここで描く（まだなら索引が届いたときに描く。loadThreadIndex）
  listLoaded.sessions = true;
  if (listLoaded.threads) renderSessions();
  listed();
  syncTopbar().catch(() => {});
}

// ---------------------------------------------------------------- 履歴と枝（web/branches.mjs）

const branches = createBranches({
  cmd,
  lineageOf: sessionStore.lineage,
  // 枝の名前は一覧のタイトル。refresh() が保つものを読むだけで、筋の側に写しは持たない
  titleOf: (id) => state.sessions.find((x) => x.id === id)?.title ?? null,
});
// 発言の高さが変わったら（画像の読み込み・折り畳み・返答が伸びる）筋の位置を確かめる。
// 脇の開閉で会話の幅が動いている間は毎コマ変わるので貼らず、動き終わりに 1 回貼る（setSidebar）。
// 右の欄の開閉で動いている間も同じ（止まった合図でやり直す。web/panel-moving.mjs）。
// 同じフレームの高さ変化はまとめ、位置が変わらなければ branch-view 側で SVG 更新を省く。
// 止まった瞬間にやり直す口は relayoutBranchesStill の 1 つだけ（見張りも onLayout もここへ通す。口が 2 つだと同じやり直しが 2 度走る）
let branchResizeFrame = null;
let drawnSig = "";   // 筋を最後に貼ったときの会話の寸法
const sizeSig = () => `${thread.clientWidth}x${thread.clientHeight}`;
const scheduleBranchRelayout = () => {
  if (rightPanelMoving()) { relayoutBranchesStill(); return; }   // 動く間は走らせず、止まったときに 1 度
  if (branchResizeFrame !== null) return;
  branchResizeFrame = requestAnimationFrame(() => {
    branchResizeFrame = null;
    // 次のコマまでの間に右の欄が動き始めていたら、止まったときに回す
    if (document.body.classList.contains("side-moving")) return;
    // 止まった瞬間の見張りの発火は、直前の止まった合図ですでに今の寸法で貼り終えている。同じ寸法を 2 度貼らない
    if (sizeSig() === drawnSig) return;
    relayoutBranchesStill();
  });
};
if (typeof ResizeObserver === "function") new ResizeObserver(() => {
  if (document.body.classList.contains("side-moving")) return;
  scheduleBranchRelayout();
}).observe(thread);

/** Layout runs on append as well as resize; the spine exists even before the first turn. */
function relayoutBranches() { mainView.relayoutBranches(); drawnSig = sizeSig(); }
// 右の欄の開閉の動きの間は走らせず、止まったときに 1 度（開け閉めの最初に onLayout が呼ばれる。列の幅は動いている途中なので置き直しても無駄になる）
const relayoutBranchesStill = whileStill(() => relayoutBranches());

let pendingBranchReload = false, pendingHistorySync = false;
async function reloadBranches(ev) {
  const id = state.current;
  if (!id) return;
  const related = ev.parent?.sessionId === id || ev.sessionId === id || branches.has(ev.parent?.sessionId) || branches.has(ev.sessionId);
  if (!related) return;
  if (state.busy) { pendingBranchReload = true; return; }
  await loadBranches(id);
  if (state.current !== id) return;
  if (state.busy) { pendingBranchReload = true; return; }
  placeJunctions();
}
/** 今の会話の系譜を読む。窓だけを持っているときは、手前を会話の概要（outline）で埋めて通し番号を揃える（web/branches.mjs） */
const loadBranches = (id) => branches.load(id, state.messages, { base: state.base });
async function finishBranchChange() {
  state.busy = false;
  if (pendingHistorySync) { pendingHistorySync = false; await syncHistory(); }
  if (pendingBranchReload) {
    pendingBranchReload = false;
    await reloadBranches({ sessionId: state.current });
  }
  log.classList.remove('branch-transition');
}
function paintBranchNames() {
  if (state.busy) { pendingBranchReload = true; return; }
  if (!state.current || !branches.has(state.current)) return;
  placeJunctions();
}

/** A live assistant row can represent several persisted tool/thinking entries. */
function branchAnchor(mi) { return mainView.branchAnchor(mi); }
function branchSnapshots() {
  return new Map([...thread.querySelectorAll('.branch-row')].map(r => [r.dataset.key, r.snapshot()]));
}
function placeJunctions({ snapshots = branchSnapshots() } = {}) {
  const focused = document.activeElement?.closest('.branch-tip');
  const focusId = focused?.dataset.session;
  const focusKey = focused?.closest('.branch-row')?.dataset.key;
  for (const row of thread.querySelectorAll('.branch-row')) row.remove();
  thread.classList.toggle('branched', branches.has(state.current));
  if (!state.current) return [];
  // 分岐点は通し番号。窓の手前（まだ読んでいない発言）の分岐点は、読み足したときに出る
  const total = state.base + state.messages.length;
  const byNode = nodeKeys(branches.junctions(state.current), total);
  if (!byNode.size) {
    const parent = state.sessions.find(x => x.id === state.current)?.parent?.sessionId;
    if (parent) byNode.set(0, [{ id: parent, name: t('session.parentChat'), n: 0, back: true }]);
  }
  // Empty forks still have a selectable group before their first message.
  if (!state.messages.length && branches.has(state.current)) {
    const entries = [...branches.family.rows.values()].filter(r => r.id !== state.current)
      .map(r => ({ id: r.id, name: branches.nameOf(r.id), n: r.messages.length }));
    if (entries.length) byNode.set(-1, entries);
  }
  const added = [];
  for (const [mi, entries] of [...byNode].sort((a,b) => a[0]-b[0])) {
    if (mi >= 0 && mi < (paintedFloor()?.mi ?? 0)) continue;
    const key = `m:${mi}`;
    const all = branches.distinguish([{ id: state.current, name: branches.nameOf(state.current), n: Math.max(0, total-mi-1) }, ...entries],
      { id: state.current, messages: state.base ? undefined : state.messages });
    const row = makeBranchRow(key, all, state.current, switchTo, snapshots.get(key));
    const anchor = mi >= 0 ? branchAnchor(mi) : null;
    // Two boundaries may share one live DOM row; keep their order.
    let after = anchor;
    while (after?.nextElementSibling?.classList.contains('branch-row')) after = after.nextElementSibling;
    if (after) after.after(row); else thread.querySelector('.spine').after(row);
    added.push(row);
  }
  relayoutBranches();
  if (focusId) {
    const group = added.find(r => r.dataset.key === focusKey);
    [...(group?.querySelectorAll('.branch-tip') ?? [])].find(t => t.dataset.session === focusId)?.focus({ preventScroll: true });
  }
  return added;
}

/**
 * セッションを開く。keepUpTo を渡すと、その添字より前の発言は画面に残したまま続きだけ描く
 * （枝の切り替え。共通部分は動かさない）。
 * reload は同じ会話の読み直し（つなぎ直したとき）。今の表示・入力欄・引き出しはそのままにして裏で読み、
 * 読めたら 1 回で描き替える。入力欄を止めない（止めると書いている途中でスマホのキーボードが閉じる）
 * fresh は作ったばかりの会話（startNew）。空なので骨組みも「読み込み中」も出さず、入力欄に触らない（書いている字が正本）。
 * retry は読み込みに失敗した今の会話を読み直す（「もう一度読む」。開き直しと同じ見せ方）
 * jump は脇の検索の抜粋から開いたとき。読み込んだ後にその発言へ送って輪を付ける（openFromSearch・revealMessage）
 * keepDrawer は起動・つなぎ直しで自動で開くとき。利用者が開いている脇のパネルを閉じない（行を押して選ぶ道は閉じる）
 * viaOpen は openConversation が根の会話を開くとき。利用者の選び直しとは違うので、開く途中の呼び出しの順番札（openGate）を古くしない
 */
async function select(id, { keepUpTo, reload = false, fresh = false, retry = false, jump = null, keepDrawer = false, viaOpen = false } = {}) {
  if (state.busy || (id === state.current && keepUpTo === undefined && !reload && !retry)) return;
  // 利用者・他の入口が別の会話を選んだ。開く途中の openConversation（子のモーダルを開くはずの呼び出し）は、後から重ねずに終わる
  if (!viaOpen && keepUpTo === undefined && !reload && !retry) openGate.interrupt();
  const quiet = reload && !retry && id === state.current && keepUpTo === undefined && !state.loadingSession;
  if (keepUpTo === undefined && !quiet && !fresh && !keepDrawer) setDrawer(false);
  filePreview.sessionChanged(id);
  if (keepUpTo === undefined && !quiet) {
    // 開き直し: 先に空にして「読み込み中」。切り替え（keepUpTo）は剥がれた後に一緒に描くので、ここでは触らない
    // ↑ で呼び出している間は、下書きへ戻してから保存する（呼び出した文を下書きにしない）
    chatRecall.release();
    const editedBeforeRetry = retry && openingDraft?.id === id && openingDraft.revision !== draftRevision;
    if (!fresh) saveDraft().catch(() => {});
    // 新しい会話の欄で始めた添付: できた会話へ付け替える。作っていないのに別の会話へ移るなら、その欄の持ち物として "" に切り離す
    // （後で作る別の会話に紛れ込まない。届いたら "" の下書きに積む）
    if (state.current === null && !fresh && !creatingSession) chatAttach.adoptOwner(null, "");
    state.current = id;
    taskChromeRows.clear(); chromeWindowRows = [];
    if (fresh) adoptUploads(id);
    state.contextWindow = null; state.compactionAt = null; state.compactionPhase = null; state.compactions = [];
    state.rebuilds = []; state.rebuildPhase = null; state.closedQuestions = [];
    paintContextStrip();
    try { localStorage.setItem("agent-host-current", id); } catch {}
    if (channelsUi.tab !== 'channels') viewAddress.note({ sessionId: id });
    state.loadingSession = id;
    syncWorkEntry();
    if (fresh) freshSessionId = id;
    openingDraft = null;
    $("settingsError").textContent = "";
    syncSettingsHold();
    state.awaitingSession = false;
    state.submitting = false;
    syncRunState();
    syncTopbar().catch(() => {});
    clearThread();
    if (!fresh) loadDraft();
    const row = state.sessions.find(session => session.id === id);
    const editable = fresh || Boolean(row && !row.retired && !row.deletedBot && !connStatus.blocksSend());
    const localDraft = state.drafts.get(id);
    if (!fresh) openingDraft = { id, editable, revision: draftRevision, localDraft, dirty: editedBeforeRetry || localDraft?.dirty };
    if (editable) {
      $("prompt").disabled = false;
      if (composerWait.mode !== null) composerWait.idle();
    } else composerWait.busy('access');
    chatRecall.reset();
    chatSuggestion.set(suggestions.get(id) ?? null);
  }
  try {
    await loadAndPaint(id, { keepUpTo, quiet, fresh });
  } finally { if (freshSessionId === id) freshSessionId = null; }
  if (jump && state.current === id && !state.loadingSession) revealMessage(jump);
}

/**
 * 脇の検索の結果を押した。抜粋（jump）があればその発言へ飛び、無ければ（題・状態・場所だけの一致）ただ開く。
 * 今開いている会話の抜粋なら、読み直さずにその発言へ送る
 */
const openFromSearch = (id, jump) => openConversation(id, { jump });

/** 開く呼び出しの順番札（web/child-route.mjs）。openConversation が取り、select（利用者の選び直し）が古くする */
const openGate = createOpenGate();
/** モーダルの中身が読み直しを終えるのを待つ上限。これを越えたら待たずに終える（子のモーダルは開いたまま・検索の発言へは送らない） */
const OPEN_SETTLE_MAX_MS = 3000;

/**
 * 会話を開く入口（ADR 0318）。メインの画面に出るのは根の会話だけで、委譲の子（孫を含む）は依頼元の根の会話をメインに開き、その上のモーダルで出す
 * （子の行き先は web/child-route.mjs）。脇の検索・通知・スマホの通知・起動の復元・ロック待ち・代理送信・Channels・Chrome の窓から、ここを通る。
 * - 子でない会話（根として扱う子 = 端末の AI から任された子・依頼元を消した子 を含む）は、今までどおりメインで開く
 * - jump（検索の抜粋）があれば、開いた会話の中のその発言へ送って輪を付ける（子ならモーダルの中の筋）
 * - タスクの行が引けない（古い記録・上書きされた古い会話）子は、根の会話だけを開く
 * - モーダルが開いているとき: 子でない会話・別の根の子を開くなら、先に今のモーダルを閉じる（前の根の子を上に残さない）。同じ根の別の子は、モーダルの中身を替える
 * - 待ちの間（会話の読み込み・タスクの行・最初の描画）に、後の openConversation や利用者の選び直し（select）があれば、前の呼び出しは何もせずに終わる
 *   （順番札 openGate）。最後に呼んだ会話だけが開く。待ちの間に利用者がモーダルを閉じた・別の子へ替えたときも、その子の筋へは送らない
 */
async function openConversation(id, { jump = null, keepDrawer = false } = {}) {
  if (!id) return;
  const ticket = openGate.begin();
  const route = childRoute(id, state.sessions);
  const dialog = $('workDialog');
  if (!route) {
    if (dialog.open) dialog.close();
    if (!jump) return select(id, { keepDrawer });
    if (id === state.current && !state.loadingSession) { if (narrowView.matches) setDrawer(false); revealMessage(jump); return; }
    return select(id, { jump, keepDrawer });
  }
  if (narrowView.matches && !keepDrawer) setDrawer(false);
  const byId = new Map(state.sessions.map(s => [s.id, s]));
  const taskIds = [];
  for (let child = id; child !== route.root; ) {
    const delegation = byId.get(child).delegation;
    if (delegation.taskId && taskById(delegation.taskId)?.sessionId !== child) taskIds.push(delegation.taskId);
    child = delegation.parentSessionId;
  }
  const requested = sessionStore.tasks(taskIds).catch(() => []);
  if (state.current !== route.root) {
    if (dialog.open) dialog.close();   // 別の根の会話のモーダルを残さない
    await select(route.root, { keepDrawer, viaOpen: true });
    if (ticket.stale() || state.current !== route.root) return;
  }
  if (!route.taskId) return;
  const rows = await requested;
  if (ticket.stale() || state.current !== route.root) return;
  if (rows.length) {
    if (taskCards.sessionId !== route.root) setTaskCards(route.root, []);
    for (const row of rows) {
      if (!isOlderTask(row, taskById(row.taskId))) taskCards.rows.set(row.taskId, row);
    }
    taskCards.ver++;
  }
  const key = `t:${route.taskId}`;
  // 上書きされた古い会話（タスクが今の子として指す会話が別）・まだ行が無い子は開けない。根の会話だけを開いたままにする
  if (ticket.stale() || state.current !== route.root || taskById(route.taskId)?.sessionId !== id || !backgroundItems().some(x => x.key === key)) return;
  openWork(key);
  const view = bg.view;
  await view?.firstPaint;
  // 最初の描画の直後に、溜まっていた読み直しが続けて筋を作り直す。作り直す前に送ると、送った先の行が消えて輪も付かないので、読み直しが済むのを待つ
  // （refreshDetail が済んだ印 settleWaiters で待つ。上限 OPEN_SETTLE_MAX_MS を越えたら待たずに終える）
  await waitDetailSettled(view, OPEN_SETTLE_MAX_MS);
  if (jump && !ticket.stale() && bg.view === view && view?.key === key) revealMessage(jump, true);
}

/**
 * 通知の一覧の行を押した（web/notification-inbox.mjs）。行き先は見ている場所のアドレス（web/view-address.mjs）の go が開く:
 * 会話なら Chats の会話（発言 uuid があればその発言へ送って輪を付ける）、チャンネルなら channels:show（スレッド・投稿まで。着いた投稿は
 * web/channels/thread.mjs・feed.mjs が輪を付ける）
 */
async function openFromNotification(target) {
  if (narrowView.matches) setDrawer(false);
  // 同期で届いた変更（ADR 0250）は 設定 › Pleiad Plus の「届いた変更」、鍵を待つ PC（同期の鍵の承認）は Plus の面を開く
  if (target?.settings === 'plus') {
    if ($('onboardingDialog').open) $('onboardingDialog').close();
    onboarding.open('plus');
    if (target.pane === 'inbox') plusSettings.openInbox();
    else plusSettings.openMain();
    return;
  }
  // 端末の承認待ち（ADR 0248）は 設定 › リモート
  if (target?.settings) { openSettingsPage(target.settings); return; }
  await viewAddress.go(target);
}
// 会話の行の「設定 › コンピューターの操作 を開く」（web/computer-use.mjs）
document.addEventListener('ply-open-settings', e => { if (e.detail?.page) openSettingsPage(e.detail.page); });
/** 設定のそのページを開く（通知から。リモートなら状態も読み直す） */
function openSettingsPage(page) {
  onboarding.open(page);
  if (page === 'remote') remoteSettings.refresh();
  if (page === 'memory') memorySettings?.refresh();
}

/**
 * 検索で探した語を会話の中の検索へ引き継ぎ（開かない。Ctrl+F の 1 手で残りの一致へ進める）、その発言へ送って輪（note-flash）を付ける。
 * 発言は uuid で引く（会話の行の data-uuid と、検索の結果の uuid は同じ値）。見つからなければ語だけ引き継ぐ
 */
async function revealMessage({ uuid, role, query, speaker }, inModal = false) {
  // inModal: 子の会話のモーダルの筋（作業のダイアログ）。主の筋と同じ見え方で、窓の手前を読み足す仕組みは無い（子の会話は丸ごと描く）
  const box = () => (inModal ? workThread() : thread);
  const find = () => (inModal
    ? [...(box()?.querySelectorAll('.m[data-hit-uuid]') ?? [])].find((x) => x.dataset.hitUuid === uuid)
    : [...(box()?.querySelectorAll('.m[data-uuid]') ?? [])].find((x) => x.dataset.uuid === uuid)) ?? null;
  let m = find();
  if (!inModal) {
    if (!m && historyPane.backfill) { flushBackfill(); m = find(); }   // 窓の中の、まだ描いていない手前
    // 窓の手前にある発言は、見つかるまで前の発言を読み足す
    while (!m && state.base > 0 && await loadOlder({ reach: uuid })) m = find();
  } else if (modalChild?.view) {
    // 実例で開いた子の会話は末尾の窓だけを描く。窓の手前にある発言は、見つかるまで前を読み足す
    const pane = modalChild.view.historyPane;
    if (!m && pane.backfill) { pane.flushBackfill(); m = find(); }
    while (!m && pane.base > 0 && await pane.loadOlder({ reach: uuid })) m = find();
  }
  (inModal ? modalToc : toc).carry(query, { scope: role === 'tool' ? 'tool' : speaker === 'user' ? 'user' : 'answer', uuid });
  if (!m) return;
  const mark = m.querySelector('mark.searchhit.active');
  revealFold(mark ?? m);   // 長い発言の畳まれた部分に一致があれば、動かさずに開く（web/fold.mjs）
  // 発言の頭を上から 90px の位置へ。長い発言で一致が画面の下に外れるときだけ、一致そのものへ送る
  const row = m.closest('.mw') ?? m;
  const deep = mark && mark.getBoundingClientRect().top - row.getBoundingClientRect().top > (inModal ? $('workBody') : log).clientHeight - 160;
  const target = deep ? mark : row;
  (inModal ? modalNav : nav).scrollToRow(target, 90, () => flashMessage(m, mark));
}
let flashedMessage = null, flashMessageTimer = 0;
/** 着いた発言の吹き出しに輪を 1 度だけ（入力欄の上の一行・添付の入口と同じ note-flash）。一致のある塊があればその塊に */
function flashMessage(m, mark) {
  const body = mark?.closest('.body') ?? m.querySelector(':scope > .body') ?? m.querySelector('.body') ?? m;
  clearTimeout(flashMessageTimer);
  flashedMessage?.classList.remove('flash');
  void body.offsetWidth;
  body.classList.add('flash');
  flashedMessage = body;
  flashMessageTimer = setTimeout(() => { body.classList.remove('flash'); if (flashedMessage === body) flashedMessage = null; }, 1300);
}

let historyWaitId = 0;
let historyWaitModule;
let historyWaitMounted = false;
function loadHistoryWaitModule() {
  return historyWaitModule ??= import('./generated/react.mjs').catch(error => {
    historyWaitModule = null;
    throw error;
  });
}
function beginHistoryWait(wait) {
  uiStore.setState({ historyWait: wait });
  if (!wait || historyWaitMounted) return;
  loadHistoryWaitModule().then(({ mountHistoryWait }) => {
    if (historyWaitMounted || !uiStore.getState().historyWait) return;
    const unmount = mountHistoryWait($("historyWait"), uiStore, { subscribe: onLanguageChange, historyLoading: () => t('pending.historyLoading') });
    historyWaitMounted = true;
    addEventListener('pagehide', event => { if (!event.persisted) unmount(); });
  }).catch(error => console.error('Could not load the history waiting display', error));
}
/** 一覧に出る会話（委譲の子・bot の会話ではない）のうち、いちばん最近動いたもの。無ければ null */
function mostRecentSession(sessions = state.sessions) {
  const at = (s) => new Date(s.lastModified ?? 0).getTime() || 0;
  let best = null;
  for (const s of sessions) if (!s.bot && !s.delegation && !s.unsent && (!best || at(s) > at(best))) best = s;
  return best;
}
async function loadAndPaint(id, { keepUpTo, quiet, fresh }) {
  sessionLoads.cancel(state.displayLoad);
  // 開き直し・枝の切り替えは描き終えるまで「表示した」と言わない（静かな読み直しの間は、今の表示が映している位置のまま）
  if (!quiet) shownUpTo.delete(id);
  const load = sessionLoads.begin(id);
  state.displayLoad = load;
  const draftAtOpen = openingDraft?.id === id ? openingDraft : null;
  const previousWait = uiStore.getState().historyWait;
  const wait = keepUpTo === undefined && !quiet && !fresh
    ? { id: ++historyWaitId, sessionId: id, startedAt: previousWait?.sessionId === null ? previousWait.startedAt : performance.now() } : null;
  const clearWait = () => { if (uiStore.getState().historyWait === wait) uiStore.setState({ historyWait: null }); };
  let data;
  try {
    // 初回の React の読み込みより先に履歴を要求する。静かな読み直しでは今の履歴の続きだけを頼む。
    const history = loadHistory({ sessionId: id, live: true, watch: true },
        quiet && state.messages.length ? { messages: state.messages, presents: state.presents, base: state.base, presentBase: state.presentBase } : null,
        { window: true, bulk: true, current: () => state.displayLoad === load });
    beginHistoryWait(wait);
    data = await history;
  } catch (e) {
    clearWait();
    sessionLoads.cancel(load);
    if (state.current !== id || state.displayLoad !== load) return;
    // 読み直しが切れただけなら、今の表示を残す（つながり直せばもう一度読む）
    if (quiet) return;
    state.loadingSession = null;
    clearThread();
    // 欄は書けるように戻す（以前は無効のまま戻らなかった）。送信は読み込めるまで押せない。欄の上に理由と「もう一度読む」
    if (keepUpTo === undefined) composerWait.failed(() => select(id, { retry: true }), draftAtOpen?.editable === false);
    syncRunState();
    return sys(html.t("chat.sys.historyFailed", { error: e.message }));
  }
  try {
    if (state.displayLoad !== load || keepUpTo === undefined && state.current !== id) return;
    // 静かな読み直しは、今の画面と同じ先頭の行を残して、変わった所から後ろだけ描く
    const plan = quiet && keepUpTo === undefined
      ? retainPlan({ messages: state.messages, presents: state.presents, compactions: state.compactions, base: state.base, presentBase: state.presentBase },
        { messages: data?.messages, presents: data?.presents, compactions: data?.compactions, base: data?.base, presentBase: data?.presentBase })
      : null;
    // Restoration now yields; the loading skeleton must never replace a partial replay.
    clearWait();
    await paintSession(id, data, { keepUpTo, load, quiet, fresh, plan, draftAtOpen });
  } catch (e) {
    // 描く途中（枝の読み込みなど）で落ちても、欄を待ちのまま残さない
    if (state.current === id && state.loadingSession === id && keepUpTo === undefined && !quiet) {
      state.loadingSession = null;
      composerWait.failed(() => select(id, { retry: true }), draftAtOpen?.editable === false);
      sys(html.t("chat.sys.historyFailed", { error: e.message }));
    } else throw e;
  } finally { clearWait(); sessionLoads.cancel(load); }
}

/**
 * 読んだ履歴を今の会話にする。keepUpTo を渡すと、その添字より前の発言（と剥がれていない印）は画面に残し、
 * 続きだけ描く。タイトル・一覧の選択・入力欄もここで一緒に切り替わる（= 描画の最終コマと同じタイミング）。
 * transition は選択前のノード座標。本文の高さを畳まず、ノードを横移動する。
 */
async function paintSession(id, data, { keepUpTo, transition, load, quiet = false, fresh = false, plan = null, draftAtOpen = null } = {}) {
  mainView.prepare({ keepUpTo, plan });
  filePreview.sessionChanged(id);
  const snapshots = branchSnapshots();
  if (keepUpTo !== undefined) saveDraft().catch(() => {});
  if (state.current !== id) { taskChromeRows.clear(); chromeWindowRows = []; }
  state.current = id;
  bootHold = null;
  if (state.contextInfoId !== id) { state.contextInfo = null; state.contextInfoId = null; }   // 前の会話の記録を持ち越さない
  paintOutbox();
  refreshOutbox(id).catch(() => {});
  try { localStorage.setItem("agent-host-current", id); } catch {}
  if (channelsUi.tab !== 'channels') viewAddress.note({ sessionId: id });
  state.awaitingSession = false;
  state.submitting = false;
  mainView.adopt(data);   // 発言・窓の先頭・提示・開いた直後の発言の id は本文の面の持ち物
  state.contextWindow = data?.contextWindow ?? null;
  state.compactionAt = data?.compactionAt ?? null;
  state.compactionPhase = null;
  state.compactions = data?.compactions ?? [];
  state.rebuildPhase = null;
  state.rebuilds = data?.rebuilds ?? [];
  state.closedQuestions = data?.closedQuestions ?? [];
  restoreSwitched(id, data?.messages);
  paintContextStrip();
  // 系譜（lineage）は待たずに本文を先に描き、分岐点の印は届いてから付ける（下の family）。
  // 系譜はサーバーが全エージェントの一覧から組むので、待つと開くたびに 1〜3 秒止まっていた。
  // 別の家族の会話へ移ったなら、前の家族で分岐点を描かないように先に忘れる
  if (!branches.has(id)) branches.reset();
  if (state.current !== id || load && state.displayLoad !== load) return;
  // 読み込み中の再生が終わるまで、送信や読み足しは始めない。

  if (navSession !== id) { navSession = id; nav.reset(); toc.reset(); }
  // つなぎ直しで本文を再生しても、入力途中の単独カードは同じ要素を使う。
  const waitingRows = quiet ? [...thread.querySelectorAll(':scope > .mw[data-key^="perm:"]:not(.done)')] : [];
  const waitingEditors = new Map();
  if (quiet) for (const input of thread.querySelectorAll('.tc-appr [data-approval-input]')) {
    waitingEditors.set(input.closest('.tc-appr').dataset.permId, input);
  }
  // 読んだ履歴を筋に描き、取り置いた出来事を流し直す（本体は mainView.paint。入力欄の下書きを戻すのは主だけの仕事）
  const res = await mainView.paint(data, {
    id, load, keepUpTo, transition, quiet, plan,
    beforeFirstPaint: () => {
      if (quiet || fresh || draftAtOpen && (openingDraft !== draftAtOpen || draftRevision !== draftAtOpen.revision)) return;
      const local = state.drafts.get(id);
      if (!local?.dirty && (!draftAtOpen || !draftAtOpen.dirty && local === draftAtOpen.localDraft)) {
        const draft = data?.draft ?? { text: "", attached: [] };
        const attached = (draft.attached ?? []).map(a => ({ ...a, dataUri: local?.attached?.find(old => old.path === a.path)?.dataUri }));
        state.drafts.set(id, { ...draft, attached });
      }
      loadDraft();
      if (draftAtOpen) draftAtOpen.revision = draftRevision;
    },
  });
  if (!res || state.current !== id || load && state.displayLoad !== load) return;
  if (openingDraft === draftAtOpen) openingDraft = null;
  state.loadingSession = null;
  $("prompt").disabled = false;
  if (composerWait.mode === null) syncRunState();
  else composerWait.idle();
  syncTopbar();
  // 現在の待ちカードを本文の後に描く。
  for (const row of waitingRows) {
    if (!row.isConnected && state.waitingCards.has(row.dataset.key.slice(5))) mainView.place(row);
  }
  paintPendingPerms(id);
  for (const input of thread.querySelectorAll('.tc-appr [data-approval-input]')) {
    const previous = waitingEditors.get(input.closest('.tc-appr').dataset.permId);
    if (!previous || previous === input) continue;
    input.value = previous.value;
    input.closest('details').open = previous.closest('details').open;
    input.setSelectionRange(previous.selectionStart, previous.selectionEnd, previous.selectionDirection);
  }
  paintComputerWait();
  // 中断した会話は末尾に「■ 中断しました」（保存された状態から。読み直しても消えない）。loadSession の値が一覧より新しい
  const opened = state.sessions.find(s => s.id === id) ?? { id };
  if (data && 'interrupted' in data) opened.interrupted = data.interrupted ?? null;
  paintInterruptLine(!isRunningHere() && isInterrupted(opened) ? opened.interrupted : undefined);
  acknowledgeDisplayed(id, Math.max(data?.completedAt ?? 0, isInterrupted(opened) ? interruptReadPoint(opened) : 0) || data?.completedAt);
  noteShown(id, data?.shownAt);   // 描き終えた。次の閲覧状況の報告（1 秒ごとに見比べる）でホストへ届く
  const groups = placeJunctions({ snapshots });
  const moving = transition ? groups.find(r => r.dataset.key === transition.key) : null;
  if (transition) {
    for (const node of res.added) node.animate([{ opacity: .15 }, { opacity: 1 }], { duration: motionDuration(420), easing: EASING });
  }
  if (sessionContext.isOpen()) refreshContextInfo().catch(() => {});
  if (rightPane.isOpen() || $('workDialog').open) refreshTaskChromeWindows();
  loadTaskCards(id).then(() => {
    if (state.current === id && (!load || state.displayLoad === load)) repaintTasks();
  }).catch(() => {});
  thread.classList.toggle("branched", branches.has(id));   // 枝があるとき、筋は「今いる枝」として青く太い
  if (isRunningHere()) activity.show(activity.text || ACTIVITY_LABEL.running);   // 走っている会話を開いたら末尾に弧
  else if (behindHere() || backgroundCounts().live) activity.show(t("activity.waitingBackground"));     // ターンは終わったが裏の子が残っている会話は衛星（待てないものだけなら印なし）
  relayoutBranches();     // 稼働表示が出た後の高さで、今いる枝の終端ノードを置き直す
  $("prompt").placeholder = branchIsFresh(id) ? t("chat.composer.firstMessage", { name: branches.nameOf(id) }) : promptPlaceholder();
  // 対応を終えたエージェントの会話は読むだけ。入力欄を閉じ、理由を末尾に出す（送信はサーバーも断る）
  const retired = data?.retired ?? null;
  if (retired) { sys(escText(retired)); $("prompt").disabled = true; $("prompt").placeholder = retired; }
  syncResume();
  mainView.finish(res, { keepUpTo, quiet });
  restorePastSubagents(id);
  if (!browserEmbedded) loadBranches(id).then(() => {
    if (state.current !== id || load && state.displayLoad !== load) return;
    if (state.busy) { pendingBranchReload = true; return; }
    const stick = atBottom();
    thread.classList.toggle("branched", branches.has(id));
    placeJunctions();
    if (!retired) $("prompt").placeholder = branchIsFresh(id) ? t("chat.composer.firstMessage", { name: branches.nameOf(id) }) : promptPlaceholder();
    syncResume();
    if (stick) scrollToEnd();
  }).catch(() => {});
  if (moving) await moving.promote(transition.snapshot);
  if (load?.syncHistory && state.current === id && state.displayLoad === load) void syncHistory();
  // 空の新規会話を描いたあとの空き時間で、次に履歴を開くための部品だけを読む。
  if (fresh && !historyWaitModule) {
    (globalThis.requestIdleCallback ?? (callback => setTimeout(callback, 150)))(() => {
      if (!state.loadingSession) loadHistoryWaitModule().catch(() => {});
    });
  }
}

/**
 * ターンが終わった後、履歴を静かに読み直す。ライブで描いた発言（data-key が live:）に
 * 履歴の添字と uuid を付け（同じ id で「ここから分岐」が押せるように）、枝の筋の件数を合わせる。
 * 照合するのはライブで描いた節だけ。履歴から描いた古い発言は本文が同じでも触らない。
 * 1 つの添字は 1 つの節にしか付けない（分岐点や切り替えはこの対応を信じる）。
 */
async function syncHistory() {
  if (state.busy) { pendingHistorySync = true; return; }
  const id = state.current;
  if (!id) return;
  // 走っている間に開いた窓は、ターンの頭を畳んだ仮の発言（live。ADR 0257）を持つ。保存された履歴とは並びが違うので、添字で照合せずに読み直す
  if (state.messages.some(m => m?.live)) { await select(id, { reload: true }); return; }
  const before = state.messages.length;
  const data = await loadHistory({ sessionId: id }, { messages: state.messages, presents: state.presents, base: state.base, presentBase: state.presentBase }, { window: true }).catch(() => null);
  if (!data || state.current !== id) return;
  if (state.busy) { pendingHistorySync = true; return; }
  // 差分でつなげず窓が替わって返った（手前が書き換わった・圧縮など）: 画面の行の通し番号が合わないので、読み直して描き替える
  if (data.base !== state.base || data.presentBase !== state.presentBase) { await select(id, { reload: true }); return; }
  state.messages = data.messages ?? [];
  restorePastSubagents(id);
  state.presents = data.presents ?? [];
  const claimed = new Set();
  // text.end で uuid が分かっていた発言は、履歴の添字を uuid で引く
  for (const m of thread.querySelectorAll('.mw[data-key^="live:"] .m[data-uuid]')) {
    const idx = state.messages.findIndex((x) => x.uuid === m.dataset.uuid);
    if (idx < 0 || claimed.has(idx)) continue;
    m.closest(".mw").dataset.key = `m:${state.base + idx}`;
    claimed.add(idx);
  }
  // 残り（人間の発言、uuid の来ないエージェントの発言）は、今回増えた分の中から役割と本文で
  let j = before;
  for (const m of thread.querySelectorAll('.mw[data-key^="live:"] .m[data-role]:not([data-uuid])')) {
    const raw = m.querySelector(":scope > .body")?.dataset.raw ?? m.querySelector(":scope > .body")?.textContent ?? "";
    const idx = state.messages.findIndex((x, i) => i >= j && !claimed.has(i) && x.role === m.dataset.role
      && (m.dataset.role === "user" ? (x.text ?? "") === raw : (!raw || (x.text ?? "") === raw)));
    if (idx < 0) continue;
    setUuid(m, state.messages[idx].uuid);
    m.closest(".mw").dataset.key = `m:${state.base + idx}`;
    claimed.add(idx);
    j = idx + 1;
  }
  // 履歴の添字で描いた行にも、uuid の無いものがある。走っているターンの途中で読み直した（巻き戻して送り直した直後など）ときの
  // 人の発言は、保存前の控えとして uuid 無しで来て m:<添字> の行になる。同じ添字の発言と役割・本文が合えば uuid を付ける
  for (const m of thread.querySelectorAll('.mw[data-key^="m:"] .m[data-role]:not([data-uuid])')) {
    const saved = state.messages[Number(m.closest('.mw').dataset.key.slice(2)) - state.base];
    if (saved?.uuid && saved.role === m.dataset.role && (m.dataset.role !== 'user' || (saved.text ?? '') === userRaw(m))) setUuid(m, saved.uuid);
  }
  branches.update(id, state.messages, { base: state.base });
  if (!branches.has(id)) await loadBranches(id);
  if (state.current !== id) return;
  if (state.busy) { pendingBranchReload = true; return; }
  placeJunctions();
}

// ---------------------------------------------------------------- 分岐

function forkPending(button) {
  if (!button) return () => {};
  const old = [...button.childNodes].map(node => node.cloneNode(true));
  button.disabled = true;
  // 発言の ⋯ は絵だけのボタンなので、弧だけを出す（名前は今のまま）。ほかは弧と字
  const icon = button.classList.contains('who-btn');
  const timer = setTimeout(() => button.replaceChildren(...(icon ? [runMark(t('pending.creatingBranch'))] : [runMark(t('pending.creatingBranch')), t('pending.creatingBranch')])), 150);
  return () => { clearTimeout(timer); if (button.isConnected) button.replaceChildren(...old); button.disabled = false; };
}

/**
 * Create the actual child first, then grow its edge, reveal its node, and promote it.
 * draft（［分岐して送る］）: 送る中身は押した時に決め、分岐を作るのと同じ 1 つの操作（fork の send）でサーバーが分岐先の送信待ちに受け付ける。
 * 分岐の先へ移った後に入力欄を読み直して送ることはしない（ADR 0347）。受け付けられなかったら、中身は分岐先の下書きに残す。
 * 返り値: 分岐を作れたら { sessionId, sent }、作れなかったら null
 */
async function forkFrom(m, { draft, pending } = {}) {
  const uuid = m.dataset.uuid, mw = m.closest('.mw');
  if (!uuid || !state.current || state.busy) return null;
  const key = mw?.dataset.key ?? '';
  const found = state.messages.findIndex(x => x.uuid === uuid);
  const mi = draft ? draft.index - 1 : key.startsWith('m:') ? Number(key.slice(2)) : found < 0 ? -1 : state.base + found;
  const source = state.current;
  const clearPending = forkPending(pending ?? m.querySelector(':scope > .who .who-more'));
  const payload = draft ? resendPayload(draft.text, draft.attached, source) : null;
  const send = payload ? { messageId: randomId(), prompt: payload.prompt, ...(payload.attachments.length ? { attachments: payload.attachments } : {}) } : null;
  if (send && draft.attached.length) provisionalByMessage.set(send.messageId, draft.attached.map(provisionalPresent));
  let made = null, sendError = null;
  state.busy = true;
  log.classList.add('branch-transition');
  try {
    await settingsWrites.get(source);
    if (settingsFailures.has(source)) throw new Error(settingsFailures.get(source).error);
    await modeWrites.get(source);
    const boundary = draft ? { beforeMessageId: uuid } : { upToMessageId: uuid };
    const result = await cmd('fork', { sessionId: source, ...boundary, ...(send ? { send } : {}) });
    if (!result?.sessionId) throw new Error(t('chat.fork.noId'));
    made = { sessionId: result.sessionId, sent: Boolean(send) && !result.sendError };
    if (send && result.sendError) {
      // 分岐はできたが受け付けられなかった。直した中身は分岐先の下書きに残す（移った先で、もう一度送れる）
      sendError = result.sendError;
      provisionalByMessage.delete(send.messageId);
      await persistDraft(result.sessionId, { text: draft.text, attached: draft.attached, editing: draft.editing, version: 2, revision: randomId(), dirty: true });
    }
    await refresh();
    await loadBranches(source);
    const groups = placeJunctions();
    const row = groups.find(r => r.dataset.key === `m:${mi}`);
    if (row) await row.grow(result.sessionId);
    await changeBranch(result.sessionId, row);
    if (made.sent) refreshOutbox(result.sessionId).catch(() => {});
    $('prompt').focus({ preventScroll: true });
  } catch (e) {
    if (send && !made) provisionalByMessage.delete(send.messageId);
    placeJunctions();
    composerError(t("chat.fork.failed", { error: e.message }));
  } finally { clearPending(); await finishBranchChange(); }
  if (sendError) composerError(t('chat.send.failed', { error: sendError }));
  return made;
}

/** The session menu uses the same creation animation as the message action. */
async function forkTail(id) {
  if (state.busy) return;
  const clearPending = forkPending(document.querySelector(`[data-session="${CSS.escape(id)}"] .row-more`) ?? $('sessionMore'));
  try {
  await select(id);
  if (state.current !== id || state.busy) return;
  const last = [...thread.querySelectorAll('.m[data-uuid]')].at(-1);
  if (last) return forkFrom(last);
  state.busy = true;
  log.classList.add('branch-transition');
  try {
    await settingsWrites.get(id);
    if (settingsFailures.has(id)) throw new Error(settingsFailures.get(id).error);
    await modeWrites.get(id);
    const r = await cmd('fork', { sessionId: id });
    await refresh();
    await loadBranches(id);
    const row = placeJunctions().at(-1);
    if (row) await row.grow(r.sessionId);
    await changeBranch(r.sessionId, row);
  } catch (e) { composerError(t("chat.fork.failed", { error: e.message })); }
  finally { await finishBranchChange(); }
  } finally { clearPending(); }
}

async function changeBranch(id, row) {
  const source = state.current;
  // Resolve data before touching the visible selection or conversation.
  sessionLoads.cancel(state.displayLoad);
  const load = sessionLoads.begin(id);
  state.displayLoad = load;
  let painted = false;
  try {
    const data = await loadHistory({ sessionId: id, live: true, watch: true }, null, { window: true, bulk: true });
    const target = data?.messages ?? [];
    // 窓のときは通し番号がずれるので、共通の行を残さず描き直す
    let keep = state.base || data.base ? 0 : commonPrefix(state.messages, target);
    const cut = branches.boundary(source, id);
    if (cut != null) keep = Math.min(keep, cut + 1);
    const anchor = keep ? branchAnchor(keep - 1) : null;
    const retainedIndex = anchor?.dataset.key?.startsWith('m:') ? Number(anchor.dataset.key.slice(2)) : -1;
    keep = Math.min(keep, retainedIndex + 1);
    const transition = row ? { key: row.dataset.key, snapshot: row.snapshot() } : null;
    if (state.current !== source) return;
    await paintSession(id, data, { keepUpTo: keep, transition, load });
    painted = true;
  } finally {
    sessionLoads.cancel(load);
    // 読んだ時点でサーバーは移り先を開いたものとして流れを絞っている。移れなかったなら元の会話に戻す
    if (!painted && state.current === source) cmd('watchSession', { sessionId: source }).catch(() => {});
  }
}
async function switchTo(id, row) {
  if (state.busy || id === state.current) return;
  state.busy = true; row?.lock();
  log.classList.add('branch-transition');
  try { await changeBranch(id, row); }
  catch (e) { row?.unlock(); composerError(t("chat.fork.switchFailed", { error: e.message })); }
  finally { await finishBranchChange(); }
}

// ---------------------------------------------------------------- 送信

/** いま表示しているセッションが走っているか。並行実行するので画面ごとに違う。 */
function isRunningHere() {
  return state.current ? state.runningIds.has(state.current) : state.submitting;
}

// 設定の変更の承認（detached）はターンを止めていない。中断しても残るので、中断・再開の判断には数えない（ADR 0088）
const isWaitingHere = () => [...state.waitingCards.values()].some((p) => (p.blocking ?? !p.detached) && belongsHere(p));
/** いま表示している会話の中断を受け付けて、止まり終えるのを待っているか */
function stoppingHere() {
  return Boolean(state.current) && state.stopping.has(state.current);
}

function syncStopAndResume() {
  const running = isRunningHere();
  $("abort").hidden = !(running || isWaitingHere());
  // 受け付けた中断は、止まり終えるまで押し直せない。
  $("abort").disabled = running && stoppingHere();
  syncWorkStop();
  syncResume();
}

/** 実行状態から見た目を合わせる。走っている本数ではなく「この画面が走っているか」で決める。 */
function syncRunState() {
  const here = isRunningHere();
  const deletedBot = state.sessions.find(x => x.id === state.current)?.deletedBot;
  $('deletedBotNotice').hidden = !deletedBot;
  $('deletedBotNotice').textContent = deletedBot ? t('deletedBotReadOnly') : '';
  $('composer').hidden = Boolean(deletedBot);
  voiceUi.sync();
  nav.syncRunning();
  // エージェント・作業ディレクトリは実行中も次のターンの分を予約できる（チップは無効にしない）
  // 新規会話は会話の ID を受け取ったら、履歴の応答を待たずに送れる
  $("send").disabled = submittingMessages.has(state.current)
    || state.loadingSession === state.current && Boolean(state.current) && state.current !== freshSessionId
    || noAgent.blocks() || composerWait.blocksSend() || Boolean(retiredHere()) || connStatus.blocksSend() || Boolean(composerShellMode ? null : uploadBlockReason());
  // 送れない理由（送信中・失敗の添付）は送信ボタンの title に出す
  const sendBtn = $("send"), upReason = composerShellMode ? null : uploadBlockReason();
  if (upReason) { if (sendBtn.dataset.upBlock === undefined) sendBtn.dataset.upBlock = sendBtn.getAttribute("title") ?? ""; sendBtn.setAttribute("title", upReason); }
  else if (sendBtn.dataset.upBlock !== undefined) { sendBtn.setAttribute("title", sendBtn.dataset.upBlock); delete sendBtn.dataset.upBlock; }
  syncStopAndResume();
  syncEditTail();   // 編集中の帯の「走っている返答は止まる」
  chatSuggestion.refresh();   // 次のメッセージの候補は、返答が終わってから出す
  controls.fit();   // 中断が出入りすると行の幅の配分が変わる
  if (!here) {
    closeTurnEl();
    // ターンは終わったが裏の作業が残っている。末尾の節は消さずに衛星にする（中断は出さない）
    // 待てないもの（端末・裏のコマンド）だけが残っているときも、止める口（バックグラウンド N）のために行を残す
    if ((behindHere() || backgroundCounts().live) && !state.loadingSession) activity.show(activity.text || t("activity.waitingBackground"));
    else activity.hide();
  }
}

function clearSentDraft(id, text, attachments, revision) {
  const key = id ?? '';   // 新しい会話の欄（id が null）の下書きのキーは ''
  const draft = state.current === id ? { text: $('prompt').value, attached: state.attached } : state.drafts.get(key);
  if (revision !== undefined) {
    if (state.current === id) {
      if (draftRevision !== revision) return;
      const saved = state.drafts.get(key);
      if (saved && (saved.text !== draft.text || JSON.stringify(saved.attached) !== JSON.stringify(draft.attached))) return;
    } else if (draft?.revision !== revision) return;
  } else {
    const paths = (list) => JSON.stringify(list.map(a => a.path).sort());
    if (draft?.text !== text || paths(draft.attached ?? []) !== paths(attachments)) return;
  }
  const cleared = randomId();
  const sent = noteSent(id, draft?.text ?? text);
  if (state.current === id) {
    $('prompt').value = ''; state.attached = []; renderAttached(); $('slashHint').textContent = ''; slashSkills.close(); fitPrompt();
    draftRevision = cleared;
    chatRecall.sent(sent);
  }
  dropSuggestion(id);
  persistDraft(key, { text: '', attached: [], revision: cleared, dirty: true }).catch(() => {});
}
/**
 * 通話で確定した発言を会話へ送る（web/voice/index.mjs の slot.send）。入力欄を通さず、sendMessage へ直に渡して会話の行に置く
 * （状態は声の 3 つの言い方。web/voice/chat-send.mjs・delivery.mjs）。入力欄の書きかけには触れない
 */
const submitVoiceText = createChatVoiceSender({
  state, cmd: (command, args) => cmd(command, args), randomId, freshId: () => freshSessionId, delivery: voiceDelivery,
  ensureSession: async () => {
    const id = state.current ?? await (creatingSession ?? startNew());
    return state.current === id ? id : null;
  },
  settingsSettled: async (id) => { await settingsWrites.get(id)?.catch(() => {}); await modeWrites.get(id); },
  // その会話を開いて落ち着いているときだけ、入力欄の今の設定（メインの送信と同じ settings）。開き途中・移った後は添えない
  captureSettings: (id) => {
    if (state.current !== id || state.busy || state.loadingSession) return undefined;
    const settings = captureSendSettings();
    return typeof settings?.worktreePending === 'boolean' ? settings : undefined;
  },
  place: (sessionId, messageId, text) => {
    if (messageRow(messageId)) return;
    markDelivery(ensureMessageRow(messageId, text, new Date().toISOString()), 'sending');
    syncOutboxRows(outboxes.get(sessionId) ?? []);
  },
});

// メインの入力欄の配送（web/composer/sender.mjs。子の会話のモーダルの入力欄も同じ核を使う）
const chatSender = createSender({
  t, cmd: (command, args, options) => cmd(command, args, options), limitOp, randomId, receipts, saveReceipts, refreshOutbox,
  scheduled: (sessionId) => { armedSends.delete(sessionId); paintArmed(); },
  clearSent: clearSentDraft,
  // 吹き出しは、受理の応答が先でも userMessage が先でも、この仮の添付で描く
  beforeSend: (sessionId, request, full, ordered) => {
    if (ordered.length && !messageRow(request.messageId)) provisionalByMessage.set(request.messageId, ordered.map(provisionalPresent));
  },
  afterSend: (sessionId, request, full) => {
    if (state.current === sessionId && !messageRow(request.messageId)) {
      markDelivery(ensureMessageRow(request.messageId, full, new Date().toISOString()), 'sending');
      syncOutboxRows(outboxes.get(sessionId) ?? []);
    }
  },
  say: (text) => { $('settingsError').textContent = text; },
});

function captureSendSettings() {
  const { session, draft, backend, account, endpoint } = composerSelection();
  // 一覧より先に開いた会話は、ホストに保存済みの設定で送る。
  if (state.current && !session) return undefined;
  const prefs = (state.prefs.backends ? state.prefs.backends[backend] : state.prefs) ?? {};
  const vocab = vocabRequests.cache.get(vocabCache(backend, endpoint ? '' : account, vocabCwd(session, draft)));
  const mode = draft?.mode ?? (draft?.reset ? undefined : session?.nextSettings?.mode)
    ?? (session?.backend === backend ? session.mode : prefs.mode);
  return {
    backend,
    account: account ?? '',
    endpoint: endpoint ?? '',
    cwd: (draft?.cwd ?? session?.nextSettings?.cwd ?? session?.cwd ?? state.cwd).trim(),
    model: draft?.model ?? (draft?.reset ? '' : session?.nextSettings?.model ?? session?.model ?? (session ? '' : state.model ?? prefs.model ?? '')),
    effort: draft?.effort ?? (draft?.reset ? '' : session?.nextSettings?.effort ?? session?.effort ?? (session ? '' : state.effort ?? prefs.effort ?? '')),
    mode: mode ?? (vocab ? selectedMode(session, backend, vocab.modes, draft) : ''),
    worktreePending: session ? Boolean(session.worktreePending) : null,
  };
}

/**
 * 入力欄から送る。押した瞬間に入力欄を空にし、会話の中に吹き出し（下に「送信中」）を出す。渡れば行になり、
 * 応答が無い・送れなかったときは、同じ吹き出しの下に［再送する］［取り消す］が残る（retry: 吹き出しの［再送する］）
 */
async function submit({ at = armedSends.get(state.current), retry = false } = {}) {
  if (!retry) {
    if (chatEdit.active) return chatEdit.send();
    if (shellComposer.active) return runShellFromComposer();
    if (shellComposer.blocked) return shellComposer.flash();
    if (composerWait.held) { composerWait.point(); return; }
    const upBlock = uploadBlockReason();
    if (upBlock) { notify(upBlock); flashAttachEntry(); return; }
  }
  const target = state.current;
  if (submittingMessages.has(target) || state.busy ||
      (state.loadingSession && state.loadingSession !== freshSessionId) || (!retry && (composerWait.blocksSend() || retiredHere()))) return;
  const key = receipts.has(target ?? '') || receipts.get('')?.sessionId !== target ? target ?? '' : '';
  const pending = receipts.get(key);
  if (target && receipts.get('')?.sessionId === target && submittingMessages.has(null)) return;
  const text = retry ? '' : $('prompt').value;
  const ordered = retry ? [] : orderedAttachments();
  if (!pending && !text.trim() && !ordered.length) return;
  if (retry && !pending) return;
  if (!retry) saveDraft().catch(() => {});
  // 送りかけの発言（応答が無かった・送れなかった）が残っている間は、次の発言を送らない。その吹き出しの［再送する］か［取り消す］で片付ける
  if (!retry && pending) {
    if (text.trim() || ordered.length) { paintOutbox(); notify(t('chat.send.unknownPrevious')); }
    return;
  }
  completionNotifications.requestPermission();
  slashSkills.close();
  const revision = draftRevision;
  const settings = pending ? pending.settings : captureSendSettings();
  const input = pending ? null : { text, ordered, at, agentLang: state.sessions.find(s => s.id === target)?.agentLocale ?? uiLang,
    inDoc: composerEditor.attachmentKeys(), attachedKey, attachmentLine, cwd: settings?.cwd, mode: settings?.mode, settings, revision };
  const compact = !pending && text.trim() === '/compact' && !ordered.length;
  if (compact && !canCompactHere()) {
    sys(t('compaction.agentManaged', { agent: labelOf(selectedBackend()) }));
    return;
  }
  const captured = pending ?? (!at && !compact ? chatSender.capture({ ...input, sessionId: target }) : null);
  if (captured && !pending && !target && state.draft.creationRequest) captured.creationRequest = state.draft.creationRequest;
  if (captured && !pending && ordered.length) provisionalByMessage.set(captured.messageId, ordered.map(provisionalPresent));
  // 押した瞬間に入力欄を空にする。送れなかった発言は入力欄へ戻さず、会話の中の吹き出しに残る（［再送する］は同じ発言を送り直す）
  if (captured && !retry) clearSentDraft(target, undefined, [], revision);
  const acceptStart = performance.now();
  let sessionId = target;
  const resolveSession = async () => {
    let id;
    if (pending?.creationRequest && !creatingSession) {
      const result = await cmd('newSession', pending.creationRequest, { timeoutMs: 15_000 });
      id = result.sessionId;
      if (result.session && !state.sessions.some(s => s.id === id)) state.sessions.push(result.session);
      const blank = state.drafts.get('');
      if (blank?.creationRequest?.requestId === pending.creationRequest.requestId) {
        const { creationRequest: _, ...value } = blank;
        if (value.text || value.attached?.length) persistDraft(id, value).catch(() => {});
        dropBlankDraft();
      }
      refresh({ listedOnly: true }).catch(() => {});
    } else {
      id = await (creatingSession ?? startNew());
    }
    if (captured?.settings?.worktreePending === null) {
      // 作成中に画面に出ていなかったリポジトリの初期設定だけを補う。
      const row = state.sessions.find(s => s.id === id);
      captured.settings.worktreePending = Boolean(row?.worktreePending && row.cwd === captured.settings.cwd);
    }
    waitInfo.newSessionMs = Math.round(performance.now() - acceptStart);
    // 会話を作ると画面が開き直る（吹き出しが消える）。受け取りが会話の id を持った後に、吹き出しを置き直す
    setTimeout(paintOutbox, 0);
    return id;
  };
  const waitInfo = { phase: 'send', hasNewSession: !target, hadWorktree: Boolean(settings?.worktreePending) };
  submittingMessages.add(target);
  if (captured) { unsentLocal.delete(captured.messageId); sendingIds.add(captured.messageId); }
  syncRunState();
  let outcome = 'error';
  try {
    if (captured) {
      // 受け取りは同期で置かれる。応答を待たずに、会話の中へ「送信中」の吹き出しを出す
      const sending = chatSender.sendCaptured(key, captured, resolveSession);
      paintOutbox();
      const receipt = await sending;
      sessionId = receipt.sessionId;
      // 新しい会話の最初の発言も、↑ の並びと入力欄の呼び出しに足す（会話があるときは押した瞬間に足した）
      if (!target && !retry && text.trim()) {
        const sent = noteSent(sessionId, text);
        if (state.current === sessionId) chatRecall.sent(sent);
      }
      refreshOutbox(sessionId).catch(() => {});
    } else {
      sessionId ??= await resolveSession();
      if (!sessionId) return;
      if (compact) {
        await cmd('compactConversation', { sessionId });
        clearSentDraft(sessionId, text, [], revision);
      } else {
        await chatSender.send({ ...input, sessionId });
      }
    }
    if (state.current === sessionId) $('settingsError').textContent = '';
    outcome = 'sent';
  } catch (e) {
    const here = state.current === target || sessionId && state.current === sessionId;
    if (captured) {
      // 受け取りが残っているなら、吹き出しの下に出す（応答が無かった・線が切れた = 結果不明、それ以外 = 送れなかった）。
      // 受け取りがもう無いのは、サーバーの送信待ちが引き取った（応答だけ失われた）とき。以後の姿はサーバーが決める
      if ([...receipts.values()].some((r) => r.messageId === captured.messageId)) {
        unsentLocal.set(captured.messageId, { kind: e.noReply || e.disconnected ? 'unknown' : 'failed', error: e.message });
        if (!here) notify(`${t('chat.delivery.failed')} · ${e.message}`);
      }
    } else {
      const message = at ? t('schedule.scheduleFailed', { error: e.message }) : t('chat.send.failed', { error: e.message });
      if (here) $('settingsError').textContent = message;
      else notify(message);
    }
  } finally {
    waitInfo.sendMs = Math.round(performance.now() - acceptStart) - (waitInfo.newSessionMs ?? 0);
    slowClient.recordSubmitWait({ sessionId: sessionId ?? undefined, ms: performance.now() - acceptStart, outcome, wait: waitInfo });
    submittingMessages.delete(target);
    if (captured) sendingIds.delete(captured.messageId);
    paintOutbox();
    syncRunState();
  }
}

// ---------------------------------------------------------------- 接続

/**
 * このページのトークンが HTTP で通るか（web/connection-status.mjs が、続けて開けなかったときに 1 回だけ聞く）。
 * Cookie は送らない（別のタブが新しいトークンの Cookie を置いていても、このページの WebSocket は ?token= で開くため）
 */
async function checkToken() {
  try {
    const res = await fetch(`/auth-check?token=${encodeURIComponent(token)}`,
      { method: "HEAD", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(5000) });
    if (res.status === 401) return "denied";
    // サーバーは 204 か 401 だけを返す。ほかの値（ブラウザーのリモートの SW の 403・503 など）は、ホストまで届いていない
    return res.ok || res.status === 304 ? "ok" : "unreachable";
  } catch { return "unreachable"; }
}

function connect() {
  transport.attach(createHostSocket(`ws://${location.host}/ws?token=${encodeURIComponent(token)}`), {
    open() { thread.classList.remove("activity-offline"); runningTools.cards.forEach(c => c.querySelector(".tc-res")?.paint?.(Date.now())); connStatus.opened(); },
    close() { waitingReady = false; thread.classList.add("activity-offline"); connStatus.closed(); },
  });
}

function onHostMessage(m) {
    if (m.kind === "ready") {
      // 通話モード（/voice-ws）に対応した接続か（キーを持つこの PC の画面だけ。docs/voice-call.md）
      state.voice = m.voice === 1; voiceUi.refresh();
      // protocolVersion は必ず gate する。想定外なら黙って誤動作させない
      if (m.protocolVersion !== PROTOCOL) {
        if (reloadForVersion(m)) return;
        sys(html.t("app.protocolUnsupported", { version: m.protocolVersion }));
        return transport.close();
      }
      // 画面を配ったのと違う版のサーバーにつながった（無停止の更新の切り替え）。下書きを保存して 1 回だけ読み直す
      if (reloadForVersion(m)) return;
      if (waitingHost !== m.hostInstance) {
        for (const id of openCards.ids()) openCards.fold(id, { by: null });
        settingCardsOpen.clear();
        bg.view?.detailCards?.clear();
        state.waitingCards = new Map();
        waitingHost = m.hostInstance;
        waitingRevision = -1;
      }
      waitingReady = false;
      usageSource.reconnect();
      if (m.homeDir) state.homeDir = m.homeDir;
      // サーバーの起動時刻。これより前の更新による中断だけを「更新の後」の一行に数える（syncResumeStrip）
      state.serverStartedAt = Number.isFinite(m.startedAt) ? m.startedAt : null;
      // サーバーの時計とのずれ。出来事の時刻（tool.start の at・ターンの startedAt）から経過を数えるときに補う
      syncServerClock(m.now);
      // 画面と違う言語なら読み直すので、ここで止める
      if (applyLocale(m.locale)) return;
      connStatus.ready();
      state.hostTimeZone = m.hostTimeZone ?? null;
      slowClient.configure(m.slow);
      waitingTrace = m.waitingTrace === true;
      slowClient.flush();
      refreshSchedules().catch(() => {});
      // 切れている間の確認と、旧版がこのブラウザーに持っていた確認済みを送る（受け取られたら旧版の分は消す）
      readCompletions.flush();
      // 切れて止まっていたフォルダーの送信・添付の送信を、受け取り済みの位置から続ける
      folderUpload?.online();
      for (const wake of [...onlineWaiters]) wake();
      // Chrome の窓の表はつなぎ直しで作り直す（サーバーは続けて今の分を送る）
      chromeWindows.clear(); chromeControlStore.clear(); tabHolderStore.clear(); deviceOperating.clear(); browserEntry?.paint(); paintChromeControl();
      // 設定 › プラグインの「外の AI から Pleiad を使う」。ホストの画面でだけ取れて、取れたら出す（web/cli-setup.mjs）
      cliSetup.load();
      // OS の操作（エクスプローラー・ブラウザーで開く）を出してよいか。接続元を見てサーバーが答える（遠隔なら false）
      // 同じ答えで、添付の札に出どころを付けるか（ホストの画面でない接続）も決める（composer-layout.mjs の attachSources）
      cmd("hostCapabilities").then((c) => {
        state.hostCaps = c ?? null;
        remoteSettings.setReviewMode(c?.reviewMode === true);
        computerSettings.paint();
        // エージェントのブラウザー（PC の Chrome）への接続の入口。使える環境なら今の状態を取る（設定 › ブラウザー）
        browserSettings.hostCapsChanged();
        state.osActions = c?.osActions === true && !window.plyRemote;
        remoteSettings.setHostScreen(state.osActions);
        // 可視化を隔離の origin（ADR 0295 の 3）の localhost で描く。隔離のリスナーはループバックだけで待つので、LAN のブラウザーの画面では使わず srcdoc で描く
        // （端末のアプリは端末の中のプロキシの port が来る）
        const loopbackScreen = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
        configureIsolatedOrigin(c?.browserUnify?.isolated && loopbackScreen ? { port: c.browserUnify.isolated,
          mintOnce: (origins) => cmd("vizOnce", { origins }).then((r) => r?.token ?? null) } : null);
        filePreview.osChanged();
        syncAttachButton();
        renderAttached();
        chromePanel?.reconnected();
        browserEntry?.paint(); chromeProfilePill?.refresh();
        if (c?.browserUnify) loadBrowserUnify().then((unify) => {
          unify.capsChanged(c);
          connectFilePages(unify);
          cmd('pageEnv', { theme: document.documentElement.dataset.theme ?? 'auto' }).catch(() => {});
          if (state.osActions) cmd('chromeStatus').then((status) => { chromeLink = status?.state ?? null; }, () => {});
        }).catch(() => {});
      }).catch(() => {});
      // 開く前から承認待ちがあれば、ここでダイアログに出す
      remoteSettings.refresh();
      residentSettings.refresh();
      // 設定 › Pleiad Plus の項目の出し入れと開いているページ。WS が開くまでは取れないので、つなぐたびに取り直す
      void plusSettings.reconnected().then(status => {
        if (status) sessionTodo.onEvent({ type: 'plusStatus', status });
      });
      paintSideFoot();
      // この PC の通知の設定。見ている会話を知らせ直す（つなぎ直した接続には、まだ印が無い）
      notifySettings.refresh();
      notificationInbox.reconnected();
      // 同じ会話を開いたままでも、切れたときに受け取れなかった ToDo の一覧を取り直す
      sessionTodo.reconnected();
      channelsUi.reconnected();   // スレッド・DM の ToDo も同じ
      presenceReporter.reset();
      presenceReporter.report(true);
      channelPresence.reset();
      channelPresence.report(true);
      modalPresence.reset();
      syncModalWatch({ force: true });
      // 切れていた間の出来事は届いていない。見ている子の詳細を 1 回読み直す
      if (bg.view?.liveChild) { if (modalChild && modalChild.owner === bg.view) openLiveChild(bg.view); }   // 見張りを先に張り直し、窓を読み直す（取り置いた出来事の流し直しまで）
      else bg.view?.follow?.poke({ urgent: true });
      // 復元先が決まっていれば、履歴の監視と読み込みを一覧から独立して始める。
      sessionStore.reconnect();
      let saved;
      try { saved = localStorage.getItem("agent-host-current"); } catch {}
      const wanted = mobileNotify.takeOpenRequest();
      const restore = state.current ?? saved;
      const restored = restore && restoredSession(restore, state.sessions);
      const notification = openGate.checkpoint();
      async function openWanted() {
        if (!channelNoticeAddress(wanted) && !listLoaded.sessions) {
          // A cold notification contains only an ID. Open confirmed roots without
          // the sidebar, and let the sidebar resolve delegated sessions and their parents.
          const delegated = sessionStore.isDelegated(wanted).catch(() => undefined);
          const listed = Promise.resolve().then(() => listing);
          if (await Promise.race([delegated, listed]) !== false) {
            await listed;
            if (!listLoaded.sessions) throw Error(t('app.disconnected'));
          }
          if (notification.stale()) return;
        }
        await openNotificationTarget(wanted, { keepDrawer: true });
      }
      let opened = wanted ? openWanted()
        : restored ? select(restored, { reload: restored === state.current, keepDrawer: true }) : null;
      opened?.catch(() => {});
      const bootSelection = state.current;
      const ticket = wanted && channelNoticeAddress(wanted) ? null : openGate.checkpoint();
      openRecentOnList = !opened && inMobileShell() ? sessions => {
        if (ticket?.stale() || state.current) return;
        const recent = mostRecentSession(sessions);
        if (recent) {
          opened = select(recent.id, { keepDrawer: true });
          opened.catch(() => {});
        }
      } : null;
      loadThreadIndex();
      const listing = refresh({ sharePending: true, listedOnly: true });
      return listing.then(async () => {
        if (opened) {
          // 初回だけ、一覧で委譲の親が判明することがある。
          const mayReroute = () => ticket && !ticket.stale() && state.current === bootSelection;
          const child = !wanted && mayReroute() && childRoute(restore, state.sessions);
          if (child && bootSelection !== child.root) {
            await select(child.root, { keepDrawer: true });
          } else {
            await opened;
            if (mayReroute() && !wanted && composerWait.mode === 'failed' && !state.sessions.some(s => s.id === restored)) {
              const recent = inMobileShell() ? mostRecentSession() : null;
              if (recent) await select(recent.id, { keepDrawer: true });
              else await startNew({ keepDrawer: true });
            }
          }
        } else if (!ticket?.stale() && !state.current) {
          const recent = inMobileShell() ? mostRecentSession() : null;
          if (recent) await select(recent.id, { keepDrawer: true });
          else await startNew({ keepDrawer: true });
        }
        // Channels の面を見ていたなら、その場所（チャンネル・スレッド・bot のページ）へ戻す（初めの 1 回だけ）
        const where = toShowDetail(savedView);
        if (!viewRestored && where && channelsUi.tab === 'channels') viewAddress.go(savedView);
        viewRestored = true;
      }).catch(e => {
        // 最初の接続の待ち（「接続しています…」）を残さない。開けなかった会話の待ちは select が解く
        if (composerWait.mode === "connect") composerWait.idle();
        sys(html.t("app.initFailed", { error: e.message }));
      });
    }

    // 保存される文言（変更の理由・添付の見出し）を今の言語に（web/saved-text.mjs）
    if (m.kind === "event") {
      if (m.event?.type === 'waitingCards') return applyWaitingCards(m.event);
      return onEvent(savedEvent(m.event));
    }
    // PC の内蔵ブラウザーの画面（見ている接続にだけ届く）
    if (m.kind === "screencast") return m.source === 'chrome' ? chromePanel?.onMessage(m) : undefined;

    if (m.kind === "error") sys(`error: ${escText(m.error)}`);
}

// ---------------------------------------------------------------- 操作

// 送信の日時の面（▾・送信の円の右クリックと長押し・Ctrl+Shift+Enter。web/send-menu.mjs）
const sendMenu = chatComposer.useSchedule({
  context: () => ({ available: canScheduleHere() }),
  // 窓を閉じても動き続けるか（常駐しているか）。動き続けないときだけ、面の一言「閉じている間は送れません」を出す
  environment: async () => {
    const status = await cmd('remoteStatus').catch(() => null);
    const resident = status?.resident;
    return { persistent: !resident?.available || Boolean(status?.enabled && resident.keepRunning), hostZone: state.hostTimeZone };
  },
  onSchedule: (at) => submit({ at }),
  onSendNow: () => submit({ at: null }) });
$('armedRemove').onclick = () => { armedSends.delete(state.current); paintArmed(); $('prompt').focus(); };
// 時刻が近づくと「あと 7 時間」が変わる。予定のある会話を開いている間だけ、30 秒ごとに描き直す
setInterval(() => { if (state.current && sendSchedules(state.current).some(r => !r.held)) paintOutbox(); }, 30_000);
/** いま日時を指定して送れるか（送る中身があり、シェルの形でなく、送れる会話か） */
function canScheduleHere() { return Boolean(($('prompt').value.trim() || state.attached.length) && !composerShellMode && !retiredHere()); }
function syncSendMore() { $('sendMore').disabled = !canScheduleHere() || $('send').disabled; }

// 子の会話のモーダルの入力欄（ADR 0315 段 4）。メインと同じ部品を #workBody の外に置き、送る先は「いま詳細に出している子」。
// 下書き・添付・送信中・送信待ちは子ごと。送る核・送信待ちの行・チップ・日時の面はメインと同じ部品
const workEfforts = createEffortsView({ loader: effortsLoader });
const workControls = createWorkControls({
  row: (id) => state.sessions.find(s => s.id === id),
  item: (id) => (workComposer?.childId === id ? workComposer.item : null),
  pending: pendingChoice,
  backends: () => state.backends,
  labelOf,
  vocab: (backend, account, cwd) => vocabRequests.cache.get(vocabCache(backend, account, cwd)) ?? null,
  loadVocab,
  efforts: workEfforts,
  reserve: (patch, id) => reserveSettings(patch, id),
  setMode: writeMode,
  recent: cwdOptions,
  worktreeNote: (branch) => t('worktree.childLocked', { branch }),
  // 子のアカウント・接続先の候補（メインの入力欄と同じ部品。選んでいる値だけ子のもの。connChoices）
  loadChoices: connChoices.load,
  accounts: connChoices.accounts,
  endpointView: connChoices.endpointView,
  revalidate: revalidateVocab,
  repaint: () => { workComposer?.paintControls(); syncWorkUsage(); syncWorkResume(); },
  fail: (error, kind) => workComposer?.say(kind === 'mode' ? t('chat.sys.modeSaveFailed', { error }) : t('chat.settingsHold.settings', { error }), true),
  empty: noEfforts,
});
workComposer = createWorkComposer({
  slot: $('workComposerSlot'),
  cmd: (command, args) => cmd(command, args),
  drafts: { get: (id) => state.drafts.get(id), set: persistDraft },
  attachHost: { cmd: (command, args) => cmd(command, args), whenOnline: (err) => whenOnline(err), openImage: (src, name, path) => openLightbox(src, name, path),
    filePreview: { open: (...a) => filePreview.open(...a) } },
  adopt: (owner, item) => adoptAttachment(owner, item),
  notify: (text) => notify(text),
  agentLang: (id) => state.sessions.find(s => s.id === id)?.agentLocale ?? uiLang,
  format: { attachedKey, attachmentLine },
  send: { cmd: (command, args, options) => cmd(command, args, options), limitOp, randomId, receipts, saveReceipts, refreshOutbox,
    // 子の吹き出しの「送りかけ」の表示（メインと同じ。paintReceiptRow）
    sending: sendingIds, local: unsentLocal, shown: (id) => modalChild?.id === id,
    paintRow: (id, retry) => { if (modalChild?.id === id) paintReceiptRow(modalChild.view, id, retry); },
    settle: settleReceipt, cancelReceipt },
  submitting: submittingMessages,
  settled: async (id) => { await settingsWrites.get(id)?.catch(() => {}); await modeWrites.get(id)?.catch(() => {}); },
  sendOptions: (id) => { const s = workControls.selection(id); return { cwd: s.cwd || '', mode: s.mode || undefined }; },
  // 押した時の子の設定（メインの captureSendSettings と同じ形。サーバーが届ける前にこの値で会話を整える）
  captureSettings: (id) => {
    const s = workControls.selection(id);
    const row = state.sessions.find(x => x.id === id);
    if (!s.backend || !row) return undefined;
    return { backend: s.backend, account: s.endpoint ? '' : s.account ?? '', endpoint: s.endpoint ?? '', cwd: s.cwd ?? '', model: s.model ?? '', effort: s.effort ?? '', mode: s.mode ?? '',
      worktreePending: Boolean(row.worktreePending) };
  },
  controls: workControls,
  outbox: {
    schedules: sendSchedules,
    cancelSchedule: (id) => limitOp('sessions.cancelSchedule', { id }),
    sendScheduledNow: (id) => limitOp('sessions.sendScheduledNow', { id }),
  },
  environment: async () => {
    const status = await cmd('remoteStatus').catch(() => null);
    const resident = status?.resident;
    return { persistent: !resident?.available || Boolean(status?.enabled && resident.keepRunning), hostZone: state.hostTimeZone };
  },
  cwdOf: (id) => workControls.selection(id).cwd || '',
  hostName: () => remoteInfo(window.plyRemote)?.host ?? state.hostCaps?.hostName ?? '',
  compactNote: (id) => t('compaction.agentManaged', { agent: labelOf(workControls.selection(id).backend) }),
  onStop: (item) => stopFromDialog(item),
  onStripLevel: () => syncWorkContext(),
  onResume: (id) => {
    completionNotifications.requestPermission();
    workComposer.say('');
    resumeSession(id).catch((e) => workComposer.say(t('interrupt.resumeFailed', { error: e.message }), true));
  },
  onSync: () => syncWorkResume(),
  compact: (id) => compactFromDialog(id),
  // 自動圧縮の設定は全体のページ。モーダルを閉じてそのページを開く
  compactionSettings: () => { $('workDialog').close(); openAutoCompactionSettings(); },
});

const shellComposer = chatComposer.useShell({
  availability: shellAvailability,
  where: () => ({ cwd: state.cwd.trim() || state.sessions.find(s => s.id === state.current)?.cwd || '', host: remoteInfo(window.plyRemote)?.host ?? '' }),
  touch: () => matchMedia('(pointer:coarse)').matches,
  onAsText: () => submit(),
  onChange: () => { composerPlain = shellComposer.active; composerShellMode = shellComposer.mode; composerEditor.modeChanged(); fitPrompt(); controls.fit(); syncRunState(); } });
// 設定 › コンテキストは全体の設定だけ（フォルダーごとは会話の右パネルの「この場所だけ変える」）。
// 最近の会話の場所は「探す場所を足す」の候補、「設定 › 委譲で変える →」は委譲のページへ
const context = setupContext({ button: $('openContext'), cmd, showMenu,
  show: () => onboarding.page('context'), recentPlaces: cwdOptions, backends: () => state.backends, getPrefs: () => state.prefs,
  openDelegation: () => { $('delegationTab').click(); $('delegationTab').focus(); },
  openClaudeAccount: o => claudeAccounts.open(o) });
// 会話の右パネル「この会話のコンテキスト」。「…」のメニュー（700px 以下・タッチの画面）から開く
const sessionContext = setupSessionContext({ cmd, preview: filePreview,
  session: () => state.sessions.find(s => s.id === state.current) ?? null,
  info: () => (state.contextInfoId === state.current ? state.contextInfo : null),
  refreshInfo: (force) => refreshContextInfo({ force }),
  openSettings: (place) => openContextPage(place), labelOf,
  isRunning: () => Boolean(state.current && state.runningIds.has(state.current)), budget: () => budgetOf(state.prefs), askReview: draftReview,
  openAccount: o => claudeAccounts.open(o) });
// 会話の目次と検索（右パネル。狭い画面は下からのシート）。見出しの虫眼鏡と、会話の画面にいるときの Ctrl+F（macOS は ⌘F）で開く
const toc = createConversationToc({ thread, log, nav, preview: filePreview, narrow: navNarrow, button: $('tocEntry'), onOpen: loadAllOlder });
// 会話の ToDo（承認済み 2026-11-19。web/session-todo.mjs。ADR 0342）。PC は頭の ToDo の入口、700px 以下は ⋮ のメニューの先頭から開く。
// 成果物はファイルのリンクと同じ開き方（ファイル・フォルダーは Pleiad のページ、URL は既定のブラウザー）。右クリックはファイルのメニュー
const sessionTodo = createSessionTodo({
  host: document.querySelector('body > main'), header: document.querySelector('body > main > header.top'), entry: $('todoEntry'), narrow: navNarrow,
  moreButton: $('sessionMore'), cmd, notify: (text) => notify(text), labelOf, logo: (backend) => backendLogo(backend, ''),
  openTask: taskId => { sessionTodo.close(); openWork(`t:${taskId}`); },
  openLink: (link) => (link.kind === 'url' ? openExternalLink(link.url) : filePreview.open({ path: link.path, line: null }, null)),
  linkMenu: (x, y, link, missing) => filePreview.menu(x, y, { path: link.path, kind: link.kind === 'dir' ? 'directory' : 'file', sessionId: state.current, missing }),
  onChange: () => paintMoreEntry(),
});
// 作業のダイアログの会話内検索（2 つ目。同じ部品・同じ右の欄。見る先は選んでいる子の会話で、シートも最前面のダイアログの中に出す）
const workThread = () => $('workBody').querySelector(':scope > .thread.bg-thread');
// 最新へのボタンと Alt+↑↓・End も主と同じ（作業のダイアログが最前面で開いている間、前面の筋に効く。一覧・右の欄・シートの中では奪わない）
// 表示の世代は映している項目（bg.view.key）。合わせ直しの途中で別の項目・子へ移ったら、前の位置へ送り続けない（ADR 0347 第 3 段）
const modalNav = createThreadNav({ log: $('workBody'), thread: workThread, frame: $('workBodyFrame'), keys: $('workDialog'), skip: '.work-side, #filePreview, .toc, .toc-sheet', isRunning: () => bg.view?.item?.live === true,
  generation: () => bg.view?.key ?? null });
const modalToc = createConversationToc({ thread: workThread, log: $('workBody'), nav: modalNav,
  preview: {
    openPanel: (spec) => { mountModalPane(); return filePreview.openPanel(spec); },
    close: (...args) => filePreview.close(...args),
    panelOpen: (key) => filePreview.mounted() === $('workDialog') && filePreview.panelOpen(key),
  },
  narrow: navNarrow, button: $('workTocEntry'), host: $('workDialog'), keyScope: $('workDialog'),
  onOpen: () => modalChild?.view.historyPane.loadAllOlder(),   // 主と同じ（窓の手前の発言を全部読んでから目次・検索の一覧にする。ADR 0182）。読むだけの筋（modalChild なし）は全部描いてある
  inertNodes: () => [$('workOpenList'), $('workCloseList'), $('workDialog').querySelector(':scope > header'), $('workSplit')] });
// 会話の右パネル「git」（ADR 0085）。返答の下の要約行・委譲カードの「変更」・狭い画面の「…」・近道（Ctrl+Shift+G）から開く
gitPanel = setupGitPanel({ cmd, preview: filePreview, session: () => ({ id: state.current ?? null, cwd: state.cwd }),
  jump: jumpToConversation, use: useGitText, worktrees: worktreeOps, canOpen: () => Boolean(state.current && state.git.data),
  onState: (git, { foreign }) => { if (!foreign) { state.git.data = git; state.git.dataOwner = ''; state.git.status = 'confirmed'; paintGit(); } } });
// 会話の右パネル「Chrome の窓」（ADR 0148 第 5 段）。窓のある会話の頭の行の入口から開く。映像は見るだけ（ホストの画面もリモートの端末も）
/** 右パネルの Chrome が映している会話（開いていなければ今の会話）。状態の一行・引き継ぎ・押した位置の輪はこの会話に向く */
function chromeTarget() { return (chromePanel?.isOpen() && chromePanel.sessionId) || state.current || null; }
/** その会話のエージェントの名前（子の会話を映しているときは子のエージェント） */
function chromeAgentName(id) {
  // 一覧に無い会話（子・別の PC の子・件数の上限の外）の名前を、今の会話のエージェントで代用しない。分からなければ空（呼ぶ側が辞書の既定名にする）。
  // エージェントの一覧がまだ届いていなければ、id（claude など）を字にしない
  const own = !id || id === state.current;
  const backend = own ? activeBackendId() : state.sessions.find(s => s.id === id)?.backend;
  return state.backends.find(b => b.id === backend)?.label ?? '';
}
/** リモートの端末で、映像の箱の大きさを測ってその会話を端末から引き継ぐ（fromPc は PC で引き継いでいる窓を端末へ移す） */
async function takeOverOnDevice(id, { fromPc = false } = {}) {
  const size = await chromePanel?.measure(null, { target: id });
  if (!size) throw new Error(t('chromeControl.failed'));
  return cmd('chromeTakeOver', { sessionId: id, by: 'device', ...size, ...(fromPc ? { fromPc: true } : {}) });
}
chromePanel = setupChromePanel({ cmd, preview: filePreview,
  session: () => state.current ?? null, windows: chromeWindows,
  // PC で操作している間のリモートの端末: 幕に「この端末で操作する」（PC の窓を隠して端末へ移す）
  canOperateHere: id => Boolean(window.plyRemote) && chromeControlStore.get(id).state === 'paused' && chromeControlStore.get(id).by === 'pc',
  operateHere: id => takeOverOnDevice(id, { fromPc: true }),
  // リモートの端末の「引き継ぐ」は端末で操作するので、PC で操作するのは ⋯ から
  menuItems: id => (window.plyRemote && chromeControlStore.get(id).state !== 'paused'
    ? [{ label: t('chromeControl.takeOverPc'), onClick: () => cmd('chromeTakeOver', { sessionId: id }).catch(error => notify(error?.message || t('chromeControl.failed'))) }] : []),
  // 子の会話はモーダルで開く（ADR 0318）。Chrome の窓を見ていたなら、モーダルの入口から続けて開く
  openConversation: async id => { await openConversation(id); if (modalPaneTarget() === id) modalRightPane.open(); } });
document.addEventListener('ply-browser-toggle', event => {
  if (chromePanel?.isOpen() && chromePanel.sessionId === event.detail?.sessionId) chromePanel.close();
  else chromePanel?.open(event.target, { target:event.detail?.sessionId });
});
chromePanel.onOpenChange(open => {
  browserEntry?.paint(); modalEntry?.paint();
  // ダイアログの中で欄を閉じたら、開いたリンクへフォーカスを戻す（別の所へ移していたら動かさない）
  if (!open && (document.activeElement === document.body || document.activeElement?.closest?.('#filePreview'))) restoreModalOpener();
});
// エージェントの Chrome の一時停止中の帯と押した位置の輪（web/chrome-control.mjs。ADR 0154）。誰が操作中かと止める・任せるはアドレスバーの札（ADR 0296）。
// 押した位置の輪は映像の上、一時停止中の帯は会話の側（入力欄の上）。撮影を断っている間の幕は映像の側が出す。窓があるか一時停止中の会話だけに出す
chromeControlView = createChromeControlView({
  getName: () => chromeAgentName(chromeTarget()),
  resume: () => cmd('chromeResume', { sessionId: chromeTarget() }),
  onError: (error) => notify(error?.message || t('chromeControl.failed')),
});
chromePanel.mountOverlay(chromeControlView.overlay);
$('chromeBanner').append(chromeControlView.banner);
chromeProfilePill = setupChromeProfilePill({
  slot: chromePanel.profileSlot,
  cmd: (command, args) => cmd(command, args),
  showMenu: (x, y, items, title, opts) => {
    const anchor = document.querySelector('.bu-more');
    const box = anchor?.getBoundingClientRect();
    showMenu(box ? box.left : x, box ? box.bottom + 4 : y, items, title, opts);
  },
  getSessionId: () => chromeTarget(),
  getPrefs: () => state.prefs,
  getHostCaps: () => state.hostCaps,
  openSettings: () => {
    onboarding.open('browser');
    const target = $('browserNewProfile') || $('browserAllowedSites');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  },
});
chromePanel.onOpenChange((open) => { if (open) chromeProfilePill?.refresh(); });
function paintChromeControl() {
  const id = chromeTarget();
  const row = id ? chromeControlStore.get(id) : null;
  chromeControlView?.apply(row && (row.state === 'paused' || chromeWindows.has(id)) ? row : null, { banner: id === state.current });
  chromeProfilePill?.onStateChange();
}
chromeControlStore.onChange((id) => {
  const ctl = chromeControlStore.get(id);
  if (ctl.state !== 'paused' || ctl.by !== 'device') deviceOperating.delete(id);   // 引き継ぎが解けた・ほかへ移った
  if (id === state.current || id === chromePanel.sessionId) { paintChromeControl(); chromePanel.refresh(); browserEntry?.paint(); }
});
// 人がタブを触った／AI に戻った: 頭の行の印（⏸）を更新する。右の欄の札・帯は browser-unify の paint が描く
tabHolderStore.onChange((id) => { if (id === state.current) browserEntry?.paint(); });
chromeControlStore.onTap((tap) => { if (tap.sessionId === chromeTarget() && chromePanel.isOpen()) chromeControlView?.ring(tap.x, tap.y, chromePanel.frameSize()); });
// 右パネルが映す会話を替えた（子の会話の Chrome を映した・戻した・閉じた）: 一時停止の帯とプロフィールをその会話に合わせる
chromePanel.onTargetChange(() => { paintChromeControl(); chromeProfilePill?.refresh(); });
document.addEventListener('keydown', event => {
  const mac = /Mac/.test(navigator.platform);
  if (event.defaultPrevented || isComposingKey(event) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f' || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return;
  // 最前面の面を探す: 作業のダイアログだけが開いているときは子の会話、ほかのダイアログがあれば探さない、無ければ本体の会話
  const dialogs = [...document.querySelectorAll('dialog[open]')];
  const inWork = dialogs.length === 1 && dialogs[0] === $('workDialog') && Boolean(workThread());
  if (document.body.classList.contains('settings') || (dialogs.length && !inWork) || (!inWork && !state.current)) return;
  const field = event.target;
  // 入力欄（#prompt。Markdown の編集欄は contenteditable。web/md-editor.mjs）と目次の検索欄では奪う。ほかの入力要素の中では奪わない
  if ((field.matches?.('input,textarea') || field.isContentEditable) && !field.closest?.('#prompt, .toc')) return;
  event.preventDefault();
  (inWork ? modalToc : toc).focusSearch();
});
// 脇の会話検索へ移る（Ctrl+Shift+F。macOS は ⌘⇧F）。Ctrl+F は会話の中の検索のまま。脇が閉じていれば開く（狭い画面は引き出し）
document.addEventListener('keydown', event => {
  if (!isSearchShortcut(event)) return;
  if (document.body.classList.contains('settings') || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  if (narrowView.matches) setDrawer(true);
  else if (document.documentElement.classList.contains('side-closed')) setSidebar(true);
  side.focusSearch();
});
function openAutoCompactionSettings() { closeMeterPop(); onboarding.open('autoCompaction'); }
$('contextMeter').onclick = () => {
  const pop = $('contextMeterPop');
  if (!pop.hidden) return closeMeterPop(true);
  pop.hidden = false;
  $('contextMeter').setAttribute('aria-expanded', 'true');
  $('meterCompact').disabled = !canCompactHere() || state.compactionPhase?.phase === 'start';
  pop.querySelector('button:not(:disabled)')?.focus();
};
$('meterCompact').onclick = requestCompaction;
$('meterSettings').onclick = openAutoCompactionSettings;
dismissPopup({ isOpen: () => !$('contextMeterPop').hidden, surfaces: () => [$('contextMeterPop')],
  opener: () => $('contextMeter'), close: () => closeMeterPop(true) });
document.addEventListener('keydown', event => {
  if ($('contextMeterPop').hidden) return;
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    const items = [...$('contextMeterPop').querySelectorAll('button:not(:disabled)')];
    const index = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    event.preventDefault(); items[next]?.focus();
  }
});
// エージェントごとの行は後から作る（paintAutoCompactionAgents）ので、パネルで受ける
$('autoCompactionPanel').addEventListener('change', (event) => { if (event.target.matches('input')) saveAutoCompactionSettings(); });
$('autoCompactionPanel').addEventListener('click', (event) => {
  const button = event.target.closest('.cx-sw');
  if (!button || button.id === 'contextRebuildEnabled') return;   // 組み立て直しの入切は下の別の口（prefs.contextRebuild）
  button.setAttribute('aria-checked', String(button.getAttribute('aria-checked') !== 'true'));
  saveAutoCompactionSettings();
});
// 自動圧縮のページの先頭の「会話の区切りで、要約せず記録から組み立て直す」の入切（ADR 0287。旧「試験的な機能」から移設）。次の区切りから効く。
// 入れると下の放置後の圧縮が止まるので、保存したらすぐ見た目を映す
$('contextRebuildEnabled').onclick = async () => {
  const next = $('contextRebuildEnabled').getAttribute('aria-checked') !== 'true';
  $('contextRebuildEnabled').setAttribute('aria-checked', String(next));
  try {
    await cmd('setPref', { key: 'contextRebuild', value: next });
    $('contextRebuildSaved').textContent = t('contextRebuild.saved');
  } catch (error) {
    $('contextRebuildEnabled').setAttribute('aria-checked', String(!next));
    $('contextRebuildSaved').textContent = t('contextRebuild.saveFailed', { error: String(error?.message ?? error) });
  }
};
// bot のページ（毎晩の整理）を開いたら状態を読み直す（札の切り替え自体は onboarding の page() が受け持つ）
$('memoryTab').addEventListener('click', () => memorySettings?.refresh());
// 止めるのは今見ているセッションだけ。他のセッションは走らせたままにする
$("abort").onclick = () => {
  const sessionId = state.current;
  // 走っているターンの中断は、押した瞬間に受け付けた見た目にする（サーバの running が追って確かめる）。
  // 承認を待っているだけ（ターンの外）なら止まり終える待ちは無いので印を立てない
  const running = isRunningHere();
  if (sessionId && running) {
    state.stopping.add(sessionId);
    syncRunState();
    activity.show(ACTIVITY_LABEL.stopping);
  }
  cmd("abort", { sessionId }).catch(() => {
    if (sessionId) state.stopping.delete(sessionId);
    syncRunState();
  });
};

$("authNeed").onclick = (e) => { e.stopPropagation(); side.closePops(); openSettings(); };

$("prompt").addEventListener("input", () => syncResume());

$("workDialog").querySelector('header button[data-close]').innerHTML = closeIcon;
$("workDialog").addEventListener("click", (e) => {
  if (e.target.closest('button[data-close]') || e.target === $("workDialog")) $("workDialog").close();
});

// タイトルは人間もその場で変えられる。AI 用ツールと同じ store を通る（設計メモ 2.2）
// 送っている途中の名前（会話 ID → 値）。Enter → blur で change と blur の両方から呼ばれても、同じ会話の同じ値は 1 回にする。
// 会話ごとに持つので、別の会話に同じ名前を付けるのは止めない。応答が来たら（失敗でも）外すので、同じ値で直しても送れる（ADR 0347 第 3 段）
const titleSending = new Map();
async function commitTitle() {
  const sessionId = state.current;
  const s = state.sessions.find((x) => x.id === sessionId);
  const v = $("titleEdit").value.trim();
  if (!sessionId || !v || v === s?.title || titleSending.get(sessionId) === v) return;
  titleSending.set(sessionId, v);
  try {
    await cmd("setTitle", { sessionId, title: v, reasonKey: "manual" });
  } catch (e) {
    if (state.current === sessionId) composerError(t("session.titleFailed", { error: e.message }));
    else sideNote(t("session.titleFailed", { error: e.message }));
  } finally {
    if (titleSending.get(sessionId) === v) titleSending.delete(sessionId);
  }
}
$("titleEdit").onchange = commitTitle;
$("titleEdit").onblur = commitTitle;
$("titleEdit").onkeydown = (e) => { if (isComposingKey(e)) return; if (e.key === "Enter") { e.preventDefault(); $("titleEdit").blur(); } };

// タイトルは AI にも考えてもらえる。人間が同じことをできる場所の隣に置く（設計メモ 2.2）
$("sessionMore").onclick = () => {
  if (contextMenu.isOpenFor($('sessionMore'))) return contextMenu.close(true);
  const s = state.sessions.find((x) => x.id === state.current);
  if (!s) return;
  const r = $("sessionMore").getBoundingClientRect();
  if (narrowView.matches) openConversationMenu(s, r);
  else rowMenu(s, r.right, r.bottom + 4);
};
function conversationContext() {
  const session = state.sessions.find(s => s.id === state.current);
  const auto = state.prefs.autoCompaction;
  const backend = selectedBackend();
  const key = state.backends.find(b => b.id === backend)?.idleCompaction;
  return { usage: state.contextWindow, auto: { ...auto, enabled: auto?.enabled && auto?.[key]?.enabled }, session,
    compact: canCompactHere(), agent: labelOf(backend),
    scheduled: state.compactionAt ? compactTime(state.compactionAt) : null };
}
function openCompactionSheet() {
  const sessionId = state.current;
  const sheet = createConversationSheet(t('compaction.short'), $('sessionMore'));
  let saving = false, failure = '';
  const paint = () => {
    const focus = sheet.body.contains(document.activeElement) ? document.activeElement?.dataset.action : null;
    const info = conversationContext();
    if (state.current !== sessionId) { sheet.dialog.close(); return; }
    const now = el('button', 'btn btn-primary', t('compaction.now'));
    now.dataset.action = 'compact';
    now.type = 'button'; now.disabled = !canCompactHere() || state.compactionPhase?.phase === 'start';
    now.onclick = () => { sheet.dialog.close(); requestCompaction(); };
    const toggle = el('button', 'conversation-auto-toggle'); toggle.type = 'button';
    toggle.dataset.action = 'auto'; toggle.disabled = saving;
    toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-checked', String(Boolean(info.session?.autoCompactionOff)));
    toggle.append(el('span', null, t('compaction.disableConversation')), el('span', 'conversation-switch'));
    const error = el('p', 'cerr', failure); error.setAttribute('role', 'alert');
    toggle.onclick = async () => {
      if (saving) return;
      saving = true; failure = ''; toggle.disabled = true;
      try {
        const { off } = await cmd('setConversationAutoCompaction', { sessionId, off: !info.session.autoCompactionOff });
        info.session.autoCompactionOff = off; renderSessions();
      } catch (e) { failure = t('compaction.settingFailed', { error: e.message }); }
      finally { saving = false; paint(); sheet.body.querySelector('[role=switch]')?.focus(); }
    };
    sheet.body.replaceChildren(renderContextUsage(info), now, ...(canCompactHere() ? [toggle] : []), error);
    if (state.compactionPhase) sheet.body.append(el('p', 'usage-note', state.compactionPhase.phase === 'start' ? t('compaction.running') : t('compaction.failed')));
    if (info.scheduled) {
      const cancel = el('button', 'btn btn-quiet', t('compaction.cancel')); cancel.type = 'button';
      cancel.dataset.action = 'cancel';
      cancel.onclick = () => { sheet.dialog.close(); cancelScheduledCompaction(); }; sheet.body.append(cancel);
    }
    if (focus) sheet.body.querySelector(`[data-action="${focus}"]`)?.focus();
  };
  document.addEventListener('ply-context-usage', paint);
  sheet.dialog.addEventListener('close', () => document.removeEventListener('ply-context-usage', paint), { once: true });
  paint(); sheet.open();
}
function openConversationMenu(s, r) {
  const used = headerUsage.currentPercent();
  const supported = capsOf(s.backend).compact;
  const items = conversationMenuItems({
    todo: Boolean(state.current) && sessionTodo.sessionId() === state.current && { label: sessionTodo.label(), hint: sessionTodo.hasUnseen() ? () => el('span', 'hint todo-menu-dot') : null, onClick: () => sessionTodo.open() },
    plugins: Boolean(state.current) && { label: t('session.context.label'), onClick: () => sessionContext.open($('sessionMore')) },
    git: Boolean(state.current && state.git.data) && { label: state.git.data.dirty > 0 ? t('git.entryChanged') : t('git.entry'), onClick: () => gitPanel?.open($('sessionMore')) },
    browser: browserEntry?.available() && { label: chromeLink === 'connected' || chromeWindows.has(state.current) ? t('browser.unifiedEntryLabel') : (rightPane.isOpen() ? t('tabs:address.closePanel') : t('tabs:address.openPagePanel')), onClick: () => browserEntry.toggle($('sessionMore')) },
    usage: { label: t('usage.header.title'), hint: used == null ? null : () => menuMeter(used), onClick: () => headerUsage.open($('sessionMore')) },
    compact: { label: t('compaction.short'), disabled: !supported,
      note: supported ? '' : t('compaction.agentManaged', { agent: labelOf(s.backend) }),
      hint: contextMetrics(conversationContext()).percent == null ? null : () => menuMeter(contextMetrics(conversationContext()).percent), onClick: openCompactionSheet },
    // ADR 0254: 作業場所の面にコピーが無いため、この入口を残す。
    copy: { label: t('session.menu.copyCwd'), onClick: () => copy(s.cwd, t('session.menu.cwdCopied'), t('session.menu.cwdCopyFailed')) },
  });
  showMenu(r.right, r.bottom + 4, items, null, { alignRight: true });
}
/**
 * モバイル版の殻の戻る（戻るボタン・画面端のスワイプ）。開いている面を手前から 1 つ閉じる:
 * ダイアログ → メニュー・浮く面 → ファイルのプレビュー・設定 → 引き出し。どれも Esc と同じ閉じ方にする。
 * 閉じるものが無ければ取り消さず、殻がアプリを背面へ回す（ホスト一覧へは戻らない。戻るのはタイトルの下のホスト名から）
 */
function watchShellBack() {
  const escape = target => target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  addEventListener("plyremote:back", (e) => {
    const dialog = [...document.querySelectorAll("dialog[open]")].at(-1);
    if (dialog) {
      e.preventDefault();
      if (typeof dialog.requestClose === "function") dialog.requestClose();
      else if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
      return;
    }
    const pop = document.querySelector(".pop.menu, .pop:not([hidden])");
    if (pop) {
      const focus = document.activeElement;
      escape(pop.contains(focus) ? focus : pop);
      // Esc で閉じない面が残っていても、戻るを飲み込み続けない
      if (!pop.isConnected || pop.hidden) return e.preventDefault();
    }
    if (!$("filePreview").hidden || onboarding.isOpen()) { e.preventDefault(); escape(document); return; }
    if (drawerOpen()) { e.preventDefault(); setDrawer(false); }
  });
}
$("titleWand").onclick = async () => {
  const id = state.current;
  if (!id || titleGenerating.has(id)) return;
  titleGenerating.add(id);
  syncTitleControls();
  let result = null;
  try {
    result = await cmd("suggestTitle", { sessionId: id });
  } catch (e) {
    composerError(t("session.titleSuggestFailed", { error: e.message }));
  } finally {
    titleGenerating.delete(id);
    syncTitleControls();
  }
  // 考えている間に別の会話へ移っていたら、その会話の欄には入れない
  if (!result || state.current !== id) return;
  // 勝手に確定させず、入力欄に入れて選択状態にする。気に入らなければそのまま書き換えられる
  $("titleEdit").value = result.title;
  $("titleEdit").focus();
  $("titleEdit").select();
};

const onboarding = setupOnboarding({ cmd, refreshAuth,
  getAuth: () => new Map([...state.auth].map(([id, st]) => [id, authCancelling.has(id) ? { ...st, cancelling: true } : st])),
  kit: agentRows, capabilities: (id) => state.backends.find((b) => b.id === id)?.capabilities,
  loadEndpoints: () => loadConfirmedEndpoints(true), getEndpoints: () => confirmedEndpoints,
  // 「使えるエージェントがありません」が自分で閉じたとき、使えるようになったものを会話の既定にする
  onGate: () => noAgent?.sync(),
  onUsable: (id) => { if (id && state.backendId !== id) { state.backendId = id; state.prefs.backend = id; cmd("setPref", { key: "backend", value: id }).catch(() => {}); } },
  authUrlBox,
  authNote: (id) => state.authNote.get(id) ?? '', folderBrowser, onClose: () => side.redraw(),
  begin: async (settings, prompt) => {
    if (state.busy || creatingSession) throw new Error(t("dialog.onboarding.busy"));
    const id = await startNew(settings);
    if (!id || state.current !== id) throw new Error(t("dialog.onboarding.openFailed"));
    $("prompt").value = prompt;
    $("prompt").dispatchEvent(new Event("input", { bubbles: true }));
  },
});
// 会話の途中で使えるエージェントが 0 件になったときの、空の会話の中央の一覧と、案内・設定の面が見えている間の裏の読み直し
noAgent = setupNoAgent({
  host: $("noAgent"), kit: agentRows, agents: () => onboarding.agents(),
  suppressed: () => Boolean(onboarding.gated()),
  wanted: () => !onboarding.gated() && !state.messages.length && !hasFailedOutbox() && listKind(usableNow()),
  recheck: () => refreshAuth(), onChange: () => syncRunState(),
});
const agentRecheck = createRecheck({
  // 見ているのは 4 つ: 初回・出し直しの窓、会話の中の一覧、設定の「エージェント設定」のページ（ほかの設定のページでは走らない）
  visible: () => $("onboardingDialog").open || noAgent.visible() || $("authSec")?.getClientRects().length > 0,
  // 読み直しが 1 巡した回数の印（見た目には使わない。実画面の試験が、始まっていた確かめの終わりを待つ）
  check: () => refreshAuth({ unsettled: true }).finally(() => { const d = document.documentElement.dataset; d.agentRechecks = String((Number(d.agentRechecks) || 0) + 1); }),
});
// 設定 › bot（web/memory-settings.mjs。毎晩の整理の入切・時刻・引き継ぎと、状態・明示操作・bot ごとの記憶への入口。［ログイン］はエージェント設定へ移す）
memorySettings = setupMemorySettings({
  botEnablement,
  cmd: (command, args) => cmd(command, args),
  invoke: (op, args = {}) => cmd('invoke', { op, args }),
  getPrefs: () => state.prefs,
  getAuth: (id) => state.auth.get(id),
  setAuth: (id, st) => { if (id) { state.auth.set(id, st); renderAuth(); } },
  // 設定を閉じて、その bot のページへ（記憶の欄がそこにある）
  openBot: (id) => { onboarding.close(); document.dispatchEvent(new CustomEvent('channels:show', { detail: { kind: 'bot', id, memory: true } })); },
  memoryDirectory: () => ({ sessions: state.sessions }),
  openSource: (target) => {
    onboarding.close();
    if (target.sessionId) viewAddress.go(target);
    else document.dispatchEvent(new CustomEvent('channels:show', { detail: { ...target, kind: 'channel', id: target.channelId } }));
  },
  // 記憶の整理に使うエージェント（memoryLearnBackend は心拍と共用。core の learn.mjs と同じ解決順: 空なら会話の既定、それも無ければ先頭。
  // 明示の id が残って消えた（stale）ときは core もそこで失敗するので、別のエージェントの認証を当てない = null）
  learnBackend: () => {
    const wanted = state.prefs.memoryLearnBackend || state.prefs.backend;
    return wanted ? state.backends.find((b) => b.id === wanted) ?? null : state.backends[0] ?? null;
  },
  onLogin: (b) => { if (b) { authLogin(b); onboarding.open('setup'); } },
});
const cliSetup = setupCliSetup({ cmd });
updatesUi = setupUpdates({ page: onboarding.page, open: onboarding.open, lock: onboarding.lock });
async function flushUpdateDrafts() {
  if (creatingSession || state.loadingSession) throw new Error(t('app.update.loading'));
  if (!state.current && ($('prompt').value || state.attached.length)) throw new Error(t('app.update.draftNoSession'));
  await saveDraft();
  // 設定・モードの保存は、走っている分が終わるのを待つだけにする。失敗した書き込みは次に書けるまで拒否のまま残るが、
  // 失敗の知らせは入力欄の上や会話に出ていて選び直しでしか解けない。ここで止めると「再起動して更新」がその理由で進まなくなる。
  // 下書きの保存（saveDraft・persistDraft・draftWrites）は、失敗すると書きかけを失うおそれがあるので、失敗したら更新を止める
  await Promise.all([...Array.from(settingsWrites.values(), write => write.catch(() => {})),
    ...Array.from(modeWrites.values(), write => write.catch(() => {})),
    ...[...state.drafts].filter(([id, draft]) => id && draft.dirty).map(([id, draft]) => persistDraft(id, draft))]);
  await Promise.all([...draftWrites.values()]);
}
// 設定画面・会話・コマンドラインからの操作を同じ保存処理に通す。
// 保存した後に入力される下書きも失わないよう、停止または取り消しまで入力を止める。
let updateDraftLock = null;
window.plyDesktop?.onUpdateDrafts?.(async id => {
  updateDraftLock = id;
  document.body.inert = true;
  await flushUpdateDrafts();
}, id => {
  if (updateDraftLock !== id) return;
  document.body.inert = false;
  updateDraftLock = null;
});
// 狭い画面の引き出しから開いたなら閉じておく（docs/design-system.md「幕・会話の行・設定・Esc で閉じる」）。
// 設定の間は引き出しの見た目が効かないので、閉じないと「会話に戻る」で会話ではなく引き出しが出ていた
function openSettings() { setDrawer(false); onboarding.open(); }
/**
 * リモートの窓: 線の状態（web/remote-badge.mjs と同じ値）を接続の状態へ渡す。中継・ホストにつながらない間は理由の語で、
 * 取り消し・外された・止められた ほかは「何が起きたか・どうすればよいか」、Plus が止まっている間は待っている旨を出す
 */
function watchRemoteReason() {
  const remote = window.plyRemote;
  if (!remoteInfo(remote)) return;
  const apply = (s) => connStatus.setRemoteState(s?.state ?? null);
  Promise.resolve(remote.status?.()).then(apply).catch(() => {});
  remote.onStatus?.(apply);
}
usageSource.onResult(() => { if (controls.panels.model.open) controls.paint(); });
// 使用量の認可が済んでいないアカウントの「使用量の表示を認可」。アカウントの画面を開いて、そのまま認可を始める
function usageLogin(accountId) { claudeAccounts.open({ usageLogin: accountId }); }
function usageAccountName(backend, id) {
  const accounts = accountList(backend);
  return id ? accounts.find(a => a.id === id)?.name : accounts.length ? t('conn.cliLogin') : '';
}
function setupComposerUsage(options) {
  return setupHeaderUsage({ $, source: usageSource, getBackends: () => state.backends, onUsageLogin: usageLogin, accountName: usageAccountName,
    openSettings: () => { onboarding.open('usage'); $('usageTab').click(); }, ...options });
}
const headerUsage = setupComposerUsage({ onVisibility: syncStripVisible });
// 子の会話のモーダルには子の使用量を出す。詳細もモーダルの中に置く（body に置くと下に隠れる）
{
  const pop = el('div', 'pop usage-pop');
  pop.id = 'wkUsagePop'; pop.setAttribute('role', 'dialog'); pop.hidden = true;
  workUsage = setupComposerUsage({
    openSettings: () => { $('workDialog').close(); onboarding.open('usage'); $('usageTab').click(); },
    onVisibility: () => workComposer?.syncStrip(), chip: workComposer.els.usageChip, pop, host: $('workDialog'), column: $('workDialog') });
  syncWorkUsage();
}
setupUsage({ $, cmd, source: usageSource, getBackends: () => state.backends, endpoints: async (agent) => (await compatEndpoints.load(true)).filter((e) => e.agent === agent), page: onboarding.page, isOpen: onboarding.isOpen,
  onUsageLogin: usageLogin,
  onAccountLogin: (backend, account) => account && capsOf(backend).accounts === 'agent' ? agentAccounts.open(backend, { focus: account })
    : account && capsOf(backend).accounts === 'token' ? claudeAccounts.open({ focus: account }) : openAgentConns(backend),
  current: () => ({ backend: state.shownBackend, model: state.model || state.models['']?.resolvesTo || '' }) });
const remoteSettings = setupRemote({ cmd, page: onboarding.page, open: onboarding.open });
// 設定 › Pleiad Plus（docs/plus.md「設定 › Pleiad Plus」）
const plusSettings = setupPlusSettings({ cmd, page: onboarding.page, getPrefs: () => state.prefs });
paintSideFoot();   // 脇の下端の丸と名（status が届くまで「使えない」の出し方）
// 設定 › 全般 › 常駐（デスクトップ版だけ。状態は remoteStatus の resident）
const residentSettings = setupResidentSettings({ cmd });
// 設定 › 通知。この PC の設定とスマホの一覧（スマホの種類・ロック画面の会話名はスマホのアプリで変える）
const inputSettings = setupInputSettings({ cmd: (command, args) => cmd(command, args), getPrefs: () => state.prefs, getBackends: () => state.backends });
const notifySettings = setupNotifySettings({ cmd, page: onboarding.page, onPc: pc => { notifyPc = pc; } });
const voiceSettings = setupVoiceSettings({ cmd, page: onboarding.page, openPage: name => $(`${name}Tab`)?.click() });
// 設定 › API キー。使っている所のリンクは、接続先は設定 › エージェント設定の接続先の面、通話・委譲はそのページへ
const apiKeysSettings = setupApiKeysSettings({ cmd, page: onboarding.page, openEndpoints: agent => { if (compatEndpoints.openAgent !== agent) openAgentConns(agent); else $('setupTab').click(); },
  recentFolders: () => cwdOptions().map((o) => o.value) });
// スマホのアプリの中だけ: 最初の作業が終わったときの帯と、通知から開く会話
const mobileNotify = setupMobileNotify({ band: $('notifyBand'), openSession: openNotificationTarget });
// 手元の窓の中継のカードの「子の会話を見る」で、このリモートの窓の会話を開く（desktop/remote-windows.cjs の openHost）
window.plyRemote?.onOpenSession?.(id => { if (id) openNotificationTarget(id); });
// 見ている会話をホストへ知らせる。スマホへの通知を送らない・消すのに使う
// shownAt（描き終えた履歴の時点）があるときだけ、ホストは通知の一覧を既読にする（ADR 0347 第 3 段）
const presenceReporter = createPresenceReporter({ send: (visible, sessionId, shownAt) => cmd('presence', { visible, sessionId, ...(shownAt ? { shownAt } : {}) }),
  current: () => state.current, visible: watchingNow, shown: id => shownUpTo.get(id) ?? null });
const channelPresence = createPresenceReporter({
  send: (visible, sessionId, shownAt) => cmd('presence', { slot: 'channel', visible, sessionId, shownAt }),
  current: () => channelNoticeId(channelsUi.completionScope() ?? undefined), visible: watchingNow,
  shown: () => channelsUi.completionScope()?.shownAt ?? null,
});
const reportPresence = (force = false) => {
  presenceReporter.report(force);
  modalPresence.report(force);
  channelPresence.report(force);
};
document.addEventListener('visibilitychange', () => reportPresence());
addEventListener('plyremote:stop', () => { shellStopped = true; channelsUi.foregroundChanged(); reportPresence(); });
addEventListener('plyremote:start', () => { shellStopped = false; channelsUi.foregroundChanged(); reportPresence(true); });
presenceReporter.start();
modalPresence.start();
channelPresence.start();
// 設定 › 委譲（委譲先の自動選択）。モデルの名前は入力欄と同じ語彙から
const delegationSettings = setupDelegationSettings({ cmd, page: onboarding.page, showMenu, labelOf: routingNames.backend,
  modelsOf: async (id, account = '') => (state.backends.some((b) => b.id === id) ? (await loadVocab(id, account, state.cwd || '')).models : null),
  modelName: (backend, model, account = '') => routingNames.model(backend, model, account), openPage: name => $(`${name}Tab`)?.click(),
  workingDirectory: () => state.cwd || '',
  // 使えないアカウントの候補の「ログインし直す」: エージェント設定のそのエージェントのアカウントを開き、その行へフォーカス（ADR 0264）
  openAccount: (backend, account) => capsOf(backend).accounts === 'token' ? claudeAccounts.open({ focus: account })
    : capsOf(backend).accounts ? agentAccounts.open(backend, { focus: account }) : null,
  // 候補に足せるのは有効なエージェント（試験用の fake は出さない）
  agents: () => state.backends.map((b) => b.id).filter((id) => id !== 'fake'),
  // 候補の面の「接続先を管理…」: エージェント設定のそのエージェントの接続先の一覧（ADR 0361）
  openConns: (bid) => openAgentConns(bid) });
clearThread();
initTheme();
initLocale();
initSidebar();
$("prompt").placeholder = promptPlaceholder();
// タッチの長押しで右クリックのメニュー（iOS は contextmenu を出さない）
setupLongPress();
// リモートの窓（端末のアプリが plyRemote を渡したとき）の帯のバッジ。帯の色を送るより先に置く
setupRemoteBadge();
watchRemoteReason();
watchTitleBar();
watchShellTheme();
watchShellBack();
// localhost のリンクは、サーバーのある PC の画面でなければ開かずに知らせる（docs/remote.md §8.5）
watchHostOnlyLinks({ onHostScreen: () => state.osActions === true, notify });
wireDropZone();
fitPrompt();
// 初めて接続して会話を開く（または新しい会話を始める）までは書けない。書いても開いた会話の下書きで上書きされる
composerWait.busy("connect");
bootHold = inMobileShell() ? readBootTitle() : null;
if (bootHold) {
  $("titleEdit").value = bootHold.title;
  beginHistoryWait({ id: ++historyWaitId, sessionId: null, startedAt: performance.now() });
}
side.skeleton();   // 会話とスレッドの一覧が届くまでの骨組み（renderSessions が揃うまで置き続ける）
if (new URLSearchParams(location.search).get('reason') === 'update-restart') notify(t('updates.restartedForUpdate'));
transport.subscribe(onHostMessage);
connect();
