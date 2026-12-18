// 子の会話（作業ダイアログの中）の可視化をプレビューの窓で開く。
// 窓へ移した子のタブを閉じる操作を、いま映している親の会話ではなくタブを持っている子の会話へ送る。
// 窓が開いたら release が失敗しても openWindow は true（呼び手の handled が false にならず、モーダル・右パネルへ戻さない）。
import { N } from '../lib/dom-stub.mjs';
import { createBrowserUnify } from '../../web/browser-unify.mjs';
import { createSideToolOperations } from '../../web/ui/data/side-tools.mjs';
import { setupFilePreview } from '../../web/file-preview.mjs';
import { createBrowserTabPresentation, createFileTreePresentation, mountBrowserTreeFrame, mountAddressLocation, mountAddressToolbar, mountBrowserPageStatus, mountBrowserControlBadge } from '../lib/browser-tab-fixture.mjs';

export const name = 'preview-window-child';
export const title = '子の会話の可視化を窓で開く: close はタブの持ち主の会話へ送り、窓が開いたら handled を true にする';

const HASH = 'b'.repeat(64);
const docListeners = {};

class Part extends N {
  querySelector() { return new Part('div'); }
}

/** browser-unify と file-preview が触る面を代役へ足す。同じ worker のほかの suite へ残さないよう元に戻す */
function previewEnv() {
  const doc = globalThis.document;
  const restore = [];
  const put = (obj, key, value) => { restore.push([obj, key, Object.getOwnPropertyDescriptor(obj, key)]); obj[key] = value; };
  put(doc, 'head', new N('head'));
  put(doc, 'body', new N('body'));
  put(doc, 'documentElement', new Part('html'));
  put(doc, 'getElementById', id => id === 'sidebar' ? new Part('aside') : null);
  put(doc, 'querySelector', selector => selector === 'body > main' ? new Part('main') : null);
  put(doc, 'querySelectorAll', () => []);
  put(doc, 'addEventListener', (type, handler) => { (docListeners[type] ??= []).push(handler); });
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
  put(globalThis, 'addEventListener', () => {});
  put(globalThis, 'removeEventListener', () => {});
  put(globalThis, 'ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  put(globalThis, 'MutationObserver', class { observe() {} disconnect() {} });
  put(globalThis, 'CustomEvent', class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init?.detail ?? null; } });
  put(globalThis, 'matchMedia', query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
  put(globalThis, 'innerWidth', 1280);
  put(globalThis, 'pleiadDesktop', { previewWindows: null });
  return { restore: () => { for (const [obj, key, descriptor] of restore.reverse()) { if (descriptor) Object.defineProperty(obj, key, descriptor); else delete obj[key]; } } };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const waitFor = async predicate => {
  for (const end = Date.now() + 1000; Date.now() < end; await tick()) if (predicate()) return;
  throw new Error('timed out');
};

export default async function (t) {
  const env = previewEnv();
  const childTarget = { tagName: 'DIV', isConnected: true };
  let preview;
  try {
    for (const key of Object.keys(docListeners)) delete docListeners[key];
    const opened = [], tabCalls = [], navCalls = [], panelOpens = [];
    const bridge = {
      open: async request => { opened.push(request); return 'w1'; },
      onReceive: () => () => {}, onPanelHot: () => () => {}, onPageRequest: () => () => {},
      panelStrip() {}, panelDrag() {}, panelDrop() {},
    };
    globalThis.pleiadDesktop = { previewWindows: bridge };
    const box = {
      sessionId: 'parent', tabId: null, host: null,
      isOpen: () => false,
      open(element = null, { target = null } = {}) { panelOpens.push({ target }); if (target) this.sessionId = target; },
      close() {}, mountBrowserChrome() {}, mountPage() {}, cancelTabPin() {},
      onOpenChange() {}, onTargetChange() {}, onTabChange() {},
    };
    const base = createSideToolOperations({ request: async () => ({}) }).browser;
    const pageOpen = async request => ({
      kind: request.kind === 'viz' ? 'viz' : request.kind === 'html' ? 'html' : 'file',
      path: request.path ?? 'D:/work/report.html',
      suffix: `/_pleiad/s/${encodeURIComponent(request.sessionId)}/file?path=${encodeURIComponent(request.path ?? '')}`,
    });
    const operations = {
      ...base, openPage: pageOpen,
      resolvePath: async where => ({ path: where.path, kind: 'file' }),
      watchPage: async () => {}, watchSession: async () => {}, resolvePage: async () => null,
      // サーバーへ close を送ったら NO_WINDOW で落ちる（親の会話に子のタブは無い）
      navigate: async args => { navCalls.push(args); throw Object.assign(new Error('NO_WINDOW'), { code: 'NO_WINDOW' }); },
    };
    const ui = createBrowserUnify({
      createBrowserTabPresentation, createFileTreePresentation, mountBrowserTreeFrame,
      mountAddressLocation, mountAddressToolbar, mountBrowserPageStatus, mountBrowserControlBadge,
      state: { current: 'parent', cwd: '/w' }, chrome: () => box, notify: () => {}, showMenu: () => {}, operations,
    });
    ui.capsChanged({ browserUnify: true });
    preview = setupFilePreview({
      getContext: anchor => anchor === childTarget ? { sessionId: 'child' } : { sessionId: 'parent' },
      useFile() {}, onLayout() {},
      ensureBrowser: () => Promise.resolve(true),
      showMenu: () => {},
      fileOperations: { resolve: async where => ({ path: where.path, kind: 'file' }), open: async () => {} },
      mountPreviewState: () => ({ update() {}, dispose() {} }),
      createPane: () => ({ element: Object.assign(new Part('aside'), { hidden: true }), updateLayout() {}, updateSize() {}, updateText() {}, dispose() {} }),
      createFileTreePresentation: () => () => {}, osActions: () => false,
      fetchForSession: async () => ({ status: 200, ok: true, json: async () => ({ kind: 'text', path: 'x.txt', name: 'x.txt', text: '', fetchedAt: 0, modifiedAt: 0 }) }),
    });
    preview.configureBrowserUnify({
      pageOpen, resolvePath: operations.resolvePath, caps: () => ({ pages: true }), connected: () => true, tabs: ui.tabsOf,
      openTab: async input => { tabCalls.push(input); return null; },
      openWindow: (input, options) => ui.openWindow(input, options),
    });

    // 親の会話にタブを 1 枚開いておく（子のタブを閉じる操作が、親の今のタブを閉じてしまわないことの目印）
    const parentTab = await ui.openTab({ sessionId: 'parent', kind: 'file', path: 'D:/work/parent.md' });
    t.ok('前提: 親の会話にタブがある', parentTab?.sessionId === 'parent' && ui.tabsOf('parent').length === 1, JSON.stringify(ui.tabsOf('parent').map(tab => tab.targetId)));
    panelOpens.length = 0;

    // ---- 子の会話の可視化の「ページで開く」: 窓で開き、親のタブ・右パネル・モーダルへ戻さない ----
    preview.openVisualization({ sessionId: 'child', path: 'D:/work/report.html', hash: HASH, entry: 'index.html', title: 'レポート' });
    await waitFor(() => opened.length >= 1 && ui.tabsOf('child').length === 0);
    await tick();
    t.ok('子の会話の可視化はプレビューの窓で開く（子の会話のタブ・ピンの無い窓）',
      opened.length === 1 && opened[0].pinned === false && opened[0].tabs.length === 1 && opened[0].tabs[0].sessionId === 'child' && opened[0].tabs[0].url.includes('/_pleiad/s/child/'),
      JSON.stringify(opened));
    t.ok('窓が開いたら右パネルのタブへ戻さない（openTab を呼ばない）', tabCalls.length === 0, JSON.stringify(tabCalls));
    t.ok('親の会話のタブは閉じない（close はタブの持ち主の子の会話へ送る）',
      ui.tabsOf('parent').length === 1 && ui.tabsOf('parent')[0] === parentTab && ui.tabsOf('child').length === 0,
      JSON.stringify({ parent: ui.tabsOf('parent').map(tab => tab.targetId), child: ui.tabsOf('child').map(tab => tab.targetId) }));
    t.ok('サーバーへ親の会話の close を送らない（NO_WINDOW にしない）', navCalls.length === 0, JSON.stringify(navCalls));
    t.ok('右パネルを開かない', panelOpens.length === 0, JSON.stringify(panelOpens));

    // ---- タイムラインの提示（pleiad-present-window）: 子の会話の提示も窓で開き、handled が true になる ----
    const listener = docListeners['pleiad-present-window']?.at(-1);
    t.ok('pleiad-present-window の受け手がある', typeof listener === 'function');
    const detail = { path: 'D:/work/report.html' };
    listener({ detail, target: childTarget });
    t.ok('子の会話の提示は窓で開き、handled は true（モーダルへ戻さない）', detail.handled ? (await detail.handled) === true : false,
      JSON.stringify({ opened: opened.length, navCalls, tabCalls: tabCalls.length }));
    t.ok('提示の窓でも親のタブを閉じず、右パネル・右パネルのタブへ戻さない',
      opened.length === 2 && opened[1].tabs[0].sessionId === 'child' && ui.tabsOf('parent').length === 1 && ui.tabsOf('child').length === 0 && tabCalls.length === 0 && navCalls.length === 0 && panelOpens.length === 0,
      JSON.stringify({ opened: opened.length, parent: ui.tabsOf('parent').length, child: ui.tabsOf('child').length, tabCalls: tabCalls.length, navCalls: navCalls.length, panelOpens }));
    ui.dispose();
  } finally {
    preview?.dispose();
    env.restore();
  }
}
