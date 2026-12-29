// 通話モードをサーバー越しに（偽の OpenRouter・Pleiad Agent）: キーは人だけが入れ、画面へもログへも返さない・/voice-ws の認可・声から返事の読み上げまでの一巡・設定と使用量。
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createVoiceHost } from '../../core/voice/host.mjs';
import { i18n } from '../../core/i18n.mjs';
import { createCallBots } from '../../core/bots/call-turn.mjs';
import { createCallRoomsV2 } from '../../core/call/room.mjs';
import { createCallAdmission } from '../../core/call/admission.mjs';
import { createCallTranscript } from '../../core/call/transcript.mjs';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';
import { cloudChatAllowed } from '../../core/voice/access.mjs';
import { createVoiceScreens } from '../../core/remote/browser-workspace.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { fakeCallRoute, startFakeOpenRouter, toneFrame } from '../lib/fake-openrouter.mjs';
import { BINARY_AUDIO } from '../../core/voice/session.mjs';
import { voiceAllowed } from '../../core/voice/access.mjs';
import { BROWSER_SCOPE_HEADER } from '../../core/remote/browser-workspace.mjs';

export const name = 'server-voice';
export const title = '通話モードをサーバー越しに: キーは human-only・画面とログへ返さない・/voice-ws の認可（トークン・中継は断る）・声 → 確定 → 返事の読み上げ・設定の検査と上限の承認・使用量';

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(10); } return fn(); }

/** /voice-ws へつなぐ。受けた JSON・バイナリを溜める */
async function voiceSocket({ port, token, headers = {}, query = '' }) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/voice-ws?token=${token}${query}`, { headers });
  const json = [], audio = [];
  ws.on('message', (data, isBinary) => { if (isBinary) audio.push(Buffer.from(data)); else json.push(JSON.parse(data.toString())); });
  const closed = new Promise((res) => ws.on('close', (code) => res(code)));
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); ws.once('unexpected-response', (_req, r) => rej(Object.assign(new Error(`HTTP ${r.statusCode}`), { status: r.statusCode }))); });
  return { ws, json, audio, closed, send: (o) => ws.send(JSON.stringify(o)), frames(voiced, n) { for (let i = 0; i < n; i++) ws.send(toneFrame(voiced)); } };
}

async function cloudCalls(t, dataDir, creditTest = false) {
  let requests = 0, speech = false, prefs = {};
  const voices = [];   // Plus へ送った合成の要求の声
  const tickets = [], rows = [];
  const room = { kind: 'channel', channelId: 'dm' };
  const actor = { uid: 'u', workspaceId: 'org', authenticated: true, connId: 'screen', name: 'Member' };
  const channels = { get: async ({ channelId }) => channelId === 'general'
    ? { id: channelId, kind: 'channel', workspaceId: 'org', people: [{ uid: 'u' }, { uid: 'm' }], members: ['bot'] }
    : { id: channelId, kind: 'dm', workspaceId: 'org', botId: 'bot' } };
  const bot = { id: 'bot', name: 'Bot', workspaceId: 'org', dmChannelId: 'dm' };
  const bots = { get: async () => bot, list: async () => [bot] };
  const fakes = createCallFakes();
  const rooms = createCallRoomsV2({ ...fakes, canRead: createCallAdmission({ channels, ownerUid: () => 'u' }),
    onSeats: (...args) => transcript.onSeats(...args) });
  const transcript = createCallTranscript({ ...fakes, voiceSeat: rooms.voiceSeat, publishTranscription: rooms.publishTranscription,
    onHumanFinal: event => { rows.push(event.row); return turns.onHumanFinal(event); } });
  const plus = {
    cloud: true, tenantId: 'org', url: new URL('https://plus.invalid'),
    authorization: async (_, __, who) => { tickets.push(who); return { key: 'fixture', headers: {} }; },
  };
  let prepared = 0, generated = 0, allowed = true, hold;
  const generate = async () => {
    generated++;
    await hold?.promise;
    return { samples: new Float32Array(4410).fill(0.2), sampleRate: 44100 };
  };
  generate.prepare = async () => { prepared++; };
  const host = createVoiceHost({ dataDir, env: { PLEIAD_VOICE_MODEL: 'off' },
    callTranscript: transcript, cloud: creditTest ? () => plus : null,
    fetch: async (_url, options) => {
      requests++;
      voices.push(JSON.parse(options.body).voice);
      if (speech) return new Response(new Uint8Array(4800).fill(12), { headers: { 'content-type': 'audio/pcm' } });
      return Response.json({ error: { code: 'credit_exhausted' } }, { status: 429 });
    }, getPrefs: async () => prefs,
    uiLang: () => 'ja', t: key => key, resolveThread: async () => null,
    clients: { generate, stt: { transcribe: async () => ({ text: 'hello' }), begin: ({ onStatus }) => onStatus({ status: 'ready' }) } } });
  const turns = createCallBots({ t: i18n.getFixedT('ja'), rooms, transcript, channels, bots, voice: host.callVoice,
    replyRoute: () => fakeCallRoute(() => 'こんにちは。'),
    host: { botEnablement: { allowed: () => true } },
  });
  const screens = createVoiceScreens();
  const runtime = { uid: 'u', tenantId: 'org', generation: 1 };
  const scope = { deviceKind: 'browser', workspaceKind: 'organization', hostKind: 'cloud',
    tenantId: 'org', uid: 'u', cloudGeneration: 1 };
  const ws = Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1 });
  const screen = screens.open(scope, ws);
  t.ok('同一人物でも別の中継接続の画面は使えない', !screens.get({ ...scope }));
  // 持ち主でないメンバー（owner:false。別の uid）と、同じ組織だがチャンネルに入っていない人
  const memberScope = { deviceKind: 'browser', workspaceKind: 'organization', hostKind: 'cloud', owner: false,
    tenantId: 'org', uid: 'm', cloudGeneration: 1, workspaceRole: 'member' };
  const memberActor = { uid: 'm', workspaceId: 'org', authenticated: true, connId: 'member-screen', name: 'Member M' };
  const outsider = { ...memberActor, uid: 'x', connId: 'outsider-screen', name: 'Outsider' };
  const memberWs = Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1 });
  const memberScreen = screens.open(memberScope, memberWs);
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => {
    const call = req.url.includes('mode=call');
    const who = req.url.includes('who=x') ? outsider : req.url.includes('who=m') ? memberActor : actor;
    const asMember = who !== actor;
    const whoScope = asMember ? memberScope : scope;
    return host.upgrade(req, socket, head, {
      ...(call && { ...who, call: true }),
      screen: asMember ? memberScreen : screen, actor: { actorUid: whoScope.uid },
      check: async id => cloudChatAllowed(whoScope, runtime, false, () => true, call) &&
        allowed && (call || [null, 'chat', 'new'].includes(id)),
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const connect = async (sessionId, kind = 'chat') => {
    const c = await voiceSocket({ port: server.address().port, token: 'fixture' });
    c.send({ t: 'hello', target: { kind, sessionId } });
    await waitFor(() => c.json.length);
    return c;
  };
  const reply = sessionId => {
    host.onEvent({ type: 'text.delta', sessionId, text: '読み上げの試験です。' });
    host.onEvent({ type: 'text.end', sessionId });
  };
  const silent = c => !c.audio.length && !c.json.some(m => m.t === 'seg' || m.t === 'turn.end');
  try {
    if (creditTest) {
      scope.workspaceRole = 'member';
      const call = await connect('chat');
      reply('chat');
      const notified = await waitFor(() => call.json.some(m => m.t === 'error' && m.code === 'cloud-voice-credit' && !m.fatal));
      host.onEvent({ type: 'turnEnd', sessionId: 'chat' });
      reply('chat');
      host.onEvent({ type: 'turnEnd', sessionId: 'chat' });
      const finished = await waitFor(() => call.json.filter(m => m.t === 'turn.end').length === 2);
      t.ok('クラウドは手元の合成器を準備せず、残高不足でこの通話の読み上げだけ止める',
        call.json[0]?.ttsModel === 'qwen/qwen3-tts-1.7b' && !prepared && !generated && notified &&
        finished && requests === 1 && call.json.some(m => m.t === 'cancel') && call.ws.readyState === WebSocket.OPEN);
      call.ws.close();
      await call.closed;

      const { callId } = await rooms.run('call.join', actor, { ...fixtures.requests['call.join'], room, channelId: 'dm' });
      await turns.start(actor, { version: 6, room, channelId: 'dm', callId });
      const dm = async (targetRoom = room, peer = actor.connId) => {
        const c = await voiceSocket({ port: server.address().port, token: 'fixture', query: '&mode=call' });
        c.send({ t: 'hello', target: { version: 6, kind: 'call', room: targetRoom, callId, peer } });
        await waitFor(() => c.json.length);
        return c;
      };
      for (const diff of [{ cloudGeneration: 0 }, { tenantId: 'wrong' }, { workspaceRole: 'guest' }]) {
        const original = { ...scope };
        Object.assign(scope, diff);
        t.ok('組織クラウドの DM で署名の不一致を拒否 ' + Object.keys(diff)[0], (await dm()).json[0]?.code === 'voice-target');
        Object.assign(scope, original);
      }
      const denied = await dm({ kind: 'thread', channelId: 'dm', threadId: 'other' });
      const other = await dm({ ...room, channelId: 'other' });
      allowed = false;
      const hidden = await dm();
      allowed = true;
      t.ok('入っていない部屋・別の DM は席で拒否し、書けない会話は認可で拒否',
        [denied, other].every(c => c.json[0]?.code === 'CALL_NOT_JOINED') && hidden.json[0]?.code === 'voice-target');
      t.ok('別の席での接続は拒否', (await dm(room, 'other')).json[0]?.code === 'CALL_NOT_JOINED');
      const chat = await connect('chat');
      t.ok('チャット使用中は DM を拒否', (await dm()).json[0]?.code === 'voice-capacity');
      chat.ws.close();
      await chat.closed;
      speech = true;
      const member = await dm();
      t.ok('一般メンバーの DM 通話中はチャットを拒否', member.json[0]?.t === 'ready' &&
        (await connect('chat')).json[0]?.code === 'voice-capacity');
      const speak = () => {
        member.frames(true, 8);
        member.send({ t: 'mute', on: true });
        member.send({ t: 'mute', on: false });
      };
      const synthesized = await waitFor(() => member.audio.length && member.json.some(m => m.t === 'seg.end'));
      t.ok('挨拶は再生が終わるまで記録しない', synthesized && !transcript.live(callId).rows.length);
      for (const { id } of member.json.filter(m => m.t === 'seg.end')) {
        member.send({ t: 'segstart', id });
        member.send({ t: 'segend', id });
      }
      const heard = await waitFor(() => transcript.live(callId).rows.length);
      const greeting = transcript.live(callId).rows[0];
      t.ok('通話者の券で Plus が最初の挨拶を合成する', heard && greeting?.speaker.kind === 'bot' && greeting.text.includes(bot.name)
        && tickets.length === 2 &&
        tickets.at(-1).actorUid === 'u' && tickets.at(-1).purpose === 'voice' && !generated);
      t.ok('声を選んでいなければ ono_anna で読む', voices.length > 0 && voices.every(voice => voice === 'ono_anna'), voices.join());
      speech = false;
      speak();
      await waitFor(() => member.json.some(m => m.code === 'cloud-voice-credit'));
      const edit = action => turns.run('call.bot.' + action, actor, {
        version: 6, room, channelId: 'dm', callId, requestId: action, botId: bot.id,
      });
      await edit('remove');
      await edit('add');
      t.ok('残高不足でも再追加した bot が聞き取れる', await waitFor(() => turns.live(callId).bots[0]?.status === 'listening'));
      speak();
      const replies = () => transcript.live(callId).rows.filter(row => row.speaker.kind === 'bot');
      t.ok('残高不足の通知は一度だけで、聞き取りと文字の応答は続く', await waitFor(() => replies().length === 4 && replies().at(-1).text === 'こんにちは。') &&
        rows.length === 2 && requests === 3 &&
        member.json.filter(m => m.code === 'cloud-voice-credit' && !m.fatal).length === 1);
      ws.emit('close');
      await member.closed;
      turns.end(callId);
      rooms.disconnect(actor.connId);

      // チャンネルの通話: 持ち主でないメンバーが bot を入れ、その人の券で読む。声は誰のものも聞く。
      const channelRoom = { kind: 'channel', channelId: 'general' };
      const general = await rooms.run('call.join', memberActor, { ...fixtures.requests['call.join'], room: channelRoom, channelId: 'general' });
      const generalRef = { version: 6, room: channelRoom, channelId: 'general', callId: general.callId };
      await turns.start(memberActor, generalRef);
      const channelCall = async (who, query) => {
        const c = await voiceSocket({ port: server.address().port, token: 'fixture', query: '&mode=call&who=' + query });
        c.send({ t: 'hello', target: { version: 6, kind: 'call', room: channelRoom, callId: general.callId, peer: who.connId } });
        await waitFor(() => c.json.length);
        return c;
      };
      const stranger = await channelCall(outsider, 'x');
      t.ok('チャンネルに入っていない人の声は断る', stranger.json[0]?.code === 'CALL_NOT_JOINED');
      speech = true;
      prefs = { voice: { cloudVoice: 'sohee', ttsVoice: 'F2' } };
      const voicesBefore = voices.length;
      const ticketsBefore = tickets.length;
      const memberCall = await channelCall(memberActor, 'm');
      t.ok('持ち主でないメンバーの声を組織クラウドでも受ける', memberCall.json[0]?.t === 'ready');
      const picked = await turns.run('call.bot.list', memberActor, generalRef);
      t.ok('チャンネルの通話でも bot の声を使える', picked.bots[0]?.available && !picked.bots[0].reason);
      await turns.run('call.bot.add', memberActor, { ...generalRef, requestId: 'add', botId: bot.id });
      t.ok('チャンネルの bot は追加した人の券で Plus が読む',
        await waitFor(() => memberCall.audio.length && memberCall.json.some(m => m.t === 'seg.end')) &&
        tickets.length > ticketsBefore && tickets.slice(ticketsBefore).every(who => who.actorUid === 'm' && who.purpose === 'voice'));
      t.ok('設定で替えた声が次の読み上げから効く', voices.length > voicesBefore && voices.slice(voicesBefore).every(voice => voice === 'sohee'), voices.join());
      t.ok('クラウドの通話の状態は、声の候補を分ける印を持つ', (await host.status()).tts.cloud === true);
      memberCall.frames(true, 8);
      memberCall.send({ t: 'mute', on: true });
      t.ok('持ち主でないメンバーの発言を書き起こす',
        await waitFor(() => transcript.live(general.callId).rows.some(row => row.speaker.kind === 'person' && row.speaker.id === 'm')));
      memberCall.ws.close();
      turns.end(general.callId);
      rooms.disconnect(memberActor.connId);
      memberWs.emit('close');
      return;
    }
    for (const role of ['owner', 'admin', 'member']) {
      scope.workspaceRole = role;
      const existing = await connect('chat');
      t.ok(role + ' の既存チャット', existing.json[0]?.t === 'ready');
      existing.ws.close();
      await existing.closed;
      screen.created('new');
      const fresh = await connect(null);
      reply('new');
      reply('hidden');
      await sleep(15);
      t.ok(role + ' の新規は結び付け前に読まない', fresh.json[0]?.t === 'ready' && silent(fresh));
      screen.sent('new');
      fresh.send({ t: 'target', target: { kind: 'chat', sessionId: 'new' } });
      t.ok(role + ' の初回送信後に直近の返事を読む', await waitFor(() => fresh.audio.length));
      fresh.send({ t: 'target', target: { kind: 'chat', sessionId: 'chat' } });
      await fresh.closed;
      t.ok('会話の変更は終了', fresh.json.at(-1).code === 'voice-target');
    }
    const before = generated;
    for (const [id, kind] of [['hidden', 'chat'], ['fake', 'chat'], ['chat', 'thread']]) {
      const refused = await connect(id, kind);
      await refused.closed;
      t.ok('拒否した宛先には直近の返事も音声も届かない ' + id, silent(refused) &&
        refused.json[0]?.code === 'voice-target' && generated === before);
    }
    const count = prepared;
    const pair = await Promise.all([connect('chat'), connect('chat')]);
    const active = pair.find(c => c.json[0]?.t === 'ready');
    t.ok('同時開始は準備するのも 1 本、もう一方には終了理由を返す', prepared === count + 1 && active &&
      pair.some(c => c.json[0]?.code === 'voice-capacity' && c.json[0].fatal === true));
    hold = Promise.withResolvers();
    reply('chat');
    await waitFor(() => generated > before);
    allowed = false;
    reply('chat');
    await active.closed;
    allowed = true;
    const busy = await connect('chat');
    t.ok('取り消し後も推論が終わるまで次を断る', busy.json[0]?.code === 'voice-capacity');
    hold.resolve();
    await sleep(20);
    const next = await connect('chat');
    t.ok('古い推論の音を送らず、終了後に再開', !active.audio.length && next.json[0]?.t === 'ready');
    allowed = false;
    reply('chat');
    await next.closed;
    t.ok('権限喪失後は合成も配信もしない', silent(next) && generated === before + 1);
    allowed = true;
    const last = await connect(null);
    ws.emit('close');
    await last.closed;
    t.ok('画面終了で音声も終了', !screens.get(scope) && silent(last));
  } finally {
    hold?.resolve();
    ws.emit('close');
    await host.close();
    server.close();
  }
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-voice-')));
  const reply = '署名の鍵は、リポジトリの Secrets にあります。\n\n```\ngh secret set SIGNING_KEY\n```\n';
  const api = await startFakeOpenRouter({ transcripts: [`steps:${JSON.stringify({ steps: [{ text: reply }] })}`] });
  const dataDir = path.join(scratch, 'data');
  const script = path.join(scratch, 'reply.json');
  await fs.writeFile(script, JSON.stringify({ when: '署名の鍵はどこにありますか', steps: [{ text: reply }] }));
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake,pleiad-agent', PLEIAD_FAKE_VOICE_REPLY: script,
    PLEIAD_VOICE_API: api.url }, dataDir, timeoutMs: 60_000 });
  const c = await open({ port: server.port, token: server.token });
  const log = () => server.tail(400);
  try {
    await cloudCalls(t, path.join(scratch, 'cloud'));
    await cloudCalls(t, path.join(scratch, 'credit'), true);
    // ---- ホストが対応していることと、キー
    t.ok('ready: この PC の画面には voice: 1（通話に対応）を伝える', c.ready.voice === 1);
    const s0 = await c.cmd('invoke', { op: 'voice.status' });
    t.ok('voice.status: キー・料金の欄なし・今日の使用は 0・設定は既定（キーそのものの欄は無い）', Object.keys(s0).sort().join() === 'active,settings,stt,today,tts' && !s0.tts.supported && !s0.stt.supported && s0.stt.activeModel === s0.settings.sttModel && s0.tts.activeModel === s0.settings.ttsModel && s0.today.callSeconds === 0 && s0.settings.ttsVoice === 'M2' && s0.active === 0 && !JSON.stringify(s0).includes('key"'));


    // ---- 設定（settings.set の voice）
    const denied = await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { ttsModel: 'local/qwen3-tts-1.7b-q8_0' } } }).catch(e => e);
    t.ok('非対応ホストでは Qwen の新規選択を拒否する', denied.code === 'INVALID');
    const set1 = await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { ttsVoice: 'F1' } } });
    t.ok('settings.set voice: 渡した欄だけ重ねて保存する（人は承認なし）', set1.changed === true && set1.value.ttsVoice === 'F1' && set1.value.sttModel === 'cohere/transcribe-2-nano' && !('sttFallbackModel' in set1.value) && !('maxCallMinutes' in set1.value));
    const invalid = await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { maxCallMinutes: 0 } } }).catch((e) => e);
    t.ok('settings.set voice: 範囲外・形の違う値・知らない欄は INVALID', invalid.code === 'INVALID' && (await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { surprise: 1 } } }).catch((e) => e)).code === 'INVALID');
    t.ok('settings.set voice: key を含めようとしても受けない（キーは human-only の別の口）', (await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { apiKey: KEY } } }).catch((e) => e)).code === 'INVALID');
    const reset = await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { ttsVoice: null } } });
    t.ok('settings.set voice: null の欄は既定に戻す', reset.value.ttsVoice === 'M2');

    // ---- /voice-ws の認可
    for (const query of ['&mode=bad', '&mode=', '&mode=call&mode=notes', '&mode=call&mode=call']) {
      const bad = await voiceSocket({ port: server.port, token: server.token, query }).catch(e => e);
      t.ok('未知・重複モードは拒否 ' + query, bad.status === 403);
    }
    const noToken = await voiceSocket({ port: server.port, token: 'wrong' }).catch((e) => e);
    t.ok('/voice-ws: トークンが違えば 401', noToken.status === 401, String(noToken.message));
    const relayed = await voiceSocket({ port: server.port, token: server.token, headers: { 'x-forwarded-for': '10.0.0.5' } }).catch((e) => e);
    t.ok('/voice-ws: 中継越しでも端末の印（x-pleiad-device）が無い・登録に無い接続は 403。画面の /ws と同じ線引き', relayed.status === 403, String(relayed.message));
    const stranger = await voiceSocket({ port: server.port, token: server.token, headers: { 'x-forwarded-for': '10.0.0.5', 'x-pleiad-device': 'no-such-device' } }).catch((e) => e);
    t.ok('/voice-ws: 登録に無い端末の名乗りも 403', stranger.status === 403, String(stranger.message));
    const noScope = await voiceSocket({ port: server.port, token: server.token, headers: { [BROWSER_SCOPE_HEADER]: 'not-a-handle' } }).catch((e) => e);
    t.ok('/voice-ws: ブラウザー範囲の札が無効・使用済みなら、この PC からでも 403（札が先）', noScope.status === 403, String(noScope.message));
    // ノートテイカー（?mode=notes）の入口は通話より狭い: この PC の窓とペアリング済みの端末だけ。ブラウザー範囲の接続は 403（クラウドの PC で払い先があいまいになるため）
    const notesLocal = await voiceSocket({ port: server.port, token: server.token, query: '&mode=notes' }).catch((e) => e);
    t.ok('/voice-ws?mode=notes: この PC の窓は入れる（要約だけの hello に ready が返る）', notesLocal.ws && (notesLocal.send({ t: 'hello', transcribe: false }), await waitFor(() => notesLocal.json.some((m) => m.t === 'ready'))), String(notesLocal.message));
    notesLocal.send({ t: 'summarize', id: 'auto', choice: { backend: 'pleiad-agent' }, input: { durationMs: 72_000, rows: [{ id: 'line', at: 0, text: '金曜に公開' }] } });
    await waitFor(() => notesLocal.json.some(m => m.id === 'auto'));
    const auto = notesLocal.json.find(m => m.id === 'auto');
    t.ok('PC は登録済みのエージェントで要約し、モデルと根拠を返す', Boolean(auto?.summary?.model)
      && auto.summary.agent === 'Fake (test)' && auto.summary.sections.flatMap(s => s.items)[0]?.cites[0] === 'line', JSON.stringify(auto));
    notesLocal.ws?.close();
    const notesBadToken = await voiceSocket({ port: server.port, token: 'wrong', query: '&mode=notes' }).catch((e) => e);
    t.ok('/voice-ws?mode=notes: トークンが違えば 401', notesBadToken.status === 401, String(notesBadToken.message));
    const notesRelayed = await voiceSocket({ port: server.port, token: server.token, headers: { 'x-forwarded-for': '10.0.0.5' }, query: '&mode=notes' }).catch((e) => e);
    t.ok('/voice-ws?mode=notes: 端末の印が無い中継越しは 403', notesRelayed.status === 403, String(notesRelayed.message));
    const notesStranger = await voiceSocket({ port: server.port, token: server.token, headers: { 'x-forwarded-for': '10.0.0.5', 'x-pleiad-device': 'no-such-device' }, query: '&mode=notes' }).catch((e) => e);
    t.ok('/voice-ws?mode=notes: 登録に無い端末の名乗りも 403', notesStranger.status === 403, String(notesStranger.message));
    const notesScope = await voiceSocket({ port: server.port, token: server.token, headers: { [BROWSER_SCOPE_HEADER]: 'not-a-handle' }, query: '&mode=notes' }).catch((e) => e);
    t.ok('/voice-ws?mode=notes: ブラウザー範囲の札が無効なら、この PC からでも 403', notesScope.status === 403, String(notesScope.message));
    // 通話を受ける接続の線引き（/ws の ready.voice と /voice-ws が同じ判定）
    t.ok('voiceAllowed: この PC の画面・中継越しのペアリング済み端末・範囲 remote のブラウザーは通話できる',
      voiceAllowed({ local: true }) && voiceAllowed({ via: { id: 'd1' } }) && voiceAllowed({ browserLevel: 'remote' }));
    t.ok('voiceAllowed: 範囲 conversation のブラウザー・素性の分からない接続は通話できない（ローカル扱いの接続でもブラウザー範囲があれば範囲が優先）',
      !voiceAllowed({ browserLevel: 'conversation' }) && !voiceAllowed({}) && !voiceAllowed({ via: null, local: false }) && !voiceAllowed({ local: true, browserLevel: 'conversation' }));

    // ---- 声 → 確定 → 返事の読み上げ
    const voice = await voiceSocket({ port: server.port, token: server.token });
    voice.send({ t: 'hello', target: { kind: 'chat', sessionId: null } });
    await waitFor(() => voice.json.some((m) => m.t === 'ready'));
    const ready = voice.json.find((m) => m.t === 'ready');
    t.ok('ready: 既定のモデルと再生レート 24000 を返す（キーは返さない）', ready?.sttModel === 'cohere-transcribe-2-nano-int4-v2' && ready.ttsModel === 'supertone/supertonic-3' && ready.rate === 24000 && !JSON.stringify(ready).includes(KEY));
    t.ok('voice.status: 通話中は active が 1', (await c.cmd('invoke', { op: 'voice.status' })).active === 1);

    voice.frames(false, 3); voice.frames(true, 8); voice.frames(false, 8);
    await waitFor(() => voice.json.some((m) => m.t === 'final'));
    const final = voice.json.find((m) => m.t === 'final');
    t.ok('声（正弦波のフレーム）→ final。声の終わり→確定の遅れも付く', final?.text === '署名の鍵はどこにありますか' && Number.isFinite(final.speechEndToFinalMs));
    t.ok('聞き取りは PC の中で読む。偽の OpenRouter へは音を送らない', api.records.stt.length === 0);

    // 画面（クライアント）の役: 確定した発言を、いまの送信の経路で会話へ送る → 返事がホストで読み上げられる
    const { sessionId: session } = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });
    voice.send({ t: 'target', target: { kind: 'chat', sessionId: session } });
    await c.cmd('runTurn', { sessionId: session, prompt: final.text, messageId: 'voice-m1' });
    await waitFor(() => voice.json.filter((m) => m.t === 'seg.end').length >= 2, 15000);
    const segs = voice.json.filter((m) => m.t === 'seg');
    t.ok('返事: 本文の文だけを読み、コードは読まずに言い添えの文（skip: code）', segs.map((s) => s.text).join('|') === '署名の鍵は、リポジトリの Secrets にあります。|コードは画面に出しました' && segs.at(-1).skip === 'code', JSON.stringify(segs.map((s) => s.text)));
    const audio = voice.audio.filter((b) => b[0] === BINARY_AUDIO);
    t.ok('音: [1][文の id][PCM] のバイナリ。どの文にも届く。受け側で奇数バイトに割れていない', audio.length >= 2 && audio.every((b) => (b.length - 5) % 2 === 0) && new Set(audio.map((b) => b.readUInt32LE(1))).size === 2);
    t.ok('初回の進み具合が届く', voice.json.some(m => m.t === 'tts-status' && m.status === 'downloading' && m.percent === 20));
    t.ok('手元の合成器に話者番号を渡す。キーとコードは渡さない', api.records.tts.length === 2 && api.records.tts.every(r => r.voice === 6 && !r.auth)
      && !api.records.tts.some((r) => /gh secret/.test(r.input)));
    await waitFor(() => voice.json.some((m) => m.t === 'turn.end'));
    t.ok('ターンの終わり: turn.end（読んだ文があった）', voice.json.find((m) => m.t === 'turn.end')?.spoke === true);
    const lat = voice.json.find((m) => m.t === 'lat');
    t.ok('遅延の内訳: 確定 → 最初の音までを測れる', lat && Number.isFinite(lat.finalToFirstAudioMs) && lat.finalToFirstAudioMs >= 0 && Number.isFinite(lat.speechEndToFinalMs), JSON.stringify(lat));
    t.ok('サーバーのログに遅延の行（voice.latency・voice.final）が出る。本文もキーも含まない', /voice\.latency/.test(log()) && /voice\.final/.test(log()) && !log().includes(KEY) && !log().includes('署名の鍵は'), log().slice(-300));

    voice.ws.close();
    await voice.closed;
    await sleep(300);
    const after = await c.cmd('invoke', { op: 'voice.status' });
    t.ok('終えたら active は 0。字数は計上しない', after.active === 0 && !('sttSeconds' in after.today) && !('ttsChars' in after.today), JSON.stringify(after.today));

    // ---- 削除
    const nokey = await voiceSocket({ port: server.port, token: server.token });
    nokey.send({ t: 'hello', target: { kind: 'chat', sessionId: null } });
    await waitFor(() => nokey.json.some(m => m.t === 'ready'));
    t.ok('キーなしで通話できる', !nokey.json.some(m => m.t === 'error'));
    nokey.ws.close();

    // ---- キーはログにも出ない
    t.ok('キーはサーバーのログにも出ない', !log().includes(KEY) && !log().includes('sk-or'));
  } finally {
    c.close();
    await server.stop();
    await api.close();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
