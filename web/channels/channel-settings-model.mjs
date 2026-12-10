// チャンネルのメモ・設定（web/ui/channels/ChannelSettingsDialog.tsx）の、画面を持たない部分。
// 保存する引数の組み立てと、送り先（そのチャンネルのホスト）の選び方。

/**
 * channels.update の引数。DM は名前・目的・作業フォルダー・メンバーを持たない（メモと通知だけ）。
 * 通知は変えたときだけ送る（送らなければ今のまま）
 * @param {object} channel Channel
 * @param {{ name: string, purpose: string, cwd: string, members: Iterable<string>, memo: string, notify: boolean }} form
 */
export function channelSettingsArgs(channel, form) {
  const args = { channelId: channel.id, memo: form.memo };
  if (form.notify !== (channel.notify !== false)) args.notify = form.notify;
  if (channel.kind !== 'dm') {
    Object.assign(args, { name: form.name.trim() || channel.name, purpose: form.purpose, cwd: form.cwd || null, members: [...form.members] });
  }
  return args;
}

/** 保存する。今見ている面がほかのホストでも、チャンネルの持ち主のホスト（channel.hostId）へ送る */
export function saveChannelSettings(host, channel, args) {
  return host.invokeOn ? host.invokeOn(channel?.hostId, 'channels.update', args) : host.invoke('channels.update', args);
}
