// node tests/browser/channels-preview-tools.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// チャンネルの流れの根の先見せ（web/channels/preview-clamp.mjs）と、投稿のホバーの帯（web/channels/post-tools-fit.mjs）を実ブラウザーで確かめる:
// 溶けた下端を押すとスレッドが開く／押している間に根が描き直されても開く（返事が続くスレッド。2026-12-11 の不具合）／
// 字をなぞって選んだとき・中のリンクを押したときは開かない／
// 一番上の投稿の帯が、流れ（.ch-log）とスレッド（.th-log）の入れ物の上端で欠けない／欠けない投稿の帯は今の位置（上端から 12px 上）のまま／
// 上端が入れ物より上に隠れた投稿の帯は、見えている上端まで追って下げない（本文や表示の道具に重ねない）。
// SHOT_DIR を渡すと、一番上の投稿にホバーした流れとスレッドを明暗で撮る。
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startRig } from '../lib/child-modal-rig.mjs';

const shots = process.env.SHOT_DIR;
/** 面の色の移り変わり（--dur-fast）と帯の出る動きが終わってから撮る・測る */
const SETTLE_MS = 400;
/** 帯が投稿の上端からはみ出す量（web/channels-feed.css の .post-tools の top） */
const TOOLS_RISE = 12;
/** 欠ける帯を下げたときの、入れ物の上端と帯の間（web/channels/post-tools-fit.mjs の GAP） */
const TOOLS_GAP = 2;
/** 上端を入れ物より上に隠す量（px。投稿の高さより小さく） */
const HIDDEN_TOP = 40;
/** 溶けた下端の中で押す所（本文の下端からの距離 px） */
const FADE_AT = 6;
const LONG = (head) => [head, 'second line of the preview', 'third line fades out here', 'fourth line is hidden', 'fifth line is hidden', 'sixth line is hidden'].join('\n');
if (shots) mkdirSync(shots, { recursive: true });
const rig = await startRig({ tag: 'channels-preview-tools' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Preview' });
  const roots = [];
  // 流れがスクロールする分だけ根を並べる（投稿を入れ物の上端に付けて測る）
  for (const head of ['Root A', 'Root B see https://example.com/doc', 'Root C', 'Root D', 'Root E', 'Root F', 'Root G', 'Root H']) {
    const root = await invoke('channels.post', { channelId: channel.id, text: LONG(head) });
    await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `${head} reply` });
    roots.push(root.id);
  }
  const [a, b, c, d, e] = roots;
  const page = rig.page;
  const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
  const threadHash = (id) => `${feedHash}/${encodeURIComponent(id)}`;
  const body = (id) => page.locator(`#chFeed .post[data-post-id="${id}"] .post-body.preview.cut`);
  const hash = () => page.evaluate(() => location.hash);
  const backToFeed = async () => {
    await page.evaluate((h) => { location.hash = h; }, feedHash);
    await page.waitForFunction((h) => location.hash === h, feedHash);
    await page.locator('#chThread .th-log').waitFor({ state: 'hidden' });
    await page.waitForTimeout(SETTLE_MS);
  };
  /** 溶けた下端の点 */
  const fadePoint = async (id) => {
    await body(id).scrollIntoViewIfNeeded();
    const r = await body(id).boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height - FADE_AT }; };
  // リンクを押しても画面を移さない（行き先は外のブラウザー。ここでは先見せが開かないことだけを見る）
  await page.addInitScript(() => {
    document.addEventListener('click', (e) => { if (e.target.closest?.('a')) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  });
  await page.goto(rig.url + feedHash);
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  for (const id of roots) await body(id).waitFor();
  await page.waitForTimeout(SETTLE_MS);
  /** 投稿の上端を流れの入れ物の上端に付ける（その投稿が一番上に見える） */
  const pinTop = (id) => page.locator(`#chFeed .post[data-post-id="${id}"]`).evaluate((node) => {
    const log = node.closest('.ch-log');
    log.scrollTop += node.getBoundingClientRect().top - (log.getBoundingClientRect().top + log.clientTop);
    return node.getBoundingClientRect().top - (log.getBoundingClientRect().top + log.clientTop);
  });

  // ---- ① 溶けた下端を押すとスレッドが開く
  {
    const p = await fadePoint(a);
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.post-body') !== null, p);
    assert.ok(hit, '溶けた下端の点は本文の上');
    await page.mouse.click(p.x, p.y);
    await page.waitForFunction((h) => location.hash === h, threadHash(a));
    await backToFeed();
  }

  // ---- ① 押している間に根が描き直されても（返事が届く）、離せばスレッドが開く
  {
    const p = await fadePoint(c);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.evaluate((id) => { window.__pressed = document.querySelector(`#chFeed .post[data-post-id="${id}"] .post-body`); }, c);
    await invoke('channels.post', { channelId: channel.id, threadId: c, text: 'Root C reply 2' });
    await page.waitForFunction(() => !window.__pressed.isConnected);
    await page.mouse.up();
    await page.waitForFunction((h) => location.hash === h, threadHash(c));
    await backToFeed();
  }

  // ---- ① 押している間に contextmenu が来たら（指の長押しで投稿のメニューが開く）、離しても開かない
  {
    const p = await fadePoint(a);
    await page.evaluate(() => {
      window.__menus = 0;
      window.addEventListener('contextmenu', () => { window.__menus += 1; }, { once: true });
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y }] });
    await page.waitForFunction(() => window.__menus > 0);   // web/long-press.mjs が contextmenu を起こす
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(SETTLE_MS);
    assert.equal(await hash(), feedHash, '長押しで contextmenu が来たら、離してもスレッドを開かない');
    await page.keyboard.press('Escape');
    await cdp.detach();
  }

  // ---- ① 字をなぞって選んだときは開かない
  {
    await body(a).scrollIntoViewIfNeeded();
    const r = await body(a).boundingBox();
    await page.mouse.move(r.x + 2, r.y + 4);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(SETTLE_MS);
    assert.notEqual(await page.evaluate(() => String(window.getSelection())), '', '字を選べる');
    assert.equal(await hash(), feedHash, '字を選んだときはスレッドを開かない');
    await page.evaluate(() => window.getSelection().removeAllRanges());
  }

  // ---- ① 中のリンクを押したときは開かない
  {
    const link = body(b).locator('a').first();
    await link.waitFor();
    await link.click();
    await page.waitForTimeout(SETTLE_MS);
    assert.equal(await hash(), feedHash, 'リンクを押してもスレッドを開かない');
  }

  /** 投稿にホバーし、帯と入れ物の上端・投稿の上端を測る */
  const hoverTools = async (log, post) => {
    await page.mouse.move(0, 0);
    await post.hover();
    await page.waitForTimeout(SETTLE_MS);
    return post.evaluate((node, sel) => {
      const tools = node.querySelector(':scope > .post-tools');
      const scroller = node.closest(sel);
      return {
        tools: tools.getBoundingClientRect().top,
        edge: scroller.getBoundingClientRect().top + scroller.clientTop,
        post: node.getBoundingClientRect().top,
        opacity: Number(getComputedStyle(tools).opacity),
      };
    }, log);
  };
  const shoot = async (name) => {
    if (!shots) return;
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(SETTLE_MS);
      await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };

  // ---- ③ 流れ: 一番上に見えている投稿の帯が入れ物の上端で欠けない。その次の投稿の帯は今の位置のまま
  {
    assert.ok(Math.abs(await pinTop(d)) < 1, '投稿を入れ物の上端に付けられる（流れがスクロールする）');
    const first = page.locator(`#chFeed .post[data-post-id="${d}"]`);
    const m = await hoverTools('.ch-log', first);
    assert.equal(m.opacity, 1, '帯が出る');
    assert.ok(m.tools >= m.edge, `流れの一番上の投稿の帯が欠けない（帯 ${m.tools} / 上端 ${m.edge}）`);
    await shoot('feed-top-hover');
    const second = page.locator(`#chFeed .post[data-post-id="${e}"]`);
    const n = await hoverTools('.ch-log', second);
    assert.ok(n.tools - n.edge > 0, '2 番目の投稿は入れ物の上端から離れている');
    assert.ok(Math.abs(n.post - n.tools - TOOLS_RISE) < 1, '欠けない投稿の帯は上端から 12px 上のまま');
  }

  // ---- ③ 上端が入れ物より上に隠れた投稿: 帯を見えている上端まで追って下げない（本文や表示の右上の道具に重ねない。2026-12-11）
  {
    await page.mouse.move(0, 0);
    const offset = await pinTop(d);
    assert.ok(Math.abs(offset) < 1, '投稿を入れ物の上端に付けられる');
    const post = page.locator(`#chFeed .post[data-post-id="${d}"]`);
    await post.evaluate((node, by) => { node.closest('.ch-log').scrollTop += by; }, HIDDEN_TOP);
    const box = await post.boundingBox();
    // hover() は投稿を画面に入れ直すので、見えている所へ直に指を置く
    await page.mouse.move(box.x + box.width / 2, box.y + HIDDEN_TOP + TOOLS_RISE * 2);
    await page.waitForTimeout(SETTLE_MS);
    const m = await post.evaluate((node) => ({
      post: node.getBoundingClientRect().top,
      tools: node.querySelector(':scope > .post-tools').getBoundingClientRect().top,
    }));
    assert.ok(m.tools - m.post <= TOOLS_GAP + 0.5, `隠れた上端の投稿の帯は投稿の上端の内側より下へ動かない（帯 ${m.tools} / 投稿 ${m.post}）`);
  }

  // ---- ③ スレッド: 根（一番上の投稿）の帯がスレッドの入れ物の上端で欠けない
  {
    await page.evaluate((h) => { location.hash = h; }, threadHash(b));
    const root = page.locator(`#chThread .th-log .post[data-post-id="${b}"]`);
    await root.waitFor();
    await page.locator('#chThread .th-log').evaluate((n) => { n.scrollTop = 0; });
    await page.waitForTimeout(SETTLE_MS);
    const m = await hoverTools('.th-log', root);
    assert.equal(m.opacity, 1, '帯が出る');
    assert.ok(m.tools >= m.edge, `スレッドの一番上の投稿の帯が欠けない（帯 ${m.tools} / 上端 ${m.edge}）`);
    await shoot('thread-top-hover');
  }

  assert.deepEqual(rig.pageErrors, []);
  console.log('channels-preview-tools: ok');
} finally { await rig.close(); }
