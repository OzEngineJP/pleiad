// playwright-cli run-code 用の関数を試験ごとに独立したサーバーで呼ぶ。
import './source-read-guard.cjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startRig, makeRoot, delegateChild, waitChildDone, openMain } from './child-modal-rig.mjs';
import { open } from './ws-client.mjs';

const file = process.argv[2];
const name = path.basename(file, '.cjs');
const rig = await startRig({
  tag: name,
  env: { PLEIAD_WORKTREES: 'off', PLEIAD_FAKE_USAGE: '1' },
  seed(data) {
    const seed = ['mobile-boot', 'refresh-batch'].includes(name)
      ? 'tests/lib/search-seed.mjs' : 'tests/browser/' + name + '-seed.mjs';
    if (fs.existsSync(seed)) execFileSync(process.execPath, [seed, data, path.join(path.dirname(data), 'work')]);
  },
});
let helper;
try {
  const { page, browser, client, work, url } = rig;
  page.setDefaultTimeout(12_000);
  if (name === 'screencast-sharp') {
    const { default: run } = await import('../browser/screencast-sharp.cjs');
    const { createScreencastHub } = await import('../../core/browser-screencast.mjs');
    await run({ browser, createScreencastHub, check: (label, ok, detail) => assert.ok(ok, label + JSON.stringify(detail)) });
  } else {
    if (name.startsWith('channels-')) {
      await client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    }
    let parent;
    if (name === 'tools-background') {
      helper = await open({ ...rig.server, autoAllow: true });
      const script = path.join(work, 'output.cjs');
      fs.writeFileSync(script, 'let n=0; setInterval(() => console.log("checked item", ++n), 20);');
      parent = await makeRoot(rig, 'shell:' + JSON.stringify({ name: 'start', arguments: { command: 'node "' + script + '"' } }));
    } else if (name.startsWith('tools-') || name === 'markdown-rows-cases') {
      parent = await makeRoot(rig);
    }
    if (name === 'tools-delegation') {
      const child = await delegateChild(rig, parent, { title: 'sample', task: 'echo:done' });
      await waitChildDone(rig, child.taskId);
    }
    await page.goto(url);
    await page.waitForSelector('#groups .row[data-session]');
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
    if (name === 'tools-delegation') {
      await openMain(rig, parent);
      await page.locator('.tc[data-tool$=pleiad_delegate] summary').first().click();
    }
    if (name === 'tools-background') {
      await openMain(rig, parent);
      await page.locator('#workEntryButton').click();
      await page.locator('#workDialog .bg-row').filter({ hasText: 'output.cjs' }).first().click();
      await page.locator('#workBody .tc-term').filter({ hasText: 'checked item 60' }).waitFor();
    }
    // 手動用の固定 URL と WebSocket の接続先を今回のサーバーに合わせる。
    const source = fs.readFileSync(new URL('../browser/' + file, import.meta.url), 'utf8')
      .replace(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/g, url)
      .replace(/token=(mobile-boot|refresh-batch)-test/g, 'token=' + rig.server.token);
    const run = new Function('return (' + source.trim().replace(/;$/, '') + '\n)')();
    const results = name.startsWith('tools-') ? await page.evaluate(run) : await run(page);
    if (Array.isArray(results)) {
      for (const entry of results) assert.notEqual(entry?.ok, false, entry?.label ?? entry?.name);
    }
  }
} finally {
  helper?.close();
  await rig.close();
}
