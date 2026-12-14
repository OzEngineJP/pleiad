import { notificationTarget } from '../../web/notification-inbox.mjs';
import * as contract from '../../core/call/contract.mjs';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';
import { callMinutes, conversationRoom, createConversationCalls } from '../../web/call/conversations.mjs';
import { createCallPagesSync } from '../../web/call/pages.mjs';
import { placeKey, setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'channel-call-ui';
export const title = 'チャンネルの通話の組み立て: オーロラは 1 つの面に 1 つだけ足し、dispose で外す・チャットの通話を始めたらチャンネルの通話を出る・古いスマホのアプリはカメラの代わりに更新を案内する';
export default async function (t) {
  await conversationTests(t);
}

async function conversationTests(t) {
  setOwnHostSource(() => 'host-own');
  const { responses, notices } = fixtures;
  const live = { ...responses['call.rooms'].rooms[0], joined: false };
  const { channelId } = live.room;
  const channel = { kind: 'channel', id: channelId };
  const dm = conversationRoom({ ...channel, kind: 'direct' });
  t.ok('bot と人のダイレクトメッセージは同じ形式の通話に入る',
    conversationRoom({ ...channel, kind: 'dm' }).kind === dm.kind && dm.kind === 'dm');
  const thread = conversationRoom(channel, 'thread');
  const fake = createCallFakes();
  const notice = { id: 'miss', kind: 'call', event: 'missed', room: dm, anchorId: 'parent', unread: true, at: 10 };
  let hooks, marks, card, read, opened, target, sent;
  const host = {
    side: { setCalls(next) { marks = next; } },
    navigate(address) { target = address; },
    async invokeOn(at, op, args) {
      if (op === 'channels.post') sent = { at, ...args };
      if (op === 'notifications.list') return { items: [notice, { ...notice, id: 'channel-miss', room: live.room }, { ...notice, event: 'dismissed' }] };
      if (op === 'notifications.markRead') read = at;
    },
  };
  const calls = createConversationCalls(host, {
    createController(_, options) {
      hooks = options;
      return { ...fake, async refresh() { return { available: true }; } };
    },
  }, { contract, requestId: () => 'request', card: () => v => { card = v; } });
  await Promise.resolve();
  hooks.onRooms('host-own', { available: true, rooms: [live, { ...live, room: thread, callId: 'thread-call' }] });
  hooks.onRooms('remote', { available: true, rooms: [live] });
  t.ok('脇の同じチャンネルの二部屋と別ホストの一部屋を区別', marks.size === 2 && marks.get(placeKey('host-own', channelId)).calls.length === 2);
  const chat = responses['call.join'].chat;
  await hooks.chatSend('remote', chat, 'hello', 'request-1');
  t.ok('通話の手書きの投稿は入室時のホストと開始行へ', sent.at === 'remote' && sent.threadId === chat.threadId && sent.clientId === 'request-1');
  await hooks.openChat('remote', { channelId, threadId: null });
  t.ok('通話の頭から DM 本文へ', target.hostId === 'remote' && target.channelId === channelId && !target.threadId);
  const parent = conversationRoom(channel, 'parent', { notice: notices[0] });
  t.ok('1 分未満と分の境界で経過分を切り捨てる', callMinutes(100, 60099) === 0 && callMinutes(100, 60100) === 1 && callMinutes(0, 1080000) === 18);
  await calls.threadEntry('remote', channel, 'parent', { notice: notices[0] }).run();
  const join = fake.calls.at(-1).args;
  t.ok('開始行の返信から元のホストのチャンネル通話へ参加', join.action === 'join' && join.value.hostId === 'remote' && join.value.callId === live.callId);
  await calls.threadEntry('remote', channel, 'parent', { notice: { ...notices[0], call: 'previous' } }).run();
  const restart = fake.calls.at(-1).args;
  t.ok('同じチャンネルの次の通話には入らず、古い開始投稿のスレッドで開始', restart.action === 'start' &&
    restart.value.room.kind === 'thread' && restart.value.room.threadId === 'parent');
  await calls.threadEntry('remote', channel, 'parent', { notice: notices[0], callEnd: notices[1] }).run();
  t.ok('終了が先に届けば部屋一覧が更新される前でもスレッドで開始', fake.calls.at(-1).args.value.room.kind === 'thread');
  await calls.entry('host-own', thread).run();
  t.ok('既存のスレッドからはその部屋だけに参加', fake.calls.at(-1).args.value.callId === 'thread-call');
  const personal = calls.personal('host-own', dm, [{ id: 'parent', at: 1 }]);
  t.ok('不在だけを DM 本人の行にする', personal.length === 2);
  const alert = { ...notice, target: { channelId, postId: 'parent' } };
  t.ok('ベルからチャンネルの開始行の返信か DM 本文へ', notificationTarget({ ...alert, room: live.room }).threadId === 'parent'
    && !notificationTarget(alert).threadId);
  const feed = [{ id: 'parent' }];
  t.ok('チャンネルの不在は開始投稿の返信にだけ出す', calls.personal('host-own', parent, feed) === feed
    && calls.personal('host-own', parent, [], 'parent')[0]?.missed?.id === 'channel-miss');
  await calls.describe('host-own', personal[1]).call.run();
  t.ok('本人の不在を既読にして DM に折り返す', read === 'host-own' && fake.calls.at(-1).args.action === 'start' && fake.calls.at(-1).args.value.room.kind === 'dm');
  hooks.onRooms('host-own', { available: false, rooms: [] });
  t.ok('旧版は更新案内のみ', calls.entry('host-own', dm).update && !calls.entry('host-own', dm).run);
  hooks.onClose();
  t.ok('閉じたら同じ通話のカード', card?.callId === fixtures.view.callId);
  hooks.onMode();
  t.ok('復帰でカードが消える', !card);
  calls.dispose();

  const record = { ...responses['call.ended'].calls[0], room: dm, threadId: null };
  const page = { ...record, pageId: 'page', hostId: 'remote' };
  const pages = [{ ...page, pageId: 'other', hostId: 'host-own', startId: 'different' }];
  const offsets = [];
  host.conversationCalls = calls;
  host.openPage = id => { opened = id; };
  host.invokeOn = async (at, op, args) => {
    if (op === 'call.ended') return { calls: [record] };
    if (op === 'call.transcript') return { ...responses[op], nextOffset: args.offset ? null : 1 };
    if (op === 'callPages.info') return { pages };
    if (op === 'callPages.save' && at === 'host-own') {
      offsets.push(args.offset);
      if (!args.complete) return { nextOffset: 1 };
      pages.push(page);
      return page;
    }
  };
  const sync = createCallPagesSync(host, { setTimeout: () => null, setInterval: () => null });
  await sync.sync('remote');
  await sync.saved(record.callId, 'remote')?.open();
  t.ok('全分割を手元へ保存し同じ ID の別ホストを開かない', offsets.join() === '0,1' && opened === 'page');
  await sync.openCallThread({ call: record.callId, channel: channelId, thread: record.startId });
  t.ok('記録から元の DM 本文へ戻る', target?.hostId === 'remote' && target.postId === record.startId && !target.threadId);
  host.callPages = sync;
  const post = { author: { kind: 'system' }, notice: notices[0], callEnd: { ...notices[1], call: record.callId, keep: true } };
  t.ok('返信を開かずに親で終了と記録を確認', Boolean(calls.describe('remote', post).call.run));
  post.callEnd.keep = false;
  t.ok('組織が保存を止めたら記録のリンクを出さない', !calls.describe('remote', post).call.run);
  page.pageId = null;
  await sync.sync('remote');
  t.ok('削除した記録は再作成せずリンクも消す', !sync.saved(record.callId, 'remote') && offsets.length === 2);
  sync.dispose();
}
