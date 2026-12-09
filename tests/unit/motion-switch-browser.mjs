import { createRequire } from 'node:module';
export const name = 'motion-switch-browser';
export const title = '切り替えに動きが付いている（本物の画面。直後に動きがある・中ほどが前後の間・付け外ししない・動きを減らす設定ではその場で替わる）';
export default async function(t) {
  if (process.env.B1_BROWSER_TEST !== '1') { t.note('Set B1_BROWSER_TEST=1 for the real-page Playwright checks（手で回す確かめ。CI には入れない）.'); return; }
  const require = createRequire(import.meta.url);
  const playwright = process.env.B1_PLAYWRIGHT_PACKAGE
    ? createRequire(process.env.B1_PLAYWRIGHT_PACKAGE)('playwright-core') : require('playwright-core');
  const browser = await playwright.chromium.launch({ headless:true, ...(process.env.B1_CHROME ? { executablePath:process.env.B1_CHROME } : {}) });
  try {
    const { default: run } = await import('../browser/motion-switch.mjs');
    await run({ browser, check:(label, result, detail) => t.ok(label, result, detail) });
  } finally { await browser.close(); }
}
