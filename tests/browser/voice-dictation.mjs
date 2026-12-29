// 入力欄の音声入力の打鍵（実ブラウザー。docs/specs/web.md）:
//   スマホのアプリ（古いアプリにはマイクが無い・録音中の並び・通話中は隠す）→ 1280・360 の開始と停止（ショートカット・Esc・送信）→
//   停止で整えた文に入れ替わる（戻すボタン・Ctrl+Z）・止めた／取り消した後のカーソル → 設定 › 通話の行 →
//   録音中も区切りごとに整えた文へ置き換える（停止・送信・打って止める・日本語の変換・欄の高さ）。
//   通話中の音声入力とスレッド・フィードの音声入力は tests/browser/voice-call.mjs。
// 実行: node tests/browser/voice-dictation.mjs
//   サーバー・偽のマイク・偽の聞き取り・偽の OpenRouter の準備と環境変数は tests/lib/voice-browser.mjs。
import '../lib/source-read-guard.cjs';
import fs from 'node:fs';
import path from 'node:path';
import { QUESTION, SHOTS, UI_JA, check, sleep, startCallFromMenu, startVoiceBrowser, until } from '../lib/voice-browser.mjs';
import { shortcutAria, shortcutLabel } from '../../web/keyboard.mjs';

// 音声入力の文字を整える呼び出しの返り。空は使わない応答なので元の文字のまま（整える場面だけ替える）
let polished = '';
const voice = await startVoiceBrowser({ chat: (body) => (typeof polished === 'function' ? polished(body) : polished) });
const { wavThree, threeUtterances, setStt, resetTranscript, api, launch, shot, newPage } = voice;

/** 設定 › 一般 › 通話を開く */
async function openVoiceSettings(page) {
  await page.locator('#settings').click();
  await page.locator('#settingsView').waitFor({ state: 'visible' });
  const tab = page.locator('#settingsNav [aria-controls="voicePanel"]');
  const category = tab.locator('xpath=ancestor::div[contains(@class,"settings-category")]').locator('button.settings-category-button').first();
  if (await category.count() && await category.getAttribute('aria-expanded') === 'false') await category.click();
  await tab.click();
  await page.locator('#voicePanel').waitFor({ state: 'visible' });
}

await voice.run(async () => {
  // ===== 音声入力 =====
  for (const mobileVoice of [false, true]) {
    const { page, context } = await newPage({ width: 390, mobileVoice });
    const field = page.locator('#prompt');
    const mic = page.locator('#composer .dic');
    await field.blur();
    await page.locator('#cbox[data-pill=closed]:not(.pill-moving)').waitFor({ timeout: 5000 });
    check(!await mic.isVisible(), 'スマホの閉じた入力欄ではマイクを隠す');
    if (mobileVoice) await shot(page, 'mobile-closed');
    await field.tap();
    // ソフトキーボードが出たときの表示領域を再現する。
    await page.setViewportSize({ width: 390, height: 480 });
    await field.fill('前後');
    await page.locator('#cbox[data-pill=open]:not(.pill-moving)').waitFor({ timeout: 5000 });
    await field.evaluate(n => n.setSelectionRange(1, 1));
    if (!mobileVoice) {
      check(await mic.count() === 0, '古いスマホアプリでは入力欄を広げてもマイクがない');
    } else {
      await mic.waitFor({ timeout: 5000 });
      await shot(page, 'mobile-open');
      await field.evaluate(n => n.addEventListener('blur', () => { n.dataset.blurred = '1'; }));
      await mic.tap();
      await page.locator('#composer .dic-rec[aria-pressed=true]').waitFor({ timeout: 10000 });
      check(await page.locator('#composer .dic-x').isVisible() && !await mic.isVisible(), '録音中はマイクが取り消しと録音の札に替わる');
      await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
      check(await field.evaluate(n => !n.dataset.blurred && document.activeElement === n && n.value.startsWith('前署名') && n.value.endsWith('後')), 'スマホでマイクをタップしてもフォーカスを保ち、カーソル位置に読みを挿入');
      const recording = page.locator('#composer .dic-rec');
      await recording.locator('.nt-tm').filter({ hasNotText: '0:00' }).waitFor({ timeout: 5000 });
      await shot(page, 'mobile-recording');
      await recording.tap();
      await mic.waitFor({ timeout: 10000 });
      check(await field.evaluate(n => n.value) === '前' + QUESTION + '後', 'スマホで停止後もカーソル位置に確定した文が残る');
      await startCallFromMenu(page);
      await page.locator('#composer .vc-micwrap').first().waitFor({ timeout: 10000 });
      check(await mic.count() === 0, 'スマホの通話中は音声入力を隠す');
    }
    await context.close();
  }

  for (const [width, modifier] of [[1280, 'Control'], [360, 'Meta']]) {
    const { page, context } = await newPage({ width, scheme: width === 360 ? 'dark' : 'light' });
    const field = page.locator('#prompt');
    const mic = page.locator('#composer .dic');
    const capture = async name => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.locator('#composer').screenshot({ path: path.join(SHOTS, 'dictation-' + width + '-' + name + '.png'), animations: 'disabled' });
    };
    await mic.waitFor({ state: 'attached', timeout: 10000 });
    if (width === 360) {
      await field.blur();
      await page.locator('#cbox[data-pill=closed]:not(.pill-moving)').waitFor({ timeout: 5000 });
      await capture('closed');
      check(!await mic.isVisible(), '閉じた丸ではマイクを隠す');
    }
    await field.focus();
    await mic.waitFor();
    await field.fill('前後');
    await field.evaluate(n => n.setSelectionRange(1, 1));
    await capture('idle');
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    const keyLabel = shortcutLabel('Space', { shift: true }, mac);
    check(await mic.getAttribute('aria-label') === UI_JA.voice.dictation.start.replace('{{key}}', keyLabel), '音声入力の名前とショートカット');
    check(await mic.getAttribute('aria-keyshortcuts') === shortcutAria('Space', { shift: true }, mac), '音声入力の aria-keyshortcuts');
    await page.keyboard.press(modifier + '+Shift+Space');
    await page.locator('#composer .dic-rec[aria-pressed=true]').waitFor({ timeout: 10000 });
    await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
    await capture('recording');
    check(await field.evaluate(n => n.value.startsWith('前署名') && n.value.endsWith('後')), '途中の読みはカーソルの位置');
    await page.keyboard.press('Escape');
    check(await field.evaluate(n => n.value === '前後'), 'Esc で元の文に戻す');
    await mic.click();
    await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
    if (width === 1280) {
      await page.locator('#send').click();
      await page.locator('#thread .m.user').filter({ hasText: QUESTION }).first().waitFor({ timeout: 10000 });
      check(await field.evaluate(n => !n.value), '最後の読みを入れて送信');
    } else {
      await page.keyboard.press('Control+Shift+Space');
      await mic.waitFor();
      check(await field.evaluate((n, q) => n.value.includes(q), QUESTION), '停止で最後の読みを残す');
    }
    await context.close();
  }

  // ===== 音声入力の文字を整える（承認済み 2026-12-28） =====
  polished = QUESTION.replace('どこで', 'どこから');
  for (const touch of [false, true]) {
    const { page, context } = await newPage(touch ? { width: 390, mobileVoice: true } : {});
    const field = page.locator('#prompt');
    const mic = page.locator('#composer .dic');
    const undo = page.locator('#composer .dic-undo');
    const value = () => field.evaluate(n => n.value);
    const dictate = async () => {
      await (touch ? mic.tap() : mic.click());
      await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
      const rec = page.locator('#composer .dic-rec');
      await (touch ? rec.tap() : rec.click());
      await page.waitForFunction(() => CSS.highlights.has('dictation-fix'), null, { timeout: 10000 });
    };
    await (touch ? field.tap() : field.focus());
    await mic.waitFor({ timeout: 10000 });
    await field.fill('下書き。');
    await field.evaluate(n => n.setSelectionRange(n.value.length, n.value.length));
    await dictate();
    check(await value() === '下書き。' + polished, '停止すると整えた文に一度で入れ替わり、変わった字に色が付く', await value());
    if (!touch) {
      check(await undo.count() === 0, 'マウスの画面には戻すボタンを出さない');
      await shot(page, 'dictation-polished-1280');
      await page.waitForFunction(() => !CSS.highlights.has('dictation-fix'), null, { timeout: 5000 });
      await page.keyboard.press('Control+z');
      check(await value() === '下書き。' + QUESTION, 'Ctrl+Z の 1 回目は元の文字', await value());
      await page.keyboard.press('Control+z');
      check(await value() === '下書き。', 'Ctrl+Z の 2 回目は話す前の下書き', await value());
    } else {
      await undo.waitFor();
      check(await undo.getAttribute('aria-label') === UI_JA.voice.dictation.undo, 'タッチの戻すボタンの名前は「元の文字に戻す」');
      await undo.evaluate(n => Promise.all(n.getAnimations().map(animation => animation.finished)));
      const [left, right] = await Promise.all([undo.boundingBox(), mic.boundingBox()]);
      check(left.x + left.width <= right.x + 1 && left.width >= 40, '戻すボタンはマイクの左で、指で押せる大きさ', { left, right });
      await shot(page, 'dictation-polished-touch');
      await undo.tap();
      await undo.waitFor({ state: 'detached' });
      check(await value() === '下書き。' + QUESTION, '戻すボタンで元の文字に戻り、ボタンは消える', await value());
      const after = await field.evaluate(n => document.activeElement === n && [n.selectionStart, n.selectionEnd]);
      check(after && after.every(pos => pos === ('下書き。' + QUESTION).length), '戻すボタンの後のカーソルは元の文字の直後', after);
      await dictate();
      await undo.waitFor();
      await field.press('a');
      await sleep(100);
      check(await undo.isVisible(), '話した所の外に書き足しても戻すボタンは残る');
      await field.press('Backspace');
      await field.press('Backspace');
      await undo.waitFor({ state: 'detached' });
      check(true, '話した所を直すと戻すボタンは消える');
    }
    await context.close();
  }
  // 止めた・取り消した・戻した後のカーソル（下書きの途中で話し始める。停止ボタンに焦点が移っても先頭に飛ばない）
  for (const touch of [false, true]) {
    const { page, context } = await newPage(touch ? { width: 390, mobileVoice: true } : {});
    const field = page.locator('#prompt');
    const mic = page.locator('#composer .dic');
    const rec = page.locator('#composer .dic-rec');
    const cross = page.locator('#composer .dic-x');
    const state = () => field.evaluate(n => ({ value: n.value, caret: document.activeElement === n ? [n.selectionStart, n.selectionEnd] : null }));
    const at = (value, pos) => ({ value, caret: [pos, pos] });
    const same = async (expected, label) => {
      const now = await state();
      check(JSON.stringify(now) === JSON.stringify(expected), label, { now, expected });
    };
    const start = async () => {
      await field.fill('前後');
      await field.evaluate(n => n.setSelectionRange(1, 1));
      await (touch ? mic.tap() : mic.click());
      await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
    };
    const done = async () => { await mic.waitFor({ timeout: 10000 }); };
    await (touch ? field.tap() : field.focus());
    await mic.waitFor({ timeout: 10000 });
    const whole = '前' + polished + '後', end = 1 + polished.length;
    const stops = touch ? [['停止ボタンをタップ', () => rec.tap()]] : [
      ['停止ボタンをマウスで押す', () => rec.click()],
      ['停止ボタンに移って Enter', async () => { await rec.focus(); await page.keyboard.press('Enter'); }],
      ['ショートカットで止める', () => page.keyboard.press('Control+Shift+Space')],
    ];
    for (const [label, stop] of stops) {
      await start();
      await stop();
      await done();
      await same(at(whole, end), `${label}: カーソルは入った文の直後`);
      await page.keyboard.type('X');
      await same(at('前' + polished + 'X後', end + 1), `${label}: 続けて打った字は入った文の直後`);
    }
    for (const [label, cancel] of [['取り消しボタン', () => (touch ? cross.tap() : cross.click())], ...touch ? [] : [['Esc', () => page.keyboard.press('Escape')]]]) {
      await start();
      await cancel();
      await done();
      await same(at('前後', 1), `${label}: 取り消した後のカーソルは話し始める前の位置`);
    }
    if (!touch) {
      await start();
      await rec.click();
      await done();
      await page.keyboard.press('Control+z');
      await same(at('前' + QUESTION + '後', 1 + QUESTION.length), 'Ctrl+Z の 1 回目の後のカーソルは元の文字の直後');
      await page.keyboard.press('Control+z');
      const back = await state();
      check(back.value === '前後' && back.caret?.[0] > 0, 'Ctrl+Z の 2 回目の後もカーソルは先頭に飛ばない', back);
      // 整えが使えず元の文字になるときも、下書きが空でも同じ
      const answer = polished;
      polished = '';
      await field.fill('');
      await mic.click();
      await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
      await rec.click();
      await done();
      await same(at(QUESTION, QUESTION.length), '空の下書き・元の文字のままでも、停止ボタンの後のカーソルは文の直後');
      polished = answer;
    }
    await context.close();
  }
  // 設定 › 通話の行（通話の返事のキーの下）
  {
    const { page, context } = await newPage();
    await openVoiceSettings(page);
    const row = page.getByRole('switch', { name: UI_JA.voice.settings.polishDictation });
    await row.waitFor({ timeout: 8000 });
    check(await row.isEnabled() && await row.getAttribute('aria-checked') === 'true', '設定 › 通話: 音声入力の文字を整える（既定はオン）');
    await shot(page, 'settings-polish-1280');
    await row.click();
    await until(async () => await row.getAttribute('aria-checked') === 'false', 'polish off');
    check(api.records.chat.length > 0, '整える呼び出しは偽の OpenRouter へ');
    await row.click();
    await until(async () => await row.getAttribute('aria-checked') === 'true', 'polish on');
    await context.close();
  }
  // ===== 録音中も区切りごとに整えた文へ置き換える（承認済み 2026-12-28） =====
  {
    // 3 回に分けて話す（偽のマイクの声の高さで見分ける）。1 つ目は言いよどみが多く、整えると行が減る
    const said = ['えー'.repeat(20) + '一つ目の打ち合わせの時間を確認したいです', 'えー二つ目の件もお願いします', 'えー三つ目もあります'];
    const polish = (text) => text.replace(/えー/g, '').replace(/たいです/g, 'たいです。').replace(/お願いします/g, 'お願いします。');
    const [U1, U2] = said, [P1, P2] = said.map(polish);
    setStt({ byFreq: said.map((text, i) => [threeUtterances[i][0], text]) });
    // 2 つ目を含む整えの返事は、試験が release するまで返さない
    let holding = true, held = [];
    const release = () => { for (const go of held.splice(0)) go(); };
    polished = (body) => {
      const text = body.messages[1].content.match(/<transcript>\n([\s\S]*)\n<\/transcript>$/)[1];
      if (holding && text.includes(U2)) return new Promise((resolve) => held.push(() => resolve(polish(text))));
      return new Promise((resolve) => setTimeout(() => resolve(polish(text)), 400));   // 元の文字が先に出るのを見られるようにする
    };
    const scenarioBrowser = await launch(wavThree);
    const openDictation = async ({ width = 1280, touch = false, scheme = 'light' } = {}) => {
      const { page, context } = await newPage({ on: scenarioBrowser, width, scheme, ...(touch ? { mobileVoice: true } : {}) });
      await page.evaluate(() => document.getElementById('newSession').click());
      const field = page.locator('#prompt');
      const mic = page.locator('#composer .dic');
      const rec = page.locator('#composer .dic-rec');
      const undo = page.locator('#composer .dic-undo');
      const value = () => field.evaluate((n) => n.value);
      const height = () => field.evaluate((n) => Math.round(n.getBoundingClientRect().height));
      const becomes = (expected, label) => until(async () => (await value()) === expected, label, 20000)
        .catch(async (error) => { throw new Error(`${error.message} ${JSON.stringify({ now: await value(), expected })}`); });
      const same = async (expected, label) => { const now = await value(); check(now === expected, label, { now, expected }); };
      await (touch ? field.tap() : field.focus());
      await mic.waitFor({ timeout: 10000 });
      const start = async (draft = '下書き。') => {
        holding = true;
        await field.fill(draft);
        await field.evaluate((n) => n.setSelectionRange(n.value.length, n.value.length));
        await (touch ? mic.tap() : mic.click());
        await page.locator('#composer .dic-rec[aria-pressed=true]').waitFor({ timeout: 10000 });
      };
      /** 1 つ目は整い、2 つ目は確定したがまだ整っていない状態まで話す */
      const half = async (draft = '下書き。') => {
        await start(draft);
        await becomes(draft + P1, 'first utterance polished');
        await becomes(draft + P1 + U2, 'second utterance raw');
        await until(() => held.length, 'second polish held', 10000);
      };
      const shoot = async (name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `dictation-live-${name}.png`) }); } };
      return { page, context, field, mic, rec, undo, value, height, becomes, same, start, half, shoot, stop: () => (touch ? rec.tap() : rec.click()) };
    };

    // 停止ボタン（1280）: 録音中の置き換えと並び・2 秒で間に合わないときの残り方・色・Ctrl+Z と Ctrl+Y
    {
      const d = await openDictation();
      await d.start();
      await d.becomes('下書き。' + U1, 'raw first');
      await d.shoot('1280-raw');
      await d.becomes('下書き。' + P1, '録音中に整えた文へ置き換わる');
      check(await d.page.evaluate(() => !CSS.highlights.has('dictation-fix')), '録音中の置き換えには色を付けない');
      await until(async () => (await d.value()).startsWith('下書き。' + P1 + 'えー') && await d.page.evaluate(() => CSS.highlights.has('dictation')), 'partial after polished', 20000);
      check(true, '整えた文の後ろに、途中の読みが弱い字で続く');
      await d.shoot('1280-partial');
      await d.becomes('下書き。' + P1 + U2, 'second raw');
      await d.stop();
      await d.mic.waitFor({ timeout: 10000 });
      await d.same('下書き。' + P1 + U2, '停止で間に合わなければ、整え終わった所を残し、残りだけ元の文字');
      check(await d.page.evaluate(() => CSS.highlights.has('dictation-fix')), '停止で止めたときは、元の文字と違う字に色が付く');
      await d.shoot('1280-stopped');
      release();
      await sleep(300);
      await d.same('下書き。' + P1 + U2, '停止の後に返った結果は書かない');
      await d.page.keyboard.press('Control+z');
      await d.same('下書き。' + U1 + U2, 'Ctrl+Z の 1 回目は元の文字の全文');
      await d.page.keyboard.press('Control+z');
      await d.same('下書き。', 'Ctrl+Z の 2 回目は話す前（録音中の置き換えは積まない）');
      await d.page.keyboard.press('Control+y');
      await d.same('下書き。' + U1 + U2, 'Ctrl+Y の 1 回目は元の文字');
      await d.page.keyboard.press('Control+y');
      await d.same('下書き。' + P1 + U2, 'Ctrl+Y の 2 回目は整えた文');
      await d.context.close();
    }

    // ショートカット・送信・Esc
    {
      const d = await openDictation();
      await d.half();
      await d.page.keyboard.press('Control+Shift+Space');
      await d.mic.waitFor({ timeout: 10000 });
      await d.same('下書き。' + P1 + U2, 'ショートカットで止めても同じ残り方');
      release();
      await d.half();
      await d.page.keyboard.press('Escape');
      await d.mic.waitFor({ timeout: 10000 });
      await d.same('下書き。', 'Esc は整えた文も捨てて話す前に戻す');
      release();
      await sleep(300);
      await d.same('下書き。', '取り消した後に返った結果は書かない');
      await d.half();
      await d.page.locator('#send').click();
      await d.page.locator('#thread .m.user').filter({ hasText: P1 + U2 }).first().waitFor({ timeout: 10000 });
      check(await d.field.evaluate((n) => !n.value), '送信で止めたときも、整え終わった所 + 残りの元の文字を送る');
      release();
      await d.context.close();
    }

    // 打って止める（マウス）: 待たない・後から入れ替わらない・Ctrl+Z は 打った字 → 元の文字 → 話す前
    {
      const d = await openDictation();
      await d.half();
      const before = Date.now();
      await d.page.keyboard.press('x');
      await d.mic.waitFor({ timeout: 10000 });
      check(Date.now() - before < 1500, '打って止めたときは整えを待たない', Date.now() - before);
      await d.same('下書き。' + P1 + U2 + 'x', '打って止めたときは、画面の整えた文を残して打った字が続く');
      release();
      await sleep(300);
      await d.same('下書き。' + P1 + U2 + 'x', '書き始めた後に文が入れ替わらない');
      check(await d.page.evaluate(() => !CSS.highlights.has('dictation-fix')), '打って止めたときは色を付けない');
      await d.page.keyboard.press('Control+z');
      await d.same('下書き。' + P1 + U2, 'Ctrl+Z の 1 回目は打った字');
      await d.page.keyboard.press('Control+z');
      await d.same('下書き。' + U1 + U2, 'Ctrl+Z の 2 回目は元の文字');
      await d.page.keyboard.press('Control+z');
      await d.same('下書き。', 'Ctrl+Z の 3 回目は話す前');
      await d.context.close();
    }

    // タッチ: 打って止めた後も戻すボタンを出し、話した所だけを戻して、続けて書いた字は残す
    {
      const d = await openDictation({ width: 360, touch: true });
      await d.half();
      await d.page.keyboard.press('x');
      await d.mic.waitFor({ timeout: 10000 });
      await d.undo.waitFor({ timeout: 5000 });
      await d.page.keyboard.type('yz');
      check(await d.undo.isVisible(), '続けて書いても戻すボタンは残る');
      await d.undo.evaluate((n) => Promise.all(n.getAnimations().map((animation) => animation.finished)));
      await d.shoot('touch-typed');
      await d.undo.tap();
      await d.undo.waitFor({ state: 'detached' });
      await d.same('下書き。' + U1 + U2 + 'xyz', '戻すボタンは話した所だけを元の文字にして、書いた字を残す');
      const caret = await d.field.evaluate((n) => [n.selectionStart, n.value.length]);
      check(caret[0] === caret[1], '戻した後のカーソルは書いた字の後ろのまま', caret);
      release();
      await d.half();
      await d.page.keyboard.press('x');
      await d.undo.waitFor({ timeout: 5000 });
      await d.page.locator('#send').tap();
      await d.undo.waitFor({ state: 'detached' });
      check(true, '送ると戻すボタンは消える');
      release();
      await d.context.close();
    }

    // タッチ: 止めた後に足した送信中の添付は、戻すボタンを押しても残り、送り続ける（打って止めた・停止ボタン）
    for (const how of ['type', 'stop']) {
      const d = await openDictation({ width: 360, touch: true });
      await d.half();
      if (how === 'type') await d.page.keyboard.press('x');
      else await d.stop();
      await d.undo.waitFor({ timeout: 10000 });
      release();
      // ファイルの読み出しを止めて、送っている途中のままにする
      await d.page.evaluate(() => {
        const read = FileReader.prototype.readAsDataURL;
        window.__reads = [];
        FileReader.prototype.readAsDataURL = function (blob) { window.__reads.push(() => read.call(this, blob)); };
      });
      await d.field.evaluate((n) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(64)], 'memo.txt', { type: 'text/plain' }));
        n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      });
      const sending = d.field.locator('.md-att[data-state=sending]');
      await sending.waitFor({ timeout: 5000 });
      await d.undo.tap();
      await d.undo.waitFor({ state: 'detached' });
      const restored = '下書き。' + U1 + U2 + (how === 'type' ? 'x' : '');
      await d.same(restored, `戻すボタンは話した所を元の文字にする（${how}・送信中の添付あり）`);
      check(await sending.count() === 1, `戻すボタンを押しても送信中の添付は残る（${how}）`);
      await d.page.waitForFunction(() => window.__reads.length, null, { timeout: 5000 });
      await d.page.evaluate(() => { for (const go of window.__reads.splice(0)) go(); });
      await d.field.locator('.md-att[data-state=ok]').waitFor({ timeout: 10000 });
      const sent = await d.value();
      check(sent.startsWith(restored) && sent.includes('memo.txt'), `添付は最後まで送られる（${how}）`, sent.slice(restored.length, restored.length + 12));
      await d.context.close();
    }

    // 日本語の変換: 整えた文が届く直前・最中・直後に変換を始めても、変換中の字が壊れず二重にならない
    {
      const d = await openDictation();
      const cdp = await d.context.newCDPSession(d.page);
      const compose = (text) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      const commit = (text) => cdp.send('Input.insertText', { text });
      for (const when of ['直前', '最中', '直後']) {
        await d.half();
        let shown = '下書き。' + P1 + U2;
        if (when === '直前') { release(); shown = '下書き。' + P1 + P2; await d.becomes(shown, 'second polished before composing'); }
        await compose('に');
        if (when === '最中') { release(); await sleep(400); }
        await d.same(shown + 'に', `${when}: 変換を始めると画面の文はそのまま残り、変換中の字が後ろに 1 回だけ入る`);
        await compose('にほん');
        await d.same(shown + 'にほん', `${when}: 変換中の字が伸びる`);
        await commit('日本');
        if (when === '直後') { release(); await sleep(400); }
        await d.mic.waitFor({ timeout: 10000 });
        await d.same(shown + '日本', `${when}: 確定した字は 1 回だけで、後から届いた整えは書かない`);
        await d.page.keyboard.press('Control+z');
        await d.same(shown, `${when}: Ctrl+Z の 1 回目は変換した字`);
        await d.page.keyboard.press('Control+z');
        await d.same('下書き。' + U1 + U2, `${when}: Ctrl+Z の 2 回目は元の文字`);
        await d.page.keyboard.press('Control+z');
        await d.same('下書き。', `${when}: Ctrl+Z の 3 回目は話す前`);
        release();
      }
      await d.context.close();
    }

    // 欄の高さ（360・ダーク）: 録音中は縮めず、停止で 1 回詰める。打って止めたら、書いた文が埋めるまで縮めない
    {
      const d = await openDictation({ width: 360, scheme: 'dark' });
      await d.start('');
      await d.becomes(U1, 'raw first (360)');
      const tall = await d.height();
      await d.shoot('360-raw');
      await d.becomes(P1, 'polished (360)');
      check(await d.height() === tall, '録音中に文が縮んでも、欄の高さは縮めない', { tall, now: await d.height() });
      await d.shoot('360-polished');
      await d.stop();
      await d.mic.waitFor({ timeout: 10000 });
      await sleep(400);
      const fitted = await d.height();
      check(fitted < tall, '停止で止めたときに詰める', { tall, fitted });
      await d.start('');
      await d.becomes(P1, 'polished again (360)');
      await d.page.keyboard.press('x');
      await d.mic.waitFor({ timeout: 10000 });
      await sleep(400);
      check(await d.height() === tall, '打って止めたときは、書いている最中に行が動かない', { tall, now: await d.height() });
      await d.page.keyboard.type('あ'.repeat(60));
      await until(async () => (await d.field.evaluate((n) => n.style.getPropertyValue('--dic-hold'))) === '', 'hold released by typing', 5000);
      check(true, '書いた文が余白を埋めたら、高さの押さえを外す');
      release();
      await d.context.close();
    }
    release();
    held = [];
    await scenarioBrowser.close();
    resetTranscript();
  }

  // 会話を作る要求だけを録音開始まで保留し、作成後の空の履歴の確認を待つ。
  {
    const { page, context } = await newPage();
    const field = page.locator('#prompt');
    const mic = page.locator('#composer .dic');
    const recording = page.locator('#composer .dic-rec[aria-pressed=true]');
    await field.fill('echo:移動先');
    await field.press('Control+Enter');
    await page.locator('#thread .m.ai').first().waitFor({ timeout: 10000 });
    const other = await page.locator('.row.sel[data-session]').getAttribute('data-session');
    await page.evaluate(() => {
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data === 'string' && data.startsWith('{')) {
          const message = JSON.parse(data);
          if (message.command === 'newSession') {
            window.releaseCreation = () => send.call(this, data);
            return;
          }
          if (message.command === 'watchSession' && message.args.checkEmpty) {
            window.createdChat = message.args.sessionId;
            WebSocket.prototype.send = send;
          }
        }
        return send.call(this, data);
      };
    });
    await page.locator('#newSession').click();
    await page.waitForFunction(() => window.releaseCreation !== undefined, null, { timeout: 5000 });
    await mic.click();
    await recording.waitFor({ timeout: 10000 });
    await page.evaluate(() => window.releaseCreation());
    await page.waitForFunction(() => window.createdChat, null, { timeout: 10000 });
    check(await recording.isVisible(), '同じ下書きに会話の ID が付いても録音を続ける');
    await page.waitForFunction(() => CSS.highlights.has('dictation'), null, { timeout: 10000 });
    await recording.click();
    await mic.waitFor({ timeout: 10000 });
    check(await field.evaluate(n => n.value) === QUESTION, '作成した会話の入力欄に話した文が残る');
    await mic.click();
    await recording.waitFor({ timeout: 10000 });
    await page.locator(`.row[data-session="${other}"]`).click();
    await mic.waitFor({ timeout: 10000 });
    check(!await recording.isVisible() && !await field.evaluate(n => n.value), '別の会話に移ると録音を終え、移動先には書かない');
    await context.close();
  }
});
