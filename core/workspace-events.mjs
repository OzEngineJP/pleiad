// 画面の再接続用。接続時にサーバーが決めた所だけに絞る。権限・参加者の検査は呼び出し元で先に行う。
export function workspaceEvents({ workspaceId, current, sessionWorkspace, channelOwner }) {
  let channels = Promise.resolve();
  return (event, send) => {
    if (!current()) return;
    const channelId = event?.channelId ?? event?.channel?.id;
    if (channelId && ['channelPost', 'channelReaction', 'channelRead', 'channelThread', 'channelsChanged'].includes(event.type)) {
      // 投稿の追加より編集が先に届かないよう、確認と配信を到着順にする。
      channels = channels.then(async () => {
        if (!current()) return;
        const owner = await channelOwner(channelId);
        if (current() && owner && (owner.home || owner.workspaceId === workspaceId)) send();
      }).catch(() => {});
      return channels;
    }
    if (event?.sessionId && event.type !== 'sessionsChanged' && sessionWorkspace(event.sessionId) !== workspaceId) return;
    send();
  };
}
