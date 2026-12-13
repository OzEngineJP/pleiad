// チャンネルの人（第 2 段 A5）。組織のチャンネルに入っている人と、足せる人（組織の名簿）を channels.people で読む。
// ホストが 設定 › 共有 で同意していない PC（組織のクラウドは同意なしで出す）・個人のチャンネル・DM は enabled: false で、人は出さない（今の画面のまま）。
// 出すかはホストが決める（core/ops/channels.mjs の channels.people。画面は enabled を見るだけ）
// 名前は名簿の表示名だけ（メールは出さない）。名前の無い人は @ の候補に出さない（字で打てない）

/** 人を出さないときの形 */
export const PEOPLE_OFF = Object.freeze({ enabled: false, people: [], candidates: [], canRemove: false });

/** 人を読むチャンネルか（組織のチャンネル。個人・DM・一時チャットは読まない） */
export const hasPeople = (channel) => Boolean(channel && channel.kind === 'channel' && channel.workspaceId && !channel.home);

/**
 * channels.people を読む。読めない・人を読まないチャンネルは PEOPLE_OFF
 * @param {any} host invoke と（ホストを選ぶチャンネルでは）invokeOn を持つもの
 * @param {object|null} channel
 */
export async function loadChannelPeople(host, channel) {
  if (channel?.kind === 'direct') return { ...PEOPLE_OFF, enabled: true, people: channel.people, viewerUid: channel.viewerUid };
  if (!hasPeople(channel)) return PEOPLE_OFF;
  try {
    const args = { channelId: channel.id };
    const got = channel.hostId && host.invokeOn ? await host.invokeOn(channel.hostId, 'channels.people', args) : await host.invoke('channels.people', args);
    return got?.enabled ? { ...PEOPLE_OFF, ...got } : PEOPLE_OFF;
  } catch {
    return PEOPLE_OFF;
  }
}

/** 入っている人の顔ぶれの鍵（チャンネルの知らせで変わったら読み直す） */
export const peopleKey = (channel) => JSON.stringify((channel?.people ?? []).map((p) => p?.uid ?? null));

/** uid → { name } の引き方（post.mjs の ctx.person）。名簿で引けなければ null */
export function personLookup(state) {
  const names = new Map([...(state?.people ?? []), ...(state?.candidates ?? [])].filter((p) => p?.uid).map((p) => [p.uid, p]));
  return (uid) => {
    const p = names.get(uid);
    return p?.name ? { name: p.name } : null;
  };
}

/**
 * 画面から見た人の決め方。uid の無い投稿・requesterUid の無いターン（前からのデータ）はホストのオーナーの uid として読む。
 * ownerUid: ホストのオーナー（channels.people。同意の無い PC・個人のチャンネル・Plus でないホストは null）。
 * selfUid: この画面の人（channels.people の viewerUid。無ければログインしている自分 = loggedInUid）
 */
export function viewSides(state, loggedInUid) {
  const on = Boolean(state?.enabled);
  return { ownerUid: (on && state.ownerUid) || null, selfUid: (on && state.viewerUid) || loggedInUid || null };
}

/** その人の uid（無ければホストのオーナー。オーナーも分からなければ null）と、画面の人か。uid が決まらないのはオーナーの画面の今までの読み方で、画面の人 */
export function whoIs(uid, sides) {
  const who = (typeof uid === 'string' && uid) || sides.ownerUid || null;
  return { uid: who, you: who ? who === sides.selfUid : true };
}

/**
 * bot のターンの投稿に、呼んだ人（「〇〇さんの依頼」。第 2 段 A7）を出すか。人の入る組織のチャンネル（同意した PC・クラウド）で、
 * 画面の人のほかの人が入っているとき、またはほかの人が呼んだターン。画面の人だけ・個人・DM・同意の無い PC は今のまま出さない
 */
export function showsRequester(state, selfUid, turn) {
  if (!state?.enabled || !turn) return false;
  return Boolean(turn.requesterUid && turn.requesterUid !== selfUid) || (state.people ?? []).some((p) => p?.uid && p.uid !== selfUid);
}

/**
 * 入力欄の塊（顔＋名前＋×）にする人（自分を除く、名前のある人）。avatarVersion は顔の画像の版（名簿が持っていれば）。
 * youName を渡すと、人が 1 人もいないとき（@ の一覧に「あなた」が出るとき）だけ、自分あての `@あなた`（you: true）も足す
 */
export function blockPeopleOf(state, selfUid, youName = '') {
  const folks = state?.enabled
    ? state.people.filter((p) => p?.uid && p.uid !== selfUid && typeof p.name === 'string' && p.name.trim())
      .map((p) => ({ uid: p.uid, name: p.name, avatarVersion: typeof p.avatarVersion === 'number' ? p.avatarVersion : null }))
    : [];
  return !folks.length && youName ? [{ uid: 'you', name: youName, you: true }] : folks;
}

/**
 * @ の一覧の人の行（自分を除く。名前の無い人は出さない）。顔は PersonFace（MentionList.tsx の person）
 * @returns {{ id: string, name: string, icon: string, person: true, uid: string, hint: string }[]}
 */
export function personCandidates(state, selfUid) {
  return blockPeopleOf(state, selfUid).map((p) => ({ id: `person:${p.uid}`, name: p.name, icon: [...p.name][0] ?? '?', person: true, uid: p.uid, hint: '' }));
}

/**
 * @ の一覧（チャンネル）。人がいれば見出しは「メンバー」で、人が先・bot が後（自分は出さない）。
 * 人がいなければ今の並び（@here・@everyone・bot・あなた）のまま。
 * @param {{ people: object|null, selfUid?: string|null, memberBots: object[], bots: object[], botRow: (b: object) => object,
 *   you: () => object, t: (key: string) => string }} o
 */
export function mentionCandidates({ people, selfUid = null, memberBots, bots, botRow, you, t }) {
  const folks = personCandidates(people, selfUid);
  if (!folks.length) {
    return [
      // @here・@everyone は、呼べる bot が 1 体もいないとき（0 体で 0 人宛てになる）は出さない
      ...(memberBots.length ? [
        { id: 'here', name: 'here', icon: '@', glyph: true, hint: t('channels:feed.mention.here') },
        { id: 'everyone', name: 'everyone', icon: '@', glyph: true, hint: t('channels:feed.mention.everyone') },
      ] : []),
      ...bots.map(botRow),
      you(),
    ];
  }
  return [
    { id: 'here', name: 'here', icon: '@', glyph: true, hint: t('channels:feed.mention.herePeople') },
    { id: 'everyone', name: 'everyone', icon: '@', glyph: true, hint: t('channels:feed.mention.everyonePeople') },
    ...folks,
    ...bots.map(botRow),
  ];
}
