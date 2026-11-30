// node tests/browser/sidebar-rail.mjs
// PLY_FRAME_SHOTS にディレクトリを指定すると、比較用の画像も保存する。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-app-frame-'));
let server, browser;

try {
  const cwd = path.join(scratch, 'work');
  const dataDir = path.join(scratch, 'data');
  fs.mkdirSync(cwd);
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'prefs.json'), JSON.stringify({ botEnablement: { enabled: true, since: 0 } }));
  const workspace = openWorkspaceData(dataDir);
  const documentId = workspace.createPage({ title: 'チーム / 計画' }).id;
  workspace.close();
  // ページとデータベースは Pleiad Plus のログインが要る。ログインしていない間は左の列に出ないことを先に見て、あとでログインする
  server = await startPlusHost({ dataDir, signedIn: false, env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: 'ja' } });
  const ws = await open({ port: server.port, token: server.token });
  await ws.cmd('authLogin', { backend: 'fake' });
  await ws.cmd('completeSetup', { backend: 'fake', cwd });
  await ws.runTurn({ backend: 'fake', cwd, prompt: 'echo:今週のプロジェクト計画を整理する' });
  ws.close();
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });

  async function withPage(width, { desktop = false, remote = false, ...options }, fn) {
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 900 }, locale: 'ja-JP', ...options });
    const page = await context.newPage();
    if (desktop) await page.addInitScript(({ platform, remote }) => {
      window.plyDesktop = { platform, setTitleBar: colors => { window.titleBarColors = colors; } };
      if (remote) window.plyRemote = { hostId: 'test-host', shell: 'desktop', status: () => ({ state: 'connected' }) };
    }, { platform: desktop === true ? 'win32' : desktop, remote });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}`);
      await page.waitForURL(/#pleiad\/chats/);
      await page.waitForFunction(() => document.documentElement.dataset.agentGate === 'off');
      await fn(page);
    } finally {
      await context.close();
      assert.deepEqual(errors.map(message => message.replaceAll(server.token, '[test token]')), []);
    }
  }

  const focused = page => page.evaluate(() => document.activeElement.id);
  const selected = page => page.locator('#sideFace [aria-selected=true]').getAttribute('data-area');
  const openDrawer = (page, id = 'openSidebar') => page.locator(`#${id}`).click();
  const drawer = (page, open) => page.waitForFunction(value =>
    document.documentElement.classList.contains('side-open') === value && document.querySelector('main').inert === value, open);
  const railIconAppearance = tab => tab.locator('.side-face-ico').evaluate(svg => {
    const { fill, stroke } = getComputedStyle(svg.querySelector('.sf-body'));
    const { width, height } = svg.getBoundingClientRect();
    const { backgroundColor } = getComputedStyle(svg.closest('button'));
    return { width, height, fill, stroke, backgroundColor };
  });

  // つなぎの形: デスクトップ版（この画面）は、Plus のページへ届く道ができるまで、ログインしていてもページを出さない。
  // 道ができたら（registerWorkspacePages が pagesReady を立てたら）true にして、ページを開く節も動かす。
  const PAGES_REACHABLE = false;

  if (process.env.PLY_FRAME_SHOTS) await captureComparisons(process.env.PLY_FRAME_SHOTS);

  if (!PAGES_REACHABLE) {
    // ログインしていても、左の列にページが出ない。ページの住所で開いても会話へ戻る
    await withPage(1280, {}, async page => {
      const tabs = () => page.locator('#sideFace [role=tab]').evaluateAll(items => items.map(tab => tab.dataset.area));
      const backToChats = () => page.waitForFunction(() => location.hash.startsWith('#pleiad/chats'));
      const signedIn = email => page.waitForFunction(value => document.querySelector('#sidePlusName')?.textContent === value, email);
      if (server.signedIn) await server.signOut(); // 比較用の画像を撮ったあと（captureComparisons がログインする）
      assert.equal(await page.locator('#facePages').count(), 0);
      assert.deepEqual(await tabs(), ['chats', 'channels', 'settings', 'account']);
      await server.signIn();
      await signedIn('user@example.com');
      assert.equal(await page.locator('#facePages').count(), 0);
      assert.deepEqual(await tabs(), ['chats', 'channels', 'settings', 'account']);
      await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}#pleiad/pages`);
      await backToChats();
      assert.equal(await page.locator('#pagesList').count(), 0);
      assert.equal(await selected(page), 'chats');
      await page.evaluate(() => { location.hash = '#pleiad/pages'; });
      await backToChats();
      assert.equal(await page.locator('#pagesList').count(), 0);
      assert.equal(await page.locator('#facePages').count(), 0);
      await server.signOut();
      await page.waitForFunction(() => document.querySelector('#sidePlusName')?.textContent !== 'user@example.com');
      assert.equal(await page.locator('#facePages').count(), 0);
      await server.signIn();
      console.log('OK 1280: Pages stay out of the rail, signed in or out, until the screen can reach the Plus pages');
    });
  }

  // ログインしていない: 左の列にページが出ない。ページの住所で開いても会話へ戻る。ログインすると出る
  if (PAGES_REACHABLE) await withPage(1280, {}, async page => {
    if (server.signedIn) { // 比較用の画像を撮ったあと（captureComparisons がログインする）
      await server.signOut();
      await page.locator('#facePages').waitFor({ state: 'detached' });
    }
    assert.equal(await page.locator('#facePages').count(), 0);
    assert.deepEqual(await page.locator('#sideFace [role=tab]').evaluateAll(tabs => tabs.map(tab => tab.dataset.area)),
      ['chats', 'channels', 'settings', 'account']);
    const backToChats = () => page.waitForFunction(() => location.hash.startsWith('#pleiad/chats'));
    await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}#pleiad/pages`);
    await backToChats();
    assert.equal(await page.locator('#pagesList').count(), 0);
    await server.signIn();
    await page.locator('#facePages').waitFor();
    assert.equal(await selected(page), 'chats');
    await page.locator('#facePages').click();
    await page.locator('#pagesList').waitFor();
    assert.equal(await selected(page), 'pages');
    // ページを開いたままログアウトすると、直前の会話へ戻る。そのあとページの住所で開いても戻る
    await server.signOut();
    await page.locator('#facePages').waitFor({ state: 'detached' });
    await backToChats();
    assert.equal(await page.locator('#pagesList').count(), 0);
    await page.evaluate(() => { location.hash = '#pleiad/pages'; });
    await backToChats();
    assert.equal(await page.locator('#pagesList').count(), 0);
    assert.equal(await page.locator('#facePages').count(), 0);
    await server.signIn();
    await page.locator('#facePages').waitFor();
    assert.equal(await selected(page), 'chats');
    console.log('OK 1280: Pages is hidden while signed out to Pleiad Plus and shown after sign-in');
  });

  await withPage(1280, {}, async page => {
    assert.equal(await page.locator('.titlebar').isVisible(), false);
    assert.equal(await page.getByRole('tablist', { name: '画面の切り替え' }).count(), 1);
    assert.equal(await selected(page), 'chats');
    const chatTab = page.locator('#faceChats');
    const activeChatIcon = await railIconAppearance(chatTab);
    assert.equal(await page.locator('#sideFace .side-face-plate').evaluate(el => getComputedStyle(el).transitionDuration), '0.24s');
    for (const selector of ['#sideMark', '#closeSidebar', '#notifBell', '#q', '#filterBtn', '#newSession', '#groups', '#settings', '#sideAvatar', '#logFrame', '#composer', '#attach', '#send']) {
      assert.equal(await page.locator(selector).isVisible(), true, selector);
    }
    await page.locator('#notifBell').click();
    await page.locator('#notifPanel').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('#filterBtn').click();
    await page.locator('#filterPop').waitFor({ state: 'visible' });
    await page.locator('#filterBtn').click();
    await page.locator('#faceChats').focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(page), 'faceChannels');
    assert.equal(await selected(page), 'chats');
    await page.keyboard.press('Enter');
    await page.waitForURL(/#pleiad\/channels(?:\/|$)/);
    assert.equal(await selected(page), 'channels');
    const idleChatIcon = await railIconAppearance(chatTab);
    assert.notEqual(idleChatIcon.fill, activeChatIcon.fill);
    await chatTab.hover();
    const hoveredChatIcon = await railIconAppearance(chatTab);
    assert.notEqual(hoveredChatIcon.backgroundColor, idleChatIcon.backgroundColor);
    for (const selector of PAGES_REACHABLE ? ['#facePages', '#settings', '#sideAvatar'] : ['#settings', '#sideAvatar']) {
      const tab = page.locator(selector);
      assert.deepEqual(await railIconAppearance(tab), idleChatIcon, selector);
      await tab.hover();
      assert.deepEqual(await railIconAppearance(tab), hoveredChatIcon, selector);
      await chatTab.hover();
    }
    await page.locator('#groups [data-key="c:routines"]').waitFor();
    await page.locator('#faceChannels').focus();
    await page.keyboard.press('Tab');
    assert.notEqual(await focused(page), 'facePages');
    if (PAGES_REACHABLE) {
      await page.locator('#facePages').click();
      await page.waitForURL(/#pleiad\/pages$/);
      assert.deepEqual(await railIconAppearance(page.locator('#facePages')), activeChatIcon);
      assert.equal(await page.locator('#pagesList').isVisible(), true);
      assert.equal(await page.locator('#groups').isVisible(), false);
      await page.goBack();
      await page.locator('#faceChannels[aria-selected=true]').waitFor();
      assert.equal(await selected(page), 'channels');
      await page.goForward();
      await page.locator('#facePages[aria-selected=true]').waitFor();
      assert.equal(await selected(page), 'pages');

      await page.locator('#pagesList').getByRole('treeitem', { name: 'チーム / 計画', exact: true }).click();
      await page.waitForFunction(id => location.hash === '#pleiad/pages/' + id, documentId);
      const pageTitle = page.getByRole('textbox', { name: 'ページの題' });
      await pageTitle.waitFor();
      assert.equal(await pageTitle.inputValue(), 'チーム / 計画');
      await page.goBack();
      await page.locator('#appAreaBodies').getByRole('button', { name: '新規ページを追加' }).waitFor();
    } else {
      await page.locator('#faceChannels').click();
      await page.waitForURL(/#pleiad\/channels(?:\/|$)/);
    }

    // 起動のときのログインの状態は、画面の入口が frame.plus(status) を呼ぶまで枠へ届かない（⑥ I の配線）。
    // それまでは Plus の知らせ（ログイン・ログアウト）が来たときだけ届くので、一度出し入れして届ける
    await server.signOut();
    await server.signIn();
    await page.waitForFunction(() => document.querySelector('#sidePlusName')?.textContent === 'user@example.com');
    await page.locator('#settings').click();
    await page.locator('#setupPanel').waitFor();
    assert.deepEqual(await railIconAppearance(page.locator('#settings')), activeChatIcon);
    for (const id of ['general', 'appearance', 'notify', 'setup', 'apiKeys', 'usage', 'delegation', 'memory', 'input', 'autoCompaction', 'browser', 'computer', 'voice', 'remote', 'plus', 'updates']) {
      assert.equal(await page.locator(`#settingsNav #${id}Tab`).count(), 1, id);
    }
    assert.equal(await page.locator('#openContext').isVisible(), true);
    // Pleiad Plus にログインしているので、課金・組織・プロフィールが出る（運営の画面は運営者だけ）
    assert.deepEqual(await page.locator('#settingsNav :is(#billingTab,#organizationTab,#operatorTab,#profileTab):visible').evaluateAll(tabs => tabs.map(tab => tab.id).sort()),
      ['billingTab', 'organizationTab', 'profileTab']);
    await page.locator('#settingsSearch').fill('外観');
    assert.equal(await page.locator('#setupTab').isVisible(), false);
    assert.equal(await page.locator('#appearanceTab').isVisible(), true);
    await page.locator('#settingsSearch').fill('');
    await page.locator('#appearanceTab').click();
    await page.waitForURL(/#pleiad\/settings\/appearance$/);
    await page.getByRole('heading', { name: '外観', exact: true }).waitFor();
    await page.goBack();
    await page.locator('#setupPanel').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await selected(page), PAGES_REACHABLE ? 'pages' : 'channels');
    await page.locator('#sideAvatar').click();
    await page.locator('#localAccountPanel').waitFor();
    assert.equal(await selected(page), 'account');
    assert.deepEqual(await railIconAppearance(page.locator('#sideAvatar')), activeChatIcon);
    await page.locator('#backToChat').click();
    await page.locator('#faceChats').click();
    assert.equal(await page.locator('#logFrame').evaluate(el => el.inert), false);
    assert.equal(await page.locator('#composer').evaluate(el => el.inert), false);

    await page.locator('#closeSidebar').click();
    await page.locator('#railSearch').waitFor();
    assert.equal(await focused(page), 'sideMark');
    assert.equal(await page.locator('#faceChats').isVisible(), true);
    await page.locator('#railSearch').click();
    assert.equal(await focused(page), 'q');
    await page.keyboard.press('Control+b');
    await page.locator('#railRoutines').click();
    await page.waitForFunction(() => localStorage.getItem('agent-host-side-routines-open') === '1');
    console.log(`OK 1280: navigation, history, ${PAGES_REACHABLE ? 'registered Pages, ' : ''}settings, notifications, search, routines`);
  });

  await withPage(1280, { desktop: true }, async page => {
    await page.waitForFunction(() => document.documentElement.classList.contains('desktop') && window.titleBarColors);
    const titlebar = await page.locator('.titlebar').boundingBox();
    const main = await page.locator('body > main').boundingBox();
    assert.equal(titlebar.height, 40);
    assert.equal(main.y, titlebar.y + titlebar.height);
    await page.locator('#settings').click();
    await page.locator('#setupPanel').waitFor();
    assert.equal((await page.locator('body > main').boundingBox()).y, main.y);
    console.log('OK 1280 desktop shell: title row, renderer layout, settings');
  });

  await withPage(1280, { desktop: 'darwin', remote: true }, async page => {
    await page.locator('html.desktop.mac.remote').waitFor();
    const badge = page.locator('#remoteBadge');
    const remoteButton = page.locator('#remoteRail');
    const panel = page.locator('#remotePop');
    const account = page.locator('#sideAvatar');
    const settings = page.locator('#settings');
    await badge.click();
    const panelBounds = await panel.boundingBox();
    assert.ok(panelBounds.y + panelBounds.height <= (await badge.boundingBox()).y);
    await page.keyboard.press('Escape');
    await page.locator('#closeSidebar').click();
    await remoteButton.click();
    assert.equal(await panel.isVisible(), true);
    const remoteBounds = await remoteButton.boundingBox();
    const settingsBounds = await settings.boundingBox();
    assert.ok(remoteBounds.y + remoteBounds.height <= settingsBounds.y);
    assert.ok(settingsBounds.y + settingsBounds.height <= (await account.boundingBox()).y);
    await page.keyboard.press('Escape');
    await settings.click();
    const back = page.locator('#backToChat');
    const titlebar = await page.locator('.titlebar').boundingBox();
    assert.ok((await back.boundingBox()).y >= titlebar.y + titlebar.height);
    assert.ok((await page.locator('#settingsSearch').boundingBox()).y >= titlebar.y + titlebar.height);
    await back.click();
    await page.waitForURL(/#pleiad\/chats/);
    console.log('OK 1280 macOS renderer: remote badge, collapsed rail, settings below the title bar, return to chat');
  });

  await withPage(360, { hasTouch: true, isMobile: true, reducedMotion: 'reduce' }, async page => {
    assert.equal(await page.locator('#sideFace .side-face-plate').evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    await openDrawer(page);
    await drawer(page, true);
    assert.equal(await focused(page), 'closeSidebar');
    const bounds = await page.locator('#sidebar').boundingBox();
    assert.equal(bounds.x, 0);
    assert.ok(bounds.width < 360);
    // ページの画面（登録した部品の一覧は引き出しの中）が無い間は、会話の頭の ≡ で出し入れを見る
    const opener = PAGES_REACHABLE ? 'appAreaOpener' : 'openSidebar';
    if (PAGES_REACHABLE) {
      await page.locator('#facePages').click();
      await page.locator('#pagesList').waitFor();
      await drawer(page, true);
    }
    await page.keyboard.press('Escape');
    await drawer(page, false);
    assert.equal(await focused(page), opener);
    await openDrawer(page, opener);
    await drawer(page, true);
    await page.locator('#settings').click();
    await drawer(page, false);
    await page.locator('#setupPanel').waitFor();
    await openDrawer(page, 'settingsOpener');
    await drawer(page, true);
    await page.locator('#appearanceTab').click();
    await drawer(page, false);
    await page.locator('#appearancePanel').waitFor();
    await page.locator('#backToChat').click();
    assert.equal(await selected(page), PAGES_REACHABLE ? 'pages' : 'chats');
    await openDrawer(page, opener);
    await drawer(page, true);
    await page.locator('#sideVeil').click({ position: { x: 355, y: 200 } });
    await drawer(page, false);
    console.log('OK 360: drawer, focus, background, escape, settings, reduced motion');
  });

  const offline = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'ja-JP' });
  await offline.routeWebSocket('**/ws**', () => {});
  try {
    const area = PAGES_REACHABLE ? 'pages' : 'channels';
    const body = PAGES_REACHABLE ? '#pagesList' : '#faceChannels[aria-selected=true]';
    await offline.goto(`http://127.0.0.1:${server.port}/?token=${server.token}#pleiad/${area}`);
    await offline.locator(body).waitFor({ timeout: 8000 });
    await offline.locator('#sideAvatar').click({ timeout: 8000 });
    await offline.locator('#localAccountPanel').waitFor({ timeout: 8000 });
    await offline.goBack();
    await offline.locator(body).waitFor({ timeout: 8000 });
    console.log(`OK offline: ${PAGES_REACHABLE ? 'Pages' : 'Channels'}, local account, browser history`);
  } finally {
    await offline.close();
  }

  async function captureComparisons(output) {
    await server.signIn();
    fs.mkdirSync(output, { recursive: true });
    const shot = (page, name) => page.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });
    for (const theme of ['light', 'dark']) {
      for (const width of [1280, 360]) {
        await withPage(width, { colorScheme: theme, ...(width === 360 && { hasTouch: true, isMobile: true }) }, async page => {
          if (width === 360) {
            await openDrawer(page);
            await drawer(page, true);
            await page.locator(PAGES_REACHABLE ? '#facePages' : '#faceChannels').click();
            await page.locator(PAGES_REACHABLE ? '#pagesList' : '#faceChannels[aria-selected=true]').waitFor({ state: PAGES_REACHABLE ? 'visible' : 'attached' });
          }
          await shot(page, `frame-${width}-${theme}`);
          await page.locator('#settings').click();
          await page.locator('#setupPanel').waitFor();
          if (width === 360) {
            await openDrawer(page, 'settingsOpener');
            await drawer(page, true);
            await page.locator('#settingsNav').evaluate(el => { el.scrollTop = 0; });
            await page.mouse.move(359, 799);
          }
          await shot(page, `settings-${width}-${theme}`);
        });
      }
    }
  }
} catch (error) {
  if (!server) throw error;
  throw new Error(String(error.stack ?? error).replaceAll(server.token, '[test token]'));
} finally {
  await browser?.close();
  await server?.stop();
  fs.rmSync(scratch, { recursive: true, force: true });
}
