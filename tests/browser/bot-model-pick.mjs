// npm run build:web && node tests/browser/bot-model-pick.mjs
// 画面から作った bot（名前とエージェントだけ。モデルは送らない）の候補は、作ったときの仮の「既定に従う」1 つ。
// bot のページの「＋ 候補を追加」で選んだモデルは、それと置き換わって 1 番になり、会話はそのモデルで走る
// （末尾に足すと、選んだモデルは 1 番が上限に当たったときにしか走らず、見出しも既定のモデルのまま）。
// 試験用エージェント（fake）の既定 '' は smart に当たる。SHOTS=<フォルダー> で画面を撮る
import { cleanupTestData } from '../lib/test-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startServer, waitForTestHolders } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-bot-model-pick-'));
const shots = process.env.SHOTS || '';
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
  const cwd = await fs.mkdir(path.join(scratch, 'work'), { recursive: true }).then(fs.realpath);
  host = await startServer({ dataDir: path.join(scratch, 'data'), env: {
    AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: 'ja', AGENT_HOST_RUNTIME_ROOT: path.join(scratch, 'runtime'),
  } });
  client = await open({ port: host.port, token: host.token });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('completeSetup', { backend: 'fake', cwd });
  await client.cmd('onboardingSeen');
  const call = (op, args) => client.cmd('invoke', { op, args });
  await call('settings.set', { key: 'botEnabled', value: true });

  // web/channels/bot-page.mjs の create() と同じ引数（名前・エージェントだけ）
  const bot = await call('bots.create', { name: 'Manager', backend: 'fake' });
  await call('bots.update', { botId: bot.id, folders: [{ path: cwd, access: 'rw' }] });
  assert.equal((await call('bots.routing', { botId: bot.id })).placeholder, 'fake:', '作ったばかりの bot は仮の候補を知らせる');

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const shot = async name => { if (shots) { await fs.mkdir(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `bot-model-pick-${name}.png`) }); } };
  await page.goto(`http://127.0.0.1:${host.port}/?token=${host.token}#pleiad/channels/bot/${encodeURIComponent(bot.id)}`);
  await page.locator('html[data-agent-gate="off"]').waitFor({ state: 'attached' });
  const rows = page.locator('#botView .rt-cand-row');
  const rowText = async () => (await rows.allInnerTexts()).map(s => s.replace(/\s+/g, ' ').trim());
  await rows.first().waitFor();
  await until(async () => !(await rowText()).some(s => s.includes('読み込み')), 'candidate labels');
  assert.equal(await rows.count(), 1);
  assert.match((await rowText())[0], /既定に従う/);
  await shot('1-created');

  // ＋ 候補を追加 → モデル Fast を選んで［候補を追加］
  await page.locator('#botView .rt-add').click();
  const pop = page.locator('#botView .rt-picker:not([hidden])');
  await pop.waitFor();
  const nav = pop.locator('[data-key="nav:model"]');
  await until(async () => (await nav.count()) > 0 && nav.first().isEnabled(), 'model row');
  await nav.first().click();
  const fast = pop.locator('[data-key="model:fast"]');
  await until(async () => (await fast.count()) > 0 && fast.first().isEnabled(), 'Fast in the model list');
  await fast.first().click();
  const confirm = pop.locator('[data-key="confirm"]');
  await until(() => confirm.isEnabled(), 'confirm enabled');
  await confirm.click();

  const saved = await until(async () => { const b = await call('bots.get', { botId: bot.id }); return b.routing && b; }, 'routing saved');
  assert.deepEqual(saved.routing.tiers, { level_1: ['fake:fast'] }, '選んだモデルが仮の候補と置き換わる');
  assert.equal(saved.model, 'fast');
  assert.equal((await call('bots.routing', { botId: bot.id })).placeholder, null, '保存したあとは仮の候補が無い');
  await until(async () => { const r = await rowText(); return r.length === 1 && r[0].includes('Fast'); }, 'one candidate: Fast');
  await until(async () => (await page.locator('#botView').innerText()).includes('Fake (test) · Fast 2.1'), 'header shows Fast');
  await shot('2-picked');

  // 話しかけると、選んだモデルで走る
  const channel = await call('channels.create', { name: 'pick', members: [bot.id], cwd });
  const root = await call('channels.post', { channelId: channel.id, text: '@Manager echo:hello' });
  const [session] = await until(async () => {
    const list = (await client.cmd('listSessions')).filter(row => row.bot?.threadId === root.id);
    return list.length && list;
  }, 'bot session');
  assert.equal(session.model, 'fast', JSON.stringify({ backend: session.backend, model: session.model }));
  assert.deepEqual(errors, []);
  console.log('bot model pick: the first added candidate replaces the placeholder, the header and the conversation use it');
} finally {
  await browser?.close();
  client?.close();
  await host?.stop();
  const leaked = await waitForTestHolders();
  await fs.rm(scratch, { recursive: true, force: true });
  await cleanupTestData();
  assert.deepEqual(leaked, []);
}
