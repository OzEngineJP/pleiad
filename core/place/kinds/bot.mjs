// bot（`bot` と `bot_host`）を、前の形のファイルから正本へ移す元。読むだけで、元のファイルは変えない。
// 顔の画像・組み込みの bot など、このホストに残す物は core/bots/store.mjs が自分で取る。
import { botHostId } from '../../../relay/items/contract.mjs';
import { inWorkspace } from '../../../web/workspace-key.mjs';
import { BotStoreError, placeBot, readOldBots } from '../../bots/store.mjs';

/**
 * @param {string} dataDir
 * @param {{ hostId: string, workspaceId?: string|null, prefs?: object|null }} o
 *   workspaceId … このワークスペースの bot だけを返す（null は個人）
 *   prefs … 設定。記憶の自動整理が全体の設定だった頃の値を、まだ bot へ写していない行に入れる
 * @returns {Promise<import('../../../relay/items/contract.mjs').Write[]>}
 */
export async function readOld(dataDir, { hostId, workspaceId = null, prefs = null }) {
  const learning = prefs && { autoLearn: prefs.memoryAutoLearn === true, paused: prefs.memoryLearnPaused === true, at: prefs.memoryLearnAt,
    backend: prefs.memoryLearnBackend, since: typeof prefs.memoryLearnFrom === 'number' ? prefs.memoryLearnFrom : Date.parse(prefs.memoryLearnFrom ?? '') };
  const all = (await readOldBots(dataDir, { learning })).filter((bot) => !bot.plain);
  // 組織の bot を個人の bot として移さない
  if (all.some((bot) => bot.workspaceUnavailable)) throw new BotStoreError('BOTS_UNREADABLE', 'bots.workspaces.json could not be read');
  const bots = all.filter((bot) => inWorkspace(bot, workspaceId));
  return bots.flatMap((bot) => {
    const parts = placeBot(bot, hostId);
    return [{ kind: 'bot', id: bot.id, base: 0, data: parts.bot }, { kind: 'bot_host', id: botHostId(bot.id, hostId), base: 0, data: parts.host }];
  });
}
