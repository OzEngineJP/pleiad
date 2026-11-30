// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { TerminalOutput, CommandOutput, ShellSkip } from '../../web/ui/history/TerminalOutput';
import { CompactionBoundary, CompactionControls, ContextUsage } from '../../web/ui/history/ContextUsage';
import { AttachmentListButton, MarkdownBody, UserMessageBody } from '../../web/ui/history/MessageBody';
import { AuthFailure, AuthFailureContents } from '../../web/ui/history/AuthFailure';
import { BrowserHandoffCard, ChromeWaitCard } from '../../web/ui/history/BrowserHandoffCard';
import { PermissionCard } from '../../web/ui/history/PermissionCard';
import { QuestionCard } from '../../web/ui/history/QuestionCard';
import { SecretRequestCard, SecretRequestContents } from '../../web/ui/history/SecretRequestCard';
import { TimelineRow } from '../../web/ui/history/TimelineRow';
import { TimelineEvent, type TimelineEventData } from '../../web/ui/history/TimelineEvent';
import { ToolInput, ToolInputJson, ToolLog } from '../../web/ui/history/ToolLog';
import { createHistoryActions } from '../../web/history-actions.mjs';
import { terminalView, updateTerminal } from '../../web/terminal.mjs';
import { commandParts } from '../../web/system-messages.mjs';
import { renderContextUsage } from '../../web/conversation-usage.mjs';
import { el } from '../../web/dom.mjs';
import { t } from '../../web/ui/history/history-text';
import { paintAuthFailure } from '../../web/auth-expired.mjs';
import { browserHandoffView } from '../../web/browser-handoff-card.mjs';
import { chromeWaitView } from '../../web/chrome-wait-card.mjs';
import { renderAssistantMarkdown, renderPresent, renderToolCall } from '../../web/render.mjs';
import { attachmentListItem, paintUserBody, userTools } from '../../web/user-message.mjs';
import { paintWorktreeLine } from '../../web/worktree-ui.mjs';
import { approvalTarget } from '../../web/approval-summary.mjs';
import { cutFunction } from '../lib/cut-source.mjs';

vi.mock('../../web/md-mermaid-browser.mjs', () => ({ installMarkdownMermaid: vi.fn() }));

vi.mock('../../web/i18n.mjs', async () => {
  const [{ default: i18next }, { default: ui }, { default: tabs }, { default: control }] = await Promise.all([
    import('i18next'), import('../../web/locales/ja/ui.json'), import('../../web/locales/ja/tabs.json'),
    import('../../web/locales/ja/control.json'),
  ]);
  const translations = i18next.createInstance();
  await translations.init({
    lng: 'ja', defaultNS: 'ui', resources: { ja: { ui, tabs, control } }, interpolation: { escapeValue: false },
  });
  return { lang: 'ja', t: translations.t.bind(translations), fmt: { number: (n: number) => n.toLocaleString('ja') } };
});

afterEach(cleanup);

const client = readFileSync('web/client.mjs', 'utf8').replaceAll('\r\n', '\n');
function oldHistoryRenderer(name: string, dependencies: Record<string, unknown> = {}) {
  return runInNewContext(`${cutFunction(client, 'markedHead')}\n${cutFunction(client, name)}\n${name}`, {
    el, t, document, MARK: '\uE000', NL: '\n', placeCard: vi.fn(), registerRelayCard: vi.fn(), ...dependencies,
  });
}

test.each([true, false])('terminal matches the old surface (running=%s)', running => {
  const output = { command: 'git status', output: '<output>', running, exitCode: 1, note: 'note' };
  const old = updateTerminal(terminalView(), output);
  expect(render(<TerminalOutput {...output} />).container.firstChild).toEqual(old);
});

test('shell output preserves folding and stop', () => {
  const message = { kind: 'shell', command: 'status', stdout: 'one\ntwo\n', stderr: 'warning', exitCode: 1 };
  const old = document.createElement('div');
  old.append(...commandParts(message));
  const stop = vi.fn();
  const view = render(<CommandOutput message={message} />);
  expect(view.container).toEqual(old);
  view.rerender(<CommandOutput message={{ ...message, running: true }} stop={stop} />);
  fireEvent.click(view.container.querySelector('.stop')!);
  expect(stop).toHaveBeenCalledTimes(1);
});

test.each([{}, { usage: { usedTokens: 51, windowTokens: 110 }, auto: { enabled: true, minTokens: 50 }, compact: true, scheduled: '12:34' }])(
  'context usage matches the old graphs and notes (%j)', info => {
    expect(render(<ContextUsage info={info} />).container.firstChild).toEqual(renderContextUsage(info));
  },
);

test('shell skip and compaction decisions are passed to their owner', () => {
  const skip = vi.fn(), compact = vi.fn(), setOff = vi.fn(), cancel = vi.fn();
  const view = render(<><ShellSkip skipped={false} onChange={skip} />
    <CompactionControls info={{ scheduled: '12:34' }} available compact={compact} setOff={setOff} cancel={cancel} />
  </>);
  fireEvent.click(view.container.querySelector('.who-act')!);
  expect(skip).toHaveBeenCalledWith(true);
  fireEvent.click(view.getByRole('switch'));
  expect(setOff).toHaveBeenCalledWith(true);
  fireEvent.click(view.container.querySelector('[data-action=compact]')!);
  fireEvent.click(view.container.querySelector('[data-action=cancel]')!);
  expect(compact).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledTimes(1);
  view.rerender(<CompactionControls info={{ session: { autoCompactionOff: true } }} available phase="start"
    compact={compact} setOff={setOff} cancel={cancel} />);
  expect(view.getByRole('switch').getAttribute('aria-checked')).toBe('true');
  expect(view.container.querySelector<HTMLButtonElement>('[data-action=compact]')?.disabled).toBe(true);
});

test('message Markdown and inline attachments use the existing rendering', () => {
  const text = '**hello**\n\n<unsafe>';
  const attachments = [{ kind: 'file', path: 'D:/docs/note.txt', caption: 'Note' }];
  const oldUser = el('div', 'body');
  paintUserBody(oldUser, text, attachments);
  const view = render(<><UserMessageBody text={text} attachments={attachments} /><MarkdownBody raw text={text} /></>);
  oldUser.classList.add('md-content');
  expect(view.container.firstChild).toEqual(oldUser);
  expect(view.container.lastElementChild?.innerHTML).toBe(renderAssistantMarkdown(text, undefined));
});

test('attachment list preserves the trigger and supplies the preview with the same items', () => {
  const attachments = [{ kind: 'file', path: 'D:/docs/note.txt', caption: 'Note' }];
  const old = userTools({ presents: attachments, openItem: vi.fn(), copyPath: vi.fn() });
  const openList = vi.fn();
  const view = render(<AttachmentListButton attachments={attachments} openList={openList} />);
  expect(view.container.firstChild).toEqual(old);
  const button = view.getByRole('button');
  fireEvent.click(button);
  expect(openList).toHaveBeenCalledWith(button, attachments.map(attachmentListItem));
});

test('the compaction boundary shows the token change, summary and failure retry', () => {
  const retry = vi.fn();
  const entry = { phase: 'complete', trigger: 'manual', beforeTokens: 9500, afterTokens: 2200, summary: '<summary>' } as const;
  const view = render(<CompactionBoundary entry={entry} retry={retry} open />);
  expect(view.getByText(t('compaction.done'))).toBeTruthy();
  expect(view.getByText(t('compaction.tokenChange', { before: '10k', after: '2k' }))).toBeTruthy();
  expect(view.getByText('<summary>').closest('details')?.open).toBe(true);
  const failed = { phase: 'failed', reason: 'Timed out' } as const;
  view.rerender(<CompactionBoundary entry={failed} retry={retry} />);
  expect(view.getByText(t('compaction.failed'))).toBeTruthy();
  expect(view.getByText('Timed out')).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: t('compaction.retry') }));
  expect(retry).toHaveBeenCalledTimes(1);
});

test.each([
  { reason: 'login', state: 'asked', message: '**sign in**' },
  { reason: 'connect', state: 'setup', enable: true },
  { reason: 'connect', state: 'consent' },
  { reason: 'connect', state: 'denied' },
  { reason: 'login', state: 'operating', message: 'continue' },
])('browser handoff uses the old body and actions (%j)', handoff => {
  const old = browserHandoffView({ id: 'permission', sessionId: 'session', browserHandoff: handoff }, { el, t, request: vi.fn() });
  const choose = vi.fn(), copy = vi.fn();
  const view = render(<BrowserHandoffCard handoff={handoff} choose={choose} copy={copy} />);
  expect(view.container.querySelector('.bh-body')).toEqual(old.body);
  const buttons = Array.from(view.container.querySelectorAll('.card-actions button'));
  expect(buttons).toEqual(old.buttons.filter(button => button.tagName === 'BUTTON'));
  fireEvent.click(buttons[0]);
  expect(choose).toHaveBeenCalledTimes(1);
});

test('remote Chrome wait has the old body, disables skip offline and forwards skip online', () => {
  const wait = { reason: 'connect', state: 'setup' };
  const old = chromeWaitView({ id: 'permission', chromeWait: wait, remote: { hostName: 'desk', online: false } },
    { el, t, request: vi.fn() });
  const skip = vi.fn();
  const view = render(<ChromeWaitCard wait={wait} host="desk" online={false} now={0} skip={skip} />);
  expect(view.container.querySelector('.cw-body')).toEqual(old.body);
  fireEvent.click(view.getByRole('button'));
  expect(skip).not.toHaveBeenCalled();
  view.rerender(<ChromeWaitCard wait={wait} host="desk" online now={0} skip={skip} />);
  fireEvent.click(view.getByRole('button'));
  expect(skip).toHaveBeenCalledTimes(1);
});

test('approval matches the old waiting and settled cards and opens by keyboard', async () => {
  const decide = vi.fn();
  const props = { title: 'Read file', tool: 'Read', input: { path: 'report' }, canAlways: true, decide };
  const cmd = vi.fn().mockResolvedValue(undefined);
  const foldSource = cutFunction(client, 'foldSettledCard');
  const old = oldHistoryRenderer('permissionCard', {
    activeBackendId: () => 'agent', capsOf: () => ({}), approvalEditor: () => () => ({}),
    approvalTarget, historyActions: createHistoryActions(cmd), hhmm: () => '12:00', activity: { afterPermission: vi.fn() },
    foldSettledCard: runInNewContext(`let foldSeq = 0;\n${foldSource}\nfoldSettledCard`, { el }), setTimeout, clearTimeout,
  })({ ...props, id: 'permission', toolName: props.tool }) as HTMLElement;
  const view = render(<PermissionCard {...props} />);
  expect(view.container.firstChild).toEqual(old);
  fireEvent.click(view.getByRole('button', { name: t('chat.approval.always') }));
  expect(decide).toHaveBeenCalledWith({ allow: true, always: true });
  old.querySelector<HTMLButtonElement>('.card-actions button')!.click();
  await waitFor(() => expect(old.querySelector('.done-body')).not.toBeNull());
  expect(cmd).toHaveBeenCalledWith('resolvePermission', { id: 'permission', allow: true, always: true });
  const settled = `${t('chat.approval.allowedAlways')} · 12:00`;
  view.rerender(<PermissionCard {...props} settled={settled} target="report" />);
  delete old.querySelector<HTMLElement>('.card')!.dataset.sending;
  old.querySelector('.done-body')!.id = view.container.querySelector('.done-body')!.id;
  old.querySelector('.done-toggle')!.setAttribute('aria-controls', old.querySelector('.done-body')!.id);
  expect(view.container.firstChild).toEqual(old);
  expect(view.container.querySelector('.done-body')?.hasAttribute('hidden')).toBe(true);
  fireEvent.keyDown(view.getByRole('button'), { key: 'Enter' });
  expect(view.container.querySelector('.done-body')?.hasAttribute('hidden')).toBe(false);
});

test('an approval replaces its preview with the full input after a successful retry', () => {
  const loadInput = vi.fn();
  const props = { tool: 'Read', inputPreview: '{"path":"…"}', loadInput, decide: vi.fn() };
  const view = render(<PermissionCard {...props} inputFailed />);
  expect(view.container.querySelector('code')?.textContent).toBe(props.inputPreview);
  fireEvent.click(view.getByRole('button', { name: `${t('timeline.tool.inputFailed')} · ${t('timeline.tool.inputRetry')}` }));
  expect(loadInput).toHaveBeenCalledTimes(1);
  const full = { path: 'D:/docs/report.txt' };
  view.rerender(<PermissionCard {...props} input={full} inputLoaded />);
  expect(view.container.querySelector('code')?.textContent).toBe(JSON.stringify(full, null, 2));
  expect(view.container.querySelector('.approval-input-load')).toBeNull();
});

test('secret request validates the form and clears it after settlement', () => {
  const save = vi.fn(), cancel = vi.fn();
  const request = { kind: 'login', name: 'Portal', username: 'test', sites: ['example.test'] };
  const view = render(<SecretRequestCard request={request} save={save} cancel={cancel} />);
  fireEvent.click(view.getByRole('button', { name: t('chat.secretRequest.save') }));
  expect(save).not.toHaveBeenCalled();
  const password = view.getByLabelText(t('secrets.fields.password'));
  fireEvent.change(password, { target: { value: 'example-password' } });
  fireEvent.keyDown(password, { key: 'Enter' });
  expect(save).toHaveBeenCalledWith({ username: 'test', password: 'example-password' });
  fireEvent.click(view.getByRole('button', { name: t('chat.secretRequest.cancel') }));
  expect(cancel).toHaveBeenCalledTimes(1);
  view.rerender(<SecretRequestCard request={request} save={save} cancel={cancel}
    settled={{ text: t('chat.secretRequest.saved', { name: request.name }), at: '12:34' }} />);
  expect(view.container.querySelector('.sr-card.done .res')?.textContent).toContain('12:34');
  expect(view.container.querySelector('input')).toBeNull();
});

test('the live secret request sends once and settles through the conversation action', async () => {
  const request = { requestId: 'request', kind: 'login', name: 'Portal', username: 'test', sites: ['example.test'] };
  const cmd = vi.fn().mockResolvedValue(undefined);
  const view = render(null);
  const row = oldHistoryRenderer('secretRequestCard', {
    historyActions: createHistoryActions(cmd), performance, hhmm: () => '12:34',
    historyBodies: { secretRequest: () => (props: Parameters<typeof SecretRequestContents>[0]) => view.rerender(<SecretRequestContents {...props} />) },
    placeCard: (element: HTMLElement) => document.body.append(element),
    trackSettingCard: (_event: unknown, _row: unknown, _sending: unknown, _collapse: unknown, outcomeText: unknown) => outcomeText,
  })({ secretRequest: request }) as HTMLElement;
  try {
    fireEvent.change(view.getByLabelText(t('secrets.fields.password')), { target: { value: 'example-password' } });
    fireEvent.click(view.getByRole('button', { name: t('chat.secretRequest.save') }));
    await waitFor(() => expect(row.classList.contains('done')).toBe(true));
    expect(cmd).toHaveBeenCalledExactlyOnceWith('invoke', { op: 'secrets.answerRequest', args: {
      requestId: 'request', username: 'test', password: 'example-password',
    } });
    expect(view.container.querySelector('input')).toBeNull();
  } finally {
    row.remove();
  }
});

test('question sends selections and free text without losing multiple choices', () => {
  const answer = vi.fn();
  const questions = [
    { question: 'Choose', multiSelect: true, options: [{ label: 'One', value: 'one' }, { label: 'Two', value: 'two' }] },
  ];
  const old = oldHistoryRenderer('questionCard')({ questions });
  const view = render(<QuestionCard answer={answer} questions={questions} />);
  expect(view.container.firstChild).toEqual(old);
  fireEvent.click(view.getByRole('button', { name: 'One' }));
  fireEvent.click(view.getByRole('button', { name: 'Two' }));
  fireEvent.change(view.getByPlaceholderText(t('chat.ask.other')), { target: { value: 'Extra' } });
  fireEvent.click(view.getByRole('button', { name: t('chat.ask.answer') }));
  expect(answer).toHaveBeenCalledWith({ Choose: ['one', 'two', 'Extra'] });
});

test('authentication interruption keeps cancellation, focus and resending available', () => {
  const auth = { mode: 'cli' };
  const props = { auth, agent: 'Agent', login: vi.fn(), cancel: vi.fn(), resend: vi.fn(), reissue: vi.fn(), copy: vi.fn() };
  const view = render(<AuthFailure {...props} phase="expired" />);
  expect(view.getByText(t('chat.authExpired.loginNoEmail', { agent: props.agent }))).toBeTruthy();
  fireEvent.click(view.getByRole('button'));
  expect(props.login).toHaveBeenCalledTimes(1);
  view.rerender(<AuthFailure {...props} phase="waiting" url="https://example.test/" focusAction="cancel" />);
  expect(document.activeElement).toBe(view.getByRole('button', { name: t('settings.agents.cancelLoginLabel', { agent: props.agent }) }));
  fireEvent.click(document.activeElement!);
  expect(props.cancel).toHaveBeenCalledTimes(1);
  view.rerender(<AuthFailure {...props} phase="manual" />);
  fireEvent.click(view.getByRole('button'));
  expect(props.resend).toHaveBeenCalledTimes(1);
});

test('the auth controller displays its login URL and resends through the supplied operation', async () => {
  const view = render(<div />);
  const login = Promise.withResolvers<{ account: string }>();
  const resend = vi.fn().mockResolvedValue(false);
  const row = paintAuthFailure(view.container, {
    auth: { mode: 'cli' }, login: () => login.promise, resend,
    project: (props: Parameters<typeof AuthFailureContents>[0]) => view.rerender(<AuthFailureContents {...props} />),
  });
  fireEvent.click(view.getByRole('button', { name: t('chat.authExpired.signInAgain') }));
  row.authUrl('https://example.test/login');
  expect(view.getByRole('link').getAttribute('href')).toBe('https://example.test/login');
  login.resolve({ account: 'test' });
  const button = await view.findByRole('button', { name: t('chat.authExpired.sendAgain') });
  fireEvent.click(button);
  expect(resend).toHaveBeenCalledWith({ auto: false });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
});

test.each([
  { kind: 'text', caption: 'Output', content: '<example>' },
  { kind: 'html', caption: 'Preview', content: '<body>Preview</body>' },
  { kind: 'image', caption: 'Preview', source: 'data:image/png;base64,AAAA' },
] as const)('timeline output matches the old presentation (%j)', presentation => {
  const old = renderPresent({ ...presentation, dataUri: 'source' in presentation ? presentation.source : undefined });
  const oldMedia = old.querySelector('iframe, img');
  // jsdom does not reflect assignments to the loading property. Browsers reflect them to the attribute.
  if (oldMedia) oldMedia.setAttribute('loading', oldMedia.loading);
  const view = render(<TimelineRow {...presentation} />);
  expect(view.container.firstChild).toEqual(old);
  if (presentation.kind === 'html') {
    const buttonIndex = 2;
    old.querySelectorAll('button')[buttonIndex].click();
    fireEvent.click(view.getAllByRole('button')[buttonIndex]);
    expect(view.container.firstChild).toEqual(old);
  }
});

test('tool log selects the input tab with the keyboard and shows the raw request', () => {
  const select = vi.fn(), requestInput = vi.fn();
  const view = render(<ToolLog tool="Read" open toggle={vi.fn()} headline="Read file"
    tabLabel="Output" select={select} input={<ToolInputJson input={{ path: 'report' }} />}
    lazyInput="failed" requestInput={requestInput} />);
  fireEvent.keyDown(view.getByRole('tab', { name: 'Output' }), { key: 'ArrowRight' });
  expect(select).toHaveBeenCalledWith('input');
  expect(view.container.querySelector('.tc-input code')?.textContent).toContain('"report"');
  fireEvent.click(view.getByRole('button', { name: t('timeline.tool.inputRetry') }));
  expect(requestInput).toHaveBeenCalledTimes(1);
});

test('tool input uses the same fields and raw JSON as the existing tool log', () => {
  const input = { file_path: 'D:/docs/note.txt', offset: 0, extra: { enabled: true }, omitted: null };
  const old = renderToolCall('Read', input, { open: true });
  const view = render(<ToolInput input={input} />);
  expect(view.container.firstChild).toEqual(old.querySelector('.tc-inp'));
});

test.each<TimelineEventData>([
  { kind: 'git' },
  { kind: 'worktree', worktree: { id: 'tree', conflicts: ['Other session'], count: 2 } },
  { kind: 'chromeHandover', chromeHandover: { seconds: 72 } },
  { kind: 'chromeProfile', chromeProfile: { agent: 'Codex', dir: 'Profile 2' } },
  { kind: 'chromeClosed', chromeClosed: { by: 'idle' }, path: 'D:/docs/last.png' },
  { kind: 'chromeDownload', chromeDownload: { state: 'completed', name: 'report.pdf', size: 1024, path: 'D:/docs/report.pdf' } },
  { kind: 'chromeDownload', chromeDownload: { state: 'canceled', name: 'report.pdf' } },
  { kind: 'settingsChange', settingsChange: { changes: [{ field: 'effort', from: 'medium', to: 'high' }] } },
  { kind: 'settingsChange', settingsChange: { changes: [{ field: 'backend', from: 'claude', to: 'codex' }] } },
])('timeline event matches the existing row (%j)', event => {
  const old = renderPresent(event);
  const screenshot = old.querySelector('img');
  if (screenshot) screenshot.setAttribute('loading', screenshot.loading);
  const changeWorktree = vi.fn(), openFile = vi.fn();
  const view = render(<TimelineEvent event={event} screenshotUrl={screenshot?.getAttribute('src') ?? undefined}
    changeWorktree={changeWorktree} openFile={openFile} />);
  expect(view.container.firstChild).toEqual(old);
  if (event.kind === 'worktree') {
    fireEvent.click(view.getByRole('button'));
    expect(changeWorktree).toHaveBeenCalledWith('back', event.worktree);
    paintWorktreeLine(old, 'backing');
    view.rerender(<TimelineEvent event={event} worktreeMode="backing" changeWorktree={changeWorktree} />);
    expect(view.container.firstChild).toEqual(old);
    fireEvent.click(view.getByRole('button'));
    expect(changeWorktree).toHaveBeenLastCalledWith('again', event.worktree);
  }
  if (event.kind === 'chromeDownload' && event.chromeDownload?.path) {
    fireEvent.click(view.getByRole('button'));
    expect(openFile).toHaveBeenCalledWith(event.chromeDownload.path);
  }
});

test('history actions keep the existing transport payloads and request options', async () => {
  const request = vi.fn().mockResolvedValue({ ok: true });
  const actions = createHistoryActions(request);
  await actions.decide('approval', { allow: true, always: true, editedInput: { path: 'new' }, scope: 'workspace' });
  await actions.answer('question', { Choice: ['one'] });
  await actions.saveSecret('secret', { name: 'Example', password: 'sample' });
  await actions.stopComputer('session');
  await actions.skipShell('session', 'run', false);
  await actions.takeOverChrome('session', { width: 400, height: 700 });
  await actions.cancelLogin('codex');
  expect(request.mock.calls).toEqual([
    ['resolvePermission', { id: 'approval', allow: true, always: true, editedInput: { path: 'new' }, scope: 'workspace' }],
    ['resolvePermission', { id: 'question', allow: true, answers: { Choice: ['one'] } }],
    ['invoke', { op: 'secrets.answerRequest', args: { requestId: 'secret', name: 'Example', password: 'sample' } }],
    ['computerStop', { sessionId: 'session' }],
    ['skipShell', { sessionId: 'session', runId: 'run', skip: false }],
    ['chromeTakeOver', { sessionId: 'session', width: 400, height: 700, by: 'device' }],
    ['authCancel', { backend: 'codex' }],
  ]);
});
