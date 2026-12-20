import { createSideToolOperations } from '../../web/ui/data/side-tools.mjs';
// 欄が別の会話を映しているときのタブの開き方（実の web/browser-unify.mjs と右の欄の代役）。
// チャンネルのスレッドの可視化は bot の会話にページタブを作る。欄は Chats で最後に開いた会話を映しているので、
// openTab・focusTab が「欄の会話と同じときだけ選んで開く」だと、bot の会話にタブが黙って増えるだけで欄が開かなかった（「ページで開く」が反応しない）。
// 別の会話なら、欄をその会話に向けて開いて（chrome-panel の open の { target }。openEntry と同じ）からタブを選ぶ。同じ会話なら今までどおり target を付けない
import { N } from '../lib/dom-stub.mjs';
import { createBrowserUnify } from '../../web/browser-unify.mjs';
import { createBrowserTabPresentation, createFileTreePresentation, mountBrowserTreeFrame, mountAddressLocation, mountAddressToolbar, mountBrowserPageStatus, mountBrowserControlBadge } from '../lib/browser-tab-fixture.mjs';

export const name = 'browser-unify-other-session';
export const title = '別の会話のタブ: openTab・focusTab は欄をその会話に向けて開いてからタブを選ぶ（スレッドの可視化の「ページで開く」）・同じ会話は今までどおり';

const ISOLATED = 'http://f0123456789abcdef.localhost:23456';
const HASH = 'a'.repeat(64);

/** browser-unify が触る面を代役へ足す。同じ worker のほかの suite へ残さないよう元に戻す */
function browserEnv() {
  const doc = globalThis.document;
  const restore = [];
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
    if (String(tag).toLowerCase() === 'iframe') node.contentWindow = { postMessage() {}, location: { get href() { return node.src; } }, document: new N('document') };
    return node;
  });
  put(globalThis, 'window', { addEventListener() {}, removeEventListener() {} });
  put(globalThis, 'ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  put(globalThis, 'CustomEvent', class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init?.detail ?? null; } });
  put(globalThis, 'matchMedia', query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
  return () => { for (const [obj, key, descriptor] of restore.reverse()) { if (descriptor) Object.defineProperty(obj, key, descriptor); else delete obj[key]; } };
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

export default async function (t) {
  const undo = browserEnv();
  const uis = [];
  try {
    const rig = ({ pagesFor = () => true } = {}) => {
      const box = pane('chat');   // 欄は Chats で最後に開いた会話を映している
      const ui = createBrowserUnify({ createBrowserTabPresentation, createFileTreePresentation, mountBrowserTreeFrame, mountAddressLocation, mountAddressToolbar, mountBrowserPageStatus, mountBrowserControlBadge,
        state: { current: 'chat', cwd: '/w' }, chrome: () => box, notify: () => {}, showMenu: () => {}, pagesFor,
        operations: { ...createSideToolOperations({ request: async () => ({}) }).browser, openPage: async request => ({ kind: 'viz', hash: request.hash, entry: request.entry, title: request.title, url: `${ISOLATED}/viz/${request.hash}/${request.entry}` }) } });
      uis.push(ui);
      ui.capsChanged({ browserUnify: true });
      // 選ばれているタブ（タブの列の aria-selected）の id
      const selected = () => ui.root.querySelectorAll('.bu-tab-pick').find(node => node.getAttribute('aria-selected') === 'true')?.parent?.dataset?.target ?? null;
      return { ui, box, selected };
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
  } finally {
    for (const ui of uis) ui.dispose?.();
    undo();
  }
}
