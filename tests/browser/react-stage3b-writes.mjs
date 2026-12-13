import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';

process.env.PW_CORE ??= 'playwright-core';
const { startRig, makeRoot, openPage, openMain, waitUntil } = await import('../lib/child-modal-rig.mjs');
const rig = await startRig({ tag: 'react-writes', executablePath: process.env.PW_CHROMIUM ?? null });
const requests = [];
let holdCommand = null, holdWatch = false;
try {
  const root = await makeRoot(rig, 'echo:stage 3b history');
  await rig.client.cmd('listSessions');
  const { page } = rig;
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const host = socket.connectToServer();
    const pending = new Map();
    socket.onMessage(raw => {
      const request = JSON.parse(raw);
      const entry = { request, held: request.command === holdCommand };
      if (entry.held) holdCommand = null;
      requests.push(entry);
      pending.set(request.id, entry);
      if (holdWatch && request.command === 'watchSession' && request.args.checkEmpty) {
        holdWatch = false;
        entry.forward = () => host.send(raw);
      } else host.send(raw);
    });
    host.onMessage(raw => {
      const reply = JSON.parse(raw);
      const entry = reply.kind === 'response' && pending.get(reply.id);
      if (!entry) return socket.send(raw);
      pending.delete(reply.id);
      entry.reply = reply;
      entry.replyAt = requests.length;
      if (entry.held) entry.release = () => socket.send(raw);
      else socket.send(raw);
    });
  });
  await openPage(rig);
  await openMain(rig, root);
  await page.getByText('echo:stage 3b history', { exact: true }).last().waitFor();
  const row = id => page.locator(`#groups .row[data-session="${id}"]`);
  const prompt = page.locator('#prompt');
  const promptValue = () => prompt.evaluate(node => node.value);
  const next = (mark, command) => waitUntil(() => requests.slice(mark).find(x => x.request.command === command), command, 8000, 10);
  const hold = entry => waitUntil(() => entry.release, `${entry.request.command} reply`, 8000, 10);
  const reads = (mark, end) => requests.slice(mark, end).map(x => x.request.command)
    .filter(name => ['listSessions', 'loadSession', 'listMessages'].includes(name));

  let mark = requests.length;
  const { sessionId: remoteId } = await rig.client.cmd('newSession', { cwd: rig.work, backend: 'fake' });
  await row(remoteId).waitFor({ timeout: 5000 });
  assert.equal(await row(root).evaluate(node => node.classList.contains('sel')), true);
  assert.deepEqual(reads(mark), [], 'a second client creates a row without reloading the list');

  mark = requests.length;
  holdCommand = 'newSession';
  await page.locator('#newSession').click();
  const creation = await next(mark, 'newSession');
  assert(await prompt.isEditable());
  assert.equal(await promptValue(), '');
  await prompt.fill('echo:stage 3b draft');
  const releaseCreation = await hold(creation);
  holdCommand = 'watchSession';
  holdWatch = true;
  releaseCreation();
  const watch = await next(mark, 'watchSession');
  const id = creation.reply.result.sessionId;
  assert.equal(watch.request.args.sessionId, id);
  assert.equal(watch.request.args.checkEmpty, true);
  assert.equal(await promptValue(), 'echo:stage 3b draft');
  assert(await prompt.isEditable());
  await prompt.press('End');
  await prompt.pressSequentially(' kept');
  const saved = await waitUntil(() => requests.slice(mark).find(x => x.request.command === 'saveDraft'
    && x.request.args.sessionId === id && x.request.args.text === 'echo:stage 3b draft kept' && x.reply?.ok), 'saved draft', 8000, 10);
  watch.forward();
  const releaseWatch = await hold(watch);
  assert.equal(watch.reply.result.empty, true);
  assert.equal(watch.reply.result.draft.text, saved.request.args.text);
  assert.deepEqual(reads(mark), [], 'creating an empty conversation does not reread list, history or send queue');

  mark = requests.length;
  await page.locator('#send').click();
  const bubble = page.locator('#thread .mw[data-message-id]').filter({ hasText: 'echo:stage 3b draft kept' });
  await bubble.waitFor({ timeout: 5000 });
  assert(!requests.slice(mark).some(x => x.request.command === 'sendMessage'));
  // Keep the acceptance reply behind a gate while checking the request.
  holdCommand = 'sendMessage';
  releaseWatch();
  const send = await next(mark, 'sendMessage');
  const releaseSend = await hold(send);
  assert.deepEqual(reads(mark, send.replyAt), [], 'acceptance does not reread list, history or send queue');
  assert.equal(send.request.args.sessionId, id);
  assert.equal(send.request.args.prompt, 'echo:stage 3b draft kept');
  assert.equal(send.reply.ok, true);
  releaseSend();
  assert.equal(await promptValue(), '');
  assert(!reads(mark).includes('listMessages'), 'the accepted send is applied without rereading the send queue');
  console.log('Second client, creation, editable draft, early send and queue reads passed');
} finally {
  await rig.close();
}
