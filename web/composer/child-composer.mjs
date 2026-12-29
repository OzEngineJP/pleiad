import { remoteBridge } from '../shell-bridge.mjs';
import { createEffortsView } from '../composer-vocab.mjs';
import { createWorkControls } from './work-controls.mjs';
import { t, lang as uiLang } from '../i18n.mjs';
import { createWorkComposer } from './work-composer.mjs';
import { notify } from '../file-actions.mjs';
import { attachmentLine } from '../timeline.mjs';
import { randomId } from '../dom.mjs';
import { remoteHostDisplay } from '../remote-shell.mjs';

export function createChildComposer(ports) {
  // 子の会話のモーダルの入力欄。メインと同じ部品を #workBody の外に置き、送る先は「いま詳細に出している子」。
  // 下書き・添付・送信中・送信待ちは子ごと。送る核・送信待ちの行・チップ・日時の面はメインと同じ部品
  const workEfforts = createEffortsView({ loader: ports.effortsLoader });
  const workControls = createWorkControls({
    row: (id) => ports.conversationRows.find(id),
    item: (id) => (workComposer?.childId === id ? workComposer.item : null),
    pending: ports.pendingChoice,
    backends: () => ports.backends,
    labelOf: ports.labelOf,
    vocab: ports.peekVocab,
    loadVocab: ports.loadVocab,
    efforts: workEfforts,
    reserve: (patch, id) => ports.reserveSettings(patch, id),
    setMode: ports.writeMode,
    // 最近の作業場所は、子を持つホスト（開いている会話のホスト）の会話から（web/composer/main-controls.mjs の recentOn と同じ決まり）
    recent: () => ports.cwdOptions(ports.hostAgents?.isRemote(ports.mainHostId?.()) ? ports.hostRows?.rows(ports.mainHostId()) ?? [] : undefined),
    worktreeNote: (branch) => t('worktree.childLocked', { branch }),
    // 子のアカウント・接続先の候補（メインの入力欄と同じ部品。選んでいる値だけ子のもの。connChoices）
    loadChoices: ports.connChoices.load,
    accounts: ports.connChoices.accounts,
    endpointView: ports.connChoices.endpointView,
    revalidate: ports.revalidateVocab,
    repaint: () => { workComposer?.paintControls(); ports.syncWorkUsage(); ports.syncWorkResume(); },
    fail: (error, kind) => workComposer?.say(kind === 'mode' ? t('chat.sys.modeSaveFailed', { error }) : t('chat.settingsHold.settings', { error }), true),
    empty: ports.noEfforts,
    measured: (id) => ports.conversationRows.find(id)?.contextWindow?.windowTokens ?? null,
  });
  const workComposer = createWorkComposer({
    get connStatus() { return ports.connStatus; },
    slot: ports.$('workComposerSlot'),
    mountContextMeterMenu: ports.mountContextMeterMenu,
    mountCommentTray: ports.mountCommentTray,
    mountSendNotice: ports.mountSendNotice,
    previewComments: ports.previewComments,
    slashSkills: ports.conversationRequests.slashSkills,
    editQueued: (id, messageId) => ports.conversationRequests.messageAction(id, messageId, 'cancel'),
    drafts: { get: (id) => ports.drafts.get(id), set: ports.persistDraft },
    attachHost: { operations: ports.conversationRequests.attachments, whenOnline: (err) => ports.whenOnline(err),
      openImage: (src, name, path) => ports.openLightbox(src, name, path, undefined, { comments: false, commentScope: workComposer?.childId ?? null }),
      filePreview: { open: (...a) => ports.filePreview.open(...a) } },
    adopt: (owner, item) => ports.adoptAttachment(owner, item),
    notify: (text) => notify(text),
    agentLang: (id) => ports.conversationRows.find(id)?.agentLocale ?? uiLang,
    format: { attachedKey: ports.attachedKey, attachmentLine },
    send: { accept: ports.acceptChatMessage, limitOp: ports.limitOp, randomId, receipts: ports.receipts, saveReceipts: ports.saveReceipts, refreshOutbox: ports.refreshOutbox,
      // 子の吹き出しの「送りかけ」の表示（メインと同じ。paintReceiptRow）
      sending: ports.sendingIds, local: ports.unsentLocal, shown: (id) => ports.modalChild?.id === id,
      paintRow: (id, retry) => { if (ports.modalChild?.id === id) ports.paintReceiptRow(ports.modalChild.view, id, retry); },
      settle: ports.settleReceipt, cancelReceipt: ports.cancelReceipt },
    submitting: ports.submittingMessages,
    settled: async (id) => { await ports.settingsWrites.get(id)?.catch(() => {}); await ports.modeWrites.get(id)?.catch(() => {}); },
    sendOptions: (id) => { const s = workControls.selection(id); return { cwd: s.cwd || '', mode: s.mode || undefined }; },
    // 押した時の子の設定（メインの captureSendSettings と同じ形。サーバーが届ける前にこの値で会話を整える）
    captureSettings: (id) => {
      const s = workControls.selection(id);
      const row = ports.conversationRows.find(id);
      if (!s.backend || !row) return undefined;
      return { backend: s.backend, account: s.endpoint ? '' : s.account ?? '', endpoint: s.endpoint ?? '', cwd: s.cwd ?? '', model: s.model ?? '', effort: s.effort ?? '', mode: s.mode ?? '',
        worktreePending: Boolean(row.worktreePending) };
    },
    controls: workControls,
    mountAgentCard: ports.mountAgentCard,
    mountWorkspacePlace: ports.mountWorkspacePlace,
    outbox: {
      schedules: ports.schedules.forSession,
      cancelSchedule: ports.schedules.cancel,
      sendScheduledNow: ports.schedules.sendNow,
    },
    environment: () => ports.channelActions.scheduleEnvironment(ports.runtime.hostTimeZone),
    cwdOf: (id) => workControls.selection(id).cwd || '',
    backendOf: (id) => workControls.selection(id).backend || '',
    hostName: () => remoteHostDisplay(remoteBridge(window), ports.runtime.hostCaps?.hostName),
    compactNote: (id) => t('compaction.agentManaged', { agent: ports.labelOf(workControls.selection(id).backend) }),
    onStop: (item) => ports.stopFromDialog(item),
    onStripLevel: () => ports.syncWorkContext(),
    onResume: (id) => {
      ports.completionNotifications.requestPermission();
      workComposer.say('');
      ports.resumeSession(id).catch((e) => workComposer.say(t('interrupt.resumeFailed', { error: e.message }), true));
    },
    onSync: () => ports.syncWorkResume(),
    compact: (id) => ports.compactFromDialog(id),
    // 自動圧縮の設定は全体のページ。モーダルを閉じてそのページを開く
    compactionSettings: () => { ports.$('workDialog').close(); ports.openAutoCompactionSettings(); },
  });
  return { composer: workComposer, controls: workControls };
}
