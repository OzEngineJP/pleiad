// ルーティンの定義を、前の形のファイルから正本へ移す元。読むだけで、元のファイルは変えない。
// 最後に動いた時刻などのこのホストに残す物は core/routines/store.mjs が自分で取る。
import { readOldBots } from '../../bots/store.mjs';
import { placeRoutine, readOldRoutines } from '../../routines/store.mjs';
import { routineWorkspaceId } from '../../routines/workspace.mjs';

/**
 * @param {string} dataDir
 * @param {{ hostId: string, workspaceId?: string|null, channelWorkspace?: (channelId: string) => string|null|undefined }} o
 *   workspaceId … このワークスペースのルーティンだけを返す（null は個人）
 *   channelWorkspace … 「bot なし」のルーティンの持ち主を決める、投稿先のチャンネルの持ち主
 * @returns {Promise<import('../../../relay/items/contract.mjs').Write[]>}
 */
export async function readOld(dataDir, { hostId, workspaceId = null, channelWorkspace = () => null }) {
  const bots = new Map((await readOldBots(dataDir)).map((bot) => [bot.id, bot]));
  const writes = [];
  for (const routine of await readOldRoutines(dataDir)) {
    if (await routineWorkspaceId(routine, { bot: (id) => bots.get(id), channelWorkspace }) !== workspaceId) continue;
    writes.push({ kind: 'routine', id: routine.id, base: 0, data: placeRoutine({ ...routine, hostId }) });
  }
  return writes;
}
