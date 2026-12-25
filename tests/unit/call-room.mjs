// チャンネルの通話（C1。core/call/room.mjs・signal.mjs・core/ops/call.mjs）: 部屋と合図。
// サーバーを立てずに、偽の接続（送られた出来事を貯めるだけ）と偽の時計で、部屋と registry.invoke を通す。
//   入る・出る・切れる・席の期限（5 秒、2 秒ごとに延ばす）・7 人目・画面共有は 1 人・形の悪い SDP と候補・宛先だけへ送る・people だけ入れる
import { registry } from '../../core/ops/index.mjs';
import { createCallRoomsV2, CALL_MAX, SEAT_MS, RENEW_MS } from '../../core/call/room.mjs';
import { createCallAdmission } from '../../core/call/admission.mjs';
import { CallEvent, parseCallOutput } from '../../core/call/contract.mjs';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';
import { checkSdp, checkCandidate, SDP_MAX, CANDIDATE_MAX } from '../../core/call/signal.mjs';

export const name = 'call-room';
export const title = 'チャンネルの通話の部屋と合図: 入る・出る・切れる・席の期限・7 人目・画面共有は 1 人・形の悪い SDP・宛先だけへ・people だけ';


/** 偽の時計（setTimer・clearTimer と、時刻を進める tick） */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    tick(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
    get pending() { return timers.size; },
  };
}

/** 偽の接続の束: 接続ごとに届いた出来事を貯める */
function fakeConnections() {
  const inbox = new Map();
  return {
    send: (connId, event) => { if (!inbox.has(connId)) inbox.set(connId, []); inbox.get(connId).push(event); },
    of: (connId) => inbox.get(connId) ?? [],
    take: (connId) => { const got = inbox.get(connId) ?? []; inbox.set(connId, []); return got; },
    clear: () => inbox.clear(),
  };
}

const SDP = (m = ['audio', 'video']) => ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', ...m.map((k, i) => `m=${k} 9 UDP/TLS/RTP/SAVPF ${96 + i}\r\na=mid:${i}`), ''].join('\r\n');
const CAND = { candidate: 'candidate:1 1 udp 2122260223 192.0.2.10 54321 typ host', sdpMid: '0', sdpMLineIndex: 0 };

export default async function (t) {
  // ---- 合図の中身の確かめ
  const sdpReason = (s) => { try { checkSdp(s); return 'ok'; } catch (e) { return e.reason; } };
  t.ok('SDP: 声・カメラ・画面の 3 本までは通る', sdpReason(SDP(['audio', 'video', 'video'])) === 'ok' && sdpReason(SDP(['audio'])) === 'ok');
  t.ok('SDP: 4 本目の m 行・2 本目の声・音と映像のほかの種類は断る',
    sdpReason(SDP(['audio', 'video', 'video', 'video'])) === 'sdp-media-count' && sdpReason(SDP(['audio', 'audio'])) === 'sdp-media-count'
    && sdpReason(SDP(['audio', 'application'])) === 'sdp-media-kind');
  t.ok('SDP: 12000 字を超えると断る（ちょうどは通る）',
    sdpReason(SDP() + 'a=x'.padEnd(SDP_MAX - SDP().length, 'x')) === 'ok' && sdpReason(SDP() + 'x'.repeat(SDP_MAX)) === 'sdp-too-long');
  t.ok('SDP: 空・文字列でない・v=0 で始まらない・制御文字・m 行が無いものは断る',
    sdpReason('') === 'sdp-missing' && sdpReason(42) === 'sdp-missing' && sdpReason('hello') === 'sdp-version'
    && sdpReason(SDP() + '\u0000') === 'sdp-control' && sdpReason(SDP([])) === 'sdp-no-media');
  const candReason = (c) => { try { checkCandidate(c); return 'ok'; } catch (e) { return e.reason; } };
  t.ok('候補: ふつうの候補と「終わり」（空）は通る', candReason(CAND) === 'ok' && candReason({ candidate: '', sdpMid: null, sdpMLineIndex: null }) === 'ok');
  t.ok('候補: 2048 字を超える・改行・candidate: で始まらない・m 行の外の番号は断る',
    candReason({ ...CAND, candidate: 'candidate:' + 'x'.repeat(CANDIDATE_MAX) }) === 'candidate-too-long'
    && candReason({ ...CAND, candidate: CAND.candidate + '\r\na=evil' }) === 'candidate-control'
    && candReason({ ...CAND, candidate: 'typ host' }) === 'candidate-form'
    && candReason({ ...CAND, sdpMLineIndex: 3 }) === 'candidate-index' && candReason(null) === 'candidate-missing');

  await testRoomsV2(t);
}

async function testRoomsV2(t) {
  const clock = fakeClock();
  const conns = fakeConnections();
  const fakes = createCallFakes();
  const start = fixtures.requests['call.join'];
  const { channelId, room, media } = start;
  const thread = threadId => ({ channelId, kind: 'thread', threadId });
  const dm = { kind: 'channel', channelId: 'direct' };
  const channel = { id: channelId, kind: 'channel', people: Array.from({ length: CALL_MAX }, (_, i) => ({ uid: String(i + 1) })) };
  const canRead = createCallAdmission({
    channels: {
      get: async ({ channelId: id }) => id === dm.channelId ? { id, kind: 'direct' } : channel,
      getPost: async ({ postId }) => ({ channelId, id: postId, threadId: postId === 'reply' ? 'a' : null }),
    },
    canReadDirect: (_channel, uid) => ['1', '2'].includes(uid),
  });
  const actor = n => ({ authenticated: true, owner: n === 0, connId: 'device-' + n,
    workspaceId: null, uid: n === 0 ? null : String(n) });
  const owner = actor(0);
  const member = { ...actor(1), name: 'Member', avatarVersion: 3 };
  let fail = false;
  let interrupt = false;
  let guest = true;
  const rows = [];
  const rooms = createCallRoomsV2({
    ...clock, ...conns, ...fakes, canRead, live: () => ({ rows }),
    begin(args) {
      if (fail) throw new Error('begin');
      if (interrupt) rooms.disconnect(owner.connId);
      return fakes.begin(args);
    },
    guestRoom: (a, ref) => guest && a.uid === '9' && ref === 'guest' ? room : null,
    accept: () => {}, revokeGuest: () => { guest = false; },
  });
  const run = async (op, who, input) => parseCallOutput(op, input, await rooms.run(op, who, input));
  const join = (who, place = room, extra = {}) => run('call.join', who,
    { ...start, room: place, channelId: place.channelId, ...extra });
  t.ok('部屋一覧は自分のホストのオーナーと共有先の本人を区別する',
    (await run('call.rooms', owner, { version: 6 })).selfUid === null &&
    (await run('call.rooms', member, { version: 6 })).selfUid === member.uid);
  const list = async who => (await run('call.rooms', who, { version: 6 })).rooms;
  async function denied(promise, code) {
    try { await promise; } catch (e) { return (e.code ?? e.message) === code; }
    return false;
  }
  const changes = type => fakes.calls.filter(c => c.method === 'onChange' && c.args.type === type);
  t.ok('未認証者、別の作業場所、返信を親とする要求、当事者以外の DM を拒む',
    await denied(join({ ...owner, authenticated: false }), 'CALL_NEEDS_CONNECTION')
    && await denied(join({ ...member, workspaceId: 'elsewhere' }), 'CALL_NOT_MEMBER')
    && await denied(join(owner, thread('reply')), 'CALL_NOT_MEMBER')
    && await denied(join(owner, dm), 'CALL_NOT_MEMBER'));
  t.ok('前の版の DM の部屋では新しい通話を始めない', await denied(join(member, { ...dm, kind: 'dm' }), 'CALL_NOT_MEMBER'));
  fail = true;
  t.ok('開始行が失敗したら予約を解放し開始を通知しない',
    await denied(join(owner), 'begin') && !changes('start').length && !(await list(owner)).length);
  fail = false;
  interrupt = true;
  t.ok('開始行の書き込み中に切断した人を入れず、着信の起点になる開始通知も出さない',
    await denied(join(owner), 'CALL_NOT_MEMBER') && !changes('start').length && !clock.pending);
  interrupt = false;
  const [a, b, c, d] = await Promise.all([join(owner), join(member), join(actor(2), thread('a')), join(actor(3), thread('b'))]);
  const active = (await list(owner)).find(r => r.callId === a.callId);
  t.ok('部屋の参加者に人数と同じだけ顔の情報がある', active.count === 2 && active.people.length === active.count &&
    active.people.some(p => p.uid === member.uid && p.name === member.name && p.avatarVersion === member.avatarVersion));
  const ref = { version: 6, channelId, room, callId: a.callId };
  const share = { ...ref, media: { ...media, screen: true } };
  const signal = { ...fixtures.requests['call.signal'], ...ref };
  t.ok('同時開始は同じ回。チャンネルと二つのスレッドは別々の回',
    a.callId === b.callId && new Set([a.callId, c.callId, d.callId]).size === 3
    && changes('start').length === 3 && (await list(owner)).length === 3 && !(await list(actor(9))).length);
  t.ok('同じ人の別端末で席を増やせず、別人の席を延長・解放できない',
    await denied(join({ ...member, connId: 'other' }), 'CALL_NOT_JOINED')
    && await denied(run('call.state', { ...member, uid: '2' }, share), 'CALL_NOT_JOINED')
    && !(await run('call.leave', { ...member, uid: '2' }, ref)).left);
  t.ok('同じ回だけに合図を送る',
    await denied(run('call.signal', owner, { ...signal, to: c.self }), 'CALL_PEER_GONE')
    && (await run('call.signal', owner, { ...signal, to: b.self })).sent);
  await run('call.state', member, share);
  t.ok('共有の取り合いで先の人を残す', await denied(run('call.state', owner, share), 'CALL_SHARE_BUSY')
    && (await run('call.snapshot', owner, { ...ref, afterSeq: 0 })).sharing === b.self);
  channel.people.shift();
  t.ok('除名後は席と共有を外す', await denied(run('call.state', member, share), 'CALL_NOT_MEMBER')
    && conns.of(a.self).some(e => e.signal === 'left' && e.reason === 'removed' && e.sharing === null));
  const removed = channel.people.shift();
  const threadRef = { ...ref, room: c.room, callId: c.callId };
  t.ok('除名後でも本人の該当席だけ解放できる', (await run('call.leave', actor(2), threadRef)).left);
  channel.people.unshift(removed);
  channel.people.unshift({ uid: member.uid });
  const direct = await join(member, dm);
  t.ok('DM に入れるのは当事者。所有者の一覧にも出ない', direct.chat.threadId !== null
    && !(await list(owner)).some(e => e.callId === direct.callId));
  for (const n of [1, 2, 3]) rooms.disconnect(actor(n).connId);
  const guestRef = { version: 6, callId: a.callId, guestRef: 'guest' };
  const previous = fixtures.responses['call.snapshot'].rows[0];
  const task = { title: 'Report', status: 'accepted', target: { channelId, threadId: 'root', postId: 'post' } };
  const work = { ...previous, id: 'work', text: '', task };
  rows.push(previous, work);
  const access = rooms.threadAccess(a.callId);
  const invited = await run('call.join', actor(9), { ...guestRef, media, requestId: 'r', intent: 'accept', ringId: 'ring' });
  t.ok('ゲストの入室でスレッドの共有を取り消す', access?.aborted && !rooms.threadAccess(a.callId));
  const history = await run('call.snapshot', actor(9), { ...guestRef, afterSeq: 0 });
  t.ok('ゲストの入室・再取得では過去の発言も作業の札も返さない',
    !('rows' in invited) && history.rows.length === 0);
  rooms.publishRow({ callId: a.callId, row: { ...work, rev: 2, task: { ...task, status: 'done' } } });
  const guestEvent = conns.of(invited.self).at(-1);
  const memberEvent = conns.of(a.self).at(-1);
  t.ok('ゲスト入室前の依頼が入室後に終わると、ゲストには状態だけ伝える', memberEvent.row.task.target.postId === 'post'
    && guestEvent.seq === memberEvent.seq && guestEvent.row.rev === memberEvent.row.rev
    && memberEvent.row.task.title === task.title && !guestEvent.row.task.title && guestEvent.row.task.status === 'done'
    && !('target' in guestEvent.row.task));
  rooms.publishRow({ callId: a.callId, row: { ...work, id: 'shared' }, shareWithGuests: true });
  const shared = conns.of(invited.self).at(-1).row.task;
  t.ok('ゲスト同席中の依頼は題名も共有し投稿先は伏せる', shared.title === task.title && !('target' in shared));
  await run('call.leave', actor(9), guestRef);
  t.ok('ゲスト退出後は新しい返答だけにスレッドの共有を許す',
    access.aborted && rooms.threadAccess(a.callId)?.aborted === false);
  t.ok('招待の退出後は同じ招待で復帰できない', await denied(run('call.join', actor(9),
    { ...guestRef, media, requestId: 'again', intent: 'resume' }), 'CALL_NOT_MEMBER'));
  await Promise.all([1, 2, 3, 4, 5].map(n => join(actor(n))));
  t.ok('6 人で満席、7 人目を断る', await denied(join(actor(6)), 'CALL_FULL'));
  clock.tick(RENEW_MS);
  await run('call.state', owner, { ...ref, media });
  clock.tick(SEAT_MS - RENEW_MS);
  t.ok('更新した席だけが残る', (await list(owner))[0].count === 1);
  clock.tick(RENEW_MS);
  const next = await join(owner);
  t.ok('期限切れで終了。前回の要求は次の回に効かず、履歴に招待客を含めない',
    next.callId !== a.callId && await denied(join(member, room, { intent: 'resume', callId: a.callId }), 'CALL_ENDED')
    && !(await run('call.leave', owner, ref)).left
    && changes('end').find(c => c.args.callId === a.callId).args.people.length === CALL_MAX);
  t.ok('受信した合図は共通契約に従う', conns.of(b.self).every(event => CallEvent.safeParse({ kind: 'event', event }).success));
  rooms.close();
}
