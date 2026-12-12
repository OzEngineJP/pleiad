// チャンネルの通話の組み立て（web/call/index.mjs）のうち、ブラウザー無しで見られるところ: オーロラの付け外しと、
// チャットの通話との取り合い（入るとチャットの通話を終え、入っている間にチャットの通話を始めたらこちらを出て声の口も閉じる）。
// 入る・話す・共有の画面は tests/browser/channel-call.mjs（実ブラウザー。話している間だけオーロラを強め、黙ると戻すことも見る）。
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { notificationTarget } from '../../web/notification-inbox.mjs';
import * as contract from '../../core/call/contract.mjs';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';
import { callMinutes, conversationRoom, createConversationCalls } from '../../web/call/conversations.mjs';
import { createCallPagesSync } from '../../web/call/pages.mjs';

export const name = 'channel-call-ui';
export const title = 'チャンネルの通話の組み立て: オーロラは 1 つの面に 1 つだけ足し、dispose で外す・チャットの通話を始めたらチャンネルの通話を出る・古いスマホのアプリはカメラの代わりに更新を案内する';

// 画面の部品（React の入口・オーロラ・文言・知らせ）と声の口（ホストへの socket。tests/unit/call-voice-uplink.mjs で見る）は差し替える
const STUBS = {
  'generated/react.mjs': 'export const callMark = () => null; export const createChannelCallView = () => ({ head: {}, block: {}, render(v) { globalThis.__callView = v; } });',
  'voice/view.mjs': 'export const createGlow = () => ({ glow: true, removed: false, remove() { this.removed = true; } });',
  'i18n.mjs': 'export const t = (k) => k;',
  'file-actions.mjs': 'export const notify = () => {};',
  // 殻の見分け（tests/unit/mobile-shell.mjs で見る）。ここでは deps の camera で古いアプリ・新しいアプリを作る
  'remote-shell.mjs': 'export const shellAllowsCallCamera = () => true;',
  'voice-uplink.mjs': 'export const startCallUplink = () => ({ sync() {}, stop() {}, speaking: false, ready: false });',
  // 通話の中身（engine.mjs）: join で live になり、leave で ended になる偽物。作ったものは globalThis.__callEngines に並べる
  './engine.mjs': `export const createCallEngine = (o) => {
    const e = { state: 'idle', left: 0,
      joinedWith: null, cameras: [],
      async join(opts) { e.joinedWith = opts; e.state = 'live'; o.onChange(); return true; },
      async leave() { e.left++; e.state = 'ended'; },
      snapshot: () => ({ state: e.state, self: 'pa', local: { audio: null, camera: null }, media: { audio: true, camera: false, screen: false },
        peers: [], talking: false, startedAt: 0, sharing: null, notice: null, error: null }),
      async stopShare() {}, async setAudio() {}, async setCamera(on) { e.cameras.push(on); } };
    (globalThis.__callEngines ??= []).push(e);
    return e;
  };`,
};

function fakeRoot() {
  const attrs = new Map();
  // dataset は data-* の属性に写す（vcCs → data-vc-cs）
  const key = (k) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  const dataset = new Proxy({}, {
    get: (_, k) => attrs.get(key(k)),
    set: (_, k, v) => { attrs.set(key(k), String(v)); return true; },
    deleteProperty: (_, k) => { attrs.delete(key(k)); return true; },
  });
  return {
    attrs, dataset, children: [],
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
    toggleAttribute(k, on) { if (on) attrs.set(k, ''); else attrs.delete(k); return on; },
    prepend(el) { this.children.unshift(el); },
  };
}

export default async function (t) {
  const bundled = await build({
    entryPoints: [fileURLToPath(new URL('../../web/call/index.mjs', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false,
    plugins: [{
      name: 'stub-call-ui',
      setup(b) {
        const filter = new RegExp(`(${Object.keys(STUBS).map((k) => k.replace(/[./]/g, '\\$&')).join('|')})$`);
        b.onResolve({ filter }, (args) => ({ path: Object.keys(STUBS).find((k) => args.path.endsWith(k)), namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: STUBS[args.path], loader: 'js' }));
      },
    }],
  });
  const { createChannelCall } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

  // 通話のできない環境（RTCPeerConnection が無い）にして、脇の印を読みに行かせない
  const call = createChannelCall({}, { RTCPeerConnection: undefined, getUserMedia: null });
  const root = fakeRoot();
  const log = { before() {} };
  call.attach(root, log);
  call.attach(root, log);
  const glow = root.children[0];
  t.ok('オーロラ: 面に data-vc-glow を付け、オーロラは 1 つだけ足す（2 度 attach しても重ねない）',
    root.attrs.has('data-vc-glow') && root.children.length === 1 && glow?.glow === true);
  t.ok('オーロラ: 入っていない間は data-vc-call を付けず、強さの印（data-vc-cs）も付けない',
    !root.attrs.has('data-vc-call') && !root.attrs.has('data-vc-cs'));
  root.setAttribute('data-vc-call', '');
  root.dataset.vcCs = 'speaking';
  call.dispose();
  t.ok('dispose: 足したオーロラを外し、data-vc-glow・data-vc-call・強めの印（data-vc-cs）も外す',
    glow.removed === true && !root.attrs.has('data-vc-glow') && !root.attrs.has('data-vc-call') && !root.attrs.has('data-vc-cs'));

  // ---- チャットの通話との取り合い（手元のホストの通話。声の口は差し替えて、開け閉めを数える）
  const chat = { listeners: new Set(), ended: 0, unsubscribed: 0 };
  const voice = {
    callLink: () => ({ token: 'tok' }),
    endCall: () => { chat.ended++; },
    onStart: (fn) => { chat.listeners.add(fn); return () => { chat.unsubscribed++; chat.listeners.delete(fn); }; },
  };
  const startChat = () => { for (const fn of chat.listeners) fn(); };
  const uplinks = [];
  const call2 = createChannelCall({ voice }, {
    RTCPeerConnection: function FakePeer() {}, getUserMedia: async () => null,
    link: () => ({ request: async () => ({ rooms: [] }), subscribe: () => () => {} }),
    setInterval: () => 1, clearInterval: () => {},   // wait: 時計・脇の読み直しは動かさない
    startCallUplink: (o) => { const u = { o, stopped: 0, sync() {}, stop() { u.stopped++; }, speaking: false }; uplinks.push(u); return u; },
  });
  t.ok('取り合い: 作った時点で、チャットの通話の始まりを聞く口（host.voice.onStart）に 1 つだけつなぐ', chat.listeners.size === 1);
  await call2.join({ hostId: 'local', channelId: 'c_dev', channel: { name: 'dev' } });
  const engine = globalThis.__callEngines.at(-1);
  t.ok('入る: チャットの通話を終え（endCall）、声の口を 1 本開く', chat.ended === 1 && uplinks.length === 1 && uplinks[0].o.channelId === 'c_dev' && uplinks[0].o.peer === 'pa' && call2.active?.voice === uplinks[0]);
  startChat();
  await new Promise((r) => setImmediate(r));   // wait: leave() の中の engine.leave を待つ
  t.ok('チャットの通話を始めた: チャンネルの通話を出て（engine.leave）、声の口を閉じる（書き起こしの送信が止まる）',
    call2.active === null && uplinks[0].stopped === 1 && engine.left === 1, JSON.stringify({ active: Boolean(call2.active), stopped: uplinks[0].stopped, left: engine.left }));
  startChat();
  await new Promise((r) => setImmediate(r));   // wait: 何も起きないこと
  t.ok('入っていないときにチャットの通話を始めても、何もしない', uplinks[0].stopped === 1 && engine.left === 1 && uplinks.length === 1);
  call2.dispose();
  t.ok('dispose: チャットの通話の始まりを聞く口を外す', chat.unsubscribed === 1 && chat.listeners.size === 0);

  // ---- カメラ（C7）: 押したときだけ。古いスマホのアプリ（plyRemote.call < 2。殻が映像の要求を断る）は求めずに更新を案内する
  const camWorld = (camera) => {
    const notes = [];
    const c = createChannelCall({}, {
      RTCPeerConnection: function FakePeer() {}, getUserMedia: async () => null, camera, notify: (m) => notes.push(m),
      link: () => ({ request: async () => ({ rooms: [] }), subscribe: () => () => {} }),
      setInterval: () => 1, clearInterval: () => {},   // wait: 時計・脇の読み直しは動かさない
    });
    return { c, notes };
  };
  const target = { hostId: 'h1', channelId: 'c_cam', channel: { name: 'cam' } };
  const fresh = camWorld(true);
  await fresh.c.join(target);
  const freshEngine = globalThis.__callEngines.at(-1);
  t.ok('カメラ: 入るときは声だけ（engine.join に camera: false）', freshEngine.joinedWith?.audio === true && freshEngine.joinedWith.camera === false);
  globalThis.__callView.card.onCamera();
  t.ok('カメラ: 対応した窓では、押すとカメラを入れる（setCamera(true)）・知らせは出さない', freshEngine.cameras.join() === 'true' && fresh.notes.length === 0);
  fresh.c.dispose();

  const old = camWorld(false);
  await old.c.join(target, { camera: true });
  const oldEngine = globalThis.__callEngines.at(-1);
  t.ok('古いアプリ: カメラ付きで入るよう頼まれても、声だけで入る', oldEngine.joinedWith?.camera === false);
  globalThis.__callView.card.onCamera();
  t.ok('古いアプリ: 押してもカメラを求めず（setCamera を呼ばない）、アプリの更新を知らせる',
    oldEngine.cameras.length === 0 && old.notes.includes('channels:call.notice.cameraUpdate'), JSON.stringify({ cameras: oldEngine.cameras, notes: old.notes }));
  t.ok('古いアプリ: 画面共有は出さない（スマホには plyDesktop.callShare が無い）', globalThis.__callView.card.canShare === false);
  old.c.dispose();
  delete globalThis.__callView;
  delete globalThis.__callEngines;
  await conversationTests(t);
}

async function conversationTests(t) {
  const { responses, notices } = fixtures;
  const live = { ...responses['call.rooms'].rooms[0], joined: false };
  const { channelId } = live.room;
  const channel = { kind: 'channel', id: channelId };
  const dm = conversationRoom({ ...channel, kind: 'direct' });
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
  hooks.onRooms('local', { available: true, rooms: [live, { ...live, room: thread, callId: 'thread-call' }] });
  hooks.onRooms('remote', { available: true, rooms: [live] });
  t.ok('脇の同じチャンネルの二部屋と別ホストの一部屋を区別', marks.size === 2 && marks.get(channelId).calls.length === 2);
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
  await calls.entry('local', thread).run();
  t.ok('既存のスレッドからはその部屋だけに参加', fake.calls.at(-1).args.value.callId === 'thread-call');
  const personal = calls.personal('local', dm, [{ id: 'parent', at: 1 }]);
  t.ok('不在だけを DM 本人の行にする', personal.length === 2);
  const alert = { ...notice, target: { channelId, postId: 'parent' } };
  t.ok('ベルからチャンネルの開始行の返信か DM 本文へ', notificationTarget({ ...alert, room: live.room }).threadId === 'parent'
    && !notificationTarget(alert).threadId);
  const feed = [{ id: 'parent' }];
  t.ok('チャンネルの不在は開始投稿の返信にだけ出す', calls.personal('local', parent, feed) === feed
    && calls.personal('local', parent, [], 'parent')[0]?.missed?.id === 'channel-miss');
  await calls.describe('local', personal[1]).call.run();
  t.ok('本人の不在を既読にして DM に折り返す', read === 'local' && fake.calls.at(-1).args.action === 'start' && fake.calls.at(-1).args.value.room.kind === 'dm');
  hooks.onRooms('local', { available: false, rooms: [] });
  t.ok('旧版は更新案内のみ', calls.entry('local', dm).update && !calls.entry('local', dm).run);
  hooks.onClose();
  t.ok('閉じたら同じ通話のカード', card?.callId === fixtures.view.callId);
  hooks.onMode();
  t.ok('復帰でカードが消える', !card);
  calls.dispose();

  const record = { ...responses['call.ended'].calls[0], room: dm, threadId: null };
  const page = { ...record, pageId: 'page', hostId: 'remote' };
  const pages = [{ ...page, pageId: 'other', hostId: 'local', startId: 'different' }];
  const offsets = [];
  host.conversationCalls = calls;
  host.openPage = id => { opened = id; };
  host.invokeOn = async (at, op, args) => {
    if (op === 'call.ended') return { calls: [record] };
    if (op === 'call.transcript') return { ...responses[op], nextOffset: args.offset ? null : 1 };
    if (op === 'callPages.info') return { pages };
    if (op === 'callPages.save' && at === 'local') {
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
