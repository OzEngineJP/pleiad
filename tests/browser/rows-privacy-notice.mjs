// 一覧の行を保存する前のプライバシー案内を、本物のサーバーとブラウザーで確かめる。
// 実行: ROWS_NOTICE_SHOTS=<dir> node tests/browser/rows-privacy-notice.mjs
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { createRelay, openRows } from '../../relay/server.mjs';
import { startRig, makeRoot, waitUntil } from '../lib/child-modal-rig.mjs';

const shots = process.env.ROWS_NOTICE_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const secret = crypto.randomBytes(32).toString('base64url');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-rows-notice-relay-'));
const rows = await openRows({ dataDir: path.join(base, 'rows') });
const relay = createRelay({ enrollSecret: secret, logger: () => {}, rows });
const relayUrl = `http://127.0.0.1:${(await relay.listen(0, '127.0.0.1')).port}`;
const rig = await startRig({ tag: 'rows-privacy-notice', viewport: { width: 1280, height: 800 } });
const { page } = rig;
const visible = () => page.evaluate(() => {
  const node = document.getElementById('rowsPrivacyNotice');
  return Boolean(node && !node.hidden && Number(getComputedStyle(node).opacity) > 0.9);
});
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'rows-notice' });
  await makeRoot(rig, 'echo:行の案内の会話');
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id), { waitUntil: 'load' });
  await page.waitForSelector('#channelsView', { timeout: 30_000 });
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await rig.client.cmd('setRemoteSettings', { relayUrl, enrollSecret: secret, enabled: true, hostName: 'rows-browser' });
  const destinations = async () => (await rig.client.cmd('remoteStatus')).rowsNotice?.destinations ?? [];
  const coveredWrite = async label => {
    await waitUntil(async () => await page.evaluate(() => !document.getElementById('rowsPrivacyNotice')?.hidden), `${label}: 案内の要素`);
    await page.waitForTimeout(400);
    assert.equal((await destinations()).includes('relay'), true, `${label}: 覆われている間は rowsNoticeShown を書かない`);
  };
  await waitUntil(async () => (await destinations()).includes('relay'), '中継の案内の対象');
  await coveredWrite('チャンネル');
  await page.locator('#settings').click();
  await page.waitForSelector('#backToChat', { timeout: 10_000 });
  await coveredWrite('設定');
  await page.locator('#backToChat').click();
  await page.evaluate(() => localStorage.clear());
  await page.goto(rig.url, { waitUntil: 'load' });
  await page.waitForSelector('#prompt', { timeout: 30_000 });
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await waitUntil(async () => !(await destinations()).includes('relay'), 'チャットへ戻って見えたら rowsNoticeShown を書く', 15_000, 100);
  await waitUntil(visible, 'プライバシー案内が出る', 15_000, 100);
  const noticeText = await page.locator('#rowsPrivacyNoticeText').textContent();
  assert.match(noticeText, /自分の中継サーバー/);
  assert.match(noticeText, /これまでどおり PC にだけ保存されます/);
  const shape = () => page.evaluate(() => {
    const node = document.getElementById('rowsPrivacyNotice');
    const text = document.getElementById('rowsPrivacyNoticeText');
    const box = node.getBoundingClientRect();
    const others = [...document.querySelectorAll('#updateNotice,#updatePrompt')].filter(x => x !== node && !x.hidden).map(x => x.getBoundingClientRect());
    return {
      box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height },
      textCut: text.scrollWidth > text.clientWidth + 1 || text.scrollHeight > text.clientHeight + 1,
      inWindow: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
      overlaps: others.some(r => box.left < r.right && box.right > r.left && box.top < r.bottom && box.bottom > r.top),
    };
  });
  for (const [width, theme] of [[390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']]) {
    await page.setViewportSize({ width, height: width === 390 ? 760 : 800 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(value => { if (value === 'dark') document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme; }, theme);
    await page.waitForTimeout(350);
    assert.equal(await visible(), true, `notice is visible at ${width}/${theme}`);
    const got = await shape();
    assert.equal(got.textCut, false, `text is not cut at ${width}/${theme}`);
    assert.equal(got.inWindow, true, `notice is inside the window at ${width}/${theme}: ${JSON.stringify(got.box)}`);
    assert.equal(got.overlaps, false, `notice does not overlap another notice at ${width}/${theme}`);
    if (shots) await page.screenshot({ path: path.join(shots, `rows-privacy-notice-${width}-${theme}.png`) });
    console.log(`  OK  ${width}px ${theme}: ${Math.round(got.box.width)}x${Math.round(got.box.height)}`);
  }
  assert.deepEqual(rig.pageErrors, []);
} finally {
  await rig.close();
  await relay.close();
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
