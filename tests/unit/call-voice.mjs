import fs from 'node:fs/promises';
import { mock } from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { createVoiceUsage } from '../../core/voice/usage.mjs';
import { generate } from '../lib/fake-tts-runner.mjs';
import { EventEmitter } from 'node:events';
import { createCallVoice } from '../../core/voice/call-voice.mjs';
import { createVoiceSlot } from '../../core/voice/cloud.mjs';
import { createCallRoomsV2, SEAT_MS } from '../../core/call/room.mjs';
import { createCallTranscript } from '../../core/call/transcript.mjs';
import { callReply, createCallRoutes } from '../../core/bots/call-reply.mjs';
import { i18n } from '../../core/i18n.mjs';
import { createCallBots } from '../../core/bots/call-turn.mjs';
import { createNotesSession } from '../../core/voice/notes-session.mjs';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';
import { fakeClock } from '../lib/fake-clock.mjs';
import { DAILY_LIMIT_MINUTES, LOCAL_QWEN } from '../../core/voice/settings.mjs';
import { fakeCallRoute, toneFrame } from '../lib/fake-openrouter.mjs';
import { createSecretMasker } from '../../core/secret-mask.mjs';
import { setBeforeCut } from '../../web/before-cut.mjs';

export const name = 'call-voice';
export const title = '通話の書き起こし、bot の呼びかけと読み上げ、利用上限を確かめる';
// wait: 偽の聞き取り・読み上げの非同期の結果を待つ（出来事の口が無いので、条件を短い間隔で見る）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(10); } return fn(); }

/** ws の代わり: 送った JSON とバイナリを溜める。close で 'close' を出す */
function fakeWs() {
  const ws = new EventEmitter();
  Object.assign(ws, { OPEN: 1, CLOSING: 2, readyState: 1, json: [], audio: [], closedWith: null });
  // 音を受け取った席だけが再生する。合成と仮の音源の両方が終わるまで通知しない。
  const playing = new Map();
  function finish(id) {
    const part = playing.get(id);
    if (part?.ended && part.complete && !ws.hold) {
      playing.delete(id);
      ws.msg({ t: 'segend', id });
    }
  }
  ws.send = (data, opts) => {
    if (opts?.binary) {
      ws.audio.push(Buffer.from(data));
      const id = data.readUInt32LE(1);
      if (!playing.has(id)) {
        playing.set(id, {});
        if (!ws.hold) queueMicrotask(() => ws.msg({ t: 'segstart', id }));
      }
      const part = playing.get(id);
      part.last = data;
      setImmediate(() => {
        if (part.last !== data) return;
        part.ended = true;
        finish(id);
      });
      return;
    }
    const msg = JSON.parse(data);
    ws.json.push(msg);
    if (msg.t === 'cancel') playing.clear();
    if (msg.t === 'seg.end' && !msg.partial && playing.has(msg.id)) {
      playing.get(msg.id).complete = true;
      queueMicrotask(() => finish(msg.id));
    }
  };
  ws.close = (code) => { if (ws.readyState !== 1) return; ws.readyState = 3; ws.closedWith = code; ws.emit('close', code); };
  ws.hello = (target) => ws.emit('message', Buffer.from(JSON.stringify({ t: 'hello', target })), false);
  ws.msg = (o) => ws.emit('message', Buffer.from(JSON.stringify(o)), false);
  ws.frames = (voiced, n) => { for (let i = 0; i < n; i++) ws.emit('message', toneFrame(voiced), true); };
  /** 1 つの発話（声 8 枚 → 無音 16 枚）。余裕を持って確定させる */
  ws.speak = () => { ws.frames(false, 3); ws.frames(true, 8); ws.frames(false, 16); };
  return ws;
}

async function testSecretContext(t) {
  const POST_TOKEN = 'MaskPostXabcdefgh';
  const MEMORY_TOKEN = 'MaskMemoryXabcd';
  const REPLY_TOKEN = 'MaskReplyXabcdefgh';
  const POST_HEAD = POST_TOKEN.slice(0, 8);
  const MEMORY_HEAD = MEMORY_TOKEN.slice(0, 8);
  const REPLY_HEAD = REPLY_TOKEN.slice(0, 8);
  const masker = createSecretMasker();
  masker.set([POST_TOKEN, MEMORY_TOKEN, REPLY_TOKEN]);
  setBeforeCut((text) => masker.json(text));
  try {
    const prompts = [];
    const route = fakeCallRoute(async (prompt) => {
      prompts.push(prompt);
      if (prompt.startsWith('Extract recent')) return 'context';
      if (prompt.startsWith('Summarize')) return 'summary';
      return `[[task: job ${MEMORY_TOKEN}]]`;
    });
    const room = { kind: 'channel', channelId: 'channel-1' };
    const ref = { version: 6, channelId: room.channelId, room, callId: 'call-1' };
    const actor = { authenticated: true, owner: true, uid: null, workspaceId: null, connId: 'a' };
    const rooms = {
      voiceSeat: async () => ({ startedAt: 1000, valid: () => true }),
      publishBots() {},
      threadAccess: () => null,
      onlyPerson: () => true,
    };
    const transcript = { task() {}, botPartial() {}, botFinal: () => true };
    const voice = {
      botReady: () => true,
      botReason: async () => null,
      prepareBot: async () => {},
      async speakBot({ text, stream, played = () => {}, onStopped = () => {}, started = () => {} }) {
        started();
        if (stream) for await (const part of stream) played(part);
        else if (text) played(text);
        onStopped();
      },
      endBots() {},
    };
    const host = { botEnablement: { allowed: async () => true }, internalCall() {} };
    const postText = 'p'.repeat(990) + POST_TOKEN + ' tail\n' + MEMORY_TOKEN;
    const channels = {
      get: async () => ({ id: room.channelId, kind: 'channel', members: ['owl'] }),
      lastBot: async () => null,
      read: async () => ({ posts: [{ id: 'p1', text: postText, author: { kind: 'human' } }] }),
      post: async (args) => {
        const posted = { id: 'post-1', channelId: args.channelId, threadId: args.threadId ?? null, clientId: args.clientId };
        host.callTaskQueued(posted, 'owl', 'item-1');
        return posted;
      },
    };
    const memory = {
      list: async () => [{ text: 'memory', tier: 'always', sources: [{ kind: 'post', channelId: room.channelId, postId: 'p1', quote: MEMORY_TOKEN }] }],
    };
    const bot = { id: 'owl', name: 'Owl', backend: 'fake' };
    const turns = createCallBots({
      rooms, transcript, voice, host, channels, memory,
      replyRoute: () => route,
      bots: { list: async () => [bot] },
      t: (key) => key,
      now: () => 2000,
      log() {},
    });
    await turns.start(actor, ref);
    await turns.run('call.bot.add', actor, { ...ref, botId: 'owl', requestId: 'add-1' });
    const contextReady = await waitFor(() => prompts.some((prompt) => prompt.startsWith('Extract recent')), 2000);
    const contextPrompt = prompts.find((prompt) => prompt.startsWith('Extract recent'));
    t.ok('通話に入る準備で投稿と記憶の引用を送る', contextReady);
    t.ok('通話に入る準備の文脈は切る前に秘密の値を伏せる',
      Boolean(contextPrompt) && !contextPrompt.includes(POST_HEAD) && !contextPrompt.includes(MEMORY_HEAD) && contextPrompt.includes('"quotes":["***"]') && contextPrompt.includes('pp***'),
      String(contextPrompt?.length));

    await turns.onHumanFinal({
      callId: ref.callId,
      row: { id: 'h1', rev: 1, at: 1001, phase: 'final', text: 'Owl? ' + 'v'.repeat(3980) + POST_TOKEN,
        speaker: { kind: 'person', id: 'owner', name: 'A', avatarVersion: null } },
    });
    const live = prompts.find(prompt => prompt.includes('Owl? '));
    t.ok('通話の返事に添える発言の秘密の値を伏せる', live?.includes('vv***') && !live.includes(POST_HEAD));
    host.callTaskState(['item-1'], 'done', 'r'.repeat(5990) + REPLY_TOKEN + ' tail');
    const summaryReady = await waitFor(() => prompts.some((prompt) => prompt.startsWith('Summarize')), 2000);
    const summaryPrompt = prompts.find((prompt) => prompt.startsWith('Summarize'));
    t.ok('終わった依頼の返事を要約へ送る', summaryReady);
    t.ok('返事の要約は切る前に秘密の値を伏せる',
      Boolean(summaryPrompt) && !summaryPrompt.includes(MEMORY_HEAD) && !summaryPrompt.includes(REPLY_HEAD) && summaryPrompt.includes('***'), String(summaryPrompt?.length));
    turns.end(ref.callId);
  } finally {
    setBeforeCut(null);
  }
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
  let partialCall;
  const transcript = createCallTranscript({
    onHumanPartial(id) { partialCall = id; },
    ...timers, ...fakes, voiceSeat: rooms.voiceSeat, publishTranscription: rooms.publishTranscription,
    publishRow(args) { fakes.publishRow(args); rooms.publishRow(args); },
    markGap: ({ callId }) => gaps.push(callId),
  });
  const owner = { authenticated: true, owner: true, connId: 'a', uid: null, workspaceId: null, name: 'A', avatarVersion: 3 };
  const other = { ...owner, owner: false, connId: 'b', uid: 'second', name: 'B' };
  const join = actor => rooms.run('call.join', actor, fixtures.requests['call.join']);
  const { callId, room } = await join(owner);
  await join(other);
  const target = { kind: 'call', version: 6, callId, room, peer: owner.connId };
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
  t.ok('途中は配信のみ', await waitFor(() => live().rows.length === 1) && partialCall === callId && !calls('appendFinal').length);
  const partial = live().rows[0];
  results.push({ text: 'second' });
  b.frames(false, 3); b.frames(true, 8); b.frames(false, 7);
  a.msg({ t: 'mute', on: true });
  await clock.flush();
  const [first, second] = live().rows;
  t.ok('同時発話。無音 500ms の区切りで確定し、名簿・開始時刻・行番号は保ち、確定だけを各1回渡す',
    first.phase === 'final' && first.id === partial.id && first.rev > partial.rev && first.at === 300
    && first.speaker.id === 'owner' && first.speaker.name === 'A' && first.speaker.avatarVersion === 3
    && second?.phase === 'final' && second.speaker.id === other.uid && first.id !== second.id
    && calls('appendFinal').length === 2 && calls('onHumanFinal').length === 2);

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
  const ref = { version: 6, callId, room, channelId: room.channelId };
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
  const spoken = { id: 'b'.repeat(64), at: 1, rev: 1, phase: 'partial', text: 'Heard.',
    speaker: { kind: 'bot', name: 'Owl', id: 'owl', avatarVersion: null } };
  transcript.botPartial({ callId: last.callId, row: spoken });
  await clock.advance(SEAT_MS);
  const finalize = id => transcript.botFinal({ callId: last.callId, row: { ...spoken, id, rev: 2, phase: 'final' } });
  t.ok('最後の退出後も既存の途中行だけ確定できる', finalize(spoken.id) && !finalize('c'.repeat(64)));
  await transcript.flush(last.callId);
  t.ok('席切れで入力を閉じる。投稿は0件', expired.readyState === 3 && !sockets.size && !posts.length);
  rooms.close();
  voice.close();
}

async function testCallBots(t, dir) {
  let day = 1;
  const usage = createVoiceUsage({ file: path.join(dir, 'usage.json'), now: () => new Date(2026, 0, day).getTime() });
  await usage.add({ callSeconds: DAILY_LIMIT_MINUTES * 60 });
  const clock = fakeClock();
  const fakes = createCallFakes();
  const actor = { authenticated: true, owner: true, uid: null, workspaceId: null, connId: 'a' };
  const other = { ...actor, owner: false, uid: 'b', connId: 'b' };
  const sent = [], posts = [], prompts = [], audio = [], gaps = [];
  let allowed = true, answer, synthesis, fail = false, result, qwenPhase = 'loading';
  const qwenVoices = [];
  let prepared = false, preparationFails = false;
  const rooms = createCallRoomsV2({
    ...fakes, now: clock.now, setTimer: clock.setTimeout, clearTimer: clock.clearTimeout,
    guestRoom: () => join.room, accept() {},
    canRead: () => allowed, send: (peer, event) => sent.push({ peer, ...event }),
    onSeats: (...args) => transcript.onSeats(...args),
    onChange: e => { if (e.type === 'end') turns.end(e.callId); },
    live: id => ({ ...transcript.live(id), ...turns.live(id) }),
  });
  const transcript = createCallTranscript({
    ...fakes, now: clock.now, voiceSeat: rooms.voiceSeat, publishRow: rooms.publishRow,
    publishTranscription: rooms.publishTranscription, onHumanFinal: args => turns.onHumanFinal(args),
    markGap: ({ callId }) => gaps.push(callId),
    onHumanPartial: id => turns.onHumanPartial(id), onHumanDrop: id => turns.onHumanDrop(id),
  });
  const voice = createCallVoice({
    transcript, sockets: new Map(), now: clock.now, uiLang: () => 'en', phrases: () => ({}),
    usage,
    getPrefs: () => ({ voice: { ttsModel: LOCAL_QWEN, ttsVoice: 'aiden', supertonicVoice: 'F2' } }),
    clients: {
      supertonicVoice: 'F2',
      qwen: {
        warmup: async () => {},
        status: () => ({ phase: qwenPhase }),
        synthesize: async (_, { voice, onChunk }) => { qwenVoices.push(voice); onChunk(Buffer.alloc(480)); },
      },
      stt: { transcribe: async () => ({ text: 'Ｏｗｌ question' }) },
      generate: Object.assign(async ({ generationConfig }, signal) => {
        audio.push({ ...generationConfig, signal });
        if (fail) throw new Error();
        await synthesis?.();
        return { samples: new Float32Array(4410).fill(0.5), sampleRate: 44100 };
      }, {
        ready: () => prepared,
        prepare: async () => {
          if (preparationFails) throw new Error('fixture');
          prepared = true;
        },
      }),
    },
  });
  const bot = { id: 'owl', name: 'Owl', backend: 'fake', dmChannelId: 'dm' };
  const members = [bot.id];
  let agents = 0;
  const normal = fakeCallRoute(async (prompt, signal) => {
    prompts.push({ prompt, signal, botId: prompt.includes('You are Fox') ? 'fox' : 'owl' });
    await answer?.promise;
    return result?.text ?? 'First sentence. Second sentence.';
  });
  let route = normal;
  const translate = i18n.getFixedT('en');
  const failures = [];
  const createTurns = voice => createCallBots({
    log(event, fields) { failures.push({ event, ...fields }); },
    t: translate,
    replyRoute: () => route,
    rooms, transcript, voice, now: clock.now,
    channels: { lastBot: async (_channelId, choices) => choices.has('fox') ? 'fox' : null, post: args => posts.push(args), get: async ({ channelId }) => channelId === 'dm'
      ? { id: channelId, kind: 'dm', botId: bot.id } : { id: channelId, kind: 'channel', members } },
    bots: { list: async () => [bot, { ...bot, id: 'other' }, { ...bot, id: 'fox', name: 'Fox' }] },
    host: {
      botEnablement: { allowed: () => true },
      internalCall() { agents++; },
    },
  });
  let turns = createTurns(voice);
  const join = fixtures.requests['call.join'];
  const { room, callId } = await rooms.run('call.join', actor, join);
  await rooms.run('call.join', other, join);
  const ref = { version: 6, channelId: room.channelId, room, callId };
  await turns.start(actor, ref);
  const connect = person => {
    const ws = fakeWs();
    voice.connect(ws, person);
    ws.hello({ version: 6, kind: 'call', room, callId, peer: person.connId });
    return ws;
  };
  const sockets = [actor, other].map(connect);
  await clock.flush();
  const edit = (action, requestId, who = actor) => turns.run('call.bot.' + action, who, { ...ref, requestId, botId: bot.id });
  const error = promise => promise.then(() => null, e => e);
  const choices = await turns.run('call.bot.list', actor, ref);
  t.ok('1 日の上限でも文字で話せる bot を選べる', choices.bots.length === 1 && choices.bots[0].available);
  day++;
  t.ok('キーなしで手元の読み上げを使える', !(await voice.botReason(room.channelId, callId)));
  t.ok('読み上げの実装がなければ音声を使えない', await createCallVoice({}).botReason(room.channelId, callId) === 'tts');
  allowed = false;
  t.ok('会話の権限がない席は追加できない', (await error(edit('add', '2')))?.code === 'CALL_NOT_JOINED');
  allowed = true;
  t.ok('別の席と余分な項目を拒否', (await error(edit('add', '3', { ...actor, connId: 'b' })))?.code === 'CALL_NOT_JOINED'
    && (await error(turns.run('call.bot.list', actor, { ...ref, owner: true })))?.code === 'INVALID');
  const startedAt = clock.now();
  const human = (id, patch = {}) => turns.onHumanFinal({ callId, row: { id, rev: 1, at: clock.now() - startedAt, phase: 'final',
    speaker: { kind: 'person', name: 'B', id: 'b', avatarVersion: null }, text: 'Owl ' + id, ...patch } });
  await human('before');
  await clock.advance(10);
  const first = await edit('add', '4');
  t.ok('準備中は呼び出し中', first.bots[0].status === 'ringing');
  const answered = count => waitFor(() => sockets[0].audio.length === count
    && turns.live(callId).bots[0]?.status === 'listening');
  const heard = await answered(1);
  const greeting = transcript.live(callId).rows[0];
  t.ok('参加直後に一度だけ挨拶し、返事の生成は呼ばない', heard && !prompts.length
    && greeting?.speaker.kind === 'bot' && greeting.text.includes(bot.name) && audio.length === 1);
  await human('before');
  t.ok('参加を全員に同じ連番で送る', sent.filter(e => e.signal === 'botState' && e.seq === sent.at(-1).seq).length === 2);
  await human('old', { at: 1 });
  await human('empty', { text: '' });
  await human('partial', { phase: 'partial' });
  await human('bot', { speaker: { kind: 'bot' } });
  await human('chat', { text: 'a bowl Owl-2' });
  t.ok('2人の会話では名前を呼ぶまで起こさない', !prompts.length);
  sockets[0].speak();
  await clock.flush();
  const replies = () => transcript.live(callId).rows.filter(r => r.speaker.kind === 'bot'
    && r.text !== translate('channels:call.v2.bot.greeting', { name: r.speaker.name }));
  t.ok('呼ばれなかった発言も残し、参加前・空・途中の行を除く', prompts[0]?.prompt.includes('B: a bowl Owl-2')
    && !/B: (Owl (before|old|partial)|\s*$)/m.test(prompts[0].prompt));
  t.ok('人の新しい確定だけで応答し、複数文を1行に保存', prompts.length === 1 && prompts[0].prompt.endsWith('question')
    && replies().length === 1 && replies()[0].text.includes('Second') && replies()[0].phase === 'final'
    && fakes.calls.filter(c => c.method === 'appendFinal').length === 3);
  t.ok('手元のモデルに言語と声を渡し、音声の時間を席数によらず計上', audio[0]?.extra.lang === 'en'
    && audio[0].sid === 1 && Math.abs((await usage.today()).callSeconds - 0.3) < 0.001);
  t.ok('各文は一度合成し2席に同じ番号で送る', audio.length === 3 && sockets.every(ws => ws.audio.length === 3
    && ws.json.filter(m => m.t === 'seg.end').length === 3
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
  t.ok('モデルが残っていれば呼び出しを挟まない', again.bots[0].status === 'listening');
  answer.resolve();
  await Promise.all([pending, queued]);
  await answered(4);
  t.ok('解除で進行中・待機中を取り消し、再追加後に出さない', prompts[1].signal.aborted
    && prompts.length === 2 && replies().length === 1 && again.bots[0].generation === 2);
  const blocked = Promise.withResolvers();
  synthesis = () => blocked.promise;
  const speaking = human('speaking');
  await clock.flush();
  await edit('remove', '7');
  blocked.resolve();
  await speaking;
  await clock.flush();
  t.ok('読み上げ中の解除は再生と遅い音声を止める', audio.at(-1).signal.aborted
    && sockets.every(ws => ws.json.at(-1).t === 'cancel' && ws.audio.length === 4));
  await edit('add', '8');
  sockets[1].msg({ t: 'spk', on: true });
  await human('muted');
  t.ok('参加直後に話しかけたら挨拶を省き、スピーカーを切った席に音を送らない', sockets[0].audio.length === 6 && sockets[1].audio.length === 4);
  await edit('remove', '9');
  t.ok('端末の再生待ちも止め、追加要求の再送では戻さない', sockets[0].json.at(-1).t === 'cancel'
    && !(await edit('add', '8')).bots.length);
  const speaker = sockets[0];
  speaker.hold = true;
  speaker.msg({ t: 'speech' });
  const beforeGreeting = speaker.json.length;
  await edit('add', '10');
  await clock.flush();
  const heldGreeting = speaker.json.slice(beforeGreeting).find(m => m.t === 'seg.end');
  turns.onHumanDrop(callId);
  speaker.hold = false;
  const resumed = speaker.json.at(-1).t === 'resume';
  if (heldGreeting) {
    speaker.msg({ t: 'segstart', id: heldGreeting.id });
    speaker.msg({ t: 'segend', id: heldGreeting.id });
  }
  t.ok('一時停止中に参加した bot は再開後に挨拶を読み終えて待ち受けに戻る',
    heldGreeting && resumed && await answered(7));
  qwenPhase = 'ready';
  await voice.speakBot({ callId, text: 'Qwen voice check.', signal: new AbortController().signal });
  t.ok('チャンネル通話で選んだ Qwen の声を送る', qwenVoices.join() === 'aiden' && sockets[0].audio.length === 8);
  qwenPhase = 'failed';
  fail = true;
  await human('failed');
  await human('failed');
  t.ok('合成に失敗した返事も文字で残す', replies().length === 3 && replies().at(-1).text === 'First sentence. Second sentence.');
  fail = false;
  members.push('fox');
  t.ok('最後に投稿した参加可能な bot が先頭', (await turns.run('call.bot.list', actor, ref)).bots[0].botId === 'fox');
  await turns.run('call.bot.add', actor, { ...ref, requestId: '11', botId: 'fox' });
  result = { text: 'Owl can help.' };
  await human('fox', { text: 'Fox?' });
  result = { text: '[[no-reply]]' };
  await human('followup');
  t.ok('別のbotの返事は呼びかけにせず次の文脈に残す', prompts.length === 7
    && prompts[5].botId === 'fox' && !prompts[5].prompt.includes('Owl failed')
    && prompts[6].prompt.includes('Fox: Owl can help.'));
  await turns.run('call.bot.remove', actor, { ...ref, requestId: '12', botId: 'fox' });
  sockets[1].msg({ t: 'speech' });
  turns.onHumanDrop(callId);
  t.ok('同じ部屋の全員に一時停止と再開を送る', sockets.every(ws =>
    ws.json.slice(-2).map(m => m.t).join() === 'pause,resume'));
  const beforeDisconnect = sockets[1].json.length;
  speaker.msg({ t: 'speech' });
  speaker.frames(true, 8);
  const partialReceived = await waitFor(() => transcript.live(callId).rows.some(row =>
    row.phase === 'partial' && row.speaker.kind === 'person'));
  speaker.close(1006);
  t.ok('途中の文字が届いた後に話者が切断すると、残った席に一度だけ再開を送る',
    partialReceived && gaps.at(-1) === callId && sockets[1].json.slice(beforeDisconnect).map(m => m.t).join() === 'pause,resume');
  rooms.disconnect('a');
  await Promise.all([human('stale', { text: 'previous' }), human('latest', { text: 'next' })]);
  t.ok('1人なら呼びかけ不要で古い要求は文脈だけに残す', prompts.length === 8
    && prompts.at(-1).prompt.endsWith('B: previous\n> B: next') && !prompts.at(-1).prompt.includes('Owl pending'));
  await human('silent');
  t.ok('沈黙の印は読み上げず記録しない', prompts.at(-1).prompt.includes(result.text) && replies().length === 4);
  sockets[1].msg({ t: 'spk', on: false });
  sockets[1].hold = true;
  const speechAt = clock.now() - startedAt;
  sockets[1].msg({ t: 'speech' });
  await clock.advance(1);
  const beforeFox = sockets[1].json.length;
  const beforeRows = transcript.live(callId).rows.length;
  await turns.run('call.bot.add', other, { ...ref, requestId: 'paused-add', botId: 'fox' });
  await clock.flush();
  const foxHeld = sockets[1].json.slice(beforeFox).some(m => m.t === 'seg.end');
  sockets[1].hold = false;
  result = { text: 'Immediate answer.' };
  const immediate = human('during-greeting', { at: speechAt });
  await clock.flush();
  t.ok('発言中に参加した bot の挨拶を捨てると、再生完了を待たず別の bot が答える',
    foxHeld && turns.live(callId).bots.find(b => b.botId === 'fox')?.status === 'listening'
    && transcript.live(callId).rows.length === beforeRows + 1
    && replies().at(-1).speaker.id === bot.id && replies().at(-1).text === result.text);
  await turns.run('call.bot.remove', other, { ...ref, requestId: 'paused-remove', botId: 'fox' });
  await immediate;
  result = { text: 'One. Two.' };
  sockets[1].hold = true;
  const reading = human('interrupt');
  await clock.flush();
  const [firstPart, secondPart] = sockets[1].json.filter(m => m.t === 'seg.end').slice(-2);
  sockets[1].msg({ t: 'segstart', id: firstPart.id });
  sockets[1].msg({ t: 'segend', id: firstPart.id });
  sockets[1].msg({ t: 'segstart', id: secondPart.id });
  const captions = sockets[1].json.filter(m => m.t === 'seg').slice(-2);
  t.ok('音声の各文を同じ発言行と話者に結び付ける', captions.every(m =>
    m.caption?.id === replies().at(-1).id && m.caption.speaker.id === replies().at(-1).speaker.id));
  t.ok('再生中の名札を保ち、読み終えた文だけを表示', turns.live(callId).bots[0].status === 'speaking'
    && replies().at(-1).text === 'One.');
  sockets[1].msg({ t: 'speech' });
  const lastControl = () => sockets[1].json.findLast(m => ['pause', 'resume', 'cancel'].includes(m.t))?.t;
  t.ok('音を聞いた時点では読み上げを保留', lastControl() === 'pause' && turns.live(callId).bots[0].status === 'hearing');
  turns.onHumanDrop(callId);
  t.ok('文字にならなければ同じ返事を再開', lastControl() === 'resume' && turns.live(callId).bots[0].status === 'speaking');
  sockets[1].msg({ t: 'speech' });
  sockets[1].hold = false;
  result = { text: 'New answer.' };
  await Promise.all([reading, human('replacement')]);
  t.ok('文字になったら残りを捨て、新しい発言に答える', lastControl() === 'cancel'
    && replies().at(-2).interrupted && replies().at(-2).text === 'One.' && replies().at(-1).text === result.text);
  const stopped = new AbortController();
  sockets[1].hold = true;
  const pendingPlayback = voice.speakBot({ callId, text: 'Stopped.', signal: stopped.signal, played() {} });
  await clock.flush();
  stopped.abort();
  // 取り消した読み上げの finally が走る前に、次の発言が確定する。
  const afterStop = sockets[1].json.length;
  const audioAtStop = sockets[1].audio.length;
  sockets[1].hold = false;
  sockets[1].msg({ t: 'speech' });
  result = { text: 'After cancellation.' };
  await Promise.all([pendingPlayback, human('after-stop')]);
  t.ok('取り消し済みの読み上げが残っていても発言確定で一時停止を解除し、次の返事を鳴らす',
    sockets[1].json.slice(afterStop, afterStop + 3).map(m => m.t).join() === 'pause,cancel,seg'
    && sockets[1].audio.length > audioAtStop && replies().at(-1).text === result.text);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    sockets[1].msg({ t: 'speech' });
    mock.timers.tick(2999);
    t.ok('3秒未満では再開しない', lastControl() === 'pause');
    mock.timers.tick(1);
    t.ok('書き起こしがないまま3秒で再開', lastControl() === 'resume');
    sockets[1].msg({ t: 'speech' });
    turns.onHumanPartial(callId);
    mock.timers.tick(3000);
    t.ok('途中の文字が届いたら3秒経っても止めておく', lastControl() === 'pause');
    turns.onHumanDrop(callId);
  } finally { mock.timers.reset(); }
  answer = Promise.withResolvers();
  const thinking = human('thinking');
  await clock.flush();
  const generating = prompts.at(-1);
  sockets[1].msg({ t: 'speech' });
  const kept = !generating.signal.aborted;
  turns.onHumanDrop(callId);
  result = { text: 'Still here.' };
  answer.resolve();
  await thinking;
  t.ok('返事の生成中も物音なら同じ返事を最後まで話す', kept && replies().at(-1).text === result.text);
  const resetAt = '2030-01-01T00:00:00Z';
  let noted;
  route = {
    endpoint: { kind: 'plus', baseUrl: 'https://example.invalid', authorization: async () => '',
      refreshAccount() {} },
    noteLimit: date => { noted = date; },
    fetchImpl: async () => new Response(JSON.stringify({ error: { code: 'credit_exhausted', resetAt } }), { status: 429 }),
  };
  const beforeFailure = replies().length;
  await human('limit');
  const fallback = turns.live(callId).bots[0].fallback;
  t.ok('中継の上限では発言せず、戻る日を伝える',
    noted === resetAt && fallback?.reason === 'limit' && fallback.resetAt === resetAt
    && !agents && replies().length === beforeFailure);
  let available;
  route.modelAvailable = ok => { available = ok; };
  route.fetchImpl = async () => new Response(JSON.stringify({ error: { code: 'model_unavailable' } }), { status: 503 });
  await human('unavailable');
  t.ok('モデル停止中もエージェントを起こさない', available === false && !agents
    && turns.live(callId).bots[0].fallback?.reason === 'key' && replies().length === beforeFailure);
  t.ok('上限とモデル停止は再試行しない', failures.map(f => f.code).join() === 'credit_exhausted,model_unavailable');
  const bodies = [];
  route.fetchImpl = async (_, { body }) => {
    bodies.push(body);
    if (bodies.length === 1) return new Response('private body', { status: 502 });
    return new Response('data: {"choices":[{"delta":{"content":"Recovered."}}]}\n\ndata: [DONE]\n\n');
  };
  await human('retry-success');
  const failure = failures.at(-1);
  t.ok('502 は同じ依頼を一度やり直し、成功した返事だけを話す', bodies.length === 2 && bodies[0] === bodies[1]
    && replies().length === beforeFailure + 1 && replies().at(-1).text === 'Recovered.');
  t.ok('失敗の記録は本文を含まない', failure.event === 'call.reply_failed' && failure.callId === callId
    && failure.botId === bot.id && failure.turnId > 0 && failure.kind === 'reply' && failure.status === 502
    && failure.attempt === 1 && failure.elapsedMs >= 0 && !/private body|retry-success/.test(JSON.stringify(failure)));
  let replacement;
  function interrupt(id) {
    sockets[1].msg({ t: 'speech' });
    route = fakeCallRoute(async () => '[[no-reply]]');
    replacement = human(id);
  }
  const failingRoute = route;
  for (const cancelAt of [1, 2]) {
    let attempts = 0;
    route = failingRoute;
    route.fetchImpl = async () => {
      if (++attempts === cancelAt) interrupt('replace-' + cancelAt);
      return new Response(null, { status: 504 });
    };
    await human('cancel-' + cancelAt);
    t.ok('割り込み後は再試行も定型文もなし ' + cancelAt, attempts === cancelAt && replies().length === beforeFailure + 1);
    await replacement;
  }
  route = failingRoute;
  let closed = false;
  route.fetchImpl = async () => {
    interrupt('replace-late');
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Late."}}]}\n\n'));
      },
      cancel() { closed = true; },
    }));
  };
  await human('late-success');
  await clock.flush();
  t.ok('割り込み後に届いた成功の返事は話さず受信を閉じる', closed && replies().length === beforeFailure + 1);
  await replacement;
  route = failingRoute;
  let output;
  const body = new ReadableStream({ start(controller) { output = controller; } });
  route.fetchImpl = async () => new Response(body);
  await turns.refreshReplies();
  t.ok('返事のキーが使えるようになれば発言を待たずに表示を戻す', !turns.live(callId).bots[0].fallback);
  const running = human('stream');
  output.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"はい。"}}]}\n\n'));
  await clock.flush();
  t.ok('全文が届く前に最初の文を再生', replies().at(-1).text === 'はい。' && replies().at(-1).phase === 'partial');
  output.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"次です。"}}]}\n\ndata: [DONE]\n\n'));
  output.close();
  await running;
  t.ok('直接返せるときはエージェントを呼ばずに話す', available === true && !agents && !turns.live(callId).bots[0].fallback
    && replies().at(-1).text === 'はい。次です。');
  const requests = [];
  const prior = replies().length;
  route.fetchImpl = async (_, { signal, body }) => {
    requests.push(JSON.parse(body).messages[0].content);
    if (requests.length > 1) return new Response('data: {"choices":[{"delta":{"content":"続きですね。"}}]}\n\ndata: [DONE]\n\n');
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"まだ途中"}}]}\n\n'));
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    } }));
  };
  const stale = human('part-a', { text: '最初の言葉' });
  await clock.flush();
  sockets[1].msg({ t: 'speech' });
  await Promise.all([stale, human('part-b', { text: 'その続き' }), human('part-b', { text: 'その続き' })]);
  t.ok('受信中の続きを含めて一度だけ作り直し、未再生の文は履歴に残さない', requests.length === 2
    && requests[1].includes('最初の言葉') && requests[1].includes('その続き') && !requests[1].includes('まだ途中')
    && replies().length === prior + 1 && replies().at(-1).text === '続きですね。');
  route = normal;
  sockets[1].msg({ t: 'spk', on: true });
  result = { text: '先です。後です。' };
  const firstMuted = Promise.withResolvers();
  let mutedCount = 0;
  synthesis = () => ++mutedCount === 1 ? firstMuted.promise : undefined;
  const muted = human('all-muted');
  await clock.flush();
  const waiting = mutedCount === 2 && replies().length === prior + 1;
  synthesis = undefined;
  firstMuted.resolve();
  await muted;
  t.ok('全員消音で後の文が先に合成されても先頭から記録する', waiting && replies().at(-1).text === result.text);
  sockets[1].msg({ t: 'spk', on: false });
  sockets[1].hold = true;
  let feed;
  const streamingRoute = { endpoint: { kind: 'openrouter', authorization: async () => '', baseUrl: 'https://example.invalid' },
    fetchImpl: async () => new Response(new ReadableStream({ start(controller) { feed = controller; } })) };
  route = streamingRoute;
  const sendSentence = content => feed.enqueue(new TextEncoder().encode('data: ' +
    JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n'));
  const interrupted = human('late-listener');
  await clock.flush();
  sendSentence('再生中です。');
  await clock.flush();
  sockets[1].msg({ t: 'segstart', id: sockets[1].json.findLast(m => m.t === 'seg.end').id });
  const listener = { ...other, uid: 'listener', connId: 'listener' };
  await rooms.run('call.join', listener, join);
  const joined = connect(listener);
  await clock.flush();
  sendSentence('聞きました。');
  feed.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
  feed.close();
  await clock.flush();
  interrupt('replace-listener');
  await Promise.all([interrupted, replacement]);
  t.ok('途中参加者だけが二文目を聞き終えた後の割り込みで二文目だけ残す',
    joined.audio.length === 1 && replies().at(-1).text === '聞きました。' && replies().at(-1).interrupted);
  joined.close(1006);
  rooms.disconnect(listener.connId);
  route = normal;
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    result = { text: '再生待ちです。続きです。' };
    const stalled = human('stalled');
    await clock.flush();
    mock.timers.tick(90_000);
    await stalled;
    t.ok('再生開始も完了も届かず待ち切れたら全文を残す', replies().at(-1).text === result.text);
    result = { text: '最初です。残りです。' };
    const partial = human('partial-timeout');
    await clock.flush();
    const [head] = sockets[1].json.filter(m => m.t === 'seg.end').slice(-2);
    sockets[1].msg({ t: 'segstart', id: head.id });
    sockets[1].msg({ t: 'segend', id: head.id });
    const heardFirst = replies().at(-1).text === '最初です。';
    mock.timers.tick(90_000);
    await partial;
    t.ok('一文目の再生後に待ち切れたら残りも一度だけ記録する', heardFirst && replies().at(-1).text === result.text);
  } finally {
    mock.timers.reset();
    sockets[1].hold = false;
  }
  for (const status of [400, 401, 402, 403, 500, 429, 0, 'timeout', 200]) {
    const offset = failures.length;
    const spoken = audio.length;
    let attempts = 0;
    route = { endpoint: { kind: 'openrouter', authorization: async () => '', baseUrl: 'https://example.invalid' },
      fetchImpl: async () => {
        attempts++;
        if (status === 'timeout') throw new DOMException('', 'TimeoutError');
        if (!status) throw new Error();
        return new Response('data: {"error":{}}\n\ndata: [DONE]\n\n', { status });
      } };
    const count = replies().length;
    await human('retry-' + status);
    const fallback = turns.live(callId).bots[0].fallback;
    const retry = [500, 429, 0, 'timeout'].includes(status);
    t.ok('一時的な失敗だけ一度やり直し、毎回記録 ' + status, attempts === (retry ? 2 : 1)
      && failures.slice(offset).map(f => f.attempt).join() === (retry ? '1,2' : '1'));
    const keyError = [401, 402, 403].includes(status);
    t.ok('鍵のエラー以外は再試行の有無によらず定型文を読み上げて残す ' + status, !agents && replies().length === count + Number(!keyError)
      && (keyError || (audio.length > spoken && replies().at(-1).phase === 'final'
        && replies().at(-1).text === translate('channels:call.v2.bot.replyFailed'))) &&
      (keyError ? fallback?.reason === 'key' : fallback === undefined));
  }
  route = normal;
  const previous = replies().length;
  await usage.add({ callSeconds: DAILY_LIMIT_MINUTES * 60 });
  result = { text: 'Text only.' };
  const before = audio.length;
  const dailyNotices = (ws = sockets[1]) => ws.json.filter(m => m.t === 'limit' && m.reason === 'daily').length;
  await human('limited');
  t.ok('日次上限後も文字で返し、理由を通知する', replies().at(-1).text === result.text && audio.length === before
    && dailyNotices() === 1);
  await turns.run('call.bot.remove', other, { ...ref, requestId: '13', botId: bot.id });
  await turns.run('call.bot.add', other, { ...ref, requestId: '14', botId: bot.id });
  await waitFor(() => transcript.live(callId).rows.at(-1)?.text === greeting.text);
  await human('limited-again');
  t.ok('上限後に再追加しても挨拶と返事は文字だけで残る', replies().length === previous + 2 && audio.length === before
    && transcript.live(callId).rows.at(-2)?.text === greeting.text
    && turns.live(callId).bots[0].status === 'listening');
  t.ok('再追加して文字で返し続けても日次上限の通知は一度だけ', dailyNotices() === 1);
  day++;
  fail = false;
  sockets[1].msg({ t: 'spk', on: false });
  const received = sockets[1].audio.length;
  result = { text: 'Good morning.' };
  await human('next-day');
  t.ok('日付が変わると同じ通話で読み上げが戻る', replies().at(-1).text === result.text
    && sockets[1].audio.length === received + 1 && (await usage.today()).callSeconds > 0);
  await usage.add({ callSeconds: DAILY_LIMIT_MINUTES * 60 });
  await human('next-limit');
  await human('next-limit-again');
  t.ok('翌日の上限でも文字の返事は続き、追加の通知は一度だけ', replies().length === previous + 5
    && sockets[1].audio.length === received + 1 && dailyNotices() === 2);
  const late = { ...other, uid: 'c', connId: 'c' };
  await rooms.run('call.join', late, join);
  const newcomer = connect(late);
  await clock.flush();
  await human('late');
  await human('late-again');
  t.ok('上限後に参加した人だけに一度知らせ、文字で返し続ける',
    replies().length === previous + 7 && dailyNotices(newcomer) === 1 && dailyNotices() === 2);
  newcomer.close(1006);
  rooms.disconnect(late.connId);
  const returning = { ...late, connId: 'c2' };
  await rooms.run('call.join', returning, join);
  const reconnected = connect(returning);
  await clock.flush();
  await human('rejoined');
  t.ok('同じ人が別の接続で戻っても日次上限を重ねて知らせない',
    reconnected.json.some(m => m.t === 'ready') && replies().length === previous + 8
    && dailyNotices(reconnected) === 0 && dailyNotices() === 2);
  day++;
  await usage.add({ callSeconds: DAILY_LIMIT_MINUTES * 60 });
  reconnected.readyState = reconnected.CLOSING;
  await human('closing');
  reconnected.emit('close', 1006);
  rooms.disconnect(returning.connId);
  const back = { ...late, connId: 'c3' };
  await rooms.run('call.join', back, join);
  const reopened = connect(back);
  await clock.flush();
  await human('back');
  const firstNotice = dailyNotices(reopened);
  await human('back-again');
  t.ok('閉じかけの接続に送れなかった上限通知は復帰後の最初の返事で一度だけ届く',
    dailyNotices(reconnected) === 0 && firstNotice === 1 && dailyNotices(reopened) === 1
    && dailyNotices() === 3 && replies().length === previous + 11);
  await turns.run('call.bot.add', other, { ...ref, requestId: '15', botId: 'fox' });
  result = { text: '[[no-reply]]' };
  answer = Promise.withResolvers();
  const owlFirst = human('owl-first');
  await clock.flush();
  sockets[1].msg({ t: 'speech' });
  const second = human('fox-next', { text: 'Fox?' });
  sockets[1].msg({ t: 'speech' });
  const follow = human('without-name', { text: 'more' });
  answer.resolve();
  await Promise.all([owlFirst, second, follow]);
  t.ok('名指しを変えた後は最後の bot だけが続きを聞く',
    prompts.filter(p => p.prompt.endsWith('more')).map(p => p.botId).join() === 'fox');
  const promptCount = prompts.length;
  rooms.close();
  await human('ended');
  t.ok('終了後は起こさず投稿は常に0件', prompts.length === promptCount && !posts.length);
  await transcript.flush(callId);
  day++;
  prepared = false;
  preparationFails = true;
  const dmRoom = { kind: 'channel', channelId: 'dm' };
  const dm = await rooms.run('call.join', actor, { ...join, channelId: 'dm', room: dmRoom });
  const start = () => turns.start(actor, { ...ref, room: dmRoom, channelId: 'dm', callId: dm.callId }, 'start');
  await Promise.all([start(), start()]);
  const states = sent.filter(e => e.callId === dm.callId && e.signal === 'botState');
  t.ok('DM は同名でも対応した相手だけを一度追加', states.length === 1 && states[0].bots[0].botId === bot.id);
  t.ok('DM の準備失敗では挨拶を残さず応答できませんにする',
    await waitFor(() => turns.live(dm.callId).bots[0]?.reason === 'prepare') && !transcript.live(dm.callId).rows.length);
  rooms.close();
  await transcript.flush(dm.callId);

  // 最後の画面が先に切れ、返事のストリームを開いたまま通話記録を閉じる。
  const cloudVoice = createCallVoice({
    transcript, usage, sockets: new Map(), now: clock.now, getPrefs: async () => ({}),
    uiLang: () => 'en', phrases: () => ({}), reserve: clients => ({ clients, wrap: own => own, release() {} }),
    cloudClients: () => ({ stt: {}, tts: { async synthesize(_, { onChunk }) {
      onChunk(Buffer.alloc(480));
      return { audioMs: 10 };
    } } }),
  });
  turns = createTurns(cloudVoice);
  route = streamingRoute;
  const { callId: leaving } = await rooms.run('call.join', actor, { ...join, channelId: 'dm', room: dmRoom });
  await turns.start(actor, { ...ref, room: dmRoom, channelId: 'dm', callId: leaving }, 'start');
  const ws = fakeWs();
  cloudVoice.connect(ws, { ...actor, actor: { actorUid: 'owner' }, check: async () => true,
    screen: { signal: new AbortController().signal, live: () => true } });
  ws.hello({ version: 6, kind: 'call', room: dmRoom, callId: leaving, peer: actor.connId });
  await clock.flush();
  const pendingReply = turns.onHumanFinal({ callId: leaving, row: { id: 'dm-question', rev: 1, at: 10,
    phase: 'final', speaker: { kind: 'person', name: 'A', id: 'owner' }, text: 'Owl?' } });
  await clock.flush();
  sendSentence('聞こえた一文です。');
  await clock.flush();
  const dmReply = transcript.live(leaving).rows.at(-1);
  ws.close(1006);
  const finalized = transcript.live(leaving).rows.at(-1)?.phase === 'final';
  rooms.close();
  await transcript.flush(leaving);
  const saved = fakes.calls.filter(c => c.method === 'appendFinal' && c.args.callId === leaving && c.args.row.id === dmReply?.id);
  t.ok('クラウド DM の最後の退出でストリーム終了前に聞こえた一文が確定する',
    dmReply?.phase === 'partial' && finalized && saved.length === 1 && saved[0].args.row.speaker.kind === 'bot'
    && saved[0].args.row.text === '聞こえた一文です。');
  feed.close();
  await pendingReply;
  cloudVoice.close();
  route = normal;

  await usage.add({ callSeconds: DAILY_LIMIT_MINUTES * 60 });
  turns = createTurns(createCallVoice({ usage, cloudClients: () => ({}) }));
  const cloudDm = await rooms.run('call.join', actor, { ...join, channelId: 'dm', room: dmRoom });
  await turns.start(actor, { ...ref, room: dmRoom, channelId: 'dm', callId: cloudDm.callId }, 'start');
  t.ok('クラウドの DM は音声接続を待たずに参加時に日次上限を返す',
    turns.live(cloudDm.callId).bots[0]?.reason === 'daily');
  rooms.close();
  await transcript.flush(cloudDm.callId);

  // 組織クラウドのチャンネルの通話: bot は追加した人の券で読み、その人が抜ければ読まない。声は誰のものも聞く。
  day++;
  const spent = [];
  const cloudChannel = createCallVoice({
    transcript, usage, sockets: new Map(), now: clock.now, getPrefs: async () => ({}), uiLang: () => 'en',
    phrases: () => ({}), reserve: createVoiceSlot(),
    cloudClients: who => ({ stt: { transcribe: async () => ({ text: 'Owl hello' }) },
      tts: { async synthesize(_, { onChunk }) {
        spent.push(who.actorUid);
        onChunk(Buffer.alloc(480));
        return { audioMs: 10 };
      } } }),
  });
  turns = createTurns(cloudChannel);
  const channel = await rooms.run('call.join', actor, join);
  await rooms.run('call.join', other, join);
  const channelRef = { version: 6, channelId: channel.room.channelId, room: channel.room, callId: channel.callId };
  const seat = (person, uid, callRef = channelRef) => {
    const ws = fakeWs();
    cloudChannel.connect(ws, { ...person, actor: { actorUid: uid }, check: async () => true,
      screen: { signal: new AbortController().signal, live: () => true } });
    ws.hello({ version: 6, kind: 'call', room: callRef.room, callId: callRef.callId, peer: person.connId });
    return ws;
  };
  await turns.start(actor, channelRef);
  const hostSeat = seat(actor, 'host');
  const memberSeat = seat(other, 'b');
  await clock.flush();
  t.ok('組織クラウドのチャンネルでも、持ち主でない人の声を聞き取る',
    memberSeat.json[0]?.t === 'ready' && hostSeat.json[0]?.t === 'ready');
  const channelChoices = await turns.run('call.bot.list', other, channelRef);
  t.ok('組織クラウドのチャンネルの bot は声を使える（理由を返さない）',
    channelChoices.bots[0].available && !channelChoices.bots[0].reason && !(await cloudChannel.botReason(channel.room.channelId, channel.callId)));
  await turns.run('call.bot.add', other, { ...channelRef, requestId: 'c1', botId: bot.id });
  t.ok('追加した人の券で挨拶を読み、全員の席へ流す', await waitFor(() => spent.length && memberSeat.audio.length && hostSeat.audio.length
    && turns.live(channel.callId).bots[0]?.status === 'listening') && spent.every(who => who === 'b'));
  result = { text: 'Owl heard you. Second sentence.' };
  memberSeat.speak();
  await clock.flush();
  t.ok('持ち主でない人の発言を書き起こし、bot が返事を読む',
    await waitFor(() => transcript.live(channel.callId).rows.some(r => r.speaker.kind === 'person' && r.speaker.id === 'b')
      && spent.length > 1) && spent.every(who => who === 'b'));
  await waitFor(() => turns.live(channel.callId).bots[0]?.status === 'listening');
  const spentBefore = spent.length, remainingText = [];
  async function* remaining() {
    // 同じ文を含む後半もすでに届いているが、末尾のピリオドの後に空白がなく、まだ再生されない。
    yield 'First **private** sentence. Still unheard: First private sentence.';
    await clock.flush();
    memberSeat.close(1000);
    yield ' After leaving.';
  }
  await cloudChannel.speakBot({ callId: channel.callId, ownerUid: 'b', stream: remaining(),
    signal: new AbortController().signal, caption: {}, played: sentence => remainingText.push(sentence) });
  t.ok('追加者の退出後は合成せず、未再生の同じ文とその手前も重複なく文字で残す',
    spent.length === spentBefore + 1 && remainingText.join('|') === 'First private sentence.|Still unheard: First private sentence. After leaving.');
  await clock.flush();
  hostSeat.speak();
  await clock.flush();
  t.ok('追加した人が抜けたら声を止め、理由を残す（返事は文字で残る）',
    await waitFor(() => turns.live(channel.callId).bots[0]?.silent === 'owner')
    && spent.length === spentBefore + 1 && transcript.live(channel.callId).rows.some(r => r.speaker.kind === 'person' && r.speaker.id === 'owner'));
  const returned = seat(other, 'b');
  await clock.flush();
  route = streamingRoute;
  const privateReply = turns.onHumanFinal({ callId: channel.callId, row: { id: 'private-question', rev: 1, at: 10,
    phase: 'final', speaker: { kind: 'person', name: 'Host', id: 'owner' }, text: 'Owl?' } });
  await clock.flush();
  sendSentence('非公開の一文です。');
  await clock.flush();
  const partial = transcript.live(channel.callId).rows.at(-1);
  returned.close(1000);
  await rooms.run('call.leave', other, channelRef);
  const guest = { ...other, uid: 'guest', connId: 'guest' };
  await rooms.run('call.join', guest, { version: 6, guestRef: 'invite', callId: channel.callId,
    media: join.media, requestId: 'guest', intent: 'accept', ringId: 'ring' });
  feed.close();
  await privateReply;
  const finals = sent.filter(e => e.row?.id === partial.id && e.row.phase === 'final');
  t.ok('一文の再生後に追加者が退出してもメンバーには確定字幕が届く',
    partial.phase === 'partial' && partial.text === '非公開の一文です。'
    && finals.some(e => e.peer === actor.connId && e.row.text === partial.text));
  t.ok('退出直後に入ったゲストに読み終えた一文を送らない',
    !finals.some(e => e.peer === guest.connId && e.row.text));
  route = normal;
  const third = { ...actor, uid: 'c', connId: 'c' };
  const another = await rooms.run('call.join', third, { ...join, channelId: 'another', room: { kind: 'channel', channelId: 'another' } });
  const refused = seat(third, 'c', { room: another.room, callId: another.callId });
  await clock.flush();
  t.ok('別の通話は枠が埋まっていて断る', refused.json[0]?.code === 'voice-capacity');
  rooms.close();
  await transcript.flush(channel.callId);
  cloudChannel.close();
  voice.close();
  await usage.flush();
}

export default async function (t) {
  let credit;
  let changes = 0;
  const routes = createCallRoutes({
    apiKeys: { useEndpoint: async (use, tenantId) => use === 'call:reply' && { kind: 'plus', tenantId, noteCredit(date) { credit = date; } } },
    plusKeyInfo: async () => ({ limitReached: !!credit, resetAt: credit }), changed() { changes++; },
  });
  const org = await routes.route('team');
  const reset = new Date(Date.now() + 60_000).toISOString();
  org.noteLimit(reset);
  t.ok('通話の上限を支払い先ごとに記録し、設定に同じ日を返す',
    (await routes.route('team')).fallback?.resetAt === reset && routes.settings('team')?.resetAt === reset
    && !(await routes.route(null)).fallback && !(await routes.route('other')).fallback);
  const personal = await routes.route(null);
  personal.noteLimit(reset);
  t.ok('個人の上限はキー管理の判定を共有する', credit === reset && (await routes.route(null)).fallback?.resetAt === reset);
  credit = null;
  t.ok('個人の枠が増えれば月の途中でも復帰', !(await routes.route(null)).fallback && !routes.settings(null));
  personal.modelAvailable(false);
  const retry = await routes.route(null);
  t.ok('モデルが停止中でも次の発言で再試行する', !retry.fallback && retry.displayFallback?.reason === 'key'
    && routes.settings(null)?.reason === 'key');
  retry.modelAvailable(true);
  t.ok('モデルが戻れば設定の理由が消える', !routes.settings(null));
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  try {
    credit = new Date(Date.now() + 1000).toISOString();
    const before = changes;
    await routes.route(null);
    await routes.route(null);
    mock.timers.tick(999);
    const pending = changes === before;
    mock.timers.tick(1);
    t.ok('個人の枠が戻る時刻に一度だけ通話の表示を更新する', pending && changes === before + 1 && !(await routes.route(null)).fallback);
  } finally {
    mock.timers.reset();
  }
  for (const kind of ['openrouter', 'plus']) {
    const endpoint = { kind, baseUrl: 'https://example.invalid', authorization: async () => '' };
    const signal = new AbortController().signal;
    const stream = await callReply({ endpoint, signal, prompt: 'Hi', fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      t.ok(kind + ' の送信先・学習利用の制限・上限', url.endsWith(kind === 'plus' ? '/v1/call/reply' : '/v1/chat/completions') && body.stream
        && body.max_tokens === 768 && body.model === 'deepseek/deepseek-v4.1-flash-1214'
        && body.reasoning.effort === 'none' && body.reasoning.exclude === true
        && Object.keys(body.provider).sort().join() === 'allow_fallbacks,data_collection,order'
        && body.provider.order.join() === 'fireworks,baseten'
        && body.provider.allow_fallbacks === true && body.provider.data_collection === 'deny'
        && !('purpose' in body));
      const data = ['はい。', '次です。'].map(content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] })).join('\n\n');
      return new Response(data + '\n\ndata: [DONE]\n\n');
    } });
    t.ok(kind + ' の返事を順に取り出す', (await Array.fromAsync(stream)).join('|') === 'はい。|次です。');
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'call-voice-'));
  try { await testCallBots(t, dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
  await testSecretContext(t);
  await testTranscript(t);
}
