import { carryItems } from './carry.mjs';
import { desktopBridge, remoteBridge } from '../shell-bridge.mjs';
import { hostUnreadable, storedOperation, storedRead, unreachable } from '../items/screen.mjs';
import { channelHosts, creationGate, hostStatusText } from '../workspace-hosts.mjs';
import { createBotEnablement, createHostBotEnablements } from '../bot-enablement.mjs';
import { mountChannelHistory } from '../conversation-presentation.mjs';
import { t } from '../i18n.mjs';
import { settleForSend } from '../host-router.mjs';
import { HOST_READY } from '../host-connection.mjs';
import { el } from '../dom.mjs';
import { removeChannelDrafts } from './ch-drafts.mjs';
import { createSessionTodo, originTitle } from '../session-todo.mjs';
import { notify } from '../file-actions.mjs';
import { backendLogo } from '../side.mjs';
import { openExternalLink } from '../link-open.mjs';
import { renderAssistantMarkdown } from '../render.mjs';
import { currentWorkspaceId, currentWorkspaceReady, enteringWorkspace, onCurrentWorkspace, workspaceSelected } from '../current-workspace.mjs';
import { holdWorkspaceSwitch } from '../workspace-switch-gate.mjs';
// bot・Channels・ルーティンの画面の入口（docs/specs/host.md）。
// web/client.mjs が持つのはここの setupChannels(host) の 1 つの口だけ。各パッケージは自分のファイルを書き、
// 下の「部品の一覧」へ 1 か所ずつ足す（client.mjs には触らない）。
//
//   setupChannels(host) → { onEvent(ev, replay, sourceHost?), show(view), hide(), sideTabChanged(tab), contextForPanel(anchor), tab, setTab(tab), tabs }
//
//   host（client.mjs が渡す道具の束）:
//     invoke(op, args)              … 操作の一覧（失敗は throw）
//     state                         … client の state（読むだけ。current・sessions・runningIds・waitingIds など）
//     filePreview                   … web/file-preview.mjs の返り。open(ref, element)・openPanel・close・panelOpen
//     permissionCard(ev, into)      … 承認のカードを入れ物へ描く（client.mjs の permissionCard。質問は質問のカード。決着は resolvePermission と同じ）
//     openSession(id, { hostId }?)  … Chats の会話を開く（Chats のタブへ戻す。委譲の子なら依頼元をメインに、子はモーダルで開く）。ほかのホストの面で呼ぶと setupChannels がそのホストを添える
//     openThread(channelId, threadId, { postId }?) … スレッドを開く（postId があれば着いたその投稿へ送って輪を付ける。通知の一覧の飛び先）。setupChannels が足す（部品の openThread へ配る）。呼ぶのは W2（要約の行・「スレッドで返信」）、受けるのは W3
//     openSidebar()                 … 脇を開く（狭い画面は引き出し）
//     showMenu(x, y, items, title)  … 右クリックのメニュー（web/ui/components/Menu.tsx と同じ見え方）
//     renderAssistantMarkdown(text, refs?)・renderPresent(ev, sessionId)  … host の履歴描画
//     side                          … web/side.mjs の返り（Chats の脇。行の描き方・バックエンドのロゴ）
//     todo(o)                       … ToDo の部品（web/session-todo.mjs の createSessionTodo を client.mjs の道具つきで作る）。o = { host, header, entry, narrow, openTask, moreButton? }。スレッドと DM の頭が使う
//     t                             … 訳（'channels:feed.empty' のように名前空間を付ける）
//     items?                        … 保存先のチャンネル・bot・見出しの読み元（web/ui/data/screen-items.mjs の createScreenItems）。使う保存先が無ければ list は null
//
//   部品（part）: { onEvent?(ev, replay): void, show?(view): void, hide?(): void, sideTabChanged?(tab): void, contextForPanel?(anchor): { sessionId, at } | null,
//                  openThread?(channelId, threadId, { postId }?): void }
//     - show(view) … メインに出す面。view = { kind: 'channel' | 'bot' | 'routine', id, threadId?, postId? }（postId = 着いたら送って輪を付ける投稿。通知の一覧の飛び先）
//     - contextForPanel(anchor) … 右パネルの作業場所の基準（そのスレッドの bot の会話）。分からなければ null（Chats と同じ基準へ）
//
//   DOM（web/index.html）: #sideTabs・#tabChats・#tabChannels・#channelsSide・.cs-sec[data-sec]・#channelsView・#channelsBody。
//   スレッドの空間モデル（.deck・#chFeed・#chThread）・投稿・入力欄・bot のページ・ルーティンの編集は、各パッケージが #channelsBody の中に作る。
import { createSideTabs } from './side-tabs.mjs';
import { createFeed } from './feed.mjs';
import { botCallEntry, createConversationCalls } from '../call/conversations.mjs';
import { conversationCallUI } from '../generated/react.mjs';
import { createChannelCall } from '../call/index.mjs';
import { createCallPagesSync } from '../call/pages.mjs';
import { createSidebar } from './sidebar.mjs';
import { createThread } from './thread.mjs';
import { hostAt } from './host-at.mjs';
import { remoteHostDisplay, remoteInfo } from '../remote-shell.mjs';
import { createBotPage as defaultCreateBotPage, createDeleteConfirmation as defaultCreateDeleteConfirmation, openChannelSettings as defaultOpenChannelSettings, createHostMemoryPageOperations, createMemoryPageOperations, createScreenItems, storedPlaces } from '../generated/react.mjs';

/** WS の出来事のうち、この画面が受けるもの（core/protocol.mjs の EVENTS）。ほかの出来事も部品の onEvent には全部届く（permission など） */
export const CHANNEL_EVENTS = new Set([
  'channelsChanged', 'channelPost', 'channelReaction', 'channelThread', 'channelRead', 'botNextActionsChanged', 'botsChanged', 'memoryChanged', 'brainChanged', 'routinesChanged',
]);

import { createRoutineSheet } from './routine-sheet.mjs';
import { normalizeRoutineHost } from './routine-store.mjs';
import { hasNoOwnHost, hostOrOwnOrNull, isHostId, isOtherHost, isOwnHost, ownHostId as localHostId, ownHostIdOrNull } from '../host-ref.mjs';
import { todoWaitShown } from '../work-status.mjs';
import { activityForHost } from '../host-activity.mjs';

/** チャンネルの出来事のうち、開いているチャンネル・スレッドの面（feed・thread）が、そのホストのものだけを受けるもの */
const VIEW_SCOPED_EVENTS = new Set(['channelPost', 'channelReaction', 'channelThread', 'channelRead', 'channelsChanged', 'botsChanged', 'botNextActionsChanged']);

/** 出来事が、見ている面（viewHostId。手元は null）とは別のホストのものか。hostId の無い出来事は手元のもの */
export function isForeignChannelEvent(host, ev, viewHostId) {
  return VIEW_SCOPED_EVENTS.has(ev?.type) && normalizeRoutineHost(host, ev.hostId) !== normalizeRoutineHost(host, viewHostId);
}

export function setupChannels(services, { legacyEvents = true } = {}) {
  const host = { ...services };
  let viewHostId = null;
  // invoke ではない口（watch・シェル・モデル・添付など）も、見ている面のホストへ向ける。
  // スレッドの会話やチャンネルの ID だけではルーターが宛先を決められない
  if (typeof host.forHost === 'function') {
    const bound = host.forHost(() => viewHostId);
    const { invoke: _invoke, invokeOn: _invokeOn, forHost: _forHost, scheduleEnvironment: _scheduleEnvironment, ...routedActions } = bound;
    Object.assign(host, routedActions);
    const scheduleEnvironmentBase = host.scheduleEnvironment;
    if (typeof scheduleEnvironmentBase === 'function') host.scheduleEnvironment = (hostZone, at = viewHostId) => scheduleEnvironmentBase(hostZone, at);
  }
  // 見ている面がほかのホストのチャンネル・bot・ルーティンなら、部品の操作（invoke）はそのホストの口へ送る（U-4-3）。
  // 脇の一覧の読み込みはホストごとに分けるので、元の invoke を host.invokeBase に残す（web/channels/sidebar.mjs）
  const invokeBase = host.invoke;
  const invokeOnBase = typeof host.invokeOn === 'function' ? host.invokeOn : null;
  host.invokeBase = invokeBase;
  // extra: 送り先の接続に渡す外側の欄（状態の操作の workspaceId）。host の口が受けない形（hostConnections の request）には載せない
  const hostRows = () => channelHosts(host);
  const blocked = hostId => host.blockedHost?.(hostOrOwnOrNull(hostId));
  // 共有一覧を再取得している間は全ホストが候補から外れる。指定済みの宛先は一覧が確定してから判定する。
  const pendingDesktop = id => {
    const scope = host.workspace?.();
    return scope && !scope.id && isOtherHost(id) && host.hostConnections?.hostConnection(id)?.kind === 'desktop';
  };
  const unshared = hostId => Boolean(host.workspace?.()?.id) && blocked(hostId);
  const request = (hostId, op, args, extra, options) => {
    if (hostId == null || isOwnHost(hostId)) return invokeBase(op, args, { ...extra, hostId: hostId ?? localHostId() }, options);
    if (invokeOnBase) return invokeOnBase(hostId, op, args, extra, options);
    if (host.hostConnections) return host.hostConnections.hostConnection(hostId).request(op, args, options);
    throw new Error(`No remote transport for host "${hostId}"`);
  };
  host.invokeOn = async (hostId, op, args = {}, extra = {}, options) => {
    // スレッドは保存先の定義で代用できない。一覧が確定するまで本文を要求せず、既存の失敗表示から読み直す。
    if (op === 'channels.read' && args.threadId && pendingDesktop(hostId)) {
      throw Object.assign(new Error(t('app.noReply')), { hostId, workspacePending: true });
    }
    const outside = unshared(hostId);
    const read = unavailable => storedRead(host.items, hostRows, hostId, op, args, unavailable);
    const stored = storedOperation(host.items, hostRows, hostId, op, args) ?? read(outside);
    if (stored) return stored;
    // 定義だけで開いたページからも、下書きなどを未共有の PC に送らない。
    if (outside) throw new Error(t(op === 'channels.get' ? 'channels:bot.hostUnavailable' : 'session.menu.carryUnshared'));
    if (!host.items || (op !== 'channels.get' && op !== 'bots.get')) return request(hostId, op, args, extra, options);
    // ホストが答えれば保存先を待たない。停止中の一覧にない定義は null、操作の口では CHANNEL_NOT_FOUND・BOT_NOT_FOUND。
    // 読めるホストとの通信失敗は隠さない。
    const unknown = error => [error?.code, error?.message].some(code => code === 'CHANNEL_NOT_FOUND' || code === 'BOT_NOT_FOUND');
    let answer, failure;
    try {
      answer = await request(hostId, op, args, extra, options);
      if (answer) return answer;
    } catch (error) {
      if (!unknown(error) && !hostUnreadable(hostRows, hostId)) throw error;
      failure = error;
    }
    // 保存先の一覧が届く前に決めない。届いた後は、聞く前と同じ読み方をもう一度当てる
    await host.storedArrival();
    const held = storedOperation(host.items, hostRows, hostId, op, args) ?? read(!failure || unknown(failure));
    if (held) return held;
    if (failure) throw failure;
    return answer;
  };
  // 保存先の一覧が届くか、届かないと分かる（読めない・使う保存先が無い）まで待つ。印は脇の一覧の「読み込み中」と同じ pending と settled
  host.storedArrival = async () => {
    const items = host.items;
    if (!items || items.current()) return;
    // 調べ終える前は pending も null。調べて、終わりを待つ
    if (!items.pending?.() && items.settled?.() === false) await items.sync();
    const arriving = () => {
      const pending = !signal.aborted && !items.current() && items.pending?.();
      return Boolean(pending) && pending !== 'down';
    };
    if (!arriving()) return;
    await new Promise(resolve => {
      const check = () => {
        if (arriving()) return;
        off();
        signal.removeEventListener('abort', check);
        resolve();
      };
      const off = items.onChange(check);
      signal.addEventListener('abort', check);
    });
  };
  // bot の設定と記憶の自動読み込みは、通常の invoke と同じ第 4 引数に background を渡す。
  host.invoke = (op, args = {}, options, transport = options) => host.invokeOn(viewHostId, op, args, {}, transport);
  // 今見ている面がほかのホストのものなら、そのホストの id（手元なら null）。部品が「手元の索引・手元の状態を読んでよいか」を決めるのに使う
  host.viewHostId = () => viewHostId;
  host.hostName = (hostId) => host.side?.hostName?.(hostId) ?? null;
  // そのホストの稼働状況（hostId を省くと今見ている面）。印の決め方は手元と同じで、渡す材料だけをホストごとに替える
  host.activityForHost = (hostId = viewHostId) => activityForHost(hostId, host.state, host.hostActivity, ownHostIdOrNull());
  // 「bot を使う」の確認は、その操作が書くホストの設定で行う（ほかのホストに作る bot・ルーティン、ほかのホストのチャンネルへの投稿）
  host.botEnablementOn = createHostBotEnablements(host.botEnablement, (hostId, op, args) => host.invokeOn(hostId, op, args),
    { ownHostId: () => (typeof host.ownHostId === 'function' ? host.ownHostId() : host.ownHostId), hostName: (id) => host.hostName(id) });
  // 今の面から移る口。ほかのホストの面なら、行き先にそのホストを添える（添えないと URL の経路で手元の面として開き直し、読み込みが手元へ行く）
  host.navigateHere = (address) => host.navigate(viewHostId && !address?.hostId ? { ...address, hostId: viewHostId } : address);
  // 予定の全件（schedule.json の kind: 'send' と 'post'）。client の schedules の出来事のたびに入れ替わる。スレッドの入力欄の上の行が host.schedules() で読む
  let scheduleEntries = [];
  host.schedules = () => scheduleEntries;
  // ほかのホストの面の会話の行は手元の一覧に無い。行を足してもらう口は、そのホストの行（web/rows/other-rows.mjs の hostRows）を読む
  const ensureListRowsBase = host.ensureListRows;
  if (typeof ensureListRowsBase === 'function') {
    host.ensureListRows = (ids) => {
      const at = viewHostId && !isOwnHost(viewHostId) ? viewHostId : null;
      if (!at) return ensureListRowsBase(ids);
      const missing = (ids ?? []).filter(id => !host.hostRows?.find(at, id));
      if (!missing.length) return Promise.resolve(false);
      return Promise.resolve(host.hostRows?.ensure(at, missing)).then(() => {
        const added = missing.some(id => host.hostRows?.find(at, id));
        if (added) each('sessionRowsLoaded');   // 手元の sessionsRefreshed と違い、届いた知らせの値は捨てずに描き直すだけ
        return added;
      });
    };
  }
  // ToDo（スレッドの頭、bot のページ）: ほかのホストの面なら、読み書き・作った会話を開く先をそのホストにする（呼んだ時の面で決める）
  const todoBase = host.todo;
  if (typeof todoBase === 'function') {
    host.todo = (o) => todoBase({
      ...o,
      hostId: () => (viewHostId && !isOwnHost(viewHostId) ? viewHostId : null),
      invokeOn: (hostId, op, args, extra, options) => host.invokeOn(hostId, op, args, extra, options),
    });
  }
  const controller = new AbortController();
  const { signal } = controller;
  const parts = [];
  parts.push((host.createDeleteConfirmation ?? defaultCreateDeleteConfirmation)(host));
  // 止まったクラウドのチャンネルの設定は、押したのが人の操作なので起こしてよい（送信・作成と同じ settleForSend）。
  // ダイアログはすぐ開き、起きて最新のチャンネルと bot を読み終えるまで骨組み（pending）。起きなければ「ホストが使えない」を出す
  // 設定の画面の読み書き（作業フォルダーの一覧・確かめ・「最近」・bot の動く場所）は、見ている面ではなく設定する行のホストで行う
  const openSettingsDialog = (at, request) => {
    const scoped = hostAt(host, () => at);
    if (scoped.listDirs) scoped.listFolders = scoped.listDirs;
    // 画面が持つ会話の行は自分のホストの分だけ。ほかのホストの「最近」は、そのホストの会話の行を面を開くときに読む（手元の一覧で代わりをしない）
    if (at && !isOwnHost(at)) {
      scoped.recentCwds = () => [];
      if (scoped.listSessions) scoped.loadRecentCwds = async () => host.recentCwds(await scoped.listSessions());
    }
    return defaultOpenChannelSettings({ ...request, host: scoped });
  };
  host.openChannelSettings = async (channel, returnTo) => {
    if (channel?.kind === 'dm') return;   // DM には設定（メモ・通知）が無い。サーバーも DM のメモ・通知は使わない（core/channels/types.mjs の channelMemoOf・channelMuted）
    const at = channel?.hostId ?? ownHostIdOrNull();
    const held = host.items?.list('channel')?.find(c => c.id === channel.id && unreachable(hostRows, at));
    if (held) return openSettingsDialog(at, { channel: { ...held, hostId: at }, bots: host.items.list('bot'), returnTo });
    const connection = at ? host.hostConnections?.hostConnection(at) : null;
    const waking = connection ? settleForSend(connection, { cause: 'channel-settings' }) : null;
    const botsOf = () => host.invokeOn(at, 'bots.list', {});
    if (waking) {
      const pending = Promise.resolve(waking).then(async () => {
        if (connection.state !== HOST_READY) throw new Error(t('channels:bot.hostUnavailable'));
        const [fresh, got] = await Promise.all([host.invokeOn(at, 'channels.get', { channelId: channel.id }), botsOf()]);
        return { channel: { ...fresh, hostId: at }, bots: got?.bots ?? [] };
      });
      return openSettingsDialog(at, { channel, bots: [], returnTo, pending });
    }
    const got = await botsOf();
    return openSettingsDialog(at, { channel, bots: got?.bots ?? [], returnTo });
  };
  // 会話を開く口。ほかのホストの面（bot のページの記憶など）から開くときは、そのホストを添える（添えないと手元の同じ id の会話を開く）
  const openSessionBase = host.openSession;
  if (typeof openSessionBase === 'function') {
    host.openSession = (id, opts = {}) => openSessionBase(id, viewHostId && !isOwnHost(viewHostId) && !opts.hostId ? { ...opts, hostId: viewHostId } : opts);
  }
  // 見ている場所（web/view-address.mjs）。部品が host.noteView で知らせ、Channels の側へ戻ったときに知らせ直せるよう最後の 1 つを持つ
  let lastView = null;
  const noteOuter = host.noteView;
  host.noteView = (view) => { lastView = view; noteOuter?.(view); };
  const sameView = (a, b) => Boolean(a && b) && a.kind === b.kind && a.id === b.id && (a.threadId ?? null) === (b.threadId ?? null) && hostOrOwnOrNull(a.hostId) === hostOrOwnOrNull(b.hostId);
  // 非同期の操作のあと画面を開く部品が、押した時から利用者が動いていないかを確かめる口。Chats へ移っていれば今の場所は無い
  host.currentView = () => tabs.tab === 'channels' && lastView ? { ...lastView } : null;
  host.isCurrentView = (view) => Boolean(view && tabs.tab === 'channels' && sameView(lastView, view));
  // スレッドを開く口。投稿の要約の行・「スレッドで返信」が呼ぶ（部品の openThread(channelId, threadId)。W3 が受ける。受ける部品が無ければ何も起きない）
  // ほかのホストのチャンネルから開くスレッドは、そのホストのもの。hostId を添えないと URL の経路を通って手元の PC で開き、手元に無いチャンネルとして失敗する
  host.openThread ??= (channelId, threadId, { postId, hostId = viewHostId } = {}) => host.navigate({ channelId, threadId, postId, ...(hostId ? { hostId } : {}) });

  // ---- 部品の一覧。1 行 = 1 パッケージ。足すのは自分の行だけ（行の間を空けてあるのは、並列の変更が競合しないため）

  // W1 脇（タブはこの一覧の後で作るので、関数で渡す）
  const sidebar = createSidebar(host, () => tabs);
  parts.push(sidebar);
  host.reloadSidebar = sidebar.reloadSoon;
  // チャンネルの流れの読み元。自分のホストが知っているチャンネルは自分のホストから読み、ほかのホストの分は流れが混ぜる（web/channels/feed-others.mjs）。
  // スレッドの面のホスト（viewHostId）とは別に決まる
  // 住所に指定がなければ読める PC を選ぶ。指定があれば接続を待ち、定義は保存先から読む。
  const channelReader = (channelId, hostId) => {
    if (isOtherHost(hostId)) return hostId;
    const ready = hostRows().filter(h => isHostId(h.id) && h.state === HOST_READY);
    return (ready.find(h => sidebar.hasChannel?.(h.id, channelId)) ?? ready[0])?.id ?? null;
  };
  host.channelHost = (channelId, hostId) => (hasNoOwnHost() ? channelReader(channelId, hostId)
    : isOtherHost(hostId) && (blocked(null) || !sidebar.hasChannel?.(null, channelId)) ? hostId : null);
  // 保存先の定義だけで開いている面か（web/channels/feed.mjs。行は全部のホストの分を並べ、ホストが戻ったら読み直す）
  host.readsStored = hostId => Boolean(host.items?.current()) && (unshared(hostId) || hostUnreadable(hostRows, hostId));

  if (host.callOptions) {
    host.conversationCalls = createChannelCall(host, conversationCallUI, createConversationCalls, sidebar);
    parts.push(host.conversationCalls);
  }


  // C3 終わった通話をページに残す（スレッドの「開く」の行が host.callPages を読むので、スレッドの前に作る）
  host.callPages = createCallPagesSync(host);
  parts.push(host.callPages);

  // W2 チャンネルの流れ
  const feed = createFeed(host);
  parts.push(feed);

  // W3 スレッドと空間モデル（流れの板を #chDeck へ移すので、流れの後に置く）
  const thread = createThread(host);
  parts.push(thread);

  // W4 bot のページ（show({ kind: 'bot', id })。id が 'new' なら作る画面）
  const body = document.getElementById('channelsBody');
  parts.push((host.createBotPage ?? defaultCreateBotPage)(host, body));

  // ルーティンの編集。旧一覧が送るイベントもこの入口につなぐ。
  let beforeRoutine = null;
  const routines = createRoutineSheet(host, {
    onClose: () => beforeRoutine
      ? (legacyEvents ? host.noteView(beforeRoutine) : host.navigate(beforeRoutine))
      : sidebar.openDefault(),
  });
  host.openRoutine = (detail = {}) => {
    const hostId = typeof detail.hostId === 'string' && detail.hostId && !isOwnHost(detail.hostId) ? detail.hostId : null;
    if (detail.routineId) return host.navigate({ kind: 'routine', id: detail.routineId, ...(hostId ? { hostId } : {}) });
    const at = hostId ?? (detail.hostId && isOwnHost(detail.hostId) ? detail.hostId :
      host.workspace?.() && !detail.channelId && !detail.botId ? host.defaultHost?.() : viewHostId);
    return routines.open({ ...detail, ...(at ? { hostId: at } : {}) });
  };
  parts.push(routines);

  const each = (name, ...args) => { for (const part of parts) part[name]?.(...args); };
  // 面を切り替えたら、メインはその面で最後に開いたものへ戻る。bot の面で何も開いていなければ最初の bot の DM か初めての bot の段
  let showing = false;   // show() の中の切り替え（開く先はその show が決める）
  const list = document.getElementById('groups');
  let access;
  let requestedView;
  let tabSwitching = false;
  let keepDrawerFor = null;  // 切り替えのボタンが開く面（次の show がこれなら、狭い画面の脇を閉じずに開く）
  let displayRevision = 0;
  let quietTabChange = false;
  let onScreen = false;   // 本文に何かを出しているか
  const noteEmpty = key => feed.noteEmpty?.(key);   // 画面の部品が無い組み立て（試験）では feed は空
  // 開けない理由は、本文の空の表示に残す（通知は数秒で消える）。本文に何も出していなければ本文に残し、通知は重ねない。出している画面があるとき・チャットの面・確かめの後に何かを開くときは通知する
  function cannotOpen(key) {
    if (tabs.tab !== 'channels' || onScreen || access?.checking) { notify(t(key)); return; }
    noteEmpty(key);
    host.onOpenView?.();
  }
  function cancelRequestedView() {
    requestedView?.resolve(false);
    requestedView = null;
  }
  function hold(on) {
    body.inert = on;
    if (list) list.inert = on;
    if (on) body.setAttribute('aria-busy', 'true');
    else body.removeAttribute('aria-busy');
  }
  // 設定を読めなかったとき（つながっていない・失敗・返事なし）。一覧の押せない状態を解き、読み直す操作を出す。
  // 切れていた間に押したのなら、つながったとき（ready）に自動で読み直す（reconnected）
  let retryOnReady = null;
  let retryOnHosts = null;
  function unreadable(attempt, button, error) {
    if (access !== attempt || tabs.tab !== 'channels') return;
    retryOnReady = button;
    cancelRequestedView();
    hold(false);
    notify(t('channels:feed.loadFailed', { error: error?.message ?? t('app.notConnected') }), {
      label: t('channels:feed.retry'),
      onClick: () => { if (tabs.tab === 'channels') void checkAccess(button); },
    });
  }
  const hostsLoading = status => status?.state === 'idle' || status?.state === 'loading-hosts';
  const hostsLoaded = () => new Promise(resolve => {
    const off = host.plusHost.subscribeStatus(status => { if (!hostsLoading(status)) { off(); resolve(); } });
    signal.addEventListener('abort', off, { once: true });
  });
  async function checkAccess(button) {
    if (!host.botEnablement || access?.checking) return;
    const attempt = access = { checking: true };
    const current = () => access === attempt && tabs.tab === 'channels';
    retryOnReady = null;
    retryOnHosts = null;
    hold(true);
    let answer;
    // ブラウザー版は、Plus のホストの一覧が届くまで聞く相手（自分のホストの有無）が決まらない。届いてから確かめる
    if (hostsLoading(host.plusHost?.status)) await hostsLoaded();
    if (!current()) return;
    const target = requestedView?.target?.hostId ?? host.defaultHost?.();
    const organization = host.workspace?.();
    const stored = host.items?.current() && (!target || unreachable(hostRows, target));
    // 自分のホストが無い画面は、設定を聞く相手がいない。確かめを作成の確定まで延ばし、行き先は開く
    const ownless = hasNoOwnHost();
    if (organization && !stored && !ownless && (!target || host.blockedHost?.(target))) {
      attempt.checking = false;
      retryOnHosts = button;
      cancelRequestedView();
      hold(false);
      // 共有先を読んでいる間は決まっていないだけ。確定しても開く先が無く、何も出していなければ理由を残す
      await host.workspaceHostsSettled?.();
      if (current() && !onScreen) {
        const scope = host.workspace?.();
        noteEmpty(scope?.id && !scope.localShared && !scope.hosts?.length ? 'channels:feed.composer.noSharedHost' : 'channels:bot.hostUnavailable');
      }
      return;
    }
    noteEmpty();
    const enablement = organization && !stored && !ownless ? host.botEnablementOn(target) : host.botEnablement;
    // 停止中の設定確認は作成の確定時まで延ばす。タブを開くだけでは起こさない。
    try { answer = ownless || stored || creationGate(host.hostConnections, host.plusHost?.status, target) === 'wait' ? 'deferred' : await enablement.check(button, current); }
    catch (error) { attempt.checking = false; unreadable(attempt, button, error); return; }
    try {
      if (!current()) return;
      if (answer === 'cancelled') { tabs.set('chats'); return; }
      if (!answer) { unreadable(attempt, button); return; }
      let view = requestedView;
      if (!view && answer === 'enabled') {
        const remembered = host.lastBotView?.() ?? lastView;
        if (await sidebar.validView(remembered)) view = { target: remembered };
        if (!current()) return;
        // 前回の場所をそのまま開くなら、今のワークスペースにあることは validView で確認済み。
        if (view && !requestedView) startupChecked = true;
        view = requestedView ?? view;
        if (!view) lastView = null;
      }
      // 切り替えのボタンが開く面（前に見ていた場所・最初の既定）では、狭い画面の脇を閉じない。人が脇から選んだ行（requestedView）は閉じる
      keepDrawerFor = view && (!requestedView || requestedView.byTab) ? view.target : null;
      requestedView = null;
      hold(false);
      if (view) {
        try {
          const result = await api.show(view.target, view.postId, { refreshDefault: answer === 'enabled' });
          view.resolve?.(result);
        }
        catch (error) { view.reject?.(error); }
      }
      else if (lastView) host.noteView(lastView);
      else await sidebar.openDefault({ refresh: answer === 'enabled', current, onDestination: (destination) => { keepDrawerFor = destination; } });
    } catch {
      // Keep bot actions unavailable until a later selection can read the setting.
    } finally { attempt.checking = false; }
  }
  const tabs = createSideTabs({ signal, initialTab: host.initialTab, onSelect: (tab, button) => {
    if (tab === 'channels') void checkAccess(button);
  }, onChange: (tab) => {
    each('sideTabChanged', tab);
    if (tab === 'chats') {
      noteEmpty();
      displayRevision++;
      keepDrawerFor = null;
      routines.dismiss();
      access = null;
      retryOnReady = null;
      cancelRequestedView();
      hold(false);
      host.noteChats?.({ quiet: quietTabChange });
    } else if (legacyEvents && !host.botEnablement && !showing) {
      if (lastView) host.noteView(lastView);
      else sidebar.openDefault();
    }
  } });
  // 狭い画面で脇を閉じている間の入口（#openSidebar と同じ働き。メインの頭が Channels の見出しに替わっている間だけ見える）
  document.getElementById('chOpenSidebar')?.addEventListener('click', () => host.openSidebar(), { signal });

  host.channelVisible = () => tabs.tab === 'channels' && !signal.aborted;
  const api = {
    carryItems(row) {
      if (!row.thread) return carryItems(host, row);
      if (!row.bot?.botId) return [];
      const channel = host.items?.list('channel')?.find(c => c.id === row.thread.channelId);
      return carryItems(host, { ...row, threadId: row.thread.threadId }, channel ?? { id: row.thread.channelId });
    },
    botCall(at, bot) {
      const entry = botCallEntry(sidebar, host.conversationCalls, at, bot);
      // 組織のクラウドでは、今の画面で音声が使えるときだけ bot の通話ボタンを出す。
      const status = host.plusHost?.status;
      if (entry && status?.tenant?.kind === 'organization' && status.host?.kind === 'cloud' &&
          !host.plusHost.callVoiceSignal &&
          (!at || isOwnHost(at) || at === status.host.id)) return {};
      return entry;
    },
    completionScope: () => thread.completionScope?.() ?? feed.completionScope?.() ?? null,
    /** 右パネル（git・ブラウザー）が向く、見えている bot の会話（開いているスレッドの会話） */
    panelSession: () => (thread.state?.threadId ? thread.panelSession?.() : null) ?? null,
    foregroundChanged: () => each('foregroundChanged'),
    /** 出来事を部品へ渡す。この画面の出来事なら true（client.mjs の onEvent はそこで終わる） */
    onEvent(ev, replay = false, sourceHost) {
      if (signal.aborted) return false;
      if (!replay && (!sourceHost || isOwnHost(sourceHost))) {
        if (ev.type === 'placeChanged') void host.items?.sync();
        if (ev.type === 'plusStatus') void host.items?.accountChanged(ev.status?.uid);
      }
      // 別のホストの出来事（ev.hostId）は、そのホストを見ている面（スレッド・チャンネル）へ渡さない。脇・通話・ルーティンなどは自分でホストを見分ける
      const foreign = isForeignChannelEvent(host, ev, viewHostId);
      for (const part of parts) {
        if (foreign && part === thread) continue;   // 流れはホストの違うスレッドを並べるので、自分で見分ける
        part.onEvent?.(ev, replay, sourceHost);
      }
      if (ev?.type === 'channelsChanged' && ev.removed) removeChannelDrafts(ev.removed, isOtherHost(ev.hostId) ? ev.hostId : null);
      return CHANNEL_EVENTS.has(ev?.type);
    },
    async show(target, postId = null, { refreshDefault = false } = {}) {
      if (signal.aborted) return false;
      // 別ホストへの直接の移動は行き先に、URL を通る移動は第 2 引数に投稿の ID を持つ。表示履歴には残さない。
      let { postId: targetPostId, ...view } = target ?? {};
      postId ??= targetPostId ?? null;
      if (view.id && view.id !== 'new' && view.id !== 'home' && blocked(view.hostId)) {
        // 切り替え直後のリンクや通知は、共有先が確定してから判定する。後の移動を上書きしない。
        const revision = ++displayRevision;
        await host.workspaceHostsSettled?.();
        if (revision !== displayRevision || signal.aborted) return false;
        // 保存先の定義で開けるかは、一覧が届いてから決める（スレッドは保存先から読まないので待たない）
        if (!view.threadId && unshared(view.hostId)) {
          await host.storedArrival();
          if (revision !== displayRevision || signal.aborted) return false;
        }
        if (view.threadId ? blocked(view.hostId) && !pendingDesktop(view.hostId) : unshared(view.hostId)) {
          if (!sidebar.storedView(view)) {
            cannotOpen(view.threadId ? 'session.menu.carryUnshared' : 'channels:bot.hostUnavailable');
            return false;
          }
          view.hostId = sidebar.defaultHost() ?? undefined;
        }
      }
      noteEmpty();
      // 自分のホストにそのチャンネルがあれば、そちらから読む。自分のホストが無い画面では聞かない（宛先が無い）
      if (view.kind === 'channel' && view.id && isOtherHost(view.hostId) && ownHostIdOrNull()) {
        if (!blocked(null) && sidebar.hasChannel?.(null, view.id) === false) {
          const revision = ++displayRevision;
          await sidebar.callChannel(null, view.id);
          if (revision !== displayRevision || signal.aborted) return false;
        }
        if (!view.threadId) view = { ...view, hostId: host.channelHost(view.id, view.hostId) ?? undefined };
      } else if (view.kind === 'channel' && view.id && !view.threadId && hasNoOwnHost()) {
        view = { ...view, hostId: host.channelHost(view.id, view.hostId) ?? undefined };
      }
      // この面がどのホストのものか（部品の invoke の行き先。手元の面は null）
      viewHostId = typeof view?.hostId === 'string' && view.hostId && !isOwnHost(view.hostId) ? view.hostId : null;
      // 一時チャットの流れは無い。前の回のアドレス・古いリンクの 'home' はチャットの面へ
      if (view?.kind === 'channel' && view.id === 'home' && !view.threadId) { viewHostId = null; tabs.set('chats'); return true; }
      if (!view.id && legacyEvents) {
        tabs.set('channels');
        return true;
      }
      if (access && body.inert) {
        cancelRequestedView();
        const { promise, resolve, reject } = Promise.withResolvers();
        requestedView = { target: view, postId, resolve, reject, byTab: tabSwitching };
        return promise;
      }
      if (!view.id) {
        const revision = ++displayRevision;
        tabs.set('channels');
        const destination = await sidebar.defaultView({ refresh: refreshDefault });
        if (revision !== displayRevision || signal.aborted) return false;
        // 住所の無い開き方は「bot の面へ切り替えた」。その既定の面を開くだけなので、狭い画面の脇は開いたままにする
        if (destination) keepDrawerFor = destination;
        // 自分のホストが無い画面は、PC がつながるまで一覧が空。届いてから既定の面を開く（待たせないと、空のまま残る）
        else if (hasNoOwnHost()) void sidebar.openDefault({ current: () => revision === displayRevision && tabs.tab === 'channels', onDestination: (opened) => { keepDrawerFor = opened; } });
        return destination ? api.show(destination) : true;
      }
      const keepDrawer = sameView(keepDrawerFor, view);
      keepDrawerFor = null;
      if (!keepDrawer) host.onOpenView?.();
      const revision = ++displayRevision;
      showing = true;
      try { tabs.set('channels'); } finally { showing = false; }
      if (view.kind === 'routine') {
        if (lastView?.kind !== 'routine') beforeRoutine = lastView;
        host.noteView(view);
        await routines.open({ routineId: view.id, ...(typeof view.hostId === 'string' && view.hostId ? { hostId: view.hostId } : {}) });
        return revision === displayRevision && !signal.aborted ? view : false;
      }
      routines.dismiss();
      onScreen = true;
      const pending = parts.map(part => part.show?.(part === feed && postId && !view.threadId ? { ...view, postId } : view));
      if (!postId || view.threadId) host.noteView(view);
      await Promise.all(pending);
      const current = () => revision === displayRevision && !signal.aborted;
      if (!current()) return false;
      if (view.threadId) {
        const loading = thread.openThread(view.id, view.threadId, postId);
        const detail = { channelId: view.id, threadId: view.threadId };
        if (legacyEvents) document.dispatchEvent(new CustomEvent('channels:openthread', { detail }));
        await loading;
        if (current()) host.noteView(view);   // 読み込みで bot の会話が分かった。右パネルのブラウザーの対象を確定させる
        if (current() && postId) await thread.revealPost(postId, current);
        if (current()) host.onThreadDisplayed?.(detail);
      } else if (postId) {
        host.noteView(view);
        const found = await feed.revealPost(postId, current);
        if (found && current()) return api.show({ ...view, ...found }, postId);
      }
      return current() ? view : false;
    },
    hide() { viewHostId = null; onScreen = false; each('hide'); tabs.set('chats'); },
    sideTabChanged(tab) { if (tab === 'chats') viewHostId = null; each('sideTabChanged', tab); },
    /** 接続先の登録が変わった（アカウント・互換の接続先。web/client.mjs が一覧を取り直せる状態にしてから呼ぶ。bot のページの行。web/ui/channels/BotPage.tsx） */
    connChanged() { each('connChanged'); },
    /** 予定（schedule.json）が動いた（スレッドへの返信の予定の行。web/channels/thread.mjs） */
    schedulesChanged(entries) {
      if (Array.isArray(entries)) scheduleEntries = entries;
      each('schedulesChanged');
    },
    /** 会話の一覧（state.sessions）が新しくなった（スレッドの文脈メーター・使用量の札を読み直す） */
    sessionsRefreshed() { each('sessionsRefreshed'); },
    /** 走っている・待っている会話の集合が動いた（チャンネルの画面の印を、脇の行と同時に描き直す。web/channels/feed.mjs） */
    workChanged() { each('workChanged'); },
    /** ホストの一覧の元が新しくなった（state.work の適用後・Plus の一覧。web/channels/sidebar.mjs が id の集まりを比べる） */
    hostsChanged() {
      each('hostsChanged');
      if (retryOnHosts && tabs.tab === 'channels' && host.defaultHost?.()) void checkAccess(retryOnHosts);
    },
    /** ほかのホストのエージェントの一覧が届いた（bot のページ。web/host-agents.mjs） */
    hostAgentsChanged() { each('hostAgentsChanged'); },
    /** WS が戻った（スレッドの ToDo などを読み直す。web/channels/thread.mjs・feed.mjs） */
    reconnected() {
      void host.items?.sync();
      each('reconnected');
      // つながっていない間に押して読めなかった bot の面は、つながったときに読み直す
      const button = retryOnReady;
      retryOnReady = null;
      if (button && tabs.tab === 'channels') void checkAccess(button);
    },
    hostOffline(hostId) {
      if (hostId === viewHostId) each('hostOffline');
    },
    /** ほかのホストがつながった: 止まっていて読めなかった面を読み直す */
    hostReady(hostId) {
      if (hostId === viewHostId) each('hostReady');
      // 自分のホストが無い画面で、読み元が無いまま開いているチャンネルは、戻った PC を読み元にして開き直す。開いている脇は閉じない
      else if (hasNoOwnHost() && tabs.tab === 'channels' && lastView?.kind === 'channel' && !lastView.threadId && !viewHostId) {
        const view = { ...lastView, hostId };
        keepDrawerFor = view;
        void api.show(view);
      }
    },
    /** 脇のルーティンの見出しを開く（閉じたレールの時計から。web/channels/sidebar.mjs） */
    openRoutines() { each('openRoutines'); },
    openRoutine: detail => host.openRoutine(detail),
    openChannelSettings: (channel, returnTo) => host.openChannelSettings(channel, returnTo),
    deleteChannel: (channel, opener) => host.deleteChannel(channel, opener),
    toggleArchiveChannel: channel => host.invokeOn(channel?.hostId, 'channels.archive', { channelId: channel.id, on: !channel.archivedAt }),
    /** 右パネルの作業場所の基準。Channels の中の要素でなければ null */
    contextForPanel(anchor) {
      if (!anchor?.closest?.('#channelsView')) return null;
      // hostId: 面のホスト（手元は自分のホストの ID）。画像の拡大・保存が、そのホストの口から読む（web/host-media.mjs）
      const hostId = hostOrOwnOrNull(viewHostId);
      for (const part of parts) { const ctx = part.contextForPanel?.(anchor); if (ctx) return { ...ctx, hostId }; }
      return { sessionId: null, at: undefined, hostId };
    },
    /** 右パネルのファイルの「会話で使う」の入れ先（そのファイルを開いたスレッドの返信欄）。開いていなければ null */
    threadInput(origin) {
      for (const part of parts) { const give = part.inputFor?.(origin); if (give) return give; }
      return null;
    },
    /** 表示中のチャンネルのホスト。画像の取得と在席の通知で同じ宛先を使う。 */
    currentHostId: () => viewHostId ?? ownHostIdOrNull(),
    get tab() { return tabs.tab; },
    setTab(tab, { quiet = false, button } = {}) {
      quietTabChange = quiet;
      try { tabs.set(tab); } finally { quietTabChange = false; }
      if (button && tab === 'channels') {
        // 切り替えのボタンを押した直後の同じ呼び出しの中で届く show は、ボタンが開く面（脇から選んだ行ではない）
        tabSwitching = true;
        queueMicrotask(() => { tabSwitching = false; });
        void checkAccess(button);
      }
    },
    tabs,
    dispose() {
      controller.abort();
      displayRevision++;
      access = null;
      cancelRequestedView();
      hold(false);
      each('hide');
      each('dispose');
      host.items?.close();
    },
  };
  /** 保存先の読み元。調べ直すのは一覧の行と同じ時（web/session-list-sync.mjs） */
  api.items = host.items ?? null;
  if (host.items) {
    const off = host.plusHost?.subscribeStatus?.(() => { void host.items.sync(); });
    if (off) signal.addEventListener('abort', off);
    let itemsReady = Boolean(host.items.current());
    host.items.onChange(() => {
      // 止まったまま読み込んだチャンネルは、保存先の写しが届く前に読んで失敗する。届いた時に読み直す
      const ready = Boolean(host.items.current());
      if (ready && !itemsReady && hasNoOwnHost()) feed.hostReady();
      itemsReady = ready;
      if (retryOnHosts && tabs.tab === 'channels' && host.items.current()) void checkAccess(retryOnHosts);
    });
  }
  if (legacyEvents) {
    document.addEventListener('channels:show', event => host.navigate(event.detail), { signal });
    document.addEventListener('channels:routine', event => host.openRoutine(event.detail), { signal });
  }
  // 前のワークスペースで開いたもの（bot のページ・チャンネル・スレッド・ルーティンの編集）を、面に関係なく閉じ、最後の場所の記憶
  // （lastView・app.lastChannelAddress・pleiad-view・pleiad-bot-view）を消す。面は替えない（チャットの面の会話は web/client-wire/session.mjs が替える）
  function closeWorkspaceViews() {
    displayRevision++;
    cancelRequestedView();
    keepDrawerFor = null;
    beforeRoutine = null;
    lastView = null;
    host.forgetViews?.();
    routines.dismiss();
    viewHostId = null;
    onScreen = false;
    noteEmpty();
    each('hide');
    thread.forgetWorkspace?.();
    feed.forgetChannel?.();
  }
  // bot の面にいれば、新しいワークスペースの一番上（脇の既定の行: 最初の bot の DM・最初のチャンネル）を開く。
  // 新しい一覧を読み終えてから決める（読み込み中の一覧は前のワークスペースのもの）。読めなければ何も開かない（前のものを開かない）
  async function openWorkspaceTop(workspaceId) {
    const revision = displayRevision;
    const current = () => !signal.aborted && revision === displayRevision && tabs.tab === 'channels';
    if (!current() || access?.checking) return;   // 設定を確かめている途中なら、その確かめが記憶の消えた後の既定を開く
    if (workspaceId && (!await workspaceSelected(workspaceId) || !current())) return;
    if (!await sidebar.loadFresh?.()) return;
    await sidebar.openDefault({ current });
  }
  let lastSwitchId = 0;
  document.addEventListener?.('pleiad:workspace-switched', async (event) => {
    // 切り替えた窓には、自分の答えとサーバーが全員へ送る知らせの両方が届く。番号で 2 回目を捨てる（web/client-wire/session.mjs と同じ）
    const switchId = event?.detail?.switchId;
    if (typeof switchId === 'number') {
      if (switchId <= lastSwitchId) return;
      lastSwitchId = switchId;
    }
    // 一覧・ルーティン・開き直しが終わるまで、前のワークスペースの画面を帯で覆っておく（web/workspace-switch-gate.mjs）
    const release = holdWorkspaceSwitch('channels', event?.detail?.workspaceId);
    try {
      closeWorkspaceViews();
      const routinesReloaded = sidebar.forgetWorkspace?.();
      // 通知などから別のワークスペースのチャンネル・スレッドを開くための切り替え（web/current-workspace.mjs の enterWorkspace）なら、
      // 一番上は開かない。開いた先は、切り替えの後に呼んだ側が開く（ここで開くと、その後の開いた先と取り合う）
      const id = event?.detail?.workspaceId;
      if (!enteringWorkspace(id)) await openWorkspaceTop(id);
      await routinesReloaded;
    } finally {
      release();
    }
  }, { signal });
  // 再読み込みで最初に開いた場所（覚えていた場所・URL）が、今のワークスペースのものでなければ閉じて一番上を開く。
  // 開いた後に確かめる（確かめる間の文言は出さない）。人がほかへ動いていれば何もしない
  let startupChecked = false;
  async function checkStartupView(view) {
    const belongs = await sidebar.belongsToWorkspace?.(view);
    if (belongs !== false || signal.aborted || !host.isCurrentView(view)) return;
    closeWorkspaceViews();
    await openWorkspaceTop();
  }
  const noteStartup = host.noteView;
  host.noteView = (view) => {
    noteStartup(view);
    if (startupChecked || !view?.id) return;
    startupChecked = true;
    // 選択や保存先が未確定の間は、空の一覧で起動時の所属確認を済ませない。
    const check = () => {
      if (!offWorkspace || !currentWorkspaceReady() || host.items?.pending?.() === 'loading') return;
      stop();
      if (!signal.aborted && host.isCurrentView(view)) void checkStartupView(view);
    };
    let offWorkspace = onCurrentWorkspace(check);
    const offItems = host.items?.onChange(check);
    function stop() {
      offWorkspace?.();
      offWorkspace = null;
      offItems?.();
      signal.removeEventListener('abort', stop);
    }
    signal.addEventListener('abort', stop);
    check();
  };
  return api;
}

export function mountClientChannels(ports) {
  const {
    openTocSheet, createTocRowsPresentation, createBotFolders, createBotIdentity,
    createBotOnboarding, createChannelPosts, createComposerNotices,
    createRoutingCandidateUsage, openRoutineDialog, createBotPage, createDeleteConfirmation, createThreadComposer,
    mountTodoControls, mountTodoRow,
    createTodoMenu, mountTodoCanvas, mountTodoTabs, mountTodoPage, mountTodoEdges,
    mountTodoMap, mountTodoStack,
    transport, $, sessionStore, initialNativeRoute, nativeNavigation,
    voiceUi, channelActions, renderOutbox, narrowView, setDrawer, state,
    filePreview, side, whenOnline, traceWaitingDraw, questionCard,
    permissionCard, watchingNow, noteNativeAddress, renderSessions, usageSource,
    agentRows, rowAgent, cwdOptions, openMemorySettings, runtime, plusHost,
    connChoices, capsOf, claudeAccounts, agentAccounts, openAgentConns, reloadBackends, loginMemory,
    watchSessions, backgroundItems, channelTaskListeners, openWork, linkDelegateCard,
    channelRoots, paintDelegateCards, setSidebar, conversationSupport, labelOf,
    commandMsg, showMenu, closeMenu, showChannelMenu, showMessageSource, historyPresent,
    hostConnections, ownHostId, hostStateOf, desktop, workspace, desktopHosts, workspaceHostsSettled, defaultHost, blockedHost, defaultBackend, hostActivity, hostAgents,
  } = ports;

  const homeDirs = new Map();   // ほかのホストの id → 最後に分かったホーム
  let chatsRepainted = false;
  // 画面に出ている会話の行を一覧に足す（一覧を閉じて一部だけ読んでいる間。web/session-list-sync.mjs の createListRowsEnsure）。足したら true
  // 手元のチャンネルから補う会話は、一覧の外でルーターがまだ宛先を知らないものも手元のホストに頼む。
  const ensureListRows = (ids) => ports.ensureListRows?.(ids, ownHostIdOrNull()) ?? Promise.resolve(false);
  const botEnablement = createBotEnablement((op, args, options) => transport.request('invoke', { op, args }, options));
  const hostMemoryOps = new Map();   // ほかのホストの記憶の整理の口。画面が読み直しを繰り返さないよう、ホストごとに同じものを渡す
  // bot・Channels・ルーティンの画面（web/channels/index.mjs。docs/specs/host.md）。client.mjs が持つのはこの 1 つの口だけ
  const channelHistory = mountChannelHistory($('channelsView'));
  addEventListener('pagehide', event => { if (!event.persisted) channelHistory.dispose(); });
  // 図・画像・ツールの結果の画像は、見ている面のホストから読む（ほかのホストのチャンネル。web/host-media.mjs）。ほかの描き方は channelHistory のまま
  let mediaHost = () => ownHostIdOrNull();
  const channelProjection = Object.assign(Object.create(channelHistory), {
    present: (event, deferred) => channelHistory.present({ ...event, mediaHost: mediaHost() }, deferred),
    toolImage: (target, props, deferred) => channelHistory.toolImage(target, { ...props, mediaHost: mediaHost() }, deferred),
  });
  // 保存先のチャンネル・bot・見出し。届いたら Chats の一覧の見出しも描き直す（脇の bot の面は自分で受ける）
  const bridge = desktopBridge(globalThis);
  const items = createScreenItems({
    account: plusHost ? () => plusHost.rowStore?.key : undefined,
    hostId: plusHost ? undefined : () => ownHostIdOrNull() ?? remoteBridge(globalThis)?.hostId,
    status: plusHost ? undefined : () => transport.request('invoke', { op: 'place.status', args: {} }),
    mobile: Boolean(remoteBridge(globalThis)?.rows),
    places: target => storedPlaces({ desktop: bridge, plusHost, target, mobile: remoteBridge(globalThis) }),
    workspaceId: currentWorkspaceId,
    storage: (() => { try { return globalThis.localStorage ?? null; } catch { return null; } })(),
  });
  // 行は、保存先が分かった時（読み元が無い時も）と、替わった時に読み直す
  const sourceNow = () => (items.settled() ? items.sourceKey() : undefined);
  let previous = sourceNow();
  items.onChange(() => {
    const key = sourceNow();
    if (previous !== key) {
      previous = key;
      void ports.otherRows?.()?.sync();
    }
    renderSessions();
  });
  const channelsUi = setupChannels({
    items,
    openTocSheet, createTocRowsPresentation, renderOutbox,
    botEnablement, listFolders: sessionStore.listFolders, createBotFolders, createBotIdentity, createBotOnboarding, createChannelPosts, createComposerNotices, createRoutingCandidateUsage, openRoutineDialog, createBotPage, createDeleteConfirmation, createThreadComposer, initialTab: initialNativeRoute?.area,
    conversationOnly: () => runtime.conversationOnly,
    // スレッドの頭のブラウザーの入口を出してよいか（そのホストが右の欄 browserUnify を返しているか。web/channels/thread.mjs の paintBrowser）
    browserAvailable: (hostId) => ports.browserAvailable?.(hostId) ?? false,
    localHost: () => ({ id: ownHostIdOrNull(), name: remoteHostDisplay(remoteBridge(window), runtime.hostName) }),
    // そのホストのホーム（READY の homeDir）。null と自分のホストはこの画面の接続先。
    // ほかのホストは、切れて READY が無い間（つなぎ直している間も）は、前に分かった値を使う
    homeDirOf: (hostId) => {
      if (!hostId || isOwnHost(hostId)) return runtime.homeDir ?? '';
      const home = hostConnections?.hostConnection(hostId)?.ready?.homeDir;
      if (home) homeDirs.set(hostId, home);
      return homeDirs.get(hostId) ?? '';
    },
    remoteHosts: () => state.work?.remoteHosts ?? null,
    plusHost,
    noteSessionHost: ports.noteSessionHost,
    plusHosts: () => plusHost?.status?.hosts ?? desktopHosts?.() ?? null,
    // ほかのホストの一覧・操作（U-4-3）。hostStateOf は既に張ってある口の状態（web/sidebar-search.mjs の searchHostList と同じ）
    hostConnections, ownHostId: () => ownHostId?.() ?? '', hostStateOf, desktop: () => Boolean(desktop?.()),
    // 作る入口の初期値（脇の絞り込みを引き継ぐ。web/new-item-defaults.mjs）
    workspace, workspaceHostsSettled, defaultHost: () => defaultHost ? defaultHost() : ownHostIdOrNull(), blockedHost: (id) => Boolean(blockedHost?.(id)), defaultBackend: () => defaultBackend?.() ?? null,
    readOffline: (hostId, reads) => ports.readOffline?.(hostId, reads) ?? false, otherRows: () => ports.otherRows?.(),
    /** 止まっているほかのホストの中身を読めなかった時の文。ほかの失敗なら null */
    offlineText(error) {
      if (!error?.hostId || !isOtherHost(error.hostId)) return null;
      const reason = hostConnections?.offlineReasonOf?.(error.hostId);
      if (error.state !== 'offline' && !(error.state === 'connecting' && reason)) return null;
      return hostStatusText('offline', { host: side.hostName(error.hostId), reason });
    },
    lastBotView: () => ports.lastChannelAddress, navigate: (address) => nativeNavigation.open(address),
    // 終わった通話のページ（web/call/pages.mjs）。「開く」の行がこの PC のページを開く。Plus のブラウザーでは写さない
    openPage: (pageId) => ports.openPage?.(pageId), plusBrowser: () => Boolean(ports.plusBrowser),
    // ワークスペースを切り替えた: bot の面の最後の場所の記憶を消す（web/view-address.mjs の forgetChannelViews）
    forgetViews: () => ports.forgetChannelViews?.(),
    voice: voiceUi,
    ...channelActions,
    onOpenView: () => { if (narrowView.matches) setDrawer(false); },
    state, hostActivity, hostAgents, filePreview, side, t, callOptions: ports.callOptions,
    mountCommentTray: ports.mountCommentTray, previewComments: ports.previewComments,
    whenOnline,              // 切れている間、つながり直すのを待つ（入力欄の添付の断片の送り手。web/attach-upload.mjs）
    // 添付の画像を大きく見る（会話と同じライトボックス）。ほかのホストの面の画像は、そのホストの口から読む（web/host-media.mjs）
    openImage: (src, caption, path, origin, hostId = channelsUi.currentHostId()) => ports.openLightbox(src, caption, path, origin, { hostId: hostOrOwnOrNull(hostId) }),
    traceWaitingDraw: (ev, node) => traceWaitingDraw(ev, node, 'thread'),
    // スレッドを開いて最新が見えるまでの印（web/history-open.mjs）。呼ぶときに読む（会話だけの窓では null）
    recordHistoryOpen: () => ports.recordHistoryOpen,
    permissionCard: (ev, into) => (ev.kind === 'question' ? questionCard(ev, into) : permissionCard(ev, into)),   // 質問も同じ口（bot の質問）
    openSession: (id, { hostId } = {}) => nativeNavigation.open({ sessionId: id, ...(hostId && !isOwnHost(hostId) ? { hostId } : {}) }),
    ensureListRows,
    completionPresenceChanged: () => queueMicrotask(() => ports.channelPresence.report()),
    isForeground: watchingNow,
    // 見ている場所が替わった（Channels の面・スレッドの開閉）・Chats の側へ戻った
    noteView: (view) => {
      noteNativeAddress(view);
      queueMicrotask(() => ports.channelPresence.report());
      renderSessions();
    },
    quota: (backend) => usageSource.load(backend),
    composerUsage: ({ chip, column, onVisibility }) => {
      const pop = el('div', 'pop usage-pop');
      pop.id = chip.id.replace(/Chip$/, 'Pop'); pop.setAttribute('role', 'dialog'); pop.hidden = true;
      return ports.setupComposerUsage({ chip, pop, column, onVisibility, hideWithoutBackend: true });
    },
    usageOf: (backend) => usageSource.get(backend),
    agentView: (id) => { const b = state.backends.find((x) => x.id === id); return b ? agentRows.condensed(rowAgent(b)) : null; },
    recentCwds: (rows) => cwdOptions(rows),   // チャンネルの設定の作業フォルダーの「最近」（入力欄の作業フォルダーと同じ一覧。rows はほかのホストの会話の行）
    onUsage: (fn) => usageSource.onResult(fn),
    openSharing: ports.plusBrowser || remoteBridge(globalThis) ? undefined : () => ports.settingsConnection.openSettings('remote', ['share']),
    openReplySettings: () => ports.settingsConnection.openSettings('voice', ['reply'], { hostId: mediaHost() }),
    openUsage: () => { void ports.settingsConnection.openSettings('connections', ['usage'], { hostId: mediaHost() }); },
    // bot の記憶欄の「自動整理: …」から、全 bot 共通の設定（設定 › 一般）へ
    openMemory: () => openMemorySettings(mediaHost()),
    // bot のページの記憶の欄（その bot があるホスト全体の整理）。手元の bot は memoryOps、ほかのホストの bot は memoryOpsFor
    memoryOps: createMemoryPageOperations({ request: (op, args) => transport.request(op, args), subscribe: transport.subscribe }, botEnablement),
    memoryOpsFor: (hostId) => {
      if (!hostMemoryOps.has(hostId)) hostMemoryOps.set(hostId,
        createHostMemoryPageOperations(() => hostConnections.hostConnection(hostId), createBotEnablement,
          () => hostConnections.hostReasonIfOpen?.(hostId)));
      return hostMemoryOps.get(hostId);
    },
    scheduleEnvironment: (hostZone = runtime.hostTimeZone, hostId = null) => channelActions.scheduleEnvironment(hostZone, hostId),
    // bot のページの接続先の行（入力欄と同じ部品。登録が変わったら connChanged で知らせる）
    conn: connChoices,
    // ログイン切れで止まった返事の行（web/channels/login-expired.mjs）: その接続先のログインが切れているか・ログインし直しを開く・やめる
    accountExpired: (backend, account) => {
      try {
        const kind = capsOf(backend)?.accounts;
        if (kind === 'token' && account) return Boolean(claudeAccounts.list().find((a) => a.id === account)?.usageExpired);
        if (!account) return Boolean(state.auth?.get?.(backend)?.expired);
      } catch { /* 分からなければ切れていない扱い（［やり直す］を出す） */ }
      return false;
    },
    accountLogin: (backend, account) => {
      const kind = capsOf(backend)?.accounts;
      // 登録したアカウントは 設定 › 接続先 のカードの今の手順（claude.ai にログインし直す）を開く
      if (kind === 'token' && account) return claudeAccounts.open({ usageLogin: account });
      // CLI のログインは、設定の CLI のログインのカードの［ログインし直す］と同じ authLogin を回す
      return ports.authLogin?.({ id: backend }, { fromRow: true });
    },
    accountLoginCancel: (backend, account) => {
      const kind = capsOf(backend)?.accounts;
      if (kind === 'token' && account) {
        if (claudeAccounts.state?.flow?.id === account) claudeAccounts.cancelFlow?.();
        return;
      }
      ports.cancelAuthLogin?.(backend);
    },
    openRoutingAccount: (backend, account) => capsOf(backend).accounts === 'token' ? claudeAccounts.open({ focus: account })
      : capsOf(backend).accounts ? agentAccounts.open(backend, { focus: account }) : null,
    openRoutingConnections: (backend) => openAgentConns(backend),
    // 候補の選び方を開くたびに、エージェントの一覧も読み直す（最初の 1 回だけだと、後からできた変化が見えない）
    reloadRoutingAgents: () => reloadBackends?.() ?? null,
    // bot のページの記憶の整理の［ログイン］。元の MemorySettings と同じくログインを始め、設定の案内を開く（remote の窓では authLogin が始めない）
    loginMemory: (backend) => loginMemory?.(backend),
    // Chats の面へ切り替えるとき、side.setFace が render の代わりに呼ぶ（一覧を 1 回だけ描く）
    // 一覧のデータは Channels の面にいる間も side.render が受けている。違うのは選んでいる行だけなので、
    // 一覧を組み直す（renderSessions）代わりに選んでいる会話だけ替えて、今の一覧をこの面に出す
    repaintChats: (shownId) => {
      chatsRepainted = true;
      if (!ports.listLoaded.sessions || shownId === undefined) { renderSessions(); return true; }
      side.selectCurrent(state.current, ports.conversationHostId?.());
      return false;
    },
    noteChats: ({ quiet }) => {
      if (!quiet) {
        const hostId = ports.conversationHostId?.();
        noteNativeAddress(state.current ? { sessionId: state.current, ...(isOtherHost(hostId) ? { hostId } : {}) } : { channelId: 'home' });
        queueMicrotask(() => ports.channelPresence.report());
      }
      void Promise.resolve(ports.prepareInitialChat?.()).catch(() => {});
      if (chatsRepainted) chatsRepainted = false;   // setFace が描いた直後（同じ切り替え）は描き直さない
      else renderSessions();
    },
    // 委譲の子の様子（スレッドの入口・作業ログの委譲カード）。Chats と同じ部品を使う
    background: {
      watch: (ids, hostId) => watchSessions(ids, { hostId }),
      items: (scope) => backgroundItems(scope),
      subscribe: (fn) => { channelTaskListeners.add(fn); return () => channelTaskListeners.delete(fn); },
      open: (scope, key) => openWork(key, scope),
      link: (card, input, result, ctx) => linkDelegateCard(card, input, result, ctx),
      mount: (root, scope) => { channelRoots.set(root, scope); },
      paint: () => paintDelegateCards(),
    },
    openSidebar: () => setSidebar(true),
    // ToDo（スレッド・DM の頭。web/channels/thread.mjs・feed.mjs）: Chats の会話と同じ部品を、頭・面・入口だけ替えて作る。道具は後から読む（この下の定義より先に呼ばれるので、関数で包む）
    // o.hostId() … ほかのホストの面ならそのホストの id（手元なら null）。o.invokeOn(hostId, op, args) … そのホストへ送る口（setupChannels が足す）
    todo: (o) => {
      const remoteHost = () => o.hostId?.() ?? null;
      const inst = createSessionTodo({
        mountControls: mountTodoControls, mountRow: mountTodoRow, createMenu: createTodoMenu, mountCanvas: mountTodoCanvas, mountTabs: mountTodoTabs, mountPage: mountTodoPage, mountEdges: mountTodoEdges, mountMap: mountTodoMap, mountStack: mountTodoStack,
        // 作った会話（ページの「作った会話」・bot の行の「スレッド名 ↗」）: bot のスレッドの会話はそのスレッドへ、それ以外は Chats の会話を開く
        // 一覧を閉じて一部だけ読んでいる間は、行が無いと bot のスレッドの会話を Chats で開いてしまうので、先に行を足してもらう
        // ほかのホストの面では、手元の一覧（行・名前）を読まず、そのホストの会話として開く
        openSession: async (sessionId) => {
          const at = remoteHost();
          if (at) {
            // そのホストの行で bot のスレッドの会話かを見る（手元の一覧は引かない）
            await ports.hostRows?.ensure(at, [sessionId]);
            const remoteBot = ports.hostRows?.find(at, sessionId)?.bot;
            return nativeNavigation.open(remoteBot?.channelId
              ? { channelId: remoteBot.channelId, hostId: at, ...(remoteBot.threadId ? { threadId: remoteBot.threadId } : {}) }
              : { sessionId, hostId: at });
          }
          if (!state.sessions?.some(s => s.id === sessionId)) await ensureListRows([sessionId]);
          const bot = state.sessions?.find(s => s.id === sessionId)?.bot;
          return nativeNavigation.open(bot?.channelId ? { channelId: bot.channelId, ...(bot.threadId ? { threadId: bot.threadId } : {}) } : { sessionId });
        },
        waitMark: sessionId => todoWaitShown(activityForHost(remoteHost(), state, hostActivity, ownHostIdOrNull()), sessionId),
        sessionTitle: (sessionId) => originTitle(remoteHost() ? { sessions: ports.hostRows?.rows(remoteHost()) } : state, sessionId),
        ensureRows: (ids) => (remoteHost() ? Promise.resolve(ports.hostRows?.ensure(remoteHost(), ids)).then(() => false) : ensureListRows(ids)),
        ...o,
        invoke: (op, args, options) => o.invokeOn(remoteHost(), op, args, {}, options),
        login: conversationSupport.plusLogin, notify, labelOf, logo: (backend) => backendLogo(backend, ''),
        // 要素の無い呼び出しは Chats の今の会話に落ちるので、右クリックのメニューと同じく ToDo が開いている会話を渡す
        openLink: (link) => (link.kind === 'url' ? openExternalLink(link.url) : filePreview.open({ path: link.path, line: null }, null, { sessionId: inst.sessionId() ?? undefined })),
        linkMenu: (x, y, link, missing) => filePreview.menu(x, y, { path: link.path, kind: link.kind === 'dir' ? 'directory' : 'file', sessionId: inst.sessionId(), missing }),
      });
      return inst;
    },
    // スレッドの `!` の行（宛先の bot の会話のシェル）。Chats の行と同じ部品で、出力・終わりは shellHistory が描き直す
    shellRow: (m) => commandMsg(m),
    showMenu: (x, y, items, title, opts) => showMenu(x, y, items, title, opts),
    closeMenu: () => closeMenu?.(),
    showChannelMenu,
    showMessageSource,
    showSidebarMenu: (x, y, items, title, opts) => ports.showSidebarMenu(x, y, items, title, opts?.opener, opts?.onClose),
    renderAssistantMarkdown, renderPresent: (event, sessionId, hostId) => historyPresent(event, false, sessionId, channelProjection, hostId), projectTool: channelProjection,
  }, { legacyEvents: false });
  mediaHost = channelsUi.currentHostId;
  void items.sync();

  return {
    botEnablement, channelsUi,
  };
}
