import { createSideToolOperations } from '../../web/ui/data/side-tools.mjs';
// 欄が別の会話を映しているときのタブの開き方（実の web/browser-unify.mjs と右の欄の代役）。
// チャンネルのスレッドの可視化は bot の会話にページタブを作る。欄は Chats で最後に開いた会話を映しているので、
// openTab・focusTab が「欄の会話と同じときだけ選んで開く」だと、bot の会話にタブが黙って増えるだけで欄が開かなかった（「ページで開く」が反応しない）。
// 別の会話なら、欄をその会話に向けて開いて（chrome-panel の open の { target }。openEntry と同じ）からタブを選ぶ。同じ会話なら今までどおり target を付けない
import { N } from '../lib/dom-stub.mjs';
import { createBrowserUnify } from '../../web/browser-unify.mjs';
import { createBrowserTabPresentation, createFileTreePresentation, mountBrowserTreeFrame, mountAddressLocation, mountAddressToolbar, mountBrowserPageStatus, mountBrowserControlBadge } from '../lib/browser-tab-fixture.mjs';
import { lang, setLanguage } from '../../web/i18n.mjs';

export const name = 'browser-unify-other-session';
export const title = '別の会話のタブ: openTab・focusTab は欄をその会話に向けて開いてからタブを選ぶ（スレッドの可視化の「ページで開く」）・同じ会話は今までどおり';

const ISOLATED = 'http://f0123456789abcdef.localhost:23456';
const HASH = 'a'.repeat(64);

/** browser-unify が触る面を代役へ足す。同じ worker のほかの suite へ残さないよう元に戻す */
function browserEnv() {
  const doc = globalThis.document;
  const restore = [];
  const iframes = [];
  const put = (obj, key, value) => { restore.push([obj, key, Object.getOwnPropertyDescriptor(obj, key)]); obj[key] = value; };
  put(doc, 'head', new N('head'));
  put(doc, 'body', new N('body'));
  put(doc, 'getElementById', () => null);
  put(doc, 'querySelector', () => null);
  put(doc, 'querySelectorAll', () => []);
  put(doc, 'addEventListener', () => {});
  put(doc, 'removeEventListener', () => {});
  put(doc, 'dispatchEvent', () => true);
  put(doc, 'createTextNode', text => ({ textContent: String(text), outerHTML: String(text), shown: String(text), children: [], parent: null, dataset: {}, matches: () => false, remove() {} }));
  const make = doc.createElement;
  put(doc, 'createElement', tag => {
    const node = make(tag);
    if (String(tag).toLowerCase() === 'iframe') {
      node.contentWindow = { postMessage() {}, location: { get href() { return node.src; } }, document: new N('document') };
      iframes.push(node);
    }
    return node;
  });
  put(globalThis, 'window', { addEventListener() {}, removeEventListener() {} });
  put(globalThis, 'ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  put(globalThis, 'CustomEvent', class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init?.detail ?? null; } });
  put(globalThis, 'matchMedia', query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
  return { iframes, undo:() => { for (const [obj, key, descriptor] of restore.reverse()) { if (descriptor) Object.defineProperty(obj, key, descriptor); else delete obj[key]; } } };
}

/**
 * 右の欄の代役（web/chrome-panel.mjs の open と同じ向き方）: target を付けて開くと、閉じていれば開き、開いていれば映す会話だけ替える。
 * どちらも sessionId をその場で替える。開いた呼び出しを opens に残す
 */
function pane(sessionId) {
  return { sessionId, tabId: null, host: null, opened: false, opens: [],
    isOpen() { return this.opened; },
    open(element = null, { target = null } = {}) { this.opens.push({ target }); this.opened = true; if (target) this.sessionId = target; },
    close() { this.opened = false; },
    mountBrowserChrome() {}, mountPage(host) { this.host = host; }, cancelTabPin() {},
    onOpenChange() {}, onTargetChange() {}, onTabChange() {} };
}

async function cases(t) {
  const env = browserEnv();
  const undo = env.undo;
  const uis = [];
  try {
    const rig = ({ pagesFor = () => true, openPage, current = 'chat', commentScope, notify, conversations } = {}) => {
      const currentOf = typeof current === 'function' ? current : () => current;
      const conversationsOf = typeof conversations === 'function' ? conversations : () => conversations ?? [];
      const box = pane(currentOf());   // 欄は Chats で最後に開いた会話を映している
      const commands = [];
      const ui = createBrowserUnify({ createBrowserTabPresentation, createFileTreePresentation, mountBrowserTreeFrame, mountAddressLocation, mountAddressToolbar, mountBrowserPageStatus, mountBrowserControlBadge,
        state: { current: currentOf(), cwd: '/w' }, currentSession: currentOf, chrome: () => box, notify: notify ?? (() => {}), showMenu: () => {}, pagesFor, conversations: conversationsOf,
        ...(commentScope ? { commentScope } : {}),
        operations: { ...createSideToolOperations({ request: async (command, args) => { commands.push({ command, args }); return {}; } }).browser, openPage: openPage ?? (async request => ({ kind: 'viz', hash: request.hash, entry: request.entry, title: request.title, url: `${ISOLATED}/viz/${request.hash}/${request.entry}` })) } });
      uis.push(ui);
      ui.capsChanged({ browserUnify: true });
      // 選ばれているタブ（タブの列の aria-selected）の id
      const selected = () => ui.root.querySelectorAll('.bu-tab-pick').find(node => node.getAttribute('aria-selected') === 'true')?.parent?.dataset?.target ?? null;
      const convInput = () => ui.root.querySelector('.bu-conv')?.querySelector('input') ?? null;
      const convRows = () => [...(ui.root.querySelector('.bu-conv')?.querySelector('.clist')?.children ?? [])].map(row => row.textContent);
      return { ui, box, selected, commands, convInput, convRows };
    };
    const viz = (sessionId, mark = '') => ({ sessionId, kind: 'viz', vizHash: mark ? `${HASH.slice(0, 63)}${mark}` : HASH, entry: 'index.html', title: '集計' });

    // 1. スレッドの可視化の「ページで開く」: bot の会話のタブを、欄を bot の会話に向けて開いてから選ぶ
    {
      const r = rig();
      const tab = await r.ui.openTab(viz('bot'));
      t.ok('別の会話のタブを開くと、欄をその会話に向けて開く（{ target }）',
        r.box.opened && r.box.opens.length > 0 && r.box.opens.every(o => o.target === 'bot') && r.box.sessionId === 'bot', JSON.stringify(r.box.opens));
      t.ok('向けた後に、開いたタブを選んで映す', tab?.sessionId === 'bot' && r.selected() === tab.targetId && r.box.host != null,
        JSON.stringify({ selected: r.selected(), tab: tab?.targetId, host: r.box.host != null }));

      // 2. 同じ可視化をもう一度（focusTab。file-preview.mjs が同じタブを使い回す）: 欄が別の会話（Chats）へ戻っていても、bot の会話へ向け直して選ぶ
      const other = await r.ui.openTab(viz('chat'));
      r.box.opens.length = 0;
      t.ok('前提: 欄が Chats の会話を映し直し、そのタブを選んでいる', r.box.sessionId === 'chat' && r.selected() === other?.targetId, JSON.stringify({ sessionId: r.box.sessionId, selected: r.selected() }));
      await r.ui.focusTab(tab, 'bot');
      t.ok('focusTab も別の会話なら欄をその会話に向けて開き、そのタブを選ぶ',
        r.box.opens.length > 0 && r.box.opens.every(o => o.target === 'bot') && r.box.sessionId === 'bot' && r.selected() === tab.targetId && r.selected() !== other?.targetId,
        JSON.stringify({ opens: r.box.opens, sessionId: r.box.sessionId, selected: r.selected() }));
    }

    // 3. 欄と同じ会話のタブは今までどおり（target を付けずに開く。映す会話を替えない）
    {
      const r = rig();
      const tab = await r.ui.openTab(viz('chat'));
      t.ok('同じ会話のタブは target を付けずに開いて選ぶ',
        r.box.opens.length === 1 && r.box.opens[0].target === null && r.box.sessionId === 'chat' && r.selected() === tab.targetId, JSON.stringify(r.box.opens));
      r.box.opens.length = 0;
      await r.ui.focusTab(tab, 'chat');
      t.ok('同じ会話の focusTab も target を付けない', r.box.opens.length === 1 && r.box.opens[0].target === null && r.box.sessionId === 'chat', JSON.stringify(r.box.opens));
    }

    // 3b. ページを開けないホストでは、欄を開いても空の「新しいタブ」を作らない
    {
      const r = rig({ pagesFor: id => id !== 'remote' });
      r.box.sessionId = 'remote';
      await r.ui.openEntry('remote');
      t.ok('ページを開けないホストでは空の新しいタブを作らない', r.ui.root.querySelectorAll('.bu-tab-pick').length === 0);
    }

    // 3c. ページを開けない会話を映している間も、手元の会話を持ち主とするタブは作る。戻ったときも閉じない
    {
      const r = rig({ pagesFor: id => id !== 'remote' });
      r.box.sessionId = 'remote';   // 欄はほかの PC の会話を映している
      const localNew = new URL('/_pleiad/s/chat/new', globalThis.location.href).href;
      const tab = await r.ui.openTab({ sessionId:'chat', url:localNew });
      t.ok('ほかの PC の会話を映している間も、手元の会話を持ち主とするタブを作る',
        tab?.sessionId === 'chat' && tab.local === true && r.ui.tabsOf('chat').some(item => item.targetId === tab.targetId), JSON.stringify(tab));
      r.ui.sessionChanged('remote');
      t.ok('ほかの PC の会話へ移っても手元の会話のタブは閉じない',
        r.ui.tabsOf('chat').some(item => item.targetId === tab.targetId && item.local === true));
      r.ui.capsChanged(null);   // 手元の機能がまだ無い（読み込み前）の形でも、開けるかの判定を変えない
      r.ui.sessionChanged('chat');
      t.ok('手元の会話へ戻っても local のタブを閉じない',
        r.ui.tabsOf('chat').some(item => item.targetId === tab.targetId && item.local === true));
    }

    // 3d. 欄が手元の会話を映している（開く会話と別）ときも、ページを開けないホストでは Chrome の窓を開かせない。
    // つなぎ先の会話を開いただけで向こうの PC に Chrome が立つのは、この分岐（chromeNavigate action:'new'）からだった
    {
      const r = rig({ pagesFor: id => id !== 'remote' });   // 欄は chat（手元の会話）を映したまま
      await r.ui.openEntry('remote');
      t.ok('ページを開けないホストでは、欄が別の会話を映していても chromeNavigate を送らない',
        !r.commands.some(c => c.command === 'chromeNavigate'), JSON.stringify(r.commands));
      t.ok('タブも作らない', r.ui.root.querySelectorAll('.bu-tab-pick').length === 0);
    }

    // 3e. 対照: ページを開ける会話では、欄が別の会話を映しているとき新しいタブを頼む（今までどおり）
    {
      const r = rig();
      await r.ui.openEntry('other');
      t.ok('ページを開ける会話では chromeNavigate action:new を送る',
        r.commands.some(c => c.command === 'chromeNavigate' && c.args?.action === 'new' && c.args?.sessionId === 'other'), JSON.stringify(r.commands));
    }

    // 4. 会話ごとの選択: bot で 2 枚目を選んだあと Chats のタブを開き、bot の欄を開き直すと 2 枚目へ戻る
    {
      const r = rig();
      await r.ui.openTab(viz('bot', '1'));
      const second = await r.ui.openTab(viz('bot', '2'));
      t.ok('前提: bot の 2 枚目を選んでいる', r.selected() === second?.targetId, JSON.stringify({ selected: r.selected(), second: second?.targetId }));
      await r.ui.openTab(viz('chat'));
      r.box.sessionId = 'chat';   // 欄は Chats を映している（会話を移ったあと）
      await r.ui.openEntry('bot');
      t.ok('bot の欄を開き直すと、Chats の選択ではなく bot で選んでいたタブへ戻る',
        r.box.sessionId === 'bot' && r.selected() === second?.targetId, JSON.stringify({ sessionId: r.box.sessionId, selected: r.selected(), second: second?.targetId }));
    }

    // 5. 窓から戻ってくるタブは、タブの会話へ入れる。画面が別の会話を見ていても、右の欄を開いたり向け直したりしない
    {
      const savedDesktop = globalThis.pleiadDesktop;
      const savedAdd = globalThis.addEventListener, savedRemove = globalThis.removeEventListener;
      let receive = null;
      const requests = [];
      const bridge = {
        open: async () => 'w1', panelStrip() {}, panelDrag() {}, panelDrop() {}, onPanelHot() {}, onPageRequest() {},
        onReceive: fn => { receive = fn; return () => { receive = null; }; },
        onChromeRequest: () => () => {}, chromeSend() {}, chromeDrop() {}, chromeSync() {}, chromeHeld: async () => [],
      };
      globalThis.pleiadDesktop = { previewWindows: bridge };
      globalThis.addEventListener = () => {};
      globalThis.removeEventListener = () => {};
      try {
        const r = rig({ openPage: async request => {
          requests.push(request);
          return { kind: 'viz', hash: request.hash, entry: request.entry, title: request.title, url: `${ISOLATED}/viz/${request.hash}/${request.entry}` };
        } });
        const restoreUrl = `${ISOLATED}/viz/${HASH}/index.html`;
        const frameCount = env.iframes.length;
        receive({ url: restoreUrl, title: '集計', sessionId: 'bot' });
        for (let i = 0; i < 20 && !requests.length; i++) await new Promise(resolve => setTimeout(resolve, 0));
        t.ok('戻すタブの開きは、そのタブの会話へ向ける（pageOpen の会話）', requests[0]?.sessionId === 'bot', JSON.stringify(requests));
        for (let i = 0; i < 20 && !r.ui.tabsOf('bot').length; i++) await new Promise(resolve => setTimeout(resolve, 0));
        t.ok('戻ったタブは、その会話の右パネルの列へ入る', r.ui.tabsOf('bot').length === 1, JSON.stringify(r.ui.tabsOf('bot').map(tab => tab.targetId)));
        t.ok('別の会話を見ている間に戻したタブは、欄へ出す前に裏の枠で読み始める',
          env.iframes.length === frameCount + 1 && env.iframes.at(-1)?.src === restoreUrl && env.iframes.at(-1)?.hidden === true,
          JSON.stringify({ frames: env.iframes.length - frameCount, src: env.iframes.at(-1)?.src, hidden: env.iframes.at(-1)?.hidden }));
        t.ok('別の会話を見ているときは、右の欄を開かない・向け直さない',
          !r.box.opened && r.box.sessionId === 'chat' && r.box.opens.length === 0, JSON.stringify({ opened: r.box.opened, sessionId: r.box.sessionId, opens: r.box.opens }));
        const foregroundPage = rig({ current: 'bot' });
        receive({ url: restoreUrl, title: '集計', sessionId: 'bot' });
        for (let i = 0; i < 20 && !foregroundPage.box.opened; i++) await new Promise(resolve => setTimeout(resolve, 0));
        const foregroundTab = foregroundPage.ui.tabsOf('bot')[0];
        t.ok('持ち主の会話を見ているときは、右の欄を開いて戻したタブを出す',
          foregroundPage.box.opened && foregroundTab && foregroundPage.selected() === foregroundTab.targetId,
          JSON.stringify({ opened: foregroundPage.box.opened, selected: foregroundPage.selected(), tab: foregroundTab?.targetId }));
        const notes = [];
        rig({ current: 'chat', notify: text => notes.push(text), openPage: async () => { throw Object.assign(new Error('SESSION_NOT_FOUND'), { code: 'SESSION_NOT_FOUND' }); } });
        receive({ url: restoreUrl, title: '集計', sessionId: 'bot' });
        for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
        t.ok('持ち主の会話が無ければ、壊れたタブや断る文を出さない', notes.length === 0, JSON.stringify(notes));
        const relay = r.ui.chromeRelay;
        t.ok('前提: PC 版では映像のタブを窓へ中継する口がある', Boolean(relay));
        relay?.hold('bot');
        receive({ url: 'https://example.com/', title: 'v', sessionId: 'bot', kind: 'chrome' });
        t.ok('映像のタブが戻ってきても、別の会話を見ているときは右の欄を開かない・向け直さない',
          !r.box.opened && r.box.sessionId === 'chat' && r.box.opens.length === 0, JSON.stringify({ opened: r.box.opened, sessionId: r.box.sessionId, opens: r.box.opens }));
        const foreground = rig({ current: 'bot' });
        foreground.ui.chromeRelay?.hold('bot');
        receive({ url: 'https://example.com/', title: 'v', sessionId: 'bot', kind: 'chrome' });
        t.ok('その会話を見ているときは、映像のタブは今までどおり右の欄を開いて戻す',
          foreground.box.opened && foreground.box.sessionId === 'bot', JSON.stringify({ opened: foreground.box.opened, sessionId: foreground.box.sessionId, opens: foreground.box.opens }));
        const thread = rig({ current: 'chat', commentScope: id => id === 'bot' ? 'thread:c/t' : null });
        thread.ui.chromeRelay?.hold('bot');
        receive({ url: 'https://example.com/', title: 'v', sessionId: 'bot', kind: 'chrome' });
        t.ok('その会話のスレッドを見ているときも、映像のタブは右の欄を開いて戻す',
          thread.box.opened && thread.box.sessionId === 'bot', JSON.stringify({ opened: thread.box.opened, sessionId: thread.box.sessionId, opens: thread.box.opens }));
        const threadPage = rig({ current: 'chat', commentScope: id => id === 'bot' ? 'thread:c/t' : null });
        const visibleFrameCount = env.iframes.length;
        const frameBeforeOpen = [];
        const openOriginal = threadPage.box.open.bind(threadPage.box);
        threadPage.box.open = (element, options) => { frameBeforeOpen.push(env.iframes.length > visibleFrameCount); return openOriginal(element, options); };
        receive({ url: `${ISOLATED}/viz/${HASH}/index.html`, title: '集計', sessionId: 'bot' });
        for (let i = 0; i < 20 && !threadPage.box.opened; i++) await new Promise(resolve => setTimeout(resolve, 0));
        t.ok('その会話のスレッドを見ているときは、ページのタブも右の欄へ向けて戻す',
          threadPage.box.opened && threadPage.box.sessionId === 'bot', JSON.stringify({ opened: threadPage.box.opened, sessionId: threadPage.box.sessionId, opens: threadPage.box.opens }));
        t.ok('ページのタブを戻すときは、右の欄を開く前にタブの枠を作る（空の面を先に出さない）',
          frameBeforeOpen[0] === true, JSON.stringify(frameBeforeOpen));
        const restored = threadPage.ui.tabsOf('bot')[0];
        t.ok('開いた欄では、戻したタブを選ぶ', restored && threadPage.selected() === restored.targetId,
          JSON.stringify({ selected: threadPage.selected(), restored: restored?.targetId }));
      } finally {
        if (savedDesktop === undefined) delete globalThis.pleiadDesktop; else globalThis.pleiadDesktop = savedDesktop;
        if (savedAdd === undefined) delete globalThis.addEventListener; else globalThis.addEventListener = savedAdd;
        if (savedRemove === undefined) delete globalThis.removeEventListener; else globalThis.removeEventListener = savedRemove;
      }
    }

    // 切り替えの一覧: 見ているスレッドの bot の会話を「この会話」にし、その子だけを「子の会話」に並べる
    {
      const thread = rig({ current: 'bot', conversations: [{ sessionId: 'thread-child', taskId: 'thread-task', windows: 1, title: 'スレッドの子' }] });
      const input = thread.convInput();
      t.ok('スレッドでは切り替えの先頭（この会話）が bot の会話を指す', input?.value === 'この会話' && input?.getAttribute('title') === 'bot',
        JSON.stringify({ value: input?.value, title: input?.getAttribute('title') }));
      input.dispatchEvent({ type: 'focus' });
      const rows = thread.convRows();
      t.ok('切り替えに並ぶのは「この会話」とスレッドの子だけ（bot 自身や無関係な子は出ない）',
        rows.length === 2 && rows[0].includes('この会話') && rows[1].includes('スレッドの子'), JSON.stringify(rows));
      const alone = rig({ current: 'bot' });
      t.ok('子が無ければ切り替え自体は出さない', alone.ui.root.querySelector('.bu-conv')?.hidden === true,
        JSON.stringify({ hidden: alone.ui.root.querySelector('.bu-conv')?.hidden }));
    }
  } finally {
    for (const ui of uis) ui.dispose?.();
    undo();
  }
}

export default async function (t) {
  const previousLanguage = lang;
  try {
    await setLanguage('ja');
    await cases(t);
  } finally { await setLanguage(previousLanguage); }
}
