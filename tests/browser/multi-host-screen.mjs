// 「ホストのサーバー 2 台と画面 1 つ」の画面試験（docs/decisions/single-screen-multi-host.md の漏れを止める物差し）。
// 土台は tests/lib/multi-host-screen.mjs。手元（local）とほかのホストのサーバーを立て、1 つの画面からほかのホストの面を開いて操作する。
// どの場面でも、手元のサーバーへ「ほかのホストの id を含む呼び出し」や「手元へ書く命令」が届いたら失敗にする（localTouches）。
//
// 既知の失敗（xfail）: 今の main でまだ直っていない所。期待する動きで書き、印に #427 の総点検の報告書
// （remote-audit の report.md。C・H・S・P の番号）の番号を付ける。直しの PR が入って通るようになったら、この試験が
// 「印が残ったまま通った」で落ちるので、その PR で印を外す。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { callParent, delegateChild, waitChildDone } from '../lib/child-modal-rig.mjs';
import { chromium } from 'playwright-core';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const WAIT = { timeout: 20_000 }; // wait: 2 台のサーバーと画面の起動をまたぐ上限
// 手元へ書く命令。ほかのホストの面の操作で、手元へ届いてはいけない
const LOCAL_WRITES = ['send', 'runTurn', 'sendMessage', 'setTurnSettings', 'setTitle', 'deleteUnsentSession',
  'worktreeSplit', 'worktreeKeep', 'worktreeArchive', 'worktreeDiscard', 'worktreeRestore'];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label, { timeout = 20_000 } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await sleep(150); // wait: サーバー側の bot の起動・ターンの終わりを待つ短い間隔
  }
  throw new Error(`timeout: ${label}`);
}

async function seedRemote(remote) {
  const c = remote.client;
  const invoke = (op, args) => c.cmd('invoke', { op, args });
  // 会話: 履歴・画像・会話の ToDo
  const { sessionId } = await c.runTurn({ backend: 'fake', cwd: remote.cwd, prompt: 'echo:REMOTE UNIQUE HISTORY' });
  const upload = await c.cmd('attachFile', { sessionId, name: 'remote-image.png', mime: 'image/png', data: PNG });
  await c.runTurn({ sessionId, prompt: 'echo:REMOTE IMAGE', attachments: [{ path: upload.path, name: 'remote-image.png', mime: 'image/png' }] });
  await invoke('todos.add', { sessionId, items: [{ text: 'remote chat todo' }] });
  // worktree: 分けて変更を残したまま元の場所へ戻す（右の面の「残っている worktree」に出る）
  const wtSession = (await c.runTurn({ backend: 'fake', cwd: remote.cwd, prompt: 'echo:REMOTE WORKTREE BASE' })).sessionId;
  const worktree = (await c.cmd('worktreeSplit', { sessionId: wtSession, cwd: remote.cwd })).worktree;
  await c.cmd('setTurnSettings', { sessionId: wtSession, cwd: worktree.path });
  await c.runTurn({ sessionId: wtSession, prompt: 'echo:in worktree' });
  await writeFile(`${worktree.path}/remote-note.txt`, 'remote wip\n');
  await c.cmd('setTurnSettings', { sessionId: wtSession, cwd: remote.cwd });
  await c.runTurn({ sessionId: wtSession, prompt: 'echo:back' });
  // チャンネル: bot を呼んだ根の投稿（スレッドの bot の会話ができる）と返信。スレッドの会話に ToDo を置く
  const bot = await invoke('bots.create', { name: 'RemoteOwl', icon: '🦉', backend: 'fake', persona: 'remote fixture' });
  const channel = await invoke('channels.create', { name: 'remote-host-channel', purpose: 'multi-host fixture', members: [bot.id] });
  const root = await invoke('channels.post', { channelId: channel.id, text: '@RemoteOwl echo:remote channel root' });
  const thread = { channelId: channel.id, threadId: root.id };
  const threadSession = await until(async () => (await invoke('channels.read', thread)).threads[0]?.sessions?.[bot.id], 'remote thread session');
  await invoke('channels.post', { ...thread, text: 'remote channel reply' });
  await invoke('todos.add', { sessionId: threadSession, items: [{ text: 'remote thread todo' }] });
  const delegate = async (parent, title) => {
    const { taskId } = await delegateChild(remote, parent, { title, task: 'echo:' + title });
    await waitChildDone(remote, taskId);
    const instruction = 'Follow up on ' + title;
    await callParent(remote, parent, 'pleiad_task_send', { taskId, message: instruction });
    await waitChildDone(remote, taskId);
    return { taskId, title, instruction };
  };
  const chatTask = await delegate(sessionId, 'Remote chat child');
  const threadTask = await delegate(threadSession, 'Remote thread child');
  return { sessionId, wtSession, worktree, bot, channel, root, threadSession, chatTask, threadTask };
}

async function seedLocal(local) {
  const invoke = (op, args) => local.client.cmd('invoke', { op, args });
  await local.client.runTurn({ backend: 'fake', cwd: local.cwd, prompt: 'echo:LOCAL ONLY HISTORY' });
  // 既存の履歴を引き継ぐ最初のターンを済ませ、後の echo が指定どおりの本文を返すようにする。
  await local.client.runTurn({ sessionId: local.sharedId, prompt: 'echo:local setup' });
  const channel = await invoke('channels.create', { name: 'local-host-channel', purpose: 'local fixture', members: [] });
  await invoke('channels.post', { channelId: channel.id, text: 'local channel root' });
}

// 手元とほかのホストは、同じ本物の中継を保存先にする（個人の一覧に出るのは、今の保存先の行だけ）
const desktopDir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-desktop-hosts-'));
const desktop = await startDesktopHosts(desktopDir);
// 2 台は 1 つの PC の上で動くので、ほかのホストのホームだけを別にする（画面のホームと取り違えると、返信欄のフォルダー名で分かる）
const remoteHome = path.join(desktopDir, 'remote-home-dir');
await mkdir(remoteHome, { recursive: true });
const fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep },
  remoteOptions: [{ prefs: { rowsNoticeShown: ['relay'] }, join: desktop.join, env: { HOME: remoteHome, USERPROFILE: remoteHome },
  conversations: [{ id: 'remote-kept', title: 'remote kept', text: 'remote kept body' }] }] });
let browser;
const failures = [];
const results = [];
try {
  const remoteSeed = await seedRemote(fixture.remote);
  await seedLocal(fixture.local);
  await fixture.remote.client.runTurn({ sessionId: fixture.sharedId, prompt: 'echo:remote setup' });
  const hostId = fixture.remote.hostId;
  // 手元に届いてはいけない id（ほかのホストの会話・チャンネル・worktree・同じ id の会話）
  const needles = [remoteSeed.sessionId, remoteSeed.wtSession, remoteSeed.threadSession, remoteSeed.worktree.id,
    remoteSeed.channel.id, remoteSeed.root.id, fixture.sharedId];
  // チャンネルは保存先の物なので、そのページ（流れ・下書き・在席）は手元に聞く。スレッドと会話の分は、ここに入れない
  const channelPage = ({ command, args }) => {
    const id = remoteSeed.channel.id;
    if (command === 'presence') return args.slot === 'channel' && args.sessionId === `channel:${id}::`;
    if (command !== 'invoke') return false;
    const { op, args: input } = args;
    if (op === 'channels.get') return input.channelId === id;
    if (op === 'channels.read') return input.channelId === id && input.channelFeed === true && !input.threadId && !input.around;
    return (op === 'drafts.load' || op === 'drafts.save') && input.key === `ch:${id}`;
  };

  /**
   * 1 つの場面。終わった後に、場面の間に手元へ漏れた呼び出しが無いかも確かめる。
   * xfail: 報告書の番号。失敗すれば XFAIL として数え、通れば「印を外す」で失敗にする。
   */
  async function scenario(label, fn, { xfail = null } = {}) {
    const mark = fixture.proxy.mark();
    try {
      await fn();
      const touches = fixture.proxy.localTouches(mark, { needles, writes: LOCAL_WRITES }).filter(call => !channelPage(call));
      assert.deepEqual(touches, [], `手元のサーバーへ届いた: ${JSON.stringify(touches).slice(0, 600)}`);
      if (xfail) failures.push(`${label}: 既知の失敗（${xfail}）の印が残ったまま通った。直ったので印を外す`);
      else results.push(`PASS  ${label}`);
    } catch (error) {
      // 落ちた所（Playwright なら待っていた locator）と、その間に手元へ届いた命令を添える
      const lines = String(error?.message ?? error).split('\n');
      const waited = lines.find(line => /waiting for /.test(line))?.replace(/\x1b\[\d+m/g, '').trim();
      const local = [...new Set(fixture.proxy.localTouches(mark, { needles, writes: LOCAL_WRITES }).map(call => call.command))];
      const message = [lines[0], waited, local.length ? `手元へ届いた ${local.join('・')}` : ''].filter(Boolean).join(' / ');
      if (xfail) results.push(`XFAIL ${label}（${xfail}）: ${message}`);
      else failures.push(`${label}: ${error?.stack ?? error}`);
    }
  }

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  // 保存先の読み口はデスクトップの本物。ホストへの口は、後から足す試験の代理が受け持つ（手元への漏れを数える）
  await desktop.attach(page);
  await page.addInitScript(multiHostInitScript(fixture));
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  const expectTasks = id => until(() => fixture.proxy.calls.remote.some(call =>
    call.command === 'agentTasks' && call.args.outline && call.args.sessionIds?.includes(id)),
  '委譲一覧の概要が相手のホストに届く');
  const checkList = async (button, expected, other) => {
    const mark = fixture.proxy.mark();
    await page.locator(button).click(WAIT);
    const list = page.locator('#workDialog[open] #workList');
    try {
      const row = list.locator(`.bg-row[data-key="t:${expected.taskId}"]`);
      await row.getByText(expected.title, { exact: true }).waitFor(WAIT);
      assert.equal(await list.getByText(other.title, { exact: true }).count(), 0);
      if (await row.getAttribute('aria-current') !== 'true') await row.click(WAIT);
      await page.locator('#workBody [data-instruction-id]').filter({ hasText: expected.instruction }).waitFor(WAIT);
      const reads = fixture.proxy.since(mark).remote.filter(call =>
        call.command === 'agentTaskInstructions' && call.args.taskId === expected.taskId);
      assert.equal(reads.length, 1, '更新を待たず初回の取得で追加指示の本文を表示する');
    } finally {
      await page.keyboard.press('Escape');
      await page.locator('#workDialog[open]').waitFor({ ...WAIT, state: 'hidden' });
    }
  };
  const thread = page.locator('#thread');
  const remoteSelector = (sessionId) => `[data-remote-session="${sessionId}"][data-host="${hostId}"]`;
  const remoteRow = (sessionId) => page.locator(remoteSelector(sessionId));
  // ほかのホストの行は、手元のサーバーの running が運ぶホストの一覧（fixture が足す hostId）から出る
  await remoteRow(remoteSeed.sessionId).waitFor(WAIT);

  await scenario('行の 2 行目は「ホスト名 / フォルダー名」と右端の日時で、幅が足りなければ長い方の名前だけを縮める', async () => {
    // 名前の長さを差し替えて測る。縮んだ幅と、日時の右端・はみ出しを返す。
    // 一覧は行を作り直すので、行を探すのと測るのを 1 回で済ませる（分けると、間に外れた古い行を測る）
    const measure = (row, host, folder) => page.evaluate(([row, host, folder]) => {
      const node = document.querySelector(row);
      const part = name => node.querySelector(`.row-place > .row-${name}`);
      part('host').textContent = host;
      part('cwd').textContent = folder;
      const meta = node.querySelector('.row-meta');
      const when = meta.querySelector('.row-when');
      const cut = el => el.scrollWidth > el.clientWidth;
      return { hostCut: cut(part('host')), folderCut: cut(part('cwd')), whenCut: cut(when),
        hostWidth: part('host').getBoundingClientRect().width, folderWidth: part('cwd').getBoundingClientRect().width,
        gap: Math.abs(meta.getBoundingClientRect().right - when.getBoundingClientRect().right), over: cut(meta) };
    }, [row, host, folder]);
    const LONG = 'a-very-long-name-that-never-fits-in-the-sidebar-row-of-any-width';
    const check = async (row, label) => {
      await page.locator(row).first().waitFor(WAIT);
      for (const [host, folder, hostCut, folderCut] of [['PC', 'work', false, false], ['PC', LONG, false, true], [LONG, 'work', true, false], [LONG, LONG, true, true]]) {
        const got = await measure(row, host, folder);
        assert.deepEqual([got.hostCut, got.folderCut, got.whenCut, got.over], [hostCut, folderCut, false, false], `${label}: ${JSON.stringify(got)}`);
        assert.ok(got.gap <= 1, `${label}: 日時が右端にない ${JSON.stringify(got)}`);
        if (hostCut && folderCut) assert.ok(Math.abs(got.hostWidth - got.folderWidth) <= 1, `${label}: 半分ずつでない ${JSON.stringify(got)}`);
      }
    };
    await check(`#groups .row[data-session="${fixture.sharedId}"]`, '見ているホストの行');
    await check(remoteSelector(remoteSeed.sessionId), 'ほかのホストの行');
    await page.locator('#q').fill('shared');
    try {
      const result = '#groups .row.res:has(.row-host)', found = page.locator(result);
      // 幅を測ると名前を差し替えるので、その前に、両方のホストの行に出た名前を確かめる
      for (const [title, name, host] of [['local shared id', os.hostname(), fixture.local], ['remote-1 shared id', fixture.remote.name, fixture.remote]]) {
        const place = found.filter({ hasText: title }).locator('.row-place');
        await place.waitFor(WAIT);
        assert.equal(await place.textContent(), `${name} / ${path.basename(host.cwd)}`, `${title} の検索結果の場所`);
      }
      await check(result, '検索の結果');
      await page.setViewportSize({ width: 390, height: 860 });
      if (!await found.first().isVisible()) await page.locator('#openSidebar').click(WAIT);
      await check(result, 'スマホの幅の検索の結果');
    } finally {
      // 検索の結果が残ると、後の場面が全部「行が無い」で落ちて、元の失敗が分からなくなる
      await page.setViewportSize({ width: 1360, height: 860 });
      await page.locator('#q').fill('');
    }
    await remoteRow(remoteSeed.sessionId).waitFor(WAIT);
  });

  // ---------------------------------------------------------------- Channels
  // チャンネルはホストに属さないので、脇の行の鍵は `c:<channelId>`
  const channelRow = page.locator(`[data-key="c:${remoteSeed.channel.id}"]`);
  await page.locator('#faceChannels').click();
  await page.locator('#channelsBody:not([inert])').waitFor(WAIT);

  const taskMark = fixture.proxy.mark();
  await scenario('ほかのホストのチャンネルのスレッドを開く', async () => {
    await channelRow.click();
    const rootPost = page.locator(`#chFeed .post[data-post-id="${remoteSeed.root.id}"]`);
    await rootPost.waitFor(WAIT);
    assert.equal(await page.locator('#chFeed').getByText('local channel root', { exact: false }).count(), 0);
    await rootPost.locator('.thread-summary').click();
    await page.locator('#chThread').getByText('remote channel reply', { exact: false }).first().waitFor(WAIT);
    await expectTasks(remoteSeed.threadSession);
    await checkList('#thWorkEntryButton', remoteSeed.threadTask, remoteSeed.chatTask);
    await until(() => fixture.proxy.calls.remote.some(call => call.command === 'presence'
      && call.args.slot === 'channel' && call.args.visible
      && call.args.sessionId === `channel:${remoteSeed.channel.id}:${remoteSeed.root.id}:`), 'スレッドの在席が相手のホストに届く');
  });

  await scenario('ほかのホストのスレッドの ToDo を開く（#783）', async () => {
    await page.locator('#chThread #thTodoEntry').click();
    const pop = page.locator('#chThread > .todo-pop');
    await pop.waitFor(WAIT);
    await until(async () => (await pop.locator('.td-canvas > .td-item .td-title').allTextContents())
      .some(text => text.trim() === 'remote thread todo'), 'remote thread todo in the thread ToDo');
  });
  await page.keyboard.press('Escape');

  await scenario('ほかのホストのスレッドの返信欄の場所は、そのホストの名前とそのホストのフォルダー', async () => {
    // 実際に動く場所はホストが自分のホームで決める。ほかのホストの会話の行は手元の一覧に無いので、返信欄の場所は画面が同じ決め方で推す
    const rows = await fixture.remote.client.cmd('listSessions', { limit: 100 });
    assert.equal(path.resolve(rows.find(row => row.id === remoteSeed.threadSession)?.cwd ?? ''), path.resolve(remoteHome));
    const want = `${fixture.remote.name} / ${path.basename(remoteHome)}`;
    const chip = page.locator('#chThread #thCwdChip');
    let got = '';
    await until(async () => (got = (await chip.isVisible()) ? (await chip.textContent()).trim() : '') === want, '返信欄の場所')
      .catch(() => assert.equal(got, want, '返信欄の場所'));
  });

  await scenario('ほかのホストで bot がオフなら、確認の見出しにそのホストの名前が出る', async () => {
    const setBots = value => fixture.remote.client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value } });
    const prompt = page.locator('#chThread #thPrompt');
    const dialog = page.locator('#botEnableDialog');
    await setBots(false);
    try {
      await prompt.click();
      await page.keyboard.insertText('bot off check');
      await page.keyboard.press('Control+Enter');
      await dialog.waitFor(WAIT);
      assert.equal(await dialog.locator('h2').textContent(), `${fixture.remote.name}で bot をオンにしますか？`);
      await page.locator('#botEnableCancel').click();
      await dialog.waitFor({ ...WAIT, state: 'hidden' });
    } finally {
      await setBots(true);
    }
    await prompt.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
  });

  // ---------------------------------------------------------------- Chats
  // 会話の面の間に、手元へ頼んだ一覧（listSessions）を後で見る印
  const chatMark = fixture.proxy.mark();
  await page.locator('#faceChats').click();

  await scenario('同じ id の会話は、ほかのホストの行からはそのホストの中身が出る', async () => {
    await remoteRow(fixture.sharedId).click();
    await expectTasks(fixture.sharedId);
    await thread.getByText('remote-1 shared conversation', { exact: false }).first().waitFor(WAIT);
    assert.equal(await thread.getByText('local shared conversation', { exact: false }).count(), 0);
  });

  await scenario('ほかのホストの会話を開くと履歴が出る', async () => {
    await remoteRow(remoteSeed.sessionId).click();
    await expectTasks(remoteSeed.sessionId);
    await checkList('#workEntryButton', remoteSeed.chatTask, remoteSeed.threadTask);
    // 最新の委譲が表示されたら、最初の発言と添付画像まで上へ巻く。
    await thread.getByText(remoteSeed.chatTask.title, { exact: false }).first().waitFor(WAIT);
    const first = thread.getByText('REMOTE UNIQUE HISTORY', { exact: false }).first();
    await page.locator('#log').hover();
    await until(async () => {
      if (await first.isVisible()) return true;
      await page.mouse.wheel(0, -1000);
    }, 'remote history at the start of the conversation');
    assert.equal(await thread.getByText('LOCAL ONLY HISTORY', { exact: false }).count(), 0);
  });

  await scenario('ほかのホストの画像を出す', async () => {
    const image = thread.locator('img').first();
    await image.waitFor(WAIT);
    await image.evaluate(img => img.decode());
    assert.ok((await image.evaluate(img => img.naturalWidth)) > 0);
    // 画像は端末内プロキシの直読みの URL（?token= のホスト）から、そのホストのサーバーへ読みに行く（手元へは届かない。scenario が見る）
    const src = await image.getAttribute('src');
    assert.ok(fixture.proxy.calls.httpRemote.some(call => call.hostId === hostId && src?.endsWith(call.path)),
      `画像をそのホストから直接読んでいない: ${src} / ${JSON.stringify(fixture.proxy.calls.httpRemote).slice(0, 400)}`);
  });

  await scenario('ほかのホストの会話へ送る', async () => {
    await page.locator('#prompt').fill('echo:REMOTE SCREEN SEND');
    await page.locator('#send').click();
    await thread.getByText('REMOTE SCREEN SEND', { exact: false }).first().waitFor(WAIT);
    await page.waitForFunction(() => !document.querySelector('#send')?.disabled, null, WAIT);
  });

  await scenario('ほかのホストのエージェントの選択肢を出す（開いている会話の行をそのホストから読む）', async () => {
    // 入力欄のエージェント・モデルは、開いている会話の 1 件をそのホストの sessions.get で読んだ行から出す
    await until(() => fixture.proxy.calls.remote.some(call => {
      const text = JSON.stringify(call);
      return text.includes('sessions.get') && text.includes(remoteSeed.sessionId);
    }), 'sessions.get to the remote host');
    await page.locator('#modelChip').click();
    await page.locator('#modelPop [data-key="nav:agent"]').waitFor(WAIT);
    await page.waitForFunction(() => {
      const row = document.querySelector('#modelPop [data-key="nav:model"]');
      return row && !row.textContent.includes('…');
    }, null, WAIT);
    await page.keyboard.press('Escape');
  });

  await scenario('ほかのホストの会話の題と状態を、行のメニューとドラッグから変える', async () => {
    const row = remoteRow(remoteSeed.wtSession), item = name => page.getByRole('menuitem', { name });
    const onHost = async () => (await fixture.remote.client.cmd('invoke', { op: 'sessions.get', args: { sessionId: remoteSeed.wtSession } }));
    await row.click({ button: 'right' });
    await item(/^タイトルを変更/).click(WAIT);
    await page.getByPlaceholder('新しいタイトル').fill('脇から変えた題');
    await page.keyboard.press('Enter');
    await row.getByText('脇から変えた題', { exact: true }).waitFor(WAIT);
    await until(async () => (await onHost()).title === '脇から変えた題', '題がそのホストに届く');
    await row.click({ button: 'right' });
    await item(/^状態を変更/).click(WAIT);
    await page.getByPlaceholder('新しい状態を作る').fill('確認中');
    await page.keyboard.press('Enter');
    const heading = page.locator('#groups .grp', { has: page.locator('.grp-name', { hasText: '確認中' }) });
    await heading.locator(`[data-remote-session="${remoteSeed.wtSession}"]`).waitFor(WAIT);
    await until(async () => (await onHost()).status === '確認中', '状態がそのホストに届く');
    // 人が運ぶ時と同じに、落とし先が受ける印（.over）を見てから離す。dragTo は「上に来た」を 1 回しか送らないので、その時に一覧が描き直されると落とせない
    const none = page.locator('#groups .grp', { has: page.locator('.grp-name.none') });
    await row.hover(WAIT);
    await page.mouse.down();
    await until(async () => {
      const box = await none.locator('.grp-head').boundingBox();
      if (!box) return false;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      return none.and(page.locator('.over')).count();
    }, '落とし先が行を受ける');
    await page.mouse.up();
    await until(async () => !(await onHost()).status, 'ドラッグで外した状態がそのホストに届く');
    // 1 つ前の「状態を変えた」の知らせにも同じボタンがある。外した知らせに替わってから押す
    await page.locator('#sideUndo', { hasText: '状態なし' }).getByRole('button', { name: '元に戻す' }).click(WAIT);
    await until(async () => (await onHost()).status === '確認中', '元に戻した状態がそのホストに届く');
    await heading.locator(`[data-remote-session="${remoteSeed.wtSession}"]`).waitFor(WAIT);
  });

  await scenario('ほかのホストの会話で、モードを替えてから送る（C22・#798）', async () => {
    await page.locator('#modelChip').click();
    await page.locator('#modelPop [data-key="nav:mode"]').click(WAIT);
    await page.locator('#modelPop [data-key="mode:auto"]').click(WAIT);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#modelChip')?.dataset.mode === 'auto', null, WAIT);
    await page.locator('#prompt').fill('echo:REMOTE SEND AFTER MODE');
    await page.locator('#send').click();
    await thread.getByText('REMOTE SEND AFTER MODE', { exact: false }).first().waitFor(WAIT);
  });

  await scenario('ほかのホストの会話の ToDo を開く', async () => {
    await remoteRow(remoteSeed.sessionId).click();
    await thread.getByText('REMOTE SEND AFTER MODE', { exact: false }).first().waitFor(WAIT);
    const checkTodo = async (sessionId, text) => {
      const entry = page.locator('#todoEntry:not([hidden])');
      await entry.waitFor(WAIT);
      await entry.click(WAIT);
      const reads = call => call.args?.op === 'todos.list' && call.args.args?.sessionId === sessionId;
      await until(() => fixture.proxy.calls.remote.some(reads), 'remote todos.list');
      assert.equal(fixture.proxy.since(chatMark).local.some(reads), false);
      const panel = page.locator('body > main > .todo-pop');
      await panel.locator('.td-item:not(.td-meas)').getByText(text, { exact: true }).waitFor(WAIT);
      if (sessionId === fixture.sharedId) assert.equal(await panel.getByText('remote chat todo', { exact: true }).count(), 0);
      await page.keyboard.press('Escape');
    };
    await checkTodo(remoteSeed.sessionId, 'remote chat todo');
    await fixture.remote.client.cmd('invoke', { op: 'todos.add', args: {
      sessionId: fixture.sharedId, items: [{ text: 'remote shared todo' }],
    } });
    await remoteRow(fixture.sharedId).click();
    await thread.getByText('remote-1 shared conversation', { exact: false }).first().waitFor(WAIT);
    await checkTodo(fixture.sharedId, 'remote shared todo');
  });
  await page.keyboard.press('Escape');

  await scenario('ほかのホストの会話の worktree を退避しても、手元の worktree は触らない（P1・#790）', async () => {
    await remoteRow(remoteSeed.wtSession).click();
    await thread.getByText('REMOTE WORKTREE BASE', { exact: false }).first().waitFor(WAIT);
    // 右の git の面は、会話の git の状態が届くまで Ctrl+Shift+G を受けないことがある。開くまで押し直す
    const tab = page.locator('.gp-tab[data-t="worktrees"]');
    await until(async () => {
      if (await tab.isVisible()) return true;
      await page.locator('#prompt').click();
      await page.keyboard.press('Control+Shift+G');
      await tab.waitFor({ timeout: 1_500 }).catch(() => {}); // wait: 面が開くのを短く待ってから押し直す
      return tab.isVisible();
    }, 'git panel', WAIT);
    await tab.click(WAIT);
    const row = page.locator('.wrow:not(.sk)').filter({ hasText: remoteSeed.worktree.branch });
    await row.click(WAIT);
    await page.getByRole('button', { name: '退避して消す' }).click(WAIT);
    const archived = (call) => call.command === 'worktreeArchive' && call.args?.id === remoteSeed.worktree.id;
    const where = await until(() => fixture.proxy.calls.remote.some(archived) ? 'remote' : fixture.proxy.calls.local.some(archived) ? 'local' : null,
      'worktreeArchive sent somewhere', WAIT);
    assert.equal(where, 'remote', 'worktreeArchive は、その worktree のホストへ送る');
  });

  await scenario('ほかのホストの会話を開いている間も、手元の一覧（listSessions）の keep にはほかのホストの会話の id を入れない（#801）', async () => {
    // 各場面の localTouches も id の漏れを見るが、手元への一覧の頼みが 1 回も無ければ確かめたことにならないので、頼みがあることも見る
    const asked = fixture.proxy.since(chatMark).local.filter(call => call.command === 'listSessions' && Array.isArray(call.args?.keep));
    assert.ok(asked.length > 0, '会話の面の間に、手元へ keep 付きの listSessions を頼んでいる');
    const leaked = asked.filter(call => call.args.keep.some(id => needles.includes(id)));
    assert.deepEqual(leaked.map(call => call.args.keep), [], '手元の listSessions の keep に、ほかのホストの会話の id が無い');
  });

  assert.deepEqual(fixture.proxy.since(taskMark).local.filter(call => ['agentTasks', 'agentTaskInstructions'].includes(call.command)), [],
    'ほかのホストのスレッド・会話の委譲一覧を手元に要求しない');
  // 手元への切替は、ほかのホストの操作中に手元へ要求していないことを確認した後に行う。
  await remoteRow(fixture.sharedId).click(WAIT);
  await thread.getByText('remote-1 shared conversation', { exact: false }).first().waitFor(WAIT);
  const ready = await fixture.local.client.runTurn({ sessionId: fixture.sharedId, prompt: 'echo:local ready' });
  const reply = ready.events.filter(e => e.sessionId === fixture.sharedId && e.type === 'text.delta').map(e => e.text).join('');
  assert.equal(reply, 'local ready');
  assert.ok(await thread.getByText('remote-1 shared conversation', { exact: false }).first().isVisible());
  assert.equal(await thread.getByText(reply, { exact: false }).count(), 0);
  const update = await fixture.local.client.runTurn({ sessionId: fixture.sharedId, prompt: 'control:' + JSON.stringify({
    name: 'call_op', arguments: { op: 'todos.add', args: { items: [{ text: 'local hidden todo' }] } },
  }) });
  assert.ok(update.events.some(e => e.type === 'todosChanged' && e.sessionId === fixture.sharedId && e.by?.kind === 'agent'));
  assert.equal(await thread.getByText(reply, { exact: false }).count(), 0);
  const dot = page.locator('#todoEntry .entry-dot:not([hidden])');
  assert.equal(await dot.count(), 0);
  await page.locator(`#groups .row[data-session="${fixture.sharedId}"]`).click(WAIT);
  await thread.getByText('local shared conversation', { exact: false }).first().waitFor(WAIT);
  await thread.getByText(reply, { exact: true }).first().waitFor(WAIT);
  await dot.waitFor(WAIT);
  results.push('PASS 同じ番号の非表示の会話への ToDo 通知は送信元に戻ったときだけ表示する');

  // 切断前も再接続後も実行中の委譲はない。一覧を手動で開く前に概要が更新されること。
  const sharedReads = calls => calls.filter(call => call.command === 'agentTasks' && call.args.sessionIds?.includes(fixture.sharedId));
  await until(() => sharedReads(fixture.proxy.calls.local).length, '手元の初回取得');
  assert.equal(sharedReads(fixture.proxy.calls.remote).length, 1);
  const idle = async host => (await host.client.cmd('running')).tasks.length === 0;
  const finishOffline = (host, key, name) => fixture.proxy.whileDisconnected(key, async () => {
    assert.ok(await idle(host));
    const child = await delegateChild(host, fixture.sharedId, { title: name, task: 'echo:offline' });
    assert.equal((await waitChildDone(host, child.taskId)).status, 'completed');
    await until(() => idle(host), '実行中の委譲なし', WAIT);
    return child.taskId;
  });

  const reconnect = fixture.proxy.mark();
  const title = 'Remote offline child';
  const taskId = await finishOffline(fixture.remote, hostId, title);
  await until(() => fixture.proxy.since(reconnect).remote.some(call => call.command === 'watchSession'), '相手の再接続', WAIT);
  assert.deepEqual(sharedReads(fixture.proxy.since(reconnect).remote), []);
  await remoteRow(fixture.sharedId).click(WAIT);
  await thread.getByText('remote-1 shared conversation', { exact: false }).first().waitFor(WAIT);
  await until(() => sharedReads(fixture.proxy.since(reconnect).remote).some(call => call.args.outline), '再接続後の概要取得', WAIT);
  assert.equal(sharedReads(fixture.proxy.since(reconnect).remote).length, 1);
  await page.locator('#workEntryButton').click(WAIT);
  const list = page.locator('#workDialog[open] #workList');
  await list.locator(`[data-key="t:${taskId}"]`).getByText(title, { exact: true }).waitFor(WAIT);
  assert.equal(await list.getByText(remoteSeed.chatTask.title, { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  await page.locator(`#groups .row[data-session="${fixture.sharedId}"]`).click(WAIT);
  await thread.getByText(reply, { exact: true }).first().waitFor(WAIT);
  assert.equal(sharedReads(fixture.proxy.calls.local).length, 1);
  assert.deepEqual(fixture.proxy.since(reconnect).local.filter(call => call.command === 'agentTasks'), []);
  results.push('PASS 相手の切断中に完了した委譲を開き直しで取得し、手元の同じ番号は再取得しない');

  await page.locator('#workEntryButton').waitFor({ ...WAIT, state: 'hidden' });
  const localMark = fixture.proxy.mark();
  const localTitle = 'Local offline child';
  const localId = await finishOffline(fixture.local, 'local', localTitle);
  await until(() => fixture.proxy.since(localMark).local.some(call => call.command === 'watchSession'), '手元の再接続', WAIT);
  await until(() => sharedReads(fixture.proxy.since(localMark).local).some(call => call.args.outline), '手元の再接続後の概要取得', WAIT);
  assert.equal(sharedReads(fixture.proxy.since(localMark).local).filter(call => call.args.outline).length, 1);
  await page.locator('#workEntryButton').click(WAIT);
  await list.locator(`[data-key="t:${localId}"]`).getByText(localTitle, { exact: true }).waitFor(WAIT);
  assert.equal(await list.getByText(title, { exact: true }).count(), 0);
  assert.deepEqual(fixture.proxy.since(localMark).remote.filter(call => call.command === 'agentTasks'), []);
  results.push('PASS 手元の会話を開いたまま再接続しても切断中に完了した委譲が出る');
  assert.deepEqual(pageErrors, []);
  await page.close();

  // 保存先のある中継を使う端末。画面 → main の部品（desktop/）→ 中継 → ホストまで本物を通し、ホストと中継を止めて戻す
  const { sessionId: awayId, wtSession: awayIdle } = remoteSeed;
  const away = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  away.on('pageerror', error => pageErrors.push(error.message));
  await desktop.attach(away);
  const awayRow = sessionId => away.locator(`[data-remote-session="${sessionId}"][data-host="${hostId}"]`);
  const place = (sessionId, text) => awayRow(sessionId).locator('.row-place').getByText(text, { exact: true }).waitFor(WAIT);
  const inLog = text => away.locator('#log').getByText(text, { exact: true }).waitFor(WAIT);
  await away.goto(fixture.url);
  await awayRow(awayId).waitFor(WAIT);
  const homeRoot = await fixture.remote.client.cmd('invoke', { op: 'channels.post', args: { channelId: 'home', text: '@RemoteOwl echo:remote home reply' } });
  const awayThread = away.locator(`[data-remote-session$=":${homeRoot.id}"][data-host="${hostId}"]`);
  await fixture.remote.client.cmd('setTitle', { sessionId: awayId, title: '止める前の題' });
  await awayRow(awayId).getByText('止める前の題', { exact: true }).waitFor(WAIT);
  await awayThread.waitFor(WAIT);
  results.push('PASS 2 台目で変えた題と、始めたスレッドが、中継を通って出る');

  fixture.remote.client.runTurn({ sessionId: awayId, prompt: 'slow' }).catch(() => {});
  await until(async () => (await desktop.stored(hostId)).find(row => row.id === awayId)?.state === 'working', '動いている行が保存先に届く');
  fixture.remote.client.close();
  await fixture.remote.server.stop();
  fixture.proxy.setOnline(hostId, false);
  await place(awayId, 'remote-1 · オフライン');
  await place(awayIdle, 'remote-1 / work');
  assert.equal(await awayRow(awayId).getAttribute('draggable'), null);
  await awayRow(awayId).click({ button: 'right' });
  const items = away.locator('[role="menuitem"]');
  await items.first().waitFor(WAIT);
  assert.deepEqual(await items.allTextContents(), ['開く', 'セッション ID をコピー']);
  await away.keyboard.press('Escape');
  await awayRow('remote-kept').click();
  await inLog('remote-1 がオフラインです');
  await away.locator('.row.sel[data-remote-session="remote-kept"]').waitFor(WAIT);
  results.push('PASS 止まっている PC の行が残り、動いていた行に「オフライン」が出る。開くと、中身の代わりにオフラインと出る');

  await away.waitForFunction(() => localStorage.getItem('pleiad-rows'), null, WAIT);
  await desktop.stop();
  await away.reload();
  await awayRow('remote-kept').click(WAIT);
  await inLog('この PC の接続が切れています。つなぎ直しています');
  await place(awayId, 'remote-1 · つなぎ直しています');
  assert.match(await awayRow(awayId).locator('.row-place').getAttribute('title'), /この PC の接続が切れています。つなぎ直しています/);
  await awayThread.click(WAIT);
  const inThread = text => away.locator('#chThread').getByText(text, { exact: true }).first().waitFor(WAIT);
  await inThread('この PC の接続が切れています。つなぎ直しています');
  results.push('PASS 中継が止まっていても、端末の控えから行が出る。スレッドでもこの PC の接続切れと出る');

  await desktop.start();
  await fixture.remote.restart();
  fixture.proxy.setOnline(hostId, true);
  await inThread('remote home reply');
  await away.locator('#faceChats').click();
  await inLog('remote kept body');
  await place(awayId, 'remote-1 / work');
  await fixture.remote.client.cmd('setTitle', { sessionId: awayId, title: '戻った後の題' });
  await awayRow(awayId).getByText('戻った後の題', { exact: true }).waitFor(WAIT);
  assert.equal(await awayRow(awayId).count(), 1);
  results.push('PASS 中継とホストが戻ると、開いていた会話とスレッドを自分で読み直し、行も新しくなる');
  assert.deepEqual(pageErrors, []);
} catch (error) {
  failures.push(`fixture: ${error?.stack ?? error}`);
} finally {
  await browser?.close().catch(() => {});
  await fixture.close();
  await desktop.close();
  await rm(desktopDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
for (const line of results) console.log(line);
if (failures.length) throw new Error(`multi-host screen failures:\n${failures.join('\n')}`);
console.log('multi-host screen passed');
