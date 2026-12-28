// 組織のチャンネルの人（第 2 段 A5）: 足す・外す・消すの権限、人と bot で 50 の上限、同意の無い PC で人を出さないこと、
// 組織のチャンネルの投稿は書いた本人だけが直せる・消せること、@ の候補の並び（人が先・bot が後）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChannelService, LIMITS } from '../../core/channels/service.mjs';
import { memoryPlaces } from '../lib/places.mjs';
import { canRemovePeople, mergePeople } from '../../core/channels/types.mjs';
import { createFixedScopeNarrow, createOpsNarrow } from '../../core/ops/workspace-scope.mjs';
import { createNotificationSources } from '../../core/notification-sources.mjs';
import { registry } from '../../core/ops/index.mjs';
import { approvalChange } from '../../web/setting-change.mjs';
import { mentionCandidates, personCandidates, personLookup, blockPeopleOf, peopleKey, PEOPLE_OFF, showsRequester, viewSides, whoIs } from '../../web/channels/channel-people.mjs';
import { channelSettingsArgs, matchPeople, peopleChanged } from '../../web/channels/channel-settings-model.mjs';

export const name = 'channel-members';
export const title = '組織のチャンネルの人: 足す・外す・消すの権限、人と bot で 50 まで、同意の無い PC でも出す、投稿は本人だけが直す・消す、@ の候補は人が先';

const OWNER = 'u_owner';     // ホストのオーナー（組織では member）
const MEMBER = 'u_member';   // チャンネルに招かれる人（member）
const ADMIN = 'u_admin';     // 組織の admin（チャンネルには居ない）
const OTHER = 'u_other';     // 組織の member（チャンネルには居ない）
const ROSTER = [
  { uid: OWNER, role: 'member', name: 'オーナー' },
  { uid: MEMBER, role: 'member', name: '佐藤' },
  { uid: ADMIN, role: 'admin', name: '田中' },
  { uid: OTHER, role: 'member', name: '鈴木' },
];

export default async function (t) {
  // ---- 純粋な決まり
  const ch = { id: 'c', kind: 'channel', createdBy: MEMBER, people: [{ uid: MEMBER, addedBy: OWNER, addedAt: 1 }] };
  t.ok('canRemovePeople: 作った人・owner・admin は外せ、ほかの member は外せない',
    canRemovePeople(ch, { uid: MEMBER, ownerUid: OWNER, role: 'member' })
      && canRemovePeople(ch, { uid: ADMIN, ownerUid: OWNER, role: 'admin' })
      && canRemovePeople(ch, { uid: OTHER, ownerUid: OWNER, role: 'owner' })
      && !canRemovePeople(ch, { uid: OWNER, ownerUid: OWNER, role: 'member' })
      && !canRemovePeople(ch, { uid: OTHER, ownerUid: OWNER, role: null }));
  t.ok('canRemovePeople: createdBy の無い今までのチャンネルはオーナーが作った人', canRemovePeople({ kind: 'channel' }, { uid: OWNER, ownerUid: OWNER }) && canRemovePeople({ kind: 'channel' }, {}));
  const merged = mergePeople(ch.people, [MEMBER, OTHER, OWNER, OTHER], { by: ADMIN, at: 9, ownerUid: OWNER });
  t.ok('mergePeople: 居る人は欄を残し、新しい人は足した人と時刻で足す。オーナー・重複は書かない',
    merged.length === 2 && merged[0].addedBy === OWNER && merged[0].addedAt === 1 && merged[1].uid === OTHER && merged[1].addedBy === ADMIN && merged[1].addedAt === 9, JSON.stringify(merged));

  // ---- 画面を持たない部分（@ の候補・設定の引数）
  const state = { enabled: true, people: [{ uid: OWNER, name: 'オーナー' }, { uid: MEMBER, name: '佐藤' }, { uid: 'u_noname', name: null }], candidates: [{ uid: OTHER, name: '鈴木' }], canRemove: true };
  const tk = (key) => key;
  const botRow = (b) => ({ id: b.id, name: b.name });
  const you = () => ({ id: 'you', name: 'あなた', you: true });
  const listed = mentionCandidates({ people: state, selfUid: OWNER, memberBots: [{ id: 'b1', name: 'Owl' }], bots: [{ id: 'b1', name: 'Owl' }], botRow, you, t: tk });
  t.ok('@ の候補: 人がいれば here・everyone・人（自分と名前の無い人は出さない）・bot の順で、「あなた」は出さない',
    listed.map((c) => c.id).join() === `here,everyone,person:${MEMBER},b1` && listed[0].hint === 'channels:feed.mention.herePeople' && listed[2].person === true && listed[2].uid === MEMBER,
    JSON.stringify(listed));
  const before = mentionCandidates({ people: PEOPLE_OFF, selfUid: OWNER, memberBots: [{ id: 'b1', name: 'Owl' }], bots: [{ id: 'b1', name: 'Owl' }], botRow, you, t: tk });
  t.ok('@ の候補: 同意の無い PC（PEOPLE_OFF）なら今の並び（here・everyone・bot・あなた）のまま',
    before.map((c) => c.id).join() === 'here,everyone,b1,you' && before[0].hint === 'channels:feed.mention.here' && !before.some((c) => c.person));
  const alone = mentionCandidates({ people: { ...state, people: [{ uid: OWNER, name: 'オーナー' }] }, selfUid: OWNER, memberBots: [], bots: [{ id: 'b1', name: 'Owl' }], botRow, you, t: tk });
  t.ok('@ の候補: 自分だけのチャンネルは今と同じ（bot が 0 体なら here・everyone は出さない）', alone.map((c) => c.id).join() === 'b1,you');
  t.ok('名前の引き方・入力欄の塊: 名簿の名前、名前の無い人と自分は塊にしない',
    personLookup(state)(OTHER)?.name === '鈴木' && personLookup(state)('u_noname') === null && personLookup(PEOPLE_OFF)(MEMBER) === null
      && JSON.stringify(blockPeopleOf(state, OWNER)) === JSON.stringify([{ uid: MEMBER, name: '佐藤', avatarVersion: null }]) && blockPeopleOf(PEOPLE_OFF, OWNER).length === 0
      && personCandidates(state, MEMBER).map((c) => c.uid).join() === OWNER);
  {
    // 画面から見た人（uid の無い投稿・requesterUid の無いターンはホストのオーナー）
    const org = (viewerUid) => ({ ...state, ownerUid: OWNER, viewerUid });
    const ownerSide = viewSides(org(OWNER), OWNER), memberSide = viewSides(org(MEMBER), MEMBER);
    t.ok('viewSides・whoIs: uid の無い人はオーナー。オーナーの画面では「あなた」、メンバーの画面ではオーナー（自分は自分の uid だけ）',
      JSON.stringify(whoIs(undefined, ownerSide)) === JSON.stringify({ uid: OWNER, you: true })
        && JSON.stringify(whoIs(undefined, memberSide)) === JSON.stringify({ uid: OWNER, you: false })
        && whoIs(MEMBER, memberSide).you && !whoIs(MEMBER, ownerSide).you
        && viewSides(org(MEMBER), undefined).selfUid === MEMBER);
    t.ok('viewSides・whoIs: 人を読まない（同意の無い PC・個人）・オーナーが分からないときは今までどおり uid の無い人が「あなた」',
      JSON.stringify(whoIs(null, viewSides(PEOPLE_OFF, OWNER))) === JSON.stringify({ uid: null, you: true })
        && whoIs(OWNER, viewSides(PEOPLE_OFF, OWNER)).you && !whoIs(MEMBER, viewSides(PEOPLE_OFF, OWNER)).you
        && whoIs(null, viewSides({ ...state, ownerUid: null, viewerUid: null }, MEMBER)).you);
    t.ok('showsRequester: 画面の人だけのチャンネルは、その人が呼んだターン（オーナーの uid を載せたもの）に札を出さない',
      !showsRequester({ ...state, people: [{ uid: OWNER }] }, OWNER, { requesterUid: OWNER })
        && showsRequester({ ...state, people: [{ uid: OWNER }] }, OWNER, { requesterUid: MEMBER }));
  }
  t.ok('peopleKey: 人の顔ぶれが変われば変わる', peopleKey({ people: [{ uid: 'a' }] }) !== peopleKey({ people: [{ uid: 'a' }, { uid: 'b' }] }) && peopleKey({}) === peopleKey({ people: [] }));
  t.ok('名前で追加: 名前に含む人だけ、もう入っている人・名前の無い人は出さない',
    matchPeople([...state.candidates, ...state.people], [OWNER, MEMBER], '鈴').map((p) => p.uid).join() === OTHER && matchPeople(state.people, [], '').length === 0
      && matchPeople(state.people, [OWNER], '佐').map((p) => p.uid).join() === MEMBER);
  t.ok('名前の無い人（name が null）も落とさず、id で探せる（検索で例外にしない）',
    matchPeople(state.people, [], 'noname').map((p) => p.uid).join() === 'u_noname' && matchPeople(state.people, [], '佐').every((p) => p.uid !== 'u_noname'));
  const base = { name: 'n', purpose: '', cwd: '', members: [], memo: '', notify: true };
  const channel = { id: 'c1', kind: 'channel', name: 'n' };
  t.ok('設定の引数: 人は変えたときだけ送り、人の欄が無い（同意の無い PC）ときは送らない',
    !('people' in channelSettingsArgs(channel, base))
      && !('people' in channelSettingsArgs(channel, { ...base, people: [MEMBER, OWNER], peopleBefore: [OWNER, MEMBER] }))
      && JSON.stringify(channelSettingsArgs(channel, { ...base, people: [OWNER], peopleBefore: [OWNER, MEMBER] }).people) === JSON.stringify([OWNER])
      && peopleChanged([OWNER], [OWNER, OTHER]) && !peopleChanged([OWNER, MEMBER], [MEMBER, OWNER]));

  // ---- ops
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'channel-members-'));
  let clock = 1000;
  const dispatched = [];
  const service = createChannelService({ places: memoryPlaces(), hooks: { posted: p => dispatched.push(p) }, dir: path.join(tmp, 'channels'), now: () => (clock += 10), ownerUid: () => OWNER });
  try {
    await service.start();
    const HUMAN = { by: 'human', via: 'ui', local: true };
    let directoryCalls = 0;
    const directory = async (ws) => { directoryCalls += 1; return ws === 'w1' ? ROSTER : null; };
    const deps = (extra = {}) => ({
      locale: 'ja', channels: service, botOfSession: async () => null, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }), audit: () => {},
      ownerUid: () => OWNER, actorWorkspaceId: 'w1', directory, ...extra,
    });
    const run = (id, args, extra) => registry.invoke(HUMAN, id, args, deps(extra));
    // 同意した PC・組織のクラウド（server.mjs の sharedHostOn）。無いときは同意の無い PC
    const on = (extra = {}) => ({ sharedHost: true, ...extra });

    const as = uid => on({ actorUid: uid, narrow: createFixedScopeNarrow({
      workspaceId: 'w1', actorUid: uid, nonOwner: uid !== OWNER, access: async () => () => true,
      belongings: { channel: id => service.get({ channelId: id }) },
    }) });
    const [left, right] = await Promise.all([
      run('channels.direct', { uid: OTHER }, as(MEMBER)), run('channels.direct', { uid: MEMBER }, as(OTHER)),
    ]);
    t.ok('同時に両側から開いても同じ DM', left.ok && right.ok && left.result.id === right.result.id
      && left.result.name === '鈴木' && right.result.name === '佐藤', JSON.stringify([left, right]));
    const channelId = left.result.id;
    t.ok('本人と名簿外は選べない', !(await run('channels.direct', { uid: MEMBER }, as(MEMBER))).ok
      && !(await run('channels.direct', { uid: 'outside' }, as(MEMBER))).ok);
    const root = await run('channels.post', { channelId, text: '@bot hello' }, as(MEMBER));
    const reply = await run('channels.post', { channelId, threadId: root.result.id, text: 'reply' }, as(OTHER));
    t.ok('投稿・返信は bot の DM と別で、bot を起こさない', reply.ok && !dispatched.length && left.result.kind === 'direct' && !left.result.botId, JSON.stringify(reply));
    for (const uid of [OWNER, ADMIN]) {
      const list = await run('channels.list', {}, as(uid));
      t.ok('第三者には一覧・投稿・検索・書き込みを閉じる ' + uid, list.ok && !list.result.channels.some(c => c.id === channelId)
        && !(await run('channels.read', { channelId }, as(uid))).ok
        && !(await run('channels.post', { channelId, text: 'blocked' }, as(uid))).ok
        && !(await run('channels.search', { query: 'hello' }, as(uid))).result.hits.length);
    }
    const rows = [];
    const sources = createNotificationSources({ channels: () => service, ownerUid: () => OWNER, inbox: { add: row => rows.push(row) } });
    for (const post of [root.result, reply.result]) await sources.observe({ type: 'channelPost', op: 'add', post });
    t.ok('各投稿は相手だけにメンション通知', rows.length === 2 && rows.every(r => r.kind === 'mention')
      && rows[0].data.recipientUid === OTHER && rows[1].data.recipientUid === MEMBER, JSON.stringify(rows));

    for (const notify of ['all', 'mentions', 'off']) {
      const channel = await service.get({ channelId });
      channel.people.find(p => p.uid === OTHER).notify = notify;
      const notices = [];
      const source = createNotificationSources({ channels: () => ({ ...service, get: async () => channel }), ownerUid: () => OWNER,
        inbox: { add: row => notices.push(row) } });
      await source.observe({ type: 'channelPost', op: 'add', post: root.result });
      t.ok('DM の通知 ' + notify, notices.length === (notify === 'off' ? 0 : 1));
    }
    t.ok('共有しない PC には入口が無い', !(await run('channels.direct', {})).result.candidates.length);
    const made = await run('channels.create', { name: 'release' });
    const cid = made.result?.id;
    const agent = { by: 'agent', sessionId: 's1' };
    const narrow = createOpsNarrow({
      workspaceOfActor: async () => 'w1', access: async () => () => true,
      sessionsFor: () => ({}), appFor: () => ({}),
      belongings: { channel: id => service.get({ channelId: id }) },
    });
    for (const op of ['channels.read', 'channels.get']) {
      const ordinary = await registry.invoke(agent, op, { channelId: cid }, deps({ narrow }));
      const direct = await registry.invoke(agent, op, { channelId }, deps({ narrow }));
      t.ok(op + ': AI は同じ組織のチャンネルを読める', ordinary.ok, JSON.stringify(ordinary));
      t.ok(op + ': AI には人どうしの DM の存在を明かさない',
        !direct.ok && direct.code === 'CHANNEL_NOT_FOUND', JSON.stringify(direct));
    }
    // 前段の絞り込みが無い場合にも、詳細を返す直前に断る。
    const detail = await registry.invoke(agent, 'channels.get', { channelId }, deps());
    t.ok('AI に DM の詳細を返さない', !detail.ok && detail.code === 'CHANNEL_NOT_FOUND', JSON.stringify(detail));
    t.ok('組織のチャンネルを作れる（作った人はオーナー）', made.ok && made.result.workspaceId === 'w1' && made.result.createdBy === OWNER, JSON.stringify(made));

    // 同意の無い PC（ctx.sharedHost なし）でも、組織のチャンネルでは人を名前で探して足せる（同意の有無で欄を消さない）
    const offPeople = await run('channels.people', { channelId: cid });
    t.ok('同意の無い PC でも: channels.people は enabled: true で名簿を読む（人の欄を出す）',
      offPeople.ok && offPeople.result.enabled === true && directoryCalls > 0 && offPeople.result.candidates.length > 0, JSON.stringify(offPeople));
    const offUpdate = await run('channels.update', { channelId: cid, people: [MEMBER] });
    t.ok('同意の無い PC でも: people を足せる（CHANNEL_PEOPLE_OFF にしない）',
      offUpdate.ok && offUpdate.result.people.some((p) => p.uid === MEMBER), JSON.stringify(offUpdate));
    const reset = await run('channels.update', { channelId: cid, people: [] });
    t.ok('同意の無い PC でも: 外せる', reset.ok && !reset.result.people.some((p) => p.uid === MEMBER), JSON.stringify(reset));

    // 同意した PC: 作った人（オーナー）が足す
    const added = await run('channels.update', { channelId: cid, people: [MEMBER] }, on());
    const person = added.result?.people?.find((p) => p.uid === MEMBER);
    t.ok('作った人は組織の人を足せる（足した人と時刻が残る）', added.ok && person?.addedBy === OWNER && typeof person.addedAt === 'number', JSON.stringify(added));
    const stranger = await run('channels.update', { channelId: cid, people: [MEMBER, 'u_outside'] }, on());
    t.ok('組織の名簿に居ない人は足せない', !stranger.ok && stranger.code === 'CHANNEL_PEOPLE_NOT_IN_ORG', JSON.stringify(stranger));
    const invite = (people, extra, channelId = cid) => registry.invoke({ by: 'agent', via: 'mcp', sessionId: 's1' }, 'channels.update', { channelId, people }, deps(on(extra)));
    const cards = [];
    const approve = async req => { cards.push(req); return { pending: true, requestId: 'invite-' + cards.length }; };
    const pending = await invite([OTHER], { approve });
    const card = cards[0];
    const displayed = req => approvalChange(req.change)?.rows.find(r => r.path === 'people')?.after;
    t.ok('招待する人の名前をカードに表示する', pending.pending && displayed(card) === ROSTER.find(p => p.uid === OTHER).name);
    const another = await service.create({ name: 'another', workspaceId: 'w1' }, { kind: 'human' });
    await invite([OTHER], { approve }, another.id);
    await invite([ADMIN], { approve, directory: async () => [{ uid: ADMIN }] });
    t.ok('名前がなければ uid を表示する', displayed(cards[2]) === ADMIN);
    t.ok('同じチャンネルの招待は招待先が違っても同じ承認枠を使う', card.change.pendingKey === cards[2].change.pendingKey && card.change.pendingKey !== cards[1].change.pendingKey);
    await service.update({ channelId: cid, cwd: tmp }, { kind: 'human' });
    const asAgent = await card?.proceed();
    t.ok('追加分だけで招けて元の人も残る', asAgent?.ok && [MEMBER, OTHER].every(uid => asAgent.result.people?.some(p => p.uid === uid)), JSON.stringify(asAgent));
    t.ok('招待の承認待ちに作業フォルダーが変わっても聞き直さない', cards.length === 3);
    const callsBefore = directoryCalls;
    const repeated = await invite([MEMBER]);
    t.ok('既存の人だけなら名簿は一度しか読まない', directoryCalls === callsBefore + 1);
    t.ok('既にいる人の指定は承認不要でほかの人も残る', repeated.ok && repeated.result.people.some(p => p.uid === OTHER), JSON.stringify(repeated));
    for (const [locale, word] of [['ja', '追加'], ['en', 'add']]) {
      const update = registry.describe({ by: 'agent', via: 'mcp' }, locale).find(op => op.id === 'channels.update');
      t.ok(locale + ' の一覧で追加と説明する', update.input.properties.people.description.includes(word));
    }
    const agentStranger = await invite(['u_outside']);
    t.ok('AI も組織の名簿に居ない人は足せない', !agentStranger.ok && agentStranger.code === 'CHANNEL_PEOPLE_NOT_IN_ORG', JSON.stringify(agentStranger));
    await run('channels.update', { channelId: cid, people: [MEMBER] }, on());

    // channels.people（名前だけ。メールは返さない）
    const listedPeople = await run('channels.people', { channelId: cid }, on());
    t.ok('channels.people: 入っている人（オーナーが頭）と招ける人、外せるか',
      listedPeople.ok && listedPeople.result.enabled && listedPeople.result.people.map((p) => p.uid).join() === `${OWNER},${MEMBER}`
        && listedPeople.result.candidates.map((p) => p.uid).sort().join() === [ADMIN, OTHER].sort().join() && listedPeople.result.canRemove === true
        && !JSON.stringify(listedPeople.result).includes('@'), JSON.stringify(listedPeople));
    const memberView = await run('channels.people', { channelId: cid }, on({ actorUid: MEMBER }));
    t.ok('channels.people: 作った人でない member は外せない', memberView.ok && memberView.result.canRemove === false, JSON.stringify(memberView));
    t.ok('channels.people: ホストのオーナーと画面の人を返す（オーナーの画面はオーナー、メンバーの画面はその人）',
      listedPeople.result.ownerUid === OWNER && listedPeople.result.viewerUid === OWNER
        && memberView.result.ownerUid === OWNER && memberView.result.viewerUid === MEMBER,
      JSON.stringify({ owner: listedPeople.result, member: memberView.result }));
    // 同意の無い PC に戻っても、人が入っているチャンネルの人の欄・名簿は消えない
    const withdrawn = await run('channels.people', { channelId: cid });
    t.ok('同意の無い PC に戻っても: 人が入っていれば channels.people は enabled: true で、人と候補を返す',
      withdrawn.ok && withdrawn.result.enabled === true && withdrawn.result.people.some((p) => p.uid === MEMBER) && withdrawn.result.candidates.length > 0, JSON.stringify(withdrawn));

    // チャンネルに居ない member は足せない。居る member は足せるが、ほかの人は外せない（自分は抜けられる）
    const outsider = await run('channels.update', { channelId: cid, people: [MEMBER, OTHER] }, on({ actorUid: OTHER }));
    t.ok('チャンネルに居ない member は人を足せない', !outsider.ok && outsider.code === 'CHANNEL_PEOPLE_DENIED', JSON.stringify(outsider));
    const memberAdds = await run('channels.update', { channelId: cid, people: [MEMBER, OTHER] }, on({ actorUid: MEMBER }));
    t.ok('チャンネルに居る member は組織の人を足せる', memberAdds.ok && memberAdds.result.people.some((p) => p.uid === OTHER && p.addedBy === MEMBER), JSON.stringify(memberAdds));
    const memberRemoves = await run('channels.update', { channelId: cid, people: [MEMBER] }, on({ actorUid: MEMBER }));
    t.ok('作った人でない member はほかの人を外せない', !memberRemoves.ok && memberRemoves.code === 'CHANNEL_PEOPLE_REMOVE_DENIED', JSON.stringify(memberRemoves));
    const leaves = await run('channels.update', { channelId: cid, people: [MEMBER] }, on({ actorUid: OTHER }));
    t.ok('自分が抜けるのは誰でもできる', leaves.ok && !leaves.result.people.some((p) => p.uid === OTHER), JSON.stringify(leaves));
    // 組織の admin はチャンネルに居なくても足せて外せる
    const adminAdds = await run('channels.update', { channelId: cid, people: [MEMBER, OTHER] }, on({ actorUid: ADMIN }));
    const adminRemoves = await run('channels.update', { channelId: cid, people: [OTHER] }, on({ actorUid: ADMIN }));
    t.ok('組織の admin は足せて外せる', adminAdds.ok && adminRemoves.ok && adminRemoves.result.people.map((p) => p.uid).join() === [OWNER, OTHER].join(), JSON.stringify([adminAdds, adminRemoves]));
    const ownerRemoves = await run('channels.update', { channelId: cid, people: [] }, on());
    t.ok('作った人（オーナー）は外せる', ownerRemoves.ok && !ownerRemoves.result.people.some((p) => p.uid !== OWNER), JSON.stringify(ownerRemoves));
    const noRoster = await run('channels.update', { channelId: cid, people: [MEMBER] }, on({ directory: async () => null }));
    t.ok('名簿が読めなければ変えない', !noRoster.ok && noRoster.code === 'CHANNEL_ROSTER_UNAVAILABLE', JSON.stringify(noRoster));

    // 組織のチャンネルの投稿は、書いた本人だけが直せる・消せる（同意の無い PC でも）
    await run('channels.update', { channelId: cid, people: [MEMBER] }, on());
    const mine = await run('channels.post', { channelId: cid, text: 'オーナーの投稿' });
    const theirs = await run('channels.post', { channelId: cid, text: 'メンバーの投稿' }, { actorUid: MEMBER });
    const ownerEdits = await run('channels.edit', { channelId: cid, postId: theirs.result.id, text: 'x' });
    const ownerDeletes = await run('channels.delete', { channelId: cid, postId: theirs.result.id });
    t.ok('組織のチャンネル: オーナーでもほかの人の投稿は直せず消せない（同意の無い PC でも）',
      !ownerEdits.ok && ownerEdits.code === 'NOT_YOUR_POST' && !ownerDeletes.ok && ownerDeletes.code === 'NOT_YOUR_POST', JSON.stringify([ownerEdits, ownerDeletes]));
    const memberEditsOwner = await run('channels.edit', { channelId: cid, postId: mine.result.id, text: 'x' }, { actorUid: MEMBER });
    t.ok('組織のチャンネル: メンバーはオーナーの投稿を直せない', !memberEditsOwner.ok && memberEditsOwner.code === 'NOT_YOUR_POST', JSON.stringify(memberEditsOwner));
    const ownEdit = await run('channels.edit', { channelId: cid, postId: mine.result.id, text: '直した' });
    const memberOwnEdit = await run('channels.edit', { channelId: cid, postId: theirs.result.id, text: '本人が直した' }, { actorUid: MEMBER });
    const ownDelete = await run('channels.delete', { channelId: cid, postId: theirs.result.id }, { actorUid: MEMBER });
    t.ok('組織のチャンネル: 書いた本人は直せて消せる', ownEdit.ok && memberOwnEdit.ok && ownDelete.ok, JSON.stringify([ownEdit, memberOwnEdit, ownDelete]));
    // 個人のチャンネルは今のまま（同意の無い PC では、オーナーはどの人の投稿も直せる）
    const personal = await run('channels.create', { name: 'personal' }, { actorWorkspaceId: null });
    const pTheirs = await run('channels.post', { channelId: personal.result.id, text: 'x' }, { actorUid: MEMBER, actorWorkspaceId: null });
    const pEdit = await run('channels.edit', { channelId: personal.result.id, postId: pTheirs.result.id, text: 'y' }, { actorWorkspaceId: null });
    t.ok('個人のチャンネルは今のまま（同意の無い PC ではオーナーが直せる）', pEdit.ok, JSON.stringify(pEdit));

    // チャンネルを消すのは作った人と owner・admin
    await run('channels.archive', { channelId: cid, on: true });
    const memberDeletes = await run('channels.deleteChannel', { channelId: cid }, on({ actorUid: MEMBER }));
    t.ok('作った人でない member はチャンネルを消せない', !memberDeletes.ok && memberDeletes.code === 'CHANNEL_DELETE_DENIED', JSON.stringify(memberDeletes));
    const adminDeletes = await run('channels.deleteChannel', { channelId: cid }, on({ actorUid: ADMIN }));
    t.ok('組織の admin は消せる', adminDeletes.ok && adminDeletes.result.deleted === true, JSON.stringify(adminDeletes));

    // 人と bot で合わせて 50 まで（ホストのオーナーは数えない）
    const big = await service.create({ name: 'big', workspaceId: 'w1' }, { kind: 'human' });
    const guests = Array.from({ length: LIMITS.members }, (_, i) => ({ uid: `u_${i}`, addedBy: OWNER, addedAt: 1 }));
    const full = await service.update({ channelId: big.id, people: [{ uid: OWNER, addedBy: null, addedAt: 1 }, ...guests] }, { kind: 'human' });
    t.ok('人だけで 50 人（とオーナー）は入れられる', full.people.length === LIMITS.members + 1);
    const over = await invite([OTHER], { approve }, big.id);
    t.ok('満員のときは承認前に断る', over.code === 'INVALID' && cards.length === 3, JSON.stringify(over));
    const overByBot = await service.update({ channelId: big.id, members: ['b_one'] }, { kind: 'human' }).then(() => 'ok', (e) => e.code);
    t.ok('人が 50 人いれば bot は 1 体も足せない', overByBot === 'INVALID', String(overByBot));
    const half = await service.update({ channelId: big.id, people: guests.slice(0, 25) }, { kind: 'human' });
    const bots25 = await service.update({ channelId: big.id, members: Array.from({ length: 25 }, (_, i) => `b_${i}`) }, { kind: 'human' }).then(() => 'ok', (e) => e.code);
    const overByPerson = await service.update({ channelId: big.id, people: guests.slice(0, 26) }, { kind: 'human' }).then(() => 'ok', (e) => e.code);
    t.ok('人 25 と bot 25 は通り、人をもう 1 人足すと断る', half.people.length === 25 && bots25 === 'ok' && overByPerson === 'INVALID', String([bots25, overByPerson]));
  } finally {
    await service.close?.();
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
