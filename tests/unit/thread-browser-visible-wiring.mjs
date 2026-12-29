// スレッドを見ているときの右パネルのブラウザー: 実物の mountConversationSideTools を通し、
// state.current（Chats）と見ている会話（スレッドの bot）が別でも、開く会話が食い違わないこと。
// web/ui/side-tools/panel.mjs は拡張子なしで TSX を読むので、loadReactView で束ねて実物を読む。
import { createRoot } from '../lib/react-views.mjs';
import { loadReactView } from '../lib/load-react-view.mjs';
import { makeEnv } from '../lib/window-env.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { createConversationBrowserWindows } from '../../web/ui/side-tools/browser-windows.mjs';
import { chromeControlStore } from '../../web/chrome-control.mjs';
import { lang, setLanguage } from '../../web/i18n.mjs';

export const name = 'thread-browser-visible-wiring';
export const title = 'スレッドの右パネルの配線: 閉じたパネルからページ・入口・窓から戻す、のどれでも bot の会話を開く（Chats を開かない）';

const HOST = 'aaaaaaaaaaaaaaaaaaaaaaaaaa';
const HASH = 'd'.repeat(64);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
async function until(check, limit = 100) {
  for (let i = 0; i < limit; i++) {
    const value = check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return check();
}

function linkStatus() {
  return { show() {}, hide() {}, dispose() {} };
}

function installBrowserGlobals(window) {
  const saved = new Map();
  const put = (key, value) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  put('location', window.location);
  put('navigator', window.navigator);
  put('matchMedia', query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
  put('requestAnimationFrame', window.requestAnimationFrame.bind(window));
  put('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  put('MutationObserver', window.MutationObserver);
  put('Event', window.Event);
  put('CustomEvent', window.CustomEvent);
  put('MouseEvent', window.MouseEvent);
  put('KeyboardEvent', window.KeyboardEvent);
  put('AbortController', window.AbortController);
  put('AbortSignal', window.AbortSignal);
  put('addEventListener', window.addEventListener.bind(window));
  put('removeEventListener', window.removeEventListener.bind(window));
  put('getComputedStyle', window.getComputedStyle.bind(window));
  put('innerWidth', window.innerWidth);
  put('innerHeight', window.innerHeight);
  for (const key of ['attachEvent', 'detachEvent']) {
    if (!(key in window.HTMLElement.prototype)) Object.defineProperty(window.HTMLElement.prototype, key, { value: () => {}, configurable: true });
  }
  return () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
}

function previewBridge(held = []) {
  const bridge = {
    sent: [], chromeRequest: null, receive: null,
    open: async () => true,
    chromeHeld: () => held,
    chromeSync() {}, chromeDrop() {}, chromeSend(message) { this.sent.push(message); },
    onChromeRequest(fn) { this.chromeRequest = fn; return () => {}; },
    onReceive(fn) { this.receive = fn; return () => {}; },
    onPanelHot() { return () => {}; }, onNotice() { return () => {}; }, onPageRequest() { return () => {}; },
    pageReply() {}, panelStrip() {}, panelDrag() {}, panelDrop: async () => ({ accepted: false }),
  };
  return bridge;
}

async function cases(t) {
  const { mountConversationSideTools } = await loadReactView(new URL('../../web/ui/side-tools/panel.mjs', import.meta.url));

  function rig({ current = 'chat', visible = 'bot', held = [], agentName = () => 'bot', hostOfSession = () => HOST } = {}) {
    let visibleNow = visible;
    const env = makeEnv({ url: 'http://localhost/' });
    document.body.append(document.createElement('main'));
    const undoGlobals = installBrowserGlobals(env.window);
    setOwnHostSource(() => HOST);
    const bridge = previewBridge(held);
    globalThis.plyDesktop = { previewWindows: bridge };
    const requests = [];
    const rows = [{ sessionId: 'thread-child', taskId: 'thread-task', windows: 1, title: 'thread child' }];
    let chromeWindowRows = visibleNow === 'bot' ? [...rows] : [];
    const chromeCalls = [], delegatePaints = [], entryPaints = [];
    const workDialog = document.createElement('dialog');
    const bannerHost = document.createElement('div');
    let browserWindows = null;
    const panels = mountConversationSideTools({
      createRoot, mountLinkStatus: linkStatus,
      request: async (command, args) => {
        requests.push({ command, args });
        if (command === 'pageOpen') return { kind: 'viz', hash: args.hash, entry: args.entry, title: args.title, url: `http://f0123456789abcdef.localhost:23456/viz/${args.hash}/${args.entry}` };
        if (command === 'resolvePath') return { path: args.path };
        if (command === 'chromeNavigate') return { targetId: `nav-${requests.length}`, sessionId: args.sessionId };
        if (command === 'browserScreencast') return { state: { sequence: 1, suspended: false, tabId: 'T', agentTabId: 'T' } };
        return {};
      },
      currentSession: () => current,
      visibleSession: () => visibleNow,
      workingDirectory: () => '/w',
      getContext: () => ({ sessionId: 'bot' }),
      knownSession: () => true,
      useFile: () => false, useText: () => {}, jump: () => false,
      showMenu: () => {}, notify: () => {},
      getCapabilities: () => ({ browserUnify: true }),
      onLayout: () => {}, onMotion: () => {}, osActions: () => false,
      fetchForSession: async () => new Response('', { status: 404 }),
      hostOfSession,
      onBrowserDestination: () => { void browserWindows?.refreshTaskChromeWindows(); },
      browserOptions: {
        banner: bannerHost,
        unify: {
          conversations: () => chromeWindowRows,
          waiting: () => false,
          agentName,
        },
      },
      commentScopes: () => ({ bot: 'thread:channel/thread' }),
    });
    browserWindows = createConversationBrowserWindows({
      state: { current, waitingCards: new Map() }, runtime: {}, visibleSession: () => visibleNow,
      get chromeWindowRows() { return chromeWindowRows; }, set chromeWindowRows(value) { chromeWindowRows = value; },
      panels,
      $: () => workDialog,
      openConversation: async () => {}, modalPaneTarget: () => null,
      paintDelegateCards: () => { delegatePaints.push(chromeWindowRows.length); },
      conversationSupport: {
        chromeWindows: async sessionId => { chromeCalls.push(sessionId); return sessionId === 'bot' ? rows : []; },
        closeChrome: async () => ({}),
      },
      showMenu: () => {},
      reportPanelError: () => {},
      rightPane: { isOpen: () => panels.isBrowserOpen() },
      browserEntry: { paint() { entryPaints.push(chromeWindowRows.length); } },
      modalRightPane: { open() {} },
    });
    return {
      panels, requests, rows, bridge, env, browserWindows, chromeCalls, delegatePaints, entryPaints,
      setVisible(value) { visibleNow = value; },
      input: () => document.querySelector('.bu-conv input'),
      banner: () => bannerHost.querySelector('.cc-banner'),
      chromeRows: () => chromeWindowRows,
      async dispose() {
        panels.dispose();
        await flush();
        chromeControlStore.clear();
        delete globalThis.plyDesktop;
        setOwnHostSource(null);
        undoGlobals();
        await env.restore();
      },
    };
  }

  // 主の画面を読み直す。窓の宣言への返事は、部品の読み込み前に一度しか届かない。
  {
    const sessionId = 'same', remote = 'b'.repeat(26);
    let host = HOST, name = '';
    const r = rig({ held: [sessionId, { sessionId, hostId: remote }], agentName: () => name, hostOfSession: () => host });
    try {
      const refs = [[HOST, 'A'], [remote, 'B']];
      for (const [source, title] of refs) {
        const tab = { targetId: 'T', title, url: 'https://example.test/' + title };
        r.panels.onEvent({ type: 'tab:info', sessionId, reset: true, tabs: [tab] }, source);
        r.panels.onEvent({ type: 'tab:holder', sessionId, targetId: 'T', holder: 'human' }, source);
      }
      await until(() => r.bridge.chromeRequest);
      for (const [source, title] of refs) {
        const hostId = source === HOST ? undefined : source;
        const control = () => r.bridge.sent.findLast(m => m.hostId === hostId && m.message.type === 'control')?.message;
        r.bridge.chromeRequest({ sessionId, hostId, method: 'start' });
        await flush();
        const shown = control();
        t.ok(title + ' 読み直しても操作中のまま題と URL を復元', shown?.viewOnly === false && shown.title === title && shown.url === 'https://example.test/' + title, JSON.stringify(shown));
        r.panels.onEvent({ type: 'tab:holder', sessionId, targetId: 'T', holder: 'ai' }, source);
        host = source;
        name = 'Agent ' + title;
        r.panels.conversationsChanged();
        t.ok(title + ' 一覧が届けば名前を更新', control()?.badge.name === name);
        host = source === HOST ? remote : HOST;
        name = 'other';
        r.panels.conversationsChanged();
        r.panels.windowBrowserEvent({ type: 'tab:info', sessionId, targetId: 'T', title: 'next' }, source);
        t.ok(title + ' 同じ番号の別ホストに移っても名前を保持', control()?.badge.name === 'Agent ' + title);
      }
    } finally { await r.dispose(); }
  }

  const viz = () => ({ sessionId: 'bot', kind: 'viz', vizHash: HASH, entry: 'index.html', title: '集計' });

  // 1. 閉じたパネルからページを開く: 欄と切替は bot（Chats の chat ではない）
  {
    const r = rig();
    try {
      await r.panels.openPage(viz());
      await flush();
      t.ok('閉じたパネルからページを開くと bot の会話が開く',
        r.panels.isBrowserOpen('bot') && !r.panels.isBrowserOpen('chat'),
        `bot=${r.panels.isBrowserOpen('bot')} chat=${r.panels.isBrowserOpen('chat')}`);
      const input = r.input();
      t.ok('会話の切替の「この会話」は bot を指す',
        input?.value === 'この会話' && input?.title === 'bot',
        JSON.stringify({ value: input?.value, title: input?.title }));
    } finally { await r.dispose(); }
  }

  // 2. 入口（openEntry）: 窓のある bot を開く。チャット未選択でも bot を開く
  for (const current of ['chat', null]) {
    const r = rig({ current });
    try {
      r.panels.onEvent({ type: 'chromeWindow', sessionId: 'bot', windows: 1, windowIds: [7], currentWindowId: 7 });
      await r.panels.openBrowser('bot');
      await flush();
      t.ok(`入口は bot の会話を開く（state.current=${current}）`,
        r.panels.isBrowserOpen('bot') && !r.panels.isBrowserOpen('chat'),
        `bot=${r.panels.isBrowserOpen('bot')} chat=${r.panels.isBrowserOpen('chat')}`);
      t.ok(`入口で開いたあとの「この会話」も bot を指す（state.current=${current}）`,
        r.input()?.title === 'bot', JSON.stringify({ value: r.input()?.value, title: r.input()?.title }));
    } finally { await r.dispose(); }
  }

  // 3. プレビューの窓から右パネルへ戻す: パネルが閉じていても bot を開く。チャット未選択でも同じ
  for (const current of ['chat', null]) {
    const r = rig({ current, held: ['bot'] });
    try {
      await until(() => r.bridge.chromeRequest && r.bridge.receive);
      r.panels.onEvent({ type: 'chromeWindow', sessionId: 'bot', windows: 1, windowIds: [7], currentWindowId: 7 });
      r.bridge.receive({ url: '', title: '', sessionId: 'bot', kind: 'chrome' });
      await flush(); await flush();
      t.ok(`窓から右パネルへ戻すと bot の会話が開く（state.current=${current}）`,
        r.panels.isBrowserOpen('bot') && !r.panels.isBrowserOpen('chat'),
        `bot=${r.panels.isBrowserOpen('bot')} chat=${r.panels.isBrowserOpen('chat')}`);
    } finally { await r.dispose(); }
  }

  // 4. 行き先ごとの開閉の記憶: チャット→スレッド→別のスレッド→戻す。開いた直後に閉じず、前の会話を映したままにしない
  {
    const r = rig({ current: 'chat', visible: 'chat' });
    try {
      for (const id of ['chat', 'bot', 'bot2']) r.panels.onEvent({ type: 'chromeWindow', sessionId: id, windows: 1, windowIds: [7], currentWindowId: 7 });
      await r.panels.openBrowser('chat');
      await flush();
      t.ok('チャットで開いたパネルはチャットを映す', r.panels.isBrowserOpen('chat'));

      r.setVisible('bot');
      r.panels.browserDestinationChanged('bot');
      await flush();
      t.ok('開いたことのないスレッドへ移ると閉じ、チャットを映したままにしない', !r.panels.isBrowserOpen());
      await r.panels.openBrowser('bot');
      await flush();
      t.ok('スレッドで開いたパネルは bot を映す', r.panels.isBrowserOpen('bot'));

      r.setVisible('bot2');
      r.panels.browserDestinationChanged('bot2');
      await flush();
      t.ok('別のスレッドへ移ると閉じ、前のスレッドを映したままにしない', !r.panels.isBrowserOpen());
      r.setVisible('bot');
      r.panels.browserDestinationChanged('bot');
      await flush();
      t.ok('開いていたスレッドへ戻ると bot を開き直す', r.panels.isBrowserOpen('bot'));
      r.setVisible('chat');
      r.panels.browserDestinationChanged('chat');
      await flush();
      t.ok('チャットへ戻ると、開いていたチャットを開き直す', r.panels.isBrowserOpen('chat'));
    } finally { await r.dispose(); }
  }

  // 5. 作業のダイアログを閉じると、開いていた親のブラウザーへ戻す。チャットでは今までどおり、スレッドでは bot へ戻す
  for (const [label, visible, parent] of [['チャット', 'chat', 'chat'], ['スレッド', 'bot', 'bot']]) {
    const r = rig({ current: 'chat', visible });
    try {
      for (const id of [parent, 'child']) r.panels.onEvent({ type: 'chromeWindow', sessionId: id, windows: 1, windowIds: [7], currentWindowId: 7 });
      await r.panels.openBrowser(parent);
      await flush();
      const dialog = document.createElement('dialog');
      const slot = document.createElement('div');
      const opener = document.createElement('button');
      dialog.append(slot); document.body.append(dialog, opener);
      const disposeChild = r.panels.mountChild({ sessionId: 'child', dialog, slot, opener });
      await r.panels.openBrowser('child');
      await flush();
      t.ok(`${label}の作業では子のブラウザーを映す`, r.panels.isBrowserOpen('child'));
      disposeChild();
      await until(() => r.panels.isBrowserOpen(parent));
      t.ok(`${label}の作業を閉じると親のブラウザーへ戻す`, r.panels.isBrowserOpen(parent),
        `parent=${r.panels.isBrowserOpen(parent)} child=${r.panels.isBrowserOpen('child')}`);
    } finally { await r.dispose(); }
  }

  {
    const r = rig({ current: 'chat', visible: 'chat' });
    try {
      for (const id of ['chat', 'bot']) r.panels.onEvent({ type: 'chromeWindow', sessionId: id, windows: 1, windowIds: [7], currentWindowId: 7 });
      r.setVisible('bot');
      r.panels.browserDestinationChanged('bot');
      await flush();
      await r.panels.openBrowser('bot');
      await flush();
      r.setVisible('chat');
      r.panels.browserDestinationChanged('chat');
      await flush();
      t.ok('チャットではパネルが閉じている', !r.panels.isBrowserOpen());

      r.chromeCalls.length = 0;
      r.setVisible('bot');
      r.panels.browserDestinationChanged('bot');
      await until(() => r.chromeRows().length === 1);
      await flush();
      t.ok('開いていたスレッドへ戻るとパネルが開く', r.panels.isBrowserOpen('bot'));
      t.ok('スレッドの子の一覧を 1 回だけ取る', r.chromeCalls.join(',') === 'bot', r.chromeCalls.join(','));
      t.ok('取った子が右パネルの一覧に並ぶ', r.chromeRows()[0]?.sessionId === 'thread-child', JSON.stringify(r.chromeRows()));
      const input = r.input();
      input?.focus();
      const labels = [...document.querySelectorAll('.bu-conv .clist li .txt')].map(node => node.textContent);
      input?.blur();
      t.ok('切替にもスレッドの子が並ぶ', labels.includes('thread child'), JSON.stringify(labels));
      const beforeRepeat = r.chromeCalls.length;
      r.panels.browserDestinationChanged('bot');
      await flush();
      t.ok('同じ行き先の通知では取り直さない', r.chromeCalls.length === beforeRepeat,
        `before=${beforeRepeat} after=${r.chromeCalls.length}`);
    } finally { await r.dispose(); }
  }

  {
    const r = rig({ current: 'chat', visible: 'chat' });
    try {
      r.panels.onEvent({ type: 'chromeWindow', sessionId: 'chat', windows: 1, windowIds: [7], currentWindowId: 7 });
      await r.panels.openBrowser('chat');
      r.panels.closeBrowser();
      await flush();
      r.panels.onEvent({ type: 'chromeControl', sessionId: 'chat', state: 'paused', since: 1, by: 'pc' });
      await until(() => r.banner() && !r.banner().hidden);
      t.ok('前提: チャットでは一時停止の帯が出ている', Boolean(r.banner() && !r.banner().hidden));

      r.setVisible('bot');
      r.panels.browserDestinationChanged('bot');
      r.panels.onEvent({ type: 'chromeControl', sessionId: 'bot', state: 'paused', since: 1, by: 'pc' });
      await flush();
      r.setVisible('chat');
      r.panels.browserDestinationChanged('chat');
      await flush();
      t.ok('チャットが一時停止のままなら、戻ったとき帯が出ている', Boolean(r.banner() && !r.banner().hidden),
        `hidden=${r.banner()?.hidden}`);
    } finally { await r.dispose(); }
  }

  {
    const r = rig({ current: 'chat', visible: 'chat' });
    try {
      r.panels.onEvent({ type: 'chromeWindow', sessionId: 'chat', windows: 1, windowIds: [7], currentWindowId: 7 });
      await r.panels.openBrowser('chat');
      r.panels.closeBrowser();
      await flush();
      r.panels.onEvent({ type: 'chromeControl', sessionId: 'chat', state: 'paused', since: 1, by: 'pc' });
      await until(() => r.banner() && !r.banner().hidden);
      t.ok('前提: 2 つ目もチャットでは帯が出ている', Boolean(r.banner() && !r.banner().hidden));

      r.setVisible('bot');
      r.panels.browserDestinationChanged('bot');
      await flush();
      r.panels.onEvent({ type: 'chromeControl', sessionId: 'chat', state: 'idle' });
      await flush();
      r.setVisible('chat');
      r.panels.browserDestinationChanged('chat');
      await flush();
      t.ok('スレッドにいる間にチャットが idle なら、戻ったとき帯は消えている', Boolean(r.banner()?.hidden),
        `hidden=${r.banner()?.hidden}`);
    } finally { await r.dispose(); }
  }
}

export default async function (t) {
  const previousLanguage = lang;
  try {
    await setLanguage('ja');
    await cases(t);
  } finally { await setLanguage(previousLanguage); }
}
