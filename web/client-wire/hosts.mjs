// 入口（web/client.mjs）が呼ぶ複数ホストの配線: ホストごとの口（hostConnections）・ルーター（hostRouter）・
// 手元以外のホストからのイベント受信（onRemoteHostMessage）・会話の鍵の解決（resolveConversationTarget）。
import { desktopBridge } from '../shell-bridge.mjs';
import { createTransport } from '../transport.mjs';
import { createHostConnections, resolveConversation } from '../host-connection.mjs';
import { createDesktopHostConnection } from '../desktop-host-transport.mjs';
import { noticeOf } from '../plus-host-link.mjs';
import { createHostRouter } from '../host-router.mjs';
import { hostIdOf, isOwnHost, noHost, setOwnHostSource } from '../host-ref.mjs';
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
    declare: sessionIds => app.transport.request('watchSession', { slot: 'windows', sessionIds }) });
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
  // 出している案内が WSL の起動の待ち（準備しています・起動しています）か。終われば消す（失敗の案内は、そのホストが動き出せば消す）
  let wslWaitShown = false;
  // 起こせなかった WSL（{ hostId, reason }）。案内は、入力欄のメインのホストがそのディストロのときだけ出す（ほかの会話には出さない）
  let wslFailure = null;
  function clearNotice() {
    if (noticeHost) app.connStatus?.setHostNotice(null);
    noticeHost = null;
    wslWaitShown = false;
    wslFailure = null;
  }
  /** WSL のディストロを起こしている間は、入力欄の上に「準備しています」「起動しています」を回す（web/wsl-hosts.mjs の一覧が変わるたび） */
  app.syncWslNotice = () => {
    const hosts = app.wslHosts?.hosts() ?? {};
    const busy = Object.entries(hosts).find(([, host]) => host.wslState === 'starting');
    if (busy) {
      const [id, host] = busy;
      noticeHost = id;
      wslWaitShown = true;
      app.connStatus?.setHostNotice({ id: host.phase === 'copying' ? 'wslCopying' : 'wslStarting', wait: true, sendable: true, params: { host: host.name } });
      return;
    }
    if (wslWaitShown) { clearNotice(); return; }
    // 起こしに失敗した案内は、そのホストが動き出したら消す（送り直して起き直ったとき。口の ready でも消えるが、口を開いていなければ残る）
    if (wslFailure && hosts[wslFailure.hostId]?.wslState === 'running') { clearNotice(); return; }
    paintWslFailure();
  };
  /** 失敗の案内を、入力欄のメインのホストに合わせて出す・隠す（会話・作業場所のホストを替えたとき。web/composer/main-controls.mjs） */
  function paintWslFailure() {
    if (!wslFailure) return;
    const { hostId, reason } = wslFailure;
    const here = app.mainHostId?.() === hostId;
    if (!here) {
      if (noticeHost === hostId) { app.connStatus?.setHostNotice(null); noticeHost = null; }
      return;
    }
    if (noticeHost === hostId) return;
    const name = app.wslHosts?.hosts()?.[hostId]?.name ?? '';
    noticeHost = hostId;
    app.connStatus?.setHostNotice({ id: reason === 'wsl-no-node' ? 'wslNoNode' : 'wslStartFailed', action: 'start', sendable: true, params: { host: name }, run: () => {
      clearNotice();
      void app.hostConnections.hostConnection(hostId).wake().catch(() => {});
    } });
  }
  /**
   * WSL を起こせなかった案内（もう一度起こすボタンつき）。送信は止めない（sendable）: 送れば WSL をもう一度起こし（web/host-router.mjs の settleForSend）、
   * ほかのホスト（この PC など）の会話へ移っても、この案内のせいで送れなくならない
   */
  function wslFailureNotice(hostId, reason) {
    if (noticeHost && noticeHost !== hostId) { app.connStatus?.setHostNotice(null); noticeHost = null; }
    else if (noticeHost === hostId && wslFailure?.reason !== reason) noticeHost = null;
    wslWaitShown = false;
    wslFailure = { hostId, reason };
    paintWslFailure();
  }
  if (desktopBridge(window)?.hostConnections) app.resetDesktopHosts = () => {
    clearNotice();
    for (const id of app.hostConnections.openHosts()) {
      if (id !== ownHostId()) app.hostConnections.closeHost(id);
    }
  };
  const desktopHostBridge = desktopBridge(window)?.hostConnections ? {
    create: hostId => createDesktopHostConnection(hostId, {
      // WSL のホストは 127.0.0.1 のポートへ直接つなぐので、ready の hostId で別のサーバーに当たっていないかを確かめる
      expectHostId: Boolean(app.wslHosts?.has(hostId)),
      onWakeFailure(reason) {
        if (String(reason).startsWith('wsl-')) { wslFailureNotice(hostId, reason); return; }
        const notice = noticeOf({ state: 'cloud-unavailable', reason });
        if (notice?.action !== 'start') return;
        noticeHost = hostId;
        app.connStatus?.setHostNotice({ ...notice, run: () => {
          clearNotice();
          void app.hostConnections.hostConnection(hostId).wake().catch(() => {});
        } });
      },
      bridge: desktopBridge(window).hostConnections, createTransport,
      message: key => t(`app.${key}`), canSend: canSendToRemoteHost(hostId), protocolVersion,
    }),
  } : null;

  app.ownHostId = ownHostId;
  setOwnHostSource(ownHostId);
  // 止まったクラウドの読み取り。ブラウザーは Plus の窓口を直接読み、PC 版は手元のサーバー経由で同じ API を読む
  const stoppedRead = createStoppedCloudAccess({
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
   * 受信箱・あなた待ちが、手元のほかに読むホスト: 今つながっている（ready）クラウドのホスト（組織の共有ホストなど）。
   * 組織のホストで起きた bot の完了・@ の知らせ・承認待ちは、そのホストの受信箱にある。手元の受信箱だけでは見えない
   */
  app.notificationHosts = () => (app.hostConnections?.openHosts?.() ?? [])
    .filter(id => id && id !== ownHostId()
      && (isCloudHost(id) || (app.plusHost?.status?.hosts ?? []).some(h => h?.id === id && h.kind === 'cloud'))
      && app.hostConnections.hostConnection(id).state === 'ready');
  app.hostConnections = createHostConnections({
    localHostId: ownHostId, local: app.transport, plus: app.plusHost ?? null, desktop: desktopHostBridge,
    // デスクトップの口がクラウドかは、main が一覧に付けた印で分かる（止まったクラウドは送るときに起こす）
    isCloudHost,
    isWslHost: hostId => Boolean(app.wslHosts?.has(hostId)),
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
          const instance = connection.ready?.hostInstance;
          if (instance) app.approvals?.connectHost?.(hostId, instance);
          app.hostStartup?.hostCapabilities?.(null, hostId).catch(() => {});
          // つなぎ直したホストのエージェントの一覧は読み直す（入れた・直したエージェントを入力欄に出す。web/host-agents.mjs）
          app.hostAgents?.forget(hostId);
          // つながったクラウドのホストの受信箱・あなた待ちを、手元の分と合わせて読み直す（切れている間の分も拾う）
          void app.notificationInbox?.reconnected();
          void app.openWaits?.reconnected();
          void app.drafts?.flush();   // このホストの会話の保存前の下書きを送り直す
          declareMainWatch(hostId, (command, args) => connection.command(command, args));
        } else if (state !== 'ready' && prevState === 'ready') {
          epoch++;
          app.approvals?.disconnectHost?.(hostId);
          // 口が切れたホストの稼働状況は残さない（ワークスペースの切り替えでも ready → 接続し直しになる）
          app.hostActivity?.drop(hostId);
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
    statusMessage: state => hostStatusText(state),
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
        if (id === ownHostId()) return app.transport.connected ? 'ready' : 'connecting';
        const connection = app.hostConnections.hostConnection(id);
        return connection.canReadStopped ? 'ready' : connection.state;
      },
    });
  };
  /** リモートホストへの口を開き、connecting が落ち着くまで待つ（解決・復元時に呼ぶ）。止まったクラウドは待たない（起こさない） */
  const HOST_POLL_MS = 50;
  const HOST_DIRECTORY_WAIT_MS = 3000;
  /** 止まった WSL の会話を開くときに、起きるのを待つ上限（過ぎたら開いて、読み込みの失敗を出す） */
  const WSL_OPEN_WAIT_MS = 120_000;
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
    const settled = limitMs => new Promise(resolve => {
      if (connection.state !== 'connecting') { resolve(); return; }
      let timer = 0;
      const off = connection.onState(next => {
        if (next === 'connecting') return;
        clearTimeout(timer);
        off();
        resolve();
      });
      timer = setTimeout(() => { off(); resolve(); }, limitMs); // wait: timeout while connecting to remote host
    });
    // 初めて張る口は connecting から始まり、止まっていれば後から cloud-stopped に落ち着く。先にそこまで待つ
    // 起こしている途中の WSL（初めは写すので数分かかる）は、起き終わるまで待つ（10 秒で切って「つないでいます…」で開き損ねない）
    await settled(connection.wsl === true ? Math.max(waitMs, WSL_OPEN_WAIT_MS) : waitMs);
    // 止まった WSL のディストロの会話は、開くときに起こす（止まったまま読む口が無い。クラウドと違い費用もかからない）。
    // 起こしている間は入力欄の上に「起動しています」が回る（app.syncWslNotice）。初めは写すので長めに待つ
    // 起こして失敗したばかり（一覧に失敗が残っている）なら、開くたびに起こし直さない。失敗の案内（［もう一度］つき）を出し直し、やり直しは人が選ぶ
    const wslFailure = connection.state === 'cloud-stopped' && connection.wsl === true ? app.wslHosts?.hosts()?.[hostId]?.failure : null;
    if (wslFailure) {
      wslFailureNotice(hostId, wslFailure === 'no-node' ? 'wsl-no-node' : 'wsl-start-failed');
      return;
    }
    if (connection.state === 'cloud-stopped' && connection.wsl === true) {
      void connection.wake().catch(() => {});
      await settled(Math.max(waitMs, WSL_OPEN_WAIT_MS));
    }
  };
  app.requestHost = app.hostRouter.requestHost;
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
  /**
   * 会話の行。手元の一覧 → ルーターが知っているほかのホスト（WSL など）の、開いて読んだ行か脇の行（hostId 付き）。無ければ null。
   * 手元の一覧（state.sessions）にはこの PC の会話しか無いので、題・委譲・中断などを会話の行から引く所はこれを使う
   */
  app.sessionRow = (id) => {
    if (!id) return null;
    const local = app.state.sessions.find(row => row.id === id);
    if (local) return local;
    const host = app.hostRouter?.knownHostOfSession(id);
    if (!host || isOwnHost(host)) return null;
    const row = app.openRemote?.peek(id, host) ?? app.side?.remoteRow(host, id) ?? null;
    return row ? { ...row, hostId: host } : null;
  };
  // ほかのホストの会話の画像・提示の本文（/local-file・/present-body）を、その会話のホストから読む（web/host-media.mjs）
  installHostMedia(app.hostRouter);
  addEventListener('pagehide', event => { if (!event.persisted) app.hostConnections.closeAll(); });
}

/** 開いている会話と同じ番号でも別ホストの出来事は混ぜない。会話の ToDo だけは通知元に印を残す。 */
export function handleOtherHostSessionEvent(ev, sourceHost) {
  if (!ev.sessionId || ev.sessionId !== app.state.current || !app.hostRouter) return false;
  if (app.hostRouter.matchesCurrent(sourceHost, ev.sessionId)) return false;
  if (ev.type === 'todosChanged' && ev.scopeKind !== 'bot') app.sessionTodo.onEvent(ev, sourceHost);
  return true;
}

/** 手元以外のホストの口から届いたフレーム。ready は口の中で処理済みで、手元の画面のリロードや設定の上書きを起こさない */
export function onRemoteHostMessage(hostId, m) {
  if (!m || m.kind === 'ready') return;
  if (m.kind === 'event') {
    const ev = m.event;
    if (!ev) return;
    app.hostRouter.recordEvent(hostId, ev);
    if (ev.type === 'turnEnd') app.remoteSessionLists?.onTurnEnd(hostId);   // 脇のほかのホストの会話の並びが古くなる（U-5-1。取り直しは 60 秒の下限の後）
    if (ev.type === 'waitingCards') {
      if (app.approvals.apply(ev, hostId)) app.paintWaitingCards?.(ev);
      app.hostActivity?.setWaitingCards(hostId, app.approvals.cardsOf?.(hostId));
      return;
    }
    // ホスト全体の一覧・設定・稼働状況は手元の状態を上書きしない
    if (ev.type === 'agentTaskChanged') return app.cards.receiveTaskSettings(ev, hostId);
    if (ev.type === 'running') {
      app.taskIndex.update(ev.tasks, hostId);
      app.hostActivity?.setRunning(hostId, ev);
      return;
    }
    // 回答待ち・送信予定・既読位置も手元の state へ混ぜず、そのホストの稼働状況に入れる
    if (ev.type === 'todoWaits') return void app.hostActivity?.setTodoWaits(hostId, ev.items);
    if (ev.type === 'schedules') return void app.hostActivity?.setSchedules(hostId, ev.entries);
    if (ev.type === 'read') return void app.hostActivity?.setReads(hostId, ev.reads);
    // 種類ごとの扱いは remote-events.mjs の表が決める。channel は sessionId が無くても hostId を添えて渡す（受ける側 web/channels/index.mjs が
    // 見ているホストと違う面へは渡さない。捨てると、別のホストのチャンネルで bot の返事が開き直すまで出ない）。host（prefs・remotePairing・
    // plusStatus・usageChanged など）は、相手の値が手元の設定・承認の画面・通知を上書きするので、会話の id があっても捨てる
    // ただし同じ PC の WSL の使用量は、そのホストの読む口（app.usageSourceOn）へ回す（手元の使用量は上書きしない）
    // 同じ PC の WSL のログイン・アカウント・接続先・実行ファイルの知らせは、そのホストの設定の部品へ（web/host-setup.mjs）
    if (app.wslHosts?.has?.(hostId) && app.clientSettings?.hostSettingsEvent?.(hostId, ev)) return;
    // 同じ PC の WSL で worktree が増えた・消えた: git パネル・worktree の行・委譲のカードを読み直す（手元の知らせと同じ扱い。覚えを捨てて取り直すだけ）
    if (ev.type === 'worktreesChanged' && app.wslHosts?.has?.(hostId)) return void app.conversationPanels?.worktreeEvent(ev);
    if (ev.type === 'usageChanged' && app.wslHosts?.has?.(hostId)) {
      const source = app.usageSourceOn?.(hostId);
      if (ev.backend) source?.changed(ev.backend).catch(() => {}); else source?.reload();
      return;
    }
    const policy = remoteEventPolicy(ev.type);
    if (policy === 'channel') return app.onEvent(savedEvent({ ...ev, hostId }), false, hostId);
    if (policy === 'host' || typeof ev.sessionId !== 'string' || !ev.sessionId) return;
    return app.onEvent(savedEvent(ev), false, hostId);
  }
  if (m.kind === 'error') app.sys(`error: ${escText(m.error)}`);
}
