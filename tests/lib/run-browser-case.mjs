// playwright-cli run-code 用の関数を試験ごとに独立したサーバーで呼ぶ。
import './source-read-guard.cjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRig, makeRoot } from './child-modal-rig.mjs';
import cases from '../browser-ci.json' with { type: 'json' };

export async function runBrowserCase(file, options = {}) {
  const { seed, settings, root, evaluate, beforeOpen, afterOpen, env, viewport } = options;
  const rig = await startRig({
    tag: path.basename(file, '.cjs'),
    env: { PLEIAD_WORKTREES: 'off', PLEIAD_FAKE_USAGE: '1', ...env },
    viewport,
    seed: seed && (data => execFileSync(process.execPath, [seed, data, path.join(path.dirname(data), 'work')])),
  });
  try {
    const { page, client } = rig;
    page.setDefaultTimeout(12_000);
    for (const [key, value] of Object.entries(settings ?? {})) {
      await client.cmd('invoke', { op: 'settings.set', args: { key, value } });
    }
    if (root) await makeRoot(rig);
    // Provide a sidebar row without completing a turn (the inbox must start empty).
    if (options.unsent) await client.cmd('newSession', { backend: 'fake', cwd: rig.work });
    const state = await beforeOpen?.(rig);
    const { url } = rig;
    await page.goto(url);
    await page.waitForSelector('#groups .row[data-session]');
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
    await afterOpen?.(rig, state);
    const run = browserExpression(file);
    const results = evaluate ? await page.evaluate(run) : await run(page, { url, work: rig.work.replaceAll('\\', '/') });
    if (Array.isArray(results)) {
      for (const entry of results) assert.notEqual(entry?.ok, false, entry?.label ?? entry?.name);
    }
  } finally {
    await rig.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  await runBrowserCase(file, cases[file]);
}

export function browserExpression(file) {
  const source = fs.readFileSync(new URL('../browser/' + file, import.meta.url), 'utf8');
  return new Function('return (' + source.trim().replace(/;$/, '') + '\n)')();
}
