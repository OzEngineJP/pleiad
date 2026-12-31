// 可視化のメニュー（web/file-preview.mjs の vizMenuItems）: 3 つの出し方（会話のカードの ⋯・新しいタブの行の ⋯・保存版のタブの ⋮）が
// 例外を出さずに項目を組み立てること。import の漏れ（copyIcon is not defined）で ⋯ を押すと「開けません」の通知になったのを止める
import { createWindowPage } from '../../web/panel-windows.mjs';
import { createPageRequestHandler } from '../../web/ui/data/side-tools.mjs';
import { N } from '../lib/dom-stub.mjs';
import { setupFilePreview } from '../../web/file-preview.mjs';
import { visualizationOsAllowed } from '../../web/visualize-frame.mjs';
import { t as tr } from '../../web/i18n.mjs';
import { placeKey } from '../../web/host-ref.mjs';
import { hostOfSessionOrNull, pageCapsForHost, panelHostKey } from '../../web/ui/side-tools/panel-host.mjs';

export const name = 'file-preview-viz-menu';
export const title = '可視化のメニュー: カード・新しいタブの行・保存版のタブの 3 種類が例外なく項目を組み立てる';

const HASH = 'a'.repeat(64);
const REMOTE_HOST = 'otherhostotherhostotherhoz';

/** 欄の部品の代役: どの部品を引いても空の要素を返す（メニューの組み立てだけを見るので、欄の中身は描かない） */
class Part extends N {
  querySelector() { return new Part('div'); }
}

const docListeners = {};

/** 欄の組み立てが触る面を代役へ足す。同じ worker のほかの suite へ残さないよう元に戻す */
function previewEnv() {
  const doc = globalThis.document;
  const restore = [];
  const put = (obj, key, value) => { restore.push([obj, key, Object.getOwnPropertyDescriptor(obj, key)]); obj[key] = value; };
  put(globalThis.navigator, 'userActivation', { isActive: false });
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
  put(globalThis, 'matchMedia', query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  put(globalThis, 'innerWidth', 1280);
  return () => { for (const [obj, key, descriptor] of restore.reverse()) { if (descriptor) Object.defineProperty(obj, key, descriptor); else delete obj[key]; } };
}

export default async function (t) {
  const restoreEnv = previewEnv();
  const shown = [];
  const opened = [];
  const fetched = [];
  const resolutions = [];
  let held = null;
  const pageTabs = [];
  const hostOfSession = id => hostOfSessionOrNull(session => {
    if (session === 'dup') throw new Error('ambiguous-id');
    return REMOTE_HOST;
  }, id);
  const changes = [];
  let currentSession = 'dup';
  let osOpen = true;
  let openError = null;
  let ensured = 0;
  const preview = setupFilePreview({
    onPanelState(state) {
      const id = state?.sessionId ?? currentSession;
      changes.push([panelHostKey(hostOfSession(id), id), state?.kind ?? 'closed']);
    },
    getContext: () => ({ sessionId: 's1' }), useFile() {}, onLayout() {},
    ensureBrowser: () => { ensured++; return Promise.resolve(false); },
    showMenu: (x, y, items) => shown.push(items),
    fileOperations: {
      resolve: async where => { resolutions.push(where.path); await held; return { path: where.path, kind: where.path.endsWith('/docs') ? 'directory' : 'file' }; },
      open: async (command, target) => { if (openError) throw openError; opened.push({ command, target }); },
    },
    mountPreviewState: () => ({ update() {}, dispose() {} }),
    createPane: () => ({ element: Object.assign(new Part('aside'), { hidden: true }), updateLayout() {}, updateSize() {}, updateText() {}, dispose() {} }),
    createFileTreePresentation: () => () => {}, osActions: () => osOpen,
    fetchForSession: async (sessionId, path, init) => {
      fetched.push({ sessionId, path, init });
      return { status: 200, ok: true, json: async () => ({ kind: 'text', path: 'remote.txt', name: 'remote.txt', text: '', fetchedAt: 0, modifiedAt: 0 }) };
    },
  });
  const items = list => list.filter(item => !item.sep);
  const labels = list => items(list).map(item => item.label).join('、');
  // どの項目にも絵が付く（絵の名前の import 漏れは、ここで例外か空の絵になる）
  const drawn = list => items(list).every(item => item.icon?.startsWith('<svg'));
  try {
    t.ok('ページの準備前にも可視化カードは端末の操作が許されていることを取得できる', visualizationOsAllowed());
    // 提示の「窓で開く」: 窓を開けない環境（ブラウザー版）は何も載せずに同期に抜け、ページの口の読み込みも待たない（呼び手はすぐモーダルを出す）
    const presentWindow = () => { const detail = { path: 'D:/work/a.html' }; for (const handler of docListeners['pleiad-present-window'] ?? []) handler({ detail, target: { isConnected: true } }); return detail; };
    t.ok('提示の「窓で開く」の受け手がある', (docListeners['pleiad-present-window'] ?? []).length === 1);
    t.ok('ブラウザー版（PC の橋なし）では handled を載せず、ページの口も待たない', presentWindow().handled === undefined && ensured === 0);
    globalThis.pleiadDesktop = { previewWindows: {} };
    const desktopDetail = presentWindow();
    t.ok('PC 版（窓の橋あり）では handled（Promise）を載せ、ページの口の読み込みを待つ', desktopDetail.handled instanceof Promise && ensured === 1);
    delete globalThis.pleiadDesktop;
    const viz = { hash: HASH, entry: 'index.html', title: 'グラフ' };
    for (const variant of ['card', 'row']) {
      shown.length = 0;
      // menu は例外を「開けません」の通知へ回すので、メニューが出たことで例外が無かったことを見る
      await preview.menu(0, 0, { path: '/w/graph.html', viz, variant, sessionId: 's1' });
      const menu = shown[0] ?? [];
      t.ok(`${variant}: メニューが開き「パスをコピー」が出る`, items(menu).some(item => item.label === tr('files.menu.copyPath')), labels(menu));
      t.ok(`${variant}: 「既定のブラウザーで開く」が出る`, items(menu).some(item => item.label === tr('browser.openExternal')), labels(menu));
      t.ok(`${variant}: どの項目にも絵が付く`, menu.length > 0 && drawn(menu), labels(menu));
      if (variant === 'card') {
        const names = items(menu).map(item => item.label);
        t.ok('card: 開く系の項目はエクスプローラー・既定のブラウザー・保存した版の順に並ぶ',
          names.slice(0, 3).join('、') === [tr('files.menu.revealFile'), tr('browser.openExternal'), tr('tabs:display.openSaved')].join('、'), names.join('、'));
        opened.length = 0;
        await items(menu).find(item => item.label === tr('browser.openExternal')).onClick();
        t.ok('card: 「既定のブラウザーで開く」は外へ開く処理（openPath）へ元のパスを渡す',
          opened.length === 1 && opened[0].command === 'openPath' && opened[0].target.path === '/w/graph.html' && opened[0].target.sessionId === 's1', JSON.stringify(opened));
      }
    }
    osOpen = false;
    shown.length = 0;
    await preview.menu(0, 0, { path: '/w/graph.html', viz, variant: 'card', sessionId: 's1' });
    const remoteMenu = shown[0] ?? [];
    t.ok('card: OS の操作が許されない画面では「既定のブラウザーで開く」を出さない',
      !items(remoteMenu).some(item => item.label === tr('browser.openExternal')), labels(remoteMenu));
    osOpen = true;
    shown.length = 0;
    await preview.menu(0, 0, { viz, variant: 'card', sessionId: 's1' });
    const pathlessMenu = shown[0] ?? [];
    t.ok('card: 元のパスがない可視化には「既定のブラウザーで開く」を出さない',
      pathlessMenu.length > 0 && !items(pathlessMenu).some(item => item.label === tr('browser.openExternal')), labels(pathlessMenu));
    let saved = [], error = null;
    try { saved = preview.tabMenu({ sessionId: 's1', title: 'グラフ', page: { kind: 'viz', path: '/w/graph.html', vizHash: HASH, entry: 'index.html', title: 'グラフ' } }); }
    catch (caught) { error = caught; }
    t.ok('saved: 例外を出さない', !error, String(error));
    t.ok('saved: 「題をコピー」が出る', items(saved).some(item => item.label === tr('tabs:display.copyTitle')), labels(saved));
    t.ok('saved: どの項目にも絵が付く', saved.length > 0 && drawn(saved), labels(saved));

    preview.configureBrowserUnify({
      caps: id => pageCapsForHost({ pages: true }, hostOfSession(id)), connected: () => true,
      openTab: (...args) => pageTabs.push(args),
      open: async () => { pageTabs.push(['open']); return true; },
    });
    preview.open({ path: 'dup.txt' }, null, { sessionId: currentSession });
    preview.close(false);
    t.ok('ホストが衝突した会話ではページに送らずパネルで開く',
      pageTabs.length === 0 && fetched.some(call => call.sessionId === 'dup'));
    t.ok('ホストを特定できない会話を開いてもパネルの状態を保存する鍵は作らない',
      changes[0]?.[0] === null && changes[0][1] === 'file', JSON.stringify(changes));
    t.ok('ホストを特定できない会話を閉じてもほかの会話の状態を消す鍵は作らない',
      changes[1]?.[0] === null && changes[1][1] === 'closed', JSON.stringify(changes));

    changes.length = 0;
    currentSession = 'remote-session';
    preview.open({ path: 'remote.txt' }, null, { sessionId: currentSession });
    t.ok('remote: ページのタブへ送らない', pageTabs.length === 0, JSON.stringify(pageTabs));
    t.ok('remote: その会話へ fetchForSession で問い合わせる',
      fetched.some(call => call.sessionId === 'remote-session' && call.path.startsWith('/file-preview?') && call.path.includes('sessionId=remote-session')), JSON.stringify(fetched));
    let closeError = null;
    try { preview.close(false); } catch (error) { closeError = error; }
    t.ok('remote: パネルを閉じても例外が出ない', !closeError, String(closeError));
    const key = placeKey(REMOTE_HOST, currentSession);
    t.ok('remote: 開閉ともにホストと会話の組でパネルの状態を通知する',
      changes[0]?.[0] === key && changes[0][1] === 'file'
      && changes[1]?.[0] === key && changes[1][1] === 'closed', JSON.stringify(changes));
    preview.configureBrowserUnify({ caps: () => ({ pages: true }) });
    opened.length = 0;
    const request = { type: 'file-menu', sessionId: 's1', path: 'D:/work/a.pdf', kind: 'file', x: 1, y: 2 };
    const pageRequest = createPageRequestHandler({ fileMenu: preview.menu, prepareFileMenu: preview.prepareMenu });
    const scope = { sessionId: 's1' };
    await pageRequest(request, scope);
    await shown.at(-1)[0].onClick();
    t.ok('主画面でユーザー操作がないときは実行しない', opened.length === 0);
    const sent = [], respond = message => sent.push(message);
    globalThis.navigator.userActivation.isActive = true;
    await shown.at(-1)[0].onClick();
    t.ok('主画面のクリックで表示する', opened.length === 1);
    globalThis.navigator.userActivation.isActive = false;
    opened.length = 0;
    // 可視化の OS 操作は元ファイルの返事を待つ。待つ間にクリックの有効期限が切れても実行する
    const openSlowViz = async path => {
      let release;
      held = new Promise(resolve => { release = resolve; });
      await preview.menu(0, 0, { path, viz, variant:'card', sessionId:'s1' });
      return { item:items(shown.at(-1)).find(entry => entry.label === tr('browser.openExternal')), release };
    };
    const slow = await openSlowViz('D:/work/slow.html');
    globalThis.navigator.userActivation.isActive = true;
    const picked = slow.item.onClick();
    globalThis.navigator.userActivation.isActive = false;
    slow.release();
    await picked;
    t.ok('可視化: 押した後で返事が遅れても「既定のブラウザーで開く」を実行する', opened.length === 1 && opened[0].command === 'openPath', JSON.stringify(opened));
    opened.length = 0;
    const unclicked = await openSlowViz('D:/work/unclicked.html');
    const ignored = unclicked.item.onClick();
    globalThis.navigator.userActivation.isActive = true;
    unclicked.release();
    await ignored;
    t.ok('可視化: ユーザー操作なしで呼ばれたものは、後から操作があっても実行しない', opened.length === 0, JSON.stringify(opened));
    globalThis.navigator.userActivation.isActive = false;
    held = null;
    const preparedPath = 'D:/work/prepared.pdf';
    const countPrepared = () => resolutions.filter(path => path === preparedPath).length;
    let answerPrepared;
    held = new Promise(resolve => { answerPrepared = resolve; });
    await pageRequest({ type:'file-menu', sessionId:'s1', path:preparedPath, kind:'file', x:1, y:2, prepareOnly:true }, scope);
    t.ok('ページの ⋯ の pointerdown はメニューを開かず実体の解決だけ始める', countPrepared() === 1, JSON.stringify(resolutions));
    const shownBeforePreparedMenu = shown.length;
    await pageRequest({ type:'file-menu', sessionId:'s1', path:preparedPath, kind:'file', x:1, y:2 }, scope);
    t.ok('先読みの返事がまだなら、メニューは同じ問い合わせを使う', shown.length === shownBeforePreparedMenu + 1 && countPrepared() === 1, JSON.stringify(resolutions));
    answerPrepared();
    held = null;
    // 文書の中のリンク（web/pages/markdown.mjs）はフォルダーでも kind:'file' を送る。先読みの答えが間に合えば、そちらを使う
    const folderLink = { type:'file-menu', sessionId:'s1', path:'D:/work/docs', kind:'file', x:1, y:2 };
    await pageRequest({ ...folderLink, prepareOnly:true }, scope);
    await new Promise(resolve => setTimeout(resolve, 0));
    await pageRequest(folderLink, scope);
    t.ok('文書の中のフォルダーのリンクは、フォルダーのメニューになる',
      items(shown.at(-1))[0].label === tr('files.menu.revealFolder') && !items(shown.at(-1)).some(item => item.label === tr('files.menu.save')),
      labels(shown.at(-1)));
    const windowPage = createWindowPage({ pageRequest });
    await windowPage({ kind: 'request', ...scope, request }, 'win', respond);
    await windowPage({ kind: 'menu-pick', menuId: sent.at(-1).menuId, index: 0 }, 'win', respond);
    t.ok('別窓で選んだファイルを主画面の操作状態によらず表示する',
      opened.length === 1 && opened[0].command === 'revealPath' && opened[0].target.path === request.path, JSON.stringify(opened));
    await windowPage({ kind: 'request', ...scope, request }, 'win', respond);
    openError = new Error('ファイルが見つかりません');
    await windowPage({ kind: 'menu-pick', menuId: sent.at(-1).menuId, index: 0 }, 'win', respond);
    t.ok('サーバーが断った理由を選択した窓へ返す',
      sent.at(-1).kind === 'menu-error' && sent.at(-1).text === openError.message);
    openError = null;
    await windowPage({ kind: 'request', ...scope, request }, 'win', respond);
    osOpen = false;
    await windowPage({ kind: 'menu-pick', menuId: sent.at(-1).menuId, index: 0 }, 'win', respond);
    t.ok('選択前に端末操作が禁止されたら実行せず別窓へ理由を返す',
      opened.length === 1 && sent.at(-1).kind === 'menu-error' && sent.at(-1).text === tr('server:files.remoteOnly'));
    preview.configureBrowserUnify(null);
  } finally { preview.dispose(); restoreEnv(); }
}
