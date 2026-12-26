// 最初の案内の保存先と作業ディレクトリを、実際のスタイルを適用した画面で比べる。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-first-place-'));
let server, browser;
try {
  server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PLUS: '0' } });
  const client = await open(server);
  try { await client.cmd('authLogin', { backend: 'fake' }); } finally { client.close(); }
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}`);
  await page.locator('#onboardingPlace .onboarding-cwd-path').waitFor({ timeout: 8000 });
  const styles = await page.evaluate(() => {
    const style = selector => getComputedStyle(document.querySelector(selector));
    return { gap: style('#onboardingPlace').marginTop, normal: style('#onboardingPlace').fontFamily,
      name: style('#onboardingPlace .onboarding-cwd-path').fontFamily, path: style('#onboardingCwdPath').fontFamily };
  });
  assert.equal(styles.gap, '16px');
  assert.equal(styles.name, styles.normal);
  assert.notEqual(styles.path, styles.normal);
} finally {
  await browser?.close();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10 });
}
