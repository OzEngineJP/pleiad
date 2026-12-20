import { html } from '../client-format.mjs';
import { t } from '../i18n.mjs';
import { hide } from '../motion.mjs';

export function createTurnPresentation(dependencies) {
  const {
    authFailureRow, connectorsFailure, isRunningHere, mainView, nav, refreshAuth, state, syncRunState, sys,
  } = dependencies;
  // 回る弧と一言を出す（印は待っている間しか DOM に置かない）。
  // 渡ったら「AIへ送信済み」に戻し、渡らないままターンが終わったら、次のターンで答えることを言う。
  // mainView.apply の主だけの仕事（hooks が呼ぶ）
  function turnFailedRow(ev, { mount = true } = {}) {
    // ターンの失敗は会話の出来事として残す。「✕ 失敗」は強い字（ツールの失敗と同じ語）
    const node = sys(html.t("chat.sys.failed", { head: t("timeline.result.failed"), error: ev.error ?? t("chat.sys.unknownReason") }, ["head"]), { mount });
    node.classList.add("turn-failed");
    // ログインの期限切れ（401）だけは、何が切れたかの一文と直す入口に替える（web/auth-expired.mjs）
    if (ev.kind === 'auth' && ev.auth?.mode === 'connectorsLogin') {
      // 発言が渡らずに止まったら、直す入口は発言の下（送れませんでした）に出す。行は二重に出さない（発言の行が無いときだけここに出す）
      if (ev.undelivered && messageRow(ev.messageId)) hide(node);
      else connectorsFailure(node, { sessionId: ev.sessionId, messageId: ev.messageId, ce: ev.connectorsError, layout: 'sys', pristine: ev.pristine === true, ev });
    } else if (ev.kind === 'auth' && ev.auth) authFailureRow(node, ev);
    return node;
  }

  function onStopping(ev) {
    // 別のタブで押した中断・開き直した会話でも、止まり終えるまで中断ボタンを押せなくする
    if (ev.sessionId && isRunningHere()) { (dependencies.currentActivity?.() ?? state).stopping.add(ev.sessionId); syncRunState(); }
  }

  // 通ったターンでは、設定の行に期限切れを出しているなら、消えたかを読み直す（server が印を消す）
  function onTurnOk() { if ([...state.auth.values()].some((st) => st?.expired)) refreshAuth().catch(() => {}); }

  function onReplyArrived(ev, replay) {
    // 読み返している間に返答が終わったら、最新へのボタンに新着の印（リプレイと、ほかの会話・送信待ちへ戻っただけの分は数えない）
    if (!replay && !ev.requeued && (!ev.sessionId || ev.sessionId === state.current)) { nav.replyArrived(); dependencies.toc.refresh(); }
  }

  function onTurnSettled(ev) {
    state.awaitingSession = false;
    state.submitting = false;
    if (ev.sessionId) {
      const activity = dependencies.currentActivity?.() ?? state;
      activity.runningIds.delete(ev.sessionId);
      activity.stopping.delete(ev.sessionId);
      dependencies.resumeSettled(ev.sessionId);
    }
    syncRunState();
  }

  const messageRow = (messageId) => mainView.messageRow(messageId);

  function markDelivery(row, kind) { mainView.markDelivery(row, kind); }

  function ensureMessageRow(messageId, text, at, sentBy = null) { return mainView.ensureMessageRow(messageId, text, at, sentBy); }

  return {
    turnFailedRow, onStopping, onTurnOk, onReplyArrived, onTurnSettled, messageRow, markDelivery,
    ensureMessageRow,
  };
}
