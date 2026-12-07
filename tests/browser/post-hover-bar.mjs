// チャンネルのスレッドの投稿に触れたときの帯（.post-tools。リアクション・返信などのボタン）が、上の投稿の下に隠れないことを実ブラウザーで確かめる。
//   帯は投稿の上端から 12px はみ出す（web/channels-feed.css）。投稿の content-visibility:auto（web/channels-thread.css）が
//   描画を閉じ込めるので、触れている・焦点がある間は content-visibility を外す。
//   見るのは数値だけ: 帯の getBoundingClientRect・帯の上端の点の elementFromPoint・計算後の content-visibility。画像は見ない。
// 実行: node tests/browser/post-hover-bar.mjs   （playwright-core は playwright-cli 同梱のもの。PW_CORE・PW_CHROMIUM で替えられる）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core');

function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  const dirs = fs.readdirSync(base).filter(n => n.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return path.join(base, dirs[0], 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
}

const css = (name) => fs.readFileSync(path.join(ROOT, 'web', name), 'utf8');
const results = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`); results.push(label); };

const POSTS = `
<div id="chThread"><div class="th-log" id="thLog">
  <div class="post" id="p1"><div class="post-av">A</div><div class="post-main"><div class="post-head"><span class="post-name">上の投稿</span></div>
    <div class="post-body"><p>上の投稿の本文です。ここが帯の上側を覆います。</p><p>二行目。</p></div></div></div>
  <div class="post" id="p2"><div class="post-av">B</div><div class="post-main"><div class="post-head"><span class="post-name">下の投稿</span></div>
    <div class="post-body"><p>下の投稿です。帯はこの投稿の上端に重なって出ます。</p></div></div>
    <div class="post-tools" role="toolbar" aria-label="tools">
      <button class="post-tool quick">👍</button><button class="post-tool add">🙂</button><button class="post-tool copy">⧉</button>
      <button class="post-tool reply">↩</button><button class="post-tool more">︙</button>
    </div></div>
</div></div>`;

let browser;
try {
  browser = await chromium.launch({ executablePath: chromiumPath() });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.setContent(`<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body style="margin:0">${POSTS}</body></html>`);
  for (const name of ['tokens.css', 'style.css', 'channels-feed.css', 'channels-thread.css']) await page.addStyleTag({ content: css(name) });
  await page.waitForTimeout(300); // 見えている行を content-visibility:auto が実寸で描くのを待つ

  // 帯の上端（投稿の外にはみ出した 12px の帯）の各ボタンの点が、帯自身に当たるか
  const overhang = () => page.evaluate(() => {
    const p2 = document.getElementById('p2'), tools = p2.querySelector('.post-tools');
    const hits = [...tools.querySelectorAll('.post-tool')].map((b) => {
      const r = b.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + 3);
      return { top: +r.top.toFixed(1), hit: e ? (e.closest('.post-tools') ? 'tool' : e.closest('#p1') ? 'upper-post' : (e.className || e.tagName)) : null };
    });
    return { cv: getComputedStyle(p2).contentVisibility, height: +p2.getBoundingClientRect().height.toFixed(1), hits };
  });

  const idle = await overhang();
  check(idle.cv === 'auto', '触れていない投稿は content-visibility:auto のまま（画面の外の行を省く）', idle);
  check(idle.hits.every(h => h.hit === 'upper-post'), '触れる前は、はみ出した帯の上が上の投稿に隠れる（直す前の不具合）', idle.hits);

  await page.hover('#p2 .post-body');
  // 投稿の上端より上（帯のはみ出した部分）へ。帯は右寄せなので、ボタンの位置から点を取る
  const aim = await page.evaluate(() => { const r = document.querySelector('#p2 .post-tool.quick').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 3 }; });
  await page.mouse.move(aim.x, aim.y);
  await page.waitForTimeout(200);
  const hovered = await overhang();
  check(hovered.hits.every(h => h.hit === 'tool'), '触れている間は、はみ出した帯のボタンが全部押せる', hovered.hits);
  check(hovered.cv === 'visible', '触れている間は content-visibility:visible', hovered.cv);
  check(hovered.height === idle.height, 'content-visibility を外しても投稿の高さは変わらない（並びが動かない）', { before: idle.height, after: hovered.height });

  await page.mouse.move(300, 500);
  await page.waitForTimeout(100);
  await page.focus('#p2 .post-tool.quick');
  await page.waitForTimeout(150);
  const focused = await overhang();
  check(focused.hits.every(h => h.hit === 'tool'), 'キーボードの焦点がある間も、はみ出した帯のボタンが全部押せる', focused.hits);
  check(focused.cv === 'visible', 'キーボードの焦点がある間も content-visibility:visible', focused.cv);

  await page.evaluate(() => document.activeElement.blur());
  await page.mouse.move(5, 5);
  await page.waitForTimeout(150);
  check((await overhang()).cv === 'auto', '離すと content-visibility:auto に戻る（省くのをやめない）');

  // 長いスレッドでも、触れている 1 件だけが visible で、ほかは auto のまま
  const many = Array.from({ length: 60 }, (_, i) => `<div class="post" id="m${i}"><div class="post-av">${i % 26}</div><div class="post-main"><div class="post-head"><span class="post-name">u${i}</span></div><div class="post-body"><p>投稿 ${i}</p></div></div></div>`).join('');
  await page.setContent(`<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body style="margin:0"><div id="chThread"><div class="th-log" style="height:600px">${many}</div></div></body></html>`);
  for (const name of ['tokens.css', 'style.css', 'channels-feed.css', 'channels-thread.css']) await page.addStyleTag({ content: css(name) });
  await page.hover('#m3 .post-body');
  await page.waitForTimeout(150);
  const long = await page.evaluate(() => {
    const visible = [...document.querySelectorAll('.post')].filter(p => getComputedStyle(p).contentVisibility === 'visible').map(p => p.id);
    return { visible, offscreen: getComputedStyle(document.getElementById('m59')).contentVisibility };
  });
  check(long.visible.length === 1 && long.visible[0] === 'm3', '触れている 1 件だけを visible にする', long.visible);
  check(long.offscreen === 'auto', '画面の外の行は auto のまま省く', long.offscreen);

  // Chats の会話の発言（#thread の .mw）: 操作の ⋯ は行の中に並ぶので、content-visibility:auto でも切れない
  const CHAT = `<div id="thread" class="thread">${[0, 1, 2].map(i => `<div class="mw" id="w${i}"><div class="mw-gutter"></div><div class="mw-body"><div class="m"><div class="who acts"><span class="who-name">${i}</span><button class="who-btn who-copy" aria-label="copy">C</button><button class="who-btn who-more" aria-label="more">M</button></div><div class="body">発言 ${i}</div></div></div></div>`).join('')}</div>`;
  await page.setContent(`<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body style="margin:0">${CHAT}</body></html>`);
  for (const name of ['tokens.css', 'style.css']) await page.addStyleTag({ content: css(name) });
  await page.waitForTimeout(300);
  const chat = await page.evaluate(() => [...document.querySelectorAll('.mw')].map((mw) => {
    const btn = mw.querySelector('.who-more'), r = btn.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { id: mw.id, cv: getComputedStyle(mw).contentVisibility, hit: e ? (e.closest('.who-more') ? 'who-more' : (e.className || e.tagName)) : null };
  }));
  check(chat.every(c => c.cv === 'auto' && c.hit === 'who-more'), 'Chats の発言の ⋯ は content-visibility:auto でも押せる（同じ不具合は起きない）', chat);

  console.log(`PASS: ${results.length} checks`);
} finally {
  await browser?.close();
}