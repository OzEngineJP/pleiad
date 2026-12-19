import { randomUUID } from 'node:crypto';
import { CALL_VERSION, parseCallInput } from './contract.mjs';
import { authenticated } from './admission.mjs';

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
  const base = { version: CALL_VERSION, hostInstance, max: CALL_MAX };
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

  function guestRow(row, shareWithGuests) {
    if (row.task) {
      const { title, status } = row.task;
      return { ...row, task: shareWithGuests ? { title, status } : { status } };
    }
    // 追加者の退出で字幕の確定が遅れても、配信時にゲストの席には空の行だけを送り連番を保つ。
    return shareWithGuests === false ? { ...row, text: '' } : row;
  }

  function deliver(r, p, event, shareWithGuests) {
    try {
      send(p.id, { type: 'call', sessionId: null, version: CALL_VERSION, hostInstance, callId: r.callId,
        ...route(r, p), ...event,
        ...(p.guestRef && event.signal === 'transcript' ? { row: guestRow(event.row, shareWithGuests) } : {}) });
      return true;
    } catch { return false; }
  }

  function broadcast(r, event, shareWithGuests) {
    const change = { ...event, seq: ++r.seq };
    const at = now();
    for (const peer of r.peers.values()) if (peer.deadline > at) deliver(r, peer, change, shareWithGuests);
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
    if (p.guestRef) {
      r.threadAccess?.abort();
      r.threadAccess = null;
    }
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
      return { ...base, self: id, selfUid: uid, rooms: visible };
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
        r ??= { room, workspaceId, starter: id, callId: randomUUID(), startedAt: now(), peers: new Map(),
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

  function publish(callId, event, shareWithGuests) {
    for (const r of rooms.values()) if (r.callId === callId) return broadcast(r, event, shareWithGuests);
  }

  return {
    run, hostInstance, voiceSeat,
    // 通常の席は canRead を通る。ゲストの入室前に、共有中の返答も取り消す。
    threadAccess(callId) {
      for (const r of rooms.values()) if (r.callId === callId && r.peers.size) {
        if ([...r.peers.values()].some(p => p.guestRef)) return null;
        return (r.threadAccess ??= new AbortController()).signal;
      }
      return null;
    },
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
    publishRow: ({ callId, row, shareWithGuests }) => publish(callId, { signal: 'transcript', row }, shareWithGuests),
    publishTranscription: ({ callId, transcription }) => publish(callId, { signal: 'transcription', transcription }),
    disconnect(id) { const p = byConn.get(id); return !!p && remove(p, 'closed'); },
    removeUser(channelId, uid) {
      const p = byUser.get(uid);
      return p?.session.room.channelId === channelId && remove(p, 'removed');
    },
    close() { for (const p of byConn.values()) remove(p, 'closed'); },
  };
}
