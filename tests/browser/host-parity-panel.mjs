// 主の窓の右パネルで、手元のホストの会話と別のホストの会話に同じ操作をして、同じ結果になるかを確かめる
// （HTML のプレビュー・コメント・書き込み・保存・新しいタブ・アドレス欄・タブの移動・ツリー・git・プラグインのページ）。
// 本物のサーバー 2 台・本物の中継・本物の端末内プロキシと、1 つの画面。偽物は Electron の IPC の口だけ（tests/lib/desktop-hosts.mjs）。
// 埋め込みの境界は tests/browser/host-page-origin.mjs が見る。
//
//   node tests/browser/host-parity-panel.mjs [画像を置くフォルダー]
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { seedPageHost } from '../lib/host-page-fixture.mjs';
import { startMultiHostScreenFixture } from '../lib/multi-host-screen.mjs';
import { waitUntil } from '../lib/child-modal-rig.mjs';

const WAIT = { timeout: 10_000 }; // wait: 2 台のサーバーと中継ごしのページの読み込みの上限
const shots = process.argv[2] ? path.resolve(process.argv[2]) : '';
const dir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-host-parity-panel-'));
const desktop = await startDesktopHosts(dir);
let fixture, browser;
const results = {}, failures = [];
try {
  const prefs = { rowsNoticeShown: ['relay'] };
  fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep, prefs }, remoteOptions: [{ join: desktop.join, prefs }] });
  const hosts = [];
  for (const [label, host] of [['near', fixture.local], ['far', fixture.remote]]) {
    const seed = await seedPageHost(host, label), note = path.posix.join(host.cwd, `${label}-note.md`);
    await writeFile(note, `# NOTE ${label}\n\n[同じフォルダーの資料](./${label}-report.html)\n`);
    hosts.push({ ...seed, note, host, hostId: host === fixture.remote ? host.hostId : null });
  }

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
  page.setDefaultTimeout(WAIT.timeout);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', dialog => dialog.accept());   // 書きかけのあるタブを閉じる確認
  await desktop.attach(page);
  await page.addInitScript(`try { localStorage.setItem('pleiad-side', JSON.stringify({ filter: { host: null } })); } catch {}`);
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor();
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  if (shots) await mkdir(shots, { recursive: true });

  for (const host of hosts) {
    const { label, sessionId } = host, seen = results[label] = {};
    const plain = text => text.replaceAll(label, 'X').replaceAll(host.host.name, 'HOST').trim();
    /** 右パネルに見えているページ（別ホストのものは、外枠の中の枠） */
    async function shown(kind, text) {
      return waitUntil(async () => {
        for (const frame of page.frames()) {
          if (!frame.url().includes(`/_pleiad/s/${encodeURIComponent(sessionId)}/${kind}`)) continue;
          const at = await (await frame.frameElement()).boundingBox().catch(() => null);
          if (at?.width && (!text || (await frame.locator('body').innerText()).includes(text))) return frame;
        }
        return null;
      }, `${label}: ${kind} page ${text ?? ''}`, WAIT.timeout);
    }
    const tabs = async () => (await page.locator('.bu-tab').evaluateAll(all => all.map(tab => `${tab.classList.contains('on') ? '*' : ''}${tab.textContent}`))).map(plain);
    const button = name => page.locator(`.bu-chrome button[aria-label="${name}"]:visible`).first();
    const tray = page.locator('#commentTray .pv-c-row');
    async function step(name, run) {
      try { seen[name] = await run(); } catch (error) { seen[name] = { error: String(error.message).split('\n')[0] }; }
      if (shots) await page.screenshot({ path: path.join(shots, `panel-${name.split(' ')[0]}-${label}.png`) });
    }
    async function address(value) {
      await page.locator('.bu-crumbs').click();
      await page.locator('.bu-address-input').fill(value);
      await page.keyboard.press('Enter');
    }

    await page.locator('#faceChats').click();
    await page.locator(host.hostId ? `[data-remote-session="${sessionId}"][data-host="${host.hostId}"]` : `#groups .row[data-session="${sessionId}"]`).first().click();
    const link = page.locator(`#log a[data-file-path$="${label}-report.html"]`).first();
    await link.waitFor();

    let html = null;
    await step('17a HTML をプレビューで開く', async () => {
      await link.click();
      html = await shown('file', `${label}-report.html`);
      const paper = html.frameLocator('iframe').first();
      await paper.locator('h1').waitFor();
      return { text: plain(await paper.locator('h1').innerText()), tabs: await tabs(), tools: await html.locator('.pv-tools button').evaluateAll(all => all.map(tool => [tool.ariaLabel, tool.disabled])) };
    });
    const paint = async (key, tool, act) => {
      const stage = html.locator('.pv-stage');
      await waitUntil(async () => !await html.locator(`.pv-tools button[aria-label="${tool}"]`).isDisabled(), `${tool} enabled`, WAIT.timeout);
      await stage.evaluate(node => node.focus());
      await page.keyboard.press(key);
      await waitUntil(async () => await html.locator(`.pv-tools button[aria-label="${tool}"]`).getAttribute('aria-pressed') === 'true', `${tool} chosen`, WAIT.timeout);
      const box = await stage.boundingBox();
      await act(box);
    };
    await step('17b コメントを付ける', async () => {
      await paint('c', 'コメント', box => page.mouse.click(box.x + 120, box.y + 70));
      await page.keyboard.type('ここを直す');
      await tray.first().waitFor();
      await waitUntil(async () => (await page.locator('#commentTray').innerText()).includes('ここを直す') || await page.locator('#commentTray textarea, #commentTray input').evaluateAll(all => all.some(el => el.value === 'ここを直す')), 'comment text in the tray', WAIT.timeout);
      return { rows: await tray.count(), count: await html.locator('.pv-clist-btn .n').innerText() };
    });
    await step('17c 書き込みをする', async () => {
      await page.keyboard.press('Escape');
      await paint('r', '四角', async box => { await page.mouse.move(box.x + 60, box.y + 60); await page.mouse.down(); await page.mouse.move(box.x + 220, box.y + 110, { steps: 6 }); await page.mouse.up(); });
      await waitUntil(async () => await tray.count() === 2, 'ink row in the tray', WAIT.timeout);
      return plain(await page.locator('#commentTray').innerText());
    });
    await step('17d 束から書き込みを外す', async () => {
      await page.locator('#commentTray .pv-c-row.ink .pv-c-del').first().click();
      await waitUntil(async () => await tray.count() === 1 && await html.locator('.pv-clist-btn .n').innerText() === '1', 'ink removed', WAIT.timeout);
      return true;
    });
    await step('17e コメントを付けて送る', async () => {
      await page.locator('#prompt').fill('直してください');
      await page.locator('#send').click();
      await waitUntil(async () => await tray.count() === 0, 'tray cleared', WAIT.timeout);
      const sent = await waitUntil(async () => {
        const text = await page.locator('#log').innerText();
        return text.includes('直してください') && text.slice(text.lastIndexOf('直してください') - 400);
      }, 'the comment reached the host', WAIT.timeout);
      await waitUntil(async () => await html.locator('.pv-clist-btn .n').innerText() === '', 'page cleared', WAIT.timeout);
      return { comment: sent.includes('ここを直す'), file: sent.includes(`${label}-report.html`) };
    });
    await step('17f 保存する', async () => {
      await html.locator('.pv-more').click();
      const menu = html.locator('.pv-menu [role^=menuitem]');
      await menu.first().waitFor();
      const items = await menu.allInnerTexts();
      const download = page.waitForEvent('download', WAIT).then(async file => ({ name: plain(file.suggestedFilename()), text: plain(await readFile(await file.path(), 'utf8')) }));
      download.catch(() => {});
      await menu.filter({ hasText: /^保存/ }).first().click();
      return { items, saved: await download };
    });
    await step('17g 開いているファイルが変わったら読み直す', async () => {
      await writeFile(host.html, `<!doctype html><title>${label}</title><h1>CHANGED ${label}</h1>`);
      // 書き込みをしたタブは勝手に読み直さず、押すと読み直す行を出す
      await page.locator('.bu-page-update-bar button').click();
      await html.frameLocator('iframe').first().locator('h1', { hasText: 'CHANGED' }).waitFor();
      return true;
    });

    await step('18a 新しいタブ', async () => {
      await button('新しいタブ').click();
      const fresh = await shown('new', `${label}-report.html`);
      return { tabs: await tabs(), heads: await fresh.locator('h2').allInnerTexts(), shortcuts: (await fresh.locator('.shortcut').allInnerTexts()).map(text => text.replace(/\d+/, 'N')) };
    });
    await step('18b アドレス欄からパスで開く', async () => {
      await address(host.note);
      const note = await shown('file', `NOTE ${label}`);
      return { tabs: await tabs(), title: plain(await note.locator('h1').first().innerText()), crumb: plain(await page.locator('.bu-crumb').last().innerText()) };
    });
    await step('18c ページのリンク・戻る・進む', async () => {
      await (await shown('file', `NOTE ${label}`)).getByText('同じフォルダーの資料').click();
      await shown('file', `${label}-report.html`);
      const moved = await tabs();
      if (moved.length === 2 && !moved[1].startsWith('*')) return { moved };   // もう開いているファイルは、そのタブへ移る
      await button('戻る').click();
      await shown('file', `NOTE ${label}`);
      const back = await tabs();
      await button('進む').click();
      await shown('file', `${label}-report.html`);
      return { moved, back, forward: await tabs() };
    });
    await step('18d タブを選ぶ・閉じる', async () => {
      await page.locator('.bu-tab-pick', { hasText: 'note.md' }).click();
      await shown('file', `NOTE ${label}`);
      const picked = await tabs();
      await page.locator('.bu-tab', { hasText: 'report.html' }).locator('.bu-tab-close').click();
      await waitUntil(async () => (await tabs()).length === 1, 'tab closed', WAIT.timeout);
      return { picked, left: await tabs() };
    });
    await step('18e ツリーから開く', async () => {
      await button('フォルダーツリー').click();
      const tree = page.locator('#browser-explorer');
      await tree.getByText(`${label}-photo.png`).waitFor();
      const names = (await tree.innerText()).split('\n').map(plain).filter(Boolean).sort();
      await tree.getByText(`${label}-photo.png`).click();
      await (await shown('file', `${label}-photo.png`)).locator('.pv-head').waitFor();
      return { names, tabs: await tabs() };
    });
    await step('18f 変更（git）のページ', async () => {
      await button('新しいタブ').click();
      await (await shown('new')).locator('.shortcut[data-kind=git]').click();
      const git = await shown('git', `${label}-note.md`);
      return { tabs: await tabs(), text: plain(await git.locator('body').innerText()).split('\n').filter(Boolean).slice(0, 12) };
    });
    await step('18g プラグインのページ', async () => {
      await button('新しいタブ').click();
      await (await shown('new')).locator('.shortcut[data-kind=plugins]').click();
      const plugins = await shown('plugins');
      await plugins.locator('h1, h2, .empty').first().waitFor();
      return { tabs: await tabs(), head: plain((await plugins.locator('body').innerText()).split('\n')[0]) };
    });
    await step('18h 会話を行き来してもタブが残る', async () => {
      const before = await tabs();
      await page.locator(host.hostId ? `[data-remote-session="${host.parentId}"]` : `#groups .row[data-session="${host.parentId}"]`).first().click();
      await waitUntil(async () => JSON.stringify(await tabs()) !== JSON.stringify(before), 'other conversation', WAIT.timeout);
      await page.locator(host.hostId ? `[data-remote-session="${sessionId}"]` : `#groups .row[data-session="${sessionId}"]`).first().click();
      if (!await page.locator('.bu-tab').first().isVisible()) await page.locator('#browserEntry, [data-entry=browser]').first().click();
      await waitUntil(async () => (await tabs()).length === before.length, 'tabs are back', WAIT.timeout);
      return { before, after: await tabs() };
    });
  }

  for (const name of Object.keys(results.near)) {
    try {
      assert.ok(results.near[name] && !results.near[name].error, '手元の会話で動かない');
      assert.deepEqual(results.far[name], results.near[name], '別のホストの会話で結果が違う');
      console.log(`PASS  ${name}`);
    } catch (error) {
      failures.push(name);
      console.log(`FAIL  ${name}\n      near ${JSON.stringify(results.near[name])}\n      far  ${JSON.stringify(results.far[name])}\n      ${error.message.split('\n')[0]}`);
    }
  }
  if (pageErrors.length) { failures.push('page errors'); console.log(`FAIL  画面の例外 ${pageErrors.slice(0, 3).join(' / ')}`); }
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
console.log(failures.length ? `失敗 ${failures.length}: ${failures.join('、')}` : '全て通過');
process.exit(failures.length ? 1 : 0);
