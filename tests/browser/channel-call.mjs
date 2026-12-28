// 共有ホストに別々のメンバーとして入り、通話と会話を行き来する。
import { createChannelStore } from '../../core/channels/store.mjs';
import { memoryPlaces, seedChannels } from '../lib/places.mjs';
import { POLICY_FILE } from '../../core/remote/shared-host-policy.mjs';
// 共有は、デスクトップの口（plyDesktop.callShare）と getDisplayMedia を試験の中で差し替える（キャンバスの映像）。
// 実行: node tests/browser/channel-call.mjs   （CHANNEL_CALL_SHOTS=<ディレクトリ> で 1280・360 のライトとダーク を撮る。PW_CORE・PW_CHROMIUM で替えられる）
// 本物のサーバー（fake バックエンド・一時のデータ置き場・空きポート）だけと話す。実データには触れない。
import { setupCallReply, startFakeOpenRouter } from '../lib/fake-openrouter.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../lib/server.mjs';
import { startPlusHost, PLUS_ACCOUNT } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const PW = process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core';
const { chromium } = require(PW);
const SHOTS = process.env.CHANNEL_CALL_SHOTS || '';
const L = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/locales/ja/channels.json'), 'utf8')).call;
const WAIT_MS = 20_000;
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`); console.log(`  OK  ${label}`); };

function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return path.join(base, dirs[0], 'chrome-headless-shell-win64/chrome-headless-shell.exe');
}

/** どの窓にも入れる差し込み: RTCPeerConnection を数える・デスクトップの共有の口とキャンバスの画面 */
function initScript() {
  const pcs = [];
  const Orig = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Orig { constructor(...a) { super(...a); pcs.push(this); } };
  window.__pcs = pcs;
  window.__armed = [];
  window.plyDesktop = Object.freeze({
    callShare: Object.freeze({
      sources: async () => [
        { id: 'screen:1:0', name: '画面 1', kind: 'screen', thumbnail: '' },
        { id: 'window:42:0', name: '設計メモ', kind: 'window', thumbnail: '' },
      ],
      arm: async (id) => { window.__armed.push(id); return true; },
    }),
  });
  const md = navigator.mediaDevices;
  md.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280; canvas.height = 720;
    const g = canvas.getContext('2d');
    let n = 0;
    const draw = () => { g.fillStyle = `hsl(${(n++ * 7) % 360} 60% 50%)`; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#fff'; g.font = '64px sans-serif'; g.fillText(`share ${n}`, 80, 160); };
    draw();
    setInterval(draw, 200);
    return canvas.captureStream(5);
  };
  // bot の追加前後を区別するため、明示的に話すまでマイクを無音にする。
  const gum = md.getUserMedia.bind(md);
  md.getUserMedia = async (c = {}) => {
    if (!c.audio) return gum(c);
    const stream = c.video ? await gum({ video: c.video }) : new MediaStream();
    const ac = new AudioContext();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    const out = ac.createMediaStreamDestination();
    osc.frequency.value = 330;
    gain.gain.value = 0;
    window.speak = () => {
      gain.gain.setValueAtTime(0.5, ac.currentTime);
      gain.gain.setValueAtTime(0, ac.currentTime + 1.4);
    };
    osc.connect(gain).connect(out);
    osc.start();
    stream.addTrack(out.stream.getAudioTracks()[0]);
    return stream;
  };
}

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-channel-call-')));
const api = await startFakeOpenRouter();
const reply = path.join(scratch, 'speech.txt');
fs.writeFileSync(reply, '確認をお願いします');
let server = null, admin = null, browser = null;
const pageErrors = [];
try {
  const tenant = '07e2684e-5f8e-4a90-831a-2f63cc0d9823';
  const dataDir = path.join(scratch, 'data');
  const store = () => createChannelStore({ dir: path.join(dataDir, 'channels'), places: memoryPlaces() });
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, POLICY_FILE), JSON.stringify({ v: 1, consent: { at: new Date().toISOString() },
    workspaces: { [tenant]: { folders: [scratch], secrets: [] } } }));
  const channel = 'c_000000000aaaaaa', other = 'c_000000000bbbbbb', dm = 'c_000000000cccccc';
  for (const [id, name] of [[channel, 'design'], [other, 'random'], [dm, 'DM']]) {
    const people = ['alice', 'bob', 'carol'].slice(0, id === dm ? 2 : 3).map(uid => ({ uid, addedBy: null, addedAt: Date.now() }));
    await seedChannels(dataDir, [{ id, name, kind: id === dm ? 'direct' : 'channel', workspaceId: tenant, people, createdAt: Date.now() }]);
  }
  // 組織の物は、ホストの持ち主が Plus でその組織に入っている時だけ開く。持ち主は組織の席だけの人（個人の分はこの PC のまま）。
  // メンバーの画面も持ち主のトークンの URL で開くので、ワークスペースの一覧（HTTP）は持ち主の物。実際の Plus と同じく本人の個人を持たせる
  server = await startPlusHost({ account: { ...PLUS_ACCOUNT, status: 'free' },
    plusOptions: { tenants: [{ id: '3f0c2a54-9a0e-4d0b-9a44-5e0d3c7b1a11', kind: 'personal', name: 'owner', role: 'owner', own: true },
      { id: tenant, kind: 'organization', name: 'team', role: 'member', own: false }] },
    env: { PLUS_SERVER_ENTRY: pathToFileURL(path.join(ROOT, 'tests/lib/call-members.mjs')).href, TEST_TENANT: tenant, PLEIAD_VOICE_API: api.url, PLEIAD_OPENROUTER_API: api.url, PLEIAD_STT_REPLY_FILE: reply, PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' }, dataDir, timeoutMs: 60_000 });
  admin = await open({ port: server.port, token: server.token });
  await admin.cmd('authLogin', { backend: 'fake' }).catch(() => {});
  await admin.cmd('completeSetup', { backend: 'fake' });
  const invoke = (op, args) => admin.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const url = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  const feedHash = (id) => `#pleiad/channels/channel/${encodeURIComponent(id)}`;

  browser = await chromium.launch({ executablePath: chromiumPath(), args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  async function person(name, { hash = feedHash(channel) } = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'ja-JP', permissions: ['microphone', 'camera'] });
    await context.addInitScript(initScript);
    if (name) await context.addCookies([{ url, name: 'member', value: name }]);
    const page = await context.newPage();
    page.setDefaultTimeout(WAIT_MS);
    page.on('pageerror', (e) => pageErrors.push(`${name}: ${e.message}`));
    await page.goto(url + hash);
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
    await page.locator(hash.startsWith('#pleiad/pages/') ? '.nt-src' : '#chFeed').waitFor();
    return { name, page, context };
  }
  const live = (p) => p.page.evaluate(() => window.__pcs.filter((pc) => pc.connectionState === 'connected').length);
  // 撮る前に、終わりのある動き（窓の出入り・脇の畳み）が終わるのを待つ（オーロラ・話す輪のような終わらない動きは待たない）
  const settle = (p) => p.page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => null))));
  const shot = async (p, file) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await settle(p); await p.page.screenshot({ path: path.join(SHOTS, file) }); } };

  // 発信者、別の会話を開く受信者、いったん断ってから入る人。
  const card = p => p.page.locator('.cv-win');
  const A = await person('alice');
  // 会話だけを使えるメンバーは bot 一覧を読めなくても、チャンネルと DM を選べる。
  const groups = A.page.locator('#groups');
  for (const name of ['design', 'random', 'bob']) await groups.getByText(name, { exact: true }).waitFor();
  check(true, '組織メンバーの左の一覧に開いているチャンネルと DM が並ぶ');
  const B = await person('bob', { hash: feedHash(other) });
  const C = await person('carol');
  const start = async (p, header = '.ch-top') => {
    await p.page.locator(header).getByRole('button', { name: L.start, exact: true }).click();
    await card(p).waitFor();
  };
  async function shots(p, state) {
    if (!SHOTS) return;
    const collapse = ['window', 'ringing-out', 'window-share', 'bot-dm', 'window-bot'].includes(state);
    for (const width of [1280, 360]) {
      await p.page.setViewportSize({ width, height: 800 });
      if (collapse && width === 360) await p.page.locator('.cv-pn-h button.cv-ib').click();
      for (const theme of ['light', 'dark']) {
        await p.page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
        await shot(p, `${state}-${width}-${theme}.png`);
      }
    }
    await p.page.setViewportSize({ width: 1280, height: 800 });
    if (collapse && !await p.page.locator('.cv-pn-h').isVisible()) await button(p, L.v2.tab.transcript).click();
  }
  const button = (p, name) => card(p).getByRole('button', { name, exact: true });
  const leave = async p => {
    await card(p).locator('.cv-leave').click();
    await card(p).waitFor({ state: 'detached' });
  };
  async function chat(p, text, state) {
    await button(p, L.v2.tab.chat).click();
    await card(p).locator('.cv-cmp-in').fill(text);
    await card(p).locator('.cv-send').click();
    await card(p).locator('.cv-cmsgs').getByText(text, { exact: true }).first().waitFor();
    if (state) await shots(p, state);
  }
  async function history(id, text, kind, threadId) {
    const posts = (await store().snapshot(id)).filter(p => p.author.kind !== 'bot');
    const expected = kind === 'thread' ? 2 : 1;
    check(posts.length === expected * 3 && posts.filter(p => p.notice?.kind === 'callStarted').length === expected
      && posts.filter(p => p.notice?.kind === 'callEnded').length === expected, kind + ' 通話ごとに開始・終了・手書きだけ');
    const start = posts.findLast(p => p.notice?.kind === 'callStarted');
    const end = posts.filter(p => p.notice?.call === start?.notice.call && p.notice?.kind === 'callEnded');
    const message = posts.find(p => p.text === text);

    check(start?.notice.room.kind === kind && end.length === 1 && end[0].notice.startId === start.id, kind + ' 開始と終了');
    check(message && (message.threadId ?? null) === (kind === 'channel' ? start.id : threadId ?? null), kind + ' のチャットの行き先');
    if (id === dm) check(!start.mentions?.length && !end[0].mentions?.length, '開始と終了で相手にメンションしない');
    return start.notice.call;
  }
  await start(A);
  await B.page.locator('.cv-inc').waitFor();
  await shots(A, 'ringing-out');
  await shots(B, 'incoming-app');
  await B.page.locator('.cv-inc .cv-pri').click();
  await card(B).waitFor();
  await C.page.locator('.cv-inc .cv-pill:not(.cv-pri)').click();
  await shots(C, 'lines-live');
  await C.page.locator('.ch-top').getByRole('button', { name: L.join }).click();
  await A.page.waitForFunction(() => window.__pcs.filter(pc => pc.connectionState === 'connected').length === 2);
  await shots(A, 'window');
  await button(A, L.v2.tab.people).click();
  await shots(A, 'window-people');
  await chat(A, '設計を確認', 'window-chat');
  await button(A, L.v2.tab.transcript).click();
  await card(A).getByRole('button', { name: L.cameraOn }).click();
  await card(A).getByRole('button', { name: L.cameraOff }).waitFor();
  await A.page.locator('.cv-tile[data-self] video').waitFor();
  check(true, '自分のカメラを表示する');
  await shot(A, 'channel-call-1280-camera.png');
  await card(A).getByRole('button', { name: L.share, exact: true }).click();
  const pick = A.page.locator('.chc-pick');
  await pick.waitFor();
  await pick.locator('.chc-src').first().waitFor();
  await shot(A, 'channel-call-1280-picker.png');
  check(await pick.getByRole('button', { name: L.shareGo }).isDisabled(), '画面選び: 選ぶまで「共有する」は押せない');
  await pick.locator('.chc-src').first().click();
  await pick.getByRole('button', { name: L.shareGo }).click();
  check(JSON.stringify(await A.page.evaluate(() => window.__armed)) === '["screen:1:0"]', '選んだ画面だけを構えて共有する（arm）');
  await A.page.waitForFunction(() => { const v = document.querySelector('.cv-stage .cv-shr video'); return Boolean(v && v.videoWidth > 0); }, null, { timeout: WAIT_MS });

  await B.page.waitForFunction(() => document.querySelector('.cv-shr video')?.videoWidth > 0);
  await shots(A, 'window-share');
  await A.page.setViewportSize({ width: 360, height: 800 });
  await settle(A);
  check(await A.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '共有中の幅360で横にはみ出さない');
  await A.page.setViewportSize({ width: 1280, height: 800 });
  await button(A, L.stopShare).click();
  await button(A, L.v2.control.minimize).click();
  await A.page.locator('.cv-mini').waitFor();
  await shots(A, 'mini');
  await A.page.locator('.cv-mini-h button').click();
  await button(A, L.v2.control.close).click();
  await A.page.locator('.cv-ccard').waitFor();
  await shots(A, 'callbar');
  check(await live(A) === 2 && await card(A).count() === 0, '窓を閉じても2人と接続中');
  await A.page.locator('.cv-ccard').getByRole('button', { name: L.v2.control.restore }).click();
  for (const p of [C, B, A]) await leave(p);
  await A.page.locator('.conversation-call:not([data-live])').waitFor();
  check(await A.page.locator('.cv-ccard').count() === 0, '退出すると継続のカードが消える');
  await shots(A, 'lines');
  await history(channel, '設計を確認', 'channel');
  const root = (await store().snapshot(channel))[0].id;
  await A.page.evaluate(hash => { location.hash = hash; }, feedHash(channel) + '/' + root);
  await start(A, '#chThread');
  await chat(A, '返信を確認');
  await leave(A);
  await A.page.locator('#chThread').getByText(L.history.ended.split('{{')[0]).nth(1).waitFor();
  check(await A.page.locator('#chThread .post-name').first().innerText() === 'メンバー', '通話の根にも投稿と同じ代わりの名前');
  await shots(A, 'thread');
  await history(channel, '返信を確認', 'thread', root);
  await A.page.evaluate(hash => { location.hash = hash; }, feedHash(dm));
  await A.page.locator('.ch-top').filter({ hasText: 'bob' }).waitFor();
  // 移動中の見出しにブラウザーが横スクロールするのを避ける。
  await settle(A);
  await start(A);
  await B.page.locator('.cv-inc .cv-pri').click();
  await chat(A, '二人で確認');
  await leave(B);
  await leave(A);
  // DM もチャンネルと同じ: 開始の行が流れに残り、終了とチャットはそのスレッドに入る
  await A.page.locator('#chFeed .conversation-call:not([data-live])').waitFor({ timeout: WAIT_MS });
  await shots(A, 'lines-dm');
  const humanId = await history(dm, '二人で確認', 'channel');
  if (SHOTS) {
    // 実際の着信の期限を待つ撮影だけ、通常の試験とは分ける。
    const ringTimeout = 40_000;
    await start(A);
    await B.page.locator('.cv-inc').waitFor();
    await B.page.locator('.cv-inc').waitFor({ state: 'detached', timeout: ringTimeout });
    await leave(A);
    await B.page.evaluate(hash => { location.hash = hash; }, feedHash(dm));
    const back = B.page.getByRole('button', { name: L.history.back, exact: true });
    await back.waitFor();
    check((await back.locator('..').innerText()).startsWith(L.history.missed.replace('{{name}}', 'メンバー')), '発信者名がない場合も不在着信の文が自然');
    await shots(B, 'lines-missed');
    await back.click();
    await A.page.locator('.cv-inc').waitFor();
    await leave(B);
  }

  // 共有ホストから参加者本人の PC へ、画面の同期と同じ形で記録を写す。
  const member = await open({ port: server.port, token: server.token, headers: { cookie: 'member=alice' } });
  try {
    const read = (op, args) => member.cmd('invoke', { op, args: { version: 6, ...args } });
    const { calls } = await read('call.ended', { since: 0 });
    const call = calls.find(c => c.callId === humanId);
    const tx = await read('call.transcript', { callId: humanId, offset: 0, limit: 10 });
    const saved = await invoke('callPages.save', { hostId: 'ownhostownhostownhoqgp5zic', call, selfId: tx.selfId,
      selfName: 'alice', posts: tx.posts, offset: 0, complete: true, dm: true });
    check(Boolean(saved.pageId), '人との通話を保存できる');
    const reader = await person('', { hash: '#pleiad/pages/' + saved.pageId });
    const source = reader.page.locator('.nt-src');
    check(call.channelName === 'メンバー' && (await source.innerText()).trim() === 'メンバー'
      && (await source.getAttribute('aria-label')).includes('メンバー'), '名前のない相手の記録に利用者 ID を出さない');
    await shots(reader, 'record-human');
    await reader.context.close();
  } finally { member.close(); }
  await setupCallReply(admin);
  const recap = '通話のまとめです。';
  const owl = await invoke('bots.create', { name: 'Owl', backend: 'fake', persona: 'echo:了解です' });
  const local = await invoke('channels.create', { name: 'standup', members: [owl.id] });
  const owner = await person('', { hash: feedHash(local.id) });
  await start(owner);
  await button(owner, L.v2.control.close).click();
  await owner.page.evaluate(hash => { location.hash = hash; }, feedHash(owl.dmChannelId));
  await owner.page.locator('.ch-top').filter({ hasText: 'Owl' }).waitFor();
  const mark = owner.page.locator('.chc-mark');
  await mark.waitFor({ timeout: WAIT_MS });
  check((await mark.innerText()).trim() === '1', '別の会話の脇に参加者数が出る');
  await owner.page.locator('.cv-ccard').getByRole('button', { name: L.v2.control.restore }).click();
  const pickBot = async label => {
    await button(owner, L.v2.bot.title).click();
    await owner.page.locator('.cv-pop').getByRole('button', { name: label, exact: true }).click();
    await owner.page.keyboard.press('Escape');
  };
  const inviteBot = card(owner).locator('.cv-stage').getByRole('button', { name: L.v2.people.call });
  await inviteBot.click();
  const tile = card(owner).locator('.cv-stage [data-kind="bot"]');
  await tile.waitFor();
  await card(owner).locator('.cv-txr:not([data-partial]) .cv-txt').first().filter({ hasText: owl.name }).waitFor({ timeout: WAIT_MS });
  await owner.page.evaluate(() => window.speak());
  await card(owner).locator('.cv-txr:not([data-partial]) .cv-txt').filter({ hasText: '了解です' }).waitFor({ timeout: WAIT_MS });
  await shots(owner, 'window-bot');
  if (SHOTS) {
    await button(owner, L.v2.bot.title).click();
    await shots(owner, 'parts');
    await owner.page.keyboard.press('Escape');
  }
  await pickBot(L.v2.bot.remove);
  await inviteBot.waitFor();
  fs.writeFileSync(reply, 'Owl 次の確認をお願いします');
  await owner.page.evaluate(() => window.speak());
  await card(owner).locator('.cv-txr:not([data-partial]) .cv-txt').filter({ hasText: '次の確認' }).waitFor();
  await leave(owner);
  await owner.page.evaluate(hash => { location.hash = hash; }, feedHash(local.id));
  await owner.page.getByText(L.history.record, { exact: true }).waitFor({ timeout: WAIT_MS });
  await shots(owner, 'lines-record');
  const [startPost] = await store().snapshot(local.id);
  await owner.page.evaluate(hash => { location.hash = hash; }, feedHash(local.id) + '/' + startPost.id);
  await owner.page.locator('#chThread').getByText(recap, { exact: true }).waitFor({ timeout: WAIT_MS });
  const localPosts = await store().snapshot(local.id);
  check(localPosts.length === 3 && localPosts[1].notice?.kind === 'callEnded'
    && localPosts[2].author.kind === 'system' && localPosts[2].text === recap && localPosts[2].threadId === startPost.id,
  '開始と終了のほかは開始スレッドに通話のまとめが一度だけ届く');
  const tx = await invoke('call.transcript', { version: 6, callId: localPosts[0].notice.call, offset: 0, limit: 10 });
  const [hello, question, answer, after] = tx.posts;
  check(tx.posts.length === 4
    && hello.author.kind === 'bot' && hello.text.includes(owl.name)
    && question.author.kind === 'person' && answer.author.kind === 'bot' && answer.text.includes('了解です')
    && after.author.kind === 'person' && after.text.includes('次の確認'),
  '挨拶と返事が一度ずつあり、解除後の発言には返事がなく、書き起こしは投稿にしない');
  await owner.page.evaluate(hash => { location.hash = hash; }, feedHash(owl.dmChannelId));
  await owner.page.locator('.ch-top').filter({ hasText: 'Owl' }).waitFor();
  await start(owner);
  await card(owner).locator('.cv-stage [data-kind="bot"]').waitFor();
  await shots(owner, 'bot-dm');
  await chat(owner, '予定を確認');
  await leave(owner);
  await owner.page.locator('#chFeed').getByText(L.history.record, { exact: true }).waitFor();
  const callId = await history(owl.dmChannelId, '予定を確認', 'channel');
  await owner.page.locator('#chFeed').getByText(L.history.record, { exact: true }).click();
  await owner.page.locator('.nt-src').waitFor();
  const { pages } = await invoke('callPages.info', { callIds: [callId] });
  check(pages.length === 1 && pages[0].pageId, '本人のPCに記録が1ページ');
  check((await owner.page.locator('.nt-src').innerText()).trim() === 'Owl', 'bot との記録は bot の名前');
  await shots(owner, 'record');
  await owner.page.locator('.nt-src').click();
  await owner.page.locator('#chFeed').waitFor();
  check(owner.page.url().includes(owl.dmChannelId), '記録から元のDMに戻る');
  check(pageErrors.length === 0, 'ページの例外が無い', pageErrors);
} catch (error) {
  console.error('FAILED:', error.stack);
  if (pageErrors.length) console.error('pageerrors:', pageErrors);
  process.exitCode = 1;
} finally {
  try { admin?.close(); } catch { /* 閉じ済み */ }
  try { await browser?.close(); } catch { /* 閉じ済み */ }
  try { await server?.stop(); } catch { /* 止め済み */ }
  await api.close();
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
