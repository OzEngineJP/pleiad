// 入口（web/client.mjs）が順に呼ぶ配線: 端末ごとの起動の下ごしらえ（テーマ・長押し・戻る・ドロップなど）。
// 元の client.mjs（分ける前）の L1767–1796 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { notify } from '../file-actions.mjs';
import { watchHostOnlyLinks } from '../host-only-links.mjs';
import { setupRemoteBadge } from '../remote-badge.mjs';
import { setupPlusHostWindows } from '../plus-host-windows.mjs';
import { setupLongPress } from '../long-press.mjs';
import { mountConversationPresence } from '../presence.mjs';
import { createMobileNotifyBand } from '../generated/react.mjs';
import { watchRemoteReason } from '../connection-status.mjs';
import { watchShellBack } from '../client-keyboard.mjs';
import { app } from '../client-app.mjs';

export function wireStartup() {
  app.paintSideFoot();   // 脇の下端の丸と名（status が届くまで「使えない」の出し方）
  ({ browserSettings: app.browserSettings, inputSettings: app.inputSettings, notifySettings: app.notifySettings } = app.clientSettings.startDesktopSources());
  ({ mobileNotify: app.mobileNotify, presenceReporter: app.presenceReporter, channelPresence: app.channelPresence } = mountConversationPresence({
    presentMobileNotify: createMobileNotifyBand(app.$('notifyBand')),
    openNotificationTarget: app.openNotificationTarget, conversationSupport: app.conversationSupport, state: app.state, watchingNow: app.watchingNow, viewingChat: app.viewingChat,
    displayed: app.displayed, channelActions: app.channelActions, channelsUi: app.channelsUi, modalPresence: app.modalPresence,
    get shellStopped() { return app.shellStopped; }, set shellStopped(value) { app.shellStopped = value; },
  }));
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
  // リモートの窓（端末のアプリが plyRemote を渡したとき）の帯のバッジ。帯の色を送るより先に置く
  setupRemoteBadge();
  // Plus のブラウザー: PC のホストを窓として浮かべる（土台はクラウドのホスト。docs/design-system.md「PC の窓」）
  if (app.plusHost) app.plusWindows = setupPlusHostWindows({
    plusHost: app.plusHost, notify,
    pages: {
      available: () => app.uiStore.getState().frame.plus.connected,
      async open() {
        const opened = await app.frame.navigate({ area: 'pages', path: [] });
        if (opened) app.setSidebar(true);
        return opened;
      },
    },
  });
  watchRemoteReason(window.plyRemote, app.connStatus.setRemoteState);
  app.watchTitleBar();
  app.watchShellTheme();
  watchShellBack({
    isPreviewOpen: () => !app.$('filePreview').hidden, isSettingsOpen: () => app.onboarding.isOpen(),
    isDrawerOpen: app.drawerOpen, closeDrawer: () => app.setDrawer(false),
  });
  // localhost のリンクは、サーバーのある PC の画面でなければ開かずに知らせる（docs/specs/remote-relay.md）
  watchHostOnlyLinks({ onHostScreen: () => app.runtime.osActions === true, notify });
  app.wireDropZone();
  app.fitPrompt();
}
