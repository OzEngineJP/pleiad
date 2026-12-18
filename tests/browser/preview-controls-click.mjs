// 共通のプレビュー（会話のファイルから開く読み取りページの Preview）で、コメントの入力欄・屑かごと選択のバーが押せることを実ブラウザーで確かめる。
//   - HTML のページ・画像の両方で、コメントの道具でコメントを置いた直後に、出てきた入力欄を押して文字を入れられる（欄を押しても新しいコメントは増えない）
//   - どの道具（選択・手・えんぴつ・四角・コメント）に切り替えても、開いた入力欄を押して文字を入れられる
//   - コメントの欄の屑かごで、そのコメントを消せる
//   - 線を選んで屑かごを押すと消える（コメントの欄を開いたまま、欄とバーが重なっても押せる）
// 実行: node tests/browser/preview-controls-click.mjs（先に npm run build:web）
import '../lib/source-read-guard.cjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { writeSessions } from '../lib/data-store.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');

let failures = 0;
const ok = (name, cond, extra = '') => { console.log(`  ${cond ? 'OK' : 'NG'}  ${name}${cond ? '' : `  — ${extra}`}`); if (!cond) failures++; };

/** 1 色の PNG（本物の大きさを持つ画像） */
function solidPng(width, height) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const at = y * stride + 1 + x * 3; raw[at] = 90; raw[at + 1] = 120; raw[at + 2] = 200; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const section = (color, label) => `<section style="height:700px;background:${color};margin:0;padding:24px;box-sizing:border-box"><h2>${label}</h2></section>`;
const PAGE = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>四半期のふりかえり</title></head>
<body style="margin:0;font-family:system-ui,sans-serif;color:#1f2328;background:#fff">${section('#dde4ff', '1. 概要')}${section('#ffe7d6', '2. 地域別')}</body></html>`;

const waitUntil = async (fn, label, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) if (await fn()) return;
  throw new Error(`待っても終わらない: ${label}`);
};

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-preview-controls-'));
const dataDir = path.join(scratch, 'data');
const work = path.join(scratch, 'work');
await fs.mkdir(work, { recursive: true });
await fs.writeFile(path.join(work, 'sample-page.html'), PAGE);
await fs.writeFile(path.join(work, 'shot.png'), solidPng(800, 600));
const now = Date.now();
writeSessions(dataDir, { s1: { backend: 'fake', title: 'One', cwd: work, createdAt: now, lastModified: now } });

const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' }, dataDir });
const origin = `http://127.0.0.1:${server.port}`;
const browser = await chromium.launch({ headless: true, ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}) });
const errors = [];
let client;
try {
  client = await open(server);
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('completeSetup', { backend: 'fake' });
  await client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: false } });
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 750 }, locale: 'ja-JP' });
  // プレビューの窓（OS の窓）の橋。読み取りページは窓のタブの iframe の中で開く（共通の Preview は同じ部品）
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const handlers = {};
    const on = name => fn => { handlers[name] = fn; };
    const rec = () => {};
    globalThis.__handlers = handlers;
    globalThis.previewWindow = {
      titleBar: rec, rendered: rec, strip: rec, pane: rec, active: rec, tabClosed: rec, toPanel: rec, tabInfo: rec, page: rec, drag: rec, pin: rec, maximize: rec, close: rec, captured: rec, ready: rec, chrome: rec,
      onAddTab: on('addTab'), onRemoveTab: on('removeTab'), onActivate: on('activate'), onReorder: on('reorder'), onPage: on('page'), onPinned: on('pinned'), onMaximized: on('maximized'), onHot: on('hot'), onCapture: on('capture'), onChrome: on('chrome'),
    };
  });
  await page.goto(`${origin}/preview-window.html?token=${server.token}`);
  await page.waitForFunction(() => globalThis.__handlers.addTab, null, { timeout: 8000 });
  // 主の画面で会話 s1 を開いておく（その会話のファイルのプレビューでコメントの道具が使える）
  const main = await ctx.newPage();
  main.on('pageerror', e => errors.push(e.message));
  await main.goto(`${origin}/?token=${server.token}`);
  await main.locator('html[data-agent-gate="off"]').waitFor({ timeout: 15000 });
  await main.locator('.row[data-session="s1"]').click();
  await main.locator('#prompt').waitFor();
  const addTab = (id, file) => page.evaluate(([i, url]) => globalThis.__handlers.addTab({ tab: { id: i, kind: 'frame', url, title: i, sessionId: 's1' }, state: null, index: null, activate: true }),
    [id, `${origin}/_pleiad/s/s1/file?path=${encodeURIComponent(file)}`]);
  const frameOf = async needle => {
    for (const end = Date.now() + 10000; Date.now() < end; await page.waitForTimeout(50)) {
      const found = page.frames().find(f => f.url().includes(needle));
      if (found) return found;
    }
    throw new Error(`フレームが無い: ${needle}`);
  };
  const center = async locator => { const r = await locator.boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };

  const runFile = async (id, file, label) => {
    console.log(`\n== ${label} ==`);
    await addTab(id, file);
    const frame = await frameOf(file);
    const stage = frame.locator('.pv-stage');
    await stage.waitFor({ timeout: 20000 });
    await frame.locator('.pv-world.ready').waitFor({ timeout: 20000 });
    await page.waitForTimeout(300);
    const box = await stage.boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + Math.min(180, box.height * 0.3);
    const toolButton = name => frame.locator(`.pv-tools button[aria-label="${name}"]`);
    const chooseTool = async (name, key) => {
      await toolButton(name).click();
      await waitUntil(async () => (await stage.getAttribute('data-tool')) === key, `${label}: ${key} tool`);
    };
    const input = frame.locator('.pv-cnote input');

    // ---- 1. コメントの道具で置いた直後に入力欄を押して文字を入れる
    await waitUntil(async () => !(await toolButton('コメント').isDisabled()), `${label}: comment tool enabled`);
    await chooseTool('コメント', 'comment');
    await page.mouse.click(cx, cy);
    await frame.locator('.pv-cnote').waitFor({ timeout: 5000 });
    await page.waitForTimeout(250);
    ok(`${label}: コメントを置くと札 1 つと入力欄ができる`, await frame.locator('.pv-pin-b').count() === 1 && await frame.locator('.pv-cnote').count() === 1);
    const ib = await center(input);
    await page.mouse.click(ib.x, ib.y);
    await page.keyboard.type('確認');
    await waitUntil(async () => (await input.inputValue()) === '確認', `${label}: typed in note`, 3000).catch(() => {});
    ok(`${label}: 置いた直後に入力欄を押して文字を入れられる`,
      await input.inputValue() === '確認' && await frame.locator('.pv-pin-b').count() === 1,
      JSON.stringify({ value: await input.inputValue(), pins: await frame.locator('.pv-pin-b').count() }));

    // ---- 2. どの道具に切り替えても、開いた入力欄を押して文字を入れられる
    let expected = '確認';
    let allTools = true;
    for (const [key, name, ch] of [['select', '選択', 's'], ['hand', '手', 'h'], ['pencil', 'えんぴつ', 'p'], ['rect', '四角', 'r'], ['comment', 'コメント', 'c']]) {
      await chooseTool(name, key);
      const at = await center(input);
      await page.mouse.click(at.x, at.y);
      await page.keyboard.type(ch);
      expected += ch;
      const now = { value: await input.inputValue(), pins: await frame.locator('.pv-pin-b').count(), ink: await frame.locator('.pv-ink g.it').count() };
      if (now.value !== expected || now.pins !== 1 || now.ink !== 0) {
        allTools = false;
        ok(`${label}: ${name}の道具でも入力欄に文字を入れられる（新しいコメント・書き込みを作らない）`, false, JSON.stringify({ expected, ...now }));
      }
    }
    if (allTools) ok(`${label}: どの道具に切り替えても入力欄を押して文字を入れられる（新しいコメント・書き込みを作らない）`, true);

    // ---- 3. コメントの欄の屑かごで消す
    await frame.locator('.pv-cnote button').click();
    await waitUntil(async () => (await frame.locator('.pv-pin-b').count()) === 0 && (await frame.locator('.pv-cnote').count()) === 0, `${label}: note trash removes comment`);
    ok(`${label}: コメントの欄の屑かごを押すとコメントが消える`, true);

    // ---- 4. 線を引いて選び、屑かごで消す。コメントの欄を線のすぐ上に開いたまま重ね、バーが欄より上で押せることも見る
    await chooseTool('えんぴつ', 'pencil');
    const ly = box.y + Math.min(400, box.height - 140);
    const lx0 = cx - 40, lx1 = cx + 160, mid = (lx0 + lx1) / 2;
    await page.mouse.move(lx0, ly);
    await page.mouse.down();
    await page.mouse.move(lx1, ly, { steps: 8 });
    await page.mouse.up();
    await waitUntil(async () => (await frame.locator('.pv-ink g.it').count()) === 1, `${label}: line drawn`);
    // 線の上（真ん中より左）にコメントを置き、欄を開いたままにする。欄は札の右に開くので、選択のバー（線の真ん中）と重なる
    await chooseTool('コメント', 'comment');
    await page.mouse.click(cx, ly);
    await frame.locator('.pv-cnote').waitFor({ timeout: 5000 });
    await page.waitForTimeout(250);
    ok(`${label}: 線の近くにコメントを置くと欄が開く`, await frame.locator('.pv-cnote').count() === 1 && await frame.locator('.pv-pin-b').count() === 1);
    // 選択の道具で線を選ぶ（欄に隠れない線の左側を押す）
    await chooseTool('選択', 'select');
    await page.mouse.click(lx0 + 10, ly);
    await frame.locator('.pv-selbar').waitFor({ timeout: 5000 });
    await page.waitForTimeout(250);
    const barBtn = frame.locator('.pv-selbar button');
    const bb = await center(barBtn);
    const overlap = await frame.evaluate(({ x, y }) => {
      const note = document.querySelector('.pv-cnote')?.getBoundingClientRect();
      const hit = document.elementFromPoint(x, y);
      return { noteCovers: !!note && x >= note.left && x <= note.right && y >= note.top && y <= note.bottom, hit: hit?.closest('.pv-selbar') !== null };
    }, bb);
    await page.mouse.click(bb.x, bb.y);
    await waitUntil(async () => (await frame.locator('.pv-ink g.it').count()) === 0 && (await frame.locator('.pv-selbar').count()) === 0, `${label}: selbar trash removes line`);
    ok(`${label}: 線を選んで屑かごを押すと消える（コメントの欄を開いたままでも）`, true, JSON.stringify({ mid, overlap }));
    // 欄はまだ開いているので、その屑かごでコメントも消せる（選択の道具のまま）
    await waitUntil(async () => (await frame.locator('.pv-cnote').count()) === 1, `${label}: note stays open after removing line`, 2000);
    await frame.locator('.pv-cnote button').click();
    await waitUntil(async () => (await frame.locator('.pv-pin-b').count()) === 0 && (await frame.locator('.pv-cnote').count()) === 0, `${label}: note trash in select tool`);
    ok(`${label}: 選択の道具のまま、開いている欄の屑かごも押せる`, true);
  };

  await runFile('html', 'sample-page.html', 'HTML のページ');
  await runFile('image', 'shot.png', '画像');
  ok('ページのエラーが出ない', errors.length === 0, errors.join(' / '));
} catch (error) {
  failures++;
  console.error(error);
} finally {
  await browser?.close();
  await server?.stop?.();
  await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
}
console.log(failures ? `NG ${failures}` : 'OK');
process.exit(failures ? 1 : 0);
