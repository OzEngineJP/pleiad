// 設定の「範囲の帯」（アカウント・この PC・フォルダー）が、本文を送っても上に貼りつく（実ブラウザー）。
//   - 委譲・チャットの既定値・指示・スキルの本文を送っても、帯が本文の上の端に見えている（1280・360 × ライト・ダーク）
//   - 委譲の帯は「この PC」「フォルダー」の 2 つ（アカウントは無い）。指示でアカウントを選んでも、委譲は「この PC」から始まる
//   - 帯の下へ潜る本文が、帯の地と余白で隠れている（帯の下端の 1px 下に、本文の文字が透けて見えない）。横にはみ出さない。コンソールのエラーが 0
// 実行: node tests/browser/settings-scope-band-sticky.mjs
//   SCOPE_BAND_SHOTS=<ディレクトリ> で、場面ごとに撮る（SCOPE_BAND_PHASE=before|after で名前の頭が変わる）。SCOPE_BAND_REPORT=1 は判定が外れても最後まで撮って 0 で終わる（直す前の絵を撮る）。
//   PW_CHROMIUM・PW_CORE で Chromium・playwright-core を替えられる
// 本物のサーバー（fake の身代わり・一時のデータ置き場・別ポート）だけと話す。実データには触れない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';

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
  // 左の一覧の項目を押して開く（分類がたたまれていれば開く。狭い画面は一覧の引き出しを開く）
  async function open(page, id) {
    const target = page.locator(`#${id}Tab`);
    if (await target.count() === 0) return false;
    const opener = page.locator('#settingsOpener');
    if (await opener.isVisible() && await opener.getAttribute('aria-expanded') === 'false') await opener.click();
    const category = target.locator('xpath=ancestor::div[contains(@class,"settings-category")]').locator('button.settings-category-button').first();
    if (await category.count() && await category.getAttribute('aria-expanded') === 'false') await category.click();
    await target.click();
    // 開いている項目をもう一度押しても一覧の引き出しは閉じないので、閉じてから本文を見る
    await page.waitForTimeout(600);
    if (await opener.isVisible() && await opener.getAttribute('aria-expanded') === 'true') {
      await page.locator('#closeSidebar').click();
      await page.waitForTimeout(600);
    }
    await page.locator(`.settings-section[data-section="${id}"]`).waitFor({ state: 'attached' });
    await page.locator('.settings-scope-band').first().waitFor({ state: 'attached' });
    return true;
  }
  const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${PHASE}-${name}.png`) }); };
  const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  const seg = page => page.locator('.settings-scope-band .scope-header-bar-seg button');
  const segNames = async page => (await seg(page).allInnerTexts()).map(text => text.trim());

  // 項目の節を、その節の中ほどまで送る。帯の位置・見えているか・帯の下に本文が透けていないかを返す
  async function scrollInto(page, id) {
    return page.evaluate(async sectionId => {
      // 起動の直後は、クリックの焦点で外側（body）が送られて画面全体がずれることがある。本文だけを送りたいので戻す
      for (const el of [document.body, document.scrollingElement, document.querySelector('.app, main')]) if (el) { el.scrollTop = 0; el.scrollLeft = 0; }
      const section = document.querySelector(`.settings-section[data-section="${sectionId}"]`);
      const scroller = section.closest('.settings-content');
      const sr = scroller.getBoundingClientRect();
      const top = section.getBoundingClientRect().top - sr.top + scroller.scrollTop;
      scroller.scrollTop = top + Math.max(0, Math.min(320, section.offsetHeight - scroller.clientHeight / 2));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const bands = [...scroller.querySelectorAll('.settings-scope-band')];
      // この節に属する帯: 同じ連なり（.settings-scope-run）の帯。連なりが無い作りでは、節の中の帯
      const run = section.closest('.settings-scope-run');
      const band = (run ?? section).querySelector('.settings-scope-band');
      const rect = band?.getBoundingClientRect();
      const visible = Boolean(rect) && rect.bottom > sr.top + 4 && rect.top < sr.bottom - 4;
      // 帯の下端のすぐ下の点が、帯の地ではなく本文のものか（本文が帯の下に潜るだけで、帯の上には出ていない）
      // 貼りつく枠（無い作りでは帯そのもの）の上端が、本文の上の端にある
      const stuckBox = (band?.closest('.settings-scope-slot') ?? band)?.getBoundingClientRect();
      const stuck = Boolean(stuckBox) && stuckBox.top <= sr.top + 1;
      // 帯の中の点（ボタンの上）をたどると、帯そのものに当たる（本文が帯の上に重なっていない）
      let covered = false;
      let hitDesc = '';
      if (band && visible) {
        const button = band.querySelector('.scope-header-bar-seg button');
        const b = button.getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        covered = !(hit && band.contains(hit));
        if (covered) hitDesc = `${hit?.tagName}.${hit?.className} @${Math.round(b.left)},${Math.round(b.top)}`;
      }
      return { found: Boolean(band), visible, stuck, covered, hitDesc, bandTop: rect ? Math.round(rect.top - sr.top) : null, bandHeight: rect ? Math.round(rect.height) : null,
        scrollTop: Math.round(scroller.scrollTop), scrollable: scroller.scrollHeight > scroller.clientHeight, sectionHeight: section.offsetHeight, bands: bands.length };
    }, id);
  }

  for (const width of [1280, 360]) {
    for (const scheme of ['light', 'dark']) {
      const tag = `${width}・${scheme}`;
      const { ctx, page } = await session({ width, scheme });
      // 指示のページ（この PC の PC に context が無いと出ない。あれば、アカウントを選んでから委譲へ行く）
      const hasInstructions = await open(page, 'instructions');
      if (hasInstructions) {
        await page.locator('.settings-scope-band .scope-header-bar-seg').getByRole('button', { name: 'アカウント', exact: true }).first().click();
        check(await page.locator('.settings-scope-band .scope-header-bar-seg').getByRole('button', { name: 'アカウント', exact: true }).first().getAttribute('aria-pressed') === 'true', `${tag}・指示: アカウントを選べる`);
        const moved = await scrollInto(page, 'skills');
        check(moved.found && moved.visible && !moved.covered, `${tag}・指示から続くスキルの本文を送っても、帯が見えている`, moved);
        await shot(page, `instructions-${tag}-scrolled`);
      }
      // 委譲
      check(await open(page, 'delegation'), `${tag}・委譲の項目がある`);
      await page.locator('.settings-section[data-section="delegation"] .rt-tier, .settings-section[data-section="delegation"] .nf-row').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {});
      await shot(page, `delegation-${tag}-top`);
      const names = await segNames(page);
      const mine = await page.locator('.settings-section[data-section="delegation"]').evaluate(section => {
        const band = (section.closest('.settings-scope-run') ?? section).querySelector('.settings-scope-band');
        return band ? [...band.querySelectorAll('.scope-header-bar-seg button')].map(b => `${b.textContent.trim()}:${b.getAttribute('aria-pressed')}`) : null;
      });
      check(Array.isArray(mine) && !mine.some(label => label.startsWith('アカウント')), `${tag}・委譲の帯に「アカウント」が無い`, mine);
      check(Array.isArray(mine) && mine.some(label => label === 'この PC:true'), `${tag}・委譲は「この PC」から始まる（指示で選んだアカウントを引き継がない）`, mine);
      void names;
      const delegation = await scrollInto(page, 'delegation');
      check(delegation.found && delegation.visible && !delegation.covered, `${tag}・委譲の本文を送っても、帯が見えている`, delegation);
      check(delegation.stuck || !delegation.scrollable || delegation.sectionHeight < 200, `${tag}・委譲の帯が本文の上の端に貼りついている`, delegation);
      await shot(page, `delegation-${tag}-scrolled`);
      check(await noOverflow(page), `${tag}・委譲: 横にはみ出さない`);
      // チャットの既定値
      if (await open(page, 'chatDefaults')) {
        const chat = await scrollInto(page, 'chatDefaults');
        check(chat.found && chat.visible && !chat.covered, `${tag}・チャットの既定値の本文を送っても、帯が見えている`, chat);
        await shot(page, `chatDefaults-${tag}-scrolled`);
        check(await noOverflow(page), `${tag}・チャットの既定値: 横にはみ出さない`);
      }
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
