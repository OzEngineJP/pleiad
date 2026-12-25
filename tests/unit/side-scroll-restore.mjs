// 脇の面の切り替えで、スクロール位置の写しを virtualizer に渡す道（web/side.mjs の setFace）。
// 下端を超える保存位置は詰めてから渡す・reveal が動かした位置を古い保存位置で上書きしない、を dom-stub で確かめる。
import { N } from '../lib/dom-stub.mjs';
import { createSide as createSidebar } from '../../web/side.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
// 自分のホストの実 ID（hello で分かる。別名 'local' は無い）
const OWN = 'ownhostownhostownhoqgp5zic';

export const name = 'side-scroll-restore';
export const title = '脇の一覧: 面を戻したときのスクロール位置（下端を超える保存位置を詰める・reveal を古い位置で上書きしない）';

// 作った side は、その場の installDom の restore で dispose する。
// web/side.mjs は onCurrentWorkspace の listener を登録するので、残すと同じ worker の後続の suite で動いてしまう。
const liveSides = [];

function createSide(options) {
  function partNode(part) {
    if (typeof part === 'string' || part instanceof N) return part;
    if ('folderLabel' in part) {
      const node = new N('span');
      node.className = 'thread-work';
      node.textContent = [part.folderLabel, part.when].filter(Boolean).join(' ');
      return node;
    }
    const node = new N(part.tag ?? 'button');
    node.className = part.className ?? 'row-more';
    if (part.menu) node.onclick = () => part.open(node);
    else node.append(...part.children.map(partNode));
    return node;
  }
  const state = options.state;
  const side = createSidebar({ mountRecentSearch: () => () => null, ...options, createViewport: () => ({
    update: ({ entries, paint }) => {
      state.entries = entries;
      state.rows = new Map();
      for (const row of paint(entries, 0)) {
        if (row.dataset.session) state.rows.set(row.dataset.session, row);
        const host = row.sidebarContent ?? row;
        if (host.sidebarParts) host.replaceChildren(...host.sidebarParts.map(partNode));
      }
    },
    reveal: (index) => { state.reveals.push(index); if (typeof state.revealResult === 'number') state.syncs.push(state.revealResult); return state.revealResult; },
    syncScroll(top) {
      state.syncs.push(top);
      if (top === 760) state.max = 800;
    },
    createLists: () => ({}),
    destroy: () => {},
  }) });
  liveSides.push(side);
  return side;
}

const IDS = ['groups', 'q', 'filterMount', 'filterOutside', 'keyHint', 'clearFilterOutside', 'newSession',
  'settings', 'sidebar', 'qClear', 'recentPop', 'resHead', 'resArc', 'resCount', 'resLive', 'resSort',
  'searchHint', 'sideUndo'];

function installDom() {
  const firstSide = liveSides.length;
  const els = new Map(IDS.map((id) => [id, new N(id === 'q' ? 'input' : 'div')]));
  els.get('q').value = '';
  els.get('groups').scrollTop = 0;
  const saved = {
    getElementById: document.getElementById, documentElement: document.documentElement, activeElement: document.activeElement,
    createTextNode: document.createTextNode, addEventListener: document.addEventListener, localStorage: globalThis.localStorage,
  };
  const html = new N('html');
  html.lang = 'ja';
  document.getElementById = (id) => els.get(id) ?? null;
  document.documentElement = html;
  document.activeElement = null;
  document.createTextNode = (text) => { const node = new N('span'); node.textContent = text; return node; };
  document.addEventListener = () => {};
  const storage = new Map();
  globalThis.localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) };
  return {
    els,
    restore() {
      while (liveSides.length > firstSide) liveSides.pop().dispose();
      for (const key of ['getElementById', 'documentElement', 'activeElement', 'createTextNode', 'addEventListener']) {
        if (saved[key] === undefined) delete document[key]; else document[key] = saved[key];
      }
      globalThis.localStorage = saved.localStorage;
    },
  };
}

export default async function (t) {
  setOwnHostSource(() => OWN);
  t.after?.(() => setOwnHostSource(null));
  const env = installDom();
  const now = Date.now;
  try {
    const state = { syncs: [], reveals: [], revealResult: undefined, max: Infinity };
    const side = createSide({ state });
    const root = env.els.get('groups');
    let top = 0;
    Object.defineProperty(root, 'scrollTop', {
      get: () => top,
      set: value => { top = Math.min(value, state.max); },
    });
    side.setDirectory({ hosts: [{ id: OWN, name: 'この PC', state: 'ready' }], channels: [], bots: [] });
    const rows = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, title: `会話 ${i}`, lastModified: 1000 - i }));
    const paint = (currentId = 's20') => side.render(rows, { statuses: [], threads: [], currentId, currentHostId: OWN });
    // 分の境目で相対時刻の更新が入らないようにする。
    const instant = now();
    Date.now = () => instant;
    side.render(rows, { currentId: 's1' });
    const entries = state.entries;
    side.render(rows, { currentId: 's35' });
    const selected = entries.filter(e => e.item?.selected);
    t.ok('選択のみなら並びを保ち、新しい選択行までスクロールする',
      state.entries === entries && selected.length === 1 && selected[0].item.key === 's:s35'
      && state.reveals.at(-1) === selected[0].index);
    const old = state.rows.get('s1'), next = state.rows.get('s35');
    t.ok('前後の行の見た目と読み上げの選択を一緒に移す',
      !old.classList.contains('sel') && old.getAttribute('aria-selected') === 'false' && !old.getAttribute('aria-current')
      && next.classList.contains('sel') && next.getAttribute('aria-selected') === 'true' && next.getAttribute('aria-current') === 'page');
    side.render(rows, { currentId: 's1', unreadIds: new Set(['s35']) });
    t.ok('未読が変われば一覧を組み直す', state.entries !== entries);
    const family = [rows[0], { ...rows[1], parent: { sessionId: 's0' } }, rows[2]];
    side.render(family, { currentId: 's2' });
    const collapsed = state.entries;
    side.render(family, { currentId: 's1' });
    t.ok('子を選ぶと親子を展開して子の行へ移る', state.entries !== collapsed
      && state.entries[state.reveals.at(-1)]?.item?.key === 's:s1');
    Date.now = now;
    paint();

    // 一覧を大きくスクロールした（scroll の知らせで写しが付いてくる）
    root.scrollTop = 5000;
    root.dispatchEvent({ type: 'scroll' });

    // ---- 1: 短くなった一覧の下端をブラウザーが適用する。末尾の実測で下端が 760 から 800 に伸びる。
    side.setFace('channels');
    side.render(rows.slice(0, 10), { statuses: [], threads: [], currentId: 's20', currentHostId: OWN });
    state.max = 760;
    side.setFace('chats');
    t.ok('末尾の実測後も下端に戻し、実際の位置を virtualizer に渡す', root.scrollTop === 800 && state.syncs.at(-1) === 800,
      `scrollTop=${root.scrollTop} sync=${state.syncs.at(-1)}`);

    // ---- 2: 戻ったときに reveal が選択行まで動かした
    state.max = 5000;
    side.setFace('channels');
    const calls = state.syncs.length;
    state.revealResult = 2400;
    // Chats の面を描き直してから戻る（web/channels/index.mjs の repaintChats が true を返す道）
    side.setFace('chats', { repaint: () => { side.render(rows.map((r) => ({ ...r })), { statuses: [], threads: [], currentId: 's20', currentHostId: OWN }); return true; } });
    t.ok('reveal が動かしたときは、最後に渡す位置が reveal の位置（古い保存位置で上書きしない）', state.syncs.at(-1) === 2400,
      JSON.stringify(state.syncs.slice(calls)));
    // 面を離れて戻ると、reveal が動かした位置が保存位置として復元される
    side.setFace('channels');
    side.setFace('chats');
    t.ok('reveal の位置が次の保存に使われる', state.syncs.at(-1) === 2400, String(state.syncs.at(-1)));

    // ---- 3: 一覧の長さが変わらなければ元の位置を保つ
    root.scrollTop = 1000;
    root.dispatchEvent({ type: 'scroll' });
    side.setFace('channels');
    side.setFace('chats');
    t.ok('一覧の長さが変わらなければ元の位置を保つ', root.scrollTop === 1000 && state.syncs.at(-1) === 1000,
      'scrollTop=' + root.scrollTop + ' sync=' + state.syncs.at(-1));
  } finally {
    Date.now = now;
    env.restore();
  }
}
