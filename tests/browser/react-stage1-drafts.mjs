import assert from 'node:assert/strict';

process.env.PW_CORE ??= 'playwright-core';
const { startRig, makeRoot, openPage, waitUntil } = await import('../lib/child-modal-rig.mjs');
const rig = await startRig({ tag: 'react-drafts', executablePath: process.env.PW_CHROMIUM ?? null });
try {
  const a = await makeRoot(rig, 'echo:first history');
  const b = await makeRoot(rig, 'echo:second history');
  await rig.client.cmd('saveDraft', { sessionId: a, text: 'old draft from host', attached: [], version: 2 });
  const { page } = rig;
  const held = new Map();
  let rejectNextFirstHistory = false;
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const host = socket.connectToServer();
    const requests = new Map();
    socket.onMessage(raw => {
      const message = JSON.parse(raw);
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
  assert.deepEqual(rig.pageErrors, []);
  console.log('Draft ownership and loading UI passed');
} finally {
  await rig.close();
}
