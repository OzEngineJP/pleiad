// 参加者の確認を済ませた窓の間で、この配信の間だけ所属の照会を共有する。
export function channelOwnerForEvent(channels, id) {
  let pending;
  async function lookup() {
    const workspaceId = await channels?.workspaceOf(id).catch(() => undefined);
    if (workspaceId === undefined) return null;
    const home = workspaceId === null && (await channels.home?.().catch(() => null))?.id === id;
    return { workspaceId, home };
  }
  return () => pending ??= lookup();
}

// 画面の再接続用。接続時にサーバーが決めた所だけに絞る。権限・参加者の検査は呼び出し元で先に行う。
export function workspaceEvents({ workspaceId, current, sessionWorkspace }) {
  let channels = Promise.resolve();
  return (event, send, channelOwner) => {
    if (!current()) return;
    const channelId = event?.channelId ?? event?.channel?.id;
    if (channelId && ['channelPost', 'channelReaction', 'channelRead', 'channelThread', 'channelsChanged'].includes(event.type)) {
      // 投稿の追加より編集が先に届かないよう、確認と配信を到着順にする。
      channels = channels.then(async () => {
        if (!current()) return;
        const owner = await channelOwner();
        if (current() && owner && (owner.home || owner.workspaceId === workspaceId)) send();
      }).catch(() => {});
      return channels;
    }
    if (event?.sessionId && event.type !== 'sessionsChanged' && sessionWorkspace(event.sessionId) !== workspaceId) return;
    send();
  };
}
