// 失敗した返事の［やり直す］。返事の場所に出る「✕ 失敗 · 理由」の下のボタン。流れ（DM）とスレッドが同じ部品を使う。
//   retrySource(posts, failed) … ボタンを出せるか（失敗が、画面に載っている最後の投稿か）。やり直しの元は画面では決めない
//   retryFailed({ host, channel, failed }) … 失敗した投稿の id をサーバーへ渡す。人の返信への送り直しにできるか、
//     取り下げずに今の会話へ続きを促すかは、サーバーがターンの記録とスレッド全体から決める（channels.retry）
const clientIdOf = () => `rt-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export function retrySource(posts, failed) {
  const live = posts.filter((p) => !p.deletedAt);
  return live.at(-1)?.id === failed.id ? failed : null;
}

export async function retryFailed({ host, channel, failed }) {
  return host.invoke('channels.retry', { channelId: channel.id, postId: failed.id, clientId: clientIdOf() });
}
