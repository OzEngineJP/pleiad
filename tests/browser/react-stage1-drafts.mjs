import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';

process.env.PW_CORE ??= 'playwright-core';
const { startRig, makeRoot, openPage, waitUntil } = await import('../lib/child-modal-rig.mjs');
const rig = await startRig({ tag: 'react-drafts', executablePath: process.env.PW_CHROMIUM ?? null });
try {
  const a = await makeRoot(rig, 'echo:first history');
  const b = await makeRoot(rig, 'echo:second history');
  await rig.client.cmd('saveDraft', { sessionId: a, text: 'old draft from host', attached: [], version: 2 });
  const { page } = rig;
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  let settingsFailures = 0;
  let settingsId, savedSettings;
  const held = new Map();
  let rejectNextFirstHistory = false;
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const host = socket.connectToServer();
    const requests = new Map();
    socket.onMessage(raw => {
      const message = JSON.parse(raw);
      if (message.command === 'setTurnSettings') {
        const manual = message.args.autoPick === false;
        if (manual || settingsFailures > 0) {
          if (manual) requests.set(message.id, 'autoPick');
          else settingsFailures--;
          return host.send(JSON.stringify({ ...message, args: { ...message.args, sessionId: 'missing' } }));
        }
        settingsId = message.id;
      }
      if (message.command === 'loadSession') {
        requests.set(message.id, message.args.sessionId);
        if (rejectNextFirstHistory && message.args.sessionId === a) {
          rejectNextFirstHistory = false;
          // Use the host's validation to send a real command rejection.
          return host.send(JSON.stringify({ ...message, command: 'invoke', args: { op: 'settings.set', args: {} } }));
        }
      }
      host.send(raw);
    });
    host.onMessage(raw => {
      const response = JSON.parse(raw);
      if (response.kind === 'response' && response.id === settingsId) savedSettings = response.ok;
      const id = requests.get(response.id);
      if (response.kind !== 'response' || !id) return socket.send(raw);
      requests.delete(response.id);
      held.set(id, { ok: response.ok, send: () => socket.send(raw) });
    });
  });
  await openPage(rig);
  const select = id => page.locator(`#groups .row[data-session="${id}"]`).click();
  const prompt = page.locator('#prompt');
  const draft = () => prompt.evaluate(element => element.value);
  await select(a);
  await page.locator('#historyWait .history-skeleton').first().waitFor();
  assert(await prompt.isEditable(), 'the draft is editable before history arrives');
  await prompt.fill('new first draft');
  assert(await page.locator('#send').isDisabled(), 'send remains blocked during history');
  await select(b);
  await page.locator('#historyWait .history-skeleton').first().waitFor();
  assert.equal(await draft(), '');
  await prompt.fill('new second draft');
  assert(held.has(a) && held.has(b), 'real history replies were captured');
  held.get(a).send();
  held.get(b).send();
  await page.locator('#thread').getByText('echo:second history', { exact: true }).waitFor();
  await page.locator('#historyWait .history-skeleton').first().waitFor({ state: 'hidden' });
  assert.equal(await draft(), 'new second draft');
  held.delete(a);
  rejectNextFirstHistory = true;
  await select(a);
  assert.equal(await draft(), 'new first draft');
  await page.locator('#historyWait .history-skeleton').first().waitFor();
  const refusal = await waitUntil(() => held.get(a), 'host rejected the command');
  assert.equal(refusal.ok, false);
  refusal.send();
  const failure = page.locator('.composer-note[data-kind="failed"]');
  await failure.waitFor();
  await page.locator('#historyWait .history-skeleton').first().waitFor({ state: 'hidden' });
  assert.equal(await draft(), 'new first draft');
  assert(await prompt.isEditable());
  assert(await page.locator('#send').isDisabled());
  await prompt.fill('new first draft after error');
  held.delete(a);
  await failure.locator('button').click();
  const retried = await waitUntil(() => held.get(a), 'host replied to history retry');
  assert.equal(retried.ok, true);
  retried.send();
  await page.locator('#thread').getByText('echo:first history', { exact: true }).waitFor();
  assert.equal(await draft(), 'new first draft after error');
  for (const [sessionId, expected] of [[a, 'new first draft after error'], [b, 'new second draft']]) {
    let saved;
    for (let attempt = 0; attempt < 25 && saved !== expected; attempt++) {
      saved = (await rig.client.cmd('loadSession', { sessionId })).draft?.text;
      if (saved !== expected) await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.equal(saved, expected, 'draft was saved to its original conversation');
  }
  const chip = page.locator('#modelChip');
  const pop = page.locator('#modelPop');
  const nav = pop.locator('[data-key="nav:model"]');
  const focused = locator => locator.evaluate(element => document.activeElement === element);

  await chip.click();
  await nav.click();
  await pop.locator('[data-key="model:fast"]').waitFor();
  await page.keyboard.press('Escape');
  assert(await nav.isVisible(), 'Escape returns to the first level');
  assert(await focused(nav), 'focus returns to the model row');
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'hidden', timeout: 3000 });

  // Fail the change and the first retry. Let the second retry succeed immediately.
  settingsFailures = 2;
  await chip.click();
  await nav.click();
  await pop.locator('[data-key="model:fast"]').click();
  const note = page.locator('#composerNote');
  const retry = note.getByRole('button', { name: '再試行' });
  const firstRetry = await retry.elementHandle();
  await retry.click();
  await page.waitForFunction(button => !button.isConnected, firstRetry, { timeout: 3000 });
  await waitUntil(() => focused(retry), 'retry focused after another failure', 3000);
  // Keep the retry button mounted and focused until the save response arrives, even on a slow host.
  await note.evaluate(row => row.addEventListener('click', () => {
    for (const animation of row.getAnimations()) animation.pause();
  }, { once: true }));
  await retry.click();
  await waitUntil(() => savedSettings, 'host saved the settings', 3000);
  assert(await note.evaluate(row => row.getAnimations().some(a => a.playState === 'paused')));
  await waitUntil(() => focused(prompt), 'prompt focused after successful retry', 3000);
  await note.evaluate(row => row.getAnimations().forEach(a => a.play()));
  await note.waitFor({ state: 'hidden', timeout: 3000 });
  assert(await focused(prompt));

  // Open the manual list while switching off automatic selection, then reject that change.
  await chip.click();
  const auto = pop.getByRole('switch');
  savedSettings = false;
  await auto.click({ timeout: 3000 });
  await waitUntil(() => savedSettings, 'automatic selection saved', 3000);
  await auto.click();
  const rejected = await waitUntil(() => held.get('autoPick'), 'host rejected manual selection', 3000);
  assert.equal(rejected.ok, false);
  await nav.click({ timeout: 3000 });
  const manual = pop.locator('[data-key="model:fast"]');
  await manual.waitFor({ timeout: 3000 });
  rejected.send();
  await retry.waitFor({ timeout: 3000 });
  assert.equal(await manual.count(), 0, 'automatic selection closes the manual list');
  assert.equal(await auto.getAttribute('aria-checked'), 'true');
  assert.equal(await nav.getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await chip.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(rig.pageErrors, []);
  console.log('Draft ownership, loading UI and composer focus passed');
} finally {
  await rig.close();
}
