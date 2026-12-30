// Authenticated fake server; use the normal steps script and reload while the last tool is still running.
async page => {
  await page.evaluate(() => { document.querySelector('#onboardingDialog')?.close(); return true; });
  await page.locator('#newSession').click();
  const steps = [
    ...Array.from({ length: 36 }, (_, i) => [{ newMessage: true }, { text: `Earlier response ${i}.` }]).flat(),
    // No text.end boundaries in this suffix: it must remain responsive even on old streams.
    ...Array.from({ length: 320 }, (_, i) => ({ tool: 'Bash', input: { command: `echo ${i}` }, result: `result ${i}`, ms: 0 })),
    // Leave the final call running while the browser receives and restores the whole stream.
    { tool: 'Bash', input: { command: 'replay-running-tool' }, result: 'done', ms: 85000 },
    { text: 'Finished.' },
  ];
  await page.locator('#prompt').fill('steps:' + JSON.stringify({ steps }));
  const sentWallTime = Date.now();
  const sentAt = performance.now();
  // 落ちたときに、受け取りと読み直しのどちらが遅いかをログで見分ける（時間切れでも出す）
  const report = async (phase, since) => {
    const ms = Math.round(performance.now() - since);
    const cards = await page.evaluate(() => document.querySelectorAll('#thread .tc').length).catch(() => '?');
    console.log(`running-tools-replay: ${phase} ${ms} ms, ${cards} / 321 cards`);
  };
  await page.locator('#send').click();
  const active = await page.waitForFunction(() => {
    const card = [...document.querySelectorAll('.tc-at-end')].find(row => row.toolInput?.command === 'replay-running-tool');
    return card && { id: card.dataset.id, start: card.toolStarted };
  }, undefined, { polling: 100, timeout: 60000 }).finally(() => report('receive', sentAt));
  const before = await active.jsonValue();
  const activeMs = Math.round(performance.now() - sentAt);
  const serverToolStart = before.start - sentWallTime;
  await page.addInitScript(() => {
    window.replayTasks = [];
    window.replayTicks = 0;
    new PerformanceObserver(list => window.replayTasks.push(...list.getEntries().map(e => e.duration))).observe({ type: 'longtask' });
    setInterval(() => window.replayTicks++, 20);
  });
  const reloadAt = performance.now();
  try {
    await page.reload();
    await page.evaluate(() => { document.querySelector('#onboardingDialog')?.close(); return true; });
    await page.waitForFunction(() => document.querySelectorAll('#thread .tc').length === 321, undefined, { polling: 100 })
      .catch(error => { throw new Error('The 321 tools were not restored after reload', { cause: error }); });
  } finally {
    await report('restore', reloadAt);
  }
  await page.locator('.tc-at-end').waitFor({ state: 'attached' });
  const after = await page.evaluate(() => {
    const card = document.querySelector('.tc-at-end');
    return { id: card.dataset.id, start: card.toolStarted, count: document.querySelectorAll('.tc-at-end').length,
      last: card.closest('.mw') === document.querySelector('#thread > .mw:last-child') };
  });
  const restoredAt = performance.now();
  const replayMs = Math.round(restoredAt - sentAt);
  const reloadMs = Math.round(restoredAt - reloadAt);
  const work = await page.evaluate(() => ({ ticks: window.replayTicks, longest: Math.max(0, ...window.replayTasks) }));
  if (work.ticks < 2 || work.longest > 1000) throw Error('history blocked the browser: ' + JSON.stringify(work));
  if (before.id !== after.id || Math.abs(before.start - after.start) > 250 || after.count !== 1 || !after.last) throw Error(JSON.stringify({before,after}));
  await page.waitForFunction(() => !document.querySelector('.tc-at-end'), undefined, { timeout: 90000 });
  return { restoredSameCall: true, retainedStart: true, completedInHistory: true, serverToolStart, activeMs, reloadMs, replayMs, longestTaskMs: Math.round(work.longest) };
}
