// npm run build:web && node tests/browser/bot-thread-cwd.mjs
import { cleanupTestData } from '../lib/test-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startServer, waitForTestHolders } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { routeSecondHost } from '../lib/second-host.mjs';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-bot-thread-cwd-'));
let host, client, browser;

async function until(read, label) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await read();
    if (result) return result;
    await delay(100);
  }
  throw Error(`Timed out: ${label}`);
}

try {
  const registered = await fs.mkdir(path.join(scratch, 'registered'), { recursive: true }).then(fs.realpath);
  const selected = await fs.mkdir(path.join(registered, 'project'), { recursive: true }).then(fs.realpath);
  const fallback = await fs.mkdir(path.join(scratch, 'restricted'), { recursive: true }).then(fs.realpath);
  const internalLog = path.join(scratch, 'internal.jsonl');
  host = await startServer({ dataDir: path.join(scratch, 'data'), env: {
    PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja',
    PLEIAD_RUNTIME_ROOT: path.join(scratch, 'runtime'), FAKE_THREAD_CWD: selected, FAKE_INTERNAL_LOG: internalLog,
  } });
  client = await open({ port: host.port, token: host.token });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('completeSetup', { backend: 'fake', cwd: fallback });
  await client.cmd('onboardingSeen');
  const call = (op, args) => client.cmd('invoke', { op, args });
  await call('settings.set', { key: 'botEnabled', value: true });
  const create = async (name, cwd) => {
    const bot = await call('bots.create', { name, backend: 'fake' });
    await call('bots.update', { botId: bot.id, folders: [{ path: cwd, access: 'rw' }] });
    return bot;
  };
  const owl = await create('Owl', registered);
  const lynx = await create('Lynx', registered);
  const fox = await create('Fox', fallback);
  const owlMemory = 'The release notes live in the project folder.';
  const lynxMemory = 'The release announcement is shared on Mondays.';
  await call('memory.write', { layer: owl.id, text: owlMemory });
  await call('memory.write', { layer: lynx.id, text: lynxMemory });
  const channel = await call('channels.create', { name: 'projects', members: [owl.id, lynx.id, fox.id] });
  const post = (text, extra) => call('channels.post', { channelId: channel.id, text, ...extra });
  const read = (threadId, channelId = channel.id) => call('channels.read', { channelId, threadId });
  const sessions = async (threadId) => (await client.cmd('listSessions')).filter(row => row.bot?.threadId === threadId);
  const calls = async () => (await fs.readFile(internalLog, 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.kind === 'threadCwd');
  const finished = async (threadId, count, channelId) => until(async () => {
    const page = await read(threadId, channelId);
    return page.posts.filter(row => row.state === 'done' && row.turn).length >= count && page;
  }, `bot replies in ${threadId}`);

  const root = await post('@Owl echo:first request');
  let page = await finished(root.id, 1);
  assert.equal(page.threads[0].initialCwd, selected);
  assert.equal(page.posts.filter(row => row.notice?.kind === 'initialCwd').length, 1);
  assert.equal(page.posts.filter(row => row.turn?.botId === owl.id).length, 1);
  const owlSession = (await sessions(root.id))[0];
  assert.equal(owlSession.cwd, selected);
  assert.deepEqual((await call('sessions.childHosts', { sessionId: owlSession.id })).hosts, [], 'a new bot thread conversation started by a human post begins with 0 child hosts');
  const history = (await client.cmd('loadSession', { sessionId: owlSession.id })).messages;
  assert.equal(history.filter(row => row.kind === 'channelEvent' && row.postId === root.id && !row.snapshot).length, 1);

  await post('@Lynx echo:joined later', { threadId: root.id });
  await finished(root.id, 2);
  assert.equal((await sessions(root.id)).find(row => row.bot.botId === lynx.id).cwd, selected);
  assert.equal((await calls()).length, 1);

  const both = await post('@Owl @Lynx echo:check release together');
  page = await finished(both.id, 2);
  assert.deepEqual((await sessions(both.id)).map(row => row.cwd), [selected, selected]);
  assert.equal(page.posts.filter(row => row.notice?.kind === 'initialCwd').length, 1);
  const firstTwoCalls = await calls();
  assert.equal(firstTwoCalls.length, 2);
  assert.deepEqual(JSON.parse(firstTwoCalls[1].prompt.split('\n').at(-1)).memories, [owlMemory]);

  const group = await call('channels.create', { name: 'group-lookup', members: [owl.id, lynx.id] });
  const groupText = '@everyone echo:call two bots';
  const { botIds } = await call('channels.wakePreview', { channelId: group.id, text: groupText });
  assert.equal(botIds.length, 2);
  const grouped = await post(groupText, { channelId: group.id, confirmedWake: botIds });
  await finished(grouped.id, 2, group.id);
  assert.deepEqual((await sessions(grouped.id)).map(row => row.cwd), [selected, selected]);
  const hereText = '@here echo:call participants again';
  const { botIds: participants } = await call('channels.wakePreview', { channelId: group.id, threadId: grouped.id, text: hereText });
  assert.equal(participants.length, 2);
  await post(hereText, { channelId: group.id, threadId: grouped.id, confirmedWake: participants });
  await finished(grouped.id, 4, group.id);
  assert.equal((await calls()).length, 3);

  const shared = await post('two posts arrive before the thread has a bot');
  await Promise.all([
    post('@Owl echo:first parallel request', { threadId: shared.id }),
    post('@Lynx echo:second parallel request', { threadId: shared.id }),
  ]);
  await finished(shared.id, 2);
  assert.deepEqual((await sessions(shared.id)).map(row => row.cwd), [selected, selected]);
  assert.equal((await calls()).length, 4);

  const explicit = await call('channels.create', { name: 'fixed-folder', cwd: fallback, members: [fox.id] });
  const fixed = await post('@Fox echo:fixed folder', { channelId: explicit.id });
  page = await finished(fixed.id, 1, explicit.id);
  assert.equal((await sessions(fixed.id))[0].cwd, fallback);
  assert.equal(page.posts.some(row => row.notice?.kind === 'initialCwd'), false);
  assert.equal((await calls()).length, 4);

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const tab = await browser.newPage({ locale: 'ja-JP' });
  await tab.goto(`http://127.0.0.1:${host.port}/?token=${host.token}`);
  await tab.locator('html[data-agent-gate="off"]').waitFor();
  const show = threadId => tab.evaluate(([channelId, thread]) => {
    location.hash = `#pleiad/channels/channel/${encodeURIComponent(channelId)}/${encodeURIComponent(thread)}`;
  }, [channel.id, threadId]);
  await show(root.id);
  const trace = tab.locator('#chThread .th-sys-trace').filter({ hasText: selected });
  // 起動の直後に変えた hash を拾い損ねることがある（このテストの前からある取りこぼし）。開き直して 3 回まで
  for (let attempt = 0; attempt < 3 && !await trace.waitFor({ timeout: 10000 }).then(() => true, () => false); attempt++) {
    await tab.reload();
    await tab.locator('html[data-agent-gate="off"]').waitFor();
    await show(root.id);
  }
  await trace.waitFor();
  assert.equal(await trace.count(), 1);

  const pending = await post('@Fox @Owl echo:wait for permission');
  await finished(pending.id, 1);
  assert.deepEqual((await sessions(pending.id)).map(row => row.bot.botId), [owl.id]);
  await show(pending.id);
  const card = tab.locator('#chThread .th-perms .mw').filter({ hasText: selected });
  await card.waitFor();
  await card.getByRole('button', { name: '拒否', exact: true }).click();
  await finished(pending.id, 2);
  assert.equal((await sessions(pending.id)).find(row => row.bot.botId === fox.id).cwd, fallback);
  assert.equal((await calls()).length, 5);

  const permitted = await post('@Fox echo:allow this folder');
  assert.deepEqual(await sessions(permitted.id), []);
  await show(permitted.id);
  await card.getByRole('button', { name: '許可', exact: true }).click();
  await finished(permitted.id, 1);
  assert.equal((await sessions(permitted.id))[0].cwd, selected);
  assert.equal((await calls()).length, 6);

  // ---- 入力欄で選んだフォルダー（channels.setThreadPlace）。AI の推測より先に使われ、許されないものは保存も使いもしない
  const place = (threadId, botId, extra) => call('channels.setThreadPlace', { channelId: channel.id, threadId, botId, ...extra });
  const chosenDir = await fs.mkdir(path.join(registered, 'chosen'), { recursive: true }).then(fs.realpath);
  const otherDir = await fs.mkdir(path.join(registered, 'other'), { recursive: true }).then(fs.realpath);
  const outsideDir = await fs.mkdir(path.join(scratch, 'outside'), { recursive: true }).then(fs.realpath);
  const escape = path.join(registered, 'escape');
  await fs.symlink(outsideDir, escape, 'junction');
  const plain = await fs.writeFile(path.join(registered, 'file.txt'), 'x').then(() => path.join(registered, 'file.txt'));

  const early = await post('a thread nobody has answered in yet');
  assert.deepEqual(await sessions(early.id), []);
  // 会話がまだ無いうちに保存できる。許されないもの（触れてよいフォルダーの外・junction で外へ出るもの・フォルダーでないもの・相対パス）は断られ、何も保存されない
  for (const bad of [outsideDir, escape, path.join(escape, 'inner'), plain, 'relative/dir', path.join(registered, 'missing')]) {
    await assert.rejects(place(early.id, owl.id, { cwd: bad }), undefined, `refused: ${bad}`);
  }
  assert.equal((await read(early.id)).threads[0].placeChoice, undefined);
  const saved = await place(early.id, owl.id, { cwd: chosenDir, childHosts: [] });
  assert.deepEqual([saved.cwd, saved.childHosts, saved.sessionId], [chosenDir, [], null]);
  assert.deepEqual((await read(early.id)).threads[0].placeChoice, { [owl.id]: { cwd: chosenDir, childHosts: [] } });
  // 人だけ・bot とフォルダーを持たない場所の取り違えは断る
  await assert.rejects(place(early.id, 'no-such-bot', { cwd: chosenDir }));
  await assert.rejects(place(early.id, fox.id, { cwd: chosenDir }), undefined, 'Fox may not work in the folder Owl chose');

  await post('@Owl echo:use the folder I chose', { threadId: early.id });
  page = await finished(early.id, 1);
  const earlySession = (await sessions(early.id))[0];
  assert.equal(earlySession.cwd, chosenDir);
  assert.equal(page.posts.some(row => row.notice?.kind === 'initialCwd'), false);
  assert.equal((await calls()).length, 6, 'the chosen folder replaces the AI guess');
  assert.deepEqual((await call('sessions.childHosts', { sessionId: earlySession.id })).hosts, [], 'child hosts chosen before the conversation carry over to it');

  // 会話があるときに選び直すと、次のターンのフォルダーになる。「子にも許可」もその会話へすぐ効く
  const moved = await place(early.id, owl.id, { cwd: otherDir, childHosts: ['somewhere'] });
  assert.deepEqual([moved.cwd, moved.sessionId], [otherDir, earlySession.id]);
  assert.deepEqual((await call('sessions.childHosts', { sessionId: earlySession.id })).hosts, ['somewhere']);
  await post('@Owl echo:next turn', { threadId: early.id });
  await finished(early.id, 2);
  assert.equal((await sessions(early.id))[0].cwd, otherDir);
  assert.equal((await calls()).length, 6);
  await place(early.id, owl.id, { cwd: null, childHosts: null });
  assert.equal((await read(early.id)).threads[0].placeChoice, undefined);

  // 入力欄の作業場所のボタンから選ぶと、同じ保存になる（押せるのに効かない部品にしない）
  await tab.reload();
  await tab.locator('html[data-agent-gate="off"]').waitFor();
  await show(early.id);
  const chip =tab.locator('[id$="CwdChip"]:visible').first();
  await chip.waitFor();
  // 選べるのは bot の触れてよいフォルダー（登録したもの）。その中のサブフォルダーは op で選ぶ。開いている間に面が描き直されると押しが外れることがあるので、開き直して押す
  await tab.locator('[id$="CwdChip"]:visible').filter({ hasText: 'other' }).waitFor();   // 会話の今のフォルダーが届いてから選ぶ（届く前は bot の先頭のフォルダーが出る）
  const option = tab.locator('[role="listbox"] [role="option"]').filter({ hasText: 'registered' }).first();
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!await option.isVisible()) await chip.click();
    await option.click({ timeout: 5000 }).catch(() => {});
    await delay(1500);
    if ((await read(early.id)).threads[0].placeChoice?.[owl.id]?.cwd === registered) break;
  }
  await until(async () => (await read(early.id)).threads[0].placeChoice?.[owl.id]?.cwd === registered, 'the folder picked in the composer is saved');
  await tab.locator('[id$="CwdChip"]:visible').filter({ hasText: 'registered' }).waitFor();
  await place(early.id, owl.id, { cwd: null });

  // 手元 1 台では、子への制限が未設定でもホストの行を出さない
  await call('sessions.setChildHosts', { sessionId: earlySession.id, hosts: null });
  await chip.click();
  await option.waitFor();
  await tab.locator('#thCwdPop .host-picker').waitFor({ state: 'detached' });
  await tab.keyboard.press('Escape');

  // U-3-3b B: 画面での「子にも許可」表示（0 台の会話は「子への制限なし」を出さず、一覧未設定 null の会話はチャットと同じ「子への制限なし」を出す）。行は 2 台目がある画面で出る
  // スレッドを開くと一覧の取得が始まるので、読み直す前に 0 台にしておく。
  await call('sessions.setChildHosts', { sessionId: earlySession.id, hosts: [] });
  const waitForSecondHost = await routeSecondHost(tab);
  await tab.reload();
  await waitForSecondHost();
  await tab.locator('html[data-agent-gate="off"]').waitFor();
  await show(early.id);
  await chip.waitFor();
  await chip.click();
  const hostSummary = tab.locator('#thCwdPop .host-picker-summary');
  await hostSummary.waitFor();
  await until(async () => !(await hostSummary.textContent())?.includes('読み込み中'), 'child hosts loaded for 0-host session');
  assert.equal((await hostSummary.textContent())?.includes('子への制限なし'), false, '0-host bot session does not show unrestricted label');
  await tab.keyboard.press('Escape');
  await call('sessions.setChildHosts', { sessionId: earlySession.id, hosts: null });
  await chip.click();
  await hostSummary.filter({ hasText: '子への制限なし' }).waitFor();
  await hostSummary.click();
  await tab.locator('#thCwdPop .host-picker-note').filter({ hasText: '一覧が未設定のため' }).waitFor();
  await tab.keyboard.press('Escape');
  await tab.keyboard.press('Escape');

  // U-3-3b A: 会話があるスレッドでフォルダー X を選ぶ → bot のフォルダーから X を外す → 次のターンは X で動かず、予約は打ち消されて今のフォルダーのまま
  const removableDir = await fs.mkdir(path.join(scratch, 'removable'), { recursive: true }).then(fs.realpath);
  await call('bots.update', { botId: owl.id, folders: [{ path: registered, access: 'rw' }, { path: removableDir, access: 'rw' }] });
  await place(early.id, owl.id, { cwd: removableDir });
  assert.equal((await sessions(early.id))[0].nextSettings?.cwd, removableDir, 'folder X is reserved for the next turn');
  await call('bots.update', { botId: owl.id, folders: [{ path: registered, access: 'rw' }] });
  await post('@Owl echo:after folder X removed', { threadId: early.id });
  await finished(early.id, 3);
  const afterRemoved = (await sessions(early.id))[0];
  assert.equal(afterRemoved.cwd, otherDir, 'next turn does not run in removed folder X');
  assert.equal(afterRemoved.nextSettings ?? null, null, 'disallowed reserved cwd is cancelled');
  assert.equal((await read(early.id)).threads[0].placeChoice?.[owl.id]?.cwd, undefined, 'stale placeChoice.cwd is cleared');

  // U-3-3b 後続 4: 予約に junction の名前が入っていても、確かめを通ったあとは検査に使った実パスで走る（名前のままで動かさない）。
  // 入力欄の保存（setThreadPlace）は実パスに直して保存するので、junction の名前の予約は会話の設定（setTurnSettings）で直接入れる
  const linkTarget = await fs.mkdir(path.join(registered, 'link-target'), { recursive: true }).then(fs.realpath);
  const link = path.join(registered, 'link');
  await fs.symlink(linkTarget, link, 'junction');
  await call('sessions.setTurnSettings', { sessionId: afterRemoved.id, cwd: link });
  assert.equal((await sessions(early.id))[0].nextSettings?.cwd, link, 'the junction path is reserved as given');
  await post('@Owl echo:through a junction', { threadId: early.id });
  await finished(early.id, 4);
  const viaLink = (await sessions(early.id))[0];
  assert.equal(viaLink.cwd, linkTarget, 'the turn runs in the real path that was checked, not in the junction name');
  assert.equal(viaLink.nextSettings ?? null, null, 'the reservation is consumed');

  // 選んだ後に bot の触れてよいフォルダーが変わって外れたら、その選びは使わない（使うときにも実パスで確かめる）。AI の推測の道に戻る
  const elsewhere = await fs.mkdir(path.join(scratch, 'elsewhere'), { recursive: true }).then(fs.realpath);
  const foxSub = await fs.mkdir(path.join(fallback, 'sub'), { recursive: true }).then(fs.realpath);
  const stale = await post('a thread for the stale choice');
  await place(stale.id, fox.id, { cwd: foxSub });
  await call('bots.update', { botId: fox.id, folders: [{ path: elsewhere, access: 'rw' }] });
  await post('@Fox echo:the choice is no longer allowed', { threadId: stale.id });
  await show(stale.id);
  await card.waitFor();
  await card.getByRole('button', { name: '拒否', exact: true }).click();
  await finished(stale.id, 1);
  assert.equal((await sessions(stale.id))[0].cwd, elsewhere);
  assert.equal((await calls()).length, 7);
  await call('bots.update', { botId: fox.id, folders: [{ path: fallback, access: 'rw' }] });

  await fs.rename(selected, path.join(scratch, 'moved-project'));
  const missing = await post('@Fox echo:folder is gone');
  page = await finished(missing.id, 1);
  assert.equal((await sessions(missing.id))[0].cwd, fallback);
  assert.equal(page.threads[0].initialCwd, null);
  assert.equal(page.posts.some(row => row.notice?.kind === 'initialCwd'), false);
  assert.equal((await calls()).length, 8);
  console.log('bot thread cwd: delivery, shared cwd, one lookup, saved trace, fixed channel cwd, permission and denial, chosen folder and child hosts');
} finally {
  await browser?.close();
  client?.close();
  await host?.stop();
  if (host) {
    await new Promise((resolve, reject) => {
      const socket = net.connect({ host: '127.0.0.1', port: host.port });
      socket.once('connect', () => { socket.destroy(); reject(new Error(`Test port ${host.port} is still open`)); });
      socket.once('error', error => error.code === 'ECONNREFUSED' ? resolve() : reject(error));
    });
  }
  const leaked = await waitForTestHolders();
  await fs.rm(scratch, { recursive: true, force: true });
  await cleanupTestData();
  assert.deepEqual(leaked, []);
}
