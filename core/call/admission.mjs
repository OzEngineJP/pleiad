// actor はホストが認証した接続の情報。未認証の接続を uid が null の所有者として扱わない。
import { channelPeople, channelWorkspaceId } from '../channels/types.mjs';

export function authenticated(actor) {
  return actor?.authenticated === true && typeof actor.connId === 'string' && !!actor.connId
    && (actor.uid === null ? actor.owner === true : typeof actor.uid === 'string' && !!actor.uid)
    && (actor.workspaceId === null || (typeof actor.workspaceId === 'string' && !!actor.workspaceId));
}

// 人どうしの DM は、当事者の照合をホストの DM サービスに任せる。
// channelPeople は必ず所有者を含めるため、人どうしの DM には使わない。
export function createCallAdmission({ channels, ownerUid = () => null, botWorkspaceOf = undefined,
  canReadDirect = (_channel, _uid) => false }) {
  return async function canRead(actor, room) {
    if (!authenticated(actor)) return false;
    const { channelId, kind } = room;
    try {
      const channel = await channels.get({ channelId });
      if (!channel || channel.id !== channelId || channel.archivedAt
          || channelWorkspaceId(channel, botWorkspaceOf) !== actor.workspaceId) return false;
      if (channel.kind === 'direct') {
        return kind === 'dm' && actor.uid !== null && await canReadDirect(channel, actor.uid) === true;
      }
      if (kind === 'dm' ? channel.kind !== 'dm' : channel.kind !== 'channel') return false;
      if (!channelPeople(channel, ownerUid()).some(p => p.uid === actor.uid)) return false;
      if (kind !== 'thread') return true;
      const root = await channels.getPost({ channelId, postId: room.threadId });
      return root?.id === room.threadId && root.channelId === channelId && root.threadId === null
        && !root.deletedAt && !root.withdrawnAt;
    } catch {
      // 存在しない会話・親投稿と権限のない会話を区別させない。
      return false;
    }
  };
}
