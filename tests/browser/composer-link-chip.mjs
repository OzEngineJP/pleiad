// 入力欄に貼った・打った発言リンクを、送った後の発言と同じ「🔗 行き先の名前」の札で見せる（web/md-editor.mjs）を実ブラウザーで確かめる。
//   - 貼ったリンクは札になる（字は行き先の名前。送る字・下書きは URL のまま）。読み上げは「リンク: …」。札の下にプレビューの札も出る
//   - ← → は札を 1 字として飛び越す。札の隣の Backspace / Delete は 1 回で札ごと消え、プレビューも消える。Ctrl+Z / Ctrl+Shift+Z でそろって戻る・消える
//   - 札の後ろに英数字を打つと間に空白が入る。コピーは URL の字、貼り直すとまた札になる
//   - 手で打っている間は字のまま。空白を打つか、入力欄から離れると札になる
//   - プレビューの ✕ は札を <URL> の書き方に変え、プレビューが消える（元に戻すで戻る）
//   - 名前を読めないリンクは短い住所のまま札になる。コードの中の URL は札にしない
// 実行: node tests/browser/composer-link-chip.mjs（先に npm run build:web。PW_CORE・PW_CHROMIUM は child-modal-rig.mjs に従う）
//   SHOTS=<フォルダー> を付けると、1280・360・ライト・ダークの画面を撮る
import '../lib/source-read-guard.cjs';
import fs from 'node:fs';
import path from 'node:path';
import { startRig, waitUntil, sleep } from '../lib/child-modal-rig.mjs';

const results = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label} ${JSON.stringify(detail ?? '')}`); results.push(label); };
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const rig = await startRig({ tag: 'composer-link-chip' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: '開発' });
  const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
  const origin = `http://127.0.0.1:${rig.server.port}`;
  const linkTo = (post) => `${origin}/${feedHash}/${encodeURIComponent(post.threadId ?? post.id)}?msg=${encodeURIComponent(post.id)}`;
  const first = await invoke('channels.post', { channelId: channel.id, text: 'ビルドは 18 時に回します。' });
  const link = linkTo(first);
  // 名前を読めないリンク（ここに無いチャンネルの発言）
  const otherLink = `${origin}/#pleiad/channels/channel/c_zzzzzzzzzzzzzzz/p_zzzzzzzzzzzzzzz?msg=p_zzzzzzzzzzzzzzz`;

  const page = rig.page;
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/\b401\b/.test(m.text())) consoleErrors.push(m.text()); });
  await page.goto(rig.url + feedHash, { waitUntil: 'load' });
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator(`#chFeed [data-post-id="${first.id}"]`).waitFor({ timeout: 30_000 });

  const promptId = 'chFeedPrompt';
  const prompt = page.locator('#' + promptId);
  const chips = page.locator(`#${promptId} .md-ref-link`);
  const previews = page.locator(`#${promptId} msg-ref-preview`);
  const value = () => prompt.evaluate((n) => n.value);
  const paste = (text) => prompt.evaluate((n, text) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
  async function clear() {
    await prompt.focus();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await waitUntil(async () => (await chips.count()) === 0 && (await previews.count()) === 0 && !(await value()), '入力欄が空になる', 5_000);
  }
  const counts = async () => ({ chips: await chips.count(), previews: await previews.count(), value: await value() });
  async function settled(label) {
    await waitUntil(async () => (await chips.count()) === 1 && (await chips.first().evaluate((n) => !n.querySelector('.msg-link-name.ld'))), label, 8_000);
    await waitUntil(async () => (await page.locator(`#${promptId} msg-ref-preview[data-state="ok"]`).count()) === 1, `${label}（プレビューの札も出る）`, 8_000);
  }

  // ---- 01 貼ると札になる。送る字は URL のまま
  await clear();
  await prompt.focus();
  await page.keyboard.insertText('これ見て ');
  await paste(link);
  await settled('貼ったリンクは札になる');
  const shown = await chips.first().evaluate((n) => ({
    text: n.textContent, aria: n.getAttribute('aria-label'), editable: n.contentEditable, icon: Boolean(n.querySelector('svg')),
  }));
  check(shown.text.includes('開発') && !shown.text.includes('http'), '札の字は行き先の名前で、URL は見せない', shown);
  check(shown.aria === `リンク: ${shown.text}` && shown.icon && shown.editable === 'false', '札は読み上げの名前を持つ（リンク: …）', shown);
  check((await value()) === `これ見て ${link}`, '入力欄の値（送る字）は URL のまま', await value());

  // ---- 02 ← → は札を 1 字として飛び越す
  const caretValue = () => prompt.evaluate((n) => [n.selectionStart, n.selectionEnd]);
  const total = `これ見て ${link}`.length;
  check((await caretValue())[0] === total, '貼った後のカーソルは札の後ろ', await caretValue());
  await page.keyboard.press('ArrowLeft');
  check((await caretValue())[0] === 'これ見て '.length, '← 1 回で札の前へ', await caretValue());
  await page.keyboard.press('ArrowRight');
  check((await caretValue())[0] === total, '→ 1 回で札の後ろへ', await caretValue());

  // ---- 03 Backspace 1 回で札ごと消える。Ctrl+Z / Ctrl+Shift+Z でプレビューとそろう
  await page.keyboard.press('Backspace');
  await waitUntil(async () => (await chips.count()) === 0 && (await previews.count()) === 0, 'Backspace 1 回で札とプレビューが消える', 5_000);
  check((await value()) === 'これ見て ', 'Backspace で消えるのはリンクだけ（前の字は残る）', await value());
  await page.keyboard.press('Control+Z');
  await settled('Ctrl+Z で札とプレビューが戻る');
  check((await value()) === `これ見て ${link}`, 'Ctrl+Z で URL の字が戻る', await value());
  await page.keyboard.press('Control+Shift+Z');
  await waitUntil(async () => (await chips.count()) === 0 && (await previews.count()) === 0, 'Ctrl+Shift+Z でまた消える', 5_000);
  await page.keyboard.press('Control+Z');
  await settled('もう一度 Ctrl+Z で戻る');

  // ---- 04 Delete（札の前から）でも札ごと消える
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Delete');
  await waitUntil(async () => (await chips.count()) === 0 && (await previews.count()) === 0, 'Delete 1 回で札ごと消える', 5_000);
  check((await value()) === 'これ見て ', 'Delete で消えるのはリンクだけ', await value());
  await page.keyboard.press('Control+Z');
  await settled('Delete も Ctrl+Z で戻る');

  // ---- 05 札の後ろの英数字の前に空白が入る
  await page.keyboard.press('End');
  await page.keyboard.press('a');
  check((await value()) === `これ見て ${link} a`, '札の後ろに英数字を打つと間に空白が入る', await value());
  check((await chips.count()) === 1, '空白が入っても札は 1 つのまま', await counts());

  // ---- 06 コピーは URL の字。貼り直すとまた札
  await page.keyboard.press('Control+A');
  const copied = await prompt.evaluate((n) => {
    const dt = new DataTransfer();
    n.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
    return dt.getData('text/plain');
  });
  check(copied === `これ見て ${link} a`, 'コピーは URL の字', copied);
  await clear();
  await paste(copied);
  await settled('貼り直すとまた札になる');

  // ---- 07 ✕ はプレビューを外し、札は <URL> の書き方に。元に戻すで戻る
  await clear();
  await paste(link);
  await settled('貼ったリンクは札とプレビューになる');
  // 札の操作には「詳細を見る」（あなた待ち）も並ぶので、✕ は名前で選ぶ
  await page.locator(`#${promptId} msg-ref-preview`).getByRole('button', { name: 'プレビューを外す' }).click();
  await waitUntil(async () => (await previews.count()) === 0, '✕ でプレビューが消える', 5_000);
  check((await value()) === `<${link}>`, '✕ の後の字は <URL> の書き方', await value());
  await prompt.focus();
  await page.keyboard.press('Control+Z');
  await waitUntil(async () => (await previews.count()) === 1, '✕ も Ctrl+Z で戻る', 5_000);
  check((await value()) === link, '✕ を戻すと URL の字', await value());

  // 長い下書きの末尾にリンクを貼り、同じ行を編集・削除・復元する。
  await clear();
  const draft = Array.from({ length: 300 }, (_, i) => '段落' + i).join('\n');
  await paste(draft);
  await page.keyboard.press('Enter');
  await paste(link);
  await settled('300 行の後に貼ったリンクにプレビューが出る');
  await page.keyboard.press('a');
  await settled('リンクの後ろに打ってもプレビューが残る');
  check(await value() === draft + '\n' + link + ' a', '打った字とリンクを保持');
  await prompt.evaluate((n, start) => n.setSelectionRange(start, n.value.length), draft.length);
  await page.keyboard.press('Backspace');
  await waitUntil(async () => await previews.count() === 0 && await chips.count() === 0, 'リンク行を消すとプレビューも消える', 5_000);
  check(await value() === draft, 'リンク行だけ消える');
  await page.keyboard.press('Control+Z');
  await settled('元に戻すと同じリンクのプレビューが戻る');
  check(await value() === draft + '\n' + link + ' a', '元に戻した本文も一致');

  // ---- 08 手で打っている間は字のまま。空白で札になる
  await clear();
  await prompt.focus();
  await page.keyboard.type(link, { delay: 0 });
  check((await chips.count()) === 0 && (await value()) === link, '手で打っている間は字のまま', await counts());
  await page.keyboard.type(' ');
  await settled('空白を打つと札になる');
  check((await value()) === `${link} `, '空白を打っても送る字は URL のまま', await value());

  // ---- 09 カーソルが離れたら札になる
  await clear();
  await prompt.focus();
  await page.keyboard.type(link, { delay: 0 });
  check((await chips.count()) === 0, '離れる前は字のまま', await counts());
  await prompt.evaluate((n) => n.blur());
  await settled('入力欄から離れると札になる');
  await prompt.focus();

  // ---- 10 名前を読めないリンクは短い住所のまま札になる
  await clear();
  await prompt.focus();
  await paste(otherLink);
  await waitUntil(async () => (await chips.count()) === 1 && (await chips.first().evaluate((n) => !n.querySelector('.msg-link-name.ld'))), '名前を読めないリンクも札になる', 8_000);
  const other = await chips.first().evaluate((n) => n.textContent);
  check(other.includes('…') && !other.includes('?msg='), '名前を読めない札は送った後と同じ短い住所', other);

  // ---- 11 コードの中の URL は札にしない
  await clear();
  await prompt.focus();
  await paste(`\`${link}\``);
  await sleep(300);
  check((await chips.count()) === 0, 'コードの中の URL は札にしない', await counts());

  // ---- 撮る
  if (shots) {
    await clear();
    await prompt.focus();
    await page.keyboard.insertText('これ見て ');
    await paste(link);
    await settled('撮る前に札が出る');
    await page.screenshot({ path: path.join(shots, 'chip-1280-light.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(300);
    await page.screenshot({ path: path.join(shots, 'chip-1280-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
    const narrow = await rig.browser.newContext({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true, locale: 'ja-JP' });
    try {
      const small = await narrow.newPage();
      await small.goto(rig.url + feedHash, { waitUntil: 'load' });
      await small.evaluate(() => document.getElementById('onboardingDialog')?.close());
      await small.locator(`#chFeed [data-post-id="${first.id}"]`).waitFor({ timeout: 30_000 });
      const sp = small.locator('#' + promptId);
      await sp.evaluate((n, text) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', `これ見て ${text}`);
        n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, link);
      await small.locator(`#${promptId} msg-ref-preview[data-state="ok"]`).waitFor({ timeout: 10_000 });
      await sp.evaluate((n) => n.blur());
      await sleep(400);
      await small.screenshot({ path: path.join(shots, 'chip-360-light.png') });
      await small.emulateMedia({ colorScheme: 'dark' });
      await sleep(300);
      await small.screenshot({ path: path.join(shots, 'chip-360-dark.png') });
    } finally { await narrow.close(); }
  }

  check(rig.pageErrors.length === 0, 'ページの例外が無い', rig.pageErrors);
  for (const label of results) console.log(`OK ${label}`);
  if (consoleErrors.length) console.log('console errors:', consoleErrors.slice(0, 5));
  console.log(`composer-link-chip: ${results.length} checks passed`);
} catch (error) {
  for (const label of results) console.log(`OK ${label}`);
  console.error(error);
  process.exitCode = 1;
} finally {
  await rig.close();
}
