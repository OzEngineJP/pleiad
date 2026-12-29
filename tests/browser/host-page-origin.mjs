// 主の窓に埋め込む別ホストのページの境界を、本物のブラウザー（Chromium）と本物の端末内プロキシ 2 台で確かめる。
// 同じ確かめを、本物の Electron でもする（tests/desktop/host-page-origin.mjs）。中身は tests/lib/host-page-attack.mjs
import '../lib/source-read-guard.cjs';
import { chromium } from 'playwright-core';
import { startHostPageAttack } from '../lib/host-page-attack.mjs';

const failures = [];
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${detail}`}`); if (!ok) failures.push(name); };
const attack = await startHostPageAttack();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage();
  await page.goto(`${attack.urls.main}/`);
  attack.verify(check, await page.evaluate(await attack.driver()));
  const framed = page.frames().filter(frame => frame.parentFrame()?.parentFrame()).map(frame => ({ url: frame.url(), under: new URL(frame.parentFrame().url()).origin }));
  check('(d) 別ホストのページは、相手のホストのページも外枠も枠に入れられない', framed.length > 0 && framed.every(row => /^(about:|chrome-error:)/.test(row.url) || new URL(row.url).origin === row.under || row.url.startsWith(attack.urls.main)), JSON.stringify(framed));
  const jar = (await page.context().cookies()).map(row => ({ name: row.name, domain: row.domain }));
  check('資格の Cookie は、ホストごとの名前にだけ置かれる', jar.filter(row => row.name === attack.names.page).every(row => attack.urls.a.includes(row.domain) || attack.urls.b.includes(row.domain))
    && !jar.some(row => row.name === 'planted'), JSON.stringify(jar));
} finally {
  await browser?.close();
  await attack.close();
}
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
console.log('host page origin: ok');
