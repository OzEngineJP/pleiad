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
const APP = 'このアプリの名前: Pleiad（読み: プレアデス、プレイアド）';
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
  const user = () => sent().messages.at(-1).content;
  const context = () => user().match(/^<context>\n([\s\S]*)\n<\/context>\n/)[1].split('\n');
  const transcript = `<transcript>\n${SAID}\n</transcript>`;
  try {
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const owl = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '短く答える' });
    const hawk = await invoke('bots.create', { name: 'Hawk', icon: '🦅', backend: 'fake', persona: '短く答える' });
    await invoke('memory.write', { layer: owl.id, text: '配るのは Coolify を使う。連絡先は owl-fan@example.com' });
    await invoke('memory.write', { layer: owl.id, text: 'OtherPlaceTool で確かめる', tier: 'workspace', workspace: '/somewhere/else' });
    await invoke('memory.write', { layer: hawk.id, text: 'NotRunningWord を使う' });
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
    t.ok('同じモデル・速い提供元だけを指す・学習に使わせない', sent().model === 'deepseek/deepseek-v4.1-flash-1214'
      && sent().provider.order.join() === 'fireworks/ultrafast,baseten/fast' && sent().temperature === 0 && sent().provider.data_collection === 'deny' && !sent().stream);
    const thread = user();
    t.ok('文脈はアプリの名前の 1 行・そのスレッドの投稿・チャンネル名', context()[0] === APP && thread.endsWith(transcript)
      && thread.includes('- 利用者: このスレッドの根の投稿') && thread.includes('このスレッドの返信') && thread.includes('チャンネル: alpha-room'), thread);
    t.ok('別のスレッド・別のチャンネルの投稿は入らない', !thread.includes('別のスレッド') && !thread.includes('別のチャンネル') && !thread.includes('beta-room'));

    await dictate(server, { polish: true, place: { channelId: alpha.id }, mentions: [owl.id] });
    t.ok('まだ投稿の無いスレッドはアプリの名前・@ した bot の記憶の名前・チャンネル名・bot の名前だけ',
      context().join('|') === `${APP}|固有名詞の一覧: Coolify|チャンネル: alpha-room|このスレッドの bot: Owl`, context().join('|'));
    t.ok('動いていない bot の記憶・別の場所に限った記憶・メールの一部・記憶の文は入らない', !/NotRunning|OtherPlace|owl-fan|example|配るのは/.test(user()));

    await dictate(server, { polish: true, place: { channelId: 'c_000000000nothere' } });
    t.ok('読めない場所はアプリの名前の 1 行だけで整える', context().join('|') === APP && user().endsWith(transcript), user());

    const chat = await c.runTurn({ prompt: 'チャットで先に話した内容', backend: 'fake', cwd: scratch });
    await dictate(server, { polish: true, place: { sessionId: chat.sessionId } });
    const talk = context().join('\n');
    t.ok('チャットはアプリの名前・その会話の発言・作業フォルダーの名前', context()[0] === APP && talk.includes('- 利用者: チャットで先に話した内容') && talk.includes(path.basename(scratch))
      && !talk.includes('このスレッドの') && !talk.includes('固有名詞'), talk);

    // 録音中の置き換え（live の画面）: 区切りが確定して整え終わるたびに、止める前から届く
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/voice-ws?token=${server.token}&mode=dictate`);
    const live = [];
    ws.on('message', (data) => live.push(JSON.parse(data.toString())));
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
    ws.send(JSON.stringify({ t: 'hello', polish: true, live: true, place }));
    await waitFor(() => live.some((e) => e.t === 'ready'));
    for (let i = 0; i < 8; i++) ws.send(toneFrame(true));
    for (let i = 0; i < 9; i++) ws.send(toneFrame(false));
    await waitFor(() => live.some((e) => e.t === 'polished'));
    const mid = live.find((e) => e.t === 'polished');
    t.ok('録音中に、どこまでの元の文字かを付けた整えた文が届く', mid?.text === FIXED && mid.chars === SAID.length && !live.some((e) => e.t === 'stopped'), JSON.stringify(live));
    ws.send(JSON.stringify({ t: 'stop' }));
    await waitFor(() => live.some((e) => e.t === 'stopped'));
    ws.send(JSON.stringify({ t: 'kept', how: 'stop', chars: SAID.length, polished: SAID.length }));
    await waitFor(() => server.tail(2000).includes('dictate.kept'));
    t.ok('停止の後に同じ文を送り直さず、整えた文が残ったかを字数で記録する', live.filter((e) => e.t === 'polished').length === 1 && server.tail(2000).includes('dictate.kept'));
    ws.close();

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
