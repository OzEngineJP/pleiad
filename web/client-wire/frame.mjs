// 入口（web/client.mjs）が順に呼ぶ配線: 接続の表示・通知・承認・枠（frame）を作り、ページと設定を登録する。
// 元の client.mjs（分ける前）の L499–548 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { migrateLegacyStorage } from '../legacy-storage.mjs';
import { startPerson } from '../person-storage.mjs';
import { plusSettingsNavigation } from '../plus-settings-destination.mjs';
import { createHostSocket } from '../remote/browser-view.mjs';
import { desktopBridge, remoteBridge } from '../shell-bridge.mjs';
import { setPersonalAccess, personalAccess } from '../plus-personal-access.mjs';
import { createMountedApprovals } from '../conversation-presentation.mjs';
import { getSelfPerson, mountConnectionNotice } from '../generated/react.mjs';
import { createSettingsOperations } from '../settings-operations.mjs';
import { createClientCompletionNotifications, createNotificationEvents } from '../notifications.mjs';
import { createConversationRequests } from '../generated/react.mjs';
import { createHostStartupOperations, createWorkspaceDataTransport } from '../transport.mjs';
import { createConversationSupportOperations } from '../generated/react.mjs';
import { createUiStore } from '../generated/store.mjs';
import { mountPlusEntrance, mountPersonCheck, mountPcAppHandoffView, mountStorageBanner, readLinkedAttachment, readLinkedPage, readPageTarget, refreshWorkspaces, registerPlusBrowserSettings,
  registerPlusSettingsContract, registerWorkspacePages } from '../generated/react.mjs';
import { createPlusEntrance } from '../plus-entrance.mjs';
import { setupFrame } from '../frame-bridge.mjs';
import { createDescribeRoute } from '../frame-describe-route.mjs';
import { loadPlusSettingsContract, startupSettingsEntry } from '../plus-settings-contract.mjs';
import { t, fmt, lang } from '../i18n.mjs';
import { createClientConnectionStatus } from '../connection-status.mjs';
import { desktopHost, openExternalLink } from '../link-open.mjs';
import { configureMessageRefs, noteRoute } from '../message-refs.mjs';
import { settingsPages } from '../frame-settings.mjs';
import { app } from '../client-app.mjs';
import { currentWorkspaceId, enterWorkspace } from '../current-workspace.mjs';
import { isOwnHost, ownHostIdOrNull } from '../host-ref.mjs';
import { makeResponse } from '../host-router.mjs';
import { openPageKeep } from '../page-keep.mjs';
import { createPageHosts, pageRequests } from '../page-hosts.mjs';
import { pageRoutePath } from '../frame-routes.mjs';
import { mountPcAppHandoff } from '../pc-app-handoff.mjs';

export function wireFrame() {
  // 入力欄（web/md-editor.mjs）。Markdown をその場で整える編集欄。textarea と同じ窓口（value・selectionStart・placeholder…）を持つので、
  // 以降のコードは今までどおり $("prompt").value などで触る。添付は字の間の 1 行の印（[添付] パス）が原子になり、実体の情報は state.attached、
  // 送っている途中のものは uploads（仮の ID）が持つ。シェルの形の間は整形も文中の添付もしない（composerPlain）
  // 入力欄の部品（web/composer/composer.mjs）。字の欄・添付・書けない待ち・高さ・キー・送信の口を持つ。チップ・送信の日時・/・! は下で use〜 で差し込む。
  // 添付の実体は state.attached に置き、持ち主は今の会話（作っている間は null）。書けない待ちの間は積まない（開いた会話の下書きで消されるか、
  // 予約した送信に紛れる）。札の出入りだけでは下書きを保存しない（字の入力で保存される）。
  // 書けない待ちは disabled ではなく readonly + aria-busy。初めて接続して会話を開くまでは「接続しています…」（その間に書いた字は、開いた会話の下書きで上書きされるため）
  app.conversationRequests = createConversationRequests(app.requestHost);
  ({ chatComposer: app.chatComposer, chatAttach: app.chatAttach, composerEditor: app.composerEditor, composerWait: app.composerWait, chatEdit: app.chatEdit, chatRecall: app.chatRecall, chatSuggestion: app.chatSuggestion, commentTray: app.commentTray } = app.mainComposer.mountInput());
  // 接続の状態（web/connection-status.mjs）。切れた一行は 1.5 秒続いてから、トークンが古いと分かったら案内に替えて再接続をやめる
  app.connStatus = createClientConnectionStatus({ token: app.token, remote: remoteBridge(window), t,
    present: connectionNotice => app.uiStore.setState({ connectionNotice }),
    announce: connectionAnnouncement => app.uiStore.setState({ connectionAnnouncement }),
    time: fmt.time, reconnect: () => app.connect(), onChange: () => {
      app.syncRunState();
      app.childComposer?.sync();
      app.paintOutbox?.();
      if (app.childComposer?.childId) app.childComposer.paintOutbox();
    } });
  // 作ったばかりで、いま select している会話の id。開き直しと違い入力欄が正本（saveDraft・送信の予約・送信ボタンが見る）
  app.freshSessionId = null;

  // この画面を配ったサーバーの版（サーバーが index.html に埋める。web/interrupt.mjs の versionReload）
  app.SERVED_BUILD = meta("pleiad-build") ?? "";
  app.notifyPc = { done: true, reply: true, failed: true };
  app.shellStopped = false;
  app.desktopNotices = Boolean(desktopBridge(window) && !remoteBridge(window));
  ({ createAttention: app.createAttention, createPip: app.createPip, watchingNow: app.watchingNow, viewingChat: app.viewingChat, viewingChannelScope: app.viewingChannelScope, openNotificationTarget: app.openNotificationTarget, completionNotifications: app.completionNotifications } = createClientCompletionNotifications({
    get shellStopped() { return app.shellStopped; }, set shellStopped(value) { app.shellStopped = value; }, get notificationNavigation() { return app.notificationNavigation; },
    openInbox: app.desktopNotices ? () => app.frame.navigate({ area: 'notifications', path: [] }) : null,
    currentHost: () => app.hostRouter?.currentHostId ?? ownHostIdOrNull(),
    modalHost: () => app.bg?.scope?.hostId ?? ownHostIdOrNull(),
    hostName: id => app.side?.hostName?.(id),
    get notifyPc() { return app.notifyPc; },
    get state() { return app.state; }, get modalWatchId() { return app.modalWatchId; },
    get channelsUi() { return app.channelsUi; },
    mainCovered: () => app.drawerOpen?.() === true || app.filePreview?.coversMain?.() === true,
  }));
  app.notificationEvents = createNotificationEvents({
    get conversationRows() { return app.conversationRows; }, completionNotifications: app.completionNotifications, inbox: () => app.notificationInbox,
    openWaits: () => app.openWaits,
    mobile: () => app.mobileNotify, settings: () => app.notifySettings, applyTodoWaits: event => app.applyTodoWaits(event),
    ensureListRows: (ids, hostId) => isOwnHost(hostId) || !hostId
      ? app.ensureListRows?.(ids) ?? Promise.resolve(false) : app.hostRows.ensure(hostId, ids),
  });
  ({
    approvals: app.approvals,
  } = createMountedApprovals({
    get paintWaitingCards() { return app.paintWaitingCards; }, get sessionLoads() { return app.sessionLoads; },
    get state() { return app.state; },
    ownHostId: () => app.ownHostId?.() ?? '',
  }));
  app.settingsOperations = createSettingsOperations(app.requestHost);
  app.hostStartup = createHostStartupOperations({ request: app.localRequestHost, transport: app.transport, hostConnections: app.hostConnections,
    ownHostId: () => app.ownHostId?.() ?? '' });
  // 書く操作（子の止め・取り消し・やり直し・既読）は会話のホストを宛先に付ける（ほかのホストの会話の操作を手元へ送らない）
  app.conversationSupport = createConversationSupportOperations(app.requestHost, {
    knownHostOf: (sessionId) => app.hostRouter?.knownHostOfSession(sessionId) ?? null,
    currentHostId: () => app.hostRouter?.currentHostId ?? ownHostIdOrNull(),
    readOffline: (hostId, reads) => Boolean(app.otherRows?.readOffline(hostId, reads)),
  });
  // 発言へのリンクと引用カード（web/message-refs.mjs）。中身はこの PC のサーバーから読み、押すとアプリの中で移る。
  // ほかの PC の会話・チャンネルを見ている間はリンクにしない（住所がこの PC の id を指してしまう）。
  // Plus のブラウザーではリンクに今のワークスペース（?workspace=）を入れ、開いた側がそのワークスペースで探す
  let plusWorkspace = null;
  app.plusBrowser?.loadSession({ quiet: true }).then((session) => { plusWorkspace = session?.tenant?.id ?? null; }, () => {});
  // 見ている会話・チャンネルのホスト（チャンネルの面はチャンネルのホスト、会話は会話のホスト）
  const viewHostId = () => (app.uiStore?.getState().frame.route.area === 'channels' ? app.nativeAddress?.hostId : app.hostRouter?.currentHostId) ?? ownHostIdOrNull();
  // 一覧・編集・共同編集で同じ PC と保存先を使う。画面を移っても既に始めた保存の宛先は変えない。
  function pageTransport(target) {
    const connection = () => pageHosts.connection(target);
    const fetch = async (path, init = {}) => {
      while (target.status !== 'ready') await pageHosts.wait(target, init.signal);
      const url = new URL(path, window.location.origin);
      url.searchParams.set('personalPlace', target.place.id);
      return makeResponse(await connection().http(url.pathname + url.search, {
        // The desktop bridge forwards only lower-case HTTP header names.
        method: init.method, body: init.body, headers: Object.fromEntries(new Headers(init.headers)), signal: init.signal,
        streamOnly: /Events$/.test(url.pathname),
      }));
    };
    const http = createWorkspaceDataTransport({ fetch });
    return { ...http, fetch, requestWorkspace: pageRequests(pageHosts, target, http) };
  }
  const readOnHost = (at, action) => {
    const target = pageHosts?.canOpen(at.hostId) && pageHosts.getTarget(at.hostId);
    // 会話のカードは従来どおり、その会話の権限で読む。PC を明記したリンクだけは直接読む口も持つ。
    if (!at.sessionId && target) {
      const { operation, ...input } = action;
      return pageTransport(target).requestWorkspace(operation, input);
    }
    return app.requestHost('invoke', { op: 'workspace.get', args: { sessionId: at.sessionId, workspaceId: 'personal', action }, hostId: at.hostId });
  };
  // 組織のリンクに載せる持ち主のホストの実 ID（手元のホストは ownHostId。ほかのホストを見ている間はそのホストの id）
  const linkHost = (target) => {
    return (target?.sessionId ? app.hostRouter?.currentHostId : app.nativeAddress?.hostId) ?? ownHostIdOrNull();
  };
  // この口は既存のデスクトップのペアリング接続だけで使える。ブラウザーの会話接続は HTTP のページ操作を持たない。
  const pageHosts = desktopHost() && !app.plusBrowser ? createPageHosts({
    records: openPageKeep(pageRoot().dataset.person),
    localId: ownHostIdOrNull,
    directory: () => app.state?.work?.remoteHosts,
    connect: id => app.hostConnections.hostConnection(id),
  }) : undefined;
  app.pageHosts = pageHosts;
  pageHosts?.reconcile();
  configureMessageRefs({
    // Plus のブラウザーは Plus のワークスペース、デスクトップは選んでいるワークスペース（個人は null）
    workspace: () => plusWorkspace ?? currentWorkspaceId(),
    linkHost,
    invoke: (op, args) => app.conversationSupport.invoke(op, args),
    invokeOn: (hostId, op, args) => app.conversationSupport.invoke(op, args, undefined, hostId),
    navigate: (address) => app.nativeNavigation?.open(address),
    local: (target) => isOwnHost((target?.sessionId ? app.hostRouter?.currentHostId : app.nativeAddress?.hostId) ?? ownHostIdOrNull()),
    sessionTitle: (id) => app.conversationRows?.find(id)?.title ?? null,
    agentName: (backend) => app.state?.backends?.find((b) => b.id === backend)?.label ?? null,
    selfUid: () => getSelfPerson().uid ?? null,
    readPage: (at) => (isOwnHost(at.hostId) ? readLinkedPage(at.pageId, at.place)
      : readOnHost(at, { operation: 'getPage', id: at.pageId })),
    readAttachment: (at) => (isOwnHost(at.hostId) ? readLinkedAttachment(at.attachmentId, at.pageId, at.place)
      : readOnHost(at, { operation: 'getAttachment', id: at.attachmentId, pageId: at.pageId })),
    viewHost: () => {
      const hostId = viewHostId();
      return { hostId, sessionId: app.uiStore?.getState().frame.route.area === 'channels' ? null : app.hostRouter?.currentSessionId ?? null };
    },
    hostName: (hostId) => app.state?.work?.remoteHosts?.[hostId]?.name
      ?? (app.plusHost?.status?.hosts ?? []).find((h) => h?.id === hostId)?.name ?? null,
    pageTarget: (workspaceId) => readPageTarget(workspaceId, plusWorkspace),
    enterPersonal: () => enterWorkspace(null),
    openPage: (pageId, blockId, hostId) => { void app.frame?.navigate({ area: 'pages', path: pageRoutePath(hostId ?? null, blockId ? [pageId, blockId] : [pageId]) })?.catch(console.error); },
    openRoute: (route) => { void app.frame?.navigate(route)?.catch(console.error); },
    canOpenPageHost: hostId => pageHosts?.canOpen(hostId) === true,
    viewAddress: ({ uuid, postId }) => {
      const view = app.nativeAddress;
      const hostId = viewHostId();
      const host = hostId ? { hostId } : {};
      if (app.uiStore?.getState().frame.route.area !== 'channels') {
        const sessionId = view?.sessionId ?? app.hostRouter?.currentSessionId ?? null;
        return sessionId ? { sessionId, ...(uuid ? { uuid } : {}), ...host } : null;
      }
      return view?.channelId ? { channelId: view.channelId, ...(view.threadId ? { threadId: view.threadId } : {}), ...(postId ? { postId } : {}), ...host } : null;
    },
  });
  app.uiStore = createUiStore();
  // ページの画面を出した後に、ほかの領域へ移ったら「会話に戻る」の行き先を消す
  app.uiStore.subscribe((state) => noteRoute(state.frame.route.area));
  app.frame = setupFrame(app.uiStore, { setSidebar: open => app.setSidebar(open), getSettings: () => app.onboarding,
    plusBrowser: app.plusBrowser, enterHost: () => app.connect(), beforeSignOut: app.plusHost ? () => app.plusHost.clearHostCaches() : undefined,
    getNativeNavigation: () => app.nativeNavigation,
    // 戻る・進むで読んでいた位置を覚えて戻す、動く部分（会話・チャンネル・スレッド・ページ・設定・領域の本文）
    scrollers: () => ({
      chat: document.getElementById('log'),
      feed: document.querySelector('#chFeed .ch-log'),
      thread: document.querySelector('#chThread .th-log'),
      page: document.querySelector('#appAreaView .wp-scroll'),
      settings: document.querySelector('.settings-view .settings-content'),
      area: document.getElementById('appAreaBodies'),
    }),
    // 履歴に出す場所の題と種類（web/frame-describe-route.mjs）。題を読む画面の要素（チャンネルの見出し・ページの本文の枠と題）はここで探す
    describeRoute: createDescribeRoute({ app, t, settingsPages, screen: {
      channelHeading: () => document.getElementById('channelsPageTitle'),
      pageBody: () => document.getElementById('appAreaBodies'),
      // 読み込み中は見出し行の題（一覧から分かる名前）、描き終わった後は本文の題の欄（読めないページは題の見出し）から読む
      pageTitle: (body) => {
        const loading = body.querySelector('.wp-top strong')?.textContent?.trim();
        if (loading) return loading;
        const field = body.querySelector('.wp-title-input');
        if (field) return ('value' in field ? String(field.value) : field.textContent ?? '').trim();
        return body.querySelector('.wp-title-field')?.textContent?.trim() ?? '';
      },
    } }),
    loadPlusNavigation: desktopHost() ? () => app.requestHost('plusSettingsLink', { section: 'navigation' }) : undefined });
  registerWorkspacePages(app.uiStore, t, app.plusBrowser ? async () => {
    const { createPlusWorkspaceReader, deletionScheduled } = await import('../generated/workspace.mjs');
    return createWorkspaceDataTransport({ plus: createPlusWorkspaceReader(app.plusBrowser, {
      readOnly: await deletionScheduled(app.plusBrowser) || personalAccess()?.readOnly,
      personalCleanup: personalAccess()?.readOnly,
    }) });
  } : undefined, () => app.localRequestHost('invoke', { op: 'place.status', args: {} }), pageHosts && {
    directory: pageHosts,
    transport: pageTransport,
  });
  if (!app.plusBrowser) mountStorageBanner(app.$('storageBannerHost'), app.uiStore);
  app.unregisterPlusBrowserSettings = app.plusBrowser ? registerPlusBrowserSettings(app.frame.openPlusBrowserSettings)
    : desktopHost() ? registerPlusBrowserSettings(async (section, kind, tenantId, tab) => {
      const theme = pageRoot().dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      const { url } = await app.requestHost('plusSettingsLink', { section, kind, tenantId, theme, tab });
      if (!openExternalLink(url)) throw new Error('Invalid Plus settings link');
    }) : null;
  mountConnectionNotice({ store: app.uiStore, noteHost: app.$('connNoteHost'), sideHost: app.$('connLostHost'), liveHost: app.$('connLiveHost'),
    recheck: app.connStatus.recheck, leave: app.connStatus.leave, act: app.connStatus.hostAction });
  // 組織のリンクをブラウザーで開いたとき、PC 版が入っていれば PC 版へ渡す（web/pc-app-handoff.mjs）
  if (app.plusBrowser) mountPcAppHandoff({ location, document, show: (browser) => mountPcAppHandoffView(app.$('pcHandoffHost'), browser), storage: globalThis.sessionStorage, userAgent: navigator.userAgent, desktop: desktopHost() });
}

const pageRoot = () => document.documentElement;
const meta = name => document.querySelector(`meta[name="${name}"]`)?.content;
export const socketUrl = query => `ws://${location.host}/ws?token=${encodeURIComponent(new URL(location.href).searchParams.get('token') ?? '')}${query}`;

export function startForPerson(start) {
  function startClient({ owner, session, socket }) {
    if (owner === '') migrateLegacyStorage();
    const changed = startPerson({ root: pageRoot(), owner, session, flush: () => app.flushDraft?.(), checking: () => mountPersonCheck(t) });
    start({ changed, session, socket });
  }
  const stamp = meta('pleiad-person');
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
}

export function openPlusFrame(session, connect) {
  // 会話・Channels の指定が URL にあるときだけ、最初からホストにつなぐ。無ければ Pages から始め、会話・Channels に入るときにつなぐ（web/frame-bridge.mjs の enterHost）
  const nativeStart = app.initialNativeRoute?.area === 'chats' || app.initialNativeRoute?.area === 'channels';
  void Promise.resolve().then(() => {
    startPlus(session);
    app.frame.plus({ signedIn: true, uid: session.account.uid, account: { email: session.account.email, displayName: session.account.displayName, operator: Boolean(session.account.billingAdminUrl), avatarVersion: session.account.avatarVersion, googlePhoto: session.account.googlePhoto } }, // 画像の版は古い Plus では undefined（画像の入口を出さない）
      plusSettingsNavigation(session));
    return wirePlusSettingsContract(session); // 設定の契約。枠の開始の前に読む（起動の URL が設定を指すとき最初の画面にするため）
  }).catch(console.error).finally(() => (nativeStart ? connect() : app.frame.start()));
}

/**
 * Plus のブラウザー版のログインの入口（web/plus-entrance.mjs）。ログイン済みなら session で終わる。
 * ログインの画面を出した・ほかのページへ移るときは終わらない（通常の画面は始めない）。
 */
function enterPlus() {
  let show;
  return createPlusEntrance({ plusBrowser: app.plusBrowser, location, history, fetch: globalThis.fetch.bind(globalThis),
    present: screen => { if (screen || show) (show ??= mountPlusEntrance({ translate: t }))(screen); } }).enter();
}

function startPlus(session) {
  setPersonalAccess(session);
  app.clientSettings.browserLocation(session);
  // A stopped disk has no local WebSocket snapshot. Start the sidebar with an empty local list.
  if (personalAccess()?.readOnly) {
    const stop = app.plusHost.subscribeStatus(status => {
      if (!status.readOnly) return;
      stop();
      app.side.render([]);
    });
  }
  mountStorageBanner(app.$('storageBannerHost'), app.uiStore);
}

/**
 * Plus が配る画面（ブラウザー版）の設定の契約（web/plus-settings-contract.mjs）を読み、返った項目を設定の左の列に登録する。
 * 契約が無い・合わない・読めないときは何もしない（設定は今までどおり、組織・請求は別の画面へ移る）。
 * 枠の開始（app.frame.start）の前に呼ぶ。起動の URL が /settings/organization|billing・/settings/account・/settings/operator/<節> のとき、
 * その項目を最初の画面にして URL を / に置き換える。
 * @param {{ manifest: any, account: any, tenant?: any }} session  app.plusBrowser.loadSession() の結果
 */
async function wirePlusSettingsContract(session) {
  const contract = await loadPlusSettingsContract(session, { origin: location.origin, locale: lang });
  if (!contract) return;
  const { frame } = app;
  try {
    const unregister = registerPlusSettingsContract(contract, {
      session: session.account, tenantId: session.tenant?.id,
      theme: () => pageRoot().dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
      close: frame.close, openExternal: frame.openExternal, signOut: frame.signOut, openSettings: frame.openSettingsPath,
      // ワークスペースの名前やホスト一覧・削除予定が変わった、組織ができた通知。左の列・設定の見出し・ホスト一覧を読み直す。
      // ワークスペースの一覧は、覚えている GET /session から作るので、先にそれを取り直す。取り直せなければ今の一覧のまま
      changed: () => {
        void app.plusBrowser.refreshTenants().then(refreshed => { if (refreshed) refreshWorkspaces(); }, error => console.error(error));
        void app.plusHost?.refreshHosts?.();
      },
      // 表示名を保存できた通知（検査済みの値）。枠の表示を GET /session の読み直しなしで変える。session.account は loadSession() の
      // 結果と同じ物なので、ここを書き換えるとコメントの作者名（web/ui/data/plus-workspace.mjs の identity）も次から新しい名前になる
      profileChanged: displayName => {
        session.account.displayName = displayName;
        frame.profileChanged(displayName);
      },
    });
    // bfcache に入るだけのとき（persisted）は残す。web/client.mjs の pagehide が、ほかの登録を外すのと同じ
    addEventListener('pagehide', event => { if (!event.persisted) unregister(); });
  } catch (error) {
    console.error('Plus settings contract could not be registered', error);
    return;
  }
  const tenants = [session.tenant, ...(session.account.tenants ?? [])].filter(Boolean);
  const start = startupSettingsEntry(frame.settingsContractEntries(), location, tenants);
  if (start && frame.startAtSettings(start.id)) history.replaceState(history.state, '', start.replace);
}
