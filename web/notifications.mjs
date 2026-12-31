// Live completions only: replayed history must never produce desktop alerts.
import { desktopBridge } from './shell-bridge.mjs';
import { isHostId, isOtherHost, ownHostIdOrNull } from './host-ref.mjs';
import { t } from './i18n.mjs';
import { savedTitle } from './saved-text.mjs';
import { approvalApps, approvalNotice } from './computer-use.mjs';
import { approvalChange, changeNotice } from './setting-change.mjs';
import { channelNoticeAddress, channelNoticeId } from './view-address.mjs';
import { notify } from './file-actions.mjs';
import { enterWorkspace } from './current-workspace.mjs';
import { createCallAttention } from './call/attention.mjs';
import { createCallPip } from './call/pip.mjs';
import { storedWorkspace } from './workspace-key.mjs';

/** 人に見せない bot の会話（夜の整理・心拍。core/channels/types.mjs の HIDDEN_BOT_KINDS と同じ） */
const HIDDEN_BOT_KINDS = new Set(['learner', 'pulse']);

/** 押すと設定を開く通知の行き先（デスクトップ版の通知の押下で、会話の id の代わりに届く） */
const SETTINGS_TARGET = 'settings:';

function incomingText(ring) {
  const title = t('channels:call.v2.incoming.title', { name: ring.from.name });
  const body = ring.label ? t('channels:call.v2.incoming.started', { place: ring.label })
    : t('channels:call.v2.incoming.startedPlain');
  return { title, body };
}

function notifyDesktop(bridge, hostId, ring, expiresAt, uid) {
  const { ringId, callId, from, label } = ring;
  bridge.update(hostId, { kind: 'callRing', ringId, callId, fromName: from.name, label, expiresAt }, {
    ...incomingText(ring),
    decline: t('channels:call.v2.incoming.decline'),
    accept: t('channels:call.v2.incoming.accept'),
  }, uid);
  return { close: () => bridge.update(hostId, { kind: 'callClose', ringId }, undefined, uid) };
}

// 着信からは通知の許可を尋ねない。応答は元のタブで本人が選ぶ。
function notifyIncomingCall(host, ring, tag) {
  if (host.Notification?.permission !== 'granted') return null;
  const { title, body } = incomingText(ring);
  try {
    const notice = new host.Notification(title, { body, tag });
    notice.onclick = () => { notice.close(); host.focus(); };
    return notice;
  } catch { return null; } // 通知の生成を許さないブラウザーでも前面のカードは残す
}

const RING_INTERVAL_MS = 2500;
function ringTone(host) {
  let audio;
  try {
    audio = new host.AudioContext();
    const play = () => {
      if (audio.state !== 'running') return;
      const start = audio.currentTime;
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.frequency.setValueAtTime(523, start);
      tone.frequency.setValueAtTime(659, start + 0.16);
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.06, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.55);
      tone.connect(gain).connect(audio.destination);
      tone.start();
      tone.stop(start + 0.56);
    };
    void audio.resume().then(play).catch(() => {});
    const timer = host.setInterval(play, RING_INTERVAL_MS);
    return () => { host.clearInterval(timer); void audio.close().catch(() => {}); };
  } catch { return () => {}; }
}

/**
 * この PC の通知（デスクトップ版の OS 通知・ブラウザーの Notification）。
 * settings は設定 › 通知 › この PC（{ done, reply, failed }。切った種類は出さない）、
 * isViewing(sessionId) はその会話を今見ているか（見ている間は出さない）、
 * isFocused() は Pleiad の窓を見て操作しているか（承認の窓が目の前に出るので、端末の追加の通知は出さない。
 * デスクトップ版では使わない: 裏で起動した窓でも hasFocus が true になるので、本体が OS の前面の窓で決める）、
 * openSettings(page) は設定のそのページを開く
 */
export function createCompletionNotifications({ host = window, openSession, openSettings, openInbox, hostName, settings = () => ({ done: true, reply: true, failed: true }),
  isViewing = () => false, isFocused = () => false, managedLifecycle = false, hostId = null }) {
  const seen = new Map();
  const seenReplies = new Set();
  const loginSeen = new Set();   // OS の通知を出したログイン切れ（`<行き先>:<切れた時刻>`。ログインし直すまで出し直さない）
  let requested = false, disposed = false;
  // hostId: 複数のホストの画面で、この通知を出すホストの id（無ければ今のホスト）。通知に載せ、押したときの行き先にも渡す
  const openTarget = (id, targetHost = hostId) => disposed ? undefined
    : String(id).startsWith(SETTINGS_TARGET) && openSettings ? openSettings(String(id).slice(SETTINGS_TARGET.length), targetHost)
      : targetHost ? openSession(id, { hostId: targetHost }) : openSession(id);
  const release = managedLifecycle ? null : desktopBridge(host)?.onNotificationClick?.((id, clickedHost) => {
    // 古い通知は発生元を持たない。同じ番号の手元の会話を開かず、ベルで選び直す。
    if (!disposed && openInbox && id !== `${SETTINGS_TARGET}updates` && !isHostId(clickedHost)) return void openInbox();
    void openTarget(id, clickedHost || hostId);
  });
  const show = (shown, source = hostId) => {
    if (disposed) return;
    const name = isOtherHost(source) && hostName?.(source);
    const notice = source ? { ...shown, hostId: source, body: name ? `${name} / ${shown.body}` : shown.body } : shown;
    try {
      if (desktopBridge(host)?.notifyCompletion) {
        Promise.resolve(desktopBridge(host).notifyCompletion(notice)).catch(() => {});
      } else if (host.Notification?.permission === 'granted') {
        const notification = new host.Notification(notice.title, { body: notice.body,
          tag: notice.kind === 'reply' || notice.kind === 'device' ? `ply:${notice.kind}:${notice.noticeId}` : `ply:${notice.collapse ?? notice.sessionId}` });
        notification.onclick = () => { notification.close(); if (!disposed) { host.focus(); void openTarget(notice.sessionId, source); } };
      }
    } catch { /* Unsupported OS / denied permission must not affect the conversation. */ }
  };
  const body = title => String(title ? savedTitle(title) : t('notify.untitled')).slice(0, 200);
  return {
    openTarget,
    dispose() { disposed = true; if (typeof release === 'function') release(); seen.clear(); seenReplies.clear(); },
    requestPermission() {
      if (desktopBridge(host) || requested || host.Notification?.permission !== 'default') return;
      requested = true;
      try { Promise.resolve(host.Notification.requestPermission()).catch(() => {}); } catch {}
    },
    /**
     * 接続先のログインが切れて返事が止まった（サーバーの loginExpired イベント）。止まったものがあるときだけ、接続先ごとに 1 回出す。
     * 切り替えて続けられたとき（stopped が無い）は出さない（受信箱の 1 行だけ）。押すと 設定 › 接続先 のその接続先のカードが開く。
     * ログインし直すまで（同じ出来事の間）は出し直さない
     */
    loginExpired(event, replay = false, source = hostId) {
      if (replay || event.type !== 'loginExpired') return;
      const login = event.login;
      if (!login || typeof login.backend !== 'string' || !login.backend) return;
      const id = `${SETTINGS_TARGET}conn:${login.backend}:${login.account ?? ''}`;
      const at = Number.isFinite(login.at) ? login.at : 0;
      const key = JSON.stringify([source, id, at]);
      if (login.reloggedIn) { loginSeen.delete(key); return; }
      if (!(login.stopped > 0) || !settings().failed) return;
      if (loginSeen.has(key)) return;
      loginSeen.add(key);
      show({ kind: 'failed', sessionId: id, completedAt: at || Date.now(),
        title: t(login.verification ? 'inbox.line.loginExpired.verificationTitle' : 'inbox.line.loginExpired.title', { name: login.name || '' }), body: t('inbox.line.loginExpired.stopped', { count: login.stopped }) }, source);
    },
    completed(event, session, replay = false, source = hostId) {
      if (replay || event.type !== 'completionReady'
          || !event.sessionId || !Number.isFinite(event.completedAt)) return;
      if (session?.delegation) return;
      // bot の会話（server が completionReady の bot に種類を載せる。一覧にまだ無い会話もあるので、event を先に見る）。
      // スレッド・DM・ルーティンの実行の正常完了には、投稿が残ったときだけサーバーが投稿の行き先を添える（無ければ出さない）。
      const bot = event.bot ?? session?.bot?.kind ?? null;
      const failed = event.outcome === 'error';
      const { channelId, threadId, title } = event.channelPost ?? {};
      const botPlace = session?.bot?.channelId ? channelNoticeId({ channelId: session.bot.channelId, threadId: session.bot.threadId }) : null;
      const scope = channelNoticeId({ channelId, threadId }) ?? botPlace ?? event.sessionId;
      // quiet = チャンネルの通知を切った・ルーティンの notify で止めた実行の知らせ（core/routines/notice.mjs）
      if (event.quiet || HIDDEN_BOT_KINDS.has(bot) || (bot && !failed && !channelId)) return;
      const key = JSON.stringify([source, scope]);
      if (event.completedAt <= (seen.get(key) ?? 0)) return;
      seen.set(key, event.completedAt);
      // 失敗（outcome: error）は完了と別の種類。見ている間・切った種類は出さない（出さなかった分も、後から出し直さない）
      if (!(failed ? settings().failed : settings().done) || isViewing(scope, source)) return;
      const reply = !failed && typeof event.channelPost?.excerpt === 'string' && event.channelPost.actor?.name;
      const notice = { sessionId: channelNoticeId(event.channelPost) ?? botPlace ?? event.sessionId, completedAt: event.completedAt, ...(failed ? { kind: 'failed' } : {}),
        ...(reply ? { collapse: scope } : {}),
        title: reply ? t('inbox.line.reply', { name: event.channelPost.actor.name, excerpt: event.channelPost.excerpt }) : failed ? t('notify.failed') : t('notify.completed'),
        body: body(title || session?.title) };
      show(notice, source);
    },
    waiting(event, session, replay = false, source = hostId) {
      if (replay || event.type !== 'permission' || !event.notifyReply || !event.id || !event.sessionId) return;
      const key = JSON.stringify([source, event.id]);
      if (seenReplies.has(key)) return;
      seenReplies.add(key);
      const botPlace = session?.bot?.channelId ? channelNoticeId({ channelId: session.bot.channelId, threadId: session.bot.threadId }) : null;
      if (!settings().reply || isViewing(botPlace ?? event.sessionId, source)) return;
      // コンピューターの操作のアプリの承認は、誰が何の許可を待っているかを見出しに出す（本文は会話の題）
      const computer = event.computerApp ? approvalApps(event.computerApp) : null;
      const change = event.settingChange ? approvalChange(event.settingChange) : null;
      show({ kind: 'reply', noticeId: event.id, sessionId: botPlace ?? event.sessionId,
        title: computer ? approvalNotice(computer) : change ? changeNotice(change) : t('notify.waitingReply'), body: body(session?.title || event.conversationTitle) }, source);
    },
    /**
     * 新しい端末が承認を待っている（remotePairing の request）。ホストの画面だけが呼ぶ。
     * あなた待ちの一つなので「返事待ち」の設定に従う。押すと 設定 › リモート（承認の窓もそこに出ている）
     */
    deviceWaiting(request) {
      if (!request?.id || seenReplies.has(`device:${request.id}`)) return;
      seenReplies.add(`device:${request.id}`);
      if (!settings().reply || (!desktopBridge(host)?.notifyCompletion && isFocused())) return;
      const name = String(request.name || t('settings.remote.devices.unnamed')).slice(0, 100);
      show({ kind: 'device', noticeId: request.id, sessionId: `${SETTINGS_TARGET}remote`, title: t('notify.deviceWaiting'), body: t('notify.deviceBody', { name }) }, hostId ?? (openInbox ? ownHostIdOrNull() : null));
    },
  };
}

/** Open a notification through the owning conversation, channel or settings surface. */
export function createNotificationNavigation({ openSession, jumpToMessage, openSessionMessage = null, openChannel, openSettings, closeDrawer, resolveSession = () => null, ensureSession = () => null, openFailed = () => {}, enterWorkspaceOf = async () => true }) {
  let active = null;
  let disposed = false;
  /**
   * ensureSession(id) は、手元の一覧にその会話の行が無いとき（一覧を閉じている間の小さい一覧）に行を頼む Promise を返す（要らなければ null）。
   * 届いてから行き先（bot の会話ならスレッド）を決め直す
   */
  function open(value, { listed = false, ...options } = {}) {
    if (!value || disposed) return Promise.resolve(false);
    // 通知のクリックはホストを第 2 引数に、通知からの起動は sessionId と一緒に渡す。
    let target = typeof value === 'string'
      ? value.startsWith(SETTINGS_TARGET) ? { settings: value.slice(SETTINGS_TARGET.length) } : { sessionId: value }
      : value;
    const hostId = target.hostId ?? options.hostId;
    if (!target.channelId && target.sessionId) target = channelNoticeAddress(target.sessionId) ?? target;
    if (hostId && !target.hostId) target = { ...target, hostId };
    if (!target.settings && !target.channelId && target.sessionId) {
      // ほかのホストの会話も、そのホストの行で bot のスレッドかを見る（hostId を添える）
      const at = isOtherHost(target.hostId) ? target.hostId : null;
      const place = resolveSession(target.sessionId, at);
      const asking = !place && !listed ? ensureSession(target.sessionId, at) : null;
      if (asking) return Promise.resolve(asking).then(() => open(value, { ...options, listed: true }));
      if (place?.channelId) target = { ...target, ...place };
      else if (place?.bot) {
        openFailed();
        return Promise.resolve(false);
      }
    }
    if (!target.settings && !target.channelId && !target.sessionId) return Promise.resolve(false);
    const key = JSON.stringify([target.hostId ?? null, target.settings, target.channelId, target.threadId, target.postId, target.sessionId, target.uuid]);
    if (active?.key === key) return active.promise;
    const visit = { key, promise: null };
    active = visit;
    const isCurrent = () => visit === active;
    visit.promise = (async () => {
      if (!options.keepDrawer) closeDrawer();
      if (target.settings) {
        const opened = await openSettings(target.settings, hostId);
        if (opened === false && isCurrent()) openFailed();
        return opened;
      }
      if (target.channelId && target.channelId !== 'home') {
        // 別のワークスペースのチャンネル・スレッド（通知はどの所の分も届く）は、その所へ切り替えてから開く。
        // 開いたまま返信・リアクション・既読にしても、サーバーの安全網（refuseOutsideHumanWrite）に断られないように
        if (!await enterWorkspaceOf(target)) {
          if (isCurrent()) openFailed();
          return false;
        }
        if (!isCurrent()) return false;
        const openedChannel = await openChannel(target);
        if (!openedChannel && isCurrent()) openFailed();
        return openedChannel;
      }
      if (target.uuid && openSessionMessage) return openSessionMessage(target);
      const sessionOpts = { ...options, ...(target.hostId ? { hostId: target.hostId } : {}), isCurrent };
      const opened = await openSession(target.sessionId, sessionOpts);
      if (!opened || !isCurrent()) return false;
      if (target.uuid) await jumpToMessage(target.uuid, { sessionId: target.sessionId, isCurrent });
      return isCurrent();
    })().finally(() => { if (active === visit) active = null; });
    return visit.promise;
  }
  return { open, dispose() { disposed = true; active = null; } };
}

/**
 * デスクトップ版（plyDesktop.windowFront を持つ窓）の、Pleiad の窓が OS で前面にあるか。
 * main の windowInFront（desktop/notifications.cjs）と同じ基準で、前面が変わるたびに main から届く。
 * ブラウザー版・スマホのアプリは windowFront が無いので null（画面の可視だけで決める今までの判定のまま）
 */
export function desktopFront(host = window) {
  const front = desktopBridge(host)?.windowFront;
  if (typeof front?.get !== 'function') return null;
  try { return front.get() === true; } catch { return true; }
}

/**
 * ネイティブの面（Chats / Channels）のどちらが実際に出ているか。
 * 設定・ページなど全面を覆う面では body.settings / body.app-area-open が付き、Channels の面そのものは
 * body.channels でだけ出る（web/channels-side.css）。右パネルや狭い画面の脇の引き出しが main を覆うかは、
 * 覆う側の状態を mainCovered で受け取る（web/file-preview.mjs・web/sidebar-drawer.mjs）。
 */
export function visibleNativeArea(doc = document, fallbackTab = 'chats', mainCovered = () => false) {
  const classes = doc.body?.classList;
  if (!classes) return fallbackTab === 'channels' ? 'channels' : 'chats';
  if (classes.contains('settings') || classes.contains('app-area-open') || mainCovered() === true) return null;
  return classes.contains('channels') ? 'channels' : 'chats';
}

export function createClientCompletionNotifications(ports) {
  // この PC の通知（設定 › 通知 › この PC）。切った種類と、いま見ている会話は出さない
  // スマホのアプリの殻が背面に回っている間は、画面が可視でも見ていない（殻が plyremote:stop / plyremote:start を投げる）
  // デスクトップ版は、窓が OS の前面にあるときだけ見ている（別のアプリの裏・別のモニター・最小化は見ていない）
  const doc = ports.document ?? document, host = ports.host ?? window;
  const watchingNow = () => !ports.shellStopped && doc.visibilityState === 'visible' && desktopFront(host) !== false;
  /**
   * 今 Chats の面に出している会話（state.current）。Chats の面そのものが出ているときだけ返す
   * （state.current は、Channels・ページ・設定などへ移っても最後に開いたチャットのまま残るため）
   */
  const nativeArea = () => visibleNativeArea(doc, ports.channelsUi?.tab, ports.mainCovered ?? (() => false));
  const viewingChat = () => nativeArea() === 'chats' ? ports.state.current : null;
  /** Channels の面が出ているときだけ、開いているスレッド・フィードの範囲を返す */
  const viewingChannelScope = () => {
    if (nativeArea() !== 'channels') return null;
    return ports.channelsUi?.completionScope?.() ?? null;
  };
  const openNotificationTarget = (target, options) => ports.notificationNavigation.open(target, options);
  const completionNotifications = createCompletionNotifications({ host, openSession: openNotificationTarget, openInbox: ports.openInbox, hostName: ports.hostName,
    // 子の会話は、モーダルで開いている間も「見ている」（ホストへ伝える在席の 2 つ目の置き場 modalPresence と同じ会話）
    settings: () => ports.notifyPc, isViewing: (id, source) => watchingNow() && (
      (viewingChat() === id && (!source || source === ports.currentHost?.()))
      || (ports.modalWatchId() === id && (!source || source === ports.modalHost?.()))
      || (channelNoticeId(viewingChannelScope() ?? undefined) === id && (!source || source === ports.channelsUi?.currentHostId?.()))
    ), isFocused: () => watchingNow() && doc.hasFocus() });

  return {
    watchingNow, viewingChat, viewingChannelScope, openNotificationTarget, completionNotifications,
    // 通話の入口を組み立てるときだけ購読を始める。前面の判定は通常の通知とそろえる。
    createAttention: options => createCallAttention({
      host, front: watchingNow, notify: notifyIncomingCall, notifyDesktop, sound: ringTone, ...options,
    }),
    createPip: options => createCallPip({ host, ...options }),
  };
}

export function createNotificationEvents(ports) {
  const { completionNotifications, inbox, mobile, settings } = ports;
  const sessionFor = (event, source) => ports.conversationRows?.find(event.sessionId, source ?? '');
  // 一覧を閉じている間（小さい一覧）に行がまだ無い会話は、行を頼んでから知らせる（子の完了を出さない・bot の会話はスレッドを行き先にする・題を出すため）
  const withSession = (event, source, fn) => {
    const session = sessionFor(event, source);
    if (session || !ports.ensureListRows) { fn(session); return; }
    void ports.ensureListRows([event.sessionId], source).then(() => fn(sessionFor(event, source)));
  };
  return {
    inboxChanged(event, replay = false, source) {
      // ToDo の人の返事待ち（あなた待ちの行と一緒にそろう）は、脇の「回答待ち」と頭の ◆ へ渡す
      if (event.type === 'todoWaits') { ports.applyTodoWaits(event); return true; }
      // 接続先のログインが切れて返事が止まった（OS の通知。受信箱はサーバーの行を読む）
      if (event.type === 'loginExpired') { completionNotifications.loginExpired(event, replay, source); return true; }
      if (event.type !== 'notificationsChanged') return false;
      inbox().onEvent(event);
      // 開いた待ちの一覧（入力欄の上の「あなた待ち」・脇の ◆ の元）も読み直す
      ports.openWaits?.()?.onEvent();
      return true;
    },
    completion(event, replay, source) {
      if (event.type === 'notifyStatus') return true;
      if (event.type !== 'completionReady') return false;
      withSession(event, source, session => completionNotifications.completed(event, session, replay, source));
      // 隠れた bot の作業は、スマホの通知案内を出すための完了として数えない。
      if (event.outcome !== 'error' && !event.bot) void mobile().completed(replay);
      return true;
    },
    permission(event, replay, source) {
      if (event.type !== 'permission') return false;
      withSession(event, source, session => completionNotifications.waiting(event, session, replay, source));
      return true;
    },
    reconnected() {
      settings().refresh();
      inbox().reconnected();
      void ports.openWaits?.()?.reconnected();
    },
  };
}

export function mountNotificationNavigation(ports) {
  const {
    openConversation, nativeNavigation, narrowView, setDrawer, $,
  } = ports;

  /**
   * 通知の一覧の行を押した（web/notification-inbox.mjs）。行き先は見ている場所のアドレス（web/view-address.mjs）の go が開く:
   * 会話なら Chats の会話（発言 uuid があればその発言へ送って輪を付ける）、チャンネルなら channels:show（スレッド・投稿まで。着いた投稿は
   * web/channels/thread.mjs・feed.mjs が輪を付ける）
   */
  const notificationNavigation = createNotificationNavigation({
    openSession: (id, options) => openConversation(id, options),
    openSessionMessage: target => nativeNavigation.open(target),
    openChannel: target => nativeNavigation.open(target),
    closeDrawer: () => { if (narrowView.matches) setDrawer(false); },
    resolveSession: (id, hostId) => {
      const bot = ports.conversationRows.find(id, hostId ?? '')?.bot;
      if (!bot) return null;
      return bot.channelId ? { channelId: bot.channelId, ...(bot.threadId ? { threadId: bot.threadId } : {}) } : { bot: true };
    },
    ensureSession: (id, hostId) => {
      if (ports.conversationRows.find(id, hostId ?? '')) return null;
      if (hostId) return ports.hostRows?.ensure(hostId, [id]) ?? null;
      return ports.ensureListRows?.([id]) ?? null;
    },
    openFailed: ports.openFailed ?? (() => notify(t('notify.openFailed'))),
    // 通知元でチャンネルの持ち主を確かめる。照会できないときは従来どおり開き、書き込みの可否は送信先が判定する。
    enterWorkspaceOf: async target => {
      let channel;
      try {
        channel = await ports.requestHost('invoke', { hostId: target.hostId ?? ownHostIdOrNull() ?? undefined, op: 'channels.get', args: { channelId: target.channelId } });
      } catch { return true; }
      if (!channel || channel.home) return true;
      return enterWorkspace(storedWorkspace(channel.workspaceId));
    },
    openSettings: openNotificationSettings,
  });
  function openNotificationSettings(page, hostId) {
    if (typeof page !== 'string' || (hostId != null && !isHostId(hostId))) return false;
    // 設定は省略すると直前の PC を引き継ぐ。手元の行にも宛先を付ける。
    const destination = hostId ?? (ports.hostState ? ownHostIdOrNull() : null);
    // ほかの PC で開けるのは接続先と許可した端末。同期などは手元専用。
    if (isOtherHost(hostId)) {
      if (ports.hostState?.(hostId) !== 'ready') return false;
      if (page === 'remote') return ports.settingsConnection.openSettings('remote', ['allow'], { hostId });
      if (!page.startsWith('conn:')) return false;
    }
    // 同期の通知（鍵を待つ PC の承認など）は 設定 › データの保存先を開く（前の版が残した 'plus' の行も同じページへ）
    if (page === 'sync' || page === 'plus') {
      if ($('onboardingDialog').open) $('onboardingDialog').close();
      return ports.settingsConnection.openSettings('data', [], { hostId: destination });
    }
    // 接続先のログイン切れの通知（target.settings が 'conn:<backend>:<account>'）: 設定 › 接続先 のその接続先のカードを開く
    if (page.startsWith('conn:')) {
      const [backend, ...rest] = page.slice('conn:'.length).split(':');
      if (!backend) return false;
      const account = rest.join(':');
      if (ports.openConnection) return ports.openConnection(backend, account);
      if ($('onboardingDialog').open) $('onboardingDialog').close();
      return ports.settingsConnection.openSettings('connections', ['agents', backend, ...(account ? ['account', account] : [])],
        { hostId: destination });
    }
    // 端末の承認待ち（'remote'）は 設定 › リモート接続、整理が止まった知らせ（'memory'）は 設定 › 一般
    if (ports.hostState && destination) return ports.settingsConnection.openSettings(page, [], { hostId: destination });
    return ports.onboarding.open(page);
  }
  // 会話の「未確認」から操作の権限を開く（ToolLog.tsx）
  document.addEventListener('pleiad-open-settings', e => {
    if (e.detail?.page) ports.onboarding.open(e.detail.page);
  });

  return { notificationNavigation };
}
