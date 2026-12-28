// つながっているクラウドが無操作で止まった後、人が何もしない間は 1 回も起こさない（main に入った後の CI で流す）。
// 起こす呼び出しは op の名前で絞らず、画面の口を開く呼び出しの wake の総数で数える。
// 画面の状態は 4 つ: クラウドの DM のスレッドを開いた・bot のページでクラウドのタブを選んだ・クラウドのチャットを開いた・何も開いていない。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { startCloudScreenFixture, cloudControl, chooseOrganization } from '../lib/cloud-host-screen.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';
import { startServer } from '../lib/server.mjs';
import { firstRun } from '../../core/place/first-run.mjs';
import { savedHostId } from '../../core/place/this-host.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';

const WAIT = { timeout: 20_000 }; // wait: 起動と、起こして起きるまで・返事が届くまでをまたぐ上限
const REFUSE_MS = 1_500; // wait: 本物の main は Plus に尋ねてから断る。その間、画面の口は「接続中」のまま
const SETTLE = 3_000; // wait: 「起こさない」ことの確認は、画面が動き終える短い間だけ待ってから数える
const CHAT = 'cloud-only-chat';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label) {
  const end = Date.now() + WAIT.timeout;
  while (Date.now() < end) {
    if (await read()) return;
    await sleep(150); // wait: 画面の呼び出しが届くのを待つ短い間隔
  }
  throw new Error(`timeout: ${label}`);
}

// クラウドだけの組織のワークスペース（クラウドは止まった状態から、人の操作で起こす）
async function cloudWorld() {
  const fixture = await startCloudScreenFixture({ state: 'stopped', conversations: [{ id: CHAT, title: 'Cloud only chat', text: 'CLOUD ONLY HISTORY' }] });
  const bot = await fixture.cloud.client.cmd('invoke', { op: 'bots.create', args: { name: 'CloudOwl', icon: '🦉', backend: 'pleiad-agent', persona: 'cloud' } });
  return { fixture, bot, init: fixture.initScript(), enter: page => chooseOrganization(page, fixture.orgName) };
}

// 手元の PC とクラウドに同じ bot がある（bot の記録は Plus の偽物が同期しないので、起動の前に両方へ置く）
async function sharedBotWorld() {
  const tenantId = crypto.randomUUID();
  let localData = '';
  const seeded = backend => async config => {
    fs.writeFileSync(`${config.dataDir}/bots.json`, JSON.stringify({ version: 1, bots: [{
      id: 'bot_1', name: 'Owl', icon: '', iconImage: '', persona: 'p', color: 3, backend, model: 'smart', effort: '', mode: 'full', account: '', endpoint: '',
      routing: { levels: [{ id: 'level_1', name: '' }], tiers: { level_1: [backend === 'fake' ? 'fake:smart' : 'pleiad-agent:smart'] }, efforts: { level_1: {} } },
      folders: [], sendToOthers: false, pulse: { on: false, everyMin: 20, backend: '', model: '', channelId: '' },
      memory: { autoLearn: false, paused: false, at: '03:00', backend: '', since: 5 }, dmChannelId: 'dm_bot_1', createdAt: 1, updatedAt: 2,
    }] }));
    const schema = `${config.dataDir}/data-schema.json`;
    fs.writeFileSync(schema, JSON.stringify({ ...JSON.parse(fs.readFileSync(schema, 'utf8')), schema: 10 }));
    if (backend === 'fake') localData = config.dataDir;
    else await firstRun({ dataDir: config.dataDir, hostId: await savedHostId(localData), prefs: {}, ownerUid: 'user-1', openStore: file => openItemStore({ file, capBytes: Infinity }) });
    return startServer(config);
  };
  const fixture = await startMultiHostScreenFixture({
    localOptions: { start: seeded('fake') },
    remoteOptions: [{ cloud: { tenantId, startAs: 'ready', mine: true }, start: seeded('pleiad-agent'), env: { PLEIAD_ROUTING_USAGE: 'off' } }],
  });
  for (const host of [fixture.local, fixture.remote]) await host.client.cmd('invoke', { op: 'bots.get', args: { botId: 'bot_1' } });
  const cloudId = fixture.remote.hostId;
  return {
    fixture, init: multiHostInitScript(fixture), enter: async () => {},
    // 手元の bot の usual host の一覧に、クラウドを足す（Plus の偽物は bot を同期しない）
    route: page => page.routeWebSocket(/.*/, ws => {
      const server = ws.connectToServer();
      server.onMessage(message => ws.send(typeof message === 'string' && message.includes('"hosts":[{"hostId"') && !message.includes(`"hostId":"${cloudId}"`)
        ? message.replace('"hosts":[', `"hosts":[{"hostId":"${cloudId}","main":false,"own":false},`) : message));
      ws.onMessage(message => server.send(message));
    }),
  };
}

// 人の操作がクラウドを起こしたので、起動を終える
async function started(page, fixture) {
  const cloud = cloudControl(page, fixture.cloud.hostId);
  await until(async () => await cloud.wakes() > 0, 'the action wakes the cloud');
  await cloud.ready();
}

async function openCloudDmThread({ page, fixture, bot }) {
  await page.locator('#faceChannels').click();
  await page.locator(`[data-key*="${fixture.cloud.hostId}"][data-key*="${bot.id}"], [data-key*="${fixture.cloud.hostId}"][data-key*="${bot.dmChannelId}"]`).first().click(WAIT);
  await page.locator('#chFeedPrompt').click();
  await page.keyboard.type('hello bot');
  await page.locator('#chFeedSend').click();
  await started(page, fixture);
  const replies = page.locator('#chFeed').getByText('1 件の返信');
  await replies.waitFor(WAIT);
  await replies.click();
  await page.getByText('応答: hello bot').first().waitFor(WAIT);
}

const states = [
  ['クラウドの DM のスレッドを開いた', cloudWorld, openCloudDmThread],
  ['bot のページでクラウドのタブを選んだ', sharedBotWorld, async ({ page, fixture }) => {
    await page.locator('#faceChannels').click();
    await page.goto(`${fixture.url.split('#')[0]}#pleiad/channels/bot/bot_1`);
    const tabs = page.locator('.bp-hosts [role="tab"]');
    await tabs.nth(1).waitFor(WAIT);
    await tabs.filter({ hasText: fixture.remote.name }).click(WAIT);
    await page.locator('#botRun .bp-follow select:not([disabled])').waitFor(WAIT);
  }],
  ['クラウドのチャットを開いた', cloudWorld, async ({ page, fixture }) => {
    await page.locator('#faceChats').click();
    await page.locator(`[data-remote-session="${CHAT}"][data-host="${fixture.cloud.hostId}"]`).click(WAIT);
    await page.locator('#thread').getByText('CLOUD ONLY HISTORY').first().waitFor(WAIT);
    await page.locator('#prompt').fill('wake up please');
    await page.locator('#send').click();
    await started(page, fixture);
    await sleep(SETTLE);
  }],
  ['何も開いていない', cloudWorld, async ctx => {
    await openCloudDmThread(ctx);
    await ctx.page.locator('#faceChats').click();
    await ctx.page.locator('#newSession').click(WAIT);
  }],
];

let browser;
const results = [];
try {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  for (const [label, makeWorld, reach] of states) {
    const world = await makeWorld();
    let context = null;
    try {
      context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await world.route?.(page);
      await page.addInitScript(world.init);
      await page.addInitScript(delay => {
        const bridge = window.plyDesktop.hostConnections;
        const open = bridge.open;
        bridge.open = (hostId, options) => open(hostId, options).then(async reply => {
          if (!reply.ok) await new Promise(resolve => setTimeout(resolve, delay)); // wait: 本物の main が Plus に尋ねる時間
          return reply;
        });
      }, REFUSE_MS);
      await page.goto(world.fixture.url);
      await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
      const later = page.getByRole('button', { name: 'あとで', exact: true });
      if (await later.isVisible()) await later.click();
      await world.enter(page);
      await reach({ ...world, page });
      await sleep(SETTLE);

      const hostId = world.fixture.remote.hostId;
      const cloud = cloudControl(page, hostId);
      const wakes = await cloud.wakes();
      const opens = (await cloud.opens()).length;
      await cloud.stop();
      world.fixture.proxy.setOnline(hostId, false);
      const row = world.fixture.workspace?.state.cloudHosts[0];
      if (row) row.status = 'offline';
      world.fixture.proxy.drop(hostId);
      world.fixture.proxy.pushRemoteHosts();
      await until(async () => (await cloud.opens()).length > opens, `${label}: the screen reconnects`);
      await sleep(REFUSE_MS + SETTLE);
      assert.equal(await cloud.wakes() - wakes, 0, `${label}: 止まった後に起こした`);
      assert.deepEqual(pageErrors, [], label);
      results.push(`PASS  ${label}: 止まった後、人が何もしない間は起こさない`);
    } finally {
      await context?.close();
      await world.fixture.close();
    }
  }
} catch (error) {
  results.push(`FAIL  ${error.stack ?? error}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  console.log(results.join('\n'));
}
