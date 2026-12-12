// チャンネルの通話の声をサーバー越しに（C4。偽の聞き取り・読み上げ用の偽の OpenRouter・fake の bot）: /voice-ws?mode=call の認可と席の確かめ・2 つの窓が同じ通話に入り、
// 話した声が人の投稿として新しいスレッドに入り、呼ばれた bot の返事がスレッドに書かれ、その声は 1 回だけ合成されて 2 つの窓へ届く。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { startFakeOpenRouter, toneFrame } from '../lib/fake-openrouter.mjs';
import { BINARY_AUDIO } from '../../core/voice/session.mjs';

export const name = 'server-call-voice';
export const title = 'チャンネルの通話の声をサーバー越しに: mode=call の認可と席・2 つの窓の声 → 人の投稿で新しいスレッド・bot の返事・声は 1 回だけ合成して 2 つの窓へ';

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
  let spoken = 'Owl echo:了解です';
  const api = await startFakeOpenRouter({ transcripts: () => spoken });
  // 聞き取りの偽の子（tests/lib/fake-stt-runner.mjs）が返す文字は、このファイルの中身
  const replyFile = path.join(scratch, 'stt-reply.txt');
  await fs.writeFile(replyFile, spoken);
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_VOICE_API: api.url, PLEIAD_LOCALE: 'ja', PLEIAD_STT_REPLY_FILE: replyFile }, dataDir: path.join(scratch, 'data'), timeoutMs: 60_000 });
  const a = await open({ port: server.port, token: server.token });
  const b = await open({ port: server.port, token: server.token });
  const sockets = [];
  try {
    await a.cmd('setVoiceKey', { key: KEY });
    await a.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    const owl = await a.cmd('invoke', { op: 'bots.create', args: { name: 'Owl', icon: '🦉', backend: 'fake', persona: '短く答える' } });
    const ch = await a.cmd('invoke', { op: 'channels.create', args: { name: 'standup', purpose: '朝会', members: [owl.id] } });
    const read = async (threadId) => (await a.cmd('invoke', { op: 'channels.read', args: { channelId: ch.id, ...(threadId ? { threadId } : {}) } })).posts ?? [];

    // ---- 認可: 画面の /voice-ws と同じ線引き。部屋に入っていない席は受けない
    const relayed = await voiceSocket({ port: server.port, token: server.token, headers: { 'x-forwarded-for': '10.0.0.5' } }).catch((e) => e);
    t.ok('/voice-ws?mode=call: 端末の印の無い中継越しは 403（通話の口と同じ線引き）', relayed.status === 403, String(relayed.message));
    const early = await voiceSocket({ port: server.port, token: server.token });
    sockets.push(early);
    early.send({ t: 'hello', target: { kind: 'call', channelId: ch.id, peer: 'not-joined' } });
    t.ok('/voice-ws?mode=call: 通話に入っていない（call.join の席が無い）hello は call-not-joined で閉じる',
      await waitFor(() => early.json.some((m) => m.t === 'error' && m.code === 'call-not-joined' && m.fatal)) && (await early.closed) === 1000);

    // ---- 2 つの窓が通話に入り、それぞれ声の接続を開く
    const ja = await a.cmd('invoke', { op: 'call.join', args: { channelId: ch.id, media: { audio: true, camera: false } } });
    const jb = await b.cmd('invoke', { op: 'call.join', args: { channelId: ch.id, media: { audio: true, camera: false } } });
    const va = await voiceSocket({ port: server.port, token: server.token });
    const vb = await voiceSocket({ port: server.port, token: server.token });
    sockets.push(va, vb);
    va.send({ t: 'hello', target: { kind: 'call', channelId: ch.id, peer: ja.self } });
    vb.send({ t: 'hello', target: { kind: 'call', channelId: ch.id, peer: jb.self } });
    await waitFor(() => va.json.some((m) => m.t === 'ready') && vb.json.some((m) => m.t === 'ready'));
    t.ok('入る: 2 つの窓の声の接続に ready（上限 30 分・120 分）', va.json.find((m) => m.t === 'ready')?.limits?.callMinutes === 30 && vb.json.find((m) => m.t === 'ready')?.limits?.dailyMinutes === 120);

    // ---- A の窓で話す → 人の投稿で新しいスレッド（@ を付けて bot を起こす）
    const before = (await read()).length;
    va.frames(false, 3); va.frames(true, 8); va.frames(false, 16);
    t.ok('書き起こし: A の窓に final が届く（B の窓には届かない）', await waitFor(() => va.json.some((m) => m.t === 'final')) && !vb.json.some((m) => m.t === 'final'));
    let root = null;
    await waitFor(async () => { const posts = await read(); root = posts.length > before ? posts.at(-1) : null; return Boolean(root); });
    t.ok('書き起こし: チャンネルの流れに、話した人（人）の投稿で新しいスレッド。bot の名前に @ を付ける',
      root?.author?.kind === 'human' && root.text === '@Owl echo:了解です', JSON.stringify(root));

    // ---- bot の返事がスレッドへ。声は 1 回だけ合成して 2 つの窓へ
    let reply = null;
    await waitFor(async () => { reply = (await read(root.id)).find((p) => p.author?.kind === 'bot' && p.text.includes('了解です')) ?? null; return Boolean(reply); }, 30000);
    t.ok('bot の返事: 書き起こしのスレッドに bot の投稿', reply?.author?.botId === owl.id && reply.text.includes('了解です'), JSON.stringify(reply));
    await waitFor(() => va.json.some((m) => m.t === 'seg.end') && vb.json.some((m) => m.t === 'seg.end'), 20000);
    const said = api.records.tts.filter((r) => r.input.includes('了解です'));
    t.ok('bot の声: 2 つの窓が聞いていても合成は 1 回', said.length === 1, JSON.stringify(api.records.tts.map((r) => r.input)));
    const ids = (s) => s.audio.filter((x) => x[0] === BINARY_AUDIO).map((x) => x.readUInt32LE(1));
    t.ok('bot の声: 2 つの窓に同じ音（[1][id][PCM]）が届く', ids(va).length > 0 && JSON.stringify(ids(va)) === JSON.stringify(ids(vb)));

    // ---- B の窓で話す → 同じスレッドへ
    spoken = '次の議題です';
    await fs.writeFile(replyFile, spoken);
    vb.frames(false, 3); vb.frames(true, 8); vb.frames(false, 16);
    let next = null;
    await waitFor(async () => { next = (await read(root.id)).find((p) => p.author?.kind === 'human' && p.text === '次の議題です') ?? null; return Boolean(next); });
    t.ok('書き起こし: B の窓の発言も同じスレッドへ（人の投稿）', Boolean(next));

    // ---- 出る → 声の接続は end で閉じる
    await b.cmd('invoke', { op: 'call.leave', args: { channelId: ch.id } });
    t.ok('出た: B の窓の声の接続に end が届いて閉じる。A は続く', await waitFor(() => vb.json.some((m) => m.t === 'end')) && (await vb.closed) === 1000 && va.ws.readyState === WebSocket.OPEN);
    await a.cmd('invoke', { op: 'call.leave', args: { channelId: ch.id } });
    t.ok('終わり: 最後の人が出たら A の声の接続も end で閉じる', await waitFor(() => va.json.some((m) => m.t === 'end')) && (await va.closed) === 1000);
    const request = (op, args) => a.cmd('invoke', { op: 'call.' + op, args: { version: 2, ...args } });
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
    voice.send({ t: 'hello', target: { version: 2, kind: 'call', peer: joined.self, room, callId: joined.callId } });
    t.ok('新方式の音声も同じ接続先で受ける', await waitFor(() => voice.json.some(m => m.t === 'ready')));
    voice.frames(false, 3); voice.frames(true, 8); voice.frames(false, 16);
    t.ok('確定した発話が在席者の状態に届く', await waitFor(async () =>
      (await request('snapshot', { ...ref, afterSeq: 0 })).rows.some(row => row.phase === 'final')));
    t.ok('確定行を受けた bot が同じ通話で返事をする', await waitFor(async () =>
      (await request('snapshot', { ...ref, afterSeq: 0 })).rows.some(row => row.speaker.kind === 'bot'), 5000));
    t.ok('bot を通話から外せる', !(await request('bot.remove', { ...botRef, requestId: 'remove' })).bots.length);
    await request('leave', ref);
    t.ok('終了後は参加者の記録に残る', await waitFor(async () =>
      (await request('ended', { since: 0 })).calls.some(c => c.callId === joined.callId)));
    const saved = await request('transcript', { callId: joined.callId, offset: 0, limit: 10 });
    t.ok('発話は記録にだけ残す', saved.posts.length === 2 && !(await read(joined.chat.threadId)).some(p => p.author.kind === 'human'));
    t.ok('鍵: サーバーのログにキーが出ない', !server.tail(2000).includes(KEY));
  } finally {
    for (const s of sockets) s.ws.close();
    a.close(); b.close();
    await server.stop();
    await api.close();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
