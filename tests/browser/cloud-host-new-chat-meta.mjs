// 止まっているクラウドを宛先に選んだ新しい会話で、最初の送信の後すぐ、開いている画面へ実際の会話の行を映す試験。
// 起こす前は入力欄が送る前の下書き（手元のエージェント・モデル）を持つ。返事が来たら、開き直さなくても
// 題・返事のエージェント・モデル・頭の ToDo が、その会話をクラウドから読んだ値と同じになる。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startCloudScreenFixture, cloudControl, chooseOrganization } from '../lib/cloud-host-screen.mjs';

const WAIT = { timeout: 20_000 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label) {
  const end = Date.now() + WAIT.timeout;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (last) return last;
    await sleep(150);
  }
  throw new Error(`timeout: ${label}${last === undefined ? '' : `: ${JSON.stringify(last)}`}`);
}

const scratch = await mkdtemp(path.join(os.tmpdir(), 'pleiad-cloud-new-chat-meta-'));
const modelFile = path.join(scratch, 'models.json');
await writeFile(modelFile, JSON.stringify({ models: {
  smart: { label: 'CloudSmart 1.0', note: 'cloud', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
} }));
const fixture = await startCloudScreenFixture({ remoteEnv: { PLEIAD_FAKE_MODELS: modelFile } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(fixture.initScript());
  const cloud = cloudControl(page, fixture.cloud.hostId);
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  await chooseOrganization(page, fixture.orgName);
  await page.locator('#faceChats').click();

  // 新しい会話の送り先を、止まっているクラウドにする
  await page.locator('#newSession').click();
  await page.locator('#cwdChip').click();
  const summary = page.locator('#cwdPop .host-picker-summary');
  if (await summary.isVisible()) await summary.click();
  const cloudRow = page.locator('#cwdPop .host-picker-row').filter({ hasText: `${fixture.orgName} Cloud` }).first();
  await cloudRow.waitFor(WAIT);
  await cloudRow.click();
  await until(async () => (await page.locator('#cwdChip').innerText()).includes(`${fixture.orgName} Cloud`), 'cloud selected as the main host');

  // 最初の送信で起こし、起きたら返事が来る
  const text = 'meta sync first send';
  await page.locator('#prompt').fill(text);
  await page.locator('#send').click();
  await until(async () => (await cloud.wakes()) === 1, 'wake once on first send');
  await cloud.ready();
  await page.locator('#thread').getByText(text, { exact: false }).first().waitFor(WAIT);

  // 直接接続の listSessions は個人の一覧になる。組織の一覧から会話を探し、モデルも含む行を読む。
  const created = await until(async () => {
    const { rows } = await fixture.cloud.client.cmd('invoke', { op: 'rows.list', workspaceId: fixture.tenantId, args: { limit: 50 } });
    const row = rows.find(item => item.id !== fixture.cloud.sharedId && item.workspaceId === fixture.tenantId);
    if (!row?.title) return null;
    return fixture.cloud.client.cmd('invoke', { op: 'sessions.get', args: { sessionId: row.id } });
  }, 'created cloud session with its generated title');

  // 開き直さず、上の題・返事のエージェント・モデル・頭の ToDo が実際の会話の値になる
  // 実際の会話の行も、画面に出た値と同じ backend/model を持つ
  assert.equal(created.backend, 'pleiad-agent');
  assert.notEqual(created.model, 'fast');

  await page.waitForFunction((title) => document.querySelector('#titleEdit')?.value === title, created.title, WAIT);
  await page.waitForFunction(() => [...document.querySelectorAll('#thread .m.ai')].some(row =>
    row.querySelector(':scope > .who > span:not(.row-be)')?.textContent === 'Pleiad Agent' && row.querySelector(':scope > .who .row-be-pleiad-agent')), null, WAIT);
  await page.waitForFunction(([backend, model]) => {
    const chip = document.querySelector('#modelChip');
    return chip?.dataset.backend === backend && (chip.dataset.value ?? '') === model && chip.textContent.includes('CloudSmart 1.0');
  }, [created.backend, created.model ?? ''], WAIT);
  await page.locator('#todoEntry').waitFor({ state: 'visible', timeout: WAIT.timeout });

  assert.deepEqual(pageErrors, []);
  console.log('PASS  止まったクラウドへの最初の送信の後、開いている画面へ実際の会話の行を映す');
} finally {
  await browser?.close();
  await fixture.close();
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
