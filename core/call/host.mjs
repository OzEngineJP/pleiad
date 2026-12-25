import { postCallSummary } from '../bots/call-reply.mjs';
import { randomUUID } from 'node:crypto';
import { channelPeople, channelWorkspaceId, personNotify } from '../channels/types.mjs';
import { CALL_VERSION } from './contract.mjs';
import { authenticated, createCallAdmission } from './admission.mjs';
import { CallError, CALL_MAX, createCallRoomsV2 } from './room.mjs';
import { createCallInvites } from './invites.mjs';
import { createCallJournal } from './journal.mjs';
import { createCallTranscript } from './transcript.mjs';

const face = ({ uid, name, avatarVersion }) => ({ uid, name: name ?? '', avatarVersion: avatarVersion || null });

export function createCallHost({ db, botHost, replyRoute, enabled, voice, hostInstance, ownerUid, directory, policy, t,
  screens, send, push, callMissed, log, now = Date.now }) {
  const { channels } = botHost.opsDeps();
  const sessions = new Map();
  const canRead = createCallAdmission({ channels, ownerUid,
    canReadDirect: (channel, uid) => channelPeople(channel).some(p => p.uid === uid) });
  const journal = createCallJournal({ db, writeNotice: channels.writeCallNotice, policy, t, log,
    canRead: (actor, room, ws) => actor.workspaceId === ws && canRead(actor, room),
    channelName: async (channelId, uid) => {
      const channel = await channels.get({ channelId });
      if (channel.kind !== 'direct') return channel.name;
      const peer = channel.people.find(p => p.uid !== uid);
      return peer?.name || t('channels:feed.unknownPerson');
    } });

  function broadcast(s, event, recipient) {
    for (const actor of screens()) {
      if (!authenticated(actor) || actor.workspaceId !== s.workspaceId || !actor.connected()) continue;
      if (recipient === undefined ? !s.members.some(m => m.uid === actor.uid) : actor.uid !== recipient) continue;
      try { send(actor.connId, { type: 'call', sessionId: null, version: CALL_VERSION, hostInstance, ...event }); }
      catch { /* 一つの切断で他の接続への配信を止めない */ }
    }
  }

  const invites = createCallInvites({
    now, context: id => sessions.get(id), posts: room => [...sessions.values()].find(s => s.room === room)?.posts ?? [],
    callMissed, onState: data => rooms.publishRings(data), onError: log,
    deliver(delivery) {
      const { recipientUid, signal, payload } = delivery;
      const s = sessions.get(payload.callId);
      if (!s) return;
      let route;
      if (signal === 'ring') s.routes.set(payload.ringId, payload.guestRef ? { guestRef: payload.guestRef } : { room: s.room });
      else {
        route = s.routes.get(payload.ringId);
        s.routes.delete(payload.ringId);
        if (route?.guestRef && payload.result !== 'accepted') revokeGuest(route.guestRef);
      }
      broadcast(s, { signal, ...route, ...payload }, recipientUid);
      push(delivery);
    },
  });
  function revokeGuest(ref) {
    for (const s of sessions.values()) s.guests = s.guests.filter(g => g.guestRef !== ref);
  }

  async function refresh(s) {
    const revision = ++s.revision;
    const channel = await channels.get({ channelId: s.room.channelId }).catch(() => null);
    const root = channel && s.room.kind === 'thread'
      ? await channels.getPost({ channelId: channel.id, postId: s.room.threadId }).catch(() => null) : null;
    if (revision !== s.revision) return;
    const active = s.room.kind !== 'thread' || (root && !root.deletedAt && !root.withdrawnAt);
    const people = active && channel && !channel.archivedAt && channelWorkspaceId(channel) === s.workspaceId
      ? channelPeople(channel, ownerUid()) : [];
    s.members = people.map(({ uid }) => ({ ...face(s.roster.get(uid) ?? { uid }), notify: personNotify(channel, uid, ownerUid()) }));
    s.label = channel?.name ?? '';
    s.ringAll = channel?.kind === 'dm' || channel?.kind === 'direct';
    if (!people.length) s.guests = [];
    for (const p of s.peers.values()) {
      if (p.guest ? !s.guests.some(g => g.uid === p.uid) : !people.some(m => m.uid === p.uid)) {
        rooms.removeUser(s.room.channelId, p.uid);
      }
    }
    invites.reconcile(s.callId);
  }

  async function begin(change) {
    const { room, workspaceId } = change;
    const roster = await list(workspaceId);
    const s = { ...change, roster, ownerUid: ownerUid(), members: [], guests: [], routes: new Map(),
      peers: new Map(), seated: new Set(), revision: 0 };
    await refresh(s);
    const posts = !s.ringAll && (room.kind === 'thread' || s.members.length > CALL_MAX)
      ? await channels.callHistory(room.channelId) : [];
    const result = await journal.begin(change);
    sessions.set(change.callId, Object.assign(s, { startId: result.startId, posts }));
    return result;
  }

  async function onChange({ type, room, callId, uid, connId, endedAt, people }) {
    const s = sessions.get(callId);
    if (!s) return;
    if (type === 'start') {
      s.seated.add(uid);
      const actor = screens().find(a => a.connId === connId);
      if (actor) s.ready = bots.start(actor, { version: CALL_VERSION, channelId: room.channelId, room, callId }, s.startId).catch(log);
      try { invites.ringForStart({ room, callId, fromUid: uid, startId: s.startId }); }
      finally { delete s.posts; }
    } else if (type === 'end') {
      invites.cancelAll(callId);
      sessions.delete(callId);
      bots.end(callId);
      try { await transcript.flush(callId); }
      catch (err) { log(err); await journal.markGap({ callId }); }
      const record = await journal.finish({ callId, endedAt, people });
      if (record) void postCallSummary(record, { channels, replyRoute, enabled, policy })
        .catch(() => log('call.summary_failed'));
    }
  }

  const rooms = createCallRoomsV2({
    hostInstance, send, canRead, begin, onChange: change => onChange(change).catch(log),
    guestRoom(actor, ref, id) {
      const s = sessions.get(id);
      return s?.workspaceId === actor.workspaceId && s.guests.some(g => g.uid === actor.uid && g.guestRef === ref) ? s.room : null;
    },
    revokeGuest, accept: (actor, input) => invites.accept(input, actor, () => true),
    live: id => ({ ...transcript.live(id), ...bots.live(id), rings: invites.snapshot(id) }),
    onSeats(id, peers, left, entered) {
      const s = sessions.get(id);
      if (left) s.peers.delete(left.peer);
      if (entered) s.peers.set(entered.connId, entered);
      s.seated = new Set([...s.peers.values()].map(p => p.uid));
      s.full = peers.length >= CALL_MAX;
      transcript.onSeats(id, peers, left);
      if (entered) {
        try { journal.remember({ callId: id, ...entered }); } catch (error) { log(error); }
        invites.joined(id, entered.uid);
      } else if (peers.length) invites.reconcile(id);
      broadcast(s, { signal: 'roomsChanged' });
    },
  });
  const transcript = createCallTranscript({ voiceSeat: rooms.voiceSeat, publishRow: rooms.publishRow,
    publishTranscription: rooms.publishTranscription, appendFinal: journal.appendFinal, markGap: journal.markGap,
    onHumanPartial: callId => bots.onHumanPartial(callId),
    onHumanFinal: row => bots.onHumanFinal(row), onHumanDrop: callId => bots.onHumanDrop(callId) });
  const bots = botHost.createCallBots({ rooms, transcript, voice, replyRoute, t, log });

  async function list(ws) {
    const people = ws ? await Promise.resolve(directory(ws)).catch(() => null) : [];
    return new Map((people ?? []).map(p => [p.uid, p]));
  }

  async function run(op, actor, input, ice) {
    if (!authenticated(actor) || !actor.connected()) throw new CallError('CALL_NEEDS_CONNECTION');
    const s = sessions.get(input.callId);
    if (op === 'call.pending') return invites.pending(input, actor);
    if (op === 'call.ended') return journal.ended(input, actor);
    if (op === 'call.transcript') return journal.transcript(input, actor);
    if (op === 'call.decline') return invites.decline(input, actor);
    if (op.startsWith('call.bot.')) {
      await s?.ready;
      return bots.run(op, actor, input);
    }
    if (['call.candidates', 'call.invite', 'call.cancel'].includes(op)) {
      if (!s) throw new CallError('CALL_ENDED');
      if (op !== 'call.cancel') await refresh(s);
      const roster = op === 'call.cancel' ? null : await list(actor.workspaceId);
      const seat = await rooms.voiceSeat(actor, { ...input, peer: actor.connId });
      if (!seat?.valid()) throw new CallError('CALL_NOT_JOINED');
      if (op === 'call.cancel') return invites.cancel(input, actor);
      if (op === 'call.candidates') {
        const candidates = new Map([...s.members.map(p => [p.uid, p]), ...roster]);
        return { people: [...candidates.values()].filter(p => !s.seated.has(p.uid)
          && (p.name ?? '').toLowerCase().includes(input.query.toLowerCase())).map(face) };
      }
      if (!s.members.some(p => p.uid === input.uid)) {
        const guest = roster.get(input.uid);
        if (!guest) throw new CallError('CALL_NOT_MEMBER');
        if (!s.guests.some(p => p.uid === input.uid)) s.guests.push({ ...face(guest), guestRef: randomUUID() });
      }
      return invites.invite(input, actor);
    }
    let credentials = null;
    if (op === 'call.join' || op === 'call.state') {
      if (op === 'call.join') {
        if (!input.guestRef && !await canRead(actor, input.room)) throw new CallError('CALL_NOT_MEMBER');
        Object.assign(actor, face((await list(actor.workspaceId)).get(actor.uid) ?? actor));
      }
      credentials = await ice();
    }
    return rooms.run(op, actor, input, credentials);
  }

  return { run, transcript, refreshReplies: () => bots.refreshReplies().catch(log), recover: journal.recover.bind(journal), disconnect: rooms.disconnect,
    refresh: () => Promise.all([...sessions.values()].map(refresh)).catch(log) };
}
