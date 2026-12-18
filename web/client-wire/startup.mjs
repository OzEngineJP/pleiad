// 入口（web/client.mjs）が順に呼ぶ配線: 端末ごとの起動の下ごしらえ（テーマ・長押し・戻る・ドロップなど）。
// 元の client.mjs（分ける前）の L1767–1796 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { remoteBridge } from '../shell-bridge.mjs';
import { setupHostBar } from '../remote-shell.mjs';
import { setupLongPress } from '../long-press.mjs';
import { mountConversationPresence } from '../presence.mjs';
import { createMobileNotifyBand } from '../generated/react.mjs';
import { watchRemoteReason } from '../connection-status.mjs';
import { watchShellBack } from '../client-keyboard.mjs';
import { createUserActivityReporter } from '../user-activity.mjs';
import { app } from '../client-app.mjs';

export function wireStartup() {
  app.paintSideFoot();   // 脇の下端の丸と名（status が届くまで「使えない」の出し方）
  ({ browserSettings: app.browserSettings, inputSettings: app.inputSettings, notifySettings: app.notifySettings } = app.clientSettings.startDesktopSources());
  ({ mobileNotify: app.mobileNotify, presenceReporter: app.presenceReporter, channelPresence: app.channelPresence } = mountConversationPresence({
    presentMobileNotify: createMobileNotifyBand(app.$('notifyBand')),
    openNotificationTarget: app.openNotificationTarget, conversationSupport: app.conversationSupport, state: app.state, watchingNow: app.watchingNow, viewingChat: app.viewingChat, viewingChannelScope: app.viewingChannelScope,
    displayed: app.displayed, channelActions: app.channelActions, channelsUi: app.channelsUi, modalPresence: app.modalPresence,
    get shellStopped() { return app.shellStopped; }, set shellStopped(value) { app.shellStopped = value; },
  }));
  // 人の入力（キー・クリック・タップ・ホイール）だけを、ホストへ知らせる。クラウドのホストの「30 分の静けさで止める」の物差し
  app.userActivity = createUserActivityReporter({ send: () => app.requestHost('invoke', { op: 'app.userActive', args: {} }) });
  app.userActivity.start();
  // 設定 › 委譲（委譲先の自動選択）。モデルの名前は入力欄と同じ語彙から
  app.clientSettings.registerSettings();
  app.clearThread();
  app.initTheme();
  app.sidebarDrawer.start();
  app.uiStore.setState(({ frame }) => ({ frame: { ...frame, nativeLists: app.side.frameLists } }));
  app.frame.startLocal();
  app.$("prompt").placeholder = app.promptPlaceholder();
  // タッチの長押しで右クリックのメニュー（iOS は contextmenu を出さない）
  setupLongPress();
  // モバイル版の殻（mobile/android・ios）の上端の帯。デスクトップのサイドバーのリモート印・Plus 窓・localhost 遮断は撤去済み
  setupHostBar();
  watchRemoteReason(remoteBridge(window), app.connStatus.setRemoteState);
  app.watchTitleBar();
  app.watchShellTheme();
  watchShellBack({
    isPreviewOpen: () => !app.$('filePreview').hidden, isSettingsOpen: () => app.onboarding.isOpen(),
    isDrawerOpen: app.drawerOpen, closeDrawer: () => app.setDrawer(false), goBack: () => app.frame?.goBack?.() ?? false,
  });
  app.wireDropZone();
  app.fitPrompt();
}
