import { desktopBridge, remoteBridge } from './shell-bridge.mjs';
import { setupMobileNotify } from './mobile-notify.mjs';
import { channelNoticeId } from './view-address.mjs';
// 「いま見ている会話」をホストへ知らせる（presence。core/server.mjs の 'presence'）。
// 画面が可視で、その会話を開いているときだけ見ていることになる。ホストはこれで、スマホへの通知を送らない・消す。
//
// 変わるたび（会話を移した・窓が隠れた/現れた・つなぎ直した）と、見ている間は 1 分ごとに送る
// （ホストは一定時間更新が無い印を捨てるので、落ちた画面が見ている印を残し続けない）。
// state.current の書き換えは何か所もあるので、1 秒ごとに見比べる（送るのは変わったときだけ）。
export const REFRESH_MS = 60_000;
const PRESENCE_TICK_MS = 1000;

/**
 * @param send     (visible, sessionId, shownAt, hostId) => Promise|void   WS の 'presence'
 * @param hostId   ホストをまたぐ面では表示中のホストの ID を返す
 * @param current  () => 開いている会話の id（新規・未確定は null）
 * @param visible  () => 画面が見えているか
 * @param shown    (sessionId) => その会話を描き終えた履歴の時点（loadSession の返事の shownAt）| null。
 *                 読み込み中・失敗なら null。ホストは通知の一覧をここまでだけ既読にする
 */
export function createPresenceReporter({ send, current, visible, hostId, shown = () => null, now = Date.now, setTimer = setInterval, clearTimer = clearInterval }) {
  let lastKey = null, lastAt = 0, timer = null, stopped = false;
  const key = () => {
    const id = current();
    const real = typeof id === 'string' && id && !id.startsWith('pending-') ? id : null;
    const seen = visible() && real !== null;
    const at = seen ? shown(real) : null;
    return { hostId: hostId?.(), visible: seen, sessionId: real, shownAt: Number.isFinite(at) ? at : null };
  };
  const report = (force = false) => {
    const k = key();
    const moved = lastKey && lastKey.hostId !== k.hostId;
    const same = lastKey && !moved && lastKey.visible === k.visible && lastKey.sessionId === k.sessionId && lastKey.shownAt === k.shownAt;
    // 見ていない状態は、変わったときに 1 回送れば足りる（見ている間だけ更新し続ける）
    if (!force && same && (!k.visible || now() - lastAt < REFRESH_MS)) return false;
    // 前のホストには「見ていない」だけを伝え、新しい面の ID や既読位置は渡さない。
    if (moved && lastKey.visible) {
      try { Promise.resolve(send(false, null, null, lastKey.hostId)).catch(() => {}); } catch { /* 切断済みの在席は期限で消える */ }
    }
    lastKey = k; lastAt = now();
    try { Promise.resolve(send(k.visible, k.sessionId, k.shownAt, k.hostId)).catch(() => { if (lastKey === k) lastKey = null; }); } catch { lastKey = null; }
    return true;
  };
  return {
    /** 1 回見て、変わっていれば送る。つなぎ直したとき（ready）は force で送り直す */
    report,
    start() {
      if (timer || stopped) return;
      timer = setTimer(() => report(), PRESENCE_TICK_MS);
      timer.unref?.();
    },
    stop() { stopped = true; if (timer) clearTimer(timer); timer = null; },
    /** つながっていなかった間に送れなかった分を送り直す */
    reset() { lastKey = null; },
  };
}

export function mountConversationPresence(ports) {
  const {
    presentMobileNotify, openNotificationTarget, conversationSupport, state, watchingNow,
    displayed, channelActions, channelsUi, modalPresence,
    viewingChat = () => state.current,
    viewingChannelScope = () => channelsUi.completionScope?.() ?? null,
  } = ports;

  // スマホのアプリの中だけ: 最初の作業が終わったときの帯と、通知から開く会話
  const mobileNotify = setupMobileNotify({ present: presentMobileNotify, openSession: openNotificationTarget });
  // 手元の窓の中継のカードの「子の会話を見る」で、このリモートの窓の会話を開く（desktop/remote-windows.cjs の openHost）
  remoteBridge(window)?.onOpenSession?.(id => { if (id) openNotificationTarget(id); });
  // 見ている会話をホストへ知らせる。スマホへの通知を送らない・消すのに使う
  // shownAt（描き終えた履歴の時点）があるときだけ、ホストは通知の一覧を既読にする
  const presenceReporter = createPresenceReporter({ send: (visible, sessionId, shownAt) => conversationSupport.presence(visible, sessionId, shownAt),
    current: viewingChat, visible: watchingNow, shown: displayed.shownUpTo });
  const channelPresence = createPresenceReporter({
    send: channelActions.reportPresence, hostId: channelsUi.currentHostId,
    current: () => channelNoticeId(viewingChannelScope() ?? undefined), visible: watchingNow,
    shown: () => viewingChannelScope()?.shownAt ?? null,
  });
  const reportPresence = (force = false) => {
    presenceReporter.report(force);
    modalPresence.report(force);
    channelPresence.report(force);
  };
  document.addEventListener('visibilitychange', () => reportPresence());
  // デスクトップ版: 窓が OS の前面に出た・外れた（focus・blur・最小化・復元・表示・非表示）。通知の判定も在席の報告も、すぐ同じ「見ている」にそろえる
  desktopBridge(window)?.windowFront?.onChange?.(() => { channelsUi.foregroundChanged(); reportPresence(); });
  addEventListener('plyremote:stop', () => { ports.shellStopped = true; channelsUi.foregroundChanged(); reportPresence(); });
  addEventListener('plyremote:start', () => { ports.shellStopped = false; channelsUi.foregroundChanged(); reportPresence(true); });
  presenceReporter.start();
  modalPresence.start();
  channelPresence.start();

  return {
    mobileNotify, presenceReporter, channelPresence,
  };
}
