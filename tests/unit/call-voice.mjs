import { generate } from '../lib/fake-tts-runner.mjs';
// チャンネルの通話の声（core/voice/call-voice.mjs。C4）: 2 人の端末の声を偽の聞き取り（PC の中のモデルの身代わり）で書き起こし、話した人の身分でスレッドへ書く・
// 呼ばれた bot の返事は部屋に 1 回だけ合成して全員へ流す・上限は bot が話した音の長さだけで数える・部屋の出来事（出た・終わり・共有）。
// 部屋の知らせ（core/call/room.mjs の onChange）と、bot の名前に @ を付ける tagBotNames も。
import { EventEmitter } from 'node:events';
import { createCallVoice, tagBotNames } from '../../core/voice/call-voice.mjs';
import { createCallRooms, createCallRoomsV2, SEAT_MS } from '../../core/call/room.mjs';
import { createCallTranscript } from '../../core/call/transcript.mjs';
import { createCallBots } from '../../core/bots/call-turn.mjs';
import { createNotesSession } from '../../core/voice/notes-session.mjs';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';
import { fakeClock } from '../lib/fake-clock.mjs';
import { BINARY_AUDIO } from '../../core/voice/session.mjs';
import { CALL_LIMIT_MINUTES, DAILY_LIMIT_MINUTES } from '../../core/voice/settings.mjs';
import { startFakeOpenRouter, toneFrame } from '../lib/fake-openrouter.mjs';

export const name = 'call-voice';
export const title = 'チャンネルの通話の声: 2 人の書き起こしを話した人の身分でスレッドへ・bot の声は 1 回だけ合成して全員へ・上限は bot の声だけで数える・出た・終わり・共有の印・@ の付け方・部屋の知らせ';

const CH = 'c_call';
// wait: 偽の聞き取り・読み上げの非同期の結果を待つ（出来事の口が無いので、条件を短い間隔で見る）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(10); } return fn(); }

/** ws の代わり: 送った JSON とバイナリを溜める。close で 'close' を出す */
function fakeWs() {
  const ws = new EventEmitter();
  Object.assign(ws, { OPEN: 1, readyState: 1, json: [], audio: [], closedWith: null });
  ws.send = (data, opts) => { if (opts?.binary) ws.audio.push(Buffer.from(data)); else ws.json.push(JSON.parse(data)); };
  ws.close = (code) => { if (ws.readyState !== 1) return; ws.readyState = 3; ws.closedWith = code; ws.emit('close', code); };
  ws.hello = (target) => ws.emit('message', Buffer.from(JSON.stringify({ t: 'hello', target })), false);
  ws.msg = (o) => ws.emit('message', Buffer.from(JSON.stringify(o)), false);
  ws.frames = (voiced, n) => { for (let i = 0; i < n; i++) ws.emit('message', toneFrame(voiced), true); };
  /** 1 つの発話（声 8 枚 → 無音）。ノートテイカーと同じ切り方（NOTES_CUT）で 1 つの確定になる長さ */
  ws.speak = () => { ws.frames(false, 3); ws.frames(true, 8); ws.frames(false, 16); };
  return ws;
}

async function testTranscript(t) {
  const clock = fakeClock();
  const timers = { now: clock.now, setTimer: clock.setTimeout, clearTimer: clock.clearTimeout };
  const fakes = createCallFakes();
  const sent = [], gaps = [], posts = [], sockets = new Map();
  const calls = method => fakes.calls.filter(c => c.method === method).map(c => c.args);
  const rooms = createCallRoomsV2({
    ...timers, ...fakes, canRead: () => true, send: (to, event) => sent.push({ to, event }),
    onSeats: (...args) => transcript.onSeats(...args), live: id => transcript.live(id),
  });
  const transcript = createCallTranscript({
    ...timers, ...fakes, voiceSeat: rooms.voiceSeat, publishTranscription: rooms.publishTranscription,
    publishRow(args) { fakes.publishRow(args); rooms.publishRow(args); },
    markGap: ({ callId }) => gaps.push(callId),
  });
  const owner = { authenticated: true, owner: true, connId: 'a', uid: null, workspaceId: null, name: 'A', avatarVersion: 3 };
  const other = { ...owner, owner: false, connId: 'b', uid: 'second', name: 'B' };
  const join = actor => rooms.run('call.join', actor, fixtures.requests['call.join']);
  const { callId, room } = await join(owner);
  await join(other);
  const target = { kind: 'call', version: 2, callId, room, peer: owner.connId };
  const results = [];
  const clients = { stt: { transcribe: () => results.shift() } };
  const voice = createCallVoice({
    transcript, clients, sockets, now: clock.now, getPrefs: () => ({}), uiLang: () => 'ja',
  });
  const connect = async (actor, hello) => {
    const ws = fakeWs();
    voice.connect(ws, { ...actor, invoke: op => posts.push(op) });
    ws.hello(hello);
    await clock.flush();
    return ws;
  };
  const denied = await connect(other, target);
  const malformed = await connect(owner, { ...target, uid: 'second' });
  const old = await connect(owner, { kind: 'call', channelId: room.channelId, peer: 'a' });
  t.ok('本人の席だけ。話者の自己申告と旧形式を断る', denied.json[0]?.code === 'CALL_NOT_JOINED'
    && malformed.json[0]?.code === 'INVALID' && old.json[0]?.code === 'CALL_UPDATE_REQUIRED');

  const a = await connect(owner, target);
  const live = () => transcript.live(callId);
  t.ok('鍵なしで1人の認識を両方の席へ知らせる', a.json[0]?.t === 'ready'
    && live().transcription.status === 'partial' && live().transcription.activePeerIds.join() === 'a'
    && sent.filter(s => s.event.transcription?.status === 'partial').length === 2);
  const b = await connect(other, { ...target, peer: 'b' });
  t.ok('2人とも認識中', live().transcription.status === 'active');
  await clock.advance(300);
  results.push({ text: 'first' });
  a.frames(true, 8);
  t.ok('途中は配信のみ', await waitFor(() => live().rows.length === 1) && !calls('appendFinal').length);
  const partial = live().rows[0];
  results.push({ text: 'second' });
  b.speak();
  a.msg({ t: 'mute', on: true });
  await clock.flush();
  const [first, second] = live().rows;
  t.ok('同時発話。名簿・開始時刻・行番号は保ち、確定だけを各1回渡す',
    first.phase === 'final' && first.id === partial.id && first.rev > partial.rev && first.at === 300
    && first.speaker.id === 'owner' && first.speaker.name === 'A' && first.speaker.avatarVersion === 3
    && second?.phase === 'final' && second.speaker.id === other.uid && first.id !== second.id
    && calls('appendFinal').length === 2 && calls('onHumanFinal').length === 2);
  voice.onRoomChange({ type: 'share', callId, room, on: true, connId: 'a' });

  const notesRows = [];
  const notes = createNotesSession({
    clients, now: clock.now, send: m => notesRows.push(m), close() {},
    hello: () => ({ todayNotesSeconds: 0, usage: { add: async () => {}, today: async () => ({ notesSeconds: 0 }) } }),
  });
  await notes.onMessage(Buffer.from(JSON.stringify({ t: 'hello', language: 'ja' })), false);
  results.push({ text: 'notes' });
  await notes.onMessage(Buffer.concat([Buffer.from([0]), toneFrame(true, 8000)]), true);
  await notes.onMessage(Buffer.from(JSON.stringify({ t: 'stop' })), false);
  notes.close();
  t.ok('ノートテイカーと同じ認識器を使い、文と終了は別', notesRows.some(m => m.t === 'row' && m.text === 'notes')
    && live().rows.length === 2 && b.readyState === 1);

  let emit;
  const direct = await transcript.open(owner, target, () => fn => {
    emit = fn;
    return { close() {} };
  }, () => {});
  emit({ type: 'final', utt: 1, text: 'done' });
  emit({ type: 'partial', utt: 1, text: 'late' });
  emit({ type: 'final', utt: 1, text: 'duplicate' });
  await clock.flush();
  t.ok('送り直しは旧接続を閉じる。確定が先でも1行', a.readyState === 3 && direct.streamId !== a.json[0].streamId
    && live().rows.length === 3 && live().rows.at(-1).text === 'done' && calls('appendFinal').length === 3);
  direct.abort();

  const delayed = Promise.withResolvers();
  results.push(delayed.promise);
  b.frames(true, 8);
  const ref = { version: 2, callId, room, channelId: room.channelId };
  await rooms.run('call.leave', owner, ref);
  await rooms.run('call.leave', other, ref);
  const ending = transcript.flush(callId);
  b.speak();
  const next = await join(owner);
  delayed.resolve({ text: 'last' });
  await ending;
  t.ok('退出前の最後の文だけ前回に残す。終了後にbotを起こさない', calls('appendFinal').length === 4
    && calls('appendFinal').at(-1).callId === callId && calls('appendFinal').at(-1).row.text === 'last'
    && calls('onHumanFinal').length === 3 && !transcript.live(next.callId).rows.length && !gaps.length);

  const again = { ...target, callId: next.callId };
  const failed = await connect(owner, again);
  results.push(Promise.resolve().then(() => { throw new Error('infer'); }));
  failed.speak();
  await clock.flush();
  t.ok('認識失敗は欠落として知らせる', gaps[0] === next.callId && transcript.live(next.callId).transcription.status === 'error');
  results.push({ text: 'partial' });
  failed.frames(true, 8);
  t.ok('復帰後の途中行は在席者だけに届く', await waitFor(() => transcript.live(next.callId).rows.length === 1)
    && sent.filter(s => s.event.callId === next.callId && s.event.signal === 'transcript').length === 1);
  rooms.removeUser(room.channelId, owner.uid);
  const empty = calls('publishRow').at(-1).row;
  t.ok('確定しなかった文字を消す', !transcript.live(next.callId).rows.length && empty.phase === 'final' && !empty.text);
  await transcript.flush(next.callId);
  t.ok('除名で切断し、未確定文を捨てる', failed.readyState === 3 && gaps.length === 2);

  const timed = await join(owner);
  const slow = await connect(owner, { ...target, callId: timed.callId });
  const stuck = Promise.withResolvers();
  results.push(stuck.promise);
  slow.frames(true, 8);
  await rooms.run('call.leave', owner, { ...ref, callId: timed.callId });
  const timeout = transcript.flush(timed.callId);
  await clock.advance(2000);
  await timeout;
  stuck.resolve({ text: 'timeout' });
  await clock.flush();
  t.ok('2秒を超えた認識結果は破棄', gaps.at(-1) === timed.callId && calls('appendFinal').length === 4);
  const last = await join(owner);
  const expired = await connect(owner, { ...target, callId: last.callId });
  await clock.advance(SEAT_MS);
  await transcript.flush(last.callId);
  t.ok('席切れで入力を閉じる。投稿は0件', expired.readyState === 3 && !sockets.size && !posts.length);
  rooms.close();
  voice.close();
}

async function testCallBots(t) {
  const clock = fakeClock();
  const fakes = createCallFakes();
  const actor = { authenticated: true, owner: true, uid: null, workspaceId: null, connId: 'a' };
  const other = { ...actor, owner: false, uid: 'b', connId: 'b' };
  const sent = [], posts = [], prompts = [], audio = [];
  let allowed = true, seconds = DAILY_LIMIT_MINUTES * 60, answer, synthesis, fail = false, result;
  const rooms = createCallRoomsV2({
    ...fakes, now: clock.now, setTimer: clock.setTimeout, clearTimer: clock.clearTimeout,
    canRead: () => allowed, send: (peer, event) => sent.push({ peer, ...event }),
    onSeats: (...args) => transcript.onSeats(...args),
    onChange: e => { if (e.type === 'end') turns.end(e.callId); },
    live: id => ({ ...transcript.live(id), ...turns.live(id) }),
  });
  const transcript = createCallTranscript({
    ...fakes, now: clock.now, voiceSeat: rooms.voiceSeat, publishRow: rooms.publishRow,
    publishTranscription: rooms.publishTranscription, onHumanFinal: args => turns.onHumanFinal(args),
  });
  const voice = createCallVoice({
    transcript, sockets: new Map(), now: clock.now, uiLang: () => 'en', phrases: () => ({}),
    usage: { today: async () => ({ callSeconds: seconds }), add: async delta => { seconds += delta.callSeconds; } },
    getPrefs: () => ({ voice: { ttsVoice: 'F2' } }),
    clients: {
      stt: { transcribe: async () => ({ text: 'Ｏｗｌ question' }) },
      async generate({ generationConfig }, signal) {
        audio.push({ ...generationConfig, signal });
        if (fail) throw new Error();
        await synthesis?.promise;
        return { samples: new Float32Array(4410).fill(0.5), sampleRate: 44100 };
      },
    },
  });
  const bot = { id: 'owl', name: 'Owl', backend: 'fake', dmChannelId: 'dm', dmSessionId: 'session' };
  const members = [bot.id];
  const turns = createCallBots({
    rooms, transcript, voice, now: clock.now,
    channels: { post: args => posts.push(args), get: async ({ channelId }) => channelId === 'dm'
      ? { id: channelId, kind: 'dm', botId: bot.id } : { id: channelId, kind: 'channel', members } },
    bots: { list: async () => [bot, { ...bot, id: 'other', dmSessionId: 'other' }, { ...bot, id: 'fox', name: 'Fox' }] },
    host: {
      botEnablement: { allowed: () => true },
      getBackend: () => ({ capabilities: { internalCall: true }, internalTurn() {} }),
      async internalCall(args) {
        prompts.push(args);
        await answer?.promise;
        return result ?? { text: 'First sentence. Second sentence.' };
      },
    },
  });
  const join = fixtures.requests['call.join'];
  const { room, callId } = await rooms.run('call.join', actor, join);
  await rooms.run('call.join', other, join);
  const ref = { version: 2, channelId: room.channelId, room, callId };
  await turns.start(actor, ref);
  const sockets = [actor, other].map(person => {
    const ws = fakeWs();
    voice.connect(ws, person);
    ws.hello({ version: 2, kind: 'call', room, callId, peer: person.connId });
    return ws;
  });
  await clock.flush();
  const edit = (action, requestId, who = actor) => turns.run('call.bot.' + action, who, { ...ref, requestId, botId: bot.id });
  const error = promise => promise.then(() => null, e => e);
  const choices = await turns.run('call.bot.list', actor, ref);
  t.ok('1 日の上限は理由だけを返し、在席を保つ', choices.bots.length === 1 && !choices.bots[0].available
    && choices.bots[0].reason === 'daily' && (await error(edit('add', '1')))?.params.reason === 'daily'
    && sockets.every(ws => ws.readyState === ws.OPEN));
  seconds = 0;
  t.ok('キーなしで手元の読み上げを使える', !(await voice.botReason(room.channelId, callId)));
  t.ok('読み上げの実装がなければ音声を使えない', await createCallVoice({}).botReason(room.channelId, callId) === 'tts');
  allowed = false;
  t.ok('会話の権限がない席は追加できない', (await error(edit('add', '2')))?.code === 'CALL_NOT_JOINED');
  allowed = true;
  t.ok('別の席と余分な項目を拒否', (await error(edit('add', '3', { ...actor, connId: 'b' })))?.code === 'CALL_NOT_JOINED'
    && (await error(turns.run('call.bot.list', actor, { ...ref, owner: true })))?.code === 'INVALID');
  const human = (id, patch = {}) => turns.onHumanFinal({ callId, row: { id, rev: 1, at: 10, phase: 'final',
    speaker: { kind: 'person', name: 'B', id: 'b', avatarVersion: null }, text: 'Owl ' + id, ...patch } });
  await human('before');
  await clock.advance(10);
  await edit('add', '4');
  await human('before');
  t.ok('参加を全員に同じ連番で送る', sent.filter(e => e.signal === 'botState' && e.seq === sent.at(-1).seq).length === 2);
  await human('old', { at: 1 });
  await human('empty', { text: '' });
  await human('partial', { phase: 'partial' });
  await human('bot', { speaker: { kind: 'bot' } });
  await human('chat', { text: 'a bowl' });
  t.ok('2人の会話では名前を呼ぶまで起こさない', !prompts.length);
  sockets[0].speak();
  await clock.flush();
  const replies = () => transcript.live(callId).rows.filter(r => r.speaker.kind === 'bot');
  t.ok('呼ばれなかった発言も残し、参加前・空・途中の行を除く', prompts[0]?.prompt.includes('B: a bowl')
    && !/B: (Owl (before|old|partial)|\s*$)/m.test(prompts[0].prompt));
  t.ok('人の新しい確定だけで応答し、複数文を1行に保存', prompts.length === 1 && prompts[0].prompt.endsWith('question')
    && replies().length === 1 && replies()[0].text.includes('Second') && replies()[0].phase === 'final'
    && fakes.calls.filter(c => c.method === 'appendFinal').length === 2);
  t.ok('手元のモデルに言語と声を渡し、音声の時間を席数によらず計上', audio[0]?.extra.lang === 'en'
    && audio[0].sid === 1 && Math.abs(seconds - 0.2) < 0.001);
  t.ok('各文は一度合成し2席に同じ番号で送る', audio.length === 2 && sockets.every(ws => ws.audio.length === 2
    && ws.json.filter(m => m.t === 'seg.end').length === 2
    && ws.json.filter(m => m.t === 'seg').every((m, i) => ws.audio[i].readUInt32LE(1) === m.id)));
  answer = Promise.withResolvers();
  const pending = human('pending');
  await clock.flush();
  const queued = human('queued');
  await clock.flush();
  t.ok('通話内で直列に処理する', prompts.length === 2);
  t.ok('自分の返事を次の文脈に入れる', prompts[1].prompt.includes('Owl: First sentence.'));
  await edit('remove', '5');
  await human('removed');
  const again = await edit('add', '6');
  answer.resolve();
  await Promise.all([pending, queued]);
  t.ok('解除で進行中・待機中を取り消し、再追加後に出さない', prompts[1].signal.aborted
    && prompts.length === 2 && replies().length === 1 && again.bots[0].generation === 2);
  synthesis = Promise.withResolvers();
  const speaking = human('speaking');
  await clock.flush();
  await edit('remove', '7');
  synthesis.resolve();
  await speaking;
  await clock.flush();
  t.ok('読み上げ中の解除は再生と遅い音声を止める', audio.at(-1).signal.aborted
    && sockets.every(ws => ws.json.at(-1).t === 'cancel' && ws.audio.length === 2));
  await edit('add', '8');
  sockets[1].msg({ t: 'spk', on: true });
  await human('muted');
  t.ok('スピーカーを切った席に音を送らない', sockets[0].audio.length === 4 && sockets[1].audio.length === 2);
  await edit('remove', '9');
  t.ok('端末の再生待ちも止め、追加要求の再送では戻さない', sockets[0].json.at(-1).t === 'cancel'
    && !(await edit('add', '8')).bots.length);
  await edit('add', '10');
  fail = true;
  await human('failed');
  await human('failed');
  t.ok('合成失敗と重複入力でも文は一行だけ残る', replies().length === 4 && turns.live(callId).bots[0].reason === 'tts');
  members.push('fox');
  await turns.run('call.bot.add', actor, { ...ref, requestId: '11', botId: 'fox' });
  result = { text: 'Owl can help.' };
  await human('fox', { text: 'Fox?' });
  result = { text: '[[no-reply]]' };
  await human('followup');
  t.ok('別のbotの返事は呼びかけにせず次の文脈に残す', prompts.length === 7
    && prompts[5].botId === 'fox' && !prompts[5].prompt.includes('Owl failed')
    && prompts[6].prompt.includes('Fox: Owl can help.'));
  await turns.run('call.bot.remove', actor, { ...ref, requestId: '12', botId: 'fox' });
  rooms.disconnect('a');
  result = { aborted: true, reason: 'timeout' };
  await Promise.all([human('stale', { text: 'previous' }), human('latest', { text: 'next' })]);
  t.ok('1人なら呼びかけ不要で古い要求は文脈だけに残す', prompts.length === 8
    && prompts.at(-1).prompt.endsWith('B: previous\n> B: next') && !prompts.at(-1).prompt.includes('Owl pending'));
  t.ok('生成は60秒まで、時間切れでは聞き取りに戻る', prompts.at(-1).timeoutMs === 60_000
    && turns.live(callId).bots[0].status === 'listening');
  result = { text: '[[no-reply]]' };
  await human('silent');
  t.ok('沈黙の印は読み上げず記録しない', prompts.at(-1).prompt.includes(result.text) && replies().length === 5);
  rooms.close();
  await human('ended');
  t.ok('終了後は起こさず投稿は常に0件', prompts.length === 9 && !posts.length);
  await transcript.flush(callId);
  const dmRoom = { kind: 'dm', channelId: 'dm' };
  const dm = await rooms.run('call.join', actor, { ...join, channelId: 'dm', room: dmRoom });
  const start = () => turns.start(actor, { ...ref, room: dmRoom, channelId: 'dm', callId: dm.callId }, 'session');
  await Promise.all([start(), start()]);
  const states = sent.filter(e => e.callId === dm.callId && e.signal === 'botState');
  t.ok('DM は同名でも対応した相手だけを一度追加', states.length === 1 && states[0].bots[0].botId === bot.id);
  rooms.close();
  await transcript.flush(dm.callId);
  voice.close();
}

export default async function (t) {
  await testCallBots(t);
  await testTranscript(t);
  let spoken = '';
  const api = await startFakeOpenRouter({ transcripts: () => spoken });
  const roomPeers = new Map([[CH, [{ id: 'pa', uid: 'ua' }, { id: 'pb', uid: 'ub' }]]]);
  const rooms = { get: (id) => (roomPeers.has(id) ? { peers: roomPeers.get(id) } : null) };
  const posts = [];
  let threadSeq = 0;
  // ua はオーナー、ub はメンバー。メンバーの身分で呼べるのはチャンネル・知らせ・call.* だけ（#823）なので、ub の bots.list は断る。
  // bot の名前はホストの bot の一覧（listBots。オーナーの権限）から引くので、メンバーの発話にも @ が付く
  const BOTS = [{ id: 'b_owl', name: 'Owl' }, { id: 'b_kit', name: 'Kit' }, { id: 'b_far', name: '議題' }];
  const MEMBERS = new Set(['ub']);
  const invoked = [];
  const invokeFor = (uid) => async (op, args) => {
    invoked.push({ uid, op });
    if (op === 'channels.post') { posts.push({ uid, ...args }); return { id: args.threadId ? `r_${posts.length}` : `th_${++threadSeq}` }; }
    if (op === 'channels.get') return { id: args.channelId, members: ['b_owl', 'b_kit'] };
    if (op === 'bots.list') {
      if (MEMBERS.has(uid)) throw Object.assign(new Error('members cannot call bots.list'), { code: 'FORBIDDEN' });
      return { bots: BOTS };
    }
    throw new Error(`unexpected ${op}`);
  };
  let listBotsCalls = 0;
  const listBots = async () => { listBotsCalls++; return BOTS; };
  const adds = [];
  let todayCall = 0;
  const usage = { add: async (d) => { adds.push(d); }, today: async () => ({ callSeconds: todayCall, ttsChars: 0 }) };
  const phrases = () => ({ code: 'コード', table: '表', log: 'ログ', shareOn: '画面の共有を始めました', shareOff: '画面の共有を終えました' });
  // 聞き取りの身代わり: spoken をそのまま返す（試験用の合成器 は読み上げだけ受ける）
  let sttCalls = 0;
  const stt = { model: 'cohere-transcribe-2-nano-int4', transcribe: async () => { sttCalls++; return { text: spoken, model: 'cohere-transcribe-2-nano-int4', tookMs: 1 }; } };
  const make = (clients = {}) => createCallVoice({
    rooms, clients: { stt, generate: (...args) => generate(...args, api.url), ...clients }, usage, phrases, sockets: new Map(), uiLang: () => 'ja', getPrefs: async () => ({}),
    listBots,
  });
  const ready = (ws) => waitFor(() => ws.json.some((m) => m.t === 'ready' || m.t === 'error'));
  const say = async (cv, ws, text) => {
    spoken = text;
    const before = ws.json.filter((m) => m.t === 'final').length;
    const posted = posts.length;
    ws.speak();
    await waitFor(() => ws.json.filter((m) => m.t === 'final').length > before);
    await waitFor(() => posts.length > posted);
    await cv.idle(CH);
  };
  /** bot の会話の出来事（host.mjs の振り分けが、スレッドを見る部屋の声へ渡すもの）で 1 回返事する */
  const botTurn = (w, text) => { w.onAgentEvent({ type: 'userMessage' }); w.onAgentEvent({ type: 'text.delta', text }); w.onAgentEvent({ type: 'text.end' }); w.onAgentEvent({ type: 'turnEnd' }); };
  const pcmOf = (ws) => ws.audio.filter((b) => b[0] === BINARY_AUDIO).reduce((n, b) => n + b.length - 5, 0);

  try {
    // ---- 入る: 部屋の席（call.join の id）と人（uid）が合う接続だけ
    let prepared = 0;
    const run = (...args) => generate(...args, api.url);
    run.prepare = async () => { prepared++; throw new Error('offline'); };
    const cv = make({ generate: run });
    const a = fakeWs(), b = fakeWs(), intruder = fakeWs(), lost = fakeWs();
    cv.connect(a, { uid: 'ua', invoke: invokeFor('ua') });
    cv.connect(b, { uid: 'ub', invoke: invokeFor('ub') });
    cv.connect(intruder, { uid: 'ux', invoke: invokeFor('ux') });
    cv.connect(lost, { uid: 'ua', invoke: invokeFor('ua') });
    a.hello({ kind: 'call', channelId: CH, peer: 'pa' });
    b.hello({ kind: 'call', channelId: CH, peer: 'pb' });
    intruder.hello({ kind: 'call', channelId: CH, peer: 'pa' });
    lost.hello({ kind: 'call', channelId: CH, peer: 'no-such-seat' });
    await Promise.all([ready(a), ready(b), ready(intruder), ready(lost)]);
    t.ok('同じ部屋で初回参加時だけ準備し、失敗しても通話できる', prepared === 1);
    const ra = a.json.find((m) => m.t === 'ready');
    t.ok('入る: 2 人とも ready（再生レート 24000・上限は 1 回 30 分・1 日 120 分）',
      ra?.rate === 24000 && ra.limits.callMinutes === CALL_LIMIT_MINUTES && ra.limits.dailyMinutes === DAILY_LIMIT_MINUTES && !('limited' in ra) && b.json.some((m) => m.t === 'ready'));
    t.ok('入る: ほかの人の席を名乗る接続・部屋に無い席は call-not-joined（fatal）で閉じる',
      intruder.json[0]?.code === 'call-not-joined' && intruder.json[0].fatal === true && intruder.readyState === 3
      && lost.json[0]?.code === 'call-not-joined' && lost.readyState === 3);

    // ---- A が bot を呼ぶ → 新しいスレッドを A の身分で作る（名前に @ を付ける）
    await say(cv, a, 'Owl echo:了解です');
    t.ok('書き起こし: 確定は話した本人の接続へだけ（B には partial・final が届かない）',
      a.json.some((m) => m.t === 'final' && m.text === 'Owl echo:了解です') && !b.json.some((m) => m.t === 'final' || m.t === 'partial'));
    t.ok('書き起こし: 通話の最初の投稿は、話した A の身分で流れへ（新しいスレッド）。bot の名前の前に @ を付ける',
      posts[0]?.uid === 'ua' && posts[0].channelId === CH && !('threadId' in posts[0]) && posts[0].text === '@Owl echo:了解です', JSON.stringify(posts[0]));
    t.ok('書き起こし: その投稿がこの通話のスレッドになる', cv.threadOf(CH) === 'th_1');
    const [w] = [...cv.watchers()];
    t.ok('振り分け: 部屋の声はスレッドの bot の会話を見る（target は thread）', w?.target?.kind === 'thread' && w.target.channelId === CH && w.target.threadId === 'th_1');

    // ---- bot の返事: 部屋に 1 回だけ合成して、2 人へ同じ音
    const tts0 = api.records.tts.length;
    botTurn(w, '了解です。');
    await waitFor(() => a.json.some((m) => m.t === 'seg.end') && b.json.some((m) => m.t === 'seg.end'));
    await waitFor(() => a.json.some((m) => m.t === 'turn.end') && b.json.some((m) => m.t === 'turn.end'));
    t.ok('bot の声: 聞く人が 2 人でも合成は 1 回（試験用の合成器 への読み上げの要求が 1 つ）',
      api.records.tts.length - tts0 === 1 && api.records.tts.at(-1).input === '了解です。' && api.records.tts.at(-1).auth === '', JSON.stringify(api.records.tts.map((r) => r.input)));
    const ida = a.audio.filter((x) => x[0] === BINARY_AUDIO).map((x) => x.readUInt32LE(1));
    const idb = b.audio.filter((x) => x[0] === BINARY_AUDIO).map((x) => x.readUInt32LE(1));
    t.ok('bot の声: 2 人に同じ文の id・同じ長さの音が届く（[1][id][PCM]）', ida.length > 0 && JSON.stringify(ida) === JSON.stringify(idb) && pcmOf(a) === pcmOf(b) && pcmOf(a) > 0);
    t.ok('bot の声: seg・turn.end は全員へ', a.json.some((m) => m.t === 'seg' && m.text === '了解です。') && b.json.some((m) => m.t === 'seg' && m.text === '了解です。'));
    const callSec = adds.filter((d) => 'callSeconds' in d).reduce((n, d) => n + d.callSeconds, 0);
    t.ok('上限の数え方: 使った時間（callSeconds）は bot が話した音の長さだけ（流した PCM ÷ 2 ÷ 24000）。2 人へ流しても 1 回分',
      Math.abs(callSec - pcmOf(a) / 2 / 24000) < 1e-6, `${callSec} vs ${pcmOf(a) / 2 / 24000}`);
    t.ok('上限の数え方: 聞き取り（PC の中）の時間は台帳に足さない', adds.every((d) => !('sttSeconds' in d)));

    // ---- B が話す → 同じスレッドへ B の身分で
    await say(cv, b, '次はKitやって');
    t.ok('書き起こし: B の発言は B の身分で同じスレッドへ（話した人ごとの投稿）。名前の直後が字なら空白を挟んで @ を付ける',
      posts[1]?.uid === 'ub' && posts[1].threadId === 'th_1' && posts[1].text === '次は@Kit やって', JSON.stringify(posts[1]));
    t.ok('書き起こし: チャンネルのメンバーでない bot の名前には @ を付けない', !posts.some((p) => p.text.includes('@議題')));
    t.ok('bot の名前: 話した人の身分では bots.list を呼ばず、ホストの bot の一覧（listBots）から引く（メンバーの身分は bots.list を断られる）',
      !invoked.some((c) => c.op === 'bots.list') && listBotsCalls >= 2, JSON.stringify(invoked.filter((c) => c.op !== 'channels.post')));
    t.ok('書き起こし: B の確定は B の接続へだけ', b.json.some((m) => m.t === 'final') && a.json.filter((m) => m.t === 'final').length === 1);

    // ---- スピーカーを切った人へは流さない。合成はやはり 1 回
    b.msg({ t: 'spk', on: true });
    const bAudio = b.audio.length, ttsBefore = api.records.tts.length;
    botTurn(w, 'はい。');
    await waitFor(() => a.json.filter((m) => m.t === 'turn.end').length === 2);
    await waitFor(() => a.json.filter((m) => m.t === 'seg.end').length === 2);
    t.ok('スピーカー: 切った B へは音も seg も流さない。A へは流す。合成は 1 回', b.audio.length === bAudio && api.records.tts.length - ttsBefore === 1 && a.json.some((m) => m.t === 'seg' && m.text === 'はい。') && !b.json.some((m) => m.t === 'seg' && m.text === 'はい。'));

    // ---- マイク: 切った人の音は聞き取らない
    const sttBefore = sttCalls;
    b.msg({ t: 'mute', on: true });
    b.speak();
    await sleep(300); // wait: 送った音が聞き取りへ行かないこと（来ないものは出来事で待てない）
    t.ok('マイク: mute の間に届いた音は聞き取りへ送らない', sttCalls === sttBefore);

    // ---- 画面共有の印・出た人
    cv.onRoomChange({ type: 'share', channelId: CH, connId: 'pb', uid: 'ub', on: true });
    cv.onRoomChange({ type: 'share', channelId: CH, connId: 'pb', uid: 'ub', on: false });
    await cv.idle(CH);
    t.ok('共有: 始まり・終わりを、共有した B の身分でスレッドへ印の投稿にする（録画はしない）',
      posts[2]?.uid === 'ub' && posts[2].threadId === 'th_1' && posts[2].text === '画面の共有を始めました' && posts[3]?.text === '画面の共有を終えました');
    cv.onRoomChange({ type: 'leave', channelId: CH, connId: 'pb', uid: 'ub' });
    t.ok('出た: 出た B の声の接続だけに end を送って閉じる。A は続く', b.json.at(-1)?.t === 'end' && b.readyState === 3 && a.readyState === 1 && [...cv.watchers()].length === 1);

    // ---- 部屋の終わり → 次の通話は新しいスレッド
    roomPeers.delete(CH);
    cv.onRoomChange({ type: 'end', channelId: CH });
    t.ok('終わり: 残りの接続に end を送って閉じ、スレッドを忘れる', a.json.at(-1)?.t === 'end' && a.readyState === 3 && cv.threadOf(CH) === null && [...cv.watchers()].length === 0);
    roomPeers.set(CH, [{ id: 'pa2', uid: 'ua' }]);
    const a2 = fakeWs();
    cv.connect(a2, { uid: 'ua', invoke: invokeFor('ua') });
    a2.hello({ kind: 'call', channelId: CH, peer: 'pa2' });
    await ready(a2);
    await say(cv, a2, '二回目の通話です');
    t.ok('次の通話: 最初の投稿は新しいスレッド（threadId を付けずに流れへ）', !('threadId' in posts.at(-1)) && posts.at(-1).text === '二回目の通話です' && cv.threadOf(CH) === 'th_2');
    cv.close();
    roomPeers.set(CH, [{ id: 'pa', uid: 'ua' }, { id: 'pb', uid: 'ub' }]);

    // ---- 上限: 1 回 30 分（bot の声だけ）。届いたら全員へ cancel・limit を送り、その後は読まない。書き起こしは続ける
    let synth = 0;
    // 1 文で 30 分ちょうどになる音（サンプリング 100Hz の偽の合成）
    const longTts = { sampleRate: 100, synthesize: async (_text, { onChunk }) => { synth++; onChunk(Buffer.alloc(CALL_LIMIT_MINUTES * 60 * 100 * 2)); return { audioMs: CALL_LIMIT_MINUTES * 60_000, chars: 1 }; } };
    const cv2 = make({ tts: longTts });
    const c = fakeWs(), d = fakeWs();
    cv2.connect(c, { uid: 'ua', invoke: invokeFor('ua') });
    cv2.connect(d, { uid: 'ub', invoke: invokeFor('ub') });
    c.hello({ kind: 'call', channelId: CH, peer: 'pa' });
    d.hello({ kind: 'call', channelId: CH, peer: 'pb' });
    await Promise.all([ready(c), ready(d)]);
    await say(cv2, c, 'Owl echo:長い話');
    const [w2] = [...cv2.watchers()];
    botTurn(w2, '長い返事です。');
    await waitFor(() => c.json.some((m) => m.t === 'limit') && d.json.some((m) => m.t === 'limit'));
    t.ok('上限（1 回）: bot の声が 30 分に届いたら、全員へ cancel と limit { reason: call }', c.json.find((m) => m.t === 'limit')?.reason === 'call' && d.json.find((m) => m.t === 'limit')?.reason === 'call' && c.json.some((m) => m.t === 'cancel'));
    botTurn(w2, 'まだ話します。');
    await sleep(100); // wait: 上限の後の返事が合成へ行かないこと（来ないものは出来事で待てない）
    t.ok('上限（1 回）: その後の bot の返事は合成しない', synth === 1);
    const postsBefore = posts.length;
    await say(cv2, d, '書き起こしは続く');
    t.ok('上限（1 回）: 書き起こしは続ける（上限は bot の声だけ）', posts.length === postsBefore + 1 && posts.at(-1).uid === 'ub');
    cv2.close();

    // ---- 上限: 1 日 120 分（今日すでに使った分 + この通話の bot の声）
    todayCall = DAILY_LIMIT_MINUTES * 60 - 1;
    let synth3 = 0;
    const shortTts = { sampleRate: 100, synthesize: async (_text, { onChunk }) => { synth3++; onChunk(Buffer.alloc(2 * 100 * 2)); return { audioMs: 2000, chars: 1 }; } };
    const cv3 = make({ tts: shortTts });
    const e = fakeWs();
    cv3.connect(e, { uid: 'ua', invoke: invokeFor('ua') });
    e.hello({ kind: 'call', channelId: CH, peer: 'pa' });
    await ready(e);
    t.ok('上限（1 日）: 残りがあれば ready に limited は無い', !('limited' in e.json.find((m) => m.t === 'ready')));
    await say(cv3, e, 'Owl echo:今日の分');
    botTurn([...cv3.watchers()][0], '二秒の返事です。');
    await waitFor(() => e.json.some((m) => m.t === 'limit'));
    t.ok('上限（1 日）: 今日の分 + bot の声が 120 分を越えたら limit { reason: daily }', e.json.find((m) => m.t === 'limit')?.reason === 'daily' && synth3 === 1);
    cv3.close();
    todayCall = DAILY_LIMIT_MINUTES * 60;
    const cv4 = make({ tts: shortTts });
    const f = fakeWs();
    cv4.connect(f, { uid: 'ua', invoke: invokeFor('ua') });
    f.hello({ kind: 'call', channelId: CH, peer: 'pa' });
    await ready(f);
    t.ok('上限（1 日）: 今日の分を使い切っていれば ready に limited: daily（書き起こしの接続は受ける）', f.json.find((m) => m.t === 'ready')?.limited === 'daily' && f.readyState === 1);
    cv4.close();
    todayCall = 0;
  } finally {
    await api.close();
  }

  // ---- tagBotNames: 声では @ を言えないので、チャンネルの bot の名前の前に付ける
  t.ok('@ を付ける: 最初に出た所だけ・全角や大文字小文字の違いも名前とみなす', tagBotNames('owl さん、Owl も', ['Owl']) === '@owl さん、Owl も' && tagBotNames('ＯＷＬ聞いて', ['Owl']) === '@ＯＷＬ 聞いて');
  t.ok('@ を付けない: もう @ がある・英数字の語の中（bowl）・長い名前の一部（Owl-2 の Owl）', tagBotNames('@Owl どう', ['Owl']) === '@Owl どう' && tagBotNames('bowl', ['Owl']) === 'bowl' && tagBotNames('Owl-2 お願い', ['Owl', 'Owl-2']) === '@Owl-2 お願い');

  // ---- 部屋の知らせ（core/call/room.mjs の onChange）: 始まり・共有・出た・終わり
  const changes = [];
  const call = createCallRooms({ send: () => {}, onChange: (ch) => changes.push(ch), setTimer: () => null, clearTimer: () => {} });
  call.join({ channelId: 'c1', connId: 'x', uid: 'ux' });
  call.join({ channelId: 'c1', connId: 'y', uid: 'uy' });
  t.ok('部屋の知らせ: 最初の 1 人で start（2 人目では出さない）', changes.length === 1 && changes[0].type === 'start' && changes[0].channelId === 'c1' && changes[0].connId === 'x' && changes[0].uid === 'ux');
  call.state({ channelId: 'c1', connId: 'y', media: { screen: true } });
  t.ok('部屋の知らせ: 画面共有の始まりは share { on: true }', changes.at(-1).type === 'share' && changes.at(-1).on === true && changes.at(-1).connId === 'y');
  call.leave({ channelId: 'c1', connId: 'y' });
  t.ok('部屋の知らせ: 共有したまま出たら share { on: false } のあと leave', changes.at(-2).type === 'share' && changes.at(-2).on === false && changes.at(-1).type === 'leave' && changes.at(-1).connId === 'y');
  call.leave({ channelId: 'c1', connId: 'x' });
  t.ok('部屋の知らせ: 最後の 1 人が出たら leave のあと end', changes.at(-2).type === 'leave' && changes.at(-1).type === 'end' && changes.at(-1).channelId === 'c1');
  const quiet = createCallRooms({ send: () => {}, onChange: () => { throw new Error('受け側の失敗'); }, setTimer: () => null, clearTimer: () => {} });
  t.ok('部屋の知らせ: 受け側が投げても部屋の操作は止めない', quiet.join({ channelId: 'c2', connId: 'z', uid: null })?.self === 'z');
}
