import assert from 'node:assert/strict';

process.env.PW_CORE ??= 'playwright-core';
const { startRig, makeRoot, openPage } = await import('../lib/child-modal-rig.mjs');
const rig = await startRig({ tag: 'react-drafts', executablePath: process.env.PW_CHROMIUM ?? null });
try {
  const a = await makeRoot(rig, 'echo:first history');
  const b = await makeRoot(rig, 'echo:second history');
  await rig.client.cmd('saveDraft', { sessionId: a, text: 'old draft from host', attached: [], version: 2 });
  const { page } = rig;
  const held = new Map();
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const host = socket.connectToServer();
    const requests = new Map();
    socket.onMessage(raw => {
      const message = JSON.parse(raw);
      if (message.command === 'loadSession') requests.set(message.id, message.args.sessionId);
      host.send(raw);
    });
    host.onMessage(raw => {
      const response = JSON.parse(raw);
      const id = requests.get(response.id);
      if (response.kind !== 'response' || !id) return socket.send(raw);
      requests.delete(response.id);
      held.set(id, () => socket.send(raw));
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
  held.get(a)();
  held.get(b)();
  await page.locator('#thread').getByText('echo:second history', { exact: true }).waitFor();
  await page.locator('#historyWait .history-skeleton').first().waitFor({ state: 'hidden' });
  assert.equal(await draft(), 'new second draft');
  await select(a);
  assert.equal(await draft(), 'new first draft');
  for (const [sessionId, expected] of [[a, 'new first draft'], [b, 'new second draft']]) {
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
