// 前の会話が開く起動でも、新規チャットの保存は前の会話の入力欄とは別。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startCloudScreenFixture, chooseOrganization, cloudControl } from '../lib/cloud-host-screen.mjs';

const failures = [];
for (const state of ['stopped', 'ready']) {
  const fixture = await startCloudScreenFixture({ state });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
    const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    await context.addInitScript(fixture.initScript());
    let page = await context.newPage();
    const ready = async () => {
      await page.locator('html[data-agent-gate="off"]').waitFor();
      const later = page.getByRole('button', { name: 'あとで', exact: true });
      if (await later.isVisible()) await later.click();
    };
    await page.goto(fixture.url);
    await ready();
    await chooseOrganization(page, fixture.orgName);
    await page.locator('#faceChats').click();
    await page.locator('#newSession').click();
    const text = '書きかけ';
    await page.locator('#prompt').fill(text);
    // 添付の保存だけは接続が要る。再読み込みで試験の橋は指定した状態に戻る。
    await cloudControl(page, fixture.cloud.hostId).ready();
    await page.locator('#fileIn').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('draft') });
    const saved = () => {
      const key = Object.keys(localStorage).find(k => k.endsWith('pleiad-drafts-v1'));
      const draft = new Map(JSON.parse(localStorage.getItem(key) ?? '[]')).get('');
      return draft?.attached?.length && draft.text;
    };
    await page.waitForFunction(saved);
    const original = await page.evaluate(saved);
    assert.ok(original.includes(text));
    const restored = () => page.evaluate(text => document.querySelector('#prompt').value.includes(text)
      && document.querySelector('#cbox').textContent.includes('note.txt'), text);
    // 会話の指定が無く、新規チャットに直接戻る場合。
    await page.reload();
    await ready();
    await page.waitForFunction(text => document.querySelector('#prompt')?.value.includes(text), text, { timeout: 8000 });
    if (!await restored() || await page.evaluate(saved) !== original) failures.push(state + ' direct');
    // 前の会話のアドレスを復元する。新規チャットを離れる操作は挟まない。
    await page.evaluate(id => history.replaceState(null, '', '#pleiad/chats/' + id), fixture.sharedId);
    await page.reload();
    await ready();
    await page.locator('#thread .m').first().waitFor();
    assert.equal(await page.locator('#prompt').evaluate(el => el.value), '');
    if (await page.evaluate(saved) !== original) failures.push(state + ' reload');
    await page.locator('#newSession').click();
    if (!await restored()) failures.push(state + ' new');
    await page.close();
    page = await context.newPage();
    await page.goto(fixture.url + '#pleiad/chats/' + fixture.sharedId);
    await ready();
    await page.locator('#thread .m').first().waitFor();
    await page.locator('#newSession').click();
    if (!await restored()) failures.push(state + ' reopen');
  } finally {
    await browser?.close();
    await fixture.close();
  }
}
assert.deepEqual(failures, []);
