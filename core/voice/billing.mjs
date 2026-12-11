// 通話の AI の料金を払う先（料金 v2。core/plus/turn-billing.mjs と同じ決まり）。払う先は会話の記録・チャンネルの持ち主（チャンネルの通話の声）・
// 接続の作業場所からだけ決める（画面が送る見る先に、作業場所を書かせない）。読めなければ unavailable で、個人へ寄せない。
import { turnBilling } from '../plus/turn-billing.mjs';

/**
 * @param {object} d
 * @param {(sessionId: string) => Promise<object>} d.sessionBilling  会話の記録からの払い先（purpose voice）
 * @param {(channelId: string) => Promise<string|null|undefined>} d.channelWorkspace  チャンネルの作業場所（個人は null。無いチャンネルは undefined）
 * @returns {(target: object|null, connectionWorkspace?: () => Promise<string|null>|string|null) => Promise<object>}
 *   connectionWorkspace は、その接続で新しい会話を作ると入る作業場所。接続の無い呼び出し（設定の状態・キーの確認）は渡さない
 */
export function createVoiceBilling({ sessionBilling, channelWorkspace }) {
  const unavailable = () => turnBilling({ purpose: 'voice', unavailable: true });
  return async function voiceBilling(target, connectionWorkspace) {
    if (target?.kind === 'chat' && target.sessionId) return sessionBilling(target.sessionId);
    if (target?.kind === 'call' && target.channelId) {
      let workspaceId;
      try { workspaceId = await channelWorkspace(target.channelId); } catch { return unavailable(); }
      return workspaceId === undefined ? unavailable() : turnBilling({ workspaceId, purpose: 'voice' });
    }
    // 会話がまだ無い（新しいチャット）: これから会話ができる作業場所に付ける
    if (!connectionWorkspace) return turnBilling({ purpose: 'voice' });
    try { return turnBilling({ workspaceId: await connectionWorkspace(), purpose: 'voice' }); } catch { return unavailable(); }
  };
}
