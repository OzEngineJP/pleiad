// 脇のチャット一覧に、この PC の行とほかのホストの行を合わせて出す（web/side.mjs の render）。
// 同じ id の会話が複数のホストにあっても選ばれる行は 1 つ・クリックは行のホストで開く・違いはつながっているかだけ、を
// web/side.mjs を dom-stub で描いて確かめる。
import { t as translate } from '../../web/i18n.mjs';
import { N } from '../lib/dom-stub.mjs';
import { createSide as createSidebar } from '../../web/side.mjs';
import { paintSidebar } from '../../web/sidebar-rows.mjs';
import { placeKey, setOwnHostSource } from '../../web/host-ref.mjs';
import { hostStatusText } from '../../web/workspace-hosts.mjs';

export const name = 'side-remote-rows';
export const title = '脇の一覧: ほかのホストの行（同じ id でも選ばれるのは 1 行・行のホストで開く・印とドラッグはつながっている間だけ・オフライン・フォルダーの名前で絞る）';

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
    getElementById: document.getElementById, querySelectorAll: document.querySelectorAll, documentElement: document.documentElement, activeElement: document.activeElement,
    createTextNode: document.createTextNode, addEventListener: document.addEventListener,
    localStorage: globalThis.localStorage, plyDesktop: globalThis.plyDesktop,
  };
  const html = new N('html');
  html.lang = 'ja';
  document.getElementById = (id) => els.get(id) ?? null;
  document.querySelectorAll = () => []; // この画面には脇を開くボタンがない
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
      for (const key of ['getElementById', 'querySelectorAll', 'documentElement', 'activeElement', 'createTextNode', 'addEventListener']) {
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
/** 行の 2 行目に出したホスト名（出していなければ空の配列） */
const hostNames = (root) => findAll(root, (n) => n.classList.contains('row-host')).map((n) => n.textContent);
const selected = (root) => chatRows(root).filter((n) => n.classList.contains('sel'));
/** 行の中の字（dom-stub の textContent は子孫の字をつなぐ） */
const textOf = (node) => node.textContent;
// 偽のホストの実 ID（/^[a-z2-7]{26}$/）
const OWN = 'hostownzzzzzzzzzzzzl56od73';
const STUDIO = 'hoststudiozzzzzzzzzzzzzzzz';
const MAC = 'hostmaczzzzzzzzzzzzzzzzzzz';
const hostOf = (row) => row.dataset.host ?? OWN;

const HOSTS = [
  { id: OWN, name: 'Windows PC', state: 'ready', askable: true },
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
  { id: 's1', title: 'Studio の会話', lastModified: 900, cwd: 'app', backend: 'claude' },
  { id: 'st2', title: 'Studio の 2 本目', lastModified: 100, cwd: 'app' },
];
const MAC_ROWS = [{ id: 's1', title: 'MacBook の会話', lastModified: 300, cwd: 'app' }];

/** この PC の行と、ほかのホストの行を合わせて描く（web/sidebar-rows.mjs の paintSidebar と同じ渡し方） */
function painter(side, own = LOCAL_ROWS) {
  const others = new Map();
  let options = { statuses: [], threads: [] };
  const draw = (more = {}) => {
    options = { ...options, ...more };
    side.render([...own, ...[...others].flatMap(([hostId, rows]) => rows.map(row => ({ ...row, hostId })))], options);
  };
  return { draw, others(hostId, rows, more) { others.set(hostId, rows); draw(more); } };
}

export default async function (t) {
  setOwnHostSource(() => OWN);
  t.after?.(() => setOwnHostSource(null));
  const env = installDom();
  try {
    const opened = [];
    const events = { hosts: 0 };
    const menus = [], moved = [];
    const seen = {};
    const side = createSide({
      mountSidebarFilter: () => (props) => { seen.value = props; },
      onOpen: (id, jump, hostId) => opened.push({ id, jump, hostId }),
      onHostsChanged: () => { events.hosts++; },
      onSetStatus: (...args) => moved.push(args),
      onContext: (s, x, y) => menus.push({ id: s.id, hostId: s.hostId, x, y }),
    });
    const root = env.els.get('groups');
    side.setDirectory({ hosts: HOSTS, channels: [], bots: [] });
    side.setFace('chats');
    const list = painter(side);
    const paint = (currentId, currentHostId) => list.draw({ currentId, currentHostId });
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
    t.ok('2 つ以上のホストがあれば、この PC の行にも実際のホスト名を出す', hostNames(root).join() === 'Windows PC,Windows PC', textOf(root));
    t.ok('この PC の行の鍵と data-session は今までどおり', chatRows(root).every((r) => r.dataset.key === `s:${r.dataset.session}`));
    t.ok('この PC の s1 だけが選ばれる', selected(root).length === 1 && selected(root)[0].dataset.session === 's1');

    // ---- 足す: 同じ id の 's1' が 3 つのホストにある
    list.others(STUDIO, STUDIO_ROWS);
    list.others(MAC, MAC_ROWS);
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
    paint('l2', STUDIO);
    t.ok('開いている会話が一覧に無ければ、同じ id のこの PC の行も選ばない', selected(root).length === 0);
    paint('s1', OWN);
    t.ok('この PC に戻すと、この PC の s1 だけが選ばれる', selected(root).length === 1 && hostOf(selected(root)[0]) === OWN && selected(root)[0].dataset.session === 's1');

    // ---- 行の中身: ホスト名・時刻・作業場所・ドラッグ
    const studioS1 = remoteRows.find((r) => r.dataset.key === `s:${STUDIO}\u0000s1`);
    const studioTitle = textOf(studioS1);
    const localL2 = chatRows(root).find((r) => r.dataset.session === 'l2');
    for (const [row, label, place, full] of [
      [studioS1, 'Studio の会話', 'Studio / app', 'Studio / app'],
      [localL2, 'この PC の 2 本目', 'Windows PC / local-app', 'Windows PC / D:/dev/local-app'],
    ]) {
      const meta = findAll(row, (n) => n.classList.contains('row-meta'))[0];
      const placeNode = findAll(meta, (n) => n.classList.contains('row-place'))[0];
      t.ok(label + ': 2 行目は「ホスト名 / フォルダー名」と、最後に日時', textOf(row).includes(label) && placeNode?.textContent === place
        && meta.children.at(-1).classList.contains('row-when') && textOf(meta).startsWith(place), textOf(row));
      t.ok(label + ': 全文は hover と読み上げで分かる', placeNode?.attrs.title === full && row.getAttribute('aria-label').startsWith(label + ', ')
        && row.getAttribute('aria-label').includes(place), [placeNode?.attrs.title, row.getAttribute('aria-label')]);
    }
    t.ok('どのホストの行も、つかんで状態を変えられる', chatRows(root).every((r) => r.draggable === true));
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
    const again = chatRows(root).find((r) => r.dataset.key === `s:${STUDIO}\u0000st2`);
    again.oncontextmenu({ preventDefault() {}, clientX: 5, clientY: 6 });
    t.ok('右クリックは、行のホストを添えてメニューを頼む', menus.length === 1 && menus[0].id === 'st2' && menus[0].hostId === STUDIO && menus[0].x === 5, JSON.stringify(menus));

    // ---- つながっているか
    const rowOf = (hostId, id) => chatRows(root).find((r) => r.dataset.key === `s:${hostId}\u0000${id}`);
    const metaOf = (row) => textOf(findAll(row, (n) => n.classList.contains('row-meta'))[0]);
    const marksOf = (row) => findAll(row, (n) => /(^|\s)(run|wait|unread|warn|appr)/.test(n.className ?? '')).map((n) => n.className);
    const states = [
      { id: 'work', title: '動作中', state: 'working', cwd: 'app', lastModified: 60, status: '作業中' },
      { id: 'wait', title: '返事待ち', state: 'waiting', cwd: 'app', lastModified: 50 },
      { id: 'fail', title: '失敗', state: 'failed', cwd: 'app', lastModified: 40 },
      { id: 'news', title: '未読', state: null, cwd: 'app', lastModified: 30, completedAt: 30, readAt: 10 },
    ];
    list.others(STUDIO, states, { currentId: null, offline: new Set() });
    t.ok('稼働状況が届く前は、行の状態から印を出す', states.every(({ id }) => marksOf(rowOf(STUDIO, id)).length > 0), states.map(({ id }) => marksOf(rowOf(STUDIO, id))));
    const activity = { runningIds: new Set(['news']), waitingIds: new Set(), bgWaiting: new Map() };
    list.draw({ activityForHost: () => activity });
    t.ok('稼働状況が届いたら、そこから印を出す', !marksOf(rowOf(STUDIO, 'work')).length && !marksOf(rowOf(STUDIO, 'wait')).length && marksOf(rowOf(STUDIO, 'news')).length > 0);
    const offline = hostStatusText('offline');
    list.draw({ offline: new Set([STUDIO]) });
    t.ok('切れても行は残り、動いていた行の場所に「オフライン」を出す', metaOf(rowOf(STUDIO, 'work')).startsWith(`Studio · ${offline}`) && rowOf(STUDIO, 'work').getAttribute('aria-label').includes(offline)
      && ['wait', 'fail', 'news'].every((id) => metaOf(rowOf(STUDIO, id)).includes('Studio / app')), states.map(({ id }) => metaOf(rowOf(STUDIO, id))));
    t.ok('切れている間は、動作中・返事待ち・失敗の印を出さず、未読だけを出す', ['work', 'wait', 'fail'].every((id) => !marksOf(rowOf(STUDIO, id)).length) && marksOf(rowOf(STUDIO, 'news')).length > 0,
      states.map(({ id }) => marksOf(rowOf(STUDIO, id))));
    t.ok('切れている行はつかめない。ほかの行はつかめる', states.every(({ id }) => !rowOf(STUDIO, id).draggable) && rowOf(MAC, 's1').draggable === true);
    list.draw({ outdated: new Set([STUDIO]) });
    t.ok('版が古くて読めないホストは、絞り込みの候補で更新が必要と分かる',
      seen.value.kinds.find((k) => k.id === 'host').options.find((o) => o.value === STUDIO).hint === hostStatusText('update-required'));

    // ---- つかんで別の状態へ
    list.draw({ offline: new Set(), outdated: new Set() });
    const drag = { setData() {}, dropEffect: '', effectAllowed: '' };
    const macRow2 = rowOf(MAC, 's1');
    macRow2.dispatchEvent({ type: 'dragstart', dataTransfer: drag });
    const heading = findAll(root, (n) => n.dataset?.sideKey === 'group:作業中')[0];
    heading.dispatchEvent({ type: 'drop', preventDefault() {}, dataTransfer: drag });
    t.ok('落とした行の id とホストを渡す（同じ id のこの PC の行ではなく）', moved.length === 1 && moved[0].join() === `s1,作業中,${MAC}`, JSON.stringify(moved));

    // ---- 一時チャットのスレッド
    const thread = { id: 'thread:h1:root', hostId: STUDIO, title: 'Studio のスレッド', status: null, state: 'waiting', cwd: 'app', lastModified: 70, completedAt: 70, readAt: 0,
      thread: { channelId: 'h1', threadId: 'root' }, bot: { botId: null, channelId: 'h1', threadId: 'root', kind: 'thread' }, home: true };
    list.draw({ threads: [thread, { ...thread, id: 'thread:c9:root', title: 'チャンネルのスレッド', thread: { channelId: 'c9', threadId: 'root' }, home: false }] });
    const threadRow = rowOf(STUDIO, 'thread:h1:root');
    t.ok('ほかのホストの一時チャットのスレッドも行になり、チャンネルのスレッドは出さない', Boolean(threadRow) && marksOf(threadRow).length > 0 && !textOf(root).includes('チャンネルのスレッド'));
    opened.length = 0;
    threadRow.onclick({ target: { closest: () => null } });
    t.ok('スレッドも行のホストで開く', opened[0].id === 'thread:h1:root' && opened[0].hostId === STUDIO);
    t.ok('タブの点は、どのホストの待ち・未読も数える', side.attention().waiting && side.attention().unread);

    // ---- 脇を閉じている時の印（≡）
    const marks = [];
    const paintMark = (extra) => paintSidebar({
      side: { render() {}, skeleton() {} }, t: (key) => key, frame: { attention: (counts) => marks.push(counts), syncList() {} },
      reads: { hasUnread: () => false }, sessions: [{ id: 's1' }], rows: [{ id: 's1' }], runningIds: new Set(), waitingIds: new Set(['s1']),
      bgWaiting: new Map(), sessionsLoaded: true, threadsLoaded: true, currentHostId: MAC,
      others: { offline: new Set([STUDIO]), outdated: new Set(), rows: [
        { id: 's1', hostId: STUDIO, state: 'waiting', completedAt: 20, readAt: 0 },
        { id: 'w', hostId: 'laptop', state: 'waiting' },
        { id: 'r', hostId: 'laptop', state: 'working', completedAt: 20, readAt: 0 },
        { id: 'u', hostId: 'laptop', state: 'idle', completedAt: 20, readAt: 0 },
        { id: 'thread:h1:root', hostId: 'laptop', state: 'waiting', thread: { channelId: 'h1', threadId: 'root' } },
      ] }, ...extra,
    });
    paintMark();
    t.ok('閉じた脇の印は、ほかのホストの会話の待ち・未読も数える（切れているホストは未読だけ・動いている間の未読は数えない）',
      marks[0].waiting === 2 && marks[0].unread === 2, JSON.stringify(marks[0]));
    paintMark({ currentId: 'u', currentHostId: 'laptop' });
    t.ok('開いているほかのホストの会話は数えない', marks[1].unread === 1, JSON.stringify(marks[1]));

    t.ok('ホストの一覧が最初に渡されたときに知らせる', events.hosts >= 1, String(events.hosts));
    const hostsBefore = events.hosts;
    side.setDirectory({ hosts: HOSTS });
    t.ok('ホストの一覧が同じなら、知らせない', events.hosts === hostsBefore);
    side.setDirectory({ hosts: [HOSTS[0], HOSTS[1], { ...HOSTS[2], state: 'offline', askable: false }] });
    t.ok('ホストの状態（askable）が変わったら知らせる', events.hosts === hostsBefore + 1);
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
    side.render(STUDIO_ROWS.map((row) => ({ ...row, hostId: STUDIO })), { statuses: [], threads: [], threadsPending: true });
    t.ok('自分の一覧を待たずにほかの会話を描く', chatRows(root).length === 2);
    const list = painter(side);
    list.others(STUDIO, STUDIO_ROWS, { currentId: 's1', currentHostId: OWN });
    t.ok('既定ですべての会話を表示する', chatRows(root).length === 4);
    seen.value.onChange([{ kind: 'host', values: [OWN] }]);
    t.ok('この PC を選ぶとほかのホストの行を出さない', chatRows(root).length === 2 && chatRows(root).every((r) => r.dataset.remoteSession === undefined));
    t.ok('この PC に絞ると、フォルダー名だけにする', hostNames(root).length === 0
      && findAll(root, (n) => n.classList.contains('row-cwd')).every((n) => n.textContent === 'local-app' && n.attrs.title === 'D:/dev/local-app'));
    seen.value.onChange([{ kind: 'folder', values: [placeKey(STUDIO, 'app')] }]);
    t.ok('ほかのホストの行は、フォルダーの名前で絞れる', chatRows(root).length === 2 && chatRows(root).every((r) => r.dataset.host === STUDIO));
    const own = [{ id: 'l3', title: '同じ名前のフォルダー', lastModified: 50, cwd: 'D:/dev/app' }];
    side.render([...own, ...STUDIO_ROWS.map((row) => ({ ...row, hostId: STUDIO }))], { statuses: [], threads: [] });
    const folders = seen.value.kinds.find((k) => k.id === 'folder').options;
    t.ok('同じ名前のフォルダーもホスト別に数える', folders.length === 2
      && folders.some(f => f.value === 'D:/dev/app' && f.hint === '1')
      && folders.some(f => f.value === placeKey(STUDIO, 'app') && f.hint === '2'), JSON.stringify(folders));
    seen.value.onChange([{ kind: 'folder', values: ['D:/dev/app'] }]);
    t.ok('この PC のフォルダーで絞ると、同じ名前のほかのホストの行は出さない', chatRows(root).length === 1 && chatRows(root)[0].dataset.remoteSession === undefined);
  } finally {
    desktop.restore();
  }

  // ---- ホスト名を出すのは、一覧に出るホストが 2 つ以上のときだけ
  const counting = installDom();
  try {
    const side = createSide({ mountSidebarFilter: () => () => {}, onOpen() {} });
    const root = counting.els.get('groups');
    const paint = (hosts, rows = LOCAL_ROWS) => { side.setDirectory({ hosts, channels: [], bots: [] }); side.render(rows, { statuses: [], threads: [] }); };
    side.setFace('chats');
    paint([HOSTS[0]]);
    t.ok('ホストが 1 つなら、フォルダー名と日時だけ', hostNames(root).length === 0 && chatRows(root).length === 2
      && chatRows(root).every((r) => !r.getAttribute('aria-label').includes('Windows PC')), textOf(root));
    paint([HOSTS[0], { ...HOSTS[1], state: 'offline', askable: false }]);
    t.ok('止まっているホストも数える', hostNames(root).join() === 'Windows PC,Windows PC', textOf(root));
    paint([{ id: OWN, name: OWN }, HOSTS[1]]);
    t.ok('名前が分からないホストは、ID も代わりの言葉も出さない', hostNames(root).length === 0 && !textOf(root).includes(OWN), textOf(root));
    paint(HOSTS, [{ ...LOCAL_ROWS[0], worktree: { origin: 'D:/dev/local-app', path: 'D:/wt/a' }, cwd: 'D:/wt/a', origin: { by: 'external', place: 'terminal' } },
      { ...STUDIO_ROWS[0], hostId: STUDIO, worktree: { origin: 'app' } }]);
    const places = findAll(root, (n) => n.classList.contains('row-place'));
    t.ok('worktree の印はフォルダー名のすぐ前（どのホストの行も）', places.length === 2 && places.every((n) => {
      const folder = n.children.at(-1);
      return folder.classList.contains('row-cwd') && folder.children[0].classList.contains('wt-ic');
    }), places.map(textOf));
    const own = chatRows(root).find((r) => r.dataset.session === 's1');
    const marks = findAll(own, (n) => n.classList.contains('row-meta'))[0].children.map((n) => n.className);
    t.ok('作成元は場所の後ろ、日時は最後', marks.slice(-4).join() === 'row-place,row-sep,row-origin,row-when', marks);
  } finally {
    counting.restore();
  }

  // ---- 検索の結果: 日時の位置は、行のホスト名の有無ではなく、ホスト名を出す一覧かで決める
  const results = installDom();
  try {
    let shown = [];
    const sortLabel = new N('span');
    results.els.get('resSort').querySelector = () => sortLabel;
    const side = createSide({ mountSidebarFilter: () => () => {}, onOpen() {}, setSearchResults: (rows) => { shown = rows; } });
    const search = (hosts) => {
      side.setDirectory({ hosts, channels: [], bots: [] });
      results.els.get('q').value = '2 本目';
      side.render(LOCAL_ROWS, { statuses: [], threads: [] });
      return shown[0];
    };
    const partsOf = (row) => row.meta.map((part) => part.node ? textOf(part.node) : part.className);
    side.setFace('chats');
    const named = search(HOSTS);
    t.ok('ホスト名を出す一覧の検索結果は、場所が左、日時が最後', shown.length === 1 && partsOf(named).join() === 'Windows PC / local-app,row-when' && named.metaClass.includes('by-host'), partsOf(named));
    const unnamed = search([{ id: OWN, name: OWN }, HOSTS[1]]);
    t.ok('名前が分からないホストの検索結果も、日時は最後（場所はフォルダー名だけ）', partsOf(unnamed).join() === 'local-app,row-when' && unnamed.metaClass === named.metaClass, partsOf(unnamed));
    const single = search([HOSTS[0]]);
    t.ok('ホストが 1 つの検索結果は、今までの並び', partsOf(single).join() === 'row-when,local-app' && single.metaClass === 'row-meta', partsOf(single));
  } finally {
    results.restore();
  }

  // ---- 検索: つながっていないホストの一致は、本文の検索の答えに足す
  const searching = installDom();
  try {
    let shown = [];
    const sortLabel = new N('span');
    searching.els.get('resSort').querySelector = () => sortLabel;
    const asked = [];
    const side = createSide({ mountSidebarFilter: () => () => {}, onOpen() {}, setSearchResults: (rows) => { shown = rows; },
      onSearch: async () => ({ total: 0, sessions: [] }),
      searchHosts: { hosts: () => [HOSTS[0], HOSTS[2]], search: async (hostId) => { asked.push(hostId); return { total: 0, sessions: [] }; } } });
    side.setDirectory({ hosts: HOSTS, channels: [], bots: [] });
    side.setFace('chats');
    const list = painter(side);
    searching.els.get('q').value = 'の会話';
    list.others(STUDIO, STUDIO_ROWS, { offline: new Set([STUDIO]) });
    list.others(MAC, MAC_ROWS);
    t.ok('手元の一致は、どのホストの行も出す', shown.map((r) => r.heading.text).join() === 'Studio の会話,この PC の会話,MacBook の会話', shown.map((r) => r.heading.text));
    await new Promise((resolve) => setTimeout(resolve, 400));
    t.ok('答えが届いた後も、つながっていないホストの一致は残す', shown.map((r) => r.heading.text).join() === 'Studio の会話', shown.map((r) => r.heading.text));
  } finally {
    searching.restore();
  }

  // ---- 自分のホストが無い画面で PC が全部止まっていると、開いている面はどのホストの物でもない。チャンネルの行は id で選ぶ
  const ownless = installDom();
  try {
    setOwnHostSource(() => '', () => true);
    const side = createSide({ mountSidebarFilter: () => () => {}, onOpen() {} });
    side.setFace('channels');
    side.setDirectory({ hosts: [{ id: MAC, name: 'MacBook', state: 'offline' }], bots: [], selected: { kind: 'channel', id: 'news' },
      channels: [{ id: 'news', name: 'News', kind: 'channel', hostId: MAC }] });
    const rows = findAll(ownless.els.get('groups'), (n) => n.classList?.contains('channel-thread-face'));
    t.ok('止まっている PC のチャンネルを開いていれば、左の一覧の行が選ばれる', rows.length === 1 && rows[0].getAttribute('aria-current') === 'page',
      `${rows.length} ${rows[0]?.getAttribute('aria-current')}`);
  } finally {
    setOwnHostSource(() => OWN);
    ownless.restore();
  }
}
