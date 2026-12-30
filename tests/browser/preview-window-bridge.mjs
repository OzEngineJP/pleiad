// Electron の橋（window.previewWindow）を偽物で差し込み、窓の画面（React）が main の言うとおりに描き、押したことを main へ返すかを確かめる。
// Electron 本体は動かさない（橋の契約だけを見る）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { writeSessions } from '../lib/data-store.mjs';
import { open } from '../lib/ws-client.mjs';

export default async function previewWindowBridge({ browser, check }) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-pw-bridge-'));
  const dataDir = path.join(scratch, 'data');
  // 窓のタブに開く読み取りページの会話とファイル（主の画面で開いている会話と同じかでコメントの道具が変わる）
  const work = path.join(scratch, 'work');
  await fs.mkdir(work, { recursive: true });
  await fs.writeFile(path.join(work, 'note.md'), '# メモ\n\n本文\n');
  // パスのある画像（書き込みは送る文と PNG に入り、送ったら消える）
  await fs.writeFile(path.join(work, 'shot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAFklEQVR4nGP8z8Dwn4GBgYmBgYGBAQAqBAIB5f0z1wAAAABJRU5ErkJggg==', 'base64'));
  const now = Date.now();
  writeSessions(dataDir, {
    s1: { backend: 'fake', title: 'One', cwd: work, createdAt: now, lastModified: now },
    s2: { backend: 'fake', title: 'Two', cwd: work, createdAt: now, lastModified: now - 1000 },
  });
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' }, dataDir });
  const origin = `http://127.0.0.1:${server.port}`;
  const errors = [];
  let client;
  try {
    // 主の画面（会話の一覧と入力欄）を開くためのログイン
    client = await open(server);
    await client.cmd('authLogin', { backend: 'fake' });
    await client.cmd('completeSetup', { backend: 'fake' });
    await client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: false } });
    const ctx = await browser.newContext({ viewport: { width: 900, height: 600 }, locale: 'ja-JP' });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      const calls = [], handlers = {};
      const rec = name => (...args) => { calls.push([name, ...args]); };
      const on = name => fn => { handlers[name] = fn; };
      globalThis.__calls = calls; globalThis.__handlers = handlers;
      globalThis.previewWindow = {
        titleBar: rec('titleBar'), rendered: rec('rendered'), strip: rec('strip'), pane: rec('pane'), active: rec('active'),
        tabClosed: rec('tabClosed'), toPanel: rec('toPanel'), tabInfo: rec('tabInfo'), page: rec('page'), drag: rec('drag'),
        pin: rec('pin'), maximize: rec('maximize'), close: rec('close'), captured: rec('captured'), ready: rec('ready'), chrome: rec('chrome'),
        overlay: rec('overlay'), backdropReady: rec('backdropReady'),
        onAddTab: on('addTab'), onRemoveTab: on('removeTab'), onActivate: on('activate'), onReorder: on('reorder'),
        onPage: on('page'), onPinned: on('pinned'), onMaximized: on('maximized'), onHot: on('hot'), onCapture: on('capture'), onChrome: on('chrome'),
        onBackdrop: on('backdrop'), onTabTitle: on('tabTitle'),
      };
    });
    await page.goto(`${origin}/preview-window.html?token=${server.token}`);
    await page.waitForFunction(() => globalThis.__calls?.some(c => c[0] === 'ready'), null, { timeout: 8000 });
    check('the window tells main it is ready and starts empty', await page.locator('.pw-tab').count() === 0);
    await page.evaluate(() => globalThis.__handlers.page({ kind: 'menu', menuId: 'm1', x: 20, y: 80, items: [{ label: '表示' }] }));
    const reveal = page.getByRole('menuitem', { name: '表示' });
    await reveal.evaluate(button => button.click());
    check('a synthetic click cannot pick a file action', await reveal.isVisible());
    await reveal.click();
    check('a user click relays the selected item', await page.evaluate(() => globalThis.__calls.some(([name, msg]) =>
      name === 'page' && msg.kind === 'menu-pick' && msg.menuId === 'm1' && msg.index === 0)));
    await page.evaluate(() => globalThis.__handlers.page({ kind: 'menu-error', text: '操作を拒否しました' }));
    check('the preview window shows the failure', await page.getByRole('alert').innerText() === '操作を拒否しました');
    await page.getByRole('alert').getByRole('button').click();
    const add = (id, p) => page.evaluate(([i, u]) => globalThis.__handlers.addTab({ tab: { id: i, kind: 'frame', url: u, title: i }, state: null, index: null, activate: true }), [id, `${origin}${p}`]);
    await add('a', '/preview-window.html'); await add('b', '/preview-window.html'); await add('c', '/preview-window.html');
    await page.waitForFunction(() => document.querySelectorAll('.pw-tab').length === 3);
    check('tabs sent by main are drawn with one iframe each', await page.locator('.pw-pane iframe').count() === 3);
    check('the last added tab is the current one', await page.locator('.pw-tab[aria-selected="true"]').count() === 1);
    await page.locator('.pw-tab').first().click();
    check('clicking a tab tells main which one is active', await page.evaluate(() => globalThis.__calls.some(c => c[0] === 'active' && c[1] === 'a')));
    await page.evaluate(() => globalThis.__handlers.reorder({ id: 'a', index: 3 }));
    check('main can reorder tabs', (await page.locator('.pw-tab').evaluateAll(els => els.map(e => e.dataset.id))).join() === 'b,c,a');
    await page.evaluate(() => globalThis.__handlers.activate('c'));
    check('main can switch the current tab without echo', await page.evaluate(() => document.querySelector('.pw-tab[aria-selected="true"]')?.dataset.id) === 'c');
    await page.locator('.pw-tools .pw-btn').first().click();
    check('the pin button reports to main', await page.evaluate(() => globalThis.__calls.some(c => c[0] === 'pin' && c[1] === true)));
    await page.evaluate(() => globalThis.__handlers.pinned(false));
    // 窓の中のページ（共通の Preview）へ窓の状態を渡し、ページの「最大化」の頼みを main の橋へ返す
    // 送り手の判定は event.source なので、メッセージは iframe の中の実行環境から送る
    const inner = page.frames().find(f => f !== page.mainFrame());
    await inner.evaluate(() => { globalThis.__got = []; addEventListener('message', e => { if (e.data?.type === 'pleiad:preview-window') globalThis.__got.push(e.data.window); }); });
    await inner.evaluate(() => {
      parent.postMessage({ type: 'pleiad:preview-window-hello' }, location.origin);
      parent.postMessage({ type: 'pleiad:preview-window-action', action: 'max' }, location.origin);
      parent.postMessage({ type: 'pleiad:preview-window-action', action: 'evil' }, location.origin);
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => globalThis.__handlers.maximized(true));
    await page.waitForTimeout(200);
    const seen = await inner.evaluate(() => globalThis.__got);
    check('the page in a window learns the window state on hello and when main reports maximize',
      seen.length >= 2 && seen[0].max === false && seen.at(-1).max === true, JSON.stringify(seen));
    check('the page asks to maximize through the bridge; unknown actions are ignored',
      await page.evaluate(() => globalThis.__calls.filter(c => c[0] === 'maximize').length) === 1);
    await page.evaluate(() => globalThis.__handlers.maximized(false));
    const got = await page.evaluate(() => new Promise(res => { globalThis.__handlers.capture({ reqId: 'r1', ids: ['a', 'c'] }); setTimeout(() => res(globalThis.__calls.find(c => c[0] === 'captured')), 300); }));
    check('capture answers with the asked tab ids', Boolean(got) && got[1].reqId === 'r1');
    await page.evaluate(() => globalThis.__handlers.removeTab('b'));
    check('main can remove a tab', await page.locator('.pw-tab').count() === 2);
    await page.locator('.pw-tab[data-id="c"] .pw-x').click();
    check('closing a tab reports to main and removes it', await page.evaluate(() => globalThis.__calls.some(c => c[0] === 'tabClosed' && c[1] === 'c')) && await page.locator('.pw-tab').count() === 1);

    // ---- AI のブラウザーのタブ（chrome）: 映像・札・入力を橋越しに中継する ----
    const chromeCalls = method => page.evaluate(m => globalThis.__calls.filter(c => c[0] === 'chrome' && c[1].method === m).map(c => c[1]), method);
    const waitChrome = async (method, test = () => true) => {
      for (const end = Date.now() + 5000; Date.now() < end; await page.waitForTimeout(50)) if ((await chromeCalls(method)).some(test)) return;
      throw new Error(`the window tab never sent ${method}`);
    };
    const deliver = message => page.evaluate(m => globalThis.__handlers.chrome({ tabId: 'w', message: m }), message);
    const reply = async (method, extra = {}) => { const [last] = (await chromeCalls(method)).slice(-1); await deliver({ type: 'reply', reqId: last.reqId, ok: true, ...extra }); return last; };
    await page.evaluate(() => globalThis.__handlers.addTab({ tab: { id: 'w', kind: 'chrome', url: 'https://example.com/', title: 'Example', sessionId: 's1', target: 't1' }, state: null, index: null, activate: true }));
    await waitChrome('start');
    const started = await reply('start');
    check('a chrome tab asks main to start the video at its own size, on the tab chosen in the panel',
      started.tabId === 'w' && started.args.width >= 40 && started.args.height >= 40 && started.args.target === 't1' && typeof started.reqId === 'string', JSON.stringify(started));
    check('a chrome tab draws no iframe', await page.locator('.pw-pane iframe').count() === 1);
    await deliver({ type: 'control', viewOnly: true, badge: { visible: true, mode: 'ai', name: 'Claude' }, url: 'https://example.com/a', title: 'A', suspended: false });
    await page.waitForFunction(() => document.querySelector('.pw-chrome-address')?.value === 'https://example.com/a');
    check('the heading shows the URL and the AI badge like the right panel',
      await page.locator('.pw-chrome .b2-control').isVisible() && (await page.locator('.pw-chrome .b2-control').getAttribute('data-mode')) === 'ai');
    check('the tab title follows the page', await page.evaluate(() => globalThis.__calls.some(c => c[0] === 'tabInfo' && c[1].id === 'w' && c[1].url === 'https://example.com/a')));
    const jpeg = await page.evaluate(() => { const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 200 }); const g = canvas.getContext('2d'); g.fillStyle = '#3a6'; g.fillRect(0, 0, 320, 200); return canvas.toDataURL('image/jpeg').split(',')[1]; });
    await deliver({ type: 'frame', data: jpeg, seq: 7, metadata: { deviceWidth: 320, deviceHeight: 200, pageScaleFactor: 1, offsetTop: 0, scrollOffsetX: 0, scrollOffsetY: 0 } });
    await waitChrome('ack', r => r.args.seq === 7);
    check('a frame from main reaches the window tab and is acknowledged back',
      await page.evaluate(() => { const img = document.querySelector('.pw-chrome-frame'); return img.src.startsWith('data:image/jpeg') && img.naturalWidth === 320; }));
    await page.locator('.pw-chrome-screen').click();
    await page.waitForTimeout(250);
    check('while the AI is working a click on the video sends nothing (view only)', (await chromeCalls('input')).length === 0);
    check('the take-over button is nudged instead', await page.locator('.pw-chrome .b2-action.nudge').count() === 1);
    await page.locator('.pw-chrome-nav .pw-btn').first().click();
    await page.waitForTimeout(150);
    check('while the AI is working, back is not sent to its tab (same as the right panel)', (await chromeCalls('navigate')).length === 0);
    await page.locator('.pw-chrome .b2-action').click();
    await waitChrome('takeOver');
    await reply('takeOver');
    check('the take-over button asks main to hand the browser to the person', (await chromeCalls('takeOver')).length === 1);
    await deliver({ type: 'control', viewOnly: false, badge: { visible: true, mode: 'human' }, url: 'https://example.com/a', title: 'A', suspended: false });
    await page.waitForFunction(() => document.querySelector('.pw-chrome .b2-control')?.dataset.mode === 'human');
    await page.locator('.pw-chrome-screen').click();
    await waitChrome('input', r => r.args.input.type === 'tap');
    const tapped = await reply('input', { result: null });
    check('once handed over, a click goes back to main as page input', tapped.args.input.clicks === 1 && Number.isFinite(tapped.args.input.x), JSON.stringify(tapped.args));
    await page.locator('.pw-chrome .b2-action').click();
    await waitChrome('resume');
    await reply('resume');
    check('the person can hand the browser back to the AI', (await chromeCalls('resume')).length === 1);
    await page.locator('.pw-chrome-address').fill('https://example.org/');
    await page.locator('.pw-chrome-address').press('Enter');
    await waitChrome('navigate', r => r.args.url === 'https://example.org/');
    await reply('navigate');
    check('typing an address and Enter navigates through main', true);
    check('the heading has back and reload like the right panel address row',
      await page.locator('.pw-chrome-nav .pw-btn').evaluateAll(list => list.length === 2 && list.every(b => b.getAttribute('aria-label') && b.querySelector('svg path'))));
    await page.locator('.pw-chrome-nav .pw-btn').first().click();
    await waitChrome('navigate', r => r.args.action === 'back');
    await reply('navigate');
    await page.locator('.pw-chrome-nav .pw-btn').last().click();
    await waitChrome('navigate', r => r.args.action === 'reload');
    await reply('navigate');
    check('back and reload go to main as navigate actions', true);
    // 映し始めを断られたら、黒い画面のままにせず右パネルと同じ理由を出す
    const restart = async () => {
      const count = (await chromeCalls('start')).length;
      await deliver({ type: 'restart' });
      for (const end = Date.now() + 5000; Date.now() < end; await page.waitForTimeout(50)) if ((await chromeCalls('start')).length > count) return (await chromeCalls('start')).slice(-1)[0];
      throw new Error('restart did not ask to start again');
    };
    const failedStart = await restart();
    await deliver({ type: 'reply', reqId: failedStart.reqId, ok: false, code: 'no-window', error: 'no-window' });
    await page.waitForFunction(() => document.querySelector('.pw-chrome-veil[data-failed]'));
    check('a refused start shows the same reason as the right panel (no window)',
      (await page.locator('.pw-chrome-veil[data-failed]').textContent()) === 'この会話にはまだ Chrome のウィンドウがありません。');
    const failedAgain = await restart();
    await deliver({ type: 'reply', reqId: failedAgain.reqId, ok: false, code: 'not-held', error: 'not-held' });
    await page.waitForFunction(() => document.querySelector('.pw-chrome-veil[data-failed]')?.textContent === 'Chrome のウィンドウの映像を開けませんでした。');
    check('a start that fails for another reason (timeout, not-held) shows the generic failure', true);
    await deliver({ type: 'frame', data: jpeg, seq: 8, metadata: { deviceWidth: 320, deviceHeight: 200, pageScaleFactor: 1, offsetTop: 0, scrollOffsetX: 0, scrollOffsetY: 0 } });
    await waitChrome('ack', r => r.args.seq === 8);
    await page.waitForFunction(() => !document.querySelector('.pw-chrome-veil[data-failed]'));
    check('a frame arriving clears the failure veil', true);
    await deliver({ type: 'ended' });
    await page.waitForFunction(() => document.querySelector('.pw-chrome-screen')?.hasAttribute('data-ended'));
    check('when the browser closes the tab says so', await page.locator('.pw-chrome-veil').count() === 1);
    await page.locator('.pw-tools .pw-btn').last().click();
    await page.locator('[role="menu"] button').first().click();
    check('"move to right panel" hands the chrome tab back to main', await page.evaluate(() => globalThis.__calls.some(c => c[0] === 'toPanel' && c[1] === 'w')));

    // ---- 別ホストの view タブ: メニューを出すと overlay(true) を送り、届いた capturePage の絵を敷いて backdropReady を返す ----
    await page.evaluate(() => globalThis.__handlers.addTab({ tab: { id: 'v1', kind: 'view', url: 'http://127.0.0.1:41001/_pleiad/s/s1/file?path=note.md', title: 'note.md', sessionId: 's1' }, state: null, index: null, activate: true }));
    const overlayBefore = await page.evaluate(() => globalThis.__calls.filter(c => c[0] === 'overlay').length);
    await page.locator('.pw-tools .pw-btn').last().click();
    await page.waitForFunction(n => globalThis.__calls.filter(c => c[0] === 'overlay').length > n, overlayBefore);
    check('opening the window menu asks main for overlay(true)',
      await page.evaluate(() => globalThis.__calls.filter(c => c[0] === 'overlay').at(-1)?.[1] === true));
    const pngBytes = [...Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAFklEQVR4nGP8z8Dwn4GBgYmBgYGBAQAqBAIB5f0z1wAAAABJRU5ErkJggg==', 'base64')];
    await page.evaluate(bytes => globalThis.__handlers.backdrop({ seq: 42, tabId: 'v1', png: new Uint8Array(bytes) }), pngBytes);
    await page.locator('.pw-backdrop').waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForFunction(() => globalThis.__calls.some(c => c[0] === 'backdropReady' && c[1] === 42), null, { timeout: 5000 });
    check('a backdrop image from main is shown behind the menu and acknowledges with backdropReady(seq)',
      await page.locator('.pw-backdrop').isVisible() && await page.locator('.pw-menu').isVisible());
    // メニュー外を押すと閉じて overlay(false)、null で絵を外す
    await page.mouse.click(10, 10);
    await page.locator('.pw-menu').waitFor({ state: 'detached', timeout: 5000 });
    check('closing the menu sends overlay(false)',
      await page.evaluate(() => globalThis.__calls.filter(c => c[0] === 'overlay').at(-1)?.[1] === false));
    await page.evaluate(() => globalThis.__handlers.backdrop(null));
    check('clearing the backdrop removes the image', await page.locator('.pw-backdrop').count() === 0);
    // view の遷移に伴う題の更新: A の watchTitle と同じ setTitle / pageTitle を通ってタブ名と main の tabInfo を更新する
    const infoBefore = await page.evaluate(() => globalThis.__calls.filter(c => c[0] === 'tabInfo' && c[1].id === 'v1').length);
    await page.evaluate(() => globalThis.__handlers.tabTitle({ id: 'v1', title: 'next.md · Pleiad' }));
    await page.waitForFunction(() => document.querySelector('.pw-tab[data-id="v1"] .pw-label')?.textContent === 'next.md');
    await page.evaluate(() => {
      globalThis.__handlers.tabTitle({ id: 'v1', title: 'next.md · Pleiad' });
      globalThis.__handlers.tabTitle({ id: 'v1', title: 'Pleiad' });
    });
    const infoAfter = await page.evaluate(n => globalThis.__calls.filter(c => c[0] === 'tabInfo' && c[1].id === 'v1').slice(n).map(c => c[1].title), infoBefore);
    check('a remote view title update strips " · Pleiad", updates the tab label, and reports to main once',
      await page.locator('.pw-tab[data-id="v1"]').getAttribute('title') === 'next.md' && JSON.stringify(infoAfter) === '["next.md"]', JSON.stringify(infoAfter));
    await page.evaluate(() => globalThis.__handlers.tabTitle({ id: 'v1', title: 'a'.repeat(300) + ' · Pleiad' }));
    check('an overly long remote view title is capped',
      (await page.locator('.pw-tab[data-id="v1"] .pw-label').textContent())?.length === 200);

    // ---- 別ホストの view で開いたファイルページ: 親の iframe が無くても where="modal" で道具の行にダウンロードがあり、押すと保存できる ----
    {
      const viewPage = await ctx.newPage();
      viewPage.on('pageerror', e => errors.push(e.message));
      await viewPage.addInitScript(() => {
        globalThis.__winActions = [];
        globalThis.pleiadPreviewView = true;
        globalThis.pleiadPreviewWindow = action => globalThis.__winActions.push(action);
      });
      await viewPage.goto(`${origin}/_pleiad/s/s1/file?path=shot.png&token=${server.token}`);
      await viewPage.locator('.pv-save').waitFor({ state: 'visible', timeout: 8000 });
      check('a file page in a remote WebContentsView renders as modal and shows the download button in the toolbar',
        await viewPage.locator('.pv').getAttribute('data-where') === 'modal' && await viewPage.locator('.pv-save').isVisible());
      const [dl] = await Promise.all([
        viewPage.waitForEvent('download', { timeout: 8000 }),
        viewPage.locator('.pv-save').click(),
      ]);
      const dlPath = await dl.path();
      const saved = dlPath ? await fs.readFile(dlPath) : null;
      const orig = await fs.readFile(path.join(work, 'shot.png'));
      check('clicking download in a remote WebContentsView saves the file with the right name and bytes',
        dl.suggestedFilename() === 'shot.png' && Boolean(saved) && saved.equals(orig),
        JSON.stringify({ name: dl.suggestedFilename(), len: saved?.length }));
      await viewPage.locator('.pv-head .pv-id').dblclick();
      check('double-clicking the preview header in a remote WebContentsView requests maximize',
        await viewPage.evaluate(() => globalThis.__winActions.includes('max')));
      await viewPage.close();
    }

    // ---- 窓のタブのコメント: 主の画面で開いている会話のタブだけコメントでき、付けたコメントは主の入力欄の束へ届く ----
    const main = await ctx.newPage();
    main.on('pageerror', e => errors.push(e.message));
    await main.goto(`${origin}/?token=${server.token}`);
    await main.locator('html[data-agent-gate="off"]').waitFor({ timeout: 15000 });
    await main.locator('.row[data-session="s1"]').click();
    await main.locator('#prompt').waitFor();
    const tool = frame => frame.locator('.pv-tools button[aria-label="コメント"]');
    const waitDisabled = async (frame, disabled) => {
      for (const end = Date.now() + 5000; Date.now() < end; await page.waitForTimeout(50)) if (await tool(frame).isDisabled() === disabled) return true;
      return false;
    };
    await page.evaluate(([one, two]) => {
      globalThis.__handlers.addTab({ tab: { id: 's-one', kind: 'frame', url: one, title: 's-one', sessionId: 's1' }, state: null, index: null, activate: true });
      globalThis.__handlers.addTab({ tab: { id: 's-two', kind: 'frame', url: two, title: 's-two', sessionId: 's2' }, state: null, index: null, activate: false });
    }, [`${origin}/_pleiad/s/s1/file?path=note.md`, `${origin}/_pleiad/s/s2/file?path=note.md`]);
    const frameOf = async needle => {
      for (const end = Date.now() + 8000; Date.now() < end; await page.waitForTimeout(50)) {
        const found = page.frames().find(f => f.url().includes(needle));
        if (found) return found;
      }
      throw new Error(`no frame ${needle}`);
    };
    const one = await frameOf('/_pleiad/s/s1/file');
    const two = await frameOf('/_pleiad/s/s2/file');
    await one.locator('#content[aria-busy="false"] article').waitFor();
    await two.locator('#content[aria-busy="false"]').waitFor({ state: 'attached' });
    check('a window tab for the conversation open on the main screen enables the comment tool',
      await waitDisabled(one, false) && !(await tool(one).isDisabled()));
    check('a window tab for another conversation keeps the comment tool disabled and explains when it can be used',
      await tool(two).isDisabled() && await tool(two).getAttribute('title') === 'この会話を開いているときにコメントできます');
    await tool(one).click();
    await one.locator('article').click({ position: { x: 20, y: 20 } });
    await main.locator('#commentTray').getByText('note.md').waitFor();
    check('a comment added in the window reaches the main input tray',
      await main.locator('#commentTray .pv-c-row').count() === 1 && await one.locator('.pv-clist-btn .n').innerText() === '1');
    await main.locator('.row[data-session="s2"]').click();
    check('switching the conversation on the main screen disables the tab of the previous conversation and enables the tab of the new one',
      await waitDisabled(one, true) && await waitDisabled(two, false));
    await main.locator('.row[data-session="s1"]').click();
    check('switching back enables the comment tool again', await waitDisabled(one, false));
    // ---- スレッド・子の会話: 主の画面が「束の見えている会話 → scope」を知らせると、その会話のタブでもコメントでき、コメントはその束の scope へ入る ----
    await main.evaluate(() => {
      globalThis.__commentScopes = [];
      globalThis.__commentsChannel = new BroadcastChannel('pleiad-preview-comments');
      globalThis.__commentsChannel.onmessage = event => { if (event.data?.type === 'set') globalThis.__commentScopes.push(event.data.scope); };
      new BroadcastChannel('pleiad.preview').postMessage({ type: 'session', sessionId: 's1', scopes: { s1: 's1', s2: 'thread:c1/p1' } });
    });
    check('a window tab for a conversation whose tray is shown (a thread) enables the comment tool', await waitDisabled(two, false));
    await page.locator('.pw-tab[data-id="s-two"]').click();
    await tool(two).click();
    await two.locator('article').click({ position: { x: 20, y: 20 } });
    await main.waitForFunction(() => globalThis.__commentScopes.includes('thread:c1/p1'));
    check('a comment added there goes to that tray scope (thread:…), not to the main input tray',
      await main.locator('#commentTray .pv-c-row').count() === 1);
    await main.evaluate(() => {
      new BroadcastChannel('pleiad.preview').postMessage({ type: 'session', sessionId: 's1', scopes: { s1: 's1' } });
      globalThis.__commentsChannel.close();
    });
    check('when the tray is no longer shown, the tab of that conversation disables the comment tool again', await waitDisabled(two, true));
    await page.locator('.pw-tab[data-id="s-one"]').click();
    // ---- パスのある画像に描いた書き込みは、送るときに文と PNG に入り、送ったら消す。送っている途中に描いた線は残す ----
    await page.evaluate(u => globalThis.__handlers.addTab({ tab: { id: 'img', kind: 'frame', url: u, title: 'shot.png', sessionId: 's1' }, state: null, index: null, activate: true }),
      `${origin}/_pleiad/s/s1/file?path=shot.png`);
    const image = await frameOf('shot.png');
    await image.locator('.pv-stage').waitFor({ timeout: 8000 });
    await image.locator('img.pv-img').waitFor({ timeout: 8000 });
    await image.locator('.pv-tools button[aria-label="えんぴつ"]').click();
    const stageBox = await image.locator('.pv-stage').boundingBox();
    const cx = stageBox.x + stageBox.width / 2, cy = stageBox.y + stageBox.height / 2;
    const draw = async (dx, dy) => {
      await page.mouse.move(cx + dx - 20, cy + dy - 10); await page.mouse.down();
      await page.mouse.move(cx + dx + 20, cy + dy + 10, { steps: 4 }); await page.mouse.up();
    };
    await draw(0, 0);
    await image.waitForFunction(() => document.querySelectorAll('.pv-ink .it').length === 1);
    check('drawing on an image in the window enables the eye toggle',
      !(await image.locator('.pv-vis').isDisabled()) && await image.locator('.pv-vis').getAttribute('title') === '書き込みとコメントを隠す');
    // 送る PNG の書き出しを遅らせ、送っている途中にもう 1 本描けるようにする（送る写しは押した時に撮ってある）
    await image.evaluate(() => {
      const original = OffscreenCanvas.prototype.convertToBlob;
      globalThis.__shotStarted = false;
      OffscreenCanvas.prototype.convertToBlob = async function (...args) {
        globalThis.__shotStarted = true;
        await new Promise(resolve => setTimeout(resolve, 1500));
        return original.apply(this, args);
      };
    });
    await main.locator('#prompt').fill('見て');
    await main.locator('#send').click();
    await image.waitForFunction(() => globalThis.__shotStarted === true, null, { timeout: 8000 });
    await draw(40, 30);
    await image.waitForFunction(() => document.querySelectorAll('.pv-ink .it').length === 2);
    // 送れたら、送った線（1 本目）は消え、送っている途中に描いた線（2 本目）だけが束とプレビューに残る
    await image.waitForFunction(() => document.querySelectorAll('.pv-ink .it').length === 1, null, { timeout: 15000 });
    await main.waitForFunction(() => document.querySelectorAll('#commentTray .pv-c-row').length === 1
      && document.querySelectorAll('#commentTray .pv-c-row.ink').length === 1, null, { timeout: 8000 });
    await one.waitForFunction(() => !document.querySelector('.pv-clist-btn .n')?.textContent);
    check('sending from the main screen clears the comment in the tray and the window', true);
    const sent = await main.evaluate(() => [...document.querySelectorAll('#log .m.user .body')].map(b => b.dataset.raw ?? '').find(raw => raw.includes('書き込み 1')));
    check('the ink on a file with a path is sent in the text with its position and as an attached PNG',
      Boolean(sent) && sent.includes('[コメント 1 件・書き込み 1 件]')
      && sent.includes('- 書き込み 1（') && sent.includes('shot.png') && sent.includes('・線・')
      && sent.includes('[添付] ') && sent.includes('shot-コメント.png'),
      sent);
    check('sending removes the sent ink and keeps the ink drawn while sending',
      await image.evaluate(() => document.querySelectorAll('.pv-ink .it').length) === 1
      && !(await image.locator('.pv-vis').isDisabled()) && await image.locator('.pv-vis').getAttribute('title') === '書き込みとコメントを隠す');
    await image.locator('.pv-vis').click();
    check('the eye toggle hides the kept ink', await image.evaluate(() => document.querySelector('.pv-stage').classList.contains('ink-off'))
      && await image.locator('.pv-vis').getAttribute('aria-pressed') === 'true');
    await image.locator('.pv-vis').click();   // 書き込みを表示に戻す
    // ---- 狭い幅（スマホの幅）: 書き込みがあるときは目を頭に残し、はみ出さない。無いときは目を出さず、⋮ にも押せない行を出さない ----
    const headFit = frame => frame.evaluate(() => {
      const head = document.querySelector('.pv-head'), vis = document.querySelector('.pv-vis');
      return { fold: head?.dataset.fold, marks: head?.dataset.marks, fit: head.scrollWidth <= head.clientWidth + 1,
        vis: vis ? getComputedStyle(vis).display : null, title: vis?.getAttribute('title') ?? null };
    });
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: width === 360 ? 780 : 844 });
      await image.waitForFunction(() => document.querySelector('.pv-head')?.dataset.fold === '3');
      const fit = await headFit(image);
      check(`at ${width}px with ink the eye stays in the head and the head does not overflow`,
        fit.fold === '3' && fit.marks === '1' && fit.fit && fit.vis !== 'none' && fit.title === '書き込みとコメントを隠す', JSON.stringify(fit));
      await image.locator('.pv-vis').click();
      check(`at ${width}px the eye in the head hides the ink`,
        await image.evaluate(() => document.querySelector('.pv-stage').classList.contains('ink-off')));
      await image.locator('.pv-vis').click();
    }
    await page.locator('.pw-tab[data-id="s-one"]').click();
    await one.waitForFunction(() => document.querySelector('.pv-head')?.dataset.fold === '3');
    const fitNone = await headFit(one);
    check('at 390px without ink the eye is hidden in the head', fitNone.fold === '3' && !fitNone.marks && fitNone.vis === 'none', JSON.stringify(fitNone));
    await one.locator('.pv-more').click();
    const menuRows = await one.locator('[role="menuitem"]').allTextContents();
    check('the more menu has no disabled ink row when there is nothing to hide', !menuRows.some(text => text.includes('書き込み')), JSON.stringify(menuRows));
    await one.locator('.pv-more').click();
    // ---- 窓の中のページのリンク（フォルダーの一覧のファイル・新しいタブの最近のファイル）: 押すとそのタブがそのページへ移り、main に新しい URL を知らせる ----
    {
      const p = await ctx.newPage();
      p.on('pageerror', e => errors.push(e.message));
      await p.addInitScript(() => {
        const handlers = {}, infos = [];
        globalThis.__handlers = handlers; globalThis.__infos = infos;
        globalThis.previewWindow = new Proxy({ platform: 'win32', tabInfo: info => infos.push(info) }, { get: (target, key) => key in target ? target[key]
          : String(key).startsWith('on') ? fn => { handlers[String(key).slice(2)] = fn; } : () => {} });
      });
      await p.goto(`${origin}/preview-window.html?token=${server.token}`);
      await p.waitForFunction(() => globalThis.__handlers.AddTab);
      await p.evaluate(u => globalThis.__handlers.AddTab({ tab: { id: 'd', kind: 'frame', url: u, title: 'work', sessionId: 's1' }, state: null, index: null, activate: true }),
        `${origin}/_pleiad/s/s1/dir?path=${encodeURIComponent(work)}`);
      const frameIn = async needle => {
        for (const end = Date.now() + 8000; Date.now() < end; await p.waitForTimeout(50)) {
          const found = p.frames().find(f => f.url().includes(needle));
          if (found) return found;
        }
        throw new Error(`no frame ${needle}`);
      };
      const dir = await frameIn('/_pleiad/s/s1/dir');
      // ほかの会話のページへのリンクは通さない（タブはそのまま）
      await dir.evaluate(o => parent.postMessage({ type: 'pleiad:page-open', sessionId: 's1', url: `${o}/_pleiad/s/s2/file?path=note.md`, newTab: false }, o), origin);
      // 移った先のページの読み込みを止めておく。読み込みの途中でも main は新しい URL を知っている（［右パネルに入れる］が新しいページを渡す）
      let release = () => {};
      const held = new Promise(resolve => { release = resolve; });
      await p.route(u => u.pathname === '/_pleiad/s/s1/file', async route => { await held; await route.continue(); });
      const titled = () => p.evaluate(() => globalThis.__infos.filter(info => info.id === 'd' && info.title && info.url === undefined).length);
      const titledBefore = await titled();
      await dir.locator('a.file-name', { hasText: 'note.md' }).click();
      await p.waitForFunction(() => globalThis.__infos.some(info => info.id === 'd' && info.url?.includes('/_pleiad/s/s1/file')));
      check('a link tells main the new URL before the new page finishes loading',
        !p.frames().some(f => f.url().includes('/_pleiad/s/s1/file')), JSON.stringify(await p.evaluate(() => globalThis.__infos)));
      release();
      const file = await frameIn('/_pleiad/s/s1/file');
      await file.locator('#content[aria-busy="false"] article').waitFor({ timeout: 8000 });
      const src = await p.locator('.pw-pane iframe').getAttribute('src');
      for (const end = Date.now() + 8000; Date.now() < end && await titled() <= titledBefore;) await p.waitForTimeout(50);
      const urls = await p.evaluate(() => globalThis.__infos.filter(info => info.id === 'd' && info.url).map(info => info.url));
      check('a file link in a window page opens that file in the same tab, tells main the new URL once, and the title after the load',
        p.frames().every(f => !f.url().includes('/_pleiad/s/s2/')) && src.includes('/_pleiad/s/s1/file') && src.includes('note.md')
        && urls.length === 1 && urls[0].includes('/_pleiad/s/s1/file') && urls[0].includes('note.md') && await titled() > titledBefore,
        JSON.stringify({ src, urls }));
      // ページの <title> は読み込みの後にページの JS が入れる（初めは「Pleiad」）。タブの題は「名前 · Pleiad」の名前だけを追い、同じ題は main へ重ねて送らない
      const titles = () => p.evaluate(() => globalThis.__infos.filter(info => info.id === 'd' && info.title).map(info => info.title));
      const tabText = () => p.locator('.pw-tab[data-id="d"] .pw-label').textContent();
      for (const end = Date.now() + 8000; Date.now() < end && await tabText() !== 'note.md';) await p.waitForTimeout(50);
      check('the tab label becomes the file name, not "Pleiad", after the page sets its title',
        await tabText() === 'note.md' && !(await titles()).includes('Pleiad') && (await titles()).at(-1) === 'note.md', JSON.stringify(await titles()));
      const before = (await titles()).length;
      await file.evaluate(() => setTimeout(() => { document.title = 'table.csv · Pleiad'; }, 150));
      for (const end = Date.now() + 8000; Date.now() < end && await tabText() !== 'table.csv';) await p.waitForTimeout(50);
      await file.evaluate(() => { document.title = 'table.csv · Pleiad'; document.title = 'Pleiad'; });
      await p.waitForTimeout(200);
      const after = (await titles()).slice(before);
      check('a later title change in the page follows to the tab label and to main once; the bare "Pleiad" is ignored',
        await tabText() === 'table.csv' && JSON.stringify(after) === '["table.csv"]'
        && await p.locator('.pw-tab[data-id="d"]').getAttribute('title') === 'table.csv', JSON.stringify(after));
      await p.close();
    }
    // ---- Mac: 左上に OS の信号の 3 つが重なるので、帯の最初のタブはその右（左の 80px を空ける）。Windows の帯は左端から ----
    const tabLeft = async platform => {
      const p = await ctx.newPage();
      p.on('pageerror', e => errors.push(e.message));
      await p.addInitScript(os => {
        const noop = () => {}, handlers = {};
        globalThis.__handlers = handlers;
        globalThis.previewWindow = new Proxy({ platform: os }, { get: (target, key) => key in target ? target[key]
          : String(key).startsWith('on') ? fn => { handlers[String(key).slice(2)] = fn; } : noop });
      }, platform);
      await p.goto(`${origin}/preview-window.html?token=${server.token}`);
      await p.waitForFunction(() => globalThis.__handlers.AddTab);
      await p.evaluate(u => globalThis.__handlers.AddTab({ tab: { id: 'm', kind: 'frame', url: u, title: 'm' }, state: null, index: null, activate: true }), `${origin}/preview-window.html`);
      await p.locator('.pw-tab').waitFor();
      const left = await p.locator('.pw-tab').evaluate(el => el.getBoundingClientRect().left);
      await p.close();
      return left;
    };
    const macLeft = await tabLeft('darwin'), winLeft = await tabLeft('win32');
    check('on a Mac the first tab starts right of the traffic lights; on Windows it starts at the left edge',
      macLeft >= 80 && winLeft < 20, JSON.stringify({ macLeft, winLeft }));
    // 右パネルを一度も出していない画面で、別の会話へ戻ったページを先に読む。
    const owner = await ctx.newPage();
    owner.on('pageerror', e => errors.push(e.message));
    await owner.addInitScript(() => {
      globalThis.pleiadDesktop = { previewWindows: {
        sessions: async () => ['s1'], onSessions() {},
        // 窓が残った状態で画面を読み直したときと同じく、受け取り側を先に組み立てる。
        chromeHeld: async () => ['other'],
        onReceive(fn) { globalThis.receiveTab = fn; },
        open: async ({ tabs }) => { globalThis.sentTab = tabs[0]; return 'w1'; },
        panelStrip() {}, panelDrag() {}, panelDrop() {}, onPanelHot() {},
      } };
    });
    await owner.goto(`${origin}/?token=${server.token}`);
    await owner.locator('html[data-agent-gate="off"]').waitFor();
    const select = async id => {
      const row = owner.locator(`.row[data-session="${id}"]`);
      await row.click();
      await owner.locator(`.row[data-session="${id}"][aria-current="page"]`).waitFor();
    };
    await select('s2');
    await owner.waitForFunction(() => !!globalThis.receiveTab);
    await owner.evaluate(() => globalThis.receiveTab({ sessionId: 's1', url: location.origin + '/_pleiad/s/s1/file?path=note.md' }));
    const file = owner.frameLocator('.bu-local-page').getByText('本文', { exact: true });
    await file.waitFor({ state: 'attached' });
    const panel = owner.locator('#filePreview[data-panel="chrome-window"]');
    check('別の会話を見ている間にパネルを開かず本文まで読む', !await panel.isVisible());
    const before = await file.evaluate(() => performance.timeOrigin);
    await select('s1');
    await owner.evaluate(() => document.body.dispatchEvent(new CustomEvent('pleiad-browser-toggle', { bubbles: true, detail: { sessionId: 's1' } })));
    await file.waitFor();
    check('パネルを開いたときに先読みした文書を使い続ける', await file.evaluate(() => performance.timeOrigin) === before);

    // 最後のタブを窓へ移すと、閉じたパネルには「新しいタブ」が残る。
    await owner.locator('.bu-open-window').click();
    await panel.waitFor({ state: 'detached' });
    await owner.evaluate(() => globalThis.receiveTab(globalThis.sentTab));
    await file.waitFor();
    check('窓から戻したタブで空のタブを置き換えてパネルを開く', await panel.isVisible() && await owner.locator('.bu-tab-pick').count() === 1);
    await owner.close();
    check('no page errors', errors.length === 0, errors.join('\n'));
    await ctx.close();
  } finally {
    client?.close();
    await server.stop?.();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
