import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';

process.env.PW_CORE ??= 'playwright-core';
const { startRig, makeRoot, openPage } = await import('../lib/child-modal-rig.mjs');
const rig = await startRig({ tag: 'sidebar-window', env: { PLEIAD_LOCALE: 'en' } });
try {
  const { page } = rig;
  page.setDefaultTimeout(7000);
  page.on('response', response => { if (response.status() >= 400 && response.request().resourceType() === 'script') console.error(response.status(), new URL(response.url()).pathname); });
  const ordinary = await makeRoot(rig, 'echo:sidebar fixture');
  await rig.client.cmd('setStatus', { sessionId: ordinary, status: 'Fixture start' });
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Fixture channel' });
  const thread = await invoke('channels.post', { channelId: channel.id, text: 'Fixture thread', new: true });
  await invoke('channels.post', { channelId: channel.id, threadId: thread.id, text: 'Fixture reply' });
  await page.addInitScript(() => localStorage.setItem('pleiad-lang', 'en'));
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const host = socket.connectToServer();
    const requests = new Map();
    let synthetic = [];
    socket.onMessage(raw => {
      const message = JSON.parse(raw);
      if (message.command === 'listSessions') requests.set(message.id, 'sessions');
      if (message.command === 'invoke' && message.args?.op === 'bots.list') requests.set(message.id, 'bots');
      host.send(raw);
    });
    host.onMessage(raw => {
      const response = JSON.parse(raw);
      if (response.kind !== 'response' || !response.ok) return socket.send(raw);
      const kind = requests.get(response.id);
      requests.delete(response.id);
      const result = response.result;
      if (kind === 'bots') {
        result.bots.push(...Array.from({ length: 128 }, (_, index) => ({
          id: `sidebar-bot-${index}`, name: `Synthetic bot ${index}`, icon: '✦', state: 'idle',
        })));
        return socket.send(JSON.stringify(response));
      }
      if (kind !== 'sessions') return socket.send(raw);
      const rows = Array.isArray(result) ? result : result.rows;
      if (Array.isArray(result) || result.full) {
        const template = rows.find(row => row.id === ordinary);
        assert(template);
        synthetic = Array.from({ length: 6933 - rows.length }, (_, index) => ({
          ...template, id: `sidebar-fixture-${index}`, title: `Synthetic conversation ${index}`,
          status: '', lastModified: Date.UTC(2000, 0, 1) - index,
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
  await viewport.press('Home');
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
  // The list moves up when the search results header finishes closing.
  await page.locator('#resHead').waitFor({ state: 'hidden' });
  await viewport.press('Home');
  await viewport.locator('.is-active').waitFor();
  const ordinaryRow = viewport.locator(`[data-session="${ordinary}"]`);
  await ordinaryRow.click();
  await ordinaryRow.and(viewport.locator('.sel')).waitFor();
  const ungrouped = viewport.locator('[data-side-key="group:"]');
  await viewport.evaluate((list) => {
    window.__sidebarDragTrace = [];
    for (const type of ['dragstart', 'dragover', 'drop', 'dragend']) {
      list.addEventListener(type, event => window.__sidebarDragTrace.push({
        type, target: event.target.closest('[data-side-key]')?.dataset.sideKey ?? null,
        row: list.querySelector('.sel')?.parentElement?.dataset.sideKey ?? null,
      }), true);
    }
  });
  const from = await ordinaryRow.boundingBox();
  const to = await ungrouped.locator('.grp-head').boundingBox();
  assert(from && to, 'both drag endpoints must be visible');
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const end = { x: to.x + Math.min(20, to.width / 2), y: to.y + to.height / 2 };
  await page.evaluate(points => { window.__sidebarDragEndpoints = points; }, { start, end });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // Start the native drag inside the row before crossing the nearby group header.
  await page.mouse.move(start.x - 30, start.y, { steps: 8 });
  await page.mouse.move(end.x, end.y, { steps: 16 });
  await page.mouse.up();
  await ungrouped.locator(`[data-session="${ordinary}"]`).waitFor();
  await page.locator('#faceChannels').click();
  // チャンネルは 1 行だけ。スレッドの行は脇に出さない（チャンネルの画面の投稿・ボードで見る）
  const channelSection = viewport.locator(`[data-side-key="chsec:${channel.id}"]`);
  await channelSection.waitFor();
  // チャンネルの読み込みが終わると投稿欄にフォーカスが移る。その後で一覧に End を送る。
  await page.locator('#chFeedPrompt:focus').waitFor();
  assert.equal(await channelSection.getByText('Fixture thread', { exact: true }).count(), 0);
  await viewport.press('End');
  // bot は作った時刻→id の文字の順（web/channels/bot-model.mjs）。同時刻の偽の bot では sidebar-bot-99 が最後
  const lastBot = viewport.getByText('Synthetic bot 99', { exact: true });
  await lastBot.waitFor();
  assert((await viewport.locator('.botsec-head').count()) <= 40);
  await viewport.press('Shift+F10');
  await page.getByRole('menu').waitFor();
  await page.keyboard.press('Escape');
  assert.deepEqual(rig.pageErrors, []);
  console.log(JSON.stringify(sample));
} catch (error) {
  console.error(rig.pageErrors);
  console.error(await rig.page.locator('#groups').evaluate(list => {
    const id = list.getAttribute('aria-activedescendant');
    const active = document.getElementById(id);
    return { id, active: active?.textContent, bottom: active?.getBoundingClientRect().bottom,
      selected: list.querySelector('.sel')?.dataset.key,
      first: list.querySelector('.row')?.dataset.session,
      rowGroup: list.querySelector('.sel')?.parentElement?.dataset.sideKey,
      dragTrace: window.__sidebarDragTrace,
      dragEndpoints: window.__sidebarDragEndpoints,
      viewport: list.getBoundingClientRect().bottom, top: list.scrollTop, height: list.scrollHeight, client: list.clientHeight };
  }));
  throw error;
} finally {
  await rig.close();
}
