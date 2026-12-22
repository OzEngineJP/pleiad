import { createConversationBrowserWindows } from '../../web/ui/side-tools/browser-windows.mjs';
import { visiblePanelSession } from '../../web/ui/side-tools/visible-session.mjs';

export const name = 'thread-browser-windows';
export const title = 'スレッド・DM の右パネルのブラウザー: 見ている会話の子の窓一覧を取り、遅れた返事を捨てる';

function harness({ rows = {}, chromeWindows = null, current = 'chat', visible = 'chat' } = {}) {
  const state = { current, waitingCards: new Map() };
  const workDialog = { open: false };
  const calls = [], opened = [], screens = [], closed = [];
  let paints = 0, conversationPaints = 0, entryPaints = 0;
  const deps = {
    state, runtime: {}, visibleSession: () => visible,
    $: () => workDialog,
    openConversation: async id => { opened.push(id); },
    modalPaneTarget: () => null,
    paintDelegateCards: () => { paints++; },
    conversationSupport: {
      chromeWindows: chromeWindows ?? (async sessionId => { calls.push(sessionId); return rows[sessionId] ?? []; }),
      closeChrome: async id => { closed.push(id); return {}; },
    },
    showMenu: () => {},
    panels: {
      conversationsChanged: () => { conversationPaints++; },
      openBrowserScreen: async id => { screens.push(id); },
    },
    reportPanelError: () => {},
    rightPane: { isOpen: () => true },
    browserEntry: { paint() { entryPaints++; } },
    modalRightPane: { open() {} },
    chromeWindowRows: [],
  };
  const api = createConversationBrowserWindows(deps);
  return { api, deps, state, calls, opened, screens, closed, rows,
    get paints() { return paints; },
    get conversationPaints() { return conversationPaints; },
    get entryPaints() { return entryPaints; },
    get visible() { return visible; },
    set visible(value) { visible = value; },
  };
}

export default async function (t) {
  // visiblePanelSession: 既存の channelsUi.panelSession を、Channels の面を見ているときだけ使う
  {
    const state = { current: 'chat' };
    const channels = { tab: 'channels', panelSession: () => 'thread-bot' };
    t.ok('チャットでは今までどおりチャットの会話', visiblePanelSession(state, { ...channels, tab: 'chats' }) === 'chat');
    t.ok('スレッドではその bot の会話', visiblePanelSession(state, channels) === 'thread-bot');
    t.ok('DM では DM の会話', visiblePanelSession(state, { tab: 'channels', panelSession: () => 'dm-session' }) === 'dm-session');
    t.ok('会話の無いチャンネル面では親を付けない', visiblePanelSession(state, { tab: 'channels', panelSession: () => null }) === null);
    t.ok('チャットもスレッドの会話も無ければ無し', visiblePanelSession({ current: null }, { tab: 'channels', panelSession: () => null }) === null);
  }

  // 1. チャットで親を開く: 親の一覧を取り、直接の子が並ぶ
  {
    const h = harness({ rows: { chat: [{ sessionId: 'chat-child', taskId: 'chat-task', windows: 1, title: 'chat child' }] } });
    await h.api.refreshTaskChromeWindows({ opening: true });
    t.ok('チャットではチャットの会話の一覧を取る', h.calls.join(',') === 'chat', h.calls.join(','));
    t.ok('チャットの子が委譲カードの行に並ぶ', h.deps.chromeWindowRows.length === 1 && h.deps.chromeWindowRows[0].sessionId === 'chat-child'
      && h.api.taskChromeRows.get('chat-task')?.sessionId === 'chat-child', JSON.stringify(h.deps.chromeWindowRows));
  }

  {
    const h = harness({ rows: { chat: [{ sessionId: 'chat-child', taskId: 'chat-task', windows: 1 }] } });
    h.deps.rightPane.isOpen = () => false;
    await h.api.refreshTaskChromeWindows();
    t.ok('消す行の無い持ち主替えでは描き直さない', h.paints === 0 && h.conversationPaints === 0 && h.entryPaints === 0,
      JSON.stringify({ paints: h.paints, conversations: h.conversationPaints, entry: h.entryPaints }));
    t.ok('パネルが閉じていれば一覧も取らない', h.calls.length === 0, h.calls.join(','));
  }

  // 2. チャットを開いたあとスレッドを開く: スレッドの bot の会話の一覧へ替わり、チャットの子は残らない
  {
    const h = harness({
      rows: {
        chat: [{ sessionId: 'chat-child', taskId: 'chat-task', windows: 1, title: 'chat child' }],
        bot: [{ sessionId: 'thread-child', taskId: 'thread-task', windows: 1, title: 'thread child' }],
      },
    });
    await h.api.refreshTaskChromeWindows({ opening: true });
    h.visible = 'bot';
    const moving = h.api.refreshTaskChromeWindows({ opening: true });
    t.ok('スレッドへ移った直後は、返事を待つ間もチャットの子を残さない', h.deps.chromeWindowRows.length === 0 && !h.api.taskChromeRows.has('chat-task'),
      JSON.stringify(h.deps.chromeWindowRows));
    await moving;
    t.ok('スレッドでは bot の会話の一覧を取り直す', h.calls.join(',') === 'chat,bot', h.calls.join(','));
    t.ok('並ぶのはスレッドの子だけで、チャットの子は残らない', h.deps.chromeWindowRows.length === 1 && h.deps.chromeWindowRows[0].sessionId === 'thread-child',
      JSON.stringify(h.deps.chromeWindowRows));
    await h.api.refreshTaskChromeWindows({ opening: true });
    t.ok('同じ会話の取り直しでは、届いている子を空にしない', h.deps.chromeWindowRows.length === 1 && h.deps.chromeWindowRows[0].sessionId === 'thread-child',
      JSON.stringify(h.deps.chromeWindowRows));
    await h.api.openChildChromeWindow('thread-child');
    t.ok('委譲カードの「見る」は会話を移らず右パネルで子を映す', h.screens.join(',') === 'thread-child' && h.opened.length === 0,
      JSON.stringify({ screens: h.screens, opened: h.opened }));
    const row = h.api.taskChromeRows.get('thread-task');
    h.api.closeChildChromeWindow(row, null);
    await new Promise(resolve => setTimeout(resolve, 0));
    t.ok('委譲カードの「閉じる」はスレッドの子の窓を閉じる', h.closed.includes('thread-child'), h.closed.join(','));
  }

  // 3. チャットを選んでいないときにスレッドを開く: 親が無くても bot の会話の一覧を取る
  {
    const h = harness({ current: null, visible: 'bot', rows: { bot: [{ sessionId: 'thread-child', taskId: 'thread-task', windows: 1 }] } });
    await h.api.refreshTaskChromeWindows({ opening: true });
    t.ok('チャット未選択でもスレッドの bot の会話の一覧を取る', h.calls.join(',') === 'bot' && h.deps.chromeWindowRows[0]?.sessionId === 'thread-child',
      JSON.stringify({ calls: h.calls, rows: h.deps.chromeWindowRows }));
  }

  // DM: DM の会話の一覧を取る
  {
    const h = harness({ current: null, visible: 'dm-session', rows: { 'dm-session': [{ sessionId: 'dm-child', taskId: 'dm-task', windows: 1 }] } });
    await h.api.refreshTaskChromeWindows({ opening: true });
    t.ok('DM では DM の会話の一覧を取る', h.calls.join(',') === 'dm-session' && h.deps.chromeWindowRows[0]?.sessionId === 'dm-child',
      JSON.stringify({ calls: h.calls, rows: h.deps.chromeWindowRows }));
  }

  // スレッドを切り替えたあとに、前のスレッドの返事が遅れて届いても上書きしない
  {
    let finishBot;
    const pending = new Promise(resolve => { finishBot = resolve; });
    const h = harness({
      current: 'chat', visible: 'bot',
      rows: {
        bot: [{ sessionId: 'old-child', taskId: 'old-task', windows: 1 }],
        bot2: [{ sessionId: 'new-child', taskId: 'new-task', windows: 1 }],
      },
      chromeWindows: async sessionId => {
        h.calls.push(sessionId);
        if (sessionId === 'bot') return pending;
        return h.rows[sessionId] ?? [];
      },
    });
    const first = h.api.refreshTaskChromeWindows({ opening: true });
    h.visible = 'bot2';
    finishBot(h.rows.bot);
    await first;
    t.ok('切り替えたあとに届いた前のスレッドの返事は捨てる', h.deps.chromeWindowRows.length === 0 && !h.api.taskChromeRows.has('old-task'),
      JSON.stringify(h.deps.chromeWindowRows));
    await h.api.refreshTaskChromeWindows({ opening: true });
    t.ok('切り替え先のスレッドの一覧は取り直せる', h.deps.chromeWindowRows[0]?.sessionId === 'new-child' && h.api.taskChromeRows.has('new-task'),
      JSON.stringify(h.deps.chromeWindowRows));
  }
}
