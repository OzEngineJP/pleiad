// 脇の bot の面（docs/specs/host.md「画面」・docs/design-system.md「脇」）。脇の 2 か所を描き、Bots の行に要るものを渡す:
//   Bots（bot の面の木。行は web/side.mjs の botSection）… 状態（作業中・あなた待ち）・右クリックのメニュー・選ばれた行を setDirectory で渡す
//   ルーティン（木の一番上の畳める見出し）… 次に動く時刻の近い順に全部を 1 行ずつ（件数では絞らない）。一時停止中は薄く、直近の失敗は「✕ 失敗」。
//                                       畳んだ間は見出しに走っている弧と「✕N」。押すと編集のシート（routine-sheet.mjs）、＋で新規
//   チャンネルの作成欄 … web/side.mjs のチャンネル一覧の中に入る（channels.create）
// ルーティンとチャンネルの作成欄は #channelsSide に置き、絞り込んでいないとき channelExtras が #groups へ入れる。
// 検索は Chats と同じ欄（#q）で両方を横断する（side.connectChannels。結果の行に「Chats」「#チャンネル」）。
// 読むのは channels.list・bots.list・channels.search・routines.list（routine-store.mjs）、更新は出来事 channelsChanged・channelPost・channelRead・channelThread・botsChanged・routinesChanged。
// 開く操作は Channels の公開口へ渡す。
import { el, icon } from '../dom.mjs';
import { sideAddRow, sideDisclosure } from '../side.mjs';
import { t } from '../i18n.mjs';
import { runMark } from '../arc.mjs';
import { botState, tabDots, channelNameRows, postRows, showDetail, selectedRow } from './side-model.mjs';
import { shownBot } from './plain-bot.mjs';
import { getRoutineStore } from './routine-store.mjs';
import { sortForSide, lastFailed } from './routine-model.mjs';
import { whenText, stateText } from './routine-entry.mjs';

const ICONS = {
  clock: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17zM12 7.5V12l3 2',
  plus: 'M12 5v14M5 12h14',
};
const RELOAD_WAIT_MS = 150;     // 出来事が続けて来たら 1 回にまとめて読み直す（作業中の投稿は 1 秒に 1 回届く）
const ROUTINES_OPEN_KEY = 'pleiad-side-routines-open';   // ルーティンの見出しを開いているか（'1'。既定は畳む）

const message = (e) => String(e?.message ?? e ?? '');

/**
 * @param {object} host  web/channels/index.mjs の host
 * @param {() => { tab: string, setDot(name: string, kind: string|null): void }} getTabs  脇のタブ（部品を並べた後に作られるので関数で受ける）
 */
export function createSidebar(host, getTabs) {
  const panel = document.getElementById('channelsSide');
  if (!panel) return {};
  const side = host.side;
  const S = {
    channels: [],            // channels.list（unread・mentions 付き）
    bots: [],                // bots.list
    loaded: false,           // 一度でも読めた
    stale: true,             // 読み直しが要る（接続の前に読もうとして失敗した・出来事が来た）
    view: null,              // メインに出している面（show の view）。帯の選ばれた bot
    creating: false,         // チャンネルの名前の欄を出している
    createError: '',
    routinesOpen: false,     // ルーティンの見出しを開いている
  };
  try { S.routinesOpen = localStorage.getItem(ROUTINES_OPEN_KEY) === '1'; } catch { /* 覚えていなければ畳む */ }
  const secs = Object.fromEntries(['channels', 'routines'].map((k) => [k, panel.querySelector(`.cs-sec[data-sec="${k}"]`)]));

  const navigate = detail => host.navigate(detail);
  const openRoutine = detail => host.openRoutine(detail);
  const newRoutine = () => openRoutine(S.view?.kind === 'channel' ? { channelId: S.view.id } : {});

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
    const add = el('button', 'btn btn-icon grp-add cs-add');
    add.type = 'button';
    add.tabIndex = -1;
    add.title = t('channels:routines.new');
    add.setAttribute('aria-label', t('channels:routines.new'));
    add.append(icon(ICONS.plus));
    add.addEventListener('click', (e) => { e.stopPropagation(); newRoutine(); });
    head.append(sideDisclosure(icon(ICONS.clock)), name, marks, add);
    const rows = el('div', 'rows side-list-rows');
    rows.setAttribute('role', 'group');
    sec.append(head, rows);
    Object.assign(rt, { sec, head, marks, rows });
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
  function reloadSoon() {
    if (disposed) return;
    S.stale = true;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(load, RELOAD_WAIT_MS);
  }
  async function load() {
    if (disposed) return;
    clearTimeout(reloadTimer);
    if (loading) { S.stale = true; return loading; }
    S.stale = false;
    loading = (async () => {
      try {
        const [c, b] = await Promise.all([host.invoke('channels.list', {}), host.invoke('bots.list', {})]);
        if (disposed) return;
        S.channels = c?.channels ?? [];
        S.bots = (b?.bots ?? []).map((x) => shownBot(x, t));
        S.loaded = true;
        paint();
        if (wantDefault && getTabs?.()?.tab === 'channels' && !S.view) openDefault({ onDestination: typeof wantDefault === 'function' ? wantDefault : undefined });
      } catch {
        // まだつながっていない・切れている。次の出来事（つながると一覧の出来事が届く）で読み直す
        S.stale = true;
        if (!disposed && !S.loaded) paint();
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  // ---------------------------------------------------------------- 描画
  const live = () => ({ sessions: host.state?.sessions ?? [], runningIds: host.state?.runningIds ?? new Set(),
    waitingIds: host.state?.waitingIds ?? new Set(), homeChannels: new Set(S.channels.filter(c => c.home).map(c => c.id)) });

  function paint() {
    paintCreate();
    paintRoutines();
    paintBots();
    paintDots();
  }

  // ---- Bots（bot の面の木の行は web/side.mjs の botSection が描く。ここは状態・メニュー・選ばれた行を渡す）
  // 組み込みの bot（bot なし）は出さない
  function paintBots() {
    side?.setDirectory?.({ channels: S.channels, bots: S.bots, stateOf: (b) => botState(b, live()), botMenu, selected: selectedRow(S.view, S.bots) });
  }

  function botMenu(b, x, y, opener, options) {
    const dm = S.channels.find(channel => channel.id === b.dmChannelId);
    // 休んでいる間だけ、先頭に「再開する」（使用量を読み直し、使える候補があれば休みを解く）
    const resting = botState(b, live()) === 'resting';
    (host.showSidebarMenu ?? host.showMenu)?.(x, y, [
      ...(resting ? [{ label: t('channels:side.wakeBot'), onClick: () => host.invoke('bots.wake', { botId: b.id }) }, { sep: true }] : []),
      ...(b.dmChannelId ? [{ label: t('channels:side.openDm'), onClick: () => navigate({ kind: 'channel', id: b.dmChannelId }) }] : []),
      ...(dm ? [{ label: t('channels:side.dmSettings'), onClick: () => host.openChannelSettings(dm, opener) }] : []),
      { label: t('channels:side.openBot'), onClick: () => navigate({ kind: 'bot', id: b.id }) },
      ...(!b.plain ? [{ sep: true }, { label: t('channels:botDelete.menu'), danger: true, onClick: () => host.deleteBot(b, opener) }] : []),
    ], b.name, options);
  }

  // ---- ルーティン
  // 次に動く時刻の近い順に全部（件数では絞らない）。1 件 1 行: 名前と、右に「✕ 失敗」・走っている弧・時刻（一時停止は「一時停止」で薄く）。
  // #チャンネルは title と読み上げに入れる
  const routineStore = getRoutineStore(host);
  function paintRoutines() {
    if (!rt.sec) return;
    const all = sortForSide(routineStore.list());
    const open = S.routinesOpen;
    rt.sec.classList.toggle('collapsed', !open);
    rt.head.setAttribute('aria-expanded', String(open));
    const running = all.some((r) => r.last?.state === 'working');
    const fails = all.filter(lastFailed).length;
    const marks = [];
    if (!open && running) marks.push(runMark(t('sidebar.somethingRunning')));
    if (!open && fails) {
      const x = el('span', 'cs-rt-fails', `✕${fails}`);
      x.setAttribute('role', 'img');
      x.setAttribute('aria-label', t('channels:side.routinesFailed', { count: fails }));
      x.title = t('channels:side.routinesFailed', { count: fails });
      marks.push(x);
    }
    rt.marks.replaceChildren(...marks);
    rt.head.setAttribute('aria-label', [t('channels:side.sections.routines'), ...marks.map((m) => m.getAttribute('aria-label') || m.title)].filter(Boolean).join(', '));

    const channelName = (id) => S.channels.find((c) => c.id === id)?.name;
    const active = rt.rows.querySelector('.is-active')?.dataset.key;
    const nodes = all.map((r) => {
      const where = channelName(r.channelId);
      const working = r.last?.state === 'working';
      const failed = lastFailed(r);
      const when = r.paused ? t('channels:routines.paused') : whenText(r.nextAt);
      const said = [r.name, where ? `#${where}` : '', working ? stateText('working') : '', failed ? stateText('failed') : '', when].filter(Boolean).join(', ');
      const row = el('div', 'row one cs-row');
      row.id = `cs-rt-${r.id}`;
      row.dataset.kind = 'routine';
      row.dataset.id = r.id;
      row.dataset.key = `rt:${r.id}`;
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-level', '2');
      row.setAttribute('aria-label', said);
      if (where) row.title = `#${where}`;
      row.classList.toggle('paused', Boolean(r.paused));
      if (row.dataset.key === active) row.classList.add('is-active');
      row.append(el('span', 'row-t', r.name));
      if (working) { const m = runMark(stateText('working')); m.setAttribute('aria-hidden', 'true'); row.append(m); }
      if (failed) row.append(el('span', 'cs-rt-fail', stateText('failed')));
      else if (!working) row.append(el('span', 'row-when', when));
      row.treeOpen = () => openRoutine({ routineId: r.id });
      row.treeMenu = (x, y) => routineMenu(r, x, y);
      row.addEventListener('click', () => openRoutine({ routineId: r.id }));
      row.addEventListener('contextmenu', (e) => { e.preventDefault(); routineMenu(r, e.clientX, e.clientY); });
      return row;
    });
    if (!nodes.length) nodes.push(el('div', 'empty cs-empty', routineStore.loaded ? t('channels:side.routinesEmpty') : t('channels:side.loading')));
    rt.rows.replaceChildren(...nodes, sideAddRow('routine', t('channels:side.addRoutine'), newRoutine));
  }

  function routineMenu(r, x, y) {
    host.showMenu?.(x, y, [
      { label: t('channels:routines.edit'), onClick: () => openRoutine({ routineId: r.id }) },
      { label: t('channels:routines.openChannel'), onClick: () => navigate({ kind: 'channel', id: r.channelId }) },
      { label: r.paused ? t('channels:routines.state.resume') : t('channels:routines.state.pause'),
        onClick: () => host.invoke(r.paused ? 'routines.resume' : 'routines.pause', { routineId: r.id }).then((res) => routineStore.put({ ...r, ...res })).catch(() => {}) },
    ], r.name);
  }
  routineStore.subscribe(() => {
    paintRoutines();
    side?.refreshChannelExtras();
  });

  // ---------------------------------------------------------------- チャンネルを作る（＋ → その場の名前の欄）
  let createOpener;
  async function startCreate(anchor, reveal) {
    const fromTree = document.activeElement?.id === 'groups';
    if (host.botEnablement && !await host.botEnablement.request(anchor)) return;
    const openerId = fromTree ? 'groups' : anchor.id;
    createOpener = () => document.getElementById(openerId)?.focus();
    reveal();
    S.creating = true;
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
        const channel = await host.invoke('channels.create', { name });
        S.creating = false;
        S.createError = '';
        S.createDraft = '';
        S.channels = [...S.channels.filter((c) => c.id !== channel.id), { ...channel, unread: 0, mentions: 0 }];
        side?.setDirectory?.({ channels: S.channels, bots: S.bots });   // 木にすぐ出す（読み直しを待たない）
        paintCreate();
        navigate({ kind: 'channel', id: channel.id });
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
    input.addEventListener('blur', () => { setTimeout(() => { if (S.creating && !input.value.trim() && document.activeElement !== input) endCreate(); }, 0); });
    return wrap;
  }

  // ---------------------------------------------------------------- タブの点
  function paintDots() {
    const tabs = getTabs?.();
    if (!tabs) return;
    const now = live();
    const chats = side?.attention?.() ?? {};
    const dots = tabDots({ channels: S.channels, botStates: S.bots.map((b) => botState(b, now)), chats, channelThreadsUnread: chats.channelThreadsUnread });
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
    matchNames: (terms) => channelNameRows(S.channels, terms),
    searchPosts: async (query) => postRows((await host.invoke('channels.search', { query: query.slice(0, 200) }))?.hits ?? [], whoOf),
    open: (row) => navigate(showDetail(row)),
  });
  // Chats の一覧が描き直されたら（走る・待つ・既読が動いた）、bot の状態とタブの点を合わせる
  const disconnectRender = side?.onRender?.(() => { if (S.stale && !loading) load(); else paintDots(); });

  // タブは setupChannels が部品を並べた直後に作る。それを待ってから描く
  queueMicrotask(() => {
    if (disposed) return;
    side?.setFace?.(getTabs?.()?.tab ?? 'chats');
    paint();
    load();
  });

  // bot の面で、まだ何も開いていない: 最初の bot の DM、bot が 0 なら初めての bot の段
  let wantDefault = false;
  function defaultDestination() {
    const first = S.bots.find((b) => !b.plain);
    const channel = S.channels.find(c => c.kind === 'channel' && !c.home && !c.archivedAt)
      ?? S.channels.find(c => c.kind === 'channel' && !c.home);
    return first?.dmChannelId ? { kind: 'channel', id: first.dmChannelId }
      : channel ? { kind: 'channel', id: channel.id }
        : first ? { kind: 'bot', id: first.id } : { kind: 'bot', id: 'new' };
  }
  async function defaultView({ refresh = false } = {}) {
    if (refresh || !S.loaded) await load();
    if (!disposed && S.loaded) return defaultDestination();
  }
  async function openDefault({ refresh = false, current = () => getTabs()?.tab === 'channels', onDestination } = {}) {
    if (refresh) await load();
    if (disposed || !current()) return;
    if (!S.loaded) { wantDefault = onDestination ?? true; return; }
    wantDefault = false;
    const destination = defaultDestination();
    onDestination?.(destination);
    navigate(destination);
  }

  async function validView(view) {
    if (!view || view.id === 'new') return false;
    try {
      if (view.kind === 'bot') return Boolean(await host.invoke('bots.get', { botId: view.id }));
      if (view.kind === 'routine') return Boolean(await host.invoke('routines.get', { routineId: view.id }));
      if (view.kind !== 'channel' || !await host.invoke('channels.get', { channelId: view.id })) return false;
      if (!view.threadId) return true;
      const thread = await host.invoke('channels.read', { channelId: view.id, threadId: view.threadId, limit: 1 });
      return Boolean(thread?.posts?.length);
    } catch { return false; }
  }

  const RELOAD_ON = new Set(['channelsChanged', 'channelPost', 'channelRead', 'channelThread', 'botsChanged']);
  return {
    onEvent(ev) {
      if (RELOAD_ON.has(ev?.type)) reloadSoon();
      else if (S.stale && !loading) load();
    },
    show(view) { S.view = view ?? null; paint(); },
    hide() { S.view = null; paint(); },
    sideTabChanged(tab) { side?.setFace?.(tab, tab === 'chats' && host.repaintChats ? { repaint: host.repaintChats } : undefined);paintDots(); if (S.stale) load(); },
    /** bot の面へ切り替えたが、その面で開いたものが無い（web/channels/index.mjs） */
    defaultView, openDefault, validView,
    /** ルーティンの見出しを開く（閉じたレールの時計から。中身は次の描き直しで出る） */
    openRoutines() { setRoutinesOpen(true); },
    dispose() {
      disposed = true;
      clearTimeout(reloadTimer);
      disconnectRender?.();
      disconnectSearch?.();
      if (channelForm) delete channelForm.startCreate;
    },
  };
}
