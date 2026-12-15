// 通話の境界。形だけを検査する。本人・所属・現在の席は必ずホストが照合する。
import { z } from 'zod';
import { checkCandidate, checkSdp } from './signal.mjs';

export const CALL_ERRORS = z.enum([
  'CALL_UPDATE_REQUIRED', 'CALL_FULL', 'CALL_SHARE_BUSY', 'CALL_RING_EXPIRED',
  'CALL_RING_CLOSED', 'CALL_ENDED', 'CALL_PAGES_UNAVAILABLE', 'CALL_NOT_JOINED',
  'CALL_NOT_MEMBER', 'CALL_NEEDS_CONNECTION', 'CALL_BAD_SIGNAL', 'CALL_PEER_GONE',
  'CALL_PAGES_POLICY_DENIED', 'INVALID',
]);

const obj = z.strictObject;
const lit = z.literal;
const id = z.string().min(1).max(200);
const uid = id.nullable(); // ローカル所有者
const n = z.int().nonnegative();
const positive = z.int().positive();
const bool = z.boolean();
export const CALL_VERSION = 5;
const version = lit(CALL_VERSION);
const face = { name: z.string(), avatarVersion: positive.nullable() };
const person = obj({ uid, ...face });
const media = obj({ audio: bool, camera: bool, screen: bool });
const peer = obj({ ...person.shape, id, media });
const chat = obj({ channelId: id, threadId: id.nullable() });
export const RoomRef = z.discriminatedUnion('kind', [
  obj({ kind: lit('channel'), channelId: id }),
  obj({ kind: lit('thread'), channelId: id, threadId: id }),
  obj({ kind: lit('dm'), channelId: id }),
]);
const room = RoomRef;
const sameChannel = (v) => v.channelId === v.room.channelId;
export const R = obj({ version, channelId: id, room }).refine(sameChannel);
export const C = R.safeExtend({ callId: id });
export const Guest = obj({ version, guestRef: id, callId: id });
const target = { kind: lit('call'), version, callId: id, peer: id };
export const VoiceHello = obj({ t: lit('hello'), target: z.union([
  obj({ ...target, room }), obj({ ...target, guestRef: id }),
]) });

const speaker = obj({ kind: z.enum(['person', 'bot']), id, ...face });
export const TaskTarget = obj({ channelId: id, threadId: id.nullable(), postId: id });
export const Task = obj({
  title: z.string().min(1).max(500), status: z.enum(['accepted', 'working', 'done', 'failed']),
  target: TaskTarget.optional(),
});
export const Row = obj({ id, rev: n, at: n, speaker, text: z.string(), interrupted: z.literal(true).optional(), phase: z.enum(['partial', 'final']), task: Task.optional() });
export const Transcription = obj({
  status: z.enum(['starting', 'active', 'partial', 'off', 'error']),
  reason: id.optional(), activePeerIds: id.array(),
});
export const Notice = z.discriminatedUnion('kind', [
  obj({ kind: lit('callStarted'), call: id, room, startedAt: n, by: person.optional() }),
  obj({ kind: lit('callEnded'), call: id, startId: id, startedAt: n, endedAt: n, count: n, keep: bool }),
]);

const ringFields = {
  ringId: id, callId: id, from: person, label: z.string(), createdAt: n, expiresAt: n, serverNow: n,
};
export const Ring = z.union([obj({ ...ringFields, room }), obj({ ...ringFields, guestRef: id })])
  .refine(v => v.expiresAt === v.createdAt + 30_000);
const closed = { ringId: id, result: z.enum(['accepted', 'dismissed', 'expired', 'cancelled']) };
const missed = {
  kind: lit('call'), event: lit('missed'), recipientUid: id.optional(), ringId: id, callId: id, from: person, at: n,
};
export const Missed = z.union([obj({ ...missed, room, anchorId: id }), obj(missed)]);
const rings = obj({ ringId: id, ...person.shape, status: z.enum(['ringing', 'noAnswer']) }).array();
const bot = { botId: id, ...face, reason: id.optional() };
const choices = obj({ ...bot, available: bool }).array();
// 状態の追加で参加や配信全体を落とさない。画面は知っている状態だけを飾る。
// silent: 声を出さない理由（owner: bot を入れた人が通話にいない）
const bots = obj({ ...bot, generation: n, silent: id.optional(),
  fallback: obj({ reason: z.enum(['key', 'limit']), resetAt: z.string().nullable() }).optional(), status: id }).array();
const botEdit = C.safeExtend({ botId: id, requestId: id });

// 既存の交渉の検査を safeParse からも使えるようにする。
const valid = check => value => {
  try { check(value); return true; } catch { return false; }
};
const sdp = z.string().refine(valid(checkSdp));
const candidate = obj({
  candidate: z.string(), sdpMid: z.string().nullish(), sdpMLineIndex: n.nullish(), usernameFragment: z.string().nullish(),
}).refine(valid(checkCandidate));
const description = { to: id, kind: z.enum(['offer', 'answer']), sdp };
const trickle = { to: id, kind: lit('ice'), candidate };
const expires = z.string().max(64);
const ice = obj({ expiresAt: expires, servers: obj({
  urls: z.union([z.string(), z.string().array()]), username: z.string().optional(), credential: z.string().optional(),
}).array() }).nullable();
const join = { requestId: id, media };
const accept = { ...join, intent: lit('accept'), ringId: id };
const state = { media, iceExpiresAt: expires.nullish() };
const ringRequest = { ringId: id, requestId: id };
const snapshot = { afterSeq: n };
const noArgs = obj({ version });
export const POST_LIMIT = 8_000;
export const TEXT_LIMIT = 20_000;
export const inputs = {
  'call.rooms': noArgs,
  'call.join': z.union([
    R.safeExtend({ ...join, intent: lit('start') }),
    C.safeExtend({ ...join, intent: z.enum(['join', 'resume']) }),
    C.safeExtend(accept), Guest.extend(accept),
    Guest.extend({ ...join, intent: lit('resume') }),
  ]),
  'call.state': z.union([C.safeExtend(state), Guest.extend(state)]),
  'call.signal': z.union([
    C.safeExtend(description), C.safeExtend(trickle),
    Guest.extend(description), Guest.extend(trickle),
  ]),
  'call.leave': z.union([C, Guest]),
  'call.snapshot': z.union([C.safeExtend(snapshot), Guest.extend(snapshot)]),
  'call.invite': C.safeExtend({ uid, requestId: id }),
  'call.pending': noArgs,
  'call.decline': z.union([C.safeExtend(ringRequest), Guest.extend(ringRequest)]),
  'call.cancel': C.safeExtend(ringRequest),
  'call.candidates': C.safeExtend({ query: z.string().max(200) }),
  'call.bot.list': C,
  'call.bot.add': botEdit,
  'call.bot.remove': botEdit,
  'call.ended': obj({ version, since: n }),
  'call.transcript': obj({ version, callId: id, offset: n, limit: positive.max(POST_LIMIT) }),
};

export function parseCallInput(op, value) {
  if (value?.version !== CALL_VERSION) {
    throw Object.assign(new Error('CALL_UPDATE_REQUIRED'), { code: 'CALL_UPDATE_REQUIRED' });
  }
  const result = Object.hasOwn(inputs, op) && inputs[op].safeParse(value);
  if (!result?.success) {
    const code = op === 'call.signal' ? 'CALL_BAD_SIGNAL' : 'INVALID';
    throw Object.assign(new Error(code), { code });
  }
  return result.data;
}

const sharing = id.nullable();
const live = { seq: n, peers: peer.array(), sharing, bots, rings, transcription: Transcription };
const seat = { self: id, seatMs: positive, renewMs: positive };
const joined = { ...live, ...seat, version, hostInstance: id, callId: id, startedAt: n, max: positive, ice };
function chatMatches(place, destination) {
  if (destination.channelId !== place.channelId) return false;
  if (place.kind === 'dm') return destination.threadId === null;
  if (place.kind === 'thread') return destination.threadId === place.threadId;
  return destination.threadId !== null;
}
const ended = obj({
  callId: id, room, channelId: id, channelName: z.string().nullable(), threadId: id.nullable(),
  startId: id, noticeId: id, startedAt: n, endedAt: n, workspaceId: id.nullable(), keep: bool,
}).refine(v => chatMatches(v.room, v) && (v.room.kind !== 'channel' || v.threadId === v.startId));
const posts = obj({
  id, at: n, text: z.string().max(TEXT_LIMIT),
  author: obj({ kind: speaker.shape.kind, id, name: z.string().max(200).nullable() }),
}).array().max(POST_LIMIT);
const done = obj({ closed: lit(true) });
export const outputs = {
  'call.rooms': obj({ version, hostInstance: id, self: id, selfUid: uid.optional(), max: positive, rooms: obj({
    room, callId: id, startedAt: n, count: n, sharing, joined: bool, people: person.array().optional(),
  }).array() }),
  'call.join': z.union([
    obj({ ...joined, room, chat }).refine(v => chatMatches(v.room, v.chat)),
    obj({ ...joined, guestRef: id, rings: z.tuple([]) }),
  ]),
  'call.state': obj({ ...seat, media, sharing, ice: ice.optional() }),
  'call.signal': obj({ sent: lit(true) }),
  'call.leave': obj({ left: bool }),
  'call.snapshot': obj({ ...live, rows: Row.array() }),
  'call.invite': obj({ ringId: id, expiresAt: n }),
  'call.pending': obj({ serverNow: n, rings: Ring.array() }),
  'call.decline': done,
  'call.cancel': done,
  'call.candidates': obj({ people: person.array() }),
  'call.bot.list': obj({ bots: choices }),
  'call.bot.add': obj({ bots }),
  'call.bot.remove': obj({ bots }),
  'call.ended': obj({ calls: ended.array() }),
  'call.transcript': obj({ callId: id, selfId: id, posts, nextOffset: n.nullable() }),
};
// 招待前の行を再取得させない。ゲストには入室後の配信だけを渡す。
export const GuestSnapshot = outputs['call.snapshot'].extend({ rings: z.tuple([]), rows: z.tuple([]) });
// 要求との対応まで検査する場合はこちらを使う。nextOffset は返した件数だけ進める。
export function parseCallOutput(op, input, value) {
  const request = parseCallInput(op, input);
  const guest = 'guestRef' in request;
  const schema = guest && op === 'call.snapshot' ? GuestSnapshot : outputs[op];
  const result = schema.parse(value);
  if (op === 'call.join') {
    const matches = guest ? result.guestRef === request.guestRef
      : result.room?.kind === request.room.kind && result.room.channelId === request.channelId
        && result.room.threadId === request.room.threadId;
    if (!matches || (request.callId && result.callId !== request.callId)) throw new TypeError('Wrong call');
  }
  if (op === 'call.transcript') {
    const size = result.posts.length;
    if (result.callId !== request.callId || size > request.limit ||
        (result.nextOffset !== null && (!size || result.nextOffset !== request.offset + size))) {
      throw new TypeError('Invalid transcript page');
    }
  }
  return result;
}
export const PageChunk = obj({ hostId: id, call: ended, selfId: id, selfName: z.string(), posts, offset: n, complete: bool });

// 個別の配信と一覧更新に連番を付けない。
const envelope = { type: lit('call'), sessionId: z.null(), version, hostInstance: id };
const base = { ...envelope, callId: id };
/** @template {z.ZodRawShape} T @param {T} route */
function routed(route) {
  return z.union([
    obj({ ...base, ...route, signal: lit('joined'), seq: n, peer }),
    obj({ ...base, ...route, signal: lit('left'), seq: n, from: id, reason: id, sharing }),
    obj({ ...base, ...route, signal: lit('state'), seq: n, from: id, media, sharing }),
    obj({ ...base, ...route, signal: lit('transcript'), seq: n, row: Row }),
    obj({ ...base, ...route, signal: lit('transcription'), seq: n, transcription: Transcription }),
    obj({ ...base, ...route, signal: lit('botState'), seq: n, bots }),
    obj({ ...base, ...route, signal: z.enum(['offer', 'answer']), from: id, sdp }),
    obj({ ...base, ...route, signal: lit('ice'), from: id, candidate }),
    obj({ ...base, ...route, signal: lit('ringClosed'), ...closed }),
  ]);
}
export const CallEvent = obj({ kind: lit('event'), event: z.union([
  obj({ ...envelope, signal: lit('roomsChanged') }),
  obj({ ...envelope, signal: lit('ring'), ...ringFields, room }),
  obj({ ...envelope, signal: lit('ring'), ...ringFields, guestRef: id }),
  obj({ ...base, room, signal: lit('ringState'), seq: n, rings }),
  routed({ room }), routed({ guestRef: id }),
]) });

const tab = z.enum(['transcript', 'chat', 'people']).nullable();
const mode = z.enum(['full', 'mini']);
const windowRef = { windowId: id, callId: id };
const tile = obj({ id, uid, ...face, media, talking: bool, streamKey: id.nullable() }); // uid: 席の uid。null はホストのオーナー
const chatRow = obj({ id, at: n, author: person, text: z.string() });
const view = {
  callId: id, revision: n, mode, startedAt: n, self: id, tiles: tile.array(), sharing,
  transcription: Transcription, rows: Row.array(), chatRows: chatRow.array(), people: person.array(),
  rings, bots, permissions: obj({ chat: bool, invite: bool, bots: bool }), tab,
  label: z.string().optional(), candidates: person.array().optional(), botChoices: choices.optional(),
};
const visible = v => (v.permissions.chat || (!v.chatRows.length && v.tab !== 'chat'))
  && (v.permissions.invite || !v.candidates?.length) && (v.permissions.bots || !v.botChoices?.length);
export const View = obj(view).refine(visible);
const request = { requestId: id };
/** @template {z.ZodRawShape} T @param {T} scope */
function controls(scope) {
  return z.union([
    obj({ ...scope, ...request, action: z.enum(['mic', 'camera', 'share']), value: bool }),
    obj({ ...scope, ...request, action: lit('tab'), value: tab }),
    obj({ ...scope, ...request, action: lit('chatSend'), value: z.string().min(1) }),
    obj({ ...scope, ...request, action: lit('invite'), value: uid }),
    obj({ ...scope, ...request, action: z.enum(['botAdd', 'botRemove']), value: id }),
    obj({ ...scope, ...request, action: z.enum(['openChat', 'replySettings', 'restore', 'minimize', 'close', 'leave']), value: z.null() }),
    obj({ ...scope, ...request, action: lit('openTask'), value: TaskTarget }),
  ]);
}
const host = { hostId: id };
export const Action = z.union([
  controls({}),
  obj({ ...request, action: lit('start'), value: obj({ ...host, room }) }),
  obj({ ...request, action: lit('join'), value: obj({ ...host, room, callId: id }) }),
  obj({ ...request, action: z.enum(['accept', 'decline', 'cancel']), value: obj({ ...host, ringId: id }) }),
  obj({ ...request, action: lit('retry'), value: uid }),
]);
const shareSource = obj({
  id, name: z.string().max(200), kind: z.enum(['screen', 'window']),
  thumbnail: z.string().max(512 * 1024).regex(/^(?:data:image\/png;base64,[A-Za-z0-9+/]+={0,2})?$/),
});
const shareSources = z.array(shareSource).max(128).refine(list =>
  list.reduce((total, s) => total + s.thumbnail.length, 0) <= 16 * 1024 * 1024);

export const windows = {
  'callWindow.open': obj({ ...host, callId: id, mode }),
  'callWindow.ready': obj(windowRef),
  'callWindow.view': obj({ ...view, ...windowRef }).refine(visible),
  'callWindow.action': controls(windowRef),
  'callWindow.picker': obj({ ...request, sources: shareSources.nullable() }).nullable(),
  'callWindow.picked': obj({ ...windowRef, ...request, id: id.nullable() }),
  'callWindow.result': z.union([
    obj({ ...request, ok: lit(true) }), obj({ ...request, ok: lit(false), errorCode: id }),
  ]),
  'callWindow.media': z.union([
    obj({ ...windowRef, streamKey: id, description: obj({ type: z.enum(['offer', 'answer']), sdp }) }),
    obj({ ...windowRef, streamKey: id, candidate }),
  ]),
  'callWindow.closed': obj(windowRef),
  'callWindow.end': obj({ callId: id, reason: id }),
};

export const Change = obj({
  type: z.enum(['start', 'leave', 'share', 'end']), room, callId: id, startedAt: n,
  connId: id.optional(), uid: uid.optional(), on: bool.optional(), people: uid.array().optional(), endedAt: n.optional(),
});
export const Delivery = z.discriminatedUnion('signal', [
  obj({ recipientUid: uid, workspaceId: id.nullable(), signal: lit('ring'), payload: Ring }),
  obj({ recipientUid: uid, workspaceId: id.nullable(), signal: lit('ringClosed'), payload: obj({ ...closed, callId: id }) }),
]);
export const DeviceNotice = z.discriminatedUnion('kind', [
  obj({ kind: lit('callRing'), ringId: id, callId: id, fromName: z.string(), label: z.string(), expiresAt: n }),
  obj({ kind: lit('callClose'), ringId: id }),
]);
export const NotificationAction = obj({ hostId: id, ringId: id, action: z.enum(['accept', 'decline']) });

// 共有する最小の一回分。変更する試験は structuredClone して使う。
const roomExample = { kind: 'channel', channelId: 'channel-1' };
const ref = { version: CALL_VERSION, channelId: roomExample.channelId, room: roomExample };
const call = { ...ref, callId: 'call-1' };
const { callId } = call;
const startedAt = 1_800_000_000_000;
const startId = 'start-1';
const endedAt = startedAt + 60_000;
const chatExample = { channelId: ref.channelId, threadId: startId };
const me = { uid: null, name: 'Alex', avatarVersion: null };
const other = { uid: 'person-2', name: 'Sam', avatarVersion: 1 };
const devices = { audio: true, camera: false, screen: false };
const connection = { self: 'peer-1', seatMs: 5000, renewMs: 2000 };
const remote = { ...other, id: 'peer-2', media: devices };
const roomState = { version: CALL_VERSION, hostInstance: 'instance-1', self: connection.self, max: 6 };
const requestId = 'request-1';
const ringId = 'ring-1';
const invite = { ringId, expiresAt: startedAt + 30_000 };
const incoming = {
  ...invite, callId, room: roomExample, from: me, label: 'Example', createdAt: startedAt, serverNow: startedAt,
};
const caption = { status: 'active', activePeerIds: [connection.self] };
const current = { peers: [remote], sharing: null, bots: [], rings: [], seq: 1, transcription: caption };
const author = { kind: 'person', id: other.uid, name: other.name };
const post = { id: 'row-1', at: 1200, author, text: 'Hello' };
const row = {
  id: post.id, at: post.at, speaker: { ...author, avatarVersion: 1 }, rev: 2, phase: 'final', text: post.text,
};
const record = {
  ...chatExample, room: roomExample, callId, startId, noticeId: 'end-1', startedAt, endedAt,
  workspaceId: null, channelName: 'Example', keep: true,
};
const edit = { ...call, requestId, botId: 'bot-1' };
const botExample = { botId: edit.botId, name: 'Helper', avatarVersion: null };
const page = { version: CALL_VERSION, callId, offset: 0, limit: POST_LIMIT };
const transcript = { callId, selfId: 'owner', posts: [post], nextOffset: null };
const ringAction = { ...call, requestId, ringId };
const requests = {
  'call.rooms': { version: CALL_VERSION },
  'call.join': { ...ref, intent: 'start', requestId, media: devices },
  'call.state': { ...call, media: devices },
  'call.signal': { ...call, to: remote.id, kind: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' },
  'call.leave': call,
  'call.snapshot': { ...call, afterSeq: 0 },
  'call.invite': { ...call, uid: other.uid, requestId },
  'call.pending': { version: CALL_VERSION },
  'call.decline': ringAction,
  'call.cancel': ringAction,
  'call.candidates': { ...call, query: 'S' },
  'call.bot.list': call,
  'call.bot.add': edit,
  'call.bot.remove': edit,
  'call.ended': { version: CALL_VERSION, since: 0 },
  'call.transcript': page,
};
const responses = {
  'call.rooms': { ...roomState, rooms: [{ room: roomExample, callId, startedAt, count: 2, sharing: null, joined: true }] },
  'call.join': { ...roomState, ...connection, ...current, callId, startedAt, room: roomExample, chat: chatExample, ice: null },
  'call.state': { ...connection, sharing: null, media: devices },
  'call.signal': { sent: true },
  'call.leave': { left: true },
  'call.snapshot': { ...current, rows: [row] },
  'call.invite': invite,
  'call.pending': { serverNow: startedAt, rings: [incoming] },
  'call.decline': { closed: true },
  'call.cancel': { closed: true },
  'call.candidates': { people: [other] },
  'call.bot.list': { bots: [{ ...botExample, available: true }] },
  'call.bot.add': { bots: [{ ...botExample, generation: 1, status: 'listening' }] },
  'call.bot.remove': { bots: [] },
  'call.ended': { calls: [record] },
  'call.transcript': transcript,
};
const exampleView = {
  callId, revision: 1, mode: 'full', startedAt, self: connection.self, sharing: null,
  tiles: [
    { id: connection.self, uid: null, name: me.name, avatarVersion: null, media: devices, talking: false, streamKey: null },
    { id: remote.id, uid: other.uid, name: other.name, avatarVersion: 1, media: devices, talking: true, streamKey: null },
  ],
  label: incoming.label, transcription: caption, rows: [row], chatRows: [], people: [me, other],
  rings: [], bots: [], permissions: { chat: true, invite: true, bots: true }, tab: 'transcript',
};
const event = { type: 'call', sessionId: null, version: CALL_VERSION, hostInstance: roomState.hostInstance };
const route = { ...event, room: roomExample, callId };
const windowExample = { windowId: 'window-1', callId };
const action = { requestId, action: 'mic', value: false };
const events = [
  { ...route, signal: 'joined', seq: 1, peer: remote },
  { ...route, signal: 'state', seq: 2, from: remote.id, media: devices, sharing: null },
  { ...route, signal: 'transcription', seq: 3, transcription: caption },
  { ...route, signal: 'transcript', seq: 4, row },
  { ...route, signal: 'botState', seq: 5, bots: responses['call.bot.add'].bots },
  { ...route, signal: 'ringState', seq: 6, rings: [{ ...other, ringId, status: 'noAnswer' }] },
  { ...route, signal: 'left', seq: 7, from: remote.id, reason: 'leave', sharing: null },
  ...['offer', 'answer'].map(signal => ({ ...route, signal, from: remote.id, sdp: requests['call.signal'].sdp })),
  { ...route, signal: 'ice', from: remote.id, candidate: { candidate: '' } },
  { ...event, signal: 'ring', ...incoming },
  { ...route, signal: 'ringClosed', ringId, result: 'accepted' },
  { ...event, signal: 'roomsChanged' },
].map(event => ({ kind: 'event', event }));

export const fixtures = {
  requests, responses, events,
  view: View.parse(exampleView),
  action: Action.parse(action),
  windows: {
    'callWindow.open': { hostId: 'host-1', callId, mode: 'full' },
    'callWindow.ready': windowExample,
    'callWindow.view': { ...windowExample, ...exampleView },
    'callWindow.action': { ...windowExample, ...action },
    'callWindow.picker': { requestId, sources: [{ id: 'screen:1:0', name: 'Screen', kind: 'screen', thumbnail: '' }] },
    'callWindow.picked': { ...windowExample, requestId, id: 'screen:1:0' },
    'callWindow.result': { requestId, ok: true },
    'callWindow.media': { ...windowExample, streamKey: 'stream-1', candidate: { candidate: '' } },
    'callWindow.closed': windowExample,
    'callWindow.end': { callId, reason: 'leave' },
  },
  notices: [
    { kind: 'callStarted', call: callId, room: roomExample, startedAt },
    { kind: 'callEnded', call: callId, startId, startedAt, endedAt, count: 2, keep: true },
  ],
  failures: [
    { op: 'call.join', input: { channelId: ref.channelId }, code: 'CALL_UPDATE_REQUIRED' },
    { op: 'call.leave', input: { ...call, channelId: 'other' }, code: 'INVALID' },
    { op: 'call.join', input: { ...requests['call.join'], uid: other.uid }, code: 'INVALID' },
    { op: 'call.signal', input: { ...requests['call.signal'], sdp: '' }, code: 'CALL_BAD_SIGNAL' },
    { op: 'call.transcript', input: { ...page, limit: POST_LIMIT + 1 }, code: 'INVALID' },
  ],
};

// 大きい例は使うときだけ作る。最後だけ nextOffset が null。
export function transcriptPages() {
  const first = Array.from({ length: POST_LIMIT }, (_, i) => ({ ...post, id: String(i) }));
  first[0].text = 'x'.repeat(TEXT_LIMIT);
  return [
    { input: page, output: { ...transcript, posts: first, nextOffset: POST_LIMIT } },
    { input: { ...page, offset: POST_LIMIT }, output: transcript },
  ];
}
