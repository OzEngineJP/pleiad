// Run: npm run build:web && node tests/browser/shell-satellite.mjs
// pleiad_shell の start で裏のジョブだけが残った会話に、衛星が出ること（チャットの行・bot のスレッドの行と見出し）。
// 会話の agent-browser の窓と、隔離した fake サーバーを使う。SHELL_SATELLITE_SHOTS を渡すと、画面を撮ってそこへ置く。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { scrubInheritedEnv } from '../lib/inherited-env.mjs';

const browserEnv = { ...process.env };
scrubInheritedEnv();
if (!fs.existsSync(path.join(ROOT, 'web', 'generated'))) {
  throw new Error('web/generated がありません。先に npm run build:web（worktree では特に。無いとサーバーが / に not found を返す）');
}
const ab = (...args) => execFileSync(browserEnv.AGENT_BROWSER_BIN || 'agent-browser', args,
  { env: browserEnv, encoding: 'utf8', timeout: 60_000 });
const evaluate = (fn, arg) => {
  const code = `(${fn.toString()})(${JSON.stringify(arg) ?? ''})`;
  return JSON.parse(ab('eval', '--json', '--base64', Buffer.from(code).toString('base64'))).data.result;
};
const wait = async (fn, label) => {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    if (fn()) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`timeout: ${label}`);
};
const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
const shell = params => 'shell:' + JSON.stringify(params);
const forever = { name: 'start', arguments: { command: `${node} -e "setInterval(() => {}, 1000)"` } };

fs.mkdirSync(path.join(ROOT, 'temporary'), { recursive: true });
const base = fs.mkdtempSync(path.join(ROOT, 'temporary', 'shell-satellite-'));
const work = path.join(base, 'work');
fs.mkdirSync(work);
const shots = process.env.SHELL_SATELLITE_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const capture = name => { if (shots) ab('screenshot', path.join(shots, `${name}.png`)); };
let server, client;
try {
  server = await startServer({ dataDir: path.join(base, 'data'), env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  client = await open({ ...server, autoAllow: true });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('onboardingSeen');
  const invoke = (op, args) => client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const jobs = async sessionId => (await client.cmd('running')).background.filter(x => x.sessionId === sessionId).flatMap(x => x.tasks);
  const until = async (fn, label) => {
    const end = Date.now() + 30_000;
    while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 200)); }
    throw new Error(`timeout: ${label}`);
  };

  // (b) チャットの会話: pleiad_shell の裏のジョブだけが残る
  const chat = await client.runTurn({ backend: 'fake', cwd: work, prompt: shell(forever) });
  const chatId = chat.sessionId;
  const chatJob = await until(async () => (await jobs(chatId))[0], 'chat shell job listed');
  assert.equal(chatJob.kind, 'shell');
  assert.equal(chatJob.waitable, true, 'pleiad_shell のジョブは waitable で出る');

  // (a) bot のスレッド: 同じく pleiad_shell の裏のジョブだけが残る
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'sat', cwd: work, members: [bot.id] });
  const post = await invoke('channels.post', { channelId: channel.id, text: shell(forever), to: bot.id });
  const threadSession = await until(async () => (await client.cmd('listSessions')).find(r => r.bot?.threadId === post.id), 'bot thread session');
  const botJob = await until(async () => (await jobs(threadSession.id))[0], 'bot shell job listed');
  assert.equal(botJob.waitable, true);

  // (c) bot の DM: 同じく pleiad_shell の裏のジョブだけが残る（Bots の bot の行に出る）
  await invoke('channels.post', { channelId: bot.dmChannelId, text: shell(forever), to: bot.id });
  const dmSession = await until(async () => (await client.cmd('listSessions')).find(r => r.bot?.botId === bot.id && r.bot.channelId === bot.dmChannelId), 'bot DM session');
  const dmJob = await until(async () => (await jobs(dmSession.id))[0], 'bot DM shell job listed');
  assert.equal(dmJob.waitable, true);

  ab('open', `http://127.0.0.1:${server.port}/?token=${server.token}`);
  await wait(() => evaluate(() => !!document.querySelector('#groups .row[data-session]')), 'session list');
  await wait(() => evaluate(id => !!document.querySelector(`#groups .row[data-session="${id}"] .run.sat`), chatId), 'chat row satellite');
  assert.equal(evaluate(id => !!document.querySelector(`#groups .row[data-session="${id}"] .run:not(.sat)`), chatId), false);
  // 一覧の描画後に起動時のチャットの URL が決まる。先にチャンネルへ移ると、その URL で上書きされる。
  await wait(() => evaluate(() => location.hash.startsWith('#pleiad/chats/')), 'initial chat route');
  capture('chat-face');

  ab('open', `http://127.0.0.1:${server.port}/?token=${server.token}#pleiad/channels/channel/${encodeURIComponent(channel.id)}`);
  // Bots の bot の行（DM）にも、チャットの行と同じ衛星が出る。弧や未読の丸では出ない
  await wait(() => evaluate(id => !!document.querySelector(`[data-key="b:${id}"] .run.sat`), bot.id), 'bot row satellite');
  assert.equal(evaluate(id => !!document.querySelector(`[data-key="b:${id}"] .run:not(.sat), [data-key="b:${id}"] .unread-mark`), bot.id), false);
  capture('bot-face');
  // スレッドの行は脇に出さず、チャンネルの行に衛星をまとめる
  await wait(() => evaluate(id => !!document.querySelector(`[data-key="c:${id}"] .run.sat`), channel.id), 'channel row satellite');
  // チャンネルの画面: 投稿の下とボードのカードにも同じ衛星
  await wait(() => evaluate(id => !!document.querySelector(`#chFeed .post[data-post-id="${id}"] .thread-summary .run.sat`), post.id), 'post foot satellite');
  evaluate(() => document.querySelector('#channelsView .top .ch-view-seg [data-view=board]')?.click());
  await wait(() => evaluate(id => !!document.querySelector(`.bd-host .bd-card[data-thread="${id}"] .run.sat`), post.id), 'board card satellite');
  evaluate(() => document.querySelector('#channelsView .top .ch-view-seg [data-view=posts]')?.click());
  console.log('PASS: pleiad_shell の裏のジョブだけが残る会話に、チャットの行・チャンネルの行・投稿の下・ボードのカード・Bots の bot の行（DM）に衛星が出る');

} finally {
  // 失敗しても裏のジョブ（作業場所を掴む node）を止めてから消す。消せなくても元のエラーを隠さない
  try {
    for (const row of await client?.cmd('listSessions') ?? []) {
      for (const task of (await client.cmd('running')).background.filter(x => x.sessionId === row.id).flatMap(x => x.tasks)) {
        await client.cmd('stopBackground', { sessionId: row.id, taskId: task.id });
      }
    }
  } catch {}
  client?.close();
  await server?.stop();
  try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
