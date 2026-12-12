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
import { parseCallInput } from './contract.mjs';
import { authenticated } from './admission.mjs';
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

// 新しいホストで createCallRooms の代わりに使う。接続情報・中継の鍵はホストだけが渡す。
// begin の完了後に start を通知する。着信の確定は席の確保と同じ同期処理で行う。
export function createCallRoomsV2({
  canRead, begin, send, onChange, accept = () => { throw new CallError('CALL_RING_CLOSED'); },
  guestRoom = () => null, revokeGuest = () => {}, live = () => ({}), onSeats = () => {},
  hostInstance = randomUUID(), now = Date.now,
  setTimer = (fn, ms) => setTimeout(fn, ms).unref(), clearTimer = clearTimeout,
}) {
  const rooms = new Map();
  const starting = new Map();
  const byConn = new Map();
  const byUser = new Map();
  const key = r => JSON.stringify([r.kind, r.channelId, r.threadId ?? null]);
  const base = { version: 2, hostInstance, max: CALL_MAX };
  const seat = self => ({ self, seatMs: SEAT_MS, renewMs: RENEW_MS });
  const identity = r => ({ room: r.room, callId: r.callId, startedAt: r.startedAt });
  const face = ({ view: { uid, name, avatarVersion } }) => ({ uid, name, avatarVersion });
  const person = p => ({ connId: p.id, uid: p.uid });
  const route = (r, p) => p.guestRef ? { guestRef: p.guestRef } : { room: r.room };

  function notify(r, type, details) {
    try {
      Promise.resolve(onChange({ ...identity(r), type, ...details })).catch(() => {});
    } catch { /* 通知の失敗で席を残さない */ }
  }

  function deliver(r, p, event) {
    try {
      send(p.id, { type: 'call', sessionId: null, version: 2, hostInstance, callId: r.callId,
        ...route(r, p), ...event });
      return true;
    } catch { return false; }
  }

  function broadcast(r, event) {
    const change = { ...event, seq: ++r.seq };
    const at = now();
    for (const peer of r.peers.values()) if (peer.deadline > at) deliver(r, peer, change);
  }

  function remove(p, reason) {
    const r = p.session;
    if (byConn.get(p.id) !== p) return false;
    byConn.delete(p.id);
    byUser.delete(p.uid);
    if (!r.peers.delete(p.id)) return true; // 開始行を待っている間の切断
    clearTimer(p.timer);
    if (r.sharing === p.id) {
      r.sharing = null;
      notify(r, 'share', { ...person(p), on: false });
    }
    const event = { signal: 'left', from: p.id, reason, sharing: r.sharing };
    broadcast(r, event);
    if (reason === 'expired' || reason === 'removed') deliver(r, p, { ...event, seq: r.seq });
    if (p.guestRef) revokeGuest(p.guestRef);
    onSeats(r.callId, [...r.peers.keys()], { peer: p.id, reason });
    notify(r, 'leave', person(p));
    if (!r.peers.size) {
      rooms.delete(key(r.room));
      notify(r, 'end', { people: [...r.people], endedAt: now() });
    }
    return true;
  }

  function renew(p) {
    clearTimer(p.timer);
    p.deadline = now() + SEAT_MS;
    p.timer = setTimer(() => {
      remove(p, 'expired');
    }, SEAT_MS);
  }

  function expire() {
    for (const p of byConn.values()) if (p.deadline <= now()) remove(p, 'expired');
  }

  function snapshot(r, p, data = live(r.callId)) {
    return {
      seq: r.seq, sharing: r.sharing,
      peers: [...r.peers.values()].filter(other => other !== p).map(other => other.view),
      bots: data.bots ?? [], rings: p.guestRef ? [] : data.rings ?? [],
      transcription: data.transcription ?? { status: 'off', activePeerIds: [] },
    };
  }

  function update(r, p, media) {
    if (media.screen && r.sharing && r.sharing !== p.id) throw new CallError('CALL_SHARE_BUSY');
    const previous = p.view.media;
    if (previous.screen !== media.screen) {
      r.sharing = media.screen ? p.id : null;
      notify(r, 'share', { ...person(p), on: media.screen });
    }
    p.view.media = media;
    if (Object.keys(media).some(k => previous[k] !== media[k])) {
      broadcast(r, { signal: 'state', from: p.id, media, sharing: r.sharing });
    }
  }

  // 開始中の住所だけ待つ。開始行が失敗したら予約を解放し、次の開始要求が改めて試せる。
  async function start(r, p, actor) {
    try {
      const { chat } = await begin({ ...identity(r), by: face(p), workspaceId: actor.workspaceId });
      if (!await canRead(actor, r.room) || byConn.get(p.id) !== p) {
        notify(r, 'end', { people: [], endedAt: now() });
        throw new CallError('CALL_NOT_MEMBER');
      }
      r.chat = chat;
      rooms.set(key(r.room), r);
      enter(r, p);
    } catch (error) {
      remove(p, 'closed');
      throw error;
    }
  }

  function enter(r, p) {
    r.peers.set(p.id, p);
    if (!p.guestRef) r.people.add(p.uid);
    renew(p);
    if (r.peers.size === 1) notify(r, 'start', person(p));
    if (p.view.media.screen) {
      r.sharing = p.id;
      notify(r, 'share', { ...person(p), on: true });
    }
    broadcast(r, { signal: 'joined', peer: p.view });
    onSeats(r.callId, [...r.peers.keys()], undefined, { ...person(p), guest: !!p.guestRef });
  }

  async function run(op, actor, raw, ice = null) {
    if (!['call.rooms', 'call.join', 'call.leave', 'call.signal', 'call.state', 'call.snapshot'].includes(op)) throw new CallError('INVALID');
    const input = parseCallInput(op, raw);
    if (!authenticated(actor)) throw new CallError('CALL_NEEDS_CONNECTION');
    const { connId: id, uid, workspaceId } = actor;
    expire();
    if (op === 'call.rooms') {
      const visible = [];
      for (const r of [...rooms.values()]) {
        if (workspaceId === r.workspaceId && await canRead(actor, r.room) && rooms.get(key(r.room)) === r) {
          const people = [...r.peers.values()].map(face);
          visible.push({ ...identity(r), people, count: people.length, sharing: r.sharing, joined: r.peers.has(id) });
        }
      }
      return { ...base, self: id, rooms: visible };
    }

    const { guestRef, callId, media } = input;
    const current = byConn.get(id);
    const owns = current && current.uid === uid && current.session.workspaceId === workspaceId
      && current.guestRef === guestRef && current.session.callId === callId
      && (guestRef || key(input.room) === key(current.session.room));
    if (op === 'call.leave') return { left: !!owns && remove(current, 'leave') };

    // guestRoom は本人・作業場所・有効期限を照合した招待だけを解決する。
    const room = guestRef ? guestRoom(actor, guestRef, callId) : input.room;
    if (!room || (!guestRef && !await canRead(actor, room))) {
      if (owns) remove(current, 'removed');
      throw new CallError('CALL_NOT_MEMBER');
    }
    const address = key(room);
    if (actor.connected?.() === false) throw new CallError('CALL_NEEDS_CONNECTION');
    if (op === 'call.join' && starting.has(address)) {
      await starting.get(address).catch(() => {});
      return run(op, actor, input, ice);
    }
    expire();
    let r = rooms.get(address);
    if (r && r.workspaceId !== workspaceId) throw new CallError('CALL_NOT_MEMBER');
    if (callId && r?.callId !== callId) throw new CallError('CALL_ENDED');
    let p = r?.peers.get(id);
    if (op === 'call.join') {
      if ((byConn.has(id) && !p) || (byUser.has(uid) && byUser.get(uid) !== p)
          || (p && (p.uid !== uid || p.guestRef !== guestRef))) throw new CallError('CALL_NOT_JOINED');
      if (guestRef && !p && input.intent !== 'accept') throw new CallError('CALL_NOT_JOINED');
      if (!p && r?.peers.size >= CALL_MAX) throw new CallError('CALL_FULL', { max: CALL_MAX });
      if (media.screen && r?.sharing && r.sharing !== id) throw new CallError('CALL_SHARE_BUSY');
      if (input.intent === 'accept') accept(actor, input);
      if (p) {
        renew(p);
        update(r, p, media);
      } else {
        const fresh = !r;
        r ??= { room, workspaceId, callId: randomUUID(), startedAt: now(), peers: new Map(),
          people: new Set(), sharing: null, seq: 0 };
        const view = { id, uid, name: actor.name ?? '', avatarVersion: actor.avatarVersion ?? null, media };
        p = { id, uid, guestRef, session: r, view };
        byConn.set(id, p);
        byUser.set(uid, p);
        if (fresh) {
          const pending = start(r, p, actor).finally(() => starting.delete(address));
          starting.set(address, pending);
          await pending;
        } else enter(r, p);
      }
      return { ...base, ...seat(id), ...route(r, p), callId: r.callId, startedAt: r.startedAt,
        ...(guestRef ? {} : { chat: r.chat }), ...snapshot(r, p), ice };
    }

    if (!owns || p !== current) throw new CallError('CALL_NOT_JOINED');
    if (op === 'call.state') {
      update(r, p, media);
      renew(p);
      return { ...seat(id), media, sharing: r.sharing, ice };
    }
    if (op === 'call.snapshot') {
      const data = live(r.callId);
      return { ...snapshot(r, p, data), rows: guestRef ? [] : data.rows ?? [] };
    }
    if (op === 'call.signal') {
      const target = r.peers.get(input.to);
      const payload = input.kind === 'ice' ? { candidate: input.candidate } : { sdp: input.sdp };
      if (!target || target === p || !deliver(r, target, { signal: input.kind, from: id, ...payload })) {
        throw new CallError('CALL_PEER_GONE');
      }
      return { sent: true };
    }
    throw new CallError('INVALID');
  }

  // 音声の接続は席を延長しない。照合中の退出・同じ接続での入り直しも区別する。
  async function voiceSeat(actor, { peer, callId, room, guestRef }) {
    const p = byConn.get(peer);
    if (!authenticated(actor) || !p || actor.uid !== p.uid || p.session.callId !== callId
        || actor.workspaceId !== p.session.workspaceId || guestRef !== p.guestRef
        || (!guestRef && key(room) !== key(p.session.room))) return null;
    const valid = () => byConn.get(peer) === p && p.deadline > now() && actor.connected?.() !== false;
    if (!valid()) return null;
    const allowed = guestRef ? guestRoom(actor, guestRef, callId) : await canRead(actor, room);
    if (!allowed || !valid()) return null;
    return { valid, person: p.view, startedAt: p.session.startedAt };
  }

  function publish(callId, event) {
    for (const r of rooms.values()) if (r.callId === callId) return broadcast(r, event);
  }

  return {
    run, hostInstance, voiceSeat,
    onlyPerson(callId, uid) {
      const p = byUser.get(uid);
      return p?.session.callId === callId && p.session.peers.size === 1 && p.session.peers.has(p.id);
    },
    publishRings({ callId, rings }) {
      for (const r of rooms.values()) if (r.callId === callId) {
        const seq = ++r.seq;
        for (const p of r.peers.values()) if (!p.guestRef && p.deadline > now()) deliver(r, p, { signal: 'ringState', seq, rings });
      }
    },
    publishBots: ({ callId, bots }) => publish(callId, { signal: 'botState', bots }),
    publishRow: ({ callId, row }) => publish(callId, { signal: 'transcript', row }),
    publishTranscription: ({ callId, transcription }) => publish(callId, { signal: 'transcription', transcription }),
    disconnect(id) { const p = byConn.get(id); return !!p && remove(p, 'closed'); },
    removeUser(channelId, uid) {
      const p = byUser.get(uid);
      return p?.session.room.channelId === channelId && remove(p, 'removed');
    },
    close() { for (const p of byConn.values()) remove(p, 'closed'); },
  };
}
