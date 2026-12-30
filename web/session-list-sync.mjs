import { createSide } from './side.mjs';
import { threadOfRow, createSidebarThreads } from './sidebar-threads.mjs';
import { t } from './i18n.mjs';
import { createThreadIndex } from './channels/thread-index.mjs';
import { paintSidebar } from './sidebar-rows.mjs';
import { createHostSidebars } from './rows/host-sidebar.mjs';
import { createOtherRows } from './rows/other-rows.mjs';
import { storedHeadingActions, unreachable } from './items/screen.mjs';
import { createOtherRowActions } from './rows/other-row-actions.mjs';
import { createNoticeCarry } from './rows/notice-carry.mjs';
import { storedRows } from './rows/sources.mjs';
import { desktopBridge, remoteBridge } from './shell-bridge.mjs';
import { currentWorkspaceId, onCurrentWorkspace, workspaceReadyWithin } from './current-workspace.mjs';
import { childRoute } from './child-route.mjs';
import { creationDefaults } from './new-item-defaults.mjs';
import { creationGate } from './workspace-hosts.mjs';
import { hasNoOwnHost, isOtherHost, isOwnHost, ownHostIdOrNull } from './host-ref.mjs';
import { activityForHost } from './host-activity.mjs';
// 会話の一覧を差分で受けて組み立てる（core/session-list-delta.mjs の受け手）。DOM を触らない。
// 受けた行は手元の写し（base）に持ち、画面には行ごとの浅い写しを渡す（画面は行を直に書き換える。sidebarChange）。

export const REFRESH_REPLY_TIMEOUT_MS = 60_000;
/** どのワークスペースかが分かるまで、ほかのホストの行を待つ上限。過ぎたら個人の行を出す */
const WORKSPACE_WAIT_MS = 3_000;

function applyPatch(rows, { rows: changes = [], removed = [], existingOnly = false, insertOnly = false }) {
  const byId = new Map(changes.map(row => [row.id, row]));
  const deleted = new Set(removed);
  let changed = false;
  const next = [];
  for (const row of rows) {
    const patch = byId.get(row.id);
    byId.delete(row.id);
    if (deleted.has(row.id)) { changed = true; continue; }
    if (!insertOnly && patch && Object.keys(patch).some(key => !Object.is(row[key], patch[key]))) {
      next.push({ ...row, ...patch });
      changed = true;
    } else next.push(row);
  }
  if (!existingOnly) for (const [id, row] of byId) {
    if (deleted.has(id)) continue;
    next.push({ ...row });
    changed = true;
  }
  return changed ? next : rows;
}

/** Synchronize the positional list and deliver independent snapshots to their owners. */
export function createSessionListRefresh({
  actions, publishRows, publishStatuses, publishPrefs, publishBackends, publishRunning,
  hasBackends, beforeSnapshot = () => undefined, timeoutMs = REFRESH_REPLY_TIMEOUT_MS,
  list = createSessionListSync(), onExternalLoading = () => {},
}) {
  const wait = { timeoutMs };
  let prefsHost, prefsWorkspace;
  function receivePrefs(value) {
    prefsHost = ownHostIdOrNull();
    prefsWorkspace = currentWorkspaceId();
    publishPrefs(value);
  }
  let active = null;
  let queued = null;
  let scheduled = null;
  let generation = 0;
  let restGeneration = 0;   // 行以外（状態・設定・エージェント・実行中）の世代。これらも頼み直す取り直しだけが前の返事を打ち消す
  let disposed = false;
  let onNextList = null;
  let externalLoading = false;
  let replies = 0;   // 一覧の返事を受けた回数（読み足しが返事なしで終わったかを見る）

  async function listSessions(current) {
    const ask = async () => {
      const args = list.args();
      const reply = await actions.listSessions(args, wait);
      if (current()) replies++;
      return current() ? list.apply(reply, args) : [];
    };
    try { return await ask(); }
    catch (error) {
      if (!error.listSync || !current()) throw error;
      return ask();
    }
  }

  function startRefresh(sessionsOnly) {
    const version = ++generation;
    const current = () => !disposed && generation === version;
    const snapshot = list.beginSnapshot();
    const context = beforeSnapshot();
    const rest = sessionsOnly ? null : ++restGeneration;
    const restCurrent = () => !disposed && restGeneration === rest;
    const deliver = async (read, fallback, publish) => {
      const value = await read(wait).catch(() => fallback);
      if (restCurrent()) await publish(value, restCurrent);
    };
    const rows = listSessions(current).catch(error => {
      // 切替で無効化した一覧は旧接続の終了で取り消される。現接続の取得失敗は呼び出し元へ返す。
      if (!current() && error.disconnected) return [];
      throw error;
    }).then(result => {
      if (!current()) return;
      const sessions = snapshot.finish(result);
      publishRows(sessions, context);
      const open = onNextList;
      onNextList = null;
      open?.(sessions);
    }).finally(snapshot.cancel);

    const listed = rows.catch(() => {}).finally(() => {
      if (active === run) active = null;
    });
    const auxiliary = sessionsOnly ? [] : [
      deliver(actions.listStatuses, [], publishStatuses),
      deliver(actions.loadPrefs, {}, receivePrefs),
      hasBackends() ? null : deliver(actions.listBackends, [], publishBackends),
      deliver(actions.loadRunning, null, async value => {
        await listed;
        if (restCurrent() && value) publishRunning(value);
      }),
    ];
    const run = Object.assign(Promise.all([listed, rows, ...auxiliary]).then(() => {}), { listed, full: !sessionsOnly });
    active = run;
    return run;
  }

  function refresh({ sharePending = false, listedOnly = false, sessionsOnly = false } = {}) {
    if (disposed) return Promise.resolve();
    let run = active;
    // 走っている取り直しへの相乗りは、頼みを満たすときだけ（行だけの取り直しは全体の頼みを満たさない）
    const share = sharePending && run && (run.full || sessionsOnly);
    if (!share && queued) {
      queued.full ||= !sessionsOnly;   // 待っている取り直しを全体に格上げする
      run = queued;
    } else if (!share && !run) run = startRefresh(sessionsOnly);
    else if (!share) {
      const previous = generation;
      const next = run.listed.then(() => {
        if (previous !== generation) return null;
        const { full } = queued;
        queued = null;
        return disposed ? null : startRefresh(!full);
      });
      run = queued = Object.assign(next.then(pass => pass), {
        full: !sessionsOnly,
        listed: next.then(pass => pass?.listed).catch(() => {}),
      });
    }
    if (!listedOnly) return run;
    run.catch(() => {});
    return run.listed;
  }

  /** 一覧の終わりまで来たら、外で作った会話を 1 ページぶん古い方へ広げて取り直す（読み込む間は loading。二重には頼まない） */
  async function loadMoreExternal() {
    if (disposed || externalLoading || !list.externalMore?.()) return;
    externalLoading = true;
    list.widenExternal();
    onExternalLoading();
    const before = replies;
    try {
      await refresh({ listedOnly: true, sessionsOnly: true });
      // 返事が来なかった（取れなかった）ときは、次の一覧の返事まで続きを頼まない（失敗のまま連打しない）
      if (replies === before) list.holdExternal?.();
    } finally {
      externalLoading = false;
      if (!disposed) onExternalLoading();
    }
  }

  /** 一覧を開いた・ワークスペースを切り替えた。いまの行が小さい一覧なら、表示範囲を頼み直す（骨組みを出したまま。届いたら描く） */
  function widen({ refetch = true } = {}) {
    const small = list.partial?.() ?? false;   // 広げる前に見る（広げたあとは常に「全部」扱い）
    if (small || !refetch) list.widen?.();
    if (!refetch || disposed || !small) return Promise.resolve();
    return refresh({ listedOnly: true });
  }

  return {
    refresh,
    async stoppedPrefs() {
      const version = ++restGeneration;
      const prefs = await actions.loadPrefs(wait).catch(() => null);
      if (disposed || version !== restGeneration) return;
      if (!prefs && prefsHost === ownHostIdOrNull() && prefsWorkspace === currentWorkspaceId()) return;
      receivePrefs(prefs ?? {});
    },
    widen,
    partial: () => list.partial?.() ?? false,
    trimmed: () => list.trimmed?.() ?? list.partial?.() ?? false,
    reconnected: () => list.reconnected?.(),
    invalidate() {
      generation++;
      restGeneration++;
      active = null;
      queued = null;
      list.reset();
    },
    patch: list.patch,
    loadMoreExternal,
    externalState: () => ({ unread: list.unread?.() ?? 0, moreRows: list.moreRows?.() ?? false, more: list.externalMore?.() ?? false, loading: externalLoading }),
    onNextList(fn) { onNextList = fn; },
    scheduleRefresh() {
      if (disposed) return Promise.resolve();
      if (scheduled) return scheduled.promise;
      const { promise, resolve, reject } = Promise.withResolvers();
      const timer = setTimeout(() => {
        scheduled = null;
        refresh().then(resolve, reject);
      }, 400);
      scheduled = { timer, promise, resolve };
      return scheduled.promise;
    },
    dispose() {
      disposed = true;
      onNextList = null;
      if (scheduled) {
        clearTimeout(scheduled.timer);
        scheduled.resolve();
        scheduled = null;
      }
    },
  };
}

/** Pleiad の外で作った会話を、初めにエージェントごとに何件まで頼むか。一覧の終わりまでスクロールするたびに、この件数ずつ古い方へ広げる */
export const EXTERNAL_PAGE = 20;

/** 一覧が見えていない間に頼む、先頭の件数（このほかに未読・今の会話・その親子が入る。core/session-list-window.mjs） */
export const LIST_WINDOW = 30;

// 脇の一覧とチャンネル設定の「最近」で同じ先頭ページを読む。
export function sessionPageSize($) {
  return Math.max(1, Math.ceil(($('groups')?.clientHeight || innerHeight * 0.75) / 54) + 2);
}

/**
 * 一覧を閉じている間（小さい一覧）も、画面に出している会話（開いたスレッド・DM の会話、通知で開く会話、承認待ちの札の会話など）の行を手元に置く。
 * ids を keep に足し（remember。次の小さい一覧からも入る）、手元にまだ行が無い id があれば一覧を頼み直す。
 * 広い画面の一覧（脇に出ない委譲された子を外した一覧）も同じ（子のモーダル・通知・承認待ちで子の行が要るとき）。
 * 同じ id の頼み直しは 1 回まで（消えた会話・一覧に出ない会話で頼み直しを繰り返さない）。全部の一覧を受けているときは頼み直さない。
 * partial: 今の行にホストが外した行があるか（呼ぶ側は sessionList.trimmed を渡す）
 * 返す Promise は、頼み直したなら一覧が届いてから true、頼み直さなかったなら false で解ける
 */
export function createListRowsEnsure({ remember, partial, has, refresh }) {
  const asked = new Map();
  return function ensure(ids, hostId = null) {
    const wanted = [...new Set(ids ?? [])].filter((id) => typeof id === 'string' && id);
    for (const id of wanted) remember(id, hostId);
    if (!wanted.length || !partial()) return Promise.resolve(false);
    const missing = wanted.filter((id) => !has(id) && !asked.has(id));
    // ToDo の作成元の名前を読んでいる間に押されても、行が届いてから移動先を決める。
    const pending = wanted.map(id => asked.get(id)).filter(Boolean);
    if (!missing.length) return pending.length ? Promise.all(pending).then(() => false) : Promise.resolve(false);
    const run = Promise.resolve(refresh()).then(() => true, () => false).finally(() => {
      for (const id of missing) asked.set(id, null);
    });
    for (const id of missing) asked.set(id, run);
    return pending.length ? Promise.all(pending).then(() => run) : run;
  };
}

/**
 * 手元の一覧（listSessions）に添える keep を、手元のホストの会話だけにする。ほかのホストの会話の id は手元へ送らない
 * （docs/decisions/single-screen-multi-host.md）。
 * entries: 会話の id か { id, hostId }（hostId は通知・起動の行き先が持つ宛先）。
 * hostOfSession: web/host-router.mjs の同じ名前のもの。宛先が決まらない会話（hostOfSession が投げる）は外す。
 * 同じ id は 1 度だけ、先に来た順で返す（サーバーは keep を先頭から受ける）
 */
export function localListKeep(entries, { hostOfSession }) {
  const ids = [];
  for (const entry of entries) {
    const { id, hostId = null } = typeof entry === 'string' ? { id: entry } : (entry ?? {});
    if (typeof id !== 'string' || !id || ids.includes(id)) continue;
    let host;
    try { host = hostId || hostOfSession(id); } catch { continue; }
    if (isOwnHost(host)) ids.push(id);
  }
  return ids;
}

/**
 * externalPage: Pleiad の外で作った会話も一覧に頼むときの、1 回に広げる件数（0 なら頼まない）。
 * 頼む件数は広げるだけで戻さない（docs/specs/web.md）
 * window.pageSize があれば、開いた後も読み足した全ページを一つの差分の対象にする。
 * pageSize の無い呼び出し元では、開く前だけ小さい一覧にする。
 * window を渡した一覧は、全部を頼むときも、脇の一覧に出ない行（親が一覧にある委譲された子）を外して頼む（listed: true と keep。
 * 開いている会話の木の子は外さない）。外した行は createListRowsEnsure が要るときに読む
 */
export function createSessionListSync({ externalPage = 0, window: windowing = null } = {}) {
  let since = null;
  let widened = false;
  let partial = false;   // 今の写しが小さい一覧（window）の返事か
  let trimmed = false;   // 今の写しに、ホストが外した行（小さい一覧の外・脇に出ない子）があるか
  let askedWindow = false;
  let base = new Map();
  let order = [];
  let externalLimit = externalPage;
  let cursor = null, append = false, unread = 0;
  let loaded = 0;
  const clearPages = () => { cursor = null; append = false; loaded = 0; };
  let externalMore = false;
  const snapshots = new Set();
  const view = () => order.map((id) => {
    const row = base.get(id);
    if (!row) throw new Error(`session list: missing row ${id}`);
    return { ...row };
  });
  const reset = () => { clearPages(); unread = 0; since = null; base = new Map(); order = []; };
  return {
    /** Protect changes received between starting a list request and publishing its rows. */
    beginSnapshot() {
      const patches = [];
      snapshots.add(patches);
      const cancel = () => snapshots.delete(patches);
      return {
        cancel,
        finish(rows) { cancel(); return patches.reduce(applyPatch, rows); },
      };
    },
    /** Apply confirmed fields without changing the host's positional delta base. */
    patch(delta, rows) {
      for (const patches of snapshots) patches.push(delta);
      return applyPatch(rows, delta);
    },
    /** listSessions に添える引数 */
    args() {
      askedWindow = Boolean(windowing) && !widened && windowing.active();
      // 初回の返事より先に引き出しを開いても、表示範囲の読み直しを予約できるようにする。
      if (askedWindow) partial = true;
      if (windowing && !askedWindow) widened = true;
      if (windowing?.pageSize) {
        const size = askedWindow ? 1 : append ? windowing.pageSize() : Math.max(loaded, windowing.pageSize());
        return {
          delta: true, paged: true, window: size,
          ...(askedWindow ? { recentOnly: true } : {}),
          ...(externalLimit ? { externalLimit } : {}),
          keep: windowing.keep(), ...(since ? { since } : {}), ...(append && cursor ? { cursor } : {}),
        };
      }
      return {
        delta: true, ...(since ? { since } : {}), ...(externalLimit ? { externalLimit } : {}),
        ...(askedWindow ? { window: windowing.size ?? LIST_WINDOW, keep: windowing.keep() }
          : windowing ? { listed: true, keep: windowing.keep() } : {}),
      };
    },
    /** 今の行が小さい一覧か（画面は一覧を開くときに、全部を頼み直すまで骨組みを出す） */
    partial: () => partial && !widened,
    /** 今の行に、ホストが外した行があるか（小さい一覧か、脇に出ない子を外した一覧。無い行は keep に足して頼み直せば届く） */
    trimmed: () => trimmed,
    /** 次の頼みから一覧の表示範囲を頼む（一覧を開いた・ワークスペースを切り替えた） */
    widen() { widened = true; clearPages(); },
    /** つなぎ直した。次はまた、一覧を開いていなければ小さい一覧から */
    reconnected() { clearPages(); widened = false; },
    /** 一覧の終わりの先に、まだ読めていない外の会話があるか（直前の返事の externalMore） */
    externalMore: () => Boolean(cursor) || externalMore,
    unread: () => unread,
    moreRows: () => Boolean(cursor),
    /** 外の会話を頼む件数を 1 ページぶん広げる（次の args から） */
    widenExternal() { if (cursor) append = true; else if (externalPage > 0) externalLimit += externalPage; },
    /** 読み足しに失敗したとき、次の返事が来るまで続きは頼まない（失敗のまま連打しない） */
    holdExternal() { append = false; cursor = null; externalMore = false; },
    /** 返事を手元の写しに当てて、画面に渡す行の並びを返す。組み立てられなければ写しを捨てて投げる（次は全部を頼む） */
    apply(reply, request) {
      try {
        externalMore = Boolean(reply && !Array.isArray(reply) && reply.externalMore === true);
        unread = reply?.unread ?? 0;
        if (request?.cursor) append = false;
        loaded = reply?.loaded ?? 0;
        cursor = reply?.next ?? null;
        if (Array.isArray(reply)) {
          reset();
          base = new Map(reply.map((row) => [row.id, row]));
          order = reply.map((row) => row.id);
          partial = false;
          trimmed = false;
          return view();
        }
        if (!reply || typeof reply !== 'object' || !Array.isArray(reply.rows)) throw new Error('session list: bad reply');
        if (reply.full) {
          base = new Map(reply.rows.map((row) => [row.id, row]));
          order = reply.rows.map((row) => row.id);
        } else {
          // 差分は手元の写し（since）に当てるものだけ受ける（行き違いで古い写しへの差分が来たら、全部を頼み直す）
          if (reply.base !== undefined && reply.base !== since) throw new Error('session list: delta for another snapshot');
          const removed = new Set(reply.removed ?? []);
          for (const id of removed) base.delete(id);
          for (const row of reply.rows) {
            if (reply.append && !base.has(row.id)) order.push(row.id);
            base.set(row.id, row);
          }
          if (Array.isArray(reply.order)) order = reply.order;
          else {
            const front = reply.front ?? [];
            const f = new Set(front);
            order = [...front, ...order.filter((id) => !removed.has(id) && !f.has(id))];
          }
          const listed = new Set(order);
          for (const id of [...base.keys()]) if (!listed.has(id)) base.delete(id);
        }
        const rows = view();
        since = reply.seq ?? null;
        partial = askedWindow;
        trimmed = askedWindow || Boolean(windowing);
        return rows;
      } catch (e) {
        reset();
        throw Object.assign(e, { listSync: true });
      }
    },
    reset,
  };
}

export function setSessionSidebarRowStatus(id, status, { state, keep, renderSessions, setThreadStatusOf, setStatusOf }) {
  if (id == null) {
    state.draft.status = status || null;
    keep(status);
    renderSessions();
    return;
  }
  const thread = threadOfRow(id);
  if (thread) {
    setThreadStatusOf(thread, status);
    return;
  }
  keep(status);
  setStatusOf(id, status);
}

export function mountSessionSidebar(ports) {
  const {
    requestHost, uiStore, state, sideNote, frame,
    readCompletions, backendLabels,
    createSidebarActions, createChannelActions, createClientOverlays, mountRecentSearch, createSidebarViewport,
    mountSidebarFilter, searchHosts,
  } = ports;

  // ルーティンの見出しと「チャンネル ＋」の節（web/channels/sidebar.mjs が描く）。絞り込んでいないとき一覧に入る（web/side.mjs の buildPlaces）
  const channelExtraNodes = [...document.querySelectorAll('#channelsSide .cs-sec[data-sec="routines"], #channelsSide .cs-sec[data-sec="channels"]')];
  // メインの面（会話 / Channels）。channelsUi はこの後で作るので、作る前（起動の途中）は会話の面とみなす
  const surface = () => { try { return ports.channelsUi.tab; } catch { return 'chats'; } };
  /** 脇の行の id がスレッドの行（"thread:<チャンネル>:<根>"）なら { channelId, threadId } */
  // 状態の見出しの作成・改名・アイコンを、届くほかのホストにも同じく届ける（U-4-3。ports.hostTargets は client-wire/session.mjs）
  // 見出しの名前・アイコンは、手元のホストに届かない時だけ保存先へ直接書く（web/items/screen.mjs）
  const screenItems = () => ports.channelsUi?.items;
  const sidebarActions = storedHeadingActions(createSidebarActions(requestHost), screenItems,
    () => unreachable(() => searchHosts.hosts(), null));
  const carryNotice = createNoticeCarry({
    hosts: () => searchHosts.hosts(), connectionOf: ports.remoteConnection, workspaceId: currentWorkspaceId,
    shown: async () => (await requestHost('invoke', { op: 'settings.get', args: { key: 'rowsNoticeShown' }, hostId: ownHostIdOrNull() })).value,
  });
  const syncStores = () => { void otherRows.sync(); void screenItems()?.sync(); void carryNotice(); };
  const channelActions = createChannelActions(requestHost, {
    pageSize: () => sessionPageSize(ports.$),
    zoneFor: (id, localZone) => isOtherHost(id)
      ? ports.hostConnections.hostConnection(id).ready?.hostTimeZone ?? null : localZone,
  });
  const overlays = createClientOverlays({ closeSidebarPops: () => side.closePops() });

  /** 会話の一覧が画面に出ているか（設定を開いていない・狭い画面は引き出しが開いている・広い画面は脇を閉じていない） */
  function listVisible() {
    return !document.body.classList.contains("settings") && (ports.narrowView.matches ? ports.drawerOpen() : !document.documentElement.classList.contains("side-closed"));
  }

  function openRow(id, jump, hostId = null) {
    const thread = threadOfRow(id);
    if (thread) return ports.nativeNavigation.open(isOtherHost(hostId) ? { ...thread, hostId } : thread);
    ports.channelsUi.setTab('chats');
    return id == null ? ports.startNew({ ...state.draft, lazy: Boolean(ports.deferDraft?.()) }) : ports.openFromSearch(id, jump, hostId);
  }

  const side = createSide({
    hostReasonIfOpen: id => ports.hostConnections?.hostReasonIfOpen?.(id),
    setSearchResults: (rows, footer) => uiStore.setState({ sidebarSearch: { rows, footer } }),
    mountRecentSearch, mountSidebarFilter, searchHosts,
    onHostsChanged: () => syncStores(),
    createViewport: root => createSidebarViewport(root, uiStore),
    onOpen: openRow,
    onNavigate: address => ports.nativeNavigation.open(address),
    // ほかのホストのチャンネルは住所（URL）に載らないので hostId を添えて native の道へ（U-4-3）
    onOpenChannel: (channelId, hostId) => ports.nativeNavigation.open({ channelId, ...(hostId ? { hostId } : {}) }),
    onNewBot: async (anchor) => {
      const wait = creationGate(ports.hostConnections, ports.cloudStatus, ports.defaultHost?.());
      if (wait === 'blocked') return;
      if (wait || await ports.botEnablement.request(anchor)) ports.nativeNavigation.open({ kind: 'bot', id: 'new' });
    },
    channelExtras: () => channelExtraNodes,
    // 本文まで探す。画面は新しい WS コマンドを足さず、操作の一覧の sessions.search を汎用の invoke で呼ぶ（core/ops/sessions.mjs）
    onSearch: sidebarActions.search,
    // 新しいチャットは会話の面で始める（Channels の面を見ていたら戻す）
    // 絞り込み（ホスト・作業ディレクトリ・エージェント・状態）を初期値に引き継ぐ（web/new-item-defaults.mjs）。見出しの ＋ は状態を上書きする
    onNew: (o = {}) => {
      ports.channelsUi.setTab('chats');
      const preset = creationDefaults({ ...side.filter, host: side.filteredHost },
        { defaultHost: ports.defaultHost?.() ?? ownHostIdOrNull(), defaultBackend: ports.defaultBackend?.() ?? null, blockedHost: ports.blockedHost }, 'chat');
      // 組織では欄を開くだけにし、会話は最初の送信で作る（web/composer/main-controls.mjs の deferDraft）
      return ports.startNew({ ...preset, status: preset.status ?? null, lazy: Boolean(ports.deferDraft?.()), ...o });
    },
    onSetStatus: (id, status, hostId) => isOtherHost(hostId) ? otherRowActions.setStatus({ hostId, id }, status) : setSessionSidebarRowStatus(id, status, {
      state, keep: status => side.keep(status), renderSessions, setThreadStatusOf, setStatusOf: ports.setStatusOf,
    }),
    onSetIcon: (status, icon) => sidebarActions.setIcon(status, icon)
      .catch((e) => sideNote(t("session.menu.iconFailed", { error: e.message }))),
    onContext: context,
    onThreadFolderMenu: (...args) => threads.threadFolderMenu(...args),
    onGroupContext: (st, x, y) => ports.groupMenu(st, x, y),
    onFamilyContext: (s, members, x, y) => context(s, x, y, members),
    onSetGrouped: (s, ungrouped) => writesOf(s).setGrouped(s, ungrouped),
    onJoinGroup: (s, root) => writesOf(s).joinGroup(s, root),
    onMoveGroup: (root, status) => writesOf(root).moveGroup(root, status),
    onListContext: (x, y) => ports.showSidebarMenu(x, y, [ports.newGroupItem()]),
    onSettings: () => ports.openSettings(),
    // 一覧の終わりまで来た（Pleiad の外で作った古い会話を読み足す）
    onMoreThreads: () => threadIndex.more(),
    onMoreExternal: () => otherRows.hasOlder() ? otherRows.more() : ports.loadMoreExternal?.(),
    visible: listVisible,
    onVisible: () => { otherRows.show(); ports.widenList?.(); },
  });

  // ほかのホストの会話とスレッドの行。自分のホストの行（state.sessions・threadIndex）とは、描く時に合わせる（web/sidebar-rows.mjs）
  const otherRows = createOtherRows({
    createList: createSessionListSync, visible: () => frame?.active !== false && listVisible(),
    keep: id => ports.currentHostId?.() === id && state.current ? [state.current] : [],
    prepare: id => ports.hostAgents?.listOn(id),
    stores: async () => {
      const items = screenItems();
      if (!items?.settled()) return null;
      if (items.localOnly()) return [];
      const key = items.sourceKey();
      if (!key) return [];
      const target = items.rowTarget();
      const sources = await storedRows({ desktop: desktopBridge(globalThis), plusHost: ports.plusHost, mobile: remoteBridge(globalThis) });
      return sources.filter(source => source.key === key).map(source => ({ ...source, target }));
    },
    hosts: () => screenItems()?.localOnly?.() ? [] : searchHosts.hosts(), connectionOf: ports.remoteConnection,
    workspaceId: currentWorkspaceId, workspaceReady: () => workspaceReadyWithin(WORKSPACE_WAIT_MS),
    isHome: (hostId, channelId) => side.isHomeChannel(hostId, channelId),
    onChange() {
      renderSessions();
      // ほかのホストで開いている会話の見出しと入力欄は、この行から読む
      const host = ports.currentHostId?.();
      if (isOtherHost(host)) {
        const row = state.current ? otherRows.find(host, state.current) : null;
        if (row && ports.openRemote?.adopt?.(row, host, { display: true })) ports.syncTopbar?.().catch(() => {});
        ports.syncTitleOnly?.();
      }
    },
    storage: localStorage,
  });
  const offWorkspace = onCurrentWorkspace(syncStores);
  // アプリではホストが全台停止中でも、ログインが変われば前の人の一覧と正本を外す。
  const offAccount = remoteBridge(globalThis)?.account?.onState?.(syncStores);
  // 自分のホストの有無は、ホストの一覧が届いた後の土台の状態で決まる。変わったら読み元を調べ直す
  let ownless = hasNoOwnHost();
  const offOwnless = ports.plusHost?.subscribeStatus?.(() => {
    if (hasNoOwnHost() === ownless) return;
    ownless = !ownless;
    void otherRows.sync();
  });
  const sidebars = createHostSidebars({
    createSidebarActions, getAccounts: id => ports.hostAccounts?.of(id),
    mount: ports.mountHostSidebar, otherRows, requestHost, sideNote, t,
    getAgents: () => ports.hostAgents,
    currentHostId: ports.currentHostId, currentId: () => state.current, openRemote: () => ports.openRemote,
    open: (id, hostId) => openRow(id, null, hostId), closeDeleted: () => openRow(null),
    loadVocab: (...args) => ports.loadVocab(...args), effortsLoader: { load: args => ports.effortsLoader.load(args) },
    labelOf: id => ports.labelOf(id),
  });
  const writesOf = s => isOtherHost(s.hostId) ? sidebars.of(s.hostId).writes : ports.sidebarWrites;
  function context(s, x, y, members) {
    if (!isOtherHost(s.hostId)) return members ? ports.menus.familyMenu(s, members, x, y)
      : s.thread ? threadMenu(s, x, y) : ports.rowMenu(s, x, y);
    const { hostId, id } = s;
    if (s.thread || otherRows.offline(hostId)) return otherRowActions.menu(s, x, y);
    const ready = () => otherRows.detail(hostId, id) && ports.hostAgents.listOn(hostId);
    const full = update => {
      const row = otherRows.find(hostId, id);
      if (!row) return;
      const { menus } = sidebars.of(hostId);
      if (members) menus.familyMenu(row, members, x, y, update);
      else menus.rowMenu(row, x, y, [], update);
    };
    if (ready()) return full();
    // 読み込み中も操作できる項目はすぐ出し、開いているメニューだけを差し替える。
    const update = otherRowActions.menu(s, x, y);
    void Promise.all([
      otherRows.detail(hostId, id) ? null : otherRows.hostRows.ensure(hostId, [id]),
      ports.hostAgents.listOn(hostId) ? null : ports.hostAgents.reloadList(hostId),
    ]).then(() => { if (update && ready()) full(update); });
  }
  const otherRowActions = createOtherRowActions({
    carryItems: row => ports.channelsUi?.carryItems(row) ?? [],
    otherRows, side, requestHost, setThreadStatus: channelActions.setThreadStatus, sideNote,
    open: (id, hostId) => openRow(id, null, hostId),
    showMenu: (...args) => ports.showSidebarMenu(...args), copy: (...args) => ports.copy(...args),
  });

  // ---- 脇のスレッドの行（channels.threads の索引。web/side.mjs の置き場所の木）
  const listLoaded = { sessions: false, stoppedRetry: null };
  let threadRowsChanged = false;
  const threadIndex = createThreadIndex({
    loadThreadIndex: channelActions.loadThreadIndex,
    onIndex(index) {
      threadRowsChanged = Boolean(state.threadIndex.threads.length || index.threads.length);
      state.threadIndex = index;
    },
    onReady() {
      if (threadRowsChanged) renderSessions();
      else side.clearThreadIndexWait();
    },
  });
  const { refresh: loadThreadIndex } = threadIndex;
  const threads = createSidebarThreads({
    carryItems: row => ports.channelsUi?.carryItems(row) ?? [],
    channelActions, loadThreadIndex, getIndex: () => state.threadIndex, sessions: () => state.sessions,
    showSidebarMenu: (...args) => ports.showSidebarMenu(...args), sideNote, t,
    copy: (...args) => ports.copy(...args),
    channelMenu: {
      openSettings: (channel, opener) => ports.channelsUi.openChannelSettings(channel, opener),
      toggleArchive: channel => ports.channelsUi.toggleArchiveChannel(channel),
      delete: (channel, opener) => ports.channelsUi.deleteChannel(channel, opener),
    },
  });
  const { setThreadStatusOf, threadMenu } = threads;

  const activityOf = hostId => activityForHost(hostId, state, ports.hostActivity, ownHostIdOrNull());
  function renderSessions() {
    otherRows.show();
    ports.workComposer?.paintControls();
    const cloud = ports.cloudStatus;
    const freshCloud = cloud?.freshCloud;
    const first = cloud?.host?.kind === 'cloud' && ports.firstSend;
    const draft = first && !first.sessionId && !state.draft?.created && !state.current
      ? { title: (first.prompt ?? '').trim().split('\n')[0], status: state.draft?.status, cwd: state.draft?.cwd || 'workspace' } : null;
    const statuses = ports.sidebarWrites.visibleStatuses();
    paintSidebar({
      stoppedRetry: listLoaded.stoppedRetry,
      stopped: ownHostIdOrNull() ? ports.remoteConnection?.(ownHostIdOrNull())?.canReadStopped : undefined,
      draft, freshCloud, side, frame, t, reads: readCompletions, rows: ports.visibleSessionRows(), statuses: screenItems()?.withHeadings(statuses) ?? statuses,
      sessions: state.sessions, threadIndex: state.threadIndex, sessionsLoaded: Boolean(draft || freshCloud || (listLoaded.sessions && !ports.listPartial?.())), threadsLoaded: freshCloud || Boolean(draft) || threadIndex.loaded,
      currentId: state.current, currentHostId: ports.currentHostId?.() ?? null, route: surface(), address: surface() === 'channels' ? ports.nativeAddress : null,
      work: state.work, runningIds: state.runningIds, waitingIds: state.waitingIds, bgWaiting: state.bgWaiting,
      chromeWaitIds: state.chromeWaitIds, answerWaitIds: state.answerWaitIds, backendLabels: backendLabels(),
      pendingRows: sidebars.pendingRows(ports.pendingRows), pendingStatuses: ports.pendingStatuses, schedules: ports.schedules.sidebar(),
      activityForHost: activityOf, others: sidebars.view(otherRows.view()),
      external: otherRows.hasOlder() ? { ...ports.externalState?.(), more: true, moreRows: true, loading: otherRows.loadingOlder() } : ports.externalState?.(),
    });
    // チャンネルの画面（投稿の足元・ボード）の印も、脇の行と同じ集合から同時に描き直す（起動の途中は channelsUi がまだ無い）
    try { ports.channelsUi?.workChanged?.(); } catch { /* 起動の途中 */ }
    ports.syncResumeStrip();
    ports.syncResume();
  }

  return {
    sidebarActions, channelActions, overlays, side, listLoaded, threadIndex,
    loadThreadIndex, renderSessions, otherRows, carryNotice, listVisible,
    otherRowMenu: (row, x, y) => otherRowActions.menu(row, x, y),
    dispose() {
      offWorkspace();
      offAccount?.();
      offOwnless?.();
      sidebars.dispose();
      otherRows.dispose();
      side.dispose();
      threadIndex.dispose();
    },
    onChannelEvent: (ev, replay, sourceHost) => forwardChannelEvent(threadIndex, ports.channelsUi, ev, replay, sourceHost),
  };
}

/** sourceHost = 出来事を受けた接続（client.mjs の onEvent の 3 つ目）。無ければ渡さない（脇は全ホストを読む） */
export function forwardChannelEvent(threadIndex, channelsUi, ev, replay, sourceHost) {
  threadIndex.onEvent(ev);
  return channelsUi.onEvent(ev, replay, sourceHost);
}

export function createClientSessionList(ports) {
  const {
    sidebarActions, state, titleSaves, sidebarWrites, turnSettings,
    renameHandoffCards, syncSettingsHold, readCompletions, composerWait, $,
    listLoaded, renderSessions, syncTopbar, panels, loadBackends,
    applyRunning,
  } = ports;

  const sessionList = createSessionListRefresh({
    // Pleiad の外で作った会話も頼む
    list: ports.list ?? createSessionListSync({ externalPage: EXTERNAL_PAGE, window: ports.listWindow }),
    onExternalLoading: () => renderSessions(),
    actions: sidebarActions,
    hasBackends: () => state.backends.length > 0,
    beforeSnapshot: () => ({
      title: titleSaves.beforeSnapshot(),
      moves: sidebarWrites.beforeSnapshot(),
      settings: turnSettings.unknownSnapshot(),
    }),
    publishRows(sessions, snapshot) {
      titleSaves.receiveSnapshot(sessions, snapshot.title);
      sidebarWrites.reconcile(snapshot.moves);
      turnSettings.reconcile(snapshot.settings);
      state.sessions = sessions;
      renameHandoffCards();
      syncSettingsHold();
      readCompletions.fromSessions(sessions);
      const draft = ports.openingDraft;
      if (draft?.restoreAccess && !draft.editable && state.current === draft.id && state.loadingSession === draft.id
          && composerWait.mode === 'access' && ports.canEditDraft(sessions.find(row => row.id === draft.id))
          && !childRoute(draft.id, sessions)) {
        draft.editable = true;
        $("prompt").disabled = false;
        composerWait.idle();
      }
      listLoaded.stoppedRetry = null;
      listLoaded.sessions = true;
      renderSessions();
      ports.onSessionsRefreshed?.();
      syncTopbar().catch(() => {});
    },
    publishStatuses(statuses) {
      state.statuses = statuses;
      renderSessions();
    },
    publishPrefs(prefs) {
      state.prefs = prefs ?? {};
      ports.inputSettings.receivePrefs(state.prefs);
      ports.autoCompactionSettings.receivePrefs(state.prefs);
      ports.browserSettings.receivePrefs(state.prefs);
      ports.deviceSettings.receivePrefs(state.prefs);
      panels.refreshPreviewConfirmation();
      syncTopbar().catch(() => {});
    },
    publishBackends: loadBackends,
    publishRunning: applyRunning,
  });
  const { refresh, scheduleRefresh } = sessionList;

  function applySessionListDelta(delta) {
    const next = sessionList.patch(delta, state.sessions);
    if (next === state.sessions) return false;
    state.sessions = next;
    return true;
  }

  function receiveNewSession(event) {
    if (event.type !== 'sessionsChanged' || !event.sessionId || event.session?.id !== event.sessionId) return false;
    const creatingHere = ports.creatingSession && event.requestId && event.requestId === state.draft.creationRequest?.requestId;
    if (applySessionListDelta({ rows: [event.session], insertOnly: true }) && !creatingHere) renderSessions();
    return true;
  }

  function receiveOtherSessionEvent(event) {
    if (!['status', 'group', 'title', 'fork', 'mode', 'model', 'cwd', 'backend', 'nextSettings'].includes(event.type)) return;
    // 家族の枝の名前や系譜の変化は、今開いている会話にも反映する。
    if (event.type === 'title' && ports.branches.has(event.sessionId)) return scheduleRefresh().then(ports.paintBranchNames).catch(() => {});
    if (event.type === 'fork') return scheduleRefresh().then(() => ports.reloadBranches(event)).catch(() => {});
    scheduleRefresh().catch(() => {});
  }

  function receiveSessionsChanged(event) {
    if (event.places) {
      if (applySessionListDelta({ rows: event.places, existingOnly: true })) renderSessions();
      return;
    }
    if (event.deleted === state.current) {
      // 開いていた会話が消えたときは、文脈や圧縮の状態も持ち越さない。
      state.current = null;
      ports.watchTaskRoot(null);
      ports.clearThread();
      ports.loadDraft();
      Object.assign(state, {
        messages: [], base: 0, contextWindow: null, compactionAt: null, compactionPhase: null, compactions: [],
        rebuilds: [], rebuildPhase: null, handoff: null,
      });
      ports.closedQuestions.replace();
      ports.paintContextStrip();
      ports.refreshContextInfo().catch(() => {});
    }
    return refresh();
  }

  function receiveSelectedSessionEvent(event) {
    switch (event.type) {
      case 'status':
        return event.sessionId ? sidebarWrites.receiveSessionMove(event.sessionId, { status: event.status }) : refresh();
      case 'statusProgress':
        return sidebarWrites.receiveStatusProgress(event);
      case 'statusIcon':
        return refresh();
      case 'group':
        return sidebarWrites.receiveSessionMove(event.sessionId, { ungrouped: event.ungrouped });
      case 'title':
        return refresh().then(ports.paintBranchNames);
    }
  }

  return {
    sessionList, refresh, scheduleRefresh, applySessionListDelta,
    receiveNewSession, receiveOtherSessionEvent, receiveSessionsChanged, receiveSelectedSessionEvent,
  };
}
