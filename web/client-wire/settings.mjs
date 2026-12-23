// 入口（web/client.mjs）が順に呼ぶ配線: 送信メニュー・子の入力欄・設定・使用量・在席。
// 元の client.mjs（分ける前）の L1711–1766 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { createHistoryToc } from '../history/navigation.mjs';
import { createChildComposer } from '../composer/child-composer.mjs';
import { mountUpdateDraftFlush } from '../generated/client-conversation.mjs';
import { watchConversationSearch } from '../client-keyboard.mjs';
import { bindAuthenticationSettingsButton, createClientSettings } from '../ui/data/client-settings.mjs';
import { app } from '../client-app.mjs';

// 関数宣言（下）は、読み込み時に app へ載せる（元の巻き上げと同じに、入口の最初の呼び出しの前に使える）
Object.assign(app, { openMemorySettings, openSettings });

export function wireSettings() {
  // ---------------------------------------------------------------- 操作

  // 送信の日時の面（▾・送信の円の右クリックと長押し・Ctrl+Shift+Enter。web/send-menu.mjs）
  ({ sendMenu: app.sendMenu } = app.chatOutbox.mountSchedule());

  ({ composer: app.childComposer, controls: app.workControls } = createChildComposer(app.composerPorts));
  app.workComposer = app.childComposer;

  ({ shellComposer: app.shellComposer } = app.chatShell.mountShell());
  // 設定 › コンテキストは全体の設定だけ（フォルダーごとは会話の右パネルの「この場所だけ変える」）。
  // 最近の会話の場所は「探す場所を足す」の候補、「設定 › 委譲で変える →」は委譲のページへ
  ({
    toc: app.toc,
  } = createHistoryToc({
    $: app.$, filePreview: app.filePreview, log: app.log, nav: app.nav, navNarrow: app.navNarrow, thread: app.thread, updateHeaderEntry: app.updateHeaderEntry,
  }));
  ({ sessionTodo: app.sessionTodo } = app.work.mountTodo());
  ({ modalNav: app.modalNav, modalToc: app.modalToc } = app.detail.mountChildNavigation());
  app.conversationPanels.bindBrowserToggle();
  watchConversationSearch({
    getWorkDialog: () => app.$('workDialog'), hasWorkThread: () => Boolean(app.workThread()), getCurrentId: app.sessionAccess.currentId,
    focusMainSearch: () => app.toc.focusSearch(), focusWorkSearch: () => app.modalToc.focusSearch(),
  });
  app.conversationCompaction.bindCompactionMenu();
  app.interrupt.bindStop();
  bindAuthenticationSettingsButton(app.$("authNeed"), () => app.side.closePops(), app.openSettings);

  app.interrupt.bindResumeInput();

  app.clientSettings = createClientSettings({
    state: app.state, agentConnections: app.agentConnections, applyLocale: app.applyLocale, panels: app.panels, chatSuggestion: app.chatSuggestion, voiceUi: app.voiceUi, compatEndpoints: app.compatEndpoints,
    claudeAccounts: app.claudeAccounts, connectorsLoginEvent: app.connectorsLoginEvent, runtime: app.runtime, completionNotifications: app.completionNotifications, sessionTodo: app.sessionTodo, paintSideFoot: app.paintSideFoot,
    renderAuth: app.renderAuth, usageSource: app.usageSource, usageLogin: app.usageLogin, setupComposerUsage: app.setupComposerUsage, frame: app.frame, $: app.$, requestHost: app.requestHost, authCancelling: app.authCancelling, agentRows: app.agentRows, loadConfirmedEndpoints: app.loadConfirmedEndpoints,
    get confirmedEndpoints() { return app.agentAuthentication.confirmedEndpoints; },
    get noAgent() { return app.noAgent; }, set noAgent(value) { app.noAgent = value; }, settingsOperations: app.settingsOperations,
    submitAuthCode: app.submitAuthCode, sessionStore: app.sessionStore, side: app.side,
    get creatingSession() { return app.creatingSession; }, startNew: app.startNew, hasFailedOutbox: app.hasFailedOutbox, usableNow: app.usableNow,
    refreshAuth: app.refreshAuth, syncRunState: app.syncRunState, transport: app.transport, savedTheme: app.savedTheme, applyTheme: app.applyTheme, botEnablement: app.botEnablement, channelsUi: app.channelsUi,
    authLogin: app.authLogin,
    get updatesUi() { return app.updatesUi; }, set updatesUi(value) { app.updatesUi = value; }, setDrawer: app.setDrawer,
    controls: app.controls, syncStripVisible: app.syncStripVisible, capsOf: app.capsOf, agentAccounts: app.agentAccounts, openAgentConns: app.openAgentConns,
    get notifyPc() { return app.notifyPc; }, set notifyPc(value) { app.notifyPc = value; }, cwdOptions: app.cwdOptions,
    showMenu: app.showMenu, subscribeBrands: app.subscribeBrands, channelActions: app.channelActions, routingNames: app.routingNames, loadVocab: app.loadVocab, authListeners: app.authListeners, rowAgent: app.rowAgent,
    checkAuthNow: app.checkAuthNow, focusTargets: app.focusTargets, openPlusPage: () => app.openPlusPage(), labelOf: app.labelOf, reloadBackends: app.reloadBackends, plusBrowser: app.plusBrowser,
    openConversation: (...args) => app.openConversation(...args),
    // 設定するホスト（同じ PC の WSL）。そのホストのエージェント・口・最近のフォルダー
    hostAgents: app.hostAgents, hostConnections: app.hostConnections, prepareHost: (...args) => app.prepareHost(...args),
    settingsHosts: () => Object.entries(app.wslHosts?.hosts?.() ?? {}).map(([id, host]) => ({ id, name: host.name || id, usable: host.wslState !== 'needNode' })),
    hostFolders: hostId => [...new Set((app.side?.remoteRowsOf?.(hostId) ?? []).map(row => row.cwd).filter(Boolean))].map(value => ({ value })),
    usageSourceOn: hostId => app.usageSourceOn?.(hostId) ?? null, forgetVocab: app.forgetVocab,
    sys: (...args) => app.sys(...args), append: (...args) => app.append(...args), syncTopbar: (...args) => app.syncTopbar(...args),
  });
  ({ onboarding: app.onboarding } = app.clientSettings);
  // 同じ PC の WSL の接続先・アカウント（その WSL の登録）。行のメニューと入力欄が使う。ほかのホストは null（手元の登録は出さない）
  app.hostConnKit = hostId => (app.wslHosts?.has?.(hostId) ? app.clientSettings.hostConnKit(hostId) : null);
  ({ settingsConnection: app.settingsConnection, deviceSettings: app.deviceSettings, autoCompactionSettings: app.autoCompactionSettings } = app.clientSettings.startSettings());
  mountUpdateDraftFlush({
    state: app.state, $: app.$, saveDraft: app.saveDraft, settingsWrites: app.settingsWrites, modeWrites: app.modeWrites,
    drafts: app.drafts,
    get creatingSession() { return app.creatingSession; },
  });
  ({ headerUsage: app.headerUsage } = app.clientSettings.startUsage());
  app.detail.mountChildUsage();
  ({ remoteSettings: app.remoteSettings, plusSettings: app.plusSettings } = app.clientSettings.startSettingsSources());
}
function openMemorySettings(...args) { return app.clientSettings.openMemorySettings(...args); }
function openSettings(...args) { return app.clientSettings.openSettings(...args); }
