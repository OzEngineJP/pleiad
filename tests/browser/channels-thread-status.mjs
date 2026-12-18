// node tests/browser/channels-thread-status.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// チャンネルの流れの根の投稿を実ブラウザーで確かめる:
// 長い本文は 3 行ほどで切って下をぼかし、押すとスレッドを開く／返信の数と状態の札を投稿の下に並べる／
// 投稿の ⋯ の「状態を変更」と札から状態を替える（channels.organizeThreads に届く）／アーカイブは確かめずに動かし「元に戻す」で戻る。
import assert from 'node:assert/strict';
import { startRig } from '../lib/child-modal-rig.mjs';

const menu = '.pop.menu.shared-popover';
const rig = await startRig({ tag: 'channels-thread-status' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Thread status' });
  const long = await invoke('channels.post', { channelId: channel.id, text: Array.from({ length: 12 }, (_, i) => `長い本文の ${i + 1} 行目`).join('\n') });
  const short = await invoke('channels.post', { channelId: channel.id, text: '短い根の投稿' });
  await invoke('channels.post', { channelId: channel.id, threadId: short.id, text: 'スレッドの返信' });
  const statusOf = async (id) => (await invoke('channels.threads', { channelId: channel.id, perChannel: 50, everyRoot: true })).threads.find((r) => r.threadId === id)?.statusId ?? '';
  const page = rig.page;
  const post = (id) => page.locator(`#chFeed .post[data-post-id="${id}"]`);
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id));
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await post(short.id).waitFor();

  // ---- 先見せ: 長い本文は切ってぼかし、短い本文は切らない
  await page.waitForFunction((id) => document.querySelector(`#chFeed .post[data-post-id="${id}"] .post-body`)?.classList.contains('cut'), long.id);
  const cut = await post(long.id).locator('.post-body').evaluate((n) => ({ h: n.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(n).lineHeight), mask: getComputedStyle(n).maskImage || getComputedStyle(n).webkitMaskImage }));
  assert.ok(cut.h <= cut.lh * 3.6 && cut.h >= cut.lh * 2.5, `長い本文は 3 行ほどで切る（${cut.h}px・行 ${cut.lh}px）`);
  assert.match(cut.mask, /gradient/, '切った本文の下はぼかす');
  assert.equal(await post(short.id).locator('.post-body.cut').count(), 0, '短い本文は切らない');

  // ---- 返信の数。状態が無いうちは札を出さない
  const foot = post(short.id).locator('.post-foot');
  await foot.locator('.thread-summary').waitFor();
  assert.match(await foot.locator('.ts-count').textContent(), /1 件の返信/, '返信の数を投稿の下に出す');
  assert.equal(await foot.locator('.ts-chip').count(), 0, '状態なしのスレッドに札は出さない');

  // ---- 投稿の ⋯（右クリック）の「状態を変更」から新しい状態を作って移す
  await post(short.id).click({ button: 'right', position: { x: 80, y: 12 } });
  await page.locator(`${menu} .li`, { hasText: '状態を変更' }).click();
  const child = page.locator('.pop.menu.shared-menu-child');
  await child.waitFor();
  assert.ok((await child.locator('.li', { hasText: '状態なし' }).getAttribute('class')).includes('on'), '今の状態（状態なし）に印が付く');
  await child.locator('.li', { hasText: '新しい状態を作る' }).click();
  const field = page.locator('.pop.menu input.field').last();
  await field.fill('確認待ち');
  await field.press('Enter');
  const chip = foot.locator('.ts-chip');
  await chip.waitFor();
  assert.match(await chip.textContent(), /確認待ち/, '作った状態の札が投稿の下に出る');
  const made = await statusOf(short.id);
  assert.ok(made && made !== 'archive', 'スレッドが作った状態に移る');

  // ---- 札を押すと状態の一覧が開き、状態なしへ戻せる
  await chip.click();
  assert.equal(await chip.getAttribute('aria-expanded'), 'true', '開いている間は札が開いた印を持つ');
  await page.locator(`${menu} .li`, { hasText: '状態なし' }).click();
  await chip.waitFor({ state: 'detached' });
  assert.equal(await statusOf(short.id), '', '札のメニューから状態なしへ戻る');

  // ---- アーカイブは確かめずに動かし、元に戻せる
  await post(long.id).click({ button: 'right', position: { x: 80, y: 12 } });
  await page.locator(`${menu} .li`, { hasText: /^アーカイブ$/ }).click();
  const toast = page.locator('.file-toast');
  await toast.locator('.file-toast-text', { hasText: 'スレッドをアーカイブしました' }).waitFor();
  assert.equal(await statusOf(long.id), 'archive', 'アーカイブへ移る');
  await toast.locator('.file-toast-action').click();
  for (let i = 0; i < 20 && await statusOf(long.id) === 'archive'; i++) await page.waitForTimeout(100);
  assert.equal(await statusOf(long.id), '', '元に戻すで前の状態へ戻る');

  // ---- スレッドの情報（返信・状態）がある根の投稿も、アーカイブすると読み込み直さずに流れから消え、元に戻すと戻る
  await toast.waitFor({ state: 'detached' }).catch(() => {});
  await post(short.id).click({ button: 'right', position: { x: 80, y: 12 } });
  await page.locator(`${menu} .li`, { hasText: /^アーカイブ$/ }).click();
  await toast.locator('.file-toast-text', { hasText: 'スレッドをアーカイブしました' }).waitFor();
  await post(short.id).waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await statusOf(short.id), 'archive', '返信のあるスレッドもアーカイブへ移る');
  await toast.locator('.file-toast-action').click();
  await post(short.id).waitFor({ timeout: 5000 });
  assert.equal(await statusOf(short.id), '', '元に戻すで流れへ戻る');

  // ---- 切った本文を押すとスレッドを開く
  await post(long.id).locator('.post-body').click({ position: { x: 40, y: 8 } });
  await page.waitForFunction((id) => location.hash.includes(encodeURIComponent(id)), long.id);
  await page.locator('#chThread [data-post-id]').first().waitFor();

  assert.deepEqual(rig.pageErrors, []);
  console.log('channels-thread-status: ok');
} finally { await rig.close(); }
