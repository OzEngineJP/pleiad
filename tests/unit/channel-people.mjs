// 共有ホストの人の土台（第 2 段 A3。docs/specs/host.md の「共有ホストの人の土台」）: チャンネルの people・createdBy、投稿の uid、人ごとの既読の表、
// 通知の宛先（recipientUid）と答えた人（answeredBy）、承認のカードの呼んだ人（requesterUid）、自分の投稿を uid で決める ownPost。
// 古い形のデータが読めること・前の版の書き直し（{...c, ...patch}）で欄が残ること・後から足す表が無い DB でも開けることを確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChannelService } from '../../core/channels/service.mjs';
import { createChannelStore } from '../../core/channels/store.mjs';
import { isAuthor, authorKey, humanUid, isOwnHumanPost, normalizePeople, channelPeople, channelCreatedBy, personReadFloor } from '../../core/channels/types.mjs';
import { createNotifications, notificationRecipient } from '../../core/notifications.mjs';
import { openData } from '../../core/data-schema.mjs';
import { openRaw, dbPath, personReadTable, waitingCardTable, notificationTable } from '../../core/db.mjs';
import { registry } from '../../core/ops/index.mjs';

export const name = 'channel-people';
export const title = '共有ホストの人の土台: チャンネルの people・投稿の uid・人ごとの既読の表・通知の宛先・承認の呼んだ人（古い形と前の版の書き直しで壊れない）';

const OWNER = 'u_owner';
const MEMBER = 'u_member';
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

export default async function (t) {
  // ---- 形の判定（純粋）
  t.ok('isAuthor: 人は uid 無し（今までの形）と uid 付きを受け、空や数の uid は断る',
    isAuthor({ kind: 'human' }) && isAuthor({ kind: 'human', uid: MEMBER }) && !isAuthor({ kind: 'human', uid: '' }) && !isAuthor({ kind: 'human', uid: 1 }));
  t.ok('authorKey: uid によらず人は human（リアクションの重複の判定は今までどおり）', authorKey({ kind: 'human', uid: MEMBER }) === 'human' && authorKey({ kind: 'human' }) === 'human');
  t.ok('humanUid: 人の uid だけ返す', humanUid({ kind: 'human', uid: MEMBER }) === MEMBER && humanUid({ kind: 'human' }) === null && humanUid({ kind: 'bot', botId: 'b' }) === null);
  const off = { ownerUid: OWNER, membersCanPost: false };
  const on = { ownerUid: OWNER, membersCanPost: true };
  const H = (uid) => (uid ? { kind: 'human', uid } : { kind: 'human' });
  t.ok('isOwnHumanPost: メンバーが書けない（membersCanPost が false。同意の無い PC の個人のチャンネル）間、オーナーは uid の無い投稿・自分の投稿・ほかの uid の投稿を全部直せる（今の動き）',
    isOwnHumanPost(H(), H(), off) && isOwnHumanPost(H(OWNER), H(), off) && isOwnHumanPost(H(MEMBER), H(), off) && isOwnHumanPost(H(), H(OWNER), off));
  t.ok('isOwnHumanPost: メンバーが書ける（membersCanPost が true）なら、オーナーはメンバーの投稿を直せず、メンバーは自分の uid の投稿だけ',
    !isOwnHumanPost(H(MEMBER), H(OWNER), on) && isOwnHumanPost(H(OWNER), H(OWNER), on) && isOwnHumanPost(H(), H(), on)
    && isOwnHumanPost(H(MEMBER), H(MEMBER), on) && !isOwnHumanPost(H(), H(MEMBER), on) && !isOwnHumanPost(H(OWNER), H(MEMBER), on));
  t.ok('isOwnHumanPost: Plus でない（ownerUid が null）ときは uid の無い人がオーナー', isOwnHumanPost(H(), H(), { ownerUid: null }) && !isOwnHumanPost(H(), H(MEMBER), { ownerUid: null }));
  t.ok('isOwnHumanPost: 人でない投稿・呼び手は false', !isOwnHumanPost({ kind: 'bot', botId: 'b' }, H(), off) && !isOwnHumanPost(H(), { kind: 'bot', botId: 'b' }, off));
  const people = normalizePeople([{ uid: MEMBER, addedBy: OWNER, addedAt: 500 }, { uid: MEMBER, addedBy: null, addedAt: 9 }, { uid: 'u_b', addedAt: 7 }]);
  t.ok('normalizePeople: 重複は先を残し、addedBy の無いものは null', people.length === 2 && people[0].addedAt === 500 && people[1].addedBy === null, JSON.stringify(people));
  t.ok('normalizePeople: 配列でない・uid が無い・時刻が無い・上限を超えるものは投げる',
    throws(() => normalizePeople('x')) && throws(() => normalizePeople([{ addedAt: 1 }])) && throws(() => normalizePeople([{ uid: 'a' }]))
    && throws(() => normalizePeople([{ uid: 'a', addedAt: 1 }, { uid: 'b', addedAt: 1 }], { max: 1 })));
  const oldChannel = { id: 'c_old', kind: 'channel', name: 'old', createdAt: 100 };
  t.ok('channelPeople: 欄の無い今までのチャンネルは [オーナー]（Plus でなければ uid: null）',
    JSON.stringify(channelPeople(oldChannel, OWNER)) === JSON.stringify([{ uid: OWNER, addedBy: null, addedAt: 100 }]) && channelPeople(oldChannel).length === 1 && channelPeople(oldChannel)[0].uid === null);
  const withPeople = { ...oldChannel, people: [{ uid: MEMBER, addedBy: OWNER, addedAt: 500 }, { uid: OWNER, addedBy: null, addedAt: 100 }] };
  t.ok('channelPeople: オーナーを頭に、ほかを並びのまま', channelPeople(withPeople, OWNER).map((p) => p.uid).join() === `${OWNER},${MEMBER}`);
  t.ok('channelCreatedBy: 欄が無ければオーナー', channelCreatedBy(oldChannel, OWNER) === OWNER && channelCreatedBy({ ...oldChannel, createdBy: MEMBER }, OWNER) === MEMBER && channelCreatedBy(oldChannel) === null);
  t.ok('personReadFloor: 招かれた時刻、欄に居なければチャンネルを作った時刻', personReadFloor(withPeople, MEMBER) === 500 && personReadFloor(withPeople, 'u_x') === 100);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'channel-people-'));
  const closers = [];
  try {
    // ---- サービス: 投稿の uid・createdBy・people の欄
    let clock = 1000;
    const dataDir = path.join(tmp, 'data');
    const dir = path.join(dataDir, 'channels');
    let ownerUid = OWNER;
    const service = createChannelService({ dir, now: () => (clock += 10), ownerUid: () => ownerUid });
    closers.push(() => service.close());
    await service.start();
    const ch = await service.create({ name: 'team' }, { kind: 'human' });
    t.ok('create: オーナー（uid 無しの人）が作ったチャンネルは createdBy にオーナーの uid', ch.createdBy === OWNER, JSON.stringify(ch));
    const p1 = await service.post({ channelId: ch.id, text: 'オーナーの投稿' }, { kind: 'human' });
    const p2 = await service.post({ channelId: ch.id, text: 'メンバーの投稿' }, { kind: 'human', uid: MEMBER });
    t.ok('post: オーナーの投稿にはオーナーの uid、メンバーの投稿はその uid のまま', p1.author.uid === OWNER && p2.author.uid === MEMBER);
    ownerUid = null;
    const p3 = await service.post({ channelId: ch.id, text: 'Plus でないとき' }, { kind: 'human' });
    t.ok('post: Plus でない（ownerUid が null）なら今までどおり uid を付けない', p3.author.uid === undefined && Object.keys(p3.author).join() === 'kind');
    const plain = await service.create({ name: 'plain' }, { kind: 'human' });
    t.ok('create: Plus でなければ createdBy を書かない', !('createdBy' in plain));
    ownerUid = OWNER;
    const invitedAt = clock + 100;
    const updated = await service.update({ channelId: ch.id, people: [{ uid: MEMBER, addedBy: OWNER, addedAt: invitedAt }] }, { kind: 'human' });
    t.ok('update: people を受けて欄に置く', updated.people?.length === 1 && updated.people[0].uid === MEMBER && updated.people[0].addedAt === invitedAt);
    const badPeople = await service.update({ channelId: ch.id, people: [{ uid: '' }] }, { kind: 'human' }).then(() => null, (e) => e.code);
    t.ok('update: 形の違う people は INVALID', badPeople === 'INVALID', String(badPeople));

    // ---- 前の版の書き直し（{...c, ...patch}。今の store.updateChannel も同じ形）で people・createdBy が残る
    const indexFile = path.join(dir, 'index.json');
    const raw = JSON.parse(await fs.readFile(indexFile, 'utf8'));
    const oldWrite = { version: raw.version, channels: raw.channels.map((c) => (c.id === ch.id ? { ...c, ...{ purpose: '前の版が直した' } } : c)), reads: raw.reads };
    await fs.writeFile(indexFile, JSON.stringify(oldWrite));
    await service.close();
    closers.length = 0;
    const store = createChannelStore({ dir });
    await store.updateChannel(ch.id, (c) => ({ ...c, name: 'team2' }));
    const kept = await store.channel(ch.id);
    t.ok('前の版の書き直し（index.json を {...c, ...patch} で書く）の後も people・createdBy が残る',
      kept?.purpose === '前の版が直した' && kept.name === 'team2' && kept.people?.[0]?.uid === MEMBER && kept.createdBy === OWNER, JSON.stringify(kept));

    // ---- 人ごとの既読: オーナーは index.json、メンバーは SQLite の表。招かれた時より前は既読
    const events = [];
    const service2 = createChannelService({ dir, now: () => (clock += 10), ownerUid: () => OWNER, emit: (e) => events.push(e) });
    closers.push(() => service2.close());
    await service2.start();
    const beforeIndex = await fs.readFile(indexFile, 'utf8');
    t.ok('readPosition: メンバーの行が無ければ招かれた時刻から', (await service2.readPosition({ channelId: ch.id, uid: MEMBER })) === invitedAt);
    const memberRead = await service2.markRead({ channelId: ch.id, at: invitedAt + 50, uid: MEMBER });
    t.ok('markRead: メンバーの既読はその人の表を進める', memberRead.readAt === invitedAt + 50 && (await service2.readPosition({ channelId: ch.id, uid: MEMBER })) === invitedAt + 50);
    const back = await service2.markRead({ channelId: ch.id, at: invitedAt + 10, uid: MEMBER });
    t.ok('markRead: 既読は戻らない（進める向きだけ）', back.readAt === invitedAt + 50);
    const early = await service2.markRead({ channelId: ch.id, at: 5, uid: 'u_late' });
    t.ok('markRead: 欄に居ない人はチャンネルを作った時刻より前に戻らない', early.readAt === ch.createdAt);
    t.ok('メンバーの既読では index.json を書かない', (await fs.readFile(indexFile, 'utf8')) === beforeIndex);
    const threadRead = await service2.markRead({ channelId: ch.id, threadId: p1.id, at: invitedAt + 70, uid: MEMBER });
    t.ok('markRead: スレッドの既読もその人の表', threadRead.readAt === invitedAt + 70 && (await service2.readPosition({ channelId: ch.id, threadId: p1.id, uid: MEMBER })) === invitedAt + 70);
    const ownerBefore = await service2.readPosition({ channelId: ch.id });
    t.ok('メンバーの既読はオーナーの既読を動かさない', ownerBefore !== invitedAt + 50);
    const ownerAsUid = await service2.markRead({ channelId: ch.id, at: invitedAt + 200, uid: OWNER });
    t.ok('オーナーの uid を付けた既読は今までどおり index.json', ownerAsUid.readAt === invitedAt + 200 && JSON.parse(await fs.readFile(indexFile, 'utf8')).reads[ch.id]?.readAt === invitedAt + 200);
    events.length = 0;
    await service2.markRead({ channelId: ch.id, at: invitedAt + 300, uid: MEMBER });
    t.ok('メンバーの既読は channelRead を出さない（画面と通知の既読はオーナーのもの）', !events.some((e) => e.type === 'channelRead'));

    // ---- 後から足す表: 新しい DB・表の無い古い DB のどちらでも開ける
    await service2.close();
    closers.length = 0;
    const handle = openData(dataDir);
    const rows = personReadTable(handle.db).allOf(MEMBER);
    t.ok('表に人ごとの既読が残る（チャンネルとスレッド）', rows.channels[ch.id]?.readAt === invitedAt + 300 && Object.values(rows.threads).includes(invitedAt + 70), JSON.stringify(rows));
    handle.release();

    const oldDir = path.join(tmp, 'old-db');
    const seed = openData(oldDir);
    seed.release();
    const rawDb = openRaw(dbPath(oldDir));
    rawDb.exec('DROP TABLE IF EXISTS channel_reads_by; DROP TABLE IF EXISTS channel_thread_reads_by;');
    const hasTables = (db) => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('channel_reads_by', 'channel_thread_reads_by')").get().n;
    t.ok('前の版の DB（表が無い）を用意できた', Number(hasTables(rawDb)) === 0);
    rawDb.close();
    const reopened = openData(oldDir);
    const tableOnOld = personReadTable(reopened.db);
    tableOnOld.markChannel(MEMBER, 'c_x', 10, 10);
    tableOnOld.markChannel(MEMBER, 'c_x', 5, 20);
    t.ok('表の無い DB でも使う時に表を足し、既読は max で進む', Number(hasTables(reopened.db)) === 2 && tableOnOld.channel(MEMBER, 'c_x').readAt === 10 && tableOnOld.channel(MEMBER, 'c_x').mentionAt === 20);
    t.ok('チャンネルを消すと人ごとの既読も消える', tableOnOld.removeChannel('c_x') === 1 && tableOnOld.channel(MEMBER, 'c_x') === null);

    // ---- 承認のカードの呼んだ人
    const cards = waitingCardTable(reopened.db);
    cards.put({ id: 'w1', sessionId: 's1', askedAt: 1, payload: { a: 1 }, requesterUid: MEMBER });
    cards.put({ id: 'w2', sessionId: 's1', askedAt: 2, payload: { a: 2 } });
    const loaded = cards.load();
    t.ok('承認のカード: requesterUid を data に残し、無いカード（オーナー）は欄を持たない', loaded[0].requesterUid === MEMBER && !('requesterUid' in loaded[1]));
    reopened.release();

    // ---- 通知の宛先と答えた人
    const nDir = path.join(tmp, 'notify');
    const inbox = createNotifications({ dataDir: nDir, now: () => 10_000 });
    closers.push(() => inbox.close());
    const added = inbox.add({ kind: 'wait', dedupeKey: 'wait:p1', sessionId: 's1', data: { title: '承認', recipientUid: MEMBER } });
    inbox.add({ kind: 'wait', dedupeKey: 'wait:p2', sessionId: 's1', data: { title: '承認', recipientUid: 42 } });
    t.ok('通知: 画面へ出す形は変えない（recipientUid は出さない）', added && !JSON.stringify(added).includes(MEMBER));
    inbox.settle('wait:p1', 'allowed', { answeredBy: MEMBER });
    inbox.close();
    closers.length = 0;
    const nHandle = openData(nDir);
    const nt = notificationTable(nHandle.db);
    const r1 = nt.byDedupeKey('wait:p1'), r2 = nt.byDedupeKey('wait:p2');
    t.ok('通知: recipientUid と answeredBy を行の data に残し、決着の outcome も残る', r1.data.recipientUid === MEMBER && r1.data.answeredBy === MEMBER && r1.data.outcome === 'allowed', JSON.stringify(r1.data));
    t.ok('通知: 文字列でない uid は残さない・宛先が無ければオーナー', !('recipientUid' in r2.data) && notificationRecipient(r2.data) === null && notificationRecipient(r1.data) === MEMBER);
    nHandle.release();

    // ---- ops: 投稿者の uid と、自分の投稿を uid で決める
    const opsService = createChannelService({ dir: path.join(tmp, 'ops', 'channels'), now: () => (clock += 10), ownerUid: () => OWNER });
    closers.push(() => opsService.close());
    await opsService.start();
    const HUMAN = { by: 'human', via: 'ui', local: true };
    const deps = (extra = {}) => ({ locale: 'ja', channels: opsService, botOfSession: async () => null, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }), audit: () => {}, ownerUid: () => OWNER, ...extra });
    const run = (id, args, extra) => registry.invoke(HUMAN, id, args, deps(extra));
    const made = await run('channels.create', { name: 'opsppl' });
    const cid = made.result.id;
    const mine = await run('channels.post', { channelId: cid, text: 'オーナー' });
    const theirs = await run('channels.post', { channelId: cid, text: 'メンバー' }, { actorUid: MEMBER });
    t.ok('ops: メンバーの画面（actorUid）からの投稿はその uid、オーナーはオーナーの uid', mine.result.author.uid === OWNER && theirs.result.author.uid === MEMBER, JSON.stringify([mine, theirs]));
    const ownerEdits = await run('channels.edit', { channelId: cid, postId: theirs.result.id, text: 'オーナーが直した' });
    t.ok('ops: 同意の無い PC（ctx.sharedHost なし）の個人のチャンネルは、オーナーがメンバーの投稿も直せる（今の動き）', ownerEdits.ok, JSON.stringify(ownerEdits));
    const consented = await run('channels.edit', { channelId: cid, postId: theirs.result.id, text: 'x' }, { sharedHost: true });
    t.ok('ops: 同意した PC・クラウド（ctx.sharedHost）なら、オーナーはメンバーの投稿を直せない', !consented.ok && consented.code === 'NOT_YOUR_POST', JSON.stringify(consented));
    const memberOwn = await run('channels.edit', { channelId: cid, postId: theirs.result.id, text: '本人が直した' }, { actorUid: MEMBER, sharedHost: true });
    const memberOther = await run('channels.edit', { channelId: cid, postId: mine.result.id, text: 'x' }, { actorUid: MEMBER, sharedHost: true });
    t.ok('ops: メンバーは自分の投稿だけ直せる', memberOwn.ok && !memberOther.ok && memberOther.code === 'NOT_YOUR_POST', JSON.stringify([memberOwn, memberOther]));
    const opsRead = await run('channels.markRead', { channelId: cid, at: clock + 1 }, { actorUid: MEMBER });
    const ownerPos = await opsService.readPosition({ channelId: cid });
    t.ok('ops: メンバーの画面の既読はオーナーの既読を進めない', opsRead.ok && ownerPos < clock, JSON.stringify(opsRead));
  } finally {
    for (const close of closers) await close();
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
