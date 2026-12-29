// 既定のブラウザーで開く写し（core/external-html.mjs）を、実ブラウザーで file: から開いて見る。
//   - 標準モードで、共通の配色（CSS 変数・light-dark()）が明暗どちらでも解決する
//   - 元のフォルダーの画像を相対パスで読め、ページ内のリンクと history が文書の中で動き、SVG の url(#…) が描ける
// 実行: node tests/browser/external-html.mjs（EXTERNAL_HTML_SHOTS=<フォルダー> で画面も残す）
import '../lib/source-read-guard.cjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { externalHtml } from '../../core/external-html.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');

let failures = 0;
const ok = (name, cond, extra = '') => { console.log(`  ${cond ? 'OK' : 'NG'}  ${name}${cond ? '' : `  — ${extra}`}`); if (!cond) failures++; };

const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-external-html-')));
const work = path.join(scratch, 'work 図');
await fs.mkdir(work);
await fs.writeFile(path.join(work, 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"/>');
const file = path.join(work, 'chart.html');
await fs.writeFile(file, `<div id="card" style="background:var(--card);color:var(--foreground);border:1px solid var(--border);padding:16px">売上の推移 <a id="link" href="#end">末尾へ</a>
<img id="dot" src="dot.svg"><svg id="svg" width="40" height="40"><defs><linearGradient id="g"><stop stop-color="#f00"/></linearGradient></defs><rect width="40" height="40" fill="url(#g)"/></svg></div>
<div style="height:3000px"></div><p id="end">end</p>`);

let browser;
try {
  // platform: 開く側は playwright の Chromium。snap 版の判定は tests/unit/external-html.mjs が見る
  const copy = await externalHtml(file, { dataDir: path.join(scratch, 'data'), platform: 'darwin' });
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const look = {};
  for (const [label, target, scheme] of [['original', file, 'dark'], ['light', copy, 'light'], ['dark', copy, 'dark']]) {
    const page = await browser.newPage({ colorScheme: scheme, viewport: { width: 640, height: 240 } });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(pathToFileURL(target).href);
    look[label] = await page.evaluate(() => {
      const card = getComputedStyle(document.getElementById('card')), body = getComputedStyle(document.body);
      return { mode: document.compatMode, charset: document.characterSet, card: card.backgroundColor, color: card.color, border: card.borderTopWidth, page: body.backgroundColor, scheme: getComputedStyle(document.documentElement).colorScheme, img: document.getElementById('dot').naturalWidth };
    });
    if (process.env.EXTERNAL_HTML_SHOTS) await page.screenshot({ path: path.join(process.env.EXTERNAL_HTML_SHOTS, `${label}.png`) });
    if (label === 'light') {
      const { data } = await page.locator('#svg').screenshot().then(async png => page.evaluate(async src => {
        const image = new Image(); image.src = src; await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }), context = canvas.getContext('2d');
        context.drawImage(image, 20, 20, 1, 1, 0, 0, 1, 1);
        return { data: [...context.getImageData(0, 0, 1, 1).data] };
      }, `data:image/png;base64,${png.toString('base64')}`));
      ok('SVG の url(#…) が描ける', data[0] > 200 && data[1] < 60, JSON.stringify(data));
      const here = pathToFileURL(copy).href;
      await page.click('#link');
      await page.waitForFunction(() => scrollY > 0, null, { timeout: 5000 }).catch(() => {});
      ok('ページ内のリンクは同じ文書の中を動く', page.url() === `${here}#end` && await page.evaluate(() => scrollY > 0), page.url());
      const pushed = await page.evaluate(() => { try { history.pushState(null, '', '#z'); return location.href; } catch (e) { return e.name; } });
      ok('history の #… も同じ文書のまま', pushed === `${here}#z`, pushed);
    }
    ok(`${label}: スクリプトのエラーが出ない`, errors.length === 0, errors.join(' / '));
    await page.close();
  }
  const { original, light, dark } = look, all = JSON.stringify(look);
  ok('元のファイルを直接開くと崩れる（直す前の形）', original.mode === 'BackCompat' && original.card === 'rgba(0, 0, 0, 0)', all);
  ok('写しは標準モード・UTF-8 で開く', [light, dark].every(v => v.mode === 'CSS1Compat' && v.charset === 'UTF-8'), all);
  ok('CSS 変数が解決し、背景と枠線が付く', [light, dark].every(v => v.card !== 'rgba(0, 0, 0, 0)' && v.border === '1px'), all);
  ok('light-dark() が OS の明暗に合わせて変わる', light.scheme === 'light dark' && light.card === 'rgb(244, 245, 249)' && dark.card === 'rgb(41, 43, 53)' && light.color !== dark.color, all);
  ok('元のフォルダーの画像を相対パスで読める', light.img === 7 && dark.img === 7, all);
} catch (error) {
  failures++;
  console.error(error);
} finally {
  await browser?.close();
  await fs.rm(scratch, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} 件の失敗` : '\nすべて通過');
process.exit(failures ? 1 : 0);
