// 会話を止めたとき取り消しで止まる委譲タスクの範囲（core/task-stop-scope.mjs）。
// スレッドの［止める］の確かめ（dispatch.stopTargets の hasLiveChildren）は、取り消し（agentTasks.cancelOwner）が止めるものと同じ範囲を数える。
// ほかのホストに任せた子は会話の id が無い行（sessionId なし）で、手元の子の会話だけを数えていると「止めるものが無い」と誤り、中断が何も止めずに閉じていた。
import { readFileSync } from 'node:fs';
import { LIVE_TASK, hasLiveChildren, stoppedDescendants, taskRowsUnder } from '../../core/task-stop-scope.mjs';

export const name = 'task-stop-scope';
export const title = '中断で止まる委譲の範囲: ほかのホストに任せた子（会話の id の無い行）だけが残っても、止めるものがあると数える';

// agentTasks.list(owner) の形（その会話が作った行の view）。sessionId の無い行 = ほかのホストに任せた子（host を持つ）
const row = (taskId, parentSessionId, sessionId, status, extra = {}) => ({ taskId, parentSessionId, sessionId, status, ...extra });
const listOf = (rows) => (owner) => rows.filter((r) => r.parentSessionId === owner);

export default async function (t) {
  const remote = row('t-remote', 's-owner', null, 'running', { host: { hostId: 'pc-b', name: 'PC B' } });

  // 直す前の数え方（手元の子の会話だけ）では、ほかのホストの子だけが残るとき 0 になり、確かめが「止めるものは無い」と誤った
  const onlyRemote = listOf([remote]);
  t.ok('ほかのホストに任せた子だけが走っていれば、止めるものがある', hasLiveChildren(onlyRemote, 's-owner') === true);
  t.ok('その子は手元の子の会話には入らない（子の会話を同じ理由で止める印を付ける範囲は手元だけ）', stoppedDescendants(onlyRemote, 's-owner').size === 0);
  t.ok('ほかのホストの子の行は範囲の行として返る', taskRowsUnder(onlyRemote, 's-owner').map((r) => r.taskId).join() === 't-remote');

  t.ok('ほかのホストの子が終わっていれば、止めるものは無い', hasLiveChildren(listOf([row('t-remote', 's-owner', null, 'completed', { host: { hostId: 'pc-b' } })]), 's-owner') === false);
  for (const status of ['queued', 'running', 'cancelling', 'waiting']) {
    t.ok(`ほかのホストの子が ${status} なら、止めるものがある`, hasLiveChildren(listOf([row('t-r', 's-owner', null, status)]), 's-owner') === true);
  }
  for (const status of ['completed', 'failed', 'cancelled']) {
    t.ok(`子が ${status} なら、止めるものは無い（LIVE_TASK に入らない）`, !LIVE_TASK.has(status) && hasLiveChildren(listOf([row('t-r', 's-owner', 's-k', status)]), 's-owner') === false);
  }

  // 手元の子（会話の id がある行）は今までどおり
  const local = row('t-local', 's-owner', 's-kid', 'running');
  t.ok('手元の子が走っていれば、止めるものがある（今までどおり）', hasLiveChildren(listOf([local]), 's-owner') === true);
  t.ok('手元の子の会話は stoppedDescendants に入る', [...stoppedDescendants(listOf([local]), 's-owner')].join() === 's-kid');
  t.ok('手元の子が終わっていれば、止めるものは無い', hasLiveChildren(listOf([row('t-local', 's-owner', 's-kid', 'completed')]), 's-owner') === false);

  // 孫以下: 終わった子の先も辿る（cancelOwner と同じ）。孫が走っていれば止まる
  const tree = [row('t-child', 's-owner', 's-kid', 'completed'), row('t-grand', 's-kid', 's-grand', 'running'), row('t-grand-remote', 's-kid', null, 'running', { host: { hostId: 'pc-b' } })];
  t.ok('終わった子の下の孫（手元）が走っていれば、止めるものがある', [...stoppedDescendants(listOf(tree), 's-owner')].join() === 's-grand' && hasLiveChildren(listOf(tree), 's-owner') === true);
  const treeRemoteOnly = [row('t-child', 's-owner', 's-kid', 'completed'), row('t-grand-remote', 's-kid', null, 'running', { host: { hostId: 'pc-b' } })];
  t.ok('終わった子の下で、ほかのホストに任せた孫だけが走っていても、止めるものがある', stoppedDescendants(listOf(treeRemoteOnly), 's-owner').size === 0 && hasLiveChildren(listOf(treeRemoteOnly), 's-owner') === true);

  // 範囲の外・輪・何も無い
  t.ok('子が 1 つも無ければ、止めるものは無い', hasLiveChildren(listOf([]), 's-owner') === false);
  t.ok('別の会話の子は数えない', hasLiveChildren(listOf([row('t-other', 's-other', null, 'running')]), 's-owner') === false);
  const loop = [row('t-a', 's-owner', 's-a', 'completed'), row('t-b', 's-a', 's-owner', 'completed')];
  t.ok('会話の輪になっていても止まる', hasLiveChildren(listOf(loop), 's-owner') === false && taskRowsUnder(listOf(loop), 's-owner').length === 1);
  const dup = [row('t-1', 's-owner', 's-kid', 'running'), row('t-2', 's-owner', 's-kid', 'completed')];
  t.ok('同じ子の会話の行が重なっても、子の会話は 1 つ', stoppedDescendants(listOf(dup), 's-owner').size === 1);

  // 配線: スレッドの［止める］の確かめへ渡す hasLiveChildren は、手元の子の会話の数（stoppedDescendants のサイズ）ではなくこの範囲で数える
  const server = readFileSync(new URL('../../core/server.mjs', import.meta.url), 'utf8');
  t.ok('server の hasLiveChildren は、ほかのホストの子も数える範囲（hasLiveChildrenOf）で数える', /hasLiveChildren:\s*\(sessionId\)\s*=>\s*hasLiveChildrenOf\(/.test(server));
  t.ok('手元の子の会話の数だけで数えない（ほかのホストの子だけが残ると 0 になり、中断が何も止めずに閉じた）', !/hasLiveChildren:[^\n]*stoppedDescendants\(sessionId\)\.size/.test(server));
}
