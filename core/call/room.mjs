// チャンネルの通話（C1）の部屋。部屋はチャンネルごとに 1 つで、ホストの記憶の中にだけある（書き残さない。再起動で空になる）。
// 参加者は「接続ごとの ID」（/ws の接続 1 本に 1 つ。server.mjs が作る）で持ち、その ID がほかの参加者から見た相手の id にもなる。
// ホストは合図を運ぶだけで、声・映像は端末どうしが直に（つながらなければ TURN を通して）流す（決めごと 8・15）。
//   入る   6 人まで（決めごと 18）。7 人目は CALL_FULL で断る。1 つの接続が入れる部屋は 1 つ（別の部屋へ入ると前の部屋を出る）。
//   席     入ると 5 秒の席を持つ。画面は 2 秒ごとに state を送って延ばす。延ばさなければ期限で外す（端末が黙って落ちたとき）。
//   共有   画面共有は 1 度に 1 人。ほかの人が共有している間の screen: true は CALL_SHARE_BUSY で断る。
//   合図   offer・answer・ice は同じ部屋の宛先の接続だけへ送る。入った・出た・状態は同じ部屋のほかの全員へ。
// 送る口 send(connId, event) は server.mjs が渡す（その接続の WS へ { kind: 'event', event } を書く）。
// 知らせ onChange(change) は、部屋の始まり（start。最初の 1 人が入った）・出た（leave）・終わり（end。最後の 1 人が出た）・
//   画面共有の始まり・終わり（share { on }）を渡す。通話の始まりのベル（C6）と、書き起こしのスレッドの区切り・共有の印（C4）が使う。
//   終わり（end）には、通話の id・始まりと終わりの時刻・途中で入って出た人も含めた全員の uid（people）を載せる
//   （終わった通話をページに残す。core/call/records.mjs。docs/specs/host.md「終わった通話をページに残す」）。
import { randomUUID } from 'node:crypto';
import { checkCandidate, checkSdp, SignalError } from './signal.mjs';

export const CALL_MAX = 6;
export const SEAT_MS = 5000;
export const RENEW_MS = 2000;

export class CallError extends Error {
  constructor(code, params = {}) {
    super(code);
    this.name = 'CallError';
    this.code = code;
    this.params = params;
  }
}

const NO_MEDIA = Object.freeze({ audio: false, camera: false, screen: false });

/** 画面が渡す media を、3 つの真偽の形へ（無い欄は前の値） */
function mergeMedia(prev, next) {
  const out = { ...prev };
  for (const k of ['audio', 'camera', 'screen']) if (typeof next?.[k] === 'boolean') out[k] = next[k];
  return out;
}

/**
 * @param {{
 *   send: (connId: string, event: object) => void,
 *   max?: number, seatMs?: number, renewMs?: number,
 *   setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (t: any) => void,
 *   onChange?: (change: { type: 'start'|'leave'|'end'|'share', channelId: string, connId?: string, uid?: string|null, on?: boolean,
 *     callId?: string, startedAt?: number, endedAt?: number, people?: (string|null)[] }) => void,
 *   now?: () => number, newId?: () => string,
 * }} o
 */
export function createCallRooms({ send, max = CALL_MAX, seatMs = SEAT_MS, renewMs = RENEW_MS,
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }, clearTimer = (t) => clearTimeout(t), onChange = () => {},
  now = Date.now, newId = () => `call_${randomUUID()}` } = {}) {
  /** channelId → { channelId, callId, startedAt, people: Set<uid|null>（入った全員）, peers: Map<connId, Peer>, sharing: connId|null } */
  const rooms = new Map();
  /** connId → channelId（1 つの接続は 1 つの部屋） */
  const byConn = new Map();

  const deliver = (connId, event) => { try { send(connId, { type: 'call', sessionId: null, ...event }); } catch { /* 切れかけの接続 */ } };
  // 知らせる側の失敗で部屋の操作を止めない
  const notify = (change) => { try { onChange(change); } catch { /* 受け側の失敗 */ } };
  const view = (p) => ({ id: p.id, uid: p.uid, media: { ...p.media } });
  const others = (room, connId, event) => { for (const id of room.peers.keys()) if (id !== connId) deliver(id, event); };

  function seat(room, peer) {
    if (peer.timer) clearTimer(peer.timer);
    peer.timer = setTimer(() => remove(room.channelId, peer.id, 'expired'), seatMs);
  }

  /** 参加者を外す。外した人にも（まだつながっていれば）left を送る。reason: leave|closed|expired|removed */
  function remove(channelId, connId, reason) {
    const room = rooms.get(channelId);
    const peer = room?.peers.get(connId);
    if (!peer) return false;
    if (peer.timer) clearTimer(peer.timer);
    room.peers.delete(connId);
    byConn.delete(connId);
    const wasSharing = room.sharing === connId;
    if (wasSharing) room.sharing = null;
    const event = { channelId, signal: 'left', from: connId, reason, sharing: room.sharing };
    others(room, connId, event);
    if (reason !== 'leave' && reason !== 'closed') deliver(connId, event);
    if (wasSharing) notify({ type: 'share', channelId, connId, uid: peer.uid, on: false });
    notify({ type: 'leave', channelId, connId, uid: peer.uid });
    if (room.peers.size === 0) {
      rooms.delete(channelId);
      notify({ type: 'end', channelId, callId: room.callId, startedAt: room.startedAt, endedAt: now(), people: [...room.people] });
    }
    return true;
  }

  function joined(channelId, connId) {
    const room = rooms.get(channelId);
    const peer = room?.peers.get(connId);
    if (!peer) throw new CallError('CALL_NOT_JOINED', { id: channelId });
    return { room, peer };
  }

  const snapshot = (room, self) => ({
    channelId: room.channelId,
    callId: room.callId,
    self,
    peers: [...room.peers.values()].filter((p) => p.id !== self).map(view),
    sharing: room.sharing,
    max, seatMs, renewMs,
  });

  return {
    max,
    /**
     * 入る。uid は入る人（Plus の uid。Plus でないホストのオーナーは null）。入ってよいかは呼ぶ側（ops）が先に確かめる。
     * 返りは自分の id・ほかの参加者・共有中の人・上限と席の長さ。入った人が今いる全員へ offer を送る（今いる人は待つ）。
     */
    join({ channelId, connId, uid = null, media }) {
      const current = byConn.get(connId);
      if (current && current !== channelId) remove(current, connId, 'leave');
      let room = rooms.get(channelId);
      const again = room?.peers.get(connId);
      if (again) {
        seat(room, again);
        return snapshot(room, connId);
      }
      if (room && room.peers.size >= max) throw new CallError('CALL_FULL', { max });
      const fresh = !room;
      if (!room) { room = { channelId, callId: newId(), startedAt: now(), people: new Set(), peers: new Map(), sharing: null }; rooms.set(channelId, room); }
      // 画面共有は入った後の state で始める（入るときに席を取り合わない）
      const peer = { id: connId, uid: typeof uid === 'string' && uid ? uid : null, media: { ...mergeMedia({ ...NO_MEDIA, audio: true }, media), screen: false }, timer: null };
      room.peers.set(connId, peer);
      room.people.add(peer.uid);
      byConn.set(connId, channelId);
      seat(room, peer);
      others(room, connId, { channelId, signal: 'joined', peer: view(peer) });
      if (fresh) notify({ type: 'start', channelId, connId, uid: peer.uid });
      return snapshot(room, connId);
    },

    /** 入れるか（席が空いているか・もう入っているか）。入れなければ join と同じ CALL_FULL。部屋は変えない（ops が鍵を取る前に見る） */
    checkJoin({ channelId, connId }) {
      const room = rooms.get(channelId);
      if (room && !room.peers.has(connId) && room.peers.size >= max) throw new CallError('CALL_FULL', { max });
      return true;
    },

    /** 出る（入っていなければ何もしない） */
    leave({ channelId, connId }) {
      return { left: remove(channelId, connId, 'leave') };
    },

    /** 席を延ばし、声・カメラ・画面共有の状態を変える（変わったときだけほかの人へ知らせる） */
    state({ channelId, connId, media }) {
      const { room, peer } = joined(channelId, connId);
      seat(room, peer);
      const next = mergeMedia(peer.media, media);
      if (next.screen && !peer.media.screen && room.sharing && room.sharing !== connId) throw new CallError('CALL_SHARE_BUSY', { id: room.sharing });
      const changed = ['audio', 'camera', 'screen'].some((k) => next[k] !== peer.media[k]);
      const prevScreen = peer.media.screen;
      peer.media = next;
      if (next.screen) room.sharing = connId;
      else if (room.sharing === connId) room.sharing = null;
      if (changed) others(room, connId, { channelId, signal: 'state', from: connId, media: { ...next }, sharing: room.sharing });
      if (next.screen !== prevScreen) notify({ type: 'share', channelId, connId, uid: peer.uid, on: next.screen });
      return { channelId, self: connId, media: { ...next }, sharing: room.sharing, seatMs, renewMs };
    },

    /** offer・answer・ice を同じ部屋の宛先へ渡す。形の悪いものは CALL_BAD_SIGNAL（reason 付き）で断る */
    signal({ channelId, connId, to, kind, sdp, candidate }) {
      const { room } = joined(channelId, connId);
      if (to === connId || !room.peers.has(to)) throw new CallError('CALL_PEER_GONE', { id: String(to ?? '') });
      try {
        if (kind === 'offer' || kind === 'answer') {
          checkSdp(sdp);
          deliver(to, { channelId, signal: kind, from: connId, sdp });
        } else if (kind === 'ice') {
          deliver(to, { channelId, signal: 'ice', from: connId, candidate: checkCandidate(candidate) });
        } else throw new SignalError('kind');
      } catch (err) {
        if (err instanceof SignalError) throw new CallError('CALL_BAD_SIGNAL', { reason: err.reason });
        throw err;
      }
      return { sent: true };
    },

    /** 接続が切れた（/ws の close）。入っていた部屋から外す */
    dropConnection(connId, reason = 'closed') {
      const channelId = byConn.get(connId);
      return channelId ? remove(channelId, connId, reason) : false;
    },

    /** チャンネルに入れなくなった人（people から外れた等）を外す */
    remove: (channelId, connId) => remove(channelId, connId, 'removed'),

    /** その接続が入っている部屋（無ければ null） */
    roomOf: (connId) => byConn.get(connId) ?? null,

    /** 今ある部屋の人数と共有中の人（チャンネルの脇の人数の表示用。絞り込みは呼ぶ側） */
    list: () => [...rooms.values()].map((r) => ({ channelId: r.channelId, count: r.peers.size, sharing: r.sharing })),

    /** 1 つの部屋の様子（無ければ null） */
    get(channelId) {
      const room = rooms.get(channelId);
      return room ? { channelId, peers: [...room.peers.values()].map(view), sharing: room.sharing } : null;
    },

    /** 全部の席の時計を止める（ホストの終わり・試験の後片付け） */
    close() {
      for (const room of rooms.values()) for (const p of room.peers.values()) if (p.timer) clearTimer(p.timer);
      rooms.clear();
      byConn.clear();
    },
  };
}
