// Run: node tests/browser/delegate-card.mjs
import { scrollToHistory } from '../lib/scroll-history.mjs';
import '../lib/source-read-guard.cjs';
// DELEGATE_CARD_SHOTS sets the optional screenshot directory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

fs.mkdirSync(path.join(ROOT, 'temporary'), { recursive: true });
const base = fs.mkdtempSync(path.join(ROOT, 'temporary', 'delegate-card-'));
const work = path.join(base, 'work'), gates = path.join(base, 'gates');
fs.mkdirSync(work);
fs.mkdirSync(gates);
const shots = process.env.DELEGATE_CARD_SHOTS;
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
const page = await browser.newPage();
const evaluate = (fn, arg) => page.evaluate(fn, arg);
const wait = async (fn, label) => {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`timeout: ${label}`);
};
const selector = '.tc[data-tool$="pleiad_delegate"]';
let server, client;
try {
  // やり直しの候補が使えると分かるには、使用量を取っている必要がある（テストの既定は off。fake だけなので子プロセスは起こさない）
  server = await startServer({ dataDir: path.join(base, 'data'), env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja', PLEIAD_ROUTING_USAGE: 'on', PLEIAD_FAKE_GATE_DIR: gates } });
  console.log(`fake server pid=${server.child.pid} port=${server.port}`);
  client = await open({ ...server, autoAllow: true });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('completeSetup', { backend: 'fake' });
  const first = await client.runTurn({ backend: 'fake', cwd: work, prompt: 'echo:Delegate card regression' });
  const parent = first.sessionId;
  await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}`);
  await wait(() => evaluate(() => !!document.querySelector('#groups .row[data-session]')), 'session list');
  // Close onboarding deliberately before selecting the parent conversation.
  await evaluate(() => document.getElementById('onboardingDialog')?.close());
  await evaluate(id => document.querySelector(`#groups .row[data-session="${id}"]`).click(), parent);
  await wait(() => evaluate(() => !!document.querySelector('#prompt')), 'composer');
  await evaluate(sel => {
    window.__delegateBeforeResult = [];
    window.__delegateObserver?.disconnect();
    window.__delegateObserver = new MutationObserver(() => {
      for (const card of document.querySelectorAll(sel)) {
        if (!card.querySelector('.tc-output')) window.__delegateBeforeResult.push({ id: card.dataset.taskId ?? null, go: !!card.querySelector('.tc-go') });
      }
    });
    window.__delegateObserver.observe(document.body, { childList: true, subtree: true });
  }, selector);

  const call = async (name, args) => {
    const from = client.mark();
    await client.cmd('runTurn', { sessionId: parent, prompt: 'ply:' + JSON.stringify({ name, arguments: args }) });
    const result = await client.waitFor(e => e.sessionId === parent && e.type === 'tool.result', { from, ms: 30_000 });
    await client.waitFor(e => e.sessionId === parent && e.type === 'turnEnd', { from, ms: 30_000 });
    return JSON.parse(result.text);
  };
  const delegate = (title, task) => call('pleiad_delegate', { backend: 'fake', kind: 'mechanical', title, task });
  const A = await delegate('A: cancelled investigation', 'active-shell');
  await call('pleiad_task_cancel', { taskId: A.taskId });
  const B = await delegate('B: follow up A', `echo:Investigate cancelled task ${A.taskId}`);
  const C = await delegate('C: follow up A and B', `echo:Compare ${A.taskId} and ${B.taskId}`);
  const ids = [A.taskId, B.taskId, C.taskId];
  const readCards = () => evaluate(sel => [...document.querySelectorAll(sel)].map(card => ({
    id: card.dataset.taskId, result: card.dataset.taskId && JSON.parse(card.querySelector('.tc-output pre').textContent).taskId,
    arrows: card.querySelectorAll(':scope > .tc-delegate-action > button[aria-label]').length,
    state: card.querySelector('.tc-head').getAttribute('aria-label'),
  })), selector);
  // Tool results bind the ids before agentTasks supplies the states used by the headings.
  const checkCards = async phase => {
    let rows;
    try {
      await wait(async () => {
        rows = await readCards();
        return rows.length === 3 && rows.every(row => row.id)
          && rows[0].state?.includes('停止済み') && rows.slice(1).every(row => row.state?.includes('完了'));
      }, `${phase} delegate card states`);
      assert.deepEqual(rows.map(row => row.id), ids);
      assert.ok(rows.every(row => row.id === row.result && row.arrows === 1));
    } finally {
      console.log(phase, JSON.stringify(rows));
    }
  };
  await checkCards('live:');
  const pending = await evaluate(() => window.__delegateBeforeResult);
  assert.ok(pending.length, 'observed tool starts before their results');
  assert.ok(pending.every(row => row.id === null && !row.go), 'no task binding before result');
  if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, 'delegate-card-fix-live.png') }); }

  await page.reload();
  await page.waitForFunction(scrollToHistory, { count: 3 });
  await checkCards('history:');
  // The arrow must select B's child, even though B's request contains A's id.
  await evaluate(sel => {
    const card = document.querySelectorAll(sel)[1];
    card.querySelector('.tc-details').open = true;
    card.querySelector('.tc-tabs button').click();
    card.scrollIntoView({ block: 'center' });
  }, selector);
  if (shots) await page.screenshot({ path: path.join(shots, 'delegate-card-fix-history.png') });
  await evaluate(sel => document.querySelectorAll(sel)[1].querySelector('.tc-go').click(), selector);
  await wait(() => evaluate(() => !!document.querySelector('#workDialog[open]')), 'child dialog');
  await wait(() => evaluate(() => !!document.querySelector('#workList [aria-current="true"]')), 'selected child');
  const selected = await evaluate(() => document.querySelector('#workList [aria-current="true"]').dataset.key);
  assert.equal(selected, `t:${B.taskId}`);
  if (shots) await page.screenshot({ path: path.join(shots, 'delegate-card-fix-child.png') });

  // やり直し: 送った後はその返事だけを画面へ通し、後から届くタスクの一覧の配信では描き直せない状態にする
  await client.cmd('setDelegationRouting', { settings: { tiers: { t1: ['fake:fast'] } } });
  let holdAfterRetry = false, retryId = null;
  await page.routeWebSocket(/./, socket => {
    const upstream = socket.connectToServer();
    socket.onMessage(message => {
      const frame = JSON.parse(message);
      if (holdAfterRetry && frame.command === 'retryAgentTask') retryId = frame.id;
      upstream.send(message);
    });
    upstream.onMessage(message => {
      const frame = retryId === null ? null : JSON.parse(message);
      if (!frame || (frame.kind === 'response' && frame.id === retryId)) socket.send(message);
    });
  });
  await page.reload();
  const retried = page.locator(`${selector}[data-task-id="${C.taskId}"]`);
  await retried.locator('.rt-retry-open').waitFor({ state: 'attached', timeout: 30_000 });
  await retried.locator('.tc-details').evaluate(details => { details.open = true; });
  await retried.locator('.rt-retry-open').click();
  holdAfterRetry = true;
  await page.locator('.rt-retry .rt-retry-actions .btn-primary').click();
  await retried.locator('.rt-retried-row').waitFor({ state: 'attached', timeout: 15_000 });
  console.log('PASS: live starts, cancellation, three delegates, history, child arrow and retry');

  // ターン中に開いて読み返した古い行は、ターンが終わった後の静かな読み直し（応答は画面の高さ分の窓）でも残る
  const lines = '\n\nline a\n\nline b\n\nline c\n\nline d';
  const long = (await client.runTurn({ backend: 'fake', cwd: work, prompt: `echo:turn 0${lines}` })).sessionId;
  for (let n = 1; n < 8; n++) await client.runTurn({ sessionId: long, prompt: `echo:turn ${n}${lines}` });
  const steps = [...[1, 2, 3, 4, 5].map(n => ({ text: `L${n}${lines}` })), { gate: 'read-back' }];
  const running = client.cmd('runTurn', { sessionId: long, prompt: 'steps:' + JSON.stringify({ steps }) });
  const reader = await browser.newPage();
  await reader.goto(`http://127.0.0.1:${server.port}/?token=${server.token}`);
  await reader.locator(`#groups .row[data-session="${long}"]`).waitFor();
  await reader.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await reader.locator(`#groups .row[data-session="${long}"]`).click();
  await reader.waitForFunction(() => document.getElementById('thread').textContent.includes('L5'));
  const rows = () => reader.evaluate(() => [...document.querySelectorAll('#thread > .mw[data-key^="m:"]')].map(row => Number(row.dataset.key.slice(2))));
  const opened = (await rows())[0];
  for (let round = 0; round < 3; round++) {
    const top = (await rows())[0];
    await reader.evaluate(() => { const log = document.getElementById('log'); log.scrollTop = 0; log.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); });
    await wait(async () => (await rows())[0] < top, 'older rows');
  }
  const before = await rows();
  assert.ok(before[0] < opened, 'read back past the opened window');
  fs.writeFileSync(path.join(gates, 'read-back'), '');
  await running;
  await wait(async () => (await rows()).at(-1) > before.at(-1), 'saved reply after the turn');
  const after = await rows();
  assert.ok(before.every(key => after.includes(key)), `older rows kept: ${before[0]} -> ${after[0]}`);
  console.log('PASS: rows read back during a turn stay after the quiet reload');
} finally {
  await browser.close();
  client?.close();
  await server?.stop();
  // base is created by this test, entirely inside the worktree.
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
