// 設定のページの見出し（名前・範囲の切り替え・タブ）が、本文を送っても上に貼りつく（実ブラウザー）。
//   - 委譲・チャット・プラグインの本文を送っても、見出しと範囲の切り替えが本文の上の端に見えている（1280・360 × ライト・ダーク）
//   - 委譲の範囲は「この PC」「フォルダー」の 2 つ（アカウントは無い）。プラグインでアカウントを選んでも、委譲は「この PC」から始まり、戻ればアカウントのまま
//   - 見出しの下へ潜る本文が、見出しの地で隠れている（見出しの上に本文が重ならない）。横にはみ出さない。コンソールのエラーが 0
// 実行: node tests/browser/settings-scope-band-sticky.mjs
//   SCOPE_BAND_SHOTS=<ディレクトリ> で、場面ごとに撮る（SCOPE_BAND_PHASE=before|after で名前の頭が変わる）。SCOPE_BAND_REPORT=1 は判定が外れても最後まで撮って 0 で終わる（直す前の絵を撮る）。
//   PW_CHROMIUM・PW_CORE で Chromium・playwright-core を替えられる
// 本物のサーバー（fake の身代わり・一時のデータ置き場・別ポート）だけと話す。実データには触れない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { openSettingsPage } from '../lib/settings-page.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const SHOTS = process.env.SCOPE_BAND_SHOTS || '';
const PHASE = process.env.SCOPE_BAND_PHASE || 'after';
const REPORT = process.env.SCOPE_BAND_REPORT === '1';
const results = [];
const failures = [];
const check = (ok, label, detail) => {
  const line = `${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`;
  if (ok) results.push(label); else failures.push(line);
  if (!ok && !REPORT) throw new Error(line);
};

function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  const dirs = fs.readdirSync(base).filter(n => n.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return path.join(base, dirs[0], 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-scope-band-'));
fs.writeFileSync(path.join(dataDir, 'onboarding.json'), JSON.stringify({ seen: true, setupComplete: true, backend: 'fake', cwd: dataDir }));
let server, browser;
try {
  server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' } });
  const url = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  browser = await chromium.launch({ executablePath: chromiumPath() });
  const consoleErrors = [];

  async function session({ width, scheme }) {
    const ctx = await browser.newContext({ viewport: { width, height: width < 700 ? 780 : 800 }, colorScheme: scheme, locale: 'ja-JP' });
    const page = await ctx.newPage();
    // 合言葉を付けずに取りにいく静的な資源（アイコンなど）の 401 は、この確かめの対象ではない
    page.on('console', message => { if (message.type() === 'error' && !/status of 401/.test(message.text())) consoleErrors.push(message.text()); });
    page.on('pageerror', error => consoleErrors.push(String(error)));
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('html[data-agent-gate]', { state: 'attached' });
    // 起動の直後は案内の窓が開いていて設定のボタンが効かないことがあるので、設定の画面が出るまで閉じて押し直す
    for (let i = 0; ; i++) {
      await page.waitForTimeout(500);
      await page.evaluate(() => { document.getElementById('onboardingDialog')?.close(); document.getElementById('settings')?.click(); });
      try { await page.locator('#settingsView').waitFor({ state: 'visible', timeout: 4000 }); break; }
      catch (e) { if (i > 4) throw e; }
    }
    return { ctx, page };
  }
  const head = page => page.locator('.settings-content .settings-page-head');   // 開いているページのものだけがある
  // 左の列の行を押して開く。引き出しが閉じる動き・本文の読み込みが済むまで待つ
  async function open(page, id, tab) {
    await openSettingsPage(page, id, tab);
    await head(page).locator('.scope-header-bar-seg').waitFor({ state: 'visible' });
    await page.waitForTimeout(600);
  }
  const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${PHASE}-${name}.png`) }); };
  const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  const scopesOf = page => head(page).locator('.scope-header-bar-seg button')
    .evaluateAll(buttons => buttons.map(button => `${button.textContent.trim()}:${button.getAttribute('aria-pressed')}`));

  // 本文を中ほどまで送る。見出しの位置・範囲の切り替えが見えているか・見出しの上に本文が重なっていないかを返す
  async function scrollInto(page, id) {
    return page.evaluate(async pageId => {
      // 起動の直後は、クリックの焦点で外側（body）が送られて画面全体がずれることがある。本文だけを送りたいので戻す
      for (const el of [document.body, document.scrollingElement, document.querySelector('.app, main')]) if (el) { el.scrollTop = 0; el.scrollLeft = 0; }
      const panel = document.getElementById(`${pageId}Panel`);
      const scroller = panel.closest('.settings-content');
      const head = scroller.querySelector('.settings-page-head');
      // 中身が 1 画面に収まるページでも、貼りつきを同じように確かめられるように、下へ余白を足して送る
      const spacer = document.createElement('div');
      spacer.style.height = '1200px';
      panel.append(spacer);
      scroller.scrollTop = 320;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const sr = scroller.getBoundingClientRect(), hr = head.getBoundingClientRect();
      const over = [];
      for (const button of head.querySelectorAll('.scope-header-bar-seg button')) {
        const b = button.getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        if (!(hit && button.contains(hit))) over.push(`${button.textContent.trim()} ← ${hit?.tagName}.${hit?.className}`);
      }
      // 見出しの地は透けない（下を通る本文が見えない）
      const ground = getComputedStyle(head).backgroundColor;
      const result = { scrollTop: Math.round(scroller.scrollTop), headTop: Math.round(hr.top - sr.top), over, ground };
      spacer.remove();
      return result;
    }, id);
  }
  const stuck = at => at.scrollTop > 0 && at.headTop === 0 && at.over.length === 0 && !/^rgba\(.*, 0(\.\d+)?\)$|^transparent$/.test(at.ground);

  for (const width of [1280, 360]) {
    for (const scheme of ['light', 'dark']) {
      const tag = `${width}・${scheme}`;
      const { ctx, page } = await session({ width, scheme });
      // プラグイン: アカウントを選んで送る
      await open(page, 'plugins', 'skills');
      await head(page).locator('.scope-header-bar-seg').getByRole('button', { name: 'アカウント', exact: true }).click();
      check((await scopesOf(page)).includes('アカウント:true'), `${tag}・プラグイン: アカウントを選べる`);
      const plugins = await scrollInto(page, 'plugins');
      check(stuck(plugins), `${tag}・プラグインの本文を送っても、見出しと範囲の切り替えが上に貼りついている`, plugins);
      await shot(page, `plugins-${tag}-scrolled`);
      check(await noOverflow(page), `${tag}・プラグイン: 横にはみ出さない`);
      // 委譲
      await open(page, 'delegation');
      await page.locator('#delegationPanel').locator('.rt-tier, .setting-row').first().waitFor({ state: 'attached', timeout: 15_000 });
      await shot(page, `delegation-${tag}-top`);
      const mine = await scopesOf(page);
      check(!mine.some(label => label.startsWith('アカウント')), `${tag}・委譲の範囲に「アカウント」が無い`, mine);
      check(mine.includes('この PC:true'), `${tag}・委譲は「この PC」から始まる（プラグインで選んだアカウントを引き継がない）`, mine);
      const delegation = await scrollInto(page, 'delegation');
      check(stuck(delegation), `${tag}・委譲の本文を送っても、見出しと範囲の切り替えが上に貼りついている`, delegation);
      await shot(page, `delegation-${tag}-scrolled`);
      check(await noOverflow(page), `${tag}・委譲: 横にはみ出さない`);
      // チャット。アカウントの範囲を持つページへ来れば、選んだアカウントに戻る
      await open(page, 'chat');
      check((await scopesOf(page)).includes('アカウント:true'), `${tag}・チャットでは、選んだアカウントのまま`, await scopesOf(page));
      const chat = await scrollInto(page, 'chat');
      check(stuck(chat), `${tag}・チャットの本文を送っても、見出しと範囲の切り替えが上に貼りついている`, chat);
      await shot(page, `chat-${tag}-scrolled`);
      check(await noOverflow(page), `${tag}・チャット: 横にはみ出さない`);
      await ctx.close();
    }
  }
  check(consoleErrors.length === 0, 'コンソールのエラーが 0', consoleErrors);
  console.log(results.map(r => `  OK  ${r}`).join('\n'));
  if (failures.length) console.log(failures.map(f => `  NG  ${f}`).join('\n'));
  console.log(`\n${failures.length ? '外れ' : '全て通過'} ${results.length} 判定${failures.length ? `・外れ ${failures.length}` : ''}`);
  if (failures.length && !REPORT) process.exitCode = 1;
} catch (e) {
  console.log(results.map(r => `  OK  ${r}`).join('\n'));
  if (failures.length) console.log(failures.map(f => `  NG  ${f}`).join('\n'));
  console.log(`  NG  ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
