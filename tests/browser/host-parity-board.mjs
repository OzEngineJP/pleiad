// npm run build:web && node tests/browser/host-parity-board.mjs
// ボードとスレッドで、手元（A）とほかのホスト（B）の同じ操作が同じ結果になることを確かめる。
//   印    ボードを開いたまま裏の仕事が増減すると、投稿を読んでいないカードも読んだカードも印が追う
//   操作  投稿を読んでいないカードの改名・状態の変更・新しい状態・アーカイブ・戻すが、そのスレッドのホストへ届く
//   中断  ほかのホストの今の状態を読めないときは、印の無い停止を送らない
// SHOTS=<フォルダー> を付けると画面を残す。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { open } from '../lib/ws-client.mjs';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';
import { scrubInheritedEnv } from '../lib/inherited-env.mjs';

scrubInheritedEnv();
const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
const forever = 'shell:' + JSON.stringify({ name: 'start', arguments: { command: `${node} -e "setInterval(() => {}, 1000)"` } });
const menu = '.pop.menu.shared-popover';
const child = '.pop.menu.shared-menu-child';

const until = async (fn, label, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await new Promise(r => setTimeout(r, 200));
  }
};

const dir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-parity-board-'));
const desktop = await startDesktopHosts(dir);
let fixture, browser;
const clients = [];
const failures = [];
const menus = {};   // 側 → 投稿を読んでいないカードのメニューの項目と、押せるか（A と B で同じになる）
try {
  fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep, prefs: { rowsNoticeShown: ['relay'] } },
    remoteOptions: [{ join: desktop.join, prefs: { rowsNoticeShown: ['relay'] } }] });
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  if (process.env.SHOTS) await mkdir(process.env.SHOTS, { recursive: true });

  for (const side of (process.env.SIDES ?? 'local,remote').split(',')) {
    const other = side === 'local' ? 'remote' : 'local';
    const host = fixture[side];
    const client = await open({ ...host.server, autoAllow: true });
    clients.push(client);
    const invoke = (op, args) => client.cmd('invoke', { op, args });
    const bot = await invoke('bots.create', { name: 'Owl-' + side, backend: 'fake' });
    const { id: channelId } = await invoke('channels.create', { name: 'parity-' + side, cwd: host.cwd, members: [bot.id] });
    const made = await invoke('channels.organizeThreads', { channelId, action: 'createStatus', name: '進行中' });
    const doing = made.changed.status.id;
    const post = (text, args = {}) => invoke('channels.post', { channelId, text, ...args });
    const sessionOf = threadId => until(async () => (await client.cmd('listSessions')).find(r => r.bot?.threadId === threadId)?.id, 'bot session');
    const jobs = async sessionId => (await client.cmd('running')).background.filter(x => x.sessionId === sessionId).flatMap(x => x.tasks);
    const idle = sessionId => until(async () => !(await client.cmd('running')).turns.some(x => x.sessionId === sessionId), 'turn end');

    const old = (await post('echo:古い依頼', { to: bot.id })).id;
    const oldSession = await sessionOf(old);
    await idle(oldSession);
    const kept = (await post('保管するカード')).id;
    await invoke('channels.organizeThreads', { action: 'moveThread', channelId, threadId: kept, statusId: 'archive' });
    for (let i = 1; i <= 30; i++) await post('後続 ' + i);
    // ボードは動きの新しい順に読むので、古い根の投稿に返信してカードを最初の頁へ出す（流れの投稿は古いまま）
    await post('古いスレッドへの返信', { threadId: old });
    const fresh = (await post('echo:新しい依頼', { to: bot.id })).id;
    const freshSession = await sessionOf(fresh);
    await idle(freshSession);
    const thread = async id => (await invoke('channels.threads', { channelId, everyRoot: true, rootIds: [id] })).threads[0];

    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
    page.setDefaultTimeout(9000);
    page.on('pageerror', e => failures.push(`${side} pageerror: ${e.message}`));
    await desktop.attach(page);
    await page.addInitScript(multiHostInitScript(fixture));
    // ほかのホストへの channels.read を捨てて、「中断」の確かめの読み直しが間に合わない状態を作る
    let dropRead = null;
    await page.routeWebSocket(url => url.searchParams.get('token') === fixture.remote.server.token, ws => {
      const server = ws.connectToServer();
      ws.onMessage(message => {
        if (dropRead && typeof message === 'string') {
          const frame = JSON.parse(message);
          if (frame.command === 'invoke' && frame.args?.op === 'channels.read' && frame.args.args?.threadId === dropRead) return;
        }
        server.send(message);
      });
    });
    await page.goto(fixture.url + '#pleiad/channels/channel/' + channelId);
    await page.locator('html[data-agent-gate="off"]').waitFor();
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
    await page.locator('#chFeed [data-post-id="' + fresh + '"]').waitFor();
    // ほかのホストの投稿が届くまでは、行だけで作った投稿が全部並ぶ。届けば、古いスレッドは読み込んだ頁の外になる
    await page.locator('#chFeed [data-post-id="' + old + '"]').waitFor({ state: 'detached' });
    await page.locator('#channelsView .top .ch-view-seg [data-view=board]').click();
    const card = id => page.locator('.bd-card[data-thread="' + id + '"]');
    const group = id => page.locator('.bd-host [data-board-group="' + id + '"]');
    await card(old).waitFor();
    const shot = async name => {
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, side + '-' + name + '.png') });
    };
    const step = async (name, run) => {
      try { await run(); console.log('PASS', side, name); }
      catch (error) {
        await shot('fail-' + name).catch(() => {});
        failures.push(`${side} ${name}: ${error.message.split('\n')[0]}`);
        console.log('FAIL', side, name, error.message.split('\n')[0]);
        await page.keyboard.press('Escape').catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
      }
    };

    // ---- 印: ボードを開いたまま、裏の仕事が 2 → 1 → 0
    const satellites = (id, n) => page.waitForFunction(([id, n]) => {
      const node = document.querySelector('.bd-card[data-thread="' + id + '"]');
      return Boolean(node) && node.querySelectorAll('.run.sat circle').length === n;
    }, [id, n]);
    for (const [name, threadId, sessionId] of [['unloaded', old, oldSession], ['loaded', fresh, freshSession]]) {
      await step('mark-' + name, async () => {
        for (let n = 1; n <= 2; n++) {
          await post(forever, { threadId, to: bot.id });
          await until(async () => (await jobs(sessionId)).length === n, 'job started');
        }
        await satellites(threadId, 2);
        await shot('mark-' + name);
        for (const left of [1, 0]) {
          await client.cmd('stopBackground', { sessionId, taskId: (await jobs(sessionId))[0].id });
          await until(async () => (await jobs(sessionId)).length === left, 'job stopped');
          await satellites(threadId, left);
        }
      });
      for (const task of await jobs(sessionId)) await client.cmd('stopBackground', { sessionId, taskId: task.id });
    }

    // ---- 操作: 投稿を読んでいないカードのメニュー
    const mark = fixture.proxy.mark();
    const openMenu = async id => {
      await card(id).hover();
      await card(id).locator('.bd-more').click();
      await page.locator(menu).waitFor();
    };
    const item = (text, scope = menu) => page.locator(scope + ' .li', { hasText: text });
    const input = () => page.locator('.pop.menu input.field').last();

    await step('menu', async () => {
      await openMenu(old);
      await shot('menu');
      menus[side] = [];
      for (const label of [/アーカイブ/, /タイトルを変更/, /作業ディレクトリをコピー/, /セッション ID をコピー/]) {
        const row = item(label);
        assert.equal(await row.count(), 1, String(label));
        menus[side].push([String(label), await row.evaluate(n => n.disabled === true || n.getAttribute('aria-disabled') === 'true' || n.classList.contains('disabled'))]);
      }
      assert.equal(menus[side].at(-1)[1], false, 'セッション ID をコピーが押せる');
      await page.keyboard.press('Escape');
    });
    await step('rename', async () => {
      await openMenu(old);
      await item('タイトルを変更').click();
      await input().fill('改名したカード');
      await input().press('Enter');
      await until(async () => (await thread(old)).title === '改名したカード', 'renamed on the host', 8000);
      await card(old).filter({ hasText: '改名したカード' }).waitFor();
    });
    await step('move', async () => {
      await openMenu(old);
      await item('状態を変更').click();
      await item('進行中', child).click();
      await until(async () => (await thread(old)).statusId === doing, 'moved on the host', 8000);
      await group(doing).locator('[data-thread="' + old + '"]').waitFor();
    });
    await step('create-status', async () => {
      await openMenu(old);
      await item('状態を変更').click();
      await item('新しい状態を作る', child).click();
      await input().fill('確認待ち');
      await input().press('Enter');
      await until(async () => {
        const row = await thread(old);
        const channel = await invoke('channels.get', { channelId });
        return channel.threadStatuses.find(s => s.id === row.statusId)?.name === '確認待ち';
      }, 'new status created and applied on the host', 8000);
    });
    await step('archive', async () => {
      await openMenu(old);
      await item(/^アーカイブ$/).click();
      await until(async () => (await thread(old)).statusId === 'archive', 'archived on the host', 8000);
    });
    const openArchive = async () => {
      const head = group('archive').locator('.bd-col-head');
      if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
      await group('archive').locator('[data-thread="' + kept + '"]').waitFor();
    };
    await step('unarchive', async () => {
      await openArchive();
      await openMenu(kept);
      await shot('menu-archived');
      await item('アーカイブから戻す').click();
      await until(async () => (await thread(kept)).statusId !== 'archive', 'restored on the host', 8000);
    });
    await step('archived-to-none', async () => {
      await invoke('channels.organizeThreads', { action: 'moveThread', channelId, threadId: kept, statusId: 'archive' });
      await openArchive();
      await openMenu(kept);
      await item('状態を変更').click();
      await item('状態なし', child).click();
      await until(async () => (await thread(kept)).statusId === '', 'moved out of the archive on the host', 8000);
    });
    await step('destination', async () => {
      const writes = fixture.proxy.since(mark)[other].filter(c => ['channels.organizeThreads', 'channels.setThreadTitle'].includes(c.args?.op));
      assert.deepEqual(writes, [], '別のホストには書いていない');
    });
    await shot('board');

    // ---- 中断
    await step('stop', async () => {
      const busy = (await post('@Owl-' + side + ' slow')).id;
      const row = async () => (await invoke('channels.read', { channelId, threadId: busy })).threads.find(t => t.threadId === busy);
      await until(async () => (await row())?.state === 'working', 'response running');
      await card(busy).click();
      const abort = page.locator('#thAbort');
      await abort.waitFor();
      const confirm = async () => {
        await abort.click();
        await page.locator('.abort-confirm button[type="submit"]').click();
      };
      if (side === 'remote') {
        const before = fixture.proxy.mark();
        dropRead = busy;
        await confirm();
        await page.locator('#thSettingsError', { hasText: '中断を確かめられませんでした' }).waitFor();
        await shot('stop-unread');
        assert.deepEqual(fixture.proxy.since(before).remote.filter(c => c.args?.op === 'channels.stopThread'), [], '停止を送らない');
        assert.equal((await row()).state, 'working', '応答は動いたまま');
        dropRead = null;
      }
      await confirm();
      await until(async () => (await row()).state !== 'working', 'stopped', 10_000);
    });

    // ---- 止まっているホストのカードは動かせない。何も起きないままにせず理由を出す（B のサーバーを止めるので最後に行う）
    if (side === 'remote') await step('offline-drag', async () => {
      await page.keyboard.press('Escape');
      client.close();
      await host.server.stop();
      fixture.proxy.setOnline(host.hostId, false);
      // 切れたと分かるまで待つ（切れているホストのカードのメニューは、開くことと ID のコピーだけ）
      await until(async () => {
        await openMenu(fresh);
        const count = await page.locator(menu + ' .li').count();
        await page.keyboard.press('Escape');
        return count === 2;
      }, 'host shown as offline');
      const before = fixture.proxy.mark();
      const from = await card(fresh).boundingBox();
      const to = await group(doing).boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + 10);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + 80, { steps: 12 });
      await page.mouse.up();
      await page.getByText('状態を変えられませんでした').first().waitFor();
      await shot('offline-drag');
      assert.deepEqual(fixture.proxy.since(before).local.filter(c => c.args?.op === 'channels.organizeThreads'), [], '手元へは送らない');
    });
    await page.close();
  }
  if (menus.local && menus.remote) assert.deepEqual(menus.remote, menus.local, 'A と B でメニューの押せる項目が同じ');
  console.log('menus', JSON.stringify(menus));
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  for (const client of clients) {
    for (const row of (await client.cmd('running').catch(() => null))?.background ?? []) {
      for (const task of row.tasks) await client.cmd('stopBackground', { sessionId: row.sessionId, taskId: task.id }).catch(() => {});
    }
    client.close();
  }
  await fixture?.close();
  await desktop.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
