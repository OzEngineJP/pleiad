// ほかのホスト（別の PC・組織のクラウド）ごとの稼働状況の写し。
// 会話の id はホストをまたいで重なりうるので、手元の state の Set/Map に混ぜず、ここに hostId × 会話で持つ。
// 印の決め方は web/sidebar-marks.mjs / web/sidebar-rows.mjs を共用し、ここでは材料の投影だけを行う。
import { runningProjection, waitingProjection, sidebarSchedules } from './work-status.mjs';

function blank() {
  return {
    work: null, runningIds: new Set(), bgWaiting: new Map(), stopping: new Set(),
    waitingCards: new Map(), waitingIds: new Set(), chromeWaitIds: new Set(), answerWaitIds: new Set(),
    todoWaits: [], openWaits: [], schedules: new Map(), sendEntries: [], reads: new Map(),
  };
}

/** 稼働状況がまだ届いていないホスト */
export const EMPTY_HOST_ACTIVITY = blank();

const sameSet = (a, b) => a.size === b.size && [...a].every(x => b.has(x));
const sameCountMap = (a, b) => a.size === b.size && [...a].every(([id, n]) => b.get(id) === n);

function copyProjection(host, work) {
  const projection = runningProjection(work, host.stopping);
  const changed = !sameSet(projection.running, host.runningIds) || !sameCountMap(projection.behind, host.bgWaiting) || !sameSet(projection.stopping, host.stopping);
  host.runningIds = projection.running;
  host.bgWaiting = projection.behind;
  host.stopping = projection.stopping;
  return changed;
}

function copyWaiting(host) {
  const projection = waitingProjection(host.waitingCards, host.openWaits, host.todoWaits);
  const changed = !sameSet(projection.waiting, host.waitingIds) || !sameSet(projection.chromeOnly, host.chromeWaitIds) || !sameSet(projection.answerOnly, host.answerWaitIds);
  host.waitingIds = projection.waiting;
  host.chromeWaitIds = projection.chromeOnly;
  host.answerWaitIds = projection.answerOnly;
  return changed;
}

export function createHostActivity() {
  const hosts = new Map();
  // 切断中も直前の投稿予定だけは確認できる。ワークスペースを越えては残さない。
  const postSchedules = new Map();
  const listeners = new Set();
  const ensure = hostId => {
    if (!hosts.has(hostId)) hosts.set(hostId, blank());
    return hosts.get(hostId);
  };
  const changed = (hostId, what) => {
    for (const fn of listeners) fn(hostId, what);
  };
  return {
    // 最初の running より先に会話開始・中断が届くことがある。書き込み先もホスト別にする。
    forHost: ensure,
    postSchedules,
    /** running コマンド / イベントの写し。tasks・background・subagents もホストごとに残す（委譲パネルの材料） */
    setRunning(hostId, work) {
      const host = ensure(hostId);
      const previous = host.work;
      host.work = work ?? { count: 0, turns: [], subagents: [], background: [], tasks: [] };
      if (!copyProjection(host, host.work)) {
        // 件数が同じでも、開いている委譲一覧の子やコマンドは入れ替わりうる。
        if (JSON.stringify(previous) !== JSON.stringify(host.work)) changed(hostId, 'panel');
        return false;
      }
      changed(hostId, 'running');
      return true;
    },
    /** そのホストの承認・質問カード全体（history-approvals のホスト別の枠の写し） */
    setWaitingCards(hostId, cards) {
      const host = ensure(hostId);
      host.waitingCards = new Map(cards ?? []);
      if (!copyWaiting(host)) return false;
      changed(hostId, 'waiting');
      return true;
    },
    setOpenWaits(hostId, items) {
      const host = ensure(hostId);
      const next = Array.isArray(items) ? items : [];
      if (JSON.stringify(next) === JSON.stringify(host.openWaits)) return false;
      host.openWaits = next;
      if (!copyWaiting(host)) return false;
      changed(hostId, 'waiting');
      return true;
    },
    setTodoWaits(hostId, items) {
      const host = ensure(hostId);
      const next = Array.isArray(items) ? items : [];
      if (JSON.stringify(next) === JSON.stringify(host.todoWaits)) return false;
      host.todoWaits = next;
      if (!copyWaiting(host)) return false;
      changed(hostId, 'waiting');
      return true;
    },
    setSchedules(hostId, entries) {
      const host = ensure(hostId);
      const posts = (entries ?? []).filter(entry => entry.kind === 'post');
      const postsChanged = posts.length || postSchedules.has(hostId);
      if (posts.length) postSchedules.set(hostId, { posts, offline: false });
      else postSchedules.delete(hostId);
      const next = sidebarSchedules(entries ?? []);
      // 次の時刻が同じでも、本文や 2 件目以降が変わる。
      const sends = (entries ?? []).filter(entry => entry.kind === 'send');
      const sendsChanged = sends.length || host.sendEntries.length;
      host.sendEntries = sends;
      if (!sendsChanged && !postsChanged && next.size === host.schedules.size && [...next].every(([id, v]) => {
        const old = host.schedules.get(id);
        return old?.next === v.next && old?.missed === v.missed;
      })) return false;
      host.schedules = next;
      changed(hostId, 'schedules');
      return true;
    },
    /** 既読位置の知らせ。sessionId をキーにそのホストの中だけで持つ */
    setReads(hostId, reads) {
      const host = ensure(hostId);
      let advanced = false;
      for (const [id, at] of reads ?? []) {
        if (!id || !Number.isFinite(at) || at <= (host.reads.get(id) ?? 0)) continue;
        host.reads.set(id, at);
        advanced = true;
      }
      if (!advanced) return false;
      changed(hostId, 'read');
      return true;
    },
    /** 口が切れた・ワークスペースが替わったホストの分を捨てる */
    drop(hostId) {
      if (!hosts.delete(hostId)) return false;
      const plans = postSchedules.get(hostId);
      if (plans) plans.offline = true;
      changed(hostId, 'drop');
      return true;
    },
    clear() {
      postSchedules.clear();
      for (const hostId of [...hosts.keys()]) this.drop(hostId);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * 印の決め方へ渡す 1 ホスト分の材料。手元（hostId が null/自分）は従来の state、
 * ほかのホストは host-activity の写し。どちらも同じキー（runningIds・bgWaiting・waitingIds…）にそろえる
 */
export function activityForHost(hostId, localState, store, ownHostId = null) {
  if (!hostId || hostId === ownHostId) return localState;
  return store?.forHost(hostId) ?? EMPTY_HOST_ACTIVITY;
}
