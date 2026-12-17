import '../lib/source-read-guard.cjs';
// 引用のプレビュー（発言へのリンクのカード・送る前の入力欄の札）に visualize の図が出ることを実ブラウザーで確かめる。
//   - 図は普段の発言と同じ部品で本文の一部として描かれ、共通の畳みの中に入る（図だけの高さの上限・図専用の畳みは持たない）
//   - カードの幅は本文いっぱい。畳んだ高さは 4lh + 28px。字の無い矢印で開き、開くと図の全体が見える
//   - 引用の中の引用は名前の札だけ（カードを入れ子にしない）
//   - 図だけの発言の入力欄の札は、2 行目に図のアイコンと図の題を出す
// 実行: node tests/browser/message-ref-figure.mjs（先に npm run build:web。PW_CORE・PW_CHROMIUM は child-modal-rig.mjs に従う）
//   SHOTS=<フォルダー> を付けると、1280・360・ダークの画面を撮る
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startRig, waitUntil, sleep } from '../lib/child-modal-rig.mjs';

const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const rig = await startRig({ tag: 'message-ref-figure' });
const results = [];
const ok = (label) => { results.push(label); };
try {
  const { page } = rig;
  page.setDefaultTimeout(20_000);
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bars = Array.from({ length: 12 }, (_, i) => `<div style="flex:1;height:${40 + i * 10}px;background:#3c4a9e"></div>`).join('');
  fs.writeFileSync(path.join(rig.work, 'chart.html'), `<!doctype html><html><body style="margin:0;font-family:sans-serif"><h1 id="title">売上の推移</h1><div style="display:flex;align-items:flex-end;gap:8px;height:240px">${bars}</div></body></html>`);
  const workPath = rig.work.replaceAll('\\', '/');
  const figure = `visualize{"path":"${workPath}/chart.html","title":"売上の推移"}`;

  const bot = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' });
  const channel = await invoke('channels.create', { name: 'figure-quote', purpose: '図の引用の確認', cwd: rig.work, members: [bot.id] });
  const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
  const origin = `http://127.0.0.1:${rig.server.port}`;
  const read = async (threadId) => (await invoke('channels.read', { channelId: channel.id, ...(threadId ? { threadId } : {}) })).posts;

  // 1 つ目: 本文と図。2 つ目: 図だけ
  let mark = rig.client.mark();
  const ask1 = await invoke('channels.post', { channelId: channel.id, text: `@Owl steps:${JSON.stringify({ steps: [{ text: `先月からの売上の推移です。\n\n- 前半は横ばい\n- 後半に伸びています\n\n${figure}\n\n後半の伸びは新しい機能の効果だと見ています。` }] })}` });
  await rig.client.waitFor((e) => e.type === 'turnEnd', { from: mark, ms: 30_000 });
  mark = rig.client.mark();
  const ask2 = await invoke('channels.post', { channelId: channel.id, text: `@Owl steps:${JSON.stringify({ steps: [{ text: figure }] })}` });
  await rig.client.waitFor((e) => e.type === 'turnEnd', { from: mark, ms: 30_000 });
  const replyOf = async (ask) => (await read(ask.id)).find((p) => p.id !== ask.id && p.author?.kind === 'bot');
  const withBody = await replyOf(ask1), onlyFigure = await replyOf(ask2);
  assert.ok(withBody && onlyFigure, '図つきの返信が 2 つある');
  const linkTo = (ask, reply) => `${origin}/${feedHash}/${encodeURIComponent(ask.id)}?msg=${encodeURIComponent(reply.id)}`;
  const quoting = await invoke('channels.post', { channelId: channel.id, text: `これを見てください ${linkTo(ask1, withBody)}` });

  await page.goto(rig.url + feedHash, { waitUntil: 'load' });
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  const card = page.locator(`#chFeed [data-post-id="${quoting.id}"] msg-ref-card`);
  await card.locator('.ref-text').waitFor({ timeout: 30_000 });
  const figureBox = card.locator('.ref-presents .present-visualization');
  await figureBox.first().waitFor({ timeout: 30_000 });
  await waitUntil(async () => (await card.locator('.ref-presents iframe').count()) === 1, 'カードの中に図の iframe が描かれる', 20_000);
  ok('カードの本文の下に、普段の発言と同じ部品の図（.present-visualization）が出る');

  const state = () => card.locator('.ref-text').evaluate((n) => {
    const rest = n.querySelector('.fold-rest');
    const cs = getComputedStyle(rest);
    const outer = n.closest('msg-ref-card').querySelector('.msg-ref');
    return {
      folded: n.classList.contains('fold') && !n.classList.contains('expanded') && !n.classList.contains('fold-fit'),
      fit: n.classList.contains('fold-fit'),
      expanded: n.classList.contains('expanded'),
      peek: cs.getPropertyValue('--fold-peek').trim(),
      rest: Math.round(rest.clientHeight), full: Math.round(rest.scrollHeight),
      width: Math.round(outer.getBoundingClientRect().width),
      parent: Math.round((outer.closest('.msg-refs') ?? outer.parentElement).getBoundingClientRect().width),
      btnText: n.querySelector('.fold-btn')?.textContent.trim() ?? null,
      readMore: Boolean(n.closest('msg-ref-card').querySelector('.ref-more')),
      nested: n.querySelectorAll('msg-ref-card, .msg-refs').length,
    };
  });
  await waitUntil(async () => (await state()).folded, '図を含む長い本文は畳まれる', 10_000);
  const folded = await state();
  assert.ok(folded.full > folded.rest, `畳んだ高さより中身が高い ${JSON.stringify(folded)}`);
  assert.equal(folded.btnText, '', '開く矢印には字が無い');
  assert.ok(!folded.readMore, '「続きを読む」のリンクは無い');
  assert.equal(folded.nested, 0, 'カードを入れ子にしない');
  assert.ok(folded.width === folded.parent, `カードの幅は本文いっぱい ${JSON.stringify(folded)}`);
  ok('畳んだ高さは共通の畳みの 1 つだけ（--fold-peek）・字の無い矢印・「続きを読む」なし・幅は本文いっぱい');
  if (shots) await page.screenshot({ path: path.join(shots, 'figure-card-1280-folded.png') });

  await card.locator('.fold-btn').click();
  await waitUntil(async () => { const s = await state(); return s.expanded && s.rest >= s.full - 1 && s.rest > folded.rest; }, '開くと図まで全部見える', 10_000);
  const iframeBox = await card.locator('.ref-presents iframe').boundingBox();
  const cardBox = await card.locator('.msg-ref').boundingBox();
  assert.ok(iframeBox && iframeBox.height > 100, '図に高さがある');
  assert.ok(iframeBox.y + iframeBox.height <= cardBox.y + cardBox.height + 1, '開くと図の下端がカードの中に収まる');
  // 引用の中の可視化の iframe も、包む枠の幅いっぱい・枠線なし・高さが中身に合う（提示カードの .present-media を挟んでも効くこと）
  const quoteFit = await card.locator('.ref-presents').evaluate((root) => {
    const figure = root.querySelector('.present-visualization');
    const body = figure.querySelector('.present-body');
    const frame = figure.querySelector('iframe.visualize-frame');
    const cs = getComputedStyle(frame);
    const rect = frame.getBoundingClientRect();
    return { figureWidth: figure.getBoundingClientRect().width, bodyWidth: body.getBoundingClientRect().width,
      frameWidth: rect.width, frameHeight: rect.height, borderTop: cs.borderTopWidth, borderLeft: cs.borderLeftWidth, display: cs.display };
  });
  const quoteHandle = await card.locator('.ref-presents iframe').elementHandle();
  const quoteInner = await (await quoteHandle.contentFrame()).evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight, clientHeight: document.documentElement.clientHeight,
    scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
  }));
  const fit = { ...quoteFit, ...quoteInner };
  assert.ok(Math.abs(fit.frameWidth - fit.bodyWidth) <= 1 && fit.frameWidth >= fit.figureWidth - 1, `引用の図の iframe は包む枠の幅いっぱい ${JSON.stringify(fit)}`);
  assert.ok(parseFloat(fit.borderTop) === 0 && parseFloat(fit.borderLeft) === 0 && fit.display === 'block', `引用の図の iframe に既定の枠線が無い ${JSON.stringify(fit)}`);
  assert.ok(Math.abs(fit.frameHeight - fit.scrollHeight) <= 1 && fit.scrollHeight <= fit.clientHeight + 1 && fit.scrollWidth <= fit.clientWidth + 1, `引用の図の iframe の高さが中身に合う ${JSON.stringify(fit)}`);
  ok('矢印で開くと図の全体がカードの中に見える');
  if (shots) {
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, 'figure-card-1280-open.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(400);
    await page.screenshot({ path: path.join(shots, 'figure-card-1280-open-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
  }
  await card.locator('.fold-btn').click();
  await waitUntil(async () => { const s = await state(); return s.folded && s.rest === folded.rest; }, '閉じると元の高さに戻る', 10_000);
  ok('もう一度押すと、元の高さに畳まれる');

  // 入力欄の札: 本文のある発言は字、図だけの発言は図のアイコンと題
  const prompt = page.locator('#chFeedPrompt');
  const preview = page.locator('#chFeedPrompt msg-ref-preview');
  const paste = (text) => prompt.evaluate((n, text) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
  await paste(linkTo(ask2, onlyFigure));
  await page.locator('#chFeedPrompt msg-ref-preview[data-state="ok"]').waitFor({ timeout: 10_000 });
  const tag = await preview.evaluate((n) => {
    const l2 = n.querySelector('.ref-l2');
    return { text: l2?.textContent.trim(), icon: Boolean(l2?.querySelector('svg.i path[d^="M4 5h16v14H4z"]')), images: n.querySelectorAll('img').length };
  });
  assert.ok(tag.icon, `図だけの発言の札には図のアイコンが出る ${JSON.stringify(tag)}`);
  assert.ok(tag.text.includes('売上の推移'), `図の題が出る ${JSON.stringify(tag)}`);
  ok('図だけの発言の入力欄の札は、図のアイコンと題を出す');
  if (shots) {
    await sleep(300);
    await page.screenshot({ path: path.join(shots, 'figure-tag-1280.png') });
  }

  // 360 幅・ダーク
  if (shots) {
    const narrow = await rig.browser.newContext({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true, locale: 'ja-JP' });
    try {
      const small = await narrow.newPage();
      await small.goto(rig.url + feedHash, { waitUntil: 'load' });
      await small.evaluate(() => document.getElementById('onboardingDialog')?.close());
      const smallCard = small.locator(`#chFeed [data-post-id="${quoting.id}"] msg-ref-card`);
      await smallCard.locator('.ref-presents iframe').waitFor({ timeout: 30_000 });
      await smallCard.scrollIntoViewIfNeeded();
      await sleep(500);
      await small.screenshot({ path: path.join(shots, 'figure-card-360-folded.png') });
      await smallCard.locator('.fold-btn').click();
      await sleep(600);
      await small.screenshot({ path: path.join(shots, 'figure-card-360-open.png') });
      await small.emulateMedia({ colorScheme: 'dark' });
      await sleep(400);
      await small.screenshot({ path: path.join(shots, 'figure-card-360-open-dark.png') });
      await small.emulateMedia({ colorScheme: 'light' });
      await small.locator('#chFeedPrompt').evaluate((n, text) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, linkTo(ask2, onlyFigure));
      await small.locator('#chFeedPrompt msg-ref-preview[data-state="ok"]').waitFor({ timeout: 10_000 });
      await sleep(300);
      await small.screenshot({ path: path.join(shots, 'figure-tag-360.png') });
      await small.emulateMedia({ colorScheme: 'dark' });
      await sleep(300);
      await small.screenshot({ path: path.join(shots, 'figure-tag-360-dark.png') });
    } finally { await narrow.close(); }
  }

  assert.equal(rig.pageErrors.length, 0, `ページの例外が無い ${JSON.stringify(rig.pageErrors)}`);
  for (const label of results) console.log(`OK ${label}`);
  console.log(`message-ref-figure: ${results.length} checks passed`);
} catch (error) {
  for (const label of results) console.log(`OK ${label}`);
  console.error(error);
  process.exitCode = 1;
} finally {
  await rig.close();
}
