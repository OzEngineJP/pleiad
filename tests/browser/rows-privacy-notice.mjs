// 一覧の行を保存する前のプライバシー案内を、本物のサーバーとブラウザーで確かめる。
// 実行: ROWS_NOTICE_SHOTS=<dir> node tests/browser/rows-privacy-notice.mjs
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { createRelay, openRows } from '../../relay/server.mjs';
import { startRig, waitUntil } from '../lib/child-modal-rig.mjs';

const shots = process.env.ROWS_NOTICE_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const secret = crypto.randomBytes(32).toString('base64url');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-rows-notice-relay-'));
const rows = await openRows({ dataDir: path.join(base, 'rows') });
const relay = createRelay({ enrollSecret: secret, logger: () => {}, rows });
const relayUrl = `http://127.0.0.1:${(await relay.listen(0, '127.0.0.1')).port}`;

const feedHash = id => '#pleiad/channels/channel/' + encodeURIComponent(id);
const threadHash = (id, threadId) => `${feedHash(id)}/${encodeURIComponent(threadId)}`;
const closeOnboarding = page => page.evaluate(() => document.getElementById('onboardingDialog')?.close());
// 中継のサーバーにつながると、データを移すかを 1 回聞く窓が出る。つながった知らせより後に出るので、出るのを待って断る
async function keepOnThisPc(page) {
  const dialog = page.locator('dialog.wp-move-dialog');
  await dialog.getByRole('button', { name: 'この PC のまま使う' }).click();
  await dialog.waitFor({ state: 'detached' });
}
const hostParent = page => page.evaluate(() => document.getElementById('rowsPrivacyHost')?.parentElement?.id ?? null);
// 起動時の判定がボードへ移る前の入力欄を見て、案内が Chats に残った状態を再現する
const putHostInChat = page => page.evaluate(() => document.getElementById('composer')?.append(document.getElementById('rowsPrivacyHost')));
const visible = page => page.evaluate(() => {
  const node = document.getElementById('rowsPrivacyNotice');
  return Boolean(node && !node.hidden && Number(getComputedStyle(node).opacity) > 0.9);
});
// 実装と同じ判定: 文の上下の中央を取ったとき、いちばん上にある物が案内の文である
const shown = page => page.evaluate(() => {
  const text = document.getElementById('rowsPrivacyNoticeText');
  if (!text || document.visibilityState !== 'visible' || !document.hasFocus()) return false;
  const { left, width, top, bottom } = text.getBoundingClientRect();
  return [top + 1, bottom - 1].every(y => text.contains(document.elementFromPoint(left + width / 2, y)));
});
const shownDetail = page => page.evaluate(() => {
  const text = document.getElementById('rowsPrivacyNoticeText');
  if (!text) return { missing: true };
  const r = text.getBoundingClientRect();
  const pick = y => {
    const n = document.elementFromPoint(r.left + r.width / 2, y);
    return n ? `${n.id || n.className || n.tagName}` : 'null';
  };
  return { focus: document.hasFocus(), visibility: document.visibilityState, rect: r.toJSON(), top: pick(r.top + 1), bottom: pick(r.bottom - 1), parent: document.getElementById('rowsPrivacyHost')?.parentElement?.id };
});
const updatePromptVisible = page => page.evaluate(() => {
  const node = document.getElementById('updatePrompt');
  return Boolean(node && !node.hidden && Number(getComputedStyle(node).opacity) > 0.9);
});

async function addDesktopUpdate(rig) {
  await rig.ctx.addInitScript(() => {
    const state = {
      version: '0.49.4', phase: 'downloaded', enabled: true, target: '9.9.9', progress: 100,
      channel: 'stable', autoCheck: true, autoDownload: true, releases: [],
    };
    window.pleiadDesktop = {
      update: () => Promise.resolve(state),
      onUpdate: () => () => {},
    };
  });
}

const connectRelay = rig => rig.client.cmd('setRemoteSettings', { relayUrl, enrollSecret: secret, enabled: true, hostName: 'rows-browser' });

async function makePlace(rig) {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'rows-notice' });
  const root = await invoke('channels.post', { channelId: channel.id, text: '案内の置き場を確かめる根の投稿' });
  await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: 'スレッドの返信' });
  return { invoke, channel, root };
}

const destinations = async rig => (await rig.client.cmd('remoteStatus')).rowsNotice?.destinations ?? [];
const waitForDestination = async (rig, on, label) => waitUntil(async () => (await destinations(rig)).includes('relay') === on, label, 15_000, 100);

async function openPlace(rig, hash, selector) {
  await rig.page.goto('about:blank');
  await rig.page.goto(rig.url + hash, { waitUntil: 'load' });
  await rig.page.waitForSelector(selector, { timeout: 30_000 });
  await rig.page.waitForTimeout(300);
  await closeOnboarding(rig.page);
}

async function checkShape(rig, place) {
  const { page } = rig;
  const shape = () => page.evaluate(() => {
    const node = document.getElementById('rowsPrivacyNotice');
    const text = document.getElementById('rowsPrivacyNoticeText');
    const host = document.getElementById('rowsPrivacyHost');
    const composer = host?.parentElement;
    const box = node.getBoundingClientRect();
    const input = composer?.querySelector(':scope > .cbox')?.getBoundingClientRect();
    const dest = composer?.querySelector(':scope > .bd-dest')?.getBoundingClientRect();
    const others = [...document.querySelectorAll('#updateNotice,#updatePrompt')].filter(x => x !== node && !x.hidden).map(x => x.getBoundingClientRect());
    const cross = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    return {
      box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height },
      composer: composer?.id ?? '',
      textCut: text.scrollWidth > text.clientWidth + 1 || text.scrollHeight > text.clientHeight + 1,
      inWindow: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
      overlaps: others.some(r => cross(box, r)),
      overlapsInput: Boolean(input && cross(box, input)),
      overlapsDest: Boolean(dest && cross(box, dest)),
    };
  });
  for (const [width, theme] of [[390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']]) {
    await page.setViewportSize({ width, height: width === 390 ? 760 : 800 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(value => { if (value === 'dark') document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme; }, theme);
    await page.waitForTimeout(350);
    if (shots) await page.screenshot({ path: path.join(shots, `notice-${place}-${width}-${theme}.png`) });
    assert.equal(await shown(page), true, `notice is visibly on top at ${place}/${width}/${theme}`);
    const got = await shape();
    assert.equal(got.textCut, false, `text is not cut at ${place}/${width}/${theme}`);
    assert.equal(got.inWindow, true, `notice is inside the window at ${place}/${width}/${theme}: ${JSON.stringify(got.box)}`);
    assert.equal(got.overlaps, false, `notice does not overlap another notice at ${place}/${width}/${theme}`);
    assert.equal(got.overlapsInput, false, `notice does not overlap the input box at ${place}/${width}/${theme}`);
    assert.equal(got.overlapsDest, false, `notice does not overlap the board destination row at ${place}/${width}/${theme}`);
    if (shots) await page.screenshot({ path: path.join(shots, `notice-${place}-${width}-${theme}.png`) });
    console.log(`  OK  ${place} ${width}px ${theme}: ${Math.round(got.box.width)}x${Math.round(got.box.height)} in ${got.composer}`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => delete document.documentElement.dataset.theme);
}

async function checkPlaces() {
  const rig = await startRig({ tag: 'rows-privacy-notice', viewport: { width: 1280, height: 800 } });
  const failures = [];
  const check = async (label, fn) => { try { await fn(); } catch (error) { failures.push(`${label}: ${error.message}`); } };
  try {
    await addDesktopUpdate(rig);
    await rig.ctx.addInitScript(() => {
      try { localStorage.setItem('pleiad-channel-view', JSON.stringify({ view: 'board' })); } catch { /* 覚えないだけ */ }
    });
    const { channel, root } = await makePlace(rig);
    await openPlace(rig, feedHash(channel.id), '.bd-host');
    await connectRelay(rig);
    await waitForDestination(rig, true, '中継の案内の対象');
    await keepOnThisPc(rig.page);
    const viewSwitch = rig.page.locator('#channelsView .top .ch-view-seg');

    await check('(5) ボードで読み込み、Chats に残った案内は投稿への切り替えで出す', async () => {
      await waitUntil(() => visible(rig.page), 'ボードの背後で案内の要素は出ている', 5_000, 100);
      assert.equal(await shown(rig.page), false, '閉じたボードの入力欄では見えない');
      await putHostInChat(rig.page);
      await viewSwitch.locator('[data-view=posts]').click();
      await waitUntil(() => shown(rig.page), '投稿へ切り替えると案内が見える', 5_000, 100);
      assert.equal(await hostParent(rig.page), 'chFeedComposer', '案内の入れ物は流れの入力欄');
    });

    await closeOnboarding(rig.page);
    await rig.page.locator('#faceChats').click();
    await rig.page.waitForSelector('#prompt', { timeout: 10_000 });
    await check('(1) 更新の案内が出ていてもプライバシー案内を出す', async () => {
      await waitUntil(() => visible(rig.page), 'プライバシー案内が出る', 5_000, 100);
      assert.equal(await updatePromptVisible(rig.page), true, '更新準備の案内も出ている');
      assert.equal(await shown(rig.page), true, `プライバシー案内が最前面にある ${JSON.stringify(await shownDetail(rig.page))}`);
      assert.equal(await hostParent(rig.page), 'composer', '案内の入れ物はチャットの入力欄');
    });
    if (!failures.length) await checkShape(rig, 'chat');

    await rig.page.locator('#faceChannels').click();
    await rig.page.evaluate(id => document.dispatchEvent(new CustomEvent('channels:show', { detail: { kind: 'channel', id } })), channel.id);
    await rig.page.waitForSelector('#chFeedComposer', { timeout: 10_000 });
    await check('(2) チャンネルの流れでは流れの入力欄の上に出す', async () => {
      await waitUntil(() => shown(rig.page), 'チャンネルで案内が見える', 5_000, 100);
      assert.equal(await hostParent(rig.page), 'chFeedComposer', '案内の入れ物は流れの入力欄');
    });
    if (!failures.length) await checkShape(rig, 'channel');

    await viewSwitch.locator('[data-view=board]').click();
    await rig.page.locator('.bd-host').waitFor();
    await check('(6) Chats に残った案内はボードの＋で開いた入力欄の上に出す', async () => {
      await putHostInChat(rig.page);
      await rig.page.locator('.bd-host [data-board-group=""] .bd-new').click();
      await rig.page.locator('#chFeed .bd-compose.open').waitFor();
      await waitUntil(() => shown(rig.page), 'ボードの入力欄で案内が見える', 5_000, 100);
      assert.equal(await hostParent(rig.page), 'chFeedComposer', '案内の入れ物はボードへ移った流れの入力欄');
    });
    if (!failures.length) await checkShape(rig, 'board');
    await rig.page.locator('#chFeed .bd-dest .bd-x').click();
    await rig.page.waitForFunction(() => !document.querySelector('#chFeed .bd-compose.open'));
    assert.equal(await shown(rig.page), false, 'ボードの入力欄を閉じると案内は見えない');
    await viewSwitch.locator('[data-view=posts]').click();
    await rig.page.locator(`#chFeed [data-post-id="${root.id}"] .thread-summary`).waitFor();

    await rig.page.locator(`#chFeed [data-post-id="${root.id}"] .thread-summary`).click();
    await rig.page.waitForSelector('#thComposer', { timeout: 10_000 });
    await check('(3) スレッドではスレッドの入力欄の上に出す', async () => {
      await waitUntil(() => shown(rig.page), 'スレッドで案内が見える', 5_000, 100);
      assert.equal(await hostParent(rig.page), 'thComposer', '案内の入れ物はスレッドの入力欄');
    });
    if (!failures.length) await checkShape(rig, 'thread');

    await closeOnboarding(rig.page);
    await rig.page.locator('#faceChats').click();
    await rig.page.waitForSelector('#prompt', { timeout: 10_000 });
    await check('(7) チャンネルからチャットへ戻るとチャットの入力欄の上に出す', async () => {
      await waitUntil(() => shown(rig.page), 'チャットへ戻ると案内が見える', 5_000, 100);
      assert.equal(await hostParent(rig.page), 'composer', '案内の入れ物はチャットの入力欄');
    });

    assert.deepEqual(rig.pageErrors, []);
    assert.deepEqual(failures, [], failures.join('\n'));
  } finally {
    await rig.close();
  }
}

async function checkCoveredSettings() {
  const rig = await startRig({ tag: 'rows-privacy-notice-cover', viewport: { width: 1280, height: 800 } });
  try {
    await makePlace(rig);
    await openPlace(rig, '#pleiad/chats', '#prompt');
    await rig.page.locator('#settings').click();
    await rig.page.waitForSelector('#backToChat', { timeout: 10_000 });
    // 設定で覆ってからつなぐ。先につなぐと、設定を開く前に案内が見えることがある
    await connectRelay(rig);
    await waitForDestination(rig, true, '設定の背後で中継の案内の対象');
    await keepOnThisPc(rig.page);
    await waitUntil(() => visible(rig.page), '設定の背後で案内の要素は出ている', 15_000, 100);
    await rig.page.waitForTimeout(400);
    assert.equal((await destinations(rig)).includes('relay'), true, '(4) 設定に覆われている間は rowsNoticeShown を書かない');
    await rig.page.locator('#backToChat').click();
    await waitUntil(() => shown(rig.page), '(4) チャットへ戻ると案内が見える', 15_000, 100);
    await waitForDestination(rig, false, '(4) チャットへ戻って見えたら rowsNoticeShown を書く');
    assert.deepEqual(rig.pageErrors, []);
  } finally {
    await rig.close();
  }
}

try {
  await checkPlaces();
  await checkCoveredSettings();
} finally {
  await relay.close();
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
