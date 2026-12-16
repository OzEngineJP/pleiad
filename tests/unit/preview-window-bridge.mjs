import { createRequire } from 'node:module';
export const name = 'preview-window-bridge';
export const title = 'プレビューの窓の画面と Electron の橋（偽物の橋・本物の画面）';
export default async function(t) {
  if (process.env.B1_BROWSER_TEST !== '1') { t.note('Set B1_BROWSER_TEST=1 for the real-page Playwright checks.'); return; }
  const require = createRequire(import.meta.url);
  const playwright = process.env.B1_PLAYWRIGHT_PACKAGE
    ? createRequire(process.env.B1_PLAYWRIGHT_PACKAGE)('playwright-core') : require('playwright-core');
  const browser = await playwright.chromium.launch({ headless:true, ...(process.env.B1_CHROME ? { executablePath:process.env.B1_CHROME } : {}), args:['--use-angle=d3d11','--num-raster-threads=4'], ignoreDefaultArgs:['--hide-scrollbars'] });
  try {
    const { default: run } = await import('../browser/preview-window-bridge.mjs');
    await run({ browser, check:(label, result, detail) => t.ok(label, result, detail) });
  } finally { await browser.close(); }
}
