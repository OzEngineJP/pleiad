import { notificationTarget } from '../../web/notification-inbox.mjs';
import * as contract from '../../core/call/contract.mjs';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';
import { callMinutes, conversationRoom, createConversationCalls } from '../../web/call/conversations.mjs';
import { createCallPagesSync } from '../../web/call/pages.mjs';
import { placeKey, setOwnHostSource } from '../../web/host-ref.mjs';

// 偽のホスト ID（HostId の形 [a-z2-7]{26}）
const OWN = 'hostownzzzzzzzzzzzzl56od73';
const REMOTE = 'remotezzzzzzzzzzzzzzzzzzzz';

export const name = 'channel-call-ui';
export const title = 'チャンネルの通話の組み立て: オーロラは 1 つの面に 1 つだけ足し、dispose で外す・チャットの通話を始めたらチャンネルの通話を出る・古いスマホのアプリはカメラの代わりに更新を案内する';
export default async function (t) {
  await conversationTests(t);
}

async function conversationTests(t) {
  {
    // 自分のホストが無い画面（PC が全部止まっている）でも、ホストを持たない住所を受けて止まらない
    setOwnHostSource(() => '', () => true);
    const calls = createConversationCalls({ side: {}, navigate() {}, async invokeOn() { return {}; } },
      { createController: () => ({ ...createCallFakes(), async refresh() { return { available: false }; } }) },
      { contract: (await import('../../core/call/contract.mjs')), requestId: () => 'request', card: () => () => {} });
    let thrown = null;
    try { calls.show({ kind: 'channel', id: 'c1' }); calls.reconnected(); } catch (error) { thrown = error; }
    t.ok('自分のホストが無い画面で、チャンネルを開いても通話の部屋の確かめで止まらない', !thrown, String(thrown?.message));
    calls.dispose();
  }
  setOwnHostSource(() => OWN);
  const { responses, notices } = fixtures;
  const live = { ...responses['call.rooms'].rooms[0], joined: false };
  const { channelId } = live.room;
  const channel = { kind: 'channel', id: channelId };
  const dm = conversationRoom({ ...channel, kind: 'direct' }, 'parent');
  const oldDm = { kind: 'dm', channelId };   // 前の版の記録に残る部屋
  t.ok('ダイレクトメッセージの通話も、チャンネルと同じ部屋（流れ・スレッド）で始める', dm.kind === 'thread' && dm.threadId === 'parent'
    && ['dm', 'direct'].every(kind => conversationRoom({ ...channel, kind }).kind === 'channel'));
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
  hooks.onRooms(OWN, { available: true, rooms: [live, { ...live, room: thread, callId: 'thread-call' }] });
  hooks.onRooms(REMOTE, { available: true, rooms: [live] });
  t.ok('脇の同じチャンネルの二部屋と別ホストの一部屋を区別', marks.size === 2 && marks.get(placeKey(OWN, channelId)).calls.length === 2);
  const chat = responses['call.join'].chat;
  await hooks.chatSend(REMOTE, chat, 'hello', 'request-1');
  t.ok('通話の手書きの投稿は入室時のホストと開始行へ', sent.at === REMOTE && sent.threadId === chat.threadId && sent.clientId === 'request-1');
  await hooks.openChat(REMOTE, { channelId, threadId: null });
  t.ok('通話の頭から DM 本文へ', target.hostId === REMOTE && target.channelId === channelId && !target.threadId);
  const parent = conversationRoom(channel, 'parent', { notice: notices[0] });
  t.ok('1 分未満と分の境界で経過分を切り捨てる', callMinutes(100, 60099) === 0 && callMinutes(100, 60100) === 1 && callMinutes(0, 1080000) === 18);
  await calls.threadEntry(REMOTE, channel, 'parent', { notice: notices[0] }).run();
  const join = fake.calls.at(-1).args;
  t.ok('開始行の返信から元のホストのチャンネル通話へ参加', join.action === 'join' && join.value.hostId === REMOTE && join.value.callId === live.callId);
  await calls.threadEntry(REMOTE, channel, 'parent', { notice: { ...notices[0], call: 'previous' } }).run();
  const restart = fake.calls.at(-1).args;
  t.ok('同じチャンネルの次の通話には入らず、古い開始投稿のスレッドで開始', restart.action === 'start' &&
    restart.value.room.kind === 'thread' && restart.value.room.threadId === 'parent');
  await calls.threadEntry(REMOTE, channel, 'parent', { notice: notices[0], callEnd: notices[1] }).run();
  t.ok('終了が先に届けば部屋一覧が更新される前でもスレッドで開始', fake.calls.at(-1).args.value.room.kind === 'thread');
  await calls.entry(OWN, thread).run();
  t.ok('既存のスレッドからはその部屋だけに参加', fake.calls.at(-1).args.value.callId === 'thread-call');
  const personal = calls.personal(OWN, dm, [{ id: 'parent', at: 1 }]);
  t.ok('スレッドの通話の不在を、そのスレッドの本人の行にする', personal.length === 2);
  const alert = { ...notice, target: { channelId, postId: 'parent' } };
  t.ok('ベルからチャンネルの開始行の返信へ。前の版の DM は開始の投稿の id で開く', notificationTarget({ ...alert, room: live.room }).threadId === 'parent'
    && !notificationTarget({ ...alert, room: oldDm }).threadId);
  const feed = [{ id: 'parent' }];
  t.ok('チャンネルの不在は開始投稿の返信にだけ出す', calls.personal(OWN, parent, feed) === feed
    && calls.personal(OWN, parent, [], 'parent')[0]?.missed?.id === 'channel-miss');
  await calls.describe(OWN, personal[1]).call.run();
  t.ok('本人の不在を既読にして、同じ部屋で折り返す', read === OWN && fake.calls.at(-1).args.action === 'start' && fake.calls.at(-1).args.value.room.threadId === 'parent');
  hooks.onRooms(OWN, { available: false, rooms: [] });
  t.ok('旧版は更新案内のみ', calls.entry(OWN, dm).update && !calls.entry(OWN, dm).run);
  hooks.onClose();
  t.ok('閉じたら同じ通話のカード', card?.callId === fixtures.view.callId);
  hooks.onMode();
  t.ok('復帰でカードが消える', !card);
  calls.dispose();

  const record = { ...responses['call.ended'].calls[0], room: oldDm, threadId: null };
  const page = { ...record, pageId: 'page', hostId: REMOTE };
  const pages = [{ ...page, pageId: 'other', hostId: OWN, startId: 'different' }];
  const offsets = [];
  host.conversationCalls = calls;
  host.openPage = id => { opened = id; };
  host.invokeOn = async (at, op, args) => {
    if (op === 'call.ended') return { calls: [record] };
    if (op === 'call.transcript') return { ...responses[op], nextOffset: args.offset ? null : 1 };
  };
  host.invokeBase = async (op, args) => {
    if (op === 'callPages.info') return { pages };
    if (op === 'callPages.save') {
      offsets.push(args.offset);
      if (!args.complete) return { nextOffset: 1 };
      pages.push(page);
      return page;
    }
  };
  const sync = createCallPagesSync(host, { setTimeout: () => null, setInterval: () => null });
  await sync.sync(REMOTE);
  await sync.saved(record.callId, REMOTE)?.open();
  t.ok('全分割を手元へ保存し同じ ID の別ホストを開かない', offsets.join() === '0,1' && opened === 'page');
  await sync.openCallThread({ call: record.callId, channel: channelId, thread: record.startId });
  t.ok('前の版の DM の記録は、開始の投稿の id で開く', target?.hostId === REMOTE && target.postId === record.startId && !target.threadId);
  target = null;
  await sync.openCallThread({ call: 'no-ledger', channel: channelId, thread: 'thread-1', host: REMOTE });
  t.ok('控えの無い PC は、ブロックの origin のホストで元の会話を開く', target?.hostId === REMOTE && target.threadId === 'thread-1' && target.channelId === channelId);
  target = null;
  await sync.openCallThread({ call: 'no-ledger', channel: channelId, thread: 'thread-1' });
  t.ok('控えもホストも分からなければ、何も開かない', target === null);
  host.callPages = sync;
  const post = { author: { kind: 'system' }, notice: notices[0], callEnd: { ...notices[1], call: record.callId, keep: true } };
  t.ok('返信を開かずに親で終了と記録を確認', Boolean(calls.describe(REMOTE, post).call.run));
  post.callEnd.keep = false;
  t.ok('組織が保存を止めたら記録のリンクを出さない', !calls.describe(REMOTE, post).call.run);
  page.pageId = null;
  await sync.sync(REMOTE);
  t.ok('削除した記録は再作成せずリンクも消す', !sync.saved(record.callId, REMOTE) && offsets.length === 2);
  sync.dispose();
}
