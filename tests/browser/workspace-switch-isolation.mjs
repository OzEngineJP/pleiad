// ワークスペースを切り替えた後に、前のワークスペースのもの（bot の画面・チャンネルとスレッド・ルーティン・検索）が残らない。
// 実ホスト＋ビルドした画面＋偽の Plus（個人と Acme）。切り替えたら、今の面（チャット・bot）のまま新しいワークスペースの一番上を開く
// （bot の面は脇の既定の行＝最初の bot の DM、チャットの面は最後の会話）。会話の面に移ってから切り替えて bot の面に戻っても、前の bot を開き直さない。
// ほかの窓で切り替えたら、開いていたルーティンの編集シートも閉じ、脇のルーティンの一覧を読み直す。検索の語と結果は消す。
// 再読み込みで開いた場所が今のワークスペースのものでなければ、閉じて一番上を開く。
// 使い方: npm run build:web の後に node tests/browser/workspace-switch-isolation.mjs
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-workspace-switch-isolation-'));
const dataDir = path.join(work, 'data');
const cwd = path.join(work, 'work');
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(cwd);
await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja', botEnablement: { enabled: true, since: 0 } }));

let server, client, browser;
try {
  server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: '', HOME: cwd, USERPROFILE: cwd } });
  const plus = installFakePlusWorkspace(server.plus, { dir: path.join(work, 'plus') });
  const acmeWorkspace = plus.addWorkspace({ name: 'Acme', role: 'owner' });
  client = await open(server);
  const invoke = (op, args) => client.cmd('invoke', { op, args });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('completeSetup', { backend: 'fake', cwd });

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'ja-JP', reducedMotion: 'reduce' });
  // 脇のルーティンの見出しは開いておく（一覧に前のワークスペースのルーティンが残らないかを見る）
  await context.addInitScript(() => { try { localStorage.setItem('pleiad-side-routines-open', '1'); } catch { /* 見出しが畳まれていれば下の確かめで落ちる */ } });
  const errors = [];
  const watch = target => {
    target.setDefaultTimeout(15000);
    target.on('pageerror', error => errors.push(error.message));
    target.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
    return target;
  };
  const page = watch(await context.newPage());
  // 2 つ目の窓は会話の面で開く（同じ端末の窓は覚えた場所を分け合うので、ルーティンのシートを開いた所から始めない）
  const load = async (target, hash = '') => {
    await target.goto(base + hash);
    await target.waitForSelector('html[data-agent-gate=off]');
    await target.locator('#closeOnboarding').click({ timeout: 2000 }).catch(() => {});   // 出ていれば閉じる（出ない版もある）
  };
  await load(page);

  const triggerIs = (target, name) => target.waitForFunction(value =>
    document.querySelector('.side-rail > .workspace-trigger')?.getAttribute('title') === value, name);
  const choose = async (name, target = page) => {
    const menu = target.getByRole('menu', { name: 'ワークスペース' });
    await target.locator('.side-rail > .workspace-trigger').click();
    await menu.waitFor();
    await menu.getByRole('menuitemradio', { name: new RegExp(name) }).click();
    await menu.waitFor({ state: 'hidden' });
    await triggerIs(target, name);
  };
  const face = async which => {
    const id = which === 'channels' ? '#faceChannels' : '#faceChats';
    await page.locator(id).click();
    await page.locator(`${id}[aria-pressed="true"]`).waitFor();
  };
  const goto = async hash => {
    await page.evaluate(next => { location.hash = next; }, hash);
    await page.waitForFunction(next => location.hash === next, hash);
  };
  // 落ちたら、そのときの場所と覚えた場所を添える（どこへ移ったかで原因が分かる）
  const hashIs = hash => page.waitForFunction(next => location.hash === next, hash).catch(async error => {
    const now = await page.evaluate(() => ({ hash: location.hash, view: localStorage.getItem('pleiad-view'), botView: localStorage.getItem('pleiad-bot-view') })).catch(() => null);
    throw new Error(`${error.message}\nwanted ${hash}\nnow ${JSON.stringify(now)}`);
  });
  const botHash = id => `#pleiad/channels/bot/${encodeURIComponent(id)}`;
  const channelHash = (id, threadId) => `#pleiad/channels/channel/${encodeURIComponent(id)}${threadId ? `/${encodeURIComponent(threadId)}` : ''}`;
  const routinesText = () => page.locator('.cs-rt').innerText();
  const routinesAre = (expected, absent) => page.waitForFunction(([want, not]) => {
    const text = document.querySelector('.cs-rt')?.innerText ?? '';
    return text.includes(want) && !text.includes(not);
  }, [expected, absent]);
  const send = async text => {
    await page.locator('#newSession').click();
    await page.locator('#prompt').click();
    await page.keyboard.type(`echo:${text}`);
    await page.keyboard.press('Control+Enter');
    await page.locator('#groups .row').filter({ hasText: text }).first().waitFor();
  };
  // bot・チャンネル・ルーティン・会話は、いま画面で選んでいるワークスペースに作られる
  const seed = async (tag, slug, chats) => {
    for (const text of chats) await send(text);
    const channel = await invoke('channels.create', { name: `${slug}-general` });
    const post = await invoke('channels.post', { channelId: channel.id, text: `${tag}の議題` });
    const reply = await invoke('channels.post', { channelId: channel.id, threadId: post.id, text: `${tag}の返信` });
    const bot = await invoke('bots.create', { name: `${tag}の秘書`, backend: 'fake' });
    const routine = await invoke('routines.create', { name: `${tag}の朝の確認`, prompt: '昨日の会話をまとめる', botId: bot.id,
      channelId: channel.id, trigger: { kind: 'daily', at: '09:00' }, paused: true });
    return { channel, post, reply, bot, routine };
  };

  await page.waitForURL(/#pleiad\/chats/);
  const personal = await seed('個人', 'personal', ['個人: 設計の見直し', '個人: 請求の確認']);
  // 組織の会話は、その組織につないだホストでだけ送れる（Plus の台帳の共有先で決まる）。つなぐ前の送信はサーバーが断る
  await choose('Acme');
  {
    const { sessionId } = await client.cmd('newSession', { backend: 'fake', cwd });
    const refused = await client.runTurn({ sessionId, prompt: 'echo:つなぐ前の送信' }).then(() => null, error => error);
    assert.match(String(refused?.code ?? refused?.message ?? refused), /HOST_NOT_IN_WORKSPACE|組織のワークスペースにつながっていません/);
    await client.cmd('deleteUnsentSession', { sessionId }).catch(() => {});
  }
  await choose('Personal');
  let ownHost = null;
  for (let i = 0; i < 100 && !ownHost; i++) {
    ownHost = Object.values(server.plus.state.hosts).find(host => host.uid === 'user-1') ?? null;
    if (!ownHost) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ownHost, 'この PC が Plus に登録される');
  ownHost.workspaces = [{ tenantId: acmeWorkspace.tenantId, kind: 'organization', name: 'Acme', shared: true }];
  // チームの新しいスレッドには Plus の共有先と、この PC での同意・作業フォルダーが要る。
  await client.cmd('sharedHostPolicySet', { consent: true });
  await client.cmd('sharedHostPolicySet', { tenantId: acmeWorkspace.tenantId, folders: [cwd], secrets: [] });
  await choose('Acme');
  const acme = await seed('Acme', 'acme', ['Acme: 設計レビュー', 'Acme: 採用の面談']);
  const personalTop = channelHash(personal.bot.dmChannelId);
  const acmeTop = channelHash(acme.bot.dmChannelId);
  await choose('Personal');

  // 1. bot の面で個人の bot のページを開いたまま Acme に切り替える: bot の面のまま、Acme の一番上（最初の bot の DM）が開く
  await face('channels');
  await goto(botHash(personal.bot.id));
  await page.waitForFunction(name => document.getElementById('botName')?.value === name, personal.bot.name);
  await choose('Acme');
  await hashIs(acmeTop);
  await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
  await page.locator('#chFeed').waitFor();
  assert.equal(await page.locator('#botView:visible').count(), 0);
  console.log('OK bot page: switching on the bot face keeps the face and opens the first bot DM of the new workspace');

  //    会話の面へ移ってから切り替え、bot の面に戻る: 前のワークスペースの bot を開き直さない（新しい所の一番上）
  await choose('Personal');
  await hashIs(personalTop);
  await goto(botHash(personal.bot.id));
  await page.waitForFunction(name => document.getElementById('botName')?.value === name, personal.bot.name);
  await face('chats');
  await choose('Acme');
  await face('channels');
  await hashIs(acmeTop);
  assert.equal(await page.locator('#botView:visible').count(), 0);
  // 覚えた場所（pleiad-view・pleiad-bot-view）にも前の bot が残らない
  assert.equal(await page.evaluate(id => ['pleiad-view', 'pleiad-bot-view'].some(key => localStorage.getItem(key)?.includes(id)), personal.bot.id), false);
  console.log('OK bot page: switching on the chat face and going back to the bot face does not reopen the previous bot');

  // 2. 個人のチャンネルでスレッドを開いたまま切り替える: チャンネルとスレッドを閉じ、Acme の一番上が開く
  await choose('Personal');
  await hashIs(personalTop);
  await goto(channelHash(personal.channel.id, personal.post.id));
  await page.locator(`#chThread [data-post-id="${personal.reply.id}"]`).waitFor();
  await choose('Acme');
  await hashIs(acmeTop);
  await page.locator('#chFeed').waitFor();
  assert.equal(await page.locator(`[data-post-id="${personal.post.id}"]:visible, [data-post-id="${personal.reply.id}"]:visible`).count(), 0);
  assert.equal(await page.locator('#chThread:visible').count(), 0);
  console.log('OK channel: the previous channel and thread close and the new workspace top opens');

  // 3. ルーティン: 脇の一覧は新しいワークスペースのものだけになる
  await routinesAre('Acmeの朝の確認', '個人の朝の確認');
  //    編集のシートを開いたまま、ほかの窓で切り替える（シートは前に出ているので、この窓からは切り替えの入口を押せない）
  await choose('Personal');
  await hashIs(personalTop);
  await routinesAre('個人の朝の確認', 'Acmeの朝の確認');
  await goto(`#pleiad/channels/routine/${encodeURIComponent(personal.routine.id)}`);
  await page.locator('#routineSheet[open]').waitFor();
  await page.waitForFunction(name => document.getElementById('rsName')?.value === name, personal.routine.name);
  // ほかの窓の切り替えを追いかけるのはデスクトップ版の窓だけ（web/session-list-sync.mjs の desktopHost）。この窓に殻の目印を付ける
  await page.evaluate(() => { window.plyDesktop = { openExternal: () => true }; });
  const other = watch(await context.newPage());
  await load(other, '#pleiad/chats');
  await choose('Acme', other);
  await page.locator('#routineSheet[open]').waitFor({ state: 'detached' });
  await routinesAre('Acmeの朝の確認', '個人の朝の確認');
  await hashIs(acmeTop);
  assert.equal(await page.locator('#routineSheet[open]').count(), 0);
  assert.ok(!(await routinesText()).includes('個人'));
  await other.close();
  console.log('OK routine: a switch from another window closes the routine sheet and reloads the side list');

  // 4. 検索: チャットの面で検索したまま切り替えると、語と結果を消して新しいワークスペースの一覧を全部出す
  await page.reload();
  await page.waitForSelector('html[data-agent-gate=off]');
  await triggerIs(page, 'Acme');
  await choose('Personal');
  await face('chats');
  await page.locator('#q').fill('設計');
  await page.waitForFunction(() => {
    const text = document.getElementById('groups')?.innerText ?? '';
    return text.includes('個人: 設計の見直し') && !text.includes('個人: 請求の確認');
  });
  await choose('Acme');
  await page.waitForFunction(() => {
    const text = document.getElementById('groups')?.innerText ?? '';
    return document.getElementById('q')?.value === '' && text.includes('Acme: 設計レビュー') && text.includes('Acme: 採用の面談') && !text.includes('個人:');
  });
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  console.log('OK search: the query and results are cleared and the new workspace list shows in full');

  // 5. 再読み込み: 開いていた場所（URL・覚えていた場所）が前のワークスペースのものなら、閉じて今のワークスペースの一番上を開く
  //    （いまの窓は Acme なので、個人のチャンネルの URL は読み込み直しで開く。開いたままの窓で URL を替えると、その場で閉じて一番上へ移る）
  await face('channels');
  await page.goto('about:blank');
  await load(page, channelHash(personal.channel.id));
  await triggerIs(page, 'Acme');
  await hashIs(acmeTop);
  await page.locator('#chFeed').waitFor();
  assert.equal(await page.locator(`[data-post-id="${personal.post.id}"]:visible`).count(), 0);
  //    今のワークスペースの場所なら、再読み込みでもそのまま開く
  await goto(channelHash(acme.channel.id));
  await page.locator(`#chFeed [data-post-id="${acme.post.id}"]`).waitFor();
  await page.reload();
  await page.waitForSelector('html[data-agent-gate=off]');
  await page.locator(`#chFeed [data-post-id="${acme.post.id}"]`).waitFor();
  assert.equal(await page.evaluate(() => location.hash), channelHash(acme.channel.id));
  console.log('OK reload: a saved view from the previous workspace is closed, one from the current workspace stays');

  // 5b. 切り替えの途中の画面（web/workspace-switch-gate.mjs）: 押した次のコマから、前のワークスペースのものを 1 コマも見せず、
  //     読み込み中の帯に替える。揃ったら覆いが外れて新しいものが出る。失敗したら元の画面に戻して知らせる
  // beforeClick: メニューを開いた後、選ぶ直前に呼ぶ（開いている間は前のものが見えていてよいので、見張りはここから数える）
  const pick = async (name, beforeClick) => {
    const menu = page.getByRole('menu', { name: 'ワークスペース' });
    await page.locator('.side-rail > .workspace-trigger').click();
    await menu.waitFor();
    await beforeClick?.();
    await menu.getByRole('menuitemradio', { name: new RegExp(name) }).click();
  };
  const holdSelect = async () => {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/workspace-data/selectWorkspace', async route => { await held; await route.continue(); });
    return release;
  };
  // 前のワークスペースの文字が 1 コマでも見えたら記録する（画面の上のどの面も。隠した（visibility）ものは見えない）。
  // 帯に替えている間（html[data-ws-veil]）は、新しいワークスペースのものも含めて、面の字が 1 つでも見えたら記録する（揃う前に一部だけ出さない）
  const watchLeaks = marker => page.evaluate(source => {
    const pattern = new RegExp(source);
    const faces = ['#groups', '#channelsSide', '#chFeed', '#chThread', '#channelsBody', '#channelsPageTitle', '#logFrame', '#conversationTitle'];
    window.plyLeaks = [];
    window.plyLeakFrames = 0;
    window.plyLeakStop = false;
    // 数えるのは、ワークスペースの行を押してから（押す前の、メニューを開いている間は前のものが見えていてよい）
    let counting = false;
    document.addEventListener('click', event => { if (event.target.closest?.('.workspace-options')) counting = true; }, { capture: true, once: true });
    const frame = () => {
      if (counting) window.plyLeakFrames += 1;
      for (const selector of counting ? faces : []) {
        for (const node of document.querySelectorAll(`${selector} *`)) {
          const text = (node.textContent ?? '').trim();
          const veiled = document.documentElement.hasAttribute('data-ws-veil');
          if (node.children.length || !text || (!veiled && !pattern.test(text))) continue;
          const rect = node.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden') window.plyLeaks.push(`${selector}: ${text.slice(0, 40)} (veiled ${veiled}, frame ${window.plyLeakFrames}, switch ${document.querySelector('.side-rail > .workspace-trigger')?.getAttribute('data-switch')})`);
        }
      }
      if (!window.plyLeakStop) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, marker.source);
  const leaks = () => page.evaluate(() => { window.plyLeakStop = true; return { leaks: window.plyLeaks, frames: window.plyLeakFrames }; });

  //    成功: 答えを止めている間も、帯に替わっていて、前の Acme のものは見えない。レールの頭文字は行き先に替わる
  await goto(channelHash(acme.channel.id));
  await page.locator(`#chFeed [data-post-id="${acme.post.id}"]`).waitFor();
  const before = (await page.locator('.side-rail > .workspace-trigger').innerText()).trim();
  const releaseSelect = await holdSelect();
  await pick('Personal', () => watchLeaks(/acme/i));
  await page.waitForFunction(() => document.querySelector('.side-rail > .workspace-trigger')?.getAttribute('data-switch') === 'asking');
  assert.equal(await page.locator('html').getAttribute('data-ws-veil'), 'channels', 'the bot screen is replaced by bands');
  assert.equal(await page.locator('.ws-sw-veil:visible').count(), 2, 'the side list and the right screen are covered by bands');
  assert.ok(await page.locator('.ws-sw-veil:visible .history-line').count() > 0, 'the veil is made of the loading bands');
  assert.equal(await page.locator('.ws-sw-veil').evaluateAll(nodes => nodes.every(node => node.innerText === '')), true, 'no wait text is shown');
  assert.notEqual((await page.locator('.side-rail > .workspace-trigger').innerText()).trim(), before, 'the rail initial is the destination while asking');
  releaseSelect();
  await triggerIs(page, 'Personal');
  await page.unroute('**/workspace-data/selectWorkspace');
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ws-veil') && !document.documentElement.hasAttribute('data-ws-arrive'));
  assert.equal(await page.locator('.ws-sw-veil:visible').count(), 0, 'the bands are gone once everything arrived');
  await hashIs(personalTop);
  const shownAfter = await leaks();
  assert.deepEqual(shownAfter.leaks, [], 'no frame shows the previous workspace while switching');
  assert.ok(shownAfter.frames > 0);
  assert.equal(await page.locator('html').getAttribute('data-ws-veil'), null);
  console.log('OK switching: the previous workspace never shows, the bands cover it and it all arrives at once');

  //    失敗: 帯は外れて元の画面（Acme のチャンネル）に戻り、いつもの知らせが出る。レールの頭文字も元に戻る
  await choose('Acme');
  await goto(channelHash(acme.channel.id));
  await page.locator(`#chFeed [data-post-id="${acme.post.id}"]`).waitFor();
  await page.route('**/workspace-data/selectWorkspace', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'failed' }) }));
  await pick('Personal');
  await page.getByText('ワークスペースを切り替えられませんでした').waitFor();
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ws-veil'));
  assert.equal(await page.locator('.ws-sw-veil:visible').count(), 0, 'the bands are gone after the failure');
  await page.unroute('**/workspace-data/selectWorkspace');
  // 返した 500 は、ブラウザーが画面の記録に出す（この試験が起こした誤りなので、最後の「誤りが無い」の確かめから外す）
  errors.splice(0, errors.length, ...errors.filter(message => !/status of 500/.test(message)));
  await triggerIs(page, 'Acme');
  assert.equal(await page.locator(`#chFeed [data-post-id="${acme.post.id}"]:visible`).count(), 1, 'the original screen is back');
  assert.equal((await page.locator('.side-rail > .workspace-trigger').innerText()).trim(), before);
  console.log('OK switching failure: the original screen comes back and the usual notice shows');

  // 6. スマホ: 通知はどのワークスペースの分も届く。個人を選んだまま Acme のスレッドの通知を押すと、Acme へ切り替えてから開き、
  //    そのまま返信・リアクション・既読ができる（サーバーは人の書き込みでも、選んでいる所の外のチャンネルなら断る）
  await choose('Personal');
  await hashIs(personalTop);
  const refusedText = 'スマホからの返信（切り替える前）';
  await assert.rejects(invoke('channels.post', { channelId: acme.channel.id, threadId: acme.post.id, text: refusedText }), /CHANNEL_NOT_FOUND|見つかりません|not found/i);
  await assert.rejects(invoke('channels.react', { channelId: acme.channel.id, postId: acme.reply.id, emoji: '👍' }), /CHANNEL_NOT_FOUND|見つかりません|not found/i);
  await assert.rejects(invoke('channels.markRead', { channelId: acme.channel.id, threadId: acme.post.id }), /CHANNEL_NOT_FOUND|見つかりません|not found/i);
  const phone = watch(await context.newPage());
  await phone.setViewportSize({ width: 390, height: 844 });
  // スマホのアプリの殻が通知を押したときに呼ぶ口（web/client.mjs の plyRemote.onOpenSession）
  await phone.addInitScript(() => { window.plyRemote = { onOpenSession(callback) { window.openFixtureNotice = callback; } }; });
  await load(phone, '#pleiad/chats');
  await triggerIs(phone, 'Personal');
  // 手で切り替える: 開いていた個人の会話は残らず、引き出しも閉じる。通知で開く前に、スマホ幅の手動の経路を確かめる
  const choosePhone = async name => {
    if (!await phone.evaluate(() => document.documentElement.classList.contains('side-open'))) await phone.locator('#openSidebar').click();
    await choose(name, phone);
    await phone.waitForFunction(() => !document.documentElement.classList.contains('side-open'));
  };
  await phone.locator('#openSidebar').click();
  await phone.locator('#groups .row').filter({ hasText: '個人: 設計の見直し' }).first().click();
  await phone.locator('#log').getByText('個人: 設計の見直し').first().waitFor();
  await choosePhone('Acme');
  await phone.waitForFunction(() => {
    const text = document.getElementById('log')?.innerText ?? '';
    return !text.includes('個人: 設計の見直し');
  });
  await choosePhone('Personal');
  await phone.waitForFunction(() => typeof window.openFixtureNotice === 'function');
  await phone.evaluate(id => window.openFixtureNotice(id), `channel:${acme.channel.id}:${acme.post.id}:${acme.reply.id}`);
  await triggerIs(phone, 'Acme');
  await phone.waitForFunction(next => location.hash === next, channelHash(acme.channel.id, acme.post.id));
  await phone.locator(`#chThread [data-post-id="${acme.reply.id}"]`).waitFor();
  const replyText = 'スマホから通知を開いて返信';
  await phone.locator('#thPrompt').click();
  await phone.keyboard.type(replyText);
  await phone.keyboard.press('Control+Enter');
  await phone.locator('#chThread').getByText(replyText).waitFor();
  // 画面の行は送る前から出る（送信中の印）。サーバーに保存されたことは読み直して確かめる
  let thread;
  for (let i = 0; i < 50; i++) {
    thread = await invoke('channels.read', { channelId: acme.channel.id, threadId: acme.post.id });
    if (thread.posts.some(p => p.text === replyText)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(thread.posts.some(p => p.text === replyText), `the reply from the phone is saved in the Acme thread: ${JSON.stringify(thread.posts.map(p => p.text))}\n${await phone.locator('#chThread').innerText()}`);
  assert.ok(!thread.posts.some(p => p.text === refusedText));
  // リアクション・既読も、同じ選択（ホスト全体の選択。スマホの切り替えで Acme になった）で通る
  await invoke('channels.react', { channelId: acme.channel.id, postId: acme.reply.id, emoji: '👍' });
  await invoke('channels.markRead', { channelId: acme.channel.id, threadId: acme.post.id });
  await phone.close();
  console.log('OK phone: a notice from another workspace switches there first, and the reply, reaction and read mark go through');

  assert.deepEqual(errors, []);
  await context.close();
} catch (error) {
  throw new Error(String(error.stack ?? error).replace(/token=[^\s"')&]+/g, 'token=[test token]'));
} finally {
  client?.close();
  await browser?.close();
  await server?.stop();
  await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
