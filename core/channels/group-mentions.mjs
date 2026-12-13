import { EVERYONE, HERE, YOU, personMention } from './mentions.mjs';
import { channelPeople, humanUid } from './types.mjs';

/** here の人の範囲（この 1 日にチャンネルへ書いた人。第 2 段 A4） */
export const HERE_PEOPLE_MS = 24 * 60 * 60 * 1000;

/**
 * 投稿の時点のメンバーとスレッドの発言者から、集団宛てを bot ID と人の印に解く。
 *   bot: everyone = メンバー全員、here = そのスレッドで書いた bot
 *   人（第 2 段 A4）: everyone = チャンネルの人全員（channelPeople）、here = この 1 日にチャンネルへ書いた人。書いた本人は入れない。
 *     人の印はオーナーが 'you'、ほかの人が personMention(uid)。オーナー 1 人の間は、書くのもオーナーなので人は 0 人（今までと同じ）
 * opts: { ownerUid?, author?（書いた人。{ kind: 'human', uid? }）, now? }
 * @returns {Promise<{ groups: boolean, botIds: string[], people: string[] }>}
 */
export async function groupTargets(channels, channel, threadId, mentions, { botsOnly = false, ownerUid = null, author = { kind: 'human' }, now = Date.now() } = {}) {
  const groups = mentions.includes(HERE) || mentions.includes(EVERYONE);
  if (!groups || channel?.kind === 'dm') return { groups: false, botIds: [], people: [] };
  const members = channel.members ?? [];
  const keyOf = (uid) => (!uid || (ownerUid && uid === ownerUid) ? YOU : personMention(uid));
  const self = author?.kind === 'human' ? keyOf(humanUid(author)) : null;
  const inChannel = botsOnly ? [] : channelPeople(channel, ownerUid).map((p) => keyOf(p.uid));
  const others = (keys) => [...new Set(keys)].filter((k) => k !== self);
  if (mentions.includes(EVERYONE)) return { groups: true, botIds: [...members], people: others(inChannel) };

  // here の人: この 1 日にチャンネル（流れ・どのスレッドでも）へ書いた人のうち、チャンネルの人
  let wrote = [];
  if (!botsOnly) {
    try { wrote = (await channels.peopleWhoWrote?.({ channelId: channel.id, since: now - HERE_PEOPLE_MS })) ?? []; } catch { wrote = []; }
  }
  const people = others(wrote.map(keyOf).filter((k) => inChannel.includes(k)));
  if (!threadId) return { groups: true, botIds: [], people };

  const spoke = new Set();
  let before;
  do {
    const page = await channels.read({ channelId: channel.id, threadId, before, limit: 100 });
    for (const post of page.posts ?? []) if (!post.deletedAt && post.author?.kind === 'bot') spoke.add(post.author.botId);
    before = page.nextBefore;
  } while (before);
  return { groups: true, botIds: members.filter((id) => spoke.has(id)), people };
}

export const expandGroups = (mentions, botIds, people = []) => [...new Set([...mentions, ...botIds, ...people])];
