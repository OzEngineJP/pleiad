// 脇の木の「ホストで絞る」（U-4-3）。既定（デスクトップ = この PC・ブラウザー = すべて）・端末ごとの保存・
// 行に添えるホスト名・絞っているときの届かないホストの 1 行を、web/side.mjs を dom-stub で描いて確かめる。
import { N } from '../lib/dom-stub.mjs';
import { createSide as createSidebar } from '../../web/side.mjs';
import { t as translate } from '../../web/i18n.mjs';

export const name = 'side-host-filter';
export const title = '脇の木: ホストで絞る（既定・保存・行の添え字・届かないホスト）';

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
  return createSidebar({ mountRecentSearch: () => () => null, ...options, createViewport: () => ({
    update: ({ entries, paint }) => {
      for (const row of paint(entries, 0)) {
        const host = row.sidebarContent ?? row;
        if (host.sidebarParts) host.replaceChildren(...host.sidebarParts.map(partNode));
      }
    },
    reveal: () => {},
    createLists: () => ({}),
  }) });
}

// createSide が触る要素の id（web/index.html の脇）
const IDS = ['groups', 'q', 'filterMount', 'filterOutside', 'keyHint', 'clearFilterOutside', 'newSession',
  'settings', 'sidebar', 'qClear', 'recentPop', 'resHead', 'resArc', 'resCount', 'resUnreached', 'resLive', 'resSort',
  'searchHint', 'sideUndo'];

/** dom-stub に createSide が要る面を足す。desktop は globalThis.plyDesktop（デスクトップ版の既定）を差し替える */
function installDom(prefs = {}, { desktop = false } = {}) {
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
  { id: 'local', name: 'この PC', state: 'ready', askable: true },
  { id: 'studio', name: 'Studio', state: 'ready', askable: true },
];
const CHANNELS = [
  { id: 'c1', kind: 'channel', name: 'dev' },
  { id: 'c2', kind: 'channel', name: 'design', hostId: 'studio' },
];
const BOTS = [
  { id: 'b1', name: 'Owl', dmChannelId: 'd1' },
  { id: 'b2', name: 'Fox', dmChannelId: 'd2', hostId: 'studio' },
];

/** 描くたびに絞り込みの面へ渡された内容を覚える口。最後の 1 回を見る */
function mountFilter(seen) {
  return () => (props) => { seen.value = props; };
}

export default async function (t) {
  // ---- ブラウザー・携帯: 既定はすべて。2 つ以上のホストのときだけ選択肢と行の添え字が出る
  const browser = installDom();
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: mountFilter(seen) });
    side.setDirectory({ hosts: HOSTS, channels: CHANNELS, bots: BOTS });
    t.ok('ブラウザーでは既定で全ホストを通す', side.hostPass('local') && side.hostPass('studio'));
    t.ok('まだ選んでいないので、絞り込みの条件にホストは入らない',
      side.filter.host === undefined && !seen.value.value.some((c) => c.kind === 'host'));
    t.ok('2 つ以上のホストがあるときだけ、絞り込みの選択肢にホストが加わる', seen.value.kinds.some((k) => k.id === 'host'));
    side.setFace('channels');
    side.render([], { statuses: [{ status: 'A' }], threads: [] });
    const root = browser.els.get('groups');
    const localTitle = find(root, (n) => n.classList.contains('grp-name') && n.textContent === 'dev');
    const remoteTitle = find(root, (n) => n.classList.contains('grp-name') && n.textContent === 'design');
    t.ok('絞っていないときは、行の見出しにホスト名を添える（この PC と、ほかのホスト）',
      localTitle?.dataset.host === translate('sidebar.filter.thisPc') && remoteTitle?.dataset.host === 'Studio',
      `${localTitle?.dataset.host} / ${remoteTitle?.dataset.host}`);
    t.ok('読み上げの名前にもホスト名を入れる', remoteTitle?.getAttribute('aria-label') === 'design, Studio', remoteTitle?.getAttribute('aria-label'));
    const suffixes = [];
    walk(root, (n) => { if (n.classList.contains('host-suffix')) suffixes.push(n.textContent); });
    t.ok('bot の行にも同じホスト名を添える', suffixes.includes(translate('sidebar.filter.thisPc')) && suffixes.includes('Studio'), JSON.stringify(suffixes));
  } finally {
    browser.restore();
  }

  // ---- デスクトップ: 既定はこの PC だけ。この PC の行にはホスト名を添えない
  const desktop = installDom({}, { desktop: true });
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: mountFilter(seen) });
    side.setDirectory({ hosts: HOSTS, channels: CHANNELS, bots: BOTS });
    t.ok('デスクトップでは既定でこの PC だけを通す', side.hostPass('local') && !side.hostPass('studio'));
    t.ok('既定のこの PC も、絞り込みの条件として出す',
      seen.value.value.some((c) => c.kind === 'host' && c.values[0] === 'local'), JSON.stringify(seen.value.value));
    side.setFace('channels');
    side.render([], { statuses: [{ status: 'A' }], threads: [] });
    const root = desktop.els.get('groups');
    const localTitle = find(root, (n) => n.classList.contains('grp-name') && n.textContent === 'dev');
    t.ok('この PC の行には、ホスト名を添えない', Boolean(localTitle) && !localTitle.dataset.host);
    t.ok('ほかのホストの行は描かない', !find(root, (n) => n.classList.contains('grp-name') && n.textContent === 'design'));
    t.ok('ほかのホストの bot の行も描かない', !find(root, (n) => n.classList.contains('host-suffix')));

    // 人がホストを選ぶ・ほかの条件を変える・ホストの条件を外す
    const onChange = seen.value.onChange;
    onChange([{ kind: 'host', values: ['studio'] }]);
    t.ok('選んだホストだけを通し、端末の好みに残す', side.filter.host === 'studio' && side.hostPass('studio') && !side.hostPass('local'));
    onChange([{ kind: 'host', values: ['studio'] }, { kind: 'status', values: ['A'] }]);
    t.ok('ほかの条件を変えても、選んだホストは残る', side.filter.host === 'studio');
    onChange([{ kind: 'status', values: ['A'] }]);
    t.ok('ホストの条件を外すと、すべてに戻る', side.filter.host === null && side.hostPass('local') && side.hostPass('studio'));
  } finally {
    desktop.restore();
  }

  // ---- 前の回に選んだホストを覚えている（ブラウザーでも、保存した値が既定より優先）
  const saved = installDom({ filter: { host: 'studio' } });
  try {
    const side = createSide({});
    side.setDirectory({ hosts: HOSTS, channels: CHANNELS, bots: BOTS });
    t.ok('前の回に選んだホストで始まる', side.filter.host === 'studio' && side.hostPass('studio') && !side.hostPass('local'));
  } finally {
    saved.restore();
  }

  // ---- ホストが 1 つなら、絞り込みの選択肢も行の添え字も出さない
  const single = installDom({}, { desktop: true });
  try {
    const seen = {};
    const side = createSide({ mountSidebarFilter: mountFilter(seen) });
    side.setDirectory({ hosts: [HOSTS[0]], channels: CHANNELS, bots: BOTS });
    t.ok('ホストが 1 つなら絞らない（すべて通す）', side.hostPass('local') && side.hostPass('studio'));
    t.ok('ホストが 1 つなら、絞り込みの選択肢にホストを出さない', !seen.value.kinds.some((k) => k.id === 'host'));
    side.setFace('channels');
    side.render([], { statuses: [{ status: 'A' }], threads: [] });
    t.ok('ホストが 1 つなら、行にホスト名を添えない', !find(single.els.get('groups'), (n) => n.dataset.host || n.classList.contains('host-suffix')));
  } finally {
    single.restore();
  }

  // ---- 届かないホスト: 絞り込みの外は出さない。ただし止まっているクラウドホストは常に知らせる
  const unreached = installDom({}, { desktop: true });
  try {
    const side = createSide({});
    side.setDirectory({
      hosts: [HOSTS[0], { id: 'mac', name: 'MacBook', state: 'offline', askable: false },
        { id: 'cloud', name: 'Cloud box', state: 'cloud-stopped', askable: false }],
      channels: [], bots: [],
      unreached: [{ hostId: 'mac', state: 'offline' }, { hostId: 'cloud', state: 'cloud-stopped' }],
    });
    side.setFace('chats');
    side.render([], { statuses: [], threads: [] });
    const root = unreached.els.get('groups');
    const lineOf = (hostId) => find(root, (n) => n.dataset.host === hostId);
    t.ok('絞り込みの外の、届かないホストは 1 行に出さない', !lineOf('mac'));
    t.ok('止まっているクラウドホストは、絞り込みの外でも常に知らせる', Boolean(lineOf('cloud')) && lineOf('cloud').textContent.includes('Cloud box'));
  } finally {
    unreached.restore();
  }
}
