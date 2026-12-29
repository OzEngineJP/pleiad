// 脇の置き場所の木。一時チャットは状態へドラッグ、チャンネルは行のメニュー。
// web/side.mjs を dom-stub で実際に描き、行の dragstart → 節の dragover → drop で onSetStatus が呼ばれるまで確かめる。
// onSetStatus からサーバーへの振り分け（スレッドの行 id → channels.setThreadStatus。会話は今までどおり setStatus）は、
// web/client.mjs の該当部分を vm で走らせて確かめる（tests/unit/sidebar-client-moves.mjs と同じやり方）。
import { createSidebarMenus } from '../../web/sidebar-menus.mjs';
import { setSessionSidebarRowStatus } from '../../web/session-list-sync.mjs';
import { N } from '../lib/dom-stub.mjs';
import { createSide as createSidebar } from '../../web/side.mjs';
import { paintSidebar } from '../../web/sidebar-rows.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
import { createSidebarThreads, threadOfRow } from '../../web/sidebar-threads.mjs';
import { threadFolderItems } from '../../web/sidebar-thread-menu.mjs';
import { sessionTitle } from '../../core/bots/sessions.mjs';
import { t as tr } from '../../web/i18n.mjs';
import { createDescribeRoute } from '../../web/frame-describe-route.mjs';
import { testRows } from '../lib/conversation-rows.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'side-thread-status';
export const title = '脇の木: 会話のドラッグ・スレッドのメニュー・畳み・待ち・フィルター';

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
    if (part.tag && part.title) node.title = part.title;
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

// createSide が触る要素の id（web/index.html の脇）。無いと getElementById が null を返して落ちるので全部置く
const IDS = ['groups', 'q', 'filterMount', 'filterOutside', 'keyHint', 'clearFilterOutside', 'newSession',
  'settings', 'sidebar', 'qClear', 'recentPop', 'resHead', 'resArc', 'resCount', 'resLive', 'resSort',
  'searchHint', 'sideUndo'];

/** dom-stub（document.createElement だけ）に、createSide が要る面を足す。終わったら元に戻す（同じ worker の後の suite へ残さない） */
function installDom(prefs = {}) {
  const firstSide = liveSides.length;
  const els = new Map(IDS.map((id) => [id, new N(id === 'q' ? 'input' : 'div')]));
  els.get('q').value = '';
  const saved = {
    getElementById: document.getElementById,
    querySelectorAll: document.querySelectorAll,
    documentElement: document.documentElement,
    activeElement: document.activeElement,
    createTextNode: document.createTextNode,
    addEventListener: document.addEventListener,
    localStorage: globalThis.localStorage,
  };
  const html = new N('html');
  html.lang = 'ja';
  document.getElementById = (id) => els.get(id) ?? null;
  document.documentElement = html;
  document.activeElement = null;
  document.createTextNode = (text) => { const node = new N('span'); node.textContent = text; return node; };
  document.addEventListener = () => {};
  const storage = new Map([['pleiad-side', JSON.stringify(prefs)]]);
  globalThis.localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) };
  return {
    els,
    restore() {
      while (liveSides.length > firstSide) liveSides.pop().dispose();
      for (const key of ['getElementById', 'querySelectorAll', 'documentElement', 'activeElement', 'createTextNode', 'addEventListener']) {
        if (saved[key] === undefined) delete document[key]; else document[key] = saved[key];
      }
      globalThis.localStorage = saved.localStorage;
    },
  };
}

const walk = (node, fn) => { fn(node); for (const c of node.children ?? []) if (c instanceof N) walk(c, fn); };
const find = (root, pred) => { let out = null; walk(root, (n) => { if (!out && pred(n)) out = n; }); return out; };
const sectionOf = (root, status) => find(root, (n) => n.dataset.sideKey === `group:${status}`);
const rowOf = (root, id) => find(root, (n) => n.dataset.session === id);
const j2 = (value) => JSON.stringify(value);

/** 最小のドラッグの出来事。preventDefault・stopPropagation・dataTransfer だけ持つ */
const dragEvent = (type, store = {}) => ({
  type, clientX: 0, clientY: 0,
  dataTransfer: { store, setData(k, v) { this.store[k] = v; }, getData(k) { return this.store[k]; }, effectAllowed: '', dropEffect: '' },
  preventDefault() { this.defaultPrevented = true; },
  stopPropagation() { this.stopped = true; },
});

export default async function (t) {
  setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73');
  t.after?.(() => setOwnHostSource(null));
  const channel = { id: 'c1', kind: 'channel', name: 'dev' };
  const titleDom = installDom();
  try {
    const side = createSide({});
    checkTitles(side);
  } finally { titleDom.restore(); }

  function checkTitles(side) {
    for (const icon of ['', '🦉', '👩🏽‍💻']) {
      const bot = { id: 'b1', name: 'Owl', icon };
      const title = sessionTitle(bot, channel, '本文の先頭 › 続き');
      t.ok('sessionTitle は未設定なら名前から始まり、絵文字があれば保持する', title === `${icon ? `${icon} ` : ''}Owl · #dev › 本文の先頭 › 続き`);
      t.ok('DM の題名にも不要な空白を加えない', sessionTitle(bot, { kind: 'dm' }) === (icon ? `${icon} Owl` : 'Owl'));
      for (const loaded of [false, true]) {
        side.setDirectory({ bots: loaded ? [bot] : [], channels: loaded ? [channel] : [] });
        const s = { title, bot: { botId: bot.id, channelId: channel.id, kind: 'thread' } };
        t.ok('会話一覧は辞書の読込前後とも本文の先頭を題名にする', side.sessionName(s) === '本文の先頭 › 続き');
      }
      side.setDirectory({});
      t.ok('本文のない会話は題名から bot 名を復元する', side.sessionName({ title: sessionTitle(bot), bot: { botId: bot.id } }) === 'Owl');
    }
    t.ok('先頭空白のある未設定アイコンの旧題名も復元する', side.sessionName({ title: ' Owl · #dev › 以前の会話', bot: { botId: 'b1' } }) === '以前の会話');
  }

  // ---- 描画とドラッグ（web/side.mjs を実際に走らせる）
  const dom = installDom();
  try {
    const calls = [];
    const side = createSide({
      onOpen: () => {},
      onContext: (s) => calls.push(['context', s.id]),
      onSetStatus: (id, status) => calls.push(['setStatus', id, status]),
      onSetGrouped: (s, ungrouped) => calls.push(['setGrouped', s.id, ungrouped]),
    });
    side.setDirectory({ channels: [{ id: 'c1', kind: 'channel', name: 'dev' }] });
    const threadRow = {
      id: 'thread:c1:t1',
      thread: { channelId: 'c1', threadId: 't1' },
      bot: { botId: 'b1', channelId: 'c1', threadId: 't1', kind: 'thread' },
      title: 'スレッドの行', status: 'A', lastModified: 2000,
    };
    side.render([{ id: 's1', title: '会話の行', status: 'A', cwd: '/work', lastModified: 1000 }], {
      statuses: [{ status: 'A' }, { status: 'B', kept: true }],
      threads: [threadRow],
    });
    const root = dom.els.get('groups');
    t.ok('状態ごとの節（A と B）が描かれる', Boolean(sectionOf(root, 'A') && sectionOf(root, 'B')));
    t.ok('チャットの面: 会話は状態の節の中、チャンネルのスレッドは出さない（bot の面に出す）',
      Boolean(rowOf(sectionOf(root, 'A'), 's1')) && !rowOf(root, threadRow.id));
    side.setFace('channels');
    t.ok('bot の面: チャンネルは 1 行で、スレッドの行は脇に出さない',
      Boolean(find(root, n => n.dataset.sideKey === 'chsec:c1')) && !rowOf(root, threadRow.id));
    side.setFace('chats');
    const secA = sectionOf(root, 'A'), secB = sectionOf(root, 'B');
    const sessEl = rowOf(root, 's1');
    t.ok('チャットの会話は掴める', sessEl.draggable === true);
    sessEl.dispatchEvent(dragEvent('dragstart'));
    const overB = dragEvent('dragover');
    secB.dispatchEvent(overB);
    t.ok('別の状態の節はドロップを受ける', overB.defaultPrevented === true);
    secB.dispatchEvent(dragEvent('drop'));
    t.ok('落とすと会話の状態が変わる', calls.length === 1 && calls[0][1] === 's1' && calls[0][2] === 'B', JSON.stringify(calls));

    // 同じ状態へは落とせない（節が受けないので drop も来ない）
    sessEl.dispatchEvent(dragEvent('dragstart'));
    const overA = dragEvent('dragover');
    secA.dispatchEvent(overA);
    t.ok('同じ状態の節は受けない', overA.defaultPrevented !== true);
    sessEl.dispatchEvent(dragEvent('dragend'));
    t.ok('同じ状態へ落としても状態の変更は呼ばれない', calls.length === 1, JSON.stringify(calls));

    // bot の会話（スレッドではない s.bot の行）は、今までどおり掴めない
    side.render([{ id: 's2', title: 'bot の会話', status: 'A', cwd: '/work', lastModified: 900, bot: { botId: 'b1', kind: 'dm' } }], {
      statuses: [{ status: 'A' }, { status: 'B', kept: true }],
      threads: [threadRow],
    });
    // bot の DM は Bots の行で示し、チャットには入れない
    t.ok('bot の会話の行は掴めないまま（状態を持たない）', !rowOf(root, 's2') || rowOf(root, 's2').draggable !== true);
  } finally {
    dom.restore();
  }

  // ---- 手元の一覧の行から開くとき、行き先のホストは 'hostownzzzzzzzzzzzzl56od73' と明示する（別のホストが同じ ID を名乗っていても手元へ行く）
  const openHostDom = installDom();
  try {
    const opened = [];
    const navigated = [];
    const side = createSide({ onOpen: (id, jump, hostId) => opened.push([id, jump, hostId]) });
    side.render([{ id: 's_dup', title: '手元の会話', status: 'A', cwd: '/work', lastModified: 1000 }], { statuses: [{ status: 'A' }] });
    const root = openHostDom.els.get('groups');
    const row = rowOf(root, 's_dup');
    row.treeOpen();
    row.onclick({ target: { closest: () => null } });
    t.ok('枠が無い面: 行から開くと onOpen に hostId に自分のホストの ID を渡す（行の onclick も・キーボードの open も）',
      j2(opened) === j2([['s_dup', null, 'hostownzzzzzzzzzzzzl56od73'], ['s_dup', null, 'hostownzzzzzzzzzzzzl56od73']]), j2(opened));
    const disconnect = side.connectFrameList('chats', { active: true, navigate: (path, target) => navigated.push([path, target]), closeList: () => {} });
    await Promise.resolve();
    opened.length = 0;
    rowOf(root, 's_dup').treeOpen();
    t.ok('枠のある面: 行から開くと frame.navigate に自分のホストの ID を渡し、onOpen は通らない',
      j2(navigated) === j2([[['s_dup'], { hostId: 'hostownzzzzzzzzzzzzl56od73' }]]) && !opened.length, j2({ navigated, opened }));
    disconnect();
  } finally {
    openHostDom.restore();
  }

  // ---- 戻る・進むの履歴に出す会話の名前は、脇の行の名前と同じ（web/frame-describe-route.mjs の describeRoute が side.sessionName を使う）。
  //      題の無い会話（"(no title)"）は英語の印のまま出さず、脇と同じ「新しいセッション」
  const nameDom = installDom();
  try {
    const side = createSide({});
    const chats = [
      { id: 's_untitled', title: '(no title)', status: 'A', lastModified: 2000 },
      { id: 's_named', title: '名前のある会話', status: 'A', lastModified: 1000 },
    ];
    side.render(chats, { statuses: [{ status: 'A' }] });
    const root = nameDom.els.get('groups');
    // 会話の題は画面の要素を読まない（screen は渡さない）
    const describeRoute = createDescribeRoute({ app: { state: { sessions: chats }, side, conversationRows: testRows({ sessions: chats }) }, settingsPages: [], t: tr });
    for (const chat of chats) {
      const sideName = rowOf(root, chat.id)?.getAttribute('aria-label')?.split(', ')[0];
      const shown = describeRoute({ area: 'chats', path: [chat.id] });
      t.ok(`履歴の会話の名前は脇の行と同じ（${chat.title}）`, shown.kind === 'chat' && Boolean(sideName) && shown.title === sideName, j2({ shown, sideName }));
    }
    const untitled = describeRoute({ area: 'chats', path: ['s_untitled'] }).title;
    t.ok('題の無い会話は「新しいセッション」で、"(no title)" を出さない', untitled === tr('session.untitled') && untitled !== '(no title)', untitled);
  } finally { nameDom.restore(); }

  // ---- 走っている行の印は、チャットの行とチャンネルのスレッドの行で同じ弧（衛星は裏の作業を待つときだけ）
  const runningMarkDom = installDom();
  try {
    const side = createSide({});
    side.setDirectory({ channels: [channel] });
    const thread = { id: 'thread:c1:t1', title: 'dev', thread: { channelId: 'c1', threadId: 't1' }, status: 'A', lastModified: 1000 };
    side.setFace('channels');
    side.render([], { threads: [thread], runningIds: new Set([thread.id]) });
    const threadMark = find(find(runningMarkDom.els.get('groups'), n => n.dataset.sideKey === 'chsec:c1'), n => n.classList.contains('channel-thread-mark'))?.children[0];
    t.ok('走っているスレッドを持つチャンネルの行は衛星ではなく弧', threadMark?.getAttribute('class') === 'run', threadMark?.getAttribute('class'));
    side.setFace('chats');
    side.render([{ id: 's-run', title: 'chat', status: 'A', lastModified: 900 }], { statuses: [{ status: 'A' }], threads: [thread], runningIds: new Set(['s-run']) });
    const chatMark = find(rowOf(runningMarkDom.els.get('groups'), 's-run'), n => n.className === 'run' || n.className === 'run sat');
    t.ok('走っているチャットの行も同じ弧', chatMark?.className === 'run', chatMark?.className);
  } finally {
    runningMarkDom.restore();
  }

  // ---- 件数で絞らずに全部・手動の畳みの印。最後の好みは前の版の「ほか n 件」を開いた区画（chMore・statusMore）が残っているもの
  const rows = Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, title: `chat ${i}`, status: 'A', backend: 'fake', cwd: '/work', lastModified: 10000 - i }));
  for (const prefs of [{}, { filter: { status: 'A' } }, { filter: { backends: ['fake'] } }, { filter: { dir: '/work' } }, { chMore: ['a'], statusMore: ['A'], chCollapsed: ['home', 'c1'] }]) {
    const d = installDom(prefs);
    try {
      const routinesSec = new N('section'); routinesSec.dataset.sec = 'routines';
      const channelsSec = new N('section'); channelsSec.dataset.sec = 'channels';
      const side = createSide({ channelExtras: () => [routinesSec, channelsSec] });
      side.setDirectory({ channels: [{ id: 'z', name: 'Zulu', kind: 'channel' }, { id: 'a', name: 'Alpha', kind: 'channel' }] });
      const threads = Array.from({ length: 7 }, (_, i) => ({ id: `thread:a:t${i}`, title: `thread ${i}`, thread: { channelId: 'a', threadId: `t${i}` }, status: i === 0 ? 'B' : 'A', lastModified: 10000 - i }));
      side.render(rows, { statuses: [{ status: 'A', icon: '◐' }, { status: 'B' }], threads, currentId: 's7', waitingIds: new Set(['s8', 'thread:a:t6']) });
      const root = d.els.get('groups');
      const a = sectionOf(root, 'A');
      t.ok('状態の会話を 9 件すべて出し、「ほか n 件」の行は無い', rows.every(r => !!rowOf(a, r.id)) && !find(root, n => String(n.dataset.key ?? '').startsWith('m:')) && !root.textContent.includes('ほか'));
      find(sectionOf(root, 'A'), n => n.dataset.key === 'g:A').treeExpand(false);
      if ('chMore' in prefs) {
        const saved = JSON.parse(localStorage.getItem('pleiad-side'));
        t.ok('前の版の chMore・statusMore・"home" の畳みは読まず、次の保存で消える',
          !('chMore' in saved) && !('statusMore' in saved) && !saved.chCollapsed.includes('home') && saved.chCollapsed.includes('c1') && saved.collapsed.includes('A'), JSON.stringify(saved));
      }
      t.ok('畳んだ状態の見出しに待ちの印', sectionOf(root, 'A').classList.contains('collapsed') && !!find(sectionOf(root, 'A').children[0], n => n.classList.contains('wait')));
      t.ok('あなたを待っている区画は無い', !find(root, n => n.classList.contains('bot-waits')));
      t.ok('チャットの面は状態ごとのフォルダーだけ（「チャット」見出し・ルーティン・チャンネルは無い）',
        !find(root, n => n.dataset.sideKey === 'chsec:home') && root.children.every(n => String(n.dataset.sideKey ?? '').startsWith('group:')));
      side.setFace('channels');
      const channel = find(root, n => n.dataset.sideKey === 'chsec:a');
      if (prefs.filter?.dir || prefs.filter?.backends) {
        t.ok('スレッドの持たない値で絞る間はチャンネルを見せない', !channel && !find(root, n => n.dataset.sideKey === 'chsec:z'));
      } else {
        t.ok('チャンネルは 1 行だけで、スレッドの行を脇に出さない', !!channel && [0, 1, 2, 3, 4, 5, 6].every(i => !rowOf(root, `thread:a:t${i}`)));
        t.ok('中のスレッドの待ちをチャンネルの行の印にまとめる', !!find(channel, n => n.classList.contains('channel-thread-mark') && n.children.length === 1));
      }
      const order = root.children.map(n => n.dataset.sec ?? n.dataset.sideKey);
      t.ok('bot の面: ルーティン・チャンネル・Bots の順', order.join() === (prefs.filter ? 'section:channels,section:bots' : 'routines,section:channels,section:bots'), order.join());
      t.ok('フィルター中はルーティンとチャンネルの追加欄を隠す', prefs.filter ? !root.contains(routinesSec) && !root.contains(channelsSec) : root.contains(routinesSec) && root.contains(channelsSec));
      if (!prefs.filter) {
        const group = find(root, n => n.dataset.sideKey === 'section:channels');
        const body = group.children[1];
        t.ok('チャンネルと追加の行をチャンネル見出しの中に置く', body.children.includes(channel) && body.children.at(-1).textContent.includes('チャンネルを追加'));
        group.children[0].treeExpand(false);
        t.ok('チャンネル見出しを畳める', find(root, n => n.dataset.sideKey === 'section:channels').children[0].getAttribute('aria-expanded') === 'false');
      }
      t.ok('状態の絞り込みでは空のチャンネルを出さない', !prefs.filter || !find(root, n => n.dataset.sideKey === 'chsec:z'));
    } finally { d.restore(); }
  }

  // ---- チャンネルの長い名前。名前は 2 行で切れても全文をツールチップに持ち、
  //      bot の面の絞り込みの「長い名前をすべて表示」で #groups.full-names を切り替え、端末に残す
  for (const prefs of [{}, { fullNames: true }]) {
    const d = installDom(prefs);
    try {
      const seen = {};
      const side = createSide({ mountSidebarFilter: () => (props) => { seen.value = props; } });
      side.setDirectory({ channels: [{ id: 'a', name: 'とても長いチャンネルの名前', kind: 'channel' }] });
      side.render([], { statuses: [{ status: 'A' }], threads: [{ id: 'thread:a:t1', title: 'とても長いスレッドの題', thread: { channelId: 'a', threadId: 't1' }, status: 'A', lastModified: 1000 }] });
      side.setFace('channels');
      const root = d.els.get('groups');
      const on = Boolean(prefs.fullNames);
      t.ok(`保存した切り替え（${on ? 'オン' : 'オフ'}）を #groups.full-names に映す`, root.classList.contains('full-names') === on);
      const channel = find(root, n => n.dataset.sideKey === 'chsec:a');
      const face = channel && find(channel, n => n.classList.contains('channel-thread-face'));
      t.ok('チャンネルの名前に全文のツールチップ', find(face, n => n.classList.contains('grp-name'))?.getAttribute('title') === 'とても長いチャンネルの名前');
      // 絞り込みは React の NotionFilter（mountSidebarFilter）。描くたびに渡る kinds・value を覚え、onChange を直に呼ぶ
      const display = () => seen.value.kinds.find((k) => k.id === 'display');
      const shown = () => seen.value.value.some((c) => c.kind === 'display' && c.values.includes('fullNames'));
      const toggle = display()?.options.find((o) => o.value === 'fullNames');
      t.ok('bot の面の絞り込みに「長い名前をすべて表示」があり、今の値を条件で示す',
        toggle?.label === '長い名前をすべて表示' && shown() === on);
      const others = seen.value.value.filter((c) => c.kind !== 'display');
      seen.value.onChange(on ? others : [...others, { kind: 'display', values: ['fullNames'] }]);
      const saved = JSON.parse(localStorage.getItem('pleiad-side'));
      t.ok('押すと切り替わり、端末に残す', root.classList.contains('full-names') === !on && Boolean(saved.fullNames) === !on
        && shown() === !on, JSON.stringify(saved));
      t.ok('絞り込みの状態としては数えない（ほかの絞り込みの値を変えない）',
        side.filter.backends.length === 0 && side.filter.dir == null && side.filter.status === undefined && !side.filter.period);
      side.setFace('chats');
      t.ok('チャットの面の絞り込みには出さない', !display());
    } finally { d.restore(); }
  }

  const familyDom = installDom();
  try {
    const side = createSide({});
    const root = familyDom.els.get('groups');
    const parent = { id: 'parent', title: 'parent', status: 'A', lastModified: 9990 };
    const child = { id: 'child', title: 'child', status: 'A', lastModified: 9989, parent: { sessionId: 'parent' } };
    side.render([...rows, parent, child], { statuses: [{ status: 'A' }], currentId: 'child' });
    t.ok('多くの会話の後ろの開いている枝も、fork の器ごと出る', !!find(root, n => n.dataset.sideKey === 'family:parent') && !!rowOf(root, 'parent') && !!rowOf(root, 'child'));
    t.ok('fork の器の中の行は level 3', rowOf(root, 'child')?.getAttribute('aria-level') === '3');
  } finally { familyDom.restore(); }

  const archiveDom = installDom();
  try {
    const opened = [];
    const menus = [];
    const side = createSide({ onOpenChannel: (...args) => opened.push(args), onThreadFolderMenu: (context) => menus.push(context) });
    const root = archiveDom.els.get('groups');
    const row = { id: 'thread:c1:t1', title: 'dev', thread: { channelId: 'c1', threadId: 't1' } };
    const other = { ...row, id: 'thread:c1:t2', thread: { channelId: 'c1', threadId: 't2' } };
    side.setDirectory({ channels: [channel] });
    side.setFace('channels');
    const watch = { threads: [row, other], unreadIds: new Set([other.id]), bgWaiting: new Map([[other.id, 1]]),
      runningIds: new Set([row.id, other.id]), waitingIds: new Set([other.id]) };
    side.render([], watch);
    const head = () => find(root, n => n.dataset.sideKey === 'chsec:c1')?.children[0];
    t.ok('チャンネルの行にスレッド・フォルダー・アーカイブの行を置かない',
      !rowOf(root, row.id) && !rowOf(root, other.id) && !find(root, n => n.classList.contains('channel-archive-head') || n.classList.contains('channel-folder')));
    // あなた待ちの ◆ と、待ちを除いた一番強い動きの印を並べる（待ちが弧・衛星を隠さない）。
    // 走っている行が 1 つでも裏を待たないなら弧だけ。全部が裏を待つときに衛星（web/sidebar-marks.mjs）
    for (const [removed, expected] of [[null, 'wait only,run'], ['waitingIds', 'run'], ['runningIds', 'run sat'], ['bgWaiting', 'unread-mark']]) {
      if (removed) watch[removed] = undefined;
      side.render([], watch);
      const marks = find(head(), n => n.classList.contains('channel-thread-mark')).children;
      const got = marks.map(m => m.getAttribute('class')).join();
      t.ok(`チャンネルの行に ◆ と一番強い動きの印を出す (${expected})`, got === expected, got);
    }
    // 索引の行は thread:c1:t1、作業の行は会話の ID（s1・s2）。t2 は索引の外。
    document.querySelectorAll = () => []; // この画面には脇を開くボタンがない
    const first = { sessionId: 's1', workChannelId: 'c1', workThreadId: 't1' };
    const second = { sessionId: 's2', workChannelId: 'c1', workThreadId: 't2' };
    for (const background of [[first], [first, second]]) {
      paintSidebar({
        side, frame: { attention() {}, syncList() {} }, t: tr, route: 'channels',
        sessions: [], rows: [], threadsLoaded: true, runningIds: new Set(), waitingIds: new Set(),
        threadIndex: { threads: [{ channelId: 'c1', threadId: 't1', sessions: { bot: 's1' } }] },
        work: { turns: [first], background },
        bgWaiting: new Map(background.map(job => [job.sessionId, 1])),
      });
      const sat = find(head(), n => n.classList.contains('channel-thread-mark')).children[0];
      const count = background.length;
      t.ok(`チャンネルの見出しは索引と作業通知の同じ会話を一度だけ数える（衛星 ${count} 個）`,
        sat?.classList.contains('sat') && sat.children[0].children.length === count
          && sat.getAttribute('title') === tr('activity.behindCount', { count }), sat?.getAttribute('title'));
    }
    side.render([], { threads: [{ ...row, stopped: { failed: true } }] });
    const failed = find(head(), n => n.classList.contains('channel-thread-mark')).children;
    t.ok('最後のターンが失敗したスレッドは、止まったと同じ注意の三角で、失敗と読む',
      failed.length === 1 && failed[0].getAttribute('class') === 'warn-mark' && failed[0].getAttribute('aria-label') === tr('channels:feed.state.failed'),
      failed.map(m => `${m.getAttribute('class')}:${m.getAttribute('aria-label')}`).join());
    head().onclick({ target: { closest: () => null } });
    t.ok('行のどこを押してもチャンネルを開く', opened.length === 1 && opened[0][0] === 'c1', JSON.stringify(opened));
    head().oncontextmenu({ preventDefault() {}, clientX: 0, clientY: 0 });
    t.ok('右クリックでチャンネルの ⋮ を開く', menus.length === 1 && menus[0].channel.id === 'c1');
  } finally { archiveDom.restore(); }

  // ---- チャンネルの ⋮ はチャンネルの設定とアーカイブだけ（フォルダーを作るは無い）
  {
    const labels = (channel) => threadFolderItems({ channel }).map(i => i.label);
    t.ok('チャンネルの ⋮ は設定とアーカイブだけ', JSON.stringify(labels({ id: 'c1', name: 'dev' })) === JSON.stringify(['チャンネルの設定', 'アーカイブ']), JSON.stringify(labels({ id: 'c1', name: 'dev' })));
  }

  // ---- 並びは新しい順だけ。状態が長く動いていない会話も浮かせず、印（◌ と日数）も出さない
  const orderDom = installDom();
  try {
    const side = createSide({});
    const root = orderDom.els.get('groups');
    const now = new Date().toISOString();
    const old = new Date(Date.now() - 30 * 86400000).toISOString();
    const list = [
      { id: 'fresh', title: 'fresh', status: 'A', lastModified: 3000, statusChangedAt: now },
      { id: 'idle', title: 'idle', status: 'A', lastModified: 2000, statusChangedAt: old },
      { id: 'fam', title: 'fam', status: 'A', lastModified: 1000, statusChangedAt: old },
      { id: 'kin-old', title: 'kin-old', status: 'A', lastModified: 1100, statusChangedAt: old, parent: { sessionId: 'fam' } },
      { id: 'kin-new', title: 'kin-new', status: 'A', lastModified: 1200, statusChangedAt: now, parent: { sessionId: 'fam' } },
    ];
    side.render(list, { statuses: [{ status: 'A' }], currentId: 'kin-old' });
    const ids = [];
    walk(sectionOf(root, 'A'), (n) => { if (n.dataset.session) ids.push(n.dataset.session); });
    t.ok('状態の中は新しい順。器は中で一番新しい行の時刻で並び、根が先頭・枝は新しい順', ids.join() === 'fresh,idle,fam,kin-new,kin-old', ids.join());
    t.ok('状態が長く動いていない会話にも ◌ と日数を出さない', !find(root, (n) => n.classList.contains('stale')) && !root.textContent.includes('◌'));
    t.ok('状態が長く動いていない会話も、ほかの行と同じ相対の時刻を出す', !!find(rowOf(root, 'idle'), (n) => n.classList.contains('row-when')));
  } finally { orderDom.restore(); }

  // ---- 圧縮の予定・圧縮済みは脇に出さない（会話の中の文脈メーターと「自動で圧縮しました」が受け持つ）
  const compactDom = installDom();
  try {
    const side = createSide({});
    const root = compactDom.els.get('groups');
    side.render([
      { id: 'planned', title: 'planned', status: 'A', lastModified: 2000, compactionAt: Date.now() + 3600000 },
      { id: 'done', title: 'done', status: 'A', lastModified: 1000, compacted: true },
    ], { statuses: [{ status: 'A' }] });
    t.ok('圧縮の予定の時計も「圧縮済み」も行に出さない', !find(root, (n) => n.classList.contains('row-compaction') || n.classList.contains('row-sched'))
      && !root.textContent.includes('compaction.'));
  } finally { compactDom.restore(); }

  // ---- 畳んだ器の要約は印だけ。状態ごとの件数は出さない
  const sumDom = installDom();
  try {
    const side = createSide({});
    const root = sumDom.els.get('groups');
    const fork = [
      { id: 'r1', title: 'root 1', status: 'A', lastModified: 3000 },
      { id: 'r1a', title: 'kin 1', status: 'A', lastModified: 2900, parent: { sessionId: 'r1' } },
      { id: 'r2', title: 'root 2', status: 'A', lastModified: 2000 },
      { id: 'r2a', title: 'kin 2', status: 'A', lastModified: 1900, parent: { sessionId: 'r2' } },
    ];
    side.render(fork, { statuses: [{ status: 'A' }], waitingIds: new Set(['r1a']) });
    const box1 = find(root, (n) => n.dataset.sideKey === 'family:r1');
    const box2 = find(root, (n) => n.dataset.sideKey === 'family:r2');
    const sum1 = box1 && find(box1, (n) => n.classList.contains('fam-sum'));
    t.ok('畳んだ器に状態ごとの件数を出さない', !!box1 && !!box2 && !find(root, (n) => n.classList.contains('fam-count')));
    t.ok('承認待ちの印は今までどおり要約に出る', !!sum1 && !!find(sum1, (n) => n.classList.contains('wait')));
    t.ok('印が 1 つも無い器は要約の行を置かない', !find(box2, (n) => n.classList.contains('fam-sum')));
  } finally { sumDom.restore(); }

  // ---- 見出し・要約の印の決まり（web/sidebar-marks.mjs の groupMarkState）。チャットの今の見た目のまま
  const hasClass = (node, cls) => !!node && (node.classList?.contains(cls) || String(node.className ?? node.getAttribute?.('class') ?? '').split(/\s+/).includes(cls));
  const groupDom = installDom();
  try {
    const side = createSide({});
    const root = groupDom.els.get('groups');
    const fork = [
      { id: 'g1', title: 'root', status: 'A', lastModified: 3000 },
      { id: 'g1a', title: 'kin a', status: 'A', lastModified: 2900, parent: { sessionId: 'g1' } },
      { id: 'g1b', title: 'kin b', status: 'A', lastModified: 2800, parent: { sessionId: 'g1' } },
      { id: 'g1c', title: 'kin c', status: 'A', lastModified: 2700, parent: { sessionId: 'g1' } },
    ];
    side.render(fork, { statuses: [{ status: 'A' }], runningIds: new Set(['g1a']), waitingIds: new Set(['g1b', 'g1c']) });
    const sum = find(find(root, (n) => n.dataset.sideKey === 'family:g1'), (n) => hasClass(n, 'fam-sum'));
    t.ok('要約は動きの印（弧）と承認待ちの ◆ を並べる', !!sum && !!find(sum, (n) => hasClass(n, 'run')) && !!find(sum, (n) => hasClass(n, 'wait')));
    t.ok('要約の ◆ は承認待ちの件数を添える', find(sum, (n) => hasClass(n, 'wait'))?.textContent === '2', String(find(sum, (n) => hasClass(n, 'wait'))?.textContent));

    // 中断の三角: 未読の中断が 2 番目にあっても濃い（--ink）。全部読んだなら薄い（read）
    const interrupted = (flags) => new Map(flags.map(([id, unread]) => [id, { reason: 'user', unread }]));
    for (const [flags, read] of [[[['g1a', false], ['g1b', true]], false], [[['g1a', false], ['g1b', false]], true]]) {
      side.render(fork, { statuses: [{ status: 'A' }], interrupted: interrupted(flags) });
      const warn = find(find(find(root, (n) => n.dataset.sideKey === 'family:g1'), (n) => hasClass(n, 'fam-sum')), (n) => hasClass(n, 'warn-mark'));
      t.ok(`要約の中断の三角は ${read ? '全部読んだら薄い' : '未読が 2 番目にあっても濃い'}`, !!warn && hasClass(warn, 'read') === read);
    }
  } finally { groupDom.restore(); }

  const headDom = installDom({ collapsed: ['A'] });
  try {
    const side = createSide({});
    const root = headDom.els.get('groups');
    const rows = [
      { id: 'h1', title: 'sched', status: 'A', lastModified: 3000 },
      { id: 'h2', title: 'missed', status: 'A', lastModified: 2000 },
    ];
    side.render(rows, { statuses: [{ status: 'A' }],
      schedules: new Map([['h1', { next: Date.now() + 3600000 }], ['h2', { missed: true }]]) });
    const head = sectionOf(root, 'A').children[0];
    t.ok('畳んだ見出しに送信予定の時計も「送信予定を過ぎた」の三角も出さない',
      sectionOf(root, 'A').classList.contains('collapsed') && !find(head, (n) => hasClass(n, 'row-sched') || hasClass(n, 'warn-mark')));
  } finally { headDom.restore(); }

  // ---- onSetStatus → サーバーへの振り分け
  {
    const calls = [];
    const request = (command, args) => { calls.push(['request', command, args]); return Promise.resolve({}); };
    const context = {
      state: { draft: { status: null } },
      keep: (s) => calls.push(['keep', s]),
      renderSessions: () => calls.push(['renderSessions']),
      setThreadStatusOf: createSidebarThreads({
        channelActions: createChannelActions(request),
        loadThreadIndex: () => calls.push(['loadThreadIndex']),
      }).setThreadStatusOf,
      setStatusOf: (id, status) => calls.push(['setStatusOf', id, status]),
    };
    const onSetStatus = (id, status) => setSessionSidebarRowStatus(id, status, context);

    onSetStatus('thread:c1:t1', 'B');
    await new Promise((resolve) => setTimeout(resolve, 0));   // .then(() => loadThreadIndex()) を待つ
    const invoke = calls.find((c) => c[0] === 'request' && c[1] === 'invoke');
    t.ok('スレッドの行は channels.setThreadStatus へ（会話の setStatus へは行かない）',
      invoke?.[2]?.op === 'channels.setThreadStatus' && invoke?.[2]?.args?.channelId === 'c1' && invoke?.[2]?.args?.threadId === 't1' && invoke?.[2]?.args?.status === 'B'
      && calls.some((c) => c[0] === 'loadThreadIndex') && !calls.some((c) => c[0] === 'setStatusOf'), JSON.stringify(calls));

    calls.length = 0;
    onSetStatus('s1', 'B');
    t.ok('会話の行は今までどおり setStatusOf へ',
      calls.some((c) => c[0] === 'setStatusOf' && c[1] === 's1' && c[2] === 'B') && !calls.some((c) => c[0] === 'request'), JSON.stringify(calls));

    calls.length = 0;
    onSetStatus(null, 'B');
    t.ok('まだ id の無い新しいセッションは、今までどおり下書きの状態へ',
      context.state.draft.status === 'B' && calls.some((c) => c[0] === 'renderSessions'), JSON.stringify(calls));
  }

  // ---- Pleiad の外で作った会話: 個人の一覧は、短くて終わりが見えている間は画面が埋まるまで読み足し、埋まったら止まる。組織の一覧は短くても読まない
  for (const workspace of [null, 'tenant-a']) {
    const { watchCurrentWorkspace } = await import('../../web/current-workspace.mjs');
    const switcher = (id) => ({
      getState: () => ({ status: 'ready', current: id ?? 'me', items: [id ? { id, kind: 'team' } : { id: 'me', kind: 'personal' }] }),
      subscribe: () => () => {},
    });
    const stopWatch = watchCurrentWorkspace(switcher(workspace));
    const d = installDom();
    const oldRaf = globalThis.requestAnimationFrame;
    const frames = [];
    globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
    try {
      const more = [];
      const side = createSide({ onMoreExternal: () => more.push('more') });
      const root = d.els.get('groups');
      root.scrollTop = 0;
      root.clientHeight = 500;
      root.scrollHeight = 480;   // 初めから終わりが見えている短い一覧
      side.render([{ id: 'ext1', title: '外の会話', status: 'A', backend: 'fake', lastModified: 3000 }], { externalMore: true });
      while (frames.length) frames.shift()();
      if (workspace === null) {
        t.ok('個人のワークスペースでは、一覧が短くて終わりが見えている間は外の会話の続きを読み足す', more.length === 1, more.join());
        // 読み足した結果、画面が埋まった（スクロールできる）ので、描き直しても続きを頼まない
        root.scrollHeight = 1200;
        side.render([{ id: 'ext1', title: '外の会話', status: 'A', backend: 'fake', lastModified: 3000 }], { externalMore: true });
        while (frames.length) frames.shift()();
        t.ok('画面が埋まったら、スクロールするまで続きを頼まない', more.length === 1, more.join());
        root.scrollTop = 740;
        root.dispatchEvent({ type: 'scroll' });
        t.ok('終わりまでスクロールしたときは続きを読む', more.length === 2, more.join());
      } else {
        t.ok('組織のワークスペースでは、一覧が短くても外の会話の続きを読まない', more.length === 0, more.join());
        root.scrollTop = 740;
        root.scrollHeight = 1200;
        root.dispatchEvent({ type: 'scroll' });
        t.ok('組織のワークスペースでは、終わりまでスクロールしても読まない', more.length === 0, more.join());
      }
    } finally {
      if (oldRaf === undefined) delete globalThis.requestAnimationFrame; else globalThis.requestAnimationFrame = oldRaf;
      d.restore();
      stopWatch();
      watchCurrentWorkspace(switcher(null))();   // 現在のワークスペースを個人へ戻す
    }
  }

  // ---- 「状態を変更」の候補は、脇の見出しと同じもの・同じ順だけ（side.statusChoices）
  for (const prefs of [{}, { filter: { status: 'A' } }, { filter: { backends: ['codex'] } }]) {
    const d = installDom(prefs);
    try {
      const side = createSide({});
      side.setDirectory({ channels: [{ id: 'home', kind: 'channel', name: 'home', home: true }, { id: 'c1', kind: 'channel', name: 'dev' }] });
      side.keep('この画面で作った');
      side.render([
        { id: 's1', title: 'a', status: 'A', backend: 'fake', lastModified: 3000 },
        { id: 's2', title: 'z', status: 'Z', backend: 'fake', lastModified: 2900 },
        // bot の会話（Bots の行に出て、一時チャットの見出しは作らない）
        { id: 'bot1', title: 'bot', status: 'bot だけ', backend: 'fake', lastModified: 2800, bot: { botId: 'b1', kind: 'dm' } },
      ], {
        // 既出順。「子だけ」は履歴に残る語（今は委譲の子にしか付いていない。子は web/client.mjs の listed で脇へ渡らない）
        statuses: [{ status: 'Z' }, { status: '子だけ' }, { status: '残した器', kept: true }, { status: 'A' }, { status: '消した名前' }],
        threads: [
          { id: 'thread:home:t1', title: 'home', thread: { channelId: 'home', threadId: 't1' }, status: '一時チャットのスレッド', lastModified: 2700 },
          { id: 'thread:c1:t2', title: 'dev', thread: { channelId: 'c1', threadId: 't2' }, status: 'チャンネルのスレッドだけ', lastModified: 2600 },
        ],
      });
      const want = ['Z', '残した器', 'A', '一時チャットのスレッド', 'この画面で作った'];
      const got = side.statusChoices();
      t.ok(`候補は見出しと同じ状態を同じ順で（子・bot・チャンネルのスレッドにだけある状態と履歴の旧名は出さない）${prefs.filter ? '・絞り込みに関わらない' : ''}`,
        JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
      if (!prefs.filter) {
        const root = d.els.get('groups');
        const heads = [];
        walk(root, (n) => { const k = n.dataset.sideKey; if (k?.startsWith('group:') && k !== 'group:') heads.push(k.slice(6)); });
        t.ok('候補とチャットの面の見出しが一致する', JSON.stringify(heads) === JSON.stringify(want), JSON.stringify(heads));
      }
    } finally { d.restore(); }
  }

  // 会話とグループのメニューで選べる状態は、脇の一覧に合わせる。
  {
    const menuDom = installDom();
    const root = { id: 'root', status: 'A' };
    let items;
    const menus = createSidebarMenus({
      side: { statusChoices: () => ['A', 'B'] }, sessions: () => [root, { status: 'hidden' }],
      currentId: () => null, writes: { groupItems: () => [] }, t: key => key,
      capsOf: () => ({}), labelOf: () => '', endpointOf: () => null,
      showMenu(x, y, next) { items = next; return () => {}; },
      loadVocab: async () => ({}), effortsLoader: { load: async () => ({}) }, rowConnItems: async () => [],
    });
    try {
      menus.familyMenu(root, [root], 0, 0);
      for (const key of ['groupStatus', 'changeStatus']) {
        const choices = items.find(item => item.label === 'session.menu.' + key).sub();
        t.ok(key + ' は見出しと同じ状態だけを並べる',
          choices.filter(item => typeof item.checked === 'boolean').map(item => item.label).join() === 'A,B');
      }
    } finally {
      menus.dispose();
      menuDom.restore();
    }

    // bot のスレッドの会話の行（検索の当たりなど）にはコピーの操作だけを出す（状態はチャンネルの画面で変える）
    const shown = [];
    const threads = createSidebarThreads({
      channelActions: {},
      getIndex: () => ({ threads: [{ channelId: 'c1', threadId: 't1', sessions: { bot: 's1' } }] }),
      sessions: () => [{ id: 's1', cwd: '/work' }],
      showSidebarMenu: (x, y, items) => shown.push(items),
      copy: () => {},
      t: (key) => key,
    });
    threads.threadMenu({ id: 'thread:c1:t1', thread: { channelId: 'c1', threadId: 't1' }, title: 'x', status: 'チャンネルのスレッドだけ' }, 0, 0);
    const labels = shown[0].map(item => item.label);
    t.ok('bot のスレッドのメニューはコピーだけ',
      JSON.stringify(labels) === JSON.stringify(['session.menu.copyCwd', 'session.menu.copyId']), JSON.stringify(labels));
  }
}
