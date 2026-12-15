import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  Action, CALL_ERRORS, CallEvent, GuestSnapshot, Notice, PageChunk, RoomRef, View,
  VoiceHello, inputs, outputs, parseCallInput, parseCallOutput, windows,
} from '../../core/call/contract.mjs';
import { createCallFakes, fixtures, transcriptPages } from '../lib/call-contract.mjs';

export const name = 'call-contract';
export const title = '通話の要求・配信・窓・試験用の代役が同じ形を使う';

const { requests, responses, events, notices, view, action } = fixtures;

// 実際に送る JSON を型注釈付きでコンパイルする。ファイルは作らない。
function checkTypes() {
  const path = fileURLToPath(new URL('./call-example.ts', import.meta.url)).replaceAll('\\', '/');
  const options = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, allowJs: true, skipLibCheck: true, noEmit: true, types: [],
  };
  const source = `
    import type * as T from '../../web/call/contract'
    import { createCallFakes } from '../lib/call-contract.mjs'
    const ports: T.CallPorts = createCallFakes()
    const requests: T.CallInputs = ${JSON.stringify(requests)}
    const responses: T.CallOutputs = ${JSON.stringify(responses)}
    const events: T.CallEvent[] = ${JSON.stringify(events)}
    const notices: T.Notice[] = ${JSON.stringify(notices)}
    const messages: T.CallWindows = ${JSON.stringify(fixtures.windows)}
    const view: T.View = ${JSON.stringify(view)}
    const action: T.Action = ${JSON.stringify(action)}
    // @ts-expect-error 通話の版は固定
    const legacy: T.CallInput<'call.rooms'> = {version: 1}
    // @ts-expect-error DM にスレッドはない
    const dm: T.RoomRef = {kind:'dm',channelId:'a',threadId:'b'}
    // @ts-expect-error 子窓には発信操作がない
    const child: T.CallWindows['callWindow.action'] = {windowId:'w',callId:'c',requestId:'q',action:'start',value:null}
    // @ts-expect-error マイクには希望値を渡す
    const toggle: T.Action = {requestId:'q',action:'mic',value:null}
    // @ts-expect-error 認証情報を表示に渡せない
    const secret: T.View = {...view,credential:'x'}
  `;
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  host.readFile = file => file.replaceAll('\\', '/') === path ? source : read(file);
  const program = ts.createProgram([path], options, host);
  const errors = ts.getPreEmitDiagnostics(program);
  assert.equal(errors.length, 0, ts.formatDiagnostics(errors, host));
}

export default async function (t) {
  const bots = [{ ...responses['call.bot.add'].bots[0], status: 'future' }];
  t.ok('未知の状態でも参加できる', outputs['call.join'].safeParse({ ...responses['call.join'], bots }).success);
  assert.deepEqual(Object.keys(inputs), Object.keys(outputs));
  for (const [op, schema] of Object.entries(inputs)) {
    const input = requests[op];
    assert.deepEqual(parseCallInput(op, input), input);
    assert.deepEqual(parseCallOutput(op, input, responses[op]), responses[op]);
    const legacy = { ...input };
    delete legacy.version;
    for (const old of [legacy, { ...legacy, version: 1 }, { ...legacy, version: 2 }, { ...legacy, version: 3 }, { ...legacy, version: 4 }, { ...legacy, version: 5 }]) {
      assert.throws(() => parseCallInput(op, old), { code: 'CALL_UPDATE_REQUIRED' });
    }
    assert.equal(schema.safeParse({ ...input, admin: true }).success, false);
    assert.equal(outputs[op].safeParse({ ...responses[op], canEdit: true }).success, false);
  }
  for (const { op, input, code } of fixtures.failures) {
    assert.throws(() => parseCallInput(op, input), { code });
    CALL_ERRORS.parse(code);
  }
  t.ok('全操作で旧版と権限の追加を断る', Object.keys(inputs).length === 16);

  const start = requests['call.join'];
  const call = requests['call.leave'];
  const { callId, room, channelId } = call;
  const guest = { version: 6, callId, guestRef: 'guest-1' };
  const accept = { ...guest, requestId: 'request', media: start.media, intent: 'accept', ringId: 'ring' };
  parseCallInput('call.join', accept);
  for (const bad of [{ ...start, callId }, { ...start, intent: 'join' }, { ...accept, room },
    { ...accept, ringId: undefined }, { ...start, media: { ...start.media, uid: 'fake' } }]) {
    assert.throws(() => parseCallInput('call.join', bad));
  }
  for (const bad of [{ kind: 'dm', channelId, threadId: 't' }, { kind: 'thread', channelId },
    { kind: 'channel', channelId: '' }, { kind: 'dm', channelId: 'x'.repeat(201) }]) {
    assert.equal(RoomRef.safeParse(bad).success, false);
  }
  assert.throws(() => parseCallInput('call.candidates', { ...guest, query: '' }));
  assert.throws(() => GuestSnapshot.parse(responses['call.snapshot']));
  assert.throws(() => parseCallOutput('call.snapshot', { ...guest, afterSeq: 0 }, responses['call.snapshot']));
  assert.throws(() => parseCallOutput('call.join', accept, responses['call.join']));
  const { chat, room: memberRoom, ...joined } = responses['call.join'];
  outputs['call.join'].parse({ ...joined, guestRef: guest.guestRef });
  assert.throws(() => outputs['call.join'].parse({ ...joined, guestRef: guest.guestRef, chat, room: memberRoom }));
  VoiceHello.parse({ t: 'hello', target: { ...guest, kind: 'call', peer: 'peer-1' } });
  t.ok('外部参加には会話の住所と過去の行を渡さない', true);

  for (const packet of events) {
    CallEvent.parse(packet);
    if (packet.event.signal === 'botState') {
      CallEvent.parse({ ...packet, event: { ...packet.event, bots } });
      assert.equal(CallEvent.safeParse({ ...packet, event: { ...packet.event, bots: [{ ...bots[0], status: 42 }] } }).success, false);
    }
    const { seq, ...event } = packet.event;
    assert.throws(() => CallEvent.parse({ ...packet, event: seq ? event : { ...event, seq: 1 } }));
  }
  for (const notice of notices) Notice.parse(notice);
  for (const [key, schema] of Object.entries(windows)) schema.parse(fixtures.windows[key]);
  const child = fixtures.windows['callWindow.action'];
  assert.throws(() => windows['callWindow.action'].parse({ ...child, action: 'accept' }));
  assert.throws(() => View.parse({ ...view, permissions: { ...view.permissions, admin: true } }));
  assert.throws(() => View.parse({ ...view, permissions: { ...view.permissions, chat: false }, tab: 'chat' }));
  assert.throws(() => View.parse({ ...view, tiles: [{ ...view.tiles[0], credential: 'x' }] }));
  Action.parse({ ...action, action: 'start', value: { hostId: 'host', room } });
  t.ok('配信の連番と別窓の操作を制限する', true);

  const chunks = transcriptPages();
  let offset = 0;
  for (const { input, output } of chunks) {
    parseCallInput('call.transcript', input);
    parseCallOutput('call.transcript', input, output);
    assert.equal(input.offset, offset);
    const complete = output.nextOffset === null;
    PageChunk.parse({ hostId: 'host', call: responses['call.ended'].calls[0], selfId: output.selfId,
      selfName: 'Alex', posts: output.posts, offset, complete });
    offset += output.posts.length;
    assert.equal(output.nextOffset, offset === 8001 ? null : offset);
  }
  const first = chunks[0].output;
  assert.throws(() => parseCallOutput('call.transcript', chunks[0].input, { ...first, nextOffset: 7999 }));
  const schema = outputs['call.transcript'];
  assert.equal(first.posts.length, 8000);
  assert.equal(first.posts[0].text.length, 20000);
  assert.throws(() => schema.parse({ ...first, posts: [...first.posts, first.posts[0]] }));
  assert.throws(() => schema.parse({ ...first, posts: [{ ...first.posts[0], text: 'あ'.repeat(20001) }] }));
  t.ok('8,001 行を欠落なく 2 回で取る', offset === 8001);

  const fake = createCallFakes();
  for (const place of [room, { kind: 'thread', channelId, threadId: 'thread' }, { kind: 'dm', channelId }]) {
    const { startId, chat } = await fake.begin({ room: place, callId, startedAt: view.startedAt, workspaceId: null });
    assert.equal(chat.threadId, place === room ? startId : place.threadId ?? null);
  }
  const seen = [];
  const stop = fake.subscribe(v => seen.push(v.revision));
  fake.emitView({ ...view, revision: 2 });
  stop();
  fake.emitView({ ...view, revision: 3 });
  assert.deepEqual(seen, [1, 2]);
  assert.deepEqual(await fake.dispatch(action), { requestId: action.requestId, ok: true });
  await assert.rejects(fake.appendFinal({ callId, row: { ...view.rows[0], phase: 'partial' } }));
  checkTypes();
  t.ok('共通例と代役を画面の型で検査する', true);
}
