// 脇の木の「ホストで絞る」（U-4-3）。既定（すべて）・端末ごとの保存・
// 行に添えるホスト名と、絞り込みの候補だけに出す接続状態を確かめる。
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';
import { createClientRuntime } from '../../web/client-runtime.mjs';
import { hostStatusText, workspaceHostsFromPlus } from '../../web/workspace-hosts.mjs';
import { HOST_STATES } from '../../web/host-connection.mjs';
import { N } from '../lib/dom-stub.mjs';
import { createSide as createSidebar } from '../../web/side.mjs';
import { threadFolderItems } from '../../web/sidebar-thread-menu.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
import { createScreenItems } from '../../web/ui/data/screen-items.mjs';
import { createSidebar as createChannelsSidebar } from '../../web/channels/sidebar.mjs';
import { channelSettingsArgs, saveChannelSettings } from '../../web/channels/channel-settings-model.mjs';
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
import { createRoutineStore, getRoutineStore } from '../../web/channels/routine-store.mjs';
import { createSidebarMenus } from '../../web/sidebar-menus.mjs';
import { createClientWorkStatus } from '../../web/work-status.mjs';
import { t as translate } from '../../web/i18n.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'side-host-filter';
export const title = '脇の木: ホストで絞る（既定・保存・行の添え字・届かないホスト）';

// 偽のホスト ID（HostId の形 [a-z2-7]{26}。名前を z で埋める）
const fakeHost = (label) => label.padEnd(26, 'z');
const OWN = 'hostownzzzzzzzzzzzzl56od73';
const STUDIO = fakeHost('studio');
const CLOUD = 'cloudzzzzzzzzzzzzzzsuqzjlw';
const MAC = fakeHost('mac');
const LAP = fakeHost('lap');
const ERR = fakeHost('err');
const SIGNIN = fakeHost('signin');
const UPDATE = fakeHost('update');
const NOACCESS = fakeHost('noaccess');
const PRIVATE = fakeHost('private');

const liveSides = [];

function createSide(options) {
  function partNode(part) {
    if (typeof part === 'string' || part instanceof N) return part;
    if ('folderLabel' in part) {
      const node = new N('span');
      node.className = 'thread-work';
      node.textContent = part.folderLabel;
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

// createSide が触る要素の id（web/index.html の脇）
const IDS = ['groups', 'q', 'filterMount', 'filterOutside', 'keyHint', 'clearFilterOutside', 'newSession',
  'settings', 'sidebar', 'qClear', 'recentPop', 'resHead', 'resArc', 'resCount', 'resLive', 'resSort',
  'searchHint', 'sideUndo'];

/** dom-stub に createSide が要る面を足す。desktop は globalThis.plyDesktop（デスクトップ版の既定）を差し替える */
function installDom(prefs = {}, { desktop = false } = {}) {
  const firstSide = liveSides.length;
  const els = new Map(IDS.map((id) => [id, new N(id === 'q' ? 'input' : 'div')]));
  els.get('q').value = '';
  const saved = {
    getElementById: document.getElementById,
    documentElement: document.documentElement,
    activeElement: document.activeElement,
    createTextNode: document.createTextNode,
    addEventListener: document.addEventListener,
    localStorage: globalThis.localStorage,
    plyDesktop: globalThis.plyDesktop,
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
  if (desktop) globalThis.plyDesktop = true;
  return {
    els,
    restore() {
      while (liveSides.length > firstSide) liveSides.pop().dispose();
      for (const key of ['getElementById', 'documentElement', 'activeElement', 'createTextNode', 'addEventListener', 'plyDesktop']) {
        if (saved[key] === undefined) delete document[key]; else document[key] = saved[key];
      }
      if (saved.plyDesktop === undefined) delete globalThis.plyDesktop; else globalThis.plyDesktop = saved.plyDesktop;
      globalThis.localStorage = saved.localStorage;
    },
  };
}

const walk = (node, fn) => { fn(node); for (const c of node.children ?? []) if (c instanceof N) walk(c, fn); };
const find = (root, pred) => { let out = null; walk(root, (n) => { if (!out && pred(n)) out = n; }); return out; };

const HOSTS = [
  { id: OWN, name: 'この PC', state: 'ready', askable: true },
  { id: STUDIO, name: 'Studio', state: 'ready', askable: true },
];
const CHANNELS = [
  { id: 'c1', kind: 'channel', name: 'dev' },
  { id: 'c2', kind: 'channel', name: 'design', hostId: STUDIO },
];
const BOTS = [
  { id: 'b1', name: 'Owl', dmChannelId: 'd1' },
  { id: 'b2', name: 'Fox', dmChannelId: 'd2', hostId: STUDIO },
];

/** 描くたびに絞り込みの面へ渡された内容を覚える口。最後の 1 回を見る */
function mountFilter(seen) {
  return () => (props) => { seen.value = props; };
}

export default async function (t) {
  setOwnHostSource(() => OWN);
  t.after?.(() => setOwnHostSource(null));
  const parity = installDom({ collapsed: ['news'] });
  try {
    const seen = {};
    let results = [];
    const side = createSide({ mountSidebarFilter: mountFilter(seen), setSearchResults: rows => { results = rows; } });
    const hosts = [OWN, STUDIO];
    side.setDirectory({ hosts: HOSTS, channels: hosts.map(hostId => ({ hostId, id: 'dm', kind: 'dm', name: 'dm' })),
      bots: hosts.map((hostId, i) => ({ hostId, id: 'bot', name: BOTS[i].name, dmChannelId: 'dm' })),
      attention: [{ hostId: STUDIO, homeUnread: [['news', 1]] }] });
    const sessions = hosts.flatMap(hostId => [
      { hostId, id: 'parent', title: 'parent', cwd: '/one/demo' },
      { hostId, id: 'child', title: 'child', cwd: '/two/demo', parent: { sessionId: 'parent' } },
      { hostId, id: 'news', title: 'news', status: 'news' },
    ]);
    const threads = hosts.map(hostId => ({ id: 'thread:dm:root', hostId, title: 'needle', thread: { channelId: 'dm', threadId: 'root' } }));
    const paint = () => side.render(sessions, { statuses: [{ status: 'news' }], threads });
    paint();
    const root = parity.els.get('groups');
    const families = [];
    walk(root, n => { if (n.classList.contains('fam-root')) families.push(n); });
    t.ok('両ホストの同じ ID の親子は別の組にする', families.length === 2);
    const dirs = seen.value.kinds.find(k => k.id === 'folder').options;
    t.ok('同名の場所でもホストとパスで分ける', dirs.length === 4 && dirs.every(o => o.hint === '1'));
    t.ok('ほかのホストだけのホーム未読も畳んだ見出しに出す', !!find(root, n => n.classList.contains('unread-mark')));
    side.connectChannels({ matchNames: () => [] });
    parity.els.get('resSort').querySelector = () => new N('span');
    parity.els.get('q').value = 'needle';
    paint();
    t.ok('両ホストの同じ ID の直接の会話をそれぞれの bot 名で探せる',
      BOTS.every(b => results.some(r => r.label.includes('needle') && r.label.includes(b.name))));
  } finally { parity.restore(); }
  const pending = installDom();
  try {
    const routines = new N('div');
    routines.dataset.sec = 'routines';
    const side = createSide({ channelExtras: () => [routines] });
    const root = pending.els.get('groups');
    side.skeleton();
    side.setDirectory({ hosts: HOSTS, channels: [CHANNELS[1]], bots: [BOTS[1]] });
    side.setFace('channels');
    const channel = () => find(root, n => n.classList.contains('grp-name') && n.textContent === 'design');
    const bot = () => find(root, n => n.getAttribute('aria-label') === 'Fox');
    t.ok('自分の会話を待ち、別ホストの会話が空でもチャンネルと bot の行が見える', !!channel() && !!bot());
    side.skeleton();
    t.ok('会話の読み込み中に再描画しても両方の行が残る', !!channel() && !!bot());
    side.setDirectory({ pending: 'down' });
    t.ok('保存先の読み込みが失敗してもルーティンの再試行欄を隠さない', Boolean(find(root, n => n === routines)));
  } finally { pending.restore(); }

  // ---- ブラウザー・携帯: PC と同じ既定（すべて）。行の添え字は絞っていないときだけ
  const browser = installDom();
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: mountFilter(seen) });
    side.setDirectory({ hosts: HOSTS, channels: CHANNELS, bots: BOTS });
    t.ok('ブラウザーの既定はすべて', side.hostPass(OWN) && side.hostPass(STUDIO));
    t.ok('未選択ならホストの条件は出さない',
      side.filter.host === undefined && !seen.value.value.some((c) => c.kind === 'host'));
    t.ok('2 つ以上のホストがあるときだけ、絞り込みの選択肢にホストが加わる', seen.value.kinds.some((k) => k.id === 'host'));
    side.setFace('channels');
    side.render([], { statuses: [{ status: 'A' }], threads: [] });
    const root = browser.els.get('groups');
    const titles = () => ({
      local: find(root, (n) => n.classList.contains('grp-name') && n.textContent === 'dev'),
      remote: find(root, (n) => n.classList.contains('grp-name') && n.textContent === 'design'),
    });
    const before = titles();
    t.ok('既定では両方を描いてほかのホストに札を付ける',
      Boolean(before.local) && !before.local.dataset.host && before.remote?.dataset.host === 'Studio',
      `${before.local?.dataset.host} / ${before.remote?.dataset.host}`);
    seen.value.onChange([]);   // ホストの条件を外して「すべて」に戻す
    side.render([], { statuses: [{ status: 'A' }], threads: [] });
    const after = titles();
    t.ok('すべてに戻すと、ほかのホストの行にだけ札を付ける',
      !after.local?.dataset.host && after.remote?.dataset.host === 'Studio',
      `${after.local?.dataset.host} / ${after.remote?.dataset.host}`);
    t.ok('読み上げの名前にもホスト名を入れる', after.remote?.getAttribute('aria-label') === 'design, Studio', after.remote?.getAttribute('aria-label'));
    const suffixes = [];
    walk(root, (n) => { if (n.classList.contains('host-suffix')) suffixes.push(n.textContent); });
    t.ok('bot の行にも同じホスト名を添え、この端末のホストには付けない',
      !suffixes.includes(translate('sidebar.filter.thisPc')) && suffixes.includes('Studio'), JSON.stringify(suffixes));
    // 保存先から読んだ行（web/items/screen.mjs の fromPlace）は、ホストに属さない
    const placed = rows => rows.map(row => ({ ...row, fromPlace: true }));
    side.setDirectory({ hosts: HOSTS, channels: placed(CHANNELS), bots: placed(BOTS) });
    side.render([], { statuses: [{ status: 'A' }], threads: [] });
    const left = [];
    walk(root, (n) => { if (n.classList.contains('host-suffix') || n.dataset.host) left.push(n.textContent); });
    t.ok('保存先のチャンネルと bot には、ホスト名を添えない', Boolean(titles().remote) && !left.length, JSON.stringify(left));
  } finally {
    browser.restore();
  }

  // 全件では手元の bot、絞ったときは届かないホストに残っている bot を描く。
  for (const state of HOST_STATES) {
    const partial = installDom({}, { desktop: true });
    try {
      const seen = {};
      const side = createSide({ mountSidebarFilter: mountFilter(seen) });
      const cloud = { id: CLOUD, name: 'Cloud box', state: state === 'error' ? 'cloud-stopped' : state, askable: false };
      for (const filtered of [false, true]) {
        const bot = filtered ? { ...BOTS[0], hostId: CLOUD } : BOTS[0];
        for (const bots of [[bot], []]) {
          side.setDirectory({ hosts: [HOSTS[0], cloud], channels: [], bots, unreached: [{ hostId: CLOUD, state }] });
          seen.value.onChange(filtered ? [{ kind: 'host', values: [CLOUD] }] : []);
          for (const face of ['chats', 'channels']) {
            side.setFace(face);
            side.render([], { statuses: [], threads: [] });
            const label = `${face} / bot ${bots.length} 件 / 絞り込み ${filtered} / ${state}`;
            const text = partial.els.get('groups').textContent;
            const option = seen.value.kinds.find(k => k.id === 'host')?.options.find(o => o.value === CLOUD);
            t.ok(label + ' の候補に取得時の状態を出す', option?.hint === hostStatusText(state)
              && side.hostPass(CLOUD) && side.hostPass(OWN) === !filtered);
            t.ok(label + ' の一覧にホストの状態を出さない',
              !text.includes(cloud.name + ' — ') && HOST_STATES.every(s => !text.includes(hostStatusText(s))), text);
            if (face === 'channels') {
              t.ok(label + ' の bot と空の案内を出し分ける', text.includes('Owl') === !!bots.length
                && text.includes(translate('channels:side.botsEmpty')) === !bots.length, text);
            }
          }
        }
      }
    } finally {
      partial.restore();
    }
  }

  // ---- デスクトップ版（plyDesktop）でも同じ既定。この PC の行にはホスト名を添えない
  const desktop = installDom({}, { desktop: true });
  try {
    const seen = {};
    const cloud = { id: CLOUD, name: 'Personal cloud', state: 'ready', askable: true };
    const side = createSide({ mountSidebarFilter: mountFilter(seen), searchHosts: { hosts: () => [...HOSTS, cloud] } });
    side.setDirectory({ hosts: HOSTS, channels: CHANNELS, bots: BOTS });
    t.ok('チャンネルの一覧が古くても検索できるクラウドをチャットで絞り込める',
      seen.value.kinds.find(k => k.id === 'host')?.options.some(o => o.value === cloud.id && o.label === cloud.name));
    seen.value.onChange([{ kind: 'host', values: [cloud.id] }]);
    t.ok('クラウドだけに絞れる', side.hostPass(cloud.id) && !side.hostPass(OWN) && !side.hostPass(STUDIO));
    seen.value.onChange([]);
    t.ok('デスクトップの既定もすべて', side.hostPass(OWN) && side.hostPass(STUDIO));
    t.ok('未選択ならホストの条件は出さない',
      !seen.value.value.some((c) => c.kind === 'host'), JSON.stringify(seen.value.value));
    side.setFace('channels');
    side.render([], { statuses: [{ status: 'A' }], threads: [] });
    const root = desktop.els.get('groups');
    const localTitle = find(root, (n) => n.classList.contains('grp-name') && n.textContent === 'dev');
    t.ok('この PC の行には、ホスト名を添えない', Boolean(localTitle) && !localTitle.dataset.host);
    seen.value.onChange([{ kind: 'host', values: [OWN] }]);
    t.ok('この PC に絞るとほかのホストの行は描かない', !find(root, (n) => n.classList.contains('grp-name') && n.textContent === 'design'));
    t.ok('ほかのホストの bot の行も描かない', !find(root, (n) => n.classList.contains('host-suffix')));

    // 人がホストを選ぶ・ほかの条件を変える・ホストの条件を外す
    const onChange = seen.value.onChange;
    onChange([{ kind: 'host', values: [STUDIO] }]);
    t.ok('選んだホストだけを通し、端末の好みに残す', side.filter.host === STUDIO && side.hostPass(STUDIO) && !side.hostPass(OWN));
    onChange([{ kind: 'host', values: [STUDIO] }, { kind: 'status', values: ['A'] }]);
    t.ok('ほかの条件を変えても、選んだホストは残る', side.filter.host === STUDIO);
    onChange([{ kind: 'status', values: ['A'] }]);
    t.ok('ホストの条件を外すと、すべてに戻る', side.filter.host === null && side.hostPass(OWN) && side.hostPass(STUDIO));
    onChange([{ kind: 'host', values: [STUDIO] }]);
    desktop.els.get('clearFilterOutside').onclick();
    t.ok('「絞り込みを解除」でホストの絞り込みも外れる', side.filter.host === null && side.hostPass(OWN) && side.hostPass(STUDIO), String(side.filter.host));
  } finally {
    desktop.restore();
  }

  // ---- ホストの札: local も一覧のホスト名で出す（Plus のブラウザーでは土台はクラウドのホスト）
  const named = installDom();
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: mountFilter(seen) });
    side.setDirectory({
      hosts: [{ id: OWN, name: 'Cloud box', state: 'ready', askable: true },
        { id: STUDIO, name: 'Studio', state: 'ready', askable: true }],
      channels: [], bots: [],
    });
    const hostKind = seen.value.kinds.find((k) => k.id === 'host');
    const localOption = hostKind?.options.find((o) => o.value === OWN);
    t.ok('local の札も、一覧のホスト名（固定の「この PC」ではない）で出す', localOption?.label === 'Cloud box', localOption?.label);
  } finally {
    named.restore();
  }

  // ---- 前の回に選んだホストを覚えている（ブラウザーでも、保存した値が既定より優先）
  const saved = installDom({ filter: { host: STUDIO } });
  try {
    const side = createSide({});
    side.setDirectory({ hosts: HOSTS, channels: CHANNELS, bots: BOTS });
    t.ok('前の回に選んだホストで始まる', side.filter.host === STUDIO && side.hostPass(STUDIO) && !side.hostPass(OWN));
  } finally {
    saved.restore();
  }

  // ---- ホストが 1 つなら、絞り込みの選択肢も行の添え字も出さない
  const single = installDom({}, { desktop: true });
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: mountFilter(seen) });
    side.setDirectory({ hosts: [HOSTS[0]], channels: CHANNELS, bots: BOTS });
    t.ok('ホストが 1 つなら絞らない（すべて通す）', side.hostPass(OWN) && side.hostPass(STUDIO));
    t.ok('ホストが 1 つなら、絞り込みの選択肢にホストを出さない', !seen.value.kinds.some((k) => k.id === 'host'));
    side.setFace('channels');
    side.render([], { statuses: [{ status: 'A' }], threads: [] });
    t.ok('ホストが 1 つなら、行にホスト名を添えない', !find(single.els.get('groups'), (n) => n.dataset.host || n.classList.contains('host-suffix')));
  } finally {
    single.restore();
  }

  // ---- 届かないホスト: どの状態でも 1 行を出さない（デスクトップ = この PC の絞り込みあり）----
  const unreached = installDom({}, { desktop: true });
  try {
    const side = createSide({});
    side.setDirectory({
      hosts: [HOSTS[0], { id: MAC, name: 'MacBook', state: 'offline', askable: false },
        { id: CLOUD, name: 'Cloud box', state: 'cloud-stopped', askable: false },
        { id: ERR, name: 'Err box', state: 'error', askable: false },
        { id: SIGNIN, name: 'Sign-in box', state: 'sign-in-required', askable: false }],
      channels: [], bots: [],
      unreached: [{ hostId: MAC, state: 'offline' }, { hostId: CLOUD, state: 'cloud-stopped' },
        { hostId: ERR, state: 'error' }, { hostId: SIGNIN, state: 'sign-in-required' }],
    });
    side.setFace('chats');
    side.render([], { statuses: [], threads: [] });
    const root = unreached.els.get('groups');
    const lineOf = (hostId) => find(root, (n) => n.dataset.host === hostId);
    t.ok('絞り込みあり: どの状態の届かないホストも 1 行を出さない', [MAC, CLOUD, ERR, SIGNIN].every((id) => !lineOf(id)));
  } finally {
    unreached.restore();
  }

  // ---- 届かないホスト: どの状態でも 1 行を出さない（ブラウザー = すべてのホスト）----
  const noHostLines = installDom({});
  try {
    const side = createSide({});
    side.setDirectory({
      hosts: [HOSTS[0], { id: LAP, name: 'Lap desk', state: 'offline', askable: false },
        { id: CLOUD, name: 'Cloud box', state: 'cloud-stopped', askable: false },
        { id: ERR, name: 'Err box', state: 'error', askable: false },
        { id: UPDATE, name: 'Update box', state: 'update-required', askable: false },
        { id: NOACCESS, name: 'No-access box', state: 'no-access', askable: false }],
      channels: [], bots: [],
      unreached: [{ hostId: LAP, state: 'offline' }, { hostId: CLOUD, state: 'cloud-stopped' },
        { hostId: ERR, state: 'error' }, { hostId: UPDATE, state: 'update-required' },
        { hostId: NOACCESS, state: 'no-access' }],
    });
    side.setFace('chats');
    side.render([], { statuses: [], threads: [] });
    const root = noHostLines.els.get('groups');
    const lineOf = (hostId) => find(root, (n) => n.dataset.host === hostId);
    t.ok('すべてのホスト: どの状態の届かないホストも 1 行を出さない', [LAP, CLOUD, ERR, UPDATE, NOACCESS].every((id) => !lineOf(id)));
  } finally {
    noHostLines.restore();
  }

  // ---- 検索結果: 届かないホストがあっても、どの状態でも「届かなかったホスト」の行を出さない（結果は出る）----
  const searching = installDom();
  try {
    // 「届かなかった」の行の入れ物（resUnreached 系の id）を脇が探したら、その場で作って中身を見られるようにする（探さなければ、そもそも出さない）
    const probed = [];
    const getById = document.getElementById;
    document.getElementById = (id) => {
      if (/unreach/i.test(id)) { probed.push(id); if (!searching.els.has(id)) searching.els.set(id, new N('div')); }
      return getById(id);
    };
    const sortLabel = new N('span');
    searching.els.get('resSort').querySelector = () => sortLabel;
    const states = ['offline', 'cloud-stopped', 'error', 'sign-in-required', 'update-required', 'no-access'];
    const asked = [];
    const side = createSide({
      mountSidebarFilter: mountFilter({}),
      onSearch: () => null, setSearchResults: () => {},
      searchHosts: {
        hosts: () => [HOSTS[0], ...states.map((state) => ({ id: fakeHost(state.replace(/[^a-z]/g, '')), name: `Box ${state}`, state, askable: false }))],
        search: async (hostId) => { asked.push(hostId); return { total: 1, sessions: [{ sessionId: 's1', title: 'gateway の件', status: null, cwd: '', backend: 'fake', lastModified: Date.now(), hitCount: 1, hits: [] }], partial: false }; },
      },
    });
    side.setDirectory({ hosts: HOSTS, channels: [], bots: [] });
    side.setFace('chats');
    side.render([], { statuses: [], threads: [] });
    searching.els.get('q').value = 'gateway';
    side.render([], { statuses: [], threads: [], currentId: 'typed' });   // 入力の変わった描き直し（打つと input イベントが同じ道を通る）
    for (let i = 0; i < 40 && !asked.length; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    await new Promise((resolve) => setTimeout(resolve, 50));
    t.ok('（準備）検索は手元へ問い合わせ、届かないホストへは問い合わせない', asked.length === 1 && asked[0] === OWN, JSON.stringify(asked));
    t.ok('（準備）結果の見出し（件数）は出ている', !searching.els.get('resHead').hidden && Boolean(searching.els.get('resCount').textContent));
    const texts = [];
    for (const el of searching.els.values()) walk(el, (n) => { if (typeof n.textContent === 'string') texts.push(n.textContent); });
    t.ok('届かないホストがあっても、「届かなかったホスト」の行も ホスト名（状態）の文字も出ない',
      !texts.some((s) => /届かなかったホスト|Hosts not reached|Box /.test(s)), JSON.stringify(texts.filter((s) => /届かな|Box /.test(s))));
    t.ok('「届かなかった」の行の入れ物を、脇はもう探さない', probed.length === 0, JSON.stringify(probed));
  } finally {
    searching.restore();
  }

  // ---- 行のメニュー・操作の送信先（U-4-3 修正 2）: ほかのホストの見出しメニューは「開く」だけ・行のホストへ送る・ルーティンと検索は手元へ送る
  const menuEnv = installDom();
  try {
    const opened = [];
    const menuContexts = new Map();
    const seen = {};
    const side = createSide({
      mountSidebarFilter: mountFilter(seen),
      onOpenChannel: (id, hostId) => opened.push({ id, hostId }),
      onThreadFolderMenu: (ctx) => menuContexts.set(ctx.channel.id, ctx),
    });
    const archivedRemote = { id: 'c3', kind: 'channel', name: 'old-design', hostId: STUDIO, archivedAt: 100 };
    side.setDirectory({ hosts: HOSTS, channels: [...CHANNELS, archivedRemote], bots: BOTS });
    side.setFace('channels');
    seen.value.onChange([]);
    side.render([], { statuses: [], threads: [] });
    const root = menuEnv.els.get('groups');
    const triggerMenu = (label) => {
      const head = find(root, (n) => n.classList.contains('chsec-head') && find(n, (c) => c.classList.contains('grp-name') && c.textContent === label));
      head?.oncontextmenu?.({ preventDefault() {}, clientX: 0, clientY: 0 });
    };
    triggerMenu('dev');
    triggerMenu('design');
    triggerMenu('old-design');
    const localItems = threadFolderItems(menuContexts.get('c1'));
    const remoteItems = threadFolderItems(menuContexts.get('c2'));
    const remoteArchivedItems = threadFolderItems(menuContexts.get('c3'));
    t.ok('この PC のチャンネルの見出しメニューは設定・アーカイブだけ（フォルダー作成は無い）',
      localItems.some((x) => x.label === translate('channels:side.channelSettings'))
      && localItems.some((x) => x.label === translate('channels:side.archiveChannel'))
      && localItems.length === 2);
    const settingsLabel = translate('channels:side.channelSettings');
    const openLabel = translate('channels:routines.openChannel');
    t.ok('接続中は同じ管理操作を出す。削除はアーカイブ後のみ',
      remoteItems.some(x => x.label === settingsLabel) && remoteItems.some(x => x.label === translate('channels:side.archiveChannel'))
      && !remoteItems.some(x => x.danger) && remoteArchivedItems.some(x => x.danger)
      && remoteArchivedItems.some(x => x.label === translate('channels:side.unarchiveChannel')));
    remoteItems.find((x) => x.label === openLabel).onClick();
    remoteArchivedItems.find((x) => x.label === openLabel).onClick();
    t.ok('ほかのホストのチャンネルの「開く」は、そのホストで開く',
      opened.length === 2 && opened[0].id === 'c2' && opened[0].hostId === STUDIO
      && opened[1].id === 'c3' && opened[1].hostId === STUDIO, JSON.stringify(opened));

    // organizeThreads は行の hostId を引き継ぐ
    const reqs = [];
    const actions = createChannelActions((cmd, payload) => { reqs.push({ cmd, ...payload }); return Promise.resolve({}); });
    await actions.organizeThreads({ channelId: 'c1', action: 'moveThread', threadId: 't1', statusId: 'archive' });
    await actions.organizeThreads({ channelId: 'c2', hostId: STUDIO, action: 'moveThread', threadId: 't2', statusId: 'archive' });
    t.ok('organizeThreads は手元なら hostId なし、ほかのホストなら外側の hostId 付きで送る',
      reqs[0].op === 'channels.organizeThreads' && !('hostId' in reqs[0]) && !('hostId' in reqs[0].args)
      && reqs[1].op === 'channels.organizeThreads' && reqs[1].hostId === STUDIO && !('hostId' in reqs[1].args), JSON.stringify(reqs));

    // ほかのホストの画面を開いている間（host.invoke が studio 向き）でも、
    // チャンネル設定・ルーティンの止め/再開・投稿検索は行のホスト／手元へ送る
    const sent = [];
    let viewHostId = STUDIO;
    const actionsForHost = createChannelActions(async (command, payload = {}) => {
      sent.push({ command, ...payload });
      if (command === 'invoke' && payload.op === 'routines.list') {
        return payload.hostId === STUDIO
          ? { routines: [{ id: 'r_remote', name: 'Studio routine', channelId: 'c2', paused: false }] }
          : { routines: [{ id: 'r_local', name: 'Daily', channelId: 'c1', paused: false }] };
      }
      if (command === 'invoke' && payload.op === 'channels.search') return { hits: [] };
      return {};
    });
    const host = {
      invokeBase: actionsForHost.invoke,
      invokeOn: actionsForHost.invokeOn,
      invoke: (op, args = {}) => (viewHostId && viewHostId !== OWN
        ? actionsForHost.invokeOn(viewHostId, op, args)
        : actionsForHost.invoke(op, args)),
    };
    // チャンネルの設定（DM）の保存は今の表示にかかわらず、その DM のホストへ送る
    {
      const dmForm = (channel) => ({ name: channel.name, purpose: '', cwd: '', members: [], memo: channel.memo, notify: true });
      const localDm = { id: 'dm1', kind: 'dm', name: 'Owl', hostId: OWN, memo: '' };
      await saveChannelSettings(host, localDm, channelSettingsArgs(localDm, dmForm(localDm)));
      viewHostId = null;
      const remoteDm = { id: 'dm2', kind: 'dm', name: 'Fox', hostId: STUDIO, memo: '' };
      await saveChannelSettings(host, remoteDm, channelSettingsArgs(remoteDm, dmForm(remoteDm)));
      const updates = sent.filter((s) => s.op === 'channels.update');
      t.ok('ほかのホストを開いたまま手元の DM 設定を保存すると手元へ送り、逆も外側の hostId でそのホストへ送る',
        updates.length === 2
        && updates[0].hostId === OWN && !('hostId' in updates[0].args) && updates[0].args.channelId === 'dm1'
        && updates[1].hostId === STUDIO && !('hostId' in updates[1].args) && updates[1].args.channelId === 'dm2', JSON.stringify(updates));
    }

    // ルーティンの読み込みはホストごと。ほかのホストを開いていても、手元は手元・studio は studio へ送る
    viewHostId = STUDIO;
    const rStore = createRoutineStore(host);
    const remoteStore = createRoutineStore(host, { hostId: STUDIO });
    await Promise.all([rStore.refresh(), remoteStore.refresh()]);
    const listCalls = sent.filter((s) => s.op === 'routines.list');
    t.ok('ルーティンの一覧読み込みは手元とほかのホストで分かれ、混ざらない',
      listCalls.some((s) => s.hostId === OWN && !('hostId' in s.args))
      && listCalls.some((s) => s.hostId === STUDIO && !('hostId' in s.args))
      && rStore.list()[0]?.id === 'r_local' && remoteStore.list()[0]?.id === 'r_remote', JSON.stringify(listCalls));

    const panel = new N('div');
    const secCh = new N('div');
    const secRt = new N('div');
    panel.querySelector = (sel) => (sel.includes('channels') ? secCh : sel.includes('routines') ? secRt : null);
    menuEnv.els.set('channelsSide', panel);
    let searchLink = null;
    let shownRoutineMenu = null;
    const openedRoutines = [];
    const prevNavigator = globalThis.navigator;
    if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { language: 'ja' }, configurable: true });
    let routinePaints = 0;
    let copy = null;
    const sidebarHost = {
      ...host,
      items: { current: () => null, list: kind => kind === 'routine' ? copy : null, onChange: () => () => {} },
      side: {
        setDirectory() {},
        setFace() {},
        refreshChannelExtras() { routinePaints += 1; },
        connectChannels(link) { searchLink = link; return () => {}; },
        onRender() { return () => {}; },
      },
      navigate() {},
      openRoutine(detail) { openedRoutines.push(detail); },
      showMenu(_x, _y, items) { shownRoutineMenu = items; },
      localHost: () => ({ id: OWN, name: 'この PC' }),
      hostStateOf: () => 'ready',
    };
    let errorRow;
    const chSide = createChannelsSidebar(sidebarHost, () => ({ tab: 'channels', setDot() {} }), props => {
      errorRow = props;
      return new N('div');
    });
    await new Promise((r) => setTimeout(r, 20));
    const rtAddBtn = find(secRt, (n) => n.classList.contains('cs-add'));

    // studio のチャンネルを見ている間: ＋は studio の channelId 付き、行の一時停止も studio へ送る
    chSide.show({ kind: 'channel', id: 'c2', hostId: STUDIO });
    await new Promise((r) => setTimeout(r, 20));
    rtAddBtn?.dispatchEvent({ type: 'click', stopPropagation() {} });
    const remoteRow = find(secRt, (n) => n.dataset?.kind === 'routine');
    remoteRow?.treeMenu?.(0, 0);
    shownRoutineMenu?.find((i) => i.label === translate('channels:routines.state.pause'))?.onClick();
    await new Promise((r) => setTimeout(r, 10));

    // 手元のチャンネルを見ている間: ＋は手元の channelId、行の一時停止は手元へ送る
    chSide.show({ kind: 'channel', id: 'c1' });
    await new Promise((r) => setTimeout(r, 20));
    rtAddBtn?.dispatchEvent({ type: 'click', stopPropagation() {} });
    const localRow = find(secRt, (n) => n.dataset?.kind === 'routine');
    localRow?.treeMenu?.(0, 0);
    shownRoutineMenu?.find((i) => i.label === translate('channels:routines.state.pause'))?.onClick();
    await new Promise((r) => setTimeout(r, 10));

    t.ok('脇の＋は開いているホストへ送り、そのホストの channelId を渡す',
      openedRoutines.length === 2 && openedRoutines[0].hostId === STUDIO && openedRoutines[0].channelId === 'c2'
      && !('hostId' in openedRoutines[1]) && openedRoutines[1].channelId === 'c1',
      JSON.stringify(openedRoutines));
    t.ok('脇のルーティン行は開いているホストの一覧だけを出す',
      remoteRow?.dataset?.id === 'r_remote' && localRow?.dataset?.id === 'r_local',
      JSON.stringify({ remote: remoteRow?.dataset, local: localRow?.dataset }));
    await searchLink.searchPosts('hello');
    // クラウドが止まっても、オンラインの PC に問い合わせ先を変えない。
    const routineStore = getRoutineStore(sidebarHost, OWN);
    const original = sidebarHost.invokeBase;
    copy = [{ id: 'r_copy', hostId: STUDIO, name: 'Copy', trigger: { kind: 'interval', minutes: 60 } }];
    sidebarHost.hostStateOf = id => id === OWN ? 'cloud-stopped' : 'ready';
    sidebarHost.invokeBase = async () => { throw new Error('stopped'); };
    const before = sent.length;
    await routineStore.refresh();
    const copied = routineStore.get('r_copy');
    t.ok('停止中も PC が動かす写しの行が並び、PC へ聞きに行かない',
      find(secRt, n => n.dataset?.id === 'r_copy') && copied?.runsHere === false && copied.nextAt > Date.now()
      && !sent.slice(before).some(s => s.op === 'routines.list'));
    copy = null;
    await routineStore.invalidate({ reset: true });
    const empty = () => find(secRt, n => n.textContent === translate('channels:side.routinesEmpty'));
    const failure = errorRow;
    t.ok('写しも読めないときは失敗と再試行だけを出す', !empty()
      && failure?.retryLabel === translate('channels:feed.retry') && failure.message === translate('ui:settings.plus.loadFailed'));
    copy = [];
    failure?.retry();
    t.ok('再試行の応答を待つ間は失敗表示を保つ', !empty() && errorRow === failure && routineStore.failed);
    await routineStore.waitForCurrentList();
    t.ok('本当に 0 件なら空の表示を出す', Boolean(empty()) && !routineStore.failed);
    sidebarHost.invokeBase = original;
    chSide.reconnected();
    await routineStore.waitForCurrentList();
    t.ok('再接続でホストの一覧に戻る', !routineStore.fromPlace && Boolean(find(secRt, n => n.dataset?.id === 'r_local')));
    chSide.dispose();
    const paintsBefore = routinePaints;
    routineStore.put({ id: 'r_after_dispose', name: 'after dispose' });
    t.ok('脇を畳むとルーティンの購読も外れ、後の出来事で描き直さない', routinePaints === paintsBefore, `${routinePaints - paintsBefore} 回`);
    if (!prevNavigator) delete globalThis.navigator;
    const searchCall = sent.find((s) => s.op === 'channels.search');
    const pauseCalls = sent.filter((s) => s.op === 'routines.pause');
    t.ok('投稿検索は手元のまま、ルーティンの一時停止は行のホストへ送る',
      searchCall?.hostId === OWN && !('hostId' in searchCall.args)
      && pauseCalls.some((s) => s.hostId === STUDIO && s.args.routineId === 'r_remote')
      && pauseCalls.some((s) => s.hostId === OWN && !('hostId' in s.args) && s.args.routineId === 'r_local'),
      JSON.stringify({ searchCall, pauseCalls }));
  } finally {
    menuEnv.restore();
  }

  // ---- 状態の削除の確認（U-4-3 修正 4）: ほかのホストでも外れることと、読めたホストごとの件数を出す
  const delEnv = installDom({}, { desktop: true });
  try {
    const side = createSide({});
    const shownMenus = [];
    const menus = createSidebarMenus({
      side,
      writes: {
        changeStatus() {}, deleteSessionRow() {}, groupItems: () => [],
        ungroupFamily() {}, moveGroup() {}, changeStatusName() {},
      },
      sidebarActions: {},
      sessions: () => [{ id: 's1', status: '作業中' }, { id: 's2', status: '作業中' }],
      statuses: () => [{ status: '作業中' }],
      showMenu: (_x, _y, items, title) => shownMenus.push({ items, title }),
      t: translate,
    });
    const openDeleteConfirm = () => {
      shownMenus.length = 0;
      menus.groupMenu('作業中', 0, 0);
      const delItem = shownMenus.at(-1).items.find((i) => i.label === translate('session.menu.deleteStatus'));
      delItem.onClick();
      return shownMenus.at(-1).title?.text ?? '';
    };

    // 1 台だけのとき: ほかのホストの文は出ない
    side.setDirectory({ hosts: [HOSTS[0]], channels: [], bots: [] });
    const singleText = openDeleteConfirm();
    t.ok('ホストが 1 台だけのときは、ほかのホストの文を出さない',
      singleText.includes('2 件') && !singleText.includes('ほかの'), singleText);

    // 複数ホスト（Studio には 3 件・MacBook はオフライン）
    const mac = { id: MAC, name: 'MacBook', state: 'offline', askable: false }, unreached = [{ hostId: MAC, state: 'offline' }];
    side.setDirectory({ hosts: [...HOSTS, mac], channels: [], bots: [], unreached });
    side.render([STUDIO, STUDIO, STUDIO, MAC].map((hostId, i) => ({ id: `o${i}`, status: '作業中', hostId, lastModified: i })), { statuses: [], threads: [], offline: new Set([MAC]) });
    const withCountsText = openDeleteConfirm();
    t.ok('ほかのホストがあるときは、ほかの N 台でも外れることと読めたホストごとの件数を出す',
      withCountsText.includes('ほかの 2 台でも外れます') && withCountsText.includes('Studio: 3 件') && !withCountsText.includes('MacBook'),
      withCountsText);

    // ほかのホストがどれもつながっていない
    side.setDirectory({ hosts: [HOSTS[0], { ...HOSTS[1], state: 'offline', askable: false }, mac], channels: [], bots: [], unreached });
    const noCountsText = openDeleteConfirm();
    t.ok('ほかのホストの件数が読めないときも「ほかの N 台でも外れます」を出す',
      noCountsText.includes('ほかの 2 台でも外れます。'), noCountsText);
    menus.dispose();
  } finally {
    delEnv.restore();
  }

  // ---- 状態の見出しもホストで絞る: 行のある見出しと、自分のホストに絞ったときの空の器
  const statusesEnv = installDom({}, { desktop: true });
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: mountFilter(seen) });
    side.setDirectory({ hosts: HOSTS, channels: [], bots: [] });
    side.setFace('chats');
    side.render([
      { id: 's1', status: '作業中', hostId: OWN, lastModified: 2 },
      { id: 'r1', status: '検証中', hostId: STUDIO, lastModified: 1 },
    ], { statuses: [{ status: '作業中' }, { status: '手元の器', kept: true }, { status: '昔だけ' }], threads: [] });
    const root = statusesEnv.els.get('groups');
    const names = () => {
      const out = [];
      walk(root, (n) => { if (n.classList.contains('grp-name')) out.push(n.textContent); });
      return out;
    };
    const none = translate('session.status.none');
    t.ok('絞っていないときは、自分のホストの順に器を並べ、ほかのホストの行の状態を足す', names().join() === ['作業中', '手元の器', '検証中', none].join(), names());
    seen.value.onChange([{ kind: 'host', values: [STUDIO] }]);
    t.ok('ほかのホストに絞ると、そのホストの行のある見出しと「状態なし」だけ', names().join() === ['検証中', none].join(), names());
    seen.value.onChange([{ kind: 'host', values: [OWN] }]);
    t.ok('自分のホストに絞ると、空の器も出る', names().join() === ['作業中', '手元の器', none].join(), names());
    seen.value.onChange([{ kind: 'host', values: [OWN] }, { kind: 'agent', values: ['claude'] }]);
    t.ok('ホスト以外の絞り込みでは、空の見出しを隠す', names().length === 0, names());
  } finally {
    statusesEnv.restore();
  }

  // ---- 検索: ホストの絞り込みは、問い合わせるホストにも効く
  const searchHostEnv = installDom({}, { desktop: true });
  try {
    const seen = {};
    const asked = [];
    const sortLabel = new N('span');
    searchHostEnv.els.get('resSort').querySelector = () => sortLabel;
    const side = createSide({
      mountSidebarFilter: mountFilter(seen), setSearchResults: () => {}, onSearch: async () => null,
      searchHosts: {
        hosts: () => HOSTS,
        search: async (hostId) => { asked.push(hostId); return { total: 0, sessions: [], partial: false }; },
      },
    });
    side.setDirectory({ hosts: HOSTS, channels: [], bots: [] });
    side.setFace('chats');
    const waitAsked = async () => {
      for (let i = 0; i < 40 && !asked.length; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    };
    searchHostEnv.els.get('q').value = 'gateway';
    side.render([], { statuses: [], threads: [] });
    await waitAsked();
    t.ok('既定の検索は両方に問い合わせる', asked.sort().join() === [OWN, STUDIO].join(), JSON.stringify(asked));

    asked.length = 0;
    seen.value.onChange([{ kind: 'host', values: [STUDIO] }]);
    await waitAsked();
    t.ok('ほかのホストに絞った検索は、そのホストへだけ問い合わせる', asked.join() === STUDIO, JSON.stringify(asked));
  } finally {
    searchHostEnv.restore();
  }

  // ---- 起動の後にホストの一覧が届く・消える: 脇を読み直し、「ホスト」の絞り込みへ出す・外す
  const lateEnv = installDom({}, { desktop: true });
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: mountFilter(seen) });
    const panel = new N('div');
    const secCh = new N('div');
    const secRt = new N('div');
    panel.querySelector = (sel) => (sel.includes('channels') ? secCh : sel.includes('routines') ? secRt : null);
    lateEnv.els.set('channelsSide', panel);
    const prevNavigator = globalThis.navigator;
    if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { language: 'ja' }, configurable: true });
    const workState = {
      sessions: [], current: null, submitting: false,
      runningIds: new Set(), waitingIds: new Set(), chromeWaitIds: new Set(), answerWaitIds: new Set(),
      bgWaiting: new Map(), stopping: new Set(), askedFor: new Set(),
      waitingCards: new Map(), openWaits: [], todoWaits: [],
      work: { count: 0, turns: [], subagents: [], background: [], tasks: [], remoteHosts: null },
    };
    const listReads = [];
    const sidebarHost = {
      side,
      navigate() {}, openRoutine() {}, showMenu() {},
      localHost: () => ({ id: OWN, name: 'この PC' }),
      remoteHosts: () => workState.work?.remoteHosts ?? null,
      plusHosts: () => null,
      ownHostId: () => OWN,
      blockedHost: () => false,
      hostStateOf: () => 'ready',
      invokeBase: async (op) => { if (op === 'channels.list') listReads.push(OWN); return {}; },
      invokeOn: async (hostId, op) => { if (op === 'channels.list') listReads.push(hostId); return {}; },
      invoke: async () => ({}),
      hostConnections: { hostConnection: () => ({ request: async () => ({}) }) },
      t: translate,
    };
    const chSide = createChannelsSidebar(sidebarHost, () => ({ tab: 'channels', setDot() {} }));
    const waitFor = async (pass) => {
      for (let i = 0; i < 40; i++) {
        if (pass()) return true;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return pass();
    };
    const hostFilterShown = () => Boolean(seen.value?.kinds.some((k) => k.id === 'host'));
    await waitFor(() => seen.value?.kinds);
    t.ok('（準備）最初はホストが 1 つなので、絞り込みにホストを出さない', !hostFilterShown());

    const status = createClientWorkStatus({
      state: workState,
      worktreeTurnsChanged() {}, taskIndex: { update() {} }, resumeSettled: () => false,
      syncRunState() {}, activity: { sync() {} }, paintSettingsNotice() {}, updatesUi: { setRunningTurns() {} },
      renderSessions() {}, syncWorkEntry() {}, restorePastSubagents() {}, restoreChildSubagents() {},
      $: () => ({ open: false }), renderBackground() {}, paintDelegateCards() {},
      refresh: async () => {}, scheduleRefresh: async () => {},
      hostsChanged: () => chSide.hostsChanged?.(),
    });
    const runningWith = (remoteHosts) => ({ count: 0, turns: [], subagents: [], background: [], tasks: [], remoteHosts });
    const remote = { [STUDIO]: { name: 'Studio', online: true } };
    status.applyRunning(runningWith(remote));
    t.ok('最初の読み込みの後にホストが届いても、絞り込みにホストが出る', await waitFor(hostFilterShown));

    const readsAfterAppear = listReads.length;
    const NO_RELOAD_WAIT_MS = 250;
    status.applyRunning(runningWith(remote));
    await new Promise((resolve) => setTimeout(resolve, NO_RELOAD_WAIT_MS));
    t.ok('ホストの一覧が同じ running では読み直さない', listReads.length === readsAfterAppear,
      JSON.stringify(listReads));

    let cloud = { id: CLOUD, kind: 'cloud', status: 'online', name: 'Cloud' };
    sidebarHost.plusHosts = () => [cloud];
    chSide.hostsChanged();
    await waitFor(() => listReads.includes(CLOUD));
    cloud = { ...cloud, name: 'Personal cloud' };
    chSide.hostsChanged();
    const options = seen.value.kinds.find(k => k.id === 'host')?.options;
    t.ok('PC と個人のクラウドが並ぶ一覧で Plus の名前で絞れる',
      listReads.includes(CLOUD) && options?.some(o => o.value === CLOUD && o.label === cloud.name), JSON.stringify(options));
    sidebarHost.plusHosts = () => null;
    status.applyRunning(runningWith(null));
    t.ok('ホストが消えたら、絞り込みからも消える', await waitFor(() => !hostFilterShown()));
    chSide.dispose();
    if (!prevNavigator) delete globalThis.navigator;
  } finally {
    lateEnv.restore();
  }

  // ---- Plus のブラウザー: 起動の後に一覧が届いたら、plusHost.subscribeHosts の通知で脇を読み直す
  const plusEnv = installDom({}, { desktop: false });
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: mountFilter(seen) });
    const panel = new N('div');
    const secCh = new N('div');
    const secRt = new N('div');
    panel.querySelector = (sel) => (sel.includes('channels') ? secCh : sel.includes('routines') ? secRt : null);
    plusEnv.els.set('channelsSide', panel);
    const prevNavigator = globalThis.navigator;
    if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { language: 'ja' }, configurable: true });
    const listeners = new Set();
    const plusHost = {
      status: { host: { id: OWN, kind: 'cloud', name: 'Pleiad Cloud' }, hosts: [] },
      subscribeHosts(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    };
    const runtime = createClientRuntime({
      isConnected: () => true, browserScoped: true, plusHost,
      onHostNameChanged: () => chSide.hostsChanged(),
    });
    const sidebarHost = {
      side,
      navigate() {}, openRoutine() {}, showMenu() {},
      localHost: () => ({ id: OWN, name: runtime.hostName }),
      remoteHosts: () => null,
      plusHost,
      plusHosts: () => plusHost.status.hosts,
      ownHostId: () => OWN,
      blockedHost: () => false,
      hostStateOf: () => 'ready',
      invokeBase: async () => ({}), invokeOn: async () => ({}), invoke: async () => ({}),
      hostConnections: { hostConnection: () => ({ request: async () => ({}) }) },
      t: translate,
    };
    const chSide = createChannelsSidebar(sidebarHost, () => ({ tab: 'channels', setDot() {} }));
    const waitFor = async (pass) => {
      for (let i = 0; i < 40; i++) {
        if (pass()) return true;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return pass();
    };
    const hostFilterShown = () => Boolean(seen.value?.kinds.some((k) => k.id === 'host'));
    await waitFor(() => seen.value?.kinds);
    t.ok('（準備）Plus の一覧が空の間は、絞り込みにホストを出さない', !hostFilterShown() && listeners.size === 1);
    plusHost.status.hosts = [{ id: MAC, name: 'MacBook', status: 'online' }];
    for (const listener of listeners) listener();
    t.ok('最初の読み込みの後に Plus のホストが届いても、絞り込みにホストが出る', await waitFor(hostFilterShown));
    const localLabel = () => seen.value.kinds.find(k => k.id === 'host')?.options.find(o => o.value === OWN)?.label;
    t.ok('接続先が応答する前から Plus のクラウド名を出す', localLabel() === 'Pleiad Cloud', localLabel());
    plusHost.status.host.name = 'Personal cloud';
    for (const listener of listeners) listener();
    t.ok('Plus の一覧の名前だけが変わっても反映する', localLabel() === 'Personal cloud', localLabel());
    runtime.receiveCapabilities({ hostName: 'Cloud box' });
    t.ok('接続状態が変わらず名前だけ届いても、送信なしで候補を更新する', localLabel() === 'Cloud box', localLabel());
    plusHost.status.hosts = [];
    for (const listener of listeners) listener();
    t.ok('Plus のホストが消えたら、絞り込みからも消える', await waitFor(() => !hostFilterShown()));
    chSide.dispose();
    t.ok('片付けで Plus の通知の購読を外す', listeners.size === 0);
    if (!prevNavigator) delete globalThis.navigator;
  } finally {
    plusEnv.restore();
  }

  // ---- チャンネルを作るときのホスト選択: local も名前で出す
  const createEnv = installDom();
  try {
    const secCh = new N('div');
    const secRt = new N('div');
    const panel = new N('div');
    panel.querySelector = (sel) => (sel.includes('channels') ? secCh : sel.includes('routines') ? secRt : null);
    createEnv.els.set('channelsSide', panel);
    const prevNavigator = globalThis.navigator;
    if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { language: 'ja' }, configurable: true });
    const sidebarHost = {
      side: { setDirectory() {}, setFace() {}, refreshChannelExtras() {}, connectChannels() { return () => {}; }, onRender() { return () => {}; } },
      navigate() {}, openRoutine() {}, showMenu() {},
      localHost: () => ({ id: OWN, name: 'Cloud box' }),
      ownHostId: () => OWN,
      remoteHosts: () => ({ [STUDIO]: { name: 'Studio', online: true } }),
      hostStateOf: () => 'ready',
      invokeBase: async () => ({}), invokeOn: async () => ({}), invoke: async () => ({}),
      hostConnections: { hostConnection: () => ({ request: async () => ({}) }) },
      t: translate,
    };
    const chSide = createChannelsSidebar(sidebarHost, () => ({ tab: 'channels', setDot() {} }));
    await new Promise((r) => setTimeout(r, 20));
    const anchor = new N('div'); anchor.id = 'newChannel';
    await secCh.startCreate(anchor, () => {});
    const createLine = find(secCh, (n) => n.classList.contains('cs-new-line'));
    t.ok('ホストが 2 つあっても、チャンネルを作る欄は名前だけ（ホストを聞かない）', Boolean(createLine)
      && !find(createLine, (n) => n.tagName === 'BUTTON') && !createLine.textContent.includes('Cloud box'), createLine?.textContent);
    chSide.dispose();
    const asked = [];
    const local = createChannelsSidebar({ ...sidebarHost,
      items: { current: () => null, localOnly: () => true, list: () => null, onChange: () => () => {} },
      invokeBase: async op => { asked.push(OWN); return {}; },
      invokeOn: async id => { asked.push(id); return {}; },
    }, () => ({ tab: 'channels', setDot() {} }));
    await local.loadFresh();
    t.ok('この PC の間は同じ人のもう 1 台には聞かない', asked.includes(OWN) && !asked.includes(STUDIO), JSON.stringify(asked));
    local.dispose();
    // 個人の保存先には停止後の変更も届く。
    {
      const items = { workspaceId: () => null, current: () => null, onChange: () => () => {},
        list: kind => kind === 'routine' ? [{ id: 'r_new', hostId: OWN, paused: true }] : null };
      let opened, menu;
      const host = { ...sidebarHost, items, hostStateOf: () => 'cloud-stopped',
        openRoutine: d => { opened = d; }, showMenu: () => { menu = true; } };
      const sidebar = createChannelsSidebar(host, () => ({ tab: 'channels', setDot() {} }));
      try {
        sidebar.openRoutines();
        const store = getRoutineStore(host, OWN);
        await store.waitForCurrentList();
        const row = find(secRt, n => n.dataset?.id === 'r_new');
        row?.treeOpen();
        row?.treeMenu(0, 0);
        t.ok('個人の停止中は保存先の行を開いてメニューも使える', store.fromPlace && opened?.routineId === 'r_new' && menu);
        t.ok('個人の停止中も追加できる', find(secRt, n => n.classList.contains('grp-add'))?.disabled === false);
      } finally { sidebar.dispose(); }
    }
    const unwatch = watchCurrentWorkspace({ getState: () => ({ status: 'ready', current: 'org' }) });
    try {
      // ホストがなく、保存先を初めて読む組織。書き込みがまだないときは写しも有効にならない。
      for (const fail of [false, true]) {
        const first = Promise.withResolvers();
        const page = { epoch: 'test', seq: 0, items: [], removed: [] };
        let reads = 0, failure;
        const place = { watch: () => () => {}, read: () => ++reads === 1 ? first.promise : {
          ...page, seq: 1, items: [{ kind: 'routine', id: 'r_saved', rev: 1, data: { name: 'Saved', hostId: STUDIO, paused: true } }],
        } };
        const items = createScreenItems({ workspaceId: () => 'org', places: async () => [{ via: 'plus', key: 'test', place }] });
        await items.sync();
        const sidebar = createChannelsSidebar({ ...sidebarHost, items, remoteHosts: () => ({}),
          workspace: () => workspaceHostsFromPlus({ workspaceId: 'org', hosts: [], localId: OWN }),
        }, () => ({ tab: 'channels', setDot() {} }), props => { failure = props; return new N('div'); });
        try {
          sidebar.openRoutines();
          await new Promise(resolve => setImmediate(resolve));
          const shown = key => find(secRt, n => n.textContent === translate('channels:side.' + key));
          t.ok('ホストがなくても保存先の応答を待つ間は読み込み中', Boolean(shown('loading')) && !failure);
          if (fail) first.reject(new Error('offline'));
          else first.resolve(page);
          await new Promise(resolve => setImmediate(resolve));
          if (!fail) {
            t.ok('ホストがなくても初回の読み込みが終わると 0 件に切り替わる', Boolean(shown('routinesEmpty')) && !shown('loading'));
          } else {
            t.ok('ホストがなくても保存先の失敗と再試行を表示する', failure?.message === translate('ui:settings.plus.loadFailed')
              && failure.retryLabel === translate('channels:feed.retry') && !shown('routinesEmpty') && !shown('loading'));
            failure?.retry();
            await new Promise(resolve => setImmediate(resolve));
            const row = find(secRt, n => n.dataset?.id === 'r_saved');
            t.ok('再試行で保存先を読み直し、ホストがない行は操作できない', reads === 2 && row?.getAttribute('aria-disabled') === 'true');
          }
        } finally {
          sidebar.dispose();
          items.close();
        }
      }
      // クラウドが別のホストでも、ブラウザー版の土台（OWN）でも、控えの失敗は隠さない。
      for (const hostId of [CLOUD, OWN]) for (const reply of ['rows', 'empty', 'old', 'error', 'old-with-place']) {
        const page = { epoch: 'test', seq: reply === 'old-with-place' ? 1 : 0, items: [], removed: [] };
        const place = { watch: () => () => {}, read: async () => page };
        const items = createScreenItems({ workspaceId: () => 'org', places: async () => [{ via: 'plus', key: 'test', place }] });
        await items.sync();
        const rows = [{ id: hostId, kind: 'cloud', name: 'Agent', status: 'stopped', workspaces: [{ tenantId: 'org' }] }];
        let failure;
        let stopped = true;
        const access = createStoppedCloudAccess({ read: async () => {
          if (reply === 'error') throw new Error('offline');
          const routines = reply === 'rows' ? [{ id: 'r_saved', name: 'Saved' }] : [];
          return { state: 'ready', sessions: [], channels: [], ...(reply.startsWith('old') ? {} : { routines }) };
        } });
        const list = () => stopped ? access.request(hostId, 'routines.list') : { routines: [{ id: 'r_live', name: 'Live' }] };
        const listeners = new Set();
        const connection = { get state() { return stopped ? 'cloud-stopped' : 'ready'; },
          onState(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
        const host = { ...sidebarHost, items, remoteHosts: () => ({}),
          hostConnections: { hostConnection: () => connection },
          workspace: () => workspaceHostsFromPlus({ workspaceId: 'org', hosts: rows, localId: OWN }),
          defaultHost: () => hostId,
          hostStateOf: id => stopped && id === hostId ? 'cloud-stopped' : 'ready',
          invokeOn: list, invokeBase: list,
        };
        const sidebar = createChannelsSidebar(host, () => ({ tab: 'channels', setDot() {} }), props => { failure = props; return new N('div'); });
        try {
          sidebar.openRoutines();
          for (let i = 0; i < 20 && items.pending() === 'loading'; i++) await new Promise(resolve => setImmediate(resolve));
          const store = getRoutineStore(host, hostId);
          await store.refresh();
          const shown = key => find(secRt, n => n.textContent === translate('channels:side.' + key));
          if (reply === 'rows') {
            const row = find(secRt, n => n.dataset?.id === 'r_saved');
            t.ok('停止中の行は見えるが操作できない', row?.getAttribute('aria-disabled') === 'true' && !shown('routinesEmpty'));
            stopped = false;
            if (hostId === OWN) sidebar.reconnected();
            else for (const fn of [...listeners]) fn();
            await store.waitForCurrentList();
            t.ok('起動後は本物の一覧に置き換わる', store.get('r_live') && !store.get('r_saved'));
            t.ok('起動後の行は押せる', find(secRt, n => n.dataset?.id === 'r_live')?.getAttribute('aria-disabled') === 'false');
          } else if (reply !== 'empty') {
            t.ok('古い控え・読み取り失敗なら失敗と再試行を出す', failure?.message === translate('ui:settings.plus.loadFailed')
              && failure.retryLabel === translate('channels:feed.retry') && !shown('routinesEmpty') && store.failed,
              JSON.stringify({ failure, pending: items.pending(), failed: store.failed }));
          } else {
            t.ok('止まっているクラウドだけの空の組織は失敗ではなく 0 件', Boolean(shown('routinesEmpty')) && !failure && !store.failed,
              JSON.stringify({ failure, pending: items.pending(), failed: store.failed }));
          }
        } finally {
          sidebar.dispose();
          items.close();
        }
      }
      // 書き込みのない組織でも、一度ホストから読めた行は、あとの一時的な失敗で消さない。
      for (const hostId of [CLOUD, OWN]) {
        const page = { epoch: 'test', seq: 0, items: [], removed: [] };
        const place = { watch: () => () => {}, read: async () => page };
        const items = createScreenItems({ workspaceId: () => 'org', places: async () => [{ via: 'plus', key: 'test', place }] });
        await items.sync();
        for (let i = 0; i < 20 && items.pending() === 'loading'; i++) await new Promise(resolve => setImmediate(resolve));
        let failList = false;
        const list = async () => {
          if (failList) throw new Error('offline');
          return { routines: [{ id: 'r_live', name: 'Live' }] };
        };
        const host = { items, hostStateOf: () => 'ready', invokeOn: list, invokeBase: list };
        try {
          const store = createRoutineStore(host, { hostId });
          await store.refresh();
          failList = true;
          await store.refresh();
          t.ok('未書き込みの組織で一度読めた行は失敗後も残る', store.get('r_live')?.name === 'Live' && store.list().length === 1,
            JSON.stringify({ rows: store.list(), failed: store.failed }));
        } finally {
          items.close();
        }
      }
      // 動いているクラウドや接続中の手元の PC の初回の失敗は、空の表示に隠さない。
      for (const [hostId, kind] of [[CLOUD, 'cloud'], [OWN, 'cloud'], [OWN, 'pc']]) {
        const page = { epoch: 'test', seq: 0, items: [], removed: [] };
        const place = { watch: () => () => {}, read: async () => page };
        const items = createScreenItems({ workspaceId: () => 'org', places: async () => [{ via: 'plus', key: 'test', place }] });
        await items.sync();
        const rows = [{ id: hostId, kind, name: 'Agent', status: 'online', workspaces: [{ tenantId: 'org', shared: true }] }];
        let failure;
        const host = { ...sidebarHost, items, remoteHosts: () => ({}),
          workspace: () => workspaceHostsFromPlus({ workspaceId: 'org', hosts: rows, localId: OWN }),
          defaultHost: () => hostId,
          hostStateOf: () => kind === 'pc' ? 'connecting' : 'ready',
          invokeOn: async () => { throw new Error('offline'); },
          invokeBase: async () => { throw new Error('offline'); },
        };
        const sidebar = createChannelsSidebar(host, () => ({ tab: 'channels', setDot() {} }), props => { failure = props; return new N('div'); });
        try {
          sidebar.openRoutines();
          for (let i = 0; i < 20 && items.pending() === 'loading'; i++) await new Promise(resolve => setImmediate(resolve));
          const store = getRoutineStore(host, hostId);
          await store.refresh();
          const empty = find(secRt, n => n.textContent === translate('channels:side.routinesEmpty'));
          t.ok('初回の失敗は失敗と再試行を出す（' + kind + '）', failure?.message === translate('ui:settings.plus.loadFailed')
            && failure.retryLabel === translate('channels:feed.retry') && !empty && store.failed,
            JSON.stringify({ failure, failed: store.failed, empty: Boolean(empty) }));
        } finally {
          sidebar.dispose();
          items.close();
        }
      }
      for (const own of [PRIVATE, CLOUD]) {
        const ownName = own === CLOUD ? 'cloud' : 'private';
        for (const shared of [false, true]) {
          const rows = [
            { id: CLOUD, kind: 'cloud', name: 'Agent', workspaces: [{ tenantId: 'org' }] },
            { id: STUDIO, kind: 'pc', workspaces: [{ tenantId: 'org', shared }] },
            { id: PRIVATE, kind: 'pc', workspaces: [] },
          ];
          const calls = [];
          let online = true;
          const read = async (id, op, args, claim) => {
            calls.push([id, op, claim, args]);
            if (id === STUDIO && !online) throw new Error('offline');
            return {};
          };
          const host = { ...sidebarHost, ownHostId: () => own, plusHosts: () => rows,
            workspace: () => workspaceHostsFromPlus({ workspaceId: 'org', hosts: rows, localId: own }),
            defaultHost: () => own === CLOUD ? own : CLOUD,
            invokeOn: read, invokeBase: op => read(own, op) };
          const sidebar = createChannelsSidebar(host, () => ({ tab: 'channels', setDot() {} }));
          try {
            await sidebar.loadFresh();
            await secCh.startCreate(anchor, () => {});
            const input = find(secCh, n => n.classList.contains('cs-new-input'));
            input.value = 'design';
            input.dispatchEvent({ type: 'keydown', key: 'Enter', stopPropagation() {}, preventDefault() {} });
            await new Promise(resolve => setTimeout(resolve, 10));
            t.ok(ownName + ' で作ったチャンネルは組織のクラウドへ送る', calls.filter(c => c[1] === 'channels.create').map(c => c[0]).join() === host.defaultHost(),
              JSON.stringify(calls.filter(c => c[1] === 'channels.create')));
            for (const op of ['channels.list', 'bots.list', 'routines.list']) {
              const ids = [...new Set(calls.filter(c => c[1] === op).map(c => c[0]))].sort();
              t.ok(ownName + ' から ' + op + ' を共有先だけで読む', ids.join() === (shared ? [CLOUD, STUDIO].join() : CLOUD), ids);
            }
          } finally { sidebar.dispose(); }
        }
      }
    } finally {
      unwatch();
      watchCurrentWorkspace(null)();
    }
    if (!prevNavigator) delete globalThis.navigator;
  } finally {
    createEnv.restore();
  }
}

