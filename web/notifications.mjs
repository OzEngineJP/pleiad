// Live completions only: replayed history must never produce desktop alerts.
import { t } from './i18n.mjs';
import { savedTitle } from './saved-text.mjs';
import { approvalApps, approvalNotice } from './computer-use.mjs';
import { approvalChange, changeNotice } from './setting-change.mjs';
import { channelNoticeAddress, channelNoticeId } from './view-address.mjs';

/** 人に見せない bot の会話（夜の整理・心拍。core/channels/types.mjs の HIDDEN_BOT_KINDS と同じ） */
const HIDDEN_BOT_KINDS = new Set(['learner', 'pulse']);

/** 押すと設定を開く通知の行き先（デスクトップ版の通知の押下で、会話の id の代わりに届く） */
const SETTINGS_TARGET = 'settings:';

/**
 * この PC の通知（デスクトップ版の OS 通知・ブラウザーの Notification）。
 * settings は設定 › 通知 › この PC（{ done, reply, failed }。切った種類は出さない）、
 * isViewing(sessionId) はその会話を今見ているか（見ている間は出さない。ADR 0086）、
 * isFocused() は Pleiad の窓を見て操作しているか（承認の窓が目の前に出るので、端末の追加の通知は出さない。
 * デスクトップ版では使わない: 裏で起動した窓でも hasFocus が true になるので、本体が OS の前面の窓で決める）、
 * openSettings(page) は設定のそのページを開く
 */
export function createCompletionNotifications({ host = window, openSession, openSettings = () => {}, settings = () => ({ done: true, reply: true, failed: true }),
  isViewing = () => false, isFocused = () => false, managedLifecycle = false }) {
  const seen = new Map();
  const seenReplies = new Set();
  let requested = false, disposed = false;
  const openTarget = id => disposed ? undefined
    : String(id).startsWith(SETTINGS_TARGET) ? openSettings(String(id).slice(SETTINGS_TARGET.length)) : openSession(id);
  const release = managedLifecycle ? null : host.plyDesktop?.onNotificationClick?.(id => { void openTarget(id); });
  const show = notice => {
    if (disposed) return;
    try {
      if (host.plyDesktop?.notifyCompletion) {
        Promise.resolve(host.plyDesktop.notifyCompletion(notice)).catch(() => {});
      } else if (host.Notification?.permission === 'granted') {
        const notification = new host.Notification(notice.title, { body: notice.body,
          tag: notice.kind === 'reply' || notice.kind === 'device' ? `ply:${notice.kind}:${notice.noticeId}` : `ply:${notice.sessionId}` });
        notification.onclick = () => { notification.close(); if (!disposed) { host.focus(); void openTarget(notice.sessionId); } };
      }
    } catch { /* Unsupported OS / denied permission must not affect the conversation. */ }
  };
  const body = title => String(title ? savedTitle(title) : t('notify.untitled')).slice(0, 200);
  return {
    openTarget,
    dispose() { disposed = true; if (typeof release === 'function') release(); seen.clear(); seenReplies.clear(); },
    requestPermission() {
      if (host.plyDesktop || requested || host.Notification?.permission !== 'default') return;
      requested = true;
      try { Promise.resolve(host.Notification.requestPermission()).catch(() => {}); } catch {}
    },
    completed(event, session, replay = false) {
      if (replay || event.type !== 'completionReady'
          || !event.sessionId || !Number.isFinite(event.completedAt)) return;
      if (session?.delegation) return;
      // bot の会話（server が completionReady の bot に種類を載せる。一覧にまだ無い会話もあるので、event を先に見る）。
      // スレッド・DM の正常完了には、サーバーが投稿の行き先を添える。
      const bot = event.bot ?? session?.bot?.kind ?? null;
      const failed = event.outcome === 'error';
      const { channelId, threadId, title } = event.channelPost ?? {};
      const scope = channelNoticeId({ channelId, threadId }) ?? event.sessionId;
      if (HIDDEN_BOT_KINDS.has(bot) || (bot && !failed && !channelId)) return;
      if (event.completedAt <= (seen.get(scope) ?? 0)) return;
      seen.set(scope, event.completedAt);
      // 失敗（outcome: error）は完了と別の種類。見ている間・切った種類は出さない（出さなかった分も、後から出し直さない）
      if (!(failed ? settings().failed : settings().done) || isViewing(scope)) return;
      const notice = { sessionId: channelNoticeId(event.channelPost) ?? event.sessionId, completedAt: event.completedAt, ...(failed ? { kind: 'failed' } : {}),
        title: failed ? t('notify.failed') : t('notify.completed'), body: body(title || session?.title) };
      show(notice);
    },
    waiting(event, session, replay = false) {
      if (replay || event.type !== 'permission' || !event.notifyReply || !event.id || !event.sessionId
          || seenReplies.has(event.id)) return;
      seenReplies.add(event.id);
      if (!settings().reply || isViewing(event.sessionId)) return;
      // コンピューターの操作のアプリの承認は、誰が何の許可を待っているかを見出しに出す（本文は会話の題）
      const computer = event.computerApp ? approvalApps(event.computerApp) : null;
      const change = event.settingChange ? approvalChange(event.settingChange) : null;
      show({ kind: 'reply', noticeId: event.id, sessionId: event.sessionId,
        title: computer ? approvalNotice(computer) : change ? changeNotice(change) : t('notify.waitingReply'), body: body(session?.title || event.conversationTitle) });
    },
    /**
     * 新しい端末が承認を待っている（remotePairing の request。ADR 0248）。ホストの画面だけが呼ぶ。
     * あなた待ちの一つなので「返事待ち」の設定に従う。押すと 設定 › リモート（承認の窓もそこに出ている）
     */
    deviceWaiting(request) {
      if (!request?.id || seenReplies.has(`device:${request.id}`)) return;
      seenReplies.add(`device:${request.id}`);
      if (!settings().reply || (!host.plyDesktop?.notifyCompletion && isFocused())) return;
      const name = String(request.name || t('settings.remote.devices.unnamed')).slice(0, 100);
      show({ kind: 'device', noticeId: request.id, sessionId: `${SETTINGS_TARGET}remote`, title: t('notify.deviceWaiting'), body: t('notify.deviceBody', { name }) });
    },
  };
}

/** Open a notification through the owning conversation, channel or settings surface. */
export function createNotificationNavigation({ openSession, jumpToMessage, openSessionMessage = null, openChannel, openSettings, closeDrawer }) {
  let active = null;
  let disposed = false;
  function open(value, options = {}) {
    if (!value || disposed) return Promise.resolve(false);
    const target = typeof value === 'string'
      ? value.startsWith(SETTINGS_TARGET) ? { settings: value.slice(SETTINGS_TARGET.length) } : channelNoticeAddress(value) ?? { sessionId: value }
      : value;
    if (!target.settings && !target.channelId && !target.sessionId) return Promise.resolve(false);
    const key = JSON.stringify([target.settings, target.pane, target.channelId, target.threadId, target.postId, target.sessionId, target.uuid]);
    if (active?.key === key) return active.promise;
    const visit = { key, promise: null };
    active = visit;
    const isCurrent = () => visit === active;
    visit.promise = (async () => {
      if (!options.keepDrawer) closeDrawer();
      if (target.settings) return openSettings(target.settings, target.pane);
      if (!target.sessionId && target.channelId) return openChannel(target);
      if (target.uuid && openSessionMessage) return openSessionMessage(target);
      const opened = await openSession(target.sessionId, { ...options, isCurrent });
      if (!opened || !isCurrent()) return false;
      if (target.uuid) await jumpToMessage(target.uuid, { sessionId: target.sessionId, isCurrent });
      return isCurrent();
    })().finally(() => { if (active === visit) active = null; });
    return visit.promise;
  }
  return { open, dispose() { disposed = true; active = null; } };
}
