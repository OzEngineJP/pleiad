import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { open } from '../lib/ws-client.mjs';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const dir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-thread-links-'));
const desktop = await startDesktopHosts(dir);
let fixture, browser;
try {
  fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep, prefs: { rowsNoticeShown: ['relay'] } },
    remoteOptions: [{ join: desktop.join, prefs: { rowsNoticeShown: ['relay'] } }] });
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  for (const side of ['local', 'remote']) {
    const { client, server } = fixture[side];
    // 中継への接続後に画面が受け取るホスト ID でリンクを作る。
    const connected = await open(server);
    const hostId = connected.ready.hostId;
    connected.close();
    const invoke = (op, args) => client.cmd('invoke', { op, args });
    const { id: channelId } = await invoke('channels.create', { name: 'links-' + side });
    const post = (text, threadId) => invoke('channels.post', { channelId, text, threadId });
    const root = await post('長いスレッド');
    for (let i = 1; i <= 20; i++) await post('前の返信 ' + i, root.id);
    const target = await post('移動先の古い返信', root.id);
    for (let i = 1; i <= 80; i++) await post('その後の返信 ' + i, root.id);
    const dest = '#pleiad/channels/channel/' + channelId + '/' + root.id + '?msg=' + target.id;
    const origin = fixture.proxy.origin + '/';
    const same = await post(origin + '?host=' + hostId + dest, root.id);
    const other = await post('別のスレッド');
    const named = await post('[古い返信へ](' + origin + dest + ')', other.id);
    const archive = await post('保管したスレッド');
    const reply = await post('保管した返信', archive.id);
    await invoke('channels.organizeThreads', { action: 'moveThread', channelId, threadId: archive.id, statusId: 'archive' });

    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
    page.setDefaultTimeout(9000);
    await desktop.attach(page);
    await page.addInitScript(multiHostInitScript(fixture));
    await page.goto(fixture.url + '#pleiad/channels/channel/' + channelId);
    await page.locator('html[data-agent-gate="off"]').waitFor();
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
    const feed = page.locator('[data-key="c:' + channelId + '"]');
    const message = id => page.locator('#chThread [data-post-id="' + id + '"]');
    const shot = async name => {
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, side + '-' + name + '.png') });
    };
    async function check(name, expected, mark, threadId, around) {
      await expected.waitFor();
      const calls = fixture.proxy.since(mark);
      const reads = key => calls[key].filter(c => c.args?.op === 'channels.read' && c.args.args.threadId === threadId);
      assert.equal(reads(side === 'local' ? 'remote' : 'local').length, 0, name);
      assert.ok(reads(side).some(c => c.args.args.around === around), name);
      await page.waitForFunction(id => {
        const node = document.querySelector('#chThread [data-post-id="' + id + '"]');
        if (!node) return false;
        const box = node.getBoundingClientRect(), log = node.closest('.th-log').getBoundingClientRect();
        return box.bottom > log.top && box.top < log.bottom;
      }, await expected.getAttribute('data-post-id'));
      await shot(name);
    }
    for (const [name, thread, source, selector] of [
      ['card', root, same, '.msg-ref'], ['link', root, same, 'a.msg-link'], ['named', other, named, 'a'],
    ]) {
      await feed.click();
      await page.locator('#chFeed [data-post-id="' + thread.id + '"] .thread-summary').click();
      const from = message(source.id);
      await from.locator('.msg-ref').filter({ hasText: '移動先の古い返信' }).waitFor();
      const mark = fixture.proxy.mark();
      assert.equal(await message(target.id).count(), 0);
      if (name === 'card') {
        const prevented = await from.locator(selector).evaluate(card => {
          const selection = document.getSelection();
          selection.selectAllChildren(card);
          const accepted = card.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          selection.removeAllRanges();
          return !accepted;
        });
        assert.equal(prevented, false, '文字選択中のクリックは移動に使わない');
      }
      await from.locator(selector).first().click();
      await check(name, message(target.id).and(page.locator('.flash')), mark, root.id, target.id);
    }
    await feed.click();
    await page.locator('#channelsView .top .ch-view-seg [data-view=board]').click();
    const group = page.locator('.bd-host [data-board-group="archive"]');
    await group.locator('.bd-col-head').click();
    const mark = fixture.proxy.mark();
    await group.locator('[data-thread="' + archive.id + '"]').click();
    await check('archive', message(reply.id), mark, archive.id);
    await page.close();
  }
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
