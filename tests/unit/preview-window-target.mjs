// プレビューの開き先: PC 版（窓の橋があり、リモートでなく、電話の幅でない）はプレビューの窓へ、
// 開けない環境・窓が断ったときは今までどおり右パネルのタブへ戻す。可視化も同じ。
import { N } from '../lib/dom-stub.mjs';
import { setupFilePreview } from '../../web/file-preview.mjs';
import { previewWindowAvailable } from '../../web/panel-windows.mjs';

export const name = 'preview-window-target';
export const title = 'プレビューの開き先: PC 版は窓、開けない・断ったら右パネルへ戻す';

const HASH = 'a'.repeat(64);

class Part extends N {
  querySelector() { return new Part('div'); }
}

const docListeners = {};

function previewEnv() {
  const doc = globalThis.document;
  const restore = [];
  const put = (obj, key, value) => { restore.push([obj, key, Object.getOwnPropertyDescriptor(obj, key)]); obj[key] = value; };
  put(doc, 'body', new N('body'));
  put(doc, 'documentElement', new Part('html'));
  const main = new Part('main'), sidebar = new Part('aside');
  put(doc, 'getElementById', id => id === 'sidebar' ? sidebar : null);
  put(doc, 'querySelector', selector => selector === 'body > main' ? main : null);
  put(doc, 'querySelectorAll', () => []);
  put(doc, 'addEventListener', (type, handler) => { (docListeners[type] ??= []).push(handler); });
  put(doc, 'removeEventListener', () => {});
  put(globalThis, 'window', { addEventListener() {}, removeEventListener() {} });
  put(globalThis, 'addEventListener', () => {});
  put(globalThis, 'removeEventListener', () => {});
  put(globalThis, 'ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  put(globalThis, 'MutationObserver', class { observe() {} disconnect() {} });
  let phone = false;
  put(globalThis, 'matchMedia', query => ({ matches: phone && query.includes('max-width: 600px'), media: query, addEventListener() {}, removeEventListener() {} }));
  put(globalThis, 'innerWidth', 1280);
  return {
    setPhone: value => { phone = value; },
    restore: () => { for (const [obj, key, descriptor] of restore.reverse()) { if (descriptor) Object.defineProperty(obj, key, descriptor); else delete obj[key]; } },
  };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const waitFor = async predicate => {
  for (const end = Date.now() + 1000; Date.now() < end; await tick()) if (predicate()) return;
  throw new Error('timed out');
};

export default async function (t) {
  const env = previewEnv();
  const shown = [];
  const calls = { window: [], tab: [] };
  let windowOpens = true;
  const element = { tag: 'A', closest: () => null };
  let context = { sessionId: 's1' };
  let paneElement = null;
  const preview = setupFilePreview({
    getContext: anchor => anchor === element ? context : { sessionId: 's1' },
    useFile() {}, onLayout() {},
    ensureBrowser: () => Promise.resolve(true),
    showMenu: (x, y, items) => shown.push(items),
    fileOperations: {
      resolve: async where => ({ path: where.path, kind: 'file' }),
      open: async () => {},
    },
    mountPreviewState: () => ({ update() {}, dispose() {} }),
    createPane: () => { paneElement = Object.assign(new Part('aside'), { hidden: true }); return { element: paneElement, updateLayout() {}, updateSize() {}, updateText() {}, dispose() {} }; },
    createFileTreePresentation: () => () => {}, osActions: () => false,
    fetchForSession: async () => ({ status: 200, ok: true, json: async () => ({ kind: 'text', path: 'x.txt', name: 'x.txt', text: '', fetchedAt: 0, modifiedAt: 0 }) }),
  });
  const reset = () => { calls.window.length = 0; calls.tab.length = 0; windowOpens = true; };
  try {
    preview.configureBrowserUnify({
      pageOpen: async input => ({ path: input.path, kind: input.kind === 'viz' ? 'viz' : 'file' }),
      resolvePath: async where => ({ path: where.path, kind: 'file' }),
      caps: () => ({ pages: true }), connected: () => true, tabs: () => [],
      openTab: (...args) => { calls.tab.push(args[0]); return Promise.resolve({ targetId: 't1' }); },
      openWindow: async (...args) => { calls.window.push(args); return windowOpens; },
    });
    const open = (ref, options) => preview.open(ref, element, { sessionId: 's1', ...options });

    // ---- 窓を開ける条件: 窓の橋があり、電話の幅でない（PC 版のつなぎ先の画面も、PC 版が窓の口を渡していれば開ける） ----
    t.ok('橋が無いブラウザー版では窓を開けない', previewWindowAvailable() === false);
    globalThis.pleiadDesktop = { previewWindows: {} };
    t.ok('PC 版（窓の橋あり）で窓を開ける', previewWindowAvailable() === true);
    env.setPhone(true);
    t.ok('電話の幅では窓を開けない', previewWindowAvailable() === false);
    env.setPhone(false);
    globalThis.pleiadRemote = {};
    t.ok('つなぎ先の画面でも、PC 版が窓の口を渡していれば窓を開ける', previewWindowAvailable() === true);
    const bridge = globalThis.pleiadDesktop;
    globalThis.pleiadDesktop = {};
    t.ok('窓の口を渡さない古い PC 版のつなぎ先の画面では窓を開けない', previewWindowAvailable() === false);
    globalThis.pleiadDesktop = bridge;
    delete globalThis.pleiadRemote;
    t.ok('元に戻ると PC 版で窓を開ける', previewWindowAvailable() === true);

    // ---- ファイルのリンク（PC 版）: 窓で開く。右パネルのタブは使わない ----
    reset();
    await open({ path: 'D:/work/a.md' });
    t.ok('PC 版のファイルのリンクはプレビューの窓で開く',
      calls.window.length === 1 && calls.window[0][0].path === 'D:/work/a.md' && calls.window[0][0].sessionId === 's1' && calls.window[0][0].kind === 'file' && calls.window[0][1]?.pinned === false && calls.tab.length === 0,
      JSON.stringify(calls));

    // スレッドから開いても、窓のタブには開いた会話の id を渡す（コメントの束の scope は主の画面が窓へ知らせる）
    reset();
    context = { sessionId: 's1', commentScope: 'thread:c1/p1' };
    await open({ path: 'D:/work/a.md' });
    t.ok('スレッドから開いたタブにも会話の id を渡す',
      calls.window.length === 1 && calls.window[0][0].sessionId === 's1', JSON.stringify(calls));
    context = { sessionId: 's1' };

    // 窓が断ったら、今までどおり右パネルのタブへ戻す
    reset(); windowOpens = false;
    await open({ path: 'D:/work/a.md' });
    t.ok('窓が断ったら右パネルのタブへ戻す',
      calls.window.length === 1 && calls.tab.length === 1 && calls.tab[0].path === 'D:/work/a.md', JSON.stringify(calls));

    // ブラウザー版・窓の口の無いリモート・電話の幅は、最初から右パネルのタブ。窓の口のあるリモートは手元と同じに窓で開く
    reset(); delete globalThis.pleiadDesktop;
    await open({ path: 'D:/work/a.md' });
    t.ok('ブラウザー版は右パネルのタブで開く（窓を試さない）', calls.window.length === 0 && calls.tab.length === 1, JSON.stringify(calls));
    globalThis.pleiadDesktop = {};
    globalThis.pleiadRemote = {};
    reset(); await open({ path: 'D:/work/a.md' });
    t.ok('窓の口の無いリモート（古い PC 版）は右パネルのタブで開く（窓を試さない）', calls.window.length === 0 && calls.tab.length === 1, JSON.stringify(calls));
    globalThis.pleiadDesktop = { previewWindows: {} };
    reset(); await open({ path: 'D:/work/a.md' });
    t.ok('窓の口のあるリモートは手元と同じにプレビューの窓で開く', calls.window.length === 1 && calls.tab.length === 0, JSON.stringify(calls));
    delete globalThis.pleiadRemote;
    env.setPhone(true); reset();
    await open({ path: 'D:/work/a.md' });
    t.ok('電話の幅は右パネルのタブで開く（窓を試さない）', calls.window.length === 0 && calls.tab.length === 1, JSON.stringify(calls));
    env.setPhone(false);

    // 「右パネルで開く」の入口（options.panel）は窓を使わない
    reset();
    await open({ path: 'D:/work/a.md' }, { panel: true });
    t.ok('「右パネルで開く」は窓を使わず右パネルのタブで開く', calls.window.length === 0 && calls.tab.length === 1, JSON.stringify(calls));

    // 画像のライトボックス（windowOnly）: 窓が断ったら false（呼び手がモーダルへ戻す）。右パネルは開かない
    reset(); windowOpens = false;
    const refused = await open({ path: 'D:/work/a.png' }, { windowOnly: true });
    t.ok('windowOnly は窓が断ったら false を返し、右パネルを開かない', refused === false && calls.window.length === 1 && calls.tab.length === 0, JSON.stringify({ refused, calls }));
    reset();
    const opened = await open({ path: 'D:/work/a.png' }, { windowOnly: true, commentScope: 'thread:c1/p1' });
    t.ok('windowOnly は窓で開いたら true を返す',
      opened === true && calls.window.length === 1 && calls.tab.length === 0, JSON.stringify({ opened, calls }));
    reset(); delete globalThis.pleiadDesktop;
    const browserOnly = await open({ path: 'D:/work/a.png' }, { windowOnly: true });
    t.ok('windowOnly はブラウザー版では false（モーダルへ戻す）', browserOnly === false && calls.window.length === 0 && calls.tab.length === 0, JSON.stringify(calls));
    globalThis.pleiadDesktop = { previewWindows: {} };

    // ---- 可視化の「ページで開く」: PC 版は窓、断ったら右パネルのタブ ----
    reset();
    preview.openVisualization({ sessionId: 's1', path: 'D:/work/graph.html', hash: HASH, entry: 'index.html', title: 'グラフ' });
    await waitFor(() => calls.window.length > 0 || calls.tab.length > 0);
    await tick();
    t.ok('PC 版の可視化はプレビューの窓で開く（元の HTML）',
      calls.window.length === 1 && calls.window[0][0].kind === 'file' && calls.window[0][0].path === 'D:/work/graph.html' && calls.window[0][0].viz?.hash === HASH && calls.window[0][1]?.pinned === false && calls.tab.length === 0,
      JSON.stringify(calls));

    reset(); windowOpens = false;
    preview.openVisualization({ sessionId: 's1', path: 'D:/work/graph.html', hash: HASH, entry: 'index.html', title: 'グラフ' });
    await waitFor(() => calls.window.length > 0 && calls.tab.length > 0);
    t.ok('可視化も窓が断ったら右パネルのタブへ戻す',
      calls.window.length === 1 && calls.tab.length === 1 && calls.tab[0].kind === 'file' && calls.tab[0].path === 'D:/work/graph.html', JSON.stringify(calls));

    reset(); delete globalThis.pleiadDesktop;
    preview.openVisualization({ sessionId: 's1', path: 'D:/work/graph.html', hash: HASH, entry: 'index.html', title: 'グラフ' });
    await waitFor(() => calls.tab.length > 0);
    t.ok('ブラウザー版の可視化は右パネルのタブで開く（窓を試さない）', calls.window.length === 0 && calls.tab.length === 1, JSON.stringify(calls));
    globalThis.pleiadDesktop = { previewWindows: {} };

    // ページの口が開く途中に false へ落ちても（つなぎ先で会話の口を引けないなど）、何も起きない押下にせず右パネルへ戻す
    reset(); paneElement.hidden = true;
    let pagesCap = true;
    preview.configureBrowserUnify({
      pageOpen: async input => ({ path: input.path, kind: input.kind === 'viz' ? 'viz' : 'file' }),
      resolvePath: async where => ({ path: where.path, kind: 'file' }),
      caps: () => { const now = pagesCap; pagesCap = false; return { pages: now }; }, connected: () => true, tabs: () => [],
      openTab: (...args) => { calls.tab.push(args[0]); return Promise.resolve({ targetId: 't1' }); },
      openWindow: async (...args) => { calls.window.push(args); return windowOpens; },
    });
    await open({ path: 'D:/work/a.md' });
    t.ok('ページの口が false へ落ちたら右パネルで開く（何も起きない押下にしない）',
      paneElement.hidden === false && calls.window.length === 0 && calls.tab.length === 0,
      JSON.stringify({ hidden: paneElement.hidden, calls }));
    preview.configureBrowserUnify({
      pageOpen: async input => ({ path: input.path, kind: input.kind === 'viz' ? 'viz' : 'file' }),
      resolvePath: async where => ({ path: where.path, kind: 'file' }),
      caps: () => ({ pages: true }), connected: () => true, tabs: () => [],
      openTab: (...args) => { calls.tab.push(args[0]); return Promise.resolve({ targetId: 't1' }); },
      openWindow: async (...args) => { calls.window.push(args); return windowOpens; },
    });

    // 開く途中の false が「人が別の会話へ移った」ためなら何もしない（前の会話のファイルを今の会話の右パネルへ開かない）。
    // 同じ会話のまま（つなぎ直しで口が付け直された）なら右パネルへ戻す。つなぎ先は pageOpen の往復が遅く、その間に起きる
    const slowPages = () => {
      let release; const gate = new Promise(resolve => { release = resolve; });
      preview.configureBrowserUnify({
        pageOpen: async input => { await gate; return { path: input.path, kind: 'file' }; },
        resolvePath: async where => ({ path: where.path, kind: 'file' }),
        caps: () => ({ pages: true }), connected: () => true, tabs: () => [],
        openTab: (...args) => { calls.tab.push(args[0]); return Promise.resolve({ targetId: 't1' }); },
        openWindow: async (...args) => { calls.window.push(args); return false; },
      });
      return release;
    };
    reset(); paneElement.hidden = true;
    let release = slowPages();
    let pending = open({ path: 'D:/work/a.md' });
    await tick();
    preview.sessionChanged('s2');
    release(); await pending; await tick();
    t.ok('開く途中に別の会話へ移ったら、前の会話のファイルを開かない（右パネルにも窓にも出さない）',
      paneElement.hidden === true && calls.tab.length === 0 && calls.window.length === 0, JSON.stringify({ hidden: paneElement.hidden, calls }));
    reset(); paneElement.hidden = true;
    release = slowPages();
    pending = open({ path: 'D:/work/a.md' });
    await tick();
    preview.configureBrowserUnify({
      pageOpen: async input => ({ path: input.path, kind: 'file' }), resolvePath: async where => ({ path: where.path, kind: 'file' }),
      caps: () => ({ pages: true }), connected: () => true, tabs: () => [],
      openTab: (...args) => { calls.tab.push(args[0]); return Promise.resolve({ targetId: 't1' }); },
      openWindow: async (...args) => { calls.window.push(args); return false; },
    });
    release(); await pending; await tick();
    t.ok('同じ会話のまま口が付け直されて false になったときは、右パネルで開く',
      calls.tab.length === 1, JSON.stringify({ hidden: paneElement.hidden, calls }));
    paneElement.hidden = true;
    preview.configureBrowserUnify({
      pageOpen: async input => ({ path: input.path, kind: input.kind === 'viz' ? 'viz' : 'file' }),
      resolvePath: async where => ({ path: where.path, kind: 'file' }),
      caps: () => ({ pages: true }), connected: () => true, tabs: () => [],
      openTab: (...args) => { calls.tab.push(args[0]); return Promise.resolve({ targetId: 't1' }); },
      openWindow: async (...args) => { calls.window.push(args); return windowOpens; },
    });

    // 元の HTML が消えていたら、保存した版（kind: viz）を窓で開く
    reset(); shown.length = 0;
    let seen = 0;
    preview.configureBrowserUnify({
      pageOpen: async input => ({ path: input.path, kind: input.kind === 'viz' ? 'viz' : 'file' }),
      resolvePath: async where => ({ path: where.path, kind: 'file' }),
      caps: () => ({ pages: true }), connected: () => true, tabs: () => [],
      openTab: (...args) => { calls.tab.push(args[0]); return Promise.resolve({ targetId: 't1' }); },
      openWindow: async (...args) => {
        calls.window.push(args);
        if (seen++ === 0) throw Object.assign(new Error('not-found'), { code: 'not-found' });
        return true;
      },
    });
    preview.openVisualization({ sessionId: 's1', path: 'D:/work/gone.html', hash: HASH, entry: 'index.html', title: 'グラフ' });
    await waitFor(() => calls.window.length >= 2);
    t.ok('元の HTML が消えていたら保存した版を窓で開く（切り替えの知らせも出す）',
      calls.window[1][0].kind === 'viz' && calls.window[1][0].vizHash === HASH && calls.tab.length === 0, JSON.stringify(calls));
    preview.configureBrowserUnify(null);
  } finally {
    preview.dispose();
    delete globalThis.pleiadDesktop;
    delete globalThis.pleiadRemote;
    env.restore();
  }
}
