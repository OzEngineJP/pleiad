// 画面の入口。部品の生成と配線は client-wire/*.mjs に分け、ここは「順序」を決める所だけを持つ:
//   - 起動の順（各部品を呼ぶ順。元の最上位の文の順のまま）・ホストの接続と受信・イベントの配送順・ページ離脱・最初の画面
//   - 最上位の名前は共有の表 app（client-app.mjs）の項目。
import { migrateLegacyStorage } from './legacy-storage.mjs';
import { restoreConversationAtStartup } from './conversation-startup.mjs';
import { notify } from './file-actions.mjs';
import { browserEmbedded, createHostSocket } from './remote/browser-view.mjs';
import { startPerson } from './person-storage.mjs';
import { createClientTransport } from './transport.mjs';
import { createPlusHostLink } from './plus-host-link.mjs';
import { plusSettingsNavigation } from './plus-settings-destination.mjs';
import { t } from './i18n.mjs';
import { savedEvent } from './saved-text.mjs';
import { reloadForVersion } from './connection-status.mjs';
import { escText, html } from './client-format.mjs';
import { wireComposer } from './client-wire/composer.mjs';
import { subscribeRuntimeHost, wireRuntime } from './client-wire/runtime.mjs';
import { handleOtherHostSessionEvent, wireHosts } from './client-wire/hosts.mjs';
import { enterPlus, startPlus, wireFrame, wirePlusSettingsContract } from './client-wire/frame.mjs';
import { wireConversation } from './client-wire/conversation.mjs';
import { wireHistory } from './client-wire/history.mjs';
import { wireSession, wireWorkspaceConnection } from './client-wire/session.mjs';
import { wireWork } from './client-wire/work.mjs';
import { wirePanels } from './client-wire/panels.mjs';
import { wireLists } from './client-wire/lists.mjs';
import { wireSettings } from './client-wire/settings.mjs';
import { wireStartup } from './client-wire/startup.mjs';
import { app } from './client-app.mjs';

// protocolVersion は必ず gate する。Plus のブラウザーの接続（plusHost）も同じ値で確かめる
const PROTOCOL = 4;
({ transport: app.transport, requestHost: app.requestHost, slowClient: app.slowClient, readyDiagnostics: app.readyDiagnostics, plusBrowser: app.plusBrowser, plusHost: app.plusHost } = createClientTransport({
  message: key => t(`app.${key}`), protocolVersion: PROTOCOL,
  canSend: (command, args) => app.approvals.ready || command !== 'resolvePermission' && (command !== 'invoke' || args.op !== 'secrets.answerRequest'),
}));
let personChanged, workspace, plusLink;
const socketUrl = query => `ws://${location.host}/ws?token=${encodeURIComponent(new URL(location.href).searchParams.get('token') ?? '')}${query}`;
const stamp = document.querySelector('meta[name="pleiad-person"]')?.content;
if (app.plusBrowser) void enterPlus().then(session => startClient({ owner: session.screenOwner, session })).catch(console.error);
else if (stamp !== undefined && stamp !== 'pending') startClient({ owner: stamp });
else {
  // 遠隔の窓の配布用の束には人の印がない。最初の接続で確かめてから履歴や下書きを読む。
  const socket = createHostSocket(socketUrl(''));
  socket.onclose = () => startClient({ owner: null });
  socket.onmessage = event => {
    const frame = JSON.parse(event.data);
    if (frame.kind !== 'ready') return;
    startClient({ owner: frame.screenOwner === undefined ? '' : frame.screenOwner, socket });
    socket.onopen?.(new Event('open'));
    socket.onmessage(event);
  };
}

function startClient({ owner, session, socket }) {
  if (owner === '') migrateLegacyStorage();
  personChanged = startPerson({ owner, session, flush: () => app.flushDraft?.() });
  wireHosts({ protocolVersion: PROTOCOL });
  Object.assign(app, { onEvent, connect, onHostMessage });  // 下の関数宣言（巻き上がる）を、部品が app 経由で使う
  wireComposer();
  wireRuntime();
  wireFrame();
  wireConversation();
  wireHistory();
  wireSession();
  wireWork();
  wirePanels();
  addEventListener('pagehide', event => {
    if (!personChanged()) void app.saveDraft().catch(() => {});
    if (event.persisted) return;
    app.resumeStrip.dispose(); app.resume.dispose(); app.childSubagents.dispose();
    app.hostTree.dispose(); app.notificationNavigation.dispose();
    app.unregisterPlusBrowserSettings?.();
    unsubscribeHost(); unsubscribeCloud?.(); app.composerWait.unwatchConnect(); plusLink?.dispose();
  });
  const unsubscribeCloud = wireLists();

  // ---------------------------------------------------------------- 接続

  // Plus のブラウザーは、ホストへの接続を plusHost が張る（web/plus-host-link.mjs）。ここで張るのはデスクトップ・リモートの WebSocket
  plusLink = app.plusHost ? createPlusHostLink({ plusHost: app.plusHost, connStatus: app.connStatus,
    offline() { app.approvals.disconnect(); app.thread.classList.add("activity-offline"); app.frame.start({ nativeAlreadyRestored: true }); },
    online() { app.thread.classList.remove("activity-offline"); },
    versionMismatch: status => app.sys(html.t("app.protocolUnsupported", { version: status.protocolVersion })) }) : null;

  workspace = wireWorkspaceConnection(!plusLink && !browserEmbedded);
  const unsubscribeHost = subscribeRuntimeHost(onHostMessage);
  wireSettings();
  wireStartup();
  // 初めて接続して会話を開く（または新しい会話を始める）までは書けない。書いても開いた会話の下書きで上書きされる
  app.composerWait.busy("connect"); app.composerWait.watchConnect(app.plusHost);
  app.bootHold = app.inMobileShell() ? app.readBootTitle() : null;
  if (app.bootHold) {
    app.syncTitleControls();
    app.beginHistoryWait({ id: ++app.historyWaitId, sessionId: null, startedAt: performance.now() });
  }
  app.side.skeleton();
  if (new URLSearchParams(location.search).get('reason') === 'update-restart') notify(t('updates.restartedForUpdate'));
  if (app.plusBrowser) {
    // 会話・Channels の指定が URL にあるときだけ、最初からホストにつなぐ。無ければ Pages から始め、会話・Channels に入るときにつなぐ（web/frame-bridge.mjs の enterHost）
    const nativeStart = app.initialNativeRoute?.area === 'chats' || app.initialNativeRoute?.area === 'channels';
    void Promise.resolve().then(() => {
      startPlus(session);
      app.frame.plus({ signedIn: true, uid: session.account.uid, account: { email: session.account.email, displayName: session.account.displayName, operator: Boolean(session.account.billingAdminUrl), avatarVersion: session.account.avatarVersion, googlePhoto: session.account.googlePhoto } }, // 画像の版は古い Plus では undefined（画像の入口を出さない）
        plusSettingsNavigation(session));
      return wirePlusSettingsContract(session); // 設定の契約。枠の開始の前に読む（起動の URL が設定を指すとき最初の画面にするため）
    }).catch(console.error).finally(() => (nativeStart ? connect() : app.frame.start()));
  } else connect(socket);
}

function onEvent(ev, replay = false, sourceHost = app.ownHostId?.() || null) {
  if (ev.type === 'todosChanged') app.openWaits?.onTodoChanged(ev, sourceHost);
  if (handleOtherHostSessionEvent(ev, sourceHost)) return;
  if (ev.type === 'brainChanged') app.sessionTodo.onEvent(ev);
  if (app.conversationPanels.browserEvent(ev)) return;
  if (app.sessionSidebar.onChannelEvent(ev, replay, sourceHost)) return;
  if (app.notificationEvents.inboxChanged(ev, replay)) return;
  if (ev.type === 'todosChanged' || ev.type === 'todoListChanged') { app.sessionTodo.onEvent(ev, sourceHost); return; }
  if (ev.type?.startsWith('shell.')) return app.chatShell.receiveShell(ev);
  if (app.notificationEvents.completion(ev, replay)) return;
  if (ev.type === 'outbox') return app.chatDelivery.receiveOutbox(ev);
  app.sessionRouting.turnEnd(ev, replay, sourceHost);
  if (app.notificationEvents.permission(ev, replay)) return;
  // 子の会話のモーダルが見ている会話の出来事なら、詳細を読み直す（間引いて）
  if (!replay) app.followDetail(ev);
  if (!replay && app.sessionLoads.capture(ev, app.state.current)) return;
  // 作業のダイアログが子の会話の実例で開いているなら、その会話の出来事は実例が描く（主が同じ会話を開いているときは主が描く）
  if (!replay && app.modalChild && app.routeModalChild(ev)) return;
  if (app.clientSettings.preferencesEvent(ev)) return;
  if (ev.type === 'schedules') return app.chatOutbox.receiveSchedules(ev);
  if (app.clientSettings.settingsChangeEvent(ev)) return;
  if (app.receiveHistorySettings(ev)) return;
  // 別の窓・別の端末（この窓も含む）で完了を確認した。一覧の青い丸だけが変わる
  if (app.displayed.onEvent(ev)) return;
  if (app.clientSettings.accountSettingsEvent(ev)) return;
  if (app.conversationPanels.worktreeEvent(ev)) return;
  if (app.clientSettings.usageEvent(ev)) return;
  if (app.cards.receiveTaskSettings(ev)) return;
  if (app.receiveHistoryLineage(ev, replay)) return;
  if (app.conversationPanels.chromeConnectionEvent(ev)) return;
  if (ev.type === 'promptSuggestion' && ev.sessionId) return app.mainComposer.receiveSuggestion(ev);
  if (ev.type === 'userMessage' && ev.sessionId && !replay) app.dropSuggestion(ev.sessionId);
  // 渡った発言の受け取りは、開いていない会話と子の会話の分も片付ける。
  if ((ev.type === 'userMessage' || ev.type === 'userMessage.delivered') && ev.messageId) app.settleReceipt(ev.messageId);
  if (ev.type === 'nextSettings' && typeof ev.worktreePending === 'boolean') app.mainComposer.receiveWorktreePending(ev);
  app.detail.receiveChildContext(ev);
  if (ev.type === 'title') app.titleSaves.receive(ev.sessionId, ev.title);
  if (app.clientSessionList.receiveNewSession(ev)) return;
  if (!app.isMine(ev)) return app.clientSessionList.receiveOtherSessionEvent(ev);
  switch (ev.type) {
    case 'contextWindow':
    case 'compaction':
    case 'contextRebuild':
    case 'questionsClosed':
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
    case 'modelSwitch':
    case "turnResult":
      return app.applyHistoryEvent(ev, replay);
    case "sessionsChanged":
      return app.clientSessionList.receiveSessionsChanged(ev);
    case 'claudeSdk':
    case 'claudeAccountsChanged':
    case 'agentAccountsChanged':
    case 'compatEndpointsChanged':
      app.agentAuthentication.connectionEvent(ev);
      break;
    case "nextSettings":
      return app.receiveNextSettings(ev);
    // エージェントの変更は会話に行を出さない（入力欄の「次のターンから」の行と引き継ぎの案内が持つ）
    case "backend":
      return app.mainSessionSettings.receiveBackendChange();
    case "auth":
      return app.agentAuthentication.authEvent(ev);
    case "session":
      return app.sessionRouting.adoptSession(ev);

    // 設定の変化（状態・タイトル・承認モード・モデル・作業ディレクトリ・AI の分岐・指示の読み直し）は会話に行を出さない。
    // 結果は別の場所（脇の行・見出し・入力欄のチップと「次のターンから」・分岐の節）に出ている。誰がいつ変えたかは脇の行の「変更の記録」
    case "status":
    case 'statusProgress':
    case "statusIcon":
    case "group":
    case "title":
      return app.clientSessionList.receiveSelectedSessionEvent(ev);

    case "fork":
      return app.receiveHistoryFork(ev);

    case "rewind":
      return app.sessionRouting.rewind(ev);

    case "mode":
    case "model":
    case "cwd":
      return app.mainSessionSettings.receiveSelectionChange();

    case 'contextRefreshed':
    case 'contextUsage':
      return app.conversationPanels.contextEvent(ev);
    case "running":
      // 走っている本数はサーバが持っている。こちらはそれに合わせるだけ
      app.applyRunning(ev);
      return;

    case "turnEnd":
      app.mainView.apply(ev, replay);
      // git の状態（ブランチ・変更の数）はターンの終わりに取り直す。開いている git パネルも
      if (ev.sessionId && ev.sessionId === app.state.current) {
        app.repository.invalidateGit();
        app.refreshGit({ force: app.panels.isGitOpen() }).catch(() => {});
        app.panels.gitChanged();
      }
      // 右パネルの Hooks の「発火の記録」はターンの終わりに会話へ残る。開いていれば取り直す
      if (ev.sessionId && ev.sessionId === app.state.current && app.panels.isContextOpen()) app.panels.refreshContext();
      return app.refresh({ listedOnly: true });
  }
}

function connect(socket = null) {
  if (plusLink) return plusLink.enter();
  app.transport.attach(socket ?? createHostSocket(socketUrl(workspace.query)), {
    open() { app.thread.classList.remove("activity-offline"); app.connStatus.opened(); },
    close() {
      workspace.disconnected();
      app.approvals.disconnect();
      app.thread.classList.add("activity-offline");
      app.connStatus.closed();
    },
  });
}

function onHostMessage(m) {
    if (!app.plusBrowser && personChanged(m.kind === 'ready' ? m.screenOwner : m.event?.screenOwner)) return;
    if (m.kind === "ready") {
      // Plus reads the current screen grant from the transport.
      app.runtime.receiveVoice(m); app.voiceUi.refresh();
      // protocolVersion は必ず gate する。想定外なら黙って誤動作させない
      if (m.protocolVersion !== PROTOCOL) {
        if (reloadForVersion(app.SERVED_BUILD, m, app.saveDraft, app.reloadView)) return;
        app.sys(html.t("app.protocolUnsupported", { version: m.protocolVersion }));
        return app.transport.close();
      }
      // 画面を配ったのと違う版のサーバーにつながった（無停止の更新の切り替え）。下書きを保存して 1 回だけ読み直す
      if (!app.plusBrowser && reloadForVersion(app.SERVED_BUILD, m, app.saveDraft, app.reloadView)) return;
      if (app.approvals.host !== m.hostInstance) {
        app.clearSettingCards();
        app.bg.view?.detailCards?.clear();
      }
      app.approvals.connect(m.hostInstance);
      app.sessionStore.reconnect();
      app.usageSource.reconnect();
      app.runtime.receiveClock(m);
      // 画面と違う言語なら読み直すので、ここで止める
      if (app.applyLocale(m.locale)) return;
      app.connStatus.ready();
      app.runtime.receiveTimeZone(m);
      app.readyDiagnostics(m, app.enableWaitingTrace);
      app.schedules.refresh().catch(() => {});
      // 切れている間の確認と、旧版がこのブラウザーに持っていた確認済みを送る（受け取られたら旧版の分は消す）
      app.readCompletions.flush();
      // 切れて止まっていたフォルダーの送信・添付の送信を、受け取り済みの位置から続ける
      app.folderUpload?.online();
      app.runtime.resumeOnline();
      app.clientSettings.reconnectSettings();
      app.notificationEvents.reconnected();
      if (!workspace.resume(m.workspaceSwitch)) return;
      return restoreConversationAtStartup({
        wanted: app.reconnectListWindow(),   // 一覧を小さく頼み直し、通知で開く会話を keep に入れる（web/client-wire/lists.mjs）
        initialRoute: app.initialNativeRoute, initialAddress: app.initialNativeAddress,
        firstSend: app.submittingMessages.has(null),
        currentId: () => app.state.current, currentHostId: () => app.hostRouter.currentHostId, sessions: () => app.state.sessions,
        listReady: () => app.listLoaded.sessions, openGate: app.openGate,
        isDelegated: id => app.sessionStore.isDelegated(id),
        onFirstList: listener => app.sessionList.onNextList(listener),
        refreshList: () => app.refresh({ sharePending: true, listedOnly: true }), loadThreadIndex: app.loadThreadIndex,
        mobile: () => Boolean(app.plusBrowser) || browserEmbedded || app.inMobileShell(), lazyNew: async () => Boolean(app.plusBrowser) || browserEmbedded || Boolean(await app.deferDraftSettled?.()), chatsVisible: () => app.channelsUi.tab === 'chats',
        newest: app.mostRecentSession, select: app.select, startNew: app.startNew, openHostSession: app.openConversation, openNotification: app.openNotificationTarget,
        historyFailed: () => app.composerWait.mode === 'failed', disconnected: () => t('app.disconnected'),
        startFrame: options => app.frame.start(options),
      }).catch(e => {
        if (app.composerWait.mode === 'connect') app.composerWait.idle();
        app.sys(html.t('app.initFailed', { error: e.message }));
      });
    }

    // 保存される文言（変更の理由・添付の見出し）を今の言語に（web/saved-text.mjs）
    if (m.kind === "event") {
      if (workspace.receive(m.event?.workspaceSwitch)) return;
      const own = app.ownHostId?.() || null; if (own) app.hostRouter.recordEvent(own, m.event); // hello 前は宛先を推測せず覚えさせない
      if (m.event?.type === 'waitingCards') return app.applyWaitingCards(m.event);
      return onEvent(savedEvent(m.event), false, own);
    }
    // PC の内蔵ブラウザーの画面（見ている接続にだけ届く）
    if (m.kind === "screencast") return m.source === 'chrome' ? app.panels.onEvent(m) : undefined;

    if (m.kind === "error") app.sys(`error: ${escText(m.error)}`);
}
