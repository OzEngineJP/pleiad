// 入口（web/client.mjs）が呼ぶ複数ホストの配線: ホストごとの口（hostConnections）・ルーター（hostRouter）・
// 手元以外のホストからのイベント受信（onRemoteHostMessage）・会話の鍵の解決（resolveConversationTarget）。
import { desktopBridge } from '../shell-bridge.mjs';
import { collectWindowDrafts } from '../window-drafts.mjs';
import { takeChannelDrafts } from '../channels/ch-drafts.mjs';
import { createTransport } from '../transport.mjs';
import { createHostConnections, resolveConversation } from '../host-connection.mjs';
import { createDesktopHostConnection } from '../desktop-host-transport.mjs';
import { noticeOf } from '../plus-host-link.mjs';
import { createHostRouter } from '../host-router.mjs';
import { hostIdOf, noHost, setOwnHostSource } from '../host-ref.mjs';
import { installHostMedia } from '../host-media.mjs';
import { hostStatusText } from '../workspace-hosts.mjs';
import { t } from '../i18n.mjs';
import { savedEvent } from '../saved-text.mjs';
import { remoteEventPolicy } from './remote-events.mjs';
import { escText } from '../client-format.mjs';
import { app } from '../client-app.mjs';
import { createStoppedCloudAccess, stoppedCloudPath } from '../stopped-cloud-read.mjs';
import { currentWorkspaceId } from '../current-workspace.mjs';
import { createWindowSessionWatch } from '../panel-windows.mjs';
import { createHostActivity, activityForHost } from '../host-activity.mjs';

// 中断の返事を失った後の読み直しが、口の返事待ちのまま残らない上限
const RUNNING_REREAD_TIMEOUT_MS = 10_000;

/**
 * つないだ直後に、その口で開いている会話（main の枠）を宣言する。そのホストの会話を開いていなければ空（''）で宣言し、
 * 全部の会話の流れ（文字の書きかけ）を受けないようにする（core/server.mjs の watchDeclared）。会話を開けば loadSession の watch が上書きする
 */
function declareMainWatch(hostId, send) {
  const router = app.hostRouter;
  const sessionId = router ? (router.matchesCurrent(hostId, router.currentSessionId) ? router.currentSessionId : '') : app.state?.current || '';
  send('watchSession', { sessionId }).catch(() => {});
  app.taskIndex.reconnect(hostId);
}

export function wireHosts({ protocolVersion }) {
  // ほかのホストの稼働状況は hostId × 会話で持つ（手元の state に混ぜない）。行の印は描き直しの際にこの写しを渡す
  app.hostActivity = createHostActivity();
  app.currentActivity = (id = app.hostRouter?.currentHostId) => activityForHost(id, app.state, app.hostActivity, ownHostId());
  app.hostActivity.subscribe((hostId, change) => {
    if (change === 'schedules' || change === 'drop') {
      app.channelsUi?.schedulesChanged?.();
      if (app.schedules && app.hostRouter?.currentHostId === hostId) app.chatOutbox.paintOutbox();
      app.workComposer?.paintOutbox();
    }
    if (change !== 'panel') app.side?.remoteActivityChanged?.(hostId);
    if (app.channelsUi?.currentHostId?.() === hostId) app.channelsUi.workChanged();
    if (app.hostRouter?.currentHostId === hostId) {
      app.syncWorkEntry?.();
      app.sessionTodo?.paintMark?.();
      app.syncRunState?.();
      app.activity?.sync?.();
    }
    if (app.$?.('workDialog')?.open) app.renderBackground?.();
  });
  let workspace = 0;
  document.addEventListener?.('pleiad:workspace-switched', () => {
    workspace++;
    app.hostActivity.clear();
  });
  // 画面が最初につないだホスト（この画面を配ったホスト）の実 ID。接続の hello（ready フレームの hostId）で分かる。
  // Plus のブラウザーは土台のクラウドのホストの ID。分からない間は空（宛先を手元へ倒さず NO_HOST で失敗する）
  function ownHostId() {
    return app.transport?.helloHostId || (app.plusHost ? app.plusHost.status?.host?.id : app.runtime?.hostCaps?.hostId) || '';
  }
  app.localRequestHost = app.requestHost;
  // PC 版のプレビューの窓のタブの会話も、手元の口が見ている会話に数えてもらう（サーバーの windows の枠。窓の頼みは手元の口から届く）
  const windowWatch = createWindowSessionWatch({ bridge: desktopBridge(window)?.previewWindows,
    // 別ホストのページのタブの会話は、そのホストの口へ（手元の口に宣言しない。開いていない口を、宣言のためには開かない）
    declare: (sessionIds, hostId) => {
      if (hostId && !app.hostConnections?.openHosts?.().includes(hostId)) throw noHost('window sessions');
      return hostId
        ? app.hostConnections.hostConnection(hostId).command('watchSession', { slot: 'windows', sessionIds })
        : app.transport.request('watchSession', { slot: 'windows', sessionIds });
    } });
  // 手元の口の ready。入口（web/client.mjs の onHostMessage）より先に購読するので、起動の会話の読み込み（loadSession の watch）より前に届く。
  // ワークスペースの切り替えでつなぎ直したときも届く（入口の復帰は右パネルのつなぎ直しを飛ばすので、枠の宣言はここで毎回する）
  app.transport.subscribe?.(frame => {
    if (frame.kind !== 'ready' || frame.protocolVersion !== protocolVersion) return;
    declareMainWatch(ownHostId(), (command, args) => app.transport.request(command, args));
    windowWatch.reconnected();
  });
  const canSendToRemoteHost = hostId => (command, args) => app.approvals.isReady(hostId)
    || command !== 'resolvePermission' && (command !== 'invoke' || args.op !== 'secrets.answerRequest');
  let noticeHost = null;
  function clearNotice() {
    if (noticeHost) app.connStatus?.setHostNotice(null);
    noticeHost = null;
  }
  if (desktopBridge(window)?.hostConnections) app.resetDesktopHosts = () => {
    clearNotice();
    for (const id of app.hostConnections.openHosts()) {
      if (id !== ownHostId()) app.hostConnections.closeHost(id);
    }
  };
  const desktopHostBridge = desktopBridge(window)?.hostConnections ? {
    create: hostId => createDesktopHostConnection(hostId, {
      onWakeFailure(reason) {
        const notice = noticeOf({ state: 'cloud-unavailable', reason });
        if (notice?.action !== 'start') return;
        noticeHost = hostId;
        app.connStatus?.setHostNotice({ ...notice, run: () => {
          clearNotice();
          void app.hostConnections.hostConnection(hostId).wake('notice').catch(() => {});
        } });
      },
      isCloud: () => isCloudHost(hostId),
      bridge: desktopBridge(window).hostConnections, createTransport,
      message: key => t(`app.${key}`), canSend: canSendToRemoteHost(hostId), protocolVersion,
    }),
  } : null;

  app.ownHostId = ownHostId;
  setOwnHostSource(ownHostId, () => Boolean(app.plusHost?.status?.freshCloud || app.plusHost?.status?.readOnly));
  // 止まったクラウドの読み取り。ブラウザーは Plus の窓口を直接読み、PC 版は手元のサーバー経由で同じ API を読む
  const stoppedRead = createStoppedCloudAccess({
    scope: () => app.plusHost?.status?.tenant?.id ?? currentWorkspaceId() ?? '',
    onRunning: hostId => { void Promise.resolve(app.hostConnections.hostConnection(hostId).retry()).catch(() => {}); },
    // PC 版で別のクラウドの保存値を読むのは、設定の宛先に選んだときだけ。
    savedSettings: hostId => Boolean(app.plusHost || app.settingsConnection?.target().hostId === hostId),
    async read(hostId, kind, params, signal) {
      const browserRow = (app.plusHost?.status?.hosts ?? app.mainControls?.plusHosts?.() ?? []).find(host => host?.id === hostId);
      const desktopRow = app.state?.work?.remoteHosts?.[hostId];
      const shared = browserRow?.mine === false || desktopRow?.mine === false;
      const tenantId = app.plusHost?.status?.tenant?.id ?? currentWorkspaceId();
      if (app.plusHost) {
        if (!tenantId) throw new Error('stopped-read tenant is not ready');
        const res = await fetch('/session' + stoppedCloudPath({ tenantId, hostId: shared ? hostId : null, kind, params }), { cache: 'no-store', credentials: 'same-origin', signal });
        const body = await res.json().catch(() => null);
        if (body && typeof body === 'object' && typeof body.state === 'string') return body;
        throw new Error(`stopped-read failed (${res.status})`);
      }
      return app.localRequestHost('plusCloudStoppedRead', { tenantId, hostId: shared ? hostId : null, kind, params });
    },
  });
  const isCloudHost = hostId => app.state?.work?.remoteHosts?.[hostId]?.cloud === true
    || app.mainControls?.plusHosts?.()?.some(h => h.id === hostId && h.kind === 'cloud') === true;
  /**
   * 受信箱・あなた待ちが、手元のほかに読むホスト: 今つながっている（ready）ホストの全部（ほかの PC もクラウドも）。
   * そのホストで起きた bot の完了・@ の知らせ・承認待ちは、そのホストの受信箱にある。つながっていない口は読まない
   * （数えない。止まったクラウドも起こさない）
   */
  app.notificationHosts = () => (app.hostConnections?.openHosts?.() ?? [])
    .filter(id => id && id !== ownHostId() && app.hostConnections.hostConnection(id).state === 'ready');
  app.hostConnections = createHostConnections({
    localHostId: ownHostId, local: app.transport, plus: app.plusHost ?? null, desktop: desktopHostBridge,
    // デスクトップの口がクラウドかは、main が一覧に付けた印で分かる（止まったクラウドは送るときに起こす）
    isCloudHost,
    stoppedRead,
    onOpen(hostId, connection) {
      if (connection.kind === 'own' || connection.kind === 'base') return;
      let prevState = null;
      // 接続済みの口だけを使う。切断前の返事や、より新しい通知に追い越された返事は捨てる。
      let epoch = 0, waits = 0, schedules = 0, running = 0;
      const refreshWaits = () => {
        const ticket = ++waits, opened = epoch, scope = workspace;
        connection.request('notifications.waits').then(result => {
          if (scope === workspace && epoch === opened && waits === ticket) app.hostActivity.setOpenWaits(hostId, result.items);
        }).catch(() => {});
      };
      connection.onState(state => {
        if (state === 'ready' && noticeHost === hostId) clearNotice();
        if (state === 'ready' && prevState !== 'ready') {
          const scope = workspace, opened = ++epoch, scheduleTicket = ++schedules, runningTicket = ++running;
          refreshWaits();
          connection.request('sessions.schedules').then(entries => {
            if (scope === workspace && epoch === opened && scheduleTicket === schedules) app.hostActivity.setSchedules(hostId, entries);
          }).catch(() => {});
          connection.command('running').then(work => {
            if (scope === workspace && epoch === opened && runningTicket === running) onRemoteHostMessage(hostId, { kind: 'event', event: { ...work, type: 'running' } });
          }).catch(() => {});
          void collectWindowDrafts({
            bridge: desktopBridge(window)?.hostConnections, hostId, ready: connection.ready,
            current: () => scope === workspace && epoch === opened && connection.state === 'ready',
            chats: app.mainConversationDrafts, channels: takeChannelDrafts,
          });
          const instance = connection.ready?.hostInstance;
          if (instance) app.approvals?.connectHost?.(hostId, instance);
          app.hostStartup?.hostCapabilities?.(caps => {
            if (scope !== workspace || epoch !== opened) return;
            app.conversationPanels?.browserHostChanged(hostId, null);
            if (caps?.chromeWindow) connection.command('chromeStatus').then(status => {
              if (scope === workspace && epoch === opened) app.conversationPanels?.browserHostChanged(hostId, status?.state);
            }).catch(() => {});
          }, hostId).catch(() => {});
          // つなぎ直したホストのエージェントの一覧は読み直す（入れた・直したエージェントを入力欄に出す。web/host-agents.mjs）
          app.hostAgents?.forget(hostId);
          app.hostAccounts?.forget(hostId);
          app.openRemote?.retry(hostId);
          // そのホストの会話の行（中断した会話の帯・作業場所の候補・子の会話の開き方が使う）を読み始める
          app.hostRows?.connected(hostId);
          // つながったホストの受信箱・あなた待ちを、手元の分と合わせて読み直す（切れている間の分も拾う）
          void app.notificationInbox?.reconnected();
          void app.openWaits?.reconnected();
          void app.drafts?.flush();   // このホストの会話の保存前の下書きを送り直す
          declareMainWatch(hostId, (command, args) => connection.command(command, args));
          windowWatch.reconnected(hostId);
          // 止まっている間に開いて中身を読めなかった会話・スレッドを読み直す
          if (app.hostRouter?.currentHostId === hostId && app.composerWait?.mode === 'failed') void app.select(app.state.current, { retry: true });
          app.channelsUi?.hostReady(hostId);
        } else if (state !== 'ready' && prevState === 'ready') {
          epoch++;
          app.conversationPanels?.browserHostChanged(hostId, null, true);
          app.approvals?.disconnectHost?.(hostId);
          // 口が切れたホストの稼働状況は残さない（ワークスペースの切り替えでも ready → 接続し直しになる）
          app.hostActivity?.drop(hostId);
          if (!connection.cloud) app.hostAccounts?.forget(hostId);
          app.hostRows?.disconnected(hostId);
          // 切れたホストの知らせは、ベル・受信箱・あなた待ちから外す（読むホストの一覧から外れた形で読み直す）
          void app.notificationInbox?.reconnected();
          void app.openWaits?.reconnected();
        }
        if (state === 'offline' && connection.reason) {
          app.channelsUi?.hostOffline?.(hostId);
          app.side?.remoteActivityChanged?.(hostId, { statusChanged: true });
        }
        prevState = state;
        app.controls?.paint?.();
      });
      connection.subscribe(frame => {
        if (frame.event?.type === 'notificationsChanged' && connection.state === 'ready') refreshWaits();
        if (frame.event?.type === 'schedules') schedules++;
        if (frame.event?.type === 'running') running++;
        onRemoteHostMessage(hostId, frame);
      });
    },
  });

  app.hostRouter = createHostRouter({
    localHostId: ownHostId,
    ownHasSession: id => app.state?.sessions?.some(row => row.id === id) === true,
    localRequestHost: app.localRequestHost,
    hostConnections: app.hostConnections,
    localGeneration: () => app.transport.generation,
  });
  app.noteSessionHost = app.hostRouter.noteSessionHost;
  app.hostStatusMessage = state => hostStatusText(state);
  app.resolveConversationTarget = ({ hostId = null, sessionId = '', issuerHostId = null } = {}) => {
    const target = hostId || issuerHostId || ownHostId();
    if (!target) throw noHost('resolveConversationTarget');
    if (app.blockedHost?.(target)) return { kind: 'not-found', hostId: target, sessionId };
    const known = new Set();
    for (const id of Object.keys(app.state?.work?.remoteHosts ?? {})) known.add(id);
    for (const h of app.plusHost?.status?.hosts ?? app.mainControls?.plusHosts?.() ?? []) if (h?.id) known.add(h.id);
    for (const id of app.hostConnections.openHosts()) known.add(id);
    for (const h of app.mainControls?.workspace?.()?.hosts ?? []) known.add(h.id);
    return resolveConversation({ hostId, sessionId }, {
      issuerHostId: issuerHostId || (hostId ? null : target),
      localHostId: ownHostId(),
      knownHosts: known,
      // 止まったクラウドも、読み取りは stopped-read で答えるので開ける（送るときに起こす）
      stateOf: id => {
        const connection = app.hostConnections.hostConnection(id);
        if (connection.canReadStopped) return 'ready';
        if (id === ownHostId()) return app.transport.connected ? 'ready' : 'connecting';
        return connection.state;
      },
    });
  };
  /** リモートホストへの口を開き、connecting が落ち着くまで待つ（解決・復元時に呼ぶ）。止まったクラウドは待たない（起こさない） */
  const HOST_POLL_MS = 50;
  const HOST_DIRECTORY_WAIT_MS = 3000;
  app.prepareHost = async (hostId, { waitMs = 10_000 } = {}) => {
    if (!hostId || hostId === ownHostId() || app.blockedHost?.(hostId)) return;
    const hasDirectory = () => Object.keys(app.state?.work?.remoteHosts ?? {}).includes(hostId)
      || (app.plusHost?.status?.hosts ?? app.mainControls?.plusHosts?.() ?? []).some(h => h?.id === hostId)
      || app.hostConnections.openHosts().includes(hostId);
    if (!hasDirectory()) {
      const deadline = Date.now() + Math.min(waitMs, HOST_DIRECTORY_WAIT_MS);
      while (!hasDirectory() && Date.now() < deadline && !app.state?.runningLoaded) {
        await new Promise(resolve => setTimeout(resolve, HOST_POLL_MS)); // wait: wait for initial host directory load
      }
      if (!hasDirectory()) return;
    }
    const connection = app.hostConnections.hostConnection(hostId);
    if (connection.state !== 'connecting') return;
    await new Promise(resolve => {
      let timer = 0;
      const off = connection.onState(next => {
        if (next === 'connecting') return;
        clearTimeout(timer);
        off();
        resolve();
      });
      timer = setTimeout(() => { off(); resolve(); }, waitMs); // wait: timeout while connecting to remote host
    });
  };
  app.requestHost = app.hostRouter.requestHost;
  // ほかのホストの会話の行が変わった（web/rows/other-rows.mjs の hostRows。web/client-wire/session.mjs が配線する）
  app.hostRowsChanged = (hostId) => {
    app.syncResumeStrip?.();
    if (app.hostRouter.currentHostId === hostId) {
      app.syncResume?.();
      app.syncTopbar?.().catch(() => {});
      app.syncRunState?.();
    }
  };
  // 中断の返事が無かった後に、その会話を持つホストの running を読み直す。手元は通常の running 反映へ流し、
  // ほかのホストは手元の稼働一覧を上書きせず、対象の会話の実行中・中断中とターンの印だけを直す
  app.readRunning = async (sessionId) => {
    const own = hostIdOf(ownHostId(), 'readRunning');
    const target = app.hostRouter.knownHostOfSession(sessionId) ?? own;
    const work = await app.hostRouter.requestHost('running', { hostId: target }, { timeoutMs: RUNNING_REREAD_TIMEOUT_MS });
    if (target === own) {
      app.applyRunning?.(work);
      return work;
    }
    app.hostActivity.setRunning(target, work);
    app.syncRunState?.();
    app.activity?.sync?.();
    return work;
  };
  app.hostTransport = {
    request: (command, args, options) => app.requestHost(command, args, options),
    get generation() { return app.hostRouter.generationFor(); },
  };
  app.fetchHost = app.hostRouter.fetchForSession;
  // ほかのホストの会話の画像・提示の本文（/local-file・/present-body）を、その会話のホストから読む（web/host-media.mjs）
  installHostMedia(app.hostRouter);
  const connections = app.hostConnections;
  addEventListener('pagehide', event => { if (!event.persisted) { windowWatch.dispose(); connections.closeAll(); } });
}

/** 同じ番号の別ホストの出来事は、通知元を区別できる欄と別窓にだけ渡す。 */
export function handleOtherHostSessionEvent(ev, sourceHost) {
  if (!ev.sessionId || ev.sessionId !== app.state.current || !app.hostRouter) return false;
  if (app.hostRouter.matchesCurrent(sourceHost, ev.sessionId)) return false;
  // PC 版の通知は表示中の会話と番号が重なっても、発生元の PC で表示と重複を判定する。
  if (app.desktopNotices && ['completionReady', 'permission', 'loginExpired'].includes(ev.type)) return false;
  if (ev.type === 'todosChanged' && ev.scopeKind !== 'bot') app.sessionTodo.onEvent(ev, sourceHost);
  if (ev.type === 'worktreesChanged') app.conversationPanels?.worktreeEvent(ev, sourceHost);
  // 主の画面で同じ番号の会話を見ていても、別窓の映像の見出し・持ち手は元の接続で更新する。
  app.panels?.windowBrowserEvent?.(ev, sourceHost);
  return true;
}

/** 手元以外のホストの口から届いたフレーム。ready は口の中で処理済みで、手元の画面のリロードや設定の上書きを起こさない */
export function onRemoteHostMessage(hostId, m) {
  if (!m || m.kind === 'ready') return;
  // 映像の持ち主は受信した接続で決める。映像自身から会話の所属を登録しない。
  if (m.kind === 'screencast' && m.source === 'chrome') return app.panels?.onEvent(m, hostId);
  if (m.kind === 'event') {
    const ev = m.event;
    if (!ev) return;
    app.hostRouter.recordEvent(hostId, ev);
    // 帯・入力欄から再開した会話は、ターンが始まったら押せない状態を解く（手元は web/work-status.mjs の applyRunning）
    if (ev.type === 'running') for (const turn of ev.turns ?? []) app.resumeSettled?.(turn.sessionId);
    if (ev.type === 'waitingCards') {
      if (app.approvals.apply(ev, hostId)) app.paintWaitingCards?.(ev);
      app.hostActivity?.setWaitingCards(hostId, app.approvals.cardsOf?.(hostId));
      return;
    }
    // ホスト全体の一覧・設定・稼働状況は手元の状態を上書きしない
    if (ev.type === 'remoteStatus') {
      if (ev.status?.rowsNotice?.destinations?.length) void app.sessionSidebar?.carryNotice();
      return;
    }
    if (ev.type === 'chromeBrowser') return app.conversationPanels?.browserHostChanged(hostId, ev.state);
    if (ev.type === 'agentTaskChanged') return app.cards.receiveTaskSettings(ev, hostId);
    if (ev.type === 'title' && ev.sessionId) {
      const current = app.hostRouter?.currentHostId === hostId && app.state?.current === ev.sessionId;
      if (current && app.openRemote?.patch?.(ev.sessionId, { title: ev.title })) {
        void app.syncTopbar?.().catch(() => {});
        app.syncTitleOnly?.();
      }
    }
    // 会話ごとの sessionsChanged は手元の一覧へ入れず、開いている会話の行だけをそのホストの実物で更新する
    if (ev.type === 'sessionsChanged' && ev.session?.id === ev.sessionId) {
      const current = app.hostRouter?.currentHostId === hostId && app.state?.current === ev.sessionId;
      if (current && app.openRemote?.adopt?.(ev.session, hostId)) {
        void app.syncTopbar?.().catch(() => {});
        app.syncTitleOnly?.();
      }
      return;
    }
    if (ev.type === 'running') {
      app.taskIndex.update(ev.tasks, hostId);
      app.hostActivity?.setRunning(hostId, ev);
      return;
    }
    // 回答待ち・送信予定・既読位置も手元の state へ混ぜず、そのホストの稼働状況に入れる
    if (ev.type === 'todoWaits') return void app.hostActivity?.setTodoWaits(hostId, ev.items);
    if (ev.type === 'schedules') return void app.hostActivity?.setSchedules(hostId, ev.entries);
    if (ev.type === 'read') return void app.hostActivity?.setReads(hostId, ev.reads);
    // そのホストの設定の知らせは、手元の設定には混ぜず、そのホストの設定の控え（web/host-agents.mjs）にだけ重ねる
    if (ev.type === 'prefs' && ev.prefs) return void app.hostAgents?.receivePrefs(hostId, ev.prefs);
    if (ev.type === 'autoCompactionSettings' && ev.settings) return void app.hostAgents?.receivePrefs(hostId, { autoCompaction: ev.settings });
    // 種類ごとの扱いは remote-events.mjs の表が決める。channel は sessionId が無くても hostId を添えて渡す（受ける側 web/channels/index.mjs が
    // 見ているホストと違う面へは渡さない。捨てると、別のホストのチャンネルで bot の返事が開き直すまで出ない）。host（prefs・remotePairing・
    // plusStatus・usageChanged など）は、相手の値が手元の設定・承認の画面・通知を上書きするので、会話の id があっても捨てる
    app.hostAccounts?.changed(hostId, ev);
    const policy = remoteEventPolicy(ev.type);
    if (policy === 'channel') return app.onEvent(savedEvent({ ...ev, hostId }), false, hostId);
    if (policy === 'host' || typeof ev.sessionId !== 'string' || !ev.sessionId) return;
    return app.onEvent(savedEvent(ev), false, hostId);
  }
  if (m.kind === 'error') app.sys(`error: ${escText(m.error)}`);
}
