// ほかのホスト（B）の会話の行を読む量の画面試験（2 台）。B に会話と委譲の子を合わせて 4,000 件置き、
// つないだ時・つなぎ直した時・まとめての変更の知らせ・スマホの幅（一覧が見えていない）で、画面が B から読む量に上限があること、
// 中断の帯がページの外にある会話も数えることを見る。読み手が全件の読み（sessions.list）に戻ると落ちる。
// 土台は tests/lib/multi-host-screen.mjs。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const WAIT = { timeout: 60_000 }; // wait: 数千件を持つサーバーと画面の起動の上限
const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const PARENTS = 800, CHILDREN = 4;
const PAGE = 500;   // web/rows/other-rows.mjs の 1 ページ
const PAGE_BYTES = 600_000, SMALL_ROWS = 10, SMALL_BYTES = 10_000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label, timeout = 60_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await sleep(200); // wait: 画面とサーバーの反映を待つ短い間隔
  }
  throw new Error(`timeout: ${label}`);
}

const pad = n => String(n).padStart(4, '0');
const now = Date.now();
/** 親 800 件と子 3,200 件。中断した 2 件は古い親で、1 ページ目に入らない */
function conversations() {
  const rows = [];
  for (let i = 0; i < PARENTS; i++) {
    const id = `load-p-${pad(i)}`, lastModified = now - 3600_000 - i * 1000;
    const interrupted = i === 700 || i === 750 ? { at: now - 1800_000, reason: 'update' } : null;
    rows.push({ id, title: `親 ${pad(i)}`, lastModified, messages: [], ...(interrupted ? { meta: { interrupted } } : {}) });
    for (let c = 0; c < CHILDREN; c++) {
      rows.push({ id: `load-c-${pad(i)}-${c}`, title: `子 ${pad(i)}-${c}`, lastModified: lastModified - 1, messages: [],
        meta: { delegation: { parentSessionId: id, taskId: `load-task-${pad(i)}-${c}` } } });
    }
  }
  return rows;
}

const temp = await mkdtemp(path.join(os.tmpdir(), 'pleiad-host-parity-rows-load-'));
let desktop, fixture, browser, page;
const failures = [];
const pageErrors = [];

async function scenario(name, run) {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}\n     ${error.message.split('\n').slice(0, 8).join('\n     ')}`);
  }
}

/** mark の後に B へ送った、会話の行の読み（返事が届くのを待つ） */
async function reads(mark, label) {
  const of = () => fixture.proxy.since(mark).remote.filter(call => call.command === 'listSessions'
    || (call.command === 'invoke' && call.args?.op === 'sessions.list'));
  await until(() => of().length, `${label}: B の行を読む`);
  await sleep(3000); // wait: 知らせをまとめた読み直しが終わるまで
  await until(() => of().every(call => call.bytes !== undefined), `${label}: 返事が届く`);
  const list = of();
  console.log(`     ${label}: 読み ${list.length} 回、${list.reduce((n, c) => n + c.rows, 0)} 行、`
    + `${list.reduce((n, c) => n + c.bytes, 0)} バイト（${list.map(c => `${c.command === 'invoke' ? 'sessions.list' : c.args.recentOnly ? '小' : c.args.since ? '差分' : 'ページ'} ${c.rows} 行 ${c.bytes}B`).join('、')}）`);
  return list;
}

function bounded(list, label, { rows = PAGE + SMALL_ROWS, bytes = PAGE_BYTES } = {}) {
  assert.ok(!list.some(call => call.command === 'invoke'), `${label}: sessions.list を全件で呼ばない`);
  assert.ok(list.length <= 3, `${label}: 読みは ${list.length} 回`);
  for (const call of list) {
    assert.ok(call.args.paged && call.args.window > 0, `${label}: 範囲を指定して読む`);
    assert.ok(call.rows <= rows && call.bytes <= bytes, `${label}: ${call.rows} 行 ${call.bytes} バイト`);
  }
}

const rowB = id => page.locator(`[data-remote-session="${id}"][data-host="${fixture.remote.hostId}"]`).first();
const bandIs = count => until(async () => new RegExp(`(^|\\D)${count} 件`).test(await page.evaluate(() => document.querySelector('#resumeStripText')?.textContent ?? '')),
  `帯が ${count} 件を数える`);

async function openScreen(viewport) {
  await page?.close();
  page = await browser.newPage({ viewport, locale: 'ja-JP' });
  page.setDefaultTimeout(20_000); // wait: 1 つの操作の上限
  page.on('pageerror', error => pageErrors.push(error.message));
  await desktop.attach(page);
  await page.addInitScript(multiHostInitScript(fixture));
  await page.addInitScript(() => { window.plyDesktop.onNotificationClick = listener => { window.__notify = listener; return () => {}; }; });
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
}

try {
  desktop = await startDesktopHosts(temp);
  const shared = { prefs: { rowsNoticeShown: ['relay'] } };
  fixture = await startMultiHostScreenFixture({
    localOptions: { ...shared, join: desktop.keep },
    remoteOptions: [{ ...shared, join: desktop.join, conversations: conversations() }],
  });
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });

  await scenario('つないだ時に読むのは 1 ページ（委譲の子と全部の欄は読まない）', async () => {
    const mark = fixture.proxy.mark();
    await openScreen(WIDE);
    await rowB('load-p-0000').waitFor(WAIT);
    const list = await reads(mark, 'つないだ時');
    bounded(list, 'つないだ時');
    await bandIs(2);
  });

  await scenario('つなぎ直した時も 1 ページ', async () => {
    const mark = fixture.proxy.mark();
    await fixture.proxy.whileDisconnected(fixture.remote.hostId, () => sleep(500)); // wait: 切れたことが画面に伝わる間
    await rowB('load-p-0000').waitFor(WAIT);
    bounded(await reads(mark, 'つなぎ直した時'), 'つなぎ直した時');
    await bandIs(2);
  });

  await scenario('まとめての変更の知らせでは、差分だけを読む', async () => {
    const mark = fixture.proxy.mark();
    for (let i = 1; i <= 5; i++) await fixture.remote.client.cmd('deleteSession', { sessionId: `load-p-${pad(i)}` });
    await until(async () => await rowB('load-p-0001').count() === 0, '消した会話が一覧から外れる');
    const list = await reads(mark, 'まとめての変更の知らせ');
    bounded(list, 'まとめての変更の知らせ', { rows: 40, bytes: 40_000 });
  });

  await scenario('読んだ範囲の外の会話を開く時は、その会話だけを足して 1 回読む', async () => {
    const id = `load-p-${pad(790)}`;
    const mark = fixture.proxy.mark();
    await page.evaluate(([session, hostId]) => window.__notify(session, hostId), [id, fixture.remote.hostId]);
    await until(async () => (await page.locator('#conversationTitle input').inputValue()).startsWith(`親 ${pad(790)}`), '開いた会話の題');
    const list = await reads(mark, '範囲の外の会話を開く');
    bounded(list, '範囲の外の会話を開く', { rows: 40, bytes: 40_000 });
    assert.ok(list.some(call => call.args.keep.includes(id)), '開く会話を keep に足して読む');
  });

  await scenario('一覧が見えていない間（スマホの幅）は小さい一覧だけで、中断の帯は同じ件数', async () => {
    const mark = fixture.proxy.mark();
    await openScreen(PHONE);
    await bandIs(2);
    bounded(await reads(mark, 'スマホの幅'), 'スマホの幅', { rows: SMALL_ROWS, bytes: SMALL_BYTES });
    const changed = fixture.proxy.mark();
    await fixture.remote.client.cmd('deleteSession', { sessionId: 'load-p-0700' });
    await bandIs(1);
    bounded(await reads(changed, 'スマホの幅の変更の知らせ'), 'スマホの幅の変更の知らせ', { rows: SMALL_ROWS, bytes: SMALL_BYTES });
  });

  assert.deepEqual(pageErrors, [], '画面の例外');
} finally {
  await browser?.close().catch(() => {});
  await fixture?.close().catch(() => {});
  await desktop?.stop().catch(() => {});
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
if (failures.length) { console.log(`失敗 ${failures.length}: ${failures.join(' / ')}`); process.exit(1); }
console.log('すべて通りました');
