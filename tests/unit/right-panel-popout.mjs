import { createRequire } from 'node:module';
export const name = 'right-panel-popout';
export const title = '右パネルを別ウィンドウへ切り出す・戻す（本物の画面）';
export default async function(t) {
  if (process.env.B1_BROWSER_TEST !== '1') { t.note('Set B1_BROWSER_TEST=1 for the real-page Playwright checks.'); return; }
  const require = createRequire(import.meta.url);
  const playwright = process.env.B1_PLAYWRIGHT_PACKAGE
    ? createRequire(process.env.B1_PLAYWRIGHT_PACKAGE)('playwright-core') : require('playwright-core');
  const browser = await playwright.chromium.launch({ headless:true, ...(process.env.B1_CHROME ? { executablePath:process.env.B1_CHROME } : {}) });
  try {
    const { default: run } = await import('../browser/right-panel-popout.mjs');
    await run({ browser, check:(label, result, detail) => t.ok(label, result, detail) });
  } finally { await browser.close(); }
}
