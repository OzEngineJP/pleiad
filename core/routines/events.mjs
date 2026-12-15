// イベントのトリガ（会話の完了・失敗・あなた待ち）に当たるルーティンを選ぶ（R1）。純粋な部品。
//
//   eventOfOutcome(outcome) → 'done' | 'failed' | null    … onSessionDone の outcome（'ok' | 'error'）→ トリガの on
//   fromBotSide(sidecarBot) → boolean                      … bot・ルーティン・学習の会話から来た出来事か（対象にしない。自分の実行の失敗で自分が動く輪を作らない）。
//                                                            委譲の子の会話は server.mjs が onSessionDone に渡さない
//   matchingRoutines(routines, { on, sessionId, sessionWorkspace?, routineWorkspace? }) → Routine[]  … 有効（paused でない）なイベントのルーティンで、on と対象（scope）が当たるもの。
//                                                            ワークスペースを渡すと、ルーティンと同じワークスペースの会話だけ
import { sameWorkspace } from '../../web/workspace-key.mjs';

export const eventOfOutcome = (outcome) => (outcome === 'ok' ? 'done' : outcome === 'error' ? 'failed' : null);

/** sidecar の `bot`（SessionBot）があれば bot の側の会話。kind を問わない（thread・dm・routine・learner のどれも対象にしない） */
export const fromBotSide = (sidecarBot) => Boolean(sidecarBot?.botId);

/**
 * sessionWorkspace・routineWorkspace を渡すと、ルーティンと同じワークスペースの会話だけを対象にする（scope: 'all' も sessionIds も）。
 * 別のワークスペースの会話の完了で、このルーティンが動いて、その会話の中身を読む・書くことを防ぐ。
 *   sessionWorkspace  … 終わった会話のワークスペース（string|null。個人は null）
 *   routineWorkspace  … (routine) => string|null（core/routines/workspace.mjs の決まり。呼び出し側が先に引く）
 */
export function matchingRoutines(routines, { on, sessionId, sessionWorkspace, routineWorkspace }) {
  return routines.filter((r) => {
    if (r.paused || r.trigger?.kind !== 'event' || r.trigger.on !== on) return false;
    if (routineWorkspace && !sameWorkspace({ workspaceId: routineWorkspace(r) }, { workspaceId: sessionWorkspace })) return false;
    const { scope } = r.trigger;
    return scope === 'all' || (Array.isArray(scope?.sessionIds) && scope.sessionIds.includes(sessionId));
  });
}
