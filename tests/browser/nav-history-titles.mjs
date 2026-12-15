// 戻る・進むの履歴の一覧（PC の上の帯の履歴のボタン）に、本物のアプリで移った場所の本当の題が出ること。
//   ページを開く → チャンネルを開く → スレッドを開く → 題のある会話を開く、と画面を押して移り、
//   履歴の一覧の各行の題が、ページの題・チャンネルの名前（見出しと同じ「#名前」。スレッドもそのチャンネルの名前）・会話の題と完全に一致することを見る。
//   行が無いときも、題が種類の名前（「ページ」「チャンネル」「スレッド」「会話」）のままのときも、この一致で落ちる。
// 題を読む画面の要素は配線（web/client-wire/frame.mjs の describeRoute の screen）が探す。
// tests/browser/frame-nav-history.test.ts は題の決め方を jsdom で確かめるが、要素の探し方は試験の中に写している。
// こちらは本番の配線のまま動かすので、配線の要素の名前を書き違えると落ちる。
// 実行: npm run build:web の後に node tests/browser/nav-history-titles.mjs
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-nav-history-titles-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PAGE_TITLE = '四半期の計画';
const CHANNEL_NAME = '設計の相談';
const CHAT_TITLE = 'リリース前の確認';
let server, browser;

try {
  const cwd = path.join(scratch, 'work');
  const dataDir = path.join(scratch, 'data');
  fs.mkdirSync(cwd);
  fs.mkdirSync(dataDir);
  // ページは Pleiad Plus のログインが要るので、偽の Plus にログインしたホストを立て、ページは偽の Plus に置く（sidebar-rail.mjs と同じ）
  server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  const plusWorkspace = installFakePlusWorkspace(server.plus, { dir: path.join(scratch, 'plus') });
  const pageId = plusWorkspace.withStore((store) => store.createPage({ title: PAGE_TITLE }).id);
  const ws = await open({ port: server.port, token: server.token });
  let channel, root, sessionId;
  try {
    await ws.cmd('authLogin', { backend: 'fake' });
    await ws.cmd('completeSetup', { backend: 'fake', cwd });
    const invoke = (op, args) => ws.cmd('invoke', { op, args });
    await invoke('settings.set', { key: 'botEnabled', value: true });
    channel = await invoke('channels.create', { name: CHANNEL_NAME });
    root = await invoke('channels.post', { channelId: channel.id, text: 'スレッドの根' });
    await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: 'スレッドの返信' });
    sessionId = (await ws.runTurn({ backend: 'fake', cwd, prompt: 'echo:題を付ける会話' })).sessionId;
    await ws.cmd('setTitle', { sessionId, title: CHAT_TITLE });
  } finally { ws.close(); }

  const hashes = {
    page: `#pleiad/pages/${encodeURIComponent(pageId)}`,
    channel: `#pleiad/channels/channel/${encodeURIComponent(channel.id)}`,
    thread: `#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root.id)}`,
    chat: `#pleiad/chats/${encodeURIComponent(sessionId)}`,
  };
  // チャンネルの題は見出し（#channelsPageTitle）の字のまま、頭に「#」が付く（承認済みのモックも「#デザイン」）
  const expected = { page: PAGE_TITLE, channel: `#${CHANNEL_NAME}`, thread: `#${CHANNEL_NAME}`, chat: CHAT_TITLE };

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ja-JP' });
  // PC の窓の目印（デスクトップ版の殻が渡す window.plyDesktop）。これがあると上の帯に ‹ › と履歴のボタンが出る
  await context.addInitScript(() => { window.plyDesktop = { platform: 'win32', setTitleBar() {} }; });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}`);
  await page.waitForURL(/#pleiad\/chats/);
  await page.waitForFunction(() => document.documentElement.dataset.agentGate === 'off');
  await page.locator('#frameNavHistory .fnh-list').waitFor();
  const at = (hash) => page.waitForFunction((value) => location.hash === value, hash);

  // 1) ページ: 左の列の「ページ」から、ページの一覧の行を押す
  await page.locator('#facePages').click();
  await page.locator('#pagesList').getByRole('treeitem', { name: PAGE_TITLE, exact: true }).click();
  await at(hashes.page);
  await page.getByRole('textbox', { name: 'ページの題' }).waitFor();
  // 2) チャンネル: 左の列の「チャンネル」から、脇のチャンネルの行を押す
  await page.locator('#faceChannels').click();
  await page.locator(`[data-key="c:${channel.id}"][role="treeitem"]`).click();
  await at(hashes.channel);
  await page.locator(`#chFeed [data-post-id="${root.id}"] .thread-summary`).waitFor();
  // 3) スレッド: 投稿の下の返信の要約を押す
  await page.locator(`#chFeed [data-post-id="${root.id}"] .thread-summary`).click();
  await at(hashes.thread);
  await page.locator('#chThread .th-replies [data-post-id]').first().waitFor();
  // 4) 会話: 左の列の「チャット」から、題のある会話の行を押す
  await page.locator('#faceChats').click();
  await page.locator(`#groups .row[data-session="${sessionId}"]`).click();
  await at(hashes.chat);

  // PC の履歴の一覧を開き、行（data-hash）ごとの題を読む
  await page.locator('#frameNavHistory .fnh-list').click();
  await page.locator('.fnh-pop .fnh-item').first().waitFor();
  const rows = () => page.evaluate(() => [...document.querySelectorAll('.fnh-pop .fnh-item')]
    .map((row) => ({ hash: row.dataset.hash, title: row.querySelector('.fnh-title')?.textContent ?? '' })));
  let lastRows = [];   // 最後に読んだ一覧。落ちたときの手がかりに出す（通るときに読み直さない）
  const titles = async () => {
    lastRows = await rows();
    return Object.fromEntries(Object.entries(hashes).map(([kind, hash]) => [kind, lastRows.find((row) => row.hash === hash)?.title ?? null]));
  };
  // 題は移った後に描かれることがある（遅れて描かれた題は読み直す）。少しの間、揃うのを待つ
  let seen = await titles();
  for (const until = Date.now() + 5_000; Date.now() < until && JSON.stringify(seen) !== JSON.stringify(expected); await sleep(100)) seen = await titles();
  console.log('history titles', seen);
  // 行が無い（null）のも、題が種類の名前のままなのも、この完全一致で落ちる
  assert.deepEqual(seen, expected, `履歴の一覧の題が、ページの題・チャンネルの名前・会話の題（読んだ一覧: ${JSON.stringify(lastRows)}）`);
  await page.keyboard.press('Escape');

  // PC の窓でも、幅 700px 以下では上の帯を出さない。境界の 701px では出る
  const barVisible = () => page.evaluate(() => {
    const bar = document.querySelector('.fnh-bar');
    return Boolean(bar && getComputedStyle(bar).display !== 'none' && bar.getClientRects().length);
  });
  await page.setViewportSize({ width: 700, height: 900 });
  assert.equal(await barVisible(), false, '幅 700px では PC の帯が見えない');
  await page.setViewportSize({ width: 701, height: 900 });
  assert.equal(await barVisible(), true, '幅 701px では PC の帯が見える');
  await page.setViewportSize({ width: 1280, height: 900 });
  await context.close();
  assert.deepEqual(errors.map((message) => message.replaceAll(server.token, '[test token]')), []);
  console.log('OK history list: a page, a channel, a thread and a titled conversation show their real titles');
} finally {
  await browser?.close().catch(() => {});
  await server?.stop().catch((error) => console.log('server stop:', error.message));
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
