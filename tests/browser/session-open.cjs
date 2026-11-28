// Use the isolated fake server and fixtures described in history-window.cjs.
// playwright-cli run-code --filename=tests/browser/session-open.cjs
async (page) => {
  const url = 'http://127.0.0.1:7434/?token=history-window-test';
  const saved = 'history-window', other = 'session-open-other';
  const candidateCommands = new Set(['models', 'modes', 'providerUsage', 'worktreeCheck', 'efforts']);
  const sent = [];
  const held = new Map();
  function release(group) {
    const sends = held.get(group);
    held.delete(group);
    for (const send of sends ?? []) send();
  }
  async function waitForCommand(command) {
    for (let i = 0; i < 50 && !sent.some(m => m.command === command); i++) await page.waitForTimeout(100);
    check(sent.some(m => m.command === command), `${command} was not sent`);
  }
  await page.addInitScript(id => localStorage.setItem('agent-host-current', id), saved);
  await page.routeWebSocket(/\/ws/, ws => {
    const upstream = ws.connectToServer();
    ws.onMessage(raw => {
      const msg = JSON.parse(raw);
      const { command, args } = msg;
      if (msg.kind === 'command') sent.push(msg);
      const group = command === 'listSessions' ? 'list' : command === 'agentTasks' && args.tree ? 'cards'
        : candidateCommands.has(command) ? 'header' : command === 'loadSession' && args.sessionId === saved && !args.older ? 'savedHistory' : null;
      if (held.has(group)) held.get(group).push(() => upstream.send(raw));
      else upstream.send(raw);
    });
  });
  const ready = (text) => page.waitForFunction(text => {
    const prompt = document.getElementById('prompt');
    return !prompt.readOnly && !prompt.disabled && [...document.querySelectorAll('#thread .m[data-role]')].some(row => row.textContent.includes(text));
  }, text);
  const row = id => page.locator(`.row[data-session="${id}"]`);
  const check = (condition, reason) => { if (!condition) throw Error(reason); };
  await page.setViewportSize({ width: 1536, height: 900 });
  for (const group of ['list', 'cards', 'header']) held.set(group, []);
  await page.goto(url);
  await ready('質問 159');
  check(held.get('list').length > 0 && sent.some(m => m.command === 'loadSession' && m.args.sessionId === saved),
    'saved history is painted and editable while the session list is held');
  release('list');
  await row(other).waitFor();
  await page.waitForTimeout(400);
  check(held.get('cards').length > 0 && held.get('header').length > 0, 'task cards and header requests can remain outstanding');
  await ready('質問 159');
  check(!sent.some(m => ['findSubagent', 'sessionContext', 'gitPanel'].includes(m.command) ||
    (m.command === 'invoke' && ['sessions.subagents', 'browser.chromeWindows'].includes(m.args.op))),
    'closed details do not load their data');
  release('header');
  await waitForCommand('worktreeCheck');
  await page.waitForTimeout(400);
  for (const command of ['models', 'modes', 'worktreeCheck']) {
    const queries = sent.filter(m => m.command === command).map(m => JSON.stringify(m.args));
    check(queries.length === 1, `${command} was sent ${queries.length} times for the same conversation`);
  }
  release('cards');

  held.set('list', []);
  await page.goto(`${url}&open=${other}`);
  await ready('Other conversation message');
  check(held.get('list').length > 0, 'notification history is painted and editable while the session list is held');
  release('list');
  await row(saved).waitFor();
  held.set('savedHistory', []);
  await row(saved).click();
  await row(other).click();
  await ready('Other conversation message');
  check(held.get('savedHistory').length > 0, 'an earlier selection is still waiting for history');
  release('savedHistory');
  await page.waitForTimeout(500);
  await ready('Other conversation message');
  check(!(await page.locator('#thread').textContent()).includes('質問 159'), 'the earlier selection did not repaint the thread');
  return 'Restoration, delayed requests, command reuse, notification link, and rapid switching passed';
}
