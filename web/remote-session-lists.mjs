// 脇のチャット一覧に足す、この PC 以外のホスト（Plus のクラウド・ほかの PC）の会話の取得（U-5-1）。DOM に触らない。
// 取るのは listSessions（差分つき）をホストごとに 1 本。この PC の state.sessions には混ぜず、ホスト別の入れ物（side.setRemoteRows）へ渡す。
//
// 守ること:
//  - 取りに行く門は remoteListTargets ただ 1 つ。ここを通らないホストへは口（hostConnection）も張らない
//    （この PC だけを見ているときは、ほかのホストへの問い合わせが 0 回）
//  - 止まっているクラウドのホストは絶対に起こさない（Plus の有料の VM が起きて費用がかかる）。wake は呼ばず、停止中の読み取りだけを使う
//  - 取得は最初の描画の後に回す（idle か短い待ち）。ホストごとに下限の間隔（60 秒）を置く
//  - ワークスペースが替わったら（pleiad:workspace-switched）、ホストごとの入れ物（行・差分の since・取っている最中の返事）を全部捨てて、
//    下限を待たずに最初から取り直す（前のワークスペースの行を残さない）。取り直しの門は同じ
//  - 行は noteSessionHost に登録しない（会話の id はホストをまたいで一意でない。web/host-router.mjs の ambiguous-id）

import { hostAccessLost } from './host-connection.mjs';
import { isOwnHost } from './host-ref.mjs';
/** 1 ホストから出す行の数（listSessions には limit が無いので、取ったあとに切る） */
export const REMOTE_LIST_ROWS = 50;
/** 同じホストを取り直す最短の間隔 */
export const REMOTE_LIST_MIN_INTERVAL_MS = 60_000;
/** 取得の返事を待つ上限 */
export const REMOTE_LIST_TIMEOUT_MS = 20_000;
/** idle が来なくても、最初の描画の後このくらいで取り始める */
export const REMOTE_LIST_IDLE_MS = 1_500;
const READY = 'ready';

/**
 * 取りに行ってよいホスト（計画 §3）。すべて満たすものだけ:
 *  チャットの面が見えていて検索中でない・この PC ではない・問い合わせ可能（止まったクラウドも読める）・ホストの絞り込みに入っている
 * @param {{ hosts?: readonly { id: string, askable?: boolean }[], hostPass?: (id: string) => boolean,
 *   view?: { face?: string, visible?: boolean, searching?: boolean } | null }} o
 */
export function remoteListTargets({ hosts = [], hostPass = () => true, view } = {}) {
  if (!view || view.face !== 'chats' || !view.visible || view.searching) return [];
  return hosts.filter((h) => h?.id && !isOwnHost(h.id) && (h.askable === true || h.state === 'cloud-stopped') && hostPass(h.id));
}

/**
 * listSessions の行 → 脇に出す行。会話でないもの（bot・まだ送っていない行）と、同じ一覧の中に依頼元がある委譲の子は外し、
 * 新しい順に先頭 limit 行だけ残す（この PC の行の規則 web/sidebar-rows.mjs に合わせる）
 */
export function remoteRowsOf(rows, limit = REMOTE_LIST_ROWS) {
  const list = Array.isArray(rows) ? rows : [];
  const ids = new Set(list.map((s) => s?.id));
  return list
    .filter((s) => s && s.id != null && !s.bot && !s.unsent
      && (!s.delegation || s.delegation.remote || !ids.has(s.delegation.parentSessionId)))
    .sort((a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0))
    .slice(0, limit);
}

function defaultSchedule(fn) {
  const idle = globalThis.requestIdleCallback;
  if (typeof idle === 'function') {
    const id = idle.call(globalThis, fn, { timeout: REMOTE_LIST_IDLE_MS });
    return () => globalThis.cancelIdleCallback?.(id);
  }
  // wait: 最初の描画を先に済ませる（取得は一覧の描画の後。idle の無い環境の代わり）
  const id = setTimeout(fn, REMOTE_LIST_IDLE_MS);
  return () => clearTimeout(id);
}

/**
 * ホストごとの取得の係。
 * @param {object} o
 * @param {() => { face: string, visible: boolean, searching: boolean, hosts: object[], hostPass: (id: string) => boolean }} o.view 脇の今の様子（web/side.mjs の listView）
 * @param {(hostId: string) => { state: string, command: Function, onState: Function }} o.connectionOf ホストの口（張っていなければ張る。門を通ったホストにだけ呼ぶ）
 * @param {() => { args: () => object, apply: (reply: any) => object[], reset: () => void }} o.createSync createSessionListSync
 * @param {(hostId: string, rows: object[] | null) => void} o.publish 行を脇へ渡す（null = そのホストの行を消す）
 */
export function createRemoteSessionLists({
  view, connectionOf, createSync, publish, onError = () => {},
  schedule = defaultSchedule, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  minIntervalMs = REMOTE_LIST_MIN_INTERVAL_MS, rowLimit = REMOTE_LIST_ROWS, timeoutMs = REMOTE_LIST_TIMEOUT_MS,
  doc = globalThis.document, win = globalThis.window,
  // intervalOf: ホストごとの取り直しの下限（同じ PC の WSL は費用も中継も無いので短くする）。
  // snapshot: 止まったまま読めないホスト（止まった WSL）の、最後に取れた行の控え（{ load(hostId), save(hostId, rows) }）。
  //   止まっている間はこの控えを出す（再起動の後も会話が脇から消えない。押せば開くときに起こす）
  intervalOf = () => minIntervalMs, snapshot = null,
}) {
  const slots = new Map();   // hostId -> { hostId, sync, lastAt, busy, off, generation, ready, stale, trailing }
  const listeners = new AbortController();
  let disposed = false;
  let queued = null;

  const slotOf = (hostId) => {
    let slot = slots.get(hostId);
    if (!slot) {
      slot = { hostId, sync: createSync(), lastAt: -Infinity, busy: null, off: null, generation: 0, ready: false, stale: false, trailing: null };
      slots.set(hostId, slot);
    }
    return slot;
  };

  /** そのホストの行を消して、つなぎ直したら全部からやり直す（口は残す。ready に戻ったら onState が知らせる） */
  function clearRows(slot) {
    slot.generation++;
    slot.busy = null;
    slot.sync.reset();
    slot.lastAt = -Infinity;
    slot.stale = false;
    publish(slot.hostId, null);
  }

  function dropSlot(slot) {
    clearTimer(slot.trailing);
    slot.trailing = null;
    slot.off?.();
    slot.off = null;
    slot.generation++;
    slots.delete(slot.hostId);
    publish(slot.hostId, null);
  }

  function onState(hostId, next) {
    const slot = slots.get(hostId);
    if (!slot || disposed) return;
    if (next === READY || next === 'cloud-stopped') {
      // 同じ ready の知らせ（能力の読み込みの後など）は、つなぎ直しではない
      if (slot.ready === next) return;
      slot.ready = next;
      slot.sync.reset();
      slot.lastAt = -Infinity;
      slot.generation++;
      slot.busy = null;
      enqueue();
      return;
    }
    slot.ready = false;
    if (hostAccessLost(next)) clearRows(slot);
    else { slot.generation++; slot.busy = null; }
  }

  /** 1 ホストを取る。門・間隔・口の状態を満たさなければ何もしない（口が ready でなければ起こさずに待つ） */
  function fetchHost(host, { force = false, staleOnly = false } = {}) {
    const known = slots.get(host.id);
    if (known?.busy) return known.busy;   // 取っている最中の返事で足りる（同じホストへ重ねて送らない）
    if (staleOnly && known && !known.stale) return Promise.resolve();
    if (known && !force) {
      const remaining = known.lastAt + intervalOf(host.id) - now();
      if (remaining > 0) {
        if (known.stale) armTrailing(known, remaining);
        return Promise.resolve();
      }
    }
    const slot = slotOf(host.id);
    const connection = connectionOf(host.id);
    if (!slot.off) slot.off = connection.onState((next) => onState(host.id, next));
    // 止まったまま読めない口（止まった WSL のディストロ。web/wsl-hosts.mjs）にも送らない。起こさない
    const unreadableStop = connection.state === 'cloud-stopped' && connection.canReadStopped === false;
    if ((connection.state !== READY && connection.state !== 'cloud-stopped') || unreadableStop) {
      if (unreadableStop && snapshot && !slot.shown) {
        const saved = snapshot.load(host.id);
        if (Array.isArray(saved) && saved.length) { slot.shown = true; publish(host.id, saved); }
      }
      slot.ready = false;
      return Promise.resolve();   // 止まっている・つながっていないホストには送らない。起こさない
    }
    slot.ready = connection.state;
    slot.lastAt = now();
    slot.stale = false;
    const generation = slot.generation;
    const current = () => !disposed && slots.get(host.id) === slot && slot.generation === generation;
    const ask = async () => {
      const reply = await connection.command('listSessions', slot.sync.args(), { bulk: true, timeoutMs });
      return current() ? slot.sync.apply(reply) : null;
    };
    const load = async () => {
      let rows;
      try { rows = await ask(); }
      catch (error) {
        if (!error?.listSync || !current()) throw error;
        rows = await ask();   // 差分が組めなかった。全部から 1 回だけ取り直す
      }
      if (rows && current()) {
        const shown = remoteRowsOf(rows, rowLimit);
        slot.shown = true;
        publish(host.id, shown);
        snapshot?.save(host.id, shown);
      }
    };
    const busy = load().catch(error => {
      if (!current()) return;
      if (hostAccessLost(error?.state)) clearRows(slot);
      onError(host);
    }).finally(() => {
      if (slot.busy !== busy) return;
      slot.busy = null;
      // 取っている間にターンが終わっていたら、下限が明けた後に取り直す
      if (slot.stale && !disposed) armTrailing(slot, Math.max(0, slot.lastAt + intervalOf(slot.hostId) - now()));
    });
    slot.busy = busy;
    return busy;
  }

  /** ターンの終わりで古くなった行を、間隔の下限が明けた後に 1 回だけ取り直す */
  function armTrailing(slot, delay) {
    if (slot.trailing || disposed) return;
    slot.trailing = setTimer(() => {
      slot.trailing = null;
      if (!disposed) enqueue({ staleOnly: true });
    }, delay);
  }

  /** 契機ごとの取得。表示の様子（面・見えているか・検索中・ホストの一覧）を毎回読み直す */
  function run(options = {}) {
    if (disposed) return Promise.resolve();
    const seen = view();
    const hosts = seen?.hosts ?? [];
    // 一覧から消えた・問い合わせてはいけなくなったホストは、行ごと忘れる
    const keep = new Set(hosts.filter(h => h?.id && !isOwnHost(h.id) && !hostAccessLost(h.state) && (h.askable || ['cloud-stopped', 'offline', 'error', 'connecting'].includes(h.state))).map(h => h.id));
    for (const slot of [...slots.values()]) if (!keep.has(slot.hostId)) dropSlot(slot);
    const targets = remoteListTargets({ hosts, hostPass: seen?.hostPass, view: seen });
    return Promise.all(targets.map((host) => fetchHost(host, options))).then(() => {});
  }

  /** 取得を最初の描画の後に回す。続けて来た契機は 1 回にまとめる */
  function enqueue(options = {}) {
    if (disposed) return;
    if (queued) {
      queued.force ||= Boolean(options.force);
      queued.staleOnly &&= Boolean(options.staleOnly);
      return;
    }
    const entry = { force: Boolean(options.force), staleOnly: Boolean(options.staleOnly), cancel: null };
    queued = entry;
    entry.cancel = schedule(() => {
      if (queued === entry) queued = null;
      void run(entry);
    });
  }

  /**
   * ワークスペースが替わった（PR #501 の pleiad:workspace-switched）。ホストごとの入れ物は前のワークスペースの行と差分の since を
   * 持っているので、全部捨てて（取っている最中の返事も捨てる）、下限を待たずに新しいワークスペースで最初から取り直す。
   * 取り直しの門は変えない（askable・ready でなければ送らず、wake も呼ばない。面が見えていなければ見えたときに取る）
   */
  function onWorkspaceSwitched() {
    if (disposed) return;
    for (const slot of [...slots.values()]) dropSlot(slot);
    enqueue({ force: true });
  }

  const shown = () => { if (doc?.visibilityState !== 'hidden') enqueue(); };
  doc?.addEventListener?.('visibilitychange', shown, { signal: listeners.signal });
  win?.addEventListener?.('focus', () => enqueue(), { signal: listeners.signal });
  // 切り替えた窓には、自分の答えと、サーバーが全員へ送る同じ切り替えの知らせの両方が届く。番号で 2 回目を捨てる
  // （web/client-wire/session.mjs と同じ。古い番号の知らせも捨てる）
  let lastSwitchId = 0;
  doc?.addEventListener?.('pleiad:workspace-switched', (event) => {
    const switchId = event?.detail?.switchId;
    if (typeof switchId === 'number') {
      if (switchId <= lastSwitchId) return;
      lastSwitchId = switchId;
    }
    onWorkspaceSwitched();
  }, { signal: listeners.signal });

  return {
    /** 手動の更新。間隔の下限を無視して、今の門を通るホストを取り直す */
    refresh({ force = true } = {}) { return run({ force }); },
    /** ホストの一覧（directory.hosts）の署名が変わった */
    onHostsChanged() { enqueue(); },
    /** 脇のチャット面が見えた（検索が終わった・面を切り替えた・最初の描画） */
    onShown() { enqueue(); },
    /** ワークスペースが替わった（前のワークスペースの行・差分を捨てて取り直す） */
    onWorkspaceSwitched,
    /** そのホストの会話のターンが終わった（一覧の変化は push されないので、自分で取り直す） */
    onTurnEnd(hostId) {
      const slot = slots.get(hostId);
      if (!slot || disposed) return;
      slot.stale = true;
      armTrailing(slot, Math.max(0, slot.lastAt + intervalOf(slot.hostId) - now()));
    },
    /** 取っているホストの数（試験用） */
    get size() { return slots.size; },
    has: (hostId) => slots.has(hostId),
    dispose() {
      disposed = true;
      queued?.cancel?.();
      queued = null;
      listeners.abort();
      for (const slot of slots.values()) {
        clearTimer(slot.trailing);
        slot.off?.();
      }
      slots.clear();
    },
  };
}
