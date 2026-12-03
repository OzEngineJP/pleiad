// Exercise a rejected browser send against an isolated fake-backend server.
import assert from 'node:assert/strict';
import { makeRoot, openMain, openPage, startRig } from '../lib/child-modal-rig.mjs';

const rig = await startRig({ tag: 'g4-message-delivery' });
try {
  const { page, client } = rig;
  page.setDefaultTimeout(10_000);
  const sessionId = await makeRoot(rig);
  const retryText = 'echo:G4 retry after rejection';
  const cancelText = 'echo:G4 cancel after rejection';
  const rejection = 'Test delivery rejection';
  const held = new Map();
  const attempts = new Map();
  await page.routeWebSocket(/\/ws(?:\?|$)/, route => {
    const server = route.connectToServer();
    route.onMessage(raw => {
      const { command, args, id } = JSON.parse(String(raw));
      const text = args?.prompt;
      if (command !== 'sendMessage' || ![retryText, cancelText].includes(text)) {
        server.send(raw);
        return;
      }
      const ids = attempts.get(text) ?? [];
      ids.push(args.messageId);
      attempts.set(text, ids);
      if (ids.length === 1) {
        held.set(text, () => route.send(JSON.stringify({ kind: 'response', id, ok: false, error: rejection })));
      } else {
        server.send(raw);
      }
    });
  });
  await openPage(rig);
  await openMain(rig, sessionId);
  await page.locator('#thread .m.ai').first().waitFor();

  const rowFor = text => page.locator('#thread .m.user').filter({ hasText: text });
  async function rejectSend(text) {
    const row = rowFor(text);
    const status = row.locator('.outbox-status');
    await page.locator('#prompt').fill(text);
    await page.locator('#send').click();
    try { await status.locator('.run').waitFor(); }
    catch (error) {
      console.error({ attemptCount: attempts.get(text)?.length ?? 0, status: await status.allTextContents(), pageErrors: rig.pageErrors });
      throw error;
    }
    await row.getByText('送信中', { exact: true }).waitFor();
    assert.equal(await row.count(), 1);
    assert.equal(await page.locator('#prompt').evaluate(element => element.value), '');
    const reject = held.get(text);
    assert.ok(reject, 'send is waiting for the test transport response');
    reject();
    await row.getByText(rejection, { exact: false }).waitFor();
    assert.equal(await status.locator('.run').count(), 0);
    return status;
  }

  const retry = await rejectSend(retryText);
  const beforeRetry = client.mark();
  await retry.getByRole('button', { name: '再送する', exact: true }).click();
  await page.locator('#thread .m.ai .body').filter({ hasText: 'G4 retry after rejection' }).waitFor();
  assert.equal(await rowFor(retryText).count(), 1);
  assert.equal(attempts.get(retryText)?.length, 2);
  assert.equal(attempts.get(retryText)[0], attempts.get(retryText)[1]);
  await client.waitFor(event => event.type === 'turnEnd' && event.sessionId === sessionId, { from: beforeRetry, ms: 15_000 });
  const history = await client.cmd('loadSession', { sessionId });
  assert.equal(history.messages.filter(m => m.role === 'user' && m.text === retryText).length, 1);

  const cancel = await rejectSend(cancelText);
  await cancel.getByRole('button', { name: '取り消す', exact: true }).click();
  await rowFor(cancelText).waitFor({ state: 'detached' });
  assert.equal(await page.locator('#prompt').evaluate(element => element.value), '');
  const afterCancel = await client.cmd('loadSession', { sessionId });
  assert.ok(!afterCancel.messages.some(m => m.text === cancelText));
  assert.deepEqual(rig.pageErrors, []);
  console.log('PASS Sending, rejection, retry with the same message ID, and cancellation');
} finally {
  await rig.close();
}
