// チャンネルのメモ・設定（web/ui/channels/ChannelSettingsDialog.tsx）の、画面を持たない部分。
// 保存する引数の組み立てと、送り先（そのチャンネルのホスト）の選び方。

/**
 * channels.update の引数。DM は名前・目的・作業フォルダー・メンバーを持たない（メモと通知だけ）。
 * 通知は変えたときだけ送る（送らなければ今のまま）。人（第 2 段 A5。uid の並び）も、変えたときだけ送る
 * （送らなければ今のまま。同意の無い PC では人の欄が無いので送らない）
 * @param {object} channel Channel
 * @param {{ name: string, purpose: string, cwd: string, members: Iterable<string>, memo: string, notify: boolean,
 *   people?: Iterable<string>|null, peopleBefore?: Iterable<string>|null }} form
 */
export function channelSettingsArgs(channel, form) {
  const args = { channelId: channel.id, memo: form.memo };
  if (form.notify !== (channel.notify !== false)) args.notify = form.notify;
  if (channel.kind !== 'dm') {
    Object.assign(args, { name: form.name.trim() || channel.name, purpose: form.purpose, cwd: form.cwd || null, members: [...form.members] });
    if (form.people && peopleChanged(form.peopleBefore ?? [], form.people)) args.people = [...new Set(form.people)];
  }
  return args;
}

/** 人の顔ぶれが変わったか（並びの順は問わない） */
export function peopleChanged(before, after) {
  const a = new Set(before), b = new Set(after);
  return a.size !== b.size || [...a].some((uid) => !b.has(uid));
}

/**
 * 「名前で追加」の候補。打った字を名前に含む人（大文字・小文字を問わない）。名前の無い人は uid で探せる。もう入っている人は出さない
 * @param {{ uid: string, name: string|null }[]} candidates
 * @param {Iterable<string>} inside 入っている人の uid
 * @param {string} query
 * @param {number} [max]
 */
export function matchPeople(candidates, inside, query, max = 6) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return [];
  const have = new Set(inside);
  return (candidates ?? []).filter((p) => p?.uid && !have.has(p.uid) && (p.name ?? p.uid).toLowerCase().includes(q)).slice(0, max);
}

/** 保存する。今見ている面がほかのホストでも、チャンネルの持ち主のホスト（channel.hostId）へ送る */
export function saveChannelSettings(host, channel, args) {
  return host.invokeOn ? host.invokeOn(channel?.hostId, 'channels.update', args) : host.invoke('channels.update', args);
}
