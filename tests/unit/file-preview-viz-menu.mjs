// 可視化のメニュー（web/file-preview.mjs の vizMenuItems）: 3 つの出し方（会話のカードの ⋯・新しいタブの行の ⋯・保存版のタブの ⋮）が
// 例外を出さずに項目を組み立てること。import の漏れ（copyIcon is not defined）で ⋯ を押すと「開けません」の通知になったのを止める
import { N } from '../lib/dom-stub.mjs';
import { setupFilePreview } from '../../web/file-preview.mjs';
import { t as tr } from '../../web/i18n.mjs';

export const name = 'file-preview-viz-menu';
export const title = '可視化のメニュー: カード・新しいタブの行・保存版のタブの 3 種類が例外なく項目を組み立てる';

const HASH = 'a'.repeat(64);

/** 欄の部品の代役: どの部品を引いても空の要素を返す（メニューの組み立てだけを見るので、欄の中身は描かない） */
class Part extends N {
  querySelector() { return new Part('div'); }
}

/** 欄の組み立てが触る面を代役へ足す。同じ worker のほかの suite へ残さないよう元に戻す */
function previewEnv() {
  const doc = globalThis.document;
  const restore = [];
  const put = (obj, key, value) => { restore.push([obj, key, Object.getOwnPropertyDescriptor(obj, key)]); obj[key] = value; };
  put(doc, 'body', new N('body'));
  put(doc, 'getElementById', () => null);
  put(doc, 'querySelector', () => null);
  put(doc, 'querySelectorAll', () => []);
  put(doc, 'addEventListener', () => {});
  put(doc, 'removeEventListener', () => {});
  put(globalThis, 'window', { addEventListener() {}, removeEventListener() {} });
  put(globalThis, 'addEventListener', () => {});
  put(globalThis, 'removeEventListener', () => {});
  put(globalThis, 'ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  put(globalThis, 'MutationObserver', class { observe() {} disconnect() {} });
  put(globalThis, 'matchMedia', query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  return () => { for (const [obj, key, descriptor] of restore.reverse()) { if (descriptor) Object.defineProperty(obj, key, descriptor); else delete obj[key]; } };
}

export default async function (t) {
  const restoreEnv = previewEnv();
  const shown = [];
  const preview = setupFilePreview({
    getContext: () => ({ sessionId: 's1' }), useFile() {}, onLayout() {},
    showMenu: (x, y, items) => shown.push(items),
    fileOperations: { resolve: async where => ({ path: where.path, kind: 'file' }) },
    createPane: () => ({ element: Object.assign(new Part('aside'), { hidden: true }), dispose() {} }),
    createFileTreePresentation: () => () => {}, osActions: () => true,
  });
  const items = list => list.filter(item => !item.sep);
  const labels = list => items(list).map(item => item.label).join('、');
  // どの項目にも絵が付く（絵の名前の import 漏れは、ここで例外か空の絵になる）
  const drawn = list => items(list).every(item => item.icon?._html);
  try {
    const viz = { hash: HASH, entry: 'index.html', title: 'グラフ' };
    for (const variant of ['card', 'row']) {
      shown.length = 0;
      // menu は例外を「開けません」の通知へ回すので、メニューが出たことで例外が無かったことを見る
      await preview.menu(0, 0, { path: '/w/graph.html', viz, variant, sessionId: 's1' });
      const menu = shown[0] ?? [];
      t.ok(`${variant}: メニューが開き「パスをコピー」が出る`, items(menu).some(item => item.label === tr('files.menu.copyPath')), labels(menu));
      t.ok(`${variant}: どの項目にも絵が付く`, menu.length > 0 && drawn(menu), labels(menu));
    }
    let saved = [], error = null;
    try { saved = preview.tabMenu({ sessionId: 's1', title: 'グラフ', page: { kind: 'viz', path: '/w/graph.html', vizHash: HASH, entry: 'index.html', title: 'グラフ' } }); }
    catch (caught) { error = caught; }
    t.ok('saved: 例外を出さない', !error, String(error));
    t.ok('saved: 「題をコピー」が出る', items(saved).some(item => item.label === tr('tabs:display.copyTitle')), labels(saved));
    t.ok('saved: どの項目にも絵が付く', saved.length > 0 && drawn(saved), labels(saved));
  } finally { preview.dispose(); restoreEnv(); }
}
