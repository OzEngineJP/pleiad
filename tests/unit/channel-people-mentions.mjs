// 人ごとの未読・@・通知（第 2 段 A4。docs/specs/host.md）。
// 偽の 2 人目（メンバー）を置いて、@<表示名>・everyone・here・通知の 3 段（all / mentions / off）を確かめる。
// オーナー 1 人の間の数え方（未読・@あなた・ベルの数）が今までと変わらないことも確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces } from '../lib/places.mjs';
import { parseMentions, personMention, mentionedPerson, isBotMention, isPersonMention, stripLeadingMentions } from '../../core/channels/mentions.mjs';
import { groupTargets, expandGroups, HERE_PEOPLE_MS } from '../../core/channels/group-mentions.mjs';
import { personNotify, normalizePeople } from '../../core/channels/types.mjs';
import { createNotifications } from '../../core/notifications.mjs';
import { createNotificationSources } from '../../core/notification-sources.mjs';
import { findMentionBlocks } from '../../web/channels/mention-blocks.mjs';

export const name = 'channel-people-mentions';
export const title = '人ごとの未読・@・通知: @<表示名>・everyone・here・通知の 3 段（オーナー 1 人の数え方は変えない）';

const OWNER = 'u_owner';
const MEMBER = 'u_hanako';
const LOUD = 'u_all';
const QUIET = 'u_off';
const BOT = { kind: 'bot', botId: 'b_owl' };
const BOTS = [{ id: 'b_owl', name: 'owl' }];
const DIRECTORY = [{ uid: OWNER, name: '梅' }, { uid: MEMBER, name: '花子' }, { uid: LOUD, name: 'Loud' }, { uid: QUIET, name: 'Quiet' }, { uid: 'u_out', name: '外の人' }];
const H = (uid) => (uid ? { kind: 'human', uid } : { kind: 'human' });

export default async function (t) {
  // ---- 印（純粋）
  t.ok('印: person:<uid> の作りと読み・bot の印との見分け',
    personMention(MEMBER) === `person:${MEMBER}` && mentionedPerson(`person:${MEMBER}`) === MEMBER && mentionedPerson('person:') === null && mentionedPerson('you') === null
    && isPersonMention('you') && isPersonMention(personMention(MEMBER)) && !isPersonMention('b_owl')
    && isBotMention('b_owl') && !isBotMention('you') && !isBotMention('here') && !isBotMention('everyone') && !isBotMention(personMention(MEMBER)));

  // ---- @<表示名> → uid
  const people = DIRECTORY.filter((p) => p.uid !== 'u_out');
  const m1 = parseMentions('@花子 見てください。@梅 も', BOTS, { people, ownerUid: OWNER });
  t.ok('@<表示名>: チャンネルの人はその人の印、オーナーの名前は you', m1.mentions.includes(personMention(MEMBER)) && m1.mentions.includes('you') && m1.uids.includes(MEMBER) && m1.you, JSON.stringify(m1));
  const m2 = parseMentions('@あなた と @owl と @花子', BOTS, { people, ownerUid: OWNER });
  t.ok('@あなた は今までどおり you・bot は botIds・人は botIds に入らない', m2.mentions.includes('you') && m2.botIds.join() === 'b_owl' && m2.mentions.includes(personMention(MEMBER)), JSON.stringify(m2));
  const m3 = parseMentions('@花子 見て', BOTS);
  t.ok('人を渡さなければ（同意の無い PC では名簿が空）人の @ は解かない（今までと同じ）', m3.mentions.length === 0, JSON.stringify(m3));
  const clash = parseMentions('@owl へ', BOTS, { people: [{ uid: 'u_owl', name: 'owl' }], ownerUid: OWNER });
  t.ok('bot と同じ名前の人は bot を先に見る（bot の呼び出しを人が奪わない）', clash.mentions.join() === 'b_owl', JSON.stringify(clash));
  t.ok('stripLeadingMentions: 人の @ も頭から外す', stripLeadingMentions('@花子 おはよう', BOTS, people).trim() === 'おはよう' && stripLeadingMentions('@花子 おはよう', BOTS).trim() === '@花子 おはよう');

  // ---- everyone・here（人）
  const now = 1_000_000_000;
  const channel = { id: 'c1', kind: 'channel', createdAt: 0, members: ['b_owl'], people: normalizePeople([{ uid: OWNER, addedAt: 1 }, { uid: MEMBER, addedAt: 1 }, { uid: LOUD, addedAt: 1 }]) };
  const fakeChannels = (wrote) => ({ peopleWhoWrote: async ({ since }) => (since === now - HERE_PEOPLE_MS ? wrote : []), read: async () => ({ posts: [] }) });
  const ev = await groupTargets(fakeChannels([]), channel, null, ['everyone'], { ownerUid: OWNER, author: H(), now });
  t.ok('everyone（オーナーが書いた）: チャンネルの人全員から書いた本人を除く', ev.people.sort().join() === [personMention(LOUD), personMention(MEMBER)].sort().join() && ev.botIds.join() === 'b_owl', JSON.stringify(ev));
  const evM = await groupTargets(fakeChannels([]), channel, null, ['everyone'], { ownerUid: OWNER, author: H(MEMBER), now });
  t.ok('everyone（メンバーが書いた）: オーナーは you、本人は入らない', evM.people.includes('you') && !evM.people.includes(personMention(MEMBER)) && evM.people.includes(personMention(LOUD)), JSON.stringify(evM));
  const here = await groupTargets(fakeChannels([null, MEMBER, 'u_out']), channel, null, ['here'], { ownerUid: OWNER, author: H(LOUD), now });
  t.ok('here: この 1 日に書いた人のうちチャンネルの人だけ（外の人・書いていない人は入らない）', here.people.sort().join() === [personMention(MEMBER), 'you'].sort().join(), JSON.stringify(here));
  const solo = await groupTargets(fakeChannels([null]), { ...channel, people: undefined }, null, ['everyone'], { ownerUid: OWNER, author: H(), now });
  t.ok('オーナー 1 人のチャンネル: everyone の人は 0 人（今までと同じ）', solo.people.length === 0 && expandGroups(['everyone'], solo.botIds, solo.people).join() === 'everyone,b_owl', JSON.stringify(solo));

  // ---- 通知の 3 段の読み
  t.ok('normalizePeople: 3 段でない notify は断る', (() => { try { normalizePeople([{ uid: 'u_bad', addedAt: 1, notify: 'loud' }]); return false; } catch { return true; } })());
  // 壊れた値（手で書き換えた index.json など）が残っていても読める
  const levels = { ...channel, notify: false, people: [...normalizePeople([{ uid: MEMBER, addedAt: 1, notify: 'all' }, { uid: LOUD, addedAt: 1 }, { uid: QUIET, addedAt: 1, notify: 'off' }]), { uid: 'u_bad', addedAt: 1, notify: 'loud' }] };
  t.ok('personNotify: 欄の値・無ければ mentions・オーナーはチャンネルの notify: false で off',
    personNotify(levels, MEMBER, OWNER) === 'all' && personNotify(levels, LOUD, OWNER) === 'mentions' && personNotify(levels, QUIET, OWNER) === 'off'
    && personNotify(levels, 'u_bad', OWNER) === 'mentions' && personNotify(levels, OWNER, OWNER) === 'off' && personNotify(channel, null, OWNER) === 'mentions');

  t.ok('personNotify: DM に残った notify: false は効かない（DM の通知設定は無い）', personNotify({ ...channel, kind: 'dm', notify: false }, OWNER, OWNER) === 'mentions'
    && personNotify({ ...channel, kind: 'channel', notify: false }, OWNER, OWNER) === 'off');

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'channel-people-mentions-'));
  const closers = [];
  try {
    // ---- サービス: 人ごとの未読・@
    let clock = 10_000;
    const personReads = [];
    const svc = createChannelService({ places: memoryPlaces(), dir: path.join(tmp, 'svc', 'channels'), now: () => (clock += 10), ownerUid: () => OWNER, listBots: async () => BOTS, listPeople: async () => DIRECTORY, hooks: { personRead: (r) => personReads.push(r) } });
    closers.push(() => svc.close());
    await svc.start();
    const ch = await svc.create({ name: 'team' }, H());
    await svc.update({ channelId: ch.id, people: [{ uid: MEMBER, addedBy: OWNER, addedAt: clock }] }, H());
    const call = await svc.post({ channelId: ch.id, text: '@花子 これ見てください' }, H());
    t.ok('投稿: @<表示名> は person:<uid> で残る', call.mentions?.includes(personMention(MEMBER)), JSON.stringify(call.mentions));
    await svc.post({ channelId: ch.id, text: '報告です' }, BOT);
    const asMember = (await svc.list({ uid: MEMBER })).find((c) => c.id === ch.id);
    t.ok('list（メンバー）: オーナーと bot の投稿が未読、@花子 が @ の 1 件', asMember.unread === 2 && asMember.mentions === 1, JSON.stringify(asMember));
    const asOwner = (await svc.list()).find((c) => c.id === ch.id);
    t.ok('list（オーナー）: 自分の投稿は数えず、メンバーへの @ は自分の @ に数えない', asOwner.unread === 1 && asOwner.mentions === 0, JSON.stringify(asOwner));
    const reply = await svc.post({ channelId: ch.id, text: '@梅 確認しました' }, H(MEMBER));
    t.ok('メンバーの投稿の @<オーナーの名前> は you', reply.mentions?.includes('you'), JSON.stringify(reply.mentions));
    const ownerAfter = (await svc.list()).find((c) => c.id === ch.id);
    t.ok('list（オーナー）: メンバーの投稿は未読で、@ に数える', ownerAfter.unread === 2 && ownerAfter.mentions === 1, JSON.stringify(ownerAfter));
    const memberAfter = (await svc.list({ uid: MEMBER })).find((c) => c.id === ch.id);
    t.ok('list（メンバー）: 自分の投稿は数えない', memberAfter.unread === 2 && memberAfter.mentions === 1, JSON.stringify(memberAfter));
    await svc.markRead({ channelId: ch.id, at: clock, uid: MEMBER });
    const memberRead = (await svc.list({ uid: MEMBER })).find((c) => c.id === ch.id);
    const ownerStill = (await svc.list()).find((c) => c.id === ch.id);
    t.ok('既読は人ごと: メンバーが読んでもオーナーの未読は残る', memberRead.unread === 0 && memberRead.mentions === 0 && ownerStill.unread === 2, JSON.stringify([memberRead, ownerStill]));
    t.ok('メンバーの既読は hooks.personRead へ（その人宛ての通知の行を既読にする）', personReads.some((r) => r.uid === MEMBER && r.channelId === ch.id && r.threadId === null));
    // スレッドの既読も人ごと
    await svc.post({ channelId: ch.id, threadId: call.id, text: 'スレッドの返事' }, BOT);
    const threadOf = async (uid) => (await svc.threadIndex({ channelId: ch.id, uid })).threads.find((th) => th.threadId === call.id);
    t.ok('スレッド: 返事はメンバーにもオーナーにも未読', (await threadOf(MEMBER))?.unread === true && (await threadOf(undefined))?.unread === true);
    await svc.markRead({ channelId: ch.id, threadId: call.id, at: clock, uid: MEMBER });
    t.ok('スレッド: メンバーが読んでもオーナーのスレッドは未読のまま', (await threadOf(MEMBER))?.unread === false && (await threadOf(undefined))?.unread === true);
    // here の人の元
    const wrote = await svc.peopleWhoWrote({ channelId: ch.id, since: 0 });
    t.ok('peopleWhoWrote: 書いた人（オーナーは null）', wrote.includes(null) && wrote.includes(MEMBER) && wrote.length === 2, JSON.stringify(wrote));

    // ---- 人の @ は、同意した PC でだけ解く（server の listPeople は sharedHostOn のときだけ名簿を返し、同意の無い PC では空）。
    // 同意の前・外した後は、チャンネルに人が残っていても解かない
    let consented = false;
    const gated = createChannelService({ places: memoryPlaces(), dir: path.join(tmp, 'gated', 'channels'), now: () => (clock += 10), ownerUid: () => OWNER, listBots: async () => BOTS,
      listPeople: async () => (consented ? DIRECTORY : []) });
    closers.push(() => gated.close());
    await gated.start();
    const gc = await gated.create({ name: 'gated' }, H());
    await gated.update({ channelId: gc.id, people: [{ uid: MEMBER, addedBy: OWNER, addedAt: clock }] }, H());
    const beforeConsent = await gated.post({ channelId: gc.id, text: '@花子 同意の前' }, H());
    consented = true;
    const afterConsent = await gated.post({ channelId: gc.id, text: '@花子 同意の後' }, H());
    consented = false;
    const afterWithdraw = await gated.post({ channelId: gc.id, text: '@花子 同意を外した後' }, H());
    t.ok('人の @: 同意の前・外した後（名簿が空）は解かず、同意している間だけ person:<uid> になる',
      !(beforeConsent.mentions ?? []).includes(personMention(MEMBER)) && afterConsent.mentions?.includes(personMention(MEMBER))
      && !(afterWithdraw.mentions ?? []).includes(personMention(MEMBER)), JSON.stringify([beforeConsent.mentions, afterConsent.mentions, afterWithdraw.mentions]));

    // ---- 回帰: オーナー 1 人のチャンネル（people が無い・人を渡さない）の数え方は今までと同じ
    const soloPlaces = memoryPlaces();
    const solo2 = createChannelService({ places: soloPlaces, dir: path.join(tmp, 'solo', 'channels'), now: () => (clock += 10), ownerUid: () => OWNER, listBots: async () => BOTS });
    closers.push(() => solo2.close());
    await solo2.start();
    const sc = await solo2.create({ name: 'solo' }, H());
    await solo2.post({ channelId: sc.id, text: '人の投稿は未読に数えない' }, H());
    await solo2.post({ channelId: sc.id, text: '@花子 は解かない' }, H(OWNER));
    await solo2.post({ channelId: sc.id, text: '報告です' }, BOT);
    const mine = await solo2.post({ channelId: sc.id, text: '@あなた 確認してください' }, BOT);
    const soloRow = (await solo2.list()).find((c) => c.id === sc.id);
    const soloAsOwner = (await solo2.list({ uid: OWNER })).find((c) => c.id === sc.id);
    t.ok('回帰（オーナー 1 人）: 未読は人以外の投稿 2 件・@あなた 1 件。uid にオーナーを渡しても同じ', soloRow.unread === 2 && soloRow.mentions === 1 && soloAsOwner.unread === 2 && soloAsOwner.mentions === 1, JSON.stringify([soloRow, soloAsOwner]));
    const evs = [];
    const solo3 = createChannelService({ places: soloPlaces, dir: path.join(tmp, 'solo', 'channels'), now: () => (clock += 10), ownerUid: () => OWNER, listBots: async () => BOTS, emit: (e) => evs.push(e) });
    closers.push(() => solo3.close());
    await solo3.markRead({ channelId: sc.id, at: mine.at });
    t.ok('回帰（オーナー 1 人）: オーナーの既読は今までどおり channelRead を出して 0 件にする', evs.some((e) => e.type === 'channelRead' && e.channelId === sc.id) && (await solo3.list()).find((c) => c.id === sc.id).unread === 0);

    // ---- 通知: 受け手ごとに 1 行・3 段
    let nClock = 50_000;
    const inbox = createNotifications({ dataDir: path.join(tmp, 'notify'), now: () => nClock });
    closers.push(() => inbox.close());
    const nChannel = { id: 'c_n', kind: 'channel', name: 'dev', createdAt: 0, people: normalizePeople([{ uid: MEMBER, addedAt: 1 }, { uid: LOUD, addedAt: 1, notify: 'all' }, { uid: QUIET, addedAt: 1, notify: 'off' }]) };
    const fakeSvc = { get: async ({ channelId }) => (channelId === nChannel.id ? nChannel : null), getPost: async () => null };
    const sources = createNotificationSources({ inbox, store: { get: async () => null }, channels: () => fakeSvc, bots: () => ({ get: async () => ({ name: 'owl' }) }), ownerUid: () => OWNER });
    const at = () => (nClock += 10);
    const postEvent = (id, extra) => ({ type: 'channelPost', channelId: nChannel.id, op: 'add', post: { id, channelId: nChannel.id, threadId: null, at: at(), text: '', ...extra } });
    const ownerBell = () => inbox.counts().unread;
    const forPerson = (uid) => inbox.list({ recipientUid: uid }).items;
    const bellBefore = ownerBell();
    // オーナーが 3 人に @
    await sources.observe(postEvent('p_all3', { author: H(OWNER), mentions: [personMention(MEMBER), personMention(LOUD), personMention(QUIET)] }));
    t.ok('mentions（既定）: @ された人に 1 行', forPerson(MEMBER).length === 1 && forPerson(MEMBER)[0].target.postId === 'p_all3');
    t.ok('all: @ された人に 1 行', forPerson(LOUD).length === 1);
    t.ok('off: @ されても載せない', forPerson(QUIET).length === 0);
    t.ok('ほかの人宛ての行はオーナーのベルに出さない・数えない', ownerBell() === bellBefore && !inbox.list().items.some((x) => x.target.postId === 'p_all3'));
    // @ の無い投稿
    await sources.observe(postEvent('p_plain', { author: BOT, mentions: [] }));
    t.ok('all: @ の無い投稿も載せる・mentions と off は載せない', forPerson(LOUD).some((x) => x.target.postId === 'p_plain') && !forPerson(MEMBER).some((x) => x.target.postId === 'p_plain') && !forPerson(QUIET).some((x) => x.target.postId === 'p_plain'));
    await sources.observe({ ...postEvent('p_plain', { author: BOT, mentions: [] }), op: 'edit' });
    t.ok('同じ投稿を何度渡しても 1 人 1 行（dedupe）', forPerson(LOUD).filter((x) => x.target.postId === 'p_plain').length === 1);
    // 書いた本人には載せない
    await sources.observe(postEvent('p_self', { author: H(LOUD), mentions: [personMention(LOUD), personMention(MEMBER)] }));
    t.ok('書いた本人には載せない（all でも）・@ された人には載せる', !forPerson(LOUD).some((x) => x.target.postId === 'p_self') && forPerson(MEMBER).some((x) => x.target.postId === 'p_self'));
    // メンバーが @オーナー
    await sources.observe(postEvent('p_to_owner', { author: H(MEMBER), mentions: ['you'] }));
    t.ok('メンバーの投稿の @あなた はオーナーのベルに載せる', inbox.list({ filter: 'mention' }).items.some((x) => x.target.postId === 'p_to_owner'));
    // 回帰: オーナー自身の投稿の 'you'（uid 無し・オーナーの uid）は載せない。bot の @あなた は載せる
    await sources.observe(postEvent('p_owner_self', { author: H(), mentions: ['you'] }));
    await sources.observe(postEvent('p_owner_uid', { author: H(OWNER), mentions: ['you'] }));
    await sources.observe(postEvent('p_bot_you', { author: BOT, mentions: ['you'] }));
    const ownerMentions = inbox.list({ filter: 'mention' }).items.map((x) => x.target.postId);
    t.ok('回帰: オーナーの投稿の @あなた は載せず、bot の @あなた は今までどおり載せる', !ownerMentions.includes('p_owner_self') && !ownerMentions.includes('p_owner_uid') && ownerMentions.includes('p_bot_you'), JSON.stringify(ownerMentions));
    // 人の既読はその人の行だけ
    const ownerUnread = ownerBell();
    await sources.personRead({ uid: MEMBER, channelId: nChannel.id, threadId: null, readAt: nClock });
    t.ok('personRead: その人の行だけ既読にし、オーナーとほかの人の行は残す', inbox.counts(MEMBER).unread === 0 && inbox.counts(LOUD).unread > 0 && ownerBell() === ownerUnread);
    // オーナーの既読（channelRead）はほかの人の行を既読にしない
    await sources.observe({ type: 'channelRead', channelId: nChannel.id, readAt: nClock });
    t.ok('channelRead（オーナーの既読）はほかの人の行を既読にしない', ownerBell() === 0 && inbox.counts(LOUD).unread > 0);
    // 投稿を消すと人ごとの行も消える
    await sources.observe({ type: 'channelPost', channelId: nChannel.id, op: 'delete', post: { id: 'p_all3', channelId: nChannel.id, deletedAt: at() } });
    t.ok('投稿を消すと、その投稿の人ごとの行も消える', !forPerson(MEMBER).some((x) => x.target.postId === 'p_all3') && !forPerson(LOUD).some((x) => x.target.postId === 'p_all3'));
    // 「すべて既読」はオーナーの分だけ
    await sources.observe(postEvent('p_late', { author: BOT, mentions: ['you', personMention(MEMBER)] }));
    inbox.markRead({ all: true });
    t.ok('すべて既読（オーナー）はほかの人の行を既読にしない', ownerBell() === 0 && inbox.counts(MEMBER).unread === 1);
    // people の無いチャンネルは何も足さない
    const soloInbox = createNotifications({ dataDir: path.join(tmp, 'notify-solo'), now: () => nClock });
    closers.push(() => soloInbox.close());
    const soloSources = createNotificationSources({ inbox: soloInbox, store: { get: async () => null }, channels: () => ({ get: async () => ({ id: 'c_s', kind: 'channel', name: 's' }), getPost: async () => null }), ownerUid: () => OWNER });
    await soloSources.observe({ type: 'channelPost', channelId: 'c_s', op: 'add', post: { id: 'p_s', channelId: 'c_s', threadId: null, at: at(), author: BOT, mentions: ['you'], text: '' } });
    await soloSources.observe({ type: 'channelPost', channelId: 'c_s', op: 'add', post: { id: 'p_s2', channelId: 'c_s', threadId: null, at: at(), author: BOT, mentions: [], text: '' } });
    t.ok('回帰（オーナー 1 人）: 行は bot の @あなた の 1 件だけ', soloInbox.list().items.length === 1 && soloInbox.counts().unread === 1);

    // ---- 入力欄の人の宛先（青い字の塊）
    const blocks = findMentionBlocks('@owl と @花子 へ', BOTS, { people: [{ uid: MEMBER, name: '花子' }] });
    t.ok('入力欄: bot は bot の塊、人は人の塊', blocks.length === 2 && blocks[0].bot?.id === 'b_owl' && blocks[1].person?.uid === MEMBER, JSON.stringify(blocks));
    t.ok('入力欄: 人を渡さなければ今までどおり bot だけ', findMentionBlocks('@owl と @花子 へ', BOTS).length === 1);
  } finally {
    for (const close of closers) await close();
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
