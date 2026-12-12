// @vitest-environment node
// #961 で jsdom からは測れなかった投稿・入力欄の配置を Chromium で確かめる。
import { readFileSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterEach(async () => { await Promise.all(browser.contexts().map(context => context.close())); });
afterAll(async () => { await browser?.close(); });

async function openPage(html: string, width: number, touch = false) {
  const page = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: touch });
  await page.setContent(`<!doctype html><html lang="ja"><body>${html}</body></html>`);
  for (const name of ['tokens', 'style', 'usage', 'compaction', 'channels-feed', 'channels-thread']) {
    await page.addStyleTag({ path: `web/${name}.css` });
  }
  expect(await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches)).toBe(touch);
  return page;
}

// 製品と同じく、マウスが入ったときにスクロール領域の上端で欠ける分だけ帯を下げる。
async function wireTools(page: Page) {
  const module = readFileSync('web/channels/post-tools-fit.mjs').toString('base64');
  await page.evaluate(`(async () => {
    const { fitToolsOnHover } = await import('data:text/javascript;base64,${module}');
    for (const tools of document.querySelectorAll('.post-tools')) fitToolsOnHover(tools.closest('.post'), tools);
  })()`);
}

async function box(page: Page, selector: string) {
  return page.locator(selector).evaluate(node => {
    const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
    return { left, right, top, bottom, width, height };
  });
}

async function background(page: Page, selector: string) {
  return page.locator(selector).evaluate(async node => {
    // タップで色が変わらないことも、背景の遷移が終わってから判定する。
    await Promise.all(node.getAnimations().map(animation => animation.finished));
    return getComputedStyle(node).backgroundColor;
  });
}

const postMarkup = (id: string, body: string) => `
  <div class="post" id="${id}">
    <div class="post-av you">あ</div>
    <div class="post-main">
      <div class="post-head"><span class="post-name">あなた</span><time class="post-when">9:05</time></div>
      <div class="post-body body">${body}</div>
    </div>
    <div class="post-tools" role="toolbar" aria-label="投稿の操作">
      <button class="post-tool quick" aria-label="👍">👍</button><button class="post-tool add" aria-label="絵文字">＋</button>
      <button class="post-tool copy" aria-label="コピー">⧉</button><button class="post-tool reply" aria-label="返信">↩</button><button class="post-tool more" aria-label="その他">︙</button>
    </div>
  </div>`;

const feedFixture = `
<div id="channelsBody" style="position:fixed;inset:0">
  <section class="ch-feed" id="chFeed"><div class="ch-log">
    ${postMarkup('feedPost', '<p>一行目の本文です。レイアウトを測るための文です。</p><p>二行目の段落です。段落の間が残ることを確かめます。</p>')}
    <div class="post sys" id="sysPost"><div class="post-av">·</div><div class="post-main"><div class="post-head"><span class="post-name">Pleiad</span></div><div class="post-body">システムの一行です。</div></div></div>
  </div></section>
</div>`;


for (const width of [360, 1280]) {
  test(`幅${width}で投稿者と本文が重ならず、段落の間隔が通常の会話と揃う`, async () => {
    const page = await openPage(feedFixture + '<div class="body" id="reference"><p>あ</p><p>い</p></div>', width);
    const avatar = await box(page, '#feedPost .post-av');
    const name = await box(page, '#feedPost .post-name');
    const body = await box(page, '#feedPost .post-body');
    expect(name.left).toBeGreaterThan(avatar.right);
    expect(name.top).toBeLessThan(avatar.bottom);
    expect(body.top).toBeGreaterThanOrEqual(name.bottom);
    expect(body.right).toBeLessThanOrEqual(width);
    if (width === 360) {
      expect(avatar.width).toBeGreaterThan(0);
      expect(avatar.width).toBeLessThanOrEqual(24);
      expect(body.left).toBeCloseTo(avatar.left, 0);
      expect(body.width).toBeGreaterThan(width * 0.85);
    } else {
      expect(avatar.width).toBeGreaterThan(24);
      expect(body.left).toBeCloseTo(name.left, 0);
    }
    const gap = (selector: string) => page.locator(selector).evaluate(node => {
      const [a, b] = node.querySelectorAll('p');
      return (b.getBoundingClientRect().top - a.getBoundingClientRect().bottom) / parseFloat(getComputedStyle(a).fontSize);
    });
    const spacing = await gap('#feedPost .post-body');
    expect(spacing).toBeGreaterThan(0);
    expect(spacing).toBeCloseTo(await gap('#reference'), 2);
  });
}

test('狭い画面で本文の文字と行間を広げ、システム行は小さく保つ', async () => {
  const page = await openPage(feedFixture, 1280);
  const font = (id: string) => page.locator(id + ' .post-body').evaluate(node => {
    const style = getComputedStyle(node);
    return { size: parseFloat(style.fontSize), line: parseFloat(style.lineHeight) };
  });
  const wide = await font('#feedPost');
  await page.setViewportSize({ width: 360, height: 760 });
  const narrow = await font('#feedPost');
  expect(narrow.size).toBeGreaterThan(wide.size);
  expect(narrow.line / narrow.size).toBeGreaterThan(wide.line / wide.size);
  expect((await font('#sysPost')).size).toBeLessThan(narrow.size);
});

const threadFixture = `
<div id="chThread" style="position:fixed;inset:0"><div class="th-frame log-frame"><div class="th-log">
  <div class="th-rdiv col-lane">1 件の返信</div>
  <div class="th-replies col-lane">
    ${postMarkup('threadPost', '<p>返答の本文です。</p><ul class="ck"><li>計測する</li></ul><details class="th-worklog"><summary class="th-worklog-head">作業ログ</summary></details>')}
  </div>
</div></div></div>`;

test('マウスを載せると先頭の投稿の操作帯は欠けず、返信の帯は上にはみ出した部分も押せる', async () => {
  for (const [html, log] of [[feedFixture, '.ch-log'], [threadFixture, '.th-log']]) {
    const page = await openPage(html, 1280);
    await wireTools(page);
    await page.locator('.post-body p').first().hover();
    await expect.poll(() => page.locator('.post-tools').evaluate(n => Number(getComputedStyle(n).opacity))).toBe(1);
    const bar = await box(page, '.post-tools');
    expect(bar.top).toBeGreaterThanOrEqual((await box(page, log)).top);
    expect(bar.left).toBeGreaterThan((await box(page, '.post:has(.post-tools) .post-name')).right);
    expect(bar.right).toBeLessThanOrEqual((await box(page, log)).right);
    const top = (await box(page, '.post:has(.post-tools)')).top;
    const hits = await page.locator('.post-tool').evaluateAll(buttons => buttons.map(button => {
      const r = button.getBoundingClientRect();
      const y = r.top + 3;
      return { y, hit: button.contains(document.elementFromPoint(r.left + r.width / 2, y)) };
    }));
    for (const point of hits) {
      expect(point.hit).toBe(true);
      if (log === '.th-log') expect(point.y).toBeLessThan(top);
    }
  }
});

for (const touch of [false, true]) {
  test(touch ? 'タッチでは投稿とチェックリストの背景を変えず、その他を押せる' : 'マウスを載せると投稿とチェックリストの背景が変わる', async () => {
    for (const [html, target] of [[feedFixture, '#feedPost'], [threadFixture, 'ul.ck']]) {
      // 同じ幅で入力方式だけを変える。
      const page = await openPage(html, 390, touch);
      const before = await background(page, target);
      const text = page.locator('.post-body p').first();
      if (touch) {
        const more = await box(page, '.post-tool.more');
        expect(more.left).toBeGreaterThan((await box(page, '.post-when')).right);
        expect(more.right).toBeLessThanOrEqual(390);
        expect(await page.locator('.post-tool:visible').count()).toBe(1);
        await text.tap();
        expect(await background(page, target)).toBe(before);
        await page.locator('.post-tool.more').tap({ timeout: 1500 });
        expect(await background(page, target)).toBe(before);
      } else {
        await text.hover();
        expect(await background(page, target)).not.toBe(before);
      }
    }
  });
}

test('スレッドの作業ログ見出しと返信区切りは本文より小さく同じ大きさで読める', async () => {
  for (const width of [390, 1280]) {
    const page = await openPage(threadFixture, width);
    const size = (selector: string) => page.locator(selector).evaluate(n => parseFloat(getComputedStyle(n).fontSize));
    expect(await size('.th-worklog-head')).toBe(await size('.th-rdiv'));
    expect(await size('.th-rdiv')).toBeLessThan(await size('.post-body p'));
  }
});

const contextFixture = (prefix: string) => `
<div id="channelsBody" style="position:fixed;inset:0">
  <form class="composer th-composer" id="${prefix}Composer">
    <div class="context-strip" id="${prefix}ContextStrip">
      <div class="context-meter-wrap" id="${prefix}ContextMeterWrap"><div class="context-meter readonly" id="${prefix}ContextMeter" role="group" aria-label="Owl のコンテキスト 60%"><span class="context-meter-subject">Owl の長い表示名をここに入れる</span><span class="context-meter-bar"><span style="width:60%"></span></span>60% · 120k/200k</div></div>
      <div class="context-strip-status" id="${prefix}ContextStripStatus"><span class="context-strip-text">圧縮中</span></div>
      <button type="button" class="usage-chip" id="${prefix}UsageChip">5時間 20%</button>
      <div class="work-entry" id="${prefix}WorkEntry"><button type="button" class="strip-chip bg-chip" id="${prefix}WorkEntryButton">BG</button></div>
    </div>
    <div class="cbox" id="${prefix}Cbox">
      <textarea id="${prefix}Prompt" aria-label="返信"></textarea>
      <div class="crow">
        <button type="button" class="chip model" hidden>model</button>
        <button type="button" class="chip folder" hidden>folder</button>
        <span class="crow-gap"></span>
        <button type="button" class="send" aria-label="送信">↑</button>
      </div>
    </div>
  </form>
</div>`;


for (const prefix of ['th', 'chFeed']) {
  const area = prefix === 'th' ? 'スレッド' : 'チャンネル';
  test(`${area}の文脈メーターは広い画面で他の表示と並び、狭い画面では作業ボタンを残して隠れる`, async () => {
    const page = await openPage(contextFixture(prefix), 1280, true);
    const meter = page.locator('.context-meter');
    expect(await meter.evaluate(n => getComputedStyle(n).cursor)).toBe('default');
    let right = 0;
    for (const item of ['.bg-chip', '.context-meter', '.context-strip-status', '.usage-chip']) {
      const r = await box(page, item);
      expect(r.width).toBeGreaterThan(0);
      expect(r.left).toBeGreaterThanOrEqual(right);
      right = r.right;
    }
    expect(right).toBeLessThanOrEqual(1280);
    const subject = await box(page, '.context-meter-subject');
    expect(subject.width).toBeGreaterThan(0);
    expect(await page.locator('.context-meter-subject').evaluate(n => n.scrollWidth > n.clientWidth)).toBe(true);
    expect(subject.right).toBeLessThan((await box(page, '.context-meter-bar')).left);
    await page.setViewportSize({ width: 390, height: 760 });
    for (const item of ['.context-meter-wrap', '.context-strip-status', '.usage-chip']) {
      expect(await page.locator(item).boundingBox()).toBeNull();
    }
    const work = await box(page, '.bg-chip');
    expect(work.right).toBeLessThanOrEqual(390);
    expect(work.height).toBeGreaterThanOrEqual(44);
    await page.locator('.bg-chip').tap({ trial: true, timeout: 1500 });
  });
}

test('狭い入力欄はモデルやフォルダーがないときだけ空きを取り、送信を右端に保つ', async () => {
  const page = await openPage(contextFixture('th'), 390, true);
  const send = await box(page, '.send');
  expect((await box(page, '.crow-gap')).width).toBeGreaterThan(20);
  expect(send.right).toBeGreaterThan(390 * 0.85);
  expect(send.right).toBeLessThanOrEqual(390);
  await page.locator('.send').tap({ trial: true, timeout: 1500 });
  for (const chip of ['.model', '.folder']) {
    await page.locator(chip).evaluate(n => n.removeAttribute('hidden'));
    expect((await box(page, '.crow-gap')).width).toBe(0);
    expect((await box(page, chip)).right).toBeLessThanOrEqual(send.left);
    expect((await box(page, '.send')).right).toBeCloseTo(send.right, 0);
    await page.locator('.send').tap({ trial: true, timeout: 1500 });
  }
});
