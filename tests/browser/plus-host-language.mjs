import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../lib/server.mjs';
import en from '../../web/locales/en/ui.json' with { type: 'json' };

const startingJa = 'クラウドを起動しています · 1 分ほどかかります';
const startingEn = en.composer.place.startingCloud;
const release = 'a'.repeat(64);
const startup = `/_app/releases/${release}/startup.json`;
const tenant = { id: '10000000-0000-0000-0000-000000000001', kind: 'personal', own: true, name: 'Personal', role: 'owner' };
const dataDir = await mkdtemp(path.join(tmpdir(), 'pleiad-plus-host-language-'));
let host;
try {
  host = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' } });
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  try {
    for (const { locale, saved, expected } of [
      { locale: 'ja', expected: startingJa },
      { locale: 'en-US', expected: startingEn },
      { locale: 'en-US', saved: 'ja', expected: startingJa },
      { locale: 'ja', saved: 'en', expected: startingEn },
    ]) {
      const label = `browser locale ${locale}, saved language ${saved ?? 'unset'}`;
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
      // Hold the wake response so the cloud startup message stays visible.
      let wakes = 0;
      await page.route('**/session/cloud-host/*/wake', () => { wakes += 1; });
      await page.goto(`http://127.0.0.1:${host.port}/?token=${host.token}`);
      assert.equal(await page.evaluate(() => navigator.language), locale);
      // Opening neither announces a stopped cloud nor wakes it.
      await page.locator('#prompt').waitFor({ timeout: 10_000 });
      await page.waitForTimeout(1500);
      assert.equal(await page.locator('#connNote[data-kind="host"], #connNote[data-kind="wait"]').count(), 0, `no stopped/starting notice on open: ${label}`);
      assert.equal(wakes, 0, `opening does not wake the cloud: ${label}`);
      // Sending wakes the cloud and shows the localized startup message below the sent text.
      await page.fill('#prompt', 'hello');
      await page.click('#send');
      const status = page.locator('.outbox-status').first();
      await status.waitFor({ timeout: 10_000 });
      assert.equal((await status.innerText()).trim(), expected, label);
      assert.equal(await page.locator('#connNote[data-kind="host"], #connNote[data-kind="wait"]').count(), 0, `no duplicate startup notice in #connNote: ${label}`);
      assert.equal(wakes, 1, `sending wakes the cloud once: ${label}`);
      console.log(`PASS ${label}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await host?.stop();
  await rm(dataDir, { recursive: true, force: true, maxRetries: 4 });
}
