import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

process.env.PW_CORE ??= 'playwright-core';
const { startRig, makeRoot, openPage, openMain, waitUntil } = await import('../lib/child-modal-rig.mjs');
const measureTimings = process.argv.includes('--measure');
const rig = await startRig({
  tag: 'react-saves', executablePath: process.env.PW_CHROMIUM ?? null,
  env: { PLEIAD_LOCALE: 'en' },
});
const requests = [], events = [];
try {
  const { page } = rig;
  execFileSync('git', ['init', '--quiet', rig.work]);
  const root = await makeRoot(rig, 'echo:stage 3a history');
  const group = await makeRoot(rig, 'echo:stage 3a group');
  const { sessionId: branch } = await rig.client.cmd('fork', { sessionId: group });
  const folders = ['alternate-a', 'alternate-b', 'rejected-folder', 'next-turn'].map(name => path.join(rig.work, name));
  for (const folder of folders) mkdirSync(folder);
  let interception;
  await page.addInitScript(() => localStorage.setItem('pleiad-lang', 'en'));
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const host = socket.connectToServer();
    const waiting = new Map();
    socket.onMessage(raw => {
      const message = JSON.parse(raw);
      const entry = { ...message, sentAt: performance.now() };
      requests.push(entry);
      waiting.set(message.id, entry);
      if (interception?.command === message.command) {
        const { replacement } = interception;
        interception = null;
        entry.deferReply = true;
        host.send(replacement ? JSON.stringify({ ...message, args: replacement }) : raw);
      } else host.send(raw);
    });
    host.onMessage(raw => {
      const reply = JSON.parse(raw);
      if (reply.kind === 'event') events.push(reply.event);
      const entry = waiting.get(reply.id);
      if (reply.kind !== 'response' || !entry) return socket.send(raw);
      waiting.delete(reply.id);
      entry.reply = reply;
      entry.receivedAt = performance.now();
      if (entry.deferReply) entry.release = () => socket.send(raw);
      else socket.send(raw);
    });
  });
  await openPage(rig);
  await openMain(rig, root);
  await page.getByText('echo:stage 3a history', { exact: true }).last().waitFor();
  const command = (mark, name) => waitUntil(() => requests.slice(mark).find(request => request.command === name), name, 8000, 10);
  const response = entry => waitUntil(() => entry.reply, entry.command + ' response', 8000, 10);
  const row = id => page.locator(`#groups .row[data-session="${id}"]`);
  const inStatus = (id, status) => page.locator(`[data-side-key="group:${status}"] .row[data-session="${id}"]`);
  async function statusInput(id, label = 'Change status') {
    await row(id).dispatchEvent('contextmenu', { clientX: 120, clientY: 160 });
    await page.getByText(label, { exact: true }).click();
    return page.getByPlaceholder('New status', { exact: true });
  }
  const cwdChip = page.locator('#cwdChip');
  async function folderInput(folder) {
    await cwdChip.click();
    const input = page.locator('#cwdPop .cpath');
    await input.fill(folder);
    return input;
  }
  async function measure(input, name, confirmed) {
    const mark = requests.length;
    const start = performance.now();
    await input.press('Enter');
    const entry = await command(mark, name);
    assert.equal((await response(entry)).ok, true);
    await confirmed();
    return { ms: performance.now() - start, rtt: entry.receivedAt - entry.sentAt };
  }
  // Initial reads have settled. Capture traffic before the first edit, through its follow-up reads.
  await delay(500);
  const start = requests.length;
  const statusTimes = [], folderTimes = [];
  let maxIdenticalChecks = 0;
  for (let i = 0; i < (measureTimings ? 30 : 2); i++) {
    const mark = requests.length;
    const status = i % 2 ? 'Stage A' : 'Stage B';
    const chooseStatus = await statusInput(root);
    await chooseStatus.fill(status);
    const confirmedStatus = inStatus(root, status).and(page.locator('.row:not(.pending-row)'));
    statusTimes.push(await measure(chooseStatus, 'setStatus', () => confirmedStatus.waitFor()));
    const folder = folders[i % 2];
    const confirmedCwd = page.locator('#cwdChip:not(.saving) .v', { hasText: path.basename(folder) });
    folderTimes.push(await measure(await folderInput(folder), 'setTurnSettings', () => confirmedCwd.waitFor()));
    await delay(200);
    const counts = new Map();
    for (const request of requests.slice(mark).filter(request => request.command === 'worktreeCheck')) {
      const key = JSON.stringify(request.args);
      counts.set(key, 1 + (counts.get(key) ?? 0));
    }
    maxIdenticalChecks = Math.max(maxIdenticalChecks, ...counts.values());
  }
  const listRequests = requests.slice(start).filter(request => request.command === 'listSessions').length;
  const summary = times => {
    const summarize = field => {
      const sorted = times.map(time => time[field]).sort((a, b) => a - b);
      const middle = sorted.length / 2;
      return { median: (sorted[middle - 1] + sorted[middle]) / 2, p95: sorted[Math.ceil(sorted.length * 0.95) - 1] };
    };
    return { display: summarize('ms'), wire: summarize('rtt') };
  };
  const statusMetrics = summary(statusTimes), folderMetrics = summary(folderTimes);
  console.log(JSON.stringify({ statusMetrics, folderMetrics, statusTimes, folderTimes, listRequests, maxIdenticalChecks }));
  assert.equal(listRequests, 0);
  assert(maxIdenticalChecks <= 1);
  if (measureTimings) {
    assert(statusMetrics.display.median <= 550);
    assert(folderMetrics.display.median <= 750);
  }

  const rejectStatus = await statusInput(root);
  await rejectStatus.fill('Rejected status');
  interception = { command: 'setStatus', replacement: { sessionId: root, status: 0 } };
  let mark = requests.length;
  await rejectStatus.press('Enter');
  const refusedStatus = await command(mark, 'setStatus');
  assert.equal((await response(refusedStatus)).ok, false);
  await inStatus(root, 'Rejected status').and(page.locator('.pending-row')).waitFor();
  refusedStatus.release();
  await inStatus(root, 'Stage A').waitFor();

  const change = await statusInput(root);
  await change.fill('Older local');
  interception = { command: 'setStatus' };
  mark = requests.length;
  await change.press('Enter');
  const older = await command(mark, 'setStatus');
  assert.equal((await response(older)).ok, true);
  await inStatus(root, 'Older local').waitFor();
  await rig.client.cmd('setStatus', { sessionId: root, status: 'Newer remote', alone: true });
  await waitUntil(() => events.some(event => event.type === 'status' && event.sessionId === root
    && event.status === 'Newer remote'), 'other client update before the local reply');
  older.release();
  await inStatus(root, 'Newer remote').waitFor();

  interception = { command: 'setTurnSettings', replacement: { sessionId: root, cwd: 0 } };
  mark = requests.length;
  const rejected = await folderInput(folders[2]);
  await rejected.press('Enter');
  const refused = await command(mark, 'setTurnSettings');
  assert.equal((await response(refused)).ok, false);
  await page.locator('#cwdChip .v', { hasText: 'rejected-folder' }).waitFor();
  assert(await page.locator('#cwdChip.saving').isVisible());
  refused.release();
  const failure = page.locator('.composer-note[data-kind="held"]');
  await failure.waitFor();
  await page.locator('#cwdChip .v', { hasText: 'alternate-b' }).waitFor();
  await inStatus(root, 'Newer remote').waitFor();
  await failure.getByRole('button', { name: 'Cancel', exact: true }).click();

  const changeGroup = await statusInput(group, 'Change group status');
  mark = requests.length;
  await changeGroup.fill('Moved family');
  await changeGroup.press('Enter');
  await inStatus(group, 'Moved family').waitFor();
  await waitUntil(() => requests.slice(mark).filter(request => request.command === 'setStatus' && request.reply?.ok).length === 2, 'group save');
  const currentRow = async id => {
    const rows = await rig.client.cmd('listSessions');
    return rows.find(row => row.id === id);
  };
  assert.equal((await currentRow(branch)).status, 'Moved family');
  assert.equal(requests.slice(mark).filter(request => request.command === 'listSessions').length, 0);

  mark = requests.length;
  await page.locator('#prompt').fill('echo:stage 3a immediate send');
  const draft = await command(mark, 'saveDraft');
  assert.equal(draft.args.sessionId, root);
  assert.equal(draft.args.text, 'echo:stage 3a immediate send');
  assert.equal((await response(draft)).ok, true);
  await page.locator('#draftSaved[data-state="saved"]').waitFor({ state: 'attached' });
  const draftListRequests = requests.slice(mark).filter(request => request.command === 'listSessions').length;
  assert.equal(draftListRequests, 0);
  console.log(JSON.stringify({ draftListRequests }));

  interception = { command: 'setTurnSettings' };
  const next = await folderInput(folders[3]);
  mark = requests.length;
  await next.press('Enter');
  const pending = await command(mark, 'setTurnSettings');
  await page.locator('#send').click();
  const send = await command(mark, 'sendMessage');
  assert.equal(path.resolve(send.args.settings.cwd), folders[3]);
  assert.equal((await response(pending)).ok, true);
  assert.equal((await response(send)).ok, true);
  pending.release();
  await page.getByText('echo:stage 3a immediate send', { exact: true }).last().waitFor();
  await waitUntil(async () => {
    const saved = await currentRow(root);
    return saved?.cwd === folders[3] && !saved.nextSettings;
  }, 'next turn applied and consumed the reserved folder');
  assert.deepEqual(rig.pageErrors, []);
  console.log('Rejection, two clients, group save and immediate send passed');

  const bundleUrl = new URL(rig.url);
  bundleUrl.pathname = '/static-bundle';
  const bundle = await fetch(bundleUrl, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(bundle.status, 200);
  assert.equal(bundle.headers.get('content-encoding'), 'gzip');
  console.log(JSON.stringify({ bundleGzipBytes: Number(bundle.headers.get('content-length')),
    bundleBytes: (await bundle.arrayBuffer()).byteLength }));
} catch (error) {
  console.error({ pageErrors: rig.pageErrors, commands: [...new Set(requests.map(request => request.command))] });
  throw error;
} finally {
  await rig.close();
}
