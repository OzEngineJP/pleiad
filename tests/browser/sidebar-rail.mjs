// node tests/browser/sidebar-rail.mjs
// PLEIAD_TEST_FRAME_SHOTS にディレクトリを指定すると、比較用の画像も保存する。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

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
  // ページとデータベースは Pleiad Plus のログインが要る。ログインしていない間は左の列に出ないことを先に見て、あとでログインする。
  // ページは偽の Plus に置く（画面はホストの中継 core/plus/workspace-pages.mjs 経由で読む）
  server = await startPlusHost({ dataDir, signedIn: false, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  const plusWorkspace = installFakePlusWorkspace(server.plus, { dir: path.join(scratch, 'plus') });
  const documentId = plusWorkspace.withStore(store => store.createPage({ title: 'チーム / 計画' }).id);
  const ws = await open({ port: server.port, token: server.token });
  await ws.cmd('authLogin', { backend: 'fake' });
  await ws.cmd('completeSetup', { backend: 'fake', cwd });
  await ws.runTurn({ backend: 'fake', cwd, prompt: 'echo:今週のプロジェクト計画を整理する' });
  ws.close();
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });

  async function withPage(width, { desktop = false, remote = false, csp = null, ...options }, fn) {
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 900 }, locale: 'ja-JP', ...options });
    const page = await context.newPage();
    if (csp) await page.addInitScript(policy => {
      const apply = () => {
        if (!document.head || document.head.querySelector('meta[http-equiv="Content-Security-Policy"]')) return;
        const meta = document.createElement('meta');
        meta.httpEquiv = 'Content-Security-Policy';
        meta.content = policy;
        document.head.append(meta);
      };
      apply();
      new MutationObserver(apply).observe(document, { childList: true, subtree: true });
    }, csp);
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
  // 起動のときにログインしていれば、画面の入口（paintSideFoot → frame.hostPlus(status)）が状態を枠へ届けるので、ページの札が出る
  const plusKnown = async page => {
    if (!server.signedIn) await server.signIn();
    await page.locator('#facePages').waitFor({ state: 'attached' });
  };
  const railIconAppearance = tab => tab.locator('.side-face-ico').evaluate(svg => {
    const { fill, stroke } = getComputedStyle(svg.querySelector('.sf-body'));
    const { width, height } = svg.getBoundingClientRect();
    const { backgroundColor } = getComputedStyle(svg.closest('button'));
    return { width, height, fill, stroke, backgroundColor };
  });

  if (process.env.PLEIAD_TEST_FRAME_SHOTS) await captureComparisons(process.env.PLEIAD_TEST_FRAME_SHOTS);

  // ログインしていない: 左の列にページが出ない。ページの住所で開いても会話へ戻る。ログインすると出る
  await withPage(1280, {}, async page => {
    await plusKnown(page);
    await page.locator('#facePages').waitFor();
    await server.signOut();
    await page.locator('#facePages').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#facePages').count(), 0);
    assert.deepEqual(await page.locator('#sideFace [role=tab]').evaluateAll(tabs => tabs.map(tab => tab.dataset.area)),
      ['chats', 'channels', 'settings']);
    const backToChats = () => page.waitForFunction(() => location.hash.startsWith('#pleiad/chats'));
    await page.evaluate(() => { location.hash = '#pleiad/pages'; });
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
    await plusKnown(page);
    await page.locator('#facePages').waitFor();
    assert.equal(await page.locator('.titlebar').isVisible(), false);
    assert.equal(await page.getByRole('tablist', { name: '画面の切り替え' }).count(), 1);
    assert.equal(await selected(page), 'chats');
    const chatTab = page.locator('#faceChats');
    const activeChatIcon = await railIconAppearance(chatTab);
    assert.equal(await page.locator('#sideFace .side-face-plate').evaluate(el => getComputedStyle(el).transitionDuration), '0.24s');
    for (const selector of ['#sideMark', '#closeSidebar', '#notifBell', '#q', '#filterBtn', '#newSession', '#groups', '#settings', '#logFrame', '#composer', '#attach', '#send']) {
      assert.equal(await page.locator(selector).isVisible(), true, selector);
    }
    // アイコンの列とリストの間は、承認済みのモックと同じ余白（検索欄は列の右の端から 4px、行は 8px、見出しの字は 12px）。
    // 実際の幅と余白を測る。以前は 12px・10px で、列との間が空いて見えた
    {
      const left = selector => page.locator(selector).first().evaluate(el => el.getBoundingClientRect().left);
      const railRight = await page.locator('.side-rail').evaluate(el => el.getBoundingClientRect().right);
      assert.equal(railRight, 52);
      assert.equal((await left('.qbox')) - railRight, 4, '検索欄');
      assert.equal((await left('#newSession')) - railRight, 8, '新しいチャット');
      assert.equal(await page.locator('#groups').evaluate(el => getComputedStyle(el).paddingLeft), '8px');
      assert.equal(await page.locator('#sidebar header').evaluate(el => getComputedStyle(el).paddingLeft), '12px');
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
    for (const selector of ['#facePages', '#settings']) {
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
    await page.locator('#facePages').click();
    await page.waitForURL(/#pleiad\/pages$/);
    assert.deepEqual(await railIconAppearance(page.locator('#facePages')), activeChatIcon);
    // ページのアイコンにも、チャット・ボットと同じ長さ・同じ緩急の動きがある（折り目が折れ、線が書き込まれる）
    const pagesMotion = await page.evaluate(() => {
      const svg = document.querySelector('#facePages .side-face-ico');
      return svg.getAnimations({ subtree: true }).map(a => {
        const { duration, delay } = a.effect.getTiming();
        return { name: a.animationName, duration, delay, easing: getComputedStyle(a.effect.target).animationTimingFunction };
      });
    });
    const motionDurations = pagesMotion.map(a => a.duration).sort((a, b) => a - b);
    assert.deepEqual(motionDurations, [180, 240, 240], JSON.stringify(pagesMotion));
    assert.deepEqual(pagesMotion.map(a => a.delay).sort((a, b) => a - b), [0, 60, 120], JSON.stringify(pagesMotion));
    assert.ok(pagesMotion.every(a => /^side-face-/.test(a.name)), JSON.stringify(pagesMotion));
    assert.equal(new Set(pagesMotion.map(a => a.easing)).size, 1, JSON.stringify(pagesMotion));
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

    await page.locator('#settings').click();
    await page.locator('#setupPanel').waitFor();
    assert.deepEqual(await railIconAppearance(page.locator('#settings')), activeChatIcon);
    {
      // 設定の一覧も、チャットの一覧と同じ余白（検索欄は列から 4px、行は 8px）
      const railRight = await page.locator('.side-rail').evaluate(el => el.getBoundingClientRect().right);
      const left = selector => page.locator(selector).first().evaluate(el => el.getBoundingClientRect().left);
      assert.equal((await left('.settings-search')) - railRight, 4, '設定の検索欄');
      assert.equal((await left('#settingsNav button:not([hidden])')) - railRight, 8, '設定の行');
    }
    for (const id of ['general', 'appearance', 'notify', 'setup', 'apiKeys', 'usage', 'delegation', 'memory', 'input', 'autoCompaction', 'browser', 'computer', 'voice', 'remote', 'plus', 'updates']) {
      assert.equal(await page.locator(`#settingsNav #${id}Tab`).count(), 1, id);
    }
    assert.equal(await page.locator('#openContext').isVisible(), true);
    // 課金・組織・プロフィールは設定の「Pleiad Plus」の中にあり、設定の一覧には別の行として出ない
    assert.equal(await page.locator('#settingsNav :is(#billingTab,#organizationTab,#operatorTab,#profileTab):visible').count(), 0);
    await page.locator('#settingsSearch').fill('外観');
    assert.equal(await page.locator('#setupTab').isVisible(), false);
    assert.equal(await page.locator('#appearanceTab').isVisible(), true);
    // 検索で絞った間は、当たった項目の分類が開いている。分類を開き直さずに、そのまま項目を押す
    await page.locator('#appearanceTab').click();
    await page.waitForURL(/#pleiad\/settings\/appearance$/);
    await page.getByRole('heading', { name: '外観と言語', exact: true }).waitFor();
    await page.goBack();
    await page.locator('#setupPanel').waitFor();
    await page.locator('#settingsSearch').fill('');
    await page.keyboard.press('Escape');
    assert.equal(await selected(page), 'pages');
    // アカウントの入口は、列のいちばん下（設定の歯車の下）の丸が 1 つだけ。人型のアイコンの画面も、リストの下の行も無い。
    // 丸を開いたメニューの中身は plus-settings.mjs で確かめる
    assert.equal(await page.locator('#sideAvatar').count(), 1);
    assert.equal(await page.locator('#localAccountPanel, #sidePlus, .side-foot, .side-me').count(), 0);
    assert.equal(await page.locator('#sideFace [data-area=account]').count(), 0);
    {
      const gear = await page.locator('#settings').boundingBox();
      const avatar = await page.locator('#sideAvatar').boundingBox();
      assert.ok(avatar.y >= gear.y + gear.height, `avatar ${avatar.y} below gear ${gear.y + gear.height}`);
      assert.equal(Math.round(avatar.x + avatar.width / 2), Math.round(gear.x + gear.width / 2));
    }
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
    await page.waitForFunction(() => localStorage.getItem('pleiad-side-routines-open') === '1');
    console.log('OK 1280: navigation, history, registered Pages, settings, notifications, search, routines');
  });

  await withPage(2560, { viewport: { width: 2560, height: 1300 }, csp: "style-src 'self'" }, async page => {
    await page.evaluate(() => import('/brand-marks.mjs').then(m => m.ensureBrandMark('pleiad-icon.svg')));
    await page.locator('body > svg #brand-mark-pleiad-icon').waitFor({ state: 'attached' });
    const checkFullHeight = async label => {
      const side = await page.locator('body > #sidebar').boundingBox();
      const rail = await page.locator('.side-rail').boundingBox();
      const main = await page.locator('body > main').boundingBox();
      const composer = await page.locator('#composer').boundingBox();
      const holder = await page.locator('body > svg').evaluate(el => ({
        height: el.getBoundingClientRect().height,
        position: getComputedStyle(el).position,
        styleAttr: el.getAttribute('style'),
      }));
      assert.equal(Math.round(side.height), 1300, `${label}: sidebar height ${side.height}`);
      assert.equal(Math.round(rail.height), 1300, `${label}: rail height ${rail.height}`);
      // ブラウザー版の共通の枠 B は、本文の面の上を 8px あける。面の下は画面の下まで届く
      assert.ok(main.y >= 0 && main.y <= 8, `${label}: main top ${main.y}`);
      assert.equal(Math.round(main.y + main.height), 1300, `${label}: main bottom ${main.y + main.height}`);
      assert.ok(composer.y + composer.height >= 1260, `${label}: composer bottom ${composer.y + composer.height}`);
      assert.equal(holder.height, 0, `${label}: brand-mark holder height ${holder.height}`);
      assert.equal(holder.position, 'absolute', `${label}: brand-mark holder position ${holder.position}`);
      assert.equal(holder.styleAttr, null, `${label}: brand-mark holder must not use inline style attribute`);
    };
    await checkFullHeight('sidebar-open');
    await page.locator('#closeSidebar').click();
    await page.locator('html.side-closed').waitFor();
    await checkFullHeight('sidebar-closed');
    console.log('OK 2560x1300 under style-src self: sidebar, rail, main, and composer fill viewport height (open and closed)');
  });

  await withPage(1280, { desktop: true }, async page => {
    await page.waitForFunction(() => document.documentElement.classList.contains('desktop') && window.titleBarColors);
    const titlebar = await page.locator('.titlebar').boundingBox();
    const sidebar = await page.locator('body > #sidebar').boundingBox();
    const main = await page.locator('body > main').boundingBox();
    assert.equal(titlebar.height, 40);
    assert.equal(Math.round(sidebar.height), 900);
    assert.equal(main.y, titlebar.y + titlebar.height);
    assert.equal(Math.round(main.height), 900 - 40);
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
    await plusKnown(page);
    await openDrawer(page);
    await drawer(page, true);
    assert.equal(await focused(page), 'closeSidebar');
    const bounds = await page.locator('#sidebar').boundingBox();
    assert.equal(bounds.x, 0);
    assert.ok(bounds.width < 360);
    await page.locator('#facePages').click();
    await page.locator('#pagesList').waitFor();
    // 動きを減らす設定では、ページのアイコンも動かない（チャット・ボットと同じ）
    assert.equal(await page.evaluate(() => document.querySelector('#facePages .side-face-ico').getAnimations({ subtree: true }).length), 0);
    // ページの本体（開くボタンを含む見出し）は遅れて読み込まれる。出てから閉じて、戻る先を確かめる
    await page.locator('#appAreaOpener').waitFor({ state: 'attached' });
    await drawer(page, true);
    await page.keyboard.press('Escape');
    await drawer(page, false);
    assert.equal(await focused(page), 'appAreaOpener');
    await openDrawer(page, 'appAreaOpener');
    await drawer(page, true);
    await page.locator('#settings').click();
    await drawer(page, false);
    await page.locator('#setupPanel').waitFor();
    await openDrawer(page, 'settingsOpener');
    await drawer(page, true);
    // 引き出しでは、分類（一般）を押しても閉じず、中の項目を選ばせる
    await page.locator('#settings-category-general').click();
    await drawer(page, true);
    await page.locator('#appearanceTab').click();
    await drawer(page, false);
    await page.locator('#appearancePanel').waitFor();
    await page.locator('#backToChat').click();
    assert.equal(await selected(page), 'pages');
    await openDrawer(page, 'appAreaOpener');
    await drawer(page, true);
    await page.locator('#sideVeil').click({ position: { x: 355, y: 200 } });
    await drawer(page, false);
    console.log('OK 360: drawer, focus, background, escape, settings, reduced motion');
  });

  const offline = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'ja-JP' });
  await offline.routeWebSocket('**/ws**', () => {});
  try {
    await offline.goto(`http://127.0.0.1:${server.port}/?token=${server.token}#pleiad/pages`);
    await offline.locator('#pagesList').waitFor({ timeout: 8000 });
    await offline.locator('#settings').click({ timeout: 8000 });
    await offline.locator('#settingsNav').waitFor({ timeout: 8000 });
    await offline.goBack();
    await offline.locator('#pagesList').waitFor({ timeout: 8000 });
    console.log('OK offline: Pages, settings, browser history');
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
          await plusKnown(page);
          if (width === 360) {
            await openDrawer(page);
            await drawer(page, true);
            await page.locator('#facePages').click();
            await page.locator('#pagesList').waitFor();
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
