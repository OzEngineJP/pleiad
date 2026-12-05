import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { runInThisContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const temporary = path.join(ROOT, 'temporary');
await mkdir(temporary, { recursive: true });
const base = await mkdtemp(path.join(temporary, 'session-open-'));
const dataDir = path.join(base, 'data');
const fixture = fileURLToPath(new URL('history-window-seed.mjs', import.meta.url));
let server, client, browser;
try {
  execFileSync(process.execPath, [fixture, dataDir, path.join(base, 'work')]);
  server = await startServer({ dataDir, env: {
    PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja',
    PLEIAD_FAKE_SUBAGENTS: path.join(dataDir, 'fake-subagents.json'),
  } });
  client = await open(server);
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('completeSetup', { backend: 'fake' });
  await client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: false } });
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // ログインしていない画面は、左の列のワークスペースをまず Plus に尋ね、401 ならこの PC の個人のワークスペースで出す（想定どおりの 401）
  const signedOutProbe = url => url !== undefined && new URL(url).pathname === '/workspace-data/workspaces';
  page.on('console', message => { if (message.type() === 'error' && !(message.text().includes('status of 401') && signedOutProbe(message.location().url))) errors.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400 && !(response.status() === 401 && signedOutProbe(response.url()))) errors.push(`${response.status()} ${new URL(response.url()).pathname}`); });
  const home = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  const runningTools = process.argv.includes('--running-tools');
  const script = new URL(runningTools ? 'running-tools.cjs'
    : process.argv.includes('--history-window') ? 'history-window.cjs' : 'session-open.cjs', import.meta.url);
  const check = runInThisContext(await readFile(script, 'utf8'), { filename: script.pathname });
  try {
    if (runningTools) {
      await page.goto(home);
      await page.locator('html[data-agent-gate="off"]').waitFor();
      await page.locator('.row[data-session="history-window"]').click();
      await page.locator('#thread .m.user').first().waitFor({ state: 'attached' });
    }
    console.log(await check(page, home));
  } catch (error) {
    const screen = await page.evaluate(() => ({ title: document.title, prompt: document.getElementById('prompt')?.disabled,
      thread: document.getElementById('thread')?.textContent?.slice(0, 120), groups: document.getElementById('groups')?.childElementCount }));
    console.error(screen, errors);
    if (errors.length) throw new AggregateError([error, ...errors.map(message => Error(message))]);
    throw error;
  }
  assert.deepEqual(errors, []);
} finally {
  client?.close();
  await browser?.close();
  await server?.stop();
  if (path.dirname(base) !== temporary) throw Error('unexpected fixture directory');
  await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
