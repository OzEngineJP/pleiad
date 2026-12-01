// 入口（web/client.mjs）が順に呼ぶ配線: 接続の表示・通知・承認・枠（frame）を作り、ページと設定を登録する。
// 元の client.mjs（分ける前）の L499–548 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { createMountedApprovals } from '../conversation-presentation.mjs';
import { mountConnectionNotice } from '../generated/react.mjs';
import { createSettingsOperations } from '../settings-operations.mjs';
import { createClientCompletionNotifications, createNotificationEvents } from '../notifications.mjs';
import { createConversationRequests } from '../generated/react.mjs';
import { createHostStartupOperations, createWorkspaceDataTransport } from '../transport.mjs';
import { createConversationSupportOperations } from '../generated/react.mjs';
import { createUiStore } from '../generated/store.mjs';
import { registerPlusBrowserSettings, registerWorkspacePages } from '../generated/react.mjs';
import { setupFrame } from '../frame-bridge.mjs';
import { t, fmt } from '../i18n.mjs';
import { createClientConnectionStatus } from '../connection-status.mjs';
import { desktopHost, openExternalLink } from '../link-open.mjs';
import { app } from '../client-app.mjs';

export function wireFrame() {
  // 入力欄（web/md-editor.mjs、ADR 0060）。Markdown をその場で整える編集欄。textarea と同じ窓口（value・selectionStart・placeholder…）を持つので、
  // 以降のコードは今までどおり $("prompt").value などで触る。添付は字の間の 1 行の印（[添付] パス）が原子になり、実体の情報は state.attached、
  // 送っている途中のものは uploads（仮の ID）が持つ。シェルの形の間は整形も文中の添付もしない（composerPlain）
  // 入力欄の部品（web/composer/composer.mjs）。字の欄・添付・書けない待ち・高さ・キー・送信の口を持つ。チップ・送信の日時・/・! は下で use〜 で差し込む。
  // 添付の実体は state.attached に置き、持ち主は今の会話（作っている間は null）。書けない待ちの間は積まない（開いた会話の下書きで消されるか、
  // 予約した送信に紛れる）。札の出入りだけでは下書きを保存しない（字の入力で保存される）。
  // 書けない待ちは disabled ではなく readonly + aria-busy。初めて接続して会話を開くまでは「接続しています…」（その間に書いた字は、開いた会話の下書きで上書きされるため）
  app.conversationRequests = createConversationRequests(app.requestHost);
  ({ chatComposer: app.chatComposer, chatAttach: app.chatAttach, composerEditor: app.composerEditor, composerWait: app.composerWait, chatEdit: app.chatEdit, chatRecall: app.chatRecall, chatSuggestion: app.chatSuggestion } = app.mainComposer.mountInput());
  // 接続の状態（web/connection-status.mjs）。切れた一行は 1.5 秒続いてから、トークンが古いと分かったら案内に替えて再接続をやめる
  app.connStatus = createClientConnectionStatus({ token: app.token, remote: window.plyRemote, t,
    present: connectionNotice => app.uiStore.setState({ connectionNotice }),
    announce: connectionAnnouncement => app.uiStore.setState({ connectionAnnouncement }),
    time: fmt.time, reconnect: () => app.connect(), onChange: () => app.syncRunState() });
  // 作ったばかりで、いま select している会話の id。開き直しと違い入力欄が正本（saveDraft・送信の予約・送信ボタンが見る）
  app.freshSessionId = null;

  // この画面を配ったサーバーの版（サーバーが index.html に埋める。web/interrupt.mjs の versionReload）
  app.SERVED_BUILD = document.querySelector('meta[name="pleiad-build"]')?.content ?? "";
  app.notifyPc = { done: true, reply: true, failed: true };
  app.shellStopped = false;
  ({ watchingNow: app.watchingNow, openNotificationTarget: app.openNotificationTarget, completionNotifications: app.completionNotifications } = createClientCompletionNotifications({
    get shellStopped() { return app.shellStopped; }, set shellStopped(value) { app.shellStopped = value; }, get notificationNavigation() { return app.notificationNavigation; },
    get openNotificationSettings() { return app.openNotificationSettings; }, get notifyPc() { return app.notifyPc; },
    get state() { return app.state; }, get modalWatchId() { return app.modalWatchId; },
    get channelsUi() { return app.channelsUi; },
  }));
  app.notificationEvents = createNotificationEvents({
    get state() { return app.state; }, completionNotifications: app.completionNotifications, inbox: () => app.notificationInbox,
    mobile: () => app.mobileNotify, settings: () => app.notifySettings,
  });
  ({
    approvals: app.approvals,
  } = createMountedApprovals({
    get paintWaitingCards() { return app.paintWaitingCards; }, get sessionLoads() { return app.sessionLoads; },
    get state() { return app.state; },
  }));
  app.settingsOperations = createSettingsOperations(app.requestHost);
  app.hostStartup = createHostStartupOperations({ request: app.requestHost, transport: app.transport });
  app.conversationSupport = createConversationSupportOperations(app.requestHost);
  app.uiStore = createUiStore();
  app.frame = setupFrame(app.uiStore, { setSidebar: open => app.setSidebar(open), getSettings: () => app.onboarding,
    plusBrowser: app.plusBrowser, enterHost: () => app.connect(), beforeSignOut: app.plusHost ? () => app.plusHost.clearHostCaches() : undefined,
    getNativeNavigation: () => app.nativeNavigation,
    loadPlusNavigation: desktopHost() ? () => app.requestHost('plusSettingsLink', { section: 'navigation' }) : undefined });
  registerWorkspacePages(app.uiStore, t, app.plusBrowser ? async () => {
    const { createPlusWorkspaceReader, deletionScheduled } = await import('../generated/workspace.mjs');
    return createWorkspaceDataTransport({ plus: createPlusWorkspaceReader(app.plusBrowser, { readOnly: await deletionScheduled(app.plusBrowser) }) });
  } : undefined);
  app.unregisterPlusBrowserSettings = app.plusBrowser ? registerPlusBrowserSettings(app.frame.openPlusBrowserSettings)
    : desktopHost() ? registerPlusBrowserSettings(async (section, kind) => {
      const theme = document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      const { url } = await app.requestHost('plusSettingsLink', { section, kind, theme });
      if (!openExternalLink(url)) throw new Error('Invalid Plus settings link');
    }) : null;
  mountConnectionNotice({ store: app.uiStore, noteHost: app.$('connNoteHost'), sideHost: app.$('connLostHost'), liveHost: app.$('connLiveHost'),
    recheck: app.connStatus.recheck, leave: app.connStatus.leave, act: app.connStatus.hostAction });
}
