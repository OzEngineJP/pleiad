import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createScreencastHub } from '../../core/browser-screencast.mjs';
import run from './screencast-sharp.cjs';

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
try {
  await run({ browser, createScreencastHub, check: (label, ok, detail) => assert.ok(ok, label + JSON.stringify(detail)) });
} finally {
  await browser.close();
}
