// playwright-cli run-code --filename=tests/browser/history-window.cjs
// 会話を開くとき末尾の窓だけを読み、手前は上へ送ると読み足すこと。広い窓（デスクトップ）で:
//   末尾で開く・手前を読み足しても読んでいる位置が動かない・大きい提示は見えるときに本文を取る・脇の検索で古い発言へ 1 回の読み足しで飛べる・
//   窓の外のサブエージェントが作業ダイアログの過去の一覧に出る・時刻だけで並ぶ提示が手前の読み足しで時刻の位置へ移る・枝を切り替えても窓で開く。
// 純粋な部分は tests/unit/history-window.mjs・tests/unit/server-history-window.mjs
// 種を入れた fake サーバーを別ポート・別のデータ置き場で立ててから流す（実データには向けない）:
//   node tests/browser/history-window-seed.mjs <空のデータ置き場> <作業ディレクトリ>
//   PLEIAD_BACKENDS=fake PLEIAD_FAKE_SUBAGENTS=<データ置き場>/fake-subagents.json PLEIAD_DATA=<データ置き場> PLEIAD_PORT=7434 PLEIAD_TOKEN=history-window-test PLEIAD_LOCALE=ja node core/server.mjs
// 起動した fake ホストに authLogin { backend: 'fake' } と completeSetup { backend: 'fake' } を送ってから流す（child-open-routes.mjs と同じ準備）。
async (page, { url: HOME = 'http://127.0.0.1:7434/?token=history-window-test' } = {}) => {
  const ID = 'history-window';
  const results = [];
  const check = (ok, label) => { if (!ok) throw Error(label); results.push(label); };
  const bodies = [];
  const toolInputs = [];
  page.on('request', r => {
    if (r.url().includes('/present-body')) bodies.push(r.url());
    if (new URL(r.url()).pathname === '/tool-input') toolInputs.push(r.url());
  });
  // 検索で目的の発言の前後を直接頼むことを確かめる。
  const loads = [];
  page.on('websocket', ws => ws.on('framesent', f => {
    const s = String(f.payload);
    if (s.includes('"loadSession"')) loads.push(JSON.parse(s).args);
  }));
  await page.setViewportSize({ width: 2560, height: 1300 });
  const rowCount = () => page.evaluate(() => document.querySelectorAll('#thread > .mw').length);
  const gap = () => page.evaluate(() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight; });
  const open = async () => {
    await page.goto(HOME);
    await page.locator(`.row[data-session="${ID}"]`).waitFor();
    await page.locator('html[data-agent-gate="off"]').waitFor();
    await page.locator(`.row[data-session="${ID}"]`).click();
    await page.waitForFunction(() => {
      const log = document.getElementById('log');
      return document.querySelector('#thread > .mw[data-key="m:319"]') && log.scrollHeight > log.clientHeight;
    });
    // 手前を足す仕事（C1）と実寸の確定が落ち着くまで待つ
    await page.waitForFunction(() => {
      const n = document.querySelectorAll('#thread > .mw').length;
      const s = window.__rows ??= { n: -1, at: performance.now() };
      if (n !== s.n) { s.n = n; s.at = performance.now(); }
      return performance.now() - s.at > 1200;
    }, null, { timeout: 30000, polling: 200 });
  };
  const firstKey = () => page.evaluate(() => document.querySelector('#thread > .mw[data-key^="m:"]')?.dataset.key ?? null);

  // 1. 末尾で開く。窓だけを描き（全 320 発言ではない）、末尾にいる
  await open();
  const width = await page.evaluate(() => document.getElementById('log').clientWidth);
  check(width >= 2000, `#log is wider than 2000px (${width})`);
  const opened = await rowCount();
  check(opened > 0 && opened < 160, `only the tail window is painted (${opened} rows of 320 messages)`);
  for (const role of ['user', 'assistant']) {
    const body = page.locator(`#thread .m[data-role="${role}"] > .md-content`).first();
    check((await body.textContent())?.trim(), `the ${role} Markdown body is present in the window`);
  }
  const key0 = await firstKey();
  check(/^m:\d+$/.test(key0) && Number(key0.slice(2)) > 100, `the first painted row is an absolute index in the window (${key0})`);
  check((await gap()) < 40, `opens at the end (gap ${await gap()})`);
  const activeRail = page.locator('#logFrame .nav-rail');
  const currentDot = activeRail.locator('.nav-dot[aria-current="true"]');
  await currentDot.waitFor({ state: 'visible' });
  await currentDot.focus();
  const mapTip = activeRail.locator('[role="tooltip"]');
  await mapTip.waitFor({ state: 'visible' });
  check((await mapTip.locator('.nav-tip-text').textContent())?.trim(), 'the focused history map point shows its excerpt');
  await currentDot.blur();
  await mapTip.waitFor({ state: 'hidden' });
  const windowKeys = await page.evaluate(() => [...document.querySelectorAll('#thread > .mw[data-key]')].map(r => r.dataset.key));
  check(!windowKeys.includes('m:1') && !windowKeys.includes('m:21'), 'the first assistant message and the message the late present belongs after are outside the window');
  check(windowKeys.indexOf('p:3') >= 0 && windowKeys.indexOf('p:3') < windowKeys.findIndex(k => k.startsWith('m:')), 'the late present, which has a time before the window, is drawn at the head of the window');
  const storedTool = page.locator('#thread .tc').filter({ hasText: 'echo history-terminal' });
  await storedTool.locator('.tc-details > summary').click();
  const terminal = page.locator('#thread .tc-term').filter({ hasText: 'echo history-terminal' });
  check((await terminal.textContent()).endsWith('\nhistory-terminal') && await terminal.locator('.tc-term-cursor').count() === 0,
    'the stored shell tool shows its command and finished output');
  await storedTool.locator('.tc-pane-input .tc-kv .v').filter({ hasText: 'echo history-terminal' }).waitFor({ state: 'attached', timeout: 8000 });
  check((await storedTool.locator('.tc-pane-input .tc-kv .v').allTextContents()).includes('echo history-terminal'),
    'the stored shell tool shows its input fields');
  const toolTabs = storedTool.getByRole('tab');
  await toolTabs.nth(1).click();
  check(await toolTabs.nth(1).getAttribute('aria-selected') === 'true' &&
    await storedTool.locator('.tc-pane-input').isVisible() && !await terminal.isVisible(),
    'clicking the input tab shows the input and hides the output');
  await toolTabs.nth(1).press('ArrowLeft');
  check(await toolTabs.nth(0).getAttribute('aria-selected') === 'true' && await terminal.isVisible(),
    'arrow keys select the stored terminal output again');
  await storedTool.locator('.tc-details > summary').click();
  const failedTool = page.locator('#thread .tc[data-id="toolu_history_failed"]');
  check((await failedTool.locator('.tc-res-err').textContent()).includes('7'), 'the summary shows the failed exit code');
  const failedTime = failedTool.locator('.tc-time');
  await failedTime.click();
  const timing = page.locator('.tc-when-pop[role="dialog"]');
  await timing.waitFor({ state: 'visible' });
  check(await timing.locator('span').count() === 4 && (await timing.textContent()).includes('7') &&
    !await failedTool.locator('.tc-details').evaluate(details => details.open),
    'the time button shows start, end, duration and exit code without opening the tool');
  await page.keyboard.press('Escape');
  await timing.waitFor({ state: 'detached' });
  check(await failedTime.getAttribute('aria-expanded') === 'false', 'Escape closes the time popover');
  const lazyTool = page.locator('#thread .tc[data-id="toolu_history_lazy"]');
  check(toolInputs.length === 0, 'the large tool input is not fetched with the history window');
  await lazyTool.locator('.tc-details > summary').click();
  await lazyTool.locator('.tc-pane-input .tc-input').filter({ hasText: 'full-input-marker' }).waitFor({ state: 'attached', timeout: 8000 });
  check(toolInputs.length === 1 && toolInputs[0].includes('toolu_history_lazy'), 'opening the tool requests and renders the full input once');
  check(await lazyTool.locator('.tc-out').count() === 1 && await lazyTool.locator('.tc-out').textContent().then(text => text.includes('write-completed')),
    'the same result stays available after loading the full input');
  await lazyTool.locator('.tc-details > summary').click();
  await page.locator('#log').evaluate(log => { log.scrollTop = log.scrollHeight; });

  // 1b. 窓の外のサブエージェント（最初の AI の発言の Task）が、作業ダイアログの過去の一覧に出る
  await page.waitForFunction(() => !document.getElementById('workEntry').hidden, null, { timeout: 8000 });
  await page.locator('#workEntryButton').click();
  await page.waitForFunction(() => document.getElementById('workList').textContent.includes('窓の外の調査'), null, { timeout: 8000 });
  check(true, 'a subagent called outside the window is listed in the work dialog');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('workDialog').open);

  // 2. 大きい提示は枠だけで開き、本文は近づいたときに取る。窓の手前の提示（i=0）は開いたときに取らない
  await page.waitForTimeout(800);
  const asked = () => bodies.map(u => /[?&]i=(\d+)/.exec(u)?.[1] ?? null);
  check(!asked().includes('0'), 'the present that belongs to the old part is not fetched on open');
  const holds = await page.evaluate(() => document.querySelectorAll('#thread .present-lazy').length + document.querySelectorAll('#thread iframe').length);
  check(holds >= 1, `the presents in the window are drawn as frames (${holds})`);
  const scrollUpTo = key => page.waitForFunction(key => {
    if (document.querySelector(`#thread > .mw[data-key="${key}"]`)) return true;
    const log = document.getElementById('log');
    log.scrollTop = 0;
    log.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
    return false;
  }, key);
  await scrollUpTo('m:301');
  await page.locator('#thread > .mw[data-key="p:1"]').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('#thread > .mw[data-key="p:1"] iframe'), null, { timeout: 8000 });
  check(asked().includes('1'), `scrolling a present near fetches its body over /present-body (i=${asked().join(',')})`);
  await page.evaluate(() => { const log = document.getElementById('log'); log.scrollTop = log.scrollHeight; });
  await page.waitForTimeout(500);

  // 3. 上へ送ると手前を読み足す。読んでいる発言の位置は動かない。何度か繰り返して 0 まで届く
  const probe = async () => page.evaluate(() => {
    const log = document.getElementById('log'), line = log.getBoundingClientRect().top + 120;
    const row = [...document.querySelectorAll('#thread > .mw[data-key]')].find(r => r.getBoundingClientRect().bottom > line);
    return { key: row.dataset.key, top: row.getBoundingClientRect().top };
  });
  const drifts = [];
  for (let step = 0; step < 12; step++) {
    await page.evaluate(() => { const log = document.getElementById('log'); log.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); log.scrollTop = 0; });
    const before = await rowCount();
    const grew = await page.waitForFunction(n => document.querySelectorAll('#thread > .mw').length > n, before, { timeout: 8000 }).then(() => true, () => false);
    if (!grew) break;
    await page.waitForTimeout(500);
    const mark = await probe();
    await page.waitForTimeout(500);
    const after = await page.evaluate(({ key }) => document.querySelector(`#thread > .mw[data-key="${key}"]`)?.getBoundingClientRect().top ?? null, mark);
    if (after !== null) drifts.push(Math.abs(after - mark.top));
  }
  check(drifts.length >= 1 && Math.max(...drifts) < 3, `reading position does not drift while older rows load (max ${Math.max(...drifts)}px over ${drifts.length} loads)`);
  await scrollUpTo('m:0');
  await page.waitForTimeout(800);
  await page.evaluate(() => { document.getElementById('log').scrollTop = 0; });
  await page.waitForTimeout(600);
  check((await firstKey()) === 'm:0', `older rows load all the way to the first message (${await firstKey()})`);
  const all = await rowCount();
  const painted = await page.evaluate(() => [...document.querySelectorAll('#thread > .mw[data-key^="m:"]')].map(r => Number(r.dataset.key.slice(2))));
  const missing = Array.from({ length: 320 }, (_, k) => k).filter(k => !painted.includes(k));
  check(all >= 320, `all messages are painted after scrolling up (${all} rows; ${painted.length} messages, missing ${missing.slice(0, 5).join(',')}.. ${missing.length})`);
  const keys = await page.evaluate(() => [...document.querySelectorAll('#thread > .mw[data-key]')].map(r => r.dataset.key));
  check(new Set(keys).size === keys.length, 'no row is painted twice');
  const late = keys.indexOf('p:3');
  check(keys[late - 1] === 'm:21' && keys[late + 1] === 'm:22', `the late present moved to its time between m:21 and m:22 (${keys.slice(late - 1, late + 2).join(',')})`);
  await page.locator('#thread > .mw[data-key="p:0"]').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('#thread > .mw[data-key="p:0"] iframe'), null, { timeout: 8000 });
  check(asked().includes('0'), 'the old present body is fetched when it is brought near the view');

  // 4. 脇の検索から古い発言へ直接飛ぶ。
  await open();
  const asksBefore = loads.length;
  await page.locator('#q').fill('ひつじ印');
  await page.waitForTimeout(700);
  await page.locator('#groups .row.res').first().click();
  await page.waitForFunction(() => [...document.querySelectorAll('#thread .m[data-uuid]')].some(m => m.dataset.uuid === 'claude:hw:u2'), null, { timeout: 15000 });
  const reached = await page.evaluate(() => {
    const m = [...document.querySelectorAll('#thread .m[data-uuid]')].find(x => x.dataset.uuid === 'claude:hw:u2');
    const top = m.getBoundingClientRect().top, log = document.getElementById('log').getBoundingClientRect();
    return { top, visible: top >= log.top && top < log.bottom };
  });
  check((await rowCount()) < 160 && !await page.locator('#thread > .mw[data-key="m:319"]').count(), 'the search jump only paints the target window');
  check(reached.visible, 'the message the search found is in view');
  const jumpAsks = loads.slice(asksBefore).map(args => args.older ?? args);
  const reaching = jumpAsks.filter(args => args.around);
  check(reaching.length === 1 && jumpAsks[0] === reaching[0] && reaching[0].around.uuid === 'claude:hw:u2', `the search jump names the target once (${reaching.length} of ${jumpAsks.length})`);

  // 5. 枝を切り替えても窓で開く（枝は分岐元までの発言を持つので、先頭は 0 でなくてよい）
  await open();
  await page.locator('.mw[data-key="m:317"] .m').hover();
  await page.locator('.mw[data-key="m:317"] .who-more').click();
  await page.getByRole('menuitem', { name: 'ここから分岐', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.branch-tip').length >= 2 && !document.querySelector('.branch-tip:disabled'), null, { timeout: 15000 });
  const target = page.locator('.branch-tip[aria-pressed=false]').first();
  const targetId = await target.getAttribute('data-session');
  await target.click();
  await page.waitForFunction(id => document.querySelector('.branch-tip[aria-pressed=true]')?.dataset.session === id && !document.querySelector('.branch-tip:disabled'), targetId, { timeout: 15000 });
  await page.waitForFunction(() => {
    const log = document.getElementById('log');
    return document.querySelector('#thread > .mw[data-key^="m:3"]') && log.scrollHeight > log.clientHeight;
  });
  await page.waitForTimeout(1200);
  const branchRows = await rowCount();
  check(branchRows > 0 && branchRows < 200, `the switched branch also opens as a window (${branchRows} rows)`);
  const lastKey = await page.evaluate(() => [...document.querySelectorAll('#thread > .mw[data-key^="m:"]')].at(-1)?.dataset.key);
  check(/^m:3\d\d$/.test(lastKey ?? ''), `the branch shows the end of the conversation (${lastKey})`);
  return { passed: true, checks: results };
}
