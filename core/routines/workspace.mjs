// ルーティンのワークスペース（R1 の持ち主）。ルーティン自身は workspaceId を持たず、動かす bot の持ち主から決める。
//   - bot が組み込みの plain でなければ、その bot の workspaceId（欄なし＝個人）
//   - plain（「bot なし」。どのワークスペースにも居る）なら、投稿先のチャンネルの持ち主
// bot もチャンネルも引けない（消えた）ルーティンは個人のものとして数える。
// 関所（core/ops/workspace-scope.mjs）と、イベントのトリガ（core/routines/service.mjs の fireEvent）、bot の会話（core/bots/sessions.mjs）が同じ決まりを使う。
//
// botOwnedWorkspaceId(bot, channelWorkspace) は「bot なし」か bot が見つからないときだけチャンネルの所属を読む。
// routineWorkspaceId(routine, { bot, channelWorkspace }) → Promise<string|null>
//   bot(botId)               … bot の定義（{ plain?, workspaceId? }）。無ければ null
//   channelWorkspace(chId)   … チャンネルの持ち主（string|null）。チャンネルが無ければ undefined
import { storedWorkspace } from '../../web/workspace-key.mjs';

export async function botOwnedWorkspaceId(bot, channelWorkspace) {
  if (bot && bot.plain !== true) return storedWorkspace(bot.workspaceId);
  return storedWorkspace(await channelWorkspace());
}

export async function routineWorkspaceId(routine, { bot, channelWorkspace }) {
  const owner = typeof routine?.botId === 'string' && routine.botId ? await Promise.resolve(bot(routine.botId)).catch(() => null) : null;
  return botOwnedWorkspaceId(owner, () => typeof routine?.channelId === 'string' && routine.channelId
    ? Promise.resolve(channelWorkspace(routine.channelId)).catch(() => undefined) : undefined);
}
