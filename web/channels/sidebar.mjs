// 脇の bot の面（docs/specs/host.md）。脇の 2 か所を描き、Bots の行に要るものを渡す:
//   Bots（bot の面の木。行は web/side.mjs の botSection）… 状態（作業中・あなた待ち）・右クリックのメニュー・選ばれた行を setDirectory で渡す
//   ルーティン（木の一番上の畳める見出し）… 次に動く時刻の近い順に全部を 1 行ずつ（件数では絞らない）。一時停止中は薄く、直近の失敗は「✕ 失敗」。
//                                       畳んだ間は見出しに走っている弧と失敗の件数。押すと編集のシート（routine-sheet.mjs）、＋で新規
//   チャンネルの作成欄 … web/side.mjs のチャンネル一覧の中に入る（channels.create）
// ルーティンとチャンネルの作成欄は #channelsSide に置き、絞り込んでいないとき channelExtras が #groups へ入れる。
// 検索は Chats と同じ欄（#q）で両方を横断する（side.connectChannels。結果の行に「Chats」「#チャンネル」）。
// 読むのは channels.list・bots.list・channels.search・routines.list（routine-store.mjs）、更新は出来事 channelsChanged・channelPost・channelRead・channelThread・botsChanged・routinesChanged。
// 開く操作は Channels の公開口へ渡す。
import { notify } from '../file-actions.mjs';
import { HOST_READY, hostAccessLost } from '../host-connection.mjs';
import { replyIcon, gearIcon, trashIcon } from '../icons.mjs';
import { personFace, loadErrorRow } from '../generated/react.mjs';
import { el, icon } from '../dom.mjs';
import { sideAddRow, sideDisclosure } from '../side.mjs';
import { t } from '../i18n.mjs';
import { runMark } from '../arc.mjs';
import { botState, tabDots, channelNameRows, postRows, showDetail, selectedRow, onHost, withRowCounts } from './side-model.mjs';
import { botFromDm, shownBot } from './plain-bot.mjs';
import { rowUnread } from './feed-others.mjs';
import { getRoutineStore, reloadWorkspaceRoutines, routineHostUnavailable } from './routine-store.mjs';
import { sortForSide, lastFailed } from './routine-model.mjs';
import { whenText, stateText } from './routine-entry.mjs';
import { mergeHostScoped } from '../host-scoped-merge.mjs';
import { storedDefinition, storedDirectory, storedRoutines } from '../items/screen.mjs';
import { channelHosts, creationGate } from '../workspace-hosts.mjs';
import { requestBotAccess } from '../bot-enablement.mjs';
import { currentWorkspaceId, currentWorkspaceReady, onCurrentWorkspace } from '../current-workspace.mjs';
import { switchHostWaitMs } from '../workspace-switch-gate.mjs';
import { creationDefaults } from '../new-item-defaults.mjs';
import { hasNoOwnHost, hostOrOwn, hostOrOwnOrNull, isHostId, isOwnHost, ownHostIdOrNull } from '../host-ref.mjs';

const ICONS = {
  clock: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17zM12 7.5V12l3 2',
  plus: 'M12 5v14M5 12h14',
};
const RELOAD_WAIT_MS = 150;     // 出来事が続けて来たら 1 回にまとめて読み直す（作業中の投稿は 1 秒に 1 回届く）
const ROUTINES_OPEN_KEY = 'pleiad-side-routines-open';   // ルーティンの見出しを開いているか（'1'。既定は畳む）

const message = (e) => String(e?.message ?? e ?? '');

/** 小さなボタンの作りはここ 1 か所に寄せる（ボタンの生成を増やさない。U-4-3） */
function sideButton(cls, { title = '', iconPath = '', onClick } = {}) {
  const button = el('button', cls);
  button.type = 'button';
  button.tabIndex = -1;
  if (title) { button.title = title; button.setAttribute('aria-label', title); }
  if (iconPath) button.append(icon(iconPath));
  if (onClick) button.addEventListener('click', onClick);
  return button;
}

/**
 * @param {object} host  web/channels/index.mjs の host
 * @param {() => { tab: string, setDot(name: string, kind: string|null): void }} getTabs  脇のタブ（部品を並べた後に作られるので関数で受ける）
 */
export function createSidebar(host, getTabs, renderError = loadErrorRow) {
  const panel = document.getElementById('channelsSide');
  if (!panel) return {};
  const side = host.side;
  const S = {
    channels: [],            // channels.list（unread・mentions 付き）。全ホストの行を 1 つにまとめ、hostId と hosts を付ける
    bots: [],                // bots.list（同じく hostId 付き。色は保存した値のまま）
    unreached: [],           // 届かなかったホスト（絞り込みの候補に状態を添える）
    hosts: [],               // 一覧に混ぜているホスト（web/sidebar-search.mjs の行）
    loaded: false,           // 一度でも読めた
    stale: true,             // 読み直しが要る（接続の前に読もうとして失敗した・出来事が来た）
    view: null,              // メインに出している面（show の view）。帯の選ばれた bot
    creating: false,         // チャンネルの名前の欄を出している
    createHost: null,        // チャンネルを作るホスト（HostId。startCreate が決め、人には聞かない）
    createError: '',
    routinesOpen: false,     // ルーティンの見出しを開いている
  };
  try { S.routinesOpen = localStorage.getItem(ROUTINES_OPEN_KEY) === '1'; } catch { /* 覚えていなければ畳む */ }
  const secs = Object.fromEntries(['channels', 'routines'].map((k) => [k, panel.querySelector(`.cs-sec[data-sec="${k}"]`)]));

  const navigate = detail => host.navigate(detail);
  // 行の hostId。自分のホストの行は hostId を持たないので自分の ID に直す（自分の ID が分からないうちは null。描画の経路で落とさない）
  const rowAt = (row) => hostOrOwnOrNull(row?.hostId);
  const isOwnRow = (row) => isOwnHost(rowAt(row));
  const openRoutine = detail => host.openRoutine(detail);
  const newRoutine = () => {
    const at = routineTarget();
    if (!at) return;
    if (routineHostUnavailable(host, at)) return;
    const detail = isOwnHost(at) && !currentWorkspaceId() ? {} : { hostId: at };
    if (S.view?.kind === 'channel' && hostOfView(S.view) === at) detail.channelId = S.view.id;
    openRoutine(detail);
  };

  // ---------------------------------------------------------------- ホストをまたいだ一覧（U-4-3）
  // 一覧は各ホストの servers が持つ。ここは各ホストの答えを集め、web/host-scoped-merge.mjs で 1 つにまとめる。
  // 読み込みはホストごとに分ける（host.invokeBase は今のホストだけ。web/channels/index.mjs）
  const HOST_WAIT_MS = 8000;
  const invokeBase = (op, args = {}) => (host.invokeBase ?? host.invoke)(op, args);
  const invokeAt = (hostId, op, args = {}, extra = {}) => (host.invokeOn
    ? host.invokeOn(hostId, op, args, extra)
    : hostId && !isOwnHost(hostId) ? host.hostConnections.hostConnection(hostId).request(op, args) : invokeBase(op, args, extra));
  const hostList = () => {
    const rows = channelHosts(host);
    return host.items?.localOnly?.() ? rows.filter(h => isOwnHost(h.id)) : rows;
  };
  const answersByHost = new Map();
  const pageLimit = () => {
    const height = side?.channelHeight?.() ?? 720;
    return height ? Math.min(100, Math.ceil(height / (globalThis.innerWidth < 700 ? 52 : 36)) + 2) : 0;
  };
  const reads = new Map();
  function readChannels(at, args) {
    const key = JSON.stringify([currentWorkspaceId(), at, args]);
    if (!reads.has(key)) {
      const read = Promise.resolve(invokeAt(at, 'channels.list', args)).finally(() => reads.delete(key));
      reads.set(key, read);
    }
    return reads.get(key);
  }
  // ワークスペースを替えたら全体を捨てる。取得中の行も共有し、解決済みなら描画中に名前を渡す。
  const lookups = new Map();
  function cached(at, id) {
    return S.channels.find(c => c.id === id && onHost(c, at)) ?? lookups.get(at)?.get(id)?.row;
  }
  async function lookup(at, id) {
    const known = cached(at, id);
    if (known || !id) return known;
    if (!lookups.has(at)) lookups.set(at, new Map());
    const rows = lookups.get(at);
    if (rows.has(id)) return rows.get(id).pending;
    const entry = { row: null };
    rows.set(id, entry);
    const workspace = currentWorkspaceId();
    entry.pending = invokeAt(at, 'channels.list', { channelId: id, metadataOnly: true }).then(page => {
      if (disposed || workspace !== currentWorkspaceId() || lookups.get(at)?.get(id) !== entry) return;
      entry.row = page?.channels?.find(c => c.id === id) ?? null;
      return entry.row;
    }).catch(() => { if (rows.get(id) === entry) rows.delete(id); });
    return entry.pending;
  }
  async function extend(answer, first = false, force = false) {
    const after = answer?.next;
    if (after == null || (first && after)) return;
    if (answer.paging) return answer.paging;
    const size = pageLimit() || (force ? 2 : 0);
    const limit = after ? Math.ceil(size / 3) : size;
    if (!limit) return;
    const paging = (async () => {
      try {
        const page = await readChannels(answer.hostId, { sidebar: true, limit, ...(after && { after }) });
        if (disposed || answersByHost.get(answer.hostId) !== answer || !page?.channels) return;
        const rows = new Map(answer.channels.map(c => [c.id, c]));
        for (const c of page.channels) rows.set(c.id, c);
        answer.channels = [...rows.values()];
        answer.next = page.next && page.next !== after ? page.next : null;
        answer.attention = page.attention;
        publishDirectory();
      } catch { /* 次のスクロールで再試行 */ }
    })();
    answer.paging = paging;
    try { await paging; }
    finally { answer.paging = null; }
    return paging;
  }
  function more(first = false) {
    for (const answer of answersByHost.values()) void extend(answer, first);
  }
  const disconnectMore = side?.onMoreChannels?.(more);
  async function updateChannel(at, channelId) {
    const answer = answersByHost.get(at);
    if (!answer?.channels || !channelId) return;
    const page = await readChannels(at, { channelId }).catch(() => null);
    if (disposed || answersByHost.get(at) !== answer || !page?.channels) return;
    const row = page.channels.find(c => c.id === channelId);
    // 既読で変わった 1 件の差だけを、一覧の外を含む合計に反映する。
    const totals = answer.attention;
    if (row && !row.archivedAt && totals?.byChannel) {
      const [unread, mentions, threads] = totals.byChannel[channelId] ?? [0, 0, 0];
      if (row.unread || row.mentions) totals.byChannel[channelId] = [row.unread, row.mentions, row.unreadThreads];
      else delete totals.byChannel[channelId];
      totals[row.home ? 'home' : row.kind] += row.unread - unread;
      totals.mentions += row.mentions - mentions;
      if (row.kind === 'dm') totals.dmUnread[channelId] = row.unread;
      if (row.home) totals.homeUnread = row.homeUnread;
      else {
        totals.unread += row.unread - unread;
        totals.unreadThreads += row.unreadThreads - threads;
      }
    }
    if (row) answer.channels = answer.channels.map(c => c.id === channelId ? row : c);
    publishDirectory();
  }
  const watched = new Map();
  const pending = new Map();
  let generation = 0;
  const signature = rows => JSON.stringify(rows.map(h => [h.id, h.state, h.askable]));

  function forget(id) {
    lookups.delete(id);
    answersByHost.delete(id);
    pending.delete(id);
    watched.get(id)?.off();
    watched.delete(id);
  }

  function hostsChanged() {
    const hosts = hostList();
    if (signature(hosts) === signature(S.hosts)) {
      // 名前だけなら一覧を取り直さず、絞り込みの候補を更新する。
      if (hosts.some((h, i) => h.name !== S.hosts[i].name)) {
        S.hosts = hosts;
        paint();
      }
      return;
    }
    // 古い返事を無効にする。別のホストのタイムアウトを待たずに読み直す。
    generation++;
    loading = null;
    // 読み直すのは変わったホストだけ。1 台がつなぎ直すたびに、ほかのホスト（止まっているクラウド）まで読まない
    for (const h of hosts) {
      const before = S.hosts.find(row => row.id === h.id);
      if (!before || before.state !== h.state || before.askable !== h.askable) reloadHosts.add(h.id);
    }
    for (const h of S.hosts) {
      const next = hosts.find(row => row.id === h.id);
      if (!next) forget(h.id);
      else {
        if (next.state !== h.state) { pending.delete(h.id); lookups.delete(h.id); }
        if (hostAccessLost(next.state)) answersByHost.delete(h.id);
      }
    }
    if (S.creating && !hosts.some(h => h.id === S.createHost)) {
      const cloud = host.plusHost?.status?.host;
      if (S.createHost?.startsWith('cloud:') && cloud?.kind === 'cloud' && isOwnHost(cloud.id)
          && hosts.some(h => h.id === cloud.id)) S.createHost = cloud.id;
      else S.creating = false;
    }
    S.hosts = hosts;
    publishDirectory();
    const wanted = reloadAll ? undefined : [...reloadHosts];
    reloadHosts.clear();
    void load(wanted);
  }

  function watch(h) {
    if (!host.hostConnections || h.id.startsWith('cloud:') || (!isOwnHost(h.id) && !h.askable && h.state !== 'cloud-stopped')) return;
    const connection = host.hostConnections.hostConnection(h.id);
    if (!connection?.onState || watched.get(h.id)?.connection === connection) return;
    watched.get(h.id)?.off();
    const off = connection.onState(hostsChanged);
    watched.set(h.id, { connection, off });
  }

  const offPlusHosts = host.plusHost?.subscribeHosts?.(() => hostsChanged()) ?? null;
  // ワークスペースを切り替えている間（web/workspace-switch-gate.mjs）は、遅いホストを短い待ちで切り上げて、先に出す。切り上げたホストの行は、
  // 覆いが外れた後の読み直し（cutShort）で後から足す
  let cutShort = false;
  const withTimeout = (promise) => {
    let timer = 0;
    const switching = switchHostWaitMs();
    return Promise.race([
      promise.finally(() => clearTimeout(timer)),
      new Promise((_, reject) => {
        timer = setTimeout(() => { if (switching !== null) cutShort = true; reject(new Error('timeout')); }, switching ?? HOST_WAIT_MS);
      }),
    ]);
  };
  /** 1 ホストの一覧。届かない・つながっていないホストは読みに行かず「届かなかった」にする */
  async function fetchHost(h) {
    const state = h.state === 'ready' ? 'error' : h.state;
    if (host.plusHost?.status?.freshCloud && h.id === host.plusHost.status.host?.id) {
      return { hostId: h.id, channels: [], candidates: [], bots: [] };
    }
    if (h.id.startsWith('cloud:')) return { hostId: h.id, unreached: { state } };
    if (h.state !== 'ready' && h.state !== 'cloud-stopped') return { hostId: h.id, unreached: { state } };
    try {
      const limit = pageLimit();
      const reading = Promise.all([
        readChannels(h.id, { sidebar: true, ...(limit ? { limit } : { summaryOnly: true }) }),
        invokeAt(h.id, 'bots.list', {}).catch(error => {
          if (error?.code === 'bots-unavailable') return { unavailable: true };
          if (error?.code === 'SESSION_NOT_FOUND') return null;
          throw error;
        }),
        invokeAt(h.id, 'channels.direct', {}).catch(() => null),
      ]);
      // 止まっているクラウドの読み取りは待ちの上限より長いことがある。遅れて届いたら、そのホストを出し直す
      let waited = false;
      if (h.state === 'cloud-stopped') reading.then(() => { if (waited) reloadSoon(h.id); }, () => {});
      const [c, b, direct] = await withTimeout(reading).finally(() => { waited = true; });
      return {
        hostId: h.id,
        ...(h.state === 'cloud-stopped' ? { stopped: true } : {}),
        ...(b?.unavailable ? { partial: true, unreached: { state: 'error' } } : {}),
        channels: c?.channels ?? [], next: c?.next, attention: c?.attention, candidates: direct?.candidates ?? [],
        bots: b?.bots ?? (c?.channels ?? []).filter(ch => ch.kind === 'dm' && ch.botId).map(botFromDm),
      };
    } catch (error) {
      return { hostId: h.id, unreached: { state: error?.state ?? state } };
    }
  }
  const channelForm = secs.channels;
  if (channelForm) channelForm.startCreate = startCreate;

  // ---------------------------------------------------------------- ルーティンの見出し（一時チャット・チャンネルと同じ畳める見出し。木の treeitem）
  const rt = {};
  if (secs.routines) {
    const sec = secs.routines;
    sec.replaceChildren();
    sec.className = 'cs-sec grp side-list cs-rt';
    sec.setAttribute('role', 'none');
    const head = el('div', 'grp-head side-list-head');
    head.id = 'csRoutinesHead';
    head.dataset.key = 'c:routines';
    head.setAttribute('role', 'treeitem');
    head.setAttribute('aria-level', '1');
    head.treeOpen = () => setRoutinesOpen(!S.routinesOpen);
    head.treeExpand = (open) => setRoutinesOpen(open);
    const name = el('span', 'grp-name', t('channels:side.sections.routines'));
    head.addEventListener('click', head.treeOpen);
    const marks = el('span', 'cs-rt-marks');
    const add = sideButton('btn btn-icon grp-add cs-add', { title: t('channels:routines.new'), iconPath: ICONS.plus, onClick: (e) => { e.stopPropagation(); newRoutine(); } });
    head.append(sideDisclosure(icon(ICONS.clock)), name, marks, add);
    const rows = el('div', 'rows side-list-rows');
    rows.setAttribute('role', 'group');
    sec.append(head, rows);
    Object.assign(rt, { sec, head, marks, rows, add });
  }
  function setRoutinesOpen(open) {
    if (S.routinesOpen === open) return;
    S.routinesOpen = open;
    try { localStorage.setItem(ROUTINES_OPEN_KEY, open ? '1' : '0'); } catch { /* 覚えられなくても開閉はする */ }
    paintRoutines();
    side?.refreshChannelExtras();
  }

  // 検索欄は両方を探す
  const q = document.getElementById('q');
  if (q) { q.placeholder = t('channels:side.searchPlaceholder'); q.setAttribute('aria-label', t('channels:side.searchPlaceholder')); }

  // ---------------------------------------------------------------- 読み込み
  let reloadTimer = 0, loading = null, disposed = false;
  /** 答えの無いホスト（止まっている・まだ読めていない）の、未読のスレッドの行。sig は中身が変わったかの印 */
  function awayUnread() {
    const answered = new Set([...answersByHost.values()].filter(a => !a.unreached || a.partial).map(a => a.hostId));
    const rows = (host.otherRows?.()?.channel() ?? []).filter(part => !answered.has(part.hostId)).flatMap(part => part.rows).filter(rowUnread);
    return { rows, sig: JSON.stringify(rows.map(r => [r.hostId, r.id, r.mentionAt > (r.readAt ?? 0)])) };
  }
  let awayCounts = { rows: [], sig: '[]' };
  function publishDirectory() {
    const answers = S.hosts.map(h => answersByHost.get(h.id)).filter(Boolean);
    // Firefox のリモート画面では navigator.language が文字列 "undefined" になることがあるため、Intl の既定の言語で並べる。
    const merged = host.items?.pending?.() ? { channels: [], bots: [] } : storedDirectory(host.items, mergeHostScoped(answers.map(a => (a.previous ? { ...a.previous, away: true } : a))),
      defaultHost);
    // 保存先のチャンネルと bot は、どのホストからも開ける。まだ作っていないクラウドの仮の行は ID を持たないので数えない
    const everywhere = host.items?.current() ? S.hosts.map(h => h.id).filter(isHostId) : [];
    if (everywhere.length) for (const row of [...merged.channels, ...merged.bots]) row.hosts = everywhere;
    awayCounts = awayUnread();
    S.channels = withRowCounts(merged.channels, awayCounts.rows);
    const hostKey = ({ hostId }) => hostId;
    S.direct = answers.filter(a => a.candidates?.length).sort((a, b) => hostKey(a).localeCompare(hostKey(b), 'en'))[0];
    S.bots = merged.bots.map(x => shownBot(x, t));
    S.unreached = answers.filter(a => a.unreached).map(a => ({ hostId: a.hostId, ...a.unreached }));
    useRoutineStores();
    paint();
  }

  // 読み直すホストの控え。reloadAll は全ホスト。出来事の発生元が分かるときだけ、そのホストを reloadHosts に足す
  // （止まっているクラウドは中身が変わらないので、ほかのホストの出来事のたびに読み直さない）
  let reloadAll = false;
  const reloadHosts = new Set();
  /** 出来事の hostId を、一覧の行の id に寄せる（channelHosts が行の id を決める）。分からなければ null（全ホスト） */
  function rowIdOf(hostId) {
    if (!hostId || typeof hostId !== 'string') return null;
    return hostList().some(h => h.id === hostId) ? hostId : null;
  }
  function want(hostId) {
    const id = rowIdOf(hostId);
    if (id === null) reloadAll = true;
    else reloadHosts.add(id);
  }
  /** 溜めた控えを取り出す。全ホストなら undefined */
  function takeWanted() {
    const ids = reloadAll || !reloadHosts.size ? undefined : [...reloadHosts];
    reloadAll = false;
    reloadHosts.clear();
    return ids;
  }
  /** hostId = 出来事の発生元。無い・知らないときは全ホストを読み直す */
  function reloadSoon(hostId) {
    if (disposed) return;
    S.stale = true;
    want(hostId);
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => load(takeWanted()), RELOAD_WAIT_MS);
  }
  /** hostIds を渡すと、そのホストだけ読み直す（前回の答えが全ホストにあるときだけ。無ければ全部）。省くと全ホスト */
  async function load(hostIds) {
    if (disposed) return;
    clearTimeout(reloadTimer);
    if (loading) {
      if (!S.stale && !hostIds) return loading;
      S.stale = true;
      if (hostIds) for (const id of hostIds) reloadHosts.add(id);
      else reloadAll = true;
      return loading;
    }
    if (!hostIds) { reloadAll = false; reloadHosts.clear(); }
    S.stale = false;
    const run = ++generation;
    const workspaceId = currentWorkspaceId();
    const current = () => !disposed && run === generation && currentWorkspaceId() === workspaceId;
    loading = (async () => {
      try {
        await host.workspaceHostsSettled?.();
        if (!current()) return;
        const hosts = hostList();
        for (const id of watched.keys()) if (!hosts.some(h => h.id === id)) forget(id);
        for (const id of answersByHost.keys()) if (!hosts.some(h => h.id === id)) forget(id);
        for (const h of hosts) watch(h);
        S.hosts = hostList();
        publishDirectory();
        // 一部だけ読むときは、指されたホストと、まだ答えの無い・読んでいる途中のホスト
        const only = hostIds && new Set([...hostIds,
          ...S.hosts.filter(h => !answersByHost.has(h.id) || pending.has(h.id)).map(h => h.id)]);
        await Promise.all(S.hosts.filter(h => !only || only.has(h.id)).map(async h => {
          // 別のホストの接続が変わっても、進行中の読み取りを重ねない。
          const request = pending.get(h.id) ?? fetchHost(h);
          pending.set(h.id, request);
          const answer = await request;
          if (pending.get(h.id) === request) pending.delete(h.id);
          if (!current()) return;
          const last = answersByHost.get(h.id);
          if (answer.unreached && !answer.partial && !hostAccessLost(answer.unreached.state) && last) {
            answer.previous = last.previous ?? last;
          }
          answersByHost.set(h.id, answer);
          if (answer.next === '') void extend(answer, true);
          publishDirectory();
        }));
        if (!current()) return;
        const answers = S.hosts.map(h => answersByHost.get(h.id));
        directoryLoaded(answers);
      } catch {
        if (current()) { S.stale = true; reloadAll = true; }
      } finally {
        if (current()) {
          loading = null;
          if (cutShort) { cutShort = false; reloadSoon(); }
        }
      }
    })();
    return loading;
  }

  function resetDirectory() {
    lookups.clear();
    generation++;
    loading = null;
    for (const id of watched.keys()) forget(id);
    pending.clear();
    answersByHost.clear();
    S.hosts = [];
    S.bots = [];
    S.channels = [];
    S.direct = null;
    S.unreached = [];
    S.loaded = false;
    S.creating = false;
    useRoutineStores();
    paint();
    S.stale = true;
    if (currentWorkspaceReady()) load();
  }
  const offWorkspaceReady = onCurrentWorkspace(resetDirectory);

  function directoryLoaded(answers) {
    S.loaded = !host.items?.pending?.() && (Boolean(host.items?.current()) || answers.some(a => !a.unreached || a.partial));
    if (S.loaded && wantDefault && getTabs?.()?.tab === 'channels' && !S.view) void openDefault({ onDestination: typeof wantDefault === 'function' ? wantDefault : undefined });
  }
  let source = host.items?.current();
  const offItems = host.items?.onChange(() => {
    if (source !== host.items.current()) {
      source = host.items.current();
      resetDirectory();
    }
    publishDirectory();
    directoryLoaded([...answersByHost.values()]);
  });

  // ---------------------------------------------------------------- 描画
  function live(b) {
    const at = rowAt(b);
    const activity = isOwnRow(b) ? host.state : host.activityForHost?.(at);
    const sessions = isOwnRow(b) ? host.state?.sessions : host.otherRows?.()?.botSessions?.(at);
    return { sessions, runningIds: activity?.runningIds, waitingIds: activity?.waitingIds,
      homeChannels: new Set(S.channels.filter(c => c.home && onHost(c, at)).map(c => c.id)) };
  }

  function paint() {
    paintCreate();
    paintRoutines();
    paintBots();
    paintDots();
  }

  // ---- Bots（bot の面の木の行は web/side.mjs の botSection が描く。ここは状態・メニュー・選ばれた行を渡す）
  // 組み込みの bot（bot なし）は出さない
  function choosePeer(anchor) {
    const { candidates, hostId } = S.direct;
    const r = anchor.getBoundingClientRect();
    (host.showSidebarMenu ?? host.showMenu)?.(r.left, r.bottom + 4, candidates.map(({ uid, name }) => ({
      label: name || uid,
      onClick: async () => {
        try {
          const existing = S.channels.find(c => onHost(c, hostId) && c.kind === 'direct' && c.peerUid === uid);
          const channel = existing ?? await invokeAt(hostId, 'channels.direct', { uid });
          navigate(viewAt(existing ?? { hostId }, { kind: 'channel', id: channel.id }));
          reloadSoon();
        } catch (err) { host.notify?.(message(err)); }
      },
    })), t('channels:side.newDirect'));
  }

  function paintBots() {
    side?.setDirectory?.({
      pending: host.items?.pending?.(), choosePeer: S.direct ? choosePeer : null, personFace,
      lookupChannel: lookup, cachedChannel: cached,
      attention: [...answersByHost.values()].filter(a => a.attention).map(a => ({ ...a.attention, hostId: a.hostId })),
      channels: S.channels, bots: S.bots, hosts: S.hosts, unreached: S.unreached,
      stateOf: (b) => botState(b, live(b)), botMenu, selected: selectedRow(S.view, S.bots),
    });
  }

  const rowHost = (b) => b.hostId && !isOwnHost(b.hostId) ? b.hostId : null;
  const viewAt = (b, detail) => ({ ...detail, ...(rowHost(b) ? { hostId: rowHost(b) } : {}) });

  function botMenu(b, x, y, opener, options) {
    const connected = !S.unreached.some(u => u.hostId === rowAt(b)) && !host.blockedHost?.(rowAt(b));
    (host.showSidebarMenu ?? host.showMenu)?.(x, y, [
      ...(b.dmChannelId ? [{ label: t('channels:side.openDm'), icon: replyIcon, onClick: () => navigate(viewAt(b, { kind: 'channel', id: b.dmChannelId })) }] : []),
      // 「bot の設定」は bot のページを開く（DM にはメモ・通知の設定が無い）。削除は行と同じホストで開く。
      ...(!b.dmOnly ? [{ label: t('channels:side.openBot'), icon: gearIcon, onClick: () => navigate(viewAt(b, { kind: 'bot', id: b.id })) }] : []),
      ...(!b.dmOnly && connected && !b.plain && !b.readOnly ? [{ sep: true }, { label: t('channels:botDelete.menu'), icon: trashIcon, danger: true, onClick: () => host.deleteBot(b, opener) }] : []),
    ], b.name, options);
  }

  // ---- ルーティン
  // 次に動く時刻の近い順に全部（件数では絞らない）。1 件 1 行: 名前と、右に「✕ 失敗」・走っている弧・時刻（一時停止は「一時停止」で薄く）。
  // #チャンネルは title と読み上げに入れる
  function hostOfView(view) { return hostOrOwnOrNull(view?.hostId); }
  const routineStores = new Map();
  const routineTarget = () => {
    const id = currentWorkspaceId() ? host.defaultHost?.() : hostOfView(S.view);
    return isHostId(id) ? id : null;
  };
  function useRoutineStores() {
    const ids = currentWorkspaceId()
      ? hostList().filter(h => h.askable || (h.state === 'cloud-stopped' && !h.id.startsWith('cloud:'))).map(h => h.id)
      : [hostOfView(S.view)].filter(Boolean);
    for (const [id, entry] of routineStores) {
      if (ids.includes(id)) continue;
      entry.off();
      routineStores.delete(id);
    }
    for (const id of ids) {
      if (routineStores.has(id)) continue;
      const store = getRoutineStore(host, id);
      const off = store.subscribe(() => {
        paintRoutines();
        side?.refreshChannelExtras();
      });
      routineStores.set(id, { store, off });
    }
  }
  useRoutineStores();
  function paintRoutines() {
    if (!rt.sec) return;
    // 組織でも画面の写しは 1 つ。ホストが答えたらそちらに戻す。
    const stores = [...routineStores.values()].map(({ store }) => store);
    const live = stores.filter(store => store.loaded && !store.fromPlace);
    const sources = live.length ? live : stores.filter(store => store.fromPlace).slice(0, 1);
    // ホストのない組織では、書き込みが一度もなく写しが有効にならない場合も読み終えたら 0 件。
    const placeOnly = !stores.length && Boolean(currentWorkspaceId());
    const pending = placeOnly && host.items?.pending?.();
    const all = sortForSide(placeOnly
      ? storedRoutines(host.items, null) ?? []
      : sources.flatMap(store => store.list().map(r => ({ ...r, hostId: store.hostId }))));
    const target = routineTarget();
    const open = S.routinesOpen;
    const unavailableReason = target ? routineHostUnavailable(host, target) : t('channels:side.loading');
    const unavailable = Boolean(unavailableReason);
    if (rt.add) {
      rt.add.disabled = unavailable;
      rt.add.title = unavailableReason || t('channels:routines.new');
      rt.add.setAttribute('aria-label', rt.add.title);
    }
    rt.sec.classList.toggle('collapsed', !open);
    rt.head.setAttribute('aria-expanded', String(open));
    const running = all.some((r) => r.last?.state === 'working');
    const fails = all.filter(lastFailed).length;
    const marks = [];
    if (!open && running) marks.push(runMark(t('sidebar.somethingRunning')));
    if (!open && fails) {
      const x = el('span', 'cs-rt-fails', t('channels:side.routinesFailed', { count: fails }));
      x.setAttribute('role', 'img');
      x.setAttribute('aria-label', t('channels:side.routinesFailed', { count: fails }));
      x.title = t('channels:side.routinesFailed', { count: fails });
      marks.push(x);
    }
    rt.marks.replaceChildren(...marks);
    rt.head.setAttribute('aria-label', [t('channels:side.sections.routines'), ...marks.map((m) => m.getAttribute('aria-label') || m.title)].filter(Boolean).join(', '));

    const active = rt.rows.querySelector('.is-active')?.dataset.key;
    const nodes = all.map((r) => {
      const at = r.hostId;
      const detail = isOwnHost(at) ? {} : { hostId: at };
      const unavailableReason = placeOnly ? t('channels:bot.hostUnavailable')
        : routineStores.get(at)?.store.snapshotReason(r.id) || routineHostUnavailable(host, at);
      const unavailable = Boolean(unavailableReason);
      const where = cached(at, r.channelId)?.name;
      const working = r.last?.state === 'working';
      const failed = lastFailed(r);
      const when = r.paused ? t('channels:routines.paused') : whenText(r.nextAt);
      const said = [r.name, where ? `#${where}` : '', working ? stateText('working') : '', failed ? stateText('failed') : '', when].filter(Boolean).join(', ');
      const row = el('div', 'row one cs-row');
      row.id = `cs-rt-${at}-${r.id}`;
      row.dataset.kind = 'routine';
      row.dataset.id = r.id;
      row.dataset.key = `rt:${at}:${r.id}`;
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-level', '2');
      if (!where && !unavailable && r.channelId) void lookup(at, r.channelId).then(c => {
        if (!c) return;
        row.title = '#' + c.name;
        row.setAttribute('aria-label', said + ', ' + row.title);
      });
      row.setAttribute('aria-label', said);
      row.title = unavailable ? unavailableReason : where ? `#${where}` : '';
      row.setAttribute('aria-disabled', unavailable ? 'true' : 'false');
      row.classList.toggle('paused', Boolean(r.paused));
      row.classList.toggle('is-disabled', unavailable);
      if (row.dataset.key === active) row.classList.add('is-active');
      row.append(el('span', 'row-t', r.name));
      if (working) { const m = runMark(stateText('working')); m.setAttribute('aria-hidden', 'true'); row.append(m); }
      if (failed) row.append(el('span', 'cs-rt-fail', stateText('failed')));
      else if (!working) row.append(el('span', 'row-when', when));
      row.treeOpen = () => { if (!unavailable) openRoutine({ routineId: r.id, ...detail }); };
      row.treeMenu = (x, y) => { if (!unavailable) routineMenu(r, x, y); };
      row.addEventListener('click', () => { if (!unavailable) openRoutine({ routineId: r.id, ...detail }); });
      row.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!unavailable) routineMenu(r, e.clientX, e.clientY); });
      return row;
    });
    if (!nodes.length) {
      if (pending === 'down' || (stores.some(store => store.failed) && !sources.length)) {
        nodes.push(renderError({
          className: 'empty cs-empty',
          message: t('ui:settings.plus.loadFailed'),
          retryLabel: t('channels:feed.retry'),
          retry: () => {
            if (placeOnly) return host.items.retry();
            for (const store of stores) if (store.failed) void store.refresh();
          },
        }));
      } else {
        const loaded = placeOnly ? !pending && host.items?.settled?.() !== false : sources.length;
        nodes.push(el('div', 'empty cs-empty', loaded ? t('channels:side.routinesEmpty') : t('channels:side.loading')));
      }
    }
    const addRow = sideAddRow('routine', t('channels:side.addRoutine'), newRoutine);
    if (unavailable) {
      addRow.classList.add('is-disabled');
      addRow.title = unavailableReason;
      addRow.setAttribute('aria-disabled', 'true');
    }
    rt.rows.replaceChildren(...nodes, addRow);
  }

  function routineMenu(r, x, y) {
    const routineHostId = r.hostId;
    const routineStore = routineStores.get(routineHostId).store;
    const detail = isOwnHost(routineHostId) ? {} : { hostId: routineHostId };
    host.showMenu?.(x, y, [
      { label: t('channels:routines.edit'), onClick: () => openRoutine({ routineId: r.id, ...detail }) },
      { label: t('channels:routines.openChannel'), onClick: () => navigate({ kind: 'channel', id: r.channelId, ...detail }) },
      { label: r.paused ? t('channels:routines.state.resume') : t('channels:routines.state.pause'),
        onClick: () => invokeAt(routineHostId, r.paused ? 'routines.resume' : 'routines.pause', { routineId: r.id }).then((res) => routineStore.put({ ...r, ...res }))
          .catch(error => notify(t('channels:routines.saveFailed', { error: error.message }))) },
    ], r.name);
  }

  // ---------------------------------------------------------------- チャンネルを作る（＋ → その場の名前の欄）
  let createOpener;
  let deferredEnablement;
  async function startCreate(anchor, reveal) {
    const fromTree = document.activeElement?.id === 'groups';
    const wait = creationGate(host.hostConnections, host.plusHost?.status, host.defaultHost?.() ?? ownHostIdOrNull());
    if (wait === 'blocked') return;
    deferredEnablement = wait === 'wait';
    if (currentWorkspaceId()) {
      if (!host.defaultHost?.()) return;
      S.hosts = hostList();
    } else if (!deferredEnablement && host.botEnablement && !await host.botEnablement.request(anchor)) return;
    const openerId = fromTree ? 'groups' : anchor.id;
    createOpener = () => document.getElementById(openerId)?.focus();
    reveal();
    S.creating = true;
    // 組織の既定はクラウド。個人だけ脇の絞り込みを引き継ぐ。
    const wanted = creationDefaults({ host: side?.filteredHost ?? null },
      { defaultHost: host.defaultHost?.() ?? ownHostIdOrNull(), blockedHost: (id) => Boolean(host.blockedHost?.(id)) }, 'channel').hostId;
    S.createHost = currentWorkspaceId() || (deferredEnablement && wanted === host.defaultHost?.()) || S.hosts.some(h => h.id === wanted && h.askable !== false)
      ? wanted : ownHostIdOrNull();
    // 保存先のチャンネルはホストに属さず、人はホストを選ばない。個人では、決めた先がつながっていなければ
    // つながっているホストに頼む（止まっているクラウドは、ほかに無い時だけ起こす）
    if (!currentWorkspaceId() && host.items?.current()) {
      const ready = channelHosts(host, 'create').filter(h => h.askable && h.state === HOST_READY);
      if (ready.length && !ready.some(h => h.id === S.createHost)) S.createHost = ready[0].id;
    }
    S.createError = '';
    paintCreate();
    channelForm.querySelector('.cs-new input')?.focus();
  }
  function endCreate() {
    S.creating = false;
    S.createError = '';
    S.createDraft = '';
    paintCreate();
  }
  function paintCreate() {
    if (!channelForm) return;
    // 打っている途中に描き直さない（出来事で paint が呼ばれても、欄はそのまま）
    const shown = channelForm.querySelector('.cs-new');
    if (S.creating && shown && shown.dataset.err === S.createError) return;
    channelForm.replaceChildren(...(S.creating ? [createField()] : []));
  }
  function createField() {
    const wrap = el('div', 'cs-new');
    wrap.dataset.err = S.createError;
    const line = el('label', 'cs-new-line');
    const hash = el('span', 'hash', '#');
    hash.setAttribute('aria-hidden', 'true');
    const input = el('input', 'cs-new-input');
    input.type = 'text';
    input.maxLength = 60;
    input.placeholder = t('channels:side.newChannelPlaceholder');
    input.setAttribute('aria-label', t('channels:side.newChannel'));
    input.autocomplete = 'off';
    input.spellcheck = false;
    // 打った名前は覚えておき、描き直し（絞り込みを掛けて外すなど）でも戻す
    input.value = S.createDraft ?? '';
    input.addEventListener('input', () => { S.createDraft = input.value; });
    line.append(hash, input);
    wrap.append(line);
    if (S.createError) {
      const err = el('div', 'cs-new-err', S.createError);
      err.id = 'csNewErr';
      err.setAttribute('role', 'alert');
      input.setAttribute('aria-describedby', err.id);
      wrap.append(err);
    }
    let busy = false;
    input.addEventListener('keydown', async (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;   // 修飾キー付きはアプリの近道（Ctrl+Shift+O・Ctrl+B・Ctrl+Shift+F）へ通す
      e.stopPropagation();   // 木（#groups）の文字での移動・Enter に渡さない
      if (e.key === 'Escape') { e.preventDefault(); endCreate(); createOpener?.(); return; }
      if (e.key !== 'Enter' || busy) return;
      e.preventDefault();
      const name = input.value.trim().replace(/^#+/, '').trim();
      if (!name) { endCreate(); return; }
      busy = true;
      try {
        const selected = S.createHost;
        let at = selected;
        const workspaceId = currentWorkspaceId();
        if (workspaceId || deferredEnablement || creationGate(host.hostConnections, host.plusHost?.status, at)) {
          if (!channelHosts(host, 'create').some(h => h.id === at && h.askable)) throw new Error(t('channels:bot.hostUnavailable'));
          at = await requestBotAccess(host, selected, input);
          if (!at) return;
        }
        if (!S.creating || workspaceId !== currentWorkspaceId() || (selected !== S.createHost && at !== S.createHost)) return;
        if (host.blockedHost?.(at)) throw new Error(t('channels:bot.hostUnavailable'));
        const channel = await invokeAt(at, 'channels.create', { name });
        S.creating = false;
        S.createError = '';
        S.createDraft = '';
        S.channels = [...S.channels.filter((c) => c.id !== channel.id), { ...channel, hostId: at, unread: 0, mentions: 0 }];
        side?.setDirectory?.({ channels: S.channels, bots: S.bots });   // 木にすぐ出す（読み直しを待たない）
        paintCreate();
        navigate({ kind: 'channel', id: channel.id, ...(!isOwnHost(at) ? { hostId: at } : {}) });
        reloadSoon();
      } catch (err) {
        S.createError = message(err);
        paintCreate();
        const again = channelForm.querySelector('.cs-new input');
        if (again) { again.value = input.value; again.focus(); }
      } finally {
        busy = false;
      }
    });
    // 空のまま離れたら畳む（打った名前があれば残す）
    input.addEventListener('blur', () => {
      setTimeout(() => {
        if (S.creating && !input.value.trim() && document.activeElement !== input) endCreate();
      }, 0);
    });
    return wrap;
  }

  // ---------------------------------------------------------------- タブの点
  function paintDots() {
    const tabs = getTabs?.();
    if (!tabs) return;
    // レールの点は、絞り込んで見えているホストの分だけ数える（U-4-3）
    const pass = (row) => side?.placePass?.(row) ?? true;
    const chats = side?.attention?.() ?? {};
    const dots = tabDots({
      channels: [...S.channels.filter(pass), ...[...answersByHost.values()].filter(a => a.attention && pass(a)).map(a => a.attention)],
      botStates: S.bots.filter(pass).map((b) => botState(b, live(b))),
      chats, channelThreadsUnread: chats.channelThreadsUnread,
    });
    tabs.setDot('chats', dots.chats);
    tabs.setDot('channels', dots.channels);
  }

  // ---------------------------------------------------------------- 検索の横断（web/side.mjs）
  const whoOf = (author) => {
    if (author?.kind === 'human') return t('sidebar.search.who.user');
    if (author?.kind === 'bot') return S.bots.find((b) => b.id === author.botId)?.name ?? '';
    if (author?.kind === 'agent') return t('sidebar.search.who.assistant');
    return '';
  };
  const disconnectSearch = side?.connectChannels?.({
    // 名前の一致は全ホストのチャンネルから。ほかのホストの行は id にホストを付け、開くときに hostId を添える
    matchNames: (terms) => {
      return S.channels.filter(row => side?.placePass?.(row) ?? true).flatMap((channel) => {
        const at = rowAt(channel);
        const rows = channelNameRows([channel], terms);
        return isOwnHost(at) ? rows : rows.map((row) => ({ ...row, id: `${at}:${row.id}`, hostId: at }));
      });
    },
    async searchNames(query, terms) {
      const pages = await Promise.all([...answersByHost.values()].map(async a => {
        const at = a.hostId;
        if (a.next == null || (side?.hostPass && !side.hostPass(at))) return [];
        const page = await readChannels(at, { query: query.slice(0, 200), choices: true, limit: 50 }).catch(() => null);
        const rows = channelNameRows(page?.channels ?? [], terms);
        return isOwnHost(at) ? rows : rows.map(row => ({ ...row, id: at + ':' + row.id, hostId: at }));
      }));
      // 何台ものホストが持つチャンネルは 1 行（手元のホストの行が先）
      const rows = new Map();
      for (const row of pages.flat().sort((a, b) => Boolean(a.hostId) - Boolean(b.hostId))) {
        const known = S.channels.find(c => c.id === row.channelId);
        if (known ? onHost(known, row.hostId) && rowAt(known) !== hostOrOwnOrNull(row.hostId) : rows.has(row.channelId)) continue;
        rows.set(row.channelId, row);
      }
      return [...rows.values()];
    },
    // 本文は、つながっているホストのそれぞれに探してもらう
    async searchPosts(query) {
      const args = { query: query.slice(0, 200) };
      const others = S.hosts.filter(h => !isOwnHost(h.id) && h.askable).map(async ({ id: at }) => {
        const page = await invokeAt(at, 'channels.search', args).catch(() => null);
        return postRows(page?.hits, whoOf).map(row => ({ ...row, id: at + ':' + row.id, hostId: at }));
      });
      const own = await invokeAt(ownHostIdOrNull(), 'channels.search', args);
      return [postRows(own?.hits, whoOf), ...await Promise.all(others)].flat();
    },
    open: (row) => navigate({ ...showDetail(row), ...(row.hostId ? { hostId: row.hostId } : {}) }),
  });
  // Chats の一覧が描き直されたら（走る・待つ・既読が動いた）、bot の状態とタブの点を合わせる
  const disconnectRender = side?.onRender?.(() => { if (S.stale && !loading) load(takeWanted());
    // ほかのホストの行が動いた（既読・新しい返信）。答えの無いホストの未読だけを数え直す
    else if (awayUnread().sig !== awayCounts.sig) publishDirectory();
    else paintDots();
  });

  // タブは setupChannels が部品を並べた直後に作る。それを待ってから描く
  queueMicrotask(() => {
    if (disposed) return;
    side?.setFace?.(getTabs?.()?.tab ?? 'chats');
    paint();
    load();
  });

  // bot の面で、まだ何も開いていない: 最初の bot の DM、bot が 0 なら初めての bot の段
  let wantDefault = false;
  function defaultHost() {
    if (!currentWorkspaceId()) return ownHostIdOrNull();
    const id = host.defaultHost?.();
    return isHostId(id) && !host.blockedHost?.(id) ? id : null;
  }
  // 保存先の行はホストがなくても開ける。ほかの行は読み先が分かるものから選ぶ。
  function inDefault(row, at) {
    if (!at && row.fromPlace) return true;
    return !at && hasNoOwnHost() ? isHostId(row.hostId) : onHost(row, at);
  }
  function defaultChannel(at) {
    const local = row => inDefault(row, at);
    return S.channels.find(c => local(c) && c.kind === 'channel' && !c.home && !c.archivedAt)
      ?? S.channels.find(c => local(c) && c.kind === 'channel' && !c.home)
      ?? S.channels.find(c => c.kind === 'direct');
  }
  // 最初の読み込みが一時チャットだけの概要（next: ''）なら、DM を持たない先頭 bot を選ぶ前に、
  // 走っている最初の一覧の続きだけを待つ。DM が分かっている bot・通常の改ページでは待たない。
  async function waitForFirstChannels() {
    const at = defaultHost();
    const first = S.bots.find((b) => !b.plain && onHost(b, at));
    if (!first?.id || first.dmChannelId || defaultChannel(at)) return;
    const answer = answersByHost.get(at);
    if (answer?.next === '') await extend(answer, true, true);
  }
  function defaultDestination() {
    const at = defaultHost();
    const detail = at && !isOwnHost(at) ? { hostId: at } : {};
    const botView = (bot, view) => (at ? { ...view, ...detail } : viewAt(bot, view));
    const local = row => inDefault(row, at);
    const first = S.bots.find((b) => !b.plain && local(b));
    const channel = defaultChannel(at);
    if (!first && !channel && S.unreached.some(row => row.hostId === at)) return;
    // 一覧はあるのに開く先のホストがまだ分からない（答えを待っている・全部の PC が止まっている）。作る画面へは移さない
    if (!first && !channel && !at && hasNoOwnHost() && (S.channels.length || S.bots.some(b => !b.plain))) return;
    return first?.dmChannelId ? botView(first, { kind: 'channel', id: first.dmChannelId })
      : channel ? viewAt(channel, { kind: 'channel', id: channel.id })
        : first ? botView(first, { kind: 'bot', id: first.id }) : { kind: 'bot', id: 'new' };
  }
  async function defaultView({ refresh = false } = {}) {
    if (refresh || !S.loaded) await load();
    const at = defaultHost();
    // 一時チャットに続く最初のチャンネルまであれば行き先を選べる。
    if (!S.bots.some(b => !b.plain && onHost(b, at))) await extend(answersByHost.get(at), true, true);
    else if (S.loaded) await waitForFirstChannels();
    if (!disposed && S.loaded) return defaultDestination();
  }
  async function openDefault({ refresh = false, current = () => getTabs()?.tab === 'channels', onDestination } = {}) {
    if (refresh) await load();
    if (S.loaded && !S.bots.length) await Promise.all([...answersByHost.values()].map(a => extend(a, true, true)));
    else if (S.loaded) await waitForFirstChannels();
    if (disposed || !current()) return;
    if (!S.loaded) { wantDefault = onDestination ?? true; return; }
    wantDefault = false;
    const destination = defaultDestination();
    if (!destination) { wantDefault = onDestination ?? true; return; }
    onDestination?.(destination);
    navigate(destination);
  }

  // スレッドの本文には共有済みのホストが要る。
  function storedView(view) {
    return !view?.threadId && Boolean(storedDefinition(host.items, view?.kind, view?.id));
  }

  async function validView(view) {
    if (storedView(view)) return true;
    if (!view || view.id === 'new') return false;
    const at = hostOrOwnOrNull(view.hostId);
    if (currentWorkspaceId() && !hostList().some(h => h.id === at)) return false;
    try {
      if (view.kind === 'bot') { if (!await invokeAt(at, 'bots.get', { botId: view.id })) return false; }
      else if (view.kind === 'routine') { if (!await invokeAt(at, 'routines.get', { routineId: view.id })) return false; }
      else {
        if (view.kind !== 'channel' || !await invokeAt(at, 'channels.get', { channelId: view.id })) return false;
        if (view.threadId) {
          const thread = await invokeAt(at, 'channels.read', { channelId: view.id, threadId: view.threadId, limit: 1 });
          if (!thread?.posts?.length) return false;
        }
      }
    } catch { return false; }
    // bots.get・channels.get・routines.get はワークスペースで絞らない。覚えていた場所（前のワークスペースで開いたもの）を開き直さないよう、今の所の一覧にあるかも見る
    return await inCurrentWorkspace(view) === true;
  }
  async function inCurrentWorkspace(view) {
    if (!S.loaded) await load();
    if (view?.kind === 'routine') {
      const store = getRoutineStore(host, hostOrOwn(view.hostId));
      await store.waitForCurrentList();
      if (!store.hasCurrentList) return null;
    }
    if (view?.kind === 'channel' && !inWorkspace(view)) {
      const at = hostOrOwnOrNull(view.hostId);
      const answer = answersByHost.get(at);
      if (answer?.next != null) {
        const page = await readChannels(at, { channelId: view.id, summaryOnly: true }).catch(() => null);
        if (disposed || answersByHost.get(at) !== answer) return null;
        return page?.included ?? null;
      }
    }
    return inWorkspace(view);
  }
  /**
   * The view is still in this workspace's loaded lists. The host filters channels.list, bots.list and routines.list by the selected
   * workspace, so a channel, a bot or a routine of another workspace is not here (channels.get, bots.get and routines.get do not filter).
   */
  function inWorkspace(view) {
    const at = hostOrOwnOrNull(view?.hostId);
    if (storedView(view)) return true;
    if (host.blockedHost?.(at)) return false;
    if (view?.kind === 'bot') return S.bots.some(bot => onHost(bot, at) && bot.id === view.id);
    if (view?.kind === 'channel') return S.channels.some(channel => onHost(channel, at) && channel.id === view.id);
    if (view?.kind === 'routine') return Boolean(at && getRoutineStore(host, at).get(view.id));
    return true;
  }

  /**
   * The lists of the workspace selected now. A load already under way answers the old workspace (load() returns it and marks
   * the answer stale), so wait for it and read again while the answer was stale. false when the lists could not be read.
   */
  async function loadFresh() {
    if (loading) S.stale = true;
    for (let tries = 0; tries < 3; tries += 1) {
      await load();
      // ホスト一覧の確定で読み込みが差し替わったら、移動先は新しい読み込みの結果で決める。
      while (!disposed && loading) {
        const next = loading;
        await next;
        if (loading === next) return false; // ワークスペースが未確定に戻り、結果が破棄された
      }
      if (disposed) return false;
      if (!S.stale) return S.loaded;
    }
    return false;
  }

  const RELOAD_ON = new Set(['channelsChanged', 'channelPost', 'channelThread', 'botsChanged']);
  return {
    /** sourceHost = 出来事を受けた接続。出来事に hostId が無いとき（手元の出来事）の発生元。渡らなければ全ホスト */
    onEvent(ev, replay, sourceHost) {
      if (ev?.type === 'channelsChanged') {
        const at = rowIdOf(ev.hostId ?? sourceHost) ?? ownHostIdOrNull();
        const id = ev.channel?.id ?? ev.removed ?? ev.channelId;
        if (id) lookups.get(at)?.delete(id);
        else lookups.delete(at);
      }
      if (ev?.type === 'channelRead' && ev.channelId) {
        const at = rowIdOf(ev.hostId ?? sourceHost) ?? ownHostIdOrNull();
        // 未読もメンションもない行は、既読になっても表示が変わらない。
        const byChannel = answersByHost.get(at)?.attention?.byChannel;
        if (!byChannel || byChannel[ev.channelId]) void updateChannel(at, ev.channelId);
      } else if (RELOAD_ON.has(ev?.type)) reloadSoon(ev.hostId ?? sourceHost);
      else if (S.stale && !loading) load(takeWanted());
    },
    show(view) { S.view = view ?? null; useRoutineStores(); paint(); },
    hide() { S.view = null; useRoutineStores(); paint(); },
    sideTabChanged(tab) { side?.setFace?.(tab, tab === 'chats' && host.repaintChats ? { repaint: host.repaintChats } : undefined); if (tab === 'channels') more(true); paintDots(); if (S.stale) load(takeWanted()); },
    /** bot の面へ切り替えたが、その面で開いたものが無い（web/channels/index.mjs） */
    reloadSoon, defaultView, openDefault, defaultHost, storedView, validView, inWorkspace, inCurrentWorkspace,
    callChannel: (at, id) => lookup(hostOrOwnOrNull(at), id),
    hasChannel: (at, id) => Boolean(cached(hostOrOwnOrNull(at), id)),
    dmBot: (at, id) => S.bots.find(b => onHost(b, at) && b.dmChannelId && b.dmChannelId === id),
    /**
     * ワークスペースを切り替えた（web/channels/index.mjs）。選んでいる行の印を外し、ルーティンの一覧を前のワークスペースのまま残さない
     * （すぐ空にして読み直す。サーバーも routinesChanged を送るが、届くまで前の一覧から一時停止・再開を押せないように）
     */
    async forgetWorkspace() {
      S.view = null;
      useRoutineStores();
      paint();
      await reloadWorkspaceRoutines(host);
    },
    /**
     * 再読み込みで開いたこの PC の場所（覚えていた場所・URL）が、今のワークスペースの一覧にあるか。新しい一覧を読んでから答える。
     * 一覧を読めないとき・ほかのホストの場所は null（分からないので閉じない）
     */
    async belongsToWorkspace(view) {
      if (!view?.id || view.id === 'new' || (view.hostId && !isOwnHost(view.hostId))) return null;
      if (view.kind === 'channel' && view.id === 'home') return true;
      // 共有先の読み込み中にも一時的に blockedHost になる。確定後の一覧で判断する。
      const fresh = await loadFresh();
      if (storedView(view)) return true;
      if (host.blockedHost?.(ownHostIdOrNull())) return false;
      if (!fresh) return null;
      // ほかのホストの成功や前回の一覧では、手元の場所の所属は判定できない。
      const answer = answersByHost.get(ownHostIdOrNull());
      if (!answer || answer.unreached) return null;
      const belongs = await inCurrentWorkspace(view);
      return disposed ? null : belongs;
    },
    load, loadFresh, hostsChanged,
    reconnected() {
      routineStores.get(ownHostIdOrNull())?.store.invalidate();
    },
    /** ルーティンの見出しを開く（閉じたレールの時計から。中身は次の描き直しで出る） */
    openRoutines() { setRoutinesOpen(true); },
    dispose() {
      disposed = true;
      disconnectMore?.();
      offWorkspaceReady();
      offPlusHosts?.();
      offItems?.();
      for (const id of watched.keys()) forget(id);
      clearTimeout(reloadTimer);
      for (const entry of routineStores.values()) entry.off();
      routineStores.clear();
      disconnectRender?.();
      disconnectSearch?.();
      if (channelForm) delete channelForm.startCreate;
    },
  };
}
