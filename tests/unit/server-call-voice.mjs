import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { startFakeOpenRouter, toneFrame } from '../lib/fake-openrouter.mjs';

export const name = 'server-call-voice';
export const title = 'サーバーで旧通話の拒否、音声の認可、bot の参加・応答、投稿と分けた通話記録を確かめる';

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
// wait: 偽の OpenRouter・fake の bot の非同期の結果を待つ（出来事の口が無いので、条件を短い間隔で見る）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(20); } return fn(); }

async function voiceSocket({ port, token, headers = {} }) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/voice-ws?token=${token}&mode=call`, { headers });
  const json = [], audio = [];
  ws.on('message', (data, isBinary) => { if (isBinary) audio.push(Buffer.from(data)); else json.push(JSON.parse(data.toString())); });
  const closed = new Promise((res) => ws.on('close', (code) => res(code)));
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); ws.once('unexpected-response', (_req, r) => rej(Object.assign(new Error(`HTTP ${r.statusCode}`), { status: r.statusCode }))); });
  return { ws, json, audio, closed, send: (o) => ws.send(JSON.stringify(o)), frames(voiced, n) { for (let i = 0; i < n; i++) ws.send(toneFrame(voiced)); } };
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-call-voice-')));
  let spoken = 'echo:了解です';
  const api = await startFakeOpenRouter({ transcripts: () => spoken });
  // 聞き取りの偽の子（tests/lib/fake-stt-runner.mjs）が返す文字は、このファイルの中身
  const replyFile = path.join(scratch, 'stt-reply.txt');
  await fs.writeFile(replyFile, spoken);
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_VOICE_API: api.url, PLEIAD_OPENROUTER_API: api.url, PLEIAD_LOCALE: 'ja', PLEIAD_STT_REPLY_FILE: replyFile }, dataDir: path.join(scratch, 'data'), timeoutMs: 60_000 });
  const a = await open({ port: server.port, token: server.token });
  const b = await open({ port: server.port, token: server.token });
  const sockets = [];
  try {
    await a.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    const key = await a.cmd('setApiKey', { provider: 'openrouter', key: KEY });
    await a.cmd('setApiKeyUse', { use: 'call:reply', id: key.id });
    const owl = await a.cmd('invoke', { op: 'bots.create', args: { name: 'Owl', icon: '🦉', backend: 'fake', persona: '短く答える' } });
    const ch = await a.cmd('invoke', { op: 'channels.create', args: { name: 'standup', purpose: '朝会', members: [owl.id] } });
    const read = async (threadId) => (await a.cmd('invoke', { op: 'channels.read', args: { channelId: ch.id, ...(threadId ? { threadId } : {}) } })).posts ?? [];

    // ---- 認可: 画面の /voice-ws と同じ線引き。部屋に入っていない席は受けない
    const relayed = await voiceSocket({ port: server.port, token: server.token, headers: { 'x-forwarded-for': '10.0.0.5' } }).catch((e) => e);
    t.ok('/voice-ws?mode=call: 端末の印の無い中継越しは 403（通話の口と同じ線引き）', relayed.status === 403, String(relayed.message));
    const early = await voiceSocket({ port: server.port, token: server.token });
    sockets.push(early);
    early.send({ t: 'hello', target: { kind: 'call', channelId: ch.id, peer: 'not-joined' } });
    t.ok('/voice-ws?mode=call: 旧形式のhello は CALL_UPDATE_REQUIRED で閉じる',
      await waitFor(() => early.json.some((m) => m.t === 'error' && m.code === 'CALL_UPDATE_REQUIRED' && m.fatal)) && (await early.closed) === 1000);
    const request = (op, args) => a.cmd('invoke', { op: 'call.' + op, args: { version: 5, ...args } });
    const room = { kind: 'channel', channelId: ch.id };
    const media = { audio: true, camera: false, screen: false };
    const joined = await request('join', { channelId: ch.id, room, media, intent: 'start', requestId: 'start' });
    const ref = { channelId: ch.id, room, callId: joined.callId };
    t.ok('新方式の開始行と席を同じ接続で確認', joined.chat.threadId && (await request('rooms')).rooms.some(r => r.joined && r.callId === joined.callId));
    t.ok('参加者が bot を選べる', (await request('bot.list', ref)).bots.some(bot => bot.botId === owl.id));
    const botRef = { ...ref, botId: owl.id };
    t.ok('選んだ bot が通話に加わる', (await request('bot.add', { ...botRef, requestId: 'add' })).bots[0]?.botId === owl.id);
    const voice = await voiceSocket({ port: server.port, token: server.token });
    sockets.push(voice);
    voice.send({ t: 'hello', target: { version: 5, kind: 'call', peer: joined.self, room, callId: joined.callId } });
    t.ok('新方式の音声も同じ接続先で受ける', await waitFor(() => voice.json.some(m => m.t === 'ready')));
    const segments = () => voice.json.filter(m => m.t === 'seg.end');
    function play({ id }) {
      voice.send({ t: 'segstart', id });
      voice.send({ t: 'segend', id });
    }
    await waitFor(() => segments().length);
    segments().forEach(play);
    const greeting = segments().length;
    t.ok('音声接続後、人が話す前に挨拶する', await waitFor(async () =>
      (await request('snapshot', { ...ref, afterSeq: 0 })).rows.some(row => row.speaker.kind === 'bot' && row.text.includes('Owl')), 5000));
    voice.frames(false, 3); voice.frames(true, 8); voice.frames(false, 16);
    t.ok('確定した発話が在席者の状態に届く', await waitFor(async () =>
      (await request('snapshot', { ...ref, afterSeq: 0 })).rows.some(row => row.phase === 'final')));
    t.ok('音声の再生前は挨拶だけが残る', await waitFor(() => segments().length > greeting)
      && (await request('snapshot', { ...ref, afterSeq: 0 })).rows.filter(row => row.speaker.kind === 'bot').length === 1);
    segments().slice(greeting).forEach(play);
    t.ok('確定行を受けた bot が同じ通話で返事をする', await waitFor(async () =>
      (await request('snapshot', { ...ref, afterSeq: 0 })).rows.filter(row => row.speaker.kind === 'bot').length === 2, 5000));
    t.ok('bot を通話から外せる', !(await request('bot.remove', { ...botRef, requestId: 'remove' })).bots.length);
    await request('leave', ref);
    t.ok('終了後は参加者の記録に残る', await waitFor(async () =>
      (await request('ended', { since: 0 })).calls.some(c => c.callId === joined.callId)));
    const saved = await request('transcript', { callId: joined.callId, offset: 0, limit: 10 });
    t.ok('発話は記録にだけ残す', saved.posts.length === 3 && !(await read(joined.chat.threadId)).some(p => p.author.kind === 'human'));
    t.ok('開始投稿のスレッドにまとめを一度だけ残す', await waitFor(async () =>
      (await read(joined.chat.threadId)).filter(p => p.author.kind === 'system' && p.text === '通話のまとめです。').length === 1));
    t.ok('鍵: サーバーのログにキーが出ない', !server.tail(2000).includes(KEY));
  } finally {
    for (const s of sockets) s.ws.close();
    a.close(); b.close();
    await server.stop();
    await api.close();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
