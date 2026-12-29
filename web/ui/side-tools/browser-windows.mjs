import { notify } from '../../file-actions.mjs';
import { t } from '../../i18n.mjs';
import { confirmCloseWindow, closeRiskOf } from '../../task-chrome.mjs';

export function visiblePanelSession(state, channelsUi) {
  if (channelsUi?.tab !== 'channels') return state.current ?? null;
  return channelsUi.panelSession?.() ?? null;
}

export function routeBrowserEvent(event, receive) {
  if (!['tab:info', 'tab:holder', 'tab:page-request', 'tab:viewport', 'tab:downloads', 'page:changed', 'page:moved',
    'chromeControl', 'chromeTap', 'chromeWindow', 'chromeProfile'].includes(event.type)) return false;
  receive(event);
  return true;
}

export function chromeAgentName(id, { currentId, sessions, backends, activeBackendId }) {
  const backend = !id || id === currentId ? activeBackendId() : sessions.find(session => session.id === id)?.backend;
  return backends.find(agent => agent.id === backend)?.label ?? '';
}

export function createConversationBrowserWindows(dependencies) {
  const {
    state, $, runtime, openConversation, modalPaneTarget, paintDelegateCards, conversationSupport,
    showMenu, visibleSession = () => state.current
  } = dependencies;
  let taskChromeRequest = 0;
  // 子の Chrome を閉じている間は、委譲カードの閉じるボタンを押せないようにする。
  const closingChildWindows = new Set();
  const handoffWaiting = id => [...(dependencies.waitingCards?.(id) ?? state.waitingCards.values())].some(ev => ev.sessionId === id && ev.browserHandoff);
  /** browser.chromeWindows が返す、この会話の直接の子の窓を委譲カードに出す。 */
  const taskChromeRows = new Map();
  let taskChromeOwner = null;

  /** 一覧は持ち主の会話ごと。移った直後は前の会話の子を残さず、同じ会話の取り直しでは空にしない */
  function changeTaskChromeOwner(sessionId) {
    if (taskChromeOwner === sessionId) return;
    taskChromeOwner = sessionId;
    if (!taskChromeRows.size && dependencies.chromeWindowRows.length === 0) return;
    taskChromeRows.clear();
    dependencies.chromeWindowRows = [];
    dependencies.panels.conversationsChanged();
    paintDelegateCards();
    dependencies.browserEntry?.paint();
  }

  /**
   * 「Chrome の窓を見る」: 今の会話の子なら、会話を移らずに右パネルで子の Chrome を映す（上の列の会話の題で親へ戻れる）。
   * 今の会話の子でなければ（Channels のスレッドのカードなど）、子の会話へ移ってから開く（会話が替わる時に閉じるので、移った後に開く）
   */
  async function openChildChromeWindow(sessionId) {
    if (visibleSession() && dependencies.chromeWindowRows.some(row => row.sessionId === sessionId && row.taskId)) {
      void dependencies.panels.openBrowserScreen(sessionId, { anchor: $('browserEntry') }).catch(dependencies.reportPanelError);
      return;
    }
    // 窓が右パネルの行に無い（Channels のスレッドのカードなど）: 子の会話をモーダルで開いてから、モーダルの入口で映す
    await openConversation(sessionId);
    if (modalPaneTarget() === sessionId) dependencies.modalRightPane.open();
  }

  /** カードの ×。引き継ぎ中・依頼待ちの窓は確かめてから閉じる。閉じている間は押せない */
  function closeChildChromeWindow(row, anchor) {
    const id = row.sessionId;
    if (closingChildWindows.has(id)) return;
    const run = async () => {
      if (closingChildWindows.has(id)) return;
      closingChildWindows.add(id);
      paintDelegateCards();
      try {
        const result = await conversationSupport.closeChrome(id);
        if (result?.failed) notify(t('browser.chromeWindow.closeFailed'));
      } catch (error) { notify(error?.message ?? String(error)); }
      finally { closingChildWindows.delete(id); refreshTaskChromeWindows(); paintDelegateCards(); }
    };
    const live = taskChromeRows.get(row.taskId) ?? row;
    confirmCloseWindow({ risk: closeRiskOf({ state: live.state, waiting: live.waiting === true || handoffWaiting(id) }), run, anchor, t,
      showMenu: (x, y, items, title) => showMenu(x, y, items, title) });
  }

  async function refreshTaskChromeWindows({ opening = false } = {}) {
    const sessionId = visibleSession();
    const request = ++taskChromeRequest;
    changeTaskChromeOwner(sessionId);
    if (!sessionId || runtime?.conversationOnly || (!opening && !dependencies.rightPane.isOpen() && !$('workDialog').open)) return;
    const rows = await conversationSupport.chromeWindows(sessionId).catch(() => []);
    if (request !== taskChromeRequest || visibleSession() !== sessionId) return;
    taskChromeRows.clear();
    dependencies.chromeWindowRows = Array.isArray(rows) ? rows : [];
    for (const row of dependencies.chromeWindowRows) if (row.taskId) taskChromeRows.set(row.taskId, row);
    dependencies.panels.conversationsChanged();
    paintDelegateCards();
    dependencies.browserEntry?.paint();
  }

  return {
    taskChromeRows, openChildChromeWindow, closeChildChromeWindow, refreshTaskChromeWindows,
    closingChildWindows, handoffWaiting,
  };
}
