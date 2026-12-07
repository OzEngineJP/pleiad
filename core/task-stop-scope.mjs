// 会話を止めると取り消しで止まる、委譲タスクの範囲（agentTasks.cancelOwner と同じ範囲を、止める前に数える）。
// SDK も DOM も import しない。agentTasks.list(owner)（その会話が作った行の view）だけを受け取る。

// Pleiad タスクがまだ終わっていない（取り消せば子のターンが止まる）状態。agentTasks.list は承認待ちを waiting と見せる
export const LIVE_TASK = new Set(['queued', 'running', 'cancelling', 'waiting']);

const WALK_MAX = 1000;

/**
 * その会話が作った委譲タスクの行と、その子の会話（孫以下も）が作った行。agentTasks.cancelOwner と同じく終わったタスクの先も辿る。
 * ほかのホストに任せた子の行は会話の id を持たない（sessionId なし）ので、辿りは止まるが、行そのものは範囲に入る（取り消しはそのホストへ止める依頼を送る）
 */
export function taskRowsUnder(list, sessionId) {
  const rows = [], seen = new Set([sessionId]);
  const queue = [sessionId];
  for (let i = 0; i < queue.length && seen.size < WALK_MAX; i++) {
    for (const r of list(queue[i])) {
      if (r.sessionId) {
        if (seen.has(r.sessionId)) continue;
        seen.add(r.sessionId);
        queue.push(r.sessionId);
      }
      rows.push(r);
    }
  }
  return rows;
}

/**
 * 会話を止めると取り消しで止まる、手元の委譲の子孫の会話（孫以下も）。
 * 返すのはタスクがまだ終わっていない子だけ（終わったタスクの子の会話を人が直接動かしているターンは止まらない）
 */
export function stoppedDescendants(list, sessionId) {
  const out = new Set();
  for (const r of taskRowsUnder(list, sessionId)) if (r.sessionId && LIVE_TASK.has(r.status)) out.add(r.sessionId);
  return out;
}

/**
 * その会話を止めると取り消しで止まる、終わっていない委譲の子がいるか。
 * stoppedDescendants（手元の子の会話）に加え、ほかのホストに任せた子（会話の id の無い行）も数える（スレッドの［止める］の確かめが、残ったものがあるか知るのに使う）
 */
export function hasLiveChildren(list, sessionId) {
  return taskRowsUnder(list, sessionId).some(r => LIVE_TASK.has(r.status));
}
