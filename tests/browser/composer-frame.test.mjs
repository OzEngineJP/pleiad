import { startRig, makeRoot, delegateChild, openPage, openChildModal } from '../lib/child-modal-rig.mjs';
import { writeSessions } from '../lib/data-store.mjs';
import { routeSecondHost } from '../lib/second-host.mjs';
import { remoteOwnerId } from '../../core/remote/agent-protocol.mjs';
import { MENU_PATH, MORE_PATH, WAND_PATH } from '../../web/icons.mjs';
import { beforeAll, beforeEach, afterAll, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

let rig, parent;
beforeAll(async () => {
  rig = await startRig({ tag: 'composer-frame' });
  rig.page.setDefaultTimeout(8000);
  await rig.client.cmd('setPref', { key: 'composer.suggestions', value: true });
  parent = await makeRoot(rig);
}, 60000);

beforeEach(async () => {
  await rig.page.emulateMedia({ reducedMotion: 'no-preference' });
  await rig.page.goto('about:blank');
  await rig.page.setViewportSize({ width: 1280, height: 800 });
  await openPage({ ...rig, url: rig.url + '#pleiad/chats/' + parent });
  await rig.page.waitForSelector('.m.user');
}, 60000);

afterAll(async () => { await rig?.close(); }, 30000);

test('感嘆符の手入力でシェルを開き、解除後は候補と送信履歴を使える', async () => {
  const { page } = rig;
  const prompt = page.locator('#prompt');
  await prompt.click();
  await prompt.evaluate(node => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '!');
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  await page.waitForFunction(() => document.querySelector('#prompt').value === '!');
  expect(await page.locator('#shellHead').isVisible()).toBe(false);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('!');
  await page.waitForSelector('#shellHead');
  await page.keyboard.press('Backspace');
  await page.waitForSelector('#shellHead', { state: 'hidden' });
  const text = 'echo:完了 suggest:確認して';
  await page.keyboard.insertText(text);
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('.composer-ghost.on');
  expect(await page.locator('.composer-ghost.on .cg-text').textContent()).toBe('確認して');
  await page.keyboard.press('ArrowUp');
  await page.waitForSelector('.recall-row.on');
  expect(await prompt.evaluate(node => node.value)).toBe(text);
  const other = await makeRoot(rig, 'echo:別の会話');
  const select = id => page.locator('#groups .row[data-session="' + id + '"]').click();
  await select(other);
  await page.locator('.m.user').getByText('echo:別の会話').waitFor();
  expect(await page.locator('.composer-ghost.on').count()).toBe(0);
  await select(parent);
  await page.waitForSelector('.composer-ghost.on');
  expect(await prompt.evaluate(node => node.value)).toBe('');
  await prompt.click();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.composer-ghost.on', { state: 'hidden' });
  await page.keyboard.insertText('/');
  await page.waitForSelector('#composer [role=option][aria-selected=true]');
  await page.keyboard.press('ArrowUp');
  expect(await page.locator('.recall-row.on').count()).toBe(0);
  await page.keyboard.press('Tab');
  expect(await prompt.evaluate(node => node.value)).toMatch(/^\/\S+/);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
}, 25000);

test('履歴の上に重なるヘッダーは上端から下へ薄くなる', async () => {
  const { page } = rig;
  await page.setViewportSize({ width: 390, height: 780 });
  await page.locator('#openSidebar').click({ trial: true });
  // 黒地と白い面の間で、ボタンのない中央の列の明るさを測る。
  const clip = await page.evaluate(() => {
    const frame = document.querySelector('#logFrame');
    const top = document.querySelector('#openSidebar').closest('.top');
    top.style.setProperty('--surface-paper', 'white');
    frame.style.background = 'black';
    for (const el of frame.children) el.style.visibility = 'hidden';
    const box = top.getBoundingClientRect();
    return { x: Math.floor(box.left + box.width / 2), y: Math.round(box.top), width: 1, height: 64 };
  });
  const png = await page.screenshot({ clip, animations: 'disabled' });
  const [start, middle, end] = await page.evaluate(async data => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(img, 0, 0);
    return [0, 32, 63].map(y => ctx.getImageData(0, y, 1, 1).data[0] / 255);
  }, png.toString('base64'));
  expect(start).toBeCloseTo(.9, 1);
  expect(middle).toBeLessThan(start);
  expect(middle).toBeGreaterThan(end);
  expect(end).toBeLessThan(.05);
});

test('会話の目次をボタンで開き、ショートカットで切り替える', async () => {
  const { page } = rig;
  const toc = page.locator('#tocEntry');
  await toc.click();
  await page.waitForSelector('#tocEntry[aria-expanded="true"]');
  expect(await page.locator('#filePreview').isVisible()).toBe(true);
  expect(await toc.evaluate(el => el.offsetWidth > 0 && el.offsetWidth === el.offsetHeight)).toBe(true);
  await toc.click();
  await page.waitForSelector('#tocEntry[aria-expanded="false"]');
  await page.keyboard.press('Control+f');
  await page.waitForSelector('#tocEntry[aria-expanded="true"]');
  await toc.click();
}, 20000);

test('作業一覧を閉じて会話の幅を保ち、再度開いてから閉じるアイコンで戻れる', async () => {
  const { page } = rig;
  const { taskId } = await delegateChild(rig, parent, { title: '子の作業', task: 'echo:完了' });
  await openChildModal(rig, parent, taskId);
  await page.setViewportSize({ width: 900, height: 800 });
  for (const id of ['workOpenList', 'workCloseList']) {
    expect(await page.locator('#' + id).getAttribute('aria-keyshortcuts')).toBe('Control+B');
  }
  const close = page.locator('#workDialog header [data-close]');
  expect(await close.getAttribute('aria-label')).toBeTruthy();
  expect(await close.getAttribute('title')).toContain('Esc');
  const sidebar = await page.locator('#sideAvatar').boundingBox();
  await page.locator('#workCloseList').click();
  await page.waitForFunction(() => document.querySelector('#workSide').offsetWidth === 52);
  expect((await page.locator('.work-detail').boundingBox()).width).toBeGreaterThanOrEqual(360);
  await page.keyboard.press('Control+b');
  await page.waitForFunction(() => document.querySelector('#workSide').offsetWidth === 320);
  expect(await page.locator('#sideAvatar').boundingBox()).toEqual(sidebar);
  await page.locator('#workDialog header [data-close] svg path').dispatchEvent('click');
  await page.waitForSelector('#workDialog', { state: 'hidden' });
}, 45000);

test('添付メニューに端末とホストを表示し、作業場所のフォルダーをたどれる', async () => {
  const { page } = rig;
  await page.locator('#attach').click();
  await page.waitForSelector('#attachPop [data-key=files]');
  expect(await page.locator('#attach').getAttribute('aria-expanded')).toBe('true');
  await page.waitForFunction(() => {
    const matrix = new DOMMatrix(getComputedStyle(document.querySelector('#attach svg')).transform);
    return Math.abs(matrix.a - Math.SQRT1_2) < .001 && Math.abs(matrix.b - Math.SQRT1_2) < .001;
  });
  expect(await page.locator('#attachPop [data-key=host]').isVisible()).toBe(true);
  await page.keyboard.press('Escape');
  await page.locator('#cwdChip').click();
  await page.locator('#cwdPop .caction').first().click();
  await page.waitForSelector('#cwdPop .crumb');
  await page.keyboard.press('Tab');
  const row = page.locator('#cwdPop .cbrowse .copt').first();
  await row.focus();
  expect(await row.evaluate(el => parseFloat(getComputedStyle(el).outlineOffset))).toBeLessThan(0);
  const here = await page.locator('#cwdPop .crumb').textContent();
  await page.locator('#cwdPop .cbrowse').getByText('..', { exact: true }).first().click();
  await page.waitForFunction(old => {
    const current = document.querySelector('#cwdPop .crumb')?.textContent;
    return current && old.startsWith(current) && old !== current;
  }, here);
  await page.keyboard.press('Escape');
}, 20000);

test('タッチ画面で長い入力と作業場所が収まり、一覧から会話のメニューを開ける', async () => {
  await rig.client.cmd('setStatus', { sessionId: parent, status: '進行中' });
  const page = await rig.browser.newPage({ hasTouch: true, locale: 'ja-JP' });
  page.setDefaultTimeout(8000);
  try {
    await openPage({ ...rig, page, url: rig.url + '#pleiad/chats/' + parent });
    await page.waitForSelector('.m.user');
    await page.setViewportSize({ width: 390, height: 780 });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 28, bottom: 32 } });
    expect(await page.locator('meta[name=viewport]').evaluate(meta => meta.content.split(',').map(v => v.trim()))).toContain('viewport-fit=cover');
    await page.waitForSelector('#openSidebar');
    await page.locator('#openSidebar').tap({ trial: true });
    expect(await page.locator('#titleWand').isVisible()).toBe(false);
    expect(await page.locator('#sessionMore').isVisible()).toBe(true);
    expect(await page.locator('#cwdChip .caret:visible').count()).toBe(0);
    expect(await page.evaluate(() => {
      const button = document.querySelector('#openSidebar');
      const { x, y, width, height } = button.getBoundingClientRect();
      return [document.documentElement.clientHeight, button.closest('.top').offsetHeight,
        button.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
        getComputedStyle(button).boxShadow, getComputedStyle(document.querySelector('.nav-latest')).boxShadow];
    })).toEqual([780, 64, true, 'none', 'none']);
    await page.locator('#prompt').click();
    const longWork = path.join(rig.work, ...Array.from({ length: 12 }, (_, i) => '長い作業場所-' + i));
    fs.mkdirSync(longWork, { recursive: true });
    await rig.client.cmd('setTurnSettings', { sessionId: parent, cwd: longWork });
    await page.waitForFunction(() => {
      const label = document.querySelector('#cwdChip .v');
      return label && label.scrollWidth > label.offsetWidth;
    });
    await page.keyboard.insertText('長い入力\n'.repeat(40));
    const size = await page.evaluate(() => {
      const prompt = document.querySelector('#prompt');
      const label = document.querySelector('#cwdChip .v');
      const send = document.querySelector('#send').getBoundingClientRect();
      return {
        line: parseFloat(getComputedStyle(prompt).lineHeight), font: parseFloat(getComputedStyle(prompt).fontSize),
        height: prompt.offsetHeight, content: prompt.scrollHeight,
        width: label.offsetWidth, full: label.scrollWidth,
        right: send.right, end: label.getBoundingClientRect().right, left: send.left,
      };
    });
    expect(size.height).toBeGreaterThan(80);
    expect(size.font).toBeGreaterThanOrEqual(16);
    expect(size.height).toBeLessThanOrEqual(size.line * 6 + 20);
    expect((await page.locator('#cwdChip').boundingBox()).height).toBe(44);
    expect(size.content).toBeGreaterThan(size.height);
    expect(size.width).toBeGreaterThan(0);
    expect(size.width).toBeLessThan(size.full);
    expect(size.end).toBeLessThanOrEqual(size.left);
    expect(size.right).toBeLessThanOrEqual(390);
    const send = await page.locator('#send').boundingBox();
    expect(send.y + send.height).toBeLessThanOrEqual(780 - 32);
    expect((await page.locator('#openSidebar').boundingBox()).y).toBeGreaterThanOrEqual(28);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.evaluate(() => {
      const close = document.querySelector('#closeSidebar');
      const focus = close.focus.bind(close);
      let attempts = 0;
      close.focus = options => { if (++attempts > 1) focus(options); };
    });
    await page.locator('#openSidebar').tap();
    await page.waitForSelector('#openSidebar[aria-expanded="true"]');
    await page.waitForSelector('#closeSidebar:focus');
    await page.waitForSelector('main[inert]');
    expect(await page.locator('#sidebar .grp-add:visible').first().evaluate(el => getComputedStyle(el).opacity)).toBe('1');
    // 引き出しは 240ms かけて滑り込む。滑り終える前に行の位置を測ると、指を置く点が最終の位置の行の外（左の rail）に落ちる
    await page.waitForFunction(() => {
      const side = document.querySelector('#sidebar');
      return side.getBoundingClientRect().left === 0 && side.getAnimations().length === 0;
    });
    const draggable = page.locator('#groups [draggable=true]').first();
    const dragBox = await draggable.boundingBox();
    const x = dragBox.x + dragBox.width / 2, y = dragBox.y + dragBox.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    await page.waitForSelector('#groups [draggable=true].lp-ready');
    expect(await draggable.evaluate(node => getComputedStyle(node).boxShadow !== 'none')).toBe(true);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForSelector('#groups [draggable=true].lp-ready', { state: 'detached' });
    await page.keyboard.press('Escape');
    await page.locator('.pop.menu.shared-popover').waitFor({ state: 'hidden' });
    await page.locator('#groups .row[data-session] .row-more').first().tap();
    await page.waitForSelector('.pop.menu.shared-popover .li');
    await page.keyboard.press('Escape');
    await page.locator('#closeSidebar').tap();
    await page.waitForSelector('#openSidebar[aria-expanded="false"]');
    await page.waitForSelector('main[inert]', { state: 'detached' });
  } finally { await page.close(); }
}, 20000);

test('会話、チャンネル、スレッド、bot の同じ操作には同じ絵を出す', async () => {
  const { page, client } = rig;
  const icon = selector => page.locator(selector + ' svg path').first().getAttribute('d');
  expect(await icon('#titleWand')).toBe(WAND_PATH);
  expect(await icon('#sessionMore')).toBe(MORE_PATH);
  const invoke = (op, args) => client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'icons', cwd: rig.work, members: [bot.id] });
  const post = await invoke('channels.post', { channelId: channel.id, text: 'echo:題', to: bot.id });
  const go = path => page.evaluate(path => { location.hash = '#pleiad/channels/' + path; }, path);
  const checkOverlay = async (history, composer) => {
    const log = await page.locator(history).boundingBox();
    const box = await page.locator(composer).boundingBox();
    expect(log.y + log.height).toBeGreaterThan(box.y);
    expect(log.y + log.height).toBeGreaterThanOrEqual(box.y + box.height - 1);
  };
  await go('channel/' + channel.id);
  await page.locator('#chFeed .post').first().waitFor();
  await checkOverlay('#chFeed', '#chFeedComposer');
  expect(await page.locator('#channelsView .top:visible .more-btn:visible').count()).toBe(0);
  await go('channel/' + channel.id + '/' + post.id);
  await page.waitForSelector('#thPrompt');
  expect(await page.locator('#thDestChip:visible,#thModeChip:visible').count()).toBe(0);
  await page.waitForSelector('#thModelChip');
  await page.waitForSelector('#thCwdChip');
  await checkOverlay('.th-frame', '#thComposer');
  // 手元 1 台ではホストの行が出ない
  await page.locator('#thCwdChip').click();
  await page.waitForSelector('#thCwdPop');
  await page.waitForSelector('#thCwdPop .host-picker', { state: 'detached' });
  expect(await page.locator('#thCwdPop input[type=radio]').count()).toBe(0);
  await page.keyboard.press('Escape');
  // 2 台あるときは行が出て、スレッドのメインは固定（選ぶラジオを出さない）
  const two = await rig.browser.newPage();
  try {
    two.setDefaultTimeout(8000);
    const waitForSecondHost = await routeSecondHost(two);
    await two.goto(rig.url + '#pleiad/channels/channel/' + channel.id + '/' + post.id);
    await waitForSecondHost();
    await two.evaluate(() => document.getElementById('onboardingDialog')?.close());
    await two.locator('#thCwdChip').click();
    await two.locator('#thCwdPop .host-picker-summary').click();
    await two.waitForSelector('#thCwdPop [data-locked]');
    expect(await two.locator('#thCwdPop input[type=radio]').count()).toBe(0);
  } finally { await two.close(); }
  expect(await icon('.th-top .side-opener')).toBe(MENU_PATH);
  expect(await icon('#thTitleWand')).toBe(WAND_PATH);
  expect(await icon('#thMore')).toBe(MORE_PATH);
  const touch = await rig.browser.newPage({ hasTouch: true, viewport: { width: 390, height: 780 } });
  try {
    touch.setDefaultTimeout(8000);
    await touch.goto(rig.url + '#pleiad/channels/channel/' + channel.id + '/' + post.id);
    await touch.evaluate(() => document.getElementById('onboardingDialog')?.close());
    await touch.waitForSelector('.th-frame .post');
    await touch.waitForSelector('#thComposer [data-pill=closed]');
    expect(await touch.locator('#thPrompt:focus').count()).toBe(0);
  } finally { await touch.close(); }
  await go('bot/' + bot.id);
  expect(await icon('.bp-more')).toBe(MORE_PATH);
}, 30000);

test('入力欄とヘッダーの並び、文字、操作ボタンの大きさ', async () => {
  const { page } = rig;
  const measured = await page.evaluate(async () => {
    await document.fonts.ready;
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const ordered = (...selectors) => selectors.map(rect).every((box, i, all) =>
      box.width > 0 && (!i || (all[i - 1].right <= box.left && box.top < all[i - 1].bottom)));
    const chips = ['#modelChip', '#cwdChip'].map(selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return [Math.round(rect(selector).height), style.fontSize, style.fontWeight, style.paddingLeft, style.paddingRight,
        style.fontFamily === getComputedStyle(document.body).fontFamily];
    });
    return {
      chips,
      header: ordered('.vc-call', '#todoEntry', '#tocEntry', '#browserEntry'),
      sizes: ['.vc-call', '#todoEntry', '#tocEntry', '#browserEntry'].map(s => [rect(s).width, rect(s).height]),
      row: ordered('#attach', '#modelChip', '#cwdChip', '#send', '#sendMore'),
      lines: rect('#prompt').height < 2 * parseFloat(getComputedStyle(document.querySelector('#prompt')).lineHeight),
      above: rect('#prompt').bottom <= rect('#attach').top,
      more: getComputedStyle(document.querySelector('#sendMore')).backgroundColor,
    };
  });
  expect(measured.chips[0]).toEqual(measured.chips[1]);
  expect(measured.chips[0][0]).toBeGreaterThan(0);
  expect(parseFloat(measured.chips[0][1])).toBeGreaterThan(0);
  expect(measured.chips[0][3]).toBe(measured.chips[0][4]);
  expect(measured.chips[0][5]).toBe(true);
  // ブラウザーで読み込む import が Vitest 用に変換されないようにする。
  const spring = await page.evaluate("import('/motion.mjs').then(m => ['smooth', 'snappy'].map(name => m.springPreset(name)))");
  expect(spring.every(v => Number.isFinite(v.response) && Number.isFinite(v.bounce) && v.response > 0 && v.bounce >= 0)).toBe(true);
  expect(spring[0].response).toBeGreaterThan(spring[1].response);
  expect(spring[0].response).toBeLessThan(1);
  expect(spring[1].response).toBeGreaterThan(0.1);
  expect(spring[0].bounce).toBeLessThan(spring[1].bounce);
  expect(measured.header).toBe(true);
  expect(measured.sizes.every(([w, h]) => w > 0 && Math.abs(w - h) < 1)).toBe(true);
  expect(measured.row).toBe(true);
  expect(measured.lines).toBe(true);
  expect(measured.above).toBe(true);
  expect(measured.more).toBe('rgba(0, 0, 0, 0)');
  expect(await page.locator('#sideAvatar').count()).toBe(1);
  expect(await page.locator('#sideMark').getAttribute('aria-controls')).toBe('sidebar');
  for (const id of ['openSidebar', 'chOpenSidebar', 'chThreadOpenSidebar']) {
    expect(await page.locator('#' + id).getAttribute('aria-label')).toBeTruthy();
  }
  expect(await page.locator('#notifBell:visible,#sidePlus:visible,#modeChip:visible').count()).toBe(0);
  // ブラウザー側のモジュールを読み込む。関数で渡すと Vitest が import を Node 用に変換する。
  expect(await page.evaluate(`(async () => {
    const { createSidebarDrawer } = await import('/sidebar-drawer.mjs');
    const drawer = createSidebarDrawer({ syncStripVisible() {} });
    try {
      return [false, true].map(hidden => {
        document.querySelector('#authNeed').hidden = hidden;
        drawer.syncAuthDot();
        return document.querySelector('#settingsAuthDot').hidden;
      });
    } finally { drawer.dispose(); }
  })()`)).toEqual([false, true]);
});

test('作業場所を確認中に閉じたら、応答が届いても変更を予約しない', async () => {
  const { page } = rig;
  await page.locator('#cwdChip').click();
  await page.evaluate(() => {
    const send = WebSocket.prototype.send;
    window.writes = [];
    WebSocket.prototype.send = function (data) {
      const message = JSON.parse(data);
      if (message.command === 'setTurnSettings') window.writes.push(message.args);
      if (message.command !== 'listDirs') return send.call(this, data);
      window.finishCheck = () => {
        const response = { kind: 'response', id: message.id, ok: true, result: { path: message.args.path, dirs: [] } };
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(response) }));
      };
    };
  });
  const field = page.locator('#cwdPop .cpath');
  await field.fill(rig.work + '/another');
  await field.press('Enter');
  await page.waitForFunction(() => Boolean(window.finishCheck));
  await field.press('Escape');
  await page.waitForSelector('#cwdPop', { state: 'hidden' });
  await page.evaluate(() => window.finishCheck());
  await page.locator('#cwdChip').click();
  await field.waitFor();
  expect(await page.evaluate(() => window.writes)).toEqual([]);
  await page.keyboard.press('Escape');
}, 20000);

test('中断と再開の表示、変更の印を画面幅ごとに測る', async () => {
  const { page } = rig;
  // 未読の印が付くのはエージェントが変更したときだけ。
  const command = { name: 'call_op', arguments: { op: 'todos.add', args: { items: [{ text: '画面の印を確かめる' }] } } };
  await rig.client.runTurn({ sessionId: parent, prompt: 'control:' + JSON.stringify(command) });
  const dot = page.locator('#todoEntry .entry-dot');
  await dot.waitFor();
  expect(await dot.evaluate(el => {
    const box = el.getBoundingClientRect(), host = el.closest('button').getBoundingClientRect();
    return box.width > 0 && Math.abs(box.width - box.height) < 1 && box.right <= host.right + 1 && box.bottom <= host.bottom + 1;
  })).toBe(true);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    if (width === 390) await page.waitForSelector('#composer [data-pill=closed]');
    await rig.client.cmd('runTurn', { sessionId: parent, prompt: 'slow' });
    await page.waitForSelector('#abort:not([hidden])');
    const running = await page.evaluate(() => {
      const abort = document.querySelector('#abort');
      const icon = abort.querySelector('svg');
      const size = icon.getBoundingClientRect();
      return {
        visible: abort.offsetWidth > 0 && abort.offsetHeight > 0,
        filled: getComputedStyle(icon).fill === getComputedStyle(abort).color,
        background: getComputedStyle(abort).backgroundColor,
        iconSquare: size.width > 0 && Math.abs(size.width - size.height) < 1,
      };
    });
    expect(running).toEqual({ visible: true, filled: true, background: 'rgba(0, 0, 0, 0)', iconSquare: true });
    await page.locator('#abort').click();
    await page.waitForSelector('dialog.abort-confirm[open]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#resume:not([hidden])');
    const stopped = await page.evaluate(() => {
      const resume = document.querySelector('#resume');
      const box = resume.getBoundingClientRect(), label = resume.querySelector('span').getBoundingClientRect();
      return { width: box.width, height: box.height, labelWidth: label.width, square: Math.abs(box.width - box.height) < 1 };
    });
    expect(stopped.height).toBeGreaterThan(0);
    if (width === 390) {
      expect(stopped.square).toBe(true);
      expect(stopped.labelWidth).toBe(0);
    } else {
      expect(stopped.labelWidth).toBeGreaterThan(0);
      expect(stopped.labelWidth).toBeLessThan(stopped.width);
    }
    expect(await page.locator('#resume').getAttribute('aria-label')).toBeTruthy();
    await page.locator('#resume').click();
    await page.waitForSelector('#resume', { state: 'hidden' });
    await page.waitForSelector('#abort', { state: 'hidden' });
  }
}, 20000);

async function failWrites(page, command, count) {
  await page.evaluate(({ command, count }) => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      const message = typeof data === 'string' && JSON.parse(data);
      if (message.command !== command) return send.call(this, data);
      if (--count === 0) WebSocket.prototype.send = send;
      const response = { kind: 'response', id: message.id, ok: false, error: 'failed-' + count };
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(response) })));
    };
  }, { command, count });
}

test('設定保存の失敗中は送信を止め、再試行の結果に合わせてフォーカスを移す', async () => {
  const { page } = rig;
  await failWrites(page, 'setTurnSettings', 2);
  await page.locator('#modelChip').click();
  await page.locator('#modelPop [data-key="nav:model"]').click();
  await page.locator('#modelPop [data-key=back]').click();
  await page.locator('#modelPop [data-key="nav:mode"]').click();
  await page.locator('#modelPop [data-key="mode:bypass"]').click();
  const retry = page.locator('#composerNote button').first();
  await retry.waitFor();
  await page.locator('#prompt').click();
  await page.keyboard.insertText('送らない');
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('#composerNote:focus');
  await retry.click();
  await page.locator('#composerNote').getByText(/failed-0/).waitFor();
  await page.waitForSelector('#composerNote button:focus');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.keyboard.press('Enter');
  await page.waitForSelector('#composerNote', { state: 'hidden' });
  await page.waitForSelector('#prompt:focus');
  await page.waitForSelector('#modelChip .mk');
  expect(await page.locator('#modelChip .mk').evaluate(el => {
    const style = getComputedStyle(el);
    return [el.classList.contains('danger'), style.fontWeight];
  })).toEqual([true, '400']);
  expect(await page.locator('#prompt').evaluate(el => el.value)).toBe('送らない');
  expect(await page.locator('.m.user').getByText('送らない').count()).toBe(0);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
}, 25000);

test('狭い画面で下書きの保存に失敗すると操作行の上に理由が出て再試行できる', async () => {
  const { page } = rig;
  await page.setViewportSize({ width: 390, height: 780 });
  await failWrites(page, 'saveDraft', 1);
  const prompt = page.locator('#prompt');
  await prompt.click();
  await page.waitForSelector('#composer [data-pill=open]:not(.pill-moving)');
  await page.keyboard.insertText('下書き');
  await page.waitForSelector('#draftFailRetry');
  await page.locator('#draftFailRetry').click({ trial: true });
  expect(await page.locator('#draftFail').evaluate(el => el.getAttribute('role') === 'status' && !el.hidden
    && el.contains(document.getElementById('draftFailText')) && el.contains(document.getElementById('draftFailRetry')))).toBe(true);
  expect(await page.locator('#draftFailText').textContent()).toBeTruthy();
  expect(await page.locator('#draftSaved').isVisible()).toBe(false);
  const fail = await page.locator('#draftFail').boundingBox();
  expect(fail.y + fail.height).toBeLessThanOrEqual((await page.locator('#cwdChip').boundingBox()).y);
  await page.locator('#draftFailRetry').click();
  await page.waitForSelector('#draftFail', { state: 'hidden' });
  expect(await prompt.evaluate(node => node === document.activeElement && node.value)).toBe('下書き');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
}, 20000);

test('リモートの委譲の子の依頼元行は頭の列に収まり、右のボタンと重ならない', async () => {
  const sessionId = 'remote-child-layout';
  const longTitle = 'リモートの委譲の子を開いたときの依頼元の会話の題がとても長い場合の確認用の文章'.repeat(4);
  const remoteRig = await startRig({
    tag: 'remote-origin-layout',
    seed: dataDir => writeSessions(dataDir, {
      [sessionId]: {
        backend: 'fake', cwd: process.cwd(), title: 'リモートの委譲の子', mode: 'default',
        createdAt: new Date().toISOString(), lastModified: Date.now(),
        delegation: {
          parentSessionId: remoteOwnerId('fixture-device', 'fixture-parent'), taskId: 'pleiad-task-fixture',
          remote: { deviceId: 'fixture-device', deviceName: 'REMOTE-TEST-PC', sessionId: 'fixture-parent', title: longTitle, mode: { autonomy: 'ask' }, childHosts: null },
        },
      },
    }),
  });
  try {
    const { page } = remoteRig;
    page.setDefaultTimeout(8000);
    await remoteRig.client.runTurn({ sessionId, prompt: 'echo:子の会話の本文' });
    await openPage({ ...remoteRig, url: remoteRig.url + '#pleiad/chats/' + sessionId });
    await page.waitForSelector('.m.user');
    await page.waitForSelector('#remoteOriginLine', { state: 'visible' });
    const panelOpen = () => page.evaluate(() => (document.querySelector('#filePreview')?.offsetWidth ?? 0) > 0);
    const setPanel = async wanted => {
      if (await panelOpen() === wanted) return;
      await page.locator('#browserEntry').evaluate(node => node.click());
      await page.waitForFunction(w => (document.querySelector('#filePreview')?.offsetWidth ?? 0) > 0 === w, wanted);
    };
    const layout = () => page.evaluate(() => {
      const rect = selector => document.querySelector(selector)?.getBoundingClientRect() ?? null;
      const cross = (a, b) => Boolean(a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top);
      const line = rect('#remoteOriginLine');
      const col = rect('.title-col');
      const el = document.querySelector('#remoteOriginLine');
      return {
        inside: Boolean(line && col && line.left >= col.left - .5 && line.right <= col.right + .5),
        overlaps: ['#todoEntry', '#tocEntry', '#browserEntry', '#sessionMore']
          .filter(id => (document.querySelector(id)?.offsetWidth ?? 0) > 0 && cross(line, rect(id))),
        titleWidth: rect('.title-field')?.width ?? 0,
        ellipsis: Boolean(el && el.scrollWidth > el.clientWidth),
        fullTitle: Boolean(el && el.title && el.title === el.textContent),
      };
    });
    for (const width of [1280, 900]) {
      await page.setViewportSize({ width, height: 800 });
      for (const open of [false, true]) {
        await setPanel(open);
        await page.waitForTimeout(150);
        const got = await layout();
        expect(got.inside, `${width}px panel=${open}: line is inside the title column`).toBe(true);
        expect(got.overlaps, `${width}px panel=${open}: no overlap with header buttons`).toEqual([]);
        expect(got.titleWidth, `${width}px panel=${open}: conversation title keeps width`).toBeGreaterThan(0);
        expect(got.ellipsis, `${width}px panel=${open}: long origin is ellipsized`).toBe(true);
        expect(got.fullTitle, `${width}px panel=${open}: full origin is in the title attribute`).toBe(true);
      }
    }
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForTimeout(150);
    const mobile = await layout();
    expect(mobile.inside).toBe(true);
    expect(mobile.overlaps).toEqual([]);
  } finally { await remoteRig.close(); }
}, 60000);

test('リモートのモバイル画面はホスト名を幅に応じて帯と題の下に切り替える', async () => {
  const page = await rig.browser.newPage({ hasTouch: true });
  page.setDefaultTimeout(8000);
  try {
    await page.addInitScript(() => {
      window.plyRemote = { hostId: 'host', hostName: 'テストPC', shell: 'mobile' };
    });
    await openPage({ ...rig, page, url: rig.url + '#pleiad/chats/' + parent });
    await page.waitForSelector('.host-bar');
    expect(await page.locator('.host-bar').textContent()).toContain('テストPC');
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForSelector('.host-sub');
    expect(await page.locator('.host-bar').isVisible()).toBe(false);
    expect(await page.locator('.host-sub:visible').first().textContent()).toContain('テストPC');
  } finally { await page.close(); }
}, 40000);
