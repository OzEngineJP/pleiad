// データの保存先（この PC・自分のサーバー・Pleiad Plus）のどれでも、保存先を直に読む口の無い画面で、一覧と操作が同じに動く。
// 本物のサーバー・本物の中継・ビルドした画面と、偽の Plus。画面は 2 つ:
//   ブラウザー   … PC のサーバーの画面を直接開いた人。チャンネル・bot・ルーティン・状態を、画面から作る・変える・並べ替える・消す
//   古いアプリ   … 配ってある 0.2.0 と 0.3.1。組にした端末から中継を通して開き、チャット・チャンネル・bot・ページを使う
// 前提: ビルド済みの web/generated（npm run build:web）。実行: node tests/browser/place-screens.mjs
// PLACE_SCREENS_SHOTS=<dir> を付けると、面ごとの画像を書き出す。
import '../lib/source-read-guard.cjs';
import '../lib/test-env.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { MAIN_COOKIE } from '../../core/page-auth.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { scopeOf, viewer } from '../../core/place/index.mjs';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { PLUS_ACCOUNT } from '../lib/plus-host.mjs';
import { installPlusPlace } from '../lib/plus-place.mjs';
import { hostOn, openRelay, until } from '../unit/place-server.mjs';

const UID = PLUS_ACCOUNT.uid;
const shots = process.env.PLACE_SCREENS_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });

/** 保存先を kind に決めたホスト。チャット・チャンネル・bot・ページが 1 つずつと、組織が 1 つある */
async function startPlace(kind) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-place-screens-'));
  const dirs = Object.fromEntries(['relay', 'home', 'work'].map(name => [name, path.join(root, name)]));
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir);
  const plus = await startFakePlus(), relay = await openRelay(dirs.relay);
  const cloud = installPlusPlace(plus, root), pages = installFakePlusWorkspace(plus, { dir: path.join(root, 'pages') });
  const org = pages.addWorkspace({ name: '開発チーム', role: 'owner' });
  const host = hostOn({ dataDir: dirs.home, plus, capture: path.join(root, 'opened.log'), relayUrl: relay.url, more: { PLEIAD_LOCALE: 'ja' } });
  const close = async () => {
    await host.stop();
    await relay.close();
    await plus.close();
    pages.close();
    cloud.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  };
  try {
    await host.start();
    plus.state.accounts[UID] = PLUS_ACCOUNT;
    await host.cmd('authLogin', { backend: 'fake' });
    await host.cmd('completeSetup', { backend: 'fake', cwd: dirs.work });
    await host.invoke('settings.set', { key: 'botEnabled', value: true });
    // 物のある PC は、ログインしても保存先が自動では替わらない
    const { sessionId } = await host.client.runTurn({ backend: 'fake', cwd: dirs.work, prompt: 'echo:前からあるチャット' });
    const bot = await host.invoke('bots.create', { name: 'Owl', backend: 'fake' });
    const channel = await host.invoke('channels.create', { name: '前からある', members: [bot.id] });
    // ログインした時と、自分のサーバーにつないだ時に、移すかを聞かれる
    const stay = async () => {
      await until(async () => (await host.status()).ask, '移すかの質問');
      await host.invoke('place.decline');
    };
    await host.signIn(UID);
    if (kind === 'this-pc') await stay();
    await host.cmd('setRemoteSettings', { enrollSecret: relay.enrollSecret, enabled: true, hostName: 'desk' });
    await until(async () => (await host.cmd('remoteStatus')).links.own.state === 'connected', '中継');
    if (kind === 'this-pc') await stay();
    else await host.move({ kind: 'move', from: 'current', to: kind });
    await until(async () => (await host.status()).current.kind === kind, `保存先が ${kind}`);
    await host.invoke('settings.set', { key: 'rowsNoticeShown', value: [UID] });
    await until(async () => (await host.status()).teams.some(team => team.moved), '組織の物は Plus に置く');
    // この PC を組織につなぐ（組織で作る入口は、つないだホストがある時だけ使える）
    const own = await until(() => Object.values(plus.state.hosts).find(({ uid }) => uid === UID), 'Plus への登録');
    own.workspaces = [{ tenantId: org.tenantId, kind: 'organization', name: org.name, shared: true }];
    await host.cmd('sharedHostPolicySet', { consent: true });
    await host.cmd('sharedHostPolicySet', { tenantId: org.tenantId, folders: [dirs.work], secrets: [] });
    const pageData = async (name, body) => {
      const response = await fetch(`http://127.0.0.1:${host.port}/workspace-data/${name}`, { method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `${MAIN_COOKIE}=${host.token}` }, body: JSON.stringify({ ...body, place: kind === 'this-pc' ? 'pc' : kind }) });
      assert.ok(response.ok, `${name}: ${response.status}`);
      return response.json();
    };
    const pageTitle = '公開の準備', made = await pageData('createPage', { title: pageTitle, requestId: randomUUID() });
    await pageData('editBlocks', { id: made.id, ifRevision: made.revision, requestId: randomUUID(), edits: [{ type: 'insert', block: {
      type: 'paragraph', attrs: { blockId: randomUUID() }, content: [{ type: 'text', text: '案内を送る' }] } }] });
    /** ほかの PC が保存先へ書いた */
    const writeElsewhere = item => (kind === 'server' ? relay.items.write(scopeOf(null), viewer, [item]) : cloud.put(UID, [item]));
    return { kind, root, relayUrl: relay.url, host, org, sessionId, bot, channel, pageTitle, writeElsewhere, teamIds: cloud.teamIds, close };
  } catch (error) { await close(); throw error; }
}

async function openScreen(browser, url, options, init) {
  const context = await browser.newContext({ locale: 'ja-JP', reducedMotion: 'reduce', ...options });
  if (init) await context.addInitScript(...init);
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => errors.push(error.message));
  // 頼んだ操作の返事を待つ口
  const waiting = [], sent = new Map();
  page.on('websocket', socket => {
    const read = ({ payload }) => { try { return JSON.parse(payload); } catch { return {}; } };
    socket.on('framesent', frame => { const { id, args } = read(frame); if (args?.op) sent.set(id, args.op); });
    socket.on('framereceived', frame => {
      const { kind, id } = read(frame);
      if (kind === 'response') for (const item of waiting) if (item.op === sent.get(id)) item.done();
    });
  });
  const answered = async (op, act) => {
    const reply = new Promise(done => waiting.push({ op, done }));
    await act();
    await reply;
    await page.evaluate(() => new Promise(done => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
  };
  await page.goto(url);
  await page.waitForFunction(() => document.documentElement.dataset.agentGate === 'off');
  return { page, context, errors, answered };
}
const row = (page, key) => page.locator(`#groups [data-key="${key}"][role="treeitem"]`);
const shoot = (page, name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' });

/** ブラウザーで直接開いた画面 */
async function checkBrowser(browser, place) {
  const { host, org, bot, channel, kind } = place;
  const { page, context, errors, answered } = await openScreen(browser, `http://127.0.0.1:${host.port}/?token=${host.token}`, { viewport: { width: 1280, height: 900 } });
  const menu = page.locator('.shared-popover[role=menu]:not(.shared-menu-child)');
  const pick = label => menu.getByText(label, { exact: true }).click();
  const dots = async target => { await target.hover(); await target.locator('.row-more').first().click(); };
  const reachable = async () => assert.equal(await page.locator('#sidebar').getByText('つながりません').count(), 0, `${kind}: 一覧が読める`);
  const create = async name => {
    await page.locator('#groups [data-key="section:channels"] .cs-add').click();
    await page.locator('#groups .cs-new-input').fill(name);
    await page.locator('#groups .cs-new-input').press('Enter');
    const made = page.locator('#groups [data-key^="c:"][role="treeitem"]', { hasText: name });
    await made.waitFor();
    return (await made.getAttribute('data-key')).slice(2);
  };
  const rename = async (id, name) => {
    await dots(row(page, `c:${id}`));
    await pick('チャンネルの設定');
    await page.locator('.ch-settings[open] .cs-input[maxlength="60"]').fill(name);
    await page.locator('.ch-settings[open]').getByRole('button', { name: '保存' }).click();
    await row(page, `c:${id}`).filter({ hasText: name }).waitFor();
  };
  const remove = async (id, name) => {
    await dots(row(page, `c:${id}`));
    await pick('アーカイブ');
    const archived = page.getByText('アーカイブ済みのチャンネル', { exact: true });
    await archived.waitFor();
    if (!await row(page, `c:${id}`).isVisible()) await archived.click();
    await dots(row(page, `c:${id}`));
    await pick('チャンネルを削除');
    await page.getByRole('dialog', { name: `チャンネル「${name}」を削除` }).getByRole('button', { name: '削除する' }).click();
    await row(page, `c:${id}`).waitFor({ state: 'detached' });
  };
  try {
    // チャットの状態
    await row(page, `s:${place.sessionId}`).waitFor();
    await host.cmd('createStatus', { status: '確認' });
    await page.locator('#groups .grp-head', { hasText: '確認' }).click({ button: 'right' });
    await menu.getByText('名前を変更', { exact: false }).hover();
    await page.locator('.shared-menu-child input').fill('確認ずみ');
    await page.locator('.shared-menu-child input').press('Enter');
    await page.locator('#groups .grp-head', { hasText: '確認ずみ' }).waitFor();
    assert.deepEqual((await host.cmd('listStatuses')).map(({ status }) => status).filter(name => name.startsWith('確認')), ['確認ずみ']);
    await shoot(page, `${kind}-chats`);

    // チャンネルと bot の一覧
    await page.locator('#faceChannels').click();
    await row(page, `c:${channel.id}`).waitFor();
    await row(page, `b:${bot.id}`).waitFor();
    await reachable();
    // 名前の欄を出したまま脇の木が描き直されても、欄とフォーカスは残る
    const nameInput = page.locator('#groups .cs-new-input:focus');
    await page.locator('#groups [data-key="section:channels"] .cs-add').click();
    await nameInput.waitFor();
    const heading = await page.locator('#groups [data-key="section:channels"]').elementHandle();
    await host.cmd('createStatus', { status: '描き直し' });
    await page.waitForFunction(node => !node.isConnected, heading);
    assert.equal(await nameInput.count(), 1, `${kind}: 描き直しで名前の欄が消える`);
    await nameInput.press('Escape');
    const made = await create('新しい');
    await rename(made, '変えた');
    if (kind !== 'this-pc') {
      await place.writeElsewhere({ kind: 'channel', id: 'c_other0001', base: 0, data: { ...SAMPLES.channel, people: undefined, name: 'ほかの PC から' } });
      await row(page, 'c:c_other0001').filter({ hasText: 'ほかの PC から' }).waitFor();
    }

    // スレッドの状態の並べ替え
    const organize = args => host.invoke('channels.organizeThreads', { channelId: made, ...args });
    await organize({ action: 'createStatus', name: '甲' });
    await organize({ action: 'createStatus', name: '乙' });
    await host.invoke('channels.post', { channelId: made, text: 'ボードに出す投稿' });
    await row(page, `c:${made}`).click();
    await page.locator('#channelsView .top .ch-view-seg [data-view=board]').click();
    const columns = page.locator('.bd-host .bd-col:not(.add) .bd-nm');
    await page.locator('.bd-host .bd-col', { hasText: '乙' }).locator('.bd-col-head button[aria-haspopup=menu]').click();
    await pick('左へ移動');
    await page.waitForFunction(() => [...document.querySelectorAll('.bd-host .bd-col:not(.add) .bd-nm')].map(node => node.textContent).join().includes('乙,甲'));
    assert.deepEqual((await columns.allTextContents()).slice(1, 3), ['乙', '甲']);
    await remove(made, '変えた');

    // ルーティンの数
    const routines = row(page, 'c:routines'), rows = page.locator('#csRoutinesHead + .rows > *');
    await routines.click();
    const routine = await host.invoke('routines.create', { name: '朝の確認', botId: bot.id, channelId: channel.id, prompt: 'x', paused: true, trigger: { kind: 'daily', at: '09:00' } });
    await rows.filter({ hasText: '朝の確認' }).waitFor();
    assert.equal(await rows.filter({ hasText: '朝の確認' }).count(), 1);
    await host.invoke('routines.delete', { routineId: routine.id });
    await rows.filter({ hasText: '朝の確認' }).waitFor({ state: 'detached' });

    // bot の設定
    await dots(row(page, `b:${bot.id}`));
    // 読み終える前に打った名前は、届いた名前で戻る
    await answered('bots.get', () => pick('bot の設定'));
    await page.locator('#botName').fill('Fox');
    await page.locator('#botPersona').fill('短く答える');
    await page.locator('#botName').focus();
    await row(page, `b:${bot.id}`).filter({ hasText: 'Fox' }).waitFor();
    await until(async () => (await host.invoke('bots.get', { botId: bot.id })).persona === '短く答える', 'bot の設定');
    await reachable();
    await shoot(page, `${kind}-channels`);

    // 組織のチャンネル
    const trigger = page.locator('.side-rail > .workspace-trigger');
    const choose = async name => {
      await trigger.click();
      await page.getByRole('menu', { name: 'ワークスペース' }).getByRole('menuitemradio', { name: new RegExp(name) }).click();
      await page.waitForFunction(value => {
        const button = document.querySelector('.side-rail > .workspace-trigger');
        return button?.getAttribute('title') === value && !button.matches('[data-switch=asking], [data-switch=loading]');
      }, name);
    };
    const personal = await trigger.getAttribute('title');
    await choose('開発チーム');
    await page.locator('#groups [data-key="section:channels"]').waitFor();
    assert.equal(await row(page, `c:${channel.id}`).count(), 0, `${kind}: 組織の一覧に個人のチャンネルを出さない`);
    const shared = await create('組織の話');
    await rename(shared, '組織の相談');
    assert.ok((await place.teamIds(org.tenantId)).includes(shared), `${kind}: 組織の物は Plus に入る`);
    await reachable();
    await shoot(page, `${kind}-team`);
    await remove(shared, '組織の相談');
    await choose(personal);
    await row(page, `c:${channel.id}`).waitFor();
    assert.deepEqual(errors, []);
  } catch (error) { await shoot(page, `${kind}-browser-failed`); throw error; }
  finally { await context.close(); }
}

/**
 * 配ってあるアプリの殻が画面に渡す物の全部。どれも保存先を読む口（rows）は無い。
 * 0.2.0 は Android（31f1bb777）、0.3.1 も Android（android-v0.3.1-8805）の形。iOS の 0.3.1 は、その一部だけを渡す
 */
function oldAppBridge({ version, hostId, relay }) {
  const status = { state: 'connected' }, none = () => Promise.resolve(null);
  // 自分の中継でつないだ PC の窓には、アカウントの uid とメールを渡さない
  const account = { plus: 'on', login: 'in', status: 'plus', provider: null, error: null };
  const later = version === '0.3.1' && {
    voice: true, call: 2, openPair: () => Promise.resolve(),
    account: Object.freeze({
      state: () => Promise.resolve(account), onState: listener => { listener(account); setTimeout(() => listener(account), 1000); return () => {}; },
      login: none, logout: none, openAccount: none, billingAction: none, openBilling: none,
      avatar: Object.freeze({ image: none, set: none, google: none, remove: none }), profile: Object.freeze({ set: none }),
    }),
  };
  const api = Object.freeze({
    hostId, hostName: 'desk', relay, device: 'phone', shell: 'mobile',
    gestureInsets: () => ({}), status: () => Promise.resolve(status),
    onStatus: listener => { setTimeout(() => listener(status)); return () => {}; },
    retry: () => Promise.resolve(), backToHosts() {}, closeWindow() {}, setTheme() {},
    notify: Object.freeze({ state: none, enable: none, dismiss() {}, ...(later && { takeCall: none, update: none, openSettings() {} }) }),
    ...later,
  });
  if (later) Object.defineProperty(window, 'pleiadRemote', { value: api });
  Object.defineProperty(window, 'plyRemote', { value: api });
  Object.defineProperty(window, 'backToHosts', { value: api.backToHosts });
}

/** 配ってある古いスマホのアプリ */
async function checkOldApp(browser, place, version) {
  const { host, bot, channel, kind } = place;
  const device = createRemoteDevice({ dir: path.join(place.root, version), platform: 'android', name: version });
  const message = `スマホから送る ${version}`, post = `スマホの投稿 ${version}`;
  let screen;
  try {
    const from = host.client.mark(), pairing = device.pair((await host.cmd('remotePairingStart')).payload);
    pairing.catch(() => {});
    const { request } = await host.client.waitFor(event => event.type === 'remotePairing' && event.phase === 'request', { from, ms: 10_000 });
    await host.cmd('remotePairingApprove', { id: request.id });
    const { hostId } = await pairing;
    screen = await openScreen(browser, (await device.open(hostId)).url, { viewport: { width: 360, height: 800 }, hasTouch: true }, [oldAppBridge, { version, hostId, relay: place.relayUrl }]);
    const { page, errors } = screen;
    await page.locator('html.remote-mobile').waitFor({ state: 'attached' });
    // Plus を契約していてデータが PC にある人には、スマホで開いた時に 1 度だけ、データのある PC を開く道を出す
    if (kind === 'this-pc') await page.getByRole('button', { name: 'desk を開く' }).click();
    const isOpen = open => page.waitForFunction(value => document.documentElement.classList.contains('side-open') === value, open);
    const openList = async () => {
      if (await page.evaluate(() => document.documentElement.classList.contains('side-open'))) return;
      const opener = await page.waitForFunction(() => [...document.querySelectorAll('.side-opener')].find(node => {
        const { left, top, width, height } = node.getBoundingClientRect();
        return width > 0 && node.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      }));
      await opener.asElement().click();
      await isOpen(true);
    };

    // チャットの一覧・開く・送る
    await openList();
    await row(page, `s:${place.sessionId}`).click();
    await isOpen(false);
    await page.locator('#log').getByText('echo:前からあるチャット', { exact: true }).waitFor();
    await page.locator('#prompt').click();
    await page.keyboard.type(`echo:${message}`);
    await page.locator('#send').click();
    // 送った字と、その返事
    await page.locator('#log').getByText(message, { exact: true }).waitFor();
    await page.locator('#log').getByText(`echo:${message}`, { exact: true }).waitFor();
    await shoot(page, `${kind}-${version}-chat`);

    // チャンネル
    await openList();
    await page.locator('#faceChannels').click();
    await row(page, `c:${channel.id}`).waitFor();
    await row(page, `b:${bot.id}`).waitFor();
    assert.equal(await page.locator('#sidebar').getByText('つながりません').count(), 0, `${kind}: 一覧が読める`);
    await shoot(page, `${kind}-${version}-channels`);
    await row(page, `c:${channel.id}`).click();
    await isOpen(false);
    await page.locator('#chFeedPrompt').click();
    await page.keyboard.type(post);
    await page.locator('#chFeedPrompt').press('Control+Enter');
    await page.locator('#chFeed .post', { hasText: post }).waitFor();
    assert.ok((await host.invoke('channels.read', { channelId: channel.id, limit: 20 })).posts.some(({ text }) => text === post));

    // bot
    await openList();
    await row(page, `b:${bot.id}`).click();
    await isOpen(false);
    await page.locator('#channelsView .top h2', { hasText: (await host.invoke('bots.get', { botId: bot.id })).name }).waitFor();
    await shoot(page, `${kind}-${version}-bot`);

    // ページ
    await openList();
    await page.locator('#facePages').click();
    await page.getByRole('treeitem', { name: place.pageTitle, exact: true }).locator('> .wp-tree-row').click();
    await page.locator('.wp-blocks').getByText('案内を送る', { exact: true }).waitFor();
    await shoot(page, `${kind}-${version}-page`);
    assert.deepEqual(errors, []);
  } catch (error) { if (screen) await shoot(screen.page, `${kind}-${version}-failed`); throw error; }
  finally {
    await screen?.context.close();
    await device.closeAll();
  }
}

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
try {
  for (const kind of (process.env.PLACE_SCREENS_ONLY ?? 'this-pc,server,plus').split(',')) {
    const place = await startPlace(kind);
    try {
      await checkBrowser(browser, place);
      console.log(`OK ${kind}: ブラウザーで直接開いた画面`);
      for (const version of ['0.2.0', '0.3.1']) {
        await checkOldApp(browser, place, version);
        console.log(`OK ${kind}: スマホのアプリ ${version}`);
      }
    } finally { await place.close(); }
  }
} finally { await browser.close(); }
