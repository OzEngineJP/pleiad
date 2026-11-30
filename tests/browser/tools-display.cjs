// Run against an authenticated, isolated fake server with agent-browser eval.
// Wrap this function in parentheses and invoke it; it returns the passed checks.
async () => {
  const { renderToolCall: row, showDelegateCard, applyToolResult, applyToolHints } = await import('/render.mjs');
  const checks = [];
  const check = (ok, label) => { if (!ok) throw Error(label); checks.push(label); };
  const main = card => card.querySelector('[role="tab"][data-tab-key="main"]').ariaSelected === 'true';
  const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const host = document.createElement('div');
  document.body.append(host);
  const { createThreadPresentation } = await import('/generated/react.mjs');
  const projectTool = createThreadPresentation(host);
  const renderToolCall = (name, input) => row(name, input, { projectTool });
  try {
    applyToolHints({ toolsTestEdit: { shape: 'edit' }, toolsTestWrite: { shape: 'write' } });
    for (const [name, input, initial] of [
      ['Bash', { command: 'npm test' }, false], ['Read', { file_path: 'a.ts' }, false],
      ['Edit', { file_path: 'a.ts', old_string: 'a', new_string: 'b' }, true],
      ['toolsTestEdit', { files: ['a.ts'] }, false],
      ['toolsTestWrite', { CodeContent: 'new' }, true],
      ['Grep', { pattern: 'x' }, false], ['WebSearch', { query: 'x' }, false],
      ['Agent', { prompt: 'look' }, false], ['mcp__ply_agents__ply_delegate', { task: 'look' }, false],
    ]) {
      const card = renderToolCall(name, input); host.append(card);
      check(!card.querySelector('.tc-details').open && main(card) === initial, `${name}: closed and initial pane`);
      applyToolResult(card, { text: '' });
      check(main(card) === initial, `${name}: empty result`);
      applyToolResult(card, { text: name.endsWith('ply_delegate') ? '{"taskId":"ply-task-test"}' : '0 matches' });
      check(main(card), `${name}: nonempty result`);
      card.querySelector('.tc-details').open = true;
      await frame();
      card.querySelectorAll('.tc-tabs button')[1].click();
      applyToolResult(card, { text: 'updated' });
      check(!main(card), `${name}: chosen input survives updates`);
      card.remove();
    }
    const pending = renderToolCall('Bash', { command: 'npm test' }); host.append(pending);
    pending.querySelector('.tc-details').open = true;
    await frame();
    applyToolResult(pending, { text: 'arrived' });
    check(!main(pending), 'Opening input freezes the pane without clicking a tab');
    pending.querySelectorAll('.tc-tabs button')[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    check(!main(pending), 'Arrow keys select the input tab');
    pending.remove();
    const shell = renderToolCall('Bash', { command: '<script>bad</script>' });
    host.append(shell);
    shell.querySelector('summary').click();
    await frame();
    shell.querySelectorAll('.tc-tabs button')[0].click();
    const term = shell.querySelector('.tc-term');
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n');
    shell.paintTerminal({ command: 'npm test', output: lines, running: true });
    await frame();
    check(getComputedStyle(term).fontFamily.includes('mono') && term.clientHeight <= 341 && term.scrollHeight > term.clientHeight, 'Terminal uses monospace and a bounded scrolling surface');
    term.scrollTop = term.scrollHeight;
    shell.paintTerminal({ command: 'npm test', output: lines + '\nnew', running: true });
    check(term.scrollHeight - term.scrollTop - term.clientHeight < 2, 'Tail follows new output');
    term.scrollTop = 40;
    shell.paintTerminal({ command: 'npm test', output: lines + '\nnew\nmore', running: true });
    check(term.scrollTop === 40, 'Scrollback remains at its reading position');
    check(Boolean(term.querySelector('.tc-term-cursor')), 'Running terminal shows cursor');
    applyToolResult(shell, { text: lines + '\nExit code 0' });
    check(!term.querySelector('script') && !term.querySelector('.tc-term-cursor') && term.textContent.endsWith('exit 0'), 'Completed terminal escapes command, removes cursor, shows exit 0');
    // The "変更: N ファイル" row of a delegation card (ADR 0085 decision 6) was removed (ADR 0354): the card never asks git for it.
    // Only a worktree child keeps its workspace row (branch). Exercise the card decorator with a controlled task, independent of
    // whether a backend can create isolated children on the verification host.
    const taskId = 'ply-task-ab122221-1111-4111-8111-111111111111';
    const child = renderToolCall('mcp__ply_agents__ply_delegate', { task: 'Inspect pricing' });
    const result = { text: JSON.stringify({ taskId }) };
    host.append(child);
    showDelegateCard(child, result);
    check(!child.querySelector('.wt-delegate') && !child.querySelector('.git-delegate'), 'Shared child has no workspace row or changes row');
    showDelegateCard(child, result, { worktree: { path: '/fixture/work', branch: 'work' } });
    check(child.querySelector('.wt-delegate code')?.textContent === 'work', 'Worktree child shows its branch');
    showDelegateCard(child, result);
    check(!child.querySelector('.wt-delegate'), 'Shared child removes stale workspace');
    return { passed: checks.length, checks };
  } finally { projectTool.dispose(); host.remove(); }
}
