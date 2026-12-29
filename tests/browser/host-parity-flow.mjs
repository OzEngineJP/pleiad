// 手元（A）とほかのホスト（B）で、続きの操作が会話とホストを保つかを同じ手順で確かめる画面試験。
// 土台は tests/lib/multi-host-screen.mjs。各ホストにフォルダー・文書・bot のスレッドを置き、手元の会話を 1 つ開いた後で同じ操作をする。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const WAIT = { timeout: 20_000 }; // wait: 2 台のサーバーと画面の起動をまたぐ上限
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label, { timeout = 20_000 } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await sleep(150); // wait: サーバー側のターンの終わりと画面の描き直しを待つ短い間隔
  }
  throw new Error(`timeout: ${label}`);
}

/** ホストごとに、フォルダー（中に 2 ファイル）・リンクを持つ文書・そのリンクを載せたスレッドを 2 本作る */
async function seed(host, key) {
  const invoke = (op, args) => host.client.cmd('invoke', { op, args });
  const names = { folder: `folder-${key}`, inner: `inner-${key}.txt`, other: `other-${key}.txt`, doc: `doc-${key}.md`, linked: `linked-${key}.txt` };
  await mkdir(path.join(host.cwd, names.folder));
  await writeFile(path.join(host.cwd, names.folder, names.inner), `INNER ${key}\n`);
  await writeFile(path.join(host.cwd, names.folder, names.other), `OTHER ${key}\n`);
  await writeFile(path.join(host.cwd, names.linked), `LINKED ${key}\n`);
  await writeFile(path.join(host.cwd, names.doc), `# doc ${key}\n\n[to-${names.linked}](${names.linked})\n`);
  const bot = await invoke('bots.create', { name: `Owl${key}`, icon: '🦉', backend: 'fake', persona: 'flow fixture' });
  const channel = await invoke('channels.create', { name: `flow-${key}`, purpose: 'flow fixture', members: [bot.id] });
  const thread = async (label) => {
    const text = `@Owl${key} echo:${label} [open-folder](${host.cwd}/${names.folder}) [open-doc](${host.cwd}/${names.doc})`;
    const root = await invoke('channels.post', { channelId: channel.id, text });
    const at = { channelId: channel.id, threadId: root.id };
    const sessionId = await until(async () => {
      const read = await invoke('channels.read', at);
      return read.posts.some(post => post.id !== root.id) && read.threads[0]?.sessions?.[bot.id];
    }, `${key} ${label} thread session`);
    return { threadId: root.id, sessionId };
  };
  await invoke('routines.create', { name: '起動' + key, prompt: 'echo:test', channelId: channel.id,
    botId: bot.id, trigger: { kind: 'webhook' }, paused: true });
  return { key, names, channel, invoke, first: await thread('first'), second: await thread('second') };
}

const desktopDir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-desktop-hosts-'));
const desktop = await startDesktopHosts(desktopDir);
const fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep },
  remoteOptions: [{ prefs: { rowsNoticeShown: ['relay'] }, join: desktop.join }] });
let browser;
const failures = [];
try {
  const a = await seed(fixture.local, 'a');
  const b = await seed(fixture.remote, 'b');
  // 手元の別の会話。どの操作でも、この会話の下書きは空のまま
  const { sessionId: chatSession } = await fixture.local.client.runTurn({ backend: 'fake', cwd: fixture.local.cwd, prompt: 'echo:OTHER CHAT' });
  const { sessionId: remoteChat } = await fixture.remote.client.runTurn({ backend: 'fake', cwd: fixture.remote.cwd, prompt: 'echo:REMOTE CHAT' });

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await desktop.attach(page);
  await page.addInitScript(multiHostInitScript(fixture));
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();

  const panel = page.locator('#filePreview');
  const content = panel.locator('.file-preview-content').first();
  const useButton = panel.locator('[data-file-control="use"]');
  const threadFiles = page.locator('#thPrompt .md-att');
  const chatFiles = page.locator('#prompt .md-att');
  const useItem = page.getByRole('menuitem', { name: '会話で使う' });
  // 手元のスレッドのファイルはページのタブ、ほかのホストのものは右パネルの簡易プレビューで開く。同じ操作を、それぞれの面の部品で行う
  const tabPage = page.frameLocator('#filePreview iframe:visible');
  const tabMore = panel.locator('.bu-more:visible');

  async function openChat() {
    await page.locator('#faceChats').click();
    await page.locator(`#groups .row[data-session="${chatSession}"]`).click(WAIT);
    await page.locator('#thread').getByText('OTHER CHAT', { exact: false }).first().waitFor(WAIT);
  }
  async function openThread(seeded, which = 'first') {
    const { threadId } = seeded[which];
    await page.locator('#faceChannels').click();
    await page.locator('#channelsBody:not([inert])').waitFor(WAIT);
    await page.locator(`[data-key="c:${seeded.channel.id}"]`).click(WAIT);
    await page.locator(`#chFeed .post[data-post-id="${threadId}"] .thread-summary`).click(WAIT);
    await page.locator(`#chThread [data-post-id="${threadId}"]`).first().waitFor(WAIT);
  }
  async function closePanel() {
    // ページのタブの欄は ⋮ の「パネルを閉じる」、簡易プレビューは見出しの閉じる
    if (await tabMore.isVisible()) {
      await tabMore.click();
      await page.getByRole('menuitem', { name: 'パネルを閉じる' }).click(WAIT);
    } else if (await panel.isVisible()) await panel.locator('[data-file-control="close"]').click();
    await panel.waitFor({ ...WAIT, state: 'hidden' });
  }
  async function clearComposer(id) {
    await page.locator(id).click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
  }
  const link = name => page.locator('#chThread .md-link').filter({ hasText: name }).last();
  /** 「会話で使う」の後: 開いたスレッドの返信欄に入り、手元の別の会話の下書きは空のまま */
  async function landsInThread(seeded, name) {
    await threadFiles.filter({ hasText: name }).waitFor(WAIT);
    assert.equal(await threadFiles.count(), 1, '返信欄の添付は 1 つ');
    await clearComposer('#thPrompt');
    await closePanel();
    await openChat();
    assert.equal(await chatFiles.count(), 0, `手元の別の会話の下書きに入った: ${await page.locator('#prompt').textContent()}`);
    await openThread(seeded);
  }

  async function scenario(label, fn) {
    try {
      await fn();
      console.log(`PASS  ${label}`);
    } catch (error) {
      failures.push(`${label}: ${error?.stack ?? error}`);
      console.log(`FAIL  ${label}: ${String(error?.message ?? error).split(/\r?\n/).slice(0, 4).join(' / ')}`);
      // 前の場面の残りで続きが落ちないように、下書きとパネルを戻す
      await page.keyboard.press('Escape').catch(() => {});
      for (const id of ['#thPrompt', '#prompt']) if (await page.locator(id).isVisible()) await clearComposer(id).catch(() => {});
      await closePanel().catch(() => {});
    }
  }

  const surfaces = {
    local: {
      shows: text => tabPage.getByText(text, { exact: false }).first().waitFor(WAIT),
      enter: name => tabPage.getByText(name, { exact: true }).first().click(WAIT),
      follow: name => tabPage.getByRole('link', { name }).click(WAIT),
      async use() { await tabMore.click(WAIT); await useItem.click(WAIT); },
    },
    remote: {
      shows: text => content.getByText(text, { exact: false }).first().waitFor(WAIT),
      enter: name => content.getByText(name, { exact: true }).first().click(WAIT),
      follow: name => content.getByRole('link', { name }).click(WAIT),
      use: () => useButton.click(WAIT),
    },
  };

  for (const [label, seeded, surface] of [['手元', a, surfaces.local], ['ほかのホスト', b, surfaces.remote]]) {
    const { names, key } = seeded;
    await openChat();

    await scenario(`${label}: 開き直した直後のスレッドのリンクを読める`, async () => {
      await page.reload();
      await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
      await openThread(seeded);
      await link('open-doc').click(WAIT);
      await surface.shows(`doc ${key}`);
      await closePanel();
    });
    await openChat();
    await openThread(seeded);

    await scenario(`${label}: フォルダーの項目へ進んで「会話で使う」と、開いたスレッドの返信欄に入る`, async () => {
      await link('open-folder').click(WAIT);
      await surface.enter(names.inner);
      await surface.shows(`INNER ${key}`);
      await surface.use();
      await landsInThread(seeded, names.inner);
    });

    await scenario(`${label}: 文書内のリンクの先で「会話で使う」と、開いたスレッドの返信欄に入る`, async () => {
      await link('open-doc').click(WAIT);
      await surface.follow(`to-${names.linked}`);
      await surface.shows(`LINKED ${key}`);
      await surface.use();
      await landsInThread(seeded, names.linked);
    });

    await scenario(`${label}: フォルダーの項目のメニューの「会話で使う」も、開いたスレッドの返信欄に入る`, async () => {
      await link('open-folder').click(WAIT);
      if (key === 'a') {
        await surface.shows(names.other);
        await tabPage.locator('.file-row').filter({ hasText: names.other }).locator('button.more').click(WAIT);
      } else {
        await content.locator('.dir-card').filter({ hasText: names.other }).click({ ...WAIT, button: 'right' });
      }
      await useItem.click(WAIT);
      await landsInThread(seeded, names.other);
    });

    await scenario(`${label}: 別のスレッドを開いた後は、そのファイルに「会話で使う」を出さない`, async () => {
      await link('open-doc').click(WAIT);
      await surface.shows(`doc ${key}`);
      await openThread(seeded, 'second');
      // 簡易プレビューは開いたまま残る。ページのタブの欄は、移った先の会話のタブに替わって閉じることがある
      if (key === 'b') assert.ok(await panel.isVisible(), 'ファイルは開いたまま');
      if (await panel.isVisible()) {
        if (key === 'b') await useButton.waitFor({ ...WAIT, state: 'hidden' });
        const more = key === 'a' ? tabMore : panel.locator('[data-file-control="more"]');
        if (await more.isVisible()) {
          await more.click();
          await page.getByRole('menuitem').first().waitFor(WAIT);
          assert.equal(await useItem.count(), 0, '別のスレッドのメニューに「会話で使う」が出る');
          await page.keyboard.press('Escape');
        }
        await closePanel();
      }
      assert.equal(await threadFiles.count(), 0);
    });
    await openThread(seeded);
    await closePanel();
  }

  // ほかのホストの簡易プレビューだけにある進み方（手元はページのタブ）
  const { names } = b;
  const remote = surfaces.remote;
  async function openInner() {
    await link('open-folder').click(WAIT);
    await remote.enter(names.inner);
    await remote.shows('INNER b');
  }
  await openChat();
  await openThread(b);

  await scenario('ほかのホスト: ツリーで別のファイルを選んでも、開いたスレッドの返信欄に入る', async () => {
    await openInner();
    await panel.locator('[data-file-control="tree"]').click();
    await panel.locator('.file-preview-tree').getByText(names.other, { exact: true }).click(WAIT);
    await remote.shows('OTHER b');
    await remote.use();
    await landsInThread(b, names.other);
  });

  await scenario('ほかのホスト: パネルの ⋯ の「会話で使う」も、開いたスレッドの返信欄に入る', async () => {
    await openInner();
    await panel.locator('[data-file-control="more"]').click();
    await useItem.click(WAIT);
    await landsInThread(b, names.inner);
  });

  await scenario('ほかのホスト: Chats へ移ると「会話で使う」を出さず、スレッドを開き直すと出る', async () => {
    await openInner();
    await useButton.waitFor(WAIT);
    await page.locator('#faceChats').click();
    await useButton.waitFor({ ...WAIT, state: 'hidden' });
    assert.ok(await panel.isVisible(), 'ファイルは開いたまま');
    await openThread(b);
    await useButton.waitFor(WAIT);
    await closePanel();
  });

  for (const [label, seeded, sessionId] of [['手元', a, chatSession], ['ほかのホスト', b, remoteChat]]) {
    const { invoke, key } = seeded;
    await scenario(label + ': 入力欄の予定から取り消し・編集・今すぐ送信ができる', async () => {
      const at = Date.now() + 24 * 60 * 60 * 1000;
      const actions = ['取り消す', '編集', '今すぐ送る'];
      for (const [i, action] of actions.entries()) {
        await invoke('sessions.scheduleSend', { sessionId, prompt: 'echo:' + action + key, at: at + i * 60_000 });
      }
      await page.locator('#faceChats').click();
      await page.locator(seeded === a ? '#groups .row[data-session="' + sessionId + '"]' : '[data-remote-session="' + sessionId + '"]').click(WAIT);
      for (const [i, action] of actions.entries()) {
        await page.locator('#outbox').getByText(action, { exact: true }).first().click(WAIT);
        await until(async () => (await invoke('sessions.schedules', {})).length === actions.length - i - 1, action);
        if (action === '編集') await page.waitForFunction(text => {
          const prompt = document.querySelector('#prompt');
          return (prompt.value ?? prompt.textContent).includes(text);
        }, action + key, WAIT);
      }
    });
    await scenario(label + ': 外部起動用アドレスは画面を配ったホストでだけ表示する', async () => {
      await page.locator('#faceChannels').click();
      await page.locator('[data-key="c:' + seeded.channel.id + '"]').click(WAIT);
      await page.locator('button[title*="このチャンネルのルーティン"]:visible').click(WAIT);
      await page.getByText('起動' + key).filter({ visible: true }).last().click(WAIT);
      await page.locator('#rsRotateSecret').waitFor(WAIT);
      assert.equal(await page.locator('#rsWebhookUrl').isVisible(), seeded === a);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    });
  }
  assert.deepEqual(pageErrors, []);
} catch (error) {
  failures.push(`fixture: ${error?.stack ?? error}`);
} finally {
  await browser?.close().catch(() => {});
  await fixture.close();
  await desktop.close();
  await rm(desktopDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
if (failures.length) throw new Error(`host parity flow failures:\n${failures.join('\n')}`);
console.log('host parity flow passed');
