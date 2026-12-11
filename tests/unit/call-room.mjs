// チャンネルの通話（C1。core/call/room.mjs・signal.mjs・core/ops/call.mjs）: 部屋と合図。
// サーバーを立てずに、偽の接続（送られた出来事を貯めるだけ）と偽の時計で、部屋と registry.invoke を通す。
//   入る・出る・切れる・席の期限（5 秒、2 秒ごとに延ばす）・7 人目・画面共有は 1 人・形の悪い SDP と候補・宛先だけへ送る・people だけ入れる
import { registry } from '../../core/ops/index.mjs';
import { createCallRooms, CALL_MAX, SEAT_MS, RENEW_MS } from '../../core/call/room.mjs';
import { checkSdp, checkCandidate, SDP_MAX, CANDIDATE_MAX } from '../../core/call/signal.mjs';
import { ChannelError } from '../../core/channels/service.mjs';

export const name = 'call-room';
export const title = 'チャンネルの通話の部屋と合図: 入る・出る・切れる・席の期限・7 人目・画面共有は 1 人・形の悪い SDP・宛先だけへ・people だけ';

const HUMAN = { by: 'human', via: 'ui', local: true };
const OWNER = 'uid-owner-1';
const MEMBER = 'uid-member-2';
const OUTSIDER = 'uid-outsider-3';

/** 偽の時計（setTimer・clearTimer と、時刻を進める tick） */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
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

  // ---- 部屋
  const clock = fakeClock();
  const conns = fakeConnections();
  const rooms = createCallRooms({ send: conns.send, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  t.ok('上限と席の長さは 6 人・5 秒・2 秒', CALL_MAX === 6 && SEAT_MS === 5000 && RENEW_MS === 2000 && rooms.max === 6);

  const a = rooms.join({ channelId: 'c1', connId: 'A', uid: OWNER });
  t.ok('1 人目: 自分の id と空の参加者・共有なし', a.self === 'A' && a.peers.length === 0 && a.sharing === null && a.seatMs === 5000 && a.renewMs === 2000);
  const b = rooms.join({ channelId: 'c1', connId: 'B', uid: MEMBER, media: { camera: true } });
  t.ok('2 人目: 今いる人（A）が返り、A に joined が届く（B 自身には届かない）',
    b.peers.length === 1 && b.peers[0].id === 'A' && b.peers[0].uid === OWNER
    && conns.of('A').length === 1 && conns.of('A')[0].signal === 'joined' && conns.of('A')[0].peer.id === 'B' && conns.of('A')[0].peer.media.camera === true
    && conns.of('A')[0].type === 'call' && conns.of('A')[0].sessionId === null && conns.of('B').length === 0);
  t.ok('入るときの画面共有は付けない（共有は state で始める）', rooms.join({ channelId: 'c1', connId: 'C', uid: MEMBER, media: { screen: true } }).peers.length === 2
    && rooms.get('c1').peers.every((p) => p.media.screen === false));
  conns.clear();

  // 合図は宛先だけへ
  rooms.signal({ channelId: 'c1', connId: 'C', to: 'A', kind: 'offer', sdp: SDP() });
  rooms.signal({ channelId: 'c1', connId: 'A', to: 'C', kind: 'answer', sdp: SDP() });
  rooms.signal({ channelId: 'c1', connId: 'C', to: 'A', kind: 'ice', candidate: CAND });
  t.ok('offer・answer・ice は宛先の接続だけへ届き、送り主が from に付く',
    conns.of('A').map((e) => e.signal).join() === 'offer,ice' && conns.of('A').every((e) => e.from === 'C') && conns.of('A')[0].sdp === SDP()
    && conns.of('C').map((e) => e.signal).join() === 'answer' && conns.of('C')[0].from === 'A' && conns.of('B').length === 0);
  const code = (fn) => { try { fn(); return 'ok'; } catch (e) { return e.code; } };
  t.ok('形の悪い SDP・候補は CALL_BAD_SIGNAL で断り、誰にも届かない', (() => {
    conns.clear();
    return code(() => rooms.signal({ channelId: 'c1', connId: 'C', to: 'A', kind: 'offer', sdp: 'nope' })) === 'CALL_BAD_SIGNAL'
      && code(() => rooms.signal({ channelId: 'c1', connId: 'C', to: 'A', kind: 'ice', candidate: { candidate: 'x' } })) === 'CALL_BAD_SIGNAL'
      && code(() => rooms.signal({ channelId: 'c1', connId: 'C', to: 'A', kind: 'bye' })) === 'CALL_BAD_SIGNAL'
      && conns.of('A').length === 0;
  })());
  t.ok('部屋にいない宛先・自分宛て・入っていない部屋からの合図は断る',
    code(() => rooms.signal({ channelId: 'c1', connId: 'C', to: 'Z', kind: 'offer', sdp: SDP() })) === 'CALL_PEER_GONE'
    && code(() => rooms.signal({ channelId: 'c1', connId: 'C', to: 'C', kind: 'offer', sdp: SDP() })) === 'CALL_PEER_GONE'
    && code(() => rooms.signal({ channelId: 'c2', connId: 'C', to: 'A', kind: 'offer', sdp: SDP() })) === 'CALL_NOT_JOINED'
    && code(() => rooms.signal({ channelId: 'c1', connId: 'X', to: 'A', kind: 'offer', sdp: SDP() })) === 'CALL_NOT_JOINED');

  // 画面共有は 1 度に 1 人
  conns.clear();
  const share = rooms.state({ channelId: 'c1', connId: 'B', media: { screen: true } });
  t.ok('画面共有を始めると、ほかの人に state（共有中の人つき）が届く',
    share.sharing === 'B' && conns.of('A').length === 1 && conns.of('A')[0].signal === 'state' && conns.of('A')[0].sharing === 'B' && conns.of('B').length === 0);
  t.ok('ほかの人が共有している間の共有は CALL_SHARE_BUSY', code(() => rooms.state({ channelId: 'c1', connId: 'A', media: { screen: true } })) === 'CALL_SHARE_BUSY'
    && rooms.get('c1').sharing === 'B');
  conns.clear();
  rooms.state({ channelId: 'c1', connId: 'A' });
  t.ok('状態が変わらない state（席の延長だけ）は誰にも知らせない', conns.of('B').length === 0 && conns.of('C').length === 0);

  // 出る
  conns.clear();
  t.ok('出る: ほかの全員に left（reason: leave）が届き、共有も空く',
    rooms.leave({ channelId: 'c1', connId: 'B' }).left === true
    && ['A', 'C'].every((id) => conns.of(id).length === 1 && conns.of(id)[0].signal === 'left' && conns.of(id)[0].from === 'B' && conns.of(id)[0].reason === 'leave' && conns.of(id)[0].sharing === null)
    && conns.of('B').length === 0 && rooms.get('c1').sharing === null && rooms.get('c1').peers.length === 2);
  t.ok('入っていない部屋から出ても何もしない', rooms.leave({ channelId: 'c1', connId: 'B' }).left === false);

  // 切れる
  conns.clear();
  t.ok('接続が切れる: 部屋から外し、ほかの人に left（reason: closed）', rooms.dropConnection('C') === true
    && conns.of('A').length === 1 && conns.of('A')[0].reason === 'closed' && conns.of('C').length === 0 && rooms.roomOf('C') === null);
  t.ok('入っていない接続が切れても何もしない', rooms.dropConnection('nobody') === false);

  // 席の期限
  rooms.join({ channelId: 'c1', connId: 'D', uid: MEMBER });
  conns.clear();
  clock.tick(2000); rooms.state({ channelId: 'c1', connId: 'A' });
  clock.tick(2000); rooms.state({ channelId: 'c1', connId: 'A' });
  t.ok('2 秒ごとに延ばしている人は 4 秒経っても残る', rooms.get('c1').peers.length === 2 && conns.of('A').length === 0);
  clock.tick(1500);
  t.ok('延ばさなかった人（D）は 5 秒で外れ、ほかの人と本人に left（reason: expired）が届く',
    rooms.get('c1').peers.map((p) => p.id).join() === 'A'
    && conns.of('A').some((e) => e.signal === 'left' && e.from === 'D' && e.reason === 'expired')
    && conns.of('D').some((e) => e.signal === 'left' && e.from === 'D' && e.reason === 'expired'));
  t.ok('期限で外れた人の合図・state は CALL_NOT_JOINED（入り直す）', code(() => rooms.state({ channelId: 'c1', connId: 'D' })) === 'CALL_NOT_JOINED');
  clock.tick(5000);
  t.ok('最後の人も外れると部屋が消え、席の時計も残らない', rooms.get('c1') === null && clock.pending === 0 && rooms.list().length === 0);

  // 7 人目
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'];
  for (const id of ids.slice(0, 6)) rooms.join({ channelId: 'c3', connId: id, uid: MEMBER });
  conns.clear();
  t.ok('6 人まで入れ、7 人目は CALL_FULL で断る（部屋の人には何も届かない）',
    rooms.get('c3').peers.length === 6 && code(() => rooms.join({ channelId: 'c3', connId: 'p7', uid: MEMBER })) === 'CALL_FULL'
    && rooms.get('c3').peers.length === 6 && ids.every((id) => conns.of(id).length === 0) && rooms.roomOf('p7') === null);
  rooms.leave({ channelId: 'c3', connId: 'p1' });
  t.ok('1 人出ると 7 人目が入れる', rooms.join({ channelId: 'c3', connId: 'p7', uid: MEMBER }).peers.length === 5);
  t.ok('同じ接続が入り直しても数は増えない（席を延ばすだけ）', rooms.join({ channelId: 'c3', connId: 'p7', uid: MEMBER }).peers.length === 5 && rooms.get('c3').peers.length === 6);
  conns.clear();
  rooms.join({ channelId: 'c4', connId: 'p2', uid: MEMBER });
  t.ok('別の部屋へ入ると前の部屋を出る（1 つの接続は 1 つの部屋）', rooms.roomOf('p2') === 'c4' && rooms.get('c3').peers.length === 5
    && conns.of('p3').some((e) => e.signal === 'left' && e.from === 'p2'));
  rooms.close();
  t.ok('close で席の時計が全部止まる', clock.pending === 0);

  // ---- 操作（call.*）: people だけ・接続の無い呼び出し・形の悪い入力
  const clock2 = fakeClock();
  const conns2 = fakeConnections();
  const rooms2 = createCallRooms({ send: conns2.send, setTimer: clock2.setTimer, clearTimer: clock2.clearTimer });
  const CHANNELS = {
    c_team: { id: 'c_team', kind: 'channel', name: 'team', people: [{ uid: MEMBER, addedBy: OWNER, addedAt: 1 }], createdAt: 0 },
    c_solo: { id: 'c_solo', kind: 'channel', name: 'solo', createdAt: 0 },
    d_owl: { id: 'd_owl', kind: 'dm', botId: 'b_owl', createdAt: 0 },
  };
  const channels = { get: async ({ channelId }) => { const c = CHANNELS[channelId]; if (!c) throw new ChannelError('CHANNEL_NOT_FOUND', { id: channelId }); return c; } };
  const deps = (connId, actorUid = null) => ({ locale: 'ja', channels, ownerUid: () => OWNER, actorUid, call: { rooms: rooms2, connectionId: connId, hostInstance: 'host-1' } });
  const inv = (id, args, d) => registry.invoke(HUMAN, id, args, d);

  t.ok('call.* は画面だけ（MCP・CLI に出さない）・TURN の鍵を返す join・state は human-only・leave・signal は write・rooms は読み取り',
    ['join', 'leave', 'state', 'signal', 'rooms'].every((v) => { const op = registry.get(`call.${v}`); return op && op.surfaces.ui === true && op.surfaces.mcp === false && op.surfaces.cli === false; })
    && registry.get('call.rooms').risk === 'read' && ['leave', 'signal'].every((v) => registry.get(`call.${v}`).risk === 'write')
    && ['join', 'state'].every((v) => registry.get(`call.${v}`).risk === 'human-only'));
  const own = await inv('call.join', { channelId: 'c_team' }, deps('O'));
  t.ok('オーナー（メンバーの印の無い画面）は入れ、hostInstance が返る', own.ok && own.result.self === 'O' && own.result.hostInstance === 'host-1');
  const mem = await inv('call.join', { channelId: 'c_team', media: { audio: true, camera: true } }, deps('M', MEMBER));
  t.ok('people にいるメンバーは入れる（uid はメンバーのもの）', mem.ok && mem.result.peers[0].uid === OWNER && rooms2.get('c_team').peers.find((p) => p.id === 'M').uid === MEMBER);
  const out = await inv('call.join', { channelId: 'c_team' }, deps('X', OUTSIDER));
  t.ok('people にいない人は CALL_NOT_MEMBER で断る', !out.ok && out.code === 'CALL_NOT_MEMBER' && rooms2.roomOf('X') === null);
  const solo = await inv('call.join', { channelId: 'c_solo' }, deps('S', MEMBER));
  const soloOwner = await inv('call.join', { channelId: 'c_solo' }, deps('S2'));
  t.ok('people の無いチャンネルはオーナーだけ', !solo.ok && solo.code === 'CALL_NOT_MEMBER' && soloOwner.ok);
  const dm = await inv('call.join', { channelId: 'd_owl' }, deps('Q'));
  const none = await inv('call.join', { channelId: 'c_none' }, deps('Q'));
  t.ok('DM には通話を置かない・無いチャンネルは CHANNEL_NOT_FOUND', !dm.ok && dm.code === 'CALL_NOT_MEMBER' && !none.ok && none.code === 'CHANNEL_NOT_FOUND');
  const noConn = await inv('call.join', { channelId: 'c_team' }, { locale: 'ja', channels, ownerUid: () => OWNER });
  t.ok('接続の無い呼び出し（/ws の invoke 以外）は CALL_NEEDS_CONNECTION', !noConn.ok && noConn.code === 'CALL_NEEDS_CONNECTION');
  const mcp = await registry.invoke({ by: 'agent', via: 'mcp', sessionId: 's1' }, 'call.join', { channelId: 'c_team' }, deps('A1'));
  t.ok('AI（MCP）からは見えない', !mcp.ok && mcp.code === 'NOT_FOUND');

  conns2.clear();
  const sig = await inv('call.signal', { channelId: 'c_team', to: 'O', kind: 'offer', sdp: SDP() }, deps('M', MEMBER));
  t.ok('call.signal: 宛先の接続だけへ届く', sig.ok && conns2.of('O').length === 1 && conns2.of('O')[0].signal === 'offer' && conns2.of('O')[0].from === 'M');
  const bad = await inv('call.signal', { channelId: 'c_team', to: 'O', kind: 'offer', sdp: 'v=0\r\nm=text 9 x 0\r\n' }, deps('M', MEMBER));
  t.ok('call.signal: 形の悪い SDP は CALL_BAD_SIGNAL（理由が文に入る）', !bad.ok && bad.code === 'CALL_BAD_SIGNAL' && bad.error.includes('sdp-media-kind'));
  const long = await inv('call.signal', { channelId: 'c_team', to: 'O', kind: 'offer', sdp: 'v=0' + 'x'.repeat(SDP_MAX) }, deps('M', MEMBER));
  t.ok('call.signal: 12000 字を超える SDP は入力の形で断る', !long.ok && long.code === 'INVALID');
  const rl = await inv('call.rooms', {}, deps('M', MEMBER));
  t.ok('call.rooms: 入れるチャンネルの部屋だけ（オーナーだけの c_solo は見せない）',
    rl.ok && rl.result.rooms.map((r) => r.channelId).join() === 'c_team' && rl.result.rooms[0].count === 2 && rl.result.rooms[0].joined === true && rl.result.max === 6);

  // people から外れた人は、次の延長で外す
  CHANNELS.c_team.people = [];
  conns2.clear();
  const kicked = await inv('call.state', { channelId: 'c_team' }, deps('M', MEMBER));
  t.ok('people から外れたメンバーは、次の state で CALL_NOT_MEMBER になり部屋から外れる（ほかの人に left: removed）',
    !kicked.ok && kicked.code === 'CALL_NOT_MEMBER' && rooms2.roomOf('M') === null
    && conns2.of('O').some((e) => e.signal === 'left' && e.from === 'M' && e.reason === 'removed'));
  const left = await inv('call.leave', { channelId: 'c_team' }, deps('O'));
  t.ok('call.leave: 出られる', left.ok && left.result.left === true && rooms2.get('c_team') === null);
  rooms2.close();
}
