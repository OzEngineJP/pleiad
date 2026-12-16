// Use the isolated fake server and fixtures described in history-window.cjs.
// playwright-cli run-code --filename=tests/browser/session-open.cjs
async (page, url = 'http://127.0.0.1:7434/?token=history-window-test') => {
  const saved = 'history-window', other = 'session-open-other', child = 'session-open-child';
  const candidateCommands = new Set(['models', 'modes', 'providerUsage', 'worktreeCheck', 'efforts']);
  const sent = [];
  let forkedId;
  const held = new Map();
  function release(group) {
    const sends = held.get(group);
    held.delete(group);
    for (const send of sends ?? []) send();
  }
  async function waitForHeld(group) {
    for (let i = 0; i < 50 && !held.get(group).length; i++) await page.waitForTimeout(100);
    check(held.get(group).length > 0, `no ${group} response was held`);
  }
  async function waitForCommand(command) {
    for (let i = 0; i < 50 && !sent.some(m => m.command === command); i++) await page.waitForTimeout(100);
    check(sent.some(m => m.command === command), `${command} was not sent`);
  }
  await page.addInitScript(id => {
    if (window !== window.top) return;
    localStorage.setItem('pleiad-current', id);
    window.childPaintedInMain = false;
    new MutationObserver(() => {
      if (document.getElementById('thread')?.textContent.includes('Delegated conversation message')) window.childPaintedInMain = true;
    }).observe(document, { childList: true, subtree: true });
  }, saved);
  await page.routeWebSocket(/\/ws/, ws => {
    const upstream = ws.connectToServer();
    const pending = new Map();
    ws.onMessage(raw => {
      const msg = JSON.parse(raw);
      const { command, args } = msg;
      if (msg.kind === 'command') sent.push(msg);
      const group = command === 'invoke' && args.op === 'channels.threads' && args.args.homeOnly && args.args.offset === 0 ? 'threadIndex'
        : command === 'invoke' && args.op === 'bots.enabled' ? 'botSetting'
        : command === 'listSessions' ? 'list' : command === 'agentTasks' && args.tree ? 'cards'
        : command === 'lineage' ? 'lineage' : command === 'setTitle' ? 'title'
        : candidateCommands.has(command) ? 'header'
        : command === 'loadSession' && !args.older
          ? (args.sessionId === saved ? 'savedHistory' : args.sessionId === other ? 'otherHistory' : null)
          : null;
      if (held.has(group)) pending.set(msg.id, group);
      upstream.send(raw);
    });
    upstream.onMessage(raw => {
      const msg = JSON.parse(raw);
      if (msg.kind === 'response' && msg.ok && sent.some(item => item.id === msg.id && item.command === 'fork')) {
        forkedId = msg.result.sessionId;
      }
      const group = msg.kind === 'response' ? pending.get(msg.id) : undefined;
      if (group) pending.delete(msg.id);
      if (held.has(group)) held.get(group).push(() => ws.send(raw));
      else ws.send(raw);
    });
  });
  const ready = (text) => page.waitForFunction(text => {
    const prompt = document.getElementById('prompt');
    return !prompt.readOnly && !prompt.disabled && [...document.querySelectorAll('#thread .m[data-role]')].some(row => row.textContent.includes(text));
  }, text);
  const row = id => page.locator(`.row[data-session="${id}"]`);
  const check = (condition, reason) => { if (!condition) throw Error(reason); };
  await page.setViewportSize({ width: 1536, height: 900 });
  for (const group of ['list', 'cards', 'lineage', 'header', 'threadIndex']) held.set(group, []);
  await page.goto(url);
  await ready('質問 159');
  await waitForHeld('list');
  check(sent.some(m => m.command === 'loadSession' && m.args.sessionId === saved),
    'saved history is painted and editable while the session list is held');
  release('list');
  await row(other).waitFor();
  const threadIndexWait = page.locator('#groups [data-side-key="thread-index-wait"]');
  await threadIndexWait.waitFor();
  await waitForHeld('cards');
  await waitForHeld('lineage');
  await waitForHeld('header');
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
  release('lineage');
  held.set('otherHistory', []);
  await row(other).click();
  await waitForHeld('otherHistory');
  await page.locator('#historyWait .history-skeleton').first().waitFor();
  const prompt = page.locator('#prompt');
  const draft = 'Draft before conversation history arrives';
  await prompt.fill(draft);
  check(await prompt.textContent() === draft, 'the composer accepts a draft while history is held');
  release('otherHistory');
  await ready('Other conversation message');
  check(await prompt.textContent() === draft, 'the arriving history preserves the draft');
  await prompt.fill('');
  const markdown = page.locator('#thread .m.ai .body');
  check(await markdown.locator('table td').innerText() === 'Ready', 'the React conversation history renders the Markdown table');
  await markdown.locator('md-mermaid').scrollIntoViewIfNeeded();
  const diagram = markdown.locator('.md-mermaid-image');
  await diagram.waitFor();
  check(await diagram.evaluate(async image => {
    await image.decode();
    return image.naturalWidth > 0;
  }), 'the React conversation history displays the Mermaid diagram');
  const title = page.locator('#titleEdit');
  held.set('title', []);
  await title.fill('Stage 2 conversation title');
  await title.press('Enter');
  await waitForCommand('setTitle');
  check(sent.some(m => m.command === 'setTitle' && m.args.sessionId === other && m.args.title === 'Stage 2 conversation title'),
    'editing the React title saves the selected conversation');
  await waitForHeld('title');
  await page.locator('#titleField[data-save-status="saving"]').waitFor();
  check(await title.inputValue() === 'Stage 2 conversation title', 'the edited title is visible before acknowledgement');
  release('title');
  await page.locator('#titleField:not([data-save-status])').waitFor();
  await waitForHeld('threadIndex');
  release('threadIndex');
  await threadIndexWait.waitFor({ state: 'hidden' });
  held.set('botSetting', []);
  await page.locator('#faceChannels').click();
  await page.locator('#channelsView').waitFor({ state: 'visible' });
  await page.locator('#channelsBody[inert][aria-busy="true"]').waitFor();
  await page.waitForFunction(() => document.getElementById('faceChannels').getAttribute('aria-pressed') === 'true');
  await waitForHeld('botSetting');
  await page.locator('#faceChats').click();
  release('botSetting');
  await page.waitForTimeout(250);
  check(await page.locator('#faceChats').getAttribute('aria-pressed') === 'true' &&
    !await page.locator('#botEnableDialog').isVisible() &&
    !sent.some(m => m.command === 'invoke' && m.args.op === 'settings.set' && m.args.args.key === 'botEnabled'),
    'a late setting response neither changes tabs nor enables bots');
  await page.locator('#faceChannels').click();
  await page.locator('#botEnableDialog').waitFor();
  await page.locator('#botEnableCancel').click();
  await page.waitForFunction(() => document.getElementById('faceChats').getAttribute('aria-pressed') === 'true');
  check(!sent.some(m => m.command === 'invoke' && m.args.op === 'settings.set' && m.args.args.key === 'botEnabled'),
    'dismissing the prompt keeps bots disabled');
  await page.locator('#faceChannels').click();
  await page.locator('#botEnableDialog').waitFor();
  await page.locator('#botEnableConfirm').click();
  await page.locator('#channelsBody:not([inert])').waitFor();
  const writes = sent.filter(m => m.command === 'invoke' && m.args.op === 'settings.set' && m.args.args.key === 'botEnabled');
  check(writes.length === 1 && writes[0].args.args.value === true, 'choosing Enable writes the setting once');
  await page.locator('#faceChats').click();
  await row(saved).click();
  await ready('質問 159');
  // agentTasks の木は、会話 1 つでもまとめ読み（sessionIds）で出る（Issue #466）。どちらの形でも 1 回だけ
  const asksFor = m => m.args.sessionId === saved || (Array.isArray(m.args.sessionIds) && m.args.sessionIds.includes(saved));
  for (const command of ['agentTasks', 'lineage']) {
    const count = sent.filter(m => m.command === command && asksFor(m)).length;
    check(count === 1, `${command} was sent ${count} times for the same conversation`);
  }

  sent.length = 0;
  held.set('list', []);
  await page.goto(`${url}&open=${child}`);
  await waitForCommand('listSessions');
  const routeQuery = () => sent.some(m => m.command === 'invoke' && m.args.op === 'sessions.get' && m.args.args.sessionId === child);
  for (let i = 0; i < 50 && !routeQuery(); i++) await page.waitForTimeout(100);
  check(routeQuery(), 'child notification checks its route while the list is held');
  check(sent.some(m => m.command === 'listSessions' && m.args.keep?.includes(child)),
    'the first list includes the notified child even before the host router knows it');
  await page.waitForTimeout(400);
  check(!sent.some(m => m.command === 'loadSession' && m.args.sessionId === child && m.args.watch),
    'the child notification never loads the child in the main conversation');
  release('list');
  await ready('質問 159');
  check(!await page.evaluate(() => window.childPaintedInMain), 'only the requester is painted in the main conversation');

  held.set('list', []);
  await page.goto(`${url}&open=${other}`);
  await ready('Other conversation message');
  await waitForHeld('list');
  release('list');
  await row(saved).waitFor();
  held.set('savedHistory', []);
  await row(saved).click();
  await row(other).click();
  await ready('Other conversation message');
  await waitForHeld('savedHistory');
  release('savedHistory');
  await page.waitForTimeout(500);
  await ready('Other conversation message');
  check(!(await page.locator('#thread').textContent()).includes('質問 159'), 'the earlier selection did not repaint the thread');

  held.set('lineage', []);
  const sourceMessage = page.locator('#thread .m.user[data-uuid]').first();
  await sourceMessage.hover();
  await sourceMessage.locator('.who-more').click();
  await page.getByRole('menuitem', { name: 'ここから分岐', exact: true }).click();
  await waitForCommand('fork');
  await page.waitForFunction(source => {
    return location.hash.startsWith('#pleiad/chats/') && location.hash !== '#pleiad/chats/' + encodeURIComponent(source);
  }, other);
  check(await page.evaluate(() => decodeURIComponent(location.hash.split('/').at(-1))) === forkedId, 'the returned fork became the active conversation');
  await waitForHeld('lineage');
  await ready('Other conversation message');
  await page.locator(`.branch-tip[data-session="${forkedId}"][aria-pressed="true"]:not(:disabled)`).waitFor();
  await page.locator('#prompt').fill('Input works while lineage is held');
  check(await page.locator('#prompt').textContent() === 'Input works while lineage is held', 'the new branch is editable before lineage returns');
  release('lineage');
  const parentTip = page.locator(`.branch-tip[data-session="${other}"][aria-pressed="false"]`).first();
  await parentTip.click();
  await page.waitForFunction(source => location.hash === '#pleiad/chats/' + encodeURIComponent(source), other);
  await ready('Other conversation message');
  await page.locator(`.branch-tip[data-session="${other}"][aria-pressed="true"]:not(:disabled)`).first().waitFor();
  held.set('savedHistory', []);
  await page.goto(url);
  await waitForHeld('savedHistory');
  await row(saved).waitFor();
  const restoredDraft = 'Draft during startup restoration';
  await prompt.fill(restoredDraft, { timeout: 5000 });
  check(await page.locator('#send').isDisabled(), 'sending waits for startup history');
  release('savedHistory');
  await ready('質問 159');
  check(await prompt.textContent() === restoredDraft, 'startup history preserves the draft');
  return 'Restoration, drafts before history, Markdown table and Mermaid, command reuse, optimistic title, notification links, rapid switching, and forking passed';
}
