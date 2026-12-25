import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { closeChildModal, delegateChild, makeRoot, openChildModal, startRig, waitChildDone, waitUntil } from '../lib/child-modal-rig.mjs';

const shots = process.env.USAGE_BAR_SHOTS;
await fs.mkdir('temporary', { recursive: true });
const temp = await fs.mkdtemp(path.resolve('temporary', 'usage-quota-'));
const quotaFile = path.join(temp, 'quota.json');
let rig;
try {
  const checkedAt = new Date(Date.now() - 60_000).toISOString();
  await fs.writeFile(quotaFile, JSON.stringify({ accounts: [
    { accountId: null, label: 'CLI', reason: 'timeout', staleSince: checkedAt, windows: [
      { label: '週次', minutes: 10080, usedPercent: 91, resetsAt: new Date(Date.now() + 3600_000).toISOString() },
      { label: '5時間', minutes: 300, usedPercent: 38, resetsAt: new Date(Date.now() + 3600_000).toISOString() },
    ] },
    { accountId: 'other', label: 'Other', windows: [
      { label: '週次', minutes: 10080, usedPercent: 38, resetsAt: new Date(Date.now() + 3600_000).toISOString() },
    ] },
  ] }));
  rig = await startRig({ tag: 'usage-bar', viewport: { width: 1440, height: 800 }, env: { PLEIAD_FAKE_QUOTA: quotaFile } });
  const { client, page } = rig;
  const invoke = (op, args) => client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '試験用' });
  const channel = await invoke('channels.create', { name: 'usage-bar', members: [bot.id] });
  const root = await invoke('channels.post', { channelId: channel.id, text: '@Owl usage bar test' });
  await waitUntil(async () => (await invoke('channels.read', { channelId: channel.id, threadId: root.id }))
    .posts.some(post => post.turn?.botId === bot.id && post.state === 'done'), 'bot reply');

  const dmRoot = await invoke('channels.post', { channelId: bot.dmChannelId, text: 'usage bar test' });
  await waitUntil(async () => (await invoke('channels.read', { channelId: bot.dmChannelId, threadId: dmRoot.id }))
    .posts.some(post => post.turn?.botId === bot.id && post.state === 'done'), 'bot DM reply');

  const parent = await makeRoot(rig);
  const { taskId } = await delegateChild(rig, parent, { title: '使用量の確認', task: 'echo:確認しました' });
  await waitChildDone(rig, taskId);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(rig.url);
  const later = page.locator('#closeOnboarding');
  if (await later.isVisible()) await later.click();
  const show = (...ids) => page.goto(rig.url + '#pleiad/channels/channel/' + ids.map(encodeURIComponent).join('/'));
  async function verify(name, id) {
    const chip = page.locator(`#${id}`);
    await page.waitForFunction(id => document.getElementById(id)?.querySelector('.pc')?.textContent === '91%', id);
    await chip.waitFor();
    if (shots) await page.screenshot({ path: path.join(shots, `${name}-after.png`), animations: 'disabled' });
    assert.equal(await chip.locator('.usage-mini i').evaluate(el => el.style.width), '91%');
    assert.match(await chip.getAttribute('class'), /\bdim\b/);
    await chip.click();
    const pop = page.locator(`#${await chip.getAttribute('aria-controls')}`);
    await pop.waitFor();
    assert.equal(await pop.locator('.usage-agent [role=meter]').first().getAttribute('aria-valuenow'), '91');
    if (shots) await page.screenshot({ path: path.join(shots, name + '-open.png') });
    const labels = pop.locator('.usage-rows').first().locator('.wl');
    assert.equal(await labels.count(), 2);
    for (const label of await labels.all()) {
      assert.equal(await label.evaluate(el => getComputedStyle(el).position), 'static');
      assert.equal(await label.evaluate(el => getComputedStyle(el).boxShadow), 'none');
    }
    if (name === 'modal') {
      assert.equal(await pop.evaluate(el => el.parentElement.id), 'workDialog');
      assert.ok((await pop.boundingBox()).width <= 340);
      await closeChildModal(rig);
      await page.waitForFunction(() => document.querySelector('#wkUsagePop').hidden, null, { timeout: 3000 });
      assert.equal(await page.locator('.usage-sheet[open]').count(), 0);
      assert.equal(await chip.getAttribute('aria-expanded'), 'false');
      if (shots) await page.screenshot({ path: path.join(shots, 'closed.png') });
      return;
    }
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'hidden' });
    assert.equal(await chip.evaluate(el => document.activeElement === el), true);
  }
  await verify('chat', 'usageChip');
  await openChildModal(rig, parent, taskId);
  await verify('modal', 'wkUsageChip');
  await show(channel.id, root.id);
  await page.locator('#thPrompt').waitFor();
  await page.locator('#chThread .th-replies [data-post-id]').first().waitFor();
  await verify('thread', 'thUsageChip');
  assert.equal(await page.locator('#chFeedUsageChip').isHidden(), true, 'The channel feed has no single recipient');
  await show(bot.dmChannelId);
  await page.locator('#chFeedPrompt').waitFor();
  await page.locator('#chDeck[data-deck="feed"]:not(.moving)').waitFor();
  assert.equal(await page.locator('#thUsageChip').isHidden(), true, 'The closed thread has no visible usage bar');
  assert.equal(await page.locator('#chFeedUsageChip').isHidden(), true, 'The DM feed shows usage only inside a thread');
  await show(bot.dmChannelId, dmRoot.id);
  await page.locator(`#chThread [data-post-id="${dmRoot.id}"]`).waitFor();
  await verify('dm', 'thUsageChip');
  assert.deepEqual(rig.pageErrors, []);
  console.log('Usage bar: chat, child modal, channel thread and DM thread');
} finally {
  await rig?.close();
  await fs.rm(temp, { recursive: true, force: true });
}
