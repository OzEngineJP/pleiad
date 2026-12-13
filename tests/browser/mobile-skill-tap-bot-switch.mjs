import '../lib/source-read-guard.cjs';
// スマホ（幅 390・タッチ）の 2 つの不具合の実ブラウザーの確かめ:
//   1. 入力欄で「/」を打って出る候補（スキル）をタップで選べる（チャット・DM の流れ・スレッドの返信欄）。
//      箱の pointerdown で preventDefault すると、タッチでは mousedown が来ず、候補の mousedown の確定が動かなかった
//   2. 脇（引き出し）の「チャット｜bot」を切り替えても閉じない（bot の一覧が出る）。行を押すと閉じて、その行が開く
// 実行: node tests/browser/mobile-skill-tap-bot-switch.mjs（PW_CORE・PW_CHROMIUM で替えられる）
// 本物のサーバー（fake のバックエンド・一時のデータ置き場・別ポート）だけと話す
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const results = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`); results.push(label); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-mobile-skill-'));
let server, browser, ws;
try {
  const work = path.join(scratch, 'work');
  fs.mkdirSync(path.join(work, '.agents', 'skills', 'mobileprobe'), { recursive: true });
  fs.writeFileSync(path.join(work, '.agents', 'skills', 'mobileprobe', 'SKILL.md'), '---\nname: mobileprobe\ndescription: mobile tap probe\n---\n# mobileprobe\n', 'utf8');
  server = await startServer({ dataDir: path.join(scratch, 'data'), env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  ws = await open({ port: server.port, token: server.token });
  await ws.cmd('authLogin', { backend: 'fake' });
  await ws.cmd('completeSetup', { backend: 'fake', cwd: work });
  const invoke = (op, args) => ws.cmd('invoke', { op, args });
  const rootTurn = await ws.runTurn({ backend: 'fake', cwd: work, prompt: 'echo:main' });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'マイケル', backend: 'fake' });
  await invoke('bots.update', { botId: bot.id, folders: [{ path: work, access: 'rw' }] });
  const rootPost = await invoke('channels.post', { channelId: bot.dmChannelId, text: 'スレッドの根' });
  ws.close();
  await sleep(1500);

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const ctxOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ja-JP' };
  let ctx = await browser.newContext(ctxOptions);
  let page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  const closeOnboarding = () => page.evaluate(() => document.getElementById('onboardingDialog')?.close()).catch(() => {});
  const isOpen = () => page.evaluate(() => document.documentElement.classList.contains('side-open'));

  // 1. 候補をタップで選ぶ
  const tapSkill = async (label, inputSel, listSel) => {
    const input = page.locator(inputSel);
    await input.tap();
    await page.keyboard.type('/');
    const row = page.locator(`${listSel} li.it`, { hasText: 'mobileprobe' }).first();
    await row.waitFor({ timeout: 8000 });
    await row.tap();
    await sleep(500);
    const value = await input.evaluate((n) => n.value ?? n.textContent ?? '');
    check(value.includes('/mobileprobe'), `${label}: 候補のタップで /mobileprobe が入る`, value);
    check(await page.locator(listSel).evaluate((n) => n.hidden), `${label}: 選んだら候補の一覧が閉じる`);
  };
  await page.goto(`${base}#pleiad/chats/${rootTurn.sessionId}`, { waitUntil: 'load' });
  await closeOnboarding();
  await page.locator('#prompt').waitFor({ timeout: 15000 });
  await tapSkill('チャット', '#prompt', '#skillList');
  const dm = `${base}#pleiad/channels/channel/${encodeURIComponent(bot.dmChannelId)}`;
  await page.goto(dm, { waitUntil: 'load' });
  await closeOnboarding();
  await page.locator('#chFeedPrompt').waitFor({ timeout: 15000 });
  await tapSkill('DM の流れ', '#chFeedPrompt', '#chFeedSkillList');
  await page.goto(`${dm}/${encodeURIComponent(rootPost.id)}`, { waitUntil: 'load' });
  await closeOnboarding();
  await page.locator('#thPrompt').waitFor({ timeout: 15000 });
  await tapSkill('スレッドの返信', '#thPrompt', '#thSkillList');

  // 2. 脇の切り替え（チャット → bot → チャット）。スレッドを開いた覚えがある場合・無い場合の両方
  const openDrawer = async () => {
    const id = (await page.waitForFunction(() => ['openSidebar', 'chOpenSidebar', 'chThreadOpenSidebar'].find((n) => {
      const b = document.getElementById(n);
      const r = b?.getBoundingClientRect();
      return r && r.width > 0 && b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }), null, { timeout: 5000 })).jsonValue();
    await page.locator(`#${await id}`).tap();
    await page.waitForFunction(() => document.documentElement.classList.contains('side-open'));
    await sleep(400);
  };
  const chatsUrl = `${base}#pleiad/chats/${rootTurn.sessionId}`;
  for (const remembered of [true, false]) {
    const tag = remembered ? '（スレッドを開いた後）' : '（開いたスレッドの覚えなし）';
    if (!remembered) {   // 新しい箱（保存領域が空）で、bot 面の最初の開きを確かめる
      await ctx.close();
      ctx = await browser.newContext(ctxOptions);
      page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
    } else await page.goto('about:blank');   // 同じ URL への goto は読み直さない（脇が開いたまま残る）ので、いったん空にする
    await page.goto(chatsUrl, { waitUntil: 'load' });
    await closeOnboarding();
    await page.locator('#prompt').waitFor({ timeout: 15000 });
    await openDrawer();
    await page.locator('#faceChannels').tap();
    await sleep(1500);
    check(await isOpen(), `チャット → bot で脇は開いたまま${tag}`);
    check(await page.locator('#faceChannels').getAttribute('aria-pressed') === 'true', `bot の切り替えが選ばれている${tag}`);
    await page.locator('#faceChats').tap();
    await sleep(1200);
    check(await isOpen(), `bot → チャットで脇は開いたまま${tag}`);
  }

  // 行を人が選んだときだけ閉じて、その行が開く
  await page.goto('about:blank');
  await page.goto(chatsUrl, { waitUntil: 'load' });
  await closeOnboarding();
  await page.locator('#prompt').waitFor({ timeout: 15000 });
  await openDrawer();
  await page.locator('#faceChannels').tap();
  await sleep(1500);
  const botRow = page.locator('#groups .botsec-head', { hasText: 'マイケル' }).first();
  await botRow.waitFor({ timeout: 5000 });
  check(await isOpen(), 'bot の一覧が出ている間、脇は開いている');
  await botRow.tap();
  await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'), null, { timeout: 5000 });
  check(true, 'bot の行を押すと脇が閉じる');
  await page.waitForFunction((id) => decodeURIComponent(location.hash).includes(id), bot.dmChannelId, { timeout: 5000 });
  check(true, '押した bot（マイケル）の DM が開く');

  check(errors.length === 0, '画面の例外なし', errors);
  await ctx.close();
  console.log(results.map((r) => `  OK  ${r}`).join('\n'));
  console.log(`mobile-skill-tap-bot-switch: ${results.length} 件 通過`);
} catch (e) {
  console.log(results.map((r) => `  OK  ${r}`).join('\n'));
  console.error(`NG  ${e.message}`);
  if (process.env.SHOT_ON_FAIL) await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: process.env.SHOT_ON_FAIL }).catch(() => {});
  if (server) console.error(server.tail(20));
  process.exitCode = 1;
} finally {
  ws?.close();
  await browser?.close().catch(() => {});
  await server?.stop().catch(() => {});
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
