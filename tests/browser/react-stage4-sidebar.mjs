import assert from 'node:assert/strict';

process.env.PW_CORE ??= 'playwright-core';
const { startRig, makeRoot, openPage } = await import('../lib/child-modal-rig.mjs');
const rig = await startRig({ tag: 'sidebar-window', env: { AGENT_HOST_LOCALE: 'en' } });
try {
  const { page } = rig;
  page.on('response', response => { if (response.status() >= 400 && response.request().resourceType() === 'script') console.error(response.status(), new URL(response.url()).pathname); });
  const ordinary = await makeRoot(rig, 'echo:sidebar fixture');
  await rig.client.cmd('setStatus', { sessionId: ordinary, status: 'Fixture start' });
  await page.addInitScript(() => localStorage.setItem('agent-host-lang', 'en'));
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const host = socket.connectToServer();
    const requests = new Set();
    let synthetic = [];
    socket.onMessage(raw => {
      const message = JSON.parse(raw);
      if (message.command === 'listSessions') requests.add(message.id);
      host.send(raw);
    });
    host.onMessage(raw => {
      const response = JSON.parse(raw);
      if (response.kind !== 'response' || !requests.delete(response.id) || !response.ok) return socket.send(raw);
      const result = response.result;
      const rows = Array.isArray(result) ? result : result.rows;
      if (Array.isArray(result) || result.full) {
        const template = rows.find(row => row.id === ordinary);
        assert(template);
        synthetic = Array.from({ length: 6933 - rows.length }, (_, index) => ({
          ...template, id: `sidebar-fixture-${index}`, title: `Synthetic conversation ${index}`,
          status: '', lastModified: '2000-01-01T00:00:00.000Z',
        }));
        rows.push(...synthetic);
      } else if (result.order) result.order.push(...synthetic.map(row => row.id));
      socket.send(JSON.stringify(response));
    });
  });
  await openPage(rig);
  const viewport = page.locator('#groups');
  const rows = viewport.locator('.row[data-session]');
  const sample = {};
  async function bounded(name) {
    const count = await rows.count();
    assert(count > 0 && count <= 40, `${name}: ${count} mounted rows`);
    sample[name] = count;
  }
  await viewport.getByText('Synthetic conversation 0', { exact: true }).waitFor();
  await bounded('initial');
  await viewport.evaluate(node => { node.scrollTop = node.scrollHeight / 2; });
  await page.waitForFunction(() => Number(document.querySelector('#groups [data-session^="sidebar-fixture-"]')?.dataset.session.split('-').at(-1)) > 1000);
  await bounded('middle');
  await viewport.press('End');
  await viewport.getByText('Synthetic conversation 6931', { exact: true }).waitFor();
  await page.waitForFunction(() => {
    const list = document.getElementById('groups');
    const active = document.getElementById(list.getAttribute('aria-activedescendant'));
    return active?.textContent.includes('Synthetic conversation 6931') && active.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1;
  });
  await bounded('end');
  await viewport.press('ArrowUp');
  await page.waitForFunction(() => document.querySelector('#groups .is-active')?.textContent.includes('Synthetic conversation 6930'));
  const search = page.locator('#q');
  await search.fill('Synthetic conversation 4821');
  await viewport.getByText('Synthetic conversation 4821', { exact: true }).waitFor();
  await search.press('ArrowDown');
  assert(await search.getAttribute('aria-activedescendant'));
  await search.press('Escape');
  await viewport.press('Home');
  await viewport.locator('.is-active').waitFor();
  const ordinaryRow = viewport.locator(`[data-session="${ordinary}"]`);
  await ordinaryRow.click();
  await ordinaryRow.and(viewport.locator('.sel')).waitFor();
  const ungrouped = viewport.locator('.grp-head').filter({ hasText: 'No status' });
  await ordinaryRow.dragTo(ungrouped);
  await viewport.locator('.grp').filter({ has: ungrouped }).locator(`[data-session="${ordinary}"]`).waitFor();
  assert.deepEqual(rig.pageErrors, []);
  console.log(JSON.stringify(sample));
} catch (error) {
  console.error(rig.pageErrors);
  console.error(await rig.page.locator('#groups').evaluate(list => {
    const id = list.getAttribute('aria-activedescendant');
    const active = document.getElementById(id);
    return { id, active: active?.textContent, bottom: active?.getBoundingClientRect().bottom,
      viewport: list.getBoundingClientRect().bottom, top: list.scrollTop, height: list.scrollHeight, client: list.clientHeight };
  }));
  throw error;
} finally {
  await rig.close();
}
