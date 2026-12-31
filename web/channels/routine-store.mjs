// ルーティンの一覧の写し。脇（sidebar.mjs）・チャンネルの見出しの［ルーティン n］（feed.mjs）・bot のページ・編集のシートが同じものを読む。
// host ごとに 1 組を持ち、その中をホスト ID ごとに分ける（getRoutineStore(host, hostId)）。手元とほかのホストの一覧は混ぜない。
// 読むのはそのホストの routines.list、更新は出来事 routinesChanged（routine-sheet.mjs の onEvent が当てる）。
// 読めないときは画面の保存先の写しで埋め、写しも無ければ失敗として出す（次の出来事・再接続で読み直す）。
import { listOf, applyChange } from './routine-model.mjs';
import { hostStatusText } from '../workspace-hosts.mjs';
import { hostOrOwn, hostOrOwnOrNull, isOwnHost } from '../host-ref.mjs';
import { storedRoutines } from '../items/screen.mjs';

const stores = new WeakMap();
// 窓のアドレスは、この窓を配ったホストでしか使えない。
export function routineHookUrl(hostId, hook, origin) {
  return origin && isOwnHost(hostId) ? `${origin}/hooks/${encodeURIComponent(hook)}` : null;
}
const storeOwner = (host) => host.items ?? host.invokeBase ?? host;
const RELOAD_WAIT_MS = 250;      // 出来事が続けて来たら 1 回にまとめて読み直す（nextAt は読み直しで新しくなる）
const ROUTINE_LABEL_TICK_MS = 60_000;          // 「今日 23:00」「明日 9:00」の言い回しが日をまたいで古くならないように
// 読めなかったときの待ち（ms）。操作が無い版・まだつながっていない間に、出来事のたびに呼び続けないため。使い切ったら最後の長さの間は出来事でも読み直さない
const BACKOFF_MS = Object.freeze([300, 1000, 2000, 4000, 8000, 16000, 30000]);

/** 画面で使うホスト ID を store の鍵に揃える。ホストを持たない（自分のホスト自身の）ものは自分のホストの ID。host は使わない（呼び手を変えないための引数） */
export function normalizeRoutineHost(_host, hostId) {
  return hostOrOwn(hostId);
}

/** routines.* と、その一覧に必要な channels/bots の読み込みを、指定したホストへ送る */
export function invokeRoutineHost(host, hostId, op, args = {}) {
  const at = normalizeRoutineHost(host, hostId);
  if (isOwnHost(at)) return (host.invokeBase ?? host.invoke)(op, args, { hostId: at });
  if (typeof host.invokeOn === 'function') return host.invokeOn(at, op, args);
  if (host.hostConnections) return host.hostConnections.hostConnection(at).request(op, args);
  return Promise.reject(new Error(`No remote transport for host "${at}"`));
}

const connectionState = (host, at) => host.hostStateOf?.(at) ?? host.hostConnections?.hostStateIfOpen?.(at);

/** ホストの口の状態（手元は画面全体の接続が持つので、ここでは ready とみなす） */
export function routineHostState(host, hostId) {
  const at = normalizeRoutineHost(host, hostId);
  if (isOwnHost(at)) return 'ready';
  const state = connectionState(host, at);
  if (state) return state;
  // 状態を読む口の無い呼び出し側（テスト・古い部品）は、届くかどうかを操作の応答に任せる
  return host.hostStateOf || host.hostConnections?.hostStateIfOpen ? 'offline' : 'ready';
}

/** 使えない理由（ホバーの title）。使えるときは空 */
export function routineHostUnavailable(host, hostId) {
  const state = routineHostState(host, hostId);
  return state === 'ready' ? '' : hostStatusText(state, { reason: host.hostConnections?.hostReasonIfOpen?.(normalizeRoutineHost(host, hostId)) });
}

export function getRoutineStore(host, hostId) {
  const at = normalizeRoutineHost(host, hostId);
  let byHost = stores.get(storeOwner(host));
  if (!byHost) stores.set(storeOwner(host), byHost = new Map());
  let store = byHost.get(at);
  if (!store) { store = createRoutineStore(host, { hostId: at }); byHost.set(at, store); }
  return store;
}

// 再接続中はホスト一覧が空になりうる。購読が外れたホストの写しも切り替え前のもの。
export async function reloadWorkspaceRoutines(host) {
  const byHost = stores.get(storeOwner(host));
  if (byHost) await Promise.all([...byHost.values()].map(store => store.reload()));
}

/** 出来事を、届いたホストの store だけへ渡す。hostId の無い出来事は自分のホスト */
export function routineStoreEvent(host, ev) {
  if (!ev) return;
  // 接続先がまだ分からない間は、どのホストの一覧にも反映しない。
  const at = hostOrOwnOrNull(ev.hostId);
  if (at) stores.get(storeOwner(host))?.get(at)?.onEvent(ev);
}

/** @param {{ now?: () => number, backoff?: number[], hostId?: string }} [opts]  テストが時計と待ちを差し替える */
export function createRoutineStore(host, { now = Date.now, backoff = BACKOFF_MS, hostId } = {}) {
  const at = normalizeRoutineHost(host, hostId);
  let rows = [];
  // 控えには編集に必要な指示文やトリガがない。再接続しても一覧の差し替えまでは開かない。
  let snapshotIds = new Set();
  let failed = false, fromPlace = false, stale = true, loading = null, timer = 0, ticker = 0;
  let fails = 0, lastTry = 0;
  // 再接続・ワークスペース切り替えの前に始めた読みの答えは当てない。
  let generation = 0;
  // 所属の判定には一覧を取得できた代を使う。
  let listedGeneration = null;
  const listeners = new Set();
  const emit = (reason) => { for (const fn of [...listeners]) fn(rows, reason); };
  const clearReloadTimer = () => {
    if (timer) clearTimeout(timer);
    timer = 0;
  };
  const scheduleReload = (wait) => {
    clearReloadTimer();
    if (!listeners.size) return;
    timer = setTimeout(() => {
      timer = 0;
      if (listeners.size) refresh();
    }, wait);
  };

  async function readHost() {
    try { return await invokeRoutineHost(host, at, 'routines.list', {}); }
    catch { return null; }
  }

  async function refresh() {
    clearReloadTimer();
    if (loading) { stale = true; return loading; }
    stale = false;
    lastTry = now();
    const asked = generation;
    loading = (async () => {
      // 停止中、個人のクラウドは画面の保存先を使う。組織のクラウドはそこに書かないので控えだけを使う。
      const stopped = connectionState(host, at) === 'cloud-stopped';
      const workspace = host.items?.workspaceId?.();
      const snapshotOnly = stopped && Boolean(workspace);
      const answer = await (stopped && workspace === null ? null : readHost());
      if (asked !== generation) return;
      loading = null;
      let got = answer ? listOf(answer) : null;
      if (got) {
        fromPlace = false;
        fails = 0;
      } else {
        stale = true;
        if (!snapshotOnly) {
          try { got = storedRoutines(host.items, at, now()); } catch { got = null; }
        }
        if (fails < backoff.length) scheduleReload(backoff[fails]);
        fails += 1;
        if (!got) {
          // 読み直しの失敗では行も所属判定用の世代も変えない。
          if (listedGeneration === null && !failed && (snapshotOnly || host.items?.pending?.() !== 'loading')) {
            failed = true;
            emit('load');
          }
          return;
        }
        const previous = new Map(rows.map(r => [r.id, r.last]));
        for (const row of got) {
          const last = previous.get(row.id);
          if (last) row.last = last;
        }
        fromPlace = true;
      }
      failed = false;
      rows = got;
      snapshotIds = new Set(answer?.fromSnapshot ? rows.map(r => r.id) : []);
      listedGeneration = asked;
      emit('load');
    })();
    return loading;
  }
  const refreshSoon = () => { stale = true; scheduleReload(RELOAD_WAIT_MS); };

  // 切断中の変更を取り直す。脇の表示は残し、所属の判定だけ新しい一覧を待たせる。
  function invalidate({ reset = false } = {}) {
    // 起動時の最初の ready では、まだ届いていない初回の一覧を捨てない。
    if (!reset && listedGeneration === null) return loading ?? refresh();
    generation += 1;
    loading = null;
    if (reset) {
      clearReloadTimer();
      rows = [];
      snapshotIds.clear();
      stale = true;
      failed = fromPlace = false;
      listedGeneration = null;
      emit('reset');
      if (!listeners.size) return;
    }
    return refresh();
  }

  // 復元中に代が進んだら、差し替わった読みを待つ。取得に失敗した代をここで再試行しない。
  async function waitForCurrentList() {
    if (listedGeneration === generation) return;
    let pending = loading ?? refresh();
    while (pending) {
      const asked = generation;
      await pending;
      if (asked === generation) break;
      pending = loading;
    }
  }

  // 口の状態が変わったら購読側を描き直し、つながり直したホストは読み直す（store は host ごとに画面と同じ寿命）
  if (!isOwnHost(at)) {
    try {
      const conn = host.hostConnections?.hostConnection?.(at);
      let state = conn?.state;
      conn?.onState?.(() => {
        const previous = state;
        state = conn.state;
        if (previous !== 'ready' && state === 'ready') invalidate();
        emit('host-state');
      });
    } catch { /* 口を作れないホストは操作の応答に任せる */ }
  }

  // 接続より後に届いた写しも反映する。ホストから読めている間はその一覧を使う。
  host.items?.onChange?.(() => { if (stale && listeners.size) refreshSoon(); });

  const store = {
    /** 今の一覧（読み取り専用の写し） */
    list: () => rows,
    get stopped() { return connectionState(host, at) === 'cloud-stopped'; },
    snapshotReason: id => snapshotIds.has(id) ? hostStatusText('cloud-stopped') : '',
    get: (id) => rows.find((r) => r.id === id) ?? null,
    forChannel: (channelId) => rows.filter((r) => r.channelId === channelId),
    forBot: (botId) => rows.filter((r) => r.botId === botId),
    get loaded() { return listedGeneration !== null; },
    get failed() { return failed; },
    get fromPlace() { return fromPlace; },
    get hasCurrentList() { return listedGeneration === generation; },
    get hostId() { return at; },
    refresh, invalidate, waitForCurrentList,
    /** ワークスペースを切り替えたときは前の一覧をすぐ捨てる。 */
    reload: () => invalidate({ reset: true }),
    /** 一覧が変わったら呼ぶ。返り値で外す。最初の購読で一覧を読みに行き、1 分ごとの tick も流す */
    subscribe(fn) {
      listeners.add(fn);
      if (!loading && !timer && (listedGeneration === null || stale)) refresh();
      if (!ticker) ticker = setInterval(() => emit('tick'), ROUTINE_LABEL_TICK_MS);
      return () => {
        listeners.delete(fn);
        if (!listeners.size) {
          if (ticker) { clearInterval(ticker); ticker = 0; }
          clearReloadTimer();
        }
      };
    },
    /** 編集のシートが保存・削除した結果をすぐ反映する（出来事より先に） */
    put(routine) { rows = applyChange(rows, { routine }); emit('put'); },
    drop(id) { rows = applyChange(rows, { removed: id }); emit('drop'); },
    /** WS の出来事。自分のホストの routinesChanged は当てて読み直し、ほかの出来事は読めていなければ読み直す */
    onEvent(ev) {
      if (ev?.type === 'routinesChanged') {
        if (normalizeRoutineHost(host, ev.hostId) !== at) return;
        rows = applyChange(rows, ev);
        emit('event');
        refreshSoon();
      } else if (stale && !loading && listeners.size && now() - lastTry >= (backoff[Math.min(fails, backoff.length) - 1] ?? 0)) refresh();
    },
  };
  return store;
}
