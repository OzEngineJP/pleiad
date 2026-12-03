// npm run build:web && node tests/browser/bot-thread-cwd.mjs
import { cleanupTestData } from '../lib/test-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startServer, waitForTestHolders } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-bot-thread-cwd-'));
let host, client, browser;

async function until(read, label) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await read();
    if (result) return result;
    await delay(100);
  }
  throw Error(`Timed out: ${label}`);
}

try {
  const registered = await fs.mkdir(path.join(scratch, 'registered'), { recursive: true }).then(fs.realpath);
  const selected = await fs.mkdir(path.join(registered, 'project'), { recursive: true }).then(fs.realpath);
  const fallback = await fs.mkdir(path.join(scratch, 'restricted'), { recursive: true }).then(fs.realpath);
  const internalLog = path.join(scratch, 'internal.jsonl');
  host = await startServer({ dataDir: path.join(scratch, 'data'), env: {
    AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: 'ja',
    AGENT_HOST_RUNTIME_ROOT: path.join(scratch, 'runtime'), FAKE_THREAD_CWD: selected, FAKE_INTERNAL_LOG: internalLog,
  } });
  client = await open({ port: host.port, token: host.token });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('completeSetup', { backend: 'fake', cwd: fallback });
  await client.cmd('onboardingSeen');
  const call = (op, args) => client.cmd('invoke', { op, args });
  await call('settings.set', { key: 'botEnabled', value: true });
  const create = async (name, cwd) => {
    const bot = await call('bots.create', { name, backend: 'fake' });
    await call('bots.update', { botId: bot.id, folders: [{ path: cwd, access: 'rw' }] });
    return bot;
  };
  const owl = await create('Owl', registered);
  const lynx = await create('Lynx', registered);
  const fox = await create('Fox', fallback);
  const owlMemory = 'The release notes live in the project folder.';
  const lynxMemory = 'The release announcement is shared on Mondays.';
  await call('memory.write', { layer: owl.id, text: owlMemory });
  await call('memory.write', { layer: lynx.id, text: lynxMemory });
  const channel = await call('channels.create', { name: 'projects', members: [owl.id, lynx.id, fox.id] });
  const post = (text, extra) => call('channels.post', { channelId: channel.id, text, ...extra });
  const read = (threadId, channelId = channel.id) => call('channels.read', { channelId, threadId });
  const sessions = async (threadId) => (await client.cmd('listSessions')).filter(row => row.bot?.threadId === threadId);
  const calls = async () => (await fs.readFile(internalLog, 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.kind === 'threadCwd');
  const finished = async (threadId, count, channelId) => until(async () => {
    const page = await read(threadId, channelId);
    return page.posts.filter(row => row.state === 'done' && row.turn).length >= count && page;
  }, `bot replies in ${threadId}`);

  const root = await post('@Owl echo:first request');
  let page = await finished(root.id, 1);
  assert.equal(page.threads[0].initialCwd, selected);
  assert.equal(page.posts.filter(row => row.notice?.kind === 'initialCwd').length, 1);
  assert.equal(page.posts.filter(row => row.turn?.botId === owl.id).length, 1);
  const owlSession = (await sessions(root.id))[0];
  assert.equal(owlSession.cwd, selected);
  const history = (await client.cmd('loadSession', { sessionId: owlSession.id })).messages;
  assert.equal(history.filter(row => row.kind === 'channelEvent' && row.postId === root.id && !row.snapshot).length, 1);

  await post('@Lynx echo:joined later', { threadId: root.id });
  await finished(root.id, 2);
  assert.equal((await sessions(root.id)).find(row => row.bot.botId === lynx.id).cwd, selected);
  assert.equal((await calls()).length, 1);

  const both = await post('@Owl @Lynx echo:check release together');
  page = await finished(both.id, 2);
  assert.deepEqual((await sessions(both.id)).map(row => row.cwd), [selected, selected]);
  assert.equal(page.posts.filter(row => row.notice?.kind === 'initialCwd').length, 1);
  const firstTwoCalls = await calls();
  assert.equal(firstTwoCalls.length, 2);
  assert.deepEqual(JSON.parse(firstTwoCalls[1].prompt.split('\n').at(-1)).memories, [owlMemory]);

  const group = await call('channels.create', { name: 'group-lookup', members: [owl.id, lynx.id] });
  const groupText = '@everyone echo:call two bots';
  const { botIds } = await call('channels.wakePreview', { channelId: group.id, text: groupText });
  assert.equal(botIds.length, 2);
  const grouped = await post(groupText, { channelId: group.id, confirmedWake: botIds });
  await finished(grouped.id, 2, group.id);
  assert.deepEqual((await sessions(grouped.id)).map(row => row.cwd), [selected, selected]);
  const hereText = '@here echo:call participants again';
  const { botIds: participants } = await call('channels.wakePreview', { channelId: group.id, threadId: grouped.id, text: hereText });
  assert.equal(participants.length, 2);
  await post(hereText, { channelId: group.id, threadId: grouped.id, confirmedWake: participants });
  await finished(grouped.id, 4, group.id);
  assert.equal((await calls()).length, 3);

  const shared = await post('two posts arrive before the thread has a bot');
  await Promise.all([
    post('@Owl echo:first parallel request', { threadId: shared.id }),
    post('@Lynx echo:second parallel request', { threadId: shared.id }),
  ]);
  await finished(shared.id, 2);
  assert.deepEqual((await sessions(shared.id)).map(row => row.cwd), [selected, selected]);
  assert.equal((await calls()).length, 4);

  const explicit = await call('channels.create', { name: 'fixed-folder', cwd: fallback, members: [fox.id] });
  const fixed = await post('@Fox echo:fixed folder', { channelId: explicit.id });
  page = await finished(fixed.id, 1, explicit.id);
  assert.equal((await sessions(fixed.id))[0].cwd, fallback);
  assert.equal(page.posts.some(row => row.notice?.kind === 'initialCwd'), false);
  assert.equal((await calls()).length, 4);

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const tab = await browser.newPage({ locale: 'ja-JP' });
  await tab.goto(`http://127.0.0.1:${host.port}/?token=${host.token}`);
  await tab.locator('html[data-agent-gate="off"]').waitFor();
  const show = threadId => tab.evaluate(([channelId, thread]) => {
    location.hash = `#pleiad/channels/channel/${encodeURIComponent(channelId)}/${encodeURIComponent(thread)}`;
  }, [channel.id, threadId]);
  await show(root.id);
  const trace = tab.locator('#chThread .th-sys-trace').filter({ hasText: selected });
  await trace.waitFor();
  assert.equal(await trace.count(), 1);

  const pending = await post('@Fox @Owl echo:wait for permission');
  await finished(pending.id, 1);
  assert.deepEqual((await sessions(pending.id)).map(row => row.bot.botId), [owl.id]);
  await show(pending.id);
  const card = tab.locator('#chThread .th-perms .mw').filter({ hasText: selected });
  await card.waitFor();
  await card.getByRole('button', { name: '拒否', exact: true }).click();
  await finished(pending.id, 2);
  assert.equal((await sessions(pending.id)).find(row => row.bot.botId === fox.id).cwd, fallback);
  assert.equal((await calls()).length, 5);

  const permitted = await post('@Fox echo:allow this folder');
  assert.deepEqual(await sessions(permitted.id), []);
  await show(permitted.id);
  await card.getByRole('button', { name: '許可', exact: true }).click();
  await finished(permitted.id, 1);
  assert.equal((await sessions(permitted.id))[0].cwd, selected);
  assert.equal((await calls()).length, 6);

  await fs.rename(selected, path.join(scratch, 'moved-project'));
  const missing = await post('@Fox echo:folder is gone');
  page = await finished(missing.id, 1);
  assert.equal((await sessions(missing.id))[0].cwd, fallback);
  assert.equal(page.threads[0].initialCwd, null);
  assert.equal(page.posts.some(row => row.notice?.kind === 'initialCwd'), false);
  assert.equal((await calls()).length, 7);
  console.log('bot thread cwd: delivery, shared cwd, one lookup, saved trace, fixed channel cwd, permission and denial');
} finally {
  await browser?.close();
  client?.close();
  await host?.stop();
  if (host) {
    await new Promise((resolve, reject) => {
      const socket = net.connect({ host: '127.0.0.1', port: host.port });
      socket.once('connect', () => { socket.destroy(); reject(new Error(`Test port ${host.port} is still open`)); });
      socket.once('error', error => error.code === 'ECONNREFUSED' ? resolve() : reject(error));
    });
  }
  const leaked = await waitForTestHolders();
  await fs.rm(scratch, { recursive: true, force: true });
  await cleanupTestData();
  assert.deepEqual(leaked, []);
}
