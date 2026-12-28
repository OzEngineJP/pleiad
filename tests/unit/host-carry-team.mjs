import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChannelService } from '../../core/channels/service.mjs';
import { createHostCarry } from '../../core/host-carry.mjs';
import { memoryPlaces } from '../lib/places.mjs';

export const name = 'host-carry-team';
export const title = '組織の引き継ぎの写し手、発言者、投稿時刻と既読';

export default async function (t) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'carry-team-'));
  const workspaceId = 'team';
  const bot = { id: 'b_owl', name: 'Owl', workspaceId };
  const ownerUid = () => 'owner';
  const channels = createChannelService({ dir: path.join(tmp, 'channels'), places: memoryPlaces(), ownerUid, listBots: async () => [bot] });
  const carry = createHostCarry({ requireThreadHost: async () => {} });
  const bots = { get: async () => bot, createSession: async () => ({ sessionId: crypto.randomUUID() }) };
  const ctx = { channels, bots, ownerUid, actorUid: 'member', actorWorkspaceId: workspaceId };
  const send = (channelId, messages, actor = ctx) => carry(actor, {
    workspaceId, channelId, requestId: crypto.randomUUID(), offset: 0, last: true,
    chunk: JSON.stringify({ workspaceId, channelId, title: '', botIds: [bot.id], carriedBy: 'impostor', messages }),
  });
  try {
    await channels.start();
    const member = { kind: 'human', uid: 'member' };
    const { id: channelId } = await channels.create({ name: 'team', members: [bot.id], workspaceId }, member);
    const human = { role: 'user', uid: 'owner', postId: 'p_first', text: 'OK', carriedBy: 'impostor', at: 100 };
    const reply = { role: 'assistant', botId: bot.id, postId: 'p_second', text: 'reply', at: 200 };
    await assert.rejects(send(channelId, [human, { ...reply, botId: 'b_fake' }]));
    await assert.rejects(send(channelId, [human], { ...ctx, actorUid: null, ownerUid: () => null }));
    assert.equal((await channels.read({ channelId })).posts.length, 0);
    const { threadId } = await send(channelId, [human, reply]);
    const posts = (await channels.read({ channelId, threadId })).posts;
    assert.equal(posts[0].author.uid, 'owner');
    assert.equal(posts[1].carriedBy, undefined);
    t.ok('別人の発言を写しても、端末は写した人を偽れない', posts[0].carriedBy === 'member');

    await channels.markRead({ channelId, at: 300 });
    const later = await channels.post({ channelId, text: '後の投稿', new: true }, member);
    const unread = async () => (await channels.list()).find(c => c.id === channelId).unread;
    const initial = await unread();
    const branch = await channels.branchCopy({ channelId, threadId, atPostId: posts[1].id });
    assert.equal(branch.root.carriedBy, 'member');
    const afterBranch = await unread();
    const delta = afterBranch - initial;
    const copy = await send(channelId, [human, reply], { ...ctx, actorUid: null });
    const feed = await channels.read({ channelId, channelFeed: true });
    assert.equal(feed.posts.at(-1).carriedBy, 'owner');
    assert.deepEqual(feed.posts.map(p => p.id), [threadId, later.id, branch.root.id, copy.threadId]);
    const rows = feed.rows.filter(r => [branch.root.id, copy.threadId, later.id].includes(r.threadId));
    assert.equal(rows[0].threadId, later.id);
    assert.deepEqual(rows.slice(1).map(r => [r.rootAt, r.lastAt]), [[100, 200], [100, 200]]);
    assert.equal(rows[1].unread, rows[2].unread);
    t.ok('枝と同じ未読数の増分、同じ投稿時刻と並び順', (await unread()) - afterBranch === delta);

    const left = await send(channelId, [human, { ...human, uid: 'left' }]);
    t.ok('抜けた人の発言があっても引き継げる', (await channels.read({ channelId, threadId: left.threadId })).posts[1].author.uid === 'left');

    const dm = await channels.createDm({ bot });
    const start = Date.now();
    const times = ['bad', {}, -1, Date.now() + 60000];
    const made = await send(dm.id, times.map((at, i) => ({ ...human, at, postId: 'p_bad' + i })), { ...ctx, actorUid: 'owner' });
    const result = await channels.read({ channelId: dm.id, threadId: made.threadId });
    assert.equal(result.posts[0].carriedBy, 'owner');
    t.ok('組織の DM でも写した人が残り、不正な時刻・未来は受信時刻になる', result.posts.every(p => p.at >= start && p.at <= Date.now()));
  } finally {
    await channels.close();
    await rm(tmp, { recursive: true, force: true });
  }
}
