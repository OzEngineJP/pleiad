// node tests/browser/channels-board-new-thread.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// チャンネルのボードから新しいスレッドを始めるを実ブラウザーで確かめる:
// 状態の頭の ＋ で、ボードの下にいつもの入力欄が行き先つきで開き、その列の先頭に置き場が開く／書くと置き場に 1 行目が出る／
// 送ると置き場が回る印のカードになり、その状態のスレッドができる（入力欄は空で開いたまま）／Esc・× で閉じても下書きは残る／
// 別の ＋ や行き先の札で、書きかけのまま行き先だけ移る／360 幅では ＋ と × が 44px、札は 32px、入力欄は画面の中。
// SHOT_DIR を渡すと、1280 と 360 の明暗を撮る。
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startRig } from '../lib/child-modal-rig.mjs';

const menu = '.pop.menu.shared-popover';
const shots = process.env.SHOT_DIR;
/** 開く動き（--dur）と面の色の移り変わりが終わってから撮る・測る */
const SETTLE_MS = 400;
if (shots) mkdirSync(shots, { recursive: true });
const rig = await startRig({ tag: 'channels-board-new-thread' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Board' });
  const organize = (args) => invoke('channels.organizeThreads', { channelId: channel.id, ...args });
  const doing = (await organize({ action: 'createStatus', name: '進行中' })).threadStatuses.find((s) => s.name === '進行中');
  const review = (await organize({ action: 'createStatus', name: '確認待ち', icon: '👀' })).threadStatuses.find((s) => s.name === '確認待ち');
  const first = await invoke('channels.post', { channelId: channel.id, text: '前からあるスレッド' });
  await organize({ action: 'moveThread', threadId: first.id, statusId: doing.id });
  const threads = async () => (await invoke('channels.threads', { channelId: channel.id, perChannel: 50, everyRoot: true })).threads;
  const rootByText = async (text) => {
    const posts = (await invoke('channels.read', { channelId: channel.id, limit: 100 })).posts;
    return posts.find((p) => p.text === text && !p.threadId) ?? null;
  };

  // channels.post の応答を握って「送ったが行はまだ」を作る（tests/browser/channels-send-clears.mjs と同じ握り方）
  await rig.ctx.addInitScript(() => {
    window.__postIds = new Set();
    window.__heldPosts = [];
    window.__holdPost = false;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (payload) {
      try {
        const message = JSON.parse(payload);
        if (window.__holdAccess && message.args?.op === 'bots.enabled') window.__accessId = message.id;
        if (message?.command === 'invoke' && message.args?.op === 'channels.post') {
          (window.__posts ??= []).push(message.args.args);
          if (window.__holdPost) window.__postIds.add(message.id);
        }
      } catch { /* テスト外の通信 */ }
      return send.call(this, payload);
    };
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      set onmessage(fn) {
        super.onmessage = fn && ((event) => {
          try {
            const message = JSON.parse(event.data);
            if (message.kind === 'response' && window.__holdAccess && message.id === window.__accessId) {
              window.__holdAccess = false;
              window.__releaseAccess = () => fn(event);
              return;
            }
            if (message.kind === 'response' && window.__postIds.has(message.id)) {
              window.__postIds.delete(message.id);
              window.__heldPosts.push(() => fn(event));
              return;
            }
          } catch { /* テスト外の通信 */ }
          return fn(event);
        });
      }
      get onmessage() { return super.onmessage; }
    };
    window.__releasePost = () => {
      window.__holdPost = false;
      for (const deliver of window.__heldPosts.splice(0)) deliver();
    };
  });

  const page = rig.page;
  const group = (id) => page.locator(`.bd-host [data-board-group="${id}"]`);
  const plus = (id) => group(id).locator('.bd-new');
  const wrap = page.locator('#chFeed .bd-compose');
  const prompt = page.locator('#chFeedPrompt');
  const chip = page.locator('#chFeed .bd-dest .ts-chip');
  const closeX = page.locator('#chFeed .bd-dest .bd-x');
  const value = () => prompt.evaluate((n) => n.value);
  const type = async (text) => {
    await prompt.focus();
    await page.evaluate((t) => document.execCommand('insertText', false, t), text);
  };
  const slot = (id) => group(id).locator('.bd-draft:not(.done)');
  const openSlot = async (id, min = 30) => page.waitForFunction(({ id, min }) => {
    const n = document.querySelector(`.bd-host [data-board-group="${id}"] .bd-draft.open:not(.done)`);
    return n && n.getBoundingClientRect().height >= min;
  }, { id, min });
  const countOf = async (id) => Number((await group(id).locator('.bd-count').first().textContent()).replace(/\D/g, ''));

  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id));
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('#chFeed .post').first().waitFor();
  await page.locator('#channelsView .top .ch-view-seg [data-view=board]').click();
  await page.locator('.bd-host .bd-cols').waitFor();

  // ---- ＋ は状態なし・状態の頭の右端にいつも見える。アーカイブには無い。⋮ は状態だけ
  assert.equal(await plus('').count(), 1, '状態なしにも ＋');
  assert.equal(await group('').locator('.bd-ib:not(.bd-new)').count(), 0, '状態なしに ⋮ は無い');
  assert.equal(await plus(doing.id).count(), 1, '状態の頭に ＋');
  assert.equal(await plus('archive').count(), 0, 'アーカイブに ＋ は無い');
  assert.ok(await plus(doing.id).isVisible(), '＋ は触れなくても見える');
  assert.equal(await plus(doing.id).getAttribute('aria-label'), '進行中 に新しいスレッド');
  assert.equal(await plus(doing.id).getAttribute('title'), '新しいスレッド');
  {
    const order = await group(doing.id).locator('.bd-acts > *').evaluateAll((ns) => ns.map((n) => n.classList.contains('bd-new') ? 'new' : 'menu'));
    assert.deepEqual(order, ['menu', 'new'], '⋮ の右に ＋');
  }
  assert.equal(await prompt.isVisible(), false, '＋ を押すまで入力欄は出さない');
  const doingBefore = await countOf(doing.id);

  // ---- ＋ で入力欄が行き先つきで開き、その列の先頭に置き場が開く
  await plus(doing.id).click();
  await prompt.waitFor({ state: 'visible' });
  assert.equal(await plus(doing.id).getAttribute('aria-expanded'), 'true', '押した ＋ は押した形');
  assert.equal(await chip.getAttribute('aria-label'), '行き先: 進行中');
  assert.equal(await closeX.getAttribute('aria-label'), '閉じる');
  assert.equal(await closeX.getAttribute('title'), '閉じる（Esc）');
  assert.ok(await prompt.evaluate((n) => n === document.activeElement), '開いたら入力欄へフォーカス');
  await openSlot(doing.id);
  assert.equal(await group(doing.id).locator('.bd-draft, .bd-card').first().evaluate((n) => n.classList.contains('bd-draft')), true, '置き場は列の先頭');
  await page.waitForTimeout(SETTLE_MS);
  {
    const board = await page.locator('.bd-host').boundingBox();
    const comp = await page.locator('#chFeedComposer').boundingBox();
    assert.ok(comp.y >= board.y + board.height - 1, `入力欄はボードの下に並ぶ（重ねない） board=${JSON.stringify(board)} comp=${JSON.stringify(comp)}`);
  }

  // ---- 書くと置き場に 1 行目が出る
  await type('ボードから始める\n二行目は出さない');
  await page.waitForFunction((id) => document.querySelector(`.bd-host [data-board-group="${id}"] .bd-draft.filled .bd-t`)?.textContent === 'ボードから始める', doing.id);
  if (shots) {
    await page.waitForTimeout(SETTLE_MS);
    await page.screenshot({ path: join(shots, 'board-new-cols-1280-light.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(SETTLE_MS);
    await page.screenshot({ path: join(shots, 'board-new-cols-1280-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
  }

  // ---- 送る: 置き場は回る印のカードになり、数が 1 増え、入力欄は空で開いたまま次の置き場が開く
  await page.evaluate(() => { window.__holdPost = true; });
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => window.__heldPosts.length === 1, null, { timeout: 8000 });
  const pend = group(doing.id).locator('.bd-card.pend');
  await pend.waitFor();
  assert.equal(await pend.locator('.bd-t').textContent(), 'ボードから始める', '送ったカードは 1 行目');
  assert.equal(await pend.getAttribute('aria-busy'), 'true');
  assert.equal(await countOf(doing.id), doingBefore + 1, '送ると数が 1 増える');
  assert.equal(await value(), '', '入力欄は空になる');
  assert.ok(await prompt.isVisible(), '入力欄は開いたまま');
  assert.equal(await slot(doing.id).count(), 0, '送信直後の空の置き場は出さない');
  assert.equal(await group(doing.id).locator('.bd-card.ghost').count(), 0, '送信直後に空のカードを出さない');
  // 回る印は 150ms（--dur-pend-wait）待ってから出る。出たら、行が届く（目次の読み直しは 400ms 置く）前に撮る
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.bd-card.pend .bd-pend')).opacity === '1', null, { timeout: 2000 });
  assert.equal(await pend.locator('.bd-pend').getAttribute('aria-label'), '送信中', '回る印の読み上げは発言の送信中と同じ文言（画面には字を出さない）');
  if (shots) {
    await page.screenshot({ path: join(shots, 'board-new-sending-1280-light.png') });
  }
  // 応答より先に行が届いても（channels.post はサーバーで状態を付けてから応答する）、同じスレッドを 2 枚にしない
  {
    let made = null;
    for (let i = 0; i < 40 && !made; i++) { made = await rootByText('ボードから始める\n二行目は出さない'); if (!made) await page.waitForTimeout(100); }
    assert.ok(made, '応答を握っている間に根はできている');
    await group(doing.id).locator(`.bd-card[data-thread="${made.id}"]`).waitFor();
    await pend.waitFor({ state: 'detached' });
    assert.equal(await group(doing.id).locator('.bd-card:not(.ghost)', { hasText: 'ボードから始める' }).count(), 1, '応答の前に行が届いても 1 枚');
    assert.equal(await group(doing.id).locator('.bd-card.ghost').count(), 0, '行が届いた後も空のカードを残さない');
    assert.equal(await countOf(doing.id), doingBefore + 1, '応答の前に行が届いても数は 1 つだけ増える');
  }
  await page.evaluate(() => window.__releasePost());
  {
    let made = null;
    for (let i = 0; i < 40 && !made; i++) { made = await rootByText('ボードから始める\n二行目は出さない'); if (!made) await page.waitForTimeout(100); }
    assert.ok(made, 'スレッドの根ができる');
    let row;
    for (let i = 0; i < 40; i++) { row = (await threads()).find((r) => r.threadId === made.id); if (row?.statusId === doing.id) break; await page.waitForTimeout(100); }
    assert.equal((await page.evaluate(() => window.__posts.at(-1))).status, '進行中', '送る頼みに行き先の状態の名前を付ける');
    assert.equal(row?.statusId, doing.id, '押した ＋ の状態のスレッドになる');
    await group(doing.id).locator(`.bd-card[data-thread="${made.id}"]`).waitFor();
    await pend.waitFor({ state: 'detached' });
    assert.equal(await countOf(doing.id), doingBefore + 1, '行が届いても数は二重に数えない');
  }

  // ---- Esc で閉じる。置き場は閉じ、下書きは残り、フォーカスは ＋ へ戻る
  await type('しかけの下書き');
  await page.waitForFunction((id) => document.querySelector(`.bd-host [data-board-group="${id}"] .bd-draft.filled .bd-t`)?.textContent === 'しかけの下書き', doing.id);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#chFeed .bd-compose.open'));
  await slot(doing.id).waitFor({ state: 'detached' });
  assert.equal(await value(), 'しかけの下書き', 'Esc で閉じても下書きは残る');
  assert.ok(await plus(doing.id).evaluate((n) => n === document.activeElement), 'フォーカスは ＋ へ戻る');
  assert.equal(await plus(doing.id).getAttribute('aria-expanded'), 'false');
  await page.waitForFunction(() => getComputedStyle(document.getElementById('chFeedComposer')).visibility === 'hidden');

  // ---- 別の ＋ で開くと、書きかけのまま行き先だけ移る
  await plus('').click();
  await prompt.waitFor({ state: 'visible' });
  assert.equal(await value(), 'しかけの下書き', '開き直すと下書きが戻る');
  await page.waitForFunction(() => document.querySelector('.bd-host [data-board-group=""] .bd-draft.filled .bd-t')?.textContent === 'しかけの下書き');
  assert.equal(await chip.getAttribute('aria-label'), '行き先: 状態なし');
  await plus(review.id).click();
  await page.waitForFunction((id) => document.querySelector(`.bd-host [data-board-group="${id}"] .bd-draft.filled .bd-t`)?.textContent === 'しかけの下書き', review.id);
  await slot('').waitFor({ state: 'detached' });
  assert.equal(await chip.getAttribute('aria-label'), '行き先: 確認待ち', '開いたまま別の ＋ で行き先が移る');
  assert.equal(await plus('').getAttribute('aria-expanded'), 'false');
  assert.equal(await plus(review.id).getAttribute('aria-expanded'), 'true');

  // ---- 行き先の札から選んでも移る（新しい状態を作る… も並ぶ）
  await chip.click();
  await page.locator(`${menu} .li`, { hasText: '新しい状態を作る' }).waitFor();
  await page.locator(`${menu} .li`, { hasText: '進行中' }).click();
  await page.waitForFunction((id) => document.querySelector(`.bd-host [data-board-group="${id}"] .bd-draft.filled`), doing.id);
  assert.equal(await chip.getAttribute('aria-label'), '行き先: 進行中');
  // メニューが開いている間の Esc はメニューが受け、入力欄は閉じない
  await chip.click();
  await page.locator(menu).waitFor();
  await page.keyboard.press('Escape');
  await page.locator(menu).waitFor({ state: 'hidden' });
  assert.ok(await page.locator('#chFeed .bd-compose.open').count(), 'メニューの Esc では入力欄を閉じない');

  // ---- × で閉じても下書きは残る
  await closeX.click();
  await page.waitForFunction(() => !document.querySelector('#chFeed .bd-compose.open'));
  assert.equal(await value(), 'しかけの下書き', '× で閉じても下書きは残る');

  // ---- 縦の一覧: 畳んだ節の ＋ は節を開いて置き場を出す
  await page.locator('#channelsView .top .ch-lay-seg [data-layout=list]').click();
  await page.locator('.bd-host .bd-list').waitFor();
  await group(review.id).locator('.bd-disc').click();
  await group(review.id).locator('.bd-sec-body').waitFor({ state: 'detached' });
  await plus(review.id).click();
  await group(review.id).locator('.bd-sec-body').waitFor();
  await openSlot(review.id);
  assert.ok(await group(review.id).locator('.bd-draft .bd-card.ghost.row').count(), '縦の一覧の置き場は行の形');
  await page.evaluate(() => { window.__holdAccess = true; });
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => !!window.__releaseAccess);
  assert.equal(await value(), '');
  const title = () => slot(review.id).evaluateAll((nodes) => nodes.map((n) => n.querySelector('.bd-t')?.textContent));
  // 空の欄で置き場を確実に描き直す（通信による再描画の時機に頼らない）。
  await prompt.dispatchEvent('input');
  assert.deepEqual(await title(), ['しかけの下書き'], '許可待ちでも送る文を残す');
  await type('次の下書き');
  assert.equal(await value(), '次の下書き');
  assert.deepEqual(await title(), ['しかけの下書き'], '次の文を打っても投稿を始めるまでは送る文を残す');
  await page.evaluate(() => window.__releaseAccess());
  await page.waitForFunction(() => window.__posts.at(-1).text === 'しかけの下書き');
  assert.deepEqual(await title(), ['次の下書き'], '投稿を始めたら次の文に替わる');
  await page.locator('#chFeedSend:enabled').waitFor();
  await prompt.focus();
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => window.__posts.at(-1).text === '次の下書き');
  assert.equal(await value(), '');
  assert.equal(await slot(review.id).count(), 0, '縦の一覧でも送信直後の空の置き場は出さない');
  assert.equal(await group(review.id).locator('.bd-card.ghost').count(), 0, '縦の一覧でも送信直後に空のカードを出さない');
  {
    let made = null;
    for (let i = 0; i < 40 && !made; i++) { made = await rootByText('しかけの下書き'); if (!made) await page.waitForTimeout(100); }
    assert.ok(made, '縦の一覧からも送れる');
    let row;
    for (let i = 0; i < 40; i++) { row = (await threads()).find((r) => r.threadId === made.id); if (row?.statusId === review.id) break; await page.waitForTimeout(100); }
    assert.equal(row?.statusId, review.id, '縦の一覧の ＋ の状態のスレッドになる');
  }
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#chFeed .bd-compose.open'));

  // ---- 投稿へ戻すと入力欄はいつもの場所（流れの下）に戻り、行き先の段は出さない
  await page.locator('#channelsView .top .ch-view-seg [data-view=posts]').click();
  await page.locator('#chFeed .ch-log').waitFor({ state: 'visible' });
  await prompt.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#chFeed .bd-dest').isVisible(), false, '投稿のときは行き先の段を出さない');

  // ---- 360 幅
  await page.evaluate(() => localStorage.setItem('pleiad-channel-view', JSON.stringify({ view: 'board' })));
  await page.setViewportSize({ width: 360, height: 780 });
  await page.reload();
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('.bd-host .bd-list[data-narrow=true]').waitFor();
  {
    const hit = await plus(doing.id).boundingBox();
    assert.ok(hit.width >= 44 && hit.height >= 44, '狭い幅の ＋ は 44px');
  }
  await plus(doing.id).click();
  await prompt.waitFor({ state: 'visible' });
  await openSlot(doing.id, 44);
  await type('狭い幅から');
  await page.waitForTimeout(SETTLE_MS);
  {
    const chipBox = await chip.boundingBox();
    const xBox = await closeX.boundingBox();
    const comp = await page.locator('#chFeedComposer').boundingBox();
    const pressed = await plus(doing.id).evaluate((n) => ({ clip: getComputedStyle(n).backgroundClip, pad: getComputedStyle(n).paddingTop }));
    assert.ok(Math.abs(chipBox.height - 32) < 1, '狭い幅の札は 32px');
    assert.ok(xBox.width >= 44 && xBox.height >= 44, '狭い幅の × は 44px');
    assert.ok(comp.y + comp.height <= 780 + 1, '入力欄は画面の中');
    assert.deepEqual(pressed, { clip: 'content-box', pad: '6px' }, '押した形の面は 32px');
  }
  if (shots) {
    await page.screenshot({ path: join(shots, 'board-new-list-360-light.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(SETTLE_MS);
    await page.screenshot({ path: join(shots, 'board-new-list-360-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
  }

  assert.deepEqual(rig.pageErrors, []);
  console.log('channels-board-new-thread: ok');
} finally { await rig.close(); }
