// 2 台の画面（手元 A と、同じ画面で開くほかのホスト B）で同じ操作をして、B の操作が B に聞くことを確かめる。
//   番号 1: 「＋」→「ホストから」の見出し・初期の場所・一覧・添付。選んでいる途中で送り先が替わったら捨てる
//   番号 3: チャンネルの設定の作業フォルダーの「最近」・一覧。B では OS のフォルダー選択を開かない
//   番号 4: 新しいチャットの作業場所の Git の判定と worktree の可否
//   番号 8: プラグインの欄の補助の読み取り
//   番号 9: チャットの「/」の候補
// 実行: node tests/browser/host-parity-target.mjs   （HOST_PARITY_SHOTS=<dir> で画面も撮る）
// 本物のサーバー 2 台（fake バックエンド・一時のデータ置き場・別ポート）だけと話す。実データには触れない。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';
import { startCloudScreenFixture, chooseOrganization } from '../lib/cloud-host-screen.mjs';

const WAIT = { timeout: 20_000 }; // wait: 2 台のサーバーと画面の起動をまたぐ上限
const shots = process.env.HOST_PARITY_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });

async function until(read, label, { timeout = 20_000 } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100)); // wait: 画面の描き直しとサーバーへの到着を待つ短い間隔
  }
  throw new Error(`timeout: ${label}`);
}

const desktopDir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-host-parity-'));
const desktop = await startDesktopHosts(desktopDir);
// B のホームと、最近使った作業場所を分ける。
const remoteHome = path.join(desktopDir, 'b-home').replaceAll('\\', '/');
await mkdir(remoteHome, { recursive: true });

const fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep },
  remoteOptions: [{ prefs: { rowsNoticeShown: ['relay'] }, join: desktop.join, env: { HOME: remoteHome, USERPROFILE: remoteHome } }] });
const A = fixture.local, B = fixture.remote;
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: B.cwd, stdio: 'ignore' });

/** 作業場所に、そのホストだけのファイル・フォルダー・スキル・指示を置く */
async function seedFolder(host, key) {
  await writeFile(path.join(host.cwd, `${key}-only.txt`), `${key}\n`);
  await mkdir(path.join(host.cwd, `${key}-only-dir`), { recursive: true });
  for (const root of ['.claude', '.agents']) {
    const dir = path.join(host.cwd, root, 'skills', `${key}-only-skill`);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${key}-only-skill\ndescription: fixture skill of ${key}\n---\n\nfixture\n`);
  }
  await writeFile(path.join(host.cwd, 'AGENTS.md'), `# ${key}\n\nfixture instructions of ${key}\n`);
  const { sessionId } = await host.client.runTurn({ backend: 'fake', cwd: host.cwd, prompt: `echo:${key.toUpperCase()} CONVERSATION` });
  const invoke = (op, args) => host.client.cmd('invoke', { op, args });
  const bot = await invoke('bots.create', { name: `${key}Owl`, icon: '🦉', backend: 'fake', persona: 'fixture' });
  const channel = await invoke('channels.create', { name: `${key}-room`, cwd: host.cwd, members: [bot.id] });
  return { sessionId, bot, channel, text: `${key.toUpperCase()} CONVERSATION` };
}

let browser, cloud;
const failures = [];
const results = [];
try {
  const a = await seedFolder(A, 'a');
  const b = await seedFolder(B, 'b');

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  let page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await desktop.attach(page);
  await page.addInitScript(multiHostInitScript(fixture));
  // OS のフォルダー選択（デスクトップ版）。開いた回数だけを数え、何も選ばない
  const folderDialogSpy = () => { window.__folderDialogs = 0; window.plyDesktop.chooseFolder = async () => { window.__folderDialogs++; return null; }; };
  await page.addInitScript(folderDialogSpy);
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();

  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  const commands = (calls, names) => calls.filter(call => names.includes(call.command));
  const rowOfB = page.locator(`[data-remote-session="${b.sessionId}"][data-host="${B.hostId}"]`);
  const openA = async () => {
    await page.locator('#faceChats').click();
    await page.locator(`#groups .row[data-session="${a.sessionId}"]`).click(WAIT);
    await page.locator('#thread').getByText(a.text, { exact: false }).first().waitFor(WAIT);
  };
  const openB = async () => {
    await page.locator('#faceChats').click();
    await rowOfB.click(WAIT);
    await page.locator('#thread').getByText(b.text, { exact: false }).first().waitFor(WAIT);
  };
  /** 新しいチャットを開き、作成先をそのホストにする */
  const newChatOn = async name => {
    await page.locator('#faceChats').click();
    await page.locator('#newSession').click();
    await page.locator('#cwdChip').click();
    const summary = page.locator('#cwdPop .host-picker-summary');
    if (await summary.isVisible()) await summary.click();
    await page.locator('#cwdPop .host-picker-row').filter({ hasText: name }).first().click(WAIT);
    await until(async () => (await page.locator('#cwdChip').innerText()).includes(name), `the new chat is on ${name}`);
    await until(async () => { if (!await page.locator('#cwdPop').isVisible()) return true; await page.keyboard.press('Escape'); return false; }, 'the place popover closes');
  };
  const composerText = () => page.evaluate(() => document.getElementById('prompt').closest('form').textContent);
  const attachPop = page.locator('#attachPop');
  const openHostFiles = async () => {
    await page.locator('#attach').click();
    await attachPop.locator('[data-key=host]').click(WAIT);
  };

  async function scenario(label, fn) {
    try { await fn(); results.push(`PASS  ${label}`); }
    catch (error) {
      failures.push(`${label}: ${error?.message ?? error}`);
      await shot(`failed-${failures.length}`);
    }
    // 次の場面へ、開いた面とダイアログを持ち越さない
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
    await page.locator('#prompt').fill('', { timeout: 1000 }).catch(() => {});
  }

  await rowOfB.waitFor(WAIT);
  // 新しい会話で B を選ぶと出るホストの名前（脇の行と同じ）
  const bName = B.name;

  await scenario('4 新しいチャットの Git の判定と worktree の可否は作成先のホストで調べる', async () => {
    await openA();
    const mark = fixture.proxy.mark();
    await newChatOn(bName);
    const names = ['gitStatus', 'worktreeCheck'];
    const at = call => String(call.args?.cwd ?? '').replaceAll('\\', '/') === B.cwd.replaceAll('\\', '/');
    for (const name of names) await until(() => fixture.proxy.since(mark).remote.some(call => call.command === name && at(call)), `${name} が B に届く`);
    assert.deepEqual(commands(fixture.proxy.since(mark).local, names).filter(at), [], 'B の作業場所の照会が A に届いた');
    await page.locator('#cwdChip').click();
    await shot('4-new-chat-b');
  });

  await scenario('1 新しいチャットの「ホストから」は作成先のホスト。選んでいる途中で作成先を替えると捨てる', async () => {
    await newChatOn(bName);
    const mark = fixture.proxy.mark();
    await page.locator('#attach').click();
    assert.equal(await attachPop.locator('.at-host').textContent(), bName, '見出しが B の名前でない');
    await attachPop.locator('[data-key=host]').click();
    await attachPop.locator('.hf-list [role=option]').first().waitFor(WAIT);
    await until(() => commands(fixture.proxy.since(mark).remote, ['listDirs']).length, 'listDirs が B に届く');
    assert.deepEqual(commands(fixture.proxy.since(mark).local, ['listDirs']), [], 'listDirs が A に届いた');
    await page.keyboard.press('Escape');

    await openB();
    await openHostFiles();
    await attachPop.locator('.hf-row').filter({ hasText: 'b-only.txt' }).click(WAIT);
    await page.keyboard.press('Escape');
    await openA();
    await openHostFiles();
    await attachPop.locator('.hf-list').getByText('a-only.txt').waitFor(WAIT);
    assert.equal(await attachPop.locator('[data-key=hostAttach]').isDisabled(), true, 'B で選んだファイルが残っている');
  });

  await scenario('1 既存の会話の「ホストから」は、その会話のホストの名前・フォルダー・一覧', async () => {
    await openA();
    await openHostFiles();
    await attachPop.locator('.hf-list').getByText('a-only.txt').waitFor(WAIT);
    await shot('1-attach-a');
    await page.keyboard.press('Escape');

    await openB();
    let mark = fixture.proxy.mark();
    await page.locator('#attach').click();
    assert.equal(await attachPop.locator('.at-host').textContent(), bName, '見出しが B の名前でない');
    await attachPop.locator('[data-key=host]').click();
    await attachPop.locator('.hf-list').getByText('b-only.txt').waitFor(WAIT);
    await shot('1-attach-b');
    const sent = fixture.proxy.since(mark);
    assert.ok(commands(sent.remote, ['listDirs']).length, 'listDirs が B に届かない');
    assert.deepEqual(commands(sent.local, ['listDirs']), [], 'listDirs が A に届いた');
    await attachPop.locator('.hf-row').filter({ hasText: 'b-only.txt' }).click();
    mark = fixture.proxy.mark();
    await attachPop.locator('[data-key=hostAttach]').click();
    await until(async () => (await composerText()).includes('b-only.txt'), '入力欄に B のファイルが付く');
    await until(() => commands(fixture.proxy.since(mark).remote, ['saveDraft', 'invoke']).some(call => JSON.stringify(call).includes('b-only.txt')), 'B の下書きに B のファイルが入る');
  });

  await scenario('9 「/」の候補はその会話のホストから', async () => {
    // 新しいチャットも B の直近の作業場所を使う。直前は A にして、B の候補を再取得させる。
    for (const [open, key, mine, other] of [[openB, 'b', 'remote', 'local'], [openA, 'a', 'local', 'remote']]) {
      await open();
      const mark = fixture.proxy.mark();
      await page.locator('#prompt').click();
      await page.keyboard.type('/');
      await page.locator('#skillList').getByText(`${key}-only-skill`).first().waitFor(WAIT);
      await shot(`9-slash-${key}`);
      const sent = fixture.proxy.since(mark);
      assert.ok(commands(sent[mine], ['slashSkills']).length, `slashSkills が ${key.toUpperCase()} に届かない`);
      assert.deepEqual(commands(sent[other], ['slashSkills']), [], `${key.toUpperCase()} の「/」がもう一方に届いた`);
      await page.keyboard.press('Escape');
      await page.locator('#prompt').fill('');
    }
    await newChatOn(bName);
    const mark = fixture.proxy.mark();
    await page.locator('#prompt').click();
    await page.keyboard.type('/');
    await until(() => commands(fixture.proxy.since(mark).remote, ['slashSkills']).length, '新しいチャットの slashSkills が B に届く');
    await page.locator('#skillList').getByText('b-only-skill').first().waitFor(WAIT);
    assert.deepEqual(commands(fixture.proxy.since(mark).local, ['slashSkills']), [], '新しいチャットの「/」が A に届いた');
    assert.equal(await page.locator(`#groups .row[data-session="${a.sessionId}"]`).getAttribute('aria-selected'), 'false', '新しいチャットで直前の A が選択されたまま');
  });

  await scenario('8 プラグインの欄の補助の読み取りは会話のホストから', async () => {
    const aux = ['sessionContext', 'contextSettings', 'contextScopes', 'nativeInstructions', 'contextFindings', 'agentMcp', 'sessionHooks'];
    for (const [open, key, mine, other] of [[openA, 'a', 'local', 'remote'], [openB, 'b', 'remote', 'local']]) {
      await page.setViewportSize({ width: 1360, height: 860 });
      await open();
      const mark = fixture.proxy.mark();
      await page.setViewportSize({ width: 700, height: 900 });
      await page.locator('#sessionMore').click(WAIT);
      await page.getByRole('menuitem', { name: /プラグイン/ }).click();
      await page.locator('.scx').waitFor(WAIT);
      await page.setViewportSize({ width: 1360, height: 860 });
      await until(() => commands(fixture.proxy.since(mark)[mine], ['contextSettings']).length, `contextSettings が ${key.toUpperCase()} に届く`);
      await until(async () => !(await page.locator('.scx-state .run').count()), '欄の読み込みが終わる');
      await shot(`8-context-${key}`);
      const leaked = commands(fixture.proxy.since(mark)[other], aux).map(call => call.command);
      assert.deepEqual(leaked, [], `${key.toUpperCase()} の欄の読み取りがもう一方に届いた`);
      await page.keyboard.press('Escape');
    }
  });

  // 保存先を共有している 2 台では、チャンネルは共有の物で、その設定（作業フォルダー）は自分のホストの物。A の動きはここで確かめ、
  // そのホストだけが持つチャンネル（組織のクラウド）の設定は、下で確かめる
  const openSettings = async (row, beforePick) => {
    await page.locator('#faceChannels').click();
    await row.waitFor(WAIT);
    await row.hover();
    await row.locator('.row-more').first().click();
    await page.getByText('チャンネルの設定', { exact: true }).click();
    const settings = page.locator('.ch-settings[open]');
    await settings.waitFor(WAIT);
    beforePick?.();
    await settings.locator('.cs-pick').click();
    return settings.locator('.cs-pop');
  };
  const browseOther = pop => pop.getByRole('button', { name: /ほかのフォルダーを開く/ }).click();
  const folderDialogs = () => page.evaluate(() => window.__folderDialogs);

  await scenario('3 自分のホストの設定の「最近」と OS のフォルダー選択は今までどおり', async () => {
    await page.setViewportSize({ width: 1360, height: 860 });
    const pop = await openSettings(page.locator('#groups .thread-channel .chsec-head').filter({ hasText: a.channel.name }));
    await pop.locator(`button[title="${A.cwd}"]`).waitFor(WAIT);
    assert.equal(await pop.locator(`button[title="${B.cwd}"]`).count(), 0, 'A の設定の「最近」に B のフォルダーが出る');
    await shot('3-recent-a');
    const dialogs = await folderDialogs();
    await browseOther(pop);
    await until(async () => (await folderDialogs()) === dialogs + 1, 'A では OS のフォルダー選択を開く');
  });

  await page.close();
  cloud = await startCloudScreenFixture({ state: 'ready', conversations: [{ id: 'cloud-chat', title: 'cloud chat', text: 'CLOUD CONVERSATION' }] });
  const C = cloud.cloud;
  await mkdir(path.join(C.cwd, 'b-only-dir'), { recursive: true });
  const invoke = (op, args) => C.client.cmd('invoke', { op, args });
  const bot = await invoke('bots.create', { name: 'CloudOwl', icon: '🦉', backend: 'pleiad-agent', persona: 'fixture' });
  const channel = await invoke('channels.create', { name: 'cloud-room', cwd: C.cwd, members: [bot.id] });
  page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(cloud.initScript());
  await page.addInitScript(folderDialogSpy);
  await page.goto(cloud.url);
  await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
  const again = page.getByRole('button', { name: 'あとで', exact: true });
  if (await again.isVisible()) await again.click();
  await chooseOrganization(page, cloud.orgName);

  await scenario('3 ほかのホストの設定の「最近」と一覧はそのホストのもの。手元の OS のフォルダー選択は開かない', async () => {
    // チャンネルに移った時の脇の一覧も listSessions を使う。「最近」を開く直前から測る。
    let recentMark;
    const pop = await openSettings(page.locator(`[data-key^="c:${C.hostId}"][data-key$="${channel.id}"]`),
      () => { recentMark = cloud.proxy.mark(); });
    await pop.locator(`button[title="${C.cwd}"]`).waitFor(WAIT);
    const recent = commands(cloud.proxy.since(recentMark).remote, ['listSessions']);
    assert.ok(recent.length && recent.every(({ args }) => args.delta && args.paged && args.window > 0),
      'B の「最近」は会話一覧の先頭ページだけを頼む ' + JSON.stringify(recent.map(({ args }) => [args.delta, args.paged, args.window, args.listed])));
    assert.equal(await pop.locator(`button[title="${cloud.local.cwd}"]`).count(), 0, 'B の設定の「最近」に A のフォルダーが出る');
    await shot('3-recent-b');
    const dialogs = await folderDialogs();
    const mark = cloud.proxy.mark();
    await browseOther(pop);
    await pop.locator('.cbrowse').getByText('b-only-dir').waitFor(WAIT);
    await shot('3-browse-b');
    assert.equal(await folderDialogs(), dialogs, 'B の設定で手元の OS のフォルダー選択を開いた');
    assert.ok(commands(cloud.proxy.since(mark).remote, ['listDirs']).length, 'listDirs が B に届かない');
    assert.deepEqual(commands(cloud.proxy.since(mark).local, ['listDirs']), [], 'listDirs が A に届いた');
  });

  if (pageErrors.length) failures.push(`画面の例外: ${pageErrors.join(' / ')}`);
} finally {
  await browser?.close().catch(() => {});
  await cloud?.close();
  await fixture.close();
  await desktop.stop().catch(() => {});
  await rm(desktopDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

console.log(results.join('\n'));
if (failures.length) {
  console.log(failures.map(line => `FAIL  ${line}`).join('\n'));
  process.exit(1);
}
console.log('PASS');
process.exit(0);
