import { randomUUID } from 'node:crypto';
import { mentionedPerson } from '../channels/mentions.mjs';
import { humanUid } from '../channels/types.mjs';
import { CALL_ERRORS, Delivery, Missed, parseCallInput, RoomRef } from './contract.mjs';

const RING_MS = 30_000;
const SMALL_CHANNEL = 6;
const RECENT_AUTHORS = 5;

function fail(code) {
  throw Object.assign(new Error(code), { code: CALL_ERRORS.parse(code) });
}

// members はホストが所属と通知設定を解決した人だけ。DM の当事者も同じ形で渡す。
// ringAll は bot・人との DM（スレッドから掛けても、いつも相手を呼ぶ）。
export function callRecipients({ room, fromUid, members, posts = [], ownerUid = null, ringAll = false }) {
  const people = new Map(members.map(p => [p.uid, p]));
  const all = ringAll || (room.kind === 'channel' && people.size <= SMALL_CHANNEL);
  const selected = new Set();
  function include(uid) {
    if (uid !== fromUid && people.has(uid)) selected.add(uid);
  }
  if (all) {
    for (const uid of people.keys()) include(uid);
  } else {
    const thread = room.kind === 'thread';
    const eligible = posts.filter(p => p.channelId === room.channelId && !p.deletedAt && !p.notice
      && p.author?.kind !== 'system' && (!thread || p.id === room.threadId || p.threadId === room.threadId));
    if (!thread) eligible.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    for (const post of eligible) {
      if (post.author?.kind === 'human') include(humanUid(post.author) ?? ownerUid);
      if (!thread && selected.size === RECENT_AUTHORS) break;
      if (thread) for (const key of post.mentions ?? []) {
        if (key === 'you') include(ownerUid);
        else {
          const uid = mentionedPerson(key);
          if (uid) include(uid);
        }
      }
    }
  }
  // 通知オフの人の分は繰り上げない。
  return [...selected].filter(uid => people.get(uid).notify !== 'off');
}

const face = ({ uid, name, avatarVersion }) => ({ uid, name, avatarVersion: avatarVersion ?? null });
const sameRoom = (a, b) => a?.kind === b.kind && a.channelId === b.channelId && a.threadId === b.threadId;

/**
 * context(callId) は現在の {workspaceId, label, ownerUid, members, seated:Set<uid>, full,
 * ringAll?, guests?}。members は人の表示情報と notify、guests は同じ作業場所で招待可能な人と
 * 本人専用の guestRef。posts(room) は開始時だけ読む。全てホスト側で解決済みの同期値。
 * 操作の第2引数は認証済みの {uid, workspaceId}。配信と保存だけ非同期でもよい。
 * onState の連番と在席メンバー限定の配信は部屋側で他の変更と一緒に扱う。
 */
export function createCallInvites({
  context, posts = () => [], deliver, callMissed, onState, onError = () => {},
  now = Date.now, schedule = setTimeout, unschedule = clearTimeout,
}) {
  const calls = new Map();
  function send(fn, value) {
    try { Promise.resolve(fn(value)).catch(onError); } catch (error) { onError(error); }
  }
  function snapshot(callId) {
    const rings = [];
    for (const entry of calls.get(callId)?.visible.values() ?? []) {
      rings.push({ ...entry.person, ringId: entry.ring.ringId, status: entry.result ? 'noAnswer' : 'ringing' });
    }
    return rings;
  }
  function publish(c) {
    send(onState, { callId: c.callId, room: c.room, rings: snapshot(c.callId) });
  }
  function close(c, entry, result) {
    if (entry.result) return;
    entry.result = result;
    unschedule(entry.timer);
    const { ringId, callId, from, room, expiresAt } = entry.ring;
    const uid = entry.person.uid;
    if (result !== 'expired' && result !== 'dismissed') c.visible.delete(uid);
    send(deliver, Delivery.parse({ recipientUid: uid, workspaceId: c.workspaceId,
      signal: 'ringClosed', payload: { ringId, callId, result } }));
    if (result === 'expired') send(callMissed, Missed.parse({
      kind: 'call', event: 'missed', ringId, callId, from, at: expiresAt,
      ...(uid === null ? {} : { recipientUid: uid }),
      ...(room ? { room, anchorId: c.startId } : {}),
    }));
  }
  function eligible(ctx, members, entry) {
    const { guestRef } = entry.ring;
    const person = guestRef ? ctx.guests?.find(p => p.uid === entry.person.uid) : members.get(entry.person.uid);
    return person && person.notify !== 'off' && (!guestRef || person.guestRef === guestRef);
  }
  // タイマーが遅れても、操作が期限を越えて成功することはない。
  function refresh(c, ctx, at = now()) {
    let changed = false;
    const members = new Map(ctx?.members.map(p => [p.uid, p]));
    for (const entry of c.visible.values()) {
      if (entry.result) continue;
      const invalid = !ctx || ctx.workspaceId !== c.workspaceId || !eligible(ctx, members, entry)
        || !members.has(entry.ring.from.uid) || !ctx.seated.has(entry.ring.from.uid) || ctx.full;
      if (!invalid && at < entry.ring.expiresAt) continue;
      close(c, entry, invalid ? 'cancelled' : 'expired');
      changed = true;
    }
    if (changed) publish(c);
  }
  function open(c, ctx, from, target, external = false) {
    const createdAt = now();
    const ring = {
      ringId: randomUUID(), callId: c.callId, from: face(from),
      ...(external ? { guestRef: target.guestRef, label: '' } : { room: c.room, label: ctx.label }),
      createdAt, serverNow: createdAt, expiresAt: createdAt + RING_MS,
    };
    const entry = { ring, person: face(target) };
    const delivery = Delivery.parse({ recipientUid: target.uid, workspaceId: c.workspaceId, signal: 'ring', payload: ring });
    c.entries.set(ring.ringId, entry);
    c.visible.set(target.uid, entry);
    function expire() {
      if (entry.result) return;
      refresh(c, context(c.callId));
      if (!entry.result) arm();
    }
    function arm() {
      entry.timer = schedule(expire, Math.max(0, ring.expiresAt - now()));
      entry.timer?.unref?.();
    }
    arm();
    send(deliver, delivery);
    return { ringId: ring.ringId, expiresAt: ring.expiresAt };
  }
  function ringForStart({ room, callId, fromUid, startId }) {
    if (calls.has(callId)) return;
    const ctx = context(callId);
    const from = ctx?.members.find(p => p.uid === fromUid);
    if (!from || !ctx.seated.has(fromUid)) fail('CALL_NOT_MEMBER');
    const c = { room: RoomRef.parse(room), callId, startId, workspaceId: ctx.workspaceId,
      entries: new Map(), visible: new Map(), requests: new Map() };
    const history = !ctx.ringAll && (room.kind === 'thread' || ctx.members.length > SMALL_CHANNEL);
    const recipients = callRecipients({ ...ctx, room, fromUid, posts: history ? posts(room) : [] });
    calls.set(callId, c);
    if (ctx.full) return;
    const members = new Map(ctx.members.map(p => [p.uid, p]));
    for (const uid of recipients) if (!ctx.seated.has(uid)) open(c, ctx, from, members.get(uid));
    if (c.visible.size) publish(c);
  }
  function pending(input, { uid, workspaceId }) {
    parseCallInput('call.pending', input);
    const serverNow = now();
    const rings = [];
    for (const c of calls.values()) {
      if (c.workspaceId !== workspaceId || !c.visible.has(uid)) continue;
      refresh(c, context(c.callId), serverNow);
      const entry = c.visible.get(uid);
      if (entry && !entry.result) rings.push({ ...structuredClone(entry.ring), serverNow });
    }
    return { serverNow, rings };
  }
  function act(op, input, { uid, workspaceId }, commit) {
    const req = parseCallInput(op, input);
    const c = calls.get(req.callId);
    const ctx = c && context(c.callId);
    if (!ctx) fail('CALL_ENDED');
    if (workspaceId !== c.workspaceId || workspaceId !== ctx.workspaceId
      || (req.room && !sameRoom(req.room, c.room))) fail('CALL_NOT_MEMBER');
    const key = JSON.stringify([op, uid, req.requestId]);
    const previous = c.requests.get(key);
    if (previous) {
      if (previous.input !== JSON.stringify(req)) fail('INVALID');
      return previous.value;
    }
    if (op === 'call.join' && req.intent !== 'accept') fail('INVALID');
    refresh(c, ctx);
    let value;
    if (op === 'call.invite') {
      const from = ctx.members.find(p => p.uid === uid);
      const member = ctx.members.find(p => p.uid === req.uid);
      const target = member ?? ctx.guests?.find(p => p.uid === req.uid && p.guestRef);
      if (!from || !target || target.notify === 'off') fail('CALL_NOT_MEMBER');
      if (!ctx.seated.has(uid)) fail('CALL_NOT_JOINED');
      if (ctx.full) fail('CALL_FULL');
      const active = c.visible.get(target.uid);
      if (ctx.seated.has(target.uid) || (active && !active.result)) fail('CALL_RING_CLOSED');
      value = open(c, ctx, from, target, !member);
    } else {
      const entry = c.entries.get(req.ringId);
      if (!entry) fail('CALL_RING_CLOSED');
      const cancel = op === 'call.cancel';
      if (cancel ? entry.ring.from.uid !== uid
        : entry.person.uid !== uid || req.guestRef !== entry.ring.guestRef) fail('CALL_NOT_MEMBER');
      // 取り消しの返りからも、発信者に拒否と時間切れの違いを伝えない。
      if (entry.result) fail(!cancel && entry.result === 'expired' ? 'CALL_RING_EXPIRED' : 'CALL_RING_CLOSED');
      if (op === 'call.join') {
        // TURN 等の待ちが全て終わってから呼ぶ。席の確保が例外なら未決のまま。
        value = commit(req);
        close(c, entry, 'accepted');
      } else {
        close(c, entry, cancel ? 'cancelled' : 'dismissed');
        value = { closed: true };
      }
    }
    if (op !== 'call.join') c.requests.set(key, { input: JSON.stringify(req), value });
    publish(c);
    if (op === 'call.join') refresh(c, context(c.callId));
    return value;
  }
  // 通常の入室・退室（席切れを含む）では席を更新した直後に呼ぶ。
  function joined(callId, uid) {
    const c = calls.get(callId);
    if (!c) return;
    const entry = c.visible.get(uid);
    if (entry) {
      if (entry.result) c.visible.delete(uid);
      else close(c, entry, 'accepted');
      publish(c);
    }
    refresh(c, context(callId));
  }
  function cancelAll(callId) {
    const c = calls.get(callId);
    if (!c) return;
    calls.delete(callId);
    for (const entry of c.visible.values()) close(c, entry, 'cancelled');
  }
  return {
    ringForStart, cancelAll, pending, snapshot, joined,
    reconcile(callId) {
      const c = calls.get(callId);
      if (c) refresh(c, context(callId));
    },
    invite: (input, actor) => act('call.invite', input, actor),
    decline: (input, actor) => act('call.decline', input, actor),
    cancel: (input, actor) => act('call.cancel', input, actor),
    accept: (input, actor, commit) => act('call.join', input, actor, commit),
  };
}
