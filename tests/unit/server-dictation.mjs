// 音声入力の文字を整える（承認済み 2026-12-28）をサーバー越しに: 画面の接続の権限で文脈を読み、そのスレッド・会話の中だけを送る。
// 偽の聞き取り（tests/lib/fake-stt-runner.mjs）と偽の OpenRouter。本物へは送らない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { setupCallReply, startFakeOpenRouter, toneFrame } from '../lib/fake-openrouter.mjs';

export const name = 'server-dictation';
export const title = '音声入力の文字を整える（サーバー越し）: stopped の前の polished・文脈はそのスレッドと会話の中だけ・読めない場所は文脈なし・設定オフと古い画面は呼ばない・ログに本文を残さない';

const SAID = 'えーと署名の鍵はどこですか';
const FIXED = '署名の鍵はどこですか。';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(10); } return fn(); }

/** 1 回の録音。hello → 声 → stop。受けた出来事を返す */
async function dictate(server, hello) {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/voice-ws?token=${server.token}&mode=dictate`);
  const events = [];
  ws.on('message', (data) => events.push(JSON.parse(data.toString())));
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  ws.send(JSON.stringify({ t: 'hello', ...hello }));
  await waitFor(() => events.some((e) => e.t === 'ready'));
  for (let i = 0; i < 8; i++) ws.send(toneFrame(true));
  ws.send(JSON.stringify({ t: 'stop' }));
  await waitFor(() => events.some((e) => e.t === 'stopped' || e.t === 'error'));
  ws.close();
  return events;
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-dictation-')));
  const replyFile = path.join(scratch, 'said.txt');
  await fs.writeFile(replyFile, SAID);
  const api = await startFakeOpenRouter({ chat: () => FIXED });
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_OPENROUTER_API: api.url, PLEIAD_STT_REPLY_FILE: replyFile },
    dataDir: path.join(scratch, 'data'), timeoutMs: 60_000 });
  const c = await open({ port: server.port, token: server.token });
  const invoke = (op, args) => c.cmd('invoke', { op, args });
  const sent = () => api.records.chat.at(-1)?.body;
  const user = () => JSON.parse(sent().messages.at(-1).content);
  try {
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const owl = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '短く答える' });
    const alpha = await invoke('channels.create', { name: 'alpha-room' });
    const beta = await invoke('channels.create', { name: 'beta-room' });
    const root = await invoke('channels.post', { channelId: alpha.id, text: 'このスレッドの根の投稿' });
    const rootId = root.id ?? root.post?.id;
    await invoke('channels.post', { channelId: alpha.id, threadId: rootId, text: 'このスレッドの返信' });
    await invoke('channels.post', { channelId: alpha.id, text: '別のスレッドの投稿' });
    await invoke('channels.post', { channelId: beta.id, text: '別のチャンネルの投稿' });
    const place = { channelId: alpha.id, threadId: rootId };

    const noKey = await dictate(server, { polish: true, place });
    t.ok('キーを選んでいなければ呼ばず、元の文字のまま stopped', !noKey.some((e) => e.t === 'polished') && noKey.at(-1).t === 'stopped' && api.records.chat.length === 0);
    await setupCallReply(c);

    const events = await dictate(server, { polish: true, place });
    t.ok('final の後、stopped の前に整えた文', events.some((e) => e.t === 'final' && e.text === SAID)
      && events.at(-2)?.t === 'polished' && events.at(-2).text === FIXED && events.at(-1).t === 'stopped', JSON.stringify(events));
    t.ok('同じモデル・fireworks/ultrafast を先に・学習に使わせない', sent().model === 'deepseek/deepseek-v4.1-flash-1214'
      && sent().provider.order[0] === 'fireworks/ultrafast' && sent().provider.data_collection === 'deny' && !sent().stream);
    const thread = JSON.stringify(user());
    t.ok('文脈はそのスレッドの投稿とチャンネル名', user().transcript === SAID && thread.includes('このスレッドの根の投稿') && thread.includes('このスレッドの返信') && thread.includes('alpha-room'));
    t.ok('別のスレッド・別のチャンネルの投稿は入らない', !thread.includes('別のスレッド') && !thread.includes('別のチャンネル') && !thread.includes('beta-room'));

    await dictate(server, { polish: true, place: { channelId: alpha.id }, mentions: [owl.id] });
    t.ok('まだ投稿の無いスレッドはチャンネル名と @ した bot の名前だけ', JSON.stringify(user().context) === '{"channel":"alpha-room","bots":["Owl"]}', JSON.stringify(user().context));

    await dictate(server, { polish: true, place: { channelId: 'c_000000000nothere' } });
    t.ok('読めない場所は文脈なしで整える', user().transcript === SAID && !('context' in user()));

    const chat = await c.runTurn({ prompt: 'チャットで先に話した内容', backend: 'fake', cwd: scratch });
    await dictate(server, { polish: true, place: { sessionId: chat.sessionId } });
    const talk = JSON.stringify(user().context ?? {});
    t.ok('チャットはその会話の発言と作業フォルダーの名前', talk.includes('チャットで先に話した内容') && talk.includes(path.basename(scratch)) && !talk.includes('このスレッド'), talk);

    const before = api.records.chat.length;
    const old = await dictate(server, {});
    t.ok('古い画面（polish を名乗らない）は呼ばない', !old.some((e) => e.t === 'polished') && old.at(-1).t === 'stopped' && api.records.chat.length === before);
    await invoke('settings.set', { key: 'voice', value: { polishDictation: false } });
    const off = await dictate(server, { polish: true, place });
    t.ok('設定が切なら呼ばない', !off.some((e) => e.t === 'polished') && off.at(-1).t === 'stopped' && api.records.chat.length === before);

    const log = server.tail(2000);
    t.ok('ログは理由と時間・字数だけで、話した文字・文脈・整えた文を残さない', log.includes('dictate.polish') && !log.includes(SAID) && !log.includes(FIXED) && !log.includes('このスレッドの'));
  } finally {
    c.close();
    await server.stop();
    await api.close();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
