require('../lib/source-read-guard.cjs');
// PC では明示しても Pleiad Agent を選べない。
// node tests/browser/pleiad-agent-picker.cjs
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SHOTS_DIR = process.env.SHOTS_DIR || path.join(process.cwd(), 'temporary', 'screenshots');

function findChromium() {
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  if (!fs.existsSync(base)) return undefined;
  const dirs = fs.readdirSync(base).filter(d => d.startsWith('chromium-') || d.startsWith('chromium_headless_shell-')).sort();
  for (const dir of dirs.reverse()) {
    const exe = path.join(base, dir, 'chrome-win64/chrome.exe');
    if (fs.existsSync(exe)) return exe;
    const shell = path.join(base, dir, 'chrome-headless-shell-win64/chrome-headless-shell.exe');
    if (fs.existsSync(shell)) return shell;
  }
  return undefined;
}

async function openAgentPicker(page) {
  await page.waitForSelector('html[data-agent-gate]', { state: 'attached', timeout: 15000 });
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close?.());
  await page.waitForFunction(() => {
    const c = document.getElementById('modelChip');
    return c && !c.classList.contains('checking') && c.offsetParent;
  }, null, { timeout: 20000 });
  await page.locator('#modelChip').click();
  await page.waitForSelector('#modelPop:not([hidden])', { timeout: 10000 });
  await page.locator('#modelPop [data-key="nav:agent"]').click();
  await page.waitForSelector('#modelPop [data-key^="backend:"]', { timeout: 10000 });
}

async function runCase({ chromium, backends, shotName }) {
  const { startServer } = await import('../lib/server.mjs');
  const { open } = await import('../lib/ws-client.mjs');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-agent-picker-'));
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: backends, PLEIAD_LOCALE: 'ja' } });
  const client = await open({ port: server.port, token: server.token });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('completeSetup', { backend: 'fake' });

  const browser = await chromium.launch({ headless: true, executablePath: findChromium() });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', locale: 'ja-JP' });
  const page = await context.newPage();
  const logs = [];
  page.on('console', msg => logs.push(`console ${msg.type()}: ${msg.text()}`));
  page.on('pageerror', err => logs.push(`pageerror: ${err.message}`));
  // デスクトップのローカル窓（Plus のクラウドが使えるアカウント）を模擬
  await page.addInitScript(() => {
    const plus = {
      use: true, ok: true, available: true, status: 'plus', state: 'on', email: 'ao@example.com', hosts: [],
      cloud: { visible: true, state: 'stopped', reason: null, stopped: true },
    };
    window.plyDesktop = {
      platform: 'win32',
      setTitleBar: () => {},
      notifyCompletion: () => {},
      onNotificationClick: () => () => {},
      chooseFolder: async () => null,
      hosts: {
        init: async () => ({ ok: true, hosts: [], plus, encrypted: true }),
        list: async () => ({ ok: true, hosts: [], plus }),
        setPlusUse: async () => ({ ok: true }),
        admit: async () => ({ ok: true }),
        pair: async () => ({ ok: true }),
        cancelPair: async () => ({ ok: true }),
        open: async () => ({ ok: true }),
        rename: async () => ({ ok: true }),
        remove: async () => ({ ok: true }),
        onCode: () => () => {},
        onChange: () => () => {},
      },
    };
  });
  try {
    await page.goto(`http://127.0.0.1:${server.port}/?token=${encodeURIComponent(server.token)}`, { waitUntil: 'load' });
    await openAgentPicker(page);
    const info = await page.evaluate(() => {
      const pop = document.getElementById('modelPop');
      return { text: pop?.innerText ?? '', hasRow: Boolean(pop?.querySelector('[data-key="backend:pleiad-agent"]')) };
    });
    if (info.hasRow || info.text.includes('Pleiad Agent') || info.text.includes('試験中') || info.text.includes('クラウドで開く')) {
      throw new Error('unexpected Pleiad Agent row on PC: ' + JSON.stringify(info));
    }
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    const target = path.join(SHOTS_DIR, shotName);
    await page.screenshot({ path: target, fullPage: true });
    console.log(`shot ${target}`);
  } catch (err) {
    if (logs.length) console.error(logs.slice(-30).join('\n'));
    throw err;
  } finally {
    await browser.close().catch(() => {});
    client?.close?.();
    await server.stop().catch(() => {});
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* 一時置き場 */ }
  }
}

async function main() {
  const PW = process.env.PW_CORE || 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core';
  const { chromium } = require(PW);
  await runCase({ chromium, backends: 'fake,claude,codex', shotName: 'agent-picker-off-light-1280.png' });
  await runCase({ chromium, backends: 'fake,claude,codex,pleiad-agent', shotName: 'agent-picker-on-light-1280.png' });
  console.log('PASS pleiad-agent-picker');
}

main().catch(e => { console.error(e); process.exitCode = 1; });
