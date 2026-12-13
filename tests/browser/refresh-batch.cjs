// playwright-cli -s=refresh-batch --raw run-code --filename=tests/browser/refresh-batch.cjs
// tests/lib/search-seed.mjs のデータを使う隔離した fake サーバー（port 7498、token refresh-batch-test）で流す。
async (page, { url = 'http://127.0.0.1:7498/?token=refresh-batch-test' } = {}) => {
  const token = new URL(url).searchParams.get('token');
  const check = (value, label) => { if (!value) throw Error(label); return label; };
  const checks = [];
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('pleiad-current', 'ss-index');
    window.startupListCalls = 0;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      // 差分（since 付き）の取り直しは数えない。全量の取得が重ならないことを見る
      try { const m = JSON.parse(data); if (m.command === 'listSessions' && !m.args?.since) window.startupListCalls++; } catch {}
      return send.call(this, data);
    };
  });
  // 種の ss-nightly は 40 日前の 09:20。正時から 1 分進めても「何日前」の値は変わらない。
  const start = new Date().setMinutes(0, 0, 0);
  await page.clock.setSystemTime(start);
  await page.goto(url);
  await page.locator('#groups .row[data-session="ss-nightly"]').waitFor();
  // 初回のあいさつは一覧より少し後に開くので、待ってから閉じる
  await page.waitForTimeout(500);
  if (await page.locator('#onboardingDialog[open]').count()) await page.locator('#closeOnboarding').click();
  checks.push(check(await page.evaluate(() => window.startupListCalls) === 1, '起動時の一覧取得は 1 回'));

  const command = (name, args) => page.evaluate(({ name, args, token }) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(token)}`);
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.kind === 'ready') ws.send(JSON.stringify({ kind: 'command', id: '1', command: name, args }));
      else if (message.kind === 'response' && message.id === '1') {
        ws.close();
        message.ok ? resolve(message.result) : reject(Error(message.error));
      }
    };
    ws.onerror = reject;
  }), { name, args, token });

  const before = await page.evaluate(() => {
    window.stableRow = document.querySelector('#groups .row[data-session="ss-nightly"]');
    return window.stableRow.textContent;
  });
  await page.clock.setSystemTime(start + 60_000);
  await page.evaluate(() => document.querySelector('#groups .row[data-session="ss-paid"]').click());
  await page.waitForFunction(() => document.querySelector('#groups .row.sel')?.dataset.session === 'ss-paid');
  await page.waitForTimeout(500);
  const stable = await page.evaluate(() => {
    const row = document.querySelector('#groups .row[data-session="ss-nightly"]');
    return { same: window.stableRow === row, after: row?.textContent };
  });
  checks.push(check(stable.same && stable.after === before,
    `別の会話を選んでも変更のない行は同じ DOM (${JSON.stringify({ before, ...stable })})`));

  // 日数が変わるときは行を作り直してもよい。選択が切り替わった後の表示を読む。
  const when = page.locator('#groups .row[data-session="ss-nightly"] .row-when');
  const previous = await when.textContent();
  const days = /^(\d+)日前$/.exec(previous);
  await page.clock.setSystemTime(start + 24 * 60 * 60_000);
  await page.evaluate(() => document.querySelector('#groups .row[data-session="ss-index"]').click());
  await page.waitForFunction(() => document.querySelector('#groups .row.sel')?.dataset.session === 'ss-index');
  const current = await when.textContent();
  checks.push(check(days && current === `${Number(days[1]) + 1}日前`,
    `1 日進めると会話の経過日数も 1 日増える (${previous} → ${current})`));

  await page.evaluate(() => {
    window.listCalls = 0;
    window.beforeRows = new Map([...document.querySelectorAll('#groups .row[data-session]')]
      .map(row => [row.dataset.session, { row, title: row.querySelector('.row-t')?.textContent }]));
    const existingRows = new Set([...window.beforeRows.values()].map(({ row }) => row));
    window.addedRows = new Set();
    const noteRow = row => {
      if (!existingRows.has(row)) window.addedRows.add(row);
    };
    window.rowObserver = new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches('.row[data-session]')) noteRow(node);
        for (const row of node.querySelectorAll('.row[data-session]')) noteRow(row);
      }
    });
    window.rowObserver.observe(document.getElementById('groups'), { subtree: true, childList: true });
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try { if (JSON.parse(data).command === 'listSessions') window.listCalls++; } catch {}
      return send.call(this, data);
    };
  });
  const title = `更新 ${Date.now()}`;
  await command('setTitle', { sessionId: 'ss-nightly', title });
  await command('setTitle', { sessionId: 'ss-map', title: `${title} 2` });
  await command('setTitle', { sessionId: 'ss-dark', title: `${title} 3` });
  const expectedTitles = { 'ss-nightly': title, 'ss-map': `${title} 2`, 'ss-dark': `${title} 3` };
  await page.waitForFunction(expected => Object.entries(expected).every(([id, text]) =>
    document.querySelector(`#groups .row[data-session="${id}"] .row-t`)?.textContent === text), expectedTitles);
  await page.waitForTimeout(450);
  checks.push(check(await page.evaluate(() => window.listCalls) === 1, '他会話の連続変更は一覧取得 1 回'));
  const rows = await page.evaluate(expected => ({
    added: [...window.addedRows].map(row => row.dataset.session).sort(),
    otherRowsStable: [...window.beforeRows].filter(([id]) => !(id in expected)).every(([id, before]) => {
      const row = document.querySelector(`#groups .row[data-session="${id}"]`);
      return row === before.row && row.querySelector('.row-t')?.textContent === before.title;
    }),
  }), expectedTitles);
  checks.push(check(rows.otherRowsStable && JSON.stringify(rows.added) === JSON.stringify(Object.keys(expectedTitles).sort()),
    `変わった 3 行だけを更新する (${JSON.stringify(rows)})`));
  await page.evaluate(() => window.rowObserver.disconnect());

  await page.evaluate(() => document.getElementById('settings').click());
  await page.waitForFunction(() => document.body.classList.contains('settings'));
  await page.evaluate(() => {
    window.settingsMutations = 0;
    window.settingsObserver = new MutationObserver((records) => { window.settingsMutations += records.length; });
    window.settingsObserver.observe(document.getElementById('groups'), { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const settingsTitle = `${title} settings`;
  await command('setTitle', { sessionId: 'ss-nightly', title: settingsTitle });
  await page.waitForTimeout(650);
  checks.push(check(await page.evaluate(() => window.settingsMutations === 0), '設定画面では隠れた一覧を描かない'));
  await page.evaluate(() => document.getElementById('backToChat').click());
  // 設定を閉じた後、一覧の描画が終わって対象の行に新しい題が入るまで待つ。
  await page.waitForFunction((expected) => !document.body.classList.contains('settings') &&
    document.querySelector('#groups .row[data-session="ss-nightly"] .row-t')?.textContent === expected, settingsTitle);
  checks.push('会話へ戻ると最新の題を描く');
  await page.evaluate(() => window.settingsObserver.disconnect());

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => matchMedia('(max-width:700px)').matches);
  await page.evaluate(() => {
    window.sideMutations = 0;
    window.sideObserver = new MutationObserver((records) => { window.sideMutations += records.length; });
    window.sideObserver.observe(document.getElementById('groups'), { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const closedTitle = `${title} closed`;
  await command('setTitle', { sessionId: 'ss-nightly', title: closedTitle });
  await page.waitForTimeout(650);
  const closedDrawer = await page.evaluate((expected) => ({
    mutations: window.sideMutations,
    changed: document.querySelector('#groups .row[data-session="ss-nightly"] .row-t')?.textContent === expected,
    open: document.documentElement.classList.contains('side-open'),
  }), closedTitle);
  checks.push(check(closedDrawer.mutations === 0 && !closedDrawer.changed && !closedDrawer.open,
    `閉じたドロワーでは一覧を描かない (${JSON.stringify(closedDrawer)})`));
  await page.evaluate(() => document.getElementById('openSidebar').click());
  // 一覧の描き直しはタップの後ろ（開き始めた次のコマ）へ回している
  await page.waitForFunction((expected) => document.documentElement.classList.contains('side-open') &&
    document.querySelector('#groups .row[data-session="ss-nightly"] .row-t')?.textContent === expected, closedTitle);
  checks.push('開いたときに最新の題を描く');

  await page.evaluate(() => { window.stableRow = document.querySelector('#groups .row[data-session="ss-map"]'); });
  const movedStatus = `検証 ${Date.now()}`;
  await command('setStatus', { sessionId: 'ss-nightly', status: movedStatus });
  await page.waitForFunction((expected) => document.querySelector('#groups .row[data-session="ss-nightly"]')?.closest('.grp')?.querySelector('.grp-name')?.textContent === expected, movedStatus);
  checks.push(check(await page.evaluate(() => window.stableRow === document.querySelector('#groups .row[data-session="ss-map"]')),
    '状態の移動後も他の行を再利用する'));

  await page.evaluate(() => { const q = document.getElementById('q'); q.value = 'gateway'; q.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForFunction(() => document.getElementById('groups').getAttribute('role') === 'listbox');
  checks.push(check(await page.locator('#groups .row.res').count() >= 1, '検索結果を表示する'));
  await page.evaluate(() => { const q = document.getElementById('q'); q.value = ''; q.dispatchEvent(new Event('input', { bubbles: true })); });
  checks.push(check(await page.evaluate(() => document.getElementById('groups').getAttribute('role') === 'tree' &&
    document.querySelectorAll('#groups [data-side-keep]').length === 0 && document.querySelectorAll('#groups .row[data-session]').length >= 10),
    '検索を戻すと一覧の行が揃う'));

  const source = await command('loadSession', { sessionId: 'ss-index' });
  const fork = await command('fork', { sessionId: 'ss-index', upToMessageId: source.messages[0].uuid, title: `枝 ${Date.now()}` });
  await page.waitForTimeout(600);
  const family = page.locator('#groups .fam-root[data-session="ss-index"]');
  await family.waitFor();
  if (await page.locator('#onboardingDialog[open]').count()) await page.locator('#closeOnboarding').click();
  if (await family.getAttribute('aria-expanded') === 'false') await family.locator('.fam-toggle').click();
  await page.waitForFunction((id) => document.querySelector(`#groups .row[data-session="${id}"]`), fork.sessionId);
  checks.push(check(await page.evaluate((id) => {
    const child = document.querySelector(`#groups .row[data-session="${id}"]`);
    return child?.closest('.fam')?.querySelector('.fam-root')?.getAttribute('aria-expanded') === 'true';
  }, fork.sessionId), '枝は同じ状態のグループに入る'));
  await command('setStatus', { sessionId: fork.sessionId, status: `別の状態 ${Date.now()}` });
  await page.waitForFunction((id) => !document.querySelector(`#groups .row[data-session="${id}"]`)?.closest('.fam'), fork.sessionId);
  checks.push(check(await page.evaluate((id) => document.querySelector(`#groups .row[data-session="${id}"]`) &&
    document.querySelectorAll('#groups [data-side-keep]').length === 0, fork.sessionId),
    '枝がグループを出ても行が残る'));
  return checks;
}
