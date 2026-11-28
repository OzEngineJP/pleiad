import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-bot-effort-ui-'));
const shots = process.env.BOT_EFFORT_SHOTS || '';
let server, browser;
let failures = 0;
const ok = (name, cond, extra = '') => { console.log(`  ${cond ? 'OK' : 'NG'}  ${name}${cond ? '' : ` — ${extra}`}`); if (!cond) failures++; };
const shot = async (page, name) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `bot-effort-${name}.png`) });
};
const until = async (fn, label, ms = 20_000) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await new Promise(r => setTimeout(r, 80)); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 400)}`);
};

function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  const dirs = fs.readdirSync(base).filter(n => n.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return path.join(base, dirs[0], 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
}

fs.writeFileSync(path.join(dataDir, 'onboarding.json'), JSON.stringify({ seen: true, setupComplete: true, backend: 'fake', cwd: dataDir }));
try {
  server = await startServer({ dataDir, env: { AGENT_HOST_BACKENDS: 'fake,codex',
    AGENT_HOST_CODEX_BIN: `node "${path.resolve('tests/lib/fake-codex.mjs')}"` } });
  browser = await chromium.launch({ executablePath: chromiumPath() });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light', locale: 'ja-JP' });
  const page = await context.newPage();
  page.on('pageerror', e => { console.log('pageerror:', e.message); failures++; });
  await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}`, { waitUntil: 'load' });
  await page.waitForSelector('#botView', { state: 'attached' });
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible().catch(() => false)) await later.click();
  const invoke = (op, args = {}) => page.evaluate(({ op, args }) => new Promise((resolve, reject) => {
    const token = new URL(location.href).searchParams.get('token') ?? '';
    const ws = new WebSocket(`ws://${location.host}/ws?token=${encodeURIComponent(token)}`);
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'command', command: 'invoke', id: 'bot-effort-1', args: { op, args } }));
    ws.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.kind !== 'response' || message.id !== 'bot-effort-1') return;
      ws.close();
      message.ok ? resolve(message.result) : reject(new Error(String(message.error)));
    };
    ws.onerror = () => reject(new Error('WebSocket failed'));
  }), { op, args });
  await until(() => page.evaluate(() => {
    return !document.querySelector('dialog[open]') && Boolean(document.getElementById('channelsView'));
  }), 'chat ready');
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'EffortPicker', backend: 'fake', model: 'smart' });
  await invoke('bots.update', { botId: bot.id, folders: [{ path: dataDir, access: 'rw' }] });
  await invoke('bots.setRouting', { botId: bot.id, settings: {
    levels: [{ id: 't1', name: 'Primary' }], tiers: { t1: ['fake:smart'] }, efforts: {},
  } });
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('channels:show', { detail: { kind: 'channel', id: 'none' } })));
  await until(() => page.evaluate(() => document.getElementById('channelsView')?.offsetParent !== null), 'channels view active');
  await page.evaluate(id => document.dispatchEvent(new CustomEvent('channels:show', { detail: { kind: 'bot', id } })), bot.id);
  const row = page.locator('#botView .rt-cand-row[data-candidate="fake:smart"]');
  await row.waitFor();
  const chip = row.locator('.rt-picker-chip');
  await chip.click();
  const pop = page.locator('#botView .rt-picker:not([hidden])');
  const slider = pop.locator('[data-key="effort"]');
  await until(() => slider.count().then(n => n > 0), 'effort slider available');
  const bars = await slider.locator('i').count();
  ok('保存済みの bot 候補でエフォートの段を表示', bars >= 2, `段数=${bars}`);
  ok('bot の候補行を表示', await row.isVisible());
  await shot(page, 'after');
  await browser.close(); browser = null;
} catch (error) {
  console.error(error.stack || error);
  failures++;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) await server.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
}
if (failures) process.exitCode = 1;
else console.log('全て通過');
