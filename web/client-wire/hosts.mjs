// 入口（web/client.mjs）が呼ぶ複数ホストの配線: ホストごとの口（hostConnections）・ルーター（hostRouter）・
// 手元以外のホストからのイベント受信（onRemoteHostMessage）・会話の鍵の解決（resolveConversationTarget）。
import { createTransport } from '../transport.mjs';
import { createHostConnections, resolveConversation } from '../host-connection.mjs';
import { createDesktopHostConnection } from '../desktop-host-transport.mjs';
import { noticeOf } from '../plus-host-link.mjs';
import { createHostRouter } from '../host-router.mjs';
import { installHostMedia } from '../host-media.mjs';
import { hostStatusText } from '../workspace-hosts.mjs';
import { t } from '../i18n.mjs';
import { savedEvent } from '../saved-text.mjs';
import { escText } from '../client-format.mjs';
import { app } from '../client-app.mjs';
import { createStoppedCloudAccess, stoppedCloudPath } from '../stopped-cloud-read.mjs';
import { currentWorkspaceId } from '../current-workspace.mjs';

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
}

export function wireHosts({ protocolVersion }) {
  app.localRequestHost = app.requestHost;
  // 手元の口の ready。入口（web/client.mjs の onHostMessage）より先に購読するので、起動の会話の読み込み（loadSession の watch）より前に届く
  app.transport.subscribe?.(frame => {
    if (frame.kind === 'ready' && frame.protocolVersion === protocolVersion) declareMainWatch('local', (command, args) => app.transport.request(command, args));
  });
  const canSendToRemoteHost = hostId => (command, args) => app.approvals.isReady(hostId)
    || command !== 'resolvePermission' && (command !== 'invoke' || args.op !== 'secrets.answerRequest');
  let noticeHost = null;
  function clearNotice() {
    if (noticeHost) app.connStatus?.setHostNotice(null);
    noticeHost = null;
  }
  if (window.plyDesktop?.hostConnections) app.resetDesktopHosts = () => {
    clearNotice();
    for (const id of app.hostConnections.openHosts()) {
      if (id !== 'local') app.hostConnections.closeHost(id);
    }
  };
  const desktopHostBridge = window.plyDesktop?.hostConnections ? {
    create: hostId => createDesktopHostConnection(hostId, {
      onWakeFailure(reason) {
        const notice = noticeOf({ state: 'cloud-unavailable', reason });
        if (notice?.action !== 'start') return;
        noticeHost = hostId;
        app.connStatus?.setHostNotice({ ...notice, run: () => {
          clearNotice();
          void app.hostConnections.hostConnection(hostId).wake().catch(() => {});
        } });
      },
      bridge: window.plyDesktop.hostConnections, createTransport,
      message: key => t(`app.${key}`), canSend: canSendToRemoteHost(hostId), protocolVersion,
    }),
  } : null;

  // 画面が最初につないだホストの実 ID。Plus のブラウザーでは土台のクラウドのホスト（'local' はその別名）、デスクトップは手元のホスト
  const ownHostId = () => app.plusHost ? app.plusHost.status?.host?.id ?? '' : app.runtime?.hostCaps?.hostId ?? '';
  app.ownHostId = ownHostId;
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
    .filter(id => id && id !== 'local' && id !== ownHostId()
      && (isCloudHost(id) || (app.plusHost?.status?.hosts ?? []).some(h => h?.id === id && h.kind === 'cloud'))
      && app.hostConnections.hostConnection(id).state === 'ready');
  app.hostConnections = createHostConnections({
    localHostId: ownHostId, local: app.transport, plus: app.plusHost ?? null, desktop: desktopHostBridge,
    // デスクトップの口がクラウドかは、main が一覧に付けた印で分かる（止まったクラウドは送るときに起こす）
    isCloudHost,
    stoppedRead,
    onOpen(hostId, connection) {
      if (connection.kind === 'local' || connection.kind === 'base') return;
      let prevState = null;
      connection.onState(state => {
        if (state === 'ready' && noticeHost === hostId) clearNotice();
        if (state === 'ready' && prevState !== 'ready') {
          const instance = connection.ready?.hostInstance;
          if (instance) app.approvals?.connectHost?.(hostId, instance);
          app.hostStartup?.hostCapabilities?.(null, hostId).catch(() => {});
          // つなぎ直したホストのエージェントの一覧は読み直す（入れた・直したエージェントを入力欄に出す。web/host-agents.mjs）
          app.hostAgents?.forget(hostId);
          // つながったクラウドのホストの受信箱・あなた待ちを、手元の分と合わせて読み直す（切れている間の分も拾う）
          void app.notificationInbox?.reconnected();
          void app.openWaits?.reconnected();
          declareMainWatch(hostId, (command, args) => connection.command(command, args));
        } else if (state !== 'ready' && prevState === 'ready') {
          app.approvals?.disconnectHost?.(hostId);
        }
        prevState = state;
        app.controls?.paint?.();
      });
      connection.subscribe(frame => onRemoteHostMessage(hostId, frame));
    },
  });

  // ほかのホストを開いているのに宛先の無かった、ホストのものを書く操作（host.unrouted）。まだ記録だけで、送り先は今までどおり手元
  const unrouted = new Map();
  app.hostUnrouted = () => Object.fromEntries(unrouted);
  app.hostRouter = createHostRouter({
    onUnrouted({ command, op, currentHostId }) {
      const key = op ? `invoke:${op}` : command;
      if (!unrouted.has(key)) console.warn('host.unrouted', key, currentHostId);
      unrouted.set(key, (unrouted.get(key) ?? 0) + 1);
    },
    localHostId: ownHostId,
    localRequestHost: app.localRequestHost,
    hostConnections: app.hostConnections,
    localGeneration: () => app.transport.generation,
    statusMessage: state => hostStatusText(state),
  });
  app.noteSessionHost = app.hostRouter.noteSessionHost;
  app.hostStatusMessage = state => hostStatusText(state);
  app.resolveConversationTarget = ({ hostId = null, sessionId = '', issuerHostId = null } = {}) => {
    const target = hostId || issuerHostId || 'local';
    if (app.blockedHost?.(target === ownHostId() ? 'local' : target)) return { kind: 'not-found', hostId: target, sessionId };
    const known = new Set();
    for (const id of Object.keys(app.state?.work?.remoteHosts ?? {})) known.add(id);
    for (const h of app.plusHost?.status?.hosts ?? app.mainControls?.plusHosts?.() ?? []) if (h?.id) known.add(h.id);
    for (const id of app.hostConnections.openHosts()) known.add(id);
    for (const h of app.mainControls?.workspace?.()?.hosts ?? []) known.add(h.id);
    return resolveConversation({ hostId, sessionId }, {
      issuerHostId,
      localHostId: ownHostId(),
      knownHosts: known,
      // 止まったクラウドも、読み取りは stopped-read で答えるので開ける（送るときに起こす）
      stateOf: id => {
        if (id === 'local') return app.transport.connected ? 'ready' : 'connecting';
        const connection = app.hostConnections.hostConnection(id);
        return connection.canReadStopped ? 'ready' : connection.state;
      },
    });
  };
  /** リモートホストへの口を開き、connecting が落ち着くまで待つ（解決・復元時に呼ぶ）。止まったクラウドは待たない（起こさない） */
  const HOST_POLL_MS = 50;
  const HOST_DIRECTORY_WAIT_MS = 3000;
  app.prepareHost = async (hostId, { waitMs = 10_000 } = {}) => {
    if (!hostId || hostId === 'local' || hostId === ownHostId() || app.blockedHost?.(hostId)) return;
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
  // 中断の返事が無かった後に、その会話を持つホストの running を読み直す。手元は通常の running 反映へ流し、
  // ほかのホストは手元の稼働一覧を上書きせず、対象の会話の実行中・中断中とターンの印だけを直す
  app.readRunning = async (sessionId) => {
    const normalize = app.hostRouter.normalizeHost;
    const target = normalize(app.hostRouter.knownHostOfSession(sessionId) ?? 'local');
    const work = await app.hostRouter.requestHost('running', { hostId: target }, { timeoutMs: RUNNING_REREAD_TIMEOUT_MS });
    if (target === 'local') {
      const remoteRunning = [...app.state.runningIds].filter((id) => normalize(app.hostRouter.knownHostOfSession(id) ?? 'local') !== 'local');
      app.applyRunning?.(work);
      for (const id of remoteRunning) app.state.runningIds.add(id);
      return work;
    }
    recordRemoteTurnMarks(target, work?.turns);
    const turn = (work?.turns ?? []).find((x) => x?.sessionId === sessionId) ?? null;
    if (turn) app.state.runningIds.add(sessionId); else app.state.runningIds.delete(sessionId);
    if (turn?.stopping) app.state.stopping.add(sessionId); else app.state.stopping.delete(sessionId);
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
  addEventListener('pagehide', event => { if (!event.persisted) app.hostConnections.closeAll(); });
}

/**
 * そのホストの running から、会話ごとの走っているターンの印（開始時刻）を覚える。ほかのホストの会話は手元の稼働（state.work.turns）へ入れないので、
 * 中断の確かめが「開いた時の応答」を覚えるにはここから取る（web/interrupt.mjs の turnMarkHere）。印の形はホストの running のターン行の startedAt のまま。
 * 今の running に無い会話の印は消す（終わった応答の印を残さない）。印の無い行は覚えない（印なし = 今までどおり今の応答を止める）
 */
function recordRemoteTurnMarks(hostId, turns) {
  const marks = app.state.remoteTurnMarks;
  if (!marks) return;
  const seen = new Set();
  for (const turn of Array.isArray(turns) ? turns : []) {
    const id = turn?.sessionId;
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    if (typeof turn.startedAt === 'string' && turn.startedAt) marks.set(id, { hostId, startedAt: turn.startedAt });
    else marks.delete(id);
  }
  for (const [id, mark] of marks) if (mark.hostId === hostId && !seen.has(id)) marks.delete(id);
}

/**
 * 会話の id を持たないが、そのホストのチャンネル・DM・スレッドの画面を動かす出来事（core/channels/service.mjs が出す）。
 * ホスト全体の出来事とは違い捨てず、hostId を添えて渡す（受ける側 web/channels/index.mjs は、見ているホストと違うものを開いている面へ渡さない）。
 * 捨てると、クラウドや別の PC のチャンネルで bot の返事が、開き直すまで画面に出ない
 */
const REMOTE_CHANNEL_EVENTS = new Set(['channelsChanged', 'channelPost', 'channelReaction', 'channelThread', 'channelRead', 'botsChanged']);
/**
 * 通知の件数の変化（notificationsChanged）も会話の id を持たないが、そのホストの受信箱・あなた待ちが変わった印なので、hostId を添えて渡す。
 * 受ける側（web/notifications.mjs inboxChanged）は、届いた数ではなく、手元とつながっているクラウドのホストを読み直して数える
 */
const REMOTE_NOTIFICATION_EVENTS = new Set(['notificationsChanged']);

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
      return;
    }
    // ホスト全体の一覧・設定・稼働状況は手元の状態を上書きしない。今開いている会話の実行中だけ追う
    if (ev.type === 'running') {
      recordRemoteTurnMarks(hostId, ev.turns);
      if (app.hostRouter.currentHostId === hostId && app.state.current) {
        const active = Array.isArray(ev.turns) && ev.turns.some(turn => turn.sessionId === app.state.current);
        if (active) app.state.runningIds.add(app.state.current);
        else app.state.runningIds.delete(app.state.current);
        app.syncRunState?.();
      }
      return;
    }
    if (ev.type === 'routinesChanged' || REMOTE_CHANNEL_EVENTS.has(ev.type) || REMOTE_NOTIFICATION_EVENTS.has(ev.type)) return app.onEvent(savedEvent({ ...ev, hostId }), false, hostId);
    // 手元へ渡すのは会話（sessionId を持つ）のイベントだけ。prefs・remotePairing・plusStatus・usageChanged などの
    // ホスト全体のイベントは、相手のホストの値が手元の設定・承認の画面・通知を上書きするので捨てる
    if (ev.type === 'sessionsChanged' || typeof ev.sessionId !== 'string' || !ev.sessionId) return;
    return app.onEvent(savedEvent(ev), false, hostId);
  }
  if (m.kind === 'error') app.sys(`error: ${escText(m.error)}`);
}
