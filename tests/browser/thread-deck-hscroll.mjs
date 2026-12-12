// スレッドの板の切り替え中に、見出しの操作へブラウザーがスクロールしても会話の面が横にずれないことを確かめる。
// 実行: npm run build:web のあと node tests/browser/thread-deck-hscroll.mjs（PW_CORE・PW_CHROMIUM は child-modal-rig.mjs に従う）
import assert from 'node:assert/strict';
import { startRig } from '../lib/child-modal-rig.mjs';

const rig = await startRig({ tag: 'thread-deck-hscroll', viewport: { width: 1280, height: 800 } });
try {
  const { page } = rig;
  page.setDefaultTimeout(10_000);
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const design = await invoke('channels.create', { name: 'design', purpose: '横ずれの確認' });
  const random = await invoke('channels.create', { name: 'random', purpose: '横ずれの確認' });
  const root = await invoke('channels.post', { channelId: design.id, text: 'thread root' });
  await invoke('channels.post', { channelId: design.id, threadId: root.id, text: 'reply' });
  await invoke('channels.post', { channelId: random.id, text: 'random post' });

  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(design.id));
  await page.locator(`#chFeed [data-post-id="${root.id}"]`).waitFor();
  await page.locator(`#chFeed [data-post-id="${root.id}"] .thread-summary`).click();
  await page.waitForFunction(() => document.getElementById('chDeck')?.dataset.deck === 'split');
  await page.waitForFunction(() => !document.getElementById('chDeck')?.classList.contains('moving'));

  await page.setViewportSize({ width: 360, height: 800 });
  await page.waitForFunction(() => document.getElementById('chDeck')?.dataset.deck === 'solo');
  await page.waitForFunction(() => !document.getElementById('chDeck')?.classList.contains('moving'));

  // 1280 に戻す動きの途中で別のチャンネルへ移り、スレッドを閉じる動きの途中で［ルーティン］を狙う。
  // click({ trial: true }) は押さないが、押せる位置までスクロールさせる（実際の利用でもフォーカスや検索の移動が同じスクロールを起こす）。
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator(`[data-key="c:${random.id}"][role="treeitem"]`).click();
  await page.waitForFunction((id) => document.querySelector('#channelsPageTitle')?.dataset.channel === id, random.id);
  await page.waitForFunction(() => {
    const deck = document.getElementById('chDeck');
    return deck?.dataset.deck === 'feed' && deck.classList.contains('moving');
  });
  await page.locator('.ch-routines').click({ trial: true });
  await page.waitForFunction(() => !document.getElementById('chDeck')?.classList.contains('moving'));

  const measure = () => {
    const box = (node) => node?.getBoundingClientRect();
    const deck = document.getElementById('chDeck');
    const feed = document.getElementById('chFeed');
    const composer = document.getElementById('chFeedComposer');
    return {
      deckLeft: box(deck)?.left,
      deckRight: box(deck)?.right,
      deckScrollLeft: deck?.scrollLeft,
      feedLeft: box(feed)?.left,
      feedRight: box(feed)?.right,
      composerLeft: box(composer)?.left,
      composerRight: box(composer)?.right,
    };
  };
  const wide = await page.evaluate(measure);
  assert.equal(wide.deckScrollLeft, 0, `1280px: the deck must not scroll sideways ${JSON.stringify(wide)}`);
  assert.ok(Math.abs(wide.feedLeft - wide.deckLeft) <= 1, `1280px: the feed must start at the deck's left edge ${JSON.stringify(wide)}`);
  assert.ok(wide.composerLeft >= wide.deckLeft - 1 && wide.composerRight <= wide.deckRight + 1, `1280px: the composer must stay inside the conversation ${JSON.stringify(wide)}`);

  await page.setViewportSize({ width: 360, height: 800 });
  await page.waitForFunction(() => {
    const deck = document.getElementById('chDeck');
    return innerWidth === 360 && deck && Math.abs(deck.getBoundingClientRect().width - 360) <= 1 && !deck.classList.contains('moving');
  });
  const narrow = await page.evaluate(measure);
  assert.equal(narrow.deckScrollLeft, 0, `360px: the deck must not scroll sideways ${JSON.stringify(narrow)}`);
  assert.ok(Math.abs(narrow.feedLeft - narrow.deckLeft) <= 1, `360px: the feed must start at the deck's left edge ${JSON.stringify(narrow)}`);
  assert.ok(narrow.composerLeft >= narrow.deckLeft - 1 && narrow.composerRight <= narrow.deckRight + 1, `360px: the composer must stay inside the conversation ${JSON.stringify(narrow)}`);

  assert.deepEqual(rig.pageErrors, []);
  console.log('thread deck horizontal scroll: ok');
} finally {
  await rig.close();
}
