// @vitest-environment node
// #961 の確認範囲。投稿と入力欄は実サーバーにつないだ製品の画面で測る。
import type { Locator, Page, WebSocketRoute } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { openMain, startRig, waitUntil } from '../lib/child-modal-rig.mjs';

let rig: Awaited<ReturnType<typeof startRig>>;
let mouse: Page, touch: Page, socket: WebSocketRoute;
let feed: string, thread: string, dm: string, dmThread: string, sysThread: string, sessionId: string;
let root: string, reply: string, channelId: string, threadId: string;
const wide = 2048;
const viewport = (width: number) => ({ width, height: 900 });
const paragraphs = '一つ目の段落。\n\n二つ目の段落。';
const reference = new Map<number, number>();

beforeAll(async () => {
  rig = await startRig({ tag: 'channels-layout', viewport: viewport(wide), env: { PLEIAD_FAKE_USAGE: '1' } });
  const invoke = (op: string, args: object) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const owl = await invoke('bots.create', { name: 'OwlLongDisplayName', backend: 'fake' });
  const lynx = await invoke('bots.create', { name: 'Lynx', backend: 'fake' });
  const created = await invoke('channels.create', { name: 'Layout', members: [owl.id, lynx.id] });
  channelId = created.id;
  const firstPost = await invoke('channels.post', { channelId, text: paragraphs });
  threadId = firstPost.id;
  // 先頭の投稿をスクロール領域の上端まで動かせるだけの後続の投稿を置く。狭い画面でも、先頭の投稿が最初の読み込みに入る数にする。
  for (let i = 0; i < 7; i++) {
    await invoke('channels.post', { channelId, text: '続き ' + i + '\n\n' + paragraphs });
  }
  const target = { channelId, threadId };
  const turn = async (bot: { id: string; name: string }, text: string) => {
    await invoke('channels.post', { ...target, text: '@' + bot.name + ' ' + text });
    return waitUntil(async () => (await invoke('channels.read', target)).posts.find(
      p => p.turn?.botId === bot.id && p.state === 'done'), 'bot reply');
  };
  // 子の作業があると作業ボタンが、複数のボットが返事をするとメーターに名前が出る。
  await turn(lynx, 'ply:' + JSON.stringify({
    name: 'pleiad_delegate', arguments: { kind: 'mechanical', backend: 'fake', task: 'active-shell', title: '確認' },
  }));
  const answer = await turn(owl, 'steps:' + JSON.stringify({ steps: [
    { tool: 'Bash', input: { command: 'echo ok' }, result: 'ok', ms: 20 },
    { text: '返答です。\n\n- [ ] 確認する\n- [x] 読む' },
  ] }));
  sessionId = answer.turn.sessionId;
  root = `#chFeed [data-post-id="${threadId}"]`;
  reply = `#chThread [data-post-id="${answer.id}"]`;
  const channel = rig.url + '#pleiad/channels/channel/';
  feed = channel + channelId;
  thread = feed + '/' + threadId;
  // 流れには文脈メーターと作業ボタンは出ない。使用量は DM のスレッドで測る。
  // 上限で断られたターンはシステム行ではなく、失敗の投稿で終わる。
  const bot = await invoke('bots.create', { name: 'Fox', backend: 'fake' });
  dm = channel + bot.dmChannelId;
  const dmRoot = await invoke('channels.post', { channelId: bot.dmChannelId, text: 'limit ' + (Date.now() + 600_000) });
  dmThread = dm + '/' + dmRoot.id;
  await waitUntil(async () => (await invoke('channels.read', { channelId: bot.dmChannelId, threadId: dmRoot.id })).posts.some(
    p => p.author.kind === 'bot' && p.state === 'failed' && String(p.text ?? '').includes('上限で断られました')), 'DM limit failure');
  // システム行は、止めたスレッドの「中断しました」で測る。流れの読み込み量を変えないよう、別のチャンネルに置く。
  const stoppedChannel = await invoke('channels.create', { name: 'Stopped', members: [owl.id] });
  const stopped = await invoke('channels.post', { channelId: stoppedChannel.id, text: '止めたスレッド' });
  await invoke('channels.stopThread', { channelId: stoppedChannel.id, threadId: stopped.id });
  sysThread = channel + stoppedChannel.id + '/' + stopped.id;

  mouse = rig.page;
  touch = await rig.browser.newPage({ viewport: viewport(390), hasTouch: true, locale: 'ja-JP' });
  touch.on('pageerror', e => rig.pageErrors.push(e.message));
  // 圧縮中の短い表示を測るため、実際の接続に開始通知を差し込めるようにする。
  await mouse.routeWebSocket(url => url.pathname === '/ws', ws => {
    ws.connectToServer();
    socket = ws;
  });
  const chat = await rig.client.runTurn({ backend: 'fake', cwd: rig.work, prompt: 'echo:' + paragraphs });
  for (const page of [mouse, touch]) {
    page.setDefaultTimeout(5000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(rig.url);
    await page.locator('#groups').waitFor({ state: 'attached' });
    await page.evaluate(() => document.querySelector<HTMLDialogElement>('#onboardingDialog')?.close());
  }
  await openMain(rig, chat.sessionId);
  const body = mouse.locator('#log .body').filter({ hasText: '一つ目の段落' }).last();
  for (const width of [1280, 360]) {
    await mouse.setViewportSize(viewport(width));
    reference.set(width, await gap(body));
  }
}, 60_000);

afterAll(async () => {
  await rig?.close();
  expect(rig?.pageErrors).toEqual([]);
});

async function show(page: Page, url: string, width: number, threadReply = reply) {
  await page.setViewportSize(viewport(width));
  await page.goto(url);
  const ready = url === thread ? threadReply : url === sysThread ? '#chThread .th-sys' : url === dm ? '#chFeed .post.mine' : url === dmThread ? `#chThread [data-post-id="${dmThread.split('/').at(-1)}"]` : root;
  await page.locator(ready).waitFor();
  await page.locator('#chDeck:not(.moving)').waitFor();
}

function box(node: Locator) {
  return node.evaluate(n => {
    const { left, right, top, bottom, width, height } = n.getBoundingClientRect();
    return { left, right, top, bottom, width, height };
  });
}

async function gap(body: Locator) {
  const first = await box(body.locator('p').first());
  const next = await box(body.locator('p').nth(1));
  return (next.top - first.bottom) / await body.evaluate(n => parseFloat(getComputedStyle(n).fontSize));
}

for (const width of [360, 1280]) {
  test(`幅${width}で投稿者と本文が重ならず、段落の間隔が通常の会話と揃う`, async () => {
    await show(mouse, feed, width);
    const post = mouse.locator(root);
    const avatar = await box(post.locator('.post-av'));
    const name = await box(post.locator('.post-name'));
    const body = await box(post.locator('.post-body'));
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
    const spacing = await gap(post.locator('.post-body'));
    expect(spacing).toBeGreaterThan(0);
    expect(spacing).toBeCloseTo(reference.get(width)!, 2);
  }, 15_000);
}

test('狭い画面で本文の文字と行間を広げ、システム行は小さく保つ', async () => {
  await show(mouse, dm, 1280);
  const font = (scope: string, selector: string) => mouse.locator(scope + ' ' + selector + ' .post-body').first().evaluate(node => {
    const style = getComputedStyle(node);
    return { size: parseFloat(style.fontSize), line: parseFloat(style.lineHeight) };
  });
  const normal = await font('#chFeed', '.mine');
  await mouse.setViewportSize(viewport(360));
  const narrow = await font('#chFeed', '.mine');
  expect(narrow.size).toBeGreaterThan(normal.size);
  expect(narrow.line / narrow.size).toBeGreaterThan(normal.line / normal.size);
  await show(mouse, sysThread, 360);
  const sys = await mouse.locator('#chThread .th-sys').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  expect(sys).toBeLessThan(narrow.size);
}, 15_000);

test('先頭の投稿の操作帯は欠けず、返信の帯は上にはみ出した部分も押せる', async () => {
  for (const [url, selector, log] of [[feed, root, '.ch-log'], [thread, reply, '.th-log']]) {
    await show(mouse, url, wide);
    const post = mouse.locator(selector);
    await mouse.mouse.move(1, 1);
    if (url === feed) {
      await post.evaluate(n => n.scrollIntoView({ block: 'start', behavior: 'instant' }));
      const offset = (await box(post)).top - (await box(mouse.locator(log))).top;
      expect(Math.abs(offset)).toBeLessThan(2);
    }
    await post.locator('.post-body p').first().hover();
    const tools = post.locator('.post-tools');
    await expect.poll(() => tools.evaluate(n => Number(getComputedStyle(n).opacity))).toBe(1);
    const bar = await box(tools);
    const area = await box(mouse.locator(log));
    expect(bar.top).toBeGreaterThanOrEqual(area.top - 0.5);
    expect(bar.left).toBeGreaterThan((await box(post.locator('.post-name'))).right);
    expect(bar.right).toBeLessThanOrEqual(area.right);
    const top = (await box(post)).top;
    const hits = await tools.locator('button:visible').evaluateAll(buttons => buttons.map(button => {
      const r = button.getBoundingClientRect();
      const y = r.top + 3;
      return { y, hit: button.contains(document.elementFromPoint(r.left + r.width / 2, y)) };
    }));
    expect(hits.length).toBeGreaterThan(1);
    for (const point of hits) {
      expect(point.hit).toBe(true);
      if (url === thread) expect(point.y).toBeLessThan(top);
    }
  }
}, 20_000);

function background(node: Locator) {
  return node.evaluate(async n => {
    await Promise.all(n.getAnimations().map(animation => animation.finished));
    return getComputedStyle(n).backgroundColor;
  });
}

for (const tapping of [false, true]) {
  test(tapping ? 'タッチでは投稿とチェックリストの背景を変えず、その他を押せる' : 'マウスを載せると投稿とチェックリストの背景が変わる', async () => {
    const page = tapping ? touch : mouse;
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(tapping);
    for (const [url, selector] of [[feed, root], [thread, reply]]) {
      await show(page, url, 390);
      const post = page.locator(selector);
      const target = url === feed ? post : post.locator('ul.ck');
      const text = post.locator('.post-body p').first();
      // 目次や作業履歴が届くと本文が差し替わる。スクロールは段落を取り直せる hover と tap に任せる。
      await page.mouse.move(1, 1);
      const before = await background(target);
      if (tapping) {
        const more = post.locator('.post-tool.more');
        // 作業履歴が届くと投稿の道具の帯ごと作り直される。要素を取ってから測るまでに外れると、位置は 0・不透明度は空になる。
        // 位置と不透明度は、要素の取得から測定までを 1 回の同期処理にし、測る瞬間に DOM にある帯だけを測る。作り直しの最中なら null を返して測り直す。
        // 見えている道具の数は Playwright の :visible で数える。
        const measureTools = () => page.evaluate(sel => {
          const node = document.querySelector(sel);
          const button = node?.querySelector('.post-tool.more');
          const when = node?.querySelector('.post-when');
          const bar = button?.closest('.post-tools');
          if (!node || !button || !when || !bar) return null;
          const rect = button.getBoundingClientRect();
          return {
            apart: rect.left > when.getBoundingClientRect().right,
            inside: rect.right <= 390,
            opaque: Number(getComputedStyle(button).opacity) > 0 && Number(getComputedStyle(bar).opacity) > 0,
          };
        }, selector);
        await expect.poll(measureTools, { timeout: 5000 }).toEqual({ apart: true, inside: true, opaque: true });
        expect(await post.locator('.post-tool:visible').count()).toBe(1);
        await text.tap();
        expect(await background(target)).toBe(before);
        // メニューを開いている間は選択色が付く。閉じた後にタッチの色を残さない。
        await more.tap();
        const menu = page.getByRole('menu', { name: 'その他' });
        try { await menu.waitFor(); }
        finally { await page.keyboard.press('Escape'); }
        await menu.waitFor({ state: 'hidden' });
        expect(await background(target)).toBe(before);
      } else {
        await text.hover();
        expect(await background(target)).not.toBe(before);
      }
    }
  }, 20_000);
}

test('スレッドの作業ログ見出しと返信区切りは本文より小さく同じ大きさで読める', async () => {
  for (const width of [390, 1280]) {
    await show(mouse, thread, width);
    const size = (selector: string) => mouse.locator(selector).evaluate(n => parseFloat(getComputedStyle(n).fontSize));
    expect(await size(reply + ' .th-worklog-head')).toBe(await size('#chThread .th-rdiv'));
    expect(await size('#chThread .th-rdiv')).toBeLessThan(await size(reply + ' .post-body p'));
  }
}, 15_000);

test('スレッドの文脈メーター、圧縮状況、使用量が並び、狭い画面では作業ボタンが残る', async () => {
  await show(mouse, thread, wide);
  const meter = mouse.locator('#thContextMeter');
  await meter.waitFor();
  await mouse.locator('#thWorkEntryButton').waitFor();
  const notify = (phase: string) => socket.send(JSON.stringify({
    kind: 'event', event: { type: 'compaction', sessionId, phase, trigger: 'auto' },
  }));
  notify('start');
  try {
    await mouse.locator('#thContextStripStatus').getByText(/圧縮/).waitFor();
    expect(await meter.evaluate(n => getComputedStyle(n).cursor)).toBe('default');
    let right = 0;
    for (const id of ['thWorkEntryButton', 'thContextMeter', 'thContextStripStatus', 'thUsageChip']) {
      const r = await box(mouse.locator('#' + id));
      expect(r.width).toBeGreaterThan(0);
      expect(r.left).toBeGreaterThanOrEqual(right);
      right = r.right;
    }
    expect(right).toBeLessThanOrEqual(wide);
    const subject = meter.locator('.context-meter-subject');
    expect(await subject.evaluate(n => n.clientWidth > 0 && n.scrollWidth > n.clientWidth)).toBe(true);
    expect((await box(subject)).right).toBeLessThan((await box(meter.locator('.context-meter-bar'))).left);
    await mouse.setViewportSize(viewport(390));
    for (const id of ['thContextStripStatus', 'thUsageChip']) {
      expect(await mouse.locator('#' + id).boundingBox()).toBeNull();
    }
  } finally { notify('complete'); }
  await show(touch, thread, 390);
  await expect.poll(() => touch.locator('#thContextMeter').textContent()).toContain('%');
  expect(await touch.locator('#thContextMeterWrap').boundingBox()).toBeNull();
  const work = touch.locator('#thWorkEntryButton');
  expect((await box(work)).right).toBeLessThanOrEqual(390);
  expect((await box(work)).height).toBeGreaterThanOrEqual(44);
  await work.tap({ trial: true });
}, 20_000);

test('ダイレクトメッセージのスレッドの使用量は広い画面に表示し、狭い画面では畳む', async () => {
  await show(mouse, dmThread, 1280);
  const usage = mouse.locator('#thUsageChip');
  await usage.waitFor();
  expect((await box(usage)).right).toBeLessThanOrEqual((await box(mouse.locator('#thContextStrip'))).right);
  await mouse.setViewportSize(viewport(390));
  expect(await usage.boundingBox()).toBeNull();
}, 15_000);

async function overlapMoreWithSend(page: Page, prefix: 'chFeed' | 'th') {
  const aligned = await page.evaluate((prefix) => {
    const feed = prefix === 'chFeed';
    const scope = document.getElementById(feed ? 'chFeed' : 'chThread');
    const log = scope?.querySelector<HTMLElement>(feed ? '.ch-log' : '.th-log');
    const send = document.getElementById(prefix + 'Send');
    if (!scope || !log || !send) throw new Error('送信と操作帯の測定対象がありません');
    const sr = send.getBoundingClientRect();
    const sx = sr.left + sr.width / 2;
    const sy = sr.top + sr.height / 2;
    const max = Math.max(0, log.scrollHeight - log.clientHeight);
    for (const tool of scope.querySelectorAll<HTMLElement>('.post-tool.more')) {
      const tr = tool.getBoundingClientRect();
      if (sx < tr.left || sx > tr.right) continue;
      const wanted = log.scrollTop + tr.top + tr.height / 2 - sy;
      const next = Math.min(max, Math.max(0, wanted));
      const top = tr.top + log.scrollTop - next;
      const bottom = tr.bottom + log.scrollTop - next;
      if (sy < top || sy > bottom) continue;
      log.scrollTop = next;
      return true;
    }
    return false;
  }, prefix);
  expect(aligned).toBe(true);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test('狭い入力欄はモデルやフォルダーがないときだけ空きを取り、送信を右端に保つ', async () => {
  const invoke = (op: string, args: object) => rig.client.cmd('invoke', { op, args });
  let threadFiller = '';
  for (let i = 0; i < 8; i++) {
    const post = await invoke('channels.post', { channelId, threadId, text: '返信の続き ' + i + '\n\n' + paragraphs });
    threadFiller = post.id;
  }
  for (const prefix of ['chFeed', 'th'] as const) {
    if (prefix === 'chFeed') {
      await show(touch, feed, 390);
    } else {
      // 返信を足した後の末尾には、準備時の bot の返答は含まれないことがある。
      await show(touch, thread, 390, `#chThread [data-post-id="${threadFiller}"]`);
    }
    const form = touch.locator('#' + prefix + 'Composer');
    await form.locator('#' + prefix + 'Prompt').fill('送信前');
    const send = form.locator('#' + prefix + 'Send');
    await overlapMoreWithSend(touch, prefix);
    const r = await box(send);
    expect(r.right).toBeGreaterThan(390 * 0.85);
    expect(r.right).toBeLessThanOrEqual(390);
    expect(await send.evaluate(n => {
      const rect = n.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return !!hit && n.contains(hit);
    })).toBe(true);
    const gap = await box(form.locator('.crow-gap'));
    if (prefix === 'chFeed') {
      expect(await form.locator('.chip.model:visible, .chip.folder:visible').count()).toBe(0);
      expect(gap.width).toBeGreaterThan(20);
    } else {
      expect(gap.width).toBe(0);
      for (const chip of ['.model', '.folder']) {
        const item = await box(form.locator(chip));
        expect(item.width).toBeGreaterThan(0);
        expect(item.right).toBeLessThanOrEqual(r.left);
      }
    }
    await send.tap({ trial: true });
  }
}, 20_000);
