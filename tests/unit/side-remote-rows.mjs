// 脇のチャット一覧に出す、この PC 以外のホストの会話の行（U-5-1。web/side.mjs の setRemoteRows・remoteRow）。
// 同じ id の会話が複数のホストにあっても選ばれる行は 1 つ・クリックは行のホストで開く・鍵はホスト付き・印も書き込みも付けない、を
// web/side.mjs を dom-stub で描いて確かめる。
import { t as translate } from '../../web/i18n.mjs';
import { N } from '../lib/dom-stub.mjs';
import { createSide as createSidebar } from '../../web/side.mjs';
import { remoteListTargets } from '../../web/remote-session-lists.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'side-remote-rows';
export const title = '脇の一覧: ほかのホストの会話の行（同じ id でも選ばれるのは 1 行・行のホストで開く・ホスト付きの鍵・印と書き込みなし）';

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
  const side = createSidebar({ mountRecentSearch: () => () => null, ...options, createViewport: () => ({
    update: ({ entries, paint }) => {
      for (const row of paint(entries, 0)) {
        const host = row.sidebarContent ?? row;
        if (host.sidebarParts) host.replaceChildren(...host.sidebarParts.map(partNode));
      }
    },
    reveal: () => {},
    destroy: () => {},
    createLists: () => ({}),
  }) });
  liveSides.push(side);
  return side;
}

const IDS = ['groups', 'q', 'filterMount', 'filterOutside', 'keyHint', 'clearFilterOutside', 'newSession',
  'settings', 'sidebar', 'qClear', 'recentPop', 'resHead', 'resArc', 'resCount', 'resLive', 'resSort',
  'searchHint', 'sideUndo'];

function installDom({ desktop = false } = {}) {
  const firstSide = liveSides.length;
  const els = new Map(IDS.map((id) => [id, new N(id === 'q' ? 'input' : 'div')]));
  els.get('q').value = '';
  const saved = {
    getElementById: document.getElementById, documentElement: document.documentElement, activeElement: document.activeElement,
    createTextNode: document.createTextNode, addEventListener: document.addEventListener,
    localStorage: globalThis.localStorage, plyDesktop: globalThis.plyDesktop,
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
  if (desktop) globalThis.plyDesktop = true;
  return {
    els,
    restore() {
      while (liveSides.length > firstSide) liveSides.pop().dispose();
      for (const key of ['getElementById', 'documentElement', 'activeElement', 'createTextNode', 'addEventListener']) {
        if (saved[key] === undefined) delete document[key]; else document[key] = saved[key];
      }
      if (saved.plyDesktop === undefined) delete globalThis.plyDesktop; else globalThis.plyDesktop = saved.plyDesktop;
      globalThis.localStorage = saved.localStorage;
    },
  };
}

const walk = (node, fn) => { fn(node); for (const c of node.children ?? []) if (c instanceof N) walk(c, fn); };
const findAll = (root, pred) => { const out = []; walk(root, (n) => { if (pred(n)) out.push(n); }); return out; };
const chatRows = (root) => findAll(root, (n) => n.classList.contains('side-chat-row'));
const selected = (root) => chatRows(root).filter((n) => n.classList.contains('sel'));
/** 行の中の字（dom-stub の textContent は子孫の字をつなぐ） */
const textOf = (node) => node.textContent;
// 偽のホストの実 ID（/^[a-z2-7]{26}$/）
const OWN = 'hostownzzzzzzzzzzzzl56od73';
const STUDIO = 'hoststudiozzzzzzzzzzzzzzzz';
const MAC = 'hostmaczzzzzzzzzzzzzzzzzzz';
const hostOf = (row) => row.dataset.host ?? OWN;

const HOSTS = [
  { id: OWN, name: 'この PC', state: 'ready', askable: true },
  { id: STUDIO, name: 'Studio', state: 'ready', askable: true },
  { id: MAC, name: 'MacBook', state: 'ready', askable: true },
];
const ROOTS = { cwd: 'D:/work/app' };
// 3 つのホストに、同じ id 's1' の別の会話がある
const LOCAL_ROWS = [
  { id: 's1', title: 'この PC の会話', lastModified: 500, cwd: 'D:/dev/local-app' },
  { id: 'l2', title: 'この PC の 2 本目', lastModified: 400, cwd: 'D:/dev/local-app' },
];
const STUDIO_ROWS = [
  { id: 's1', title: 'Studio の会話', lastModified: 900, cwd: '/srv/studio/app', backend: 'claude' },
  { id: 'st2', title: 'Studio の 2 本目', lastModified: 100, cwd: '/srv/studio/app' },
];
const MAC_ROWS = [{ id: 's1', title: 'MacBook の会話', lastModified: 300, cwd: '/work/mac/app' }];

export default async function (t) {
  setOwnHostSource(() => OWN);
  t.after?.(() => setOwnHostSource(null));
  const env = installDom();
  try {
    const opened = [];
    const events = { hosts: 0, shown: 0 };
    const menus = [];
    const seen = {};
    const side = createSide({
      mountSidebarFilter: () => (props) => { seen.value = props; },
      onOpen: (id, jump, hostId) => opened.push({ id, jump, hostId }),
      onHostsChanged: () => { events.hosts++; },
      onShown: () => { events.shown++; },
      onRemoteContext: (s, x, y) => menus.push({ id: s.id, hostId: s.hostId, x, y }),
    });
    const root = env.els.get('groups');
    side.setDirectory({ hosts: HOSTS, channels: [], bots: [] });
    side.setFace('chats');
    const paint = (currentId, currentHostId) => side.render(LOCAL_ROWS, { statuses: [], threads: [], currentId, currentHostId });
    seen.value.onChange([]);

    side.skeleton();
    let retries = 0;
    side.render([], { statuses: [], threads: [], stoppedRetry: () => retries++ });
    const retry = findAll(root, n => n.dataset.key === 'stopped-retry')[0];
    t.ok('停止中の一覧に失敗と再試行を残し、読み込みの帯を外す', retry?.textContent === translate('pending.retry')
      && textOf(root).includes(translate('app.noReply')) && !textOf(root).includes(translate('sidebar.empty')) && !root.dataset.loading, textOf(root));
    retry?.onclick();
    t.ok('再試行を押すと再取得する', retries === 1);
    paint('s1', OWN);
    t.ok('取得後は再試行が消える', !findAll(root, n => n.dataset.key === 'stopped-retry').length);

    // ---- ほかのホストの行を足す前: この PC の行だけ・今までと同じ
    paint('s1', OWN);
    t.ok('ほかのホストの行が無いときは、この PC の行だけを出す（今までどおり）', chatRows(root).length === 2 && chatRows(root).every((r) => r.dataset.remoteSession === undefined));
    t.ok('この PC の行は、ホスト名を添えない（今までどおり）', findAll(root, (n) => n.classList.contains('row-src')).length === 0);
    t.ok('この PC の行の鍵と data-session は今までどおり', chatRows(root).every((r) => r.dataset.key === `s:${r.dataset.session}`));
    t.ok('この PC の s1 だけが選ばれる', selected(root).length === 1 && selected(root)[0].dataset.session === 's1');

    // ---- 足す: 同じ id の 's1' が 3 つのホストにある
    side.setRemoteRows(STUDIO, STUDIO_ROWS);
    side.setRemoteRows(MAC, MAC_ROWS);
    const rows = chatRows(root);
    t.ok('ほかのホストの行が足される（この PC 2 + Studio 2 + MacBook 1）', rows.length === 5, String(rows.length));
    const remoteRows = rows.filter((r) => r.dataset.remoteSession !== undefined);
    t.ok('ほかのホストの行には data-session を付けない（この PC の行を引く検索に混ざらない）', remoteRows.length === 3 && remoteRows.every((r) => r.dataset.session === undefined));
    t.ok('ほかのホストの行の鍵はホスト付き（同じ id でも別の行）',
      remoteRows.map((r) => r.dataset.key).sort().join('|') === [`s:${MAC}\u0000s1`, `s:${STUDIO}\u0000s1`, `s:${STUDIO}\u0000st2`].sort().join('|'),
      JSON.stringify(remoteRows.map((r) => r.dataset.key)));
    t.ok('同じ id の 3 つの行の鍵がすべて別', new Set(rows.map((r) => r.dataset.key)).size === 5);

    // 選ばれる行は、同じ id が 3 つあっても 1 行だけ（開いているホストの行）
    t.ok('今開いているのがこの PC なら、選ばれるのはこの PC の s1 だけ', selected(root).length === 1 && hostOf(selected(root)[0]) === OWN && selected(root)[0].dataset.session === 's1');
    paint('s1', STUDIO);
    t.ok('今開いているのが Studio なら、選ばれるのは Studio の s1 だけ（この PC の s1 は外れる）',
      selected(root).length === 1 && hostOf(selected(root)[0]) === STUDIO && selected(root)[0].dataset.remoteSession === 's1',
      JSON.stringify(selected(root).map((r) => r.dataset.key)));
    paint('s1', MAC);
    t.ok('今開いているのが MacBook なら、選ばれるのは MacBook の s1 だけ',
      selected(root).length === 1 && hostOf(selected(root)[0]) === MAC && textOf(selected(root)[0]).includes('MacBook の会話'));
    t.ok('選ばれた行は aria-selected・aria-current も付く', selected(root)[0].getAttribute('aria-selected') === 'true' && selected(root)[0].getAttribute('aria-current') === 'page'
      && chatRows(root).filter((r) => r.getAttribute('aria-selected') === 'true').length === 1);
    paint('st2', STUDIO);
    t.ok('Studio だけにある id（st2）でも、その 1 行だけが選ばれる', selected(root).length === 1 && selected(root)[0].dataset.remoteSession === 'st2');
    // currentHostId が古いまま（その行が一覧に無い）でも、この PC の行の選択を奪わない
    paint('l2', STUDIO);
    t.ok('開いている会話のホストが古いままでも、一覧に無い行は選ばれず、この PC の行が選ばれる',
      selected(root).length === 1 && selected(root)[0].dataset.session === 'l2');
    paint('s1', OWN);
    t.ok('この PC に戻すと、この PC の s1 だけが選ばれる', selected(root).length === 1 && hostOf(selected(root)[0]) === OWN && selected(root)[0].dataset.session === 's1');

    // ---- 行の中身: ホスト名・時刻・作業場所・印なし・ドラッグなし
    const studioS1 = remoteRows.find((r) => r.dataset.key === `s:${STUDIO}\u0000s1`);
    const studioTitle = textOf(studioS1);
    t.ok('ほかのホストの行はタイトルとホスト名（接尾辞）を出す', studioTitle.includes('Studio の会話') && findAll(studioS1, (n) => n.classList.contains('row-src')).map((n) => n.textContent).includes('Studio'), studioTitle);
    t.ok('ほかのホストの行に作業場所を出す', findAll(studioS1, (n) => n.classList.contains('row-cwd')).some((n) => n.textContent === 'app'));
    t.ok('ほかのホストの行に未読・実行中・待ちの印とドラッグを付けない',
      remoteRows.every((r) => !r.draggable && r.draggable !== true
        && findAll(r, (n) => /(^|\s)(row-dot|row-run|row-wait|unread|run-dot|wait-dot|row-mark|mark)(\s|$)/.test(n.className ?? '')).length === 0
        && !r.classList.contains('pending-row')));
    t.ok('並びは新しい順（Studio の s1 → この PC の s1 → MacBook の s1 → …）', (() => {
      const order = chatRows(root).map((r) => r.dataset.key);
      return order.indexOf(`s:${STUDIO}\u0000s1`) < order.indexOf('s:s1') && order.indexOf('s:s1') < order.indexOf(`s:${MAC}\u0000s1`);
    })(), JSON.stringify(chatRows(root).map((r) => r.dataset.key)));

    // ---- クリック: 行のホストで開く（検索の結果と同じ道）
    studioS1.onclick({ target: { closest: () => null } });
    t.ok('ほかのホストの行のクリックは、その行のホストで開く（id と hostId）',
      opened.length === 1 && opened[0].id === 's1' && opened[0].hostId === STUDIO && opened[0].jump === null, JSON.stringify(opened));
    const macRow = remoteRows.find((r) => r.dataset.host === MAC);
    macRow.onclick({ target: { closest: () => null } });
    t.ok('同じ id の別ホストの行は、そのホストで開く', opened.length === 2 && opened[1].id === 's1' && opened[1].hostId === MAC, JSON.stringify(opened));
    chatRows(root).find((r) => r.dataset.session === 'l2').onclick({ target: { closest: () => null } });
    t.ok('この PC の行は、今までどおり local で開く', opened.length === 3 && opened[2].id === 'l2' && opened[2].hostId === OWN, JSON.stringify(opened));
    paint('s1', STUDIO);
    const nowSelected = selected(root)[0];
    nowSelected.onclick({ target: { closest: () => null } });
    t.ok('開いている行のクリックでは、もう一度開かない', opened.length === 3);
    // 右クリックは読み取り系のメニュー（onRemoteContext）だけ
    const again = chatRows(root).find((r) => r.dataset.key === `s:${STUDIO}\u0000st2`);
    again.oncontextmenu({ preventDefault() {}, clientX: 5, clientY: 6 });
    t.ok('右クリックは、ほかのホストの行用の（読み取りだけの）メニューを開く', menus.length === 1 && menus[0].id === 'st2' && menus[0].hostId === STUDIO && menus[0].x === 5, JSON.stringify(menus));

    // ---- 行の出し入れ
    t.ok('setRemoteRows は local を受けない', (() => { side.setRemoteRows(OWN, [{ id: 'zz', title: 'x', lastModified: 1 }]); return chatRows(root).length === 5; })());
    side.setRemoteRows(MAC, []);
    t.ok('空を渡すと、そのホストの行が消える', chatRows(root).length === 4 && !chatRows(root).some((r) => r.dataset.host === MAC));
    side.setRemoteRows(MAC, null);
    t.ok('null でも同じ（ホストが無くなったとき）', chatRows(root).length === 4);
    side.setRemoteRows(STUDIO, [{ id: 'b1', title: 'bot', bot: { botId: 'x' }, lastModified: 1 }, { id: 'ok', title: 'ok', lastModified: 2 }]);
    t.ok('bot の会話は受けない', chatRows(root).filter((r) => r.dataset.host === STUDIO).length === 1);

    // ---- 絞り込み: ホストを絞れば、ほかのホストの行は出ない
    side.setRemoteRows(STUDIO, STUDIO_ROWS);
    side.setRemoteRows(MAC, MAC_ROWS);
    t.ok('（準備）また 5 行', chatRows(root).length === 5);

    // ---- 取りに行く条件の材料（listView）と契機の知らせ
    const view = side.listView();
    t.ok('listView: チャットの面・見えている・検索中でない', view.face === 'chats' && view.searching === false && typeof view.visible === 'boolean');
    t.ok('listView: 絞り込みを外したのでどのホストも通す', view.hostPass(STUDIO) && view.hostPass(MAC) && view.hosts.length === 3);
    t.ok('ホストの一覧が最初に渡されたときに知らせる', events.hosts >= 1, String(events.hosts));
    const hostsBefore = events.hosts;
    side.setDirectory({ hosts: HOSTS });
    t.ok('ホストの一覧が同じなら、知らせない', events.hosts === hostsBefore);
    side.setDirectory({ hosts: [HOSTS[0], HOSTS[1], { ...HOSTS[2], state: 'offline', askable: false }] });
    t.ok('ホストの状態（askable）が変わったら知らせる', events.hosts === hostsBefore + 1);
    t.ok('チャット面が描かれたら、見えたことを知らせる', events.shown >= 1);
    const shownBefore = events.shown;
    paint('s1', OWN);
    t.ok('描き直すだけでは、見えたことを何度も知らせない', events.shown === shownBefore);
    side.setFace('channels');
    side.setFace('chats');
    t.ok('面をチャットへ戻したら、見えたことを知らせる', events.shown > shownBefore);
  } finally {
    env.restore();
  }

  // 自分の一覧がまだ届かなくても、読めるホストから表示する。
  const desktop = installDom({ desktop: true });
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: () => props => { seen.value = props; }, onOpen() {} });
    const root = desktop.els.get('groups');
    side.setDirectory({ hosts: HOSTS, channels: [], bots: [] });
    side.setFace('chats');
    side.skeleton();
    const pending = side.listView();
    t.ok('自分の一覧を待つ間もほかのホストを取れる', remoteListTargets({ ...pending, view: pending }).length === 2);
    side.setRemoteRows(STUDIO, STUDIO_ROWS);
    t.ok('自分の一覧を待たずにほかの会話を描く', chatRows(root).length === 2);
    side.render(LOCAL_ROWS, { statuses: [], threads: [], currentId: 's1', currentHostId: OWN });
    t.ok('既定ですべての会話を表示する', chatRows(root).length === 4);
    seen.value.onChange([{ kind: 'host', values: [OWN] }]);
    t.ok('この PC を選ぶとほかのホストの行を出さない', chatRows(root).length === 2 && chatRows(root).every((r) => r.dataset.remoteSession === undefined));
    t.ok('この PC に絞ると、この PC の行にホスト名を添えない', findAll(root, (n) => n.classList.contains('row-src')).length === 0);
    const view = side.listView();
    t.ok('この PC に絞ると、取りに行く門が閉じている（問い合わせ 0）',
      !view.hostPass(STUDIO) && remoteListTargets({ hosts: view.hosts, hostPass: view.hostPass, view }).length === 0);
    t.ok('（同じ状態で、絞り込みを外せば門が開く）', remoteListTargets({ hosts: HOSTS, hostPass: () => true, view }).length === 2);
  } finally {
    desktop.restore();
  }

  // ---- 検索中は一覧を描き直さない（行の入れ替えを後に回す）・ホストが 1 つだけなら出さない
  const searching = installDom();
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: () => (props) => { seen.value = props; }, onOpen() {} });
    const root = searching.els.get('groups');
    side.setDirectory({ hosts: HOSTS, channels: [], bots: [] });
    side.setFace('chats');
    seen.value.onChange([]);
    side.render(LOCAL_ROWS, { statuses: [], threads: [], currentId: 's1' });
    side.setRemoteRows(STUDIO, STUDIO_ROWS);
    t.ok('（準備）検索していなければ、ほかのホストの行が出る', chatRows(root).length === 4);
    searching.els.get('q').value = 'abc';
    t.ok('検索中の listView は searching', side.listView().searching === true);
    t.ok('検索中は取りに行く門が閉じている', remoteListTargets({ hosts: HOSTS, hostPass: () => true, view: side.listView() }).length === 0);
    const before = chatRows(root).length;
    side.setRemoteRows(STUDIO, [STUDIO_ROWS[0]]);
    t.ok('検索中に行が変わっても、一覧を描き直さない（結果の画面を壊さない）', chatRows(root).length === before);
  } finally {
    searching.restore();
  }

  // ---- 状態を書けるホスト（同じ PC の WSL）の行は、つかんでほかの状態へ落とせる。ほかの PC の行はつかめない
  const movable = installDom();
  try {
    const seen = {}, moved = [];
    const side = createSide({ mountSidebarFilter: () => (props) => { seen.value = props; }, onOpen() {},
      remoteWrites: { canMove: hostId => hostId === STUDIO, setStatus: (s, status) => moved.push({ id: s.id, hostId: s.hostId, status }),
        moveGroup() {}, setGrouped() {}, joinGroup() {}, familyMenu() {} } });
    const root = movable.els.get('groups');
    side.setDirectory({ hosts: HOSTS, channels: [], bots: [] });
    side.setFace('chats');
    seen.value.onChange([]);
    side.render([LOCAL_ROWS[0], { ...LOCAL_ROWS[1], status: '作業中' }], { statuses: [{ status: '作業中' }], threads: [], currentId: 's1' });
    side.setRemoteRows(STUDIO, STUDIO_ROWS);
    side.setRemoteRows(MAC, MAC_ROWS);
    const rowOf = (host, id) => chatRows(root).find((r) => r.dataset.host === host && r.dataset.remoteSession === id);
    t.ok('WSL の行はつかめ、ほかの PC の行はつかめない', rowOf(STUDIO, 'st2')?.draggable === true && rowOf(MAC, 's1')?.draggable !== true);
    const transfer = { setData() {}, getData: () => 'st2' };
    rowOf(STUDIO, 'st2').ondragstart({ dataTransfer: transfer });
    const working = findAll(root, (n) => n.dataset.sideKey === 'group:作業中')[0];
    let allowed = false;
    working.dispatchEvent({ type: 'dragover', dataTransfer: transfer, preventDefault: () => { allowed = true; } });
    working.dispatchEvent({ type: 'drop', dataTransfer: transfer, preventDefault() {} });
    t.ok('WSL の行を別の状態へ落とすと、そのホストの行として状態を書く', allowed && moved.length === 1
      && moved[0].id === 'st2' && moved[0].hostId === STUDIO && moved[0].status === '作業中', JSON.stringify(moved));

    // 親子の会話は、書けるホストではそのホストの行どうしでまとまる（ほかの PC はまとめない）
    const parent = { id: 'p1', title: '親', lastModified: 800, cwd: '/srv/app' };
    const child = { id: 'c1', title: '子', lastModified: 700, cwd: '/srv/app', parent: { sessionId: 'p1' } };
    const joined = [];
    side.setRemoteRows(STUDIO, [parent, child, { id: 'solo', title: 'ひとり', lastModified: 600, cwd: '/srv/app', parent: { sessionId: 'p1' }, ungrouped: true }]);
    side.setRemoteRows(MAC, [parent, child]);
    const boxes = findAll(root, (n) => (n.dataset.sideKey ?? '').startsWith('family:'));
    t.ok('WSL の親子は 1 つのまとまり（ホスト付きの鍵）、ほかの PC はまとめない',
      boxes.length === 1 && boxes[0].dataset.sideKey === `family:${STUDIO}\u0000p1`, JSON.stringify(boxes.map(b => b.dataset.sideKey)));
    const familyMenus = [];
    side.dispose();
    const grouped = createSide({ mountSidebarFilter: () => (props) => { seen.value = props; }, onOpen() {},
      remoteWrites: { canMove: hostId => hostId === STUDIO, setStatus() {}, moveGroup() {}, setGrouped() {},
        joinGroup: (s, rootRow) => joined.push([s.id, rootRow.id]), familyMenu: (rootRow, members) => familyMenus.push([rootRow.id, members.map(m => m.id)]) } });
    grouped.setDirectory({ hosts: HOSTS, channels: [], bots: [] });
    grouped.setFace('chats');
    seen.value.onChange([]);
    grouped.render(LOCAL_ROWS, { statuses: [], threads: [], currentId: 's1' });
    grouped.setRemoteRows(STUDIO, [parent, child, { id: 'solo', title: 'ひとり', lastModified: 600, cwd: '/srv/app', parent: { sessionId: 'p1' }, ungrouped: true }]);
    const box = findAll(root, (n) => n.dataset.sideKey === `family:${STUDIO}\u0000p1`)[0];
    const rootRow = findAll(box, (n) => n.classList.contains('fam-root'))[0];
    rootRow.oncontextmenu({ preventDefault() {}, clientX: 1, clientY: 2 });
    t.ok('まとまりの根の右クリックは、そのホストのまとまりのメニュー', familyMenus.length === 1 && familyMenus[0][0] === 'p1' && familyMenus[0][1].join() === 'p1,c1', JSON.stringify(familyMenus));
    const soloRow = chatRows(root).find((r) => r.dataset.host === STUDIO && r.dataset.remoteSession === 'solo');
    soloRow.ondragstart({ dataTransfer: transfer });
    let over = false;
    box.dispatchEvent({ type: 'dragover', dataTransfer: transfer, preventDefault: () => { over = true; }, stopPropagation() {} });
    box.dispatchEvent({ type: 'drop', dataTransfer: transfer, preventDefault() {}, stopPropagation() {} });
    t.ok('外れた枝をまとまりへ落とすと、そのホストのまとまりに入れる', over && joined.length === 1 && joined[0].join() === 'solo,p1', JSON.stringify(joined));
  } finally {
    movable.restore();
  }
}
