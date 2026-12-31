import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRoot, openMain, waitUntil } from '../lib/child-modal-rig.mjs';
import { browserExpression, runBrowserCase } from '../lib/run-browser-case.mjs';

await runBrowserCase('file-menu.cjs', {
  evaluate: true,
  viewport: { width: 1360, height: 860 },
  async beforeOpen(rig) {
    await makeRoot(rig);
    const dirA = path.join(rig.base, 'work-a');
    const dirB = path.join(rig.base, 'work-b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(path.join(dirA, 'proof.md'), '# proof a\n\norigin-a-proof\n');
    fs.writeFileSync(path.join(dirB, 'proof.md'), '# proof b\n\nother-b-proof\n');
    const a = (await rig.client.runTurn({ backend: 'fake', cwd: dirA, prompt: 'echo:確認してください。[proof](./proof.md)' })).sessionId;
    const b = (await rig.client.runTurn({ backend: 'fake', cwd: dirB, prompt: 'echo:会話Bです。' })).sessionId;
    await rig.client.cmd('invoke', { op: 'todos.add', args: { sessionId: a, items: [{ title: 'ファイルを確認してください', humanWaiting: true }] } });
    await waitUntil(
      async () => (await rig.client.cmd('invoke', { op: 'notifications.waits', args: {} })).items.find(row => row.wait?.ask === 'text' && row.wait.askedIn),
      'wait with askedIn', 10_000, 100,
    );
    return { a, b, dirA };
  },
  async afterOpen(rig, { a, b, dirA }) {
    const { page } = rig;
    // 会話 A で「あなた待ち」の詳細を開き、開いたまま会話 B へ移ってから ./proof.md を左クリックする
    await openMain(rig, a);
    await page.locator('.wbar[aria-controls="main-waits"]').click();
    const list = page.locator('.waits-list:not([hidden])');
    await list.waitFor({ state: 'visible' });
    await list.locator('.wact').first().click();
    const detail = page.locator('.wd:not([hidden])').last();
    const link = detail.locator('[data-file-path]').first();
    await link.waitFor({ state: 'visible' });
    await openMain(rig, b);
    assert.equal(await detail.isVisible(), true, 'detail stays open after switching to B');
    await link.click();

    const waitPreviewText = (needle, label) => waitUntil(async () => {
      for (const handle of await page.$$('iframe')) {
        const src = await handle.getAttribute('src') ?? '';
        if (!src.includes(`/_pleiad/s/${a}/file`) || !await handle.isVisible()) continue;
        const box = await handle.boundingBox();
        if (!box || box.width < 200) continue;
        const text = await (await handle.contentFrame())?.locator('body').innerText().catch(() => '') ?? '';
        if (text.includes(needle)) return text;
      }
      return null;
    }, label, 12_000, 150);

    const shown = await waitPreviewText('origin-a-proof', 'other conversation preview opens A content');
    assert.equal(shown.includes('other-b-proof'), false, 'must not open B content');
    assert.equal(await page.evaluate(() => document.body.innerText.includes('開けませんでした')), false, 'must not show INVALID error toast');

    // 開いたまま A のファイルを書き換えると表示が追従し、タブも閉じられる
    fs.appendFileSync(path.join(dirA, 'proof.md'), '\nupdated-a-proof\n');
    await waitPreviewText('updated-a-proof', 'preview follows updates after opening from B');
    const close = page.locator('.bu-tab:visible .bu-tab-close').first();
    if (await close.count()) await close.click();

    // 上の試験で開いたタブ・詳細・表示中の会話を持ち越さず、画面を開き直してから右クリックのメニューの試験へ進む
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(rig.url);
    await page.waitForSelector('#groups .row[data-session]');
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());

    const prepare = browserExpression('browser-unify-nochrome.cjs');
    await prepare(page);
  },
});
