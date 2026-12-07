import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../lib/server.mjs';

const release = 'a'.repeat(64);
const startup = `/_app/releases/${release}/startup.json`;
const tenant = { id: '10000000-0000-0000-0000-000000000001', kind: 'personal', name: 'Personal', role: 'owner' };
const dataDir = await mkdtemp(path.join(tmpdir(), 'pleiad-plus-host-language-'));
let host;
try {
  host = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' } });
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  try {
    for (const { locale, saved, expected } of [
      { locale: 'ja', expected: 'クラウドのホストを起動しています…' },
      { locale: 'en-US', expected: 'Starting the cloud host…' },
      { locale: 'en-US', saved: 'ja', expected: 'クラウドのホストを起動しています…' },
      { locale: 'ja', saved: 'en', expected: 'Starting the cloud host…' },
    ]) {
      const page = await browser.newPage({ locale });
      if (saved) await page.addInitScript(lang => {
        localStorage.setItem('pleiad-lang', lang);
        localStorage.setItem('pleiad-lang-source', 'explicit');
      }, saved);
      await page.route('**/?token=*', async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace('<head>', `<head><meta name="pleiad-plus-startup" content="${startup}">`);
        await route.fulfill({ response, body });
      });
      await page.route('**' + startup, route => route.fulfill({ json: { release, api: { browser: 1 } } }));
      await page.route('**/session', route => route.fulfill({ json: {
        accountId: 'fixture', csrf: 'fixture', appApi: { browser: 1 }, tenants: [tenant], cloudEnabled: true,
      } }));
      await page.route('**/session/hosts?*', route => route.fulfill({ json: { hosts: [] } }));
      // Hold the wake response so the browser remains on the starting notice.
      await page.route('**/session/cloud-host/*/wake', () => {});
      await page.goto(`http://127.0.0.1:${host.port}/?token=${host.token}`);
      assert.equal(await page.evaluate(() => navigator.language), locale);
      // Opening no longer wakes the cloud: the stopped notice comes first, and only its button starts it.
      await page.locator('#connNote[data-kind="host"]').waitFor({ timeout: 10_000 });
      await page.locator('#connNote button').first().click();
      const notice = page.locator('#connNote[data-kind="wait"]');
      await notice.waitFor({ timeout: 10_000 });
      assert.equal((await notice.innerText()).trim(), expected, `browser locale ${locale}, saved language ${saved ?? 'unset'}`);
      console.log(`PASS browser locale ${locale}, saved language ${saved ?? 'unset'}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await host?.stop();
  await rm(dataDir, { recursive: true, force: true, maxRetries: 4 });
}
